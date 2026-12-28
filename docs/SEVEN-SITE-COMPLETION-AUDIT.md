# MaxRouter — seven-site completion audit

> Historical seven-site audit (filename kept for link stability). Current framing is **eight registered sites**: Duck.ai and Gemma AI have reviewed guest maps; Arena has a candidate structural driver (Chat+Text/Code, conditional dispatch only when every locator validates uniquely, `chatMapped=false`); DeepSeek Chat is the registered eighth site with a login-gated structural toggle-mode driver (four modes signed-in, zero signed-out, plugin live proof UNVERIFIED pending owner sign-in); and four sites fail closed with zero models (G4F, AskAI.free, T3 Chat, Infinall). Counting selector maps only, five sites lack a complete reviewed selector map (those four plus Arena) — that is a different count from the four zero-model sites. All eight `liveChatVerified` flags remain false. See READINESS.md and ACCEPTANCE-MATRIX.md. Dated findings below are unchanged historical record.

**Latest owner revision:** host option two is own-site cookie entry through a masked host prompt where supported, with a nonce-protected local-helper fallback when no prompt value is supplied. Earlier manual-Google and empty-field descriptions below are historical/superseded. The explicit legacy CLI Google/file paths remain separate. See [SESSIONS](SESSIONS.md) for the current host methods. No live acceptance flag changed.

This audit records the owner-directed completion pass on the existing 6.0 (patch 1) build. **No site is promoted to full live acceptance.** Implementation fixes and local tests are distinguished from earlier live browser evidence. See [READINESS](READINESS.md), [the live evidence ledger](PUBLIC-UI-REVIEW.md), [the execution checklist](COMPLETION-PLAN.md) and [installation](INSTALL-MAGPIE.md).

## Scope and evidence limits

- Exactly seven fixed origins; graphical browser UI is the sole upstream transport. Two connection methods remain: manual website browser/guest access where offered, and own-site cookie import into a fresh isolated browser profile.
- This environment has no account-authorized graphical website session or installed Magpie/OpenCode client. Outbound access is restricted to code/package hosts. No new live website requests or CI research dispatches were made in this pass. This is not a new seven-site live probe.
- `/home/ubuntu/site-probe-results/` and `/home/ubuntu/site-specific-reports/final-seven-site-plan.md` are not present here. The owner's observations attributed to those paths are recorded as owner-reported, not independently reproduced. The linked CI evidence remains the independent record.
- No uncertain Duck/Gemma scenario was replayed; T3's 429 was not retried. No account/trial creation, automatic login, hidden retry, overlay removal, forced click, HTTP fallback, proxy, stealth or access-gate bypass was added.
- At this audit's original checkpoint, production selectors in `src/browser/sites.mjs` were unchanged and no fixture selector was promoted. Later owner-directed follow-ups added Duck.ai's narrowly observed assistant/error selectors and removed G4F's disproved assistant selector; the current status table below reflects those follow-ups. No fixture-only selector is promoted as live evidence.

## Execution TODOs

- [x] Compare all seven maps, runtime, browser policy and prior live evidence against the owner criteria.
- [x] Reproduce the missing-picker placeholder and text/radio post-input model-drift defects (five failing intercepted Chromium cases before the fix).
- [x] Reproduce attribute-identity selection succeeding without any observable checked state (one additional failing case).
- [x] Replace the placeholder with `BROWSER_CATALOGUE_UNAVAILABLE`; check custom as well as native selection after input; refuse unverifiable attribute selection before an option click.
- [x] Pass the focused Chromium regressions without changing live selectors, network transport or access policy.
- [x] Finish build/unit/Chromium, doctor, packed-consumer and audit checks; exact results are recorded below.
- [ ] Live Google/cookie and installed-host acceptance: unavailable in this environment; remains open, not delegated as another diagnostic request.
- [ ] Complete missing maps only after the permitted graphical DOM and actual response lifecycle are accessible.

## Implementation changes in this pass

