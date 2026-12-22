# MaxRouter — DeepSeek Harness integration — native provider and MCP modes

This integration supports two separate DSH paths: an experimental native `LlmAdapter` that can make a mapped website model the primary model, and the official DSH MCP client that exposes MaxRouter browser operations as companion tools. Both reuse the same local browser runtime; neither adds an upstream API, proxy or HTTP listener.

There are two distinct ways to use a website model with an agent:

- **MCP companion mode:** DSH's selected primary model stays in charge and calls MaxRouter browser tools as separate text-advice tools — or, when it explicitly passes its tool schemas to `maxrouter_chat`, as a host-executed tool loop whose one returned `toolCall` DSH executes under its own permissions; it then continues with its own filesystem, shell and other DSH tools. The MCP server itself executes no local tool.
- **Also available experimentally: website model as DSH's primary LLM provider.** This repository includes a DSH `LlmAdapter` plugin with eight registered routes (Duck.ai, G4F, AskAI, T3, Gemma, Infinall, Arena and DeepSeek Chat). Only connected sites whose driver validates expose models; at this revision Duck.ai and Gemma are selectable, Arena is candidate-structural (conditional dispatch only), DeepSeek Chat lists four toggle modes only signed-in, and G4F/AskAI/T3/Infinall fail closed with zero models. This is a browser text bridge, not native website function calling, and still needs acceptance in an installed DSH session.

The configuration below follows DSH's official [`dsh-mcp-client` package guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md), which documents stdio servers, the `serverName` namespace and the `mcp__<serverName>__<tool>` model-facing tool names.

## Requirements

- Windows 10/11 (the supported product platform; macOS and Linux are not supported — POSIX-shell snippets in this repository are source-checkout/CI equivalents only), Node.js 20+, a local graphical desktop and installed Chrome or Edge for this repository's browser runtime.
- **The DSH host has a separate, newer Node requirement.** The official DSH CLI manifest checked on 2026-12-19 identifies version `0.3.0-rc.4` and declares Node.js `^24.22.3 || >=26.13.1`. Run DSH itself on a Node version satisfying the engine of the exact DSH release you install; the MaxRouter package's Node 20 minimum does not lower DSH's requirement.
- The MaxRouter repository installed at a stable path with its npm dependencies installed.
- A DSH installation with its core `@deepseek-ai/dsh-llm`, `@deepseek-ai/cordis`, `@deepseek-ai/dsh-brand` and `@deepseek-ai/schemastery` packages; `@deepseek-ai/dsh-mcp-client` is needed only for MCP companion mode.
- A private local configuration directory shared by the connection command and the DSH process (and by its MCP child when companion mode is used).

The browser must be available to the same logged-in desktop user that runs DSH or its MCP process. Do not run the login step in a remote/headless preview.

### DSH compatibility snapshot

The native adapter's API shape was reviewed against the official DSH `0.3.0-rc.4` source/package metadata available on 2026-12-19. This is a moving target, not a broad version-compatibility claim: the upstream project labels itself **Developer preview** and explicitly warns that compatibility-breaking changes will occur. Versions other than that snapshot are unverified. Check the [official DSH README](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/README.md) and [CLI package manifest](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/apps/cli/package.json) before updating DSH.

The native adapter source imports DSH runtime packages from the DSH installation. The absolute plugin path below does not bundle or install those packages. They must be resolvable from the DSH runtime/plugin profile. The repository's root `tsconfig.json` includes only `src/**/*.ts`, so the adapter files under `integrations/deepseek-harness/` are **not** part of the normal `npm run typecheck`. A separate `npm run typecheck:dsh` check compiles them against the pinned DSH `0.3.0-rc.4` type-package snapshot used by CI; this is compile-time coverage, not a load test against your exact DSH installation. The Bun contract tests do not replace type-checking. No installed DSH load or end-to-end tool acceptance has been completed yet.

## 1. Install MaxRouter

Keep a permanent checkout path, for example:

```powershell
cd C:\path\to\maxrouter
npm ci
npm run build
```

The MCP executable is `bin/maxrouter-mcp.mjs`. It uses Node.js stdio; it does not listen on a network port.

## 2. Authorize a site outside the agent tool loop

