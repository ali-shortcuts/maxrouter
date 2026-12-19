# DeepSeek Harness integration — native provider and MCP modes

This integration supports two separate DSH paths: an experimental native `LlmAdapter` that can make a mapped website model the primary model, and the official DSH MCP client that exposes Multiverse browser operations as companion tools. Both reuse the same local browser runtime; neither adds an upstream API, proxy or HTTP listener.

There are two distinct ways to use a website model with an agent:

- **MCP companion mode:** DSH's selected primary model stays in charge and calls Multiverse browser tools as separate text-advice tools; it then continues with its own filesystem, shell and other DSH tools.
- **Also available experimentally: website model as DSH's primary LLM provider.** This repository includes a DSH `LlmAdapter` plugin with seven registered routes (Duck.ai, G4F, AskAI, T3, Gemma, Infinall and Arena). Only connected sites with complete reviewed chat maps expose models; at this revision Duck.ai and Gemma pass that gate. This is a browser text bridge, not native website function calling, and still needs acceptance in an installed DSH session.

The configuration below follows DSH's official [`dsh-mcp-client` package guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md), which documents stdio servers, the `serverName` namespace and the `mcp__<serverName>__<tool>` model-facing tool names.

## Requirements

- Windows 10/11, Node.js 20+, a local graphical desktop and installed Chrome or Edge for this repository's browser runtime.
- **The DSH host has a separate, newer Node requirement.** The official DSH CLI manifest checked on 2026-12-19 identifies version `0.3.0-rc.4` and declares Node.js `^24.22.3 || >=26.13.1`. Run DSH itself on a Node version satisfying the engine of the exact DSH release you install; the Multiverse package's Node 20 minimum does not lower DSH's requirement.
- The Multiverse repository installed at a stable path with its npm dependencies installed.
- A DSH installation with its core `@deepseek-ai/dsh-llm`, `@deepseek-ai/cordis`, `@deepseek-ai/dsh-brand` and `@deepseek-ai/schemastery` packages; `@deepseek-ai/dsh-mcp-client` is needed only for MCP companion mode.
- A private local configuration directory shared by the connection command and the DSH process (and by its MCP child when companion mode is used).

The browser must be available to the same logged-in desktop user that runs DSH or its MCP process. Do not run the login step in a remote/headless preview.

### DSH compatibility snapshot

The native adapter's API shape was reviewed against the official DSH `0.3.0-rc.4` source/package metadata available on 2026-12-19. This is a moving target, not a broad version-compatibility claim: the upstream project labels itself **Developer preview** and explicitly warns that compatibility-breaking changes will occur. Versions other than that snapshot are unverified. Check the [official DSH README](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/README.md) and [CLI package manifest](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/apps/cli/package.json) before updating DSH.

The native adapter source imports DSH runtime packages from the DSH installation. The absolute plugin path below does not bundle or install those packages. They must be resolvable from the DSH runtime/plugin profile. The repository's root `tsconfig.json` includes only `src/**/*.ts`, so the adapter files under `integrations/deepseek-harness/` are **not** part of the normal `npm run typecheck`. A separate `npm run typecheck:dsh` check compiles them against the pinned DSH `0.3.0-rc.4` type-package snapshot used by CI; this is compile-time coverage, not a load test against your exact DSH installation. The Bun contract tests do not replace type-checking. No installed DSH load or end-to-end tool acceptance has been completed yet.

## 1. Install Multiverse

Keep a permanent checkout path, for example:

```powershell
cd C:\path\to\opencode-multiverse-auth
npm ci
npm run build
```

The MCP executable is `bin/multiverse-mcp.mjs`. It uses Node.js stdio; it does not listen on a network port.

## 2. Authorize a site outside the agent tool loop

Choose one private config folder and use exactly the same path for the connection command and the DSH process. For example:

```powershell
$env:MULTIVERSE_CONFIG_DIR = 'C:\Users\<you>\AppData\Local\multiverse-config'
node 'C:\path\to\opencode-multiverse-auth\bin\opencode-multiverse-auth.mjs' connect gemma
```

Complete the website flow in the visible isolated browser and confirm the session/model list. Duck.ai and Gemma offer guest access; other sites may require you to sign in manually where the site permits it.

