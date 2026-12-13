# Multiverse Auth — browser-only (v6)

Magpie / OpenCode connections for **Duck.ai, G4F Chat, AskAI.free, T3 Chat, Gemma AI, Infinall and Arena**. No official upstream API integration, API keys, email/password collection or private-protocol replay. Every site has exactly two host entries: browser/guest and **Paste own site cookies**. Option two uses a masked host prompt where supported, with an empty local-helper fallback only when the host supplies no prompt value; it is not Google login or a file picker. It launches the isolated website browser only after valid selected-site cookies are accepted. Neither method collects Google credentials or implements a Google OAuth client.

> **Status: browser bridge implementation, not seven live-verified integrations.** See the [current seven-site readiness summary](docs/READINESS.md). Public pages were reviewed on 2026-12-09. Duck.ai and Gemma have structurally complete default maps (Gemma with recorded guest two-turn/same-tab/cache flows, including an independent alternate-enabled-UI-model check; Duck.ai with a narrowly reviewed one-turn assistant selector). The other five — G4F, AskAI, T3, Infinall and Arena — still require a verified DOM map before connection. All seven still require remaining live acceptance tests. Do not upgrade expecting them all to work out of the box. See the detailed [mapping and implementation guide](docs/BROWSER-MAPPING.md) and [test evidence](docs/TESTING.md).

The later [seven-site clean-browser review](docs/PUBLIC-UI-REVIEW.md) obtained public DOM evidence from six sites in CI; T3 returned HTTP 429. Public-page access is not successful sign-in/chat. Guest research verified a two-turn Gemma runtime flow with same-tab continuation and cached repeat. Duck.ai later gained a narrowly reviewed one-turn assistant selector, but no complete BrowserRuntime reply/follow-up is accepted; G4F UI catalogue discovery passes and a guest reply was observed complete (2026-12-10), but no safe production assistant selector exists, so its map stays incomplete. Other runtime flows and seven-site acceptance remain outstanding (see the report).

For the new two-path sign-in, automatic session model discovery and stable conversation IDs, see [session and conversation guide](docs/SESSIONS.md).

## Completion roadmap

Follow the [execution plan and TODO checklist](docs/COMPLETION-PLAN.md) for per-site blockers, live acceptance gates, installed-host verification and CI-checked delivery. Completed shared code is not the same as completed live acceptance.

## Hosts, agents and language

All project-owned UI, documentation and reports are English. Start with [host and agent compatibility](docs/HOSTS-AND-AGENTS.md), [current seven-site readiness](docs/READINESS.md) and [installation](docs/INSTALL-MAGPIE.md).

- Magpie/OpenCode 1.x: seven browser-only plugin hooks, session/agent scoping and model refresh.
- OpenCode 2.x: package-root setup and local streamed-Request bridge.
- Claude Code and other MCP clients: local **stdio tools**, not an Anthropic API or primary-model replacement. Use `opencode-multiverse-mcp`; see [the configuration example](examples/claude-code-mcp.json).
- Custom agents: the typed `opencode-multiverse-auth/harness` export shares the same browser runtime. See [the harness example](examples/harness.mjs).
- DeepSeek: usable only if actually selectable on a connected website. A dedicated product named DeepSeek harness needs its own identified contract; no extra provider or API fallback is added.

Agents retain their host's own tools. Website chat stays text-only; native tool calls, attachments and native token streaming are not fabricated. Five site maps remain incomplete. These host surfaces do not make every live website ready.

## What changed / breaking migration

- Exactly seven provider registrations. Official/API-key providers and aliases were removed, including the old Gemma-via-another-provider route; Gemma now means `gemmaai.online/chat`.
- The old handoff-only providers exposed an invalid `anonymous` auth type and no actual chat channel. Both connection choices now use valid host `oauth` methods with `authorize`, `method: auto`, and a callback. This fixes the **registration defect** behind “not an oauth method”; it does not certify a third-party site's login.
- `oauth` here is the Magpie/OpenCode **asynchronous browser-flow contract**. This package is not a Google OAuth application. You sign in on the website using Google if offered; guest access is possible where allowed. No made-up Google login for Duck.ai.
- Session cookies remain in a local persistent browser profile. The host saves only a random profile UUID and its provider marker, not an upstream key or cookie.
- Existing v5 API/cookie connections are not migrated. Remove those connections from the host and reconnect. Remove old saved provider entries, old plugin versions, API options and token files yourself. A plugin must not delete unrelated host configuration or somebody else's provider (e.g. AWS Quick in the screenshot).
- The old API/protocol/cookie-capture integration tests and examples were retired with their implementations. Browser policy, confirmation security, profile isolation, host compatibility and real Chromium UI tests replace them. Independent core utility tests are retained. This is an intentional major-version migration, not a claim that old transport tests passed unchanged.

