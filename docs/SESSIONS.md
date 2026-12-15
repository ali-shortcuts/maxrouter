# Browser connections, agents and stable conversations

The 0.1.x line is experimental. These are implemented contracts, not proof that every live site works. Read [READINESS.md](READINESS.md) for the seven-site matrix.

## Two connection methods per site

### Browser / permitted guest

The plugin opens a visible browser with an isolated site/account profile. Select Google yourself on the website where offered, or guest access where permitted. The plugin does not request passwords, create a Google OAuth client or force registration for guest sites. Confirm on the short-lived local helper after opening a usable text chat. Confirmation reads selectable model UI and sends no message.

Duck.ai explicitly labels this method Guest (no registration). Guest eligibility does not establish free/unlimited chat. Infinall's observed UI was email-only; do not invent Google availability. Follow each website's normal access requirements.

### Infinall value copied from DevTools

The screenshot-directed Infinall shortcut accepts its observed three-part refresh_token value alone and binds it only to refresh_token at app.infinall.ai, with Secure and HttpOnly. The segments remain opaque: they are not decoded, verified, logged or used as HTTP bearer credentials. This shortcut is not enabled on other sites because a value alone does not establish the correct cookie name. Those sites retain name=value (copy the Name as well as Value) or the JSON export. Explicit named cookies/JSON keep their supplied names, scopes and validation rules. A single cookie may be insufficient for a website session; accepting its format proves neither authentication nor usable chat. Missing chat maps still block chat connection. Never paste cookie values in chat/issues; revoke a session if its token is exposed.

### Own-site cookie entry (host option two)

The latest owner revision replaces the previous manual-Google second entry. **Paste own site cookies** is a masked host prompt where the host supports prompt inputs; it is not a Google sign-in button or file picker. The plugin validates the complete own-site value before creating a browser/profile. If the host supplies no prompt value, the method falls back to a nonce-protected local helper with one empty field. Only a valid selected-site paste (name=value, or a JSON export; 64 KiB /100 cookies maximum) starts an isolated browser, applies cookies and navigates to the fixed website. No Google/unrelated cookies or third-party sessions are accepted. Never paste cookies into chat or share them.

For a missing chat map, the prompt (or helper fallback field) stays enabled as step 1 ("session first, chat map pending"): a valid paste starts the isolated browser so the map can be observed from the authenticated page. The inline path reports `BROWSER_MAPPING_REQUIRED` with the bounded observation and never connects; when the helper fallback is used, confirmation returns 409 with that observation and never a connection. The observation contains generic control counts only, never page text or a derived selector; assistant/done/error are always reported unobserved. Cookies alone cannot establish live runtime acceptance: Duck.ai now passes the offline map gate but still lacks a verified BrowserRuntime reply/continuation, while Arena remains mapping-incomplete. For any still-missing map, chat requires reviewed selectors. Browser-mode confirmation and legacy CLI cookie-file import remain blocked for missing maps. Cancel rather than repeatedly signing in. Invalid text can be corrected before launch; launch/mutation is one attempt, never a silent retry or fallback. Confirmation for a mapped site discovers usable chat/models, not identity. Nothing is written by the plugin to host credentials or logs; in the inline path the value transits the host's own prompt/input channel, whose handling the plugin cannot control. Normal isolated browser session storage remains sensitive.

The older explicit CLI --google and --cookies paths remain separate compatibility choices, not extra host methods.

### Why two browser windows appear

The host opens a short-lived loopback helper in your default browser. The plugin separately opens the selected website in its own isolated Chrome/Edge profile. Those two windows belong to one connection attempt. The helper is neither Google login nor a provider error page, and your personal Chrome session is not imported or attached. Do not sign in to Chrome, enable sync or expect the personal profile's Google session to appear automatically. Website Google login, when offered, happens inside the isolated website window.

