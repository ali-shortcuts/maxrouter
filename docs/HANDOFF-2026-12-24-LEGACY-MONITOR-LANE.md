# Handoff 2026-12-24: legacy purge + bug-monitor hardening + extension update

Branch `fix/legacy-purge-monitor-hardening`, base v0.7 `3fe4b0e`.
README.md is the English source of truth; this file is the lane
handoff for the next agent. No merge/release/version bump done here.

## Legacy inventory: removed

| Artifact | Action |
| --- | --- |
| `bin/opencode-multiverse-auth.mjs`, `bin/multiverse-mcp.mjs` | Deleted; implementations moved into `bin/maxrouter.mjs` / `bin/maxrouter-mcp.mjs` |
| Package bin aliases, description | Removed; lockfile regenerated |
| `multiverse_*` MCP tool aliases (7) | Deleted; only `maxrouter_*` tools register |
| `MULTIVERSE_CONFIG_DIR` / `MULTIVERSE_BROWSER_DIR` env aliases | Deleted, ignored |
| `x-multiverse-*` header identity | No longer read; stripped on emit |
| `[[MULTIVERSE_TOOL_CALL]]` execution, legacy chunk ACK/MISSING | No longer execute/parse; recognised only as guard drift/refusal |
| Inspector/review tags, `data-multiverse-send`, `MultiversePlugin` alias | Renamed `maxrouter-*` / removed |
| CI dual repo guard, `MULTIVERSE_*_REVIEW` env, stale issue templates | MaxRouter-only |
| Stale docs claiming aliases | Corrected (README, AGENTS, SECURITY, ACCOUNTS, HOSTS-AND-AGENTS, INSTALL-*, SESSIONS, READINESS) |

Guard: `test/legacy-purge.test.mjs` fails if removed aliases return
or README loses the source-of-truth section / gains Arabic script.

## Legacy inventory: kept, owner-decision (data survival only)

| Artifact | Why |
| --- | --- |
| Legacy config dual-read `~/.config/opencode-multiverse-auth` | Existing settings must not be lost; writes go to new dir only |
| Legacy profile root used in place | Signed-in sessions never moved under a running browser; migration lane owns the move to the single `bug-monitor` folder |
| Dummy base `https://multiverse-browser.invalid/v1` | Saved host config and fetch interception match on it; never fetched |
| DSH `multiverse-<site>` routes + canonical identity | Renaming orphans checkpoints/tabs; an uncertain turn could resend |
| Guard/drift recognition of legacy marker shapes | Needed to refuse them, never execute |
| Historical docs (CHANGELOG, dated audits) | Provenance; not rewritten |

Risks: a host config still naming `multiverse_*` MCP tools or old
bin names breaks until updated to `maxrouter_*`; an install pinned
only via old env names relocates to default directories; an
in-flight legacy tool marker no longer executes.

## Bug-monitor defects found (adversarial audit: 130 probes) and fixed

Privacy: underscore secret prefixes (`sk_live_`, `whsec_`, `rk_live_`,
`npm_`) passed label fields; diagnostics structural tokens had no
secret check; error code / validationField were secret carriers;
domain-shaped label text passed. All refused now, with the
case-sensitive prefix rule so real codes like
`BROWSER_NETWORK_PROXY_CONNECT_FAILED` and `COOKIE_IMPORT_*` survive.

Disabled mode: `MAXROUTER_BUG_MONITOR=off` did not stop diagnostics
recording. It does now, and writes nothing.

Integrity: planted `globalSeq` at/over cap and `seq=0` trusted;
caller `repeatCount` trusted without dedupe; dedupe poisoning merged
particles with different stage/outcome/code; duplicate-key planted
lines counted clean; summary first/last were file-order, not
chronological; started-without-terminal closed by any particle;
diagnostics `maxEntries=1` kept everything (`slice(-0)`);
diagnostics hardlink not refused; no fsync. All fixed with
regression tests in `test/monitor-hardening-legacy.test.mjs`.

Not fixed here (sibling lanes / needs owner evidence): cross-process
diagnostics append locking (monitor timeline already lock-safe),
oversized-monitor history reset naming beyond the existing
`integrity.oversized` flag, DeepSeek/Gemma/Arena selector evidence
from the signed-in tab.

## Cause/nextAction precision (audit: 441 code paths, 89 record sites)

Before: 57% of codes fell into three generic buckets
(tool-guard/send-bug-monitor-file, invalid-request, state-unproven).
Fixed in this lane, each a closed-enum cause + exact next action:

| Failure | Cause | Next action |
| --- | --- | --- |
| Extension not set up | extension-not-set-up | run-existing-browser-setup |
| Bridge token refused / IPC untrusted | bridge-token-refused | rerun-setup-and-restart-browser |
| IPC occupied | bridge-ipc-occupied | close-other-native-host |
| Site tab open failed | site-tab-open-failed | reopen-site-tab |
| Extension not connected | extension-not-connected | open-browser-with-extension |
| Site unsupported (G4F/T3) | mapping-missing | use-isolated-browser-mode-or-wait-for-map |
| Answer too large | answer-too-large | do-not-resend-check-site-tab |
| Monitor lock timeout | monitor-lock-contended | wait-for-current-operation |
| Account disabled / not found / identity required | account-* | enable-account-or-choose-another / select-account-scoped-model |
| Catalogue empty/ambiguous/incomplete | catalogue-* | check-sign-in-and-refresh-models |
| Checkpoint corrupt/expired, conversation closed | checkpoint-* / conversation-closed | start-new-conversation |
| Composer draft present | composer-draft-present | clear-composer-draft-manually |
| Proxy/network connect failure | network | check-network-or-proxy |
| Self-update failures | update-failed | per-code exact step |

Also: `CONNECT_FAILED` regex anchored (proxy failures no longer read
as not-connected); non-prefixed `ACCOUNT_*` / `SELF_UPDATE_*` codes
keep their identity instead of collapsing to
`BROWSER_OPERATION_FAILED`.

Still generic, needs evidence or sibling-lane fields: LOGIN_REQUIRED
sub-causes (not-connected vs quota vs session-expired) need
authState/quotaGate carried across the bridge; LAYOUT_CHANGED
missing-control naming needs selector evidence from the owner's
signed-in tab; INVALID_CONVERSATION scope split rides on the chat
lane's `identityField`.

## Extension self-update audit

Already present in v0.7: popup check on open, NEW badge, one-click
update via native host (pinned release, checksum verify, rollback
backup), reload after apply. Defects fixed here:

- `SELF_UPDATE_DOWNLOAD_REFUSED` had no popup text (generic fallback).
- Apply timeout reported as check failure; now
  `SELF_UPDATE_APPLY_TIMEOUT` with "do not click Update again".
- A failed recheck erased a known available update and its badge;
  the known update now survives until a check proves otherwise.
- Badge title now names the available version.
- Popup extension version fell back to "unknown" when the bridge was
  down; it now shows the manifest version. Version-skew row names
  all three copies and the exact fix.
- Self-update failures record precise cause/nextAction in the bug
  monitor (`update-failed`).

Live proof still owed on the owner's Windows Chrome: badge appears
for the next release, Update now installs, popup shows the new
version after reload, sign-ins/tabs untouched.

## Verification

Typecheck exit 0. Targeted monitor/legacy/extension tests green.
Full `bun test` counts are in the lane final report; timeouts under
parallel-lane load are reported exactly, never as passes.
