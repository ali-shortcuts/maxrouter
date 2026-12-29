# MaxRouter — completion plan and TODO (eight registered sites)

> Current framing (2026-12-27): eight sites are registered — Duck.ai/Gemma AI reviewed guest maps; Arena candidate structural driver (conditional dispatch, `chatMapped=false`); DeepSeek Chat registered eighth site, login-gated structural driver (four modes signed-in, zero signed-out, plugin live proof UNVERIFIED); four zero-model fail-closed sites (G4F, AskAI.free, T3 Chat, Infinall). Five sites lack a complete reviewed selector map when Arena is counted with those four; do not conflate that selector-map count with the four zero-model sites. All eight `liveChatVerified` flags remain false. Dated seven-site checkpoints below are historical. See READINESS.md.

Planning baseline: 2026-12-09. This is an execution checklist, not a claim of finished integrations. Read [READINESS.md](READINESS.md) for the evidence ledger and [BROWSER-MAPPING.md](BROWSER-MAPPING.md) for mapping rules. PR 23 merged the experimental implementation in `2a63f6d`; it did not complete live acceptance.

## Definition of done

A checked implementation task is not a checked live-site task. An unchecked item remains incomplete even if CI passes. Complete the site rows and host gates below before describing the product as eight-site ready. Record a privacy-safe evidence reference for every acceptance result: commit, date, browser/host versions, connection mode, observed outcome, conversation/tab reuse and dispatch count. Do not store account identifiers, cookies, raw conversations or network payloads in this repository.

Status vocabulary: **implemented** (code covered by local tests), **observed** (narrow live evidence), **pending** (no qualifying evidence), **blocked** (specific prerequisite missing), **not offered** (observed absence, not a passed login test). Never convert blocked or not offered into passed.

## Phase 1 — protect the baseline

- [x] Restrict providers to Duck.ai, G4F, AskAI, T3, Gemma, Infinall and Arena.
- [x] Use browser UI only; remove upstream API adapters and private HTTP replay.
- [x] Implement browser/guest and explicit own-site cookie import into isolated profiles.
- [x] Implement dynamic UI catalogue discovery, confirmed selection and exact same-conversation continuation.
- [x] Implement scoped identities, uncertain-dispatch guards, cancellation, bounded queues and safe local configuration.
- [x] Implement Magpie/OpenCode adapters, typed JavaScript harness and local stdio MCP tools.
- [x] Validate the merged implementation with 413 unit tests, 81 intercepted Chromium tests, installed-package smoke and cross-platform CI.
- [x] Preserve experimental readiness and all earlier unknown dispatch outcomes in documentation.

These checks describe implemented mechanisms, not successful operation on every real website.

## Phase 2 — complete the seven website drivers

**Owner-directed execution priority:** Gemma, Duck.ai, AskAI, T3 Chat, G4F, Infinall, Arena. The S-identifiers below remain stable for cross-references; they are not execution priority. Start with the existing Gemma production map/regressions, not a selector rewrite.

Work only with reviewed visible UI. For each site: obtain an accessible allowed session, inspect the final-answer/completion/error DOM, add focused intercepted fixtures, implement the minimum verified driver, then run the acceptance matrix in Phase 3. Do not promote speculative selectors to defaults.

### S1 — Duck.ai

- [x] Observe six enabled menu choices, preserve the checked model without sending, and review the empty idle New Chat state.
- [x] Add the assistant selector from one completed guest DOM and the role-based error selector from observed alerts; retain no guessed `done` marker. The offline `requireChatMapping` check now passes, with completion defined as Stop detachment plus stable text.
- [x] Fixture-test the production controls/radio picker and structural map contract. The one-turn `active` heading semantics across older answers remain explicitly unverified.
- [ ] Verify multi-turn assistant answer counting, one complete BrowserRuntime reply, and exact same-tab follow-up/cache in a separately authorized, non-replayed scenario.
- [x] Record Duck.ai Google as not offered from the reviewed UI; never fabricate a Google path or fallback.
- [ ] Complete the remaining applicable Phase 3 gates, including own-site cookie and installed-host acceptance where relevant.

**Boundary:** earlier OK/READY outcomes are uncertain; the cancelled PING run `48366464268` has unknown dispatch. Never resend those scenarios, change models/accounts to replay them, or infer success from later idle preparation. No Google login is invented for this site, and `liveChatVerified` remains false.

### S2 — G4F

