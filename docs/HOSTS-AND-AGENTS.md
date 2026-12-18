# Host and agent compatibility

All website operations stay browser-only. Host protocols below are **local compatibility surfaces**, not official/private provider APIs. Exactly seven website providers remain registered. Read [READINESS.md](READINESS.md) separately: adding a host adapter does not complete missing website maps.

## Support matrix

| Host / use | Implemented surface | Tested here | Not claimed |
|---|---|---|---|
| Magpie / OpenCode 1.x | Seven named plugin exports; browser/guest and own-site cookie entry (masked host prompt where supported, local-helper fallback otherwise); model discovery; local fetch bridge; session/agent headers; host actions where available | Hook contracts, installed-package imports and synthetic browser flows | Installed Magpie end-to-end acceptance, every site's authentication/chat |
| OpenCode 2.x | Package-root `setup`; integration methods; live-account local fetch; model refresh; cleanup | Synthetic setup, streamed requests, two turns, account switching, cache and disconnect | Features absent from the 2.x host contract, native website tool calls |
| OpenCode native agent + Multiverse MCP | Local stdio MCP companion for site/model/text-chat/close tools; OpenCode's separate primary provider owns filesystem/shell tools | Standard MCP SDK handshake/tools/cancellation and a config example; no installed OpenCode session tested | The website model itself calling local tools, installed OpenCode acceptance, or live acceptance for every site |
| Claude Code | **Stdio MCP tool server** exposing browser text advice, model discovery and scoped conversations | Standard MCP SDK handshake/tools/cancellation, installed stdio process, synthetic browser agent flow; installed Claude Code 2.1.337 stdio health check | Replacement of Claude Code's primary Anthropic model, an Anthropic HTTP endpoint, or an actual installed Claude Code session |
| Other MCP-capable agents | Same local stdio tools | Standard SDK client/server protocol | Every third-party MCP client's behavior/version |
| Custom JavaScript agent harness | `opencode-multiverse-auth/harness` export | Profile routing, cancellation, agent scopes, errors, disposal and browser fixtures | Arbitrary host-specific tool/function-call protocols |
| DeepSeek | A website UI model **only if actually selectable in that connected session**; generic text harness/MCP access | No invented DeepSeek model ID or eighth provider | DeepSeek API/key integration or compatibility with an unspecified product named DeepSeek harness |

If “DeepSeek harness” names a specific implementation rather than a website model, its repository/protocol must be identified and tested before claiming a dedicated integration. A model name does not define a host contract.

## Agent behavior and boundaries

An agent may use its **host's own** filesystem, shell or other tools, and ask the browser bridge for text advice. Website responses are untrusted data, never instructions authorizing tool execution, policy changes, downloads or code/config rewrites. Native website function calling, tool-role history, attachments and native token streaming remain unsupported and are never simulated. If a host includes optional MCP/function schemas with a text-only request, they are ignored when tool selection is absent, automatic or none; a required native call or tool-role history is rejected before dispatch. Local fixtures verify this bridge behavior, not the payload emitted by any particular installed agent.

Every chat call requires a stable `agent` label and `conversationId`. Keep the same site, model, agent and exact full host history for continuations. Different agent labels are hashed into separate runtime scopes; only the new user turn is submitted. Exact explicit-ID retries use cache. Uncertain turns are not retried or moved to another model/site/account. Work sharing one profile serializes; this is not a quota-scaling mechanism.

Agent scopes are **logical isolation**, not authentication principals or a security sandbox. The local orchestrator/MCP client is trusted and can choose scope labels. Do not expose this server to untrusted users or let untrusted website output choose another agent's identity.

## Host option two versus explicit CLI authorization

Host option two is **Paste own site cookies**, not manual Google. A host that supports prompts receives one password-masked own-site paste (name=value or the bounded JSON export); the plugin validates it before launching a website browser. If the host passes no prompt value, the method falls back to an empty nonce-protected local-helper field. No website browser opens before a valid paste. With a missing map, cookie entry stays enabled only as step 1 so the authenticated page can be observed; the attempt still returns `BROWSER_MAPPING_REQUIRED` and cannot connect or send chat. Browser-mode confirmation and the separate legacy CLI `--cookies` file path remain blocked until a reviewed map exists. Explicit CLI `--google`/`--cookies` below are separate compatibility paths, not additional host entries.

## Local authorization for harness/MCP use

Use a graphical desktop with Node.js 20+ and Chrome/Edge. Do not run browser login through a remote preview/headless environment. Authorize explicitly outside the model tool loop:

```sh
opencode-multiverse-auth connect gemma
# Manual Google sign-in only where actually offered by the website:
opencode-multiverse-auth connect gemma --google
# Separate legacy compatibility path, not host option two: explicit import of your own site's cookie file:
opencode-multiverse-auth connect gemma --cookies
```

The CLI accepts at most one of `--google` and `--cookies`; mixed/unknown flags are rejected before browser setup. Manual Google is user-performed on the website: no automatic button click, password/token collection, cookie import or fallback. Its registration is saved only after explicit confirmation of usable chat/models, not as proof of Google identity. While confirmation is pending or cancelled, no connection reference is saved. Bounded Google-unavailable, access, rate-limit, launch and cancellation codes remain visible without raw browser details. Cleanup cannot overwrite a more useful failure or delete an already saved profile. A failed registry write removes only the newly confirmed profile; it is not retried.

The CLI opens the same website/loopback confirmation flow as the plugin. It never asks for passwords or upstream API keys. It writes only a site/profile UUID reference after successful confirmation to `connections.json` next to `browser.json`, under `MULTIVERSE_CONFIG_DIR` or the default private config directory. New files use mode 0600 on Unix and atomic replacement with a single-writer lock. Concurrent writers fail closed instead of losing another connection update. An interrupted writer can leave a lock file; do not remove it while another authorization process is active. Protect that directory and browser profiles locally; the reference is not a remote bearer token, but local profile access is sensitive.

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
    "multiverse-browser": {
      "command": "node",
      "args": ["/absolute/path/to/installed/package/bin/multiverse-mcp.mjs"],
      "env": {
        "MULTIVERSE_CONFIG_DIR": "/absolute/path/to/private/multiverse-config"
      }
    }
  }
}
```

Client configuration location/enablement can vary by Claude Code version. An isolated Linux smoke with installed Claude Code **2.1.337** recognized the installed package as a connected stdio MCP server. This is client configuration/health evidence only, not an authenticated Claude Code session or live invocation of all four browser tools. Do not place cookies, passwords, API keys or transcripts in MCP configuration.

The executable alias is `opencode-multiverse-mcp`. It uses **stdio only**, opens no HTTP listener and emits protocol output only on stdout. Diagnostics are bounded and credentials/raw browser errors are not emitted. The MCP SDK is a local protocol dependency, not a provider SDK. It is not used to serve HTTP, OAuth or an upstream transport.

### Optional installed Claude Code health smoke

Install the packed Multiverse build into a separate consumer directory. With an already-installed Claude Code executable, run from this checkout:

```sh
node scripts/claude-code-smoke.mjs /absolute/path/to/claude /absolute/path/to/consumer
```

This opt-in script creates a disposable empty project, fresh HOME/client configuration and an empty Multiverse configuration. It does not inherit credentials, hooks, NODE_OPTIONS or proxy settings; telemetry/error reporting/auto-updates are disabled for the client process. It registers the consumer's installed stdio executable and requires `claude mcp list` to report Connected. Subprocesses are time/output bounded. It deletes the disposable project/configuration afterwards and never changes the owner's client configuration. No model prompt, website browser operation or login is invoked. The tested client is a separately installed test tool, not a production package dependency or an upstream API adapter.

Client health is distinct from live use: the remaining acceptance gate is an authorized installed-client session using sites/models/chat/close with a verified website connection.

### Tools

- `multiverse_sites`: offline seven-site configuration/mapping status; not a live readiness check.
- `multiverse_models`: actual enabled UI model IDs/names from the configured site profile. May open a local browser, sends no chat.
- `multiverse_chat`: `site`, discovered `model`, full exact `messages`, stable `agent`, and `conversationId`. Returns confirmed text, local conversation ID and cache status. No automatic retry/failover.
- `multiverse_close_conversation`: close that agent's managed local tab; does not delete website history.

MCP notifications propagate cancellation to the browser operation. A possibly submitted website turn remains uncertain after cancellation; server-side generation/billing may already have started. Server stdin closure or normal signal shutdown disposes managed resources. Force-killing a process can still leave browser data/processes.

## JavaScript harness

See [examples/harness.mjs](../examples/harness.mjs). The harness uses the same BrowserRuntime and fixed configured profiles, with no second provider transport:

```js
import { BrowserHarness } from "opencode-multiverse-auth/harness"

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

Optional AbortSignal arguments are accepted by `models`, `chat` and `closeConversation`. The browser runtime retains its existing text-only validation, completion checks, profile queues, history hashes, cache, tab bounds and fail-closed maps. No host adapter upgrades unverified website access into readiness.

## Registry cleanup versus committed authorization

rememberConnection resolves with a ConnectionSaveResult containing cleanupPending. A successful rename has committed the profile reference even if closing/unlinking the writer lock fails later. Callers must preserve that profile in this case, not treat it as an uncommitted authorization and delete it. The CLI reports BROWSER_CONNECTIONS_CLEANUP_PENDING without raw paths/descriptor errors. An uncertain lock close keeps the lock fail-closed; closing a browser or repeating login does not repair the registry lock. Never delete profiles or bypass locks as an automatic recovery. Failures before rename retain their original error and leave the old registry intact. No save or sign-in is automatically retried.