| File | Summary of diff |
|---|---|
| `src/browser/ui.mjs` | Stop advertising a synthetic `current` model when no picker is mapped. Recheck either picker type after composer input with `preserveCurrent`, before `onSubmit`. Reject attribute-identity options with no observable checked state before attempting selection. |
| `test/browser/ui.node.mjs` | Replace the placeholder-success test with catalogue refusal; add four text/radio first/follow-up post-input drift cases with zero attempts/model clicks; add unprovable attribute-selection refusal; update the successful attribute fixture to expose and verify checked state. |
| `docs/BROWSER-MAPPING.md` | Document missing-picker refusal and pre-Send custom selection checks, not a placeholder catalogue. |
| `docs/SESSIONS.md` | Align session discovery and model-change contract with fail-closed implementation. |
| `docs/INSTALL-MAGPIE.md` | Give tarball installation, targeted old-registration removal and restart instructions; distinguish tested package installation from unavailable actual Magpie acceptance; record alternate-model Gemma evidence accurately. |
| `docs/READINESS.md` | Update latest local validation and link this bounded audit; retain all false acceptance flags. |
| `docs/TESTING.md` | Record reproduced regressions and final validation without new live claims. |
| `docs/COMPLETION-PLAN.md` | Add completed local TODOs and preserve blocked live/account/host tasks. |
| `docs/SEVEN-SITE-COMPLETION-AUDIT.md` | This per-site root-cause, changed-file, selector, blocker, test and next-action audit. |
| `CHANGELOG.md` | Summarize the catalogue/selection fail-closed corrections. |

No dependency, version, origin, cookie-domain, anonymous-mode, API adapter or website selector changes are included. Shared DOM fixes apply to all sites that reach the reviewed runtime.

## Final status and offline doctor (historical checkpoint, superseded below)

*Superseded as a current-state record by the 2026-12-19 round sections at the end of this audit: the package is now MaxRouter **0.2** (not published to npm; GitHub repository rename to `ali-shortcuts/maxrouter` is part of this delivery), MCP exposes six primary `maxrouter_*` tools plus `multiverse_*` aliases (not the four tools in the validation record below), and `doctor` additionally emits the per-site `SITE_SURFACES` `mappingReport`. The per-site classifications in the table remain accurate; the version/tool-count/package statements in this section and the validation/delivery records below describe that earlier checkpoint only.*

Doctor is an **offline configuration check**, not a browser access, installed-Chrome or live-chat test. The local run returned exit **1**, `ok:false`, version **6.0 (patch 1)**, transport **browser-ui-only**; site options were valid and no explicit executable path was configured (`executableFound:null`). Null does not prove a browser is installed.

| Site | Doctor mappingReady | liveChatVerified | Final classification | Reason |
|---|---|---|---|---|
| Duck.ai | true | false | live acceptance pending | A later one-turn DOM review supplied assistant/error selectors and the offline map gate now passes; older-turn counting, runtime reply/continuation and host gates remain unverified. |
| G4F | false | false | mapping incomplete | Reviewed controls/catalogue remain partial; the assistant selector was removed after live DOM disproved it. A completed guest reply was later observed (2026-12-10), but no safe production assistant selector exists. First-visit language/consent/panel steps are human choices. |
| AskAI.free | false | false | mapping incomplete | No map: stale IDs removed after the live re-check; usable authorized chat, response lifecycle and picker are unverified. |
| T3 Chat | false | false | mapping incomplete | Partial map recorded 2026-12-10 (composer/send/newChat/busy/error); no reply has rendered (hCaptcha token timeout in the headless VM), so assistant/completion and the complete picker mapping are missing. Earlier HTTP 429 was route-dependent. |
| Gemma AI | true | false | host unverified | Initial and alternate-UI-model guest flows observed; account/cookie and actual installed-host gates remain open. |
| Infinall | false | false | site blocked / mapping incomplete | Independent email-login gate; owner separately reported CloudFront 403. No authorized chat DOM. |
| Arena | false | false | site blocked / mapping incomplete | Earlier Send attempt opened Google/email sign-in; later anonymous UI review discovered public Mode/Modality/Model menus only. Latest snapshot: 22 labels in Direct/Text Direct/Side-by-Side, 19 in Code; Agent has no enabled individual model picker. Authenticated answer and continuation map still absent. |

No row is `ready`. A site's external gate is not a plugin installation failure. `mappingReady:true` is structural only, not a claim that selectors still match an accessible live page.

## Duck.ai

