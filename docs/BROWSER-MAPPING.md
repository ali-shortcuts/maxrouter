# MaxRouter — browser-only mapping and acceptance guide

Read [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md) first. Exactly eight website origins are allowed (DeepSeek Chat added 2026-12-21; see DEEPSEEK-CHAT.md). Defaults use site roots, never supplied private conversation URLs. A missing map does not prevent opening setup, but it prevents successful connection confirmation/model discovery and chat execution.

## Fixed sites

| ID | Default URL | Default map / observed access |
|---|---|---|
| `duckai` | `https://duck.ai/` | Reviewed controls, radio picker, one-turn assistant selector and role-based error selector; no explicit `done` marker. Stop-detach plus stable-text completion passes the offline map gate. Six enabled radio choices observed; full runtime reply/follow-up remains unverified. |
| `g4f` | `https://g4f.dev/chat/` | Partial reviewed composer/send/new-chat/busy/native-select controls; assistant selector removed after live DOM disproved it (both turns are plain `div.message`). Offline map gate fails. A guest reply was observed complete 2026-12-10, but no safe production assistant selector exists. Cloud mapping 2026-12-20: guest composer, Provider Auto, Model combobox 122 entries with duplicates/favorites, an AI dialog blocking, Login present — duplicates must dedupe or fail ambiguous, never list as selectable models while the map is missing. |
| `askai` | `https://askai.free/` | No map: live guest DOM 2026-12-10 shows no chat composer/picker on / or /ai-chat; stale #messageInput/#sendButton/#newChatButton removed. Cloud mapping 2026-12-20: Google signup plus a 3-day trial gate, 67 cards, no composer. The trial/signup decision is queued for the owner; no account creation, trial activation or terms/payment acceptance without specific approval. Cards are not a selectable catalogue. |
| `t3-chat` | `https://t3.chat/` | Partial map (composer/send/new-chat/busy/error, 2026-12-10); assistant/completion and complete picker missing. No reply rendered yet (invisible hCaptcha token timeout in headless VM — no checkbox to solve); prior 429 was route-dependent and is a wait stop (no session/profile/account rotation, no cookie re-paste). Google status is `not-observed` scoped to the guest landing/after-send page; the sign-in surface is unobserved in the isolated profile. Cloud mapping evidence 2026-12-20 (signed-in composer/picker groups Favorites/OpenAI/Anthropic/Google/xAI/DeepSeek/Moonshot/Meta, Show more, current GPT-6 Luna) is planning evidence only: it transfers no session and pins no selector. |
| `gemma` | `https://gemmaai.online/chat` | Reviewed final-answer map; recorded initial guest flow and independent alternate-enabled-UI-model two-turn/cache flow. Google/cookie/installed host remain unverified. |
| `infinall` | `https://app.infinall.ai/` | Incomplete; email gate, Google GSI iframe/text but no visibly rendered button in the isolated profile (`not-observed`). Cloud mapping 2026-12-20 presented Continue with Google plus Terms/Cloudflare verifying, no composer/models; that transfers no session and moves no status. Terms/verification decision is queued for the owner; do not accept or bypass without specific approval. |
| `arena` | `https://arena.ai/` | Candidate structural driver for Chat+Text/Code (role/accessible-name locators, no pinned CSS selector map): dispatches only when every locator validates uniquely on the current signed-in page, otherwise zero dispatch; `chatMapped=false`, `liveChatVerified=false`, live plugin proof UNVERIFIED pending owner manual sign-in. |
| `deepseek` | `https://chat.deepseek.com/` | Reviewed structural driver, no CSS selector map: login-gated, no guest chat, no model selector; four DeepThink/Search styling-only toggle modes listed only on the signed-in plugin-profile surface, zero modes signed-out/ambiguous. Website reply + follow-up proven in cloud browser 2026-12-21; plugin live proof pending owner manual sign-in. See DEEPSEEK-CHAT.md. |

Website terms, account access and consent apply. Arena warns about conversation sharing/public research; do not send confidential material without reviewing its terms. A guest page or model label does not imply free/unlimited access or verified underlying model identity.

## Trusted local configuration

