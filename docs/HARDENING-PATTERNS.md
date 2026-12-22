# Hardening patterns — proven browser-agent practice mapped to MaxRouter

Research lane, 2026-12-20. Legitimate projects only: Playwright /
Playwright MCP, browser-use, Stagehand, Skyvern, OpenCode plugins, MCP.
Each pattern is mapped to **adopt / already-have / reject** with the
concrete MaxRouter gap. Three adoptions are implemented (`src/browser/hardening.mjs`, the
third Arena-specific, 2026-12-20 night research); the rest are recorded decisions, not
promises. Nothing here weakens `AGENTS.md`: browser-only, visible UI,
fail closed, no automatic retry/resend/failover, hash-only checkpoints.

## Explicitly rejected, permanently

These are not "patterns to evaluate later". They are out, by policy:

- **arena2api-style protocol replay** — calling a site's private
  backend endpoints with harvested session material instead of the
  visible UI. MaxRouter has no upstream API adapter and must never
  grow one, however reliable such bridges look.
- **CAPTCHA / anti-bot bypass** — solvers, stealth fingerprint
  spoofing, challenge auto-clicking. A challenge pauses for the human
  (`stall.mjs`); that is the whole design.
- **Token harvesting** — extracting OAuth/session tokens from the
  page, storage, or network to authenticate elsewhere.
- **Cookie forwarding / storage-state export** — copying cookies or
  Playwright `storageState` between profiles, machines, or tools.
  Cookies stay inside the isolated local profile; the only cookie
  entry is the user's own explicitly selected own-site paste.
- **Self-healing selectors by model guess** (see Stagehand row):
  a layout change fails closed for a reviewed map update. An LLM
  re-picking "the send button" at runtime is exactly the unreviewed
  click this project forbids.

## Pattern map

