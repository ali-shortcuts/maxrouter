# MaxRouter — seven-site browser bridge for Magpie / OpenCode

**Current version: 0.3** · Browser-only · No API keys · No direct-HTTP fallback

MaxRouter connects Magpie / OpenCode to seven AI chat websites through a
**visible local browser window**. Every model list, message and answer goes
through the website's own user interface, exactly as a person would use it.
There is no official-API adapter, no API-key method, no protocol replay and no
hidden transport: if the website UI cannot do it, the plugin does not do it.

## The seven sites

| Site | Access | Status |
| --- | --- | --- |
| Duck.ai | Guest, no account needed | Reviewed offline chat map; 2026-12-19 probe: picker 10 radios / 6 enabled, Send label drifts to Ask after typing, one turn stalled 90 s with assistant count 0 — live reply/continuation/cache acceptance still pending |
| Gemma AI | Guest, no account needed | Reviewed map (2026-12-19 re-confirmed: 23 picker items, 13 Upgrade-tagged and excluded); two-turn guest runtime flows verified; installed-host/login acceptance pending |
| G4F Chat | Guest-capable | Map incomplete — fails closed. 2026-12-19: page structure changed (`section.chat-body`, `div.message > div.assistant`/`div.user`, provider `div`) but 0 enabled models, and one dispatch produced two assistant error messages (fallback), so no reviewed map is claimed |
| AskAI.free | — | No map — fails closed; 2026-12-19 probe again found no guest chat |
| T3 Chat | Sign-in | Map incomplete — fails closed; 2026-12-19 probe stopped at an HTTP 429 checkpoint, not retried |
| Infinall | Sign-in | No chat map yet — cookie step 1 opens the signed-in page for mapping. 2026-12-19: email field and a Google GSI element were present in the DOM but not visibly rendered, so no Google route is claimed |
| Arena | Sign-in | No chat map yet — cookie step 1 opens the signed-in page for mapping. Mode/modality evidence only (see below); 2026-12-19 probe stopped at Cloudflare HTTP 403 |

These are **not seven live-verified integrations**: two guest sites have
complete maps, five fail closed until reviewed maps exist. Only models that
are actually selectable in the site's UI are advertised.
Disabled or Upgrade-tagged choices are never presented as usable models, and
model names, limits or prices are never invented. A site with an incomplete
map never sends chat; it fails closed with a precise diagnostic instead of
guessing selectors. Full per-site evidence: [docs/READINESS.md](docs/READINESS.md)
and [docs/SEVEN-SITE-COMPLETION-AUDIT.md](docs/SEVEN-SITE-COMPLETION-AUDIT.md). The public Arena Mode/Modality/model-label snapshot is [here](docs/ARENA-PUBLIC-CATALOGUE.md); it is not a chat-readiness claim.

## Arena: owner-local read-only menu inspection

For an optional local inspection of your own Arena account, run `npm run inspect:arena` from the package checkout. It opens a fresh isolated browser so you can sign in manually and open Arena's Mode, Modality or Model menu yourself. Capture each surface with `view direct`, `view text`, `view side`, `view agent`, `view code`, `view image`, `view video` or `view search`; these are one-shot navigations, and any HTTP 429, challenge or access error is a stop condition with no retry. `summary` then prints a per-surface inventory and a deduplicated label index across the latest capture for each surface. Earlier captures remain in the history but are not merged into the current catalogue, because Arena's menu changes between views/sessions. `clear` resets the in-memory captures. The inspector only reads visible menu labels/states; it never clicks, selects, sends, uploads, reads chat text, or exports credentials/cookies. Its temporary profile is removed on exit. This gathers UI catalogue evidence only; it does not make Arena chat-ready, reveal backend IDs, or turn Agent Mode's hidden orchestrator into a selectable model. For the full owner procedure — manual sign-in capture for Chat + Text, Chat + Code and Side-by-Side, the L0–L5 evidence bar, `MaxRouter` label proof, 403/429/challenge stop rules, and what evidence to send or never send — follow [docs/ARENA-RUNBOOK.md](docs/ARENA-RUNBOOK.md). Token harvesting, cookie forwarding and direct internal-API (arena2api-style) access are rejected there and by project policy; Arena stays fail-closed with `liveChatVerified=false` until a reviewed map and live evidence exist.

