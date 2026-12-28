# MaxRouter — bug monitor and diagnostics log

## Bug monitor (send this first)

MaxRouter records **one canonical timeline
for all eight sites** — never a separate monitor per site — in one
bounded local file. Per-site reading is a filtered view of the same
events, so cross-site order is never lost:

```text
~/.local/share/maxrouter/bug-monitor/maxrouter-bugs.jsonl
~/.local/share/maxrouter/bug-monitor/maxrouter-bugs-summary.json
```

(One folder for all bug output, all sites. Old `browser/diagnostics/`
and legacy `opencode-multiverse-auth/browser/diagnostics/` folders
migrate into it once and are deleted; profiles/cookies never move
with bug files. A pinned `MAXROUTER_BROWSER_DIR` ending in `browser`
puts the folder beside it as `bug-monitor/`.)
The JSONL keeps at most 300 events / 256 KiB, is written atomically
under a lock with owner-only permissions, and the summary JSON is
regenerated from the retained events. Each event has schema version,
timestamp, MaxRouter version (for example `0.8`), host/runtime/platform, site,
operation, exact stage, outcome, duration, canonical model identity
(ID/label/auth/mode/modality/provider/Arena section when known),
error class/code/name, structural page fingerprint/counts/state,
retry/resend safety (`automaticRetry` is always false; an uncertain
submitted turn is `unsafe`), and bounded counts. Particle-level
detail: every event carries a millisecond timestamp, `durationMs`,
a global sequence number (`detail.globalSeq`, assigned under the
file lock in append order across all sites), a hash-only
`detail.flowKey` linking the particles of one user action
(connect → browser launch → tab → verification/login → discovery →
model select → dispatch → busy → reply → tool loop → cookie
validation), and closed-enum `detail.cause` + `detail.nextAction`, plus `detail.innerStage` naming the exact control/phase that broke on any classified failure (extension `errorStage` / isolated layout stage; one identical closed enum in content, background, popup, host validator, monitor and popup projection, guarded by `test/browser/monitor-precision-guard.test.mjs`: a layout/catalogue/identity-drift/conversation-conflict verdict without `innerStage` is incomplete evidence, and generic `state-unproven`/`check-site-tab-manually` for a classified code is a defect)
naming why it stopped and the one exact next step (for example
`human-verification` → `solve-verification-in-site-tab`,
`cookie-rejected` → `paste-own-site-cookie`,
`uncertain-dispatch` → `do-not-resend-check-site-tab`). Operations
emit a `started` particle plus their terminal event under the same
flowKey, so a hang shows exactly what began and never finished.
Coverage is complete for connect, discovery and chat on every
route (isolated profile, existing-browser tab, provider refusal,
CLI/inspector stage records): nested operations and inner stage
or turn particles inherit the enclosing action's flowKey instead
of minting a competing one, deferred helper-page confirm/import
callbacks re-enter the connect flow they belong to, and an orphan
one-particle route carries its own flowKey. Only pre-flowKey
legacy lines already on disk may read back with a null flowKey.
One failure records one terminal event: inner stage/diagnostics
records are not re-recorded by outer connect/discovery/chat/tool
wrappers, a cached-catalogue hit records nothing (the live
discovery that filled the cache already recorded its terminal),
and repeated not-connected/mapping discovery notes from host model
polling coalesce to at most one event per code per six hours, so
polling cannot evict real failures from the bounded file. The
next action is the step that actually unblocks: an Arena Terms
human-choice stop is `accept-terms-manually-or-stop` (never a
CAPTCHA), Google-unavailable and not-connected stops are
`reconnect-website`, an invalid request is `fix-request-and-retry`,
and a response timeout whose dispatch is not proven undispatched
is `do-not-resend-check-site-tab`, never a retry. The
summary adds `seqRange`, `byCause`, `byNextAction` and a per-site
`bySiteDetail` view (totals, last stage/outcome/cause/next action,
per-operation/stage/error-class/cause tallies) derived from the same
timeline. Lines written before the particle fields existed are
upgraded on read; planted or hand-edited lines are still dropped.