- **Current classification:** `doctor --json` reports `mappingReady:true`, but `liveChatVerified` remains false. A model catalogue and a structurally complete map do not establish a completed runtime response.
- **Reviewed map:** composer, Ask, New Chat, Stop/busy, assistant, error, and the radio picker are configured. The assistant selector came from a one-turn completed guest DOM review; a role-based alert was observed in stalled runs. No terminal marker was observed inside the answer, so completion uses Stop detachment plus 300 ms text stability. Whether the `active` heading remains on older turns is unverified.
- **Narrow live evidence:** six selectable UI choices, repeated discovery, checked-model preservation and empty New Chat observed in run 48354418109. Preparation runs 48368854688 and 48370063669 confirmed checked Mistral Small 4 with zero sends. Earlier OK/READY responses were not confirmed; PING run 48366464268 ended with unknown dispatch. None is eligible for replay.
- **Latest one-turn diagnostic (2026-12-19):** run 50480538915/job 155761509848 dispatched one non-sensitive `OK` request in a fresh anonymous page, but after 45 seconds no exact assistant reply was observed and Stop remained enabled. The result is not accepted as completion; no retry or replay occurred.
- **Tests passed:** production-map contract/`requireChatMapping`, radio discovery and preservation, synthetic lifecycle/cache and post-input drift rejection. No secret/raw transcript is artifacted.
- **Tests not possible:** multi-turn assistant-count semantics, a fresh authorized full runtime reply/follow-up/cache, cookie acceptance and installed-host acceptance.
- **Exact next action:** in a separately authorized, normally accessible graphical session, use a distinct non-sensitive scenario to verify a complete BrowserRuntime reply and same-tab follow-up/cache. Do not resend any earlier uncertain scenario or infer success from idle preparation.

## G4F Chat

- **Current classification:** `doctor --json` reports `mappingReady:false` and `liveChatVerified:false`. The partial map has reviewed composer, Send, New Chat, busy and native model-select controls, but no safe assistant selector.
- **Map status:** the former `.message:has(> .assistant) .content_inner` assistant selector was removed after live DOM disproved it. Catalogue/sidebar evidence is not live verification of the assistant/completion map.
- **External blocker/evidence:** run 48358565260 stopped at iframe/overlay pointer interception with zero sends and no bypass. The owner's backend 404/403, challenge JavaScript error and No available adapters report is additional triage, not an independently repeated network diagnosis. No endpoint was called or replayed here.
- **Tests passed:** native catalogue/selection/disabled options, partial-map refusal, obstruction classification, unknown-overlay cleanup safeguards, timeout/site-error/no-replay fixtures.
- **Tests not possible:** observing normal challenge resolution in an authorized desktop, a reviewed assistant/final lifecycle, continuation/cache and installed-host acceptance.
- **Exact next action:** observe normal website setup/challenge resolution in a permitted Chrome session. If obstruction persists, stop with `BROWSER_CONTROL_OBSTRUCTED`; do not restore the disproved selector. Implement a specific frame driver only if real chat controls—not an obstruction—are confirmed inside a supported frame, with dedicated fixtures.
- **Status update (2026-12-10 probes, recorded in `sites.mjs`):** a guest reply was observed complete (1 send, exact "OK", busy lifecycle proven, 97 enabled catalogue options). That settles (a) the website answers guests, but not (b) a safe production assistant selector — both turns are plain `div.message` with no class-level distinction — and not (c) runtime/host acceptance. What is still needed: multi-turn DOM evidence distinguishing the turns, plus a descendant completion marker or a reviewed runtime-contract change.

- **Latest status (2026-12-19, run 50481173035 / job 155763413766):** the opted-in G4F guest check loaded the public page (HTTP 200), but returned `BROWSER_MAPPING_REQUIRED` before dispatch. The chat-model select had one placeholder and zero enabled model values; the provider select had 40 enabled entries. The evidence explicitly records `guestChat.submitted=false` and `guestChat.completed=false`. No prompt or Send was issued, so this is a pre-dispatch mapping diagnosis—not a failed generation or a successful chat. Provider entries are not model IDs. Keep the route fail-closed; do not replay or invent a selector.

## AskAI.free