## Install (Magpie)

Install from GitHub — **rename pending:** the GitHub repository is still
`ali-shortcuts/opencode-multiverse-auth`; renaming it to
`ali-shortcuts/maxrouter` is a pending owner/parent action, so the target
install string below does not resolve yet. Until the rename lands, install
from the current repository name or a local checkout/tarball:

```text
github:ali-shortcuts/maxrouter
```

Equivalently, from a local checkout or extracted release tarball:

```sh
magpie plugin add /absolute/path/to/package
```

Then restart Magpie. Updates arrive through Magpie's **Update** button: every
merged upgrade bumps the two-number version (0.2 → 0.3 → …) and is published
as a GitHub release. If you still have an old 6.x install, remove it once and
reinstall from the string above; after that, Update works normally.
Remove those connections from the old install before reconnecting sites, so
no stale registration survives the upgrade.

## Renamed from Multiverse Auth (compatibility)

This project was formerly **Multiverse Auth** (`opencode-multiverse-auth`).
The display name and local package name are now **MaxRouter** / `maxrouter`,
and the target install string is `github:ali-shortcuts/maxrouter`. Two
rename steps are **not done yet**: the GitHub repository rename is pending
(see Install above), and the package is **not published to npm** — a
registry lookup for `maxrouter` returned HTTP 404 on 2026-12-19, meaning
the name was unclaimed at check time, not reserved or guaranteed. Do not
`npm install maxrouter` expecting this project. Existing installs keep
working without losing profiles, cookies or settings:

- **Config directory:** reads merge `~/.config/opencode-multiverse-auth`
  under the new `~/.config/maxrouter` (new wins per site); writes go to
  the new directory only, carrying saved connection references over.
  `MAXROUTER_CONFIG_DIR` supersedes `MULTIVERSE_CONFIG_DIR` (either pins
  the directory; the new name wins if both are set).
- **Browser profiles:** `MAXROUTER_BROWSER_DIR` supersedes
  `MULTIVERSE_BROWSER_DIR`. An existing
  `~/.local/share/opencode-multiverse-auth/browser` profile root keeps
  being used in place until a `~/.local/share/maxrouter/browser` root
  exists, so signed-in sessions are never moved under a running browser.
- **Provider routes (DeepSeek Harness):** `maxrouter-<site>` is primary;
  `multiverse-<site>` remains an accepted alias. Registering both aliases
  of one site is rejected. Switching alias starts a new scoped
  conversation; histories are never mixed.
- **MCP tools:** `maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`,
  `maxrouter_close_conversation`, `maxrouter_model_test` and
  `maxrouter_status` are primary; the six `multiverse_*` names remain
  registered aliases with identical schemas.
- **Binaries:** `maxrouter`, `maxrouter-doctor` and `maxrouter-mcp` are
  primary; `opencode-multiverse-auth`, `opencode-multiverse-auth-doctor`
  and `opencode-multiverse-mcp` remain working aliases, as do the old
  `bin/opencode-multiverse-auth.mjs` and `bin/multiverse-mcp.mjs` paths.
- **Tool-call marker:** prompts now instruct `[[MAXROUTER_TOOL_CALL]]`;
  the parser still accepts an exact legacy `[[MULTIVERSE_TOOL_CALL]]`
  envelope so in-flight conversations keep working. Mixed marker pairs
  are malformed and never execute.
- **Error codes:** the brand-neutral `BROWSER_*` / `COOKIE_IMPORT_*` codes
  are unchanged. The DeepSeek Harness wrapper prefix changed from
  `MULTIVERSE_<code>` to `MAXROUTER_<code>`; update any log matching.
- **Plugin identity:** the OpenCode/Magpie plugin id follows the package
  name (`maxrouter`), so remove the old registration once and reinstall
  from the new string instead of loading both copies. Site provider IDs
  (`duckai`, `gemma`, …) are unchanged.
