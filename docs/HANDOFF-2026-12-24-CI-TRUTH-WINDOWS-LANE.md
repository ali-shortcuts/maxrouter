# Handoff — CI truth + Windows leg lane (2026-12-24)

Branch `complete/ci-truth` from v0.8 integration `79990b0` (PR #107).
Local commit only; not pushed, not merged, no release. Owner ordered
completing all remaining hunter items; this lane owns the CI-truth /
Windows-proof group.

## Workflow files needing owner web-UI apply

The GitHub connector cannot push `.github/workflows/*` (403, no
workflows permission). These two files changed locally and must be
applied by the owner in the web UI (or a future route) before CI can
prove them; everything else in this lane is normal code/tests:

- `.github/workflows/ci.yml` — docs-gate runs docs-truth tests;
  package tarball smoke matrix gains `windows-latest`; new
  `windows-browser` synthetic Chromium smoke job; job-count comments
  updated (22 heavy jobs, two over the free-plan ceiling, accepted).
- `.github/workflows/release.yml` — required-check comment counts
  corrected (22 checks, 12 browser shards); dead `-rc.` guard removed
  (the two-number tag regex already refuses rc tags); npm publish is
  rerun-safe after a partial publish (identical-integrity version is
  a no-op success, different-integrity same version still refuses).

Until the workflow files land, `scripts/release-ci-gate.mjs` requires
the two new Windows check names, so a release would correctly refuse
rather than ship without Windows proof. Apply workflows and gate
together.

## What was fixed (code + tests, pushable normally)

1. **Review scripts exit 0 on failure** — verified: all seven opt-in
   review scripts recorded `report.error`/per-site failures and exited
   0 (`review-public-ui.mjs` set exitCode only for startup failure).
   New `scripts/review-exit.mjs`: `markReviewFailure(report)` called
   after the report/notice is written in all eight scripts; unknown
   statuses fail closed. Tests: `test/review-exit.test.mjs`.
2. **Docs-only PRs skipped docs-truth tests** — docs-gate now also
   runs examples, project-language, legacy-purge, rename-maxrouter
   and version-consistency tests (workflow file, above).
3. **Windows proof** — unit already had a `windows-latest` leg;
   tarball smoke and browser fixtures were Ubuntu-only. Package job
   is now an Ubuntu+Windows matrix; new Windows Chromium smoke job
   runs simulator + extension-content fixtures (workflow, above).
   `test/browser/simulator.node.mjs` no longer hardcodes `/tmp` or
   the legacy `MULTIVERSE_TEST_NO_SANDBOX` env name.
4. **Win32-skipped security tests** — pure symlink-refusal tests no
   longer blanket-skip on win32: `test/symlink-probe.mjs` probes link
   creation once and tests skip only where creation is genuinely
   impossible (policy, self-update, diagnostics, migration, CDP,
   setup config dir, doctor bin, bug-monitor summary). Hardlink
   refusal runs on Windows too. Remaining POSIX-only tests are
   mode-bit/ownership semantics (Windows mode bits do not describe
   ACLs) and now say so in comments. Directory links use junctions
   in tests so they can be created unprivileged on Windows.
5. **Stale-lock PID reuse** — connection-store, account registry and
   existing-browser IPC locks: a crashed holder whose PID was
   recycled by a live process deadlocked every later write forever.
   Locks are held only for one short write/bind, so past a hard age
   bound (60 min write locks, 60 s IPC bind lock, recorded `at` also
   ancient) the lock is reclaimed even when the PID exists; merely
   old locks naming a live PID still fail closed. Regression tests
   in connection-store, accounts and existing-browser suites.
6. **Inspector cleanup exit 0 / extra args ignored** — both
   inspectors now set `process.exitCode = 1` on runtime/profile
   cleanup failure and refuse extra CLI args. Tests:
   `test/inspector-exit.test.mjs`.
7. **Release rerun-safety** — workflow file, above. `gh release
   upload --clobber` was already rerun-safe.

## Evidence

Recorded in the lane final report: typecheck, targeted suites and
full `bun test --isolate` exact counts on this tree. VM evidence is
not live Windows proof; the Windows CI legs prove themselves only
once the workflow files are applied and CI runs green on the exact
commit.