- **Root cause:** no chat composer exists for guests on the live landing page; the three previously observed IDs are absent (count 0 on / and /ai-chat, re-checked 2026-12-10) and were removed from the map.
- **Files changed:** shared catalogue/selection safeguards/tests only; no AskAI selector changes.
- **Selectors observed previously:** `#messageInput`, `#newChatButton`, `#sendButton`; no generic textarea, assistant/error/lifecycle/picker guesses.
- **External blocker/evidence:** run 48359168225 reached the controls and trial/email offers. No trial, sign-up or login was activated; no completed reply was observed.
- **Tests passed:** landing-page fixture (hero form, no stale IDs) remains mapping-blocked without trial/login/Send; duplicate/missing control and missing-picker rejection covered by shared fixtures.
- **Tests not possible:** permitted usable chat and complete response/model DOM; Google/cookie/second-model and host acceptance.
- **Exact next action:** inspect an already permitted non-trial session's real message composer, final answer, lifecycle, errors and model picker. Confirm uniqueness among all composers and preserve refusal until the complete map is observed.

## T3 Chat

- **Root cause (updated 2026-12-10):** a reviewed partial map now exists (composer/send/newChat/busy/error in `sites.mjs`), but no reply has ever rendered in a probe — the chat request waits on an hCaptcha token that timed out in the headless VM — so assistant/completion selectors and the complete model-picker mapping are still missing and `requireChatMapping` fails. Google was not observed in the reviewed guest landing/after-send scope (`manualGoogleStatus` is "not-observed"; the sign-in surface is unobserved in the isolated profile).
- **Files changed:** partial-map defaults and mapping tests in the 2026-12-10 follow-ups; shared fail-closed safeguards in this pass.
- **Selectors verified:** composer `textarea#chat-input`, send, newChat, busy and role-based error are promoted as partial defaults; the model-picker trigger was observed but stays comment-only until option elements are reviewed. None of this is a complete usable map.
- **External blocker/evidence:** independently recorded HTTP 429 (route-dependent; later guest loads returned HTTP 200) and the hCaptcha render timeout. No retry loop, rotation or bypass was attempted. Terms/Privacy acceptance is not automated. No further VM load/send without fresh owner authorization.
- **Tests passed:** no-map setup-only/confirmation refusal and exact-origin policy; no generic textarea production default added.
- **Tests not possible:** permitted full DOM/model/lifecycle response observation and all live conversation/host gates.
- **Exact next action:** in an authorized graphical session where hCaptcha renders normally (owner's machine), complete one reply and record assistant/completion plus picker option evidence; add them only with visible/unique response and continuation evidence. Never bypass hCaptcha or rate limits.

## Gemma AI

- **Root cause:** no currently demonstrated local mapping failure; incomplete authenticated/cookie and actual-host acceptance. Shared post-input custom-model drift was an implementation gap and is now refused before dispatch.
- **Files changed:** shared DOM safeguards, the Gemma role-only model-option selector, and local fixtures; the narrow production final selector is unchanged.
- **Selectors:** final `.chat-markdown.bg-transparent.text-foreground`; `button[aria-haspopup="menu"]`; `[role="menuitem"]`; text UI identity. The UI parser filters an explicit nested/sibling Upgrade badge and does not infer entitlement from a model name. Never broaden to `.chat-markdown`. Empty-composer disabled Send is valid; the driver observes re-enablement after input.
- **Live evidence:** run 48361249310/job 148508086405 completed the initial guest DONE two-turn/same-tab/ID/cache flow. Independent run 48462454104/job 148865963401 discovered ten enabled choices and selected a UI identity different from the initial selection; exact ORCHID twice, same tab/ID, two total conservative attempts, cache without a third, no final uncertainty or automatic retry. Neither test independently establishes backend model identity, Google/cookie validity or host behavior.
- **Latest one-turn diagnostic (2026-12-19):** run 50480538915/job 155761509848 dispatched one non-sensitive guest `OK` prompt and observed the exact assistant text, with Stop inactive. A Login button remained visible. This supports the already reviewed final-answer DOM shape but is not a new two-turn/session/cache or installed-host acceptance.
- **External blocker:** no authorized Google/cookie profile or installed Magpie/OpenCode session here. Owner-reported ReferenceError/accounts-list errors were not bypassed with account creation or API fallback.
- **Tests passed:** unchanged production-selector fixture with reasoning separation, enabled-choice filtering, delayed Send, alternate fixture model, two turns/cache; new custom text/radio post-input drift refusal, including follow-up.
- **Tests not possible:** manual Google login, own-site cookie session acceptance and actual installed Magpie/OpenCode full lifecycle. No new live test of the modified pre-Send checks is claimed.
- **Exact next action:** use an authorized desktop host session to complete Google and fresh-profile own-site cookie gates separately, then actual host model refresh/chat/follow-up/cache/cancel/close. Do not repeat the completed ORCHID scenario as a diagnostic.

## Infinall

- **Root cause:** no authorized chat UI behind the observed email-login gate; owner separately reports pre-UI CloudFront denial.
- **Files changed:** no site-specific source changes. `anonymous:false` and allowed cookie domains `app.infinall.ai`/`infinall.ai` unchanged.
- **Selectors verified:** no production chat/model selectors. Google was not observed in the independent login UI and is not assumed supported.
- **External blocker/evidence:** run 48359168225 observed email/Continue with email, not a usable chat. CloudFront HTTP 403/request-could-not-be-satisfied is owner-reported and not relabelled as independently reproduced.
- **Tests passed:** setup-only browser/cookie paths, scoped-cookie domain/parser/mutation-isolation regressions; no automatic credentials, API or stealth path.
- **Tests not possible:** permitted chat DOM/model extraction; valid fresh-profile imported session, reply, continuation/cache and actual host acceptance.
- **Exact next action:** only after normal access succeeds in an authorized Chrome profile, inspect chat DOM. Exercise an owner's explicitly selected own-domain cookie file in a fresh profile without logging values. Do not automate email/password or invent Google support.

## Arena

- **Root cause:** no accepted response/model session behind independently observed login; owner separately reports Cloudflare 403/challenge before chat UI.
- **Files changed:** no Arena selectors or access policy changes; shared fail-closed safeguards only.
- **Selectors verified:** no full production map. Historical public composer/Send observation is not a model/response map and hidden challenge inputs are never composers.
- **External blocker/evidence:** run 48359692357 had one Send attempt opening Google/email sign-in, no login or reply. Owner's Just a moment/security-verification report is separate triage. No challenge or login attempt was added here.
- **Tests passed:** exact-origin, no-map setup/confirmation refusal, generic sensitive-error redaction and no-replay fixtures.
- **Tests not possible:** normal post-challenge authorized chat/model DOM, complete response/continuation/cache, Google/cookie and actual host acceptance.
- **Latest focused read-only evidence (2026-12-19):** run 50480538915/job 155761509955 returned HTTP 200 for Direct, Text Direct, Side-by-Side, Agent and Code. Text Direct and Side-by-Side each showed one Model picker with 22 choices; Code showed 19; Agent's Model button was disabled; Direct's controls were hidden in that capture. No prompt, model selection, Send or login occurred. See [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md).
- **Exact next action:** obtain access through normal website behavior, review current conversation-sharing/public-research terms before any non-sensitive prompt, and then inspect each required visible control and response lifecycle. Stop if a challenge/login gate persists; never bypass it.

## Validation record

| Check | Result |
|---|---|
| `npm ci` | Pass; dependency audit reported zero vulnerabilities. |
| `npm run build` | Pass. |
| `npm run typecheck` | Pass. |
| `npm test` | **436 passed, 0 failed, 43 files, 2143 assertions.** |
| `npm run test:browser` | **99 passed, 0 failed, 0 skipped.** Real Chromium against intercepted local fixtures; no provider traffic. |
| Focused pre-fix reproduction | Six regressions failed as expected before fixes; all now pass. No failing test remains. Names are listed in TESTING.md. |
| `doctor --json` | Expected exit 1/setup-required, seven sites, five incomplete maps, all liveChatVerified false. |
| `npm pack` | Pass; 6.0 (patch 1) compiled archive produced. Package inventory excludes cookie/session/test-result/log artifacts. |
| Fresh consumer install | Pass with `--omit=dev --ignore-scripts --no-audit --no-fund` in a new mktemp directory, without reusing/deleting an existing consumer. |
| `scripts/package-smoke.mjs` against installed archive | Six public imports, seven providers/two methods, actual installed stdio MCP handshake/four tools/offline sites, and strict TypeScript declarations all pass. |
| `npm audit --omit=dev` | Zero vulnerabilities. |
| `git diff --check` | Pass. |

The sandbox browser command was `LD_LIBRARY_PATH=/tmp/al2023/lib MAXROUTER_TEST_CHROMIUM=/tmp/chromium npm run test:browser`. These executable/library overrides are test-environment paths, not installation defaults or a supported headless/remote production login mode. No failed acceptance gate is converted to a passing test, and no unavailable live test is counted as a test failure or success.

## Delivery boundary

At that checkpoint the package remained 6.0 (patch 1) and unpublished (now MaxRouter 0.1 (patch 16), still unpublished and unmerged/unpushed; see the superseded note above). A packed consumer can verify import paths, seven two-method providers, stdio MCP and declarations, but is not an installed Magpie acceptance test. Use INSTALL-MAGPIE.md for build-specific installation and targeted replacement instructions. No invented `magpie restart` command or broad process/profile deletion is required.


- **Read-only public multi-view result (2026-12-19, run 50464359923):** Arena home and the public Home/Code model menus opened without selecting. Eight surface paths were inspected. Direct, Text Direct, Side-by-Side, Agent and Code each returned HTTP 200; Agent's visible Model control was disabled. Image Direct, Video and Search each returned HTTP 429 and were not retried. The home menu displayed 22 selectable model labels and Code displayed 19 (UI labels only; no backend identity or entitlement was inferred). No prompt was entered, model selected or message sent; `liveChatVerified=false` remains. The first snapshot showed that Direct/Side-by-Side Model triggers are labelled by `aria-label="Model"`; the next read-only review now targets that observed attribute and inspects Mode/Modality menus too. See [PUBLIC-UI-REVIEW.md](PUBLIC-UI-REVIEW.md).


- **Arena Mode/Modality selector review (2026-12-19, run 50466698271):** the public Mode selector exposes Chat and Agent; Modality exposes Text, Code, Image, Video, Web Search and Auto. Direct/Text Direct expose a Model dropdown by accessible name; Side-by-Side presented one shared Model selector in the reviewed anonymous layout. Agent's Model button is disabled. Code's Model trigger is identified by visible button text, not an aria-label; the selector has been updated to accept both observed forms. No selection, prompt, Send or login occurred. UI labels are not verified backend model IDs and do not complete the site's runtime map. See [PUBLIC-UI-REVIEW.md](PUBLIC-UI-REVIEW.md) and the exact [Arena public catalogue snapshot](ARENA-PUBLIC-CATALOGUE.md).


- **Latest public catalogue (2026-12-19, run 50467212478):** five views (Direct, Text Direct, Side-by-Side, Agent, Code) returned HTTP 200. Mode showed Chat/Agent. Direct/Text Direct/Side-by-Side Modality menus showed Image, Web Search, Code, Text and Auto; Code also showed Video. Visible model labels: 22 on Direct/Text Direct/Side-by-Side and 19 in Code. Agent exposed no enabled individual Model selector in this run. The earlier run 50466698271 showed 32 labels on Direct/Side-by-Side, proving the displayed inventory varies by snapshot. Exact labels are in [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md). No prompt/model selection/Send/login occurred; this is not chat acceptance.


## 2026-12-19 — cross-host coding-agent integration update

This owner-directed follow-up adds host integration coverage without promoting any website to live-ready:

- DSH's native adapter now registers all seven allowlisted route names. Only Duck.ai and Gemma currently pass the repository's offline chat-map gate and can expose UI-discovered model IDs; G4F, AskAI, T3, Infinall and Arena remain registered but return an empty model list until their full site maps are reviewed.
- `examples/deepseek-harness-coding.cordis.yml` is applied as a profile patch overlay (canonical rows, no duplicate mounts) providing DSH's local filesystem read/write/edit/patch tools, glob/grep, session-scoped spill recovery for large search output, Windows PowerShell sandbox, background jobs/polling, TODOs and workflow-engine-isolated subagents. Child-model discovery/selection is limited by the DSH Host's explicitly authorized routes and `maxDepth: 2`.
- The actual DSH Session's initial working directory is selected in the Host. `sandbox-policy.workspaceRoot` and `fs-sandbox.cwd` are fallback/sandbox roots; the example does not invent a `defaultDirectory` Cordis option. `policy: ask` requires a real Host approval answerer/UI. The filesystem sandbox confines mutations, not all local reads; PowerShell sandboxing is not a VM/container.
- OpenCode 2.x now maps the V1 bare AI SDK package name to the V2 `aisdk:` package scheme, with synthetic setup tests. Actual installed OpenCode and DSH host tool acceptance remain open.
- Arena's read-only menu tooling now keeps Mode, Modality and Model picker results independent per surface. Public model labels remain UI labels, not backend IDs or proof of a usable chat map.

**Evidence boundary:** the opted-in guest DOM workflow performed one non-sensitive `OK` turn each on Duck.ai and Gemma in separate fresh anonymous contexts, with no login, no retry after any uncertain dispatch, and only sanitized structural evidence retained. Duck.ai did not return a confirmed final reply within its observation bound; Gemma returned the expected text. The first public-page/G4F review was cancelled before the G4F guest-message step; its artifact contains only public DOM evidence and no G4F prompt or Send. A separate Arena workflow directly inspects the five previously HTTP-200 routes (Direct, Text Direct, Side-by-Side, Agent and Code) without typing, selecting a model or sending. T3 is skipped because of its prior 429. None of these workflows is a seven-site or installed-host acceptance test. All `liveChatVerified` flags remain false until the complete per-site and per-host acceptance matrices pass.

## 2026-12-19 round — hardening and probe audit

Branch `muse/seven-site-agent-completion`, version bumped to **0.2** for delivery (owner-authorized 2026-12-19). **No site is promoted to full live acceptance**; all seven `liveChatVerified` flags remain false and G4F, AskAI, T3, Infinall and Arena still fail closed.

**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.

### Mechanism changes (fixture evidence only)

- **Tool-calling robustness:** malformed site tool requests are classified, with at most two bounded repair rounds and precise failure codes (for example `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_NOT_ALLOWED`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_SCHEMA_INVALID`). Argument bound 128 KB; schema bound 96 KB; tool results nonce-framed as untrusted data. The loop is also exercised via the local MCP tools. Sequential only; not native website function calling.
- **Turn pairing:** a turn-pair mechanism is fixture-proven. It does not complete any live map: G4F still fails closed, and Duck.ai multi-turn still ends in a precise failure rather than a guessed success.
- **Mapping inventory:** `SITE_SURFACES` declares each site's surfaces and `doctor` emits a per-site `mappingReport`. Offline diagnostics; no selector becomes live-verified by being inventoried.
- **Stall resilience:** preflight checks, checkpoints, pause/resume and explicit-only provider switching (unrequested switches refused, e.g. `BROWSER_SWITCH_NOT_EXPLICIT`). No automatic retry, failover or silent model substitution was added. CAPTCHA boundary restated: never solved or bypassed — the plugin pauses with `BROWSER_CAPTCHA_REQUIRED` and the human solves the challenge in the already-open window before anything resumes.
- **DSH correction:** setup wording and mechanics corrected from merging a composition to **apply profile patch overlay** — canonical rows applied to the active DSH profile without duplicate mounts. Adapter identity, route gating and stall codes are test-covered, and a fixture tool loop performs real filesystem read/edit and command execution through DSH's own tools. Installed-DSH acceptance remains open; no installed DSH process has exercised this yet.

### Probe results (2026-12-19)

- **Duck.ai:** picker 10 radios, 6 enabled; Send label drifts to Ask after typing; one turn stalled 90 seconds with assistant count 0; assistant heading behaviour across turns unsettled. No completion/continuation claimed; stalled turn not retried.
- **G4F:** structure changed (`section.chat-body`, `div.message > div.assistant`/`div.user`, provider `div`), but 0 enabled models and one dispatch produced two assistant error messages (fallback). Still fail-closed, no reviewed map. Deviation recorded honestly: the probe made 2 dispatches in total; neither yielded a usable reply and no further dispatch was attempted.
- **AskAI.free:** no guest chat; no map; fails closed.
- **T3 Chat:** stopped at an HTTP 429 checkpoint; not retried; no reply evidence.
- **Gemma AI:** map re-confirmed, 23 picker items with 13 Upgrade-tagged (excluded). Prior narrow guest evidence unchanged; host/login gates open.
- **Infinall:** email field and Google GSI element present in DOM but not visibly rendered; no Google route claimed; no chat map.
- **Arena:** stopped at Cloudflare HTTP 403; not bypassed or retried. Mode evidence remains Chat/Agent with modalities Text/Code/Auto/Image/Web Search/Video only — Battle and Max are not in the evidence, and `MaxRouter` is a model label, not a mode. No chat map, no completed reply.

### Rename, host proof and wiring audit (wave 2)

- **Rename:** local package/display/binaries/routes/tools/marker are MaxRouter with legacy aliases preserved. An npm registry lookup for `maxrouter` returned HTTP 404 on 2026-12-19: unclaimed at check time, **not published**, not reserved. The GitHub repository is renamed to `ali-shortcuts/maxrouter`; at that checkpoint the latest release was 0.2 and 0.3 was not yet released (historical; current version is 0.8, latest release 0.8, released 2026-12-28).
- **OpenCode 2.6.4:** a real install (temporary home) ran the full host tool loop against a scripted site-model double — seven providers, read/edit/write executed by OpenCode, sequential calls, error results, malformed/parallel refusals, 60 KB write, Persian/Unicode, two-agent scopes, stall continuation across host restart. Host-contract evidence only; no live website model has read/edited a file through installed OpenCode, and installed-DSH/Magpie acceptance remains open. DSH examples are profile patch overlays (`cordis.patch.yml`), not standalone compositions or duplicate mounts.
- **Wired:** runtime tool-call classify/repair; opt-in turn-pair selector mode (no production map enables it — G4F unchanged, fail-closed); runtime stall/checkpoint/preflight with durable hash-only checkpoints; doctor `mappingReport`.
- **Wired (fixture/synthetic evidence, not live acceptance):** scoped model identity v2 `ui2-…` in discovery with router-label flagging and unique-match-only legacy `ui-…` migration (ambiguous/malformed IDs fail closed; identity proves the UI row, not the backend model); L0–L5 tiered model tests via harness/MCP `maxrouter_model_test` (dispatch-free to L1 by default, L2+ explicit opt-in, claims expire/in-memory, L5 blocked without a host coding-loop probe); compaction rollover only on explicit host summary (never invented; validation before any stale retire/eviction, original-history aliasing — `test/browser/compaction-safety.test.mjs`); tool-result chunk-ack delivery with exact acks (parts are real website turns; missing-parts resend ≤2 rounds, uncertain ack never resent/served final, checkpoint internal-phase makes a landed ack/repair after restart fail closed); agent guards **fail-closed** — exception/malformed decision/unprovable schema keyword refuses with `BROWSER_AGENT_GUARD_INVALID_INPUT`/`BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`, never a silent pass to the host (heuristic, tools-enabled turns only, in-memory state); stall/checkpoint/preflight in the runtime. Advertised `tool_call` follows only a validated unexpired L4+ claim; forged/expired/inconsistent tested flags read untested with `tool_call: false`. Host reachability limit (R6/R7 below): chunk-ack is automatic on every tool-continuation path reaching the runtime, but a spill descriptor or compaction summary fields reach the runtime only via provider-primary-body injection (standard Magpie/OpenCode generates none; OpenCode auxiliary compaction fails closed) or message-level `spill` on a direct harness tool message — harness top-level, MCP and DSH surfaces expose no such fields.
- **Config trust + acceptance scripts:** current and legacy `browser.json` refused at read time (`BROWSER_CONFIG_UNTRUSTED`) if symlinked, foreign-owned or world-writable (group-writable warns; Windows ACLs unverified); foreign/world-writable `executablePath` targets refused. `scripts/opencode-acceptance.mjs` (`npm run acceptance:opencode`) proves the installed-OpenCode host contract against a scripted double only; `scripts/dsh-acceptance.mjs` is offline overlay/route-gate checking whose SKIPs never become installed-DSH acceptance.
- **Remaining:** reaudit **R6/R7 host wiring remains open** (R1–R5/R8 fixture-evidenced; the R6 chunk-ack and R7 compaction-safety runtime mechanisms are now fixture-evidenced too, but no standard Magpie/OpenCode, harness, MCP or DSH surface can supply a spill descriptor or compaction summary fields — exact surfaces in the wired bullet above — so R6/R7 are not claimed fixed), five incomplete maps, live/account/cookie/installed-host gates.
- **Readiness unchanged:** Duck.ai/Gemma maps complete offline, five sites fail closed, all seven `liveChatVerified` flags false.