A website can show a first-visit language, welcome or consent screen in that clean profile (for example G4F's Language Selection page). Finish normal website setup yourself; the plugin does not remove/force-click overlays or accept consent for you. A mapping warning is different: `BROWSER_MAPPING_REQUIRED` means the adapter's chat map is missing, not that Google rejected your account. Login retries cannot supply that map.

Unmapped browser methods are labelled **Open website setup (chat map missing)** before launching. Their helper clearly says setup-only and disables confirmation; direct confirmation POSTs still fail closed. The cookie-entry method labels missing mappings and keeps its masked host prompt enabled as step 1 ("session first, chat map pending"); only when the host supplies no prompt input does it show an empty helper field. A valid paste starts the isolated browser so the map can be observed, and authorization reports `BROWSER_MAPPING_REQUIRED`, never a connection. In the helper fallback, the 409 response includes that observation. The paste alone does not complete a missing map; chat still requires a reviewed map. Default Duck.ai setup describes guest access, not a required Google login.

Repeated same-method Connect requests reuse one pending flow/profile/helper **within the same BrowserRuntime/plugin instance**, including while Chrome starts. Switching between browser, manual-Google and legacy CLI cookie modes while pending is refused with `BROWSER_SIGN_IN_IN_PROGRESS`; finish or cancel the existing flow first. This is not cross-process locking: separate host processes/instances, or an explicit fresh connection after completion/cancellation, can still create separate isolated profiles. Reusing a pending flow does not migrate a previously saved account or reuse a personal browser.

**Cancel connection** on the helper cancels that pending setup and triggers its normal temporary-profile cleanup. It does not close the default/personal Chrome window, delete saved profiles or revoke website sessions. Cancellation is a nonce-scoped, same-origin empty POST; GETs, foreign origins and request bodies are refused. Cancellation does not provide automatic retry or quota rotation.

### Recovering without another browser setup

A not-ready confirmation, missing-map response or cookie-import rejection keeps a **Back to connection** link and **Cancel connection** control. Back is a same-helper GET: it does not validate again, send a message or open another browser. Fix only the normal website state before an explicit confirmation; a missing map still requires implementation/configuration and cannot be fixed by another sign-in. Cookie mutation failures still require cancellation and an explicitly fresh setup; recovery controls do not permit mixing a second file into an uncertain profile.

Closing the isolated website browser before confirmation cancels its pending flow immediately rather than retaining a dead setup for five minutes. Its existing failure cleanup runs and the pending authorization slot is released; it never opens a replacement browser automatically. The local-helper/personal browser is not closed. Closing an already-confirmed browser is different: it does not retroactively cancel a completed connection. This close listener is removed once authorization settles.

### Legacy explicit CLI own-site JSON cookie import (not host option two)

**Browser sessions do not need a cookie-extraction script.** The isolated website browser manages its own cookies, including cookies not readable by page JavaScript. After normal website sign-in or permitted guest access, the browser uses that session itself. The plugin does not scrape/export personal Chrome or Google cookies, auto-populate a cookie upload, or turn browser cookies into HTTP headers. This does not transfer a personal browser login, bypass a website gate or complete a missing DOM map.

For this legacy CLI file import, import is unavailable while the chat map is missing: no file is solicited, and even a direct same-origin upload receives `BROWSER_MAPPING_REQUIRED` before parsing or applying it. (The host paste path is different: it accepts a valid paste as step 1 so the map can be observed; see "Empty cookie field" above.) Both methods still fail closed. For a reviewed complete chat map, the explicitly selected own-site file flow below is unchanged. Cookie validity and model discovery still require real website evidence.

This is not an HTTP Cookie transport. The file seeds a **fresh isolated browser**, and all discovery/chat still use UI.

1. Select Import own site cookies only if you already hold a secure export of your own selected-site session.
2. Upload it only on the plugin's nonce-protected loopback helper, never in chat, GitHub, configuration, a remote server or a model prompt.
3. The importer accepts a plain name=value paste (one or more cookies separated by `;`, with optional Set-Cookie attributes), a JSON array, or an object with only `cookies`: at most 64 KiB, 100 cookies and 8 KiB per value. Fixed site-domain scope is required; Infinall also permits its own fixed parent domain.
4. Google/unrelated/expired/duplicate/partitioned cookies, malformed paths and insecure prefix/SameSite combinations are rejected. Cookie headers, Netscape files, localStorage and full storageState exports are unsupported.
5. A file rejected during parsing may be corrected because no browser mutation occurred. Once browser mutation is attempted, any application/navigation failure requires a new connection; a second file cannot be mixed into the uncertain profile.
6. Check the website and finish normal consent yourself. Import is not proof that the server accepts the session, account identity, plan or model entitlement.
7. The original file is not deleted. Protect or remove it locally yourself.

The host stores a profile UUID/provider marker, not upstream tokens. Browser profile directories and backups are sensitive and are not guaranteed encrypted by this application. Pending/cancelled setup attempts clean their profiles where possible; crashes/force kills can leave local data. A failed fresh launch removes only its new profile, never an existing account.

## Session model discovery

Discovery reads the current profile's enabled visible model options. It uses a reusable catalogue tab rather than repeatedly creating New Chat. Executable model choices are refreshed from the UI; no account-shared disk catalogue, hardcoded model names, fake limits/prices or API fallback exists.

A picker-free map fails discovery with `BROWSER_CATALOGUE_UNAVAILABLE` instead of advertising a synthetic `current` model or confirming a connection. Native identical value/full-label duplicates may be deduplicated; conflicts fail. Checked models are preserved. Attribute-identity selection requires observable checked state; a click is not proof. Both native and custom model state are observed again after composer input, before Send. Model drift on the first turn or continuation fails without switching back or dispatching.

## Conversation identity and agents

Identity includes site, profile, agent scope, model and conversation key. OpenCode 1.x/Magpie can pass `x-multiverse-conversation-id`; `x-opencode-session` and body `conversation_id` are also accepted. Conflicting header/body identities fail. `x-multiverse-agent-scope` is a hashed agent identifier, not an arbitrary raw name.

OpenCode 1.x hashes the host agent label. A harness must keep the same agent and conversation ID for the entire history. Do not reuse another agent's local `conv-*` ID. Independent agent sessions must not share a conversation key without distinct agent scopes. Same-profile work serializes; there is no account/session rotation or provider failover.

Gemma and Duck.ai reuse the original connected website tab for every new conversation/model test: no new tab/window and no per-test navigation. Other sites retain isolated conversation tabs. Both paths use explicit New Chat and an empty-history check. New Chat settling is awaited, bounded: a SPA transition that keeps the previous chat rendered briefly after the click is waited out until the empty idle chat renders and holds, instead of failing the probe instantly; a chat that never empties still fails closed. A queued probe also awaits natural idle (bounded) while the previous turn finishes on the website; a live generation is never cleared or stopped to run a probe. A follow-up reuses its tab and sends only the new user turn. Host history hashes and every accepted mapped assistant-answer hash are checked; same-count replacements and edits to older answers are rejected. Hidden site state and unmapped user-message DOM are not verified.

All supplied identity aliases are independently validated: `x-multiverse-conversation-id`, `x-opencode-session` and body `conversation_id` must agree when present. An invalid/empty body or alias cannot be hidden behind a valid primary header. Only generated `conv-<v4-UUID>` values are reserved runtime IDs; an ordinary host key such as `conv-host-session` remains a usable scoped key.

An exact uncertain request is remembered per site/account/agent, independently of host key and selected model. Changing the host key or model cannot silently resubmit that same agent's uncertain turn. Independent agent namespaces do not inherit one another's uncertainty or no-ID closed-request guards. A completed explicit-ID cached response is still safe to read because that performs no submission. A first-turn setup failure before the single Send action is marked as attempted releases its unused host scope, so the host may safely retry the same session ID; once Send is marked/attempted, the request remains uncertain and is never replayed automatically. These are in-memory exact-request guards, not semantic detection of rephrased prompts or an authentication boundary.

Exact explicit-ID retries return the last cached response without dispatch. No-ID follow-up inference is allowed only for an unambiguous exact transcript prefix. A repeated no-ID initial request with no assistant history (for example a host model-test probe, including pressing Test again) is a fresh start and begins a new conversation; ambiguous branches and no-ID continuations that do not unambiguously match still require an explicit ID. Changed history/model, closed tabs, uncertain turns and expired/evicted IDs fail instead of creating a replacement chat. An uncertain identical submission is never replayed, fresh start or not.

For Gemma/Duck.ai, keyed/agent/continuation turns stay serial on their conversation tab: the same conversation ID or agent session reuses the same chat entry/tab and sends only the new turn, preserving memory. Keyless fresh-start probes (host model tests, no assistant history) instead run on bounded parallel tabs (max 4) in the same isolated browser context, each tab carrying one live conversation; starting a serial conversation on the connected tab still detaches earlier serial continuations, which fail `BROWSER_CONVERSATION_CLOSED` rather than inject history into the wrong thread. Retained explicit-ID last-reply caches can still be read without sending. There is no guessed thread-URL restoration. Distinct enabled models may receive the same initial probe without colliding in no-ID duplicate guards; uncertain requests remain blocked across models. Closing/expiring/evicting a parallel probe tab closes that managed tab; the connected website tab stays open. A closed connected tab/browser stops with `BROWSER_SESSION_TAB_CLOSED` until explicit reconnection; it is never replaced by a model test, and managed probe tabs are never adopted as the connected tab. On first process startup only, reopening a saved profile may navigate its existing blank tab to the fixed site root. The plugin never attaches to the user's everyday Chrome/profile or extracts its cookies; all tabs live in the isolated profile.

For other sites, defaults are eight managed conversation tabs plus one catalogue tab per profile, 20-minute idle expiry, 1024 remembered scopes. The profile queue bounds/sweeps activity. Metadata and the last response are memory-only; process restart does not resume website threads. Closing a tab does not delete server history.

## Cancellation and agents with tools

Cancellation refuses uncertain replay. For Gemma/Duck.ai a user cancel leaves the connected tab and any already-started website generation untouched; a host per-probe timeout landing after fill still dispatches a keyless fresh-start probe once and observes/records completion, while continuations never dispatch after abort. Independent probes on their own tabs neither clear nor replay another tab's generation. For other sites cancellation closes the request tab. It cannot guarantee server-side generation/billing already started is cancelled. Host retries must also be disabled; the plugin sets retry count zero on its local compatibility path.

Website models remain text-only. Native function calling, attachments and native token streaming are not claimed. An external agent may use its own host tools and call this project's text bridge for advice; a website response cannot authorize shell/filesystem actions or modify policy. Treat returned website text as untrusted data.

See [HOSTS-AND-AGENTS.md](HOSTS-AND-AGENTS.md) for supported integration surfaces and limitations.

## Queue bounds and cancelling a close

BrowserRuntime permits at most 32 pending operations per profile and 64 across that site's runtime, including cancelled operations that have not yet drained behind earlier work. Cancelling a caller does not immediately free an internal queue slot; otherwise repeated cancellation could create an unbounded retained queue. Other profiles may continue when only one profile's limit is reached. Capacity returns after queued work drains; cancelled callbacks never execute later.

The harness separately limits outstanding calls to 32. MCP close-tool cancellation now reaches the runtime queue. A close cancelled before its queued callback starts does not close the tab or invalidate its conversation; an exact follow-up remains valid. Once an actual close has started, cancellation cannot reopen a closed tab.