Create `~/.local/share/maxrouter/config/browser.json`, or use `MAXROUTER_CONFIG_DIR`. See [examples/browser.json](../examples/browser.json). Only `sites` and the fixed site IDs are supported. Site options are `selectors`, `channel`, `executablePath`, `timeoutMs`, `turnTimeoutMs` (total active host-turn budget; default `timeoutMs`), `captchaWaitMs` (shared human-challenge pause credit per turn), `maxConversations`, `conversationIdleMs`, `toolOptIns` and `catalogueScope`; the public TypeScript contract is `src/config.ts`.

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
| `pickerSearchFact` | Optional reviewed fact, only with the complete custom picker: the sole value `present-empty-is-complete` records that this exact picker's type-to-filter input was proven to render the complete catalogue when empty. Without it, a picker with a search input fails discovery incomplete; a prefilled search always fails incomplete and is never typed into or cleared. Changing any picker field without re-stating the fact drops it. |

Selector values are documented CSS only. Playwright engine selectors (`text=`, `role=`, `xpath=`, `css=`/`id=`/`data-testid=`/`label=`/`placeholder=`/`alt=`/`title=` engines, `internal:*`, bare `//` or `..` XPath, `>>` chaining including `nth=0`, and regex text pseudos such as `:has-text(/.../)` or `:text-matches(...)`) are rejected at the `selector-map` stage in every configuration layer: the duplicate/alias gate cannot judge what an engine form matches, so an engine form could point a discovery or dispatch click at another control such as Send. The reviewed quoted `:has-text("...")` / `:text("...")` forms remain allowed because the gate judges those phrases; a quoted CSS attribute value that merely contains `text=` or `>>` is data, not an engine.

A reviewed local `modelSelect` replaces inherited custom-picker fields. A complete reviewed custom picker replaces the inherited native select. Explicitly configuring both mechanisms or an incomplete picker is rejected. This is configuration merging, not automatic selector generation.

