# Multiverse Auth — seven-site browser bridge for Magpie / OpenCode

**Current version: 0.1.16** · Browser-only · No API keys · No direct-HTTP fallback

Multiverse Auth connects Magpie / OpenCode to seven AI chat websites through a
**visible local browser window**. Every model list, message and answer goes
through the website's own user interface, exactly as a person would use it.
There is no official-API adapter, no API-key method, no protocol replay and no
hidden transport: if the website UI cannot do it, the plugin does not do it.

## The seven sites

| Site | Access | Status |
| --- | --- | --- |
| Duck.ai | Guest, no account needed | Reviewed offline chat map; live reply/continuation/cache acceptance pending |
| Gemma AI | Guest, no account needed | Reviewed map; two-turn guest runtime flows verified; installed-host/login acceptance pending |
| G4F Chat | Guest-capable | Map incomplete — fails closed until a reviewed map exists |
| AskAI.free | — | No map — fails closed |
| T3 Chat | Sign-in | Map incomplete — fails closed |
| Infinall | Sign-in | No chat map yet — cookie step 1 opens the signed-in page for mapping |
| Arena | Sign-in | No chat map yet — cookie step 1 opens the signed-in page for mapping |

These are **not seven live-verified integrations**: two guest sites have
complete maps, five fail closed until reviewed maps exist. Only models that
are actually selectable in the site's UI are advertised.
Disabled or Upgrade-tagged choices are never presented as usable models, and
model names, limits or prices are never invented. A site with an incomplete
map never sends chat; it fails closed with a precise diagnostic instead of
guessing selectors. Full per-site evidence: [docs/READINESS.md](docs/READINESS.md)
and [docs/SEVEN-SITE-COMPLETION-AUDIT.md](docs/SEVEN-SITE-COMPLETION-AUDIT.md). The public Arena Mode/Modality/model-label snapshot is [here](docs/ARENA-PUBLIC-CATALOGUE.md); it is not a chat-readiness claim.

## Arena: owner-local read-only menu inspection

For an optional local inspection of your own Arena account, run `npm run inspect:arena` from the package checkout. It opens a fresh isolated browser so you can sign in manually and open Arena's Mode, Modality or Model menu yourself. Capture each surface with `view direct`, `view text`, `view side`, `view agent`, `view code`, `view image`, `view video` or `view search`; these are one-shot navigations, and any HTTP 429, challenge or access error is a stop condition with no retry. `summary` then prints a per-surface inventory and a deduplicated label index across the latest capture for each surface. Earlier captures remain in the history but are not merged into the current catalogue, because Arena's menu changes between views/sessions. `clear` resets the in-memory captures. The inspector only reads visible menu labels/states; it never clicks, selects, sends, uploads, reads chat text, or exports credentials/cookies. Its temporary profile is removed on exit. This gathers UI catalogue evidence only; it does not make Arena chat-ready, reveal backend IDs, or turn Agent Mode's hidden orchestrator into a selectable model.

## Install (Magpie)

Install from GitHub:

```text
github:ali-shortcuts/opencode-multiverse-auth
```

Equivalently, from a local checkout or extracted release tarball:

```sh
magpie plugin add /absolute/path/to/package
```

Then restart Magpie. Updates arrive through Magpie's **Update** button: every
merged upgrade bumps the version (0.1.0 → 0.1.1 → 0.1.2 → …) and is published
as a GitHub release. If you still have an old 6.x install, remove it once and
reinstall from the string above; after that, Update works normally.
Remove those connections from the old install before reconnecting sites, so
no stale registration survives the upgrade.

Requirements: Windows 10/11, Node.js 20+, a local graphical desktop, and
installed Chrome or Edge. The package depends on `playwright-core` and does
**not** download a browser at install time. macOS and Linux are not supported.
Step-by-step guide: [docs/INSTALL-MAGPIE.md](docs/INSTALL-MAGPIE.md).

