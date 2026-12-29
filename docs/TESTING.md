# MaxRouter — test evidence

Rounds below are dated historical records; the current version is
0.8 (latest release: 0.8).

## 2026-12-19 round — rename, mechanisms, probes (wave 1 + wave 2)

Eight-site framing (see the current-status line at the top of this file): eight registered providers, DeepSeek Chat eighth (login-gated structural toggle-mode driver, four modes signed-in, zero modes signed-out). No site was promoted to live-verified: four sites fail closed with zero models (G4F, AskAI, T3, Infinall), Arena is candidate-structural only (conditional dispatch, `chatMapped=false`), DeepSeek plugin live proof is UNVERIFIED pending owner sign-in, and all `liveChatVerified` flags remain false. Five sites lack a complete reviewed selector map only when Arena is counted with the four zero-model sites.

## Acceptance matrix (simulator, in the default tests)

`test/acceptance-matrix.test.mjs` runs a bounded seeded fixture/simulator matrix (`test/simulator/acceptance-matrix.mjs`): every host-visible model/mode row across the eight sites — Duck/Gemma selectable plus disabled/Upgrade and unmapped surfaces, G4F/AskAI/T3/Infinall blocked rows, Arena Text/Code with explicit Max Router/Auto/Web Search, @SideBySide and gated Agent/Image/Video, and the four DeepSeek DeepThink/Search toggle combinations — through connection/discovery/select/dispatch episodes in randomized seeded order with fault injection (slow, burst, partial, quota, challenge, drift, duplicate, ambiguous, restart, account-switch, one-window, tool-errors, fake-completion). Blocked rows dispatch zero times under every fault; uncertain turns dispatch once and are never resent. The per-model pass/fail-closed/blocked, iteration, virtual-timing and dispatch report is committed as [ACCEPTANCE-MATRIX.md](ACCEPTANCE-MATRIX.md) (`liveProof: false`), regenerated with `npm run acceptance:matrix -- --write`, and the default test fails if the committed report or the production grounding drifts. This is decision-logic evidence only, never live or installed-host proof.

**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.

- **Rename:** package/display/binaries/routes/MCP tools/tool-call marker renamed to MaxRouter with legacy aliases and dual-read config/profile migration, covered by `test/rename-maxrouter.test.mjs`. An npm registry lookup for `maxrouter` returned HTTP 404 on 2026-12-19 (unclaimed at check time); the package is **not published** and the name is not reserved. The GitHub repository is renamed to `ali-shortcuts/maxrouter`; at that checkpoint the latest release was 0.2 and 0.3 was not yet released (historical; see the current-status line at the top of this file).
- **Wired mechanisms (fixture evidence):** tool-call classification with at most two bounded repair rounds in the shared runtime (`test/browser/tool-calls-robustness.test.mjs`, `test/browser/repair-loop.test.mjs`; 128 KB argument / 96 KB schema bounds, nonce-framed untrusted results, also exercised via MCP); opt-in turn-pair selector mode with strict alternation proof (`test/browser/turn-pair.test.mjs`) — no production map enables it and G4F still fails closed; stall/checkpoint/preflight in the runtime (`test/browser/preflight.test.mjs`, `test/browser/checkpoint.test.mjs`, `test/browser/stall-resilience.test.mjs`, `test/browser/stall-integration.test.mjs`, `test/browser/challenge-edges.test.mjs`) with durable hash-only checkpoints, pause/resume and explicit-only switching; `SITE_SURFACES`/`mappingReport` doctor inventory (`test/browser/mapping-doctor.test.mjs`); Duck.ai multi-turn fixtures (`test/browser/duck-multiturn.test.mjs`, `test/browser/duck-send-stall.node.mjs`) proving precise failure, not live continuation.
- **Wired mechanisms (fixture/synthetic evidence):** scoped model identity v2 `ui2-…` with router-label flagging and unique-match legacy migration (`test/browser/model-identity.test.mjs`, `test/browser/runtime-provider-wiring.test.mjs`; discovery emits `ui2-…`, not legacy `ui-…`), L0–L5 tiered model tests via harness/MCP `maxrouter_model_test` (`test/browser/model-tests.test.mjs`; dispatch-free to L1 by default, L5 blocked without a host coding-loop probe), compaction rollover on explicit host summary only (`test/browser/compaction.test.mjs` planner/record proofs plus `test/browser/compaction-safety.test.mjs` chatTurn-level safety: validation before stale retire/eviction, within-bounds explicit summary rolls over or refuses precisely, live-continuation conflict, original-history retry/continuation/tool/uncertain aliasing), tool-result chunk-ack/spill (`test/browser/tool-result-chunking.test.mjs` planner/ack/spill-prompt proofs, `test/browser/runtime-provider-wiring.test.mjs` delivery dedupe + spill pass-through hash-only snapshot, `test/browser/chatturn-roundtrip.test.mjs` chatTurn-level ack-internal/uncertain-ack/landed-ack-resume, `test/browser/checkpoint-internal-phase.test.mjs` landed ack/repair after restart fails closed), agent guards **fail-closed** on exception/malformed decision/unprovable schema keyword (`test/browser/agent-guards.test.mjs`, `test/browser/guard-fail-closed.test.mjs`), stall/checkpoint/preflight (above), config-trust refusal for current+legacy `browser.json` (`test/browser/config-trust.test.mjs`), and `tool_call` honesty — advertised only for a validated unexpired L4+ claim, forged/expired/inconsistent flags read untested (`test/browser/honesty-forgery.test.mjs`). These tests prove wiring against fixtures/doubles, not live website or installed-host behaviour; identity proves the UI row, not the backend model.
- **Acceptance scripts:** `npm run acceptance:opencode` (`scripts/opencode-acceptance.mjs`) — real installed OpenCode, scripted site-model double in a throwaway copy, host contract only (`--load-only` SKIPs model/tool checks; exit 2 = OpenCode not found). `node scripts/dsh-acceptance.mjs` — offline overlay/route-gate checks, SKIPs reported and never upgraded to installed-DSH acceptance (`--strict` fails on SKIP). Neither is live-site acceptance.
- **Remaining:** reaudit **R6/R7 host wiring remains open** (R1–R5/R8 have fixture evidence, and the R6 chunk-ack / R7 compaction-safety runtime mechanisms above do too; what is not claimed fixed is host reachability — a spill descriptor or compaction summary fields reach the runtime only via provider-primary-body injection, which standard Magpie/OpenCode does not generate and OpenCode auxiliary compaction fails closed instead, or message-level `spill` on a direct harness tool message; the harness top-level allowlist, MCP `maxrouter_chat` schema and DSH adapter expose no such fields, and DSH spill-locator text / summary-in-history are ordinary message text, not a verified descriptor or rollover), plus the five incomplete maps and all live/account/installed-host gates. No test above proves a standard host can supply those fields, because none currently can.
- **OpenCode 2.6.4 real-host fixture proof:** a real OpenCode 2.6.4 install (temporary home) loaded the package via `./server`, connected all seven providers, listed models, and executed a full `read`/`edit`/`write` tool loop in a temporary workspace against a scripted site-model double — plus sequential multi-step calls, an error tool result, prose/malformed/parallel marker refusals, a 60 KB write, Persian/Unicode content, two-agent conversation-scope separation and stall-error continuation across a host restart. Contract regressions from that install are pinned in `test/opencode2.test.mjs`. This proves the host contract, not a live website: no real Duck.ai/Gemma model has read or edited a file through installed OpenCode.
- **DSH overlay correction:** the coding/MCP/provider examples are profile patch overlays for the active profile's `cordis.patch.yml` (insert rows for new plugins, override-by-id rows restating whole config for canonical `dsh-base` rows), never standalone compositions that duplicate mounts; MCP reconnect stays disabled so an uncertain turn cannot be silently resent. Static/config tests cover this; no installed DSH process has loaded the adapter.
- **Probe evidence (2026-12-19, recorded in READINESS.md):** Duck.ai picker 10 radios / 6 enabled, Send label drifts to Ask after typing, one turn stalled 90 s with assistant count 0, not retried; G4F structure changed (`section.chat-body`, `div.message > div.assistant`/`div.user`, provider `div`) but 0 enabled models and one dispatch produced two assistant error messages — 2 dispatches total, neither usable, still fail-closed; AskAI no guest chat; T3 stopped at HTTP 429, not retried; Gemma map re-confirmed (23 picker items, 13 Upgrade-tagged and excluded); Infinall email field and Google GSI element in DOM but not visibly rendered, no Google route claimed; Arena stopped at Cloudflare HTTP 403, not bypassed. Arena mode evidence stays Chat/Agent with modalities Text/Code/Auto/Image/Web Search/Video; Battle/Max are not in evidence and `MaxRouter` is a model label, not a mode.

## Arena surface simulator (synthetic fixture, 2026-12-20)

`test/fixtures/arena-simulator.mjs` is the one shared, deterministic
Arena surface for the switcher, lifecycle, picker and host lanes: one
state feeds `switcherObservation()` (the abstract switcher driver),
`lifecycleObservation()`, `pickerObservation()` and `hostRows()`, so a
scenario cannot drift between lanes. It models Chat/Agent modes, the
six Chat modalities, picker search/filter chips/virtualized windows,
"@" composer side-by-side (at most 2 models, never a section), the
exact "Max Router" router label, the first-send Terms gate, the
Generating.../Stop -> done -> Ask-followup lifecycle, and challenge /
HTTP 403 / HTTP 429 / login / locked stops. The same options and step
sequence always produce byte-identical observations, trace, snapshot
and grade (fixed epoch, seeded opaque account fingerprint, no wall
clock, no network).