- [x] Review the native-select controls/catalogue and remove the disproved assistant selector; retain a partial fail-closed map (`mappingReady:false`).
- [x] Observe one completed guest reply (2026-12-10 probe: 1 send, exact "OK", busy lifecycle proven). This proves the website answers guests; it does not supply a safe production assistant selector.
- [ ] Obtain reviewed DOM evidence distinguishing user/assistant turns across multiple turns (turn children/attributes, sibling structure) so an assistant selector can satisfy the runtime counting contract; first-visit language/consent/panel handling stays a human choice in the isolated browser, never plugin automation.
- [ ] If the supported UI has moved, review its actual frame/control layout and add a dedicated fixture before changing the driver.
- [ ] Verify complete response, same-tab follow-up and the Phase 3 gates.

**Boundary:** no forced clicks, overlay removal, unsupported-frame guessing or hidden protocol fallback. If the page remains obstructed, retain blocked status.

### S3 — AskAI

- [x] Observe the public form, later chat controls and trial/email offers.
- [x] ~~Retain only the three observed AskAI controls as partial defaults~~ — superseded 2026-12-10: the live guest re-check found all three IDs absent (count 0 on / and /ai-chat), so they were removed; AskAI now has no selector defaults. Keep final-answer/lifecycle/model selectors absent and trial/login untouched.
- [ ] Establish a permitted usable chat session; do not activate a trial or create an account automatically.
- [ ] Review editable composer, model picker, New Chat, final answer, completion and error controls.
- [ ] Add the verified map, fixtures and all applicable Phase 3 evidence.

**Boundary:** observed IDs and a landing-page form submission are not a functioning chat map.

### S4 — T3 Chat

- [x] Record the reviewed partial map from the 2026-12-10 guest probes (composer/send/newChat/busy/error); assistant/completion and the complete model-picker mapping remain missing, so `requireChatMapping` still fails.
- [ ] Observe one normally completed reply (the 2026-12-10 sends never rendered one: the chat request waits on an hCaptcha token that timed out in the headless VM) and record reviewed assistant/completion selectors. Do not run another VM load/send without fresh owner authorization.
- [ ] Complete the model-picker mapping (trigger observed; option elements unmapped) and all applicable Phase 3 gates.

**Boundary:** no automatic retry loop, session rotation, hCaptcha/challenge solving or quota bypass. The earlier 429 and the hCaptcha timeout are not evidence of usable chat; a guest page load is not a completed reply.

### S5 — Gemma

- [x] Review default final-answer/reasoning separation and the custom model picker.
- [x] Add a production-selector Chromium regression with ten enabled fixture models, delayed Send, reasoning exclusion, two same-tab turns and exact cache with no third Send. This is synthetic, not another live acceptance result.
- [x] Observe two exact guest runtime replies in the same tab/conversation, two sends and a cached repeat without a third send (`48361249310`).
- [x] Verify an alternate actually enabled UI model in a separate authorized guest scenario: run 48462454104 / job 148865963401, exact ORCHID twice, same tab/ID, two attempts and cache without a third. This does not independently verify backend identities.
- [ ] Verify Google where offered and own-site cookie import independently.
- [ ] Complete installed-host acceptance and remaining Phase 3 gates.

**Boundary:** the existing narrow guest result does not establish authenticated or all-model readiness. Earlier uncertain scenarios remain unreplayed.

### S6 — Infinall

- [x] Observe an email sign-in gate; Google was not observed in that UI.
- [ ] Obtain an allowed authenticated browser session without collecting credentials in chat or source files.
- [ ] Review authenticated model/chat controls and implement a fixture-tested map.
- [ ] Complete all applicable Phase 3 gates; label Google not offered unless later actually observed.

**Boundary:** do not substitute an API endpoint or automate account creation/email login.

### S7 — Arena