## Installation

For the owner-operated v6 test build, use the packed artifact and [Magpie installation guide](docs/INSTALL-MAGPIE.md). The owner has chosen to perform live acceptance after merge; merging this test baseline does not certify the missing mappings or publish v6 on npm.

Requires Windows 10/11, Node.js 20+, a local graphical desktop, and installed Chrome or Edge on Windows. The package depends on `playwright-core`; it does **not** download a browser at install time. Do not use your everyday browser's profile directory. Google may refuse an automation-controlled browser; this package does not bypass that restriction. macOS and Linux are not supported.

```sh
npm install
npm run build
npm test
node bin/opencode-multiverse-auth.mjs doctor --json
```

In your host's plugin configuration, load **this package once**, replacing the older installed version. OpenCode-style example (verify the config location/schema for your host):

```json
{ "plugin": ["opencode-multiverse-auth"] }
```

For Magpie, the existing installer interface is:

```sh
magpie plugin add /absolute/path/to/package
```

Use the extracted folder of **this build's** tarball, containing package.json. `magpie plugin add opencode-multiverse-auth` installs whatever is currently published on npm; v6 changes in this checkout have not been published by this task. Per-provider options can use `magpie plugin options`; the separate browser.json works with both host generations.

For development use the built/packed package with your host's supported local-plugin installer. Changes in a checkout do not automatically update an already installed plugin. Restart Magpie/OpenCode and remove stale saved registrations after installation.

Entry points:

- `opencode.mjs` / `opencode-multiverse-auth/server`: OpenCode 1.x / Magpie provider functions only.
- Package root `opencode2.mjs`: OpenCode 2.x `{ id, setup }` adapter.
- `opencode-multiverse-auth/plugin`: built TypeScript wrapper of the same runtime.
- `opencode-multiverse-auth/config`: typed browser.json configuration surface (site options only; no endpoint or credential options).

## Configure the browser UI

Create `~/.config/opencode-multiverse-auth/browser.json` (or set `MULTIVERSE_CONFIG_DIR`). See [examples/browser.json](examples/browser.json). Only the seven fixed site IDs are allowed. Options are restricted to `selectors`, `channel`, `executablePath`, `timeoutMs` (1–600 seconds), `maxConversations` (1–16, default 8), and `conversationIdleMs` (1 minute–24 hours, default 20 minutes). There is no configurable upstream URL, key, headers, proxy/solver, browser flags, or HTTP fallback.

A reviewed local mapping may replace a default native `modelSelect` with a complete custom picker, or replace a default custom picker with `modelSelect`. The opposite default mechanism is removed; explicitly configuring both mechanisms or an incomplete picker is rejected. This does not supply missing site mappings.

Use the mapping guide to obtain real selectors:

```sh
node bin/opencode-multiverse-auth.mjs inspect duckai
node bin/opencode-multiverse-auth.mjs doctor
```

`inspect` requires an interactive terminal and graphical desktop. It opens a **temporary** separate profile, lets you inspect controls in DevTools, and prints bounded structural paths, role/state metadata and fixed action hints—not raw labels, field values, IDs/classes, messages, storage or cookies. Press Enter for each snapshot (empty composer, then open model menu); type `q` and Enter to finish. Structural paths describe that snapshot only and are not a stable or verified chat map. It deletes that temporary profile on normal exit. Do not use real conversations while mapping. Force-killing the command may leave a temporary profile to delete manually.

Since 6.0.1 an unmapped site no longer fails before browser launch: browser/guest mode opens the website for sign-in and inspection, but helper confirmation stays disabled. The second host method requests your own-site cookie through a masked host prompt when supported and validates it before any browser/profile launch. If the host supplies no prompt value, it falls back to a nonce-protected local helper with an empty field. For an incomplete map, cookie entry remains enabled as step 1: a valid own-site paste opens the isolated browser so the authenticated page can be observed, then authorization returns `BROWSER_MAPPING_REQUIRED` instead of connecting; no chat is sent. In the helper fallback, confirmation likewise returns `BROWSER_MAPPING_REQUIRED`. The separately retained CLI cookie-file compatibility mode remains unavailable without a reviewed chat map. This exposes the session for observation, not a completed chat integration. Doctor exit code 1 for incomplete mapping is still expected.

## Connect and use

