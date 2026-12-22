# MaxRouter — eight-site browser bridge for Magpie / OpenCode

**Current version: 0.5** (latest release: 0.4) · Browser-only · No API keys · No direct-HTTP fallback

MaxRouter connects Magpie / OpenCode to eight AI chat websites through a
**tab in your already-open Chrome/Edge** (the normal/default path since
0.5: one-time extension setup, then Connect opens or focuses the site
tab in that same browser — never a second Chrome window/profile, and
no MaxRouter Confirm tab. You sign in manually in the site tab,
including Continue with Google where offered; MaxRouter then detects
the signed-in tab in the background, discovers the models and lists
them in Magpie automatically. The isolated-profile mode, with its
Confirm tab and cookie paste, runs only when you explicitly set
`"existingBrowser": false` for a site, or on an account-slot entry). Every model list, message and answer goes
through the website's own user interface, exactly as a person would use it.
There is no official-API adapter, no API-key method, no protocol replay and no
hidden transport: if the website UI cannot do it, the plugin does not do it.

## The eight sites

| Site | Access | Status |
| --- | --- | --- |
| Duck.ai | Guest, no account needed | Reviewed map; **6 models**. Live-proven in the Muse environment 2026-12-21: one guest dispatch, exact reply, no HTTP 418 and no resend (bounded repeats). Still **unproven on the owner's Windows/browser/network**, where earlier turns met 418/uncertain endings; the site can still return 418 on some networks/profiles — MaxRouter detects it precisely and never resends or bypasses it. live reply/continuation/cache acceptance still pending on the owner's machine |
| Gemma AI | Guest, no account needed | Reviewed map; **10 selectable models** (helper = refresh = gateway; Duck.ai 6, 16 total) after Upgrade-tagged rows are excluded, two-turn guest runtime flows verified live earlier, and live Edge/Magpie evidence 2026-12-21 proved chat, follow-up, agent work and the final answer in that run — not a 100%-complete or L4/`tool_call` claim, which still needs a validated exact-identity claim record |
| G4F Chat | Guest-capable | Map incomplete — fails closed, 0 models, nothing dispatched. A first-visit dialog blocks the surface and must be handled by the human normally; Observe now names that dialog instead of hanging |
| AskAI.free | Signup/trial gate | No map — fails closed, 0 models. Signup/trial is an owner decision: nothing creates an account, activates a trial, or accepts terms/payment; Observe names the trial offer and never claims the hero form is a composer or that a cookie paste proved sign-in |
| T3 Chat | Sign-in | Map incomplete — fails closed, 0 models. A signed-in cloud-browser attempt met an invisible hCaptcha token timeout with no reply; that is not plugin chat proof |
| Infinall | Sign-in / Terms gate | No chat map — fails closed, 0 models. Continue-with-Google/Terms/Cloudflare are owner decisions handled manually; cookie step 1 only observes, and the preserved mapping profile is reused by the next Connect |
| Arena | Sign-in | Candidate structural driver (Chat+Text/Code): role/accessible-name locators from signed-in evidence, enabled only when every locator validates uniquely on the current signed-in page; ambiguity/drift/Terms/challenge fail closed with zero dispatch. `liveChatVerified=false` — live plugin proof pending owner sign-in in the isolated browser (signed-in Arena in a separate cloud browser is not plugin proof) |
| DeepSeek Chat | Sign-in, no guest | Structural driver ready: no model selector, four DeepThink/Search toggle modes listed only on the signed-in plugin-profile surface, zero modes signed-out. Website reply + follow-up proven in cloud browser 2026-12-21; plugin live proof pending owner manual sign-in. Terms bar robot/automatic capture-copying, free chat has an unpublished daily quota (never unlimited), data stored/processed in China; explicit opt-in at owner account risk; see [docs/DEEPSEEK-CHAT.md](docs/DEEPSEEK-CHAT.md) |

