# Browser-only mapping and acceptance guide

Read [READINESS.md](READINESS.md) first. Exactly seven website origins are allowed. Defaults use site roots, never supplied private conversation URLs. A missing map does not prevent opening setup, but it prevents successful connection confirmation/model discovery and chat execution.

## Fixed sites

| ID | Default URL | Default map / observed access |
|---|---|---|
| `duckai` | `https://duck.ai/` | Reviewed controls, radio picker, one-turn assistant selector and role-based error selector; no explicit `done` marker. Stop-detach plus stable-text completion passes the offline map gate. Six enabled radio choices observed; full runtime reply/follow-up remains unverified. |
| `g4f` | `https://g4f.dev/chat/` | Partial reviewed composer/send/new-chat/busy/native-select controls; assistant selector removed after live DOM disproved it (both turns are plain `div.message`). Offline map gate fails. A guest reply was observed complete 2026-12-10, but no safe production assistant selector exists. |
| `askai` | `https://askai.free/` | No map: live guest DOM 2026-12-10 shows no chat composer/picker on / or /ai-chat; stale #messageInput/#sendButton/#newChatButton removed. Trial/email offers and hidden Google link; no usable-chat acceptance. |
| `t3-chat` | `https://t3.chat/` | Partial map (composer/send/new-chat/busy/error, 2026-12-10); assistant/completion and complete picker missing. No reply rendered yet (hCaptcha token timeout in headless VM); prior 429 was route-dependent. |
| `gemma` | `https://gemmaai.online/chat` | Reviewed final-answer map; recorded initial guest flow and independent alternate-enabled-UI-model two-turn/cache flow. Google/cookie/installed host remain unverified. |
| `infinall` | `https://app.infinall.ai/` | Incomplete; email gate, no Google observed in that UI. |
| `arena` | `https://arena.ai/` | Incomplete; Send opened Google/email sign-in. No authenticated chat acceptance. |

Website terms, account access and consent apply. Arena warns about conversation sharing/public research; do not send confidential material without reviewing its terms. A guest page or model label does not imply free/unlimited access or verified underlying model identity.

## Trusted local configuration

Create `~/.config/opencode-multiverse-auth/browser.json`, or use `MULTIVERSE_CONFIG_DIR`. See [examples/browser.json](../examples/browser.json). Only `sites` and the fixed site IDs are supported. Site options are `selectors`, `channel`, `executablePath`, `timeoutMs`, `maxConversations` and `conversationIdleMs`; the public TypeScript contract is `src/config.ts`.

Allowed selector keys:

| Field | Meaning |
|---|---|
| `composer` | Exactly one visible editable text composer. |
| `send` | Exactly one visible Send control; must become enabled after input. |
| `newChat` | Reviewed New Chat action, followed by an empty composer/history settling check. |
| `assistant` | Final assistant-answer elements only; exclude reasoning, user messages, errors and sidebars. |
| `busy` | Visible enabled generation/Stop indicators, or provide a reviewed `done` marker. |
| `done` | Terminal marker **inside** the new assistant element. Stable text alone is insufficient. |
| `error` | Reviewed visible site-error marker, including quota/login errors if appropriate. |
| `modelSelect` | Native select with actual enabled non-hidden options. |
| `modelTrigger`, `modelOptions`, `modelIdAttribute` | Complete custom picker; identity attribute must be `text`, `data-*`, `value` or `id`. |

A reviewed local `modelSelect` replaces inherited custom-picker fields. A complete reviewed custom picker replaces the inherited native select. Explicitly configuring both mechanisms or an incomplete picker is rejected. This is configuration merging, not automatic selector generation.

Model IDs are stable hashes of current UI identities, not backend IDs or credentials. Identical native options are deduplicated only when both value and full label match. Conflicting identities, duplicate custom options or ambiguous text labels fail closed. Disabled/Upgrade rows are not selectable models. A mapping without a reviewed picker fails discovery with `BROWSER_CATALOGUE_UNAVAILABLE`; it cannot confirm a session or advertise a synthetic `current` model. A chat-shaped map alone is not model evidence.

## Review procedure