- [x] Observe a public composer and a Send attempt opening the Google/email login dialog.
- [x] Define a read-only, anonymous review matrix for the public Direct, text Direct, Side-by-Side, Agent, Code, Image, Video and Search surfaces. The CI review only navigates to fixed same-origin public paths, records safe control metadata, may open the already-reviewed model-picker trigger and closes it with Escape; it never fills a prompt, selects a model, signs in or clicks Send.
- [x] Run that public-only review and record each surface's access/challenge result. The first snapshot found five HTTP-200 views (Direct, Text Direct, Side-by-Side, Agent, Code) and three HTTP-429 views (Image Direct, Video, Search); the latter are not retried. This is structural evidence only, not authenticated chat or model acceptance.
- [x] Run the separate Arena-only follow-up against the five previously HTTP-200 views. It confirmed Chat/Agent and view-specific Modality menus: Direct/Text Direct/Side-by-Side have five options; Code additionally exposes Video; Agent has no Modality picker. Model-label counts were 22 on Direct/Text Direct/Side-by-Side and 19 on Code. Agent had no enabled individual Model trigger in the latest run.
- [x] Record the latest Arena UI label snapshot and preserve the earlier 32-option Direct/Side-by-Side result as historical only; see [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md). No merged "complete inventory" is claimed.
- [ ] Obtain a permitted authenticated session, with manual website Google login if offered.
- [ ] Review a single-response text-chat mode, model choices, final answer and completion/error controls.
- [ ] Add the verified map and fixtures; complete the Phase 3 gates.

**Boundary:** review conversation-sharing terms before any non-sensitive live scenario. No confidential prompts, compare-mode guessing or automated login.

## Phase 3 — per-site acceptance matrix

Apply every row to all seven sites. Record guest as not offered where unavailable; Google as not offered only with direct UI evidence. Cookie import remains a separate required test, not proof inferred from browser login. If a required access mode cannot be exercised, report the restricted supported scope rather than claiming full acceptance.

- [ ] **A1 Access:** browser opens the fixed origin in an isolated profile; manual login or allowed guest session succeeds. No unrelated profile is touched.
- [ ] **A2 Cookies:** a fresh profile imports only the selected site's own cookies, reaches the actual usable website session and discovers models. No secrets appear in logs/artifacts.
- [ ] **A3 Catalogue:** enabled session-specific models appear in the host; disabled/Upgrade entries are excluded; refresh preserves the current selection and does not send.
- [ ] **A4 Selection:** choose one actual enabled model and confirm its checked state; separately verify another enabled model when available. Do not equate labels with independently verified backend identities.
- [ ] **A5 Response:** one authorized non-sensitive request yields a complete final answer through BrowserRuntime, excluding reasoning/errors; record the actual dispatch count.
- [ ] **A6 Continuation:** send only the new turn in the exact same account/model/tab/conversation; the reply demonstrates context. A repeat of a completed request returns cache with no additional Send.
- [ ] **A7 Lifecycle:** cancellation/close/model refresh behave as documented in the installed host. Never retry a real uncertain turn to test cancellation; use fixtures for destructive timeout cases.
- [ ] **A8 Evidence:** add sanitized references to READINESS and the evidence ledger; only then revise readiness claims.

## Phase 4 — installed hosts and agents

Run after at least one site is accepted through the real runtime. Repeat model-list, new-chat and exact-continuation checks for every site claimed supported by each host.

- [ ] **H1 Magpie:** install the packed build; verify both connection choices, discovered model list, full reply, exact follow-up, cache, refresh and cancellation in the actual client.
- [ ] **H2 OpenCode 1.x:** verify the installed server/plugin entry point and actual client version, not just hook unit tests.
- [ ] **H3 OpenCode 2.x:** verify root setup, streamed Request cancellation, account switching and conversation identity in the actual client. Partially advanced 2026-12-19: a real OpenCode 2.6.4 install (temporary home) proved plugin load via `./server`, seven providers, the full read/edit/write tool loop, two-agent scopes and stall continuation across host restart against a scripted site-model double (see the round section below). Still open: the same through a real Duck.ai/Gemma website model, plus account switching/cancellation in a user's installed client.
- [x] **H4a Claude Code offline health:** installed Linux client 2.1.337 recognizes the packed/installed stdio MCP server as Connected in a disposable, credential-free configuration. Reproducible with `scripts/claude-code-smoke.mjs`; not a live tool/session test.
- [ ] **H4b Claude Code live tools:** load the stdio MCP configuration in the actual client; exercise sites/models/chat/close tools. Do not claim primary-model replacement or Anthropic API compatibility.
- [ ] **H5 Agent harness:** exercise the installed typed harness with a real accepted profile; verify two logical agents cannot reuse one another's conversation. Agent labels are not an authentication boundary.
- [x] **H6a DeepSeek Harness adapter contract:** implemented an experimental native DSH `LlmAdapter` and registered all seven allowlisted routes: Duck.ai, G4F, AskAI, T3, Gemma, Infinall and Arena. Exact model IDs are read from the site UI; only Duck.ai and Gemma currently pass the offline mapping gate and can return selectable models. The adapter compiles against the pinned official DSH `0.3.0-rc.4` types in isolated CI; this is not installed-client acceptance.
- [x] **H6c DeepSeek Harness coding profile patch overlay:** added the Windows `cordis.yml` example, applied as a profile patch overlay (canonical rows, no duplicate mounts) rather than merged as a composition, for workspace-write sandboxing, read-before-mutation file tools, glob/grep with recoverable spill, PowerShell, background job polling, TODOs and a workflow-isolated subagent group with authorized child-model discovery/selection and `maxDepth: 2`. Static package/config tests are present. The DSH Session's initial working directory is Host-owned; sandbox and filesystem paths in the example are matching fallback roots, not a Cordis `defaultDirectory` override.
- [ ] **H6b DeepSeek Harness live acceptance:** load the adapter and apply the coding profile patch overlay in the actual installed DSH process; verify provider discovery, one exact model, a completed response, one sequential host-tool call, DSH-approved file read/edit and command execution, correlated tool result, same-session continuation, job polling and child-model selection. Confirm a Host approval answerer is active for `policy: ask`. Keep retries disabled and do not replay an uncertain website turn.