It never contains prompt or reply content, credentials, cookies,
tokens, profile/conversation IDs, URLs (including query strings), or
error messages. Serialization is allowlist-only and re-sanitized on
every append/export; planted/corrupt lines are dropped and symlinked
files/directories are refused. Set `MAXROUTER_BUG_MONITOR=off` to
disable recording on every route (hot-path records, direct stage
appends, CLI/inspector records and injected sinks alike; no
diagnostics directory is created while disabled, and reading or
exporting an existing file still works). Arena candidate-driver
validation, discovery and model selection are their own particles
(`arena-validate`, `model-discovery`, `model-select`), never
section-switch approximations, and turn particles are recorded once
by the turn recorder. Existing-browser CLI setup/ping/open/state are
recorded with their exact step, observed tab state and error code.
Cause/next-action derivation names one-browser budget/switch stops
(`one-browser-blocked` → `finish-or-close-tab-manually`), an unmapped
Arena section (`mapping-missing`), a router label needing the
owner's explicit choice (`owner-choice-required`), unproven Arena
state (`state-unproven`/`uncertain-dispatch`, never resendable), an
invisible token challenge (`let-invisible-check-run-or-stop`, never
"solve" guidance for a widget that does not exist), and a bare
access refusal without an observed challenge
(`check-site-tab-manually`, not solve-verification). Consecutive
repeat dedupe includes the flow key, HTTP status and gate, so the
same stage in another flow, with another status or behind another
gate is a distinct particle.

```sh
node bin/maxrouter.mjs doctor          # includes bug-monitor path + totals
node bin/maxrouter.mjs bugs            # path + summary
node bin/maxrouter.mjs bugs --site arena   # per-site filtered view of the one timeline
node bin/maxrouter.mjs bugs timeline --limit 50          # particle events in global order
node bin/maxrouter.mjs bugs timeline --site duckai       # one site only, same order
node bin/maxrouter.mjs bugs export     # rewrite summary JSON, print paths/totals
node bin/maxrouter.mjs bugs export --json
node bin/maxrouter.mjs bugs bundle     # write the ONE shareable bundle, print its exact path
node bin/maxrouter.mjs bugs bundle --json
node bin/maxrouter.mjs existing-browser discover <site-id>   # discover models in the already-open browser tab; sends no chat
```

For support, run `bugs bundle`, then send only the single file it
names, `maxrouter-bug-bundle.json` (sanitized monitor summary and
events, per-site diagnostics, site status, version/commit;
allowlist-only, no cookies/tokens/passwords/prompt or reply
text/URLs/local paths inside the file). With no Node/CLI reachable
(Magpie-only install), call the `maxrouter_bug_bundle` MCP tool
instead; it writes the same bundle and returns its exact path. Do
not send the raw timeline/summary files separately. Nothing is
uploaded automatically. To check what a site tab in the
already-open browser actually offers before reporting, run
`existing-browser discover <site-id>` (model discovery only, no
chat is sent) and include its exact output code/next step.

## Local network failures (proxy / TLS / DNS)

When the local browser cannot reach a site at the transport level,
navigation fails with a precise `BROWSER_NETWORK_*` code instead of a
generic navigation failure, and the bug monitor records error class
`network` with manual retry safety. The raw browser error is never
shown or recorded (it can carry a proxy address with credentials);
only the bounded code and fixed guidance surface. MaxRouter has no
proxy option of its own, never rotates proxies, never ignores
certificate errors and never retries automatically — fix the local
network, then reconnect explicitly.