1. Use a separate local graphical browser/profile. No real conversation data in fixtures or reports.
2. Inspect the empty composer, New Chat and Send controls. Confirm exact unique visible matches.
3. Open the website model picker normally and inspect identities, checked/disabled state and menu lifecycle.
4. Review response elements, reasoning separation and genuine completion/error states. Do not infer assistant selectors from a model menu.
5. Exercise empty New Chat settling, asynchronous catalogue loading, selection confirmation and current-model preservation.
6. Add a minimal synthetic fixture with outbound traffic intercepted. Cover errors, ambiguity, selection failure, delayed rendering, cancellation and no duplicate Send.
7. For a separately authorized non-sensitive live scenario, send once and confirm a full runtime response. Never replay an uncertain turn or switch sessions/models to evade failure or quota.
8. Continue with only the new user turn in the exact same tab/ID/model/account; verify cache does not dispatch again.
9. Verify another actual selectable model separately; UI labels alone do not prove entitlement.
10. Test the installed host, model refresh and cancellation. Record date, browser/plugin/host versions and guest/Google/cookie mode without account data.
11. Change acceptance claims only when the corresponding evidence exists. Keep partial and unknown outcomes explicit.

Virtualized/scrolling catalogues, unsupported nested frames, compare mode and multiple response branches require reviewed dedicated UI drivers. An API fallback, forced click, overlay removal or hidden protocol replay is not an acceptable substitute.

## Capturing the Infinall / Arena map on the owner's machine

Infinall and Arena require login, and their authenticated pages cannot be observed from a bot-walled VM (CloudFront/Cloudflare 403). The map must be captured where the account and a clean IP are: the owner's computer. Cookie entry alone never completes a map or enables chat; it only opens the authenticated session for observation (step 1). Exact owner steps:

1. In Magpie/OpenCode, choose the site (Infinall or Arena), then **Paste own site cookies**. Paste only that site's own cookie (Infinall: the `refresh_token` value alone is accepted; Arena: `name=value` or a JSON export). Never paste Google cookies, passwords, or cookies into chat. Alternatively choose **Connect website** and sign in manually in the isolated browser window (Google only if the site offers it; the plugin never clicks it).
2. The isolated browser opens on the authenticated site. Confirming reports only which generic controls are visible (composer/send/new chat/picker) and returns `BROWSER_MAPPING_REQUIRED`; it does not connect chat and sends nothing. Keep the session open for inspection, or cancel.
3. With the authenticated chat visible, capture structural evidence only — no chat text, no private thread URL, no cookie values: composer element, Send control and its enabled lifecycle, New Chat control, model picker (trigger, option elements, checked/disabled state), and — from one already-completed non-sensitive reply — the final-answer element (counts for 0/1/2 answers, reasoning separation), any terminal marker inside the answer, the busy/Stop lifecycle, and any error marker. The `inspect <site-id>` command (below) prints bounded structural paths for exactly this.
4. Hand that evidence back for a reviewed selector update plus synthetic fixtures. Only after the map passes `requireChatMapping` and a separately authorized live turn + same-tab follow-up + installed-host check succeed may the site be called working; `liveChatVerified` stays false until then.

## Privacy-preserving inspection

`inspect <site-id>` requires a local graphical desktop and interactive terminal. It prints bounded structural paths, role/state metadata and constant action hints, not raw labels, IDs/classes, drafts, storage or chat text. Enter captures now, 1–30 captures after that many seconds, and `q` exits. Delayed capture leaves focus-sensitive menus alone. Paths describe one snapshot, not a stable verified map. Temporary profiles are removed on normal exit; a force kill can leave local data requiring cleanup.

## Runtime architecture

Host plugin or agent harness -> fixed site/profile -> visible local BrowserRuntime -> website UI -> confirmed final text -> local host-compatible result. The reserved `.invalid` SDK URL is intercepted in-process; it is not an upstream API endpoint.

The website's own JavaScript naturally communicates with its backend. Plugin code must not replay those requests or use provider SDKs/keys. Google stays manual on the website where offered. Own-site cookie imports seed only a fresh isolated browser.

The runtime serializes each profile, bounds/evicts/expires tabs, preserves scoped conversation IDs and hashes prior mapped assistant answers. Conversation metadata/cache are memory-only; restart does not resume a website thread. Website text cannot modify code, configuration or policy.

