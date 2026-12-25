#!/usr/bin/env node
// floor-guard.mjs — diff-scoped enforcement of the CONSTRAINTS.md floor.
// Usage: node floor-guard.mjs [--base <ref>]   (default base: origin/main)
import { execFileSync } from "node:child_process";

const base = (() => {
  const i = process.argv.indexOf("--base");
  return i > -1 ? process.argv[i + 1] : "origin/main";
})();

// `git diff --no-index` exits 1 whenever the two sides differ, which is the normal case for a
// new file, so that output is kept. Any other failure is null, and null never reads as clean.
const git = (args, { diffExit = false } = {}) => {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    return diffExit && e.status === 1 && typeof e.stdout === "string"
      ? e.stdout
      : null;
  }
};
const bail = (msg) => {
  console.error("floor-guard: " + msg);
  process.exit(2);
};

// Run from the top of the work tree. `git ls-files` lists only the current directory's subtree,
// relative to it, so a guard started in a subfolder would miss untracked files elsewhere and name
// the rest differently from `git diff`, which always covers the whole tree.
const top = git(["rev-parse", "--show-toplevel"])?.trim();
if (!top) bail("not inside a git work tree");
process.chdir(top);

// Merge base; bail to exit 2 rather than pretending a shallow/rootless clone is clean.
const mergeBase = git(["merge-base", base, "HEAD"])?.trim();
if (!mergeBase) bail("no merge base against " + base);

// Unified diff plus untracked files (git diff alone cannot see new files).
const tracked = git(["diff", "--unified=0", mergeBase, "--"]);
if (tracked === null) bail("could not diff against " + mergeBase);
const untrackedFiles = git(["ls-files", "--others", "--exclude-standard"]);
if (untrackedFiles === null) bail("could not list untracked files");
const untracked = untrackedFiles
  .split("\n")
  .filter(Boolean)
  .map((f) => {
    const d = git(["diff", "--no-index", "--unified=0", "/dev/null", f], {
      diffExit: true,
    });
    if (d === null) bail("could not diff untracked file " + f);
    return d;
  })
  .join("\n");
const diff = tracked + "\n" + untracked;

// Walk the diff. `---` and `+++` are file headers only between a file's `diff` line and its first
// `@@` hunk; inside a hunk every line is content, so an added `++i` (shown as `+++i`) or a removed
// `-- comment` is a change, not a header. Both headers name the file, so a deletion
// (`+++ /dev/null`) keeps its name.
const added = [],
  removed = [],
  deleted = [];
