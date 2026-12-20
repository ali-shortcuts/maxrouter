# Hardening patterns — proven browser-agent practice mapped to MaxRouter

Research lane, 2026-12-20. Legitimate projects only: Playwright /
Playwright MCP, browser-use, Stagehand, Skyvern, OpenCode plugins, MCP.
Each pattern is mapped to **adopt / already-have / reject** with the
concrete MaxRouter gap. Two adoptions are implemented in this lane
(`src/browser/hardening.mjs`); the rest are recorded decisions, not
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
| 3 | Indexed interactive-element serialization, fresh indices per step, visibility/occlusion pruning ([browser-use DOM pipeline](https://github.com/x32studio/argus/blob/HEAD/test/topics/open-source-agent-frameworks/records/works_md/browser-use.md)) | **Reject as control path; adopt pruning idea already present** | Index→click by model choice is unreviewed grounding; indices also stale on reflow. MaxRouter's reviewed selector maps + composer-neighbourhood tiers in `resolveSendControl` are the deterministic equivalent. The pruning half (visible-only, near-composer, bounded 16 buttons) already exists in the sniffer. |
| 4 | `observe()` before `act()`; deterministic replay of a recorded action; schema-validated `extract()` ([Stagehand migration guide](https://www.browserbase.com/blog/playwright-to-stagehand-migration)) | **Adopt observe-only; reject self-heal** | Observe = sniffer snapshot + fingerprint/diff (this lane) and picker discovery's read-only completeness proof. Replay = reviewed selector maps are already the recorded deterministic action. `selfHeal` re-inference is rejected (above). Schema-validated extraction already exists for tool arguments (`tool-calls.mjs`) and catalogue rows (`model-identity.mjs`). |
| 5 | Planner / actor / validator split; verifiable success condition; human fallback queue ([Skyvern architecture](https://aitoolguide.ai/blog/vision-browser-agents-vs-dom-automation-2026/)) | **Already have** | Host plans, runtime acts, dispatch/completion evidence validates (`sendChat` evidence windows, answer-hash history proof, turn-pair alternation). Human fallback = challenge pause + checkpoint + explicit owner switch, never silent failover. Gap: validator verdicts were implicit in error codes — partly closed by the taxonomy (row 7). |
| 6 | Context isolation: one incognito-like context per session; `storageState` to skip login ([Playwright contexts](https://qaskills.sh/blog/playwright-browser-contexts-incognito-guide)) | **Already have, stronger; reject storageState** | One persistent isolated profile per site/account (`profiles.mjs`, `launchPersistentContext`), one window per site, scoped conversation tabs, navigation allowlist (`navigation.mjs`). `storageState` export/import is cookie forwarding — rejected above. `docs/ONE-BROWSER.md` already records why `newContext` seeding was rejected. |
| 7 | Deterministic vs probabilistic failure split; retry only transient, bounded, with enriched context; escalate the rest ([browser-agent error handling](https://twin-browser.com/blog/beyond-basic-retries-advanced-error-handling-for-resilient-ai-browser-agents)) | **Adopt classification; reject automatic retry** | **Implemented this lane**: `classifyFailure` → `deterministic / transient / human-required / uncertain-dispatch` + retry guidance, surfaced additively by `stall.classifyStall`. MaxRouter still never auto-retries: "transient" means an *explicit later attempt* may work, and only when nothing was dispatched. |
| 8 | Idempotency keys on every write; structured outcomes (`ok`, `error_code`, `retryable`); validate in and out ([reliable tool calling](https://www.technologyonthe.net/2026/09/reliable-tool-calling-for-production.html)) | **Adopt outcome shape; idempotency key impossible upstream** | A submitted website turn has no site-honoured idempotency key, so the only safe write policy is exactly-one dispatch + evidence reconciliation — already the design (checkpoint dispatch state, `proveNotDispatched`, never resend uncertain). Structured outcomes exist as bounded `BROWSER_*` codes; the taxonomy adds the missing `retryable`-equivalent without ever setting it true automatically. Gap: host-facing errors could carry `failureClass` — follow-up, needs provider-shape review. |
| 9 | Tool-call parsing: schema contract, validate before execute, return validation error to the model, bounded repair (1–2), then fail ([structured output & tool use](https://engineering-atlas.hogivano.dev/l/ai/structured-output-and-tool-use/)) | **Already have** | Marker envelope + strict JSON/schema validation, `MAX_TOOL_CALL_REPAIRS = 2`, repair prompt states no tool executed, mixed legacy markers are malformed drift, size/depth/node bounds, forbidden keys. Constrained decoding is unavailable — the website model is a chat UI, which is why the marker bridge exists. Gap: none identified beyond live-model proof (L4), which is evidence, not code. |
| 10 | MCP tools: `inputSchema`/`outputSchema`, structured content, tool errors as `isError` results the model can read ([MCP tools spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)) | **Mostly have; small gap** | Local stdio MCP shares `BrowserRuntime`; errors are coded. Gap: MCP results do not yet declare `outputSchema`/`structuredContent` for the bounded status/diagnostic shapes. Safe follow-up because the shapes are already whitelisted — but it changes the host-visible contract, so it needs its own reviewed change, not a research-lane drive-by. |
| 11 | OpenCode plugin hooks: narrowest hook, `tool.execute.before` validation, `permission.ask`, `context.ask()` before permission-boundary work, pass `context.abort` ([OpenCode plugins](https://opencode.ai/v1/docs/plugins/)) | **Already have** | Auth/provider hooks, confirmation flow, abort propagation through UI waits (`signal` threading), agent guards. Gap to verify on the real host (not code-visible here): that every permission-boundary path actually surfaces `context.ask()` in current OpenCode — belongs to the real-host acceptance checklist. |
| 12 | Domain allowlist + sensitive-data placeholders so secrets never enter model context ([browser-use via Pydantic harness](https://pydantic.dev/docs/ai/harness/browser-use/)) | **Already have, stricter** | Fixed seven-site navigation allowlist; cookie text never enters prompts/logs/config; diagnostics are token-allowlisted. Placeholder substitution for credentials is rejected — MaxRouter never types user credentials at all; sign-in is manual in the visible browser. |
| 13 | Wait/stability: hold idle across a window, two consecutive clear reads, settle-then-fail-closed | **Already have** | `waitForIdle` 400 ms hold, challenge clearance needs two clear reads, picker collect stability window, `uniqueVisible` settle. This is the same "one sample is not proof" rule as Playwright's two-frame stability, applied to generation state. |
| 14 | Session/profile templates as typed validated config ([browser-use browser settings](https://github.com/baltbinks/browser-use/blob/HEAD/docs/customize/browser-settings.mdx)) | **Already have** | Account registry + profile IDs are UUID-validated, config merge is trust-checked (`config.mjs`, tests). Gap: none. |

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

Tests: `test/browser/hardening-patterns.test.mjs` (fingerprint
invariance/sensitivity, unsanitized-text exclusion, diff bounds,
diagnostics whitelist, taxonomy table, stall integration).

## Follow-ups worth a reviewed lane (not done here)

- MCP `outputSchema`/`structuredContent` for bounded status shapes (row 10).
- Carry `failureClass`/`retryGuidance` into host-facing provider errors (row 8).
- Compare a fresh sniffer fingerprint against the last recorded one
  per site in `doctor`, so "layout drifted since last failure" is one
  line instead of a manual JSONL diff (rows 1/4).
