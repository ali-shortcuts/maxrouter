# Handoff — owner changes requested 2026-12-22

Branch: `feat/existing-browser-default` (from main `95ad2f5`).
Product version: v0.5 (two-number display).
Status legend: done / in progress / blocked / not started.
This file is updated at every section commit. If work stops early,
the "Next-agent fix list" at the end is the exact continuation.

## Owner-requested changes, in his terms

### (a) Sites open as a tab in his already-open Chrome — done
Never a second Chrome window/profile as the default.
- Absent or `true` `existingBrowser` = existing-browser default for
  all eight sites; only explicit `"existingBrowser": false` (or an
  account-slot entry) opts into the isolated profile.
- Bridge/extension unreachable → precise setup-guidance failure
  (`EXISTING_BROWSER_NOT_SET_UP` / `EXISTING_BROWSER_NOT_CONNECTED`),
  never a silent second window.
- Files: `src/browser/options.mjs` (`existingBrowserEnabled`),
  `src/browser/provider.mjs`, `src/browser/harness.mjs`,
  `src/browser/existing-browser.mjs`,
  `src/browser/connection-command.mjs`,
  `src/browser/account-management.mjs`, `index.mjs`,
  `src/doctor.mjs` (bridge probe + `existingBrowserBridge` report).

### (b) Background auto-detection, no Confirm tab — done
After he manually signs in in the site tab (including Continue with
Google, always manual), MaxRouter detects the signed-in surface in
the background, discovers models and lists them in Magpie
automatically. No MaxRouter Confirm tab, no "Confirm session and
discover models" click in the default path (the step is removed,
not auto-clicked).
- Bounded watch (`captchaWaitMs`, default 300000 ms, poll ≤2 s),
  precise `BROWSER_LOGIN_REQUIRED` / `BROWSER_CAPTCHA_REQUIRED`
  timeout errors, `dispatchAttempted:false`, resumable.
- Never clicks login/Google/Terms/CAPTCHA; never reads, copies or
  exports cookies/tokens/storage.
- Duck.ai/Gemma/Arena/DeepSeek discover+chat via extension;
  G4F/AskAI/T3/Infinall open their tab, allow manual sign-in, then
  fail closed `EXISTING_BROWSER_SITE_UNSUPPORTED`, zero models.
- Files: `src/browser/existing-browser.mjs` (authorize flow),
  `src/browser/connection-command.mjs` (log line),
  `src/browser/provider.mjs` (labels/guidance).

### (c) Cookie method works for every site — done
Recognises the site's own cookie in the shapes users actually paste.
Shapes broken before, accepted now (every site, own-site validated
only): DevTools tab-separated name/value rows; JSON name→value
object maps; JSON rows without a domain (belong to the selected
site host); full curl commands carrying a cookie argument;
far-future exporter expiries (clamped to the browser ~400-day cap
instead of rejected); bare value for Infinall (maps to the exact
reviewed `refresh_token`). Bare value elsewhere refuses precisely,
naming the exact accepted forms (Arena guidance names the
`arena-auth-prod*` rows to paste together — one bare value cannot
name its chunk row; full suffix not established, never invented).
Multi-row exports with Google-domain rows beside own-site rows
import the own-site rows and drop/count the Google rows. Google,
other-site, sibling-subdomain, partitioned and expired rows are
never imported. Validate-before-launch, one import mutation into a
fresh isolated profile, paste never stored/logged, row-level errors
only (row index + rule). After a valid import, signed-in detection
and model discovery run automatically with no Confirm click; a
not-signed-in import fails precisely (`BROWSER_LOGIN_REQUIRED`)
with zero dispatch and no retry loop.
- Files: `src/browser/cookies.mjs`, `src/browser/confirmation.mjs`
  (helper auto-validates after import; manual Confirm remains only
  as a retry after a consent/language screen),
  `src/browser/provider.mjs` (`cookiePastePromptError` guidance).

### (d) Map all sites and cookies first, then recognise — done
Explicit per-site map `SITE_COOKIE_MAP` in
`src/browser/cookies.mjs`, mirrored in `docs/COOKIES.md`: own domain
scope, primary session cookie name/pattern only where established
(Infinall `refresh_token` exact; Arena `arena-auth-prod*` chunked
family from owner DevTools names-only evidence 2026-12-22, with
supporting `arena_acq_source`, `arena_device_id`,
`arena_visit_id`, `cf_clearance`; every other primary name
unknown, never invented), dropped/refused rows, accepted paste
shapes (`COOKIE_PASTE_SHAPES`), and driver status so recognition is
never presented as chat readiness for an unmapped site. Unknown
rows are completed by owner evidence of cookie NAMES only (never
values): the DevTools Application > Cookies name column for that
site's domain after manual sign-in.
- Files: `src/browser/cookies.mjs`, `docs/COOKIES.md`, `AGENTS.md`
  (owner revision section), `README.md`, `CHANGELOG.md`.

