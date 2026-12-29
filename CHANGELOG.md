# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8] - 2026-12-28

Version 0.8 was released on 2026-12-28 (latest release: 0.8).
Download `maxrouter-0.8.tgz` from the v0.8 GitHub release. Live
Windows proof is still owed after updating to 0.8, and no
flawless or zero-bug claim is made. npm publication is off
unless explicitly enabled in the repository's release
configuration. Beyond the migration entry
below, 0.8 contains: empty host session ID treated as absent identity
(guest chat dispatches; `BROWSER_INVALID_CONVERSATION` names the exact
identity field); guest sites report not-connected instead of
login-required, discovery polling notes coalesce, bridge refusals
name the rejected field; legacy Multiverse aliases removed (bins,
`multiverse_*` MCP tools, `MULTIVERSE_*` env, legacy header identity,
legacy marker execution) with a guard test; bug-monitor hardening
(secret-shaped labels refused, disabled mode writes nothing, planted
lines untrusted) and precise closed-enum cause/next-action for
failure paths; layout/catalogue failures record the exact inner
control stage; clean-machine doctor prints the ordered setup path;
extension update integrity/liveness and fail-closed correctness
fixes from the bug hunt (all 14 High findings); isolated test files
(`bun test --isolate`). Full record:
docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md.

- CI round 7: an answer-history fallback read that consumes
  its whole inner bound is deadline expiry with the exact
  `answer-history-text` UI timeout stage, never a history
  mismatch — the inner and outer timers share one deadline,
  so either may fire first.
- CI round 6: the H73-10 flood proof accounts every excess
  client exactly on both platforms (destroyed-empty past the
  concurrent busy-refusal cap on POSIX, one precise
  `EXISTING_BROWSER_BUSY` envelope where Windows named pipes
  free refusal slots early); doctor and the launcher share one
  `executableFile` seam whose execute-bit mode check keeps a
  simulated-linux leg correct on a win32 host; the partial-round
  slow-model fixture renders the submitted prompt echo so a
  landed slow answer carries its dispatch-binding proof, and
  its round-3 wait anchors to the recorded dispatch time.
- Windows unit round 5 (lane A): doctor's `executableFound`
  probe no longer applies POSIX `access(X_OK)` on win32 (no
  execute bit there; the same platform gate
  `executableFile`/`requireSetupFile` already use), the
  executablePath-trust fixture opts into the isolated profile
  it asserts about, the H20-17 selector-merge fixture pins
  `USERPROFILE` beside `HOME` (win32 home resolution prefers
  it, so the fixture layers were never read), the
  legacy-purge guard normalizes Windows backslash relative
  paths before matching its forward-slash allowances (+49
  false offenders), the H73-10 busy-refusal cap proof fills
  the cap with paused batched clients instead of a
  320-simultaneous-connect flood named-pipe accept cannot
  service (zero envelopes on Windows), and the conditional
  skip budget is recounted 53 -> 54 for the round-4
  manifest-copy-deletion windows-skip (Linux/macOS shape
  only; audited inventory updated in the same change).
- Final-verification freshness (CI round 5, ui-1/2/7/8/9): the
  round-4 concurrent final-verification bundle read busy, error,
  done and the final count/text snapshot before history
  validation, so a render landing during that validation (new
  text, a duplicate answer, resumed generation, a site error, a
  removed done marker) was never re-read and the stale candidate
  could be served and cached as success. The bundle now runs in
  two concurrent windows, before and after history validation,
  and only the post-history reads prove the terminal state and
  snapshot; likewise the dispatch gate reads Send-enabled and
  the composer readback after history validation instead of
  before it. Refusal precedence and assertions are unchanged.
- Concurrent-ask busy refusal and gate-read stacking (CI round 4,
  ui-7/9): a generation that starts after the pre-fill busy check
  (a concurrent ask dispatched on the tab) disables Send for its
  whole run, so the queued ask now refuses
  `BROWSER_CONVERSATION_BUSY` promptly inside the Send-enable
  window instead of waiting it out into a host-budget timeout or
  dispatching into the other turn's thread at generation end; the
  in-flight turn is untouched and nothing is dispatched. The
  independent read-only pre-fill and final-gate bundle reads and
  the completion-poll reads (challenge, busy, quota, error, answer
  count/text) run concurrently with refusal precedence unchanged,
  bound-evidence sampling stops once earned, and unknown
  quota/final-verification reads veto serving that poll without
  resetting completion stability proof already earned, so slow
  reads under host load no longer stack past the shared host-turn
  budget beside a landed answer.
- UI gate-read bounds (CI round 3, shards 3/4/6/7): control settle
  and gate reads use the normal 5 s class instead of 2 s, the
  Send-enable window outlasts one slow read and retries it, picker
  trigger re-proof settles 5 s, and the diagnostic sniffer snapshot
  capture bound is 5 s (inside the post-expiry grace). A loaded host
  no longer turns a slow-but-present composer/Send into
  `BROWSER_LAYOUT_CHANGED`/`BROWSER_UI_TIMEOUT: send-enabled`, and
  the snapshot is no longer lost to a 1 s capture bound; a control
  that never resolves still fails closed with the same precise
  code. Catalogue scope validation keeps hyphenated site IDs
  exact (`t3-chat` was label-folded to unknown `t3 chat`, refusing
  every T3 catalogue as forged scope). The loader
  unstaged-timeout fixture now pins the current bug-monitor
  guidance wording exactly, the already-open picker fixture
  models a reviewed menu container, and the never-done fixture
  keeps streaming instead of presenting a busy-stuck final answer
  reconciliation legitimately serves.
- Duck.ai picker cycles and rate-limit rounds (CI round 3): a fresh
  selection that proves the exact checked row records the trigger
  label shown beside that proof, so the dispatch-gate preserve check
  consumes that single-use abbreviated-label proof ("6 Luna") instead
  of paying a picker open/dismiss cycle on every gate; a changed or
  ambiguous label still pays the full checked-state proof, and picker
  cycles stay at two per probe. A persistent idle rate-limit alert
  that appears after the single submit beside the stamped, cleared
  composer with no answer growth is captured as a dispatch-bound
  refusal: reconciliation resolves that turn site-refused and clears
  the uncertain guard, so later deliberate rounds keep dispatching
  and fail named `BROWSER_SITE_ERROR` instead of degrading to silent
  zero dispatch; a banner merely found later in a possibly foreign
  thread stays unbound and keeps the guard. Trigger re-proof reads
  get the normal control settle bound so host load alone no longer
  turns a slow-but-present trigger into a layout failure, and the
  abort-aware click trial slices widen from 250 ms to 2 s: a trial
  click's actionability proof routinely takes 400-800 ms in a
  loaded headless browser, so the old slice could never succeed and
  picker clicks burned their whole bound into `BROWSER_UI_TIMEOUT`
  even though the control was usable. Exact picker-row identity
  for attribute-identified models is now read in one in-page
  batch instead of one locator round-trip per row (paid twice
  per selection: open plus verify reopen), under the same
  overall deadline, abort race and exactly-one-match rule, so
  host load alone no longer burns a per-probe timeout in model
  selection before dispatch; a malformed batch falls back to
  the sequential reads and text identity is unchanged.
- UI fixture dispatch evidence: the basic/Gemma/live-flow fixture
  pages now render the submitted user bubble and clear the composer
  like a real chat site, so a loaded CI runner missing the 350 ms
  busy window no longer fails the dispatch-bound serving gate with
  `BROWSER_CONVERSATION_CONFLICT` (final-done render variant) or
  loses the terminal leg entirely. Diagnostic structural snapshots
  on the error path are bounded to 1 s total, and the post-expiry
  grace for the inner turn's precise verdict is 10 s, so a generic
  `BROWSER_HOST_TURN_TIMEOUT` no longer masks a precise
  `BROWSER_RESPONSE_TIMEOUT` stall verdict on a loaded host.
- Extension content driver: the Turnstile challenge guard again
  recognises a visible `.cf-turnstile` element beside the iframe
  form; picker dispatch proof accepts a trigger unchanged since
  the checked row was verified for the exact label/value; deep
  element traversal preserves document order, so Arena follow-up
  history proof sees answers in the order the page renders them.
- Unit suite runs in parallel: `test:unit` now runs
  `bun test --isolate` through `scripts/test-unit.mjs`
  (`--parallel` implies `--isolate`; the explicit flag keeps the
  isolation requirement visible), with 4 workers off Windows and
  2 on Windows. The suite grew from 191 to 450 files and serial
  runs no longer fit the 20-minute CI unit-job timeout (jobs were
  cancelled at the limit); a parallel shard measured 3.16x faster
  than serial with the same pass count. Four workers oversubscribed
  the windows-latest runner (70 failures, many bun's default
  5-second per-test timeout, Ubuntu legs green), so Windows gets
  half the workers. Round 4 at 2 workers still reported 71 Windows
  failures: most were deterministic Windows-only test bugs
  (`URL.pathname` spawn paths, CRLF checkout shape now pinned LF by
  `.gitattributes`, simulated-linux setup/uninstall over
  drive-letter temp homes, a fixed-width source slice in the
  gate-order picker-proof test), fixed in those tests; the
  remaining spawn/filesystem-heavy classes legitimately exceed
  5 seconds per test on windows-latest, so Windows also gets a
  30-second default per-test timeout (explicit per-test budgets
  still win). No assertion or test semantics change.
- Final verification fixes: the CLI loads command modules lazily per
  branch, so `setup` no longer pays the full codebase parse before
  running (pinned-identity setup spawn back inside its budget, with a
  guard test pinning the static import set); the self-update real-tree
  closure test seeds a proven prior install, matching the downgrade
  floor and permission-baseline checks a real update performs.
- Final integration and release flip (2026-12-28): all integrated
  progress was merged into one final version and published as
  v0.8; the documentation surfaces and the version guard were
  flipped together to latest release 0.8, and the entries
  formerly listed ahead of the 0.8 section were merged into
  this section.
- Prepare-guard consumer install fix: the extracted-tarball
  consumer install (`npm install --omit=dev`, with or without
  `--ignore-scripts`) no longer fails with an opaque
  `tsc: not found` (rc127); `scripts/prepare.mjs` skips the build
  when a complete prebuilt `dist/` ships in the tarball, builds
  when the TypeScript compiler is installed, and otherwise fails
  with the exact why, where and next step.
- Version guard fail-closed: every named documentation surface
  must carry exactly one recognizable latest-release claim, and
  secondary latest-release or not-yet-released mentions are
  version-checked too, so a release flip that updates only the
  primary claim fails instead of leaving stale wording behind.
- Honest limits of this release: the external sections (the
  self-update/popup patch and the setup/uninstall friend patches)
  are not included in 0.8, H83-14 live Chrome proof remains
  UNPROVEN, and live Windows proof is still owed after updating.
  No flawless or zero-bug claim is made, and npm publication is
  off unless explicitly enabled.
- Prepare guard for tarball installs: `npm prepare` now runs
  `scripts/prepare.mjs` instead of an unguarded `npm run build`.
  It builds when the TypeScript compiler is installed (source
  checkout, git-dependency installs), skips the build when a
  complete prebuilt `dist/` (non-empty `dist/plugin.js`,
  `dist/plugin.d.ts`, `dist/config.js` and `dist/config.d.ts`)
  ships in the release tarball, and otherwise fails with the exact
  why/where/next step, naming each missing, empty or non-regular
  entry; a broken or failing TypeScript compiler likewise keeps its
  nonzero exit and gains the exact command, why, where and next
  step instead of a raw Node error alone. This fixes the
  extracted-tarball `npm install --omit=dev` route without
  `--ignore-scripts`, which previously failed rc127 because
  typescript is a devDependency and `tsc` was absent. The guard
  script ships in the tarball `files` allowlist; regression tests
  in `test/prepare-guard.test.mjs`. Version 0.8 was released on
  2026-12-28; no zero-bug or live Windows proof claim is made.
- Shipped-scan guards derived from the package.json
  `files` allowlist (test-only): the invariants
  shipped-source policy scan (d850b051), the version,
  monitor-code and doc-claim scans (794ec0d2), and the
  node-compat inline-flag scan (911824f1) no longer rely
  on hardcoded file lists that silently missed newly
  shipped modules, docs, scripts, examples and
  integrations. Directory allowlist entries expand
  recursively, individual entries are taken as-is so a
  missing one fails loudly, negations and non-module
  files stay out, and `dist/` handling is unchanged
  (build output from the scanned sources). Where a
  previous walk covered more than the allowlist, the
  scans union both sets instead of narrowing coverage,
  and regression tests prove a newly shipped entry is
  scanned without extending a hardcoded list while
  unshipped scripts stay out of the shipped set. No
  product code changed and no assertion was weakened.
  Version 0.8 was released on 2026-12-28, H83-14 live Chrome
  proof remains UNPROVEN, and no zero-bug or
  live Windows proof claim is made.
- Unref sweep extended to `bin/` and `integrations/`
  (911824f1, test-only): allowed unref sites are now
  audited per file and per timer, each entry must match
  exactly one site, and the native-host exit-quiesce,
  reply-close grace and handshake-deadline timers are
  documented with their ref'd-socket reasoning, so a
  second unref reusing an allowed name or a stale entry
  fails instead of slipping through a generic pattern.
  No product code changed and no assertion was
  weakened. Version 0.8 was released on
  2026-12-28; no zero-bug or live Windows proof claim is
  made.
- One-browser starting-context switch test wait
  (d299fa1a, test-only): the test now waits for the
  launcher itself (bounded poll) instead of a fixed
  20ms sleep, which under load could expire before the
  launcher ran and invert which call was refused with
  `ONE_BROWSER_SWITCH_BLOCKED`. No product code changed
  and no assertion was weakened. Version 0.8 was released on
  2026-12-28; no zero-bug or live
  Windows proof claim is made.
- Exact-HEAD slice 3 coverage completed: slice3c1, bun
  files 161-200 of 448 on 0a6fb0b7, ran 361 pass / 0 skip /
  0 fail. Slice3c2, bun files 201-240 of 448, ran 393 pass /
  0 skip / 0 fail after test-only fixes: the cycle86c
  duckPage user-bubble echo fixture, an explicit 30s budget
  for H85-7, and an explicit 30s budget for the
  bug-monitor-hardening-lane test; no assertion or security
  bound was weakened. Those fixes were integrated as
  70e92b26, and the targeted rerun passed 21 pass / 0 fail.
  The exact-HEAD slice union now covers all 448 bun files.
  Still outstanding: the full suite on the final HEAD, the
  external patches (Ali Dev self-update+popup, Ali Mohammad
  setup/uninstall), H83-14 live Chrome proof and live
  Windows proof. Version 0.8 was released on
  2026-12-28; no
  flawless, zero-bug or live Windows proof claim is made.
- E2E contract loader-heavy timeouts: the two
  loader-heavy tests in `test/bug-hunter/e2e-contract.test.mjs`
  now carry explicit 30s timeouts instead of Bun's 5s
  default. The every-validation-hop test drives nine
  provider hops through the full loader path (measured
  4.2s-5.0s+ at 751ccf3b, exceeding the default on a
  loaded host), and the incomplete-map refusal test
  performs nine loader constructions (4 existing-browser
  plus 5 isolated; measured timeout at 751ccf3b).
  Test-only; no product code changed and no assertion
  was weakened. Exact-HEAD slice 6 evidence: bun files
  401-448 of 448 on 751ccf3b ran 461 pass / 10 skip /
  2 fail — one real timing red, fixed by this change,
  and one package dist-precondition artifact, verified
  21 / 0 after build with no weakening. Version 0.8 was released on
  2026-12-28; no zero-bug or
  live Windows proof claim is made.
- Zero-byte IPC fixture binding: the sprint86-wiring-misc
  zero-byte IPC reply test now binds its fixture server
  through the production `listenExistingBrowserIpc` helper
  instead of a raw `server.listen`, and unlinks the socket
  afterwards. With a deep TMPDIR the IPC socket path is
  shortened to a hashed temp subdir that only that helper
  creates and verifies, so the raw listen failed with
  ENOENT before the client leg ever ran; production
  behaviour was correct and only the test fixture was at
  fault. Test-only; no product code changed and no
  assertion was weakened. Exact-HEAD slice 5 evidence:
  bun files 321-400 of 448 on ed778219 ran 1023 pass with
  1 fail (this fixture ENOENT under a deep TMPDIR), and
  the targeted rerun passed 13 / 0 under both short and
  deep TMPDIR variants after this fix. Version 0.8 was released on 2026-12-28; no zero-bug or live Windows proof
  claim is made.
- Browser test load-flake budgets: the host-accounts
  `loadAccountRegistry` legacy-migration test now carries
  an explicit 30s budget instead of Bun's 5s default,
  which its filesystem migration exceeded once under
  parallel suite load (about 0.3s isolated; assertions
  unchanged). The human-clearance real-sleep rhythm test
  window is doubled from 320ms to 640ms at the same 50ms
  poll spacing (about 13 probes; bounds at least 3 and at
  most 14, elapsed at least 600ms and under 4s, per-gap
  floor unchanged), because sleep overshoot under load
  once cut a 320ms window to 2 probes, below the rhythm
  floor. Test-only; no product code changed and no
  assertion was weakened. Exact-HEAD slice 4 evidence:
  bun files 241-320 of 448 on f7771269 ran 897 pass with
  2 load-flake failures, and 899 pass / 0 fail after this
  fix. Version 0.8 was released on 2026-12-28; no zero-bug
  or live Windows proof claim is made.