A successful connection saves a local profile reference in `connections.json` beside `browser.json`. The reference is not an API key. Keep the directory private; it controls access to local browser profiles. Do not place cookies, passwords or tokens in `cordis.yml`. The native provider plugin reads this file in the DSH process itself: its environment must contain the same `MULTIVERSE_CONFIG_DIR`. Setting the variable only for the one-time connection command is not enough when DSH is launched by another process. After connecting, launch DSH from that same PowerShell session so it inherits the variable; for a desktop-launched DSH, configure the same variable in that application's environment.

All seven provider route names are registered in the native adapter. Only Duck.ai and Gemma currently pass the offline chat-map check and can expose selectable models; G4F, AskAI, T3, Infinall and Arena remain registered but return no model options and refuse chat until each map is reviewed. Authorization cannot create missing selectors or bypass CAPTCHA/rate-limit gates. See [READINESS](READINESS.md).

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

## Coding-agent composition (Windows)

The native website-model adapter is only the LLM route. **The local DSH capabilities perform the actual coding work.** Merge [`examples/deepseek-harness-coding.cordis.yml`](../examples/deepseek-harness-coding.cordis.yml) into the active DSH profile's `cordis.yml`; do not replace the core profile. Change the adapter plugin path and every `C:/path/to/workspace` fallback to real absolute paths. When creating a DSH Session, choose that same project directory as the Session's initial working directory in the Host UI; the `dsh-working-directory` service is Session-scoped and does not have a `defaultDirectory` Cordis option.

| Capability | DSH tools/services |
|---|---|
| Read, create, write, edit, apply patch | `dsh-fs-sandbox`, `dsh-tool-fs` |
| Find files and search contents | `dsh-tool-fs-search` (glob/grep), `dsh-spill-local` + `dsh-spill-policy` for full over-cap results |
| Run tests, builds and scripts | `dsh-pwsh-sandbox`, `dsh-tool-pwsh` |
| Start, inspect, poll and stop long tasks (background jobs/polling) | `dsh-jobs-local`, `dsh-tool-jobs` |
| Maintain a visible task checklist | `dsh-tool-todo` |
| Delegate bounded tasks and interrupt children | `dsh-subagent-spawn-in-process` plus `dsh-tool-subagent` / `dsh-tool-subagent-control` inside a `cordis:group` isolated with `workflowEngine: true` |
| Discover available child-model routes | `modelDiscovery: true` on the spawn tool (`list_subagent_models`) |
| Choose a child model independently | `modelSelection: true` on the spawn tool, restricted by the Host's authorized model-selection routes |

The DSH Session's initial working directory is authoritative; `sandbox-policy.workspaceRoot` and `fs-sandbox.cwd` in the example are matching fallback/sandbox roots and should point to that same project directory. The example uses `workspace-write` as the default sandbox mode, enables read-before-mutation checks, limits background jobs, bounds automatic job-completion wakeups, and mounts the delegation tools inside DSH's required isolated `workflowEngine` group. It also adds session-scoped spill storage so large search results can be retrieved from a locator after the model sees a bounded preview. The spawn tool sets `maxDepth: 2`: the root agent may create a child and that child may create one further generation; deeper delegation is rejected. It also enables both `modelDiscovery` and `modelSelection` on the in-process spawn tool. In the DSH Host's Subagent model-selection settings, explicitly authorize the Multiverse provider routes you want child agents to use; with the setting disabled or no authorized routes, the child falls back to the parent's current route, and an unauthorized provider/model pair is rejected before child creation. The DSH host must have an approval answerer/UI for `policy: ask`; otherwise approval requests fail closed. On Windows, DSH's PowerShell sandbox must report that enforcement is available; a sandbox failure must never be worked around by switching to unrestricted mode.

Important security limit: DSH's filesystem sandbox constrains mutations, while its read path still follows local filesystem behavior. Its PowerShell sandbox is an OS-level same-world restriction, not a disposable VM/container. For untrusted repositories or complete read/network isolation, run DSH inside a separate OS account, container or disposable VM. See the official [filesystem sandbox guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/fs/fs-sandbox), [process sandbox guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/sandbox/sandbox-local), [background-jobs guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/jobs/tool-jobs) and [subagent guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/subagent/tool-subagent).

The example intentionally does not enable image reads for the website route: the Multiverse site bridge is text-only. DSH's own file tools may read files, but image reading also requires attachment storage and an image-capable selected DSH route.
## Provider adapter status

