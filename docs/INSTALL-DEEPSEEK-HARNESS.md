# DeepSeek Harness integration — browser sites as MCP tools

This integration uses DeepSeek Harness's **native MCP client** to expose Multiverse's local browser operations as tools. It does not add an upstream API, proxy or HTTP listener.

There are two distinct ways to use a website model with an agent:

- **Supported here: DSH primary model + Multiverse MCP tools.** DSH's selected model remains the agent's primary model. It can call Duck.ai, Gemma or another mapped site as a separate text-advice tool, then continue with its own filesystem, shell and other DSH tools.
- **Also available experimentally: website model as DSH's primary LLM provider.** This repository now includes a separate DSH `LlmAdapter` plugin for Duck.ai and Gemma. It is a browser text bridge, not native website function calling, and still needs acceptance in an installed DSH session.

The configuration below follows DSH's official [`dsh-mcp-client` package guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md), which documents stdio servers, the `serverName` namespace and the `mcp__<serverName>__<tool>` model-facing tool names.

## Requirements

- Windows 10/11, Node.js 20+, a local graphical desktop and installed Chrome or Edge. These are the current browser-runtime requirements of this repository.
- The Multiverse repository installed at a stable path with its npm dependencies installed.
- A DSH build/profile that includes `@deepseek-ai/dsh-mcp-client`.
- A private local configuration directory shared by the connection command and the DSH MCP process.

The browser must be available to the same logged-in desktop user that runs the MCP process. Do not run the login step in a remote/headless preview.

## 1. Install Multiverse

Keep a permanent checkout path, for example:

```powershell
cd C:\path\to\opencode-multiverse-auth
npm ci
npm run build
```

The MCP executable is `bin/multiverse-mcp.mjs`. It uses Node.js stdio; it does not listen on a network port.

## 2. Authorize a site outside the agent tool loop

Choose one private config folder and use exactly the same path for both commands. For example:

```powershell
$env:MULTIVERSE_CONFIG_DIR = 'C:\Users\<you>\AppData\Local\multiverse-config'
node 'C:\path\to\opencode-multiverse-auth\bin\opencode-multiverse-auth.mjs' connect gemma
```

Complete the website flow in the visible isolated browser and confirm the session/model list. Duck.ai and Gemma offer guest access; other sites may require you to sign in manually where the site permits it.

A successful connection saves a local profile reference in `connections.json` beside `browser.json`. The reference is not an API key. Keep the directory private; it controls access to local browser profiles. Do not place cookies, passwords or tokens in `cordis.yml`.

Only Duck.ai and Gemma currently pass the offline chat-map check. The other five sites fail closed until a reviewed map exists; authorization cannot create missing selectors or bypass CAPTCHA/rate-limit gates. See [READINESS](READINESS.md).

## 3. Add the MCP client row to the active DSH composition

Merge this row into the active DSH profile's `cordis.yml` (or its composition overlay). Replace both absolute paths with real Windows paths. Do not replace unrelated DSH entries.

```yaml
- id: mcp-multiverse
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: multiverse
    transport: stdio
    toolCallTimeoutMs: 360000
    command: node
    args:
      - 'C:/path/to/opencode-multiverse-auth/bin/multiverse-mcp.mjs'
    env:
      MULTIVERSE_CONFIG_DIR: 'C:/Users/<you>/AppData/Local/multiverse-config'
```

The `serverName` must be unique among live MCP client instances in the same registration scope. Set `toolCallTimeoutMs: 360000` (six minutes). DSH's default is 60 seconds, but Multiverse may wait up to 120 seconds for a normal site response and up to 300 seconds for a person to clear a CAPTCHA. The six-minute MCP bound leaves room for that documented human pause plus cleanup; it does not extend the browser's own limit or bypass a challenge.

A matching starting example is [`examples/deepseek-harness-mcp.cordis.yml`](../examples/deepseek-harness-mcp.cordis.yml).

## 4. Verify that DSH sees the tools

After restarting/reloading the DSH composition, inspect the model's tool list. With `serverName: multiverse`, the four names are:

| DSH tool name | Purpose |
|---|---|
| `mcp__multiverse__multiverse_sites` | Offline status for the seven fixed sites and their mappings |
| `mcp__multiverse__multiverse_models` | Read the currently selectable UI model IDs/names for one connected site; sends no chat |
| `mcp__multiverse__multiverse_chat` | Send one text turn through the site's browser UI |
| `mcp__multiverse__multiverse_close_conversation` | Close the local managed conversation tab |

The server is intentionally stdio-only. It validates the site and message fields, propagates cancellation, returns bounded diagnostics, and disposes browser resources when the DSH client disconnects.

For a first check, ask the DSH primary model to:

1. Call `mcp__multiverse__multiverse_sites` and identify which sites have a complete map.
2. Call `mcp__multiverse__multiverse_models` for `gemma`.
3. Use an exact model ID returned by that tool and call `mcp__multiverse__multiverse_chat` with a new, stable `agent` and `conversationId`.

The model ID must come from the live UI list; never invent one. Keep the same `site`, `model`, `agent`, `conversationId` and exact full message history for continuation turns. A new task should use a new conversation ID.

## Behavior and limits