const pathOf = (s) => s.replace(/^[ab]\//, "");
let file = "",
  oldFile = "",
  inHeader = false;
for (const line of diff.split("\n")) {
  if (line.startsWith("diff ")) inHeader = true;
  else if (line.startsWith("@@")) inHeader = false;
  else if (inHeader) {
    if (line.startsWith("--- ")) oldFile = pathOf(line.slice(4));
    else if (line.startsWith("+++ ")) {
      const newFile = pathOf(line.slice(4));
      file = newFile === "/dev/null" ? oldFile : newFile;
      if (newFile === "/dev/null") deleted.push(file);
    }
  } else if (line.startsWith("+")) added.push({ file, text: line.slice(1) });
  else if (line.startsWith("-")) removed.push({ file, text: line.slice(1) });
}

const findings = [];
const flag = (rule, f, text) =>
  findings.push({ rule, file: f, text: text.trim().slice(0, 120) });
// Rust integration tests live under `tests/`; unit tests sit in the source file, so a removed
// assertion there is caught only by review.
const isTest = (f) => /\.(test|spec)\.|_test\.|test_|(^|\/)tests\//.test(f);
const isConstraints = (f) => /CONSTRAINTS\.md$/.test(f);
// Prose may name a suppression without applying one, and this file has to spell out the patterns it
// looks for. Neither can silence a checker, so the three code patterns below skip them.
const isCode = (f) => !/\.md$/.test(f) && f !== "scripts/floor-guard.mjs";

// 1. Silenced checker. TypeScript/ESLint, coverage and scanners, then Rust (clippy and rustc lints).
const SUPPRESSIONS =
  /@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable|biome-ignore|istanbul ignore|c8 ignore|v8 ignore|nosemgrep|gitleaks:allow|osv-scanner:ignore|Stryker disable|#!?\[allow\(|#!?\[expect\(/;
// 4. Unfinished work. TypeScript, then Rust.
const STUBS =
  /throw new (Error|NotImplemented).*[Nn]ot implemented|catch\s*\(\w*\)\s*\{\s*\}|catch\s*\{\s*\}|\.catch\(\s*\(\)\s*=>\s*\{\s*\}\s*\)|\bTODO\b|\bFIXME\b|\btodo!\(|\bunimplemented!\(/;
// 2. A test made easier (added skips). Vitest/Playwright, then Rust.
const SKIPS = /\.(skip|todo|fixme)\b|\bxit\(|\bxdescribe\(|#\[ignore\b/;

// 1a. A new or edited row of the Exceptions table. The row is the tracked route the floor offers, so a
// valid one is reported for the reviewer without failing; `ship` is the approval. A row fails when a
// cell is empty, or its expiry isn't a real date from today (UTC) to MAX_EXCEPTION_DAYS ahead.
const isException = (t) => /^\| *(W|E)\d+ *\|/.test(t.trim());
const MAX_EXCEPTION_DAYS = 90;
const EXCEPTION_COLUMNS = ["ID", "Rule", "Path", "Reason", "Owner", "Expires"];
const DAY_MS = 24 * 60 * 60 * 1000;
const exceptionProblem = (row) => {
  const cells = row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
  if (cells.length !== EXCEPTION_COLUMNS.length)
    return `needs ${EXCEPTION_COLUMNS.length} cells, has ${cells.length}`;
  const empty = EXCEPTION_COLUMNS.filter(
    (_, i) => !/[\p{L}\p{N}]/u.test(cells[i])
  );
  if (empty.length > 0) return "empty " + empty.join(", ");
  const expires = cells[5];
  const at = /^\d{4}-\d{2}-\d{2}$/.test(expires) ? Date.parse(expires) : NaN;
  // The round trip rejects a day the month doesn't have, which some engines roll over.
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== expires)
    return `expiry "${expires}" is not a YYYY-MM-DD date`;
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  const days = (at - today) / DAY_MS;
  if (days < 0) return `expired on ${expires}`;
  if (days > MAX_EXCEPTION_DAYS)
    return `expires in ${days} days, more than ${MAX_EXCEPTION_DAYS}`;
  return null;
};
const exceptions = [];

for (const { file, text } of added) {
  if (isConstraints(file) && isException(text)) {
    const problem = exceptionProblem(text);
    if (problem) flag("invalid-exception", file, `${problem}: ${text}`);
    else exceptions.push({ file, text: text.trim() });
  }
  if (!isCode(file)) continue;
  if (SUPPRESSIONS.test(text)) flag("silenced-checker", file, text);
  if (STUBS.test(text)) flag("unfinished-work", file, text);
  if (SKIPS.test(text)) flag("test-made-easier", file, text);
}

// 2b. A test file deleted, or an assertion removed from a test file that still exists.
for (const f of deleted) if (isTest(f)) flag("test-deleted", f, "file deleted");
for (const { file, text } of removed) {
  if (
    isTest(file) &&
    !deleted.includes(file) &&
    /\b(expect|assert|should)\b/.test(text)
  ) {
    flag("assertion-removed", file, text);
  }
}

// 1b/2c. A rule in CONSTRAINTS.md weakened or removed. A rule is a floor bullet or a table row,
// identified by the bullet's text before its first colon or by the row's first cell. Each number
// carries a direction read from the words around it: a minimum (>=, at least, must not fall) is
// loosened by going down, a maximum (<=, at most, under, must not grow) by going up. A number whose
// direction cannot be read is reported whenever it changes, because the guard cannot tell
// tightening from loosening and staying quiet is the wrong default. Numbers are paired within
// their direction (the first minimum with the first minimum, and so on), so a number added
// elsewhere in the text does not shift the pairing; a threshold with no counterpart after the
// edit was removed, and an added one tightens.
const ruleKey = (t) => {
  const s = t.trim();
  // A table's separator row (`|---|:--:|`) holds no rule; reformatting widens it.
  if (/^\|[\s|:-]*$/.test(s)) return null;
  if (s.startsWith("|"))
    return (
      s
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean)[0] ?? ""
    );
  if (/^[-*] /.test(s)) return s.slice(2).split(":")[0].trim();
  return null; // prose, headings, dates: not a rule
};
const MIN_BEFORE =
  /(>=|>|≥|at least|minimum|\bmin\b|no less than|not fall|not drop)\s*$/;
const MAX_BEFORE =
  /(<=|<|≤|at most|maximum|\bmax\b|no more than|under|below|not grow|not exceed)\s*$/;
const MIN_AFTER =
  /^\s*\S*\s*(?:\|\s*)?(or more|or higher|must not fall|must not drop)/;
const MAX_AFTER =
  /^\s*\S*\s*(?:\|\s*)?(or less|or lower|must not grow|must not exceed)/;
const thresholds = (t) => {
  const out = [],
    re = /\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 24), m.index).toLowerCase();
    const after = t
      .slice(m.index + m[0].length, m.index + m[0].length + 40)
      .toLowerCase();
    const dir =
      MIN_BEFORE.test(before) || MIN_AFTER.test(after)
        ? "min"
        : MAX_BEFORE.test(before) || MAX_AFTER.test(after)
          ? "max"
          : null;
    out.push({ n: Number(m[0]), dir });
  }
  return out;
};
const removedRules = removed.filter(
  (l) => isConstraints(l.file) && ruleKey(l.text) !== null
);
const addedRules = added.filter(
  (l) => isConstraints(l.file) && ruleKey(l.text) !== null
);
for (const r of removedRules) {
  // Exception rows are judged above, by exceptionProblem alone: a renewal is a changed date, not a
  // changed threshold, and dropping a row tightens.
  if (isException(r.text)) continue;
  const a = addedRules.find((x) => ruleKey(x.text) === ruleKey(r.text));
  if (!a) {
    flag("rule-removed", r.file, r.text);
    continue;
  }
  const before = thresholds(r.text),
    after = thresholds(a.text);
  let verdict = null;
  for (const dir of ["min", "max", null]) {
    const was = before.filter((x) => x.dir === dir),
      now = after.filter((x) => x.dir === dir);
    was.forEach((b, i) => {
      const n = now[i];
      if (verdict) return;
      if (!n) verdict = "threshold-removed";
      else if (n.n === b.n) return;
      else if (dir === "min" ? n.n < b.n : dir === "max" ? n.n > b.n : true) {
        verdict = dir ? "threshold-loosened" : "threshold-changed";
      }
    });
  }
  if (verdict) flag(verdict, r.file, r.text + "  ->  " + a.text);
}