Choose one private config folder and use exactly the same path for the connection command and the DSH process. For example:

```powershell
$env:MAXROUTER_CONFIG_DIR = 'C:\Users\<you>\AppData\Local\maxrouter-config'
node 'C:\path\to\maxrouter\bin\maxrouter.mjs' connect gemma
```

Complete the website flow in the visible isolated browser and confirm the session/model list. Duck.ai and Gemma offer guest access; other sites may require you to sign in manually where the site permits it.

A successful connection saves a local profile reference in `connections.json` beside `browser.json`. The reference is not an API key. Keep the directory private; it controls access to local browser profiles. Do not place cookies, passwords or tokens in `cordis.yml`. The native provider plugin reads this file in the DSH process itself: its environment must contain the same `MAXROUTER_CONFIG_DIR`. Setting the variable only for the one-time connection command is not enough when DSH is launched by another process. After connecting, launch DSH from that same PowerShell session so it inherits the variable; for a desktop-launched DSH, configure the same variable in that application's environment.

All eight provider route names are registered in the native adapter. Only Duck.ai and Gemma currently pass the offline chat-map check and can expose selectable models; G4F, AskAI, T3, Infinall and Arena remain registered but return no model options and refuse chat until each map is reviewed. Authorization cannot create missing selectors or bypass CAPTCHA/rate-limit gates. See [READINESS](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md).

## 3. Add the MCP client row to the active DSH profile patch

DSH profiles are layered: bundle layers (including the official `dsh-base` coding plane) apply first, then the profile's user patch layer, `cordis.patch.yml`. New plugins enter through an `- insert:` row in that patch layer (or an equivalent `--patch` overlay file); a patch row naming an existing entry id replaces that entry's whole config. Copy this insert row into the active profile's `cordis.patch.yml`. Replace both absolute paths with real Windows paths. Do not replace unrelated DSH entries.

```yaml
- insert:
    - id: mcp-maxrouter
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: maxrouter
        transport: stdio
        toolCallTimeoutMs: 480000
        reconnect:
          enabled: false
        command: node
        args:
          - 'C:/path/to/maxrouter/bin/maxrouter-mcp.mjs'
        env:
          MAXROUTER_CONFIG_DIR: 'C:/Users/<you>/AppData/Local/maxrouter-config'
```

`reconnect.enabled: false` is deliberate: a lost MCP connection must never silently resend a website chat turn. After a disconnect, inspect the browser state and reload the profile to reconnect. The `serverName` must be unique among live MCP client instances in the same registration scope. Set `toolCallTimeoutMs: 480000` (eight minutes). DSH's default is 60 seconds, but one MaxRouter host turn may use up to 120 seconds of total active time (queue, preparation, repair/chunk sends and generation share one deadline) plus up to 300 seconds of shared human CAPTCHA pause. The eight-minute MCP bound leaves room for that documented bound plus cleanup; it does not extend the browser's own limit or bypass a challenge.

A matching starting example is [`examples/deepseek-harness-mcp.cordis.yml`](../examples/deepseek-harness-mcp.cordis.yml).

## 4. Verify that DSH sees the tools

After restarting/reloading the DSH composition, inspect the model's tool list. With `serverName: maxrouter`, the six primary names are (the `multiverse_*` compatibility aliases are also registered):

| DSH tool name | Purpose |
|---|---|
| `mcp__maxrouter__maxrouter_sites` | Offline status for the eight fixed sites and their mappings |
| `mcp__maxrouter__maxrouter_models` | Read the currently selectable UI model IDs/names for one connected site; sends no chat |
| `mcp__maxrouter__maxrouter_chat` | Send one text turn through the site's browser UI |
| `mcp__maxrouter__maxrouter_close_conversation` | Close the local managed conversation tab |
| `mcp__maxrouter__maxrouter_model_test` | Tiered L0–L5 model-test protocol for one exact identity; dispatch-free by default |
| `mcp__maxrouter__maxrouter_status` | Read-only checkpoint/stall/discovery status; opens no browser |

The server is intentionally stdio-only. It validates the site and message fields, propagates cancellation, returns bounded diagnostics, and disposes browser resources when the DSH client disconnects.

For a first check, ask the DSH primary model to:

1. Call `mcp__maxrouter__maxrouter_sites` and identify which sites have a complete map.
2. Call `mcp__maxrouter__maxrouter_models` for `gemma`.
3. Use an exact model ID returned by that tool and call `mcp__maxrouter__maxrouter_chat` with a new, stable `agent` and `conversationId`.

The model ID must come from the live UI list; never invent one. Keep the same `site`, `model`, `agent`, `conversationId` and exact full message history for continuation turns. A new task should use a new conversation ID.

## Behavior and limits

- DSH's selected primary model remains the model that plans and performs coding. MaxRouter returns website text as an MCP tool result; it does not convert Duck.ai/Gemma into a DSH provider.
- The website response is **untrusted reference text**. It cannot authorize DSH file edits, shell commands, policy changes, cookie handling or permission changes. DSH remains responsible for its own tool execution and approvals.
- The bridge is text-only: no images/attachments, no native website token streaming and no website-side native function calling.
- The MCP tool makes one website turn at a time. If a turn may have been submitted when cancellation or timeout occurs, inspect the browser tab; it is not automatically retried or moved to another model.
- CAPTCHA, site access restrictions and rate limits are never solved, hidden or bypassed.
- Incomplete site maps return a precise failure such as `BROWSER_MAPPING_REQUIRED`; do not repeatedly retry or import more cookies to repair a missing selector map.
- Do not let untrusted users select other agents' conversation IDs or change the trusted private config path.

## Troubleshooting

| Diagnostic | Meaning / next action |
|---|---|
| `BROWSER_LOGIN_REQUIRED` | The DSH process cannot see a saved profile for that site. Re-run the local connection step with the same `MAXROUTER_CONFIG_DIR`. |
| `BROWSER_MAPPING_REQUIRED` | The selected site has no reviewed chat map; only the two currently mapped sites can proceed. |
| `BROWSER_MODEL_UNAVAILABLE` | Refresh the model list and select an exact currently enabled UI model. |
| `BROWSER_CAPTCHA_REQUIRED` | Solve the challenge yourself in the already-open browser window. Do not automate or bypass it. |
| `BROWSER_TURN_UNCERTAIN` | Inspect the browser tab before continuing. Do not replay the turn. |

Close another host using the same browser profile before starting DSH. A profile lock is not bypassed. After changing local connection references, restart the MCP process so it reloads them.

## Coding-agent composition (Windows)

The native website-model adapter is only the LLM route. **The local DSH capabilities perform the actual coding work, and the official `dsh-base` bundle already mounts them** under canonical row ids: `working-directory`(+context), `sandbox`, `sandbox-policy`, `approval`, `fs-sandbox`, `fs-observation-policy` (disabled by default), `tool-fs` (read/write/edit/apply_patch), `tool-fs-search` (glob/grep), `spill-local` + `spill-policy`, `subprocess`, `shell-env`, `pwsh-sandbox`, `jobs`, `tool-pwsh`, `tool-jobs`, `tool-todo`, `session-projection`, `subagent`, `subagent-spawn-in-process` (provider `spawn`), `tool-subagent` and `tool-subagent-control`. Mounting the same plugins again under new ids would duplicate service and tool registrations, so [`examples/deepseek-harness-coding.cordis.yml`](../examples/deepseek-harness-coding.cordis.yml) is a **profile patch overlay**: copy its rows into the active profile's `cordis.patch.yml` (or pass the file with `--patch`). It inserts only the MaxRouter provider and overrides canonical rows by id. A patch row replaces the named row's **whole config**, so every override restates the fields it keeps; change the adapter plugin path and every `C:/path/to/workspace` fallback to real absolute paths.

When creating a DSH Session, choose that same project directory as the Session's initial working directory in the Host UI; the `dsh-working-directory` service is Session-scoped and does not have a `defaultDirectory` Cordis option. The DSH Session's initial working directory is authoritative; `sandbox-policy.workspaceRoot` and `fs-sandbox.cwd` in the example are matching fallback/sandbox roots and should point to that same project directory.