## Use Duck.ai, Gemma and other site models as OpenCode coding models

**OpenCode 2.x provider mode (experimental):** load this package as an OpenCode plugin. The site model receives the host's OpenAI-compatible function-tool schemas; when it requests a local operation, this bridge returns a standard assistant `tool_calls` response. OpenCode—not this browser plugin—executes its own file, search, edit and shell tools under the workspace and permission rules you configured. The result is returned to the site model as untrusted tool output so it can continue. This is a guarded text-marker bridge, not native function calling provided by the website: a site model can fail to follow the marker format. Calls are sequential (one at a time); parallel tool calls are not supported.

See [the OpenCode provider setup](docs/INSTALL-OPENCODE.md#mode-a-opencode-provider-plugin) and [the local plugin config example](examples/opencode-provider.jsonc).

**DeepSeek Harness native provider mode (experimental):** load `integrations/deepseek-harness/index.ts`. It registers seven routes: `multiverse-duckai`, `multiverse-g4f`, `multiverse-askai`, `multiverse-t3-chat`, `multiverse-gemma`, `multiverse-infinall` and `multiverse-arena`. Each route discovers only the models exposed by its connected, reviewed UI map; at this revision Duck.ai and Gemma are selectable, while the other five fail closed with an empty model list. The adapter maps one site text-marker tool request to a DSH-native tool-call block, then DSH executes its own local tools. The website boundary is sequential, text-only and buffered (not token streaming); installed-DSH acceptance remains open. For file read/write/edit/patch, glob/grep, sandboxed PowerShell, background jobs/polling, todos and subagents, merge [the complete Windows coding-agent composition](examples/deepseek-harness-coding.cordis.yml) into the active DSH profile. Its spawn subagent can discover and select a different child model from the routes explicitly authorized in the DSH Host's Subagent model-selection settings. See [DSH provider setup](docs/INSTALL-DEEPSEEK-HARNESS.md#native-provider-mode-experimental).

**MCP companion mode:** connect the local MCP server for `multiverse_sites`, `multiverse_models`, `multiverse_chat` and `multiverse_close_conversation`. It exposes site answers as tools to a separate primary model. The official DSH MCP-client setup remains in [the DSH guide](docs/INSTALL-DEEPSEEK-HARNESS.md#mcp-companion-mode).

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

## Model tests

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
silently changed. Details: [docs/SESSIONS.md](docs/SESSIONS.md).

## CAPTCHA behaviour

The plugin **never solves or bypasses a CAPTCHA** or any anti-bot check. If a
site shows one, the plugin detects it, pauses with a precise
`BROWSER_CAPTCHA_REQUIRED` diagnostic, and waits: you solve it in the
already-open browser window (usually a few seconds), and the plugin detects
the cleared challenge and resumes. Nothing is dispatched while a challenge is
present, and a persistent challenge fails precisely instead of stalling.

## Configuration

Optional `~/.config/opencode-multiverse-auth/browser.json` (or
`MULTIVERSE_CONFIG_DIR`). Only the seven fixed site IDs are allowed; options
are restricted to `selectors`, `channel`, `executablePath`, `timeoutMs`,
`maxConversations` and `conversationIdleMs`. There is no configurable upstream
URL, key, headers, proxy or solver. See
[examples/browser.json](examples/browser.json) and
[docs/BROWSER-MAPPING.md](docs/BROWSER-MAPPING.md).

## Diagnostics

```sh
node bin/opencode-multiverse-auth.mjs doctor
node bin/opencode-multiverse-auth.mjs inspect duckai
```

`doctor` reports each site's map state with precise codes. `inspect` opens a
temporary isolated profile for selector mapping and deletes it on exit; never
use real conversations while mapping.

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
acceptance; live status per site is recorded honestly in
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
- [Testing and the bug-hunter layer](docs/TESTING.md)
- [Seven-site completion audit](docs/SEVEN-SITE-COMPLETION-AUDIT.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