| # | Pattern (source) | Verdict | MaxRouter state / concrete gap |
|---|---|---|---|
| 1 | Accessibility snapshot with per-snapshot element refs; stale ref fails instead of acting on the wrong element ([Playwright MCP snapshots](https://playwright.dev/mcp/snapshots)) | **Adopt, reduced** | MaxRouter must not hand page structure to a model to pick clicks, and diagnostics must never carry page text. The safe reduction is a *structural fingerprint + bounded diff* over the already-sanitized sniffer snapshot. **Implemented this lane** (below). Gap closed: two layout failures could not be compared for "same shape or drifted?" without eyeballing JSONL. |
| 2 | Actionability auto-wait: exactly-one, visible, stable (same box two frames), receives-events, enabled, editable, not inert ([Playwright actionability](https://playwright.dev/python/docs/actionability)) | **Already have** | `ui.mjs usableVisible/uniqueVisible` (settle window, usable/dominant duplicate rule, disabled/inert/aria-hidden walk), `clickUIControl` (never force; interception → `BROWSER_CONTROL_OBSTRUCTED`), trial clicks before Enter recovery. Playwright itself re-checks stability/receives-events at click time, so a second pre-check would add latency and false negatives, not safety. Gap: none worth closing; do not add `force` anywhere. |
| 3 | Indexed interactive-element serialization, fresh indices per step, visibility/occlusion pruning ([browser-use indexed DOM, via Pydantic harness](https://pydantic.dev/docs/ai/harness/browser-use/)) | **Reject as control path; adopt pruning idea already present** | Index→click by model choice is unreviewed grounding; indices also stale on reflow. MaxRouter's reviewed selector maps + composer-neighbourhood tiers in `resolveSendControl` are the deterministic equivalent. The pruning half (visible-only, near-composer, bounded 16 buttons) already exists in the sniffer. |
| 4 | `observe()` before `act()`; deterministic replay of a recorded action; schema-validated `extract()` ([Stagehand](https://github.com/browserbase/stagehand)) | **Adopt observe-only; reject self-heal** | Observe = sniffer snapshot + fingerprint/diff (this lane) and picker discovery's read-only completeness proof. Replay = reviewed selector maps are already the recorded deterministic action. `selfHeal` re-inference is rejected (above). Schema-validated extraction already exists for tool arguments (`tool-calls.mjs`) and catalogue rows (`model-identity.mjs`). |
| 5 | Planner / actor / validator split; verifiable success condition; human fallback queue ([Skyvern](https://github.com/Skyvern-AI/skyvern)) | **Already have** | Host plans, runtime acts, dispatch/completion evidence validates (`sendChat` evidence windows, answer-hash history proof, turn-pair alternation). Human fallback = challenge pause + checkpoint + explicit owner switch, never silent failover. Gap: validator verdicts were implicit in error codes — partly closed by the taxonomy (row 7). |
| 6 | Context isolation: one incognito-like context per session; `storageState` to skip login ([Playwright codegen / authenticated state](https://playwright.dev/docs/codegen)) | **Already have, stronger; reject storageState** | One persistent isolated profile per site/account (`profiles.mjs`, `launchPersistentContext`), one window per site, scoped conversation tabs, navigation allowlist (`navigation.mjs`). `storageState` export/import is cookie forwarding — rejected above. `docs/ONE-BROWSER.md` already records why `newContext` seeding was rejected. |
| 7 | Deterministic vs probabilistic failure split; retry only transient, bounded, with enriched context; escalate the rest ([browser-agent error handling](https://twin-browser.com/blog/beyond-basic-retries-advanced-error-handling-for-resilient-ai-browser-agents)) | **Adopt classification; reject automatic retry** | **Implemented this lane**: `classifyFailure` → `deterministic / transient / human-required / uncertain-dispatch` + retry guidance, surfaced additively by `stall.classifyStall`. MaxRouter still never auto-retries: "transient" means an *explicit later attempt* may work, and only when nothing was dispatched. |
| 8 | Idempotency keys on every write; structured outcomes (`ok`, `error_code`, `retryable`); validate in and out ([reliable tool calling](https://www.technologyonthe.net/2026/09/reliable-tool-calling-for-production.html)) | **Adopt outcome shape; idempotency key impossible upstream** | A submitted website turn has no site-honoured idempotency key, so the only safe write policy is exactly-one dispatch + evidence reconciliation — already the design (checkpoint dispatch state, `proveNotDispatched`, never resend uncertain). Structured outcomes exist as bounded `BROWSER_*` codes; the taxonomy adds the missing `retryable`-equivalent without ever setting it true automatically. Gap: host-facing errors could carry `failureClass` — follow-up, needs provider-shape review. |
| 9 | Tool-call parsing: schema contract, validate before execute, return validation error to the model, bounded repair (1–2), then fail ([structured output & tool use](https://engineering-atlas.hogivano.dev/l/ai/structured-output-and-tool-use/)) | **Already have** | Marker envelope + strict JSON/schema validation, `MAX_TOOL_CALL_REPAIRS = 2`, repair prompt states no tool executed, mixed legacy markers are malformed drift, size/depth/node bounds, forbidden keys. Constrained decoding is unavailable — the website model is a chat UI, which is why the marker bridge exists. Gap: none identified beyond live-model proof (L4), which is evidence, not code. |
| 10 | MCP tools: `inputSchema`/`outputSchema`, structured content, tool errors as `isError` results the model can read ([MCP tools spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)) | **Mostly have; small gap** | Local stdio MCP shares `BrowserRuntime`; errors are coded. Gap: MCP results do not yet declare `outputSchema`/`structuredContent` for the bounded status/diagnostic shapes. Safe follow-up because the shapes are already whitelisted — but it changes the host-visible contract, so it needs its own reviewed change, not a research-lane drive-by. |
| 11 | OpenCode plugin hooks: narrowest hook, `tool.execute.before` validation, `permission.ask`, `context.ask()` before permission-boundary work, pass `context.abort` ([OpenCode plugins](https://opencode.ai/v1/docs/plugins/)) | **Already have** | Auth/provider hooks, confirmation flow, abort propagation through UI waits (`signal` threading), agent guards. Gap to verify on the real host (not code-visible here): that every permission-boundary path actually surfaces `context.ask()` in current OpenCode — belongs to the real-host acceptance checklist. |
| 12 | Domain allowlist + sensitive-data placeholders so secrets never enter model context ([browser-use via Pydantic harness](https://pydantic.dev/docs/ai/harness/browser-use/)) | **Already have, stricter** | Fixed eight-site navigation allowlist (DeepSeek Chat added 2026-12-21); cookie text never enters prompts/logs/config; diagnostics are token-allowlisted. Placeholder substitution for credentials is rejected — MaxRouter never types user credentials at all; sign-in is manual in the visible browser. |
| 13 | Wait/stability: hold idle across a window, two consecutive clear reads, settle-then-fail-closed | **Already have** | `waitForIdle` 400 ms hold, challenge clearance needs two clear reads, picker collect stability window, `uniqueVisible` settle. This is the same "one sample is not proof" rule as Playwright's two-frame stability, applied to generation state. |
| 14 | Session/profile templates as typed validated config ([browser-use profile/allowlist](https://pydantic.dev/docs/ai/harness/browser-use/)) | **Already have** | Account registry + profile IDs are UUID-validated, config merge is trust-checked (`config.mjs`, tests). Gap: none. |

## Implemented this lane (`src/browser/hardening.mjs`)

1. **Structural fingerprint + diff** (rows 1/4).
   `structuralFingerprint(snapshot)` hashes the canonical sanitized
   shape — control counts, composer tag/name/editable, near-composer
   buttons as a sorted multiset with 16 px size buckets, challenge
   flag. Stage, code, viewport and button order are excluded, so the
   same layout shape fingerprints identically across failures and a
   1 px reflow does not mint a new identity. Wired into
   `captureStructuralSnapshot` (`snapshot.fingerprint`), the compact
   banner detail (`fp=xxxxxxxx`), and the diagnostics JSONL
   (persisted only when it is 64-char hex; anything else is dropped).
   `diffStructuralSnapshots` returns bounded drift: changed count
   keys, composer/challenge change, added/removed allowlisted button
   labels. Diagnostic identity only — it never selects a control,
   heals a selector, or authorizes a click.
2. **Failure taxonomy** (rows 7/8).
   `classifyFailure(error, { dispatchState })` returns a closed
   `failureClass` + `retryGuidance`. Uncertainty outranks everything
   (including a challenge seen after an uncertain dispatch: reconcile
   first), unknown codes and bogus dispatch states fail closed
   (deterministic / uncertain respectively), transient is only
   claimed pre-dispatch, and `automaticRetry` is hard-coded `false`.
   `stall.classifyStall` surfaces both fields additively; no existing
   field changed meaning.

3. **Locator-proposal quality gate** (row 15, Arena night research).
   `validateLocatorProposal(selectors, { uniqueSlots })` in
   `hardening.mjs`, wired into `evaluateArenaCandidateMapping`
   (`sites.mjs`) as `locator:<slot>:<code>` rejections. It proposes
   nothing, clicks nothing, echoes no selector value, and changes no
   readiness flag: Arena stays unmapped/fail-closed.

Tests: `test/browser/hardening-patterns.test.mjs` (fingerprint
invariance/sensitivity, unsanitized-text exclusion, diff bounds,
diagnostics whitelist, taxonomy table, stall integration, locator
gate shapes/no-echo, Arena candidate gate integration).

## Arena night research (2026-12-20): patterns, blocked alternatives

Arena is the hardest case: signed-in only, dynamic picker, no reviewed
chat map, a Cloudflare 403 already observed on a test network, and
429s on excluded routes. The question researched: what do legitimate
OSS browser-agent / test-simulator projects do that helps Arena
*without* crossing the rejected list above? Verdicts:

| # | Pattern (source) | Verdict for Arena | Why / concrete mapping |
|---|---|---|---|
| 15 | Owner **Pick Locator / codegen**: human hovers/clicks in a headed browser, tool proposes the best locator, prioritizing role/text/test-id ([Playwright codegen](https://playwright.dev/docs/codegen)) | **Adopt, reduced — implemented** | The legitimate alternative when automated mapping is blocked is a human-proposed locator, reviewed offline. `validateLocatorProposal` (`hardening.mjs`) judges proposals and clicks nothing: universal/bare-tag, positional (`nth-*`, first/last-child — order is not identity, Side-by-Side branches included), XPath/text engines (chat text is not a control), opaque `data-model-id`/`data-value`, credential-shaped names/values, build-hashed classes, comma unions on exactly-one slots, and over-long selectors are rejected with slot + closed code only (values never echoed). Wired into `evaluateArenaCandidateMapping`: complete signed-in evidence still cannot pin a fragile locator, and even a clean bundle only becomes `readyForReviewedMapChange`. Codegen's `--save-storage`/`--load-storage`/`--user-data-dir` (everyday profile) halves are **rejected** — that is storage-state/cookie forwarding. |
| 16 | **Deterministic simulator / resettable replica** with state-based grading ([WebArena](https://openreview.net/pdf?id=rmiwIL98uQ)) | **Adopt the principle; already have the shape** | WebArena's lesson is reset-to-known-state + grade end state, not clicks. MaxRouter's equivalent is synthetic fixture pages + observation-only evaluators (`evaluateArenaSideBySideTurn`, switcher/wiring simulated evidence): they prove decision logic offline while Arena is blocked, and are explicitly labelled never-live. Reject building a fake Arena clone that mimics its private protocol, and reject grading a simulator pass as L0–L5 evidence. Gap worth a lane: one shared deterministic Arena-surface simulator fixture (Text/Code/Side-by-Side states incl. Terms, busy/Stop, duplicate labels) so each lane stops hand-rolling page doubles. |
| 17 | **Route mocking / HAR replay** to test without the live site (Playwright `page.route` / `routeFromHAR` family) | **Reject for Arena; adopt only for own fixtures** | Replaying recorded Arena traffic needs a HAR of a signed-in session — headers/cookies/bodies, exactly what the runbook forbids sending or committing — and it rehearses the private protocol, i.e. arena2api by another name. Mocking is legitimate only against MaxRouter's own synthetic fixture pages, where no Arena request exists to record. |
| 18 | **Trace viewer** evidence: DOM snapshots, screenshots, network headers/bodies per action ([Playwright tracing](https://playwright.dev/agent-cli/commands/tracing)) | **Reject as Arena evidence** | A trace of a signed-in Arena session contains the same material as a HAR plus page text and screenshots; it cannot be redacted reliably and must never be sent or committed. The safe reduction already exists: structural fingerprint + bounded diff (row 1), bug-monitor JSONL, inspector label/state JSON. Traces stay allowed only on synthetic fixture runs with no account. |
| 19 | **Vision grounding / screenshot-click** (Skyvern vision loop; browser-use screenshots) ([Skyvern](https://github.com/Skyvern-AI/skyvern)) | **Reject** | Coordinate clicks from a model are unreviewed grounding, worse than selector guessing: no exactly-one proof, no checked-state proof, and screenshots of a signed-in page carry account/chat content into a model. Skyvern's cloud CAPTCHA/anti-bot handling ([Skyvern llms.txt](https://www.skyvern.com/llms.txt)) and "control your own Chrome with all your cookies/logins" mode are likewise rejected outright, however they are marketed. The planner/validator split (row 5) is the only Skyvern idea kept. |
| 20 | **Attach to the owner's everyday Chrome** (CDP `connectOverCDP`, browser-use/Skyvern own-browser modes) | **Reject** | It would hand the plugin the everyday profile — every site's cookies, not Arena's isolated profile — and breaks one-browser/one-window-per-site isolation. The legitimate form (adopted 2026-12-21 after the owner's Arena verification never completed in a Playwright-launched window) is narrower: MaxRouter itself starts the installed Chrome/Edge as an ordinary visible process on its own isolated profile directory, adds only a random loopback DevTools endpoint, and attaches Playwright there. No everyday profile, no fingerprint/user-agent spoofing, no automation-flag-hiding switches, no challenge solving; the human still completes verification and sign-in, and a site refusal is reported, never routed around. |
| 21 | **Cloud/residential browser, proxy or geo rotation** when a network is 403'd (Browserbase/Skyvern cloud) | **Reject** | Moving the session to another IP/browser to get past a block is evasion, and it exports the signed-in session off-machine. A 403 on a test network is inconclusive evidence about that network, not a problem to route around; the alternative is the owner's normal machine/network (runbook Phase A). |
| 22 | **Permission-gated tool execution** in the host ([OpenCode permissions](https://opencode.ai/docs/permissions), [OpenCode plugins](https://opencode.ai/v1/docs/plugins/)) | **Already have; Arena note** | `allow/ask/deny` with ask as the unmatched default is the same fail-closed shape as Arena's explicit-owner-choice rule for Auto/Max Router: no rule, no silent substitution. Arena section/model choice must stay an explicit host-visible choice, never inferred from prompt text alone when a permission-style confirmation is available. |

### When Arena is blocked: the legitimate alternatives, in order

Blocked never means "try a cleverer transport". The alternatives are
evidence routes, and each preserves fail-closed dispatch:

1. **403 / bot wall** → stop that session/network; owner-machine
   manual access in the isolated profile is the only next attempt,
   with fresh authorization. No proxy, cloud browser, fingerprint or
   user-agent change, cookie forwarding, or internal-API fallback.
2. **429** → hard stop; wait for normal access, explicit reconnect
   later. No account/model/network switch to evade the limit.
3. **CAPTCHA / challenge** → human completes the ordinary visible
   check once in the already-open isolated browser, or stops. Never
   a solver, auto-click, or third-party solving service.
4. **Login loop / Terms / quota gate** → owner resolves it visibly
   (manual sign-in, own Terms choice) or the identity stays
   unselectable. No credential automation, no other-account evasion.
5. **Layout drift / unmapped surface** → observe-only capture
   (inspector labels/states, structural fingerprint), owner-proposed
   locators through the row-15 gate, synthetic-fixture regression
   (row 16), then a reviewed map change. No self-healing selector,
   vision click, or model-picked element.
6. **Uncertain dispatch** → reconcile from visible evidence only;
   never resend, and no alternative route replays the turn.

Anything not on this list that promises Arena access — token/cookie
export, private-endpoint replay, HAR/trace sharing, everyday-profile
attach, cloud/proxy relocation, CAPTCHA solving — is the rejected
approach under a new name, and Arena stays unmapped instead.


## Follow-ups worth a reviewed lane (not done here)

- MCP `outputSchema`/`structuredContent` for bounded status shapes (row 10).
- Carry `failureClass`/`retryGuidance` into host-facing provider errors (row 8).
- Compare a fresh sniffer fingerprint against the last recorded one
  per site in `doctor`, so "layout drifted since last failure" is one
  line instead of a manual JSONL diff (rows 1/4).
- One shared deterministic Arena-surface simulator fixture (row 16),
  replacing per-lane hand-rolled page doubles; labelled synthetic,
  never L0–L5 evidence.
- Surface `validateLocatorProposal` in the Arena inspector output, so
  an owner capture packet names fragile proposed locators before a
  maintainer review round-trip (row 15).
