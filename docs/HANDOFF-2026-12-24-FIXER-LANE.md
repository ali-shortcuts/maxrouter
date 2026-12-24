# Fixer lane handoff — flaky tests, evidence gaps, clean-machine doctor

Base: `3fe4b0e` (v0.7). Branch: `fix/flaky-and-known-defects`.
Not merged, not released, version not bumped.

## 1. Full-suite flakiness

Root causes, proven from the code:

- Bun ran every test file in one global object. Module-level shared
  state (`sharedBySite` per-site runtime coordination, the global
  one-browser window snapshot and its 3-window budget) and
  `process.env` mutations (48 files assign `process.env.*`, 135
  assignments of `MAXROUTER_*`/`MULTIVERSE_*`) leak across files.
  The window-snapshot test asserted the global snapshot had exactly
  one window; the window-cap test assumed the budget counted only
  its own windows; a leaked browser-dir env could redirect another
  file's root (already documented in `connect-fix.test.mjs`).
- Load-sensitive 5 s per-test timeouts (arena-stall /
  arena-switch-store / final-accounts) fail under parallel-lane CPU
  load and a full tmpfs; those tests use fake clocks, so the timeout
  is starvation, not logic.

Fixes:

- `package.json`: `test:unit` now runs `bun test --isolate` — a
  fresh global object per test file, so shared state and env cannot
  leak between files. No timeout was raised and nothing was skipped.
- `test/browser/one-browser-runtime.test.mjs`: the snapshot test
  asserts on its own Gemma window, never on global emptiness.

## 2. Layout/catalogue evidence gaps

Owner monitor (v0.7): `BROWSER_LAYOUT_CHANGED` deepseek x11,
gemma x4; `BROWSER_CATALOGUE_UNAVAILABLE` arena x12. No selector was
invented; the defect was evidence: every extension failure was a
bare code (`fail("BROWSER_LAYOUT_CHANGED")` at 42 sites in
`extension/content.js`) with no inner stage, so one bundle could not
say which control broke.

Fix: a closed-enum `errorStage` (e.g. `deepseek-composer`,
`deepseek-toggles`, `arena-picker-trigger`, `picker-discover`,
`catalogue-validate`, `send`) is attached at every layout/catalogue
fail site, forwarded by `extension/background.js` only when in the
enum, validated by `validateExistingBrowserResponse`
(`EXISTING_BROWSER_ERROR_STAGES`; planted stages and stages on
success replies refuse), set as `error.innerStage`, and recorded by
the bug monitor as `detail.innerStage` beside the outer stage.
Names only — never page text.

Still needed from the owner's live browser: one Connect attempt per
failing site on the new build, then the bug bundle. The
`detail.innerStage` value names the exact control to re-map.

## 3. Clean-machine doctor

Before: the ordered setup path was buried (bridge FAIL near the
end, vague plain guide), and the four by-design fail-closed sites
(g4f/askai/t3-chat/infinall) reported FAIL forever, so doctor could
never go green on a correct install.

Fix (`src/doctor.mjs`): unwired existing-browser sites are a precise
warning (runtime still fails closed); when the extension bridge is
unreachable, a numbered "Setup path (in order)" with exact commands
prints directly under the headline. Verified on a clean home:
exactly one FAIL (`existing-browser-bridge`).

## Overlaps with sibling lanes

- `src/browser/bug-monitor.mjs` (monitor hardening lane): one
  allowlisted detail field (`innerStage`) plus `errorStage` in the
  bridge-field list.
- `extension/content.js` / `extension/background.js` (extension
  update lane): stage tagging only; no update logic touched.
- README consolidation is the integration step; this lane updated
  `docs/TESTING.md` and `docs/DIAGNOSTICS.md` in English.
