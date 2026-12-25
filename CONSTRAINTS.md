# Constraints

What "good enough to ship" means in this repo. Every rule names the command that decides it; a rule without one is an aspiration, not a constraint. `scripts/check.sh` mirrors this file; if they disagree, this file wins.

Last reviewed: 2026-11-19 by grimfeld

Every check **blocks**: agents here run unattended and merge through `ship`, and a warning nobody reads changes nothing.

## Floor (always enforced)

- No new suppressions: `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, coverage ignores (`istanbul`/`c8`/`v8 ignore`), `nosemgrep`, `gitleaks:allow`, Rust `#[allow(...)]` / `#[expect(...)]`.
- No unfinished work: `TODO`, `FIXME`, `todo!()`, `unimplemented!()`, a "not implemented" throw, an empty `catch`.
- No easier tests: no `.skip`/`.todo`/`.fixme`, `#[ignore]`, deleted test file, or assertion removed from a test that stayed.
- No secrets in the repo or its history.
- This file and `.gitleaks.toml` are not weakened to make a change pass. Raising the bar is a normal change; lowering it is a separate PR that says why.

An exception goes in the Exceptions table, with an owner and an expiry; the floor guard reports each new or edited row so the review sees it, and fails one with an empty cell or an expiry that is past or more than 90 days away.

## Enforced with numbers

| Dimension              | Rule                                                                                                                                                                                   | Checked by                                                                                | Runs at                                               | Status                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------- |
| Floor                  | Zero findings in the diff against `main`                                                                                                                                               | `node scripts/floor-guard.mjs`                                                            | every edit, task end, CI                              | live                        |
| Secrets                | Zero findings, history included in CI                                                                                                                                                  | `gitleaks dir .` (local), `gitleaks git` (CI), both `--redact --ignore-gitleaks-allow`    | every edit, CI                                        | live                        |
| Security: dependencies | Block at a cut-off of at most 7.0 CVSS (high), unscored advisories included                                                                                                            | `osv-scanner scan source -r` graded by `scripts/quality-gate.mjs osv`                     | CI                                                    | live                        |
| Security: code         | Zero findings at ERROR, HIGH or CRITICAL                                                                                                                                               | `semgrep scan --config p/default --strict` graded by `scripts/quality-gate.mjs semgrep`   | CI                                                    | live                        |
| Coverage: TypeScript   | Changed lines ≥ 80% covered; each app's `src/main.tsx` is outside the rule (bootstrap only, at most 15 lines by ESLint `max-lines`)                                                    | `vitest run --coverage` (lcov), then `diff-cover` at the same bar against the base branch | pre-commit (tests only), task end, CI                 | live (#4)                   |
| Coverage: Rust         | Changed lines ≥ 80% covered; each app's `src-tauri/src/main.rs` is outside the rule (bootstrap only, at most 15 lines)                                                                 | `cargo llvm-cov --lcov` intersected with the diff by `diff-cover`                         | CI                                                    | live (#4)                   |
| Architecture           | Zero violations: Core imports no `react`, `@tauri-apps/*`, `node:*` or app package; the two apps don't import each other; the apps import Core only through its entry point (ADR-0002) | `depcruise apps packages` (`.dependency-cruiser.cjs`)                                     | task end, CI                                          | live (#4)                   |
| Types                  | Zero errors                                                                                                                                                                            | `tsc -b`, `cargo clippy -- -D warnings`                                                   | pre-commit (`tsc` only), task end (`tsc`), CI         | live (#4), clippy since #11 |
| Lint                   | Zero errors or warnings                                                                                                                                                                | `eslint .` with no warning allowed (`strict-type-checked`, `react-hooks`)                 | task end, CI                                          | live (#4)                   |
| Format                 | Zero files differing from Prettier's or rustfmt's output                                                                                                                               | `prettier --check .`, `cargo fmt --check`                                                 | commit (pre-commit hook, Prettier only), task end, CI | live                        |

A pending row becomes live in the PR that installs its tool, after the command has been seen to fail on a deliberate violation and pass on clean code.

Why these numbers:

- **80% of changed lines**: high enough that new logic needs a test, low enough that a line of config doesn't.
- **CVSS 7.0**: high and critical are worth stopping a merge for; below that is mostly noise. An unscored advisory blocks because unknown is not harmless.
- **Semgrep ERROR and above**: the registry's own "this is a bug or a vulnerability" level.

## Where checks run

| Stage               | Command                                                                                                                                                                                               | Budget     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| After each edit     | `scripts/check.sh fast` (floor, secrets)                                                                                                                                                              | under 5 s  |
| Before each commit  | lint-staged (Prettier), `pnpm typecheck`, `pnpm test` (`.husky/pre-commit`)                                                                                                                           | under 30 s |
| When a task is done | `scripts/check.sh task` (`pnpm check`): fast, plus format, lint, typecheck, architecture and test                                                                                                     | under 90 s |
| CI, on every PR     | `scripts/check.sh full`, as one job per check: `floor`, `secrets`, `dependencies`, `code-scan` (`constraints.yml`); `format`, `lint`, `typecheck`, `architecture`, `test`, `rust`, `build` (`ci.yml`) | no limit   |

Rust builds are too slow for the task stage, so Rust tests and coverage run in CI only. A check that outgrows its budget moves to a later stage; it isn't dropped.

Outside opinions: osv-scanner (a public vulnerability database), Semgrep's registry rules and gitleaks' default rules judge the code without trusting this project's own tests.

## Measured, not yet enforced

| Metric                        | Today                                | Direction     |
| ----------------------------- | ------------------------------------ | ------------- |
| Project coverage (TypeScript) | 100% of lines (6/6), 2026-11-20, #10 | must not fall |
| Project coverage (Rust)       | none: only `main.rs`, excluded (#11) | must not fall |

A drop of up to 0.5% is drift, not a regression.

## Exceptions

Each expires within 90 days.

| ID  | Rule                   | Path                                                            | Reason                                                                                                                       | Owner    | Expires    |
| --- | ---------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- |
| E1  | Security: dependencies | `Cargo.lock`: tauri → gtk 0.18 / tao / muda → atk → glib 0.18.5 | RUSTSEC-2024-0429: glib's `VariantStrIter` is unsound; Linux only, not called by Tauri, wry, tao or gtk (`osv-scanner.toml`) | grimfeld | 2027-02-18 |
| E2  | Security: dependencies | `Cargo.lock`: glib → glib-macros → proc-macro-error 1.0.4       | RUSTSEC-2024-0370: unmaintained; compile time only, not in the binary (`osv-scanner.toml`)                                   | grimfeld | 2027-02-18 |
| E3  | Security: dependencies | `Cargo.lock`: tauri-utils → serde_with → chrono 0.4.45          | RUSTSEC-2026-0543: unmaintained; only (de)serialises Tauri's config (`osv-scanner.toml`)                                     | grimfeld | 2027-02-18 |
