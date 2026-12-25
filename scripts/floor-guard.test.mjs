// How floor-guard.mjs treats rows of the Exceptions table. Run by `scripts/check.sh floor`.
// Each case runs the guard in a throwaway repository, against a base commit.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const GUARD = fileURLToPath(new URL("floor-guard.mjs", import.meta.url));
const inDays = (n) =>
  new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const row = (expires, owner = "someone") =>
  `| E1 | Security | \`a \\| b\` | why 1.0 | ${owner} | ${expires} |`;
const doc = (rows, coverage = 80) =>
  [
    "| Dimension | Rule |",
    "| --- | --- |",
    `| Coverage | at least ${coverage}% |`,
    "",
    "| ID | Rule | Path | Reason | Owner | Expires |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");

const guard = (before, after) => {
  const dir = mkdtempSync(join(tmpdir(), "floor-guard-"));
  // A git hook exports GIT_DIR and friends, which would point these commands at the real repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))
  );
  const git = (...args) => execFileSync("git", args, { cwd: dir, env });
  try {
    writeFileSync(join(dir, "CONSTRAINTS.md"), before);
    git("init", "-q", "-b", "main");
    git("add", ".");
    git(
      ...["-c", "user.name=t", "-c", "user.email=t@example.invalid"],
      ...["-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"]
    );
    writeFileSync(join(dir, "CONSTRAINTS.md"), after);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [GUARD, "--base", "main"],
      { cwd: dir, env, encoding: "utf8" }
    );
    return { status, output: stdout + stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const passes = ({ status, output }) => {
  assert.equal(status, 0, output);
  assert.match(output, /\[exception\]/);
};
const fails = ({ status, output }, reason) => {
  assert.equal(status, 1, output);
  assert.match(output, reason);
};

for (const days of [0, 55, 90])
  test(`a complete new row expiring in ${days} days passes and is reported`, () =>
    passes(guard(doc([]), doc([row(inDays(days))]))));

for (const [name, bad, reason] of [
  ["91 days ahead", row(inDays(91)), /more than 90/],
  ["expired", row(inDays(-1)), /expired on/],
  ["impossible date", row("2027-02-30"), /not a YYYY-MM-DD date/],
  ["no date", row("never"), /not a YYYY-MM-DD date/],
  ["empty owner", row(inDays(55), ""), /empty Owner/],
  ["dash for owner", row(inDays(55), "-"), /empty Owner/],
  ["missing cell", `| E1 | a | b | c | ${inDays(55)} |`, /needs 6 cells/],
])
  test(`a new row fails: ${name}`, () =>
    fails(guard(doc([]), doc([bad])), reason));

test("renewing a row passes and is reported", () =>
  passes(guard(doc([row(inDays(10))]), doc([row(inDays(80))]))));

test("renewing a row past 90 days fails", () =>
  fails(
    guard(doc([row(inDays(10))]), doc([row(inDays(400))])),
    /invalid-exception/
  ));

test("dropping a row is silent", () => {
  const { status, output } = guard(doc([row(inDays(10))]), doc([]));
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /\[exception\]/);
});

test("a valid exception doesn't excuse a loosened rule", () =>
  fails(guard(doc([]), doc([row(inDays(55))], 70)), /threshold-loosened/));