The local helper and isolated website browser are **two windows for one connection**, not a request to set up Chrome sync. Repeated Connect clicks reuse the same pending setup in one plugin instance. An unmapped site is labelled setup-only and its confirmation is disabled; signing in again cannot fix the missing map. See [why two windows appear](docs/SESSIONS.md#why-two-browser-windows-appear).

1. Select one of the seven providers. Choose **Connect website** (isolated browser / guest where permitted) or **Paste own site cookies** (a masked host prompt where supported; otherwise the local-helper fallback). Unmapped browser methods say **Open website setup (chat map missing)** and cannot complete connection. Duck.ai's browser choice explicitly says Guest; no registration is forced.
2. For the first method, use the separate browser window opened by the plugin. If signing in, choose the website's Google button and complete it yourself; if supported, you can stay a guest. Finish consent dialogs yourself. Do not use email/password alternatives.
3. For the second method, provide only your own selected-site cookie through the masked host prompt — as name=value (for example session=...), or as a JSON cookie export (64 KiB /100 cookies maximum). If the host supplies no prompt value, use the empty local-helper field instead. Do not paste cookies into chat, passwords, Google cookies or someone else's session. No file picker or Google flow is opened. Only valid own-site data starts the isolated browser, with cookies applied before fixed-site navigation. Invalid input can be corrected before launch; after a launch/mutation failure cancel rather than retrying import. If the chat map is missing, cookie entry remains enabled only as step 1: the authenticated page may be observed, but authorization returns `BROWSER_MAPPING_REQUIRED` and does not connect or send a chat. The helper fallback likewise refuses confirmation. Cookies cannot implement a missing map. Import alone does not establish a usable login. For a mapped site, open a usable text chat, then confirm to discover models; no chat is sent by confirmation.
4. The model picker is populated by reading enabled options from that same account's browser UI. Reopen/refresh the host model list after connection. No model names or account entitlements are hardcoded. If a picker has not been mapped, discovery fails with **BROWSER_CATALOGUE_UNAVAILABLE**, without a synthetic current model.
5. **Gemma and Duck.ai reuse their original connected website tab** for model tests and new conversations, with a stable `conv-<uuid>` ID per conversation; no new tab/window or reload per probe. Other sites retain isolated conversation tabs. Valid follow-ups reuse that tab and send only the new turn. Exact explicit-ID retries reuse the cached last response, not another Send. Histories, models, agents and accounts are checked; conflicting/closed conversations fail rather than silently starting more chats. No background retry or provider failover. Model refresh reuses a catalogue tab and does not click New Chat.

For **Infinall**, the observed three-part `refresh_token` value can now be pasted alone; the plugin binds it to that site's `refresh_token` cookie without inspecting its contents. For other sites, copy the cookie **Name and Value** as `name=value`, or use the JSON export; names are not guessed. Guest/browser methods and saved settings are unchanged. Format acceptance does not prove a working session or complete a missing chat map. Never send cookie values in chat.

For agents/MCP, `opencode-multiverse-auth connect gemma --google` invokes the same manual website Google mode where offered. It requires a local graphical desktop/interactive terminal; no login runs inside an agent tool loop. A connection is saved only after explicit DOM-ready confirmation; cancellation/access failures do not create a connection or cookie fallback. See [host and agent setup](docs/HOSTS-AND-AGENTS.md).

The old explicit `connect <site-id> --cookies` CLI compatibility path remains separate; it is not host option two. Its cookie imports are one browser-mutation attempt per fresh connection. A file rejected during parsing can be corrected before anything is applied. If applying cookies or navigating afterwards fails, start a new connection; no second cookie file can be combined with that uncertain profile. A failed initial browser launch cleans up only the newly created profile, never an existing account profile.

The optional helper listener binds to `127.0.0.1` on the **plugin user's computer**, with a random one-use route, same-origin POST and a five-minute lifetime. Browser mode accepts only empty confirmation and exposes no cookie-import endpoint. The second host method normally receives a bounded own-site cookie paste through the host's masked prompt; if the host provides no prompt input, its helper fallback exposes a bounded local text route. The separate legacy CLI cookie mode accepts a bounded file import. None accepts Google credentials or passwords. This is not a remote login service. Browser authorization is not supported in a remote/headless container or a mobile-only host without a desktop browser. Your host's global HTTP proxy does not automatically configure desktop Chrome.

## Deliberate capability limits

- Text only; no native tool calling, attachments, images, audio, code execution or account creation. A website supporting those features does not mean the plugin does.
- The first request renders role history into **one plain-text transcript**, not native API system/developer roles. Exact follow-ups stay in that website conversation and send only the new user turn. Website history may persist server-side; closing a tab does not erase it.
- Responses are buffered until the mapped generation indicator ends (or a mapped completion marker appears inside the new answer). Host-compatible SSE is produced **after** that, not native token streaming.
- Unknown price, context/output limit and usage are not verified. A host UI may show its own defaults; the plugin does not promise free/unlimited access. SDK temperature, token-limit, structured-output and similar API parameters are accepted and ignored: the website UI has no sampling or token controls, so the site decides sampling and reply length (Magpie's "Test models" sends `max_tokens: 16`; it no longer fails the request).
- Local SDK compatibility uses a reserved `.invalid` base URL and an in-process fetch override. It never sends a request to that domain or to an upstream API. Website JavaScript naturally talks to its own backend; that is the website, not a plugin API adapter.
- No automatic self-modification. Refresh rereads the UI. Layout drift requires a reviewed mapping update and tests, not invented selectors or a hidden API fallback.

## Conversation IDs and tab limits

The local bridge accepts `x-multiverse-conversation-id` (or `x-opencode-session`), or `conversation_id` in the request body. Use one identity source; conflicting header/body IDs are rejected. Responses expose `conversation_id` in JSON/SSE and `x-multiverse-conversation-id` in headers. These are local IDs, not upstream bearer tokens or website chat IDs.

The OpenCode 2.x adapter forwards streamed `Request` bodies to the same bounded local bridge without pre-buffering them. Method/body/header overrides and cancellation are retained. A missing local loader fails closed instead of using SDK/global network fetch, and partial host-registration failures dispose the affected runtime.

The 1.x `chat.headers` hook forwards the host session ID and isolates agents with a hash. On 2.x without a session header, exact unambiguous transcript-prefix matching can associate a follow-up; ambiguous or repeated no-ID initial turns require an explicit ID. Branches/model switches need a new conversation ID.

For Gemma/Duck.ai, one connected tab carries one live conversation: starting another detaches the previous continuation (explicit last-response caches remain readable); an old conversation cannot append into the new chat. Closing/expiring a local conversation does not close that tab. If the user closes it, `BROWSER_SESSION_TAB_CLOSED` stops without opening a replacement. A still-visible generation blocks the next probe; no automatic resend is added. See [the single-tab fix and rollback notes](docs/SINGLE-TAB-MODEL-TESTS.md).

For the other sites, per profile, at most 8 managed conversation tabs plus a catalogue tab are kept by default. The least recently used tab closes at capacity; idle tabs close after 20 minutes (checked at most every minute when the profile queue is available). Closed/uncertain IDs cannot silently reopen a new server chat. No website history is auto-deleted. Host actions, where supported: `list-conversations`, `close-conversation`, `refresh-models`. The 2.x wrapper currently does not expose actions.

Mappings and last replies stay in memory, not a transcript/URL file. Browser restart does not implement server-side chat resumption; stale returned `conv-*` IDs fail closed. After runtime restart an external host session ID may start a new full-transcript conversation. There is a 1024-scope/profile/runtime memory bound. See [the detailed session contract](docs/SESSIONS.md).

## Profiles and logout

Default storage: `~/.local/share/opencode-multiverse-auth/browser/<site>/<uuid>/`, outside the repository. `MULTIVERSE_BROWSER_DIR` can change the root; protect it and never place it in synced/public storage. Unix profile directories are `0700`. Browser-managed session data is sensitive and is **not promised to be application-encrypted**. Windows users must protect directory ACLs.

Closing the host closes managed browsers on the 2.x cleanup hook. Closing the browser manually invalidates the current window, not the saved site session. To delete a profile, close its browser, disconnect it in the host, then:

```sh
node bin/opencode-multiverse-auth.mjs forget <site-id> <profile-uuid> --confirm
```

This deletes local browser data only. Sign out/revoke sessions on the website separately. Treat old v5 vault files as sensitive; v6 does not read or automatically erase them. Never attach a profile, HAR, trace or token file to an issue.

## Tests

```sh
npm run typecheck
npm test
npx playwright-core install chromium
npm run test:browser
npm pack --dry-run
```

`test:browser` uses a local synthetic website in a real Chromium browser with external requests blocked. It validates DOM discovery, send/complete, failure handling, isolation and confirmation. **It is not a live test of Google login, Duck.ai or the other sites.** See [docs/TESTING.md](docs/TESTING.md) for evidence and acceptance criteria.

Project rule: [AGENTS.md](AGENTS.md). Security: [SECURITY.md](SECURITY.md).