The experimental DSH-native provider adapter is included in this package at `integrations/deepseek-harness/index.ts`. It implements the official `LlmAdapter.stream()` / `GenerateOptions` / `StreamChunk` contract and registers all seven allowlisted routes with `ctx.llm.registerAdapter()`: `multiverse-duckai`, `multiverse-g4f`, `multiverse-askai`, `multiverse-t3-chat`, `multiverse-gemma`, `multiverse-infinall` and `multiverse-arena`. A route being registered does not mean it has selectable models or a complete chat map. See the native provider section below and DSH's official [LLM adapter guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md).

## Native provider mode (experimental)

This mode makes a connected website model the DSH agent's selected LLM provider. The adapter registers seven stable routes, but only a site with both a saved connection and a reviewed chat map exposes model IDs. It discovers exact enabled IDs from the website UI, converts DSH messages and active tool schemas to the existing browser bridge, and maps one returned website tool marker into the DSH-native tool-call block. DSH's own agent loop executes the local tools and sends the correlated result on the next model turn.

### 1. Add the provider adapter plugin

The adapter is shipped at integrations/deepseek-harness/index.ts. DSH's local TypeScript plugin loader requires an absolute file path. Replace the placeholder below with the actual absolute path to this file inside your installed Multiverse package, then merge the row into the active DSH profile's cordis.yml:

~~~yaml
- id: multiverse-browser-provider
  name: 'C:/absolute/path/to/project/node_modules/opencode-multiverse-auth/integrations/deepseek-harness/index.ts'
  config:
    providers:
      - multiverse-duckai
      - multiverse-g4f
      - multiverse-askai
      - multiverse-t3-chat
      - multiverse-gemma
      - multiverse-infinall
      - multiverse-arena
~~~

The adapter imports the DSH LLM, brand, Cordis and Schemastery packages from the active DSH installation, plus `opencode-multiverse-auth/harness` from the installed Multiverse package. The plugin path must be absolute (the DSH loader does not resolve it relative to `cordis.yml`). Ensure the DSH process inherits the same `MULTIVERSE_CONFIG_DIR` used when authorizing the site. It is not a stand-alone LLM API server and creates no HTTP listener.

### 2. Authorize and discover

Use the same private MULTIVERSE_CONFIG_DIR and visible browser connection procedure documented above. All seven routes are present, but only Duck.ai and Gemma currently pass the offline chat-map check. Restart DSH after connecting. The adapter's listModels(provider) reads the current enabled UI catalogue and never invents model IDs. If the site is not connected or the map is incomplete, it returns no selectable models.

Select the live multiverse-gemma or multiverse-duckai provider route and an exact model ID discovered from that UI. A programmatic agent may use ctx.llm.listModels('multiverse-gemma') and then create an agent with that provider and model: models[0].id. The application that creates the Agent supplies a stable DSH `SessionId` in `ctx.agents.create({ sessionId, agentOptions: { provider, model } })`; the adapter hashes it into a stable, scoped local conversation identity.

### 3. Tool calls and limitations

The adapter exposes the DSH request's active ToolSchema[] to the site as OpenAI-compatible function schemas. A site model may request one tool by emitting the exact Multiverse marker; the adapter returns one DSH tool-call block, then DSH's agent loop executes the tool and sends its result back. This is not a native tool API from Duck.ai/Gemma: the model can ignore or malformedly emit the marker, in which case the bridge fails closed. Parallel/multiple calls and token streaming from the site are unsupported.

The provider retry policy is set to zero because a timeout can leave a website turn uncertain; do not replay an uncertain request. DSH's core converts file attachments to read-only path-handle text and image blocks to text placeholders before they reach this text-only adapter. The website receives no binary file or image data and cannot read a workspace path itself; use DSH's own file tools to read project content, then pass the result as a tool result. The adapter rejects `temperature`, `maxTokens`, `stop` and `reasoningEffort` with DSH's `UNSUPPORTED_OPTION` code rather than silently ignoring them. It does not fabricate context limits, token usage, reasoning capability or pricing. Pure bridge tests do not establish live DSH acceptance. **No installed DSH process has yet loaded the adapter or completed a project-file tool call.** See the official LLM adapter guide at https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md.

## MCP companion mode

The separate @deepseek-ai/dsh-mcp-client integration remains available when a different primary DSH model should call Multiverse site/model/chat tools for text advice. It does not make a website model the primary LLM provider.