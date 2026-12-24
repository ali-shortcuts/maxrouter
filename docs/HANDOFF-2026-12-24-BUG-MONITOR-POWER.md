# Handoff — bug-monitor power-up lane (2026-12-24)

Branch `complete/bug-monitor-power`, base `9d984fb` (PR #107 head
line). Local commit only: not pushed, not merged, no version bump.
Owner order: when a site does not work in Magpie, the bug monitor
itself says exactly why, where, and what to do.

## Delivered

1. **Per-site verdicts** (`siteVerdictOf`/`siteVerdictsOf` in
   `src/browser/bug-monitor.mjs`, in summary `verdicts`, bundle
   summary, doctor verdict lines, `bugs report`): all eight sites
   always present; states `working`, `blocked-login`,
   `blocked-layout`, `blocked-catalogue`, `bridge-down`,
   `unsupported-by-design`, `blocked-human-verification`,
   `blocked-terms`, `blocked-network`, `blocked-uncertain`,
   `blocked-other`, `unknown-no-evidence`. Each verdict: last
   success, last failure (cause chain), failure streak counting
   dedupe repeats, `workedBefore`/`brokeAt`,
   `newCauseSinceLastSuccess`, first-seen vs repeat count, single
   exact next step (`run-connect-once` when no evidence).
2. **Cause chain + evidence** on every failure particle:
   `detail.rootCause`, `detail.causeChain` (stage, innerStage,
   validationField, identityField, authState, quotaGate, gate,
   dispatchedState), `detail.dispatchedState`, `detail.authState`
   (closed enum), `detail.evidence` (`present`/`missing`/`complete`/
   `completeWith`). Legacy lines upgrade on read (derived fields
   stripped in the exactness check).
3. **Environment fingerprint** in bundle (`environment`) and report:
   MaxRouter/extension/host versions + skew verdict, runtime,
   Node/Bun versions, platform/arch, browser kind, root kind/state,
   bug-monitor folder state, recording on/off, event counts,
   integrity. Allowlist enums/versions only, no local paths.
4. **One-command owner report**: `maxrouter bugs report [--json]`
   (`src/browser/bug-report.mjs`); PowerShell clipboard command in
   README. No-Node route: `maxrouter_bug_bundle` MCP result now also
   returns `report`, `verdicts` and `environment` (tool count stays
   eight; no new MCP tool).
5. **Self-test/heartbeat**: `maxrouter bugs self-test [--json]` /
   `recordBugSelfTest()` appends one marked synthetic particle,
   reads it back, excluded from verdicts and failure/success
   tallies. Doctor `bug-monitor-health` check: folder writable,
   recording on/off, last-event age, summary/timeline consistency,
   self-test count/last time. Doctor stays read-only.
6. **Regression/flap**: worked-before, broke-at, streaks, repeat
   collapsing with first/last, new-cause-since-last-success (above).
7. **Unknown-cause audit**: all 444 real error-code literals in
   src/bin/extension/scripts were classified through
   `sanitizeBugEvent`; 27 landed in `unknown` (ACCOUNT_* management
   codes plus success markers). ACCOUNT_* now maps to precise
   causes (limits, owner choice, registry trust, invalid request,
   diagnostics). After the fix: **0 unknown**. Remaining unknown
   path, by design: an error code this build has never seen
   (runtime class) — evidence block says
   `completeWith: send-bug-bundle`, next action
   `send-bug-monitor-file`. That is the written evidence-needed
   note; inventing a cause for an unseen code would be guessing.
8. **Docs**: README diagnostics section, `docs/DIAGNOSTICS.md`,
   `docs/BUG-BUNDLE.md` updated (English source of truth).

## Evidence

- New `test/browser/bug-monitor-power.test.mjs`: 7 pass / 0 fail.
- Targeted monitor/bundle/doctor/diagnostics: 56 pass / 0 fail;
  broader monitor lanes + bug-hunter: 88 pass / 0 fail.
- Typecheck exit 0; build exit 0.
- Full `bun test --isolate`: 2409 pass / 6 skip / 1 fail — the one
  failure was this lane's generic ACCOUNT_ rule pre-empting
  `ACCOUNT_DISABLED`; fixed and that file reruns green
  (14 pass / 0 fail with the new file). Full suite not re-run
  end-to-end after the one-line fix; stated honestly.
- Tarball smoke (pack, install into temp consumer,
  `scripts/package-smoke.mjs`): exit 0.

## Live proof still owed

On the owner's Windows: `bugs self-test`, `bugs report` after a real
Magpie Connect per site, bundle via MCP tool, verdicts against
signed-in tabs (authState/quotaGate evidence from live failures),
extension/host skew naming with the real extension. VM/fixture
evidence here is not live Windows proof.