### (e) Install must not depend on an unpublished tarball — done
Correction (install lane, verified live 2026-12-22 ~14:57 Kabul):
the v0.4 release now exists (tag v0.4 = `95ad2f5`,
`maxrouter-0.4.tgz` + SBOM), so the tarball route is no longer
blocked; stale "latest release: 0.3" docs were themselves a bug
and are corrected to 0.4. Documented setup also works from a git
clone with exact Windows steps, needing no release asset.
Chrome cannot silently install an extension: one-time Load
unpacked + setup script + `.reg` import + browser restart stays
manual, stated plainly. Doctor says whether the bridge is
reachable and which one-time step is missing.
- Files: `docs/EXISTING-BROWSER.md`, `docs/INSTALL-MAGPIE.md`,
  `docs/ONE-BROWSER.md`, `README.md`, `src/doctor.mjs`,
  `extension/manifest.json` + `integrations/browser-extension/manifest.json`
  (version 0.5), `package.json`, `package-lock.json`.

## Test evidence
- New: `test/browser/existing-browser-default.test.mjs` (7 tests:
  helper semantics, login→ready auto-discovery once with commands
  exactly open/state/discover and no Confirm, challenge timeout,
  bridge-absent precise failure with no second window, explicit
  false isolated opt-in, unwired site fail-closed, doctor bridge
  reachable/unreachable).
- New: `test/browser/cookie-map-shapes.test.mjs` (8 tests: map
  completeness/unknowns, every accepted shape × all eight sites,
  bare-value mapping/refusal, Arena chunk rows + Google rows
  dropped, cross-site/Google/partitioned/malformed refusal,
  far-expiry clamp, helper post-import auto-discovery, not-signed-in
  precise failure).
- Updated: cookie/confirmation tests for auto-validate; 88
  default-flip failures across 31 test files triaged (isolated
  fixtures opt in with `existingBrowser: false`; default
  expectations updated). Two product bugs found by that triage and
  fixed: doctor crashed on broken custom selectors under the new
  default (now diagnosed by name); second extension manifest still
  at 0.4 (now 0.5).
- Targeted runs (2026-12-22, this VM): cookie+confirmation files
  89 pass / 0 fail; doctor 27/0; connection-command 14/0;
  host-accounts 19/0; opencode2+harness+policy+final-hosts+e2e
  119/0; remaining 23 files all pass after the manifest fix;
  existing-browser + default + extension-policy + v04 audit 33/0.
- `npx tsc --noEmit` pass; `npx tsc -p tsconfig.json` build pass.
- Full unit suite (`bun test`, this VM, 2026-12-22): first run
  before triage 2142 pass / 6 skip / 88 fail; after triage
  2219 pass / 6 skip / 18 fail; then 2235 pass / 6 skip / 1 fail
  (the one failure was this file showing the internal three-part
  version, since removed; `test/version.test.mjs` re-run green
  after the removal — see PR body for the exact final evidence
  bound to the PR head SHA).
- NOT_RUN: DSH typecheck (`tsc -p tsconfig.dsh.json` fails in this
  VM on missing `@deepseek-ai/dsh-llm`/`cordis`/`schemastery`
  modules — pre-existing environment gap); browser fixture suite
  unless recorded in the PR; all live site testing (guest sites
  never live-tested, no sign-in anywhere, synthetic cookie
  fixtures only). Live model/chat through the extension remains
  fixture-only until owner Windows proof.

## Next-agent fix list (only if unfinished)
1. If the full unit suite rerun shows failures: file paths come
   from the suite log; isolated-subject fixtures opt in with
   `existingBrowser: false`, default-subject expectations follow
   (a)/(b) above. Acceptance: `bun test` 0 fail.
2. Push branch + open PR against main via the GitHub connector
   snapshot route (git push from this VM does not work; read
   `/opt/hatch/connectors/github/CONNECTOR.md` +
   `references/snapshot-push.md`). PR body: behaviour change,
   per-site cookie map status, shapes broken→accepted, exact gate
   counts + NOT_RUN list, exact one-time Windows setup steps,
   honest limits. Acceptance: PR number/URL + exact head SHA,
   check runs verified on that head.
