# MaxRouter — eight-site readiness report

## Current status (2026-12-22, supersedes the dated sections below)

Current version in preparation: **0.5** (latest release: **0.4**, published 2026-12-22).
Eight sites are registered. **This is an experimental build, not
eight live-verified integrations:** every `liveChatVerified` flag
remains false, and browser launch, a model menu, synthetic tests and
green CI do not establish a completed live conversation.

- **Duck.ai and Gemma AI** (guest, reviewed maps): live-proven in the
  Muse environment 2026-12-21/22 — exact chat replies and
  follow-ups in a real Magpie/browser, Gemma agent read/write/Done,
  no Duck.ai HTTP 418 in those bounded runs. Still unproven on the
  owner's Windows/browser/network, where Duck.ai earlier met
  418/uncertain endings; the site can still return 418 on some
  networks/profiles, which MaxRouter detects precisely and never
  resends or bypasses.
- **Arena and DeepSeek Chat** (sign-in): candidate/structural drivers
  are built from signed-in cloud-browser evidence and fail closed on
  any ambiguity, drift, Terms or challenge; live plugin proof is
  pending the owner's manual sign-in in the isolated browser (and,
  for existing-browser mode, in his already-open browser).
- **G4F Chat and T3 Chat**: candidate drivers that fail closed with
  zero models dispatched until their maps are reviewed live.
- **AskAI.free and Infinall**: no chat map; fail closed, gated on
  owner signup/Terms decisions. Cookie entry is step 1 (observe the
  authenticated page) only and never enables chat by itself.
- **Accounts**: up to five isolated-profile accounts per site;
  slot 1 keeps the legacy provider entry only while it is enabled —
  once an account registry exists, a disabled/removed/absent slot 1
  registers no legacy entry (legacy-only installs with no registry
  are unchanged). See ACCOUNTS.md.
- **Existing-browser mode**: the extension finding/opening the
  same-browser tab is live-proven in Edge; live model/chat through
  the extension is fixture-proven only so far. See
  EXISTING-BROWSER.md.
- **Validation record (2026-12-22 overnight, local, not a release):**
  full Bun suite 1993 pass / 5 skip / 0 fail; browser suite 236 pass /
  0 fail / 1 skipped with the `ui.node.mjs` file still running at the
  local time cap (CI's sharded browser run on the exact commit is
  the authoritative full gate). Run `npm test` for present totals;
  do not quote dated counts below as current.

Everything after the Arena candidate update is a dated historical
record (mostly the 2026-12-19 seven-site snapshot, before DeepSeek Chat was added as the eighth site
on 2026-12-21). Historical statements —
including "current" headings of their day, test counts, release
versions and per-site blockers since superseded above — are kept as
evidence of what was known then, not as current status.

## Arena candidate update (2026-12-21, supersedes the Arena lines below)

Arena now has a **candidate structural driver** for Chat+Text and Chat+Code
(role/accessible-name locators from signed-in structural evidence obtained
2026-12-20/21 in a separate cloud browser; no CSS selectors are pinned).
It lists/dispatches only when every locator validates uniquely on the
current signed-in page; ambiguity, drift, Terms, challenge or quota fail
closed with zero dispatch, and an uncertain turn is never resent.
`chatReady`/`pickerReady` stay false for the selector map,
`chatMapped=false`, and **`liveChatVerified=false`** — signed-in cloud
evidence is not live plugin proof, which remains pending owner sign-in in
the isolated MaxRouter browser. Proof matrix at this revision: targeted
Arena unit/fixture tests and a real-Chromium route-intercepted fixture
(discovery, exact select including Max Router, send + follow-up, Terms,
challenge/quota/login/mention fail-closed, virtualized picker, runtime
tool read/edit/final) pass locally; these prove decision logic against a
mirrored structure only. L0–L5 claims for any exact Arena identity remain
**untested** until recorded live evidence exists (L0/L1 dispatch-free;
L2+ explicit opt-in with fresh nonce, one dispatch per probe turn).
Doctor/report inventory now names this candidate state consistently
instead of the pre-candidate "anonymous menus only / configure a picker
triple" guidance. The 2026-12-19 Arena statements below are historical.

## 2026-12-19 round — implementation hardening and probe results

This round hardened mechanisms and re-probed the sites. **No site was promoted:** all seven `liveChatVerified` flags remain false, five maps remain incomplete (G4F, AskAI, T3, Infinall, Arena), and nothing below is installed-host or live-chat acceptance. The version is bumped to **0.2** for this delivery (owner-authorized 2026-12-19).

**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.

### MaxRouter rename status

- Local rename is done in code/docs: package name `maxrouter`, display name, binaries, `maxrouter-<site>` routes, `maxrouter_*` MCP tools, `[[MAXROUTER_TOOL_CALL]]` marker, with legacy aliases and dual-read config/profile migration preserved.
- **Not published:** an npm registry lookup for `maxrouter` returned HTTP 404 on 2026-12-19 — the name was unclaimed at check time, not reserved or guaranteed, and nothing has been published under it by this project.
- **Repository renamed:** GitHub hosts `ali-shortcuts/maxrouter` (formerly `ali-shortcuts/opencode-multiverse-auth`); `github:ali-shortcuts/maxrouter` is the install string. Latest release at that date was 0.2, with 0.3 in development (historical; see Current status at the top).

### Wiring status: wired, with honest limits

Wired into the shared runtime, and reachable from the provider/harness/MCP/DSH paths exactly as named per item below (fixture/synthetic evidence, not live acceptance). Two items are runtime-wired but not host-wired — reaudit R6/R7, detailed in their bullets:

