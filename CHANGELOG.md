# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-14

- Fix multi-model testing in one connected tab (owner report: first model answers, the rest fail instantly). `freshChat` now waits (bounded, observation only) for the empty idle chat to actually render after New Chat instead of reading the DOM once and failing on the still-rendered previous answer (`BROWSER_CHAT_NOT_EMPTY` in ~45 ms). A queued probe waits for natural idle (bounded) instead of an instant busy verdict; a live generation is never cleared or stopped. A request with no conversation ID and no assistant history (a model-test probe or retest) begins a new conversation instead of being bricked by duplicate/closed initial-request guards, so pressing Test again works; keyed continuation, ambiguous-branch and uncertain-turn guards are unchanged, and uncertain turns are never replayed. Regression coverage: rapid sequential and concurrent-burst model tests completing in order on one tab, probe during generation, host abort mid-generation, tab closed mid-sequence. Fixture evidence only; live multi-model sequencing on Duck.ai/Gemma still needs live proof (this build VM's Chromium cannot tunnel to the sites; zero live sends were made).

## [0.1.0] - 2026-12-14

- Version restarted at 0.1.0 at the owner's request. The plugin, the seven sites and all behaviour are exactly as in 6.1.0; only the version number changed. Earlier 2.x–6.x entries below are the project's history under the old numbering. Future fixes bump from 0.1.0 (0.1.1, 0.2.0, …) so host update checks see each merged upgrade.

## [6.1.0] - 2026-12-13

- Remove the pre-browser-bridge legacy stack that still shipped in the tarball and was publicly exported as `_internal`: direct-HTTP transport, Arena/Infinall session codecs, SSE protocol parsers, tool-call emulation, quota/cache helpers, plaintext and encrypted credential vaults, the API prober, the everyday-browser opener, the model registry and the `./gateway` export. It contradicted the mandatory browser-only policy and was a working transport escape hatch. The policy invariant scan now covers all shipped source and entry points, not only `src/browser/`. Breaking: `_internal` and `opencode-multiverse-auth/gateway` are gone; `opencode-multiverse-auth/config` is now exported with types.
- OpenCode 2.x: forward the masked cookie prompt to the host (inline paste was silently dropped, falling back to the helper page); surface provider config failures instead of registering an empty provider; typed plugin declarations.
- Doctor keeps its full `--json` shape when browser.json is invalid, rejects a directory as the browser executable, and names the real failure reason. CLI usage errors go to stderr with a reason; inspect sanitizes setup failures and always removes its temporary profile; the MCP bin rejects arguments and exits cleanly on signals.

- Redact private T3 conversation URLs/server chat IDs that were committed in source/test comments; add a policy regression scan that fails if private conversation URLs or chat-path UUIDs are committed again (synthetic fixture UUIDs only). Identifiers remain in earlier git history; history rewrite is a separate owner decision.
- Reconcile per-site status across READINESS, the seven-site audit, completion plan, protocol docs and README so they state one consistent status per site (guest reply observed vs safe production selector vs full runtime/host acceptance). No selector or live-acceptance flag changed: Duck.ai/Gemma maps remain structurally complete, G4F/AskAI/T3/Infinall/Arena remain incomplete and fail closed.
- Honest inline cookie-paste instructions for missing-map sites (step-1 observation, never connects), plus an exact owner-machine capture procedure for the Infinall/Arena authenticated maps.
- Audit fixes: a second inline cookie paste during a pending flow is refused instead of silently ignored; provider scope headers fail closed; safeFailure preserves bounded operational codes; hostOnly cookies are no longer widened to subdomains; cookie domain case normalized and duplicate plain attributes rejected; empty final user turn refused.
- sendChat reads the composer back before submit and fails closed on alteration; terminal oversized answers fail fast; model-picker dismiss never masks the real error; discovery never navigates away a user's non-site tab; explicit discovery recovers a catalogue page poisoned by an earlier 403/429.
- Confirmation Cancel settles during long validation; registry lock ownership/stale recovery, error distinction and fsync durability; cancellation checked before mutating stages; dispose awaits in-flight work (bounded); profile chmod only for plugin-created dirs; harness surfaces config errors; MCP model input bounded.
- Fix a registry test that timed out under Bun (cyclic JSON serialization) without changing its assertions.

## [6.0.1] - 2026-12-09

- Harden the dynamic model registry against inherited source lookups and prototype-named lane IDs. Unknown inherited names are ignored, and `snapshot()` preserves `__proto__` as an ordinary data key; add a regression alongside the prior cache-isolation coverage.

- Update site-map status from the latest reviewed selectors: Duck.ai's one-turn assistant/error selectors now pass the offline mapping gate, while full runtime/continuation acceptance remains unverified; remove G4F's disproved assistant selector and keep its mapping gate closed. All seven liveChatVerified flags remain false.

- Accept the screenshot-observed Infinall three-part refresh_token value directly, bound only to that own-site cookie with Secure/HttpOnly. Preserve explicit named/JSON inputs, validation bounds, guest behavior and all saved settings. Clarify missing cookie-name errors elsewhere without guessing names or decoding/logging tokens. Format acceptance is not login or chat readiness.

- Follow the latest host-entry revision: option two accepts own-site cookie text through one masked prompt where supported, with a nonce-protected local-helper fallback when no prompt value is supplied. Validate before browser/profile launch, apply once before fixed-site navigation and keep missing-map entry enabled only as step 1 for authenticated-page observation; it never connects or sends chat. Browser-mode confirmation and legacy CLI cookie-file import stay blocked while maps are missing. No Google action, file picker, credential logging, silent retry or false chat readiness. Explicit CLI Google/file modes remain separate.

- Preserve a committed connection/profile when registry-lock cleanup fails after atomic rename. Return typed cleanupPending status, report a bounded CLI warning, retain uncertain locks and preserve primary pre-commit errors; never delete an already referenced profile or retry the write as cleanup.

- Expose explicit manual website Google authorization through the local --google CLI flag for harness/MCP setup; reject mixed mode flags, save only after confirmation, preserve bounded access/cancellation errors and redact cleanup failures. Never retry, fall back to cookies or delete a successfully saved profile during cleanup; add command and intercepted CLI/runtime regressions without claiming Google identity acceptance.

- Intermediate host-method revision (superseded by the latest cookie-entry bullet above): replace option two with manual website Google sign-in where offered, not cookie import. The tests still document that no automatic Google click, credential/token handling or guest fallback was added; this is not the current host option.

- Guard browser document navigation at setup/catalogue/new-chat/cookie import: preserve bounded 403/429/other document/network/timeout failures without false connection, model discovery or Send. Keep denied DOM inspection blocked without automatic navigation; explain cookie access failures while retaining single-mutation cleanup. Add six reproduced access regressions, two cookie Chromium cases and unit coverage; no endpoint replay, body/header inspection, selector changes or live access retry.

- Revalidate response acceptance after asynchronous prior-history checks: observe mapped errors/terminal state again and take a final count/text snapshot before returning or caching. Require late text to settle again; refuse extra responses, resumed generation, new errors or withdrawn explicit completion as stale success. Five reproduced BrowserRuntime regressions preserve same-tab/cache or uncertain no-replay as applicable; production maps and live readiness are unchanged.

- Earlier missing-map guard (legacy CLI cookie-file/browser-confirmation path; later host cookie entry has a separate step-1 observation flow): hide the file upload and reject import before parsing/browser mutation when confirmation is map-blocked; preserve cancellation and mapped own-site import. Explain browser-managed cookies instead of suggesting an extractor or repeated Google login. This historical guard does not disable the current host cookie-paste prompt/fallback.

- Fail closed when no model picker is mapped instead of advertising a synthetic current model. Recheck custom text/radio model identity after composer input, refuse drift before Send, and refuse attribute selection with no observable checked state before a click. Add six reproduced Chromium rejection regressions; retain all production selectors and false live-acceptance flags. Record a seven-site completion audit and build-specific installation/replacement/restart instructions without claiming actual Magpie acceptance.

- Historical owner-directed Gemma-first mapping checkpoint (before later Duck.ai/G4F selector follow-ups): preserve Gemma production defaults with exact-selector two-turn/reasoning/cache fixtures; at that checkpoint Duck.ai controls/radio picker and AskAI controls were partial defaults. Later updates added Duck.ai's observed assistant/error selectors and removed G4F's disproved assistant selector; see READINESS.md for the current five incomplete maps. No inaccessible-site defaults or obstruction bypass were added.
- Add a separately opted-in, first-attempt-only graphical Gemma alternate-enabled-model guest review with a new independent scenario, atomic pre-Send checkpoints, no fallback/retry and same-tab follow-up/completed cache checks. Fixture success is not live or authenticated-host acceptance.

- Preserve same-helper Back/Cancel controls on not-ready, missing-map and cookie-import recovery responses without automatic validation retries or new profiles. Cancel a pending authorization when its isolated website browser closes; remove the listener when the flow settles and keep personal/helper browser contexts untouched. Missing live maps remain unchanged.

- Reuse repeated same-method authorization calls in one runtime until the pending flow settles, avoiding duplicate fresh Chrome setups. Refuse method changes while pending and new authorization after disposal; release the slot after failure/cancellation/completion.
- Clarify the two-window isolated-profile workflow and website login versus Chrome setup. Label unmapped sites setup-only, disable impossible confirmation while retaining server rejection, and describe Duck.ai guest access without implying required Google login. Add a nonce/same-origin empty-POST Cancel connection action that triggers pending-profile cleanup without touching the personal browser. This does not complete missing site mappings.

- Add an opt-in isolated installed-Claude-Code stdio health smoke. Actual Linux client 2.1.337 recognizes the installed MCP server as Connected; this is not an authenticated live-tool session and adds no client/official provider dependency to the package.

- Apply reviewed picker-type replacement consistently across saved configuration, caller overrides and site defaults. Validate both configuration layers before merging so overrides cannot hide malformed fields. Add all-seven-site regressions and actual runtime/two-turn/cache coverage for both replacement directions.
- Confirm the native select's enabled, visible selected option/value/label after selection and read it again after input before Send. Refuse website-reverted selection and post-input model drift without switching models back or dispatching another turn.

- Propagate close-conversation cancellation from MCP/harness to the runtime queue; a cancelled queued close leaves the tab and next exact continuation intact.
- Bound retained runtime operations to 32 per profile and 64 per site runtime, including aborted callbacks awaiting drain, without blocking independent profiles unnecessarily.
- Share option validation before merging and browser creation. Reject null/array/scalar selectors and invalid falsy channels rather than using default controls; make doctor report invalid options without echoing their values.
- Read local browser/connection configuration from regular descriptors with bounded UTF-8 byte buffers and an extra-byte growth check, rather than buffering an entire oversized file first.

- Scope exact uncertain-request fingerprints by agent while checking them independently of replaceable host IDs and model choices. Block uncertain resubmission before opening another tab, without blocking a legitimate completed explicit-ID cache or unrelated agent.
- Scope no-ID closed-request guards by agent; validate every supplied conversation header/body alias and require agreement. Reserve only actual generated v4 UUID IDs, so ordinary conv-prefixed host session keys work.

- Standardize project-owned documentation, reports, CLI/UI copy and package metadata on English. Rename the five language-suffixed guides, repair links and preserve the live-evidence ledger and unknown-dispatch boundaries. Add language/link regressions; keep international website labels and encoding fixtures as escaped Unicode data.
- Add a typed local JavaScript agent harness and stdio-only MCP tools for Claude Code/other MCP clients, sharing BrowserRuntime. Include explicit local CLI authorization, fixed-site UUID references, atomic single-writer saves, logical agent scopes, cancellation, a 32-pending-call bound and idempotent awaited cleanup. No website API, HTTP serving, primary-model impersonation or native website tool calling.
- Refuse to recreate missing saved browser profiles as new guest sessions; only explicit setup/temporary inspection creates profiles.
- Fix emitted configuration declarations for strict TypeScript consumers. Expand installed-tarball smoke to test harness types and the actual MCP CLI handshake/tool list/site status.
- Keep seven website IDs; DeepSeek is a conditional observed website model, not an eighth provider. A separately named DeepSeek harness needs an identified host contract before compatibility can be claimed.

- Fix the OpenCode 2.x Request path: forward its body stream directly to the bounded local reader, preserve method/body/header overrides and cancellation, and never fall back to SDK/global network fetch if the local bridge is absent.
- Dispose hooks created before a partial OpenCode 2.x registration failure without preventing other providers from starting.
- Exercise OpenCode 2 setup through synthetic Chromium: confirmation, streamed requests, same-conversation follow-up, account-isolated IDs, return-to-account cache and disconnected rejection without any network fallback.

- Make cookie browser mutation single-attempt per fresh connection: reject a second file after partial application/navigation failure while allowing correction of files rejected before mutation. Report a bounded restart-required message without raw browser data.
- Clean up a fresh authorization profile when browser launch fails, without removing existing account profiles.
- Permit reviewed local model-picker-type replacement without combining inherited native/custom controls; still reject incomplete or explicitly mixed mechanisms.
- Bound local SDK input incrementally by UTF-8 bytes and cancel oversized/aborted Request streams before any chat operation.
- Fix a generation-observation race where Stop disappearing between a live count and enabled-state read could cause a full action timeout. Observe visible disabled/ARIA state in one DOM snapshot.
- Extend synthetic browser confirmation/model refresh/two-turn/cache coverage to all seven registered site origins. These are intercepted local fixtures, not new live-site acceptance.

- Validate the entire previously accepted assistant-answer prefix, not only its last answer. Recheck ordered in-memory hashes before dispatch and before accepting completion; reject same-count history replacement without accepting/caching a mismatched conversation. Preserve normal three-turn same-tab reuse and exact-retry caching.

- Recheck mapped website errors and answer count immediately before Send, including composer-triggered gates/history restoration with an already enabled button. Reset completion settling when an explicit Done marker disappears, even without a busy control. Three new Chromium regressions fail without these fixes.

- Confirm changed UI model selection rather than trusting clicks; reject ambiguous radio state, and scope Escape cleanup to the mapped open picker.
- Add privacy-safe count-only Duck.ai diagnostics, atomic progress checkpoints and preparation-only mode. Preparation confirms Mistral Small 4 with zero sends; the earlier cancelled PING diagnostic has unknown dispatch and was not replayed. No Duck.ai chat-readiness claim.

- Add the reviewed Gemma default map after a real two-turn guest runtime flow: exact replies, same tab/conversation ID and cached repeat without a third dispatch. Exclude its reasoning panel from final-answer extraction and Upgrade rows from discovery.
- Keep five site maps incomplete; do not interpret this as seven-site, Google/cookie, second-model or installed-Magpie acceptance. Current per-site evidence is in docs/READINESS.md.
- Harden new-chat settling, debounce-aware Send readiness, checked/current-model preservation, already-open/closing model menus, stable terminal responses and final error checks.
- Fail clearly on actual pointer interception and UI timeouts without force or removing website overlays. Do not promise Google where it was not observed.
- Test actual access gates: Arena Send opened a Google sign-in dialog; AskAI form reached chat UI/trial offers; Infinall remained email-gated; T3 was not retried after 429. Duck.ai still had no confirmed final response after the new 120-second probe, with no retry.
- Historical local checkpoint: typecheck, 361 unit tests and 56 Chromium fixture tests; packed-consumer smoke and production dependency audit passed. These counts are not the current validation result.
- Release checks build TypeScript outputs before tests and verify exports from the installed package tarball.
- Package TypeScript metadata points to generated plugin declarations; documentation describes the browser-only runtime rather than a standalone HTTP gateway.

### Browser setup hotfix

- Fix the premature `BROWSER_MAPPING_REQUIRED` exception that prevented the browser/guest setup window from opening on unmapped sites.
- Open the website for sign-in/inspection, while refusing successful credential confirmation/model discovery when the chat map is absent. Cookie mode still imports before navigating.
- Show an explicit bilingual missing-map notice and a safe actionable confirmation error. Retrying sign-in/import does not supply a map.
- Add per-site/per-method regression tests. This does not implement the six missing maps or establish live chat readiness.

### Browser-only architecture

Follow-up upgrade requested by the owner:
- Two valid host browser flows per site: browser/guest, or explicit loopback JSON import of the owner's site cookies into an isolated browser. No direct HTTP cookie adapter.
- Discover session UI models at connection confirmation; model refresh reuses a catalogue tab without New Chat.
- Scoped stable conversation IDs, same-tab exact continuations, incremental user turns, exact-ID retry caching, branch/model/account guards, bounded LRU/idle cleanup and no silent reopening of closed/uncertain threads.
- Default 8 conversation tabs/account, 20-minute idle expiry; session mappings and last replies are memory-only, not cross-restart website resumption.
- Add cookie-domain/expiry/size/CSRF tests, conversation-pool regressions and real-browser continuity/import coverage. Details: docs/SESSIONS.md.


- Replace upstream API/key, direct-protocol, email/password and manual-cookie transports with a local visible-browser UI bridge.
- Register only Duck.ai, G4F Chat, AskAI.free, T3 Chat, Gemma AI, Infinall and Arena.
- Fix invalid handoff `anonymous` host auth methods with explicit browser-flow `oauth` authorization and a nonce-protected confirmation callback.
- Keep sessions in isolated browser profiles; host credentials are local UUID references only.
- Add strict configuration, reviewed mapping policy, truthful dynamic model discovery, text-only requests, no replay/retry, buffered compatibility SSE and cleanup.
- Add real Chromium fixture tests and replace tests for removed integrations; retain independent core unit coverage.
- Add Persian per-site mapping/evidence and acceptance guide. G4F map is source-reviewed, not live-verified; six mappings are intentionally incomplete pending local evidence. No live-provider or Google-login success is claimed.
- Breaking: reconnect in the host, remove obsolete saved provider registrations/options, install the new package, and complete local selector mapping. This release is NOT a claim of seven ready-to-use provider integrations.

---

## [5.0.0] - 2026-12-09

### Added

- Official AskAI Pro/Max API lane with required configured base URL.
- Gemma models via OpenRouter as a filtered upstream alias.
- T3 Chat and AskAI web browser handoffs with no executable model catalogue.
- TypeScript model registry, plugin and gateway build outputs.

### Changed

- OpenCode 1.x and 2.x exports include the new lanes while preserving existing exports.
- Provider catalogues use bounded cache metadata and fail-closed capability handling.

## [4.0.0] - 2026-12-09

### Added

- G4F Pollinations and Groq public OpenAI-compatible providers without sign-in.
- G4F hosted Members API provider with API-key authentication.
- OpenRouter provider with live model discovery and GemmaAI-compatible routing.
- AskAI.free research-only placeholder that fails closed until an authorized protocol is documented.
- Duck.ai browser-only provider entry with anonymous model hints and a browser handoff action.
- Protocol references and offline adapter coverage for the new providers.

### Changed

- Public official providers can omit Authorization without sending a fake bearer token.
- Duck.ai remains browser-only; T3.chat is not registered because it has no supported public API.
- GemmaAI web chat is not automated; use the official OpenRouter route instead.
- Duck.ai chat is not automated because its terms prohibit automated querying and safeguard circumvention.

## [3.0.0] - 2026-12-08

### Added

- Optional browser shortcut for Duck.ai, without plugin sign-in, model
  routing, or automatic transfer of chat data.
- Official Arena API provider for Magpie and OpenCode, with platform-key
  sign-in, account-specific API model discovery and native Chat Completions.
- Provider health action for Infinall and Arena reports the installed
  version, catalogue state and chat readiness without sending a chat.
- Account-specific model recommendations with hard capability filters,
  explainable ranking and optional in-memory response timing.
- Optional Infinall tool-turn retry key blocks concurrent and previously
  issued tool responses without replaying them.

### Fixed

- Preserve upstream refusal status and rate headers without replaying a
  failed chat POST. Name protocol drift and truncated stream failures.
- Reopen interrupted Infinall runs only after verifying the replay prefix;
  bound history without cutting the system prompt and recent turns.
- Harden CI timeout and process cleanup, and verify npm publication before
  reporting the package visible.
- Infinall can separate agent names within a host session and ignores
  equivalent tool calls repeated within one reply.

### Changed

- The legacy Arena bridge rejects a second account in the same plugin
  instance; a session rotation issued by the host keeps its account context.
- Doctor reports protocol reference dates and stable bridge error guidance.
- Releases preserve the GitHub installation path without npm credentials
  and support opt-in npm trusted publishing.

### Breaking

- Infinall tool mode no longer accepts an unfenced or non-final tool block.
  Several bridge errors now expose a machine-readable code instead of the
  HTTP status repeated in `error.code`; the HTTP status remains available.

## [2.10.0] - 2026-12-08

### Fixed

- Infinall tool turns honor `stream: true`. If the model echoes a raw
  `[Called ...]` marker instead of replying in the tool format, retry once
  in the same session with a fixed reminder. Never run the raw marker as
  a tool call. Historical tool calls now preserve names and results
  without serializing their full arguments into the transcript.

- Arena distinguishes unavailable reCAPTCHA from model failures. The token
  action accepts user-supplied input, and a rejected request is not replayed.

### Added

- Arena Coding and Agent catalogue inventory, with an optional Direct Chat
  picker filter based only on explicit mode membership.
- Arena readiness check and manual browser handoff, separate from model tests.

### Security

- Account identity no longer depends on a 32-bit FNV-1a hash. Account,
  transport, cache and circuit-breaker state are now keyed by a SHA-256
  digest of the canonicalised credential plus the provider id
  (`credentialIdentity()`). Two different credentials can no longer share
  one account context through a hash collision. The vault is untouched —
  its keys already used the same scheme — so stored rotated tokens keep
  working with no migration.
- All outward-facing errors now pass through `safeErrorMessage()`, which
  redacts JWTs, Bearer tokens, refresh tokens, Arena session cookies and
  credentials in URLs before a message can reach a log line or an HTTP
  response. The logger also redacts URL userinfo and `email:password`
  pairs.
- Every credential-bearing upstream request now uses a manual redirect
  policy: same-origin only, at most 3 hops, no HTTPS-to-HTTP downgrade,
  loop detection, and no credential header ever forwarded cross-origin.
- Stream parsers are bounded (1 MiB total buffer, 256 KiB per line,
  120 s idle timeout) and respect `AbortSignal` immediately; a cancelled
  stream can no longer be delivered as a complete answer.
- The text-based tool bridge validates model output as untrusted input:
  only declared tools, `tool_choice` none/auto/required/named semantics,
  at most 16 calls per turn, a 64 KiB argument cap, duplicate calls
  deduped, and a tool payload buried in prose is never executed.

### Added

- Two-mode sign-in (2.4.0). **Mode A — browser sign-in (default):** the
  plugin starts a loopback capture server on `127.0.0.1` (random port,
  single-use state), opens the system browser to the provider's own login
  page, and receives the credential through the local loopback — no
  copy-paste, no browser automation, no scraping, no CAPTCHA solving.
  **Mode B — manual paste (fallback):** the existing form (bare cookie,
  `Cookie:` header, `credential.json`) keeps working, and now also works
  non-interactively from `MAGPIE_MULTIVERSE_<PROVIDER>_CREDENTIAL` or
  `..._CREDENTIAL_FILE` for headless/CI use. The strategy chain is
  browser-oauth (PKCE, feature-detected only) → browser-capture → manual
  paste, declared per adapter; the orchestrator (`src/auth/orchestrator.mjs`)
  is a finite state machine (idle → selecting → launching →
  awaiting-capture → validating → persisting → ready, plus fallback /
  challenge / timeout / cancelled / error), idempotent and cancellable via
  `AbortSignal`. All input shapes go through one normalizer and one
  validation probe; a challenge page always fails closed.
- Browser sign-in is honestly limited, and the code enforces it: Infinall
  captures a short-lived access token minted by the site's own
  `POST /auth/refresh` (read by a bookmarklet from a page on
  `app.infinall.ai` — the httpOnly `refresh_token` cookie is never read);
  Arena has no browser path (httpOnly session cookie, no mint endpoint)
  and the plugin routes you to paste or email login instead of pretending
  a capture will arrive. Live browser sign-in is not verifiable from a
  headless VM — it needs a real browser and a real account.
- Vault schema v2 with a `captured` namespace for browser-captured
  credentials (per provider, cap 16). Existing v1 stores migrate on next
  write with entries preserved, so no one is forced to re-authenticate —
  the storage change is compatible, which is why this is 2.4.0 and not
  3.0.0.
- `src/auth/host.mjs`: the host-facing surface — `browserAuthorize`
  (the host opens the URL, the callback awaits the attempt) and the
  `browser-sign-in` / `sign-in-status` provider actions.
- Structured, opt-in diagnostics (`src/core/diagnostics.mjs`): a
  disabled-by-default event sink recording only provider, operation,
  request id, status class, duration, retry count, cache hit/miss,
  breaker state, stream completion and contract name. Prompts, answers,
  tool arguments, credentials, emails, query strings and paths are
  dropped by the allowlist, never stored.
- Sanitised protocol contract fixtures (`test/fixtures/`) with a
  contract test that names the failed contract when a site changes a
  shape. Fixtures never prove live compatibility; "last verified" is
  only ever updated by a maintainer run against the live service.
- `// @ts-check` JSDoc type checking (`npm run typecheck`) with typedefs
  for the adapter, account, credential, stream-event, tool-call and
  provider-config shapes.
- `CHANGELOG.md`, `CONTRIBUTING.md`, issue and pull-request templates,
  a tag-based release workflow with npm provenance and an SBOM step,
  CodeQL for JavaScript, and a dependency-review workflow.

### Fixed

- `test/quota.test.mjs`: the two "reset time" assertions read local time
  with UTC accessors, so they failed in any timezone that is not UTC.
  They now use local-time accessors and pass in UTC, Asia/Kabul,
  America/New_York and Pacific/Kiritimati.
- The runtime version no longer drifts from the package version: the
  User-Agent, banner and doctor output all read the single source in
  `src/core/version.mjs` (package.json at runtime). A test fails if the
  two ever disagree again.
- Tool-call ids are now `crypto.randomUUID()` instead of
  `Date.now()`-based, so two turns in the same millisecond cannot
  collide.

## [2.9.1] - 2026-12-08

- Infinall now scopes sidebar chats to host sessions instead of grouping
  all agents on one credential into the same chat. Without a session ID,
  only an unambiguous transcript extension reuses a prior chat. Retries
  keep the selected conversation ID.

## [2.9.0] - 2026-12-08

- Infinall now sends one fixed conversation ID per configured credential
  and endpoint, including after a model switch, compacted history, a
  failed run, and a host restart. It does not create a replacement chat.
- Both bridge catalogues now load on demand, refresh per account, and keep
  the last good list on failure. `refresh-models` forces a refresh and the
  OpenAI-compatible fetch bridge exposes its model list at `GET /models`.
- Resolve Arena public names and Infinall display names to the real model
  IDs. Arena's automatic pick now uses the bundled list if live discovery
  is unavailable. Delayed catalogue results from an old OpenCode 2.x
  account no longer overwrite the newly selected account's model list.

## [2.8.0] - 2026-12-08

### Fixed

- Infinall no longer opens a new sidebar chat per request. Every
  `chat()` call used to mint a fresh `conversation-<random>` id, so the
  site recorded one brand-new chat per agent request (20+ in a few
  minutes) and each of those chats was memory-less. The lane now keeps
  ONE active conversation per account: a follow-up reuses the active
  thread's id when the incoming messages are a strict append of what
  was already sent (hash-chain match, same rule as the Arena lane), so
  the site keeps one chat and the model keeps its context.
- Every request sends the caller's transcript (`history` + `message`).
  A no-answer retry resends the same transcript with the same conversation
  ID. Late responses cannot overwrite a newer request's transcript state,
  and terminal stream frames close the upstream reader immediately.

### Added

- Two in-memory conversation slots per account. With both slots live,
  unmatched threads use an existing slot. Expired or dead slots can be
  replaced; the limit applies to tracked slots, not to the site's sidebar.
- Explicit per-conversation state machine (`idle` → `answering` →
  `idle` | `stuck` → `refreshing` → `idle` | `dead`), with every
  transition recorded on the record and logged (redacted: short id
  only, no content). The plugin now knows whether a request is
  answering or stuck, instead of leaving it hanging.
- Stuck detection + single refresh retry: a turn that goes quiet past
  the idle window, ends with no text, or fails with a run error
  refreshes the SAME conversation once and retries the request exactly
  once. A second no-answer fails closed with a precise 502 (naming the
  reason) — never a new chat, never a loop. A stream that stalls after
  the response was committed cannot be retried; it is marked stuck so
  the next request knows. Quota refusals (429) and aborts are not
  retried.
- Fail-safe: if the per-account conversation store is unavailable, the
  lane falls back to the old one-shot behaviour for that request only
  (fresh id, no retry) and logs it. The transcript is still sent whole,
  so even the fallback preserves the model's memory.

### Changed

- PROTOCOL-INFINALL.md §3 is corrected: `conversation_id` is not "a
  client-side label, not a server thread" — live evidence shows the
  site records one sidebar chat per distinct id, so the id IS the
  thread identity for the site's UI. A new §6b documents the session
  lifecycle, the cap, the state machine and the refresh retry.

## [2.6.0] - 2026-12-08

### Fixed

- Arena listed only one model (`arena-direct`) in Magpie even though the
  live catalogue endpoint was configured. Root cause: the catalogue
  payload is a top-level array of *sections*
  (`[{arena: "text", models: [...]}, ...]`), but `mapModels` treated it
  as a flat model list, so every section (no `id`/`uuid`) was skipped and
  the map came back empty — the prefetch silently fell back to the
  single-model placeholder. The parser now flattens the chat sections
  (`text`/`vision`/`document`), skips incomplete sections, dedupes models
  that appear in several sections, and keeps the flat merged shape (with
  its chat-rank sentinel) working as before.

### Added

- Arena fallback catalogue expanded from 1 to 19 models: `arena-direct`
  plus the 18 chat-arena models from the Bridge's saved catalogue
  (snapshot 2026-12-02) — 8 ranked (gemini-4-argon-high,
  gemini-3.8-flash-high, mimo-v2.6-pro, glm-5.3-flash, mimo-v2.6-flash,
  gpt-6-luna-max, qwen3.8-27b, claude-haiku-5.5-high) and 10 unranked
  chat-section models (claude-sonnet-5-5-high, deepseek-v4.1-flash-high,
  deepseek-v4.1-flash-max, gpt-6.1-terra-low, grok-4.6, inkling-medium,
  kimi-k3, Max, muse-ember-max, muse-spark-1.3-xhigh). Image/video/search
  specialists are deliberately not listed. The live catalogue refreshes
  this list; models added after the snapshot date are not in the fallback.
- Chat requests now resolve fallback-listed models by id, display name
  or publicName even when the live catalogue is empty, so the fallback
  list is usable, not just cosmetic. `arena-direct` still needs a loaded
  catalogue (it resolves to the account's first chat model).
## [2.5.0] - 2026-12-08

### Added

- Infinall model auto-detection: the live catalogue
  (`GET /api/v1/chat/api/models`) is fetched once per account after
  sign-in and cached for 10 minutes. The route is verified to exist (it
  answers 401 without a token, not 404); the response shape
  (`{ models: [{ id, name, provider, tag, locked }], access, council }`)
  is taken from the site's own web client, which fetches the same URL,
  and the parser is defensive — any failure falls back silently. The
  catalogue fetch authenticates with the account's access token (the
  adapter now exposes `session()`/`headers()` for the registry's
  prefetch). Locked (`Infinall Pro`) entries are skipped, as the site's
  own picker does.
- Infinall fallback list expanded from one model to the full seven the
  site's picker shows — Claude Fable 5.2, Claude Opus 5.5, GPT-6.2 Astra,
  GPT-6.2 Sol, Claude Sonnet 5.5, GLM 5.3 (`FW-GLM-5.3`), Kimi K3.1 Pro
  (`Kimi-K3.1-Pro`) — taken verbatim from the site's web client bundle,
  so Magpie lists all seven even when the live fetch is unavailable.
  The `reasoning` flag on these entries is best-effort (the site exposes
  one global Thinking control and no per-model flag): the three Claude
  models advertise reasoning, the rest do not.
- Slow-model waiting (Infinall): the chat timeout is now 600 s (was
  120 s) and the idle watchdog is an explicit, configurable layer
  (`idleTimeoutMs`, default 120 s, `0` disables it). The watchdog fires
  only when no chunk at all arrives for the whole window — a
  slow-but-alive stream resets the clock on every chunk and is never
  killed for being slow — while a dead stream still fails fast. Both
  timeouts are plugin options; the registry clamps them to 600 s.
- `idleTimeoutMs` added to the registry's provider config (clamped
  120 s–600 s, `0` disables); lanes that do not set it keep the shared
  120 s idle default, so no existing lane changes behaviour.

## [2.2.0] - 2026-12-05

- Arena lane (direct `arena.ai` calls, `arena-direct` model) and Infinall
  lane (`claude-opus-5-5`) in one package.
- Sign-in by `email:password` or a pasted `arena-auth-prod-v1` cookie
  (any format, including the chunked `.0`/`.1` split); Infinall by a
  pasted `refresh_token` cookie.
- reCAPTCHA tokens are pushed from the user's browser through a plugin
  action; the plugin never solves a challenge.
- Per-account isolation, a rotated-token vault (0600 in a 0700
  directory), quota classification with 429 mapping, and a text-based
  tool bridge.
- Protocol notes last verified 2026-12-05 (PROTOCOL-ARENA.md,
  PROTOCOL-INFINALL.md).

[Unreleased]: https://github.com/ali-shortcuts/opencode-multiverse-auth/compare/v6.0.1...HEAD
[6.0.1]: https://github.com/ali-shortcuts/opencode-multiverse-auth/releases/tag/v6.0.1
[5.0.0]: https://github.com/ali-shortcuts/opencode-multiverse-auth/releases/tag/v5.0.0
[2.2.0]: https://github.com/ali-shortcuts/opencode-multiverse-auth/releases/tag/v2.2.0