| Capability | Where it comes from at DSH 0.3.0-rc.4 |
|---|---|
| Read, create, write, edit, apply patch | base `fs-sandbox` + `tool-fs`; patch enables `fs-observation-policy` (read-before-mutation) and sets `readImage: false` for the text-only route |
| Find files and search contents | base `tool-fs-search` (glob/grep); patch sets `sampleOverCapGlobResults: true`; base `spill-local` + patch `spill-policy` (`maxInlineTokens: 12500`) keep full over-cap results retrievable from a locator |
| Run tests, builds and scripts | base `pwsh-sandbox` + `tool-pwsh` (sandboxed PowerShell; background execution and timeout promotion restated) |
| Start, inspect, poll and stop long tasks (background jobs/polling) | base `jobs` registry (patch bounds concurrency/retention) + `tool-jobs` (patch bounds waits and automatic completion wakeups) |
| Maintain a visible task checklist | base `tool-todo`; patch restates `allowParallelInProgress: true` |
| Delegate bounded tasks and interrupt children | base `subagent` + `subagent-spawn-in-process` (`spawn`) + `tool-subagent` / `tool-subagent-control`; patch sets `interrupt: true` and `maxDepth: 2` (root → child → one further generation; deeper delegation is rejected) |
| Discover available child-model routes | patch sets `modelDiscovery: true` on the spawn tool (`list_subagent_models`) |
| Choose a child model independently | patch sets `modelSelection: true`, restricted by the Host's authorized model-selection routes |

**Web/Desktop surface:** the Web bundle disables the base agent-plane rows (`tool-fs`, `tool-fs-search`, `tool-pwsh`, `tool-jobs`, `tool-subagent`, and siblings) and each Session mounts an agent preset instead. The shipped standard preset already provides the file/search/PowerShell/jobs/todo tools and a `workflowEngine: true` delegation group whose spawn tool enables both model discovery and selection. On Web, this overlay's host-plane overrides (`sandbox-policy`, `approval`, `fs-sandbox`, `fs-observation-policy`, `spill-policy`, `jobs`) still apply; the agent-plane overrides govern TUI/headless profiles, and the equivalent Web changes (`readImage` off, subagent `maxDepth` 2, interrupt on) are made in the Web preset editor and the Plugins → Subagent settings rather than by re-enabling disabled root rows. In the DSH Host's Subagent model-selection settings, explicitly authorize the MaxRouter provider routes child agents may use; with the setting disabled or no authorized routes, only the parent's current route is permitted, and an unauthorized provider/model pair is rejected before child creation.

The example uses `workspace-write` as the default sandbox mode and `policy: ask` for approvals. The DSH host must have an approval answerer/UI for `policy: ask`; otherwise approval requests fail closed. On Windows, DSH's PowerShell sandbox must report that enforcement is available; a sandbox failure must never be worked around by switching to unrestricted mode.

Important security limit: DSH's filesystem sandbox constrains mutations, while its read path still follows local filesystem behavior. Its PowerShell sandbox is an OS-level same-world restriction, not a disposable VM/container. For untrusted repositories or complete read/network isolation, run DSH inside a separate OS account, container or disposable VM. See the official [filesystem sandbox guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/fs/fs-sandbox), [process sandbox guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/sandbox/sandbox-local), [background-jobs guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/jobs/tool-jobs) and [subagent guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/subagent/tool-subagent).

The example intentionally does not enable image reads for the website route: the MaxRouter site bridge is text-only. DSH's own file tools may read files, but image reading also requires attachment storage and an image-capable selected DSH route.
## Provider adapter status

The experimental DSH-native provider adapter is included in this package at `integrations/deepseek-harness/index.ts`. It implements the official `LlmAdapter.stream()` / `GenerateOptions` / `StreamChunk` contract and registers all eight allowlisted routes with `ctx.llm.registerAdapter()`: `maxrouter-duckai`, `maxrouter-g4f`, `maxrouter-askai`, `maxrouter-t3-chat`, `maxrouter-gemma`, `maxrouter-infinall`, `maxrouter-arena` and `maxrouter-deepseek`. A route being registered does not mean it has selectable models or a complete chat map. See the native provider section below and DSH's official [LLM adapter guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md).

## Native provider mode (experimental)