// Exceptions are printed on every run. In CI each is also an annotation, so a green check still shows
// them on the PR.
if (exceptions.length > 0) {
  console.log(`floor-guard: ${exceptions.length} exception(s) to review:`);
  for (const { file, text } of exceptions) {
    console.log(`  [exception] ${file}: ${text}`);
    if (process.env.GITHUB_ACTIONS === "true")
      console.log(
        `::warning file=${file},title=Exception to review::${text.replaceAll("%", "%25")}`
      );
  }
}

if (findings.length === 0) {
  console.log("floor-guard: clean");
  process.exit(0);
}
console.error("floor-guard: " + findings.length + " floor violation(s):");
for (const f of findings) console.error(`  [${f.rule}] ${f.file}: ${f.text}`);
if (findings.some((f) => f.rule === "rule-removed")) {
  console.error(
    "\nA rule-removed finding can also mean the rule's label changed: rename a rule in one commit and change its thresholds in another."
  );
}
if (findings.some((f) => f.rule === "threshold-removed")) {
  console.error(
    '\nA threshold-removed finding can also mean a number gained or lost its direction words (">= 80%" becoming "80%", or the reverse): compare the two lines before assuming a threshold was deleted.'
  );
}
console.error(
  "\nEach is a move that lowers the bar. Fix the code, or route it through a tracked exception."
);
process.exit(1);
