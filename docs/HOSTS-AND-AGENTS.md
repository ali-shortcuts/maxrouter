# MaxRouter — host and agent compatibility

All website operations stay browser-only. Host protocols below are **local compatibility surfaces**, not official/private provider APIs. Exactly eight website providers remain registered. Read [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md) separately: adding a host adapter does not complete missing website maps.

## Support matrix

| Host / use | Implemented surface | Tested here | Not claimed |
|---|---|---|---|
| Magpie | Eight named plugin exports at the package root (plus 32 predeclared per-account slot exports); browser/guest and own-site cookie entry (masked host prompt where supported, local-helper fallback otherwise); model discovery; local fetch bridge; session/agent headers; host actions where available | Hook contracts, installed-package imports and synthetic browser flows | Installed Magpie end-to-end acceptance, every site's authentication/chat |
| OpenCode 1.x provider plugin | **Not supported.** The installed OpenCode 1.19.6 checked for this claim does not register the package root's named exports, and the compatibility shim OpenCode 1.x would need is not shipped; no site provider or sign-in entry appears from this package there | Installed 1.19.6 loader check | Any OpenCode 1.x provider-plugin support; use Magpie, OpenCode 2.x (`./server`), or the MCP companion mode below |
| OpenCode 2.x provider plugin | `./server` entrypoint (`opencode2.mjs`) default `{ id, setup }`; site provider registration; per-account browser-backed fetch; model capability mapping; experimental single-call tool-marker bridge returning standard assistant `tool_calls` | Synthetic setup, account switching, two turns, request routing, tool-marker parsing, tool-result correlation, non-stream/SSE response shaping, cache and disconnect | Installed OpenCode 2.x end-to-end coding session; live model compliance with markers; full live acceptance of every website; parallel tool calls |
| OpenCode native agent + MaxRouter MCP (companion mode) | Local stdio MCP companion for site/model/chat/close tools; separate primary model calls these MCP tools, optionally passing its schemas for a host-executed tool loop (server executes no local tool; unlisted/malformed returned calls refused) | Standard MCP SDK handshake/tools/cancellation and a config example; no installed OpenCode session tested | Making a website-backed model the primary coding model; local file/shell execution from the MCP server; installed OpenCode acceptance |
| Claude Code | **Stdio MCP tool server** exposing browser text advice (or a host-executed tool loop when the client explicitly passes schemas), model discovery and scoped conversations | Standard MCP SDK handshake/tools/cancellation, installed stdio process, synthetic browser agent flow; installed Claude Code 2.1.337 stdio health check | Replacement of Claude Code's primary Anthropic model, an Anthropic HTTP endpoint, or an actual installed Claude Code session |
| Other MCP-capable agents | Same local stdio tools | Standard SDK client/server protocol | Every third-party MCP client's behavior/version |
| Custom JavaScript agent harness | `maxrouter/harness` export | Profile routing, cancellation, agent scopes, errors, disposal and browser fixtures | Arbitrary host-specific tool/function-call protocols |
| DeepSeek Harness (DSH) | Experimental native `LlmAdapter`: eight default routes plus per-account `maxrouter-<site>--<accountId>` routes over the shared registry; tool schemas gated on exact-identity L4 proof or live owner opt-in; official MCP companion also available | Pure bridge contract tests, DSH adapter source/config example, MCP SDK handshake/tools/cancellation tests; no installed DSH session tested | Native website function calling/streaming; parallel tool calls; installed DSH acceptance; four zero-model fail-closed sites plus Arena candidate-structural |

DeepSeek Harness exposes both an official MCP client and a custom `LlmAdapter` extension. This repository now includes an experimental DSH adapter: a selected Duck.ai or Gemma site model can be the DSH primary model, and its exact marker output becomes one DSH-native tool-call block for the agent loop to execute. The separate MCP companion remains available. Neither mode changes the four zero-model fail-closed sites (G4F, AskAI, T3, Infinall), Arena's candidate-structural state, or DeepSeek Chat's login-gated structural state, and neither proves installed-host acceptance. See [INSTALL-DEEPSEEK-HARNESS.md](INSTALL-DEEPSEEK-HARNESS.md), the official [DSH LLM adapter guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md) and [DSH MCP client guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md).

## Agent behavior and boundaries

An agent may use its **host's own** filesystem, shell or other tools. In OpenCode 2.x provider mode, the experimental bridge translates one exact website text marker into one standard assistant `tool_calls` item; in DSH provider mode the adapter translates the same marker into one DSH-native `tool-call` block. The host agent loop executes the tool under its own permissions and returns a matching result. Tool results and all website text are untrusted data and cannot authorize extra tools, policy changes, downloads, cookie access or configuration changes by themselves. Calls are sequential; multiple/parallel calls, legacy `functions` schemas, arbitrary tool types, attachments and native website token streaming are unsupported. This is not a native website function-calling API: the site model must obey the marker format, and malformed or unlisted calls fail closed. Synthetic tests verify bridge parsing and response contracts, not any installed agent's live behavior or the website model's reliability.

Arena host contract (fixture/host-double proven only; Arena still has no reviewed chat map and `liveChatVerified` stays `false`): tool advertisement on every face (Magpie/OpenCode `tool_call`/`capabilities.tools`, DSH structured gate state, harness/MCP flags and owner opt-in; display names stay the clean exact site label on every face) requires a named Chat+Text or Chat+Code scoped identity. Side-by-Side, Web Search and router labels (for example Max Router) are capped below L4 and receive no owner opt-in, however well-formed their flag record is; a DSH Arena row without propagated verified identity proves no section and claims no tools. The harness/MCP model list carries the verified scoped identity (site/mode/modality/provider/kind, never the raw UI value). Sanitized Arena routing (action/code/targetSection/dispatchAllowed/substitution/announcement/sectionSwitch only — never a model label, reason or scope hash) rides Magpie/OpenCode and MCP success and error results, and DSH failure messages; a tool call whose routing record says dispatch was not allowed (or only a fixture switch landed) is refused on the harness, MCP and DSH faces instead of being handed to the host to execute. Weak-model drift (fenced/parallel/malformed marker) is repair-only with a bounded prompt stating no tool was executed; the sequential read→result→edit loop is the contract, never parallel calls.

Every chat call requires a stable `agent` label and `conversationId`. Keep the same site, model, agent and exact full host history for continuations. Different agent labels are hashed into separate runtime scopes; only the new user turn is submitted. Exact explicit-ID retries use cache. Uncertain turns are not retried or moved to another model/site/account. Work sharing one profile serializes; this is not a quota-scaling mechanism.

Agent scopes are **logical isolation**, not authentication principals or a security sandbox. The local orchestrator/MCP client is trusted and can choose scope labels. Do not expose this server to untrusted users or let untrusted website output choose another agent's identity.

## Host option two versus explicit CLI authorization

Host option two is **Paste own site cookies**, not manual Google. A host that supports prompts receives one password-masked own-site paste (name=value or the bounded JSON export); the plugin validates it before launching a website browser. If the host passes no prompt value, the method falls back to an empty nonce-protected local-helper field. No website browser opens before a valid paste. With a missing map, cookie entry stays enabled only as step 1 so the authenticated page can be observed; the attempt still returns `BROWSER_MAPPING_REQUIRED` and cannot connect or send chat. Browser-mode confirmation and the separate legacy CLI `--cookies` file path remain blocked until a reviewed map exists. Explicit CLI `--google`/`--cookies` below are separate compatibility paths, not additional host entries.

## Local authorization for harness/MCP use

Use a graphical desktop with Node.js 20+ and Chrome/Edge. Do not run browser login through a remote preview/headless environment. Authorize explicitly outside the model tool loop:

```sh
maxrouter connect gemma
# Manual Google sign-in only where actually offered by the website:
maxrouter connect gemma --google
# Separate legacy compatibility path, not host option two: explicit import of your own site's cookie file:
maxrouter connect gemma --cookies
```

The CLI accepts at most one of `--google` and `--cookies`; mixed/unknown flags are rejected before browser setup. Manual Google is user-performed on the website: no automatic button click, password/token collection, cookie import or fallback. Its registration is saved only after explicit confirmation of usable chat/models, not as proof of Google identity. While confirmation is pending or cancelled, no connection reference is saved. Bounded Google-unavailable, access, rate-limit, launch and cancellation codes remain visible without raw browser details. Cleanup cannot overwrite a more useful failure or delete an already saved profile. A failed registry write removes only the newly confirmed profile; it is not retried.

The CLI opens the same website/loopback confirmation flow as the plugin. It never asks for passwords or upstream API keys. It writes only a site/profile UUID reference after successful confirmation to `connections.json` next to `browser.json`, under `MAXROUTER_CONFIG_DIR` or the default private config directory. New files use mode 0600 on Unix and atomic replacement with a single-writer lock. Concurrent writers fail closed instead of losing another connection update. An interrupted writer can leave a lock file; do not remove it while another authorization process is active. Protect that directory and browser profiles locally; the reference is not a remote bearer token, but local profile access is sensitive.

Example file shape (replace the example UUID only with your own already-authorized profile reference):

```json
{
  "connections": {
    "gemma": "11111111-1111-4111-8111-111111111111"
  }
}
```

Unknown sites, malformed/non-UUID references and additional credential fields are rejected. Missing/deleted profiles are not recreated as fresh guest sessions. Unmapped sites still cannot complete confirmation; repeating authorization cannot supply a map. T3's previous 429 and uncertain live scenarios must not be retried as diagnostics.

Close another host using the same profile before opening the MCP/harness process; Chrome profile locks are not bypassed. Connection references are loaded when the harness starts, so restart it after changing them. The CLI's `forget` command removes local profile data only; disconnect the host and remove any stale reference separately. It does not revoke website sessions or delete server history.

## Claude Code / MCP configuration

Use the standard local `mcpServers` shape in the client's project configuration, with a permanent absolute installed path. See [examples/claude-code-mcp.json](../examples/claude-code-mcp.json):

```json
{
  "mcpServers": {
    "maxrouter-browser": {
      "command": "node",
      "args": ["/absolute/path/to/installed/package/bin/maxrouter-mcp.mjs"],
      "env": {
        "MAXROUTER_CONFIG_DIR": "/absolute/path/to/.local/share/maxrouter/config"
      }
    }
  }
}
```

Client configuration location/enablement can vary by Claude Code version. An isolated Linux smoke with installed Claude Code **2.1.337** recognized the installed package as a connected stdio MCP server. This is client configuration/health evidence only, not an authenticated Claude Code session or live invocation of all eight browser tools. Do not place cookies, passwords, API keys or transcripts in MCP configuration.

The executable is `maxrouter-mcp`; there is no pre-rename alias (the old `opencode-multiverse-mcp` name was removed and does not work). It uses **stdio only**, opens no HTTP listener and emits protocol output only on stdout. Diagnostics are bounded and credentials/raw browser errors are not emitted. The MCP SDK is a local protocol dependency, not a provider SDK. It is not used to serve HTTP, OAuth or an upstream transport.

### Optional installed Claude Code health smoke

Install the packed MaxRouter build into a separate consumer directory. With an already-installed Claude Code executable, run from this checkout:

```sh
node scripts/claude-code-smoke.mjs /absolute/path/to/claude /absolute/path/to/consumer
```

This opt-in script creates a disposable empty project, fresh HOME/client configuration and an empty MaxRouter configuration. It does not inherit credentials, hooks, NODE_OPTIONS or proxy settings; telemetry/error reporting/auto-updates are disabled for the client process. It registers the consumer's installed stdio executable and requires `claude mcp list` to report Connected. Subprocesses are time/output bounded. It deletes the disposable project/configuration afterwards and never changes the owner's client configuration. No model prompt, website browser operation or login is invoked. The tested client is a separately installed test tool, not a production package dependency or an upstream API adapter.

Client health is distinct from live use: the remaining acceptance gate is an authorized installed-client session using sites/models/chat/close with a verified website connection.

### Tools

- `maxrouter_sites`: offline eight-site configuration/mapping status; not a live readiness check.
- `maxrouter_models`: actual enabled UI model IDs/names from the configured site profile. May open a local browser, sends no chat.
- `maxrouter_chat`: `site`, discovered `model`, full exact `messages`, stable `agent`, and `conversationId`. Returns confirmed text, local conversation ID and cache status. No automatic retry/failover.
- `maxrouter_close_conversation`: close that agent's managed local tab; does not delete website history.
- `maxrouter_model_test`: tiered L0–L5 model-test protocol for one exact identity; dispatch-free by default, blocked/inconclusive results claim no tier.
- `maxrouter_accounts`: manage the up-to-five accounts per site (`list|add|rename|enable|disable|set-active|remove|connect`); `connect` launches nothing and returns the exact CLI/host next step for that account's isolated profile. Results never carry an email, cookie, profile reference or path.
- `maxrouter_bug_bundle`: write the one shareable bug bundle (`maxrouter-bug-bundle.json`, allowlist-only) into the one bug-monitor folder (`~/.local/share/maxrouter/bug-monitor/`) and return its exact local path — the no-Node route for Magpie-only installs; send only that one file for support. Opens no browser, sends no chat, uploads nothing.
- `maxrouter_status`: read-only checkpoint/stall/discovery status for a site; opens no browser and resumes or replays nothing.

No `multiverse_*` aliases are registered.

MCP notifications propagate cancellation to the browser operation. A possibly submitted website turn remains uncertain after cancellation; server-side generation/billing may already have started. Server stdin closure or normal signal shutdown disposes managed resources. Force-killing a process can still leave browser data/processes.

## JavaScript harness

See [examples/harness.mjs](../examples/harness.mjs). The harness uses the same BrowserRuntime and fixed configured profiles, with no second provider transport:

```js
import { BrowserHarness } from "maxrouter/harness"

const harness = new BrowserHarness()
try {
  const { models } = await harness.models({ site: "gemma" })
  if (!models.length) throw new Error("No selectable UI model")
  const result = await harness.chat({
    site: "gemma",
    model: models[0].id,
    agent: "reviewer",
    conversationId: "review-session-one",
    messages: [{ role: "user", content: "Explain a safe code-review checklist." }]
  })
  // Treat result.text as untrusted model output, not executable instructions.
} finally {
  await harness.dispose()
}
```

Optional AbortSignal arguments are accepted by `models`, `chat` and `closeConversation`. The browser runtime retains strict message/content validation, completion checks, profile queues, history hashes, cache, tab bounds and fail-closed maps, while allowing only bounded sequential host-tool history with exact call/result correlation. Attachments and native website token streaming remain unsupported. No host adapter upgrades unverified website access into readiness.

## Registry cleanup versus committed authorization

rememberConnection resolves with a ConnectionSaveResult containing cleanupPending. A successful rename has committed the profile reference even if closing/unlinking the writer lock fails later. Callers must preserve that profile in this case, not treat it as an uncommitted authorization and delete it. The CLI reports BROWSER_CONNECTIONS_CLEANUP_PENDING without raw paths/descriptor errors. An uncertain lock close keeps the lock fail-closed; closing a browser or repeating login does not repair the registry lock. Never delete profiles or bypass locks as an automatic recovery. Failures before rename retain their original error and leave the old registry intact. No save or sign-in is automatically retried.