See [SESSIONS.md](SESSIONS.md), [PUBLIC-UI-REVIEW.md](PUBLIC-UI-REVIEW.md), [TESTING.md](TESTING.md) and [SECURITY.md](../SECURITY.md).

## Strict local configuration

Browser and harness connection files are read only from regular file descriptors with bounded byte buffers, not read in full before checking size. Limits are 128,000 UTF-8 bytes for browser.json and 32,768 bytes for connections.json; file growth after metadata inspection is checked by reading at most one extra byte. Missing files preserve documented defaults; malformed, oversized and non-regular paths fail with bounded errors.

Saved site options and caller overrides use the same shared shape validator before merging. Null/array/scalar selector values and invalid empty/falsy browser channel values are rejected rather than disappearing into defaults. Undefined optional fields remain allowed. Doctor marks invalid site options as invalid, does not evaluate their map as ready and does not echo malformed option values.

## Layered picker replacement and native selection confirmation

The same picker replacement rule applies between saved browser.json options and caller overrides, not only between an override and built-in defaults. Native-to-custom drops the inherited native selector; custom-to-native drops all inherited custom-picker fields. Same-type partial overrides retain reviewed fields. Validate each layer's selector fields and explicit mixed mechanisms before merging: a valid override cannot hide a malformed saved field. The final map still rejects incomplete custom pickers.

After native selection, the bridge requires one selected enabled non-hidden option with the requested value and normalized displayed label; a disabled/busy select is not confirmation. Runtime continuation checks use that same observation. A second read after composer input, before the final history/error checks and Send, refuses model drift without reselecting or sending. These DOM snapshots do not independently verify a backend model, prevent every possible later website race, or establish a live-site mapping.

## Offline map completeness versus live acceptance

Duck.ai and Gemma currently pass `requireChatMapping`; this is a structural setup check, not live runtime acceptance. Duck.ai has a one-turn, DOM-reviewed assistant selector plus a role-based error selector. No terminal marker was observed inside the answer, so completion uses Stop-detach plus 300 ms text stability. Whether the `active` heading remains on older turns is unverified; multi-turn answer counting and a full runtime reply/follow-up still require separately authorized evidence. Its `liveChatVerified` flag remains false.

G4F has reviewed composer, Send, New Chat, busy and native model-select controls but no safe assistant selector; its offline mapping gate fails. The previously proposed assistant selector was removed after live DOM disproved it. AskAI has no map: its three previously observed IDs were removed after the live re-check proved them absent on / and /ai-chat. T3 has a partial map without assistant/completion or a complete picker; Infinall and Arena have no chat map. These five sites fail `requireChatMapping`; a selector must never be inferred from a public form or model menu. G4F first-visit language/consent/panel steps are human choices, never plugin automation. Gemma's narrow final-answer selector remains unchanged.

## Pre-Send custom-model verification

After filling the composer, verify the selected model again for native and custom pickers using `preserveCurrent`. Text-identity pickers must still show the requested reviewed trigger label; attribute-identity pickers require a unique checked matching option. An attribute alone identifies an option, not the active model: selection without observable checked state is rejected before clicking rather than assumed successful. No forced reselection, hidden dispatch, HTTP lookup or retry occurs. Prior answer history and mapped errors are checked after this read and before the conservative Send boundary. These observations do not prove backend identity or detect every hidden account change or later website race.


## Arena public surface reconnaissance

Arena now exposes multiple first-party routes (Direct, Side-by-Side, Agent, Code, Image, Video and Search). The opt-in public review visits the fixed same-origin routes listed in [PUBLIC-UI-REVIEW.md](PUBLIC-UI-REVIEW.md), records only bounded control metadata and may open the previously reviewed Model dropdown solely for read-only inspection. It never selects an option or submits a message.

The Arena model picker observed on a public landing page is not sufficient to map all surfaces or authenticated sessions. Each mode needs its own reviewed composer/send/selection/response lifecycle. In Agent Mode, the visible Agent selector and remote workflow are not proof of a direct model ID or a local host tool call. Authenticated session and final-answer/completion evidence remains a prerequisite before any selector is promoted into `sites.mjs`.


The latest exact Arena Mode, Modality and visible model-label snapshot is recorded in [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md). Keep its view-specific menu contents and historical snapshots separate; none is production mapping evidence.