This mode makes a connected website model the DSH agent's selected LLM provider. The adapter registers eight stable default routes, plus any per-account routes you add to `config.providers` as `maxrouter-<site>--<accountId>` (the stable account ID from `maxrouter_sites`/`maxrouter_status`, never a label or email; see [ACCOUNTS.md](ACCOUNTS.md)). The adapter runs the shared multi-account harness: a default route selects the site's active account explicitly and lists that account's `ui3-…` identities, a per-account route selects exactly that account (unknown/disabled/not-connected accounts fail with precise `MAXROUTER_BROWSER_ACCOUNT_*` codes and are never substituted), and conversation/checkpoint identity is bound to site+account+Session so two accounts never share a tab. Registry changes are picked up on DSH restart. Only a site with both a saved connection and a reviewed chat map exposes model IDs. It discovers exact enabled IDs from the website UI, converts DSH messages and active tool schemas to the existing browser bridge, and maps one returned website tool marker into the DSH-native tool-call block. DSH's own agent loop executes the local tools and sends the correlated result on the next model turn.

### 1. Add the provider adapter plugin

The adapter is shipped at integrations/deepseek-harness/index.ts. DSH's local TypeScript plugin loader requires an absolute file path. Replace the placeholder below with the actual absolute path to this file inside your installed MaxRouter package, then copy the insert row into the active DSH profile's `cordis.patch.yml` (inserted plugin names may be absolute filesystem paths):

~~~yaml
- insert:
    - id: maxrouter-browser-provider
      name: 'C:/absolute/path/to/project/node_modules/maxrouter/integrations/deepseek-harness/index.ts'
      config:
        providers:
          - maxrouter-duckai
          - maxrouter-g4f
          - maxrouter-askai
          - maxrouter-t3-chat
          - maxrouter-gemma
          - maxrouter-infinall
          - maxrouter-arena
          - maxrouter-deepseek
~~~

The adapter imports the DSH LLM, brand, Cordis and Schemastery packages from the active DSH installation, plus `maxrouter/harness` from the installed MaxRouter package. The plugin path must be absolute (the DSH loader does not resolve it relative to `cordis.yml`). Ensure the DSH process inherits the same `MAXROUTER_CONFIG_DIR` used when authorizing the site. It is not a stand-alone LLM API server and creates no HTTP listener.

### 2. Authorize and discover

Use the same private MAXROUTER_CONFIG_DIR and visible browser connection procedure documented above. All eight routes are present, but only Duck.ai and Gemma currently pass the offline chat-map check. Restart DSH after connecting. The adapter's listModels(provider) reads the current enabled UI catalogue and never invents model IDs. If the site is not connected or the map is incomplete, it returns no selectable models with a coded gate diagnostic (`BROWSER_MAPPING_REQUIRED` / `BROWSER_LOGIN_REQUIRED`) recorded as `lastDiscoveryError` and logged once per provider until the gate clears. A coded discovery failure throws precisely as `MAXROUTER_<code>` with the sanitized `lastDiscoveryError` in the message instead of silently emptying the list, concurrent list/resolve calls for one site share one coalesced discovery, and discovery is never retried automatically.

Select the live maxrouter-gemma or maxrouter-duckai provider route and an exact model ID discovered from that UI. A programmatic agent may use ctx.llm.listModels('maxrouter-gemma') and then create an agent with that provider and model: models[0].id. The application that creates the Agent supplies a stable DSH `SessionId` in `ctx.agents.create({ sessionId, agentOptions: { provider, model } })`; the adapter hashes it into a stable, scoped local conversation identity.

### 3. Tool calls and limitations

The adapter exposes the DSH request's active ToolSchema[] to the site as OpenAI-compatible function schemas. A site model may request one tool by emitting the exact MaxRouter marker; the adapter returns one DSH tool-call block, then DSH's agent loop executes the tool and sends its result back. This is not a native tool API from Duck.ai/Gemma: the model can ignore or malformedly emit the marker, in which case the bridge fails closed. Parallel/multiple calls and token streaming from the site are unsupported.