Protocol, installed-package and synthetic host tests already pass; none checks these real-client boxes by itself.

## Phase 5 — regression, delivery and truthful closure

For each implementation change:

1. Add a failing focused fixture/unit regression; fix the reviewed behavior without weakening browser-only or access safeguards.
2. Run typecheck/build and the complete unit suite.
3. Run all intercepted Chromium fixtures with no live provider traffic.
4. Pack/install in a separate consumer; check exports, declarations, MCP stdio and strict TypeScript usage.
5. Run the production dependency audit and diff/secret/artifact review.
6. Update this checklist, READINESS and TESTING with actual results. Keep historical uncertain dispatches intact.
7. Commit and push only on the owner's explicit instruction, on the active branch (currently `muse/seven-site-agent-completion`, local and unmerged/unpushed at the time of writing); wait for all final-head CI and security checks, then merge with an explicit PR number and verify origin/main contains the head.
8. Do not publish npm without a separate explicit release request.

- [x] Previous implementation merge: PR 23, `2a63f6d`.
- [x] Plan/documentation follow-up: local regression and final-head CI passed; committed, pushed and merged in PR 24 (`cfb4b2f`).
- [ ] Full seven-site closure: all applicable S/A/H gates satisfied with evidence. **Not complete.**

## Local execution checkpoint

The plan/documentation follow-up passed typecheck/build, 413 unit tests (39 files, 1919 assertions), 81 intercepted Chromium tests, fresh installed-tarball imports/MCP stdio/strict TypeScript checks and a production audit with zero known vulnerabilities. No live website or installed-client acceptance was performed. GitHub CI and merge are recorded separately in the delivery report; the full seven-site closure box remains unchecked.

## Continued implementation audit

- [x] Fix saved-configuration/caller-override picker replacement in both directions; verify all seven site IDs and reject shadowed invalid fields. Five new focused tests failed before the fix and now pass.
- [x] Test the merged configuration through actual Chromium runtime discovery, two same-tab turns and cache for both native/custom replacement directions.
- [x] Confirm native selection and reject post-input native model drift before Send. Three new Chromium tests failed before the fix and now pass, including continuation with no second dispatch.
- [x] Revalidate typecheck/build, 420 unit tests (41 files, 2014 assertions, including optional-client smoke failure/cleanup guards) and all 85 intercepted Chromium tests.
- [ ] Remaining S/A/H live gates above: unchanged; this audit does not supply missing website/account/client access.

## Reported connection-window follow-up

- [x] Reproduce repeated pending Connect calls creating duplicate profiles and replace them with same-mode reuse in one runtime instance.
- [x] Refuse changing methods during a pending connection; allow an explicit fresh attempt only after settlement. Keep account/profile isolation and all no-replay rules.
- [x] Distinguish the local helper, isolated website window, website Google login and personal Chrome setup. Label unmapped methods setup-only before launch; disable their impossible confirmation while preserving server-side refusal.
- [x] Add protected local cancellation and test that it closes only the pending website setup, not the helper/personal browser.
- [x] Validate typecheck/build, 426 unit tests (42 files, 2068 assertions) and 87 intercepted Chromium tests. Missing live maps remain open; these UI/lifecycle fixes do not establish site acceptance.

## Recovery and pending-browser closure follow-up

- [x] Reproduce and fix dead-end confirmation/error responses; preserve same-helper Back/Cancel controls without auto-validation or another browser setup.
- [x] Reproduce and fix pending browser/cookie authorization remaining alive after its website context is closed. Cancel and clean up, release the pending slot, and remove the scoped close listener on settlement.
- [x] Verify both paths with actual Chromium helper/context fixtures, leaving the helper/personal browser untouched and never opening a replacement automatically.
- [x] Revalidate 430 unit tests (42 files, 2098 assertions), typecheck/build and 89 intercepted Chromium tests. Live S/A/H requirements remain unchanged.

## Execution stops and dependencies

Current environment can edit/test/package the implementation and use GitHub CI. Direct outbound access is restricted to the configured code/package hosts; there is no account-authorized graphical website session, installed Magpie session or authenticated Claude Code session here. An isolated installed Claude Code offline health check is now available and passed, as recorded in H4a; it cannot perform the blocked live gates. Existing CI public-review jobs provide narrow research only, not a substitute for account access. Repeating them without a new hypothesis does not complete a missing map.

Continue automatically through safe local changes and regression/delivery gates. Stop a blocked live gate, preserve its exact reason and proceed to other independent tasks. Do not ask the owner to repeat previous downloads, diagnostics or reports. A new authorized graphical session/client environment (and the identity of the separately named DeepSeek harness) is a prerequisite, not a debugging task to silently mark complete. If no independent task remains, report partial completion rather than manufacturing evidence or an empty implementation commit.

## Owner-plan implementation checkpoint

The locally executable mapping work now includes Gemma's production-map regression; Duck.ai's reviewed assistant/error selectors and complete radio picker (offline mapping passes, live runtime acceptance pending); AskAI's stale public controls removed after the 2026-12-10 re-check (no defaults remain); and regressions that distinguish mapping completeness from live acceptance. G4F remains partial with its disproved assistant selector removed; G4F, AskAI, T3, Infinall and Arena are the five mapping-incomplete sites. T3 retains only its reviewed partial defaults (composer/send/newChat/busy/error; assistant and picker still missing); Infinall/Arena stay without guessed defaults. No generic runtime or browser UI bypass was added.

An independent Gemma second-enabled-model guest review is available with an explicit CI push opt-in, graphical browser and a new non-sensitive ORCHID scenario. It refuses reruns (`GITHUB_RUN_ATTEMPT` must be 1), uses only an alternate actually enabled UI choice, checkpoints possible dispatch before clicking, stops on failure/challenge, never falls back, follows up only on a confirmed exact reply, and reads completed cache without a third attempt. It is not a replay of OK/READY/DONE/PING or an authenticated-host test. Its live result must be recorded separately; implementing or fixture-testing the runner does not check the live gate.

Local validation: 436 unit tests / 43 files / 2142 assertions and 94 intercepted Chromium tests pass. The full seven-site closure box remains unchecked.

Independent live execution result: run **48462454104**, job **148865963401** passed the narrow alternate-enabled-UI-model guest gate: ten options, different initial/tested UI identities, two exact replies, same tab/ID and cache with two total attempts. No uncertainty/fallback/retry. Google/cookie/host gates and the other six site blockers remain open; liveChatVerified remains false. The live runner must not be rerun to repeat this completed scenario.

## Final owner-criteria follow-up TODOs

- [x] Audit all seven sites separately; publish root cause, changed files, selector/evidence limits, external blocker, feasible/unavailable tests and exact next permitted action in [SEVEN-SITE-COMPLETION-AUDIT.md](SEVEN-SITE-COMPLETION-AUDIT.md).
- [x] Reproduce missing-picker synthetic catalogue, custom post-input model drift and unprovable attribute selection before fixing them; six regressions failed as expected before the corrections.
- [x] Remove the synthetic current-model fallback; require observable custom selection before Send without forcing a change, selecting another model or retrying a turn.
- [x] Pass 436 unit tests / 43 files / 2143 assertions, build/typecheck and 99 intercepted Chromium tests. Keep all production selectors unchanged.
- [x] Document exact tarball install, targeted removal/replacement and normal host restart without inventing a restart subcommand or certifying an unavailable host CLI.
- [ ] Required live/account/cookie/host gates remain open as recorded per site. Current environment lacks authorized graphical sessions and installed Magpie/OpenCode; repeated research without a new permitted hypothesis is not completion. No request is made for the owner to repeat diagnostics or export private data.

## Response acceptance follow-up TODOs

- [x] Reproduce five stale-success races during the last prior-history check: changed final text, a second answer, resumed generation, a new error and withdrawn explicit completion.
- [x] Recheck mapped errors/terminal state after history validation and take a count/text snapshot before acceptance. Require newly changed text to settle; never dispatch again to obtain completion.
- [x] Verify same-tab/ID follow-up and exact final cache in successful fixtures; reject extra answers/errors/withdrawn completion and block uncertain replay in failure fixtures.
- [x] Pass 438 unit tests / 43 files / 2185 assertions, build/typecheck and 106 intercepted Chromium tests. No selector changes or new live evidence.
- [ ] Five incomplete selector maps at that checkpoint (today: four zero-model fail-closed sites plus Arena's candidate structural driver) and required live/account/cookie/installed-host gates remain open. Existing restricted-environment and no-replay stops above still apply; no site is newly declared ready by this correction.

## Browser navigation and external-access follow-up TODOs

- [x] Reproduce six false-ready paths using chat-shaped HTTP 403/429 error documents at authorization, model catalogue and new-conversation navigation.
- [x] Share exact-root browser navigation/status guards; preserve sanitized access/rate-limit/network/timeout codes instead of a generic Google/sign-in failure. Never retry or inspect backend responses.
- [x] Keep a failed catalogue page blocked on inspection without issuing another request or returning fake models; retain only a bounded in-memory error code.
- [x] Test cookie navigation failure with no false connection or second mutation; explain cancellation and wait for restored normal access before any explicit new setup.
- [x] Validate build/typecheck, 450 unit tests / 44 files / 2274 assertions and 114 intercepted Chromium tests. Production selectors and site readiness remain unchanged.
- [ ] Missing maps, authorized account/cookie tests and actual installed-host acceptance remain blocked as documented above. No challenge/quota/access failure was retried in a live browser for this change.

## Owner revision: second host option is manual Google

- [x] Replace the second host cookie entry with manual Google sign-in on the website; no automatic button click, password/token capture, cookie endpoint or guest/cookie fallback.
- [x] Keep explicit reviewed-unavailable behavior for Duck.ai/Infinall and conditional wording elsewhere; never invent website Google support.
- [x] Cover host routing/labels, isolated website navigation, pending flow/cancel behavior, blocked missing-map confirmation and no cookie upload in unit/Chromium/installed-package smoke.
- [x] Build/typecheck; 455 unit tests /44 files /2309 assertions and 115 intercepted Chromium tests pass.
- [ ] Actual permitted Google login and installed-host acceptance remain unverified. Earlier cookie-as-second-host-method descriptions refer to the previous requirement; the explicit CLI compatibility path remains separate.

## Manual Google local CLI/agent follow-up

- [x] Add the explicit local --google connection flag and reject mixed/unknown modes before browser creation; keep CLI cookie compatibility separate from host option two.
- [x] Save a site/profile reference only after confirmation; preserve Google-unavailable/access/cancellation codes without raw error leakage or cookie fallback.
- [x] Handle cleanup without replacing the primary failure or deleting a saved profile. A failed registry write is not retried and cleans only the new confirmed profile.
- [x] Verify twelve command tests, two actual BrowserRuntime/CLI intercepted flows with zero chat sends, 467 unit tests /45 files /2372 assertions and 117 Chromium tests.
- [ ] Real manual Google identity, desktop host acceptance and incomplete website maps remain unverified; CLI fixture success does not complete them.

## Registry commit-boundary follow-up

- [x] Distinguish committed rename with pending cleanup from failed save; retain referenced profiles and expose a bounded CLI status.
- [x] Preserve the original pre-commit error and old registry even if cleanup also fails; do not retry writes or bypass uncertain locks.
- [x] Cover real-file injected cleanup/rename failures, concurrent writes and actual CLI save handling; 475 unit tests /46 files /2406 assertions and 117 intercepted Chromium tests pass.
- [ ] Live Google, installed desktop host acceptance and missing website maps remain unchanged/unverified.

## Latest owner revision: masked cookie prompt with helper fallback

- [x] Replace host option two's manual-Google route with own-site cookie entry; use the host's masked prompt where supported and a nonce-protected empty local-helper field only when no prompt input is supplied. No file picker, Google action or website browser before valid import.
- [x] Validate the complete selected-site data before lazy browser launch, apply once before navigation, keep pending/cancel/cleanup safe and refuse retry/fallback after launch/mutation failure.
- [x] Keep missing-map cookie entry enabled only as step 1 for authenticated-page observation. The inline path reports `BROWSER_MAPPING_REQUIRED`; helper confirmation returns 409 with bounded observation. Neither connects or sends chat. Browser-mode confirmation and legacy CLI cookie-file import remain blocked while the map is missing.
- [x] Verify 483 unit tests /46 files /2483 assertions and 118 intercepted Chromium tests, including the missing-map host method and mapped form import/confirmation fixtures. The current full suite has since been revalidated at 557 tests /50 files /3062 assertions.
- [ ] Real own-site cookie acceptance, incomplete production chat maps and installed desktop-host acceptance remain open. Earlier manual-Google host-option tasks are superseded, not proof of this cookie mode's live readiness.

## Model-registry prototype-key hardening

- [x] Reject inherited property names as refresh sources; only own configured lane IDs can be refreshed.
- [x] Preserve a lane named `__proto__` as an enumerable snapshot data key without altering the snapshot object's prototype.
- [x] Add a regression for inherited `toString` lookup and a null-prototype source registry; full suite passes **557 tests /50 files /3062 assertions**, typecheck and build pass.
- [ ] Live website/account/installed-host gates above remain unchanged; this local registry fix does not affect site readiness.

## 2026-12-19 round — hardening, probes, and what remains open

Work on branch `muse/seven-site-agent-completion`, version bumped to **0.2** for delivery (owner-authorized 2026-12-19). No site is promoted: all seven `liveChatVerified` flags remain false and the five incomplete maps (G4F, AskAI, T3, Infinall, Arena) still fail closed.

**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.
(Known lane count: 466 → 531 passing tests, 3 skipped, at the lane-2B checkpoint.)

- [x] Tool-calling robustness: classify malformed site tool requests, at most two bounded repair rounds, precise failure codes (e.g. `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_SCHEMA_INVALID`); 128 KB argument and 96 KB schema bounds; nonce-framed untrusted tool results; the loop also runs through the local MCP tools. Sequential calls only; not native website function calling.
- [x] Turn-pair mechanism implemented and fixture-proven. G4F still fails closed; Duck.ai multi-turn still fails precisely instead of guessing.
- [x] Mapping inventory: `SITE_SURFACES` declared per site and a per-site `mappingReport` emitted by `doctor`. Offline diagnostics only.
- [x] Arena mode claims limited to evidence: Mode Chat/Agent; modalities Text/Code/Auto/Image/Web Search/Video. Battle and Max are not in the evidence; `MaxRouter` is a model label, not a mode.
- [x] Stall resilience modules and hooks: preflight checks, checkpoints, pause/resume, explicit-only provider switching. CAPTCHA boundary restated: never solved or bypassed; the human solves it in the open browser window while the plugin pauses (`BROWSER_CAPTCHA_REQUIRED`).
- [x] DSH composition corrected to **apply profile patch overlay** (canonical rows, no duplicate mounts); adapter identity/gating/stall codes covered; fixture tool loop performs real filesystem read/edit and command execution through DSH tools. Installed-DSH acceptance (H6b) remains open.
- [x] 2026-12-19 probes recorded honestly: Duck.ai picker 10 radios / 6 enabled, Send label drifts to Ask after typing, one turn stalled 90 s with assistant count 0, heading behaviour unsettled; G4F structure changed (`section.chat-body`, `div.message > div.assistant`/`div.user`, provider `div`) but 0 enabled models and one dispatch → two assistant error messages (fallback), so still fail-closed — deviation noted: the probe made 2 dispatches, neither usable, no further attempt; AskAI no guest chat; T3 stopped at HTTP 429 checkpoint, not retried; Gemma map re-confirmed (23 picker items, 13 Upgrade-tagged); Infinall email field and Google GSI element in DOM but not visibly rendered, so no Google route claimed; Arena stopped at Cloudflare HTTP 403, not bypassed.
- [x] MaxRouter rename in code/docs with legacy aliases and dual-read config/profile migration. npm registry lookup for `maxrouter` returned HTTP 404 on 2026-12-19 (unclaimed at check time); **not published**, name not reserved.
- [x] Rename the GitHub repository `ali-shortcuts/opencode-multiverse-auth` → `ali-shortcuts/maxrouter`. Publish to npm only on a separate explicit release request (npm is off unless explicitly enabled; at that checkpoint latest release was 0.2 with 0.3 unreleased — historical; current version is 0.8, latest release 0.8, released 2026-12-28).
- [x] OpenCode 2.6.4 real-host fixture proof: real install (temporary home), scripted site-model double, seven providers, full read/edit/write tool loop executed by OpenCode, sequential calls, error results, malformed/parallel refusals, 60 KB write, Persian/Unicode, two-agent scope separation, stall continuation across host restart. Host contract only — H3's live-website part remains open.
- [x] Wired: tool-call classify/repair in the shared runtime; turn-pair as opt-in selector mode (no production map enables it); stall/checkpoint/preflight in the runtime with durable hash-only checkpoints; `SITE_SURFACES`/`mappingReport` in doctor; DSH examples corrected to profile patch overlays (`cordis.patch.yml` insert/override rows, no duplicate mounts).
- [x] Wire scoped model identity v2 into discovery/listing: discovery emits `ui2-…` (site/mode/modality/provider/UI value), router labels flagged `kind: "router"`, stored legacy `ui-…` migrates only via a unique live match, otherwise fail-closed. Limit: UI-row identity, not backend-model proof.
- [x] Wire the L0–L5 tiered model-test protocol to the harness/MCP `maxrouter_model_test` probe (dispatch-free to L1 by default, L2+ explicit opt-in, expiring claims persisted by the shipped MCP/DSH harness in the shared config directory and reseeded on restart; L5 blocked without a host coding-loop probe). Advertised `tool_call` only at validated unexpired L4+; forged/expired flags read untested. No live model holds a tier by documentation alone.
- [x] Wire compaction rollover (explicit host summary only, never invented; validation before any stale retire/eviction, within-bounds explicit summary rolls over or refuses precisely, live-continuation conflict, original-history aliasing — `test/browser/compaction-safety.test.mjs`), tool-result chunk-ack delivery (exact-ack parts, missing-parts resend ≤2 rounds, completed delivery deduped, uncertain ack never resent/served final — `test/browser/chatturn-roundtrip.test.mjs`, `test/browser/runtime-provider-wiring.test.mjs`; checkpoint internal-phase marker makes a landed ack/repair after restart fail closed — `test/browser/checkpoint-internal-phase.test.mjs`), agent guards (**fail-closed** on exception/malformed decision/unprovable schema keyword; heuristic, tools-enabled only) and stall/checkpoint/preflight into the runtime. Chunk-ack runs automatically on every tool-continuation path reaching the runtime; spill/compaction host reachability is the open R6/R7 item below. Fixture evidence only.
- [x] Config-trust refusal: current+legacy `browser.json` refused (`BROWSER_CONFIG_UNTRUSTED`) when symlinked/foreign-owned/world-writable; group-writable warns; foreign/world-writable `executablePath` targets refused; Windows ACLs unverified.
- [x] Acceptance scripts: `scripts/opencode-acceptance.mjs` (`npm run acceptance:opencode`, installed-OpenCode host contract vs scripted double, no live website) and `scripts/dsh-acceptance.mjs` (offline overlay/route gates; SKIPs never upgraded to installed-DSH acceptance).
- [ ] **R6/R7 host wiring remains open:** reaudit items R1–R5 and R8 have fixture evidence, and so do the R6 chunk-ack and R7 compaction-safety runtime mechanisms (above). What has no host surface yet, and must not be described as fixed until it lands with its own evidence: supplying a spill descriptor (`spill`/`spill_summary`/`spill_read_tool`) or compaction fields (`compaction_summary` + `compaction_explicit: true`) from a standard host. Today those fields reach the runtime only if injected into the provider primary request body (passed through whole; standard Magpie/OpenCode generates none, and OpenCode auxiliary compaction fails closed), plus message-level `spill` on a direct harness tool message. The harness top-level allowlist, MCP `maxrouter_chat` schema and DSH adapter expose no such fields; DSH spill-locator text / summary-in-history pass as ordinary message text, not a verified descriptor or rollover. Closing R6/R7 means adding a designed host surface (schema + forwarding + tests) for at least the harness/MCP and DSH paths, or explicitly deciding the provider-body injection point is the supported contract and documenting/testing it as such.
- [ ] Owner decision: version bump for this round (convention bumps on merged upgrade; not merged/pushed yet).
- [ ] All S/A/H live, account, cookie and installed-host gates above remain open exactly as recorded; this round's fixtures and probes do not check them.