`gradeArenaSimulatorState()` grades simulator-state consistency and
readiness for the decision logic under test — `ready-fixture`,
`blocked` (a coded stop, busy turn, "@" state or Agent surface
correctly refuses), `unproven` (picker narrowed/wrong-filter/
virtualized-incomplete, router/Auto without a recorded explicit owner
choice, unknown account) or `inconsistent` (duplicate controls,
surplus/vanished assistant elements, selected-row/trigger mismatch).
The grade is never an L0-L5 tested-tier claim: every grade carries
`liveEvidence: false`, `evidenceSource: "synthetic-fixture"`,
`testedClaim: null` and `dispatchAllowed: false`. The driver has no
send path, no Terms-accept path and no challenge solver; Terms and
challenge clearance exist only as explicit simulated-human steps,
counted separately from driver counters. Host rows mint identities
only for Chat+Text/Code/Web Search; Image/Video/Auto and Agent rows
are unlisted (`id: null`) and host projections drop them.

Coverage: `test/browser/arena-simulator.test.mjs` (determinism,
grading, every surface feature) plus simulator-driven cases in
`test/browser/arena-switcher.test.mjs`,
`test/browser/arena-lifecycle.test.mjs`,
`test/browser/arena-picker-discovery.test.mjs` and
`test/arena-hosts-lane.test.mjs`. This is fixture evidence for
decision logic only: it proves no selector, no signed-in behaviour,
no model and no live Arena state, and Arena dispatch remains
fail-closed until signed-in owner-machine evidence and a reviewed
map change exist.

## DeepSeek Harness adapter contract (2026-12-19)

The DSH integration has pure bridge and source-contract tests in `test/integrations/deepseek-harness.test.mjs`:

- Projects DSH system/user/assistant/tool history into the browser harness's OpenAI-compatible transcript, preserving tool-call IDs and tool-result correlation.
- Converts the current DSH `ToolSchema[]` into the browser bridge's bounded function schemas.
- Registers all seven allowlisted provider routes at that 2026-12-19 checkpoint (legacy `multiverse-<site>` aliases accepted, both aliases of one site rejected; the current adapter registers eight routes, adding `maxrouter-deepseek` with no legacy alias) while only the two offline-mapped guest sites expose selectable models — the other five then returned an empty model list — scopes conversations by caller-supplied DSH `SessionId`, and rejects unsupported image/file block types if any reach the adapter. It builds no spill-descriptor or compaction-summary fields (R6/R7 host wiring open): DSH spill-locator text passes verbatim as tool-result content and a summary in presented history is ordinary seeded history, neither is a verified descriptor or a compaction rollover.
- Identifies `temperature`, `maxTokens`, `stop` and `reasoningEffort` as unsupported and the adapter raises DSH's stable `UNSUPPORTED_OPTION` failure rather than silently dropping explicit controls.
- Verifies the BrowserHarness forwards the host tool schema and returns the one-call result with its scoped conversation ID.

DSH core normally converts file attachments to text-only path handles and images to textual placeholders before invoking this text-only route; it does not pass their binary content through the adapter. These tests are synthetic contract checks, **not a compilation against an installed DSH package set or an installed DSH runtime acceptance test**. The separate `dsh-adapter-types` CI job runs `npm run typecheck:dsh` against pinned upstream DSH declarations (`0.3.0-rc.4`) on Node `24.22.3`; it checks compile-time API compatibility, not plugin loading or agent-loop execution. The root `tsconfig.json` includes only `src/**/*.ts`, so the TypeScript files under `integrations/deepseek-harness/` are excluded from the normal `npm run typecheck`; Bun's contract tests do not type-check those files against DSH declarations. No installed DSH process has yet loaded the plugin or completed a project-file tool call. See [INSTALL-DEEPSEEK-HARNESS.md](INSTALL-DEEPSEEK-HARNESS.md).

## OpenCode host-tool bridge contract (2026-12-19)

The experimental provider bridge has dedicated synthetic coverage:

- `test/browser/tool-calls.test.mjs` validates the bounded OpenAI-compatible function schema, exact one-call marker format, required/forced tool choices, name allow-listing, malformed/oversized payload rejection and untrusted result framing.
- `test/browser/tool-history.test.mjs` validates one assistant tool request followed by the matching result, and rejects unmatched IDs, skipped results, parallel calls, malformed arguments and unsafe JSON keys.
- `test/browser/conversations.test.mjs` verifies that a tool call and its result continue on the same scoped conversation, that pending call IDs cannot be bypassed, and that legacy hash-only helper callers still retain their continuation/branch contract.
- `test/bug-hunter/bug-hunter.test.mjs` verifies the non-streaming and buffered SSE response shapes, including `tool_calls` and the `tool_calls` finish reason.
- `test/opencode2.test.mjs` verifies the package-root `id/setup` contract, that the model catalogue advertises the guarded tool capability, and that the OpenCode adapter returns the non-streaming and buffered SSE host-tool response shape when the browser runtime returns a tool call.

These are local/synthetic protocol tests. They establish that the adapter can encode a website marker as a host-compatible tool request; they do **not** establish that a particular website model will reliably emit the marker, that an installed OpenCode client executed a real project tool, or that any website's live chat map is complete. No live site chat or cookie was used by these tests. See [READINESS.md](READINESS.md) and [INSTALL-OPENCODE.md](INSTALL-OPENCODE.md).

## Bug-hunter layer (2026-12-14)

`test/bug-hunter/` is the adversarial layer that runs inside `npm test`
(fast, deterministic, fixed seeds, no website traffic):

- `bug-hunter.test.mjs` — invariant/property batteries over the cookie
  parser (all seven sites, mutated valid JSON), transcript validation,
  conversation scope/keys, error mapping, options validation,
  selector-map merging, conversation-pool sequences and response
  shaping. Every rejection must be a precise code and must never echo
  the synthetic secret marker.
- `e2e-contract.test.mjs` — the full host path: Magpie/OpenCode agent
  request -> provider hook -> validation -> conversation routing ->
  browser hop (stubbed at `BrowserRuntime.chatTurn`, the exact seam the
  real browser send sits behind) -> OpenAI-shaped response, streaming
  and non-streaming. Every hop's failure (auth, policy, tools,
  malformed body, busy, tab closed, 403/429, missing map, unknown raw
  failure) must surface as a precise code, status and next-step
  guidance. Incomplete-map sites must refuse with
  `BROWSER_MAPPING_REQUIRED` before any browser/profile work.

Run only this layer with
`npx --yes bun@1.4.5 test test/bug-hunter/bug-hunter.test.mjs test/bug-hunter/e2e-contract.test.mjs`.
Real-browser hops remain proven by `npm run test:browser` (intercepted
Chromium fixtures); neither layer is live-site acceptance.

## Scope

This test evidence was recorded in the repository checkout on the session's working branch. The major-version number is **6.0 (patch 1), unreleased test build**. The owner subsequently authorized finalizing/merging an installable test baseline, with live Magpie acceptance to follow. Merge is therefore no longer conditional on live acceptance for this test baseline. Source pushes, merge and an installable tarball do not establish live-site readiness or constitute npm publication; the incomplete site mappings below remain blockers to claiming seven working integrations.

The unit suite intentionally changed with the architecture: tests for the deleted official/API-key adapters, direct web-protocol replay, email/password auth and manual cookie capture were retired with those implementations. They were not run unchanged and declared passing. Independent core utility tests were retained; new browser-specific regression coverage was added. See CHANGELOG.md and the repository diff for the migration.

The dated tables and intermediate checkpoints below are chronological snapshots, not the current readiness matrix. Currently the offline selector-map check passes for Duck.ai and Gemma; G4F, AskAI, T3 and Infinall fail closed with zero models, Arena has a candidate structural driver (`chatMapped=false`), DeepSeek Chat is registered with a login-gated structural driver, and all eight `liveChatVerified` flags remain false. See [READINESS.md](READINESS.md) and [BROWSER-MAPPING.md](BROWSER-MAPPING.md) for the current state.

## Results actually obtained

| Check | Result | What it establishes |
|---|---|---|
| `npm run typecheck` | passed | TypeScript surfaces build/typecheck |
| `npm test` | **340 passed, 0 failed**, 29 test files | Unit, policy, host registration, confirmation security, profile path/config checks, retained core tests and unconditional CI security-audit regression |
| `npm run test:browser` with installed test Chromium | **24 passed, 0 failed** | Real browser against synthetic UI fixtures; see below |
| (removed in 6.1) `npm run benchmark` | legacy registry benchmark deleted with the direct-HTTP stack | Not website speed |
| `node examples/smoke.mjs` | passed | Exactly seven providers, two `oauth` methods each, zero invented startup models; no browser launch |
| `npm pack`, separate temporary installation, `scripts/package-smoke.mjs <consumer-dir>` | passed | All five declared import entry points, declarations, seven providers and offline doctor load from the installed tarball, not just the checkout |
| `npm audit --audit-level=moderate` | 0 vulnerabilities reported, including dev dependencies | Registry audit result at execution time, not a complete security guarantee |
| `git diff --check` | passed | No whitespace errors |
| `doctor --json` | expected **exit 1** | Honest incomplete configuration: source-reviewed G4F mapping, six unmapped sites, all liveChatVerified=false |