Model names are the clean exact site label; capability state is structured, never a name suffix. DSH sends its active tool schemas on every agent turn and its model contract has no tool-capability field the adapter can gate on, so **the adapter gates the schemas itself**: they reach the website only for an exact identity with validated unexpired L4+ proof usable on this auth-blind face or a live owner tool opt-in for that exact `ui2-…`/`ui3-…` identity (the per-site `toolOptIns` config entry documented in [INSTALL-OPENCODE.md](INSTALL-OPENCODE.md) — structured tools-untested/owner-enabled state, risk acceptance, never a tier claim, expiring on its own and outranked by L4 proof or a recorded marker failure). An untested identity is refused before any schema or website turn is sent with `MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED` (a recorded marker failure: `MAXROUTER_BROWSER_TOOL_TEST_FAILED`); plain chat without schemas is not gated. Model-test claims persist in `model-test-claims.json` in the shared private config directory and reseed the shipped MCP/DSH harness on restart, but a single-auth (guest-only or signed-in-only) L4 claim surfaces only on exact-auth MCP listing/status — this face can use L4 proof only when both auth states hold it for the exact identity, so the opt-in is the shipped unlock here otherwise. Positive evidence is cached for at most ten minutes and never past its expiry, so tool turns do not rediscover between steps; a denial is never cached, so after adding the opt-in an explicit new message re-checks immediately.

The provider retry policy is set to zero because a timeout can leave a website turn uncertain; do not replay an uncertain request. Tool calls are always sequential (one per turn); DSH's `GenerateOptions` has no tool-choice field at this snapshot, so no forced-tool mode is promised. Tool results are forwarded with their exact text and an `is_error` flag; the runtime frames error results itself. The adapter validates a returned tool call against the request's active schemas before emitting it, and the conversation identity is a provider-scoped hash of the DSH `SessionId`, so switching sites inside one Session never reuses another site's website conversation, while the same provider+Session pair continues the same conversation across turns and host restarts.

Leave `temperature`, `maxTokens`, `stop` and reasoning-effort settings unset for MaxRouter routes: the adapter rejects them with `UNSUPPORTED_OPTION` rather than silently ignoring them, so a route-level sampling setting would fail every request. The same rejection applies to DSH auxiliary calls that carry an output cap — session-title generation and compaction summaries on a MaxRouter route fail explicitly (the fallback title is kept; no extra website turn is spent on a title), and compaction additionally needs a context capacity the website does not disclose, which is never invented. Long sessions therefore rely on the site's own conversation handling, not DSH compaction.

If a CAPTCHA or access gate appears, the turn pauses with a `MAXROUTER_BROWSER_CAPTCHA_REQUIRED` diagnostic. Solve the challenge yourself in the already-open browser window, then send a new message; the paused turn is never resent automatically, and no solver or bypass exists. DSH's core converts file attachments to read-only path-handle text and image blocks to text placeholders before they reach this text-only adapter. The website receives no binary file or image data and cannot read a workspace path itself; use DSH's own file tools to read project content, then pass the result as a tool result. It does not fabricate context limits, token usage, reasoning capability or pricing. Pure bridge tests do not establish live DSH acceptance. **No installed DSH process has yet loaded the adapter or completed a project-file tool call.** See the official LLM adapter guide at https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/llm-adapter.md.

### Stall resilience: timeouts, coded pauses and explicit resume

Facts from the pinned DSH 0.3.0-rc.4 contract: `GenerateOptions.signal` is the cancellation channel and the adapter must honour it; the agent loop cancels a step through that signal (`agent.cancel()` clears queued work and aborts the in-flight step). No model-call deadline was found in the pinned `dsh-llm` contract or the official adapter guide — the per-tool `timeoutMs` deadline policy governs tool execution, not LLM calls. The website side is the bound: one host turn uses up to about 120 seconds of total active time (queue/prep/repair/chunk/generation share one deadline) plus up to about 300 seconds of shared human CAPTCHA pause, then fails precisely as `BROWSER_HOST_TURN_TIMEOUT` (uncertain and never resent if already dispatched). The adapter is buffered, so DSH sees no chunks until the website response completes; a slow generation looks like a silent step, not token streaming. Whether a given DSH surface adds its own UI watchdog on top is unverified — see the acceptance checklist.

The provider retry policy is zero retries with a never-emitted sentinel retryable code (DSH rejects an empty list, and its default list would include `EMPTY_RESPONSE`/`TIMEOUT`). The host retry plugin therefore cannot replay an uncertain website turn, and the adapter never retries, resends, fails over or substitutes a model on its own.