- **Conversation/agent headers:** `x-maxrouter-conversation-id` and
  `x-maxrouter-agent-scope` are the only spellings emitted (set/stripped
  by the OpenCode and OpenCode 2.x hooks, and the conversation header on
  responses). The legacy `x-multiverse-conversation-id` and
  `x-multiverse-agent-scope` spellings remain accepted on read for
  in-flight conversations and legacy hosts, never emitted. When both
  spellings are present they must agree exactly — neither takes
  precedence, and a disagreeing, invalid or empty alias fails with
  `BROWSER_INVALID_CONVERSATION` instead of hiding behind a valid
  counterpart (agreement also spans `x-opencode-session` and body
  `conversation_id`). Emit paths strip both spellings, any casing,
  before setting the MaxRouter spelling, so a stale or spoofed legacy
  value never rides alongside the fresh identity.
- **Legacy-only internal names (deliberate decision, no MaxRouter alias):**
  a few identifiers were intentionally **not** renamed and have no
  `maxrouter`/`MAXROUTER_` counterpart, because both ends of each are this
  package (or an in-flight conversation/snapshot), so a cosmetic alias
  would add a second spelling to keep consistent without helping any
  existing install. External tooling must match these exact legacy
  strings; do not substitute a guessed MaxRouter form:
  - Dummy provider base `https://multiverse-browser.invalid/v1`. It is a
    placeholder identity that is never resolved or fetched; changing it
    would break saved host configuration and fetch interception that match
    on it, so there is no `maxrouter-browser.invalid` alias.
  - Tool-result chunk markers are the exception where a MaxRouter alias
    was safe to add: chunk prompts now instruct
    `[[MAXROUTER_TOOL_RESULT_ACK]]` and
    `[[MAXROUTER_TOOL_RESULT_MISSING]]`, and the exact legacy
    `[[MULTIVERSE_TOOL_RESULT_ACK]]` / `[[MULTIVERSE_TOOL_RESULT_MISSING]]`
    forms remain dual-accepted so in-flight chunked deliveries already in
    a site's history keep working. A model must echo the instructed marker
    verbatim; only these exact spellings are recognised.
  - Inspector output format tags `multiverse-arena-model-inventory-v1`,
    `multiverse-arena-menu-snapshot-v1` and `multiverse-controls-v2`.
    These tag local inspection snapshots; renaming a tag would break
    snapshot consumers and imply a schema change where none occurred, so
    they change only with a real schema-version bump.

Requirements: Windows 10/11, Node.js 20+, a local graphical desktop, and
installed Chrome or Edge. The package depends on `playwright-core` and does
**not** download a browser at install time. macOS and Linux are not supported.
Step-by-step guide: [docs/INSTALL-MAGPIE.md](docs/INSTALL-MAGPIE.md).

## Use Duck.ai, Gemma and other site models as OpenCode coding models

**OpenCode 2.x provider mode (experimental):** load this package as an OpenCode plugin. The site model receives the host's OpenAI-compatible function-tool schemas; when it requests a local operation, this bridge returns a standard assistant `tool_calls` response. OpenCode—not this browser plugin—executes its own file, search, edit and shell tools under the workspace and permission rules you configured. The result is returned to the site model as untrusted tool output so it can continue. This is a guarded text-marker bridge, not native function calling provided by the website: a site model can fail to follow the marker format. Calls are sequential (one at a time); parallel tool calls are not supported.

**Sampling and output controls are accepted and ignored on the
OpenCode/Magpie face:** `temperature`, `top_p`, `max_tokens`,
`max_completion_tokens`, `response_format`, `seed` and `stop` may be sent
by the host, but the website UI cannot honour them, so they have **no
effect** — the website decides sampling and reply length, a `max_tokens`
value does not cap the reply, and `temperature` does not make answers more
or less deterministic. They are ignored rather than rejected because
standard host probes send them unconditionally (Magpie's **Test models**
probe always sends `max_tokens: 16`; rejecting it would fail every model
test although discovery worked). Do not rely on these settings for cost,
length or reproducibility control on this face. (The DeepSeek Harness
adapter differs: it rejects its sampling controls explicitly with
`UNSUPPORTED_OPTION`. Requesting more than one response, `n` other than 1,
is still rejected here.)