| Code | Meaning | First check |
| --- | --- | --- |
| `BROWSER_NETWORK_PROXY_TUNNEL_FAILED` | The system proxy refused/dropped the CONNECT tunnel | System proxy/VPN settings; proxy allows this site |
| `BROWSER_NETWORK_PROXY_CONNECT_FAILED` | The browser could not connect to the system proxy, or proxy auth failed | Proxy running/reachable; proxy sign-in in OS/browser settings (never in MaxRouter config) |
| `BROWSER_NETWORK_TLS_CERTIFICATE_FAILED` | Certificate rejected (untrusted/expired/revoked/wrong name, possibly TLS interception) | Computer date/time; proxy/antivirus TLS settings; do not install an unknown root certificate |
| `BROWSER_NETWORK_TLS_HANDSHAKE_FAILED` | TLS handshake failed (protocol/cipher or middlebox reset) | Proxy/VPN/antivirus TLS settings; Chrome/Edge up to date |
| `BROWSER_NETWORK_DNS_FAILED` | DNS resolution failed | Internet connection, DNS resolver, VPN/proxy |
| `BROWSER_NETWORK_CONNECTION_REFUSED` | Connection refused (often a local proxy/firewall) | System proxy/VPN/firewall settings |
| `BROWSER_NETWORK_CONNECTION_RESET` | Connection reset/closed before a usable page | Proxy/VPN/firewall, unstable network |
| `BROWSER_NETWORK_CONNECTION_TIMEOUT` | Connection timed out | Internet connection, proxy/VPN |
| `BROWSER_NETWORK_UNREACHABLE` | Offline / address unreachable / network changed | Internet connection, proxy/VPN |
| `BROWSER_NETWORK_PROTOCOL_FAILED` | HTTP/2/QUIC protocol error or empty response | Proxy/VPN/antivirus middlebox |

Ambiguous or unknown transport evidence stays
`BROWSER_NAVIGATION_FAILED`. An HTTP 403/429 document is not a network
failure: it stays `BROWSER_ACCESS_DENIED` / `BROWSER_RATE_LIMITED` and
is never bypassed or routed around.

## Browser choice, Edge channel and Linux root

- No browser configured: Google Chrome is used by default, with an
  Edge fallback only when Chrome is missing. `doctor` probes
  Chrome/Edge presence and warns naming what it found.
- Microsoft Edge explicitly: set `"channel": "msedge"` for the site
  in `browser.json` (exactly `msedge`, not `edge`). A standard Edge
  install needs no `executablePath`. An explicit channel is never
  silently substituted: `doctor` warns (`browser-msedge` /
  `browser-chrome`) when that browser is not found.
- `executablePath` must be an absolute path to a trusted local
  browser binary and overrides `channel` when both are set. Invalid
  channel/executable values fail with `INVALID_BROWSER_CHANNEL` /
  `INVALID_BROWSER_EXECUTABLE` and guidance naming the exact fix; the
  configured value is never echoed.
- Linux is a development/test environment, not a supported install
  target. Running the host/doctor as root on Linux cannot start the
  Chrome/Edge sandbox, so `doctor` warns (`linux-root-sandbox`) and
  Connect fails with `BROWSER_LAUNCH_FAILED`. MaxRouter never adds
  `--no-sandbox` or disables the sandbox on any platform (the Windows
  default is unchanged); run as a normal non-root user instead (in a
  container, a non-root user with user namespaces enabled).

## Structural error sniffer

When a layout, send or dispatch failure occurs, the plugin captures a
sanitized structural snapshot of the composer area — exactly what the
website UI looked like at the failure — and appends it to a local
diagnostics log. Send that one file instead of screenshots; the next
fix then reads evidence instead of guessing.

Failures that never reach a page are recorded too: a model-test probe
queued behind a waiting CAPTCHA/bot challenge, a full probe lane, an
uncertain turn, a rate limit, or a host timeout during any of those.
Those entries carry the runtime stage (for example `probe-lane-wait`
or `send-and-wait`), whether a challenge was waiting for the human,
and sanitized state counts (below) instead of a bare timeout.

## Location

```text
~/.local/share/maxrouter/bug-monitor/<site>.jsonl
```