Every stall surfaces as an explicitly coded `MAXROUTER_BROWSER_*` error in the Session with resume guidance. DSH's approval surface governs tool calls, not adapter errors, so a CAPTCHA/login pause is a diagnostic, not an approval prompt: solve the challenge or reconnect manually in the already-open browser window, then send a new message in the **same Session** — the provider-scoped conversation identity resumes the same website conversation. For `MAXROUTER_BROWSER_TURN_UNCERTAIN`, first inspect the website tab to see whether the turn landed; never replay it.

Before long tasks, checkpoint so a stall loses nothing: keep the todo list current, and snapshot the workspace (`git status`/`git diff` review, plus a commit or stash only with your approval). After a stall, resume from the todo state and the diff, not from memory.

Switching route/model after a stall is always explicit and human-chosen, never silent or automatic: select another authorized route/model yourself and paste a short handoff summary (goal, todo state, files changed with diff stat, last diagnostic code, what remains). A different provider starts a different website conversation by design; the handoff summary is its context.

### 4. Installed-DSH acceptance checklist (run on your Windows machine)

Fixture tests prove the adapter/bridge contract with a site-model double; they do not prove an installed DSH loads the plugin or that a real website model drives DSH tools. Run this checklist in order and record the DSH version, Node version, Windows/Office-free environment details, provider route and exact model id at each step. Stop at the first failure and keep the diagnostic code; do not retry an uncertain website turn.

1. **Install/version:** `dsh --version` reports the pinned `0.3.0-rc.4` (or record the exact newer version as unverified) and `node --version` satisfies `^24.22.3 || >=26.13.1`.
2. **Composition loads:** with the coding overlay in the profile `cordis.patch.yml`, DSH starts with no patch warnings (a warning means an override named a row id that does not exist in your profile) and no duplicate-registration errors. `--dump-config` shows one `maxrouter-browser-provider` insert and the canonical overridden rows.
3. **Provider discovery:** the model picker lists all eight `maxrouter-*` routes; only connected, mapped sites list models (Duck.ai/Gemma, plus DeepSeek Chat's four toggle modes after owner sign-in), the other five list none. Model ids shown are exact UI ids, never invented.
4. **Exact model + completed response:** select a listed model, send a plain question in a new Session whose working directory is a disposable test workspace; one completed text answer returns, with no token-usage figures fabricated in the UI.
5. **Sequential host tool call:** ask the model to read a known file. Exactly one DSH tool-call block appears, the approval UI asks (for mutating tools), DSH executes `read`, and the correlated result returns to the model in the same Session.
6. **Approved edit + command:** ask for a small edit plus a verification command. The edit is refused before a read (read-before-mutation), approved after, and the sandboxed PowerShell command runs inside the workspace; a command or write outside the workspace root is denied by the sandbox, not silently allowed.
7. **Same-session continuation:** a follow-up question that depends on the earlier file content is answered from the same website conversation (no new chat is created on the site), and restarting DSH and resuming the Session continues the same conversation identity.
8. **Background job polling:** start a long-running command in the background, poll it with the job tools, and confirm completion delivery wakes the Session at most the configured number of times.
9. **Child-model selection:** authorize one MaxRouter route in the Host Subagent model-selection settings, delegate a bounded subtask to that route, and confirm an unauthorized route is rejected and delegation deeper than `maxDepth: 2` is refused.
10. **Failure honesty:** disconnect a site (or pick an unmapped route's model by hand) and confirm the failure is a precise diagnostic with no automatic retry, no model substitution and no resend; trigger a site CAPTCHA only if the site presents one naturally and confirm the pause diagnostic tells you to solve it in the open window.

Until every step passes on a real installation, describe this integration as experimental and fixture-proven only.

## MCP companion mode

The separate @deepseek-ai/dsh-mcp-client integration remains available when a different primary DSH model should call MaxRouter site/model/chat tools for text advice, or drive the host-executed tool loop by explicitly passing schemas to `maxrouter_chat` (the server executes no local tool and refuses a returned call naming a tool the call did not offer). It does not make a website model the primary LLM provider.