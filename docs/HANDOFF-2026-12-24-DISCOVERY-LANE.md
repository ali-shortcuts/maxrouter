# Handoff 2026-12-24 — discovery login + extension response lane

Branch `fix/discovery-login-response`, base `3fe4b0e` (v0.7). Not merged,
not released, version not bumped; merge needs the owner's separate word.

## Owner monitor evidence, read exactly (283 events, 2026-12-21..24)

- `BROWSER_LOGIN_REQUIRED` x97: 88 are stage `model-discovery` on
  v0.3/v0.4, one identical note per site per hour (host model polling
  while not connected), split evenly across arena/duckai/deepseek/
  gemma. Only 7 are v0.7, all stage `login-state` blocked once per
  site during a connect gate wait.
- `EXISTING_BROWSER_RESPONSE_INVALID` x13: all v0.6, stage
  `connect-browser`, inside four minutes on 2026-12-23. That shape is
  the annotated tab-state reply defect already fixed in v0.7
  (`clientVersion`/`contentVersionSkew` accepted on revalidation,
  regression test in `existing-browser-default.test.mjs`); no v0.7
  event carries this code.
- `BROWSER_LAYOUT_CHANGED` deepseek x11 + gemma x4 (14 on v0.7) and
  `BROWSER_CATALOGUE_UNAVAILABLE` arena x12 (v0.7) remain open and
  need live-page evidence, below.

## Fixed in this lane

1. Guest sites no longer demand login when no profile is presented:
   provider `models()`, the `refresh-models` action and the chat
   entry now report `EXISTING_BROWSER_NOT_CONNECTED` (existing-browser
   mode) or `BROWSER_ACCOUNT_NOT_CONNECTED` (isolated mode) for
   guest-mapped Duck.ai/Gemma; login-gated sites keep
   `BROWSER_LOGIN_REQUIRED`, and a presented credential for another
   account stays a login/identity failure.
2. Discovery-note monitor coalescing widened from one minute to six
   hours per code: hourly host polling wrote one identical failure
   per poll per site and evicted real failures from the 300-event
   monitor. A changed code still records immediately and
   `lastDiscoveryError` state still updates on every note.
3. Every `validateExistingBrowserResponse` refusal now names the
   rejected field (`validationField`, closed field names only, never
   values), so the next response-invalid event says exactly which
   field drifted instead of a generic reload instruction.

## Still needs the owner's live browser (do not invent selectors)

- DeepSeek/Gemma layout-changed and Arena catalogue-unavailable on
  v0.7: reproduce Connect on the signed-in tab, then send the bug
  bundle plus the per-site diagnostics file (`deepseek.jsonl`,
  `gemma.jsonl`, `arena.jsonl`) from the diagnostics folder. The
  structural sniffer counts in those files are the evidence a
  reviewed selector update is built from; no selector was guessed
  in this lane.
- Confirm on the owner's Windows that the extension copy in Chrome
  reports version 0.7 (popup/doctor version-skew line) so the v0.6
  response-invalid shape cannot recur from a stale copy.