- Tool-call classify/repair loop (below), exercised through OpenCode, DSH and MCP paths via the runtime.
- Turn-pair extraction as an opt-in selector mode (`turnMode: "turn-pair"`, strict alternation proof). **No production site map enables it**; G4F's map is unchanged and fail-closed.
- Stall/checkpoint/preflight: read-only preflight before dispatch, durable hash-only checkpoints for keyed/agent turns, pause/resume, explicit-only switching; provider surfaces precise codes plus a sanitized checkpoint ID.
- `SITE_SURFACES` inventory with per-site `mappingReport` in `doctor`.
- **Scoped model identity v2:** discovery emits `ui2-…` IDs binding site/mode/modality/provider/exact UI value; router labels (e.g. Arena's `MaxRouter`) are listed but flagged `kind: "router"`, never presented as a named backend model; incomplete/duplicate-identity catalogues fail instead of advertising a partial list; a stored legacy `ui-…` ID migrates only through a unique live catalogue match, and ambiguous/unmapped/malformed IDs fail closed with no substitution. Limit: identity proves the observed UI row in its scope, not the backend model, account, or that the site will not relabel/re-route the row.
- **Tiered model tests L0–L5:** wired through harness `modelTest` / MCP `maxrouter_model_test` for one exact identity key (site/mode/modality/provider/model/guest-or-signed-in); no tier skipping or cross-identity inference, fresh-nonce evidence at L2+, blocked (challenge/login/rate limit) is inconclusive, claims expire; the shipped MCP/DSH harness persists them in `model-test-claims.json` in the shared private config directory and reseeds on restart — a single-auth claim surfaces only on exact-auth MCP listing/status, proof in both auth states for the exact identity also surfaces on the auth-blind Magpie/OpenCode/DSH faces, and a recorded marker failure outranks any owner opt-in there. The provider fetch gate refuses tool-bearing turns for untested/marker-failed identities before any schema or website turn is spent (plain chat ungated; explicit MCP tools unchanged), and the OpenCode 2.x inventory re-projects at evidence expiry so tools drop without a credential event. Default run is dispatch-free (`upTo` L1); L2+ explicitly opts into probe turns. The built-in probe has no coding loop, so **L5 stays blocked/unproven** unless the host supplies its own probe factory. Advertised `tool_call` follows only a validated, unexpired, internally consistent **L4+** claim: untested/L3-or-below/expired/forged flags read as untested with `tool_call: false`, never hardcoded true.
- **Compaction (R7 — runtime wired, host wiring open):** budget-accounted turns; over-bound fresh/seeded history compacts only on explicit host request (`compaction_summary` + `compaction_explicit: true`), summary framed as untrusted user-role text, still-over-bound plans refused by bound name. The runtime safety half is fixture-proven (`test/browser/compaction-safety.test.mjs`): summary/plan validation runs before any stale retire or tab eviction, so a bad summary never destroys the old conversation; an explicit summary within bounds rolls over instead of being silently ignored (or refuses precisely when there is nothing to summarize); an explicit summary on a live exact continuation refuses with `BROWSER_CONVERSATION_CONFLICT` and the plain continuation still works; after a rollover, retries/continuations/tool results/uncertain reconciliation presented in the original host history alias onto the compacted conversation. Host reachability is the open half: the fields reach the runtime only if a host injects them into the provider primary request body (passed through whole to `chatTurn`); standard Magpie/OpenCode generates no such fields, OpenCode 2.x auxiliary compaction (`kind: "compaction"`) fails closed with `BROWSER_UNSUPPORTED_PARAMETER` and never becomes a website turn, the harness chat allowlist and MCP `maxrouter_chat` schema have no compaction fields, and the DSH adapter builds no such fields (DSH auxiliary calls carrying `maxTokens` fail with `UNSUPPORTED_OPTION`; a summary supplied as system/developer text in the presented history is ordinary seeded history within bounds, not a rollover). No summary is invented — every host that cannot opt in gets the bounds refusal.
- **Tool-result chunking/spill (R6 — chunk-ack runtime wired, spill host wiring open):** oversized results deliver as ordered chunk parts, one website turn per part, per-part nonce framing with hashes and an exact-ack state machine (missing parts resent for at most two rounds with fresh nonces, ack repairs bounded, completed delivery deduped in memory, an uncertain ack never resent and never served as the host final; after a restart the checkpoint internal-phase marker makes a landed ack/repair fail closed). Chunk-ack needs no host opt-in: it runs automatically inside the runtime on every tool-continuation path that reaches it (provider/OpenCode primary, harness/MCP chat with tools, DSH adapter). Spill is narrower: an explicit descriptor (`spill` + optional `spill_summary`/`spill_read_tool`, or a tool-message `spill`) verified against the exact result reaches the runtime only via the provider primary body or a direct harness tool message; standard Magpie/OpenCode generates no descriptor, the MCP schema and the DSH adapter expose no spill fields (DSH core's spill locator text passes verbatim as ordinary tool-result content, not as a verified descriptor). Never silently truncated; beyond chunking bounds without a reachable descriptor still fails pre-dispatch with `BROWSER_TOOL_RESULT_SPILL_REQUIRED`. Limit: chunk parts enter the site's history/quota; an ack proves echo, not retention.
- **Agent guards, fail-closed:** loop/prose-action-claim/marker-drift/deep-schema guards observe tool-enabled turns. A guard exception, malformed decision, missing tool definition or unprovable schema keyword (`$ref`, `format`, budget-exceeded, …) is a precise coded refusal (`BROWSER_AGENT_GUARD_INVALID_INPUT` / `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`) — the call is **not** handed to the host and prose is not silently accepted. Limits: guards are heuristic, do not run when tools are disabled, keep in-memory per-conversation state a restart loses, and are a sanity layer under host approval, never a substitute for it.
- **Config trust refusal:** both current and legacy `browser.json` are refused at read time (`BROWSER_CONFIG_UNTRUSTED`, nothing honored, no path/value echoed) when the file/directory is a symlink, owned by another user, or world-writable; group-writable is honored with a `doctor` warning; foreign-owned/world-writable `executablePath` targets are refused (`INVALID_BROWSER_EXECUTABLE`). Windows ACLs are not verified (symlinks still refused).
- **Acceptance scripts:** `scripts/opencode-acceptance.mjs` (`npm run acceptance:opencode`) drives a real installed OpenCode against a scripted site-model double in a throwaway package copy — host contract only, no live website, `--load-only` SKIPs model/tool checks. `scripts/dsh-acceptance.mjs` (`node scripts/dsh-acceptance.mjs`) checks shipped overlays and route gating offline; SKIPs are reported, never upgraded — a run with SKIPs is not installed-DSH acceptance (`--strict` fails on SKIP).

Still not done: **R6/R7 host wiring remains open** — reaudit items R1–R5 and R8 have fixture evidence in code/tests, and the R6 chunk-ack and R7 compaction-safety runtime mechanisms now have fixture evidence too (`test/browser/chatturn-roundtrip.test.mjs`, `test/browser/runtime-provider-wiring.test.mjs`, `test/browser/compaction-safety.test.mjs`, `test/browser/checkpoint-internal-phase.test.mjs`); what remains open, and is not claimed fixed here, is host reachability: no standard Magpie/OpenCode, harness, MCP or DSH path can supply a spill descriptor or compaction summary fields to the runtime (exact surfaces named in the R6/R7 bullets above). Also still open: the five incomplete maps, all live/account/cookie/installed-host gates. Wiring changes no readiness flag: all seven `liveChatVerified` remain false.

### OpenCode 2.6.4 real-host fixture proof

On 2026-12-19 the adapter ran in a real OpenCode **2.6.4** install (temporary home) against a scripted site-model double, not a live website: plugin load via the `./server` entrypoint with the default `{ id, setup }` export, all seven providers connecting and listing models, a full `read`/`edit`/`write` loop executed by OpenCode in a temporary workspace with correlated results and a real file change, sequential multi-step calls, an error tool result, prose-instead-of-marker and malformed/parallel marker refusals with precise codes, a 60 KB write, Persian/Unicode content, two agents on one site with separate conversation scopes, and stall-error continuation in the same session across a host restart. This proves the **host contract**; it is not live-site, installed-Magpie or DSH acceptance, and no `liveChatVerified` flag changes.

### Tool-calling robustness (fixture-proven)

- Malformed site tool requests are classified before any host execution, with at most **two** bounded repair rounds; beyond that the turn fails with a precise code (for example `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_NOT_ALLOWED`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_ARGUMENTS_INVALID`, `BROWSER_TOOL_SCHEMA_INVALID`, `BROWSER_TOOL_SCHEMA_UNSUPPORTED`, `BROWSER_TOOL_RESULT_TOO_LARGE`).
- Bounds: tool arguments **128 KB**, tool schemas **96 KB**. Tool results are returned to the site model inside nonce framing as untrusted data, so site text cannot forge a tool result.
- The same classify/repair loop is exercised through the local MCP tool path, not only the OpenCode/DSH adapters. Calls remain sequential (one at a time); this is still a guarded text-marker bridge, not native website function calling.

### Turn pairing, Duck.ai and G4F

- A turn-pair mechanism (pairing each dispatched user turn with exactly its assistant turn before counting/accepting answers) is **fixture-proven only**. It does not complete G4F's map: **G4F still fails closed**.
- Duck.ai multi-turn continuation still ends in a **precise failure** rather than a guessed success; the assistant heading's behaviour across older turns remains unsettled (see probe results below).

### Mapping inventory in doctor

- Site surfaces are now declared in `SITE_SURFACES`, and `doctor` emits a per-site `mappingReport` naming which surfaces are mapped and which are missing. This is an offline inventory/diagnostic improvement; it does not make any selector live-verified.

### Arena modes: evidence only

- Observed evidence covers Mode **Chat** and **Agent**, and modalities **Text, Code, Auto, Image, Web Search and Video**.
- **Battle and Max modes are not in the evidence** and must not be documented as available. `MaxRouter` is a model label seen in the picker, not a mode.
- Arena still has no chat map and no completed reply.

### Stall resilience

- New modules and hooks cover preflight checks before dispatch, turn checkpoints, pause/resume of a stalled turn, and **explicit-only** provider switching (a switch the user did not explicitly request is refused, e.g. `BROWSER_SWITCH_NOT_EXPLICIT`; a stalled-but-resumable turn reports `BROWSER_STALL_PAUSED_RESUMABLE`). There is still no automatic retry of a submitted message, no failover and no silent model substitution.
- **CAPTCHA boundary restated:** the plugin never solves or bypasses a CAPTCHA or anti-bot check. It detects the challenge, pauses with `BROWSER_CAPTCHA_REQUIRED`, and the human solves it in the already-open browser window; only then does the plugin resume. Nothing is dispatched while a challenge is present.

### DeepSeek Harness composition correction

- The DSH setup is corrected from "merge composition" to **apply profile patch overlay**: the example is a patch overlay on the active DSH profile using canonical rows, and it must not create duplicate mounts of rows the profile already has.
- Adapter identity, route gating and stall failure codes are covered by tests, and a fixture tool loop performs real filesystem read/edit and command execution through DSH's own tools. This is fixture evidence; **no installed DSH process has yet loaded or exercised the plugin**, so installed-DSH acceptance remains open.

### Probe results (2026-12-19)

- **Duck.ai:** model picker showed 10 radios, 6 enabled. The Send control's label drifts to **Ask** after typing (selector drift to review). One dispatched turn stalled for 90 seconds with assistant count 0; the assistant heading behaviour across turns is unsettled. No completion or continuation is claimed, and the stalled turn was not retried.
- **G4F:** page structure has changed — `section.chat-body`, `div.message > div.assistant` / `div.user`, and a provider `div` were observed. However there were **0 enabled models**, and one dispatch produced **two assistant error messages** (a fallback response), so G4F remains fail-closed with no reviewed map. Honest deviation note: this probe made **2 dispatches** in total, not one; neither produced a usable assistant reply, and no further dispatch was attempted.
- **AskAI.free:** no guest chat was available; still no map, still fails closed.
- **T3 Chat:** the probe hit an HTTP **429** checkpoint and stopped; it was not retried and no reply evidence was obtained.
- **Gemma AI:** map re-confirmed — picker showed 23 items, 13 of them Upgrade-tagged (excluded from advertised models). Existing narrow guest-flow evidence is unchanged; installed-host/login acceptance remains pending.
- **Infinall:** an email field and a Google GSI element were present in the DOM but **not visibly rendered**; DOM presence is not a usable Google route, so no Google support is claimed. No chat map.
- **Arena:** the probe stopped at a Cloudflare **HTTP 403**; it was not bypassed or retried. Mode/modality claims stay limited to the earlier evidence above.

## Latest G4F pre-dispatch diagnostic (2026-12-19)

The separately opted-in public browser review in CI run **50481173035**, job **155763413766**, reached G4F's same-origin page (HTTP 200) but stopped before sending a message. The reviewed chat-model `select#model` contained one placeholder and **zero enabled model values**; the provider selector contained 88 entries, 40 enabled. The bridge reported `BROWSER_MAPPING_REQUIRED`, with `guestChat.submitted=false` and `guestChat.completed=false`. No prompt was dispatched, no Send was attempted, and no G4F chat response is claimed. Provider choices are not model IDs. The G4F route must continue to fail closed until a real selectable model and safe assistant/completion mapping are observed.

## Experimental DeepSeek Harness native provider (2026-12-19)

A separate experimental DSH `LlmAdapter` registers eight allowlisted routes: `maxrouter-duckai`, `maxrouter-g4f`, `maxrouter-askai`, `maxrouter-t3-chat`, `maxrouter-gemma`, `maxrouter-infinall`, `maxrouter-arena` and `maxrouter-deepseek` (the legacy `multiverse-<site>` names remain accepted aliases for the original seven sites only — DeepSeek Chat postdates the rename and has no legacy alias; registering both aliases of one site is rejected). It obtains only live UI-discovered model IDs and carries DSH `sessionId` into a stable scoped browser conversation. Only Duck.ai, Gemma and DeepSeek Chat currently pass the offline chat-map/driver gate and can expose selectable models or toggle modes (DeepSeek Chat only on its signed-in surface, with plugin live proof pending owner manual sign-in); the other five routes remain registered but return no selectable models until their maps are reviewed. The adapter converts DSH messages/tool schemas through the text bridge and emits DSH-native `text` or single `tool-call` blocks. Its provider retry policy is explicitly zero so uncertain browser turns are never automatically replayed. It is text-only, non-streaming at the website boundary, supports one sequential tool call, and reports no fabricated token usage, context limits, reasoning capability or pricing. DSH core projects files to read-only path-handle text and images to text placeholders before the adapter; the website receives no binary content and cannot open those paths directly. DSH sampling controls that the site UI cannot honour (`temperature`, `maxTokens`, `stop`, `reasoningEffort`) fail explicitly with `UNSUPPORTED_OPTION`.

Pure contract tests cover message/history projection, tool schema translation, conversation identity, missing-session rejection for tool flows and DSH chunk response classification. The DSH-specific TypeScript adapter uses the official `LlmAdapter` API and is shipped in the npm tarball, but its DSH dependencies come from the user's own DSH installation. **No installed DSH process has yet loaded or exercised the plugin.** This is an experimental adapter pending live host acceptance.

The repository also ships `examples/deepseek-harness-coding.cordis.yml`, a static Windows coding-agent profile patch overlay for DSH (applied to the active profile as canonical rows, without duplicating mounts the profile already has) local file read/write/edit/patch, glob/grep and spill recovery, sandboxed PowerShell, background jobs/polling, TODOs, and workflow-engine-isolated subagents. Subagents can discover and select child models only from routes the DSH Host authorizes; the example bounds delegation with `maxDepth: 2`. The active DSH Session's initial working directory is selected in the Host; the YAML's `workspaceRoot` and filesystem `cwd` are matching sandbox/fallback roots. This overlay has static/config tests and DSH type-check coverage, but has not yet been loaded and executed in a user's installed DSH Host. `policy: ask` also requires a real DSH Host approval answerer/UI.

## Experimental OpenCode host-tool bridge (2026-12-19)

The OpenCode 2.x package-root provider adapter includes an experimental sequential marker bridge, but advertised host-tool capability is **L4-gated, not discovery-based**: `tool_call` is advertised only for a model with a validated, unexpired L4+ tool-marker claim for its exact identity, while discovered, untested or L3-or-below models advertise `tool_call: false` (the bridge machinery existing does not itself claim a model can use it):

1. OpenCode supplies its usual OpenAI-compatible `tools` definitions and `tool_choice`.
2. The website model is instructed to request at most one tool by returning the exact `[[MAXROUTER_TOOL_CALL]]` JSON marker (the parser still accepts an exact legacy `[[MULTIVERSE_TOOL_CALL]]` envelope; mixed pairs are malformed).
3. The browser adapter parses the marker only when the name matches a tool in the current host request, then returns an assistant `tool_calls` item using the host's standard response shape.
4. OpenCode decides whether and how to execute the tool using its own registered tool implementation, workspace rules and permissions.
5. The host sends the correlated `tool` result on the same conversation. The result is framed as untrusted data before the website model is asked to continue.

The bridge does **not** grant the browser plugin filesystem or shell access. It does not execute tool requests itself, bypass host approvals, invent tool results, or treat site text as authority. It supports one sequential call per response; parallel/multiple calls and legacy `functions` request shapes are unsupported. Host-side tool schema validation/permission enforcement remains authoritative. A site model may not follow the marker instructions; that limitation is inherent in translating a text-only website UI rather than calling a native provider function API.

**Evidence boundary:** parser, request constraints, call-name allow-listing, tool-result correlation, conversation continuation and OpenAI-compatible non-stream/SSE response shaping have synthetic tests. The OpenCode 2.x package adapter has synthetic setup/request tests, and a real OpenCode 2.6.4 install exercised the full host tool loop against a scripted site-model double (see the round section above). No installed OpenCode session has yet demonstrated a real website model reading or editing a project file through OpenCode's own tools. Consequently, this is an experimental integration path, not an accepted end-to-end coding workflow. Follow [INSTALL-OPENCODE.md](INSTALL-OPENCODE.md#mode-a-opencode-provider-plugin) for a read-only host acceptance test.

The website status is unchanged: Duck.ai and Gemma have reviewed offline maps, but five maps remain incomplete (G4F, AskAI, T3, Infinall and Arena). All seven `liveChatVerified` flags remain false. Cookie parsing/import support does not prove live authentication, and a cookie cannot fill a missing selector map. See [SEVEN-SITE-COMPLETION-AUDIT.md](SEVEN-SITE-COMPLETION-AUDIT.md).

**Latest local validation (deep-hardening + bug-hunter pass, 2026-12-14):** `npm test` passed **371 tests / 38 files** including the bug-hunter layer (`test/bug-hunter/`: 7,081 counted matrix cases plus seeded fuzz batteries, e2e host-path contracts and agent-coding scenarios; >11,000 executed cases total, deterministic). Build and typecheck pass. The intercepted Chromium suite passed **152 tests / 0 failures** against local fixtures, plus targeted CAPTCHA-frame and agent-coding fixture tests. CAPTCHA handling is detect-pause-human-resume only (`BROWSER_CAPTCHA_REQUIRED`); it is never solved or bypassed. `npm audit` could not reach its endpoint from this environment, so no fresh audit result is claimed. Reproduced model-registry defects now have regressions and fixes: returned model arrays cannot mutate the last-good cache, and prototype-named lane keys remain data rather than inherited sources/snapshot setters. Browser-document, final-render, missing-map and model-selection guards remain covered. These local fixtures do not change the live website evidence below. The [completion audit](SEVEN-SITE-COMPLETION-AUDIT.md) records each site's root cause, evidence limits, unavailable tests and next permitted action.

Execution order, remaining TODOs and completion criteria are tracked in [COMPLETION-PLAN.md](COMPLETION-PLAN.md). That checklist does not promote unverified website or host paths to ready.

## Historical website evidence (2026-12-19 snapshot, superseded above)

| Site | Observed in a real browser | Remaining acceptance / blocker |
|---|---|---|
| Duck.ai | Six enabled radio-menu choices; repeatable discovery; checked-model preservation; empty idle New Chat. A one-turn completed guest DOM review supplied the assistant selector; a role-based alert selector was separately observed. The offline map check now passes. In the latest bounded guest review (run 50480538915, job 155761509848), one non-sensitive prompt was dispatched, but the exact reply was not observed within 45 seconds and Stop remained enabled; it was not retried. | The `active` heading's behavior across older turns is unverified; no full runtime response/continuation/cache acceptance. Earlier OK and READY scenarios each sent once without confirmed completion. The later PING diagnostic was cancelled with **unknown dispatch**. None of these uncertain scenarios was replayed. |
| G4F | Live native-select catalogue (97 enabled options in the 2026-12-10 probe; counts vary per load); composer/send/new-chat/busy/picker controls reviewed. A guest reply was observed complete (2026-12-10: 1 send, exact "OK", busy lifecycle proven). Its prior assistant selector was disproved and removed; the offline map check remains incomplete. A later opt-in diagnostic on 2026-12-19 (run 50481173035, job 155763413766) also stopped before dispatch with `BROWSER_MAPPING_REQUIRED`: the model select had one placeholder and zero enabled model values (provider select: 40 enabled entries). No G4F message was sent. | No safe production assistant/completion selector: both turns are plain `div.message` with no class-level user/assistant distinction, so no selector satisfies the runtime counting contract. First-visit language/consent/panel steps are human choices, never plugin automation. Runtime continuation/cache and installed-host acceptance remain unverified. |
| AskAI | One form attempt (run 48359168225) once reached chat controls including `#messageInput`, `#newChatButton` and `#sendButton`. Live guest re-check 2026-12-10 found all three absent (count 0) on / and /ai-chat, and the IDs were removed from the map. | Trial/email sign-in offers appeared; no trial activated or login automated. Usable composer, final reply, session models and continuation remain unverified. |
| T3 Chat | Partial map recorded 2026-12-10 (composer/send/new-chat/busy/error reviewed in guest probes; model-picker trigger observed, options unmapped). An earlier CI browser received HTTP 429; later guest loads returned HTTP 200. | No reply has ever rendered in a probe: the chat request waits on an hCaptcha token that timed out in the headless VM (surfaced as the mapped error). Assistant/completion selectors and the complete picker mapping are missing; hCaptcha/rate limits must not be bypassed. No further VM load/send without fresh owner authorization. |
| Gemma | **Recorded DONE guest flow plus an independent alternate-enabled-model ORCHID flow:** both completed two exact runtime replies in the same tab/ID and cache without a third Send. The new run discovered ten enabled UI choices and selected one different from the initial choice. Latest bounded guest review (run 50480538915, job 155761509848) also observed an exact one-turn `OK` response after one dispatch, with Stop inactive; a Login control remained visible. Production final-answer map unchanged. | Google login, imported cookies and installed-Magpie/OpenCode acceptance remain unverified. The new one-turn guest review is not same-session continuation or host acceptance. UI identities do not independently establish backend model identity or entitlement. |
| Infinall | Email field and Continue with email on the live sign-in UI. | Google was not observed there. No account created or credentials entered; authenticated chat/model mapping remains unavailable. |
| Arena | Latest focused read-only run 50480538915 (job 155761509955): all five allowed views returned HTTP 200. Text Direct and Side-by-Side each exposed Mode, Modality and one Model picker with 22 model choices; Code exposed Mode, Video/Image/Web Search/Code/Text/Auto and 19 model choices. Agent exposed Mode=Agent but its Model button was disabled and no individual list appeared. Direct returned 200 but had no visible picker controls in that capture. | No authenticated login or completed reply. Labels are UI snapshot data, not verified backend IDs, entitlements or capabilities. No prompt entered, no model selected and no Send attempted. Arena's assistant/final-answer/completion map and continuation remain missing. |

UI model labels are not independent proof of underlying model identity, entitlement, price or quota. Disabled/Upgrade choices must not be advertised as usable models. A DeepSeek model label on another site is available only if that site's selectable UI actually offers it; the label itself is not a provider or an API fallback. (DeepSeek Chat the website became the eighth site on 2026-12-21; see the note at the top and DEEPSEEK-CHAT.md.)

## Historical default maps and full-acceptance boundary (2026-12-19)

Two default maps pass the current offline `requireChatMapping` check: Duck.ai and Gemma. Duck.ai now has a reviewed assistant selector and role-based error selector; no explicit `done` marker was observed, so the driver uses Stop-detach plus stable-text completion. The assistant heading's behavior across older turns and a full runtime continuation remain unverified. G4F has reviewed composer/send/new-chat/busy/picker controls but no safe assistant selector and remains mapping-incomplete. AskAI has no selector defaults (stale IDs removed after the live re-check); T3 has a partial map without assistant/completion or a complete picker; Infinall and Arena have no chat map. Five chat maps therefore remain incomplete: G4F, AskAI, T3, Infinall and Arena. All seven offline `liveChatVerified` flags deliberately remain false: that flag represents full site acceptance, not the narrower verified Gemma guest flow or Duck.ai's map-only readiness.

A site is not fully accepted until its real assistant/completion mapping, a complete runtime response, same-conversation follow-up and installed-host flow are verified. Google, cookie import and additional model selections require separate real evidence. Guest access alone cannot establish those paths.

## Evidence ledger

See [PUBLIC-UI-REVIEW.md](PUBLIC-UI-REVIEW.md) for the chronological evidence and [TESTING.md](TESTING.md) for implementation/test history. Important boundaries:

- Gemma runtime: run **48361249310**, job **148508086405**; exact DONE twice, same tab/ID, two dispatches, cache without a third.
- Duck READY: run **48356644096**; one dispatch, Stop remained active through 120 seconds, no confirmed reply, no retry.
- Duck PING: run **48366464268**, job **148526647787**; cancelled at six minutes, no final report, **dispatch unknown**. Never resend that scenario.
- Duck preparation: run **48368854688**, job **148535179573**, and run **48370063669**, job **148539554055**; checked Mistral Small 4, zero sends, inactive generation, four same-origin fetches completed with HTTP 200. This does not diagnose earlier stalled generation or establish chat success.

Diagnostics now write atomic phase checkpoints including before Send, bound observation and cancellation, and export network counts only: no endpoint URLs, headers, bodies, tokens, HAR or account data.

## Historical shared implementation coverage (seven-site era)

- Browser-only UI operations, fixed seven-site origins, manual Google where offered, permitted guest access and own-site cookie import into isolated profiles.
- Single browser-mutation attempt per cookie connection; correction is allowed only for files rejected before mutation. Partial mutation/navigation failure requires a fresh profile.
- Fresh authorization launch failure cleans its new profile without deleting existing account profiles.
- Reviewed mapping overrides can replace native/custom model-picker types without inheriting both mechanisms; incomplete or explicitly mixed mechanisms fail closed.
- Confirmed model selection, checked-model preservation, continuation model-drift refusal, bounded catalogue loading, deduplicated identical native options and ambiguity rejection.
- Debounce-aware Send readiness; mapped errors/history rechecked after input before dispatch; no forced click or uncertain-turn replay.
- Completion requires terminal evidence plus stable text; disappearing Done resets settling. Stop visibility/enabled state is read in one DOM snapshot to avoid a vanished-locator action timeout.
- Ordered in-memory hashes validate every previously accepted mapped assistant answer before continuation, after input before dispatch and before accepting completion. Hidden site state and unmapped user-message DOM are not verified.
- Per-account queues, bounded tab/ID reuse, expiry, explicit close and exact-request cache. Closed/uncertain conversations are not silently recreated. Live conversation metadata and the last answer are memory-only; the sole durable conversation-adjacent state is the hash-only checkpoint for keyed/agent turns (including its bounded internal-phase marker), which can only verify exact history the host re-presents after a restart — it never resurrects a website thread or tab, and an uncertain turn is reconciled from evidence, never resent.
- Local SDK input is bounded to 512,000 UTF-8 bytes, including streamed Request bodies. OpenCode 2 forwards streams without pre-buffering or teeing, preserves cancellation/overrides and never falls back to SDK/global network fetch.
- Agent/session scoping isolates conversations; website text is untrusted. Native website tool calling, arbitrary attachments and provider token streaming are not fabricated.

## Most recent completed validation before the English/harness expansion

**382 unit tests / 34 files / 1710 assertions**, typecheck/build, **78 Chromium synthetic tests**, separate installed-tarball smoke and zero known production dependency vulnerabilities. These counts describe the preceding checkpoint, not an unrun final result for subsequent work.

Synthetic coverage includes all seven site registrations/origins and the OpenCode 2 account-switch/cache path. It does not establish live-site, real Google/cookie or installed-Magpie readiness. No merge or npm publication is implied.

## English and agent-host expansion checkpoint

All project-owned reports/guides, UI/CLI copy and metadata are now English. Historical evidence above is retained; renamed documentation links are checked.

The typed JavaScript harness and stdio MCP server share BrowserRuntime. Standard MCP protocol/client tests and a real installed-CLI handshake pass. A Chromium fixture verifies actual MCP-to-runtime model discovery, two logically isolated agents, exact follow-up/cache and scoped close. All seven harness identities route to their configured profiles. This is not an installed Claude Code run or an Anthropic-compatible primary-model endpoint. No particular external product named DeepSeek harness has been identified/tested.

English/harness expansion checkpoint: **398 tests / 37 files / 1811 assertions**, typecheck/build, installed entry-point/MCP smoke, strict TypeScript consumer and zero known production dependency vulnerabilities. Website acceptance is unchanged: no live prompts were dispatched during this expansion, five maps remain incomplete and all full-acceptance flags remain false. See TESTING.md for the final browser-suite result.

Final full Chromium rerun after the harness shutdown fix: **79 synthetic browser tests pass, zero failures**. These are intercepted local fixtures, not live website acceptance.

## Latest identity/replay checkpoint

**404 unit tests / 37 files / 1838 assertions** and **80 full-suite Chromium synthetic tests** pass after agent-scoped uncertainty and identity-alias fixes. Exact uncertain turns cannot be resubmitted by changing host key or model; independent agents no longer contaminate one another's closed-request guards. All supplied header/body identity aliases must agree, and ordinary conv-prefixed host keys remain usable. Existing completed explicit-ID caches still return without sending.

The new Chromium test verifies one synthetic timed-out dispatch is followed by zero replacement sends/tabs. No real website scenario was retried; the seven-site live evidence and five incomplete maps above are unchanged.

## Queue/configuration checkpoint

Cancelled queued close operations now preserve the tab and its next exact continuation. Runtime queue retention is bounded per profile/site even when callers repeatedly abort waiting operations. Malformed configuration cannot silently merge back into default selectors/browser channels; doctor reports invalid options without echoing values. Local configuration reads are bounded by UTF-8 bytes before full buffering.

All checks remain local or intercepted fixtures: **413 unit tests / 39 files / 1918 assertions**, typecheck/build and **81 Chromium synthetic tests** passed. All seven registered site paths still share these improvements. No live website messages were sent, and five default mappings remain incomplete.

## Layered picker and native model checkpoint

Saved options and caller overrides now replace model-picker types consistently before built-in site defaults are applied. Each layer is validated before merging; invalid saved fields cannot disappear behind a valid override. All seven site IDs have regression coverage. A real intercepted Chromium fixture tests both replacement directions through runtime model discovery, two same-tab turns and cache.

Native selection now confirms the actual selected option and refuses a website reverting the choice. Runtime reads it again after composer input before dispatch, rejecting first-turn/follow-up model drift with zero extra sends. Three new Chromium regressions failed before the fix and pass afterwards. Local validation: **418 unit tests / 40 files / 1996 assertions**, **85 synthetic Chromium tests**, typecheck/build. These do not change any live-site flags, the five missing maps or the account/installed-host prerequisites. No live prompts or uncertain scenario replays were performed.

## Installed Claude Code health checkpoint

A separately installed Linux Claude Code **2.1.337** successfully recognized this build's installed MCP stdio executable as **Connected** via its actual `mcp add` / `mcp list` commands. The reproducible opt-in `scripts/claude-code-smoke.mjs` passed with a disposable empty project, isolated HOME/client configuration, no inherited credentials and an empty Multiverse configuration. No model prompt, login or browser action was invoked; no production dependency was added. This advances installed-client configuration/health evidence only. An authenticated four-tool/live-website client session remains unverified, as do the other host/site acceptance gates. The earlier English/harness checkpoint above describes the historical state before this client smoke.

Final installed-client smoke guards also pass: missing/invalid paths produce bounded redacted failures; a non-Claude executable is rejected and the disposable project/configuration is removed. Latest unit total: **420 tests / 41 files / 2014 assertions**. The 85-test Chromium result above is unchanged; subsequent edits affect the optional client smoke/tests and documentation only.

## Connection-window and setup-only checkpoint

User-reported local helper screens distinguished missing-map warnings from the separate website browser's first-visit setup. A new regression reproduced eight simultaneous authorization calls opening eight profiles; the runtime now retains one pending same-method flow/profile/helper and rejects method switching until it settles. Failure/cancellation/completion releases the slot; a disposed runtime refuses a fresh setup. The scope is one runtime instance, not a global browser/session lock.

Helper instructions now distinguish local confirmation, isolated website login and personal Chrome setup. Duck.ai describes guest access. Unmapped methods explicitly advertise setup-only before launching and disable the impossible confirmation button; server-side mapping rejection remains. A protected Cancel connection POST settles only that pending flow and triggers its existing cleanup. No personal Chrome profile is attached or copied. G4F language/welcome/consent handling remains manual, not an overlay bypass.

Validation: **426 unit tests / 42 files / 2068 assertions**, typecheck/build and **87 intercepted Chromium tests** pass. Browser fixtures cover repeated Connect sharing one helper, successful model confirmation without Send, disabled unmapped confirmation, and cancellation closing only the isolated website context while leaving the helper browser open. No Google login or real website acceptance was tested; all missing-map and live-site limitations above remain.

## Recovery and closed-browser checkpoint

Not-ready/mapping/cookie-import responses now preserve safe same-helper Back and Cancel controls instead of leaving a plain-text dead end. Returning uses a GET and does not repeat validation or create a profile. Closing the isolated browser during pending browser/cookie setup now cancels its helper and releases the pending slot after normal cleanup; the listener is removed on settlement. No replacement browser is opened automatically and the helper/personal browser is not closed.

Four focused new regressions failed before these fixes. Final local validation: **430 unit tests / 42 files / 2098 assertions**, typecheck/build, **89 intercepted Chromium tests**, production dependency audit with zero known vulnerabilities. The two new Chromium fixtures verify actual recovery navigation and real context-close cancellation while leaving the helper browser open. This is local lifecycle/UI evidence, not completion of a missing website map, Google login or live chat acceptance.

## Owner-plan mapping checkpoint

Execution priority is now Gemma, Duck.ai, AskAI, T3, G4F, Infinall, Arena. Gemma defaults were not rewritten: a real Chromium fixture now uses those exact defaults (no selector overrides) to test ten enabled choices, delayed Send, reasoning/final separation, synthetic alternate model selection, same-tab two-turn history and cache without a third Send. This is not live second-model evidence.

Historical checkpoint (superseded by the later Duck.ai assistant-map review): Duck.ai then retained only its observed composer/Ask/New Chat/Stop and complete radio picker, so runtime connection was mapping-blocked. The subsequent one-turn DOM review added the assistant and role-based error selectors; see the current map/readiness summary above. AskAI still has no defaults: the three stale IDs were removed after the live re-check proved them absent on / and /ai-chat, and no answer/lifecycle/picker is guessed. `requireChatMapping` continues to reject AskAI and other incomplete maps based on actual required fields, not an empty-object heuristic.

The owner additionally supplied unlinked probe summaries reporting two T3 textareas, G4F backend/challenge failures, Infinall CloudFront 403, Arena Cloudflare 403 and Gemma JavaScript/account-list/FedCM warnings. These are owner-reported triage, not independently reproduced runs or established causes. No API endpoint was probed to reproduce them, and no challenge/quota/login/trial bypass was added. Earlier recorded access observations remain historical and are not erased.

A separately opted-in independent Gemma alternate-enabled-model runner is implemented and fixture-tested. It persists conservative dispatch checkpoints, stops after an uncertain/failing turn, refuses CI reruns and never changes liveChatVerified. The completed live result is recorded below. Google/cookie and installed-host gates remain separate and incomplete.

## Independent alternate-enabled-model Gemma live result

Push run **48462454104**, job **148865963401**, commit `4ff0d2b`: the separately opted-in graphical CI browser completed the new ORCHID scenario on an enabled UI choice different from the initial choice. Ten enabled options were discovered. Both runtime turns completed with exact expected replies, the same tab and conversation ID; a repeat of the completed second request returned cache with **two total conservative dispatch attempts**, not a third. Final `turnUncertain` was false, `automaticRetry` false and `secondModelGuestFlowPassed` true. The original OK/READY/DONE and uncertain Duck PING scenarios were not replayed.

UI identities were `ui-8d86759b2ede4bbb5290d80e0f7c3b9a` initially and `ui-c15a2612e3d8a6653ffb82db5e23a06d` for the tested alternate; these are local hashes of website UI options, not provider/backend IDs. No Google login, imported cookie or installed-host flow was exercised. **All liveChatVerified flags remain false.** This closes the narrow alternate-enabled-UI-model guest gate only, not full site or seven-site acceptance. See PUBLIC-UI-REVIEW for the linked record.

## Final owner-criteria audit follow-up

Removed the picker-free `current` placeholder: no observed picker means `BROWSER_CATALOGUE_UNAVAILABLE`, not model discovery or session confirmation. Both text and radio custom-picker states are now rechecked after input and before Send; an unverifiable attribute-only selection is refused before an option click. Six regressions were reproduced failing before these fixes; all pass with zero attempts/model clicks in the rejection paths. Production selectors, Infinall access/cookie policy and all seven false liveChatVerified flags are unchanged. No new live research scenario or uncertain replay occurred; unavailable account/client tests remain open in the audit.

## Screenshot-driven cookie-loop clarification

A helper with BROWSER_MAPPING_REQUIRED is not a Google-login error. No extraction or re-import of cookies can supply a missing assistant/completion map by itself: the map must be observed from the authenticated page and reviewed. For incomplete maps the helper now accepts the own-site cookie paste as step 1 instead of refusing it: the field stays enabled with honest "step 1" text, a valid paste starts the isolated browser so the map can be observed, and confirmation reports only what the live page shows (assistant/done/error always unobserved) with a 409 and never a connection; chat still requires a reviewed map. Its host instructions stop recommending repeated sign-in/import. For mapped browser connections, Chrome manages the isolated session cookies itself without an extractor. The separate legacy CLI cookie-file path remains explicit, fresh-profile and own-site only; it is not a host entry. This correction does not complete Duck.ai/T3 or any other live mapping/account/host gate.

## Response acceptance after final-history validation

The runtime no longer accepts a stale final-answer candidate when the website re-renders during the asynchronous prior-history validation. After that validation it rechecks mapped errors and terminal state, then reads visible answer count and final text together. A changed answer must settle again; a resumed generation is observed without another Send; extra responses/errors fail closed; withdrawn completion cannot succeed on text stability alone. Five regression cases were reproduced failing before the fix, and now pass with two total fixture sends and either exact final cache or blocked uncertain replay. This is shared DOM/runtime safety, not a new live site mapping or account/host acceptance. Website DOM observations cannot prove every hidden state or prevent all later website races; all liveChatVerified flags remain false.

## Browser-document access guard follow-up

Programmatic browser navigations no longer treat HTTP error documents as usable pages merely because they contain chat-shaped controls. Document 403/429 are preserved as BROWSER_ACCESS_DENIED/BROWSER_RATE_LIMITED; 401, other HTTP errors, network errors and timeouts have bounded failure paths. Setup cannot falsely connect, catalogue reads cannot turn the same denied DOM into models, and new-chat Send is not reached after access failure. Cookie navigation failures keep the one-mutation/fresh-profile boundary and show a sanitized access reason. No new live probe or access retry was made; these are implementation fixtures, not current website availability evidence. HTTP 200 is not chat acceptance, and later manual/SPA access changes still rely on the reviewed origin/DOM gates. All seven liveChatVerified flags remain false.

## Historical second host method (superseded by cookie entry below)

At this intermediate checkpoint, host option two was manual Google sign-in on the website, conditional on real website availability, not cookie import. The plugin opened the fixed site root and did not click Google or receive Google passwords/tokens/cookie files. Duck.ai (guest-only integration) and Infinall (Google not observed in reviewed UI) reported BROWSER_GOOGLE_NOT_AVAILABLE before opening a fallback. The explicit CLI cookie compatibility mode remained separate. Neither manual Google selection nor DOM confirmation proved Google identity or completed a missing chat map; all liveChatVerified flags stayed false. The latest method is the masked own-site cookie prompt/local-helper fallback described below.

## Explicit CLI manual Google follow-up

The local CLI now accepts `connect <site> --google` without rerouting to cookie import. Pending/cancelled/unavailable manual sign-in is not saved; bounded errors are preserved and cleanup is redacted. Intercepted fixtures test DOM-ready confirmation/cancellation with zero chat sends, not a real Google identity or installed-host login. The interactive desktop requirement, conditional Google availability, missing-map guards and all false liveChatVerified flags remain unchanged.

## Connection registry commit/cleanup boundary

A successful atomic rename is now kept distinct from registry cleanup. If lock release fails after the rename, the save returns cleanupPending, the CLI reports bounded BROWSER_CONNECTIONS_CLEANUP_PENDING and preserves the referenced profile. An uncertain close retains the lock rather than permitting concurrent writers. Rename/validation failures still preserve the prior registry and primary error without retry. This fixes a local persistence hazard; it adds no site selectors, login automation, live Google evidence or installed-host acceptance.

## Latest owner revision: masked cookie prompt with helper fallback

The owner replaced host option two again: it is **Paste own site cookies**, not manual Google. Where the host supports prompt inputs, it asks for one password-masked own-site paste and the plugin validates the full value before creating a browser/profile; no helper URL or website browser is opened for entry. If the host supplies no prompt value, the method falls back to a nonce-protected local helper with an empty field. The browser applies cookies before fixed-site navigation. No Google/unrelated cookies, password collection, automatic login or silent fallback is added. Invalid pre-launch text can be corrected; launch/mutation remains a single attempt.

For missing maps, cookie entry stays enabled as step 1 ("session first, chat map pending"): a valid paste starts the isolated browser so the authenticated page can be observed. The inline path reports `BROWSER_MAPPING_REQUIRED` with bounded observation and never connects; the helper fallback returns 409 with the observation and never connects. Chat still requires a reviewed map. Browser-mode confirmation and the separate legacy CLI cookie-file path remain blocked for missing maps. The original Duck.ai screenshot blocker was a missing map; a later reviewed assistant selector now passes the offline map gate, though Duck.ai runtime response/continuation acceptance remains open. Cookie entry cannot supply a map by itself; for still-incomplete maps it only opens the session for observation. Explicit CLI Google/file modes remain compatibility paths, not host option two. All live readiness flags remain false.

## Screenshot-directed Infinall value-only fix

The owner copied the Value of the refresh_token cookie, but the prior inline validator required name=value or JSON. A narrow shortcut now accepts the observed opaque three-part value only for Infinall and binds it to the app.infinall.ai refresh_token cookie with Secure/HttpOnly, without decoding or verifying the token. Other sites retain named/JSON input; an unnamed token on Arena reports COOKIE_IMPORT_NAME_REQUIRED, while guest parser/login behavior remains unchanged. No saved options, site maps, guest entry methods, provider configuration or dependency versions changed.

Four new regressions failed before implementation. Final tests cover prompt acceptance, preserved explicit cookie names/domains/limits, no token reflection, one browser import/navigation and unchanged missing-map refusal. The Chromium host-to-runtime fixture uses fabricated segments and a fixture-only map; it establishes format/routing behavior, not a real account/session, complete Infinall map or seven-site readiness. A single refresh cookie is not guaranteed to establish login. No user token is stored in the repository or test fixtures.


### Arena public UI selector evidence (2026-12-19)

The corrected Arena-only review, run 50467212478 (job 155720019177), inspected five public HTTP-200 views anonymously. It did not send a prompt or select an option:

- Mode: Chat and Agent on the reviewed views.
- Modality: Direct/Text Direct/Side-by-Side showed Image, Web Search, Code, Text and Auto; Code view also showed Video; Agent had no separate Modality picker.
- Visible Model labels: 22 each in Direct, Text Direct and Side-by-Side; 19 in Code. Side-by-Side showed one shared Model trigger in this public layout.
- Agent: no enabled individual Model selector appeared in the latest run; an earlier snapshot showed a disabled Model control. No hidden orchestrator identity was captured.

The exact labels and the earlier differing 32-option snapshot are recorded in [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md). These names are UI labels, not verified backend IDs, account entitlements, provider identities or tool capabilities.

No prompt, model selection, send, login or app connection occurred; all `liveChatVerified` flags remain false. The Image Direct, Video and Search direct page routes returned HTTP 429 in the first route review and were not revisited in the targeted follow-up. Their modality names being visible in a menu does not establish access or generation support.