- Fresh-chat draft-guard composer settle: `freshChat` now
  resolves the composer in its draft guard with the standard
  2s settle used by assertReady/waitEmptyChat/preflight,
  instead of 600ms. Expiry there is a terminal
  `BROWSER_PREFLIGHT_UNKNOWN` refusal (unlike the New Chat
  button's 600ms, which has a navigation fallback), so a
  healthy composer whose first read crossed 600ms under host
  load previously bricked fresh chat with zero clicks
  (proven: 900ms first read, refusal at 612ms). The success
  path still resolves on the first poll, and a truly
  unresolvable composer still fails closed not-dispatched
  at the 2s bound. A slow-first-composer-read regression
  test covers this, and the H59-4 chatTurn cached-retry
  test now carries an explicit 30s budget (five chatTurns
  through stability windows; ~4.9-6.1s measured isolated,
  assertions unchanged) instead of Bun's 5s default.
  Version 0.8 was released on 2026-12-28; no zero-bug
  or live Windows proof claim is made.
- Exact-HEAD slice 1 test reds: the audit-ops-c
  config-types test no longer reads the gitignored
  `dist/config.d.ts` unconditionally, so a fresh checkout
  before build no longer fails with ENOENT;
  `src/config.ts` stays always checked and the built
  declaration is checked exactly when it exists, matching
  the bug-hunt-cycle2-selfupdate dist-absent handling
  (verified both ways: 6/6 without `dist/`, and after
  `bun run build` the single test passes with 6 expect()
  calls covering src + dist). The Arena identity-drift
  settle/reseed tests and the adv-race 200-concurrent-append
  monitor test now carry explicit 30s timeouts instead of
  Bun's 5s default, which they legitimately exceed under
  load (5.7-6.5s isolated, assertions green with the longer
  budget), matching the existing 30s declarations in
  arena-identity-drift and the K28-1 precedent. No
  assertion was weakened and no feature was removed.
  Exact-HEAD (03a0d2b4) slice 1, files 1-80 of 448:
  878 pass / 8 skip / 6 fail in groups; the remaining red
  is the known external audit-ops-a-uninstall defect 4,
  and arena-stall passed isolated (load flake). Version 0.8 was
  released on 2026-12-28, and H83-14 live Chrome proof
  remains UNPROVEN; no zero-bug or live Windows
  proof claim is made.
- Release SBOM publish gate: `scripts/validate-sbom.mjs`
  now also requires the SBOM root component name
  (`metadata.component.name`) to be exactly `maxrouter`,
  on top of the existing CycloneDX shape, purl/bom-ref
  identity, version, non-empty components and
  no-local-paths-or-credentials checks. npm derives that
  name from the checkout directory name, not package.json,
  and the release job checks out into a directory named
  `maxrouter` with no path override, so a different or
  missing name means the SBOM was generated outside the
  release checkout or belongs to another product; the
  refusal names that why, where and next step (regenerate
  in the release job or in a `maxrouter`-named checkout),
  and an unprintable name value is never echoed into the
  refusal. Three regression tests cover a wrong name with
  matching purl identity, a missing name, and an
  unprintable name; the README release-workflow sentence
  now names the root-component-name binding. This is
  publish-side hygiene only — the self-updater still binds
  identity via purl/bom-ref. Version 0.8 was
  released on 2026-12-28; no zero-bug or live Windows
  proof claim is made.
- Sprint 86 suite-slice coverage completed: the K28-1
  two-turn repair-resume fixture in bug-hunt-cycle29 now
  carries an explicit 30s timeout instead of Bun's 5s
  default, since its two full chatTurn passes (failed
  boundary write, then the resumed repair dispatch)
  legitimately exceed that default under load. The change
  is test-only and no assertion was weakened. With it, the
  suite slices this round have covered all 448 bun test
  files (union across HEADs); the only remaining red is
  the external-owned audit-ops-a-uninstall. Version 0.8 was released on
  2026-12-28, H83-14 live Chrome proof is
  still UNPROVEN, and the external patches are still
  awaited; no flawless, zero-bug or live Windows proof
  claim is made.
- Sprint 86 wave2 residuals: checkpoint save conflicts now
  carry exact monitor precision — a sequence that does not
  advance by exactly one, an in-place identity rewrite, a
  disallowed phase transition and a mutation of a terminal
  checkpoint each refuse with inner stage `checkpoint-cas`
  and a next step naming the safe route (re-read and
  re-decide, create a new linked checkpoint, reconcile from
  tab evidence, or start a new checkpoint), never forcing a
  stale write over newer resume state. The wave2 checkpoint
  fuzz batteries, which do real fsync store IO per cycle,
  carry an explicit 120s store-IO patience bound instead of
  the former 25-30s bounds or Bun's 5s default; no assertion
  was weakened or dropped. Version 0.8 was released on 2026-12-28,
  and H83-14 live Chrome proof remains unproven; no
  zero-bug, flawless or live-proof claim is made.
- Sprint 86 suiteslice11 wave2/e2e test-contract alignment:
  the wave2 identity fuzz now follows the closed identity
  taxonomy — the six non-Arena/non-DeepSeek sites carry
  mode chat-or-null and modality text-or-null, with a
  provider dimension only for G4F, and invented
  mode/modality/provider dimensions fail coded
  `INVALID_MODEL_IDENTITY` instead of minting a second
  identity for the same catalogue row, while the dimensions
  that exist still separate ids. The tool-loop guard test
  follows H82-3: a corrected call after a repeated error is
  allowed through as the heeded guidance, while repeating
  the call that already produced the repeated error is
  guided. The e2e contract asserts the precise no-retry
  casing the producers emit ("No automatic retry was
  sent", with per-site "Also, no ..." guidance accepted
  where that is the exact producer wording).
- Docs current-status dates refreshed to 2026-12-27: the
  READINESS and COMPLETION-PLAN current framing no longer
  carries 2026-12-22, the 2026-12-22 validation counts are
  labelled a historical checkpoint rather than current
  totals, and the INSTALL-MAGPIE live-status evidence is
  labelled as dated 2026-12-21 evidence with no newer live
  proof claimed; the READINESS date pin in the
  final-accounts-lane tests moved with it. Version 0.8 was
  released on 2026-12-28; no live Windows proof is claimed.
- Test timeout budgets, final spawn/shipped-tree sweep: an audit
  of all 448 test files (4611 test calls) found the last 13
  real-process spawn and shipped-tree tests still on Bun's 5s
  default across seven test files; they now carry explicit
  budgets — 30s for the twelve single- and multi-spawn tests
  (native-host, installed-client smoke, host/CLI spawn and DSH
  fixture tests, several with 3s-10s inner deadlines already
  past the 5s default, measured 205ms-2.6s at load ~11-13 while
  lane load reached ~20-27) and 120s for the whole shipped-tree
  self-update closure walk, matching the earlier whole-tree
  scan budgets. A post-fix re-audit left 21 flags, all verified
  false positives. No assertion or scan scope was changed; only
  the honest time budget changed. Version 0.8 was released on 2026-12-28.
- Test timeout budgets, remaining scans and spawns: the rest of
  the proven-slow whole-tree scan and multi-spawn tests across
  twelve test files now carry explicit budgets instead of Bun's
  5s default — 120s for the whole test-tree and bug-monitor
  coverage scans, 90s for the H21-3 preflight CLI test (two real
  CLI processes, each spawn allowed 30s; measured timeout at
  5161ms under lane load), and 30s for the remaining tree walks
  and real-process spawn tests (node startup alone measured
  0.9-2.4s per spawn at load ~5, and several spawn timeouts of
  10s already exceeded the 5s test default). The H21-8
  `MAXROUTER_UI_SHARD` and T10 build-version spawn tests, which
  timed out at the 5s default under lane load ~12, carry an
  explicit 60s budget, past the 30s spawn timeout H21-8 allows
  its real node process. No assertion, scan scope or allowlist
  was weakened; only the honest time budget changed.
- Docs gate build step: the docs-only CI gate installs with
  `--ignore-scripts`, which also skips this package's `prepare`
  build, so `dist/` did not exist when `test/package.test.mjs`
  asserted every `files` entry is on disk and the gate failed
  for every docs-only PR regardless of content (reproduced
  locally in a fresh worktree: 20 pass / 1 fail, the `dist`
  entry). The gate now runs `npm run build` explicitly (pinned
  TypeScript only, still no dependency scripts), and the
  CI-truth test pins that step before the package test. The
  companion fresh-worktree failure, missing `playwright-core`,
  is environment-only: every CI job running that test installs
  dependencies first, and the error names the missing package
  exactly. No assertion was weakened and no skip was added.
- Test timeout budgets: the whole-tree scan tests (legacy-purge,
  private-ids and project-language) and the skip-budget test-tree
  scan now carry an explicit 120s budget, and the invariants and
  monitor-precision-guard source scans an explicit 30s budget,
  instead of Bun's 5s default. The whole-tree scans measurably
  exceeded that default under parallel-lane load (private-ids
  measured 82.8s, legacy-purge over 30s, skip-budget timed out at
  5195ms), while the two source scans measured up to 2.5s, half
  the default. No assertion or scan scope was weakened; only the
  honest time budget changed.
- Follow-up mediums: `BROWSER_HOST_TURN_TIMEOUT` names a
  sub-second or non-whole-second active budget and shared
  human-challenge pause exactly in milliseconds instead of
  rounding them (a 10ms budget no longer reads as `0s`);
  whole-second budgets keep their seconds naming. The DeepSeek
  challenge-clearance race regression passes a separate host
  deadline while keeping the 10ms post-submit observation bound,
  mirroring the runtime, so synthetic prep duration no longer
  races the verdict, and proves the turn dispatched exactly once
  before the challenge verdict.
- Sprint 86 whole-project completion (one lane per section, hunter
  frozen for new slices): every recorded finding series was
  re-verified against current code and fixed in place or closed
  already-fixed/duplicate with evidence, followed by residual
  follow-up lanes. Live Windows proof remains owed after updating
  from GitHub; nothing below claims it, a release, or zero bugs.
- Sprint 86 drivers/sites: DeepSeek stop/voice send proof and
  ancestor-disabled, inert or aria-hidden Send controls are
  excluded rather than stamped; weak-history foreign answers and
  substring New Chat history clicks no longer bind a turn; exact
  duplicate picker rows refuse catalogue-ambiguous instead of
  collapsing, popover/invoker actions use native activation, and
  catalogue stability/scope claims, badge bounds, Duck/Gemma scope
  and candidate picker locators are exact. Arena catalogue,
  lifecycle, fresh-chat and shared-driver proofs hold, discovery
  restores the Mode/Modality surface it borrowed, Arena turns
  serialize per profile, picker scope and content stamps are
  precise, and model-identity eligibility,
  placeholder and decoder bounds fail closed. A mapping verdict
  is no longer masked by a generic failure.
- Sprint 86 extension: routine ops no longer steal tab/window
  focus and new managed tabs open inactive (Connect and sign-in
  still surface the tab); a stale content script after an
  extension update refuses proven-not-dispatched at
  `content-script-orphaned`, with tab identity re-proved after
  the version probe; picker, gate, shadow-DOM, attachment and
  fresh-proof checks are deadline- and size-bounded, and
  update-apply guards refuse unsafe applies with exact verdicts.
- Sprint 86 monitor/doctor precision: the inner-stage vocabulary
  (278 stages, including auth and tool-choice stages) is mirrored
  identically in all six layers; the bug monitor quarantines
  oversized/corrupt timelines, dedupes, takes verdicts only from
  real site-health successes, no longer counts cancelled
  operations as failures, and only a later resolving success of
  the same operation supersedes an open hang start.
  `EXISTING_BROWSER_EXTENSION_ID_MISMATCH` classifies as a
  pre-dispatch bridge failure naming the exact next step, doctor
  and CLI guidance names exact why/where/innerStage/next step per
  code (including `ACCOUNT_DISABLED`, which is no longer masked
  generic), and unsupported-site doctor warnings name the inner
  stage once, and the internal `BROWSER_NETWORK_AMBIGUOUS`
  sentinel classifies as network if it ever rides a monitor
  particle.
- Sprint 86 runtime/provider dispatch truth: queue, lease,
  dispose and checkpoint bounds hold; proven-not-dispatched
  evidence (including a proven undelivered send click) keeps its
  exact truth and next step instead of being upgraded or masked,
  while dispatched/uncertain turns keep do-not-resend guidance.
  Preflight uses the catalogue the turn resolved its model from,
  restart reconcile binds a landed first-turn answer by prompt
  hash, a repair item proven never dispatched no longer strands
  or merges to uncertain, sentence-led explanatory examples no
  longer read as fake completion, tool claims require positive
  named evidence, forged catalogue scope fails closed, and the
  legacy request-body chunk join, turn-deadline cap and monotonic
  clock are bounded.
- Sprint 86 accounts: account/profile binding, resurrection,
  scope, lock claim protocols and precision guards are
  identity-checked; Arena pages are profile-bound, legacy
  reconnect reuse and bound revalidation are exact, and claims
  are released on the paths that took them.
- Sprint 86 hosts/MCP/DSH: native host frame, exit and busy
  bounds and the MCP result/transport boundary are bounded and
  honesty-coherent (including reply FIN handling, desync quiesce
  proof and MCP `toolChoice`); the OpenCode 2.x claim race can no
  longer dispatch one turn through sibling providers, DSH
  dispatch truth and the ui3 route account projection are exact,
  and claim-link lock reclaim, bounded CDP steps and the
  foreign-origin navigation gate fail closed.
- Sprint 86 tests/CI: test, CI and docs truth checks and release
  token isolation were tightened, the skip budget was recounted
  (50 to 53, with reasons), static guards keep repo text
  English-only and the legacy root name single-defined, CLI/MCP
  spawn tests are isolated with honest budgets, and stale lane
  fixtures were aligned with the intentional behaviors they
  predated, with the changing commit cited at each site.
- Sprint 86 docs accuracy: README, QUICKSTART and the install,
  existing-browser, readiness, testing, completion-plan and
  seven-site docs now state the current version and
  latest-release status consistently; at the 2026-12-28 release
  flip they were updated to latest release 0.8, and the 0.8
  changelog heading is dated 2026-12-28.
- Sprint 86 tests/CI release hardening: the private-ids and
  legacy-purge allowances are exact value/file lists instead of
  shape-based, with wider scan coverage, so a new private
  identifier or legacy name cannot slip through an allowance;
  a regression test cross-checks the release workflow's
  required checks against the job names CI actually produces;
  and the release workflow validates the SBOM (CycloneDX shape,
  package identity and version, components, no local paths or
  credentials) and requires the release title to equal the tag
  exactly before assets attach.
- Sprint 86 follow-up dispatch precision: an Arena collect
  verdict keeps its exact next step across the dispatch
  boundary instead of dropping it in the wrapper; the final
  send gate re-proves the conversation is not busy after the
  model preserve-check, so a generation starting during that
  check refuses instead of dispatching; and a DSH stop/repair
  guard refusal surfaces its exact guard code before the
  result-shape kind check, which now judges only emittable
  actions. Stale cycle and driver fixtures were aligned with
  the intentional behaviors they predated, with safety
  assertions kept or strengthened.
- Sprint 86 runtime2 follow-up test isolation and doctor
  precision: synthetic chat-turn roundtrip and
  checkpoint-restart fixtures now use a no-op bug-monitor sink
  instead of appending to the real shared bug-monitor timeline
  under its cross-process lock, so parallel lanes cannot stall
  those synthetic turns past their budgets; monitor recording
  itself remains covered by the bug-monitor tests. The same
  fixtures keep the product-default total turn budget instead
  of shrinking it to the observation bound, with per-test
  bounds leaving load headroom for multi-send and restart
  sequences. Doctor regression coverage now asserts that
  unsupported-site warnings name the inner stage exactly once
  (never a duplicated "Inner stage:" sentence), and the README
  states the same.
- Sprint 86 extension MV3 worker keepalive (H83-14
  mitigation): while accepted site work or a self-update
  request is pending, the extension worker makes one bounded
  no-op `chrome.runtime.getPlatformInfo` call every 20 seconds
  to reset Chrome's MV3 idle timer, because chat operations
  may run up to 600 seconds and a self-update apply up to
  1800 seconds while the native port, queues, dedupe/tombstone
  records and tab pins live only in worker memory, with no
  storage, alarms or offscreen permission added. The interval
  clears when the last hold releases, so an idle worker still
  terminates normally. This is mitigation, not proof: H83-14
  remains UNPROVEN in live Chrome until survival of a full
  long operation is measured on a real browser, and 0.8 was
  released on 2026-12-28.

- Bug hunt cycle 83 provider fixes (H82-1, H82-6): a per-account
  host entry under `existingBrowser: true` no longer falls back to
  the isolated runtime on authorize — both connect methods refuse
  before any runtime authorize with
  `EXISTING_BROWSER_ACCOUNT_UNSUPPORTED` (inner stage
  `account-mode`, exact next step: sign in manually in the website
  tab in your already-open browser via the main entry, or set
  `existingBrowser: false` for account profiles), offer no cookie
  prompt, import nothing, and record the refusal in the bug monitor
  at the exact `connect-open`/`cookie-paste` stage. The Arena
  routing sanitizer now forwards only the announcement shapes the
  Arena producers actually generate (known section ids, the
  router's closed reason set, target/action/substitution coherent);
  arbitrary directive prose after an "Arena section switch:" prefix
  drops the whole routing record instead of crossing to host faces
  beside `dispatchAllowed: true`.
- Bug hunt cycle 82 host/account fixes (H81-14, H81-15, H81-16):
  an unnamed OpenCode 2.x `http.request` event fired through
  every provider hook no longer dispatches the same primary
  turn through every live provider — the first hook claims the
  event synchronously, later hooks await that handling, a live
  provider may take over a provably-undispatched
  closed/auxiliary claim, and an event later naming one
  provider after a sibling dispatched it unnamed answers the
  coded 502 `provider-identity-conflict`
  (`dispatch_attempted: null`, `automatic_retry: false`)
  instead of a second dispatch or the sibling's reply. AI SDK
  options claimed by a MaxRouter provider and then reused
  naming a foreign provider restore their exact pre-wrap
  fetch/API key/retry count and drop the claim (fail-closed
  conflict refusal with no snapshot), so a foreign turn never
  dispatches through a MaxRouter loader, while a sibling-named
  event still re-wraps to its owner. Account removal forgets
  the migrated account's legacy connection pointer before the
  registry removal commits, after the active-account refusal
  check, so a forget failure (exact code, `innerStage`
  `account-remove-forget-connection`, next step) removes
  nothing instead of leaving a pointer that resurrects the
  removed account on the next legacy merge.
- Bug hunt cycle 80 DeepSeek/selector-map fixes (H79-4, H79-6):
  the DeepSeek composer fill re-proves the full surface
  (origin, gate, mode, busy, answer count, thread identity,
  held draft) immediately before filling and re-proves exact
  origin, the pinned thread, the unique editable composer and
  the held draft atomically in the same in-page tick as the
  mutation, so a tab that navigated foreign or switched thread
  after the proven scan never receives the prompt in its
  composer; and Playwright engine selectors (`text=`, `role=`,
  `xpath=`, `css=`/`id=`/`data-testid=` and sibling engines,
  `internal:*`, bare `//` XPath, `>>` chaining including
  `nth=0`, and regex text pseudos) refuse at the `selector-map`
  stage in every configuration layer instead of bypassing the
  duplicate/alias gate that keeps a discovery click off Send.
  Documented CSS, including the reviewed quoted `:has-text(...)`
  form, is unchanged.
- Bug hunt cycle 79 runtime fixes (H78-1, H78-2, H78-3):
  parallel-probe reconcile no longer clears the uncertain guard
  on an exact composer draft (or an error banner beside one)
  without a positive binding — thread-history verified from the
  entry's prior answer hashes, prompt-echo or user-turn — and a
  binding conflict is never outvoted by the draft; unbound and
  conflicting drafts refuse precisely at
  `reconcile-unbound-draft` / `reconcile-conflict-draft` with
  do-not-resend guidance. Every runtime uncertain-guard clear
  now passes its reconciled entry, so a same-scope guard
  belonging to another entry is never cleared in its place, and
  a clear that leaves same-scope guards behind records the exact
  why/where/innerStage/nextStep diagnostic. A completed
  checkpoint with a recorded answer refuses an exact retry at
  `checkpoint-completed-exact-retry` (dispatched, no automatic
  retry) instead of being superseded into a fresh dispatchable
  checkpoint that resends the landed turn; a live internal
  state machine, a deliberate model change, a new deliberate
  message and a fresh transcript reusing the key still
  supersede parent-linked.
- Bug hunt cycle 79 provider/ACL fixes (H78-4, H78-9): provider
  guidance beside a dispatched/uncertain stamp no longer survives
  in its "nothing was sent ... and retry", bare "then retry",
  "send it again", "send a new message" or "nothing was
  clicked/edited/opened or dispatched" forms, a resend-inviting
  producer next step is not appended beside the do-not-resend
  replacement, and the network/invisible-captcha early returns
  yield to dispatch truth (negated safety wording and the
  checkpoint-resume codes keep their precise guidance, with the
  exact inner stage and reconcile next step named); and the
  icacls ACL fallback treats WDAC (change permissions), WO (take
  ownership) and MA (maximum allowed) grants as write-class
  takeover grants instead of dropping them, with any rights token
  outside the closed icacls vocabulary failing closed instead of
  being silently dropped.
- Bug hunt cycle 78 CLI/monitor fixes (H77-2, H77-3, H77-4): the
  CLI error face and the bug monitor now share one
  dispatch-evidence reader, so structural proof (busy/answer/
  completion stage or phase, landed step outcome, stall shape,
  counted chat requests/answers, a completed or repairing tool
  loop) and nested bugContext/toolLoop/repair-tally evidence
  defeat a stale not-dispatched claim in both layers with
  do-not-resend guidance naming why, where, the inner stage and
  the next step; and unstamped post-dispatch-possible codes
  (UI timeout, login required, session capacity, rate limited,
  untrusted bridge) name the unknown dispatch state instead of
  asserting nothing was sent, while a proven not-dispatched
  stamp keeps the exact mapped guidance.


- Bug hunt cycle 78 host fix (H77-1): a conflicting OpenCode 2.x
  event naming a MaxRouter provider beside another provider no
  longer escapes the paths beside `http.request`. The retry hook
  now vetoes it (live or disposed) instead of treating it as purely
  foreign and letting the host resend a turn another hook may
  already have dispatched; the title hook answers it locally
  instead of falling through to a network title request against
  the `.invalid` dummy base; and the AI SDK wrap claims the options
  (`:conflict`, placeholder key, SDK retries disabled) with a fetch
  answering the same coded 502 `provider-identity-conflict`
  (`dispatch_attempted: null`, `automatic_retry: false`) instead of
  leaving the SDK network fetch enabled. No path claims the turn
  was not dispatched, a purely foreign event stays untouched, an
  unnamed event from a dead provider stays inert for a live
  sibling, and a later event naming exactly one provider re-wraps
  over a conflict claim.
- Bug hunt cycle 78 cookies/accounts fixes (H77-5, H77-6, H77-10):
  a malformed/truncated Netscape cookies.txt line now fails the
  whole paste closed with the exact code, rule, row, inner stage
  and next step before any browser mutation, instead of being
  silently skipped while the surviving rows cleared and replaced
  the existing session; a DevTools cookie row with a non-empty
  Partition Key column refuses/drops exactly as a partitioned
  cookie instead of importing unpartitioned with widened scope;
  and an account operation's abort signal is re-checked at the
  registry rename commit boundary and again before profile
  deletion, so a cancelled operation mutates nothing and a
  cancellation after the slot commit retains the profile exactly
  instead of deleting it.

- Bug hunt cycle 77 content/Arena fixes (H76-1, H76-2, H76-3, H76-4,
  H76-5): a pre-send failure now clears the exact staged prompt from
  the filled composer and every live remounted candidate and proves
  it absent, or upgrades the verdict to uncertain do-not-resend, so
  no not-sent stamp sits beside a live staged prompt; the attachment
  guard walks open shadow roots, so a staged shadow-DOM attachment
  refuses exactly instead of riding along unseen; an Arena answer
  must stay silent for the full completion window, so a paused
  stream is never delivered as a complete partial; a late-landing
  Arena section activation blocks dispatch eligibility until it
  settles and the live section/model is re-verified, so abandon plus
  re-guard can no longer launder a stale activation; and stacked
  capability-suffix labels strip in bounded linear time instead of
  blocking the event loop.

- Bug hunt cycle 76 stall/conversation fixes (H75-1, H75-2, H75-3,
  H75-5, H75-6): exact-draft reconcile now requires positive binding
  (thread history, prompt echo or user turn) before clearing
  uncertainty, so a foreign thread can no longer clear it; an
  expected-answer count below the recorded history refuses exactly
  instead of serving an old answer as landed; a same-site switch
  that would evict its own parent checkpoint refuses with the exact
  capacity cause instead of losing both; a near-match completion
  clears exactly its own uncertain guard so no continuation claims
  under it; and every awaited tab close is bounded, so claim
  eviction can never hang on a stuck page close.

- Bug hunt cycle 75 monitor fixes (H74-1, H74-4, H74-5, H74-6):
  structural dispatch evidence (busy/answer/completion stages,
  counts, saw-busy, completed tool loops) now wins over a stale
  not-dispatched stamp in the bug monitor, so guidance stays
  do-not-resend with the exact cause, inner stage and next step;
  an uncertain turn resolves only by a later success on the same
  turn, never a foreign one; detail-code-only profile-delete and
  uninstall failures file as failed/blocked with their exact code
  instead of succeeded; and a success claim carrying contradictory
  blocking evidence (login wall, challenge, Terms, quota, failed
  step) is never reported working.

- Bug hunt cycle 75 CLI error fixes (H74-2, H74-3): a
  `BROWSER_RESPONSE_TOO_LARGE` failure now reads dispatched from
  the code alone (its producers fire only over a completed answer,
  so the turn landed) and unstamped `BROWSER_RESPONSE_INVALID`,
  `BROWSER_SITE_ERROR` and `EXISTING_BROWSER_CLIENT_GONE` read
  dispatch-unknown, each with its exact inner stage
  (`answer-size`, `reply-shape`, `site-error`, `runtime-disposed`),
  why, and a check-the-site-tab / do-not-resend next step instead
  of the caller's generic try-again line; only a proven
  not-dispatched stamp keeps the mapped retry guidance. The CLI
  dispatch merge now also reads repair/chat tallies
  (`guardRepairs`/`markerRepairs`/`ackRepairs`/`repairCount`/
  `chatRequests`), a repair stage/kind, an uncertain outcome in
  any bag, three-deep toolLoop bags, and a bag shared as both
  retry and detail as send evidence, so a stale not-dispatched
  stamp beside them can no longer print try-again guidance for a
  turn that may already have landed.

- Bug hunt cycle 74 host fixes (H73-1, H73-2): an OpenCode 2.x
  `http.request` event naming this provider beside another provider
  is no longer treated as purely foreign and returned with
  `event.response` unset (which let the host dispatch a real network
  request to the `.invalid` dummy base); it now substitutes a coded
  502 at inner stage `provider-identity-conflict` with
  `dispatch_attempted: null` (another hook may already have
  dispatched it), `automatic_retry: false`, an exact next step, and
  no echo of the conflicting provider IDs. No throw or non-Response
  path in that hook leaves the response unset either, while a purely
  foreign event stays untouched. Model projection now merges router
  evidence (label, fullName, name, value, `router` /
  `orchestratorChosen` flags, `kind`) from every container a row
  carries — identity, scope, modelIdentity and the entry — so benign
  identity fields can no longer mask router evidence beside them and
  mint a fabricated named L4 tool-eligible model; malformed or
  conflicting evidence fails closed.
- Bug hunt cycle 74 self-update fix (H73-3): package closure
  now also proves every worker-script helper load
  (`importScripts`, every argument), import-map entry in a
  shipped page (including scopes; an unparseable map or a
  non-URL value refuses), and `Worker`/`SharedWorker`
  constructor script reference (URL-constructor wrapper
  included) before any install file is touched. Static
  string forms must resolve exactly to a shipped file
  (bare names beside the loading file, root-relative names
  at the extension root), an interpolated template is proven
  from its static prefix/suffix bound, and a concatenation
  with a non-literal part refuses fail-closed naming the
  exact bound at inner stage `package-validate`, with the
  previous version byte-for-byte intact. Previously a
  truncated release missing such a helper, mapped module or
  worker script applied and the removal step deleted the old
  copy.
- Bug hunt cycle 74 registry-lock fix (H73-4): connection, account
  and model-test-claim registry locks are now published atomically
  complete (owner record written to a candidate file, then
  hard-linked into place), so acquisition itself can no longer
  strand an empty/corrupt lock. A stranded empty/corrupt lock from
  an older build is reclaimed automatically past the 60-minute
  hard-stale bound instead of bricking every later registry write;
  younger, live, unreadable or untrusted locks stay fail-closed
  with exact code, inner stage (`registry-lock-held` /
  `registry-lock-corrupt` / `registry-lock-untrusted` /
  `registry-lock-create`, in every error-stage enumeration) and
  next step.
- Bug hunt cycle 73 Arena fixes (H72-3, H72-4): a continuation
  answer is no longer served on matching history/attribution and a
  cleared composer alone — every Arena answer needs dispatch-bound
  evidence (busy/streaming beside both identity pins, or a prompt
  echo newly visible after dispatch; composer-clear counts on a
  fresh turn only), and a foreign/manual answer landing in the
  proven thread fails dispatched `conflict-thread-unproven`, never
  served or resent. An abort during the challenge pause or the
  post-dispatch completion wait, and origin drift in either wait,
  now surface promptly with exact code, inner stage
  (`gate-challenge` / `arena-uncertain-turn` / `turn-snapshot` /
  `origin-mismatch`), dispatched truth and next step instead of
  being swallowed by the snapshot retry until the
  deadline/challenge pool; only transient snapshot read failures
  retry inside the bound, and the last one's code/stage rides the
  deadline verdict.
- Bug hunt cycle 73 content fix (H72-1): the Arena @mention
  (Side-by-Side) guard now runs before any mutating click —
  discovery/chat entry, Mode/Modality switches, picker
  filter/trigger, model-row selection and the fresh/new-chat
  click — instead of after Mode/Modality preparation, where a
  surface reset could destroy the chip, the user's draft and
  their Side-by-Side state with no restore, or vanish the chip
  and let the turn dispatch. A pre-click refusal is proven
  not-dispatched at the new `arena-mention-chip-precheck` inner
  stage (propagated through every error-stage enumeration and
  the bug monitor: owner-choice-required, clear the @mention /
  choose the section or model manually, then retry) with zero
  clicks; a chip appearing during fill still refuses at
  `arena-mention-chip`.

- Bug hunt cycle 73 extension fix (H72-2): pinned-tab thread proof
  now judges the effective URL (`pendingUrl` wins), so a tab still
  navigating to a personal/foreign thread is never dispatched into;
  fresh/discovery replaces such a tab, a continuation refuses proven
  not-dispatched at `pinned-thread-drift`, and a tab still settling
  refuses at the new `pinned-tab-navigating` inner stage (propagated
  through every error-stage enumeration and the bug monitor) instead
  of dispatching into a document being replaced.
- Bug hunt cycle 72 core fixes (H71-1, H71-2, H71-3, H71-4,
  H71-5, H71-11): a stale challenge-stall persist from an earlier
  turn can no longer overwrite the next turn's dispatch-pending or
  paused/not-dispatched record — generation, checkpoint identity,
  lineage keys and dispatch count are captured at signal time and a
  stale persist is an exact recorded no-op. Explicit uncertain
  dispatch truth now propagates through the provider as structured
  `dispatch_attempted: null`, `dispatch_state: "uncertain"`,
  `automatic_retry: false` with exact inner stage and do-not-resend
  next step, and guidance never invites resend beside a dispatched
  or uncertain stamp. Tool opt-ins are re-read live, so the
  documented delete-entry-plus-refresh revoke takes effect without
  restart. Repair templates emit recognizable typed placeholder
  sentinels that are refused if sent verbatim, instead of typed
  example values indistinguishable from meant arguments, and
  dispatched tool arguments keep the model's own serialization
  (integer-like key order, number spellings, escapes). Keyless
  compaction rollover only inherits a checkpoint with lineage proof
  to the same conversation; a foreign checkpoint is ignored exactly
  and never adopted, superseded or blocking.

- Bug hunt cycle 71 bundle/guidance fixes (H70-1, H70-2, H70-3,
  H70-4, H70-5): the default bug-bundle target now gets the same
  genuine-bundle proof as an explicit `--out`, so an existing
  non-bundle file there is refused untouched instead of silently
  overwritten; the output parent directory's identity and the
  protected-file proof are re-verified after collection and at
  the rename boundary, so a swapped parent can never receive the
  bundle as a live config file. Diagnostics refuses reserved
  site stems (`maxrouter-bugs` and kin) that would overwrite the
  bug-monitor timeline. Uncertain-family CLI/MCP error codes and
  counted sends in `bugContext.toolLoop` now always carry exact
  do-not-resend guidance, and a codeless chat failure/cancel with
  unknown dispatch files retry safety `unknown` with
  `do-not-resend-check-site-tab`, never manual retry beside a
  possibly-sent message.

- Bug hunt cycle 70 thread/draft fixes (H69-1, H69-2, H69-3,
  H69-6): an uncertain fresh/root turn never records the thread
  the tab happened to land on as continuable — only the exact
  pre-dispatch proven managed identity is recorded, so a later
  turn refuses not-dispatched at `pinned-thread-drift` instead of
  dispatching into a personal thread. Uncertain-turn dedupe
  tombstones are no longer evicted by unrelated op volume: they
  expire only by time (24 hours), and past a hard cap new chat
  work refuses not-dispatched at `queue-capacity` rather than
  forgetting a do-not-resend record. Before a fresh/new-chat
  click on Duck/Gemma/DeepSeek (and Arena), any rival editable
  holding user text refuses not-dispatched at `fresh-chat-draft`
  with zero clicks, so a draft beside the composer is never
  destroyed. Contenteditable fill proves focus/selection inside
  the intended composer before writing; focus proven on a rival
  editor refuses not-dispatched at `composer-identity` with the
  rival content untouched.

- Bug hunt cycle 70 setup/self-update fixes (H69-8, H69-9):
  existing-browser setup now requires the extension manifest key
  to equal the pinned MaxRouter identity key exactly — a missing
  or foreign key refuses before any write at `setup-validate`
  instead of installing a bridge for an extension ID that could
  never connect. Self-update writes an apply journal before the
  first install file is replaced and clears it only after the
  complete apply verifies (or a rollback fully restores the prior
  install), so a crash mid-apply leaves a mixed install the check
  reports as `SELF_UPDATE_INCOMPLETE_APPLY` at inner stage
  `update-apply` (bug monitor: `update-failed`,
  `repair-update-manually`), never up-to-date; Update now repairs
  it by re-applying the complete release.

- Bug hunt cycle 69 click/gate/dispatch fixes (H68-1, H68-2,
  H68-3, H68-4, H68-6, H68-8, H68-9): content clicks respect
  native form/link semantics — discovery can no longer
  submit/reset a user draft or navigate via a link, a
  fieldset-disabled Send is never a candidate, and refusals are
  proven not-dispatched at `click-native-action` (a proven Send
  submitting its own same-origin chat form and a validated
  same-origin New Chat link stay allowed). Native `<dialog>`
  surfaces join every gate scan, and an open blocking modal
  refuses at `gate-dialog` instead of sending past Terms or a
  challenge. DeepSeek toggle state reads explicit
  `aria-pressed`/`aria-checked`/`checked` before styling, so a
  user toggle is never flipped on outline evidence alone.
  Arena mutating evaluates re-check abort/deadline immediately
  before mutation and carry a page-side gate, so an aborted
  click/fill cannot land late; abort after release is stamped
  uncertain do-not-resend. Arena Send/New Chat re-proof compares
  the exact draft value and composer identity atomically with
  the click. A challenge/login gate beside a landed or unproven
  answer is uncertain/reconcile-only, never not-dispatched
  inviting a resend. A bare top-level `section` or section hint
  never launders into an explicit owner choice.

- Bug hunt cycle 68 foreign-thread/security/confinement fixes
  (H67-1, H67-2, H67-3, H67-4, H67-7, H67-8): a managed tab
  already showing an unproven thread refuses a non-fresh chat
  not-dispatched at `pinned-thread-drift` (fresh/discovery
  replaces the tab instead of clicking inside that thread), and a
  turn landing on a different thread than it dispatched into is
  `BROWSER_TURN_UNCERTAIN` do-not-resend — the foreign text is
  never served and the proven record stands. Setup accepts only
  the exact reviewed extension permission set (dangerous extras
  such as cookies/debugger/`<all_urls>` refuse with nothing
  written). Self-update protected-directory guards
  (`node_modules`, `.git`) fold case on every path, and the HTML
  closure requires unquoted `src`/`href` and `srcset` candidates
  to ship. Windows path confinement never erases a `.. ` parent
  segment; ambiguous all-dots/spaces segments refuse precisely
  instead of being guessed (PowerShell twin mirrored, execution
  NOT_RUN on Linux).

- Bug hunt cycle 67 checkpoint/bundle fixes (H66-1, H66-3,
  H66-9): expired internal-resume checkpoint evidence is never
  pruned and its lookup refuses precisely with do-not-resend
  guidance instead of allowing a duplicate send; the bug bundle
  screens secret-shaped projected values while keeping exact
  why/where/innerStage/next-step diagnosis, and ships only a
  verified-consistent snapshot (exact unstable-snapshot failure
  instead of torn evidence).

- Bug hunt cycle 67 claim-persist fix (H66-2): the durable
  model-test claim file now merges through the same latch-aware
  claim-store merge as memory instead of whole-claim replace by
  `updatedAt`, so a divergent process persisting a pre-failure
  snapshot with a later lower-tier refresh can no longer erase a
  recorded L4 marker failure or resurrect the superseded L4/L5
  tiers as a live tool claim; only an L4 pass recorded strictly
  after the failure clears the latch, on disk exactly as in memory.

- Bug hunt cycle 67 model/Arena identity fixes (H65-5, H65-2):
  the model-label fast path no longer ignores an open picker's
  checked state — a checked row contradicting the trigger label
  refuses a preserve check not-dispatched at
  `conflict-model-unproven` (checked union proven over the whole
  window space) and makes a fresh selection click the exact
  target row and re-prove the label, instead of accepting the
  wrong model as current. Arena fresh-turn activity evidence no
  longer rests on a single identity pin: busy/streaming beside a
  reused composer in a foreign thread (or the generic fresh path
  beside a foreign composer) earns nothing, while the genuine
  turn that remounts the composer and lands on its conversation
  URL before the first poll serves on prompt echo sampled beside
  busy/streaming on the exact composer+URL pair that answers.

- Bug hunt cycle 66 Arena origin/composer fixes (H65-1, H65-8):
  the Arena origin is re-proven before every page evaluate and
  Escape press and atomically inside the page-side evaluate, so
  a tab that navigates off arena.ai after a snapshot receives no
  click or fill (exact origin-mismatch refusal, nothing
  dispatched) instead of leaking the prompt to a foreign site.
  The mutating-entry guard now refuses when the composer is
  duplicated or missing, where draft/attachment readings are
  unproven, instead of failing open over a possibly foreign
  draft or attachment; Send/New Chat re-prove the unique
  composer atomically in the click evaluate.

- Bug hunt cycle 66 content fixes (H65-6, H65-7): an Arena decoy
  textbox whose name merely starts with "Ask anything" no longer
  wins composer choice over the real composer, and a rival textbox
  holding a user draft or staged attachment fails closed
  not-dispatched at the `composer` stage with every draft
  untouched. An attachment chip rendered as a sibling of the
  composer form is now seen by the composer guard and refused at
  `composer-attachment`, never sent unseen with the prompt;
  answer-history chips stay out of scope.

- Bug hunt cycle 66 DeepSeek fixes (H65-3, H65-4): a
  continuation answer now needs the same dispatch-bound
  evidence as a fresh turn (prompt echo newly visible beyond
  the baseline, or a busy generation observed on the exact
  thread), so a foreign same-thread generation beside matching
  prior history is refused dispatched/do-not-resend instead of
  served. A fresh turn pins the opaque URL key before the
  Send click as well as the pathname, so switching into a
  foreign user-only thread sharing the fresh pathname fails
  closed not-dispatched with zero clicks; a scan dropping the
  pinned pathname/URL key is unproven identity, not a pass.

- Bug hunt cycle 65 extension/self-update/uninstall fixes
  (H63-1, H63-2, H63-3, H63-5, H63-7, H63-8, H63-9): a
  pinned tab that no longer shows the proven thread refuses
  continuation/discovery as pinned-thread-drift instead of
  dispatching into a personal thread, and an off-origin pin
  past its grace is dropped with exact pinned-tab-off-origin
  guidance instead of bricking as a false login. Covered,
  aria-hidden, offscreen or clipped controls are never
  clicked or filled (click-obstructed/composer-obstructed,
  proven not-dispatched), and an attachment chip whose
  filename contains spaces is seen by the composer guard.
  Self-update refuses a package whose dynamic import builds
  its specifier by concatenating a literal with a non-literal
  part (old install untouched), and backup pruning deletes
  only backups MaxRouter provably created. Uninstall
  ownership proof now covers the whole tree that would be
  deleted, so a foreign nested file refuses with its exact
  path instead of being removed.

- Bug hunt cycle 63 runtime/stall/provider/precision fixes
  (H62-1..H62-9, plus homoglyph router labels, latestBySite
  ordering and bug-bundle doctor guidance): an agent-only
  durable checkpoint is findable again after restart and
  keyless trackers are bound to the exact transcript and
  model, parallel-probe and site-refused reconciles only
  clear an uncertain guard on a bound answer or refusal
  (foreign or surplus evidence stays uncertain with exact
  do-not-resend guidance), and a managed conversation id
  can no longer bypass the repair-exhaustion guard.
  Router evidence in any label field caps a row below
  tool-eligible levels and contradictory evidence fails
  closed, a stale claim-store write cannot resurrect a
  level-4 claim after a marker failure, and homoglyph
  router labels are tool-ineligible. Proven-dispatched
  failures never advise a plain retry, a reconcile queue
  timeout reports dispatch unknown instead of
  not-dispatched, and a zero-send or dispatch-uncertain
  success no longer resolves a failure to working.

- Bug hunt cycle 62 driver/UI/identity fixes (H61-1..H61-6):
  an uncertain Arena turn can no longer be laundered into a
  resendable state by resume, switchTo or abandon (exact
  do-not-resend refusal, dispatch stays unknown), and a
  DeepSeek fresh-turn busy proof must be bound to the exact
  thread so a foreign thread's answer is never served.
  Fresh-chat now fails closed when the composer cannot be
  resolved instead of silently destroying a hidden draft or
  attachment, and a composer identity stamp failure fails
  closed so a mid-turn account/thread switch cannot go
  invisible. Selector-map duplicate/alias checks judge the
  target compound under pattern, case and descendant
  spelling, so a Send/composer control cannot alias as a
  discovery control, and capability-suffix spacing or
  punctuation variants can no longer hide an Arena router
  identity behind a named tool-eligible claim.

- Bug hunt cycle 61 bridge/host fixes (H60-1..H60-3,
  H60-15, H60-16): a bridge refusal proven to happen before
  the command reached the wire now carries its
  proven-not-dispatched stamp end to end (unknown dispatch
  still stays unknown with do-not-resend guidance), and a
  foreign close can no longer tombstone the owner's queued
  or in-flight first turn. Sibling OpenCode providers no
  longer strip each other's scope identity or steal the
  first provider's aisdk claim. Arena model labels are
  classified for router/tool policy on the full label
  before any display truncation, and the DSH host forwards
  exact next-step guidance verbatim instead of replacing
  it with generic opt-in advice.

- Bug hunt cycle 61 uninstall/self-update fixes (H60-4..H60-6):
  a default uninstall folder redirected by a symlinked/junction
  ancestor below home now needs the same MaxRouter ownership
  proof as a pinned folder before recursive deletion, instead
  of being trusted by name alone. Self-update apply re-proves
  every target immediately before writing/removing it and
  verifies the real parent folder before each rename, so a
  parent swapped for a symlink mid-apply cannot redirect
  writes or deletions outside the install folder (rollback
  attempts every step and never deletes through a swapped
  parent). The update check cache and kept SBOM are written by
  temp-file rename inside the verified state folder, so a
  planted symlink wearing their name is replaced itself and
  its target is never truncated.

- Bug hunt cycle 60 monitor/conversations/misc fixes
  (H59-1..H59-3, H59-7..H59-11): contradictory dispatch stamps
  (notDispatched beside dispatchAttempted) merge to unknown
  with do-not-resend guidance, never safe retry; a corrupt or
  out-of-order monitor timeline can no longer verdict
  "working" and carries exact timeline-integrity evidence.
  Uncertain-turn replay guards accumulate per turn and a
  stale/empty pool completion validates before clearing
  anything, so one turn can never erase another turn's guard.
  Compaction refuses instead of dropping recent unsummarized
  messages, catalogue completeness fails closed on
  router+named contradictions, Windows ACL trust fails closed
  on missing/duplicate/malformed rule evidence, and checkpoint
  answer-hash tails must be exact (truncated/absent refused).

- Bug hunt cycle 60 runtime fixes (H59-4, H59-5, H59-6): a
  cached or replayed answer re-checks the current request's
  tool policy before serving, so a recorded tool call that is
  now disabled, unlisted, forced-mismatched or schema-invalid
  (or prose where a call is now required) is refused precise
  with `cached-retry` / `reconcile-cached` inner stages instead
  of executing under the stale policy. Every landed answer —
  parallel/keyless reconciliation and checkpoint landed turns
  alike — now runs the same tool classification and agent
  guards as the primary send path; repair-classified envelopes
  and guard refusals are recorded terminally and refused with
  exact code, inner stage and next step, never pool-completed
  or persisted as final answer text.

- Bug hunt cycle 59 driver fixes (H58-1..H58-10): DeepSeek
  mutating steps run in the same tick as the last abort/deadline
  check, and bound loss after invocation is mutation-unknown
  uncertain (do-not-resend), never not-dispatched; a named Send
  proves only as the unique rightmost row icon, in the isolated
  driver and the extension content script alike. The extension
  no longer treats a sole aria-haspopup menu as the Gemma model
  picker (account menus are refused as catalogues and account
  actions are click-forbidden) and validates New-chat links
  (same-origin http(s), same tab, non-download) at click time.
  The generic UI driver re-proves origin, model and composer
  identity at the dispatch boundary, guards fresh chat against
  foreign drafts, and bounds every gate read by deadline/abort
  with exact inner stages. All drivers refuse a foreign composer
  attachment before any mutation (never sent or destroyed), and
  answer extraction everywhere drops hidden subtrees, separates
  table cells, preserves PRE indentation and plain Copy/Edit
  lines, and keeps link text/targets.

- Bug hunt cycle 59 Arena fixes (H58-5, H58-4/H58-9 Arena
  parts): every Arena mutating entry (model selection,
  catalogue discovery, section activation, picker scrolling,
  observation dialogs, fresh chat, turn preparation) refuses a
  live generation, a foreign composer draft or a foreign
  composer attachment before any click, with exact
  `conversation-busy` / `composer-draft` /
  `composer-attachment` inner stages; fresh chat waits out a
  generation before switching section. Attachments are
  detected structurally (remove-attachment control, file input
  holding files, filename chip, blob/data image preview;
  counts/kinds only, never the filename) and re-proved
  atomically at fill and at the Send/New Chat click, so they
  are never sent or destroyed. Answer extraction separates
  table cells, keeps PRE indentation/blank lines verbatim,
  keeps http(s) link hrefs and image alt text, strips only
  exact action-bar buttons, and preserves plain Copy/Edit
  answer lines.

- Bug hunt cycle 58 fixes (H57-1, H57-2, H57-4, H57-5): the
  existingBrowser session mode is pinned per site at runtime
  creation; a live config flip refuses precisely at
  `session-mode-pin` before any dispatch instead of pairing a
  cached runtime with the other mode's session/account. DSH
  never emits a result the guard or Arena routing refused,
  forced toolChoice is honoured on the landed result, and an
  Arena label at the 200-char display bound cannot claim
  tools (a truncated Router/Auto tail stays fail-closed).
  OpenCode2 auxiliary or unclassified requests fail closed
  pre-dispatch; only an exact primary request can dispatch a
  website turn.
- Bug hunt cycle 57 fixes (H56-1..H56-12): stall reconcile
  serves a landed answer only with dispatch-bound evidence
  (thread history, prompt echo, or user-turn hash), else
  uncertain do-not-resend at `reconcile-unbound-answer`;
  Arena announced-fallback target section is honoured in
  preflight, selection and send, wrong sections fail closed.
  Model-test probe sessions bind to the verified auth
  identity, and a stale claim-store put never erases the
  latched L4 marker failure. Pattern safety escalates
  chained ambiguous alternation groups, and the prose-claim
  scan is linear at its cap. CLI/monitor dispatch merges
  read every stamp bag (counted sends/chat posts and cause
  chains included), stage adapters preserve exact
  auth/quota/identity/version fields, dedupe separates
  operation/identity, doctor never projects two default
  accounts, and existing-browser guidance reflects
  ok/dispatch truth instead of claiming ready.
- Bug hunt cycle 56 Arena fixes (H55-1, H55-3, H55-7, H55-9):
  mutating Arena page evaluates now carry their bound into the
  page, so an evaluate that only runs after the driver's
  not-dispatched timeout verdict refuses stale before any click,
  fill or scroll instead of mutating late (exact inner stage and
  next step per control). Dialog cleanup never sends Escape while
  a Terms, challenge or login gate is showing beside the picker
  (exact `gate-terms`/`gate-challenge`/`gate-login` refusal, zero
  Escape), and the Escape press itself is deadline/abort-bounded
  at `arena-picker-close`. A Like control whose scope proves no
  unique Like/Dislike/Copy answer container is no longer dropped
  into a silent answer under-count; the snapshot fails closed at
  `answer-count`. Picker label canonicalization bounds
  page-controlled names and scans ID tokens linearly, so a huge
  separator-run name fails closed fast instead of backtracking.
- Bug hunt cycle 56 UI fixes (H55-4, H55-6, H55-8, H55-11):
  a post-submit login/gate error (`assertSite` in the
  observation loop) no longer advises sending the same turn
  again -- `loginRequiredError` stamps dispatch truth exactly
  (innerStage `gate-login`, do-not-resend/reconcile next step);
  only proven pre-dispatch phases keep resend advice. The
  hydration refill re-runs the draft guard immediately before
  every refill, so a foreign draft typed during the fill hold
  is preserved (`BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY`,
  notDispatched, innerStage `composer-draft`) instead of being
  refilled over; empty/exact-expected/maxlength-prefix states
  still refill bounded. Enter recovery re-proves composer
  focus, the exact draft and stamped composer identity
  immediately before the press (a changed draft refuses
  notDispatched with no press), and a failed press is
  possibly-landed `BROWSER_TURN_UNCERTAIN` at
  `send-recovery-trial`, never dispatch-stamped and never
  notDispatched. Auxiliary chat-POST classification is
  normalized-token based, so spelling/subdomain variants
  (`title-generation`, `generateTitle`, `titles`,
  `feedback.json`, percent-encoded, aux subdomain label,
  action query) no longer count as the chat turn or veto a
  landed answer, while real chat POSTs are still observed.

- Bug hunt cycle 55 content fixes (H54-1, H54-5): the
  extension content script's temporal prompt-echo latch is
  now bound to the dispatched thread -- the URL thread
  identity, composer element and user-bubble element(s)
  observed when the bubble landed -- so a thread switch
  after the latch invalidates the evidence and the foreign
  answer fails dispatched `BROWSER_CONVERSATION_CONFLICT` /
  `conflict-thread-unproven` (do not resend) instead of
  being served; a same-thread echo, including a composer
  remount that keeps the bound bubble or thread identity,
  still serves. Draft/textbox leaves no longer count as
  prompt echo, and a truncated baseline echo scan proves no
  exact-leg increase. Fill/verify-window dispatch is no
  longer laundered not-dispatched: a site auto-send on the
  fill events or a manual send in the shared tab during
  the send wait / selection re-proof (corroborated by busy,
  moved answer history or a newly visible echo, or a proven
  prompt simply gone empty) fails `BROWSER_TURN_UNCERTAIN`
  dispatched:true at the exact stage with do-not-resend
  guidance, a refill over corroborated evidence never
  happens, and proven pre-dispatch (exact draft still held)
  keeps its not-dispatched verdict.
- Bug hunt cycle 55 DSH fixes (H54-2, H54-7): an empty/whitespace
  final user turn in DeepSeek Harness now refuses precisely
  (`BROWSER_USER_TURN_REQUIRED` at innerStage `request-user-turn`,
  `dispatchAttempted: false`, nothing sent) instead of being dropped
  so the previous user turn became final and was re-dispatched; a
  non-empty final turn, a superseded empty history turn and a
  tool-result final turn are unchanged. Unstamped DSH failures whose
  code can arise at/after dispatch (site/refusal/quota, navigation/
  layout/control, conversation-state, response/tool-result
  validation, agent-guard and Arena section/identity families) now
  read dispatch-unknown (`dispatchAttempted: null`) with
  inspect-the-tab/do-not-resend guidance instead of plain
  send-a-new-message wording; proven pre-dispatch codes and proven
  not-dispatched stamps keep their exact guidance.
- Bug hunt cycle 55 self-update fix (H54-3): package closure
  validation now judges grouping parentheses around a resolve
  base, the whole resolve member, or an aliased
  require/import-meta/resolve function (comma-sequence last
  operand included), and hash-prefixed package-imports
  specifiers in static, dynamic, template and concatenated
  forms, resolved through the package.json `imports` map
  (exact, pattern-capture and conditional entries; the map's
  own targets are part of the declared closure). Previously
  both forms matched no pattern, so a truncated release
  missing the named module applied and the removal step
  deleted the old copy. A missing map entry/target or an
  unprovable parenthesized form (conditional, logical,
  assignment) now refuses the whole package at innerStage
  `package-validate` with the exact problem named, before any
  install file is touched; complete packages still apply.
  Recorded root `.d.mts` type entries are removable shipped
  paths, so a release dropping one removes the old copy
  instead of leaving it beside the new entry points.
- Bug hunt cycle 55 setup fixes (H54-4, H54-8): the setup lock now
  appears atomically complete (private temp file hard-linked into
  place) instead of being created empty and filled in place, where
  a crash or swallowed write failure left an empty lock that
  bricked every later setup run with generic "wait" guidance. An
  unchanged empty/corrupt/oversized lock past the stale bound and
  a dead-pid lock past a minute are reclaimed; a younger unproven
  lock refuses at inner stage `setup-lock` naming its exact shape,
  the lock file and the recovery (delete that one file if no setup
  is running), while a live lock still blocks. Setup also
  validates the extension manifest shape connecting actually needs
  (`manifest_version` 3, name/version, `nativeMessaging` and
  `tabs` permissions, host permissions and content-script matches
  for all eight sites, background service worker, popup and the
  popup's own referenced files) and refuses at `setup-validate`
  naming the missing piece instead of reporting success for a
  never-connecting extension. Raw setup fs failures now carry a
  code, inner stage and next step instead of a bare errno.
- Bug hunt cycle 54 monitor fix (H53-1): the bug-monitor dispatch
  merge now reads every stamp spelling and bag (source, error,
  retry and detail top levels, nested retry/detail bags, both
  dispatch-state spellings, and every counts bag) most-severe-wins
  in sanitize, the operation terminal, the turn/stage-record
  adapters and read-back, so hard or uncertain dispatch evidence
  can no longer be laundered by a stale `dispatched:false` into
  not-dispatched plus wait-then-retry-manually guidance; uncertain
  merges to unknown with do-not-resend, and only proven
  not-dispatched keeps retry guidance.
- Bug hunt cycle 54 guards fix (H53-2): schema pattern safety is
  now anchor-aware. Two competing flexible quantifiers stay
  quadratic only start-anchored; unanchored (`a*a*b`, trailing `$`
  included) the search retries the partition at every start
  position and backtracks cubically on a 4096-char model-supplied
  value, hanging guard validation. Unanchored alternatives with
  two or more competing flexible quantifiers — including through
  group/alternation merges and skippable anchored groups — now
  escalate `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED` at innerStage
  `pattern-safety` for the host to validate or anchor/simplify,
  instead of running. Anchored pairs and branches, disjoint
  alphabets, required separators (including required disjoint
  flexible atoms), single quantifiers and common email/id/date
  shapes still validate in the bridge.
- Bug hunt cycle 53 Arena fixes (H52-1..H52-4): the composer draft
  state is re-proved immediately before fill and atomically inside
  the fill evaluate, so a user draft typed during selection/
  validation refuses not-dispatched at `composer-draft` untouched
  instead of being overwritten and sent; fresh-turn serving needs
  dispatch-bound evidence (prompt echo newly appearing after
  dispatch sampled beside dispatch identity against a baseline
  refreshed at the click, sampled busy-to-clear/streaming beside
  identity, or composer-clear with both identity pins), so echo
  alone beside a foreign composer/path and a static empty composer
  beside a reused element fail dispatched
  `BROWSER_CONVERSATION_CONFLICT`/`conflict-thread-unproven`; a
  post-click Terms dialog beside prompt-echo or latched dispatch
  evidence is uncertain do-not-resend at `gate-terms`, never proven
  not-dispatched; answer extraction keeps link text and excludes
  hidden/script/style/noscript/template/aria-hidden text.
- Bug hunt cycle 53 DeepSeek fixes (H52-5, H52-6, H52-8, H52-9):
  a fresh-turn DeepSeek answer now needs dispatch-bound evidence
  (the prompt echo newly visible after dispatch, or a busy
  generation observed and cleared) before it is served, so a
  foreign thread's answer is a dispatched do-not-resend conflict
  instead of this turn's result; Send, toggle and New chat
  coordinate clicks require a hit proof from the scan immediately
  before the click (enabled, not aria-disabled/inert, topmost at
  the click point) and refuse not-dispatched when a modal or
  disabled state would steal the click; every non-send surface
  read (discovery, select, ready, fresh-chat, history, inspect)
  is bounded and abort-aware with an exact timeout stage; and
  answer stability is measured from the post-scan sample with a
  confirm re-sample, so a stream resuming after the final scan
  is never served as a partial final answer.
- Bug hunt cycle 53 ui/content/sites fixes: fresh-turn serving
  evidence is now dispatch-bound in both the Playwright UI path
  and the extension content script — a static prompt echo first
  seen beside the already-landed answer (a foreign thread's own
  bubble + answer) and a static empty foreign composer at the
  pinned URL no longer serve; serving requires the echo observed
  landing before the answer, static echo beside the exact
  composer element that held the proven draft, or
  busy/clear/streaming growth sampled beside that element,
  otherwise dispatched `BROWSER_CONVERSATION_CONFLICT` at
  `conflict-thread-unproven` with do-not-resend guidance. The
  generated selector map refuses duplicate/aliased selectors
  across distinct controls (model trigger = Send button,
  composer = send, id/identity-attribute aliases, and any slot
  claiming the reviewed G4F provider/model elements) at inner
  stage `selector-map`, naming both slots. Send resolution no
  longer treats a shared page ancestor as nearness: a foreign
  enabled Send cannot bypass the real disabled Send beside the
  composer without its own scope/proximity proof, while the
  drift-labelled Ask beside the same composer still can.
  Composer identity ranking runs even before Send renders, so a
  larger feedback/search decoy cannot receive the prompt, and a
  decoy-labelled editable is never the composer. Picker window
  reads and exact model-option reads are bounded and
  abort-aware with exact `picker-discover` /
  `model-option-read` stages instead of unbounded sequential
  waits.

- Bug hunt cycle 52 host fixes: the DSH bridge no longer launders
  dispatch truth — every stamp spelling (both dispatched-state
  names, null dispatched/dispatchAttempted, notDispatched:false,
  counted and nested stamps) resolves most-severe-first, and a
  dispatched/uncertain failure (or an unstamped code that can arise
  after dispatch was possible) replaces plain nothing-was-sent /
  send-a-new-message guidance with exact inner stage and
  do-not-resend/check-the-site-tab next step, while proven
  not-dispatched, unstamped setup and stall-resumable guidance stay
  exact. Cancelled or disposed account mutations (add, rename,
  enable, disable, set-active, connect/list legacy merge, remove)
  now refuse before commit at queue, merge, durable-work and
  registry-lock stages with exact code/innerStage/nextStep instead
  of executing and reporting success.
- Bug hunt cycle 52 self-update fix (H51-7): package closure
  validation now judges every `require.resolve` /
  `import.meta.resolve` call in shipped code -- static string
  targets (quoted, static template, concatenation, grouping
  parentheses, comment trivia, bracket/optional-chain forms
  and simple createRequire/require/import-meta aliases) must
  resolve inside the archive, self-reference and `#imports`
  targets resolve through `package.json`, bare specifiers stay
  with Node/`node_modules`, and dynamic or otherwise
  unprovable resolve forms (identifier/call/conditional
  argument, redirecting second argument, absolute/URL target,
  resolve function handed off unfollowably) refuse the whole
  package before any install file is replaced or removed,
  naming the exact form/file at inner stage `package-validate`
  (bug monitor: `update-failed`, wait for a complete release,
  never retry the refused release; popup shows the inner stage
  and problem files). A truncated release can no longer apply
  over a missing resolve target and delete the old copy.

- Bug hunt cycle 51 monitor fix: bug-monitor next-action guidance
  is dispatch-aware for every code family, not only plain retry
  spellings — a proven-dispatched, counted, or explicitly
  dispatch-uncertain chat failure (and unknown dispatch in a
  post-dispatch-possible class, access-denied included) advises
  do-not-resend/check-the-site-tab with the exact cause, gate and
  inner stage preserved, matching unsafe/unknown retry safety;
  proven not-dispatched and unstamped human gates keep their exact
  step, and setup refusals keep theirs only without such a stamp.
- Bug hunt cycle 51 driver fixes: transcript and compaction
  tool-call arguments round-trip verbatim after validation instead
  of being re-serialized into a different call, with exact
  stage/next step on invalid shapes; a picker row whose checked
  state flips between scroll windows fails catalogue collection
  incomplete at picker-discover rather than advertising a stale
  selected model; Arena's beforeSubmit gate races abort and the
  host-turn deadline, stopping exact not-dispatched with zero Send
  clicks.
- Bug hunt cycle 51b queue fix (A17): the extension per-site
  queue's settlement cap is bounded by the time remaining to the
  operation deadline plus grace, never the full timeout re-armed
  at dispatch after queueing; an operation expiring while queued
  still fails not-dispatched at `queue-deadline` and never
  dispatches late.
- Bug hunt cycle 50 driver fixes: vacuous-history identity pin
  alone (or the exact prompt retained in the composer) no longer
  serves a static foreign answer in the isolated driver; Arena
  and DeepSeek re-check abort/deadline after the submit stamp so
  a cancel/expiry inside it never fires Send, exact
  not-dispatched with stage/next step; Arena accessible names
  take visible text before placeholder/title for
  name-from-content roles, so a foreign control titled like Send
  is never clicked as Send.
- Bug hunt cycle 1 fixes: host-turn timeout no longer claims
  not-dispatched without proof; expired checkpoints refuse resume/
  switch; preflight and popup-busy monitor causes are exact; doctor
  fails on proven-absent browsers, names Edge fallback, and surfaces
  bridge ping failure/version skew; CLI errors keep inner stage and
  next step; scope headers set correctly on `Headers` instances;
  provider-as-model selector gate catches CSS attribute spellings;
  acronym Router labels classify as routers; CDP version probe has
  an overall deadline; bug bundle/report keep long next-step tokens.
- Existing-browser Duck.ai conversation conflict (owner live export
  2026-12-25: 14 `BROWSER_CONVERSATION_CONFLICT` + 2 `chat-cached`,
  zero dispatched, discovery working): the existing-browser runtime
  had not inherited the isolated runtime's fresh-start semantics, so
  unscoped Test-models probes collapsed onto one default conversation
  (established model cached, every other model conflicted) and a
  fresh Magpie session conflicted with the stale tab lock. Fresh
  sessions/probes now serialize on the bounded queue and roll the
  one tab onto a fresh thread (reviewed New Chat control per site,
  empty-thread proof before dispatch, fail-closed not-dispatched
  when unprovable); exact scoped retries stay cached and are
  labelled `cached`/`dispatch_count: 0` in the host response, and
  the bug-monitor verdict tallies `cachedSuccesses` separately so a
  cached reply never proves live site health. Uncertain turns stay
  quarantined across model/session rollover, never resent. Every
  remaining `BROWSER_CONVERSATION_CONFLICT` now names the exact
  conflicting element as a closed-enum `innerStage`
  (`conflict-history-mismatch`, `conflict-model-mismatch`,
  `conflict-identity-live`, `conflict-thread-unproven`, and peers)
  threaded through the bug monitor and popup export instead of
  `innerStage=-`. Fixture evidence only; live Windows proof owed.
- DeepSeek live-lane fix (owner bug report 2026-12-25,
  `BROWSER_LAYOUT_CHANGED` innerStage `deepseek-unnamed-buttons`
  repeat streak, no success ever): the exactly-two-unnamed-
  `<button>` surface proof is replaced in the content script and
  isolated driver by a proven send shape (role=button generics, a
  named attachment, send carrying the evidenced "Message is
  empty" tooltip, a third row icon, answer-action icons above
  the composer excluded) with exact fail-closed sub-stages
  (`deepseek-send-none`/`-single`/`-tie`/`-row`/
  `-named-unknown`). DeepSeek connect/discovery/chat also gain:
  sign-in control beside a composer is a login stop (no guest
  surface), quota/capacity/verification/site-error banners name
  their exact code, authState and inner stage, bounded surface/
  toggle-settle waits, a 5-second dispatch-evidence uncertain
  stop, and precise inner stages on every DeepSeek throw,
  mirrored across content/background/popup/host/monitor enums.
  Fixture evidence only; owner live retest still owed.

- Extension/misc lows verification (group 3): every hunter low in
  this group re-verified against the current tree with file/test
  evidence; residual gaps fixed fail-closed — popup/update sender
  check can no longer pass on an unprovable popup URL, closePicker
  re-checks the human gate before every dismissal attempt, Arena
  picker discovery fails incomplete instead of returning a partial
  catalogue past its scroll bound, popup labels are prototype-safe,
  one-browser labels refuse the full bidi/zero-width/format set,
  self-update requires the native host's import closure in the
  archive, and setup-windows reinstalls half-installed runtime
  dependencies and degrades clipboard/Explorer/registry steps to
  manual guidance. Fixture evidence only; live Windows proof owed.

- Driver fixes: DeepSeek post-submit challenge time now
  draws one shared `captchaWaitMs` credit pool past `timeoutMs`
  (flaps never mint a fresh window), `onChallenge(false)` balances
  on bound/error exits when a bounded re-probe proves clearance
  (a still-visible challenge keeps the gate), and NaN/infinite
  observation windows sanitize to bounded defaults; human-clearance
  probing is bounded end to end (hung title/observe/evaluate reads
  and a hung probe can no longer outlive the wait or its abort);
  a profile-rebind reseed retires the parent checkpoint to the
  terminal switched phase so a repeat cannot mint a duplicate
  child, and a zero-budget stall call invokes no side effect; a
  terminal 3xx document is navigation failure, never success;
  already-aborted DeepSeek delays reject at once; the host-turn
  expiry timer is cancelled when its race settles. Live DeepSeek
  proof remains owed (owner sign-in); no live claim is made here.
- Driver completion: Arena catalogue completeness is bound to
  `aria-setsize` proof (missing rows are incomplete, never complete
  at a scroll bottom), an uncertain Send failure is recorded
  uncertain and never resent, the driver's picker search and
  observation dialogs are always cleaned up, Arena observations
  must report every boolean explicitly (a missing boolean is
  unknown evidence, never default-clear), and each guard pass uses
  one shared visible-control snapshot.
- Host-shape completion: DSH `toolChoice:"none"` is plain chat and
  skips the tool-evidence gate, string message content and null
  toolChoice are accepted, `required` without tools is refused, a
  harness load failure is not cached, and dispose never constructs
  the harness; OpenCode2 bridge throws substitute a coded response
  instead of leaving the host to dispatch to the dummy base,
  first-discovery waits run concurrently under one 60s bound, mixed
  flat/per-site config merges, and scope headers work on `Headers`
  instances; account-slot inner failures surface precisely; the
  `bugs` CLI refuses contradictory flags and unknown sites;
  chunking errors carry `.code` and delivery IDs bind tool name and
  failed state; package exports carry types for every entry; and
  the stale `integrations/browser-extension` prototype is deleted.
- CI truth and Windows CI/unit evidence (not live Windows proof):
  opt-in review scripts exit non-zero
  on a recorded failure instead of green-on-failed-review, docs-only
  PRs run the docs-truth tests, the installed-tarball smoke and a
  synthetic Chromium smoke run on `windows-latest` as well as
  Ubuntu, symlink-refusal tests run on Windows whenever link
  creation is permitted instead of blanket-skipping, stale write/IPC
  locks are reclaimed past a hard age bound so a recycled PID cannot
  deadlock writes forever, inspector cleanup failure exits non-zero
  and extra inspector args are refused, and the release workflow is
  rerun-safe after a partial npm publish.
- Setup/extension completion: one canonical home for setup, CLI,
  host and native host, atomic setup with rollback and
  hardlink/symlink-ancestor refusal, paste-safe guidance, bridge
  size bounds that never kill the connection, visible-only state
  probes, catalogue expiry, abort/dispose that quarantines instead
  of resending, and login/quota stops carrying a closed-enum
  sub-cause.
- Node 20/22 compatibility: secret-prefix label matching uses split
  case-sensitive/case-insensitive regexes instead of ES2025 inline
  flag groups, so every module loads on Node 20/22 as well as
  Node 24 (a guard test keeps inline flag groups out of shipped
  source).

- New-root migration (owner decision 2026-12-23): a legacy-only
  `~/.local/share/opencode-multiverse-auth/browser` root (profiles,
  diagnostics/bug monitor, checkpoints, accounts) now migrates once,
  automatically, to `~/.local/share/maxrouter/browser` by rename on
  first profile use, bug-monitor write/export, diagnostics write, or
  doctor run, and every old diagnostics folder (legacy and
  `maxrouter/browser/diagnostics/`) moves into the one bug folder
  `~/.local/share/maxrouter/bug-monitor/` (timeline, summary, bundle,
  per-site logs for all sites), verified, with the old folders
  deleted; nothing bug/log-related is written anywhere else after
  migration, and profiles/cookies are never deleted. It refuses precisely while an isolated browser is
  running (`BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING`), while another
  process migrates, or when the legacy root is unsafe; the legacy
  root stays authoritative and untouched until migration succeeds,
  and an env-pinned root is never migrated. Doctor gains a
  `profile-root` check naming the active root in generic folder
  terms (no absolute local path) and its migration state. New MCP
  tool `maxrouter_bug_bundle` writes the shareable bug bundle and
  returns its path, so Magpie-only installs with no Node
  on PATH and no clone folder no longer need the CLI for it.
  One-root layout completed: config (browser.json, connections,
  accounts, claims, native-host token/manifest/wrapper, updates)
  moves from `~/.config/maxrouter` into
  `~/.local/share/maxrouter/config/` (old config folders merged,
  then deleted), so everything MaxRouter owns lives under
  `~/.local/share/maxrouter/`. New `maxrouter uninstall
  [--confirm] [--json]` (dry-run by default) and
  `scripts/uninstall-windows.ps1` remove the root, legacy/previous
  folders, native-messaging manifest copies and Windows registry
  keys, and name the three manual steps outside the folder:
  remove Chrome's extension registration, remove the host plugin
  registration, and restart Chrome/Edge once.

- Completion and audit rounds: driver/host/setup completion lanes,
  bug-monitor per-site verdicts with cause chain and environment
  fingerprint (`maxrouter bugs report`, `bugs self-test`), Windows
  unit proof (spawn paths via `fileURLToPath`, NTFS hardlink
  refusal, platform-parameter path separators, named-pipe
  disconnect, SID-native ACL probe for `executablePath` with the
  PowerShell 5.1 assignment-first `ConvertFrom-Json` parse), and a
  whole-project audit fix round (docs/version truth, DSH adapter
  import failures fail loud instead of silently skipping, ACL test
  timeouts above the probe bound, a skip-count budget guard, and a
  Windows CI job that executes both PowerShell scripts in a sandbox
  home). Live Windows proof remains owed; no live claim is made.

## [0.7] - 2026-12-23

- Existing-browser Connect validation (owner live defect 2026-12-23:
  Arena and Duck.ai tabs opened in the already-open Chrome, then
  Magpie showed `EXISTING_BROWSER_RESPONSE_INVALID` instantly): the
  command sender annotates open-site/site-state replies with
  `clientVersion`/`contentVersionSkew`, and the runtime revalidator
  rejected its own annotation fields. The validator now accepts the
  strictly-shaped own-sender annotations (and ping verdict fields)
  only on their commands, and every rejection names the failed field
  (`field <name> failed validation`, no values); the bug monitor
  records class `response-invalid` plus `validationField` instead of
  `unknown`/null. Regression test replays the exact annotated
  open-site reply into discover-models. New CLI diagnostic:
  `existing-browser discover <site-id>`.
- First-run existing-browser setup (owner live defect 2026-12-23:
  every site showed a long `EXISTING_BROWSER_NOT_SET_UP` paragraph
  with no folder path): the error is short plain English, names the
  exact extension folder and helper script on this machine, and
  points at one guided command, `scripts/setup-windows.ps1`
  (shipped in the tarball), which covers missing Node.js (winget
  offer + reopen PowerShell for stale PATH), `npm.cmd` instead of
  execution-policy-blocked `npm.ps1`, dependencies, manual Load
  unpacked with the path copied, setup, registry Yes, full browser
  restart including background/tray exit, and ping verification.
  `docs/QUICKSTART.md` gains the one-command route plus a bootstrap
  for Magpie-only installs. No second-browser fallback.
- English-only repository (owner rule 2026-12-23): all Persian text
  removed (`QUICKSTART-FA.md` replaced by English `QUICKSTART.md`,
  guidance/bug-bundle copy English-only) and the language test now
  scans every project file for Arabic-script characters with no
  allowlist, so it cannot return.
- Extension popup and bug monitor: clicking the MaxRouter toolbar
  button now shows native-host bridge status, extension/host/client
  versions (with version skew named), read-only state for all eight
  sites, the last error with its exact stage and rejected field, and
  a bug-monitor summary, plus one-click copy/download of a bounded
  sanitized bug export. The native host serves the summary over
  bounded `popup-status`/`popup-export` native messages (the
  extension still cannot read local files, cookies or page text, and
  no new permission was added). Bridge-level failures only the host
  can name exactly (reply refused by validation, IPC timeout,
  malformed authenticated command) are now recorded as
  `bridge-<command>` bug-monitor particles with the exact field.
  Bug-monitor coverage audit: every known error code now classifies
  to a named class, cause and next action (no known code is
  `unknown`; a source-scanning coverage test enforces it), and
  failure particles carry extension/host/client versions where
  known.
- Extension self-update: the extension popup shows the running
  version, a Check for updates button, and an Update now button
  (plus a toolbar `NEW` badge) when a newer MaxRouter release
  exists. The native host checks the pinned GitHub repository,
  downloads the release tarball and SBOM, verifies both SHA-256
  digests against the GitHub API, extracts with a
  traversal/symlink-proof parser, replaces the install files in
  place with a rollback backup, and the extension reloads itself
  and re-checks. No new extension permission; downgrades refuse;
  a mid-update failure restores the previous version. An unpacked
  extension cannot use Chrome Web Store silent updates — this is
  the honest equivalent, and every future release appears in the
  popup the same way.

## [0.6] - 2026-12-23

- Cookie import size truth (synthetic-Chrome proof, every paste
  shape x all eight sites): a cookie whose name+value exceeds
  Chromium's 4096-byte storage limit now refuses at paste
  validation (`cookie-too-large`, failing row named, counted as
  `droppedTooLarge` in bulk) before any browser mutation.
  Previously it passed validation, cleared the profile's existing
  own-site session, then failed inside Chromium and misreported
  `COOKIE_IMPORT_RESTART_REQUIRED`. The helper page now names
  every parser rule (several row rules were silently omitted).
- CI hardening: node 24 unit leg, full-tree (incl. dev) dependency
  audit, shard heartbeat/timeouts, SHA-pinned actions, and the
  wave2 checkpoint-timeout / Duck.ai 418 profile-race root-cause
  fixes. The release CI gate now requires all 24 checks on the
  exact tagged commit.
- CI speed and maintenance: browser shards rebalanced to the
  20-job ceiling (9 UI + 3 files) with a docs-only fast path, and
  GitHub Actions updated (CodeQL init+analyze together,
  setup-node, checkout, upload-artifact), each merged only on
  exact-head green CI.

## [0.5] - 2026-12-22

- One-command bug bundle: `maxrouter bugs bundle` writes one
  allowlist-only diagnostics file and prints, in Persian and English,
  exactly which single file to send. It contains tallies, site status
  and doctor check IDs only — no cookie/token values, account labels,
  message text or local paths.
- Persian owner guidance: `docs/QUICKSTART.md` plus Persian/English
  Windows setup, doctor and CLI error guidance. CLI failures keep
  their precise local next step (browser.json, extension ID, browser
  choice, site ID, account binding); raw browser/site error detail
  stays code-only and no token, cookie or credential is shown.
- Security bounds for the confirmation helper: oversized or malformed
  confirmation input is refused within fixed limits instead of being
  processed unbounded.
- Release tarball trimmed: internal working docs (completion plan,
  seven-site audit, readiness, acceptance matrix, public-UI review,
  OSS harness research, hardening patterns, testing notes, Arena
  public catalogue and the agent policy) no longer ship; the tarball
  carries an explicit allowlist of user docs (install, existing
  browser, cookies, diagnostics and the other user guides). Links
  from shipped docs to the internal docs now point at GitHub.
- Account isolation for discovery errors: one account's model
  discovery failure no longer invalidates another account's fresh
  cached catalogue, is no longer reported as another account's
  `lastDiscoveryError`, and is no longer erased by another account's
  successful discovery. The same account's later failure still
  invalidates its own cache, and the legacy site-level read still
  names the latest recorded failure.
- Cookie paste follow-ups: a long lowercase/hex Infinall
  `refresh_token` value pasted bare imports (short word-shaped tokens
  still refuse), JSON object-map export-metadata keys (`version` and
  friends) refuse precisely instead of importing as cookies, a
  two-column tab-separated copy drops and counts an empty-value row
  instead of voiding the paste, trailing empty tab-separated columns
  are ignored as copy artefacts, a pure-digit long token refuses
  instead of importing as a bare value, and curl `--header=Cookie:`,
  `-H 'Cookie: ...'` and attached `-H'Cookie: ...'` forms import
  (including inside a whole curl command, other headers ignored). Own-site scope and
  fail-closed rules are unchanged; no cookie value is logged or shown.
- Harden uncertain-turn replay protection: retain all 1024 detailed
  fingerprints without FIFO eviction, quarantine overflow evidence, and
  fail closed before further website dispatches when the guard reaches
  capacity. Exact completed caches remain readable; the saturated pool
  requires a host/plugin restart. Add regression tests and a sanitized
  saturation diagnostic.
- Version consistency is test-enforced across the package, extension
  and integration manifests and the latest changelog section, and the
  0.3 changelog section is restored.
- Existing-browser is now the normal/default Connect path for all
  eight sites (owner rule 2026-12-22): Connect opens or focuses the
  site as a tab in the already-open Chrome/Edge, the owner signs in
  manually there (including Continue with Google), and MaxRouter
  detects the signed-in tab in the background, discovers models and
  lists them in the host automatically. There is no MaxRouter
  Confirm tab and no second Chrome window/profile in the default
  path; the background watch is bounded (`captchaWaitMs`, default
  5 minutes) with precise login/challenge timeout errors, and
  nothing is clicked, read from cookies/storage, or dispatched
  while a gate is up. Only explicit `"existingBrowser": false`
  opts into the isolated profile (Confirm tab + cookie paste);
  account-slot entries remain explicit isolated account profiles.
  Duck.ai/Gemma/Arena/DeepSeek discover and chat through the
  extension; G4F/AskAI/T3/Infinall open their tab, allow manual
  sign-in, then fail closed with zero invented models. If the
  extension bridge is not installed/reachable, Connect fails
  precisely with one-time setup guidance instead of launching a
  second browser; doctor now probes the bridge and says plainly
  whether it is reachable and which one-time step is missing.
  Documented setup works from a git clone or the v0.5 release
  tarball. Live model/chat through the
  extension is still fixture-only until owner Windows proof.
- Cookie paste recognised against an explicit per-site cookie map
  (`SITE_COOKIE_MAP`, mirrored in docs/COOKIES.md; owner sequencing
  rule 2026-12-22: map first, then recognise). Primary session
  cookie names are recorded only where established: Infinall
  `refresh_token` (exact) and Arena's `arena-auth-prod*` chunked
  name family (owner DevTools evidence, names only); every other
  site's primary name remains honestly unknown, never invented.
  Paste shapes broken before this release and accepted now, for
  every site: DevTools tab-separated name/value rows, JSON
  name→value object maps, JSON rows without a domain (they belong
  to the selected site host), full curl commands carrying a cookie
  argument, and far-future exporter expiries (clamped to the
  browser cap instead of rejected). A bare value now maps to
  Infinall's reviewed `refresh_token`; for other sites it refuses
  precisely, naming the exact accepted forms (Arena guidance names
  the `arena-auth-prod*` rows to paste together). Multi-row
  exports containing Google-domain rows beside own-site rows import
  the own-site rows and drop/count the Google rows. After a valid
  import, model discovery runs automatically in the background
  with no Confirm-tab click (Duck.ai/Gemma can discover as guest,
  so import success there does not prove a signed-in session;
  fail-closed sites stay observation-only; Arena/DeepSeek login
  walls fail precisely with zero dispatch).
- Cookie defects round (Lane D audit): DevTools rows honour
  Expires/HttpOnly/SameSite and header/empty rows no longer void
  the paste; a cookie name alone never imports as Infinall's
  bare `refresh_token` value and padded bare values refuse as
  missing-name; repeated curl cookie arguments all import and a
  cookie-less/`@file` curl refuses precisely; JSON object-map
  metadata never imports as cookies, domain-less rows in a mixed
  bulk export drop instead of importing as own-site, and a row
  `url` path is honoured exactly; ambiguous dual expiries stay
  ambiguous after clamping and huge Max-Age clamps like
  far-future Expires; the inline paste path records the same
  cookie-import/confirm-failure monitor particles as the helper
  path with dropped rows bucketed by rule family.

## [0.4] - 2026-12-21

- Proof status aligned to the 2026-12-21 live evidence: Gemma guest
  (10 models, chat + follow-up + agent read/write/Done) and Duck.ai
  guest (6 models, one dispatch, exact reply, no 418) are live-proven
  in the Muse environment; Duck.ai on the owner's Windows/browser
  remains unproven and the site may still return 418 there (detected
  precisely, never resent/bypassed). The existing-browser extension
  in real Edge found the same-browser Duck.ai tab
  (`ping`/`open`/`state`); live model/chat through the extension is
  still fixture-only. Arena/DeepSeek drivers are built, manual
  sign-in pending; G4F/T3 candidate drivers fail closed;
  AskAI/Infinall stay gated. Exact Windows extension-install steps
  are in `docs/EXISTING-BROWSER.md`. The prototype
  `integrations/browser-extension` is no longer shipped in the
  package (kept in the repo; the shipped extension is `extension/`).

- Host projection consistency (overnight audit): the DSH adapter
  and the MCP `maxrouter_chat` schema now mirror the shared
  128-tool bridge bound (they still refused at the retired 64, so
  DSH agent turns with 65–128 tools died pre-dispatch); capability
  suffixes from either host family (` · …` and ` (…)`) are
  stripped on every face — provider records, Magpie/OpenCode
  projection, harness/MCP and DSH — and before Arena router
  classification, so `Auto (untested)` / `Auto · tool marker
  proven (L4)` can no longer hide the Auto router label or forge a
  display claim; DSH catalogue listing/resolution/tool gate bind
  rows to the route site and the adapter-resolved account (only
  that account's ui3 rows on an account route, only unscoped rows
  in legacy mode, foreign-site identity rows never list). Clean
  display names stay the exact site label everywhere.

- Magpie gateway tool advertisement is a host limitation: every
  Magpie-facing record (provider records, the shared host
  projection, the Magpie/V1 records object and the OpenCode 2.x
  face) carries explicit `tool_call` plus
  `capabilities.toolcall` / `capabilities.tools` mirroring the one
  validated boolean — false unless validated L4+ proof or a live
  labelled owner opt-in for that exact identity; a row's own
  capabilities claim is never forwarded. Magpie 0.1.6914's
  plugin-host summary nevertheless drops the toolcall field, so
  its gateway shows `tool_call:true` for every chat model whatever
  the plugin sends (proven live 2026-12-21 with a stub plugin:
  13 variants, every spelling false including a complete OpenCode
  Model object, all gateway-true; reasoning was honoured as the
  control). That gateway flag is not a MaxRouter claim and no
  plugin-side field fixes it; the explicit booleans stay for hosts
  that read them and for a fixed Magpie.

- Live Edge/Magpie evidence (2026-12-21): Gemma AI listed 10
  selectable models and chat, follow-up, agent work and the final
  answer were proven live in that run. Duck.ai listed 6 models; an
  earlier Edge/Magpie turn ended uncertain with no reply, but a later
  bounded guest run in the Muse environment proved one dispatch with
  an exact reply and no 418/resend. Duck.ai on the owner's
  Windows/browser remains **unproven**. This is not a 100%-complete claim and
  promotes no model to L4/`tool_call: true` by itself — that still
  needs a validated exact-identity claim record. The Duck turn also
  exposed an error-labelling bug, now fixed: an identical host retry
  of an uncertain submitted turn whose tab had closed surfaced
  `BROWSER_CONVERSATION_CONFLICT`; it now stays
  `BROWSER_TURN_UNCERTAIN` and nothing is redispatched. Gateway
  stale-list diagnosis: the plugin side is pull-only
  (`provider.models` plus the Refresh models action; there is no
  push/invalidation signal in the host plugin API), and enumeration
  serves the authorize-time live discovery from the shared
  per-site in-process catalogue within its 10-minute TTL — proven
  also on a fresh plugin instance. If the Magpie gateway shows
  0/stale models after connect, the host has not re-pulled since
  connect; run **Refresh models from connected session** once (or
  reload the provider/restart the host) before judging the list.

- Live Edge evidence, Arena/DeepSeek (2026-12-21): the Edge
  sandbox stayed intact; Arena connect met a Cloudflare 403 with
  zero dispatch, and connect now pauses with the isolated window
  in front for the owner to clear the human check themselves —
  structural detection of the real site/sign-in UI then resumes
  the exact connect step (manual sign-in/discovery) with no
  plugin click, reload, retry, resend or CAPTCHA bypass; still-
  challenge/drift/timeout keeps the precise 403 stop and preserved
  profile. DeepSeek Chat showed its exact login wall with zero modes
  signed-out. Neither is live chat proof. Browser launch failures
  now name the exact cause when classifiable (too-long
  TMPDIR/profile socket path, no graphical display, profile locked
  by an orphaned browser, sandbox start failure) without leaking
  raw local paths from the launch error.

- Eight-site acceptance matrix over the eight registered
  providers (DeepSeek Chat eighth: login-gated structural
  toggle-mode driver, four DeepThink/Search modes signed-in, zero
  signed-out; never eight live-verified integrations). A bounded seeded
  fixture/simulator matrix now runs in the default tests over
  every host-visible model/mode row — including Arena Text/Code,
  explicit Max Router/Auto/Web Search, @SideBySide, gated
  Agent/Image/Video and the four DeepSeek DeepThink/Search toggle
  combinations — with randomized order/timing and fault injection
  (slow, burst, partial, quota, challenge, drift, duplicate,
  ambiguous, restart, account-switch, one-window, tool-errors,
  fake-completion). The per-model pass/fail-closed/blocked report
  is `docs/ACCEPTANCE-MATRIX.md` with `liveProof: false`; simulator
  evidence promotes no site, model or L-tier. Version is two-number
  0.4 everywhere user-visible (0.3 was the previous release). Live Magpie retest
  (2026-12-21) resolved the Gemma count: 10 selectable models
  (helper = refresh = gateway; Duck.ai 6, 16 total); gateway
  `tool_call:true` on untested models is Magpie host defaulting —
  the plugin explicitly reports false/untested. Arena connect in
  that test environment hit a Cloudflare navigation failure and
  stayed fail-closed with zero dispatch.

- Host enumeration/tool-claim honesty: model enumeration right
  after connect serves that profile's authorize-time live
  discovery within its 10-minute in-memory TTL instead of
  depending on a second discovery (which could render a proven
  catalogue as a gateway list of zero); explicit Refresh models
  and the L0 model-test probe always rediscover, and a later
  discovery error, expired/ambiguous cache or missing chat map
  never serves the cached list. Every host projection now carries
  explicit `tool_call: false` for untested models (harness/MCP
  rows and capabilities included; true only on validated L4+
  proof or a labelled live owner opt-in), and DSH treats an
  explicit `tool_call: false` as outranking contradictory
  flag/opt-in claims. The OpenCode acceptance script now expects
  exactly the two mapped sites to list/run and the five
  mapping-required sites to list zero models and dispatch zero
  turns, instead of demanding fake models from all seven.

- Accounts 2–5 activation: both authorize methods on an
  account-bound host entry now connect the named account on its
  registered isolated profile (Connect website with manual
  sign-in/Google where offered, and Paste own-site cookies; no
  fresh unregistered profile, no copying between accounts, a
  cancelled/failed connect never deletes the registered profile,
  and the minted credential names the account so another
  account's credential never serves the entry; the legacy
  Account 1 credential form still serves its own bound entry).
  Account management ships in the CLI (`maxrouter accounts
  list|add|rename|enable|disable|set-active|remove`,
  `maxrouter connect <site> --account <slot> [--google|--cookies]`;
  legacy-only installs migrate Account 1 in place on add, the
  sixth account is refused, removal needs explicit confirmation
  plus a keep/delete profile choice, and CLI output shows no
  email, cookie, profile path or UUID) and in MCP
  (`maxrouter_accounts` / `multiverse_accounts`:
  list/add/rename/enable/disable/set-active/remove/connect, strict
  per-action schema; connect returns the exact CLI/host next step
  instead of launching an interactive sign-in or accepting a
  cookie through MCP). Newly added accounts appear in the running
  MCP harness immediately and in OpenCode 2.x / DeepSeek Harness
  on host restart/provider reload. Magpie/OpenCode 1.x registers
  per-account entries through 28 predeclared slot exports (seven
  sites x slots 2–5; absent/disabled slots return empty hooks and
  register no fake provider or sign-in, present slots bind the
  account profile/ui3 identities/bound authorize). Five sites
  still fail
  closed without a reviewed map, on every account.

- DeepSeek Chat added as the eighth site (owner decision
  2026-12-21): registered in Magpie/OpenCode, OpenCode 2.x,
  DeepSeek Harness (`maxrouter-deepseek`, no legacy alias) and MCP
  with connect-website + own-site-cookie methods, accounts 1–5 and
  one-window isolation. Public inspection found a login wall
  (`/sign_in`, Log in with Google / Login with Apple, no guest
  chat); Observe detects it structurally and the bug monitor
  records the `deepseek-login` gate. Signed-in cloud evidence
  (2026-12-21, website reply + follow-up proven) shows no model
  selector: the structural driver lists four DeepThink/Search
  toggle-combination modes only on the signed-in plugin-profile
  surface and fails closed signed-out/ambiguous; plugin live proof
  is pending owner manual sign-in. Terms/quota/China
  data-storage risk is documented in docs/DEEPSEEK-CHAT.md; free
  chat is never described as unlimited.

- Arena production wiring (round 3): `ArenaSectionSwitcher` and the
  lifecycle evaluator are wired into the runtime/provider dispatch
  path fail-closed. Production installs the switcher with an absent
  driver and no lifecycle reader, so switch/guard/lifecycle refuse
  exact `BROWSER_MAPPING_REQUIRED` with no guessed selectors and no
  dispatch; a landed switch is guard-re-verified and only an
  observed empty/not-dispatched lifecycle may proceed, with Terms
  as `ARENA_TERMS_HUMAN_CHOICE_REQUIRED` (human choice only).
  Fixture-driver tests prove switch/guard/Terms/lifecycle
  integration offline; Arena chat remains unmapped/fail-closed.

- Arena round-3 full audit: a `kind: "named"` claim no longer
  overrides a router label in the same catalogue record — Arena
  tool-claim eligibility (and its DeepSeek Harness mirror, which
  also judged exact `Auto` / `-max` display names only via the UI
  value) now fails closed for `Max Router` / `Auto` / `-max`
  labels however the kind field reads, matching
  `createModelIdentity`. The locator-proposal gate judges CSS
  escapes decoded, so an escaped opaque attribute, positional
  pseudo-class or credential-shaped name cannot slip a rejected
  selector shape past it. Arena chat remains fail-closed without
  a reviewed signed-in map.

- Arena security round 2: restored section-switch snapshots are
  untrusted (unkeyed integrity), so resume requires explicit owner
  re-authorization in the live call before it may click, announce
  or become dispatch-eligible, and snapshot-carried explicit-choice
  claims authorize nothing after restore. Arena identity scope,
  switch checkpoint (snapshot v3) and routing conversation/
  checkpoint scope now bind an opaque hashed account/profile
  fingerprint; unknown or changed account identity fails closed
  and raw account identifiers are never accepted or stored. Arena
  chat remains fail-closed without a reviewed signed-in map.

- Arena multi-account hardening: fixture proof for five Arena
  accounts in one window (isolated profiles, no session copying,
  switch blocked by live work/challenge/queue/sign-in, challenge
  checkpoints resumable only on their own account and never
  capacity-evicted, per-account Chat/Text vs Chat/Code identities,
  idle eviction skipping a live-challenge Arena window and never
  closing an unmanaged sign-in popup). Managed tab opens now hold
  a synchronous reservation across the asynchronous open, so
  concurrent conversation/catalogue opens cannot overshoot the
  hard tab cap. Arena chat remains fail-closed without a reviewed
  signed-in map.

- Arena picker completeness: the reviewed `pickerSearchFact`
  (`present-empty-is-complete`) now actually plumbs through
  config/selector-map merging into discovery (it was previously
  rejected by the selector allowlist, so no production map could
  carry it); it binds to one exact custom picker and is dropped
  when the picker identity changes. Filter chips inside a picker
  (Arena Text/Code/Image/Search) scope discovery like a prefilled
  search: only a single provably active All/scope-modality chip
  lists, everything else fails `BROWSER_CATALOGUE_INCOMPLETE` with
  no partial list. Exact spaced `Max Router` is canonical;
  `Max Router` beside `MaxRouter`, duplicate Arena visible names,
  bidi-spoofed labels and invisible (opacity/visibility/display/
  pointer-events/zero-rect) rows fail closed or are excluded. The
  Arena inspector records picker search presence/prefilled state,
  filter labels/active chip and identity attribute names with row
  counts only (never search text or attribute values); a filtered
  capture stays partial. Arena remains unmapped/fail-closed.

- Duck.ai stall diagnosis: the live guest turn (GPT-6 Luna, Fast
  mode) dispatched in under a second, then held heading=1 ans=0
  actions=0 with Stop generating present for the full bound, and the
  persisted chat afterwards held only the user turn — a genuine
  generation/site stall, not an extraction miss. Turn events now
  record a closed-enum `detail.diagnosis` (`site-http-refusal`,
  `stream-no-token`, `chat-request-failed`, `no-chat-request`,
  `heading-only`, `answer-partial`), last chat-POST HTTP status,
  Fast/Reasoning mode, and chat request/response/refusal plus
  heading/actions/partial-length counts (statuses/counts only, never
  URL/query/headers/body or prompt/answer content). Repeated
  chat-POST refusals (403/418/429/5xx) with no later success fail
  precise and early; a single refusal still allows the site's own
  token-refresh retry to complete. Uncertain turns are still never
  resent.

- Bug monitor: bounded `maxrouter-bugs.jsonl` + summary JSON under
  the diagnostics directory record connect/discovery/chat/tool-loop/
  Arena-section stage, timing, model identity, error class/code,
  structural fingerprint and retry/resend safety (allowlist-only; no
  prompt/reply content, credentials, cookies, tokens, IDs, URLs or
  error messages). `doctor` surfaces the file path and totals;
  `maxrouter bugs` / `maxrouter bugs export` print/write the summary
  for support. Atomic locked replacement, rotation, planted-line
  dropping and symlink refusal included.
- Duck.ai busy detection + bug monitor: a Stop control parked at
  `opacity:0` (self or ancestor) no longer counts as active
  generation, and the structural snapshot's busy count uses the same
  active-generation semantics (the live stall read `busy=1` with no
  Stop among the composer-nearest buttons). Every website turn now
  records structured JSON step events (site, step, model identity
  hash, timing, error class, page-state fingerprint/counts, outcome;
  never prompt/answer content or credentials) to
  the canonical `diagnostics/maxrouter-bugs.jsonl`, so a busy/uncertain turn is
  recorded precisely for the next fix.
- Arena bug monitor (OMNIX-style): connect, Google-path, cookie-paste,
  inspector, model-discovery, routing and section-switch stages now
  record structured events in
  `~/.local/share/maxrouter/browser/diagnostics/maxrouter-bugs.jsonl`
  (the one canonical JSONL monitor, schema 1,
  capped/deduped/atomic, planted/corrupt lines dropped) with site/step/section/model-label/timing/
  error-class/HTTP-status/page-fingerprint/outcome and window/profile
  state — no credentials, cookies, personal data or prompt/page
  content. A Cloudflare HTTP 403 on Connect website now states
  precisely that Continue with Google was not reached, preserves the
  isolated window/profile open for a manual website check (never
  bypassed, reloaded or retried), and the helper's Observe button
  reports generic controls or the access stop with
  `BROWSER_MAPPING_REQUIRED` without connecting or sending. The Arena
  inspector stops guidance after 403/429/challenge, preserves its
  window until quit, requires an owner-declared signed-in state for
  owner-mapping readiness, and records every stop in the bug monitor.
  Section switching additionally refuses router labels without an
  explicit exact-label owner choice and null/guest/malformed picker
  identities, and no longer echoes untrusted routing/switcher values.
  Arena remains unmapped and fail-closed; `liveChatVerified` stays
  false pending owner signed-in mapping on his machine.

- Sign-in registration fix (live-reproduced in Magpie 0.1.6914): the
  dual-face package entry carried a default `{ id, ... }` export, which
  Magpie/OpenCode 1.x loaders treat as the single plugin, ignoring the
  seven named site providers — every site failed with "no plugin signs
  in to <site>". `exports["./server"]` now points at the OpenCode 2.x
  entry (`opencode2.mjs`, default `{ id, setup }`, no stub `server`),
  and the root/`main` entry exports exactly the seven V1 provider
  functions with no default. Live-verified in Magpie: all seven sites
  listed with both connect methods; Arena connect opens the isolated
  browser (Cloudflare check in the test environment, manual Google
  sign-in on the owner's machine); Gemma AI and Duck.ai guest connect
  discovered 23 and 6 models in Magpie, Gemma chat answered exactly and a read/write
  tool loop really edited the file through the Magpie gateway; its
  final confirmation then met the guest-quota sign-in banner (below).

- Gemma guest-quota gate + bug monitor: the live final-confirmation
  turn met the "Guest quota exceeded. Please sign in to continue."
  banner (ans=3, busy=0) and previously burned the full 120 s bound
  into `BROWSER_TURN_UNCERTAIN`. The banner is now detected
  structurally in the composer neighbourhood: before dispatch it is
  a precise resumable `BROWSER_LOGIN_REQUIRED` with nothing sent
  (the pending internal repair resumes after manual sign-in), after
  dispatch a fast site-refused `BROWSER_SITE_ERROR` that reconciles
  from evidence and is never resent. Diagnostics entries also carry
  a structured bug-monitor record (`maxrouter-bug-v1`: site, step,
  model, timing, error class, page fingerprint, tool-loop
  stage/outcome; counts/enums only, no prompt, credential, cookie or
  personal content).
- Security/config-trust hardening: relative environment directories
  are refused (`INVALID_BROWSER_ENV_PATH`, value never echoed) so a
  host working directory cannot supply config or profiles;
  prototype site keys in browser.json are refused on every read
  path; connections.json gets the same symlink/owner/world-writable
  refusal as browser.json and registry writes refuse untrusted
  directories and planted lock files; the diagnostics log
  deep-sanitizes entries, refuses symlinked log/directories, and
  drops planted or oversized prior lines; untrusted option keys and
  Arena routing hint values are no longer echoed into errors; and
  catastrophic host tool-schema patterns escalate instead of
  backtracking against model-supplied arguments.
- Model discovery/listing hardening: a selectable value shadowed by a
  locked/disabled/upgrade twin is ambiguous; native-select ARIA
  disabled/hidden drift, multiple-selects and two-selected states fail
  closed; picker options split across a menu container and outside it
  (or an unreadable container proof) are refused; exact duplicate
  locked picker rows no longer block the selectable catalogue; labels
  over 512 chars keep router classification and host listing; a legacy
  model id cached under two scopes is ambiguous instead of
  first-scope-wins; invisible-format duplicate labels and bidi-override
  label spoofing are refused; conflicting duplicate listing rows drop
  the identity instead of last-wins.
- Arena section/switching hardening (lane 4): every dispatch-allowed
  Arena turn, plain stay included, now requires visible-UI section
  verification between turns; wrong-section proof needs exactly one
  agreeing active control; HTTP 401/403/other errors are coded stops;
  placeholder trigger labels (a bare `Model` button) and duplicate
  picker/catalogue labels in any visual spelling fail closed;
  explicit section/owner choices must agree across dual namespaces
  and spellings; concurrent switch operations and restored
  snapshots cannot dispatch on stale proof. Arena remains unmapped
  and fail-closed with no live dispatch.

- One-browser/multi-account hardening: profile validation before
  any planner action (an invalid/nonexistent profile closes and
  evicts nothing), closing-window races closed (new work waits and
  reacquires through the planner instead of using a dying
  context), profile work leases wired from harness/MCP account
  resolution into the runtime gate, legacy two-window-per-site
  state reconciled on acquisition, stale challenge/anchor/
  catalogue state cleared on context close/crash, hard tab
  ceilings enforced precisely (`ONE_BROWSER_TAB_BUDGET`), and the
  planner queue, work leases and runtime teardown bounded.
  Real-Chromium fixture tests cover persistent-profile isolation
  across an account switch and SIGKILL crash recovery. Still
  integration work: account-card tab, default tab-budget/
  parallel-tab planning, completed-conversation confirmation,
  unsent-draft tracking, budget config, doctor/MCP one-browser
  status, and a cross-process window cap.
- Arena section/switching hardening (lane 4): every dispatch-allowed
  Arena turn, plain stay included, now requires visible-UI section
  verification between turns; wrong-section proof needs exactly one
  agreeing active control; HTTP 401/403/other errors are coded stops;
  placeholder trigger labels (a bare `Model` button) and duplicate
  picker/catalogue labels in any visual spelling fail closed;
  explicit section/owner choices must agree across dual namespaces
  and spellings; concurrent switch operations and restored
  snapshots cannot dispatch on stale proof. Arena remains unmapped
  and fail-closed with no live dispatch.
- Security/config-trust hardening: relative environment directories
  are refused (`INVALID_BROWSER_ENV_PATH`, value never echoed) so a
  host working directory cannot supply config or profiles;
  prototype site keys in browser.json are refused on every read
  path; connections.json gets the same symlink/owner/world-writable
  refusal as browser.json and registry writes refuse untrusted
  directories and planted lock files; the diagnostics log
  deep-sanitizes entries, refuses symlinked log/directories, and
  drops planted or oversized prior lines; untrusted option keys and
  Arena routing hint values are no longer echoed into errors; and
  catastrophic host tool-schema patterns escalate instead of
  backtracking against model-supplied arguments.
- Tool-bridge hardening: confusable/truncated/swapped marker drift
  and more English and Persian/Dari prose-completion claims repair
  instead of passing as final answers; repair-template placeholders
  are never dispatched; chunk framing is charged against the prompt
  bound and chunk call ids cannot forge framing; missing-parts
  naming only unsent parts is an ack repair; schema delivery is
  claimed only on a final dispatch, not a non-final chunk part.
- Hosts hardening: capability projection is an allowlist and
  conflicting duplicate identities fail closed on the OpenCode and
  DeepSeek Harness faces; MCP enforces its advertised schema (exact
  tool names, no extra keys) and allowlists chat results and error
  codes; DSH routes reject prototype keys; tool opt-ins may name an
  exact ui3 identity without carrying across accounts; a disposed
  OpenCode2 hook fails closed and scope headers never leak to
  foreign providers.
- Stall hardening: dispatched stalls are reconciliation-gated,
  preflight is bounded, and Enter recovery is proven before use;
  an uncertain dispatch is never blindly resent.
- Proven-pattern hardening: structural layout fingerprint (shape
  hash only, validated before it reaches the diagnostics log) with
  bounded snapshot diff, a failure taxonomy, and
  docs/HARDENING-PATTERNS.md mapping proven patterns to this code.
- One-browser runtime wiring: planner-gated context acquisition —
  one open profile per site (idle account switch closes the
  previous window; live work refuses with
  `ONE_BROWSER_SWITCH_BLOCKED`), at most three site windows open
  at once by default with least-recently-used idle eviction or a
  precise `ONE_BROWSER_WINDOW_BUDGET` refusal, and idle cleanup
  closing the idle site context. Profiles/sign-ins stay on disk
  and reopen on next use. Account-card tab, in-window tab caps,
  completed-conversation confirmation and doctor/status wiring
  remain integration work; five sites still fail closed.

## [0.3] - 2026-12-21

Released as tag `v0.3` with `maxrouter-0.3.tgz` and the SBOM. The
detailed change notes first written for this release were carried
forward and extended in the [0.4] section above when that version
superseded it a day later; this entry restores the shipped 0.3
record so the release history has no gap. In summary, 0.3 brought:

- The eighth site, DeepSeek Chat, as a login-gated structural
  toggle-mode driver, alongside candidate drivers for the other
  gated sites, all failing closed until a reviewed signed-in map
  exists; Arena signed-in structural evidence recorded with the
  driver kept fail-closed, and Arena human-clearance resume so the
  owner can clear a challenge manually and the exact connect step
  continues.
- Accounts 2–5 activation and multi-account/one-browser runtime
  wiring, the seeded eight-site acceptance matrix in the default
  tests, and the canonical `maxrouter-bugs.jsonl` bug monitor with
  Duck.ai/Gemma/Arena diagnosis.
- Connect fixes and deep hardening across the runtime, Duck.ai 418
  fail-fast with precise detection (never resent or bypassed),
  network/doctor diagnosis, and the recorded live Magpie proof for
  Gemma; Duck.ai on the owner's Windows/browser remained unproven.
- CI hardening for the release gate: browser suite sharded across
  runners, timing-sensitive fixtures given headroom, deadline
  hierarchy, retained 403 stop, and crash profile recovery.

## [0.2] - 2026-12-20

Display version is two numbers (0.2, 0.3, …, 1.0) by owner decision;
`package.json` keeps the internal three-part semver form only
because npm tooling requires three parts. Tag and release title are `v0.2`.

- Arena section routing/switching decision layers: Text/Code/
  Side-by-Side/Search taxonomy with explicit-only Auto/MaxRouter
  router labels (never silent substitution, never a named backend),
  per-section scoped identity, and fail-closed dispatch while every
  Arena section remains unmapped. The routing gate is wired into the
  runtime; the section switcher is fixture-proven and still needs a
  reviewed signed-in Arena map before any live dispatch.
- Multi-account foundation (up to 5 accounts per site): isolated
  profile per account, account registry/routing/catalogue identity,
  no silent account failover, and doctor/status account projection.
  Host-surface account selection wiring is still integration work;
  hosts without it keep using the migrated Account 1.
- One-browser/one-window-per-site decision layer and window manager:
  one window per site slot, models inside the site window (never a
  window per model/agent), bounded tabs/windows and serialised
  account switching. Runtime context/tab-management wiring is still
  integration work.
- Line-by-line hardening across the runtime, UI discovery, provider,
  harness/MCP, checkpoint/compaction/stall and tool-call paths, with
  the former GAP repros promoted to passing regressions (no
  `test.failing` cases remain). A settled zero-selectable native
  catalogue (for example G4F's gated `Models 0` shape) is
  `BROWSER_CATALOGUE_EMPTY`; `BROWSER_CATALOGUE_INCOMPLETE` is
  reserved for a catalogue that never settles or cannot be proven
  complete.
- Validation (2026-12-20): build and typecheck pass; `npm test`
  1348 passed, 3 skipped, 0 failed (1351 tests, 92044 expects,
  92 files); `npm pack --dry-run` 91 files; doctor `ok: false`,
  2/7 ready. Five sites still fail closed and all
  `liveChatVerified` flags remain false.


- Rename the project from Multiverse Auth to **MaxRouter**: package name
  `maxrouter`, install string `github:ali-shortcuts/maxrouter`, Magpie
  display name "MaxRouter · Browser only", `maxrouter` /
  `maxrouter-doctor` / `maxrouter-mcp` binaries, `maxrouter-<site>`
  DeepSeek Harness routes, `maxrouter_*` MCP tools and the
  `[[MAXROUTER_TOOL_CALL]]` marker. Compatibility is preserved:
  `~/.config/opencode-multiverse-auth` is dual-read under
  `~/.config/maxrouter` (writes go to the new directory, connection
  references carried over), an existing legacy browser-profile root is
  used in place, `MULTIVERSE_CONFIG_DIR` / `MULTIVERSE_BROWSER_DIR` are
  still read, and the `multiverse-<site>` routes, `multiverse_*` MCP
  tools, old binary names/paths and the exact legacy tool-call envelope
  remain accepted aliases. Chunk prompts instruct
  `[[MAXROUTER_TOOL_RESULT_ACK]]` / `[[MAXROUTER_TOOL_RESULT_MISSING]]`
  with the exact legacy `[[MULTIVERSE_TOOL_RESULT_*]]` forms dual-accepted
  for in-flight deliveries. Conversation/agent headers now emit only
  `x-maxrouter-conversation-id` / `x-maxrouter-agent-scope`; the legacy
  `x-multiverse-*` spellings remain accepted on read, never emitted, and
  both spellings present must agree exactly (neither takes precedence;
  a disagreeing/invalid/empty alias fails). Legacy-only internal names
  with no alias (dummy `.invalid` base, inspector format tags) are
  documented in README's rename section. Brand-neutral `BROWSER_*` error codes are
  unchanged; the DSH wrapper prefix is now `MAXROUTER_<code>`. Rename
  status: an npm registry lookup for `maxrouter` returned HTTP 404 on
  2026-12-19 (name unclaimed at check time, not reserved) and the package
  is **not published**; the GitHub repository rename to
  `ali-shortcuts/maxrouter` is pending, so that install string does not
  resolve yet.
- Tool-calling robustness in the shared runtime: malformed site tool
  requests are classified with at most two bounded repair rounds and
  precise failure codes; tool arguments bounded at 128 KB, schemas at
  96 KB, results nonce-framed as untrusted data. Sequential calls only;
  still a guarded text-marker bridge, not native website function
  calling. Exercised through the OpenCode, DeepSeek Harness and MCP
  paths.
- Stall resilience wired into the runtime: read-only preflight checks
  before dispatch, durable hash-only checkpoints for keyed/agent turns,
  pause/resume across a human-solved challenge or manual re-login, and
  explicit-only provider switching. No automatic retry, failover or
  silent model substitution; CAPTCHAs are never solved or bypassed.
- Opt-in turn-pair selector mode (`turnMode: "turn-pair"`) with strict
  user/assistant alternation proof, fixture-proven only. No production
  site map enables it; G4F, AskAI, T3, Infinall and Arena still fail
  closed and all `liveChatVerified` flags remain false.
- `doctor` emits a per-site `mappingReport` from the declared
  `SITE_SURFACES` inventory, naming missing surfaces instead of implying
  them.
- DeepSeek Harness examples corrected to profile patch overlays for the
  active profile's `cordis.patch.yml` (insert/override-by-id rows, no
  duplicate mounts of canonical `dsh-base` rows); MCP reconnect stays
  disabled. Installed-DSH acceptance remains open.
- OpenCode 2.6.4 real-host fixture proof: a real install (temporary
  home) ran the full read/edit/write tool loop against a scripted
  site-model double, including sequential calls, error results,
  malformed/parallel refusals, a 60 KB write, Persian/Unicode content,
  two-agent scope separation and stall continuation across a host
  restart. Host-contract evidence only, not live-website acceptance.
- Wire scoped model identity v2 into discovery (`ui2-…` binding
  site/mode/modality/provider/UI value, router labels flagged, legacy
  `ui-…` migration only via a unique live match, otherwise fail-closed),
  the L0–L5 tiered model-test protocol into harness/MCP
  `maxrouter_model_test` (dispatch-free to L1 by default, L5 blocked
  without a host coding-loop probe; advertised `tool_call` only at
  validated unexpired L4+, forged/expired flags read untested),
  long-session compaction rollover (explicit host summary only, never
  invented; validation before any stale retire/eviction, original-history
  aliasing after rollover), oversized tool-result chunk-ack delivery
  (exact-ack parts, missing-parts resend bounded, uncertain ack never
  resent or served as the final answer; spill only from an explicit
  verified descriptor, no silent truncation), and agent
  loop/prose/marker-drift/schema guards, now **fail-closed**: guard
  exceptions, malformed decisions and unprovable schema keywords refuse
  with precise codes instead of passing the call to the host. Stall/
  checkpoint/preflight remain wired as above. Fixture evidence only;
  no site promoted, all `liveChatVerified` flags remain false.
- Refuse untrusted local config at read time: current and legacy
  `browser.json` that is symlinked, foreign-owned or world-writable is
  refused (`BROWSER_CONFIG_UNTRUSTED`, nothing honored); group-writable
  warns via `doctor`; foreign/world-writable `executablePath` targets
  are refused. Windows ACLs are not verified.
- Retire `BROWSER_SEND_NOT_DISPATCHED`: it is no longer emitted (the
  0.1 (patch 8) entry below is historical). Absence of dispatch evidence after
  a delivered Send click — or after the bounded Enter recovery allowed
  only when the click provably never delivered — now fails
  `BROWSER_TURN_UNCERTAIN` for reconciliation from evidence, never a
  "nothing was dispatched, send again" verdict; the dead provider
  guidance message for the retired code is removed.
- Add acceptance scripts: `scripts/opencode-acceptance.mjs`
  (`npm run acceptance:opencode`; installed-OpenCode host contract
  against a scripted double, no live website) and
  `scripts/dsh-acceptance.mjs` (offline overlay/route-gate checks;
  SKIPs are never installed-DSH acceptance).
- Durable checkpoints gain a bounded hash-only `internalPhase` marker
  (kind, repair/send/part counts, nullable prompt hash; older checkpoints
  without it remain readable), so a chunk-ack/marker/guard repair answer
  that landed before a host restart fails closed instead of being served
  as the host final or resent.
- Reaudit R6/R7 host wiring remains open, named precisely: the chunk-ack
  and compaction-safety runtime mechanisms are fixture-proven and
  chunk-ack runs automatically on every tool-continuation path reaching
  the runtime, but a spill descriptor (`spill`/`spill_summary`/
  `spill_read_tool`) or compaction fields (`compaction_summary` +
  `compaction_explicit`) reach the runtime only if injected into the
  provider primary request body (standard Magpie/OpenCode generates
  none; OpenCode auxiliary compaction fails closed) or, for message-level
  `spill` only, a direct harness tool message. The harness top-level
  allowlist, MCP `maxrouter_chat` schema and DSH adapter expose no such
  fields; DSH spill-locator text and summary-in-history pass as ordinary
  message text, not a verified descriptor or rollover.

- Owner tool opt-in (`toolOptIns`): the owner may explicitly enable tools
  for one exact `ui2-…` model identity with the exact acknowledgement
  `"enable tools (untested)"` and a bounded `issuedAt`/`expiresAt` window
  (default TTL 7 days). The model stays labelled
  `· tools untested (owner enabled)` with its tested L0–L5 tier unchanged;
  malformed, duplicate, revoked, not-yet-issued or expired entries fail
  closed. This never fabricates an L4 claim; the guided
  `maxrouter_model_test` L4 probe remains the path to proven tool use.

## [0.1] - 2026-12-19 (patch 16)

- Add an experimental OpenCode 2.x provider tool bridge: site models can request one host-provided OpenAI-compatible function at a time using a strict text marker, and the adapter returns a standard assistant `tool_calls` response. OpenCode remains the only executor of local file/search/edit/shell tools and applies its own validation and permissions. Tool results are correlated to the pending call and framed as untrusted data. This is not native website function calling, does not support parallel calls, and is not yet verified in an installed OpenCode coding session.
- Preserve legacy hash-only `ConversationPool.find` continuation compatibility while still requiring exact message history and pending-call correlation for tool-result continuations. Add response-shape, marker, conversation and history regressions.
- Add an experimental native DeepSeek Harness `LlmAdapter` and seven allowlisted provider routes. Only Duck.ai and Gemma currently expose models through reviewed offline maps; the other five remain fail-closed. The adapter projects DSH text/tool history through the bounded single-call marker bridge, returns native DSH text/tool-call chunks, and disables automatic retries so uncertain browser turns are never replayed. Add the complete DSH coding-agent composition example and contract tests. The separate official DSH MCP-client companion remains supported. Neither integration claims native website function calling or installed-DSH acceptance.

## [0.1] - 2026-12-09 (patch 15)

- Fix round-2 model tests after a partial round 1 (owner v0.1 (patch 8): round 1 requests reached the models, round 2 no request reached / no answers). One model generating past the observation bound left its turn uncertain under the identical probe transcript shared by every model, so the transcript-wide uncertain mark refused all six models in round 2 with zero dispatch. Uncertain state for keyless fresh-start probes is now scoped to the model that actually dispatched (a different model's explicit test is not a replay; keyed/agent/continuation turns keep the transcript-wide guard), uncertain entries/tabs are quarantined from capacity eviction, idle sweep, retirement and warm-tab reuse so reconciliation evidence survives, and reconciliation waits bounded for background observation to settle instead of refusing instantly.

- Fix CAPTCHA mid-burst model tests (owner v0.1 (patch 6): parallel tabs dispatch and models answer, but a CAPTCHA appears, the owner solves it manually, answers are not returned/recorded, and round 2 fails 6/6 `409 BROWSER_TURN_UNCERTAIN` with the probe tab closed). Probe submit instants are now staggered (2 s apart, max 4 parallel tabs) so the burst is less bot-like, and a challenge seen on any probe tab pauses new dispatches site-wide until the human clears it. CAPTCHA handling stays detect-pause-human-resume, never solved or bypassed: a probe pauses pre-submit for a bounded human window (default 5 min, `captchaWaitMs`) and dispatches once only after the challenge clears; post-submit completion observation extends by the same window plus a generation grace, independent of the host abort, so a manually solved challenge still records the landed answer. Uncertain fresh-start probes reconcile against the originating tab's evidence on the next identical probe (landed answer recorded and served to the same model; exact undispatched draft clears the mark; no evidence keeps the refusal, nothing is replayed; keyed/continuation semantics unchanged). Probe tabs stay warm in the isolated window and are reused across rounds instead of closing/reopening; the catalogue stays cached after one discovery. A waiting challenge surfaces precisely as `BROWSER_CAPTCHA_REQUIRED` with a `challenge-waiting` detail even when the host request timed out during the pause.

- Fix filled-but-never-sent model-test probes (owner v0.1 (patch 5) screenshot: wide window, sidebar expanded, composer filled with the probe, model selected, Send visible, message never dispatched; models selected one by one without sending, page refreshing between probes). Root cause: keyless fresh-start probes serialized on the one connected tab, so with slow live generation the host's parallel probes (4 concurrent, per-probe timeout) aborted in queue or after fill, before dispatch. Keyless fresh-start probes now run on bounded parallel tabs (max 4) in the same isolated browser context/window — a new tab in the plugin's own browser, never the user's everyday Chrome or profile — while keyed/agent/continuation turns stay serial on their conversation tab so memory continuity is exact (same conversation reuses its tab and sends only the new turn). A closed connected tab remains a retained stop and is never replaced by a probe tab. Duplicated New Chat/model-trigger controls resolve to the one usable button instead of forcing a home reload per probe. A host per-probe timeout landing after fill still dispatches a fresh-start probe once and observes/records completion (user cancels still stop pre-submit; continuations never opt in). Host abort/timeout failures now report `BROWSER_CANCELLED` with their stage instead of a misleading layout/UI-timeout code.

- Recover after connected-tab closure by promoting only an already-open same-origin warm page that is idle, certain and free of a recorded navigation failure. Wait up to five seconds for short cleanup; recovery itself opens no replacement tab or context. Otherwise preserve `BROWSER_SESSION_TAB_CLOSED`; never replay an uncertain turn.
- Text-only host compatibility: ignore optional MCP/function schemas when tool choice is absent, automatic or none. Required native calls and tool-role history still fail before dispatch. Synthetic bridge tests do not claim to capture an installed OpenCode Agent payload.
- Gemma model discovery maps role-based options and excludes a paid choice only when an explicit nested/sibling Upgrade badge is present; names containing “Upgrade” are not filtered by substring, and direct selection is rechecked.
- Add a regression for Magpie's `max_tokens: 16` probe shape; unsupported sampling limits are ignored because the website UI controls generation.
- Add an OpenCode local stdio MCP example and setup guide for pairing a native tool-capable primary model with this text-only browser bridge; local file and shell actions stay owned by OpenCode.
- Exercise own-site cookie parsing for every registered site origin using synthetic values only. This verifies domain scoping, not live login; five chat maps remain incomplete and all `liveChatVerified` values remain false.
- Validation is local/synthetic only. No live prompts or site acceptance were performed; all `liveChatVerified` values remain false.

## [0.1] - 2026-12-09 (patch 14)

- Fix Gemma Test Models probes that reached a visible composer before the site's chat handlers finished hydrating, leaving the test unsent. A Playwright trial click's 10-second timeout is an actionability bound, not a 10-second settle; it returns immediately when the control can be focused. Fresh Gemma probe tabs now wait 10 seconds after the fixed-origin navigation before model selection and Send. This is restricted to Gemma keyless probe tabs: Duck.ai and connected-tab continuation behavior is unchanged. A synthetic Chromium regression proves no early dispatch and exactly one dispatch after the settle; it adds no live-site acceptance evidence.

## [0.1] - 2026-12-16 (patch 13)

- Luna zero-dispatch and rounds 5-6 silent zero: owner proof on 0.1 (patch 12) — five models green, GPT-6 Luna red with no request and no error; rounds 5-6 requests stop arriving. Reproduced: a slow default model times out at the host bound, leaves an in-flight/uncertain mark, and the next round refuses instantly (4 ms) with zero dispatch and no named cause; as models accumulate such marks, later rounds degrade model by model to silent zero. Fixes: lone user turn sends the raw prompt instead of the transcript wrapper; abbreviated picker trigger labels (6 Luna) no longer pay a redundant picker cycle per probe; in-flight identical probe waits bounded and serves the landed answer instead of instant refusal; reconcile evidence broadened (thinking-surplus, site-error/rate-limit alert clears mark, busy-stuck landed answer) with fail-fast and sniffer snapshot on every refusal; sendChat completes when the busy marker sticks after the answer landed; host timeout during send-and-wait captures ans/busy/err counts into banner and diagnostics log. Fixtures: 8 rounds x 6 models dispatched 6/6 every round; rate-limit pushback rounds dispatch 6/6 with every failure named, never silent zero; slow Luna round 2 serves late answer, round 3 fresh dispatch.

## [0.1] - 2026-12-16 (patch 12)

- Endurance rounds: owner proof on 0.1 (patch 11) — Test models rounds 1-2 exact, rounds 4-5 zero requests. Reproduced: after ~12 rapid guest chats the site raises an interactive challenge; the site-wide gate holds queued probes, host per-probe timeout dropped queued (unfilled) probes silently, and caller errors were bare timeouts with no stage/challenge/state (sniffer blind spot). Fixes: fresh-start probes survive host timeout across all prep stages (lane queue, navigate, select, fill, gate) and dispatch once when a slot frees or the human solves the challenge; user cancel still removes them. Sniffer extended: stage holder, challenge-waiting surfaced as BROWSER_CAPTCHA_REQUIRED, sanitized state counts in banner and diagnostics log, wider sniffer code coverage. Agent continuation fixed for Duck.ai Reply composer having no model-picker button (exact history-bound continuations only). Gemma parity: neighbourhood-bounded composer/model-trigger resolution against decoys, hydration fill-stability refill, alt New Chat control resolution; Gemma send 'Send message' and UPGRADE-badge exclusion verified against live evidence. Fixtures: Duck.ai 6 rounds x 6 models all dispatched; challenge-at-dispatch-13 shape recovered with exactly-once dispatch; Gemma 6 models x 3 rounds 6/6/6 plus keyed continuation.

## [0.1] - 2026-12-16 (patch 11)

- Send button found: Duck.ai's send arrow is named "Send" and appears only after typing (empty composer has no send button); the map selector `aria-label="Ask"` matched zero elements after fill (`send=0` in the banner), so messages were written but never sent. Map updated to `button[aria-label="Send"]` from live evidence, plus ordered send-candidate resolution (map selector, Send, Ask/Send message/Submit variants, form submit) bounded to the composer neighbourhood with fail-closed ambiguity — Tools/attach/voice can never be clicked. New structural error sniffer: layout/send/dispatch failures capture a sanitized snapshot (nearby button labels/types/testids, counts, viewport, stage; no page text, prompt, URLs, or chat IDs), ride the banner as `btns=...`, and append to a bounded local diagnostics log (`~/.local/share/opencode-multiverse-auth/browser/diagnostics/<site>.jsonl`, last 50 entries; see docs/DIAGNOSTICS.md).

## [0.1] - 2026-12-16 (patch 10)

- Round-2 / agent AUTH failure fixed: every sign-in result carried `expires: 0`, which hosts read as an already-expired credential. A host revalidating the stored credential between rounds dropped it, so round 1 reached some models, round 2 dispatched nothing, and a fresh agent turn failed "API key is invalid" before any request reached the site. The credential is only a local browser-profile reference and now carries a far-future expiry; older expired values are healed on re-sign-in. `BROWSER_LOGIN_REQUIRED` now maps to 502 instead of 401 so hosts surface the precise code and guidance instead of a generic API-key error. After updating, if a site shows disconnected, connect it once so a healed credential is stored.

## [0.1] - 2026-12-15 (patch 9)

- Round 2 no longer bricked by one slow model: uncertain-turn state for keyless fresh-start probes is now scoped to the dispatching model (all six probes share the identical "hi" fingerprint, so one model answering past the observation bound previously made every model fail BROWSER_TURN_UNCERTAIN in round 2 with zero dispatch). Uncertain entries/tabs are quarantined from eviction, idle sweep, retire, and warm reuse so reconciliation evidence survives; reconciliation waits boundedly for in-flight background observation and reports stage reconcile-uncertain. Keyed/agent/continuation uncertain semantics unchanged; the slow model itself is still never replayed.

## [0.1] - 2026-12-15 (patch 8)

- Filled-but-not-sent with no visible CAPTCHA fixed: Duck.ai's permanent invisible-reCAPTCHA badge iframe was counted as an interactive challenge, holding the dispatch gate so probes filled the composer and never pressed send, and the stale gate note poisoned round 2 with zero dispatch. Challenge detection now requires a visible interactive challenge (badge/invisible frames excluded), the gate re-validates and releases stale notes, send requires dispatch confirmation within 3 s with one bounded Enter recovery only when provably undispatched, and uncertain reconciliation is serialized. New precise code: BROWSER_SEND_NOT_DISPATCHED.

## [0.1] - 2026-12-15 (patch 7)

- CAPTCHA-aware model tests: probe submits are staggered (2 s apart) instead of bursting simultaneously; a challenge on any probe tab pauses new dispatches site-wide and waits up to 5 minutes for the human to solve it in the browser window (detect-pause-human-resume, never solved by the plugin), then records the landed answer; uncertain probe turns are reconciled against their tab instead of poisoning the next round with TURN_UNCERTAIN; probe tabs stay warm and are reused across rounds instead of closing and reopening.

## [0.1] - 2026-12-15 (patch 6)

- Model tests no longer fill the composer and die unsent: keyless fresh-start probes run on bounded parallel tabs (max 4) in the same isolated browser window, so slow generation cannot burn queued probes' host timeouts before dispatch; the usable New Chat/model-trigger button is clicked instead of a full home reload per probe; a host per-probe timeout landing after fill dispatches once and records completion (user cancel still stops pre-submit; continuations unaffected). Agent/conversation turns stay serial on their tab with memory continuity intact.

## [0.1] - 2026-12-15 (patch 5)

- Fix narrow-window model tests still dying `BROWSER_LAYOUT_CHANGED: stage new-chat` after the 0.1 (patch 4) home-navigation refresh (owner: page refreshes, requests never reach the site). The narrow home page breaks control uniqueness after navigation: Send/Ask hidden until the composer is non-empty, and/or duplicated composer/send variants (one usable in viewport, one parked off-viewport). Readiness no longer requires Send visibility before typing (`sendChat` resolves Send after fill and verifies it enabled at the final gate; no Send even after fill still fails precisely pre-submit), and duplicated composer/send resolve deterministically to the one usable control (editable, in viewport, clearly dominant area) while equally usable duplicates still fail closed ambiguous. Layout errors now carry bounded structural diagnostics — inner stage, visible composer/send/new-chat/model-trigger counts and viewport size, never page text/selectors/URLs — composed with the runtime outer stage in the host banner (e.g. `stage new-chat inner send composer=1 send=0 new-chat=0 viewport=800x600`), ending stage guesswork.

## [0.1] - 2026-12-14 (patch 4)

- Fix `BROWSER_LAYOUT_CHANGED: stage new-chat` bricking model tests in a narrow plugin window (owner on 0.1 (patch 3): round 1 five of six failed, round 2 six of six, zero later sends). New Chat visibility is responsive layout: a collapsed sidebar hides the button and a wide window may duplicate it, so requiring exactly one visible button was wrong. `freshChat` now uses the control when uniquely visible and otherwise navigates the same tab once to the site's own home URL (allowlisted, same-origin), then proves the fresh page empty and idle; a click that restores stale history takes the same bounded fallback, and a home page that restores history or does not match the map still fails closed. Readiness no longer requires New Chat visibility (the map must still configure it); composer/send uniqueness, site, CAPTCHA and assistant-count checks stay fail-closed. A live generation is awaited, never left; a recorded 403/429 tab is never reloaded; a non-site tab is never navigated.

## [0.1] - 2026-12-14 (patch 3)

- Fix model-test round-2 bricking (owner report: round 1 only the first model answered; round 2 no request reached the website at all). Root cause: the host fires 4 model tests concurrently with a per-probe timeout and an identical probe; a probe aborted after its single submit was marked uncertain, poisoning every later identical probe with instant `BROWSER_TURN_UNCERTAIN`. A dispatched turn is now observed to completion (bounded past the abort) and recorded, so later probes and later rounds send fresh; a turn that never lands still stays uncertain and is never replayed. Coordination state (queue, browser context, catalogue, connected tab, conversation pool) is now shared per site across runtime instances in the process, so a host instantiating the plugin per test serializes on the one tab instead of racing the model picker (`BROWSER_CATALOGUE_UNAVAILABLE` instant failures). Per-probe overhead cut: the model catalogue is discovered once and reused (exact selection still verified live before submit; stale cache invalidates and rediscovers once), and the send-time preserve check uses the unique trigger label instead of another picker cycle. A host conversation key reused with a fresh transcript (new chat in the same session, or one key across model-test rounds) starts a new conversation instead of instant conflict/closed failures; exact retries stay cached and continuations keep every guard. A same-origin tab the user reopened in the isolated window is adopted after the connected tab closes instead of bricking later tests with `BROWSER_SESSION_TAB_CLOSED`. The post-answer existing-conversation page (Reply composer, no visible model picker) is a valid starting state: discovery goes to a fresh chat first and validates there, instead of failing every later test with `BROWSER_LAYOUT_CHANGED` and zero sends; a fresh page that does not match the map still fails closed.

## [0.1] - 2026-12-14 (patch 2)

- Deep hardening + bug-hunter release. New deterministic bug-hunter layer in `npm test`: seeded invariant/fuzz batteries over every parser, validator and state machine, a counted 7,081-case matrix, end-to-end host-path contracts (Magpie → provider → validation → routing → browser seam → response shape), and agent-coding scenarios (very large code payloads with exact fill/read-back, hundreds of parameters preserved, long code answers intact, multi-turn exactness) — over 11,000 executed cases. Unit tests 327 → 371; intercepted-Chromium fixtures 152/152.
- Send path: final pre-submit gate bundle closes the wrong-answer attribution window; completion requires ≥3 stable samples over 1 s (was a 300 ms truncation risk); fast no-Stop answers complete via corroboration; transient alert/duplicate-node settle; terminal empty answers fail precisely; New Chat never enters a live generation.
- Conversations: pool no longer bricks after 1,024 keyless probes; guard sets FIFO-bounded; reconnect clears stale closed markers; a pre-submit abort or transient failure no longer destroys an established conversation; unsubmitted drafts are cleared from the shared composer (exact-match only).
- Cookies: host-only scope by default, never widened to subdomains; scope-aware duplicate detection; expiry type/bounds/millisecond normalization; every rejection names the row and rule; a bare value reports `COOKIE_IMPORT_NAME_REQUIRED` everywhere.
- CAPTCHA: never solved or bypassed. Structural detection (reCAPTCHA/hCaptcha/Turnstile) pauses with `BROWSER_CAPTCHA_REQUIRED` and zero dispatch; after the human clears it in the open browser, the plugin resumes; a persistent challenge fails precisely. Unit + fixture tested.
- Diagnostics: per-code next-step guidance, completed error allowlist, precise doctor/CLI codes, unknown config site IDs isolated per provider.
- Repository cleanup at the owner's request: old PROTOCOL-*.md and DIAGNOSIS.md removed, changelog trimmed to the 0.1 patch line, fresh organized English README. Site status unchanged: Duck.ai/Gemma maps complete (guest); G4F/AskAI/T3/Infinall/Arena incomplete and fail closed. Fixture evidence only from the build VM; live proof is the owner's Magpie test after updating.

## [0.1] - 2026-12-14 (patch 1)

- Fix multi-model testing in one connected tab (owner report: first model answers, the rest fail instantly). `freshChat` now waits (bounded, observation only) for the empty idle chat to actually render after New Chat instead of reading the DOM once and failing on the still-rendered previous answer (`BROWSER_CHAT_NOT_EMPTY` in ~45 ms). A queued probe waits for natural idle (bounded) instead of an instant busy verdict; a live generation is never cleared or stopped. A request with no conversation ID and no assistant history (a model-test probe or retest) begins a new conversation instead of being bricked by duplicate/closed initial-request guards, so pressing Test again works; keyed continuation, ambiguous-branch and uncertain-turn guards are unchanged, and uncertain turns are never replayed. Regression coverage: rapid sequential and concurrent-burst model tests completing in order on one tab, probe during generation, host abort mid-generation, tab closed mid-sequence. Fixture evidence only; live multi-model sequencing on Duck.ai/Gemma still needs live proof (this build VM's Chromium cannot tunnel to the sites; zero live sends were made).

## [0.1] - 2026-12-14

- Version restarted at 0.1 at the owner's request. The plugin, the seven sites and all behaviour are exactly as in 6.1; only the version number changed. Earlier releases under the old numbering were deleted at the owner's request; only the 0.1 patch line remains. (Pre-rule patch releases are shown in this changelog as the two-number version plus a patch qualifier, e.g. 0.1 patch 16.)