3. Do NOT merge, release, tag or publish without separate owner
   instruction. Never write close/fix/resolve before an issue
   number anywhere.

## Parallel audit lanes integrated (2026-12-22)
Read-only lanes audited main `95ad2f5` (pre-change) in their own
workspace dirs; reports:
`~/workspace/maxrouter-audit/lane-cookie-map/COOKIE-MAP-AUDIT.md`,
`~/workspace/maxrouter-audit/lane-tests-ci/TESTS-CI-AUDIT.md`.
- Cookie-map lane confirmed the pre-change state this branch
  replaces: no per-site cookie-name map existed; bare value refused
  on 7/8 sites; JSON object map, DevTools tab copy, domain-less
  JSON rows and whole Copy-as-cURL all refused; primary names
  unknown except Infinall `refresh_token`, Arena prefix only.
  Its synthetic parser execution was NOT_RUN in that lane; the
  synthetic matrix was run here instead (shape × eight sites in
  `test/browser/cookie-map-shapes.test.mjs`, counts above).
- Tests/CI lane: local baseline NOT_RUN in that lane; CI baseline
  PR #69 head `74c5082` = 21 success / 9 skipped / 0 failure, with
  DSH types and files-7/8 absent from the unique success list — all
  22 required checks are NOT claimed green on that SHA;
  `scripts/release-ci-gate.mjs` is the arbiter on the exact SHA.
  Trap recorded: new `.node.mjs` fixtures are not in CI unless
  added to the ci.yml explicit files list; bun `*.test.mjs` files
  are auto-discovered (both new test files here are `.test.mjs`).
  PR #65 (uncertain-turn guard) stays separate: mergeable dirty,
  absent from main, port separately — not bundled into this PR.
- Install/doctor lane (`lane-install-doctor/INSTALL-DOCTOR-AUDIT.md`):
  v0.4 release exists (correction above); stale latest-release docs
  corrected here (F1). Already implemented in this branch: default
  Connect (F4), doctor bridge probe with NOT_SET_UP/NOT_CONNECTED
  states and `existingBrowserBridge` report (F6/F7 core), clone
  install route + folder-must-stay-put warning (F3/F8 documentation
  half), default-mode docs reframing (F9), fixture tests (F10).
  Remaining from that lane, recorded for the next agent: F2
  PowerShell build/pack variants + `npm ci` in local-checkout
  route; F5 CLI precise-error printing and setup post-check ping
  poll (setup currently exits 0 unverified; `.reg` import + browser
  restart unverified); F8 version handshake/skew warning and
  stable extension ID; two package copies have no version-skew
  detection; `github:` Magpie route never verified in Magpie and
  gives no on-disk `extension/` path. Acceptance tests per item
  are in the lane report F1-F10 table.
- Parallel lanes ordered 2026-12-22 15:06 Kabul, disjoint sections,
  each its own PR, none merging (PR numbers recorded when known):
  (1) PR #65 uncertain-turn guard port, separate small PR;
  (2) stale-release/install docs + local-checkout `npm ci` step
  (this branch already corrected the release lines minimally —
  README/INSTALL-MAGPIE/READINESS — lane owns the rest);
  (3) extension manifest key + version-skew detection
  (`extension/`, setup script; this branch only bumped manifest
  versions to 0.5 and documented the path-derived ID warning);
  (4) CLI precise-error surfacing (`bin/maxrouter.mjs` error paths;
  untouched here). This branch's scope stays: default
  existing-browser tab + background auto-discovery with no Confirm
  tab, per-site cookie map + parser recognition, doctor
  existingBrowser fields, and this handoff report.
- Docs/install lane completed: PR #70
  (https://github.com/ali-shortcuts/maxrouter/pull/70), head
  `7be3acd0edaf2d4af36015d003ff41031f88b0ca`, branch
  `docs/install-route-fixes` on main `95ad2f5`, 4 files +156/-29,
  stale 0.3 corrected to 0.4, clone route with `npm ci` +
  PowerShell, `github:` route labelled unverified in Magpie;
  version+package tests 24 pass / 0 fail in that lane, full suite
  NOT_RUN there (CI on the PR is its gate). Not merged. This
  branch's minimal release-line corrections overlap that PR's
  files; whoever merges second resolves the overlap.