See [the OpenCode provider setup](docs/INSTALL-OPENCODE.md#mode-a-opencode-provider-plugin) and [the local plugin config example](examples/opencode-provider.jsonc).

**DeepSeek Harness native provider mode (experimental):** load `integrations/deepseek-harness/index.ts`. It registers seven routes: `maxrouter-duckai`, `maxrouter-g4f`, `maxrouter-askai`, `maxrouter-t3-chat`, `maxrouter-gemma`, `maxrouter-infinall` and `maxrouter-arena`. Each route discovers only the models exposed by its connected, reviewed UI map; at this revision Duck.ai and Gemma are selectable, while the other five fail closed with an empty model list. The adapter maps one site text-marker tool request to a DSH-native tool-call block, then DSH executes its own local tools. The website boundary is sequential, text-only and buffered (not token streaming); installed-DSH acceptance remains open. For file read/write/edit/patch, glob/grep, sandboxed PowerShell, background jobs/polling, todos and subagents, apply [the complete Windows coding-agent profile patch overlay](examples/deepseek-harness-coding.cordis.yml) to the active DSH profile (canonical rows only; it must not duplicate mounts already present in the profile). Its spawn subagent can discover and select a different child model from the routes explicitly authorized in the DSH Host's Subagent model-selection settings. See [DSH provider setup](docs/INSTALL-DEEPSEEK-HARNESS.md#native-provider-mode-experimental).

**Tool-calling and stall resilience (2026-12-19 round, fixture-proven, not live acceptance):** the text-marker bridge now classifies malformed tool requests and allows at most two bounded repair rounds, with precise failure codes (for example `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_SCHEMA_INVALID`); tool arguments are bounded at 128 KB and tool schemas at 96 KB, and tool results are nonce-framed as untrusted data. The repair loop lives in the shared runtime, so the OpenCode, DeepSeek Harness and local MCP paths all exercise it. A turn-pair mechanism (strict user/assistant alternation proof before counting answers) is wired as an opt-in selector mode (`turnMode: "turn-pair"`) and proven in fixtures only — no production site map enables it; G4F still fails closed, and Duck.ai multi-turn still fails precisely rather than guessing. Stall handling is wired into the runtime: read-only preflight checks before dispatch, durable hash-only checkpoints for keyed/agent turns, pause/resume across a human-solved challenge or re-login, and explicit-only provider switching — never an automatic retry, failover or model substitution. Arena mode evidence is limited to what was observed: Mode Chat/Agent and modalities Text/Code/Auto/Image/Web Search/Video. Battle and Max modes are **not** in the evidence, and `MaxRouter` is a model label, not a mode.

**OpenCode 2.6.4 real-host proof (fixture model, not a live website):** on 2026-12-19 the adapter was exercised in a real OpenCode 2.6.4 install (temporary home) with a scripted site-model double: plugin load via the `./server` entrypoint, all seven providers connecting and listing models, a full `read`/`edit`/`write` tool loop executed by OpenCode in a temporary workspace, sequential multi-step calls, error tool results, malformed/parallel marker refusals, a 60 KB write, Persian/Unicode content, two agents with separate conversation scopes, and stall-error continuation in the same session across a host restart. That proves the host contract only; an installed OpenCode session reading/editing a file through a real Duck.ai or Gemma model is still not accepted, and all `liveChatVerified` flags remain false.

**Wired agent mechanisms (fixture/synthetic evidence, not live acceptance):** scoped model identity v2 is in discovery — models are emitted as `ui2-…` IDs binding site/mode/modality/provider/exact UI value, router labels such as Arena's `MaxRouter` are listed but flagged `kind: "router"` (never a named backend model), and a stored legacy `ui-…` ID migrates only through a unique live catalogue match, otherwise it fails closed with no substitution. The tiered model-test protocol (L0 Listed → L1 Selectable → L2 Answers → L3 Continues → L4 Tool marker → L5 Coding loop, fresh-nonce evidence, no tier skipping) is wired through the harness/MCP `maxrouter_model_test`: the default run is dispatch-free (`upTo` L1), L2+ explicitly opts into probe turns, claims expire and live in memory unless the host persists them, and L5 stays blocked/unproven unless the host supplies its own coding-loop probe — it is never faked. Advertised `tool_call` follows only a validated, unexpired L4+ claim for that exact identity; untested, L3-or-below, expired or forged/inconsistent flags read as untested with `tool_call: false`. Long-session compaction rollover is wired in the runtime but only on explicit host request (`compaction_summary` + `compaction_explicit: true`; no summary is invented, otherwise the bounds refusal stands), and oversized tool results are delivered by ordered chunk parts with exact acknowledgements or an explicit verified spill descriptor (never silent truncation). Host reachability is narrower than the runtime mechanism, and reaudit **R6 (chunk-ack/spill host wiring) and R7 (compaction host wiring) remain open** on exactly that point: chunk-ack delivery itself is automatic inside the runtime on every tool-continuation path that reaches it (provider/OpenCode primary, harness/MCP chat with tools, DSH adapter), but a spill descriptor (`spill` / `spill_summary` / `spill_read_tool`, or a tool-message `spill`) and the compaction fields only reach the runtime when a host puts them in the provider primary request body (passed through whole) or, for message-level `spill` only, in a direct harness tool message — standard Magpie/OpenCode generates none of these fields, OpenCode's auxiliary compaction request fails closed instead of becoming a website turn, and the harness top-level allowlist, the MCP `maxrouter_chat` schema and the DSH adapter expose no spill/compaction fields at all (DSH core's spill locator text and a DSH summary in presented history pass through as ordinary message text, not as a verified descriptor or a rollover). Beyond chunking bounds on those hosts the result still fails pre-dispatch with `BROWSER_TOOL_RESULT_SPILL_REQUIRED`, and an over-bound history still gets the bounds refusal. Agent loop/prose/marker-drift/deep-schema guards observe tool turns and **fail closed**: a guard exception, malformed decision or unprovable schema keyword (`$ref`, `format`, …) refuses with a precise code (`BROWSER_AGENT_GUARD_INVALID_INPUT` / `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`) instead of handing the call to the host. Stall/checkpoint/preflight handling is likewise wired (above). Honest limits: identity proves only the observed UI row in its scope, not the backend model or account; chunk parts are real website turns that enter the site's history/quota; guards are heuristic, run only when tools are enabled, and keep in-memory state a restart loses; none of this promotes any site — five maps still fail closed and all `liveChatVerified` flags remain false.

**MCP companion mode:** connect the local MCP server for `maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`, `maxrouter_close_conversation`, `maxrouter_model_test` and `maxrouter_status` (the `multiverse_*` aliases remain registered). It exposes site answers as tools to a separate primary model. The official DSH MCP-client setup remains in [the DSH guide](docs/INSTALL-DEEPSEEK-HARNESS.md#mcp-companion-mode).

## Connect a site

Each site has exactly two connection methods:

1. **Connect website** — opens an isolated browser profile. Guest sites
   (Duck.ai, Gemma) work immediately. For sign-in sites you use the website's
   own visible sign-in (including its Google button) yourself; the plugin
   never asks for or automates your password.
2. **Paste own-site cookie** — a masked prompt (or a nonce-protected local
   helper) accepts a cookie for that one site only. Cookies stay in the
   isolated local profile; they are never stored in host config or logs,
   never exported, and never sent off your machine. For a site without a
   reviewed chat map, a valid paste is step 1 only: it opens your signed-in
   page so the map can be captured, and chat stays disabled
   (`BROWSER_MAPPING_REQUIRED`) until the map is reviewed. Every rejection names the exact problem (wrong site, missing
   cookie name, malformed value, expired shape).

Never paste a cookie or token into a chat, an issue, or a commit. The masked
prompt inside the plugin is the only place a cookie belongs.

A site can hold several accounts, each with its own isolated profile,
label, models and readiness; your existing connection becomes
**Account 1** in place, keeping its route and sign-in. Doctor/status
name the account label and the exact next step per account, and never
show an email address or cookie value. See
[docs/ACCOUNTS.md](docs/ACCOUNTS.md) for add/remove/rename/enable/
disable and the host/MCP naming design. The account registry and
doctor/status projection are implemented and tested; wiring account
selection into every host surface is still integration work, so a host
that does not yet show the account actions still uses Account 1 only.
Likewise the one-browser/one-window-per-site model in
[docs/ONE-BROWSER.md](docs/ONE-BROWSER.md) is implemented and tested,
and runtime context acquisition is planner-gated (one open profile
per site, bounded open site windows with idle eviction, switch
blocked by live work, idle window cleanup); the account-card tab,
in-window tab caps and doctor/status wiring are still integration
work.

## Model tests

The host **Test models** probes below are the existing keyless fresh-start
probes. The tiered L0–L5 protocol described above is separate and wired
through the harness/MCP `maxrouter_model_test` tool (dispatch-free to L1 by
default; L2+ sends probe turns only on explicit opt-in). A model holds an
L-tier claim only from a completed, unexpired run for its exact identity;
discovery alone claims no tier, and `tool_call` is advertised only at
validated L4+. No live model is claimed at any tier by this document.

**Test models** probes run on bounded parallel tabs (up to 4) inside the
plugin's own isolated browser window — a new tab in that same browser, never
your everyday Chrome or profile — so slow generation cannot burn queued
probes' host timeouts before dispatch. Each probe selects its exact model,
sends once, and waits for completion on its own tab. Pressing Test again
starts fresh probes instead of failing. Keep the plugin browser window open
during tests. If the connected tab closes but a completed or provably
undispatched warm probe remains on the same site in that isolated profile, the
plugin may promote that existing tab as its anchor; it never opens a replacement
window for this recovery. With no safe same-origin tab, reconnect first — the
plugin reports `BROWSER_SESSION_TAB_CLOSED` instead of silently relaunching.
Uncertain-turn evidence tabs are never promoted or replayed.

## Conversations

Each local conversation gets a scoped, stable ID. Its tab is reused only for
exact history/model/account continuations; only the new turn is sent, so an
agent session keeps its memory in the same chat instead of opening a new chat
per request. Keyed/agent turns stay serial on their conversation tab; only
keyless fresh-start probes (model tests) use parallel tabs. Uncertain turns are never replayed, a
submitted message is never auto-retried, and the selected model is never
silently changed. Keyed/agent turns also persist a durable hash-only
checkpoint (including a bounded internal-phase marker for chunk-ack/repair
turns), so after a host restart the exact presented history can be verified
and a landed internal ack/repair answer fails closed instead of being served
as the final answer or resent; a checkpoint never resurrects a website
thread or tab. Details: [docs/SESSIONS.md](docs/SESSIONS.md).

## CAPTCHA behaviour

The plugin **never solves or bypasses a CAPTCHA** or any anti-bot check. If a
site shows one, the plugin detects it, pauses with a precise
`BROWSER_CAPTCHA_REQUIRED` diagnostic, and waits: you solve it in the
already-open browser window (usually a few seconds). A pre-dispatch pause
resumes in-call once the challenge clears; a durable keyed/agent turn that
paused at its checkpoint instead reports a resumable stall and continues
only when you send the same turn again in the same session — it is never
resent automatically. Nothing is dispatched while a challenge is
present, and a persistent challenge fails precisely instead of stalling.

## Configuration

Optional `~/.config/maxrouter/browser.json` (or
`MAXROUTER_CONFIG_DIR`). Only the seven fixed site IDs are allowed; options
are restricted to `selectors`, `channel`, `executablePath`, `timeoutMs`,
`maxConversations` and `conversationIdleMs`. There is no configurable upstream
URL, key, headers, proxy or solver. Config trust is enforced at read time
for both the current and legacy `browser.json`: a symlinked file/directory,
another owner's file, or a world-writable file/directory is refused with
`BROWSER_CONFIG_UNTRUSTED` and nothing from it is honored (no path or value
is echoed); group-writable config is honored but warned about by `doctor`,
and a foreign-owned or world-writable `executablePath` target is refused
instead of run. On Windows, ACLs are not verified (symlinks still are), so
keep the config owner-only yourself. See
[examples/browser.json](examples/browser.json) and
[docs/BROWSER-MAPPING.md](docs/BROWSER-MAPPING.md).

## Diagnostics

```sh
node bin/maxrouter.mjs doctor
node bin/maxrouter.mjs bugs export
node bin/maxrouter.mjs inspect duckai
```

`doctor` reports each site's map state with precise codes, including a per-site `mappingReport` derived from the declared `SITE_SURFACES` inventory, so missing surfaces are named rather than implied. It also surfaces the bug monitor (`diagnostics/maxrouter-bugs.jsonl` + `maxrouter-bugs-summary.json`): bounded, allowlist-only connect/discovery/chat/tool-loop/Arena events with stage, timing, model identity, error code, structural fingerprint and retry/resend safety — never prompt/reply content or credentials. `bugs export` rewrites the summary JSON for support (see [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md)). `inspect` opens a
temporary isolated profile for selector mapping and deletes it on exit; never
use real conversations while mapping.

Arena failures are recorded automatically in the local bug monitor
`~/.local/share/maxrouter/browser/diagnostics/maxrouter-bugs.jsonl` (the one canonical
JSONL monitor, schema 1, capped and deduped): structured
site/step/section/model-label/timing/error-class/page-fingerprint/outcome
events for connect, Google-path, cookie, inspector, routing and
section-switch stages — for example a Cloudflare HTTP 403 before Continue
with Google. No credentials, cookies, personal data or prompt/page content
are recorded, and nothing is uploaded. Send that file complete with an
Arena bug report; see [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md).

## Testing

The plugin ships with a **bug-hunter layer** that runs in `npm test`:
seeded invariant/fuzz batteries over every parser, validator and state
machine, a counted matrix of **7,081 cases**, end-to-end host-path contracts
(Magpie → provider → validation → routing → browser seam → response shape),
and agent-coding scenarios (very large code payloads, hundreds of parameters,
long code answers, multi-turn exactness) — **over 11,000 executed cases**,
deterministic and fast. Intercepted-Chromium fixtures
(`npm run test:browser`) prove the browser layer against synthetic site UIs,
including async New Chat transitions, stalls, mid-sequence tab closure, model
drift and CAPTCHA pause/resume. Fixture evidence is never presented as live
acceptance. Known lane count from the 2026-12-19 round: the suite grew from
466 to 531 passing tests with 3 skipped at the lane-2B checkpoint.
**Final counts (2026-12-20, post-0.2 integration):** build and typecheck pass; `npm test`: **1348 passed, 3 skipped, 0 failed** (1351 tests, 92044 expects, 92 files); `npm pack --dry-run` listed 91 files for the v0.2 tarball (attached to the release as `maxrouter-0.2.tgz`); doctor `ok: false`, **2/7 ready**; targeted real-Chromium `ui.node` G4F catalogue tests pass (2 executed; full browser suite not run locally — CI runs the full synthetic Chromium suite).
Acceptance scripts: `npm run acceptance:opencode`
(`scripts/opencode-acceptance.mjs`, real installed OpenCode against a
scripted site-model double in a throwaway package copy — host contract only,
no live website; `--load-only` reports model/tool checks as SKIP) and
`node scripts/dsh-acceptance.mjs` (offline overlay/route-gate checks; a run
with SKIPs is never installed-DSH acceptance, and `--strict` fails on SKIP).
Neither script is live-site or installed-host acceptance for a real model.
Live status per site is recorded honestly in
[docs/READINESS.md](docs/READINESS.md). See [docs/TESTING.md](docs/TESTING.md).

## Deliberate limits

- The websites do not provide native function calling or token streaming.
  OpenCode 2.x has an experimental, sequential marker bridge that maps a
  requested host tool into a standard `tool_calls` response; it never runs
  local tools inside the plugin. The website model must follow the exact
  marker protocol, and the host remains responsible for schema validation,
  permissions and execution. Buffered SSE is compatibility output, not
  token-by-token website streaming.
- No automatic retry of a submitted message, no failover to another provider,
  no silent model substitution.
- A layout change fails closed with a diagnostic and requires reviewed
  selector updates; incomplete maps are never bypassed.
- Google may refuse an automation-controlled browser; that restriction is
  not bypassed.

## Documentation

- [OpenCode provider plugin and MCP setup](docs/INSTALL-OPENCODE.md)
- [Install in Magpie](docs/INSTALL-MAGPIE.md)
- [Readiness and live evidence](docs/READINESS.md)
- [Browser mapping guide](docs/BROWSER-MAPPING.md)
- [Arena public catalogue and local read-only menu inspector](docs/ARENA-PUBLIC-CATALOGUE.md)
- [Sessions and conversation IDs](docs/SESSIONS.md)
- [Multiple accounts per site](docs/ACCOUNTS.md)
- [One browser, one window per site](docs/ONE-BROWSER.md)
- [Testing and the bug-hunter layer](docs/TESTING.md)
- [Seven-site completion audit](docs/SEVEN-SITE-COMPLETION-AUDIT.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