These are **not eight live-verified integrations**: Gemma guest chat,
follow-up and agent read/write/Done and one Duck.ai guest dispatch are
live-proven in the Muse environment (2026-12-21; Duck.ai on the owner's
Windows/browser is still unproven), Arena's and DeepSeek Chat's drivers
are built pending the owner's manual sign-in, G4F/T3 are candidate
drivers that fail closed, AskAI/Infinall are gated on owner decisions,
and Arena's candidate driver stays fail-closed (zero dispatch)
unless every locator validates uniquely on the current signed-in page
(in the 2026-12-21 live Magpie test environment Arena connect instead
hit a Cloudflare navigation failure and stayed fail-closed, zero
dispatch). A seeded fixture/simulator acceptance matrix covers every
host-visible model/mode row across all eight sites (fault injection,
per-model pass/fail-closed/blocked counts, `liveProof: false`): see
[docs/ACCEPTANCE-MATRIX.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ACCEPTANCE-MATRIX.md), regenerated by
`npm run acceptance:matrix -- --write` and enforced in the default
tests; simulator evidence never promotes a site or model. Note:
Every listed model explicitly carries `tool_call:false` plus
`capabilities.toolcall:false` / `capabilities.tools:false` until
L4 proof or a labelled owner opt-in for that exact identity.
Magpie's gateway nevertheless shows `tool_call:true` (and
`supported_parameters: [tools, tool_choice]`) for every chat model:
its plugin-host summary drops the toolcall field entirely, so the
gateway defaults it to true whatever the plugin sends — a host
limitation proven live against Magpie 0.1.6914 with a stub plugin
(every spelling false, gateway still true), not a MaxRouter tool
claim. Judge tool proof by the model's tested flags, not the
gateway flag. Only models that
are actually selectable in the site's UI are advertised.
Disabled or Upgrade-tagged choices are never presented as usable models, and
model names, limits or prices are never invented. A site with an incomplete
map never sends chat; it fails closed with a precise diagnostic instead of
guessing selectors. Full per-site evidence: [docs/READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md)
and [docs/SEVEN-SITE-COMPLETION-AUDIT.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md). The public Arena Mode/Modality/model-label snapshot is [here](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md); it is not a chat-readiness claim.

## Arena: owner-local read-only menu inspection

For an optional local inspection of your own Arena account, run `npm run inspect:arena` from the package checkout. It opens a fresh isolated browser so you can sign in manually and open Arena's Mode, Modality or Model menu yourself. Capture each surface with `view direct`, `view text`, `view side`, `view agent`, `view code`, `view image`, `view video` or `view search`; these are one-shot navigations, and any HTTP 429, challenge or access error is a stop condition with no retry. `summary` then prints a per-surface inventory and a deduplicated label index across the latest capture for each surface. Earlier captures remain in the history but are not merged into the current catalogue, because Arena's menu changes between views/sessions. `clear` resets the in-memory captures. The inspector only reads visible menu labels/states; it never clicks, selects, sends, uploads, reads chat text, or exports credentials/cookies. Its temporary profile is removed on exit. This gathers UI catalogue evidence only and has **not yet been proven on the owner's machine** — it is separate from the candidate structural driver above, which still needs live plugin proof with the owner's sign-in in the isolated browser. It does not make Arena chat-ready, reveal backend IDs, or turn Agent Mode's hidden orchestrator into a selectable model. For the full owner procedure — manual sign-in capture for Chat + Text, Chat + Code and Side-by-Side, the L0–L5 evidence bar, `MaxRouter` label proof, 403/429/challenge stop rules, and what evidence to send or never send — follow [docs/ARENA-RUNBOOK.md](docs/ARENA-RUNBOOK.md). Token harvesting, cookie forwarding and direct internal-API (arena2api-style) access are rejected there and by project policy; Arena's candidate driver stays fail-closed on any ambiguity/drift/Terms/challenge with `liveChatVerified=false` until live plugin evidence exists.

## Install (Magpie)

The repository rename is done (`ali-shortcuts/maxrouter`, formerly
`ali-shortcuts/opencode-multiverse-auth`). The latest release is **0.4**;
its GitHub release carries `maxrouter-0.4.tgz` and the SBOM.

The GitHub install string is:

```text
github:ali-shortcuts/maxrouter
```