The browser binary was obtained through an npm-distributed test Chromium package because this sandbox has no preinstalled graphical Chrome and its outbound network is restricted. Missing NSS/NSPR libraries were extracted from that same package into a temporary directory. The test run used `MAXROUTER_TEST_CHROMIUM=/tmp/chromium` and a temporary `LD_LIBRARY_PATH`. No browser binary, extracted library, profile, dependency on the serverless Chromium package, HAR or trace was added to the release/lockfile. The production dependency remains `playwright-core` only. This headless test setup is **not** a production Google-login implementation.

On a normal development machine / CI:

```sh
npm ci
npm run typecheck
npx playwright-core install --with-deps chromium
npm test
```

`MAXROUTER_TEST_CHROMIUM` can point tests at a suitable already installed executable. Production uses a **visible** local desktop browser and does not accept a headless/solver/stealth option.

## CI dependency-security check

The initial PR run's native `actions/dependency-review-action` failed because GitHub Dependency Graph was not enabled/supported for this repository, not because it reported a vulnerable dependency. The workflow now always installs the exact lockfile with scripts disabled and runs `npm audit --audit-level=moderate` against all npm dependencies. Audit/install failures are not ignored. A regression test checks that the audit is unconditional. The native dependency-diff action remains an additional, opt-in check when an administrator enables Dependency Graph and sets the repository variable `ENABLE_GITHUB_DEPENDENCY_REVIEW=true`. Lockfile auditing is not equivalent to dependency-diff review; it does not provide the latter's license/change policy checks. No repository settings were changed.

## What the 24 real-browser tests cover

1. Native DOM model discovery, enabled-only options, stable IDs, exact model selection.
2. Explicitly labelled current-model placeholder when no catalogue map exists. *(Historical coverage note, superseded: the placeholder was later removed — no observed picker now refuses with `BROWSER_CATALOGUE_UNAVAILABLE`; see READINESS.)*
3. Exactly one Send and no partial success before the mapped generation indicator completes.
4. Timeout on uncertain completion without replay.
5. Visible mapped site errors do not become assistant success.
6. Multiple response columns are rejected rather than combined.
7. Missing/duplicate composer is rejected before submission.
8. An existing answer must be cleared by New Chat before sending.
9. A broken New Chat control cannot silently reuse a previous thread.
10. Abort ends waiting without another submission.
11. Same-profile operations serialize with bounded retained conversation tabs; independent requests do not implicitly inherit another transcript.
12. Unknown models and unsupported features/parameters fail before Send.
13. Browser authorization discovers the UI model list and resolves only after explicit local confirmation, producing a UUID/provider marker rather than a website cookie/token.
14. Custom picker discovery filters hidden/locked options and uses stable IDs even when labels are identical.
15. Duplicate model IDs fail discovery rather than aliasing two choices.
16. Queued cancellation returns without dispatching after the preceding turn.
17. Browser-managed synthetic session persistence across browser restart, isolated across account and site profile directories.
18. Exact follow-ups reuse the same tab/ID, send only the new turn, cache explicit-ID retries and refresh models without another chat/tab.
19. Safe transcript-prefix inference associates a no-header follow-up without opening another tab.
20. Tab capacity evicts the oldest conversation and refuses silent reopening of its ID; explicit close releases the tab.
21. Manual history changes block continuation before another Send.
22. Explicit local cookie-file connection imports scoped synthetic cookies (including a __Host cookie) into the browser, discovers models and stores no cookie in host credentials.
23. An invalid model does not evict an existing valid conversation at capacity.
24. The actual host bridge carries a stable ID across two turns, caches a retry and exposes history-free close/list actions; closed threads return a conflict rather than replay.

New unit coverage additionally checks cookie size/expiry/domain/prefix/partition validation, same-origin file import and no import endpoint in browser mode; conversation ID/agent/account scoping, idempotency, LRU/idle cleanup, branch conflicts, bounded hashes and no-ID closed/uncertain-turn guards. Cookie-file import is a user-authorized local auth path, not a reintroduction of the retired HTTP Cookie-header adapter.


All website responses in these tests come from **synthetic fixtures** fulfilled inside the test harness. External requests are blocked. No Google account is used, no real chat is submitted, no free/paid quota is consumed, and no actual model identity/price/limit is verified. Test routing is not present in the production browser runtime.

## Public-site inspection and actual sandbox navigation attempts

The public-page retrieval tool successfully returned readable page text for all seven sites. AskAI's five returned chunks and T3's public login page were also read. G4F UI source was reviewed through the GitHub repository. That is evidence about public content/source, not an interactive session in the plugin's local browser.

A separate real Chromium navigation attempt was then made to each fixed public origin from this sandbox, without login, message submission, proxy bypass or ignoring TLS errors:

| Site | Direct sandbox Chromium navigation |
|---|---|
| Duck.ai | failed: `net::ERR_CONNECTION_CLOSED` |
| G4F Chat | failed: `net::ERR_CONNECTION_CLOSED` |
| AskAI.free | failed: `net::ERR_CONNECTION_CLOSED` |
| T3 Chat | failed: `net::ERR_CONNECTION_CLOSED` |
| Gemma AI | failed: `net::ERR_CONNECTION_CLOSED` |
| Infinall | failed: `net::ERR_CONNECTION_CLOSED` |
| Arena | failed: `net::ERR_CONNECTION_CLOSED` |

The sandbox has restricted outbound connectivity. These failures do **not** establish that the public websites are down or that the adapters work. They prevent live-browser verification here. No network restrictions or site defenses were bypassed.

## Not established / owner-operated work still required

- Live Google login or imported-cookie validity for any real site, including the provider accepting the managed desktop browser.
- Google availability on Duck.ai, G4F, Gemma or Arena. It must not be invented or forced where absent.
- A fully verified selector map for any live site. G4F is source-reviewed only; five sites intentionally stop with `BROWSER_MAPPING_REQUIRED`, and DeepSeek Chat stops login-required signed-out.
- Complete browser-runtime anonymous chat/continuation or complete current model lists on a real provider. One direct Gemma guest reply was observed later; see the dated follow-up below.
- Magpie's exact installed-version two-method UI behavior, actual credential switching/reload events, host session-ID propagation and removal of stale saved registrations in the user's installation.
- Website-thread resumption across runtime restarts (not implemented). IDs, hashes and cached replies are memory-only.
- Mobile-only or remote/headless host support (not implemented).
- Full-page/subscription/account-settings mapping behind login, or native tools/images/audio.
- Website quota errors rendered as normal assistant text without a dedicated error selector. The driver cannot reliably identify them from content alone.
- All providers/models within G4F's provider selector or virtualized/lazy-loaded pickers. The generic driver reads the mapped picker for its current UI provider only.

Use the per-site evidence, selector contract and **Done checklist** in [BROWSER-MAPPING.md](BROWSER-MAPPING.md) before marking a site live-verified. Tests passing is not permission to change that status automatically.

## 6.0 (patch 1) setup regression

The owner's Magpie screenshot showed `BROWSER_MAPPING_REQUIRED` before a browser opened. This was caused by `authorize()` requiring the chat map before launching the browser, not by a failed website login. Browser setup now opens without that map, but the helper clearly refuses successful confirmation when mapping is missing. Twelve unit cases (six sites, two methods each) verify browser-context access, navigation ordering, explicit warning, HTTP 409 confirmation, no catalogue, cancellation and cleanup. A further real-Chromium synthetic test covers opening the fixture with no mapping and no submission; its result must be recorded separately after execution. This change does not supply the missing live DOM maps.

## Inspection v2 follow-up

The owner's first local Duck.ai inspection reached a visible textarea and buttons, but emitted randomized classes/dynamic IDs without enough action semantics. This is user-operated DOM evidence, not a verified selector map or successful chat. No default site selectors were inferred from that report.

The follow-up inspector uses fixed, exact-match action hints, constrained ARIA states and structural paths, without exporting raw labels/IDs/classes/field values/chat content. It supports repeated snapshots and a standalone file usable in the owner's existing 6.0 (patch 1) source checkout. Local typecheck and **343 unit tests across 30 files** passed. New unit coverage checks redaction, non-fuzzy labels, 500-row cap and states. A new real-browser fixture test checks unique paths and no submission; its CI result is tracked on the follow-up PR, separately from live acceptance. These diagnostics still cannot prove assistant or generation-completion selectors.

## Focus-sensitive inspection follow-up

The owner's screenshot shows an open Duck.ai model menu, while snapshots 4/5 have no expanded controls/options. Menu dismissal on terminal focus is a plausible cause, not established causality. Inspector now accepts a bounded 1–30 second delay, checks the origin after waiting, and records document focus without clicking/pressing keys/foregrounding either window. Native radios/labels/tabindex controls are also included without raw values/text. Local typecheck and 346 unit tests passed. A new synthetic browser regression opens a native-radio menu during the delay and checks that capture neither dismisses it nor submits. CI results are tracked on PR23. No production site mapping was added from the screenshot.

## Corrections after the owner's delayed Duck.ai report

The owner followed the instructions and supplied an open-menu screenshot plus delayed snapshots. The first delayed snapshot contains six non-disabled and four disabled `menuitemradio` nodes, but all are reported invisible with null paths; document focus is true. These are **not** verified selectable models. Focus alone did not explain the diagnostic failure. No further owner rerun was requested for these changes.

Two independent implementation problems were reproduced and corrected:

- The chat driver previously treated any visible mapped busy element as active generation. A permanently visible **disabled** Stop button could therefore block a turn before Send or supply false generation evidence. The driver now checks enabled state as well as visibility, both before dispatch and while waiting. New real-browser regressions cover disabled→enabled→disabled (exactly one Send) and always-disabled (timeout, no false success). Non-control busy indicators retain normal visible-indicator behavior. This does not establish the actual Duck.ai generation lifecycle.
- The inspector previously gave an unexplained null path after 24 ancestors or at a shadow root. It now supports 64 levels and open-shadow path segments, records connection/root kind/path status, accounts for computed visibility, and samples focus and controls in the same page evaluation. Tests reproduce deep and shadow DOM; this does not prove those were the cause of the site's null paths.

Fresh local results: `npm run typecheck` passed; **348 unit tests / 30 files passed**; **30 real Chromium synthetic tests passed**; no live chat was submitted. Chromium 158.0.8127.0 and its libraries were obtained temporarily from an npm-distributed test browser, not added to package dependencies or the repository. A fresh real-browser navigation attempt to each of the seven fixed origins again returned `net::ERR_CONNECTION_CLOSED`, without ignoring TLS errors or bypassing restrictions. This is a sandbox connectivity limit, not proof of provider failure or adapter readiness. Six production maps are still absent.

## Seven-site clean CI browser research

See [the per-site evidence and limitations](PUBLIC-UI-REVIEW.md). The earlier direct-sandbox network failure is no longer the only available evidence: a clean headed Chromium in GitHub Actions loaded six public origins with HTTP 200; T3 returned HTTP 429 and was not retried in later reviews. Model menus were opened only for previously observed Duck.ai/Gemma/Arena triggers. No account was used. The G4F New Chat control was corrected from this live DOM evidence; catalogue discovery then stopped with `BROWSER_CATALOGUE_UNAVAILABLE`, before the independently opted-in guest message could be sent. Therefore no successful live chat is claimed for G4F or any other site. Current local code checks: 352 unit tests in 31 files, 32 real-browser synthetic tests, and typecheck passed. All seven still have live acceptance outstanding. Optional review-job success is explicitly not an acceptance check.

## 2026-12-09 guest DOM and catalogue follow-up

- Push run [48342687757](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48342687757), guest job `148441204447`: one fixed guest prompt per site. **Gemma produced the expected `OK` reply** and an enabled Stop state was observed. Duck.ai received one dispatch and showed enabled Stop, but the expected final reply was **not confirmed within 45 seconds**; no retry was sent. This is not two-turn/runtime/Magpie acceptance. All `liveChatVerified` flags remain false.
- Push run [48345782195](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48345782195), public job `148452353373`: G4F now passes mapped catalogue discovery. The observed native select had 119 options and one duplicate value; exactly identical value/full-label native options are deduplicated. Conflicting duplicate labels still fail closed. Discovery waits up to 10 seconds on the same DOM for asynchronous options (no page reload or API call). No G4F message was authorized by this run.
- The same run's Gemma runtime job `148452352989` discovered **10 UI model choices after excluding Upgrade rows**, then timed out during the first-turn flow. No completed runtime reply or continuation was established. That report does not establish whether Send was reached. Further research is therefore preparation-only, with **no additional guest dispatch**, rather than retrying the uncertain turn. Earlier run `48344281497` stopped during model discovery.
- Text-only custom model identity is opt-in via `modelIdAttribute: "text"`. It uses exact normalized full visible option text, first visible line for the name, rejects duplicate displayed names, and avoids reselecting an exact current trigger label. This is a conservative fallback, not a stable-ID guarantee or entitlement check; the mapping must separately exclude Upgrade/locked/trial choices.
- Local validation after the implementation changes: typecheck, **355 unit tests / 32 files / 1545 assertions**, **40 Chromium synthetic tests**, and `git diff --check` passed. Synthetic tests cover delayed/disabled native catalogues, identical-vs-conflicting native duplicates, text-identity exact selection/current-choice preservation, and ambiguous visible names.

Six production maps are still absent. The Gemma candidate lives only in the gated research script, not in production defaults. No account credentials, Google sign-in, paid/trial selection, quota reset, HTTP replay or publication was used. Overall CI job success records completion of research; inspect its evidence fields for the actual site result.

Preparation-only run [48346731174](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48346731174), job `148455777059`, subsequently reached `preparation-complete-no-dispatch`: fresh-chat, new-tab catalogue and exact current-model selection succeeded with 10 UI choices; `dispatchAttempted=false`. It did **not** repeat the uncertain first turn, validate a response, or establish the earlier timeout's cause. One extra gate regression brings the final local unit total to **356 / 32 files**; Chromium remains **40 synthetic tests**.

## 2026-12-09 exact-runtime preparation and picker dismissal

The earlier preparation-only script reproduced individual steps but omitted the real runtime's extra catalogue read. It has now been replaced with the **exact `chatTurn` pipeline**, overriding only its final `sendTurn` boundary to throw before composer fill or dispatch. The normal implementation still calls the same browser-only `sendChat`. This is not a new configuration/transport option.

- Run [48350254599](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48350254599), Gemma job `148468507236`: exact preparation timed out waiting for model options; no dispatch. This establishes that the simplified earlier preparation success did not cover the whole runtime path.
- A new Chromium fixture reproduced the custom picker's asynchronous Escape-dismissal race: discovery returned while the menu was still visible, so the next catalogue read could toggle a closing menu. The test failed before the fix. Discovery now waits up to five seconds for mapped options to be hidden after Escape; exact selection also waits for options to appear instead of enumerating before their render. No reload/retry or model fallback is involved.
- Run [48351546862](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48351546862), Gemma job `148473189635`: exact runtime preparation subsequently reached `preparation-complete-no-dispatch`, with 10 UI choices and `dispatchAttempted=false`. This supports the fix, but does not retroactively prove the cause or dispatch state of the earlier uncertain live-turn timeout. No additional guest message was sent.
- The same run's public job `148473189796` followed the actually observed same-origin AskAI **`/ai-chat`** link, without forms/login/trial clicks. It returned HTTP 200, same origin; no usable chat/models/assistant map was established. Public navigation collection excludes query/hash, conversation-like IDs and cross-origin URLs. Arena's public composer/Model/Log in controls remain observed, not verified chat; Infinall remains at its email gate. T3 was skipped after its earlier 429. Duck.ai's uncertain guest turn was not retried. G4F's catalogue remained readable; no G4F message sent.
- Runtime errors now carry only non-enumerable structural `browserStage` and `dispatchAttempted` fields for in-process research. They contain no page text, URLs, IDs or prompts; public host error handling remains unchanged. Regression tests verify both pre-dispatch failure and post-dispatch uncertainty, including refusal to resend.
- A completion/error race was also observed in the fixture suite: a website error can become visible after the loop's initial check but before the answer is returned. The final return path now rechecks the mapped error control. A deterministic regression exposes the error in that exact interval and verifies one dispatch and no successful reply.

Final local validation for this follow-up: typecheck; **356 unit tests / 32 files / 1550 assertions**; **45 Chromium synthetic tests**; `git diff --check`. No live two-turn chat, Google/cookie acceptance, new production mapping, merge or publication is claimed.

## Duck.ai-focused catalogue and continuation safety follow-up

Clean headed-browser run [48354418109](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48354418109), opted-in Duck.ai UI research, reached `catalogue-current-choice-new-chat-no-dispatch` (HTTP 200):

- Six enabled visible `menuitemradio` model choices, using observed `data-testid` identities; repeated reads matched.
- Exactly one checked current option; it was dismissed without option activation or switching.
- The observed New Chat control left an empty composer, zero user messages and no active generation.
- `dispatchAttempted=false`, `assistantMappingVerified=false`, `liveChatVerified=false`. No old uncertain message was retried, no prompt filled, no model/account/session rotation or paid/trial activation.

The new shared `discoverUIModels` function checks the site's origin and editable composer, then reads the mapped picker without requiring a fabricated assistant selector. The ordinary `discoverModels`/confirmation path still requires the full chat mapping. A separate regression verifies that read-only discovery cannot turn a partial map into a successful connection.

`selectModel` now preserves explicitly checked radio options without clicking them. During runtime continuation, `preserveCurrent` refuses an external model change or an unprovable current state rather than switching it back. A full two-turn **synthetic** runtime test proves same-tab/conversation-ID reuse, only the new follow-up prompt, zero model activations, and rejection of a third turn after external model drift with no third Send. This is not live Duck.ai continuation acceptance.

Local validation: typecheck, **357 unit tests / 32 files / 1556 assertions**; the focused new runtime regression passed, and the final full Chromium-suite result is recorded below. The live assistant/completion mapping and complete reply/continuation remain blocked; six production maps are still absent.

Final full validation: **49 Chromium synthetic tests passed**, alongside the 357 unit tests and typecheck above. Duck.ai live research job `148483539347` completed successfully with the evidence fields described above; that research-job success is not live chat acceptance.

## Latest: real Gemma runtime continuation and default-map promotion

The current readiness summary is [READINESS.md](READINESS.md). Earlier counts and six-unmapped-site statements above are historical; **five** default maps remain incomplete after this follow-up.

### Live evidence

- New independent READY flow [48356644096](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48356644096), job `148491570321`: Duck.ai dispatched once and remained busy without a confirmed final reply after **120 seconds**, no retry; G4F and Gemma dispatched zero turns in that run.
- Preparation [48358565260](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48358565260), job `148498463483`: G4F pointer interception was observed, with an iframe over composer/new-chat/model controls. No overlay was removed or forced through. Gemma preparation completed in this run, but later attempts were intermittent; preparation alone is not acceptance.
- Remaining access gates [48359168225](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48359168225), job `148500625659`: one AskAI form attempt reached `#messageInput`, `#newChatButton`, `#sendButton` and trial/email sign-in offers, without trial/sign-in automation. Arena was compose-only; Infinall showed one email field/Continue with email and no observed Google.
- Reviewed Arena Send [48359692357](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48359692357), job `148502652801`: one attempt produced a sign-in dialog with **Continue with Google** and an email field. No login performed; no successful reply or continuation claimed.
- Gemma [48360504517](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48360504517), job `148505440942`: a real READY response existed, but the broad `.chat-markdown` map also matched the reasoning panel. The driver correctly refused ambiguous output; that turn was not reported as successful.
- **Gemma DONE scenario [48361249310](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48361249310), job `148508086405`: two real runtime turns completed with exact expected replies, same tab, same conversation ID, exactly two dispatches and cached repeat without a third dispatch.** The reviewed final-answer selector `.chat-markdown.bg-transparent.text-foreground` excludes the observed reasoning panel. Ten non-Upgrade UI choices were discovered; only the website's existing selected guest model was used.

The exact same Gemma selector object is now the production default and the research alias. Its local synthetic test includes both reasoning and final blocks and uses the default runtime map, not an independent override. Offline doctor reports G4F and Gemma as mapping-present, while **all `liveChatVerified` flags remain false** as the full-acceptance boundary: second-model, Google/cookie validity and installed Magpie behavior are still unverified. A guest success must not be erased, but neither does it establish those additional claims.

### Shared fixes and checks

- New-chat settling observes an empty composer/history across 400 ms and refuses delayed stale-history restoration or active generation.
- Send enablement is observed for up to two seconds after a debounced input event; still exactly one dispatch and no disabled/forced click.
- Completion requires the mapped terminal signal plus stable text for 300 ms. A brief Stop gap and a partial render cannot be returned as the full answer. Website errors are rechecked immediately before success.
- Already-open model menus are read without toggling them closed. Checked model options are preserved; continuation refuses model drift instead of switching back.
- Actual pointer interception is classified as `BROWSER_CONTROL_OBSTRUCTED`, without raw browser logs, overlay removal, accepting conditions or force. Composer receives an actionability-only trial before fill. Ordinary action timeouts map to `BROWSER_UI_TIMEOUT`.
- Non-guest connection labels say Google **where offered**, not an unconditional promise. All seven still expose two asynchronous browser/cookie-import host methods.

Final local validation after Gemma promotion: **361 unit tests / 32 files / 1594 assertions**, typecheck and **56 real-Chromium synthetic tests** passed. The unit total changed because Gemma no longer belongs to the two-method unmapped-site test matrix, and a dedicated production-map identity regression was added. A full browser pass initially hit an intermittent host-follow-up fixture failure; the focused rerun and subsequent full 56-test rerun passed, and that assertion now includes the safe fixture error body if it recurs. No live success is inferred from the rerun.

Production dependency audit found zero vulnerabilities. A packed tarball was installed into an empty temporary consumer and all public entry points/declarations/offline diagnostics loaded; the final promoted package was then rebuilt/reinstalled and independently checked to contain exactly the G4F + Gemma default maps with no false full-acceptance flag. No npm publication or PR merge was performed.

## 2026-12-09 — focused Duck.ai preparation and selection safety

- Run 48366464268/job 148526647787 hit the six-minute limit without a report. Dispatch is unknown; do not replay that PING scenario.
- No-dispatch run 48368854688/job 148535179573 confirmed checked Mistral Small 4 selection, zero sends, inactive generation and four completed same-origin fetches (all 200). This does not establish chat completion.
- Passive network diagnostics export counts only, never endpoint URLs, headers, bodies or tokens. Added atomic checkpoints, deadlines/cancellation and explicit prepare mode.
- Local typecheck, **366 unit tests / 33 files / 1626 assertions** and **62 Chromium synthetic tests** pass after selection confirmation and owned-menu cleanup. Synthetic regressions reject ignored model clicks and multiple checked radios before sending, and never dismiss an unrelated gate with Escape.

The same preparation-only check passed again after the shared selection-confirmation fix: run [48370063669](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48370063669), job `148539554055`, confirmed Mistral Small 4 with zero dispatches. Build and package dry-run passed; installed-tarball CI smoke also passed on this code.

## 2026-12-09 — pre-dispatch gates and uninterrupted completion evidence

The shared browser driver rechecks its mapped error selector and assistant-answer count after filling/debounce and before marking a turn submitted. Composer input revealing a website error or restoring old history now produces zero sends, including when Send was already enabled. An explicit Done marker disappearing resets the stable-terminal observation window; earlier stable text cannot be reused to prematurely finish when that marker reappears.

Three local Chromium regressions were each verified to fail with these changes temporarily removed, then pass with the fixes restored. Final full checks: **366 unit tests / 33 files / 1626 assertions**, typecheck/build and **65 Chromium synthetic tests**, all passing. A freshly packed tarball was installed into a separate temporary consumer; all public entry points, seven two-method providers, declarations and offline diagnostics passed `scripts/package-smoke.mjs`. Tool/browser binaries and the tarball remain outside tracked source; no dependency changes were required.

The initial local Chromium launch lacked `libnspr4.so`; supplying the test browser's bundled libraries resolved that environment failure before the successful runs. No live-provider messages were sent, no uncertain scenario was replayed, and no new live-chat acceptance is inferred. No release or merge was performed.

## 2026-12-09 — all prior assistant answers guarded on continuation

The conversation pool now retains an ordered array of hashes for previously accepted final assistant answers, in memory only. Retirement clears this array. Runtime validates the whole visible mapped answer prefix before continuation; the send driver rechecks it after composer input before dispatch and immediately before accepting completion. This detects an older answer being edited while the last answer and count stay unchanged, and same-count thread replacement during input or generation. This is not verification of hidden website state or unmapped user-message DOM.

Three negative Chromium regressions each fail when runtime is temporarily reverted to the prior last-answer-only check; all pass with the fix. A fourth positive regression proves three turns keep the same tab/ID, send only the new user turn and cache the third exact retry without a fourth send. A generation-time mismatch retires the tab, marks the turn uncertain, returns no cached success, and refuses both same-ID and no-ID replays.

Validation: **367 unit tests / 33 files / 1631 assertions**, typecheck/build, **69 full-suite Chromium synthetic tests**, then the four focused history tests again after adding the no-ID replay assertion. A newly packed tarball installed into a separate temporary consumer passed all entry-point/declaration/seven-provider offline smoke checks. No live-provider request was submitted, no new live-chat readiness claim, merge or publication.

## 2026-12-09 — connection, cookie isolation, configuration and SDK bridge

- Cookie import validates before mutation; parser errors can be corrected, but any attempted browser mutation locks out additional files. Both addCookies and subsequent navigation failures are covered, with a safe fresh-profile message and no leaked browser error/cookie value. Confirmation remains blocked after failed import.
- Fresh authorization launch failure removes its new profile and leaves an existing sibling profile intact.
- Reviewed local mappings can replace a default custom picker with native select or vice versa. Explicitly mixed or incomplete mechanisms are rejected, default site definitions remain immutable, and unrelated selectors are preserved.
- Local SDK input is limited to **512,000 UTF-8 bytes**, including streamed Request bodies. Tests cover multibyte Persian input, UTF-8 code points split across chunks, overflow cancellation, pending-read abort and safe HTTP 400 before chatTurn for oversized input.
- Each of the **seven site IDs/origins** now runs the same synthetic browser-confirmation/model-discovery/refresh/two-turn/same-tab/cache regression. All website requests in those tests are intercepted; no Google, cookie entitlement, quota or live chat success is implied.
- The first full Chromium pass exposed a genuine Stop race: count() saw one visible indicator, then isEnabled() waited 30 seconds after it disappeared. Replaced that split read with a single visible-DOM snapshot, including native disabled controls and inherited ARIA state. Added a deterministic regression that fails if the split count path returns.

Final checks: **377 unit tests / 34 files / 1687 assertions**, typecheck/build, **77 Chromium synthetic tests all pass** on the full rerun after the Stop-race fix. Fresh tarball installation/public entry-point/declaration/offline seven-provider smoke passed. Production dependency audit: **zero vulnerabilities**. No live-provider prompt was sent, no uncertain scenario replayed, no PR merge or npm publication.

## 2026-12-09 — OpenCode 2.x streaming input, fail-closed transport and cleanup

The 2.x wrapper previously called `req.text()` before delegating to the bounded local bridge. It now forwards the original body stream directly. Constructing a Request by cloning the previous Request initially failed the cancellation tests under Bun (a tee could keep the original producer alive); forwarding the original stream as the new request body passes in Bun and the Node/Chromium host fixture. Method/body/header overrides and caller signals survive forwarding, including local base-URL rewriting. Missing local loader fetch now returns BROWSER_ONLY_POLICY without invoking SDK/global fetch. A partial host registration failure disposes already-created hooks, and healthy providers can still start.

Five new unit regressions cover missing loader, streamed overflow, overrides/rewrite, pending-read cancellation and partial-registration cleanup. Overflow fixtures have a finite producer ceiling even if a future size guard regresses. One new Node/Chromium integration regression uses the real 2.x setup and browser-only provider against intercepted local fixtures: two turns reuse one account's tab/ID, a second account gets a different ID, switching back retrieves the exact cache without another send, and disconnect returns 401. The previously configured SDK network-fetch spy is never called.

Final validation: **382 unit tests / 34 files / 1710 assertions**, typecheck/build and **78 Chromium synthetic tests all pass**. No live-provider prompt or Google sign-in was attempted. Host fixtures are not an installed-Magpie acceptance claim; site readiness is unchanged.

## 2026-12-09 — English project, typed agent harness and local MCP tools

- Converted five guides/reports to English filenames/content and updated all project-owned links, CLI/UI copy and package metadata. Preserved the chronological live-evidence ledger, including all uncertain dispatch outcomes. Escaped localized website-label/UTF-8 fixtures rather than dropping locale coverage. Added source/report language and local-document-link checks.
- Added a typed BrowserHarness sharing BrowserRuntime, fixed-site configured UUID references, explicit CLI authorization, single-writer atomic connection saves, hashed logical agent scopes, cancellation, at most 32 pending browser operations and awaited idempotent disposal. Unknown sites, credential fields, invalid references and missing profiles fail closed; missing saved profiles are not recreated as guest sessions.
- Added four stdio MCP tools using the standard MCP SDK: sites, actual UI models, text chat and scoped close. Tests use the official in-memory protocol pair for initialization/list/call, cancellation, sanitized errors and the stdio-only production entry. No website HTTP transport, MCP HTTP serving, token collection or model-primary impersonation was introduced.
- Added a Chromium integration through the actual MCP server/harness/runtime: model discovery sends nothing, two agents get distinct conversations, cross-agent conv-ID reuse fails, a follow-up submits only its new turn, exact retry uses cache and scoped close cannot close the other agent's tab. All seven harness identities also have profile-routing coverage; existing seven-site runtime fixtures remain.
- Added an installed-tarball test that starts the actual MCP CLI over stdio and lists its four tools/seven offline site statuses. Strict TypeScript consumer testing found and fixed an existing untyped configuration re-export; the harness declarations now resolve without allowJs/skipLibCheck. CI's runtime-dependency allowlist now explicitly includes only Playwright and the local MCP protocol SDK.

Unit checkpoint: **398 tests / 37 files / 1811 assertions**, typecheck/build and dependency audit pass (zero known production vulnerabilities). The installed package imports, actual MCP stdio process and strict typed consumer pass. Claude Code itself and any specifically named DeepSeek harness are not installed-host acceptance results. The MCP tools support text advice within an agent's own orchestration; they do not provide native website tools or replace Claude Code's primary model. No live-provider prompt, uncertain-turn replay, PR merge or npm publication occurred.

Final full Chromium rerun after the harness shutdown fix: **79 synthetic browser tests pass, zero failures**. These are intercepted local fixtures, not live website acceptance.

## 2026-12-09 — agent-scoped uncertainty and consistent conversation identity

Four new negative unit regressions failed before the fixes: replacement host ID/model replay of an uncertain turn, cross-agent closed-request contamination, shadowed/conflicting identity aliases, and ordinary conv-prefixed host session keys. An additional positive regression preserves completed explicit-ID cache reads after matching uncertainty elsewhere.

Uncertain fingerprints now include agent identity but exclude host key/model; new-key/model attempts fail before context preparation or new tabs. Closed no-ID fingerprints are also agent-scoped. All supplied primary/alias/body IDs are individually checked and must agree. Only the generated conv-v4-UUID format is reserved; normal conv-host-session keys remain valid host namespaces. The runtime records its actual agent scope when marking uncertainty.

A local bridge regression verifies conflicting/shadowed IDs return safe HTTP 400 before chatTurn. A Chromium regression dispatches one synthetic non-completing turn, then attempts new-key/model requests: both are rejected, submission count stays one, and only the catalogue tab remains. No live-provider request was sent or uncertain real scenario replayed.

Final full checks: **404 unit tests / 37 files / 1838 assertions**, typecheck/build and **80 Chromium synthetic tests** passed. Installed-package/MCP/type smoke is rerun for the final package. Website readiness is unchanged; no merge or npm publication.

## 2026-12-09 — queued close cancellation, retained queue bounds and strict configuration

Four regressions were verified to fail before fixes: cancellation omitted by runtime close, cancellation omitted by the harness, malformed selector/override shapes silently merging into defaults, and doctor accepting null site options/echoing malformed values. Shared validation now runs before merging and direct browser construction. Undefined optional values still work; invalid null/array/scalar selectors and falsy browser channels fail closed.

Close cancellation now propagates through MCP/harness to serial queue checks. Unit tests prove an aborted queued close does not execute after a blocker releases; a Chromium regression confirms the actual fixture tab stays open and the next exact follow-up reuses its ID/tab with only one new Send. Once a close has started, it cannot be undone by cancellation.

Runtime queue limits are 32 per profile and 64 across a site runtime. Aborted waiting calls keep their slots until their underlying callback drains, rather than allowing unbounded retained chains. Tests cover abort saturation, skipped cancelled callbacks, independent-profile progress, total capacity and post-drain recovery.

Browser and connection JSON readers now use bounded regular-file reads (128,000 and 32,768 UTF-8 bytes), including preallocation size checks and at most one extra byte for growth detection. Tests cover exact bounds, multibyte overflow, absent/empty files and sanitized rejection of non-regular paths.

Final validation: **413 unit tests / 39 files / 1918 assertions**, typecheck/build and **81 Chromium synthetic tests pass**. Installed-package entry-point, stdio MCP and strict TypeScript smoke are rerun for the final package. No live-provider prompt or uncertain real scenario was replayed. Website readiness remains unchanged; no merge or npm publication.

## 2026-12-09 — pre-merge cross-platform CI correction

The first pushed final-head run passed Linux, synthetic Chromium and installed-package/MCP smoke, but the new launch-cleanup fixture failed on macOS/Windows because its temporary root was not canonicalized. Production intentionally refuses symlinked/noncanonical profile roots. The fixture now resolves its temporary root with realpath, matching the existing profile-isolation fixtures; no production profile safeguard or test was disabled. CI is rerun on the corrected head before merge.

## Completion-plan delivery checkpoint

Added `COMPLETION-PLAN.md` with per-site TODOs, shared live acceptance criteria, installed-host gates, explicit access dependencies and CI-checked delivery steps. README now links the plan and no longer labels English guides as Persian. No production behavior or live readiness flags changed.

Revalidated this documentation head locally: typecheck/build, **413 unit tests / 39 files / 1919 assertions**, **81 intercepted Chromium tests**, separate installed-tarball public imports/real MCP stdio/strict TypeScript consumer and production audit (zero known vulnerabilities) all pass. The extra assertion comes from the documentation-link check for the new Markdown file. No live website prompts, login attempts, retries or fresh public-review workflows were run. Live/installed-client checklist gates remain incomplete.

## Layered picker configuration and native-selection audit

A reproducible configuration defect combined saved native/custom picker types with opposite caller overrides. Added `test/browser/config-merge.test.mjs`: five focused tests initially failed; now all pass, covering both replacement directions across seven site identities, same-type inheritance, incomplete replacement rejection, invalid shadowed saved fields and explicit malformed/mixed overrides. Shared field validation runs before each merge; completeness is still checked only on the final map.

An intercepted Chromium regression covers both configuration replacement directions through real BrowserRuntime discovery, second-model selection, two same-tab/conversation turns and exact cached repeat without a third dispatch. Three more Chromium regressions initially failed: website-reverted native selection, model drift triggered by first-turn input, and model drift triggered by follow-up input. Native selection confirmation and the final pre-Send selection read now reject these cases with zero additional dispatches and without adding an uncertain fingerprint for an unsent turn.

Final local suites pass: **418 unit tests / 40 files / 1996 assertions**, typecheck/build and **85 Chromium synthetic tests**. All fixture network traffic is intercepted. No live website prompt, new login attempt, cancelled-scenario replay or additional public-review workflow was run. Current live mappings and installed-client limitations remain unchanged.

## Actual installed Claude Code stdio health smoke

Installed the pinned npm client `@anthropic-ai/claude-code@2.1.337` into a separate temporary directory with install scripts disabled, using its Linux native optional package executable directly. It is not a project dependency. Actual client commands `--version`, `mcp add --scope local --transport stdio` and `mcp list` succeeded against the separately installed Multiverse tarball; the server reported Connected. Repeated successfully using the reproducible opt-in `scripts/claude-code-smoke.mjs` with an empty disposable project and isolated HOME/client configuration, no inherited credentials, and nonessential client traffic disabled.

No account login, model request, browser launch or live invocation of the website tools was performed. Standard SDK/fixture tests cover tool semantics separately. Do not interpret this health result as primary-model replacement or completed H4b/live-site acceptance. The script is intentionally not part of default CI: it requires an explicit installed client executable and separate consumer path, never downloads a client itself, and sanitizes failures.

Added two portable guard tests for the optional client smoke: explicit arguments and redacted failures, plus refusing a non-Claude executable and removing its disposable project/configuration without running the MCP stub. Final unit/typecheck checkpoint: **420 tests / 41 files / 2014 assertions**, zero failures. The production browser code is unchanged since the full **85 Chromium tests** passed. Installed-package/MCP/TypeScript and actual-client health are checked separately, not inferred from these guard tests.

## Screenshot-reported browser connection flow

Added pending-authorization and helper UI regressions after a report of mapping warnings and repeated fresh browser setup. Before the fix, repeated simultaneous authorization opened eight contexts; switching methods created another flow, and the helper lacked disabled confirmation and a protected cancel endpoint. Four focused new tests failed before implementation (four existing/new cases passed); all now pass. An additional guard covers a stale Connect action after runtime disposal.

The runtime reuses the same pending same-mode flow per instance and releases it after its callback settles, including failed startup. Unmapped labels and confirmation no longer suggest a working chat connection. Helper cancellation requires the original nonce, same-origin empty POST, with GET/foreign-origin/body rejection. No browser interception or profile isolation guard was relaxed.

Final local result: **426 unit tests / 42 files / 2068 assertions**, typecheck/build and **87 synthetic Chromium tests**, zero failures. Two new real Chromium fixture tests exercise the actual local helper forms: duplicate Connect to one setup with zero-send successful discovery; and unmapped disabled confirmation plus cancellation closing only its website context. The production dependency audit reports zero known vulnerabilities. This is not a live Google-login or missing-map fix.

## Recovery controls and pending browser closure

Four focused regressions initially failed: safe recovery controls after a not-ready confirmation, recovery for direct unmapped/missing-cookie confirmation, and automatic cancellation on pending browser/cookie context closure. All pass after adding fixed-message HTML recovery and a close listener scoped to pending authorization. The listener is removed after completion/failure/cancellation. Returning to the same helper uses GET and performs neither reauthorization nor automatic validation. Existing protected confirmation/cancel and single-mutation cookie-import checks remain enforced.

Two actual Chromium fixtures cover the user-visible paths: submit an unready helper form, use Back without another check/window and explicitly confirm once ready; close the real pending website context and observe callback cancellation with zero sends/replacement contexts while the helper context remains open.

Final local validation: **430 unit tests / 42 files / 2098 assertions**, typecheck/build, **89 Chromium synthetic tests** and production dependency audit (zero known vulnerabilities), all pass. No live provider traffic, login, uncertain scenario retry or public-review rerun was used. Missing website mappings are unchanged.

## Historical owner-directed site-map priority checkpoint (before later selector follow-ups)

Added site-map tests before changing defaults: three failed and two passed on the preceding implementation. At this checkpoint Duck.ai retained only its reviewed controls/radio picker, shared with its no-dispatch inspector; AskAI had only its three observed controls. Mapping-policy tests use actual completeness, not empty-object heuristics, so browser/cookie setup guards remain covered. A later Duck.ai assistant-map review and G4F assistant-selector removal changed the current offline readiness set; see READINESS.md and BROWSER-MAPPING.md.

New site-shaped Chromium fixtures use unmodified Gemma production selectors through ten enabled options, delayed Send, separate reasoning/final blocks, an alternate synthetic model, exact same-tab two turns and cache without a third attempt. A broad .chat-markdown history check is rejected. At that checkpoint Duck.ai's partial production map read repeatable enabled options and preserved checked state with zero reselection; normal runtime models/chat were still mapping-blocked. AskAI's noneditable or editable public control never bypassed the absent answer/lifecycle map or clicked Trial/login/Send.

An independent Gemma second-model research runner is tested against an intercepted graphical-DOM fixture for two completed exact marker replies, same tab/ID and completed cache; a 403 fixture stops before any attempt. Unit guards require explicit first-attempt CI opt-in, refuse reruns, forbid old scenario prompts and verify no HTTP/cookie escape hatch. The runner checkpoints conservative possible dispatch before every Send and never automatically retries or falls back. The live run result is separate from these synthetic checks.

Local validation: **436 unit tests / 43 files / 2142 assertions**, typecheck/build and **94 intercepted Chromium tests**, all pass. No missing assistant selector was invented and no generic runtime/UI bypass was added. Full live acceptance flags remain false.

## Independent live Gemma alternate-model result

After local validation, the explicit first-attempt push opt-in ran once on commit `4ff0d2b`: run **48462454104**, job **148865963401**. The actual graphical guest BrowserRuntime discovered ten enabled choices and used a UI identity different from the initial selected choice. It returned exact ORCHID twice, preserved the same tab and conversation ID, and served the completed second request from cache with **two total conservative dispatch attempts**, no third attempt, no final uncertainty and no automatic retry. The check-run annotation records `secondModelGuestFlowPassed: true` while `liveChatVerified: false`. No old scenario, account-login/cookie path or installed host was exercised, and no rerun was requested. This is narrower than full site acceptance but is real website evidence, not fixture evidence.

## Owner completion-criteria audit: catalogue and custom-selection fail-closed corrections

The [per-site completion audit](SEVEN-SITE-COMPLETION-AUDIT.md) distinguishes existing independent CI evidence, owner-reported probes and tests unavailable here. No fresh live website request/research run was made in this pass. No T3 429 retry or old Duck/Gemma scenario replay was performed.

Reproduced six failing intercepted Chromium regressions before their fixes:

1. `missing model picker fails closed instead of advertising an invented current model`;
2. `custom text model drift on composer input refuses first turn before dispatch`;
3. `custom text model drift on composer input refuses follow-up before dispatch`;
4. `custom radio model drift on composer input refuses first turn before dispatch`;
5. `custom radio model drift on composer input refuses follow-up before dispatch`;
6. `attribute-identity picker without observable checked state refuses selection before clicking`.

Discovery now refuses the synthetic current-model fallback; pre-Send verification covers custom as well as native pickers, without reselection; attribute-based selection must have observable checked state. The successful generic attribute fixture was updated to actually expose and update checked state rather than infer success from a click. The narrow Gemma selector and all seven production maps are unchanged.

Final full Chromium result: **99 passed, 0 failed, 0 skipped**. Build/typecheck and **436 unit tests / 43 files / 2143 assertions** pass. These are local intercepted-browser regressions, not new live acceptance of the modified driver. Earlier counts are historical. The audit records the completed expected doctor exit 1, fresh installed-tarball public imports/seven providers/two methods/actual stdio MCP four-tool handshake/strict declarations, zero-vulnerability audit and clean diff check.

## Historical screenshot-driven cookie-loop correction (legacy file-import guard)

This checkpoint predates the current own-site cookie-paste prompt/fallback. At that time, host option two was manual Google and this correction guarded the separate explicit CLI file-import helper; the later section below records the current host cookie-entry behavior. Owner screenshots showed Duck.ai and T3 helpers with BROWSER_MAPPING_REQUIRED, disabled Confirm and an enabled cookie-file form. That is a missing chat map, not evidence of a Google failure or absent session cookies. No screenshot nonce or local URL was copied into project files.

Two new unit regressions were first reproduced failing: an unmapped helper still solicited/applied a cookie upload, and browser-mode copy did not explain its browser-managed session. The helper now hides the file form and refuses both confirmation and import before file parsing/browser mutation when mappingRequired. Cancellation, nonce/origin protection and mapped-site import remain intact. Host instructions no longer ask the user to upload cookies or repeat login in this blocked state; the cookie method label marks it unavailable.

Two new intercepted Chromium tests reproduce Duck.ai/T3 cookie setup with actual helper DOM, disabled confirmation and no file input. A direct upload is refused with zero cookie mutation, zero provider navigation, no models and safe cancellation. The mapped synthetic cookie-import/model-discovery test still passes. This tests the blocker, not live Google login or real account-cookie acquisition. No extractor, personal-profile attachment, cookie export, retry or bypass was implemented.

Validation: npm ci/build/typecheck, **438 unit tests / 43 files / 2185 assertions**, and **101 intercepted Chromium tests**, all passing. All seven liveChatVerified flags and production selectors are unchanged. Earlier suite counts are historical.

## Final-render acceptance race follow-up

Five full BrowserRuntime follow-up regressions were each reproduced failing against the previous DOM driver before restoring the fix:

- Final text changes during the last prior-history read: return only the new terminal/stable text and cache it, never the earlier candidate.
- A second answer column appears during that read: fail closed, do not cache, and prevent uncertain replay under a replacement host key.
- Generation restarts during that read: wait for the observed generation to finish and text to settle again, without another dispatch.
- A mapped error appears during that read: reject rather than returning/caching the stale candidate, and block uncertain replay.
- The only explicit done marker disappears during that read: completion times out with no additional Send or silent replay.

The fixture injects each change at the final history check, after follow-up/pre-Send history checks. Successful cases preserve the same tab/ID and use cache with two total dispatches; failed cases retire the uncertain entry and refuse resubmission. Production selectors and browser access restrictions are unchanged. The last count/text observation is one DOM snapshot, following renewed error/terminal checks; it is not a guarantee against arbitrary hidden state or every later website race.

Validation: npm ci/build/typecheck, **438 unit tests / 43 files / 2185 assertions**, and **106 intercepted Chromium tests**, with zero failures/skips. No live website prompt, account login, cookie import or installed-host acceptance was exercised by these fixtures. Earlier counts above are historical.

## Browser-document access guard follow-up

Six intercepted Chromium regressions initially failed: initial authorization, catalogue navigation and new-conversation navigation each accepted HTTP 403/429 documents with otherwise usable chat-shaped fixture DOM. The shared browser-navigation guard now rejects those statuses before connection/models/New Chat/Send. Reading the same denied catalogue DOM again remains blocked without another navigation; a WeakMap retains only a bounded failure code, not a URL or content.

Two additional Chromium cases exercise post-import 403/429: one explicit synthetic cookie application and one browser document navigation, sanitized access explanation, no successful confirmation, no second-file mutation/navigation, and safe cancellation. Twelve unit tests cover all seven fixed navigation targets, 401/403/429/404/5xx, missing/malformed responses, network/timeouts, bounded host errors, unknown-message rejection and explicit successful-navigation recovery. Legacy navigation mocks now return document status objects rather than void/array lengths.