`<site>` is the provider id (`duckai`, `gemma`, ...). If
`MAXROUTER_BROWSER_DIR` is set, the log lives under
the same one `bug-monitor/` folder instead. On Windows the default is
`%USERPROFILE%\.local\share\maxrouter\bug-monitor\`.

The file keeps the **last 50 entries** (one JSON object per line,
oldest rotated out). It is created on the first qualifying failure;
no log file means no such failure has been recorded yet.

## What an entry contains

- Timestamp, site id, runtime stage, error code.
- Viewport size and visible-control counts per mapped selector
  (composer, send, new chat, model trigger, assistant, busy, error).
- Whether an interactive CAPTCHA/bot challenge was present.
- Composer structure: tag, `name` attribute, whether a placeholder
  exists, whether it was editable.
- Buttons near the composer (nearest first, at most 16): role,
  `aria-label`, `type`, `data-testid`, disabled state, pixel size,
  and position bucket relative to the composer
  (`left`/`right`/`center`/`above`/`below`).
- Runtime state counts: active/waiting probe-lane slots, challenge
  gate pages, conversation entries, warm probe tabs, uncertain
  turns, the `guardSaturated` fail-closed flag, open tabs, serial
  queue depth. Numbers only.
- A structured bug-monitor record (`bug`, schema `maxrouter-bug-v1`):
  site, step, catalogue model label and scoped model id, elapsed /
  timeout timing, error class (for example `turn-uncertain` or
  `quota-login`), page fingerprint, and tool-loop stage/outcome
  (for example `guard-repair` / `uncertain`, with send/repair and
  answer counts). Counts and enums only.

A compact form also rides the host error banner, for example:

```text
BROWSER_LAYOUT_CHANGED: stage send-and-wait inner send composer=1
send=0 new-chat=1 model-trigger=1 viewport=1280x585 btns=Tools|Send
```

`btns=` lists the button labels actually found near the composer, so
a stale send selector names itself in the banner. A host timeout
during generation also captures a snapshot at the timeout instant,
with answer/busy/error counts in the banner, for example
`ans=0 busy=1 err=0` (still generating — the model is slow, not an
extraction miss) versus `ans=1 busy=1` (answer landed, completion
marker stuck) versus `ans=0 busy=0` (nothing rendered). A queued/gated
failure instead rides the banner as, for example:

```text
BROWSER_CAPTCHA_REQUIRED: stage probe-lane-wait challenge-waiting
state=lane4/2,gate1,entries8,warm4,uncertain1,guardSaturated0,pages5
```

That reads as: four probe slots busy, two probes queued, one tab
waiting on a human-solved challenge. `guardSaturated0` means the
replay guard is still accepting new safety records — solve it in the
open plugin
browser window and the queued probes dispatch; nothing is solved or
bypassed automatically.

## Privacy bounds

Entries never contain page text, prompt or answer text, tool
arguments or results, composer contents,
placeholder text, URLs, chat IDs, profile IDs, cookies or tokens.
Control labels and test IDs pass a strict token allowlist (short UI
control names such as `Send` or `Tools`); anything else is recorded
as `null`. Every field is re-sanitized when the entry is written, the
log and its directories must not be symlinks (a planted link is
refused, never followed or overwritten), and older lines are kept
only when they are already in exact sanitized form. The log stays on
this machine; nothing is uploaded. It is safe to attach the file to
a bug report as-is, but you may delete it at any time — the plugin
recreates it on the next failure.

## Bug monitor detail: per-turn timeline, Gemma quota, Arena stages

The one canonical `maxrouter-bugs.jsonl` (above) also carries the
integrated detail, in each event's allowlisted `detail` object:

- **Per-turn timeline** (Duck.ai first, every website turn): one event
  per step (`model-selected`, `turn-prepare`, `composer-filled`,
  `send-resolved`, `dispatch`, `dispatch-evidence`, `busy-seen`,
  `busy-detached`, `answer-landed`, `wait-heartbeat` every 15 s while
  waiting, `challenge-seen`/`challenge-cleared`, `completion`,
  `stall-timeout`, `turn-error`, `turn-outcome`) with sequence, a
  hashed turn key, stall shape, busy flags, timeout, dispatch count,
  answer/busy/error/heading/message-action counts and
  token-allowlisted composer-nearest button labels. A stalled turn
  reads directly, e.g. `stall-timeout` with
  `detail.stallShape=busy-no-answer`.
- **Turn diagnosis** (heartbeat/completion/stall/turn-error): DOM
  counts alone cannot separate a site HTTP refusal of the chat
  request from a stream that never yields a token, so each event
  also carries `detail.diagnosis` (closed enum: `site-http-refusal`,
  `stream-no-token`, `chat-request-failed`, `no-chat-request`,
  `heading-only`, `answer-partial`, `unknown`), `detail.httpStatus`
  (last chat-POST status), `detail.mode` (`fast`/`reasoning`/
  `thinking`/`other` from the Duck.ai mode toggle), and counts
  `chatRequests`/`chatPosts`/`chatRefusals`/`chatFailed`/
  `heading`/`actions`/`ansTextLen` (partial answer text length
  only). Observation only: statuses and counts for same-host
  chat-shaped POSTs — never URL, query, headers or body. Repeated
  chat-POST refusals (403/418/429/5xx, at least three, no later
  success, no landed answer) fail precise `BROWSER_SITE_ERROR`
  early instead of burning the full wait bound; a single refusal
  never fails the turn, because the site client may refresh its
  token and retry internally. The dispatched turn is never resent
  either way.
- **Gemma guest quota / tool loop**: `detail.guestQuotaGate` and
  `detail.toolLoop` (`final-confirmation`, guard/marker/ack repair,
  chunk stages) plus send/repair/answer counts, so a quota login gate
  or a final-confirmation uncertain is recorded exactly. A proven
  Gemma quota stop also names its site gate (`detail.gate=gemma-quota`,
  `gateSignal=quota-banner`, `gateOutcome=blocked`; guest quota reads
  `detail.diagnosis=quota-login`, never a network-shape guess), and
  turn particles carry the exact model identity (label/auth/mode/
  modality/provider), with provider-prefixed presented ids
  (`gemma/ui2-…`) canonicalized to the bare scoped id — a foreign
  site's prefix is dropped, never recorded as this site's model.
- **Existing-browser and provider refusals**: existing-browser chat
  (Duck.ai/Gemma/Arena/DeepSeek tab route) records a `chat-turn`
  started particle plus exactly one terminal (`chat-complete` or the
  coded failure with exact dispatch truth) under one flow key; the
  extension owns the in-tab steps, so no composer/busy particles are
  invented. A provider chat refusal before the runtime is entered
  (login/mapping/invalid request/account identity) records one
  `chat-routing` pre-dispatch event with `dispatched=false`; once the
  runtime is entered it records its own particles and the provider
  never duplicates them.
- **Arena stages**: connect, Google-path, cookie-paste, inspector,
  model-discovery, routing and section-switch events with section,
  safe model label, auth path, whether Google was reached,
  window/profile state, HTTP status, observed controls, breadcrumbs
  and consecutive-repeat dedupe (`detail.repeatCount`).

There is no per-site bug file: send the single
`maxrouter-bug-bundle.json` from `bugs bundle` (or the
`maxrouter_bug_bundle` tool), which already carries the sanitized
summary and events. `maxrouter doctor --json`
reports the canonical summary plus Arena's last stage/code, never
event contents. Privacy bounds above apply to every detail field;
planted/corrupt lines are dropped on the next append and
symlink/unsafe files are refused, never followed.

### Exact diagnosis, Terms gate, guard refusals (hardening lane)

- One error taxonomy for all eight sites: HTTP status in a code
  (`BROWSER_HTTP_503`, `ARENA_STOP_HTTP_403`, …) classifies precisely
  (401 login-required, 403 access-denied, 429 rate-limit, other 4xx
  site-refused, 5xx site-error) and `detail.httpStatus` is derived
  from the real error code — a caller-claimed status never overrides
  it. Guest quota (`quota-login`), a first-send Terms gate
  (`terms-required`, `detail.diagnosis=terms-gate`), challenge,
  uncertain, model-test and guard refusals are distinct classes.
  Terms acceptance is always the owner's visible choice; the monitor
  only records the stop (`terms-gate` step / `terms-seen` turn step,
  `detail.termsGate`/`termsOutcome`, `termsDialog` page count).
- Arena route/phase: `detail.route` is a closed enum (`text`,
  `text-direct`, `side-by-side`, `code`, … — never a raw path/query),
  with `detail.phase` and section-switch `fromSection`/`toSection`;
  page counts include `stop`, `termsDialog`, `modelOptions` and
  `followUp` alongside composer/assistant/message-actions.
- Guard refusals record coded detail only: Persian/English fake
  completion (`detail.guard.reason=prose-action-claim`, language
  `fa`/`en`/`mixed`, claim category) and marker drift
  (`reason=marker-drift`, closed drift kinds). Claim/answer text has
  no field.
- Outcome/retry coherence is enforced in the serializer: an event
  with an error is never `succeeded`/`started`; a dispatched turn
  that did not succeed is always `retry.safety=unsafe` (never
  resendable, `automaticRetry` always false); `safe` requires proof
  nothing was dispatched and no manual step is in the way.
- The summary carries `latestBySite` (exact latest stage/code/
  diagnosis/HTTP/retry/route/phase per site over all retained
  events), `byDiagnosis`/`byRetrySafety`/`byGuardReason`/`byRoute`/
  `byPhase`, and `integrity.droppedLines`/`oversized` so a planted
  or corrupt file reads as corrupt instead of as zero events.
  Doctor shows the per-site latest diagnosis for all eight sites.
- Filesystem: symlinked and hardlinked monitor files are refused,
  appends re-verify the opened inode with `O_NOFOLLOW`, and a
  pre-existing world-readable events file is tightened to `0600`.
- Site gates are closed enums (`detail.gate`/`gateSignal`/
  `gateOutcome`): AskAI trial offer, Infinall Terms/Cloudflare, G4F
  first-visit dialog, T3 signed-in picker and T3 hCaptcha challenge
  (`busy` → `HcaptchaRenderTimeoutError` / Failed toast, `ans=0`,
  dispatched turn `retry.safety=unsafe` — no reply, no resend).
  Gate content (trial/terms text, emails, challenge payloads) has
  no field; a gate is a human stop, never bypassed or automated.

Rotation note: the summary names `totals.evictedBeforeWindow` (also under `integrity`) — how many oldest particles were evicted before the retained window, derived from the first retained global sequence. Existing-browser CLI ping/open/state and inline cookie validation record their own particles in the same timeline.

## Per-site verdicts, cause chains and evidence completeness

Owner rule (2026-12-24): when a site does not work, the monitor
itself says exactly why, where, and what to do. Every failure
particle carries `detail.rootCause`, `detail.causeChain` (closed
enums: stage, `innerStage`, `validationField`, `identityField`,
`authState`, `quotaGate`, gate, `dispatchedState`), and
`detail.evidence` (`present`/`missing` evidence fields, `complete`,
and `completeWith`: the one action that completes evidence).
The summary derives `verdicts` for all eight sites — `working`,
`blocked-login`, `blocked-layout`, `blocked-catalogue`,
`bridge-down`, `unsupported-by-design`,
`blocked-human-verification`, `blocked-terms`, `blocked-network`,
`blocked-uncertain`, `blocked-quota`, `blocked-owner-choice`,
`blocked-launch`, `blocked-timeout`, `cancelled`, `blocked-other`,
`unknown-no-evidence` — each
with last success/failure, failure streak, `workedBefore`/`brokeAt`,
`newCauseSinceLastSuccess`, first-seen vs repeat count, and the
single exact next step. `maxrouter bugs report` prints the compact
copy-paste block; `maxrouter bugs self-test` appends one marked
synthetic particle (excluded from verdicts/stats) and reads it back;
doctor's `bug-monitor-health` check reports folder writability,
last-event age, summary/timeline consistency (`summaryState` from a
bounded, symlink-refusing summary read: consistent, absent-empty,
missing, stale, oversized, untrusted, invalid or unreadable),
timeline integrity issues by name, and self-test state, warning
whenever the summary or timeline is corrupt. `working` requires a
chat-level success with no later unresolved failure (a succeeded
sub-particle never masks a chat failure), and a user cancellation
is the neutral `cancelled` state, never blocked or broke.
Unknown cause remains only for an error code this build has never
seen; its evidence block says `completeWith: send-bug-bundle`.
Rotation note: the summary names `totals.evictedBeforeWindow` (also under `integrity`) — how many oldest particles were evicted before the retained window, derived from the first retained global sequence. Existing-browser CLI ping/open/state/discover and inline cookie validation record their own particles in the same timeline.