Model IDs are stable hashes of current UI identities, not backend IDs or credentials. Identical native options are deduplicated only when both value and full label match. Conflicting identities, duplicate custom options or ambiguous text labels fail closed. Disabled/Upgrade/locked/invisible rows are not selectable models. Filter chips inside a picker (for example Arena's Text/Code/Image/Search) scope the visible rows like a prefilled search: discovery lists only when exactly one chip is provably active and it is All or exactly the catalogue scope modality; chips with no/multiple active chips, or a mismatched active chip, fail incomplete and no partial list is advertised. A mapping without a reviewed picker fails discovery with `BROWSER_CATALOGUE_UNAVAILABLE`; it cannot confirm a session or advertise a synthetic `current` model. A chat-shaped map alone is not model evidence.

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

## Candidate maps and entry gates (G4F / T3 / AskAI / Infinall)

`CANDIDATE_MAPS`, `SITE_ENTRY_GATES`, `evaluateCandidateMapping` and
`evaluateCandidateDriverState` in `src/browser/sites.mjs` record the
candidate driver shapes and stop/report gates for the four incomplete
non-Arena sites. They are offline decision logic only: nothing is merged
into a production selector map, no page is clicked, and even a complete
evidence bundle only becomes `readyForReviewedMapChange` with
`chatMapped:false`, dispatch fail-closed and `liveChatVerified:false`.

- **G4F** candidate: turn-pair extraction (`section.chat-body` turns,
  assistant `content_inner`) with scoped role/label locators for the
  composer, Send, New Chat, Model combobox and Provider combobox.
  Provider `Auto` is a provider scope value, never a model; the selected
  provider is re-read before any future dispatch and never changed.
  Exact duplicate model rows (122-entry cloud snapshot incl. duplicates
  and a favorites group; never hardcoded) dedupe only when value and
  full label match — conflicting duplicates fail ambiguous. Two
  assistant messages from provider fallback refuse ambiguous. The AI
  dialog is a human gate.
- **T3** candidate (partial): composer/Send/New Chat/`Select model`
  trigger locators plus the grouped picker shape
  (Favorites/OpenAI/Anthropic/Google/xAI/DeepSeek/Moonshot/Meta,
  `Show more`). Assistant/completion and picker option semantics stay
  null until owner-machine evidence exists. A grouped picker that is not
  proven complete fails incomplete; duplicate identities across groups
  fail ambiguous. Invisible hCaptcha is a stop/report challenge with no
  checkbox: never solve/bypass, never resend a dispatched turn.
- **AskAI / Infinall** are gate-only, with no candidate selectors.
  AskAI's signup/3-day-trial gate and Infinall's Terms + Cloudflare
  verifying gates require the explicit owner decision first, and any
  signup, trial, Terms acceptance or verification is manual by the
  owner — never account creation, trial activation, terms/payment
  acceptance or CAPTCHA bypass by the driver.

A candidate bundle qualifies for review only with
`evidenceSource:"owner-machine-isolated-browser"` (cloud, fixture and
anonymous evidence never qualify), every site evidence key true, scoped
unique/counted role-label-text locator specs with no duplicate identity
in a scope, locator-quality-clean selectors, catalogue duplicate/group
facts, human-cleared or proven-absent gates, a human-cleared or
proven-absent challenge outcome for every candidate site (G4F
`ai-dialog`, T3 `invisible-hcaptcha`, AskAI `signup-trial`, Infinall
`cloudflare-verifying`) with `dispatchedTurnResent:false` — a present
or timed-out challenge, driver solving/bypassing, or a resent
dispatched turn never qualifies — and — for AskAI/Infinall —
`gateDecision:"owner-approved-manual-entry"`. Fixture round-trips in
`test/browser/candidate-drivers.test.mjs` prove extraction/counting and
gate logic only, never live chat.

## Capturing the Infinall / Arena map on the owner's machine

Infinall and Arena require login, and their authenticated pages cannot be observed from a bot-walled VM (CloudFront/Cloudflare 403). The map must be captured where the account and a clean IP are: the owner's computer. Cookie entry alone never completes a map or enables chat; it only applies the paste in an isolated profile for observation (step 1; sign-in state is not proven by observation). Exact owner steps:

1. In Magpie/OpenCode, choose the site (Infinall or Arena), then **Paste own site cookies**. Paste only that site's own cookie (Infinall: the `refresh_token` value alone is accepted; Arena: `name=value` or a JSON export). Never paste Google cookies, passwords, or cookies into chat. Alternatively choose **Connect website** and sign in manually in the isolated browser window (Google only if the site offers it; the plugin never clicks it).
2. The isolated browser opens on the site. Confirming/Observe reports only which generic controls are visible (composer/send/new chat/picker), names any blocking dialog/Terms/trial gate, and settles promptly with `BROWSER_MAPPING_REQUIRED` — it does not connect chat, sends nothing, and does not leave the host in "connecting" until the helper expires. The isolated profile is preserved and reused by the next Connect for that site; delete it only explicitly with `maxrouter forget <site> --mapping-profile --confirm`.
3. With the authenticated chat visible, capture structural evidence only — no chat text, no private thread URL, no cookie values: composer element, Send control and its enabled lifecycle, New Chat control, model picker (trigger, option elements, checked/disabled state), and — from one already-completed non-sensitive reply — the final-answer element (counts for 0/1/2 answers, reasoning separation), any terminal marker inside the answer, the busy/Stop lifecycle, and any error marker. The `inspect <site-id>` command (below) prints bounded structural paths for exactly this.
4. Hand that evidence back for a reviewed selector update plus synthetic fixtures. Only after the map passes `requireChatMapping` and a separately authorized live turn + same-tab follow-up + installed-host check succeed may the site be called working; `liveChatVerified` stays false until then.

## Privacy-preserving inspection

`inspect <site-id>` requires a local graphical desktop and interactive terminal. It prints bounded structural paths, role/state metadata and constant action hints, not raw labels, IDs/classes, drafts, storage or chat text. Enter captures now, 1–30 captures after that many seconds, and `q` exits. Delayed capture leaves focus-sensitive menus alone. Paths describe one snapshot, not a stable verified map. Temporary profiles are removed on normal exit; a force kill can leave local data requiring cleanup.

## Runtime architecture

Host plugin or agent harness -> fixed site/profile -> visible local BrowserRuntime -> website UI -> confirmed final text -> local host-compatible result. The reserved `.invalid` SDK URL is intercepted in-process; it is not an upstream API endpoint.

The website's own JavaScript naturally communicates with its backend. Plugin code must not replay those requests or use provider SDKs/keys. Google stays manual on the website where offered. Own-site cookie imports seed only a fresh isolated browser.

The runtime serializes each profile, bounds/evicts/expires tabs, preserves scoped conversation IDs and hashes prior mapped assistant answers. Conversation metadata/cache are memory-only; restart does not resume a website thread. Website text cannot modify code, configuration or policy.

See [SESSIONS.md](SESSIONS.md), [PUBLIC-UI-REVIEW.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/PUBLIC-UI-REVIEW.md), [TESTING.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/TESTING.md) and [SECURITY.md](../SECURITY.md).

## Strict local configuration

Browser and harness connection files are read only from regular file descriptors with bounded byte buffers, not read in full before checking size. Limits are 128,000 UTF-8 bytes for browser.json and 32,768 bytes for connections.json; file growth after metadata inspection is checked by reading at most one extra byte. Missing files preserve documented defaults; malformed, oversized and non-regular paths fail with bounded errors.

Saved site options and caller overrides use the same shared shape validator before merging. Null/array/scalar selector values and invalid empty/falsy browser channel values are rejected rather than disappearing into defaults. Undefined optional fields remain allowed. Doctor marks invalid site options as invalid, does not evaluate their map as ready and does not echo malformed option values.

## Layered picker replacement and native selection confirmation

The same picker replacement rule applies between saved browser.json options and caller overrides, not only between an override and built-in defaults. Native-to-custom drops the inherited native selector; custom-to-native drops all inherited custom-picker fields. Same-type partial overrides retain reviewed fields. Validate each layer's selector fields and explicit mixed mechanisms before merging: a valid override cannot hide a malformed saved field. The final map still rejects incomplete custom pickers.

After native selection, the bridge requires one selected enabled non-hidden option with the requested value and normalized displayed label; a disabled/busy select is not confirmation. Runtime continuation checks use that same observation. A second read after composer input, before the final history/error checks and Send, refuses model drift without reselecting or sending. These DOM snapshots do not independently verify a backend model, prevent every possible later website race, or establish a live-site mapping.

## Offline map completeness versus live acceptance

Duck.ai and Gemma currently pass `requireChatMapping`; this is a structural setup check, not live runtime acceptance. Duck.ai has a one-turn, DOM-reviewed assistant selector plus a role-based error selector. No terminal marker was observed inside the answer, so completion uses Stop-detach plus 300 ms text stability. Whether the `active` heading remains on older turns is unverified; multi-turn answer counting and a full runtime reply/follow-up still require separately authorized evidence. Its `liveChatVerified` flag remains false.

G4F has reviewed composer, Send, New Chat, busy and native model-select controls but no safe assistant selector; its offline mapping gate fails. The previously proposed assistant selector was removed after live DOM disproved it. AskAI has no map: its three previously observed IDs were removed after the live re-check proved them absent on / and /ai-chat. T3 has a partial map without assistant/completion or a complete picker; Infinall has no chat map and Arena has no complete reviewed selector map (candidate structural driver instead). These five sites fail the selector-map gate `requireChatMapping`; of them, four (G4F, AskAI, T3, Infinall) fail closed with zero models, while Arena may dispatch conditionally through its candidate driver only when every locator validates uniquely — a selector must never be inferred from a public form or model menu. G4F first-visit language/consent/panel steps are human choices, never plugin automation. Gemma's narrow final-answer selector remains unchanged.

## Pre-Send custom-model verification

After filling the composer, verify the selected model again for native and custom pickers using `preserveCurrent`. Text-identity pickers must still show the requested reviewed trigger label; attribute-identity pickers require a unique checked matching option. An attribute alone identifies an option, not the active model: selection without observable checked state is rejected before clicking rather than assumed successful. No forced reselection, hidden dispatch, HTTP lookup or retry occurs. Prior answer history and mapped errors are checked after this read and before the conservative Send boundary. These observations do not prove backend identity or detect every hidden account change or later website race.


## Arena public surface reconnaissance

Arena now exposes multiple first-party routes (Direct, Side-by-Side, Agent, Code, Image, Video and Search). The opt-in public review visits the fixed same-origin routes listed in [PUBLIC-UI-REVIEW.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/PUBLIC-UI-REVIEW.md), records only bounded control metadata and may open the previously reviewed Model dropdown solely for read-only inspection. It never selects an option or submits a message.

The Arena model picker observed on a public landing page is not sufficient to map all surfaces or authenticated sessions. Each mode needs its own reviewed composer/send/selection/response lifecycle. In Agent Mode, the visible Agent selector and remote workflow are not proof of a direct model ID or a local host tool call. Authenticated session and final-answer/completion evidence remains a prerequisite before any selector is promoted into `sites.mjs`.


The latest exact Arena Mode, Modality and visible model-label snapshot is recorded in [ARENA-PUBLIC-CATALOGUE.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md). Keep its view-specific menu contents and historical snapshots separate; none is production mapping evidence.