That route has **not been verified in Magpie**, and Magpie does not
document a stable on-disk plugin directory, so it gives you no path to
the bundled `extension/` folder, setup script or CLI. For the
already-open-Chrome/Edge setup below, use the release-tarball or
git-clone route instead, which keeps those files at a known path.

From a local git checkout on Windows (PowerShell) — a fresh clone has
no `dist/` or `node_modules/`, so the dependency install/build step is
required before Magpie can load it:

```powershell
git clone https://github.com/ali-shortcuts/maxrouter.git "$env:USERPROFILE\maxrouter"
Set-Location "$env:USERPROFILE\maxrouter"
npm ci --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter"
```

`npm ci` installs the dependencies and builds `dist/` (via the
`prepare` script). From an extracted release tarball, install its
runtime dependencies first, then add the extracted `package` folder:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.4" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.4.tgz" -C "$env:USERPROFILE\maxrouter-0.4"
npm install --prefix "$env:USERPROFILE\maxrouter-0.4\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.4\package"
```

Then restart Magpie.

**One-time extension setup (required for the default tab mode):**
Chrome/Edge cannot silently install an extension, so this is manual
once. Follow the exact Windows steps in
[docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md#install) — either
download the `maxrouter-0.4.tgz` release asset and extract it (v0.4
behaviour until v0.5 is released), or use a git clone after `npm ci`;
**Load unpacked** that copy's `extension` folder, run the setup script
by full path (`--extension-id` may be omitted: the ID is pinned by
the manifest key, `ibpmmkagcnggbcpcfpabebjlmcnlfebj`, not derived from
the folder path), double-click the generated `.reg` file once, restart
the browser once, then restart Magpie only. No per-site config is
needed after that: Connect opens the site as a tab in that same
browser, you sign in manually there, and the models appear in Magpie
automatically — no Confirm tab. Keep that folder where it is: the
native host points into it, so moving it breaks the bridge until
setup is re-run and the browser restarted. If the extension bridge
is not set up, Connect fails precisely with setup guidance instead
of opening a second Chrome window. Live model/chat through the
extension is still fixture-proven only; the extension finding the
same-browser tab is live-proven in Edge (2026-12-21), and live proof
on the owner's Windows is pending.

Updates arrive through Magpie's **Update** button: every
merged upgrade bumps the two-number version (0.2 → 0.3 → …) and is published
as a GitHub release. If you still have an old 6.x install, remove it once and
reinstall from the string above; after that, Update works normally.
Remove those connections from the old install before reconnecting sites, so
no stale registration survives the upgrade.

## Renamed from Multiverse Auth (compatibility)

This project was formerly **Multiverse Auth** (`opencode-multiverse-auth`).
The display name and local package name are now **MaxRouter** / `maxrouter`,
and the install string is `github:ali-shortcuts/maxrouter`. The package is
**not published to npm** (npm publishing is off) — a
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

**Host entry points, exactly:** Magpie loads the package root's eight
named provider exports (plus the predeclared per-account slot exports).
OpenCode 2.x loads the `./server` entrypoint (`opencode2.mjs`, default
`{ id, setup }`). **OpenCode 1.x is not supported as a provider-plugin
host:** the installed OpenCode 1.19.6 checked for this claim does not
register the root's named exports, and the compatibility shim that
1.x would need is not shipped — do not point OpenCode 1.x at this
package expecting the site providers to appear. Use Magpie, OpenCode
2.x, or the MCP companion mode below (a separate primary model calling
MaxRouter's local MCP tools).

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

**DeepSeek Harness native provider mode (experimental):** load `integrations/deepseek-harness/index.ts`. It registers eight default routes (`maxrouter-duckai`, `maxrouter-g4f`, `maxrouter-askai`, `maxrouter-t3-chat`, `maxrouter-gemma`, `maxrouter-infinall`, `maxrouter-arena`, `maxrouter-deepseek`) plus any per-account `maxrouter-<site>--<accountId>` routes you configure over the shared multi-account registry. Tool schemas reach the website only for an exact identity with validated L4 proof or a live owner tool opt-in (`MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED` otherwise; plain chat is not gated). Each route discovers only the models exposed by its connected, reviewed UI map (Arena: its candidate structural driver, only when every locator validates uniquely on the signed-in page); at this revision Duck.ai and Gemma are selectable, DeepSeek Chat lists its four toggle modes only after owner sign-in in the isolated profile, Arena is candidate-only with `liveChatVerified=false`, and the other four fail closed with an empty model list. The adapter maps one site text-marker tool request to a DSH-native tool-call block, then DSH executes its own local tools. The website boundary is sequential, text-only and buffered (not token streaming); installed-DSH acceptance remains open. For file read/write/edit/patch, glob/grep, sandboxed PowerShell, background jobs/polling, todos and subagents, apply [the complete Windows coding-agent profile patch overlay](examples/deepseek-harness-coding.cordis.yml) to the active DSH profile (canonical rows only; it must not duplicate mounts already present in the profile). Its spawn subagent can discover and select a different child model from the routes explicitly authorized in the DSH Host's Subagent model-selection settings. See [DSH provider setup](docs/INSTALL-DEEPSEEK-HARNESS.md#native-provider-mode-experimental).

**Tool-calling and stall resilience (2026-12-19 round, fixture-proven, not live acceptance):** the text-marker bridge now classifies malformed tool requests and allows at most two bounded repair rounds, with precise failure codes (for example `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_SCHEMA_INVALID`); tool arguments are bounded at 128 KB and tool schemas at 96 KB, and tool results are nonce-framed as untrusted data. The repair loop lives in the shared runtime, so the OpenCode, DeepSeek Harness and local MCP paths all exercise it. A turn-pair mechanism (strict user/assistant alternation proof before counting answers) is wired as an opt-in selector mode (`turnMode: "turn-pair"`) and proven in fixtures only — no production site map enables it; G4F still fails closed, and Duck.ai multi-turn still fails precisely rather than guessing. Stall handling is wired into the runtime: read-only preflight checks before dispatch, durable hash-only checkpoints for keyed/agent turns, pause/resume across a human-solved challenge or re-login, and explicit-only provider switching — never an automatic retry, failover or model substitution. Arena mode evidence is limited to what was observed: Mode Chat/Agent and modalities Text/Code/Auto/Image/Web Search/Video. Battle and Max modes are **not** in the evidence, and `MaxRouter` is a model label, not a mode.

**OpenCode 2.6.4 real-host proof (fixture model, not a live website):** on 2026-12-19 the adapter was exercised in a real OpenCode 2.6.4 install (temporary home) with a scripted site-model double: plugin load via the `./server` entrypoint, all seven providers connecting and listing models, a full `read`/`edit`/`write` tool loop executed by OpenCode in a temporary workspace, sequential multi-step calls, error tool results, malformed/parallel marker refusals, a 60 KB write, Persian/Unicode content, two agents with separate conversation scopes, and stall-error continuation in the same session across a host restart. That proves the host contract only; an installed OpenCode session reading/editing a file through a real Duck.ai or Gemma model is still not accepted, and all `liveChatVerified` flags remain false.

**Wired agent mechanisms (fixture/synthetic evidence, not live acceptance):** scoped model identity v2 is in discovery — models are emitted as `ui2-…` IDs binding site/mode/modality/provider/exact UI value, router labels such as Arena's `MaxRouter` are listed but flagged `kind: "router"` (never a named backend model), and a stored legacy `ui-…` ID migrates only through a unique live catalogue match, otherwise it fails closed with no substitution. The tiered model-test protocol (L0 Listed → L1 Selectable → L2 Answers → L3 Continues → L4 Tool marker → L5 Coding loop, fresh-nonce evidence, no tier skipping) is wired through the harness/MCP `maxrouter_model_test`: the default run is dispatch-free (`upTo` L1), L2+ explicitly opts into probe turns, claims expire; the shipped MCP/DSH harness persists them in `model-test-claims.json` in the shared private config directory and reseeds on restart (a single-auth claim surfaces only on exact-auth MCP listing/status; proof in both auth states also surfaces on the auth-blind Magpie/OpenCode/DSH faces), and L5 stays blocked/unproven unless the host supplies its own coding-loop probe — it is never faked. Advertised `tool_call` follows only a validated, unexpired L4+ claim for that exact identity; untested, L3-or-below, expired or forged/inconsistent flags read as untested with `tool_call: false`. Long-session compaction rollover is wired in the runtime but only on explicit host request (`compaction_summary` + `compaction_explicit: true`; no summary is invented, otherwise the bounds refusal stands), and oversized tool results are delivered by ordered chunk parts with exact acknowledgements or an explicit verified spill descriptor (never silent truncation). Host reachability is narrower than the runtime mechanism, and reaudit **R6 (chunk-ack/spill host wiring) and R7 (compaction host wiring) remain open** on exactly that point: chunk-ack delivery itself is automatic inside the runtime on every tool-continuation path that reaches it (provider/OpenCode primary, harness/MCP chat with tools, DSH adapter), but a spill descriptor (`spill` / `spill_summary` / `spill_read_tool`, or a tool-message `spill`) and the compaction fields only reach the runtime when a host puts them in the provider primary request body (passed through whole) or, for message-level `spill` only, in a direct harness tool message — standard Magpie/OpenCode generates none of these fields, OpenCode's auxiliary compaction request fails closed instead of becoming a website turn, and the harness top-level allowlist, the MCP `maxrouter_chat` schema and the DSH adapter expose no spill/compaction fields at all (DSH core's spill locator text and a DSH summary in presented history pass through as ordinary message text, not as a verified descriptor or a rollover). Beyond chunking bounds on those hosts the result still fails pre-dispatch with `BROWSER_TOOL_RESULT_SPILL_REQUIRED`, and an over-bound history still gets the bounds refusal. Agent loop/prose/marker-drift/deep-schema guards observe tool turns and **fail closed**: a guard exception, malformed decision or unprovable schema keyword (`$ref`, `format`, …) refuses with a precise code (`BROWSER_AGENT_GUARD_INVALID_INPUT` / `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`) instead of handing the call to the host. Stall/checkpoint/preflight handling is likewise wired (above). Honest limits: identity proves only the observed UI row in its scope, not the backend model or account; chunk parts are real website turns that enter the site's history/quota; guards are heuristic, run only when tools are enabled, and keep in-memory state a restart loses; none of this promotes any site — five maps still fail closed, Arena remains candidate-only, and all `liveChatVerified` flags remain false.

**MCP companion mode:** connect the local MCP server for `maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`, `maxrouter_close_conversation`, `maxrouter_model_test` and `maxrouter_status` (the `multiverse_*` aliases remain registered). It exposes site answers as tools to a separate primary model: text advice by default, or a host-executed read/search/edit/shell loop when the primary explicitly passes its tool schemas to `maxrouter_chat` (the server itself executes no local tool and refuses unlisted/malformed returned calls). The official DSH MCP-client setup remains in [the DSH guide](docs/INSTALL-DEEPSEEK-HARNESS.md#mcp-companion-mode).

## Connect a site

Normal Connect opens the site as a tab in your already-open
Chrome/Edge (one-time extension setup, see
[docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md)). You sign in
manually in that tab (including Continue with Google); MaxRouter then
detects the signed-in tab in the background, discovers models and
lists them in the host automatically — no Confirm tab, no second
Chrome window. Only explicit `"existingBrowser": false` opts into
the isolated profile, which keeps exactly two connection methods:

1. **Connect website** — opens an isolated browser profile. Guest sites
   (Duck.ai, Gemma) work immediately. For sign-in sites you use the website's
   own visible sign-in (including its Google button) yourself; the plugin
   never asks for or automates your password.
2. **Paste own-site cookie** — a masked prompt (or a nonce-protected local
   helper) accepts a cookie for that one site only, recognised against
   the per-site cookie map in [docs/COOKIES.md](docs/COOKIES.md)
   (`name=value`, DevTools rows, JSON/Netscape exports, Cookie headers
   and curl forms; Google-domain rows in a multi-row export are
   dropped, never imported). Cookies stay in the isolated local
   profile; they are never stored in host config or logs, never
   exported, and never sent off your machine. After a valid import,
   signed-in detection and model discovery run automatically with no
   Confirm click. For a site without a reviewed chat map, a valid
   paste is step 1 only: it opens your signed-in page so the map can
   be captured, and chat stays disabled (`BROWSER_MAPPING_REQUIRED`)
   until the map is reviewed. Every rejection names the exact problem
   (wrong site, missing cookie name, malformed value, expired shape).

Never paste a cookie or token into a chat, an issue, or a commit. The masked
prompt inside the plugin is the only place a cookie belongs.

A site can hold up to five accounts, each with its own isolated
profile, label, models and readiness; your existing connection
becomes **Account 1** in place, keeping its route and sign-in.
Manage accounts from the CLI (`maxrouter accounts add gemma
--label Work`, `maxrouter accounts list`, `rename`, `enable`,
`disable`, `set-active`, `remove --confirm --keep-profile|
--delete-profile`) or MCP (`maxrouter_accounts`), then connect the
named account with `maxrouter connect <site> --account <slot>`
(`--google` for manual Google where offered, `--cookies` for an
own-site cookie file) or from its own host entry
(`MaxRouter · <Site> · <Label>` in Magpie, OpenCode 2.x and
DeepSeek Harness; restart the host after adding so the entry
appears). Both connect
methods run on that account's isolated profile only, and another
account's credential never serves its entry. Doctor/status name
the account label and the exact next step per account, and never
show an email address or cookie value. See
[docs/ACCOUNTS.md](docs/ACCOUNTS.md). Magpie gets
the same per-account entries through predeclared slot exports
(eight sites x slots 2–5): absent or disabled slots register
nothing, present slots bind that account; restart Magpie after
adding an account. Once an account registry exists, the legacy
slot-1 entry registers only while slot 1 is enabled — disabling,
removing or never creating slot 1 for a site registers no legacy
entry for it (a legacy-only install with no registry is unchanged);
add or enable slot 1 and restart the host to get it back. OpenCode 1.x gets none of these entries: its
installed 1.19.6 loader does not register named exports and no
1.x shim is shipped (see the host entry points above).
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
`MAXROUTER_CONFIG_DIR`). Only the eight fixed site IDs are allowed; options
are restricted to `selectors`, `channel`, `executablePath`, `timeoutMs`,
`turnTimeoutMs`, `maxConversations`, `conversationIdleMs`, `captchaWaitMs`, `toolOptIns`, `existingBrowser` (absent/true = the default:
tab in your already-open Chrome/Edge via the extension, background
discovery after manual sign-in, no Confirm tab; discovery/chat wired
for Duck.ai/Gemma/Arena/DeepSeek, the other four open their tab and
fail closed; explicit false = isolated profile opt-in, a second
Chrome window; see [docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md)) and
(Arena only) `catalogueScope` — exactly
`{"mode":"Chat","modality":"Text"}` or `{"mode":"Chat","modality":"Code"}`;
any other site or shape fails closed, and scope alone never enables
Arena chat: with no custom selector map it only narrows the candidate
driver to one modality (structural validation still decides), and with
a custom map that map must still be complete. Browser choice per site:
no choice uses Google Chrome by default (Edge fallback only when Chrome
is missing); `"channel": "msedge"` selects Microsoft Edge explicitly
(exactly `msedge`, not `edge`; a standard Edge install needs no
`executablePath`), `"channel": "chrome"` Google Chrome and
`"channel": "chromium"` bundled Chromium. An explicit channel is never
silently substituted — `doctor` warns when that browser is not found —
and an absolute `executablePath` to a trusted local binary overrides
`channel` when both are set. There is no configurable upstream
URL, key, headers, proxy or solver: a system proxy/TLS/DNS failure
surfaces as a precise `BROWSER_NETWORK_*` code with local-network
guidance (docs/DIAGNOSTICS.md), never with the raw browser error, and
is never retried, rotated or bypassed automatically. Config trust is enforced at read time
for both the current and legacy `browser.json`: a symlinked file/directory,
another owner's file, or a world-writable file/directory is refused with
`BROWSER_CONFIG_UNTRUSTED` and nothing from it is honored (no path or value
is echoed); group-writable config is honored but warned about by `doctor`,
and a foreign-owned or world-writable `executablePath` target is refused
instead of run. On Windows, ACLs are not verified (symlinks still are), so
keep the config owner-only yourself. See
[examples/browser.json](examples/browser.json) and
[docs/BROWSER-MAPPING.md](docs/BROWSER-MAPPING.md).

**Turn deadline and buffered streaming.** One host turn has one total
active budget: `turnTimeoutMs` (default: `timeoutMs`, 120 s) covers
queueing, preparation, catalogue/model selection and every internal
repair/chunk send together — each send gets only the remaining time,
never a fresh budget. A visible human CAPTCHA pause is credited on
top, up to `captchaWaitMs` (default 300 s) **in total per turn**:
flapping, a second pause, or a repair send hitting a new challenge
draws from the same pool and cannot extend the deadline indefinitely.
Queue waits (profile serial queue, probe lane, conversation claim,
dispatch gate) are time-capped; expired queued work is removed and
never dispatches later (`BROWSER_QUEUE_TIMEOUT`). Deadline expiry
before dispatch (queue, preparation, repair/chunk gate) is a precise
`BROWSER_HOST_TURN_TIMEOUT` and nothing was sent; expiry during
generation observation is the precise `BROWSER_RESPONSE_TIMEOUT`
stall diagnostic (shape, diagnosis, counts), with the expired shared
budget noted on the same error. Either way a dispatched turn is
uncertain, is never resent, and is reconciled from tab evidence.
There is no token streaming: the host sees silence until the proven
final answer arrives as one buffered
chunk (`x-maxrouter-streaming: buffered`,
`x-maxrouter-native-streaming: false`), and without an explicit
terminal marker on the site a long text-silence window must hold
before an answer may be read as final, so a burst pause is not a
completion.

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
machine, end-to-end host-path contracts
(Magpie → provider → validation → routing → browser seam → response shape),
and agent-coding scenarios (very large code payloads, hundreds of parameters,
long code answers, multi-turn exactness), deterministic and fast.
(Exact case/test totals change as the suite grows; run `npm test`.) Intercepted-Chromium fixtures
(`npm run test:browser`) prove the browser layer against synthetic site UIs,
including async New Chat transitions, stalls, mid-sequence tab closure, model
drift and CAPTCHA pause/resume. Fixture evidence is never presented as live
acceptance.
**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.
Acceptance scripts: `npm run acceptance:opencode`
(`scripts/opencode-acceptance.mjs`, real installed OpenCode against a
scripted site-model double in a throwaway package copy — host contract only,
no live website; `--load-only` reports model/tool checks as SKIP) and
`node scripts/dsh-acceptance.mjs` (offline overlay/route-gate checks; a run
with SKIPs is never installed-DSH acceptance, and `--strict` fails on SKIP).
Neither script is live-site or installed-host acceptance for a real model.
Live status per site is recorded honestly in
[docs/READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md). See [docs/TESTING.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/TESTING.md).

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
- [Persian quick-start for the owner](docs/QUICKSTART-FA.md)
- [Existing-browser mode: tab in your already-open Chrome/Edge](docs/EXISTING-BROWSER.md)
- [Readiness and live evidence](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md)
- [Browser mapping guide](docs/BROWSER-MAPPING.md)
- [Arena public catalogue and local read-only menu inspector](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md)
- [Sessions and conversation IDs](docs/SESSIONS.md)
- [Multiple accounts per site](docs/ACCOUNTS.md)
- [One browser, one window per site](docs/ONE-BROWSER.md)
- [Testing and the bug-hunter layer](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/TESTING.md)
- [Seven-site completion audit](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md) (historical, pre-DeepSeek)
- [DeepSeek Chat: toggle modes, login wall, Terms/quota/privacy risk, owner sign-in step](docs/DEEPSEEK-CHAT.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