Final local validation: **450 unit tests / 44 files / 2274 assertions**, build/typecheck, and **114 intercepted Chromium tests**, no failures/skips. Browser fixtures intercept all provider traffic. No live rate-limited site was revisited, no backend requests/bodies/headers are inspected, and no access challenge was bypassed. This is not an automatic monitor for later manual/SPA navigations or a detector of challenges served with HTTP 200. Earlier local counts are historical.

## Historical manual-Google host-method checkpoint (superseded by cookie entry below)

At this intermediate checkpoint, the owner had clarified that option two meant manual Google sign-in, not cookie import. The provider dispatched that entry to a distinct google browser mode. It navigated only to the fixed website root and added manual-only helper instructions, with no Google click/credential handling or cookie-upload endpoint. The older explicit CLI cookie path was not a host entry. Duck.ai/Infinall reported bounded BROWSER_GOOGLE_NOT_AVAILABLE rather than assuming unobserved Google support; other sites were conditional on the website offering it. Missing chat maps still prevented confirmation. DOM confirmation was not Google identity proof. The later current revision replaced this host method with the masked own-site cookie prompt and local-helper fallback documented below.

Five focused unit regressions initially failed before implementation. Coverage checks the replacement label and routing, pending-flow reuse/method conflicts, exact website navigation, unavailable-site refusal, no cookie/password form, no upload endpoint and blocked missing-map confirmation. The intercepted Chromium host-method fixture verifies zero automatic Google clicks and safe cancellation; OpenCode 2 registration and installed-package smoke also check that the second label is manual Google, never cookie import. No actual Google account/login acceptance is claimed.

Final validation for this change: npm ci/build/typecheck, **455 unit tests / 44 files / 2309 assertions**, **115 intercepted Chromium tests**, zero failures/skips. The actual desktop Magpie/Google login remains untested; fixtures prove only the local contract and absence of automatic login/cookie-upload behavior.

## Explicit CLI Google authorization and cleanup

The CLI previously had no --google entry and replaced every connection failure with a generic code. Its help regression was reproduced failing before the change. The command now parses one explicit mode, delegates manual Google to BrowserRuntime and preserves bounded unavailable/access/rate-limit/launch/cancellation errors. Unknown/raw errors remain generic. No automatic fallback, login, retry or model-tool authorization is added.

Twelve command tests cover help, accepted/rejected flags, exact Google routing, no save before confirmation, cancellation, unavailable/access/launch errors, single-attempt saving, cleanup and preservation of an accepted profile. Two intercepted Chromium cases exercise the actual CLI command function with BrowserRuntime: cancellation saves nothing; explicit usable-DOM confirmation saves only site/profile reference; both send zero chat messages and expose no cookie/password form. Fixtures do not establish Google identity or live login acceptance.

Validation: npm ci/build/typecheck; **467 unit tests /45 files /2372 assertions** and **117 intercepted Chromium tests**, zero failures/skips. Actual Google/desktop Magpie acceptance and missing site maps remain unverified.

## Registry commit survives post-write cleanup errors

The CLI cleanup-pending regression was reproduced failing before implementation (12 pass/1 fail after npm ci). The atomic registry writer now returns { cleanupPending } only after rename succeeds; cleanup cannot turn a committed write into an apparent failed save and trigger deletion of its referenced profile. Failed rename/serialization preserves the old registry and original error even if cleanup also fails. Uncertain descriptor close keeps the writer lock; it is not bypassed or retried.

Seven real-temporary-file tests inject close/unlink/rename failures and exercise the actual CLI-to-registry boundary, preservation of old/new references, concurrent writers and redacted output. An additional CLI contract regression verifies a committed save with pending cleanup never deletes its profile. Installed-package strict TypeScript smoke checks ConnectionSaveResult. Full validation: **475 unit tests /46 files /2406 assertions**, **117 intercepted Chromium tests**, build/typecheck successful. These are local persistence tests, not Google or website acceptance.

## Owner revision: host option two is own-site cookie entry

The owner replaced manual Google with cookie-paste, then required inline entry wherever the host supports prompt inputs. The method declares one masked own-site-cookie prompt; the plugin validates it before any browser/profile launch. When a host supplies no prompt value, the same method falls back to a nonce-protected local helper with an empty field. No file picker, Google action or website-browser launch occurs before valid input. Tests cover exactly two host entries, prompt validation, pre-launch refusal, one cookie application/navigation, no second mutation or fallback, pending-flow reuse and cancellation during slow startup. For a missing map, the prompt/fallback field stays enabled as step 1: a valid paste starts the isolated browser for observation, but authorization returns `BROWSER_MAPPING_REQUIRED` and never connects. Browser-mode confirmation and the separate legacy CLI cookie-file path remain blocked while the map is missing. Fixtures do not verify a real account/session or new selectors.

At the earlier cookie-entry checkpoint, **483 unit tests /46 files /2483 assertions** and **118 intercepted Chromium tests** passed. The later inline-prompt implementation is covered by the current full unit suite. Historical manual-Google and disabled-host-field descriptions above are superseded; explicit CLI Google/file compatibility remains separate. No live cookie/session acceptance is claimed.

## Infinall Value-column paste regression

The reproduced problem is format validation, not evidence that a complete token is truncated or expired. Four new assertions failed before the narrow parser/prompt correction. Synthetic segments are accepted only as the screenshot-observed Infinall refresh_token binding. Tests preserve explicit name=value/JSON names, Google/wrong-domain rejection, size limits, no decoding/reflection, unchanged guest-site rejection and informative missing-name guidance for other sites.

The host-to-runtime Chromium test verifies one import before fixed-site navigation, Secure/HttpOnly, no helper URL, no unexpected navigation, no chat sends and no token in the returned local credential. A unit case verifies the real missing-map Infinall path still returns observation/failure rather than claiming connection. Settings and site selector files are unchanged. Build/typecheck and **549 unit tests /50 files /3013 assertions** plus **130 intercepted Chromium tests** pass. Installed-package smoke checks the shipped prompt as well. No real account, cookie/session acceptance or missing-map completion is claimed.

## Model-registry isolation and prototype-key hardening

A mutation regression reproduced a public API defect: `refreshLane()` returned the same model objects held in the last-good cache, while `getModels()` and `snapshot()` also exposed those cached objects. Editing an ID or nested metadata through any returned value could silently corrupt later catalogue reads and stale fallback. The registry now copies model records and their metadata both when caching and when returning results. A follow-up regression also covers prototype-named lane IDs: inherited names such as `toString` are not treated as sources, while an own `__proto__` lane survives `snapshot()` as an ordinary enumerable data key without changing the result's prototype. Error timestamps use the injected clock for deterministic tests.

Latest local validation (6.1 deficiency pass, 2026-12-13): `npm test` passed **324 tests / 34 files / 2141 assertions (18 legacy test files deleted with the direct-HTTP stack)** and `npm run typecheck` passed. The intercepted Chromium suite was rerun here and passed **147 tests / 0 failures** against local fixtures. `npm audit` could not reach its endpoint from this environment, so no fresh audit result is claimed. No provider website, account session, Google login, cookie import or live chat was exercised; live acceptance and incomplete site maps remain unchanged.

## Test-file isolation (2026-12-23)

`npm run test:unit` runs `bun test --isolate` through
`scripts/test-unit.mjs`: every test file gets a fresh global object,
so module-level shared state (per-site runtime coordination, the
global window snapshot/budget) and `process.env` mutations in one
file cannot leak into another. On main without isolation the full
suite flaked (4 failures that each passed alone); tests must still
not assume global emptiness inside a file. `--parallel` implies
`--isolate` in bun (the explicit flag is kept so the isolation
requirement stays visible) and runs files across worker processes:
the suite grew from 191 to 450 files, serial runs no longer fit the
20-minute CI unit-job timeout (jobs were cancelled at the limit),
and a parallel shard measured 3.16x faster than serial with the same
pass count. The worker count is platform-aware: 4 off Windows, 2 on
Windows (never more than the machine's available parallelism). Four
workers fit the Ubuntu CI runners, but on windows-latest they
oversubscribed the runner — process creation and filesystem work are
slower there and many tests spawn Node subprocesses — and the
Windows leg reported 70 failures, many of them bun's default
5-second per-test timeout, while the Ubuntu legs stayed green. Two
Windows workers halve that contention while keeping most of the
parallel speedup; serial would not fit the job timeout. Round 4 at
2 workers still reported 71 Windows failures (714 s): most were
deterministic Windows-only test bugs — `URL.pathname` spawn paths
(`/D:/a/...`), a CRLF checkout breaking exact source-shape pins
(now pinned LF by `.gitattributes`), and setup/uninstall tests
simulating `linux` over real drive-letter temp homes — fixed in
those tests. The remaining spawn/filesystem-heavy classes
legitimately exceed 5 seconds per test on windows-latest even at
2 workers, so the wrapper passes a 30-second default per-test
timeout on Windows only; assertions are unchanged and explicit
per-test budgets still win over the default in bun. Ubuntu keeps
4 workers and bun's 5-second default. Extra arguments forward to
`bun test` (`npm run test:unit -- test/package.test.mjs`, or
`--parallel=N` / `--timeout=N` to override the platform defaults);
`node scripts/test-unit.mjs --dry-run` prints the resolved command
without running it.