- DSH's selected primary model remains the model that plans and performs coding. Multiverse returns website text as an MCP tool result; it does not convert Duck.ai/Gemma into a DSH provider.
- The website response is **untrusted reference text**. It cannot authorize DSH file edits, shell commands, policy changes, cookie handling or permission changes. DSH remains responsible for its own tool execution and approvals.
- The bridge is text-only: no images/attachments, no native website token streaming and no website-side native function calling.
- The MCP tool makes one website turn at a time. If a turn may have been submitted when cancellation or timeout occurs, inspect the browser tab; it is not automatically retried or moved to another model.
- CAPTCHA, site access restrictions and rate limits are never solved, hidden or bypassed.
- Incomplete site maps return a precise failure such as `BROWSER_MAPPING_REQUIRED`; do not repeatedly retry or import more cookies to repair a missing selector map.
- Do not let untrusted users select other agents' conversation IDs or change the trusted private config path.

## Troubleshooting

| Diagnostic | Meaning / next action |
|---|---|
| `BROWSER_LOGIN_REQUIRED` | The DSH process cannot see a saved profile for that site. Re-run the local connection step with the same `MULTIVERSE_CONFIG_DIR`. |
| `BROWSER_MAPPING_REQUIRED` | The selected site has no reviewed chat map; only the two currently mapped sites can proceed. |
| `BROWSER_MODEL_UNAVAILABLE` | Refresh the model list and select an exact currently enabled UI model. |
| `BROWSER_CAPTCHA_REQUIRED` | Solve the challenge yourself in the already-open browser window. Do not automate or bypass it. |
| `BROWSER_TURN_UNCERTAIN` | Inspect the browser tab before continuing. Do not replay the turn. |

Close another host using the same browser profile before starting DSH. A profile lock is not bypassed. After changing local connection references, restart the MCP process so it reloads them.

## Provider adapter status

DSH documents a separate custom provider path: implement `LlmAdapter.stream()` using its `GenerateOptions` and `StreamChunk` contracts, then register the adapter with `ctx.llm.registerAdapter()`. A proper Multiverse DSH provider would need to translate DSH message/tool-call history to the browser bridge, expose the site model catalogue, preserve stable provider/model identity, and return DSH-native text/tool-call chunks. That is a separate deliverable and is **not** claimed by this MCP integration. See DSH's official [LLM adapter guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md).

The present MCP mode is the supported way to use Multiverse from DSH without pretending it is a native DSH LLM provider.

## Native provider mode (experimental)

This mode makes a connected Duck.ai or Gemma website model the DSH agent's selected LLM provider. The adapter registers two stable routes, discovers actual model IDs from the website UI, converts DSH messages and active tool schemas to the existing browser bridge, and maps one returned website tool marker into the DSH-native tool-call block. DSH's own agent loop executes the local tools and sends the correlated result on the next model turn.

### 1. Add the provider adapter plugin

The adapter is shipped at integrations/deepseek-harness/index.ts. Merge this row into the active DSH profile's cordis.yml:

~~~yaml
- id: multiverse-browser-provider
  name: './node_modules/opencode-multiverse-auth/integrations/deepseek-harness/index.ts'
  config:
    providers:
      - multiverse-duckai
      - multiverse-gemma
~~~

The adapter imports the DSH LLM, brand, Cordis and Schemastery packages from the active DSH installation, plus opencode-multiverse-auth/harness from the installed Multiverse package. It is not a stand-alone LLM API server and creates no HTTP listener.

### 2. Authorize and discover

Use the same private MULTIVERSE_CONFIG_DIR and visible browser connection procedure documented above. Only Duck.ai and Gemma currently pass the offline chat-map check. Restart DSH after connecting. The adapter's listModels(provider) reads the current enabled UI catalogue and never invents model IDs. If the site is not connected or the map is incomplete, it returns no selectable models.

Select the live multiverse-gemma or multiverse-duckai provider route and an exact model ID discovered from that UI. A programmatic agent may use ctx.llm.listModels('multiverse-gemma') and then create an agent with that provider and model: models[0].id. DSH supplies a stable sessionId; the adapter hashes it into a stable, scoped local conversation identity.

### 3. Tool calls and limitations

The adapter exposes the DSH request's active ToolSchema[] to the site as OpenAI-compatible function schemas. A site model may request one tool by emitting the exact Multiverse marker; the adapter returns one DSH tool-call block, then DSH's agent loop executes the tool and sends its result back. This is not a native tool API from Duck.ai/Gemma: the model can ignore or malformedly emit the marker, in which case the bridge fails closed. Parallel/multiple calls and token streaming from the site are unsupported.

The provider retry policy is set to zero because a timeout can leave a website turn uncertain; do not replay an uncertain request. Image and file blocks are rejected, and the adapter does not fabricate context limits, token usage, reasoning capability or pricing. Pure bridge tests do not establish live DSH acceptance. **No installed DSH process has yet loaded the adapter or completed a project-file tool call.** See the official LLM adapter guide at https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md.

## MCP companion mode

The separate @deepseek-ai/dsh-mcp-client integration remains available when a different primary DSH model should call Multiverse site/model/chat tools for text advice. It does not make a website model the primary LLM provider.