# MaxRouter — OpenCode 2.x integration — site models with host coding tools

There are **two different integration modes**. Use Mode A when you want Duck.ai, Gemma or another registered website model to act as the OpenCode model and request OpenCode's local file/edit/shell tools. Use Mode B when a separate primary model should drive a site model through MCP — as text advice, or as a host-executed tool loop when the primary explicitly passes its tool schemas to `maxrouter_chat`.

## Mode A: OpenCode provider plugin

**Experimental host-tool bridge.**

In this mode, the package is loaded as an OpenCode plugin and registers the eight site-backed providers through the package root. When the local account registry (`accounts.json` in the shared config directory) exists, OpenCode 2.x setup registers one extra provider per enabled slot>=2 account (`maxrouter-<site>--<accountId>`, named `MaxRouter · <Site> · <Label>`, bound to that account's isolated profile and `ui3-…` model identities) beside the legacy entries, and each legacy entry registers only while that site's slot 1 is enabled — a disabled, removed or never-created slot 1 registers no legacy entry for that site (add or enable slot 1, then restart). With no registry file (legacy-only install) all eight legacy entries register as before. Slot 1 keeps its shipped site-id route and `ui2-…` identities so existing selections keep working. Registry changes are picked up on OpenCode restart; a corrupt registry registers no per-account entry (its precise code is logged), never guesses an account, and leaves the legacy entries registered. A site model receives the function-tool schemas supplied by OpenCode. If it needs a local operation, it must return the bridge's exact text marker; the plugin converts that marker into a standard assistant `tool_calls` response. **OpenCode executes the actual tool** (read, edit, search, terminal, etc.) with its own permission and workspace rules. The tool result is then returned to the site model as untrusted data so the model can continue.

This is not native function calling implemented by Duck.ai/Gemma/Arena. It is an experimental adapter over their text UI. It supports one sequential function call per turn, not parallel calls. A model may ignore the marker format or produce invalid arguments; those cases fail closed or remain ordinary text and do not prove that a tool ran. The host remains responsible for validating the function arguments against its registered tool schema and applying permissions.

### 1. Build the local package

Requirements for this repository: Windows 10/11 (the supported product platform; macOS and Linux are not supported, and any POSIX-shell snippets in this repository are source-checkout/CI equivalents, not a supported macOS/Linux product route), Node.js 20+, a graphical desktop, and installed Chrome or Edge. Use a stable checkout path; do not point OpenCode at a temporary download directory.

From the repository directory:

```sh
npm ci
npm run build
```

The configured plugin path must be the **package directory**, not a path to `opencode2.mjs` or another individual file.

### 2. Load the package in OpenCode

Merge this entry into the project's `opencode.json` / `opencode.jsonc` (or your user-level OpenCode configuration). Replace the example with the real absolute path to your checkout. Keep any existing model, permission, MCP and plugin entries; do not overwrite your configuration wholesale.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "C:/path/to/maxrouter"
  ]
}
```

The matching template is [examples/opencode-provider.jsonc](../examples/opencode-provider.jsonc). OpenCode loads local plugins from directories configured in the `plugins` array; a directory path is required. Verified against a real OpenCode **2.6.4** install: the host loads this package's `./server` entrypoint (`opencode2.mjs`), not the package root, and requires the default `{ id, setup }` export there. The package root (`exports["."]`) and `main` point at `opencode.mjs`, which exports the eight legacy V1 provider functions plus 32 predeclared account-slot functions and no default: Magpie's loader treats a default `{ id, ... }` object as the single plugin and ignores named exports, which hid every site's sign-in ("no plugin signs in to arena", live-reproduced and fixed in Magpie 0.1.6914). Magpie tries `./server` first, finds no V1 plugin there, then loads the root entry and registers the eight sites (legacy-only install, or each site whose slot 1 is enabled once a registry exists). **OpenCode 1.x is a different loader and is not supported:** the installed OpenCode 1.19.6 checked for this claim does not register the root's named exports at all, and the compatibility shim it would need is not shipped. The supported provider-plugin hosts are Magpie (named exports) and OpenCode 2.x (`./server`); on OpenCode 1.x only the MCP companion mode (Mode B) applies. Requests are intercepted through the session HTTP hook and answered by the local browser bridge; no request is sent to the placeholder `.invalid` base URL. Per-site browser options can be passed with the object form, for example `{ "package": "C:/path/to/maxrouter", "options": { "duckai": { "timeoutMs": 120000 } } }`; unknown options fail that provider closed. See the official [Plugins guide](https://opencode.ai/docs/plugins/), [Building plugins](https://opencode.ai/docs/build/plugins/) and [V1 migration guide](https://opencode.ai/docs/build/plugins/migrate-v1/) for the loader contract.

Restart/reload OpenCode after changing the config. Confirm that the site providers appear in its provider/model picker and that the plugin loads without a setup error. If they do not appear, do not assume the provider is connected: inspect the OpenCode server/plugin log and run the repository's local checks first.

### 3. Connect the site and choose its model

Choose the required site provider in OpenCode and complete the connection method it offers. Duck.ai and Gemma have guest flows; sign-in sites may require you to sign in yourself in the visible isolated browser. The plugin does not collect your website password or automate Google sign-in.

After connection, refresh/select the actual enabled model discovered from that website's UI. The integration does not invent model IDs or advertise disabled/Upgrade options. A valid connection or visible model list does **not** mean that the site's chat map or live conversation is verified; see the status table below.

### 4. Let the site model use OpenCode tools

Use an OpenCode agent that has the native tools you intend to allow. For a first check, ask a read-only question such as:

> Read the project's package.json with your file tool and summarize its scripts.

Verify in OpenCode's own tool trace that:
1. the website model requested a tool;
2. OpenCode displayed and executed its own file/search/terminal tool under the normal permission rules;
3. the matching tool result was passed back to the model; and
4. the model then produced a final answer based on that result.

**Tools are offered only on proof or explicit owner opt-in.** Model names are the clean exact site label at every tier; capability state is structured (`tool_call` / `capabilities.tools` / tested flags), never a name suffix. By default `capabilities.tools` is false and OpenCode does not offer the model tools; the provider fetch gate also refuses a tool-bearing turn for such an identity before any schema or website turn is spent (`BROWSER_TOOL_OPT_IN_REQUIRED`; a recorded marker failure: `BROWSER_TOOL_TEST_FAILED`), while plain chat without tools is never gated. Tools unlock on validated L4+ proof usable on this auth-blind face (see the claim-persistence note below) or when you accept the risk explicitly with a per-site `toolOptIns` entry in `browser.json` (or the plugin options) naming the exact listed `ui2-…` model ID:

```json
{ "sites": { "duckai": { "toolOptIns": [
  { "modelId": "ui2-…", "acknowledged": "enable tools (untested)",
    "issuedAt": 0, "expiresAt": 0 } ] } } }
```

Replace `issuedAt`/`expiresAt` with epoch milliseconds for a window of at most 30 days (7 days is the suggested default; `maxrouter_status` readiness for the exact model emits a ready-made `configExample` with live timestamps). Tools are then offered as structured tools-untested/owner-enabled state (the display name stays the exact site label): the model remains untested for tool use and no tier is claimed. The opt-in expires on its own — the OpenCode 2.x inventory re-projects at expiry and drops tools without a credential event — is revoked by deleting the entry, stops matching if the catalogue identity drifts, and never overrides a recorded tool-marker failure. Refresh models after editing the config.

**L4 claim persistence, exact scope.** Model-test claims earned through MCP `maxrouter_model_test` persist in `model-test-claims.json` in the shared private config directory (the result's `claimPersistence` names the outcome) and reseed the shipped MCP/DSH harness on restart. A claim is bound to one exact identity including guest/signed-in state: a single-auth claim surfaces only on exact-auth MCP listing/status (`maxrouter_models`/`maxrouter_status` with `auth`, plus mode/modality for Arena or provider for G4F), because Magpie/OpenCode/DSH cannot observe which auth state the current session is in. Proof in **both** auth states for the exact identity also surfaces on those auth-blind faces; otherwise the owner opt-in above is the shipped unlock there, and explicit MCP `maxrouter_chat` tools remain the trusted-host path. A corrupt claim file fails closed precisely and is never reset or overwritten.

A sentence claiming "I read the file" is not evidence. There must be an actual host tool invocation and result. For edits, use a small, reviewable change and inspect the diff before accepting it.

**Bridge constraints:** one call at a time; no parallel calls; OpenAI-compatible `tools` function schema only; legacy `functions` fields and other tool types are rejected; each result must match the pending call ID; tool outputs and website text are untrusted. The plugin itself never opens local project files or executes shell commands. The site model can only request a tool that the host already supplied in that request. Buffered SSE is compatibility output, not token-by-token streaming from the website. **Sampling/output controls are accepted and ignored on this face:** `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, `response_format`, `seed` and `stop` have no effect — the website decides sampling and reply length, so a `max_tokens` setting in OpenCode does not cap the reply and `temperature` does not control determinism. They are ignored rather than rejected because standard host probes send them unconditionally; do not rely on them for cost, length or reproducibility control. (The DeepSeek Harness adapter instead rejects its sampling controls with `UNSUPPORTED_OPTION`; requesting `n` other than 1 is still rejected here.)

**Verification status:** on 2026-12-19 the adapter was exercised in a real OpenCode 2.6.4 install (temporary home directory) with a scripted site-model double instead of a live website: plugin load, all seven providers connecting and listing models, a full tool loop (model requests `read`/`edit`/`write`, OpenCode executes them in a temporary workspace, the correlated result returns, the file actually changes), sequential multi-step calls, an error tool result, prose instead of a marker, malformed/parallel marker refusals with precise codes, a large (60 KB) write, Persian/Unicode content, two agents on one site with separate conversation scopes, and stall-error continuation in the same session across a host restart. That proves the **host contract**, not any live website: an installed OpenCode session performing an actual file read/edit through Duck.ai or Gemma has still not been accepted. Do not mark this integration "complete" until you pass the read-only test above on your own installed OpenCode version with a real site.

### Automated host-contract acceptance (no live login)

[`scripts/opencode-acceptance.mjs`](../scripts/opencode-acceptance.mjs) re-runs the host-contract half of the verification above against your installed OpenCode, so a host upgrade or a plugin change can be checked without touching a live website:

```sh
npm ci && npm run build
node scripts/opencode-acceptance.mjs --opencode /path/to/opencode
# or, with opencode on PATH:
npm run acceptance:opencode
```

It starts one long-lived `opencode serve` on loopback with a temporary HOME and workspace, loads a throwaway copy of this package, and checks, each with a precise pass/fail code: OpenCode version is 2.x (`OPENCODE_VERSION_OK`); the `./server` entrypoint activates (`PLUGIN_LOAD_OK`); all eight providers are listed before connect (`PROVIDERS_LISTED_OK`); all eight connect (`PROVIDERS_CONNECTED_OK`); scoped `ui2-` models are listed for the four driver sites (four mapping-required sites list zero and dispatch zero, `MAPPING_REQUIRED_ZERO_DISPATCH`) with clean exact site-label names and structured capability state — exactly the Duck.ai/Gemma L4 fixture rows claim tools, every other row does not (`MODELS_LISTED_OK`, `MODEL_CAPABILITIES_OK` — untested/L4-proven/marker-failed states are also checked through the package projection); full agent loops on the Duck.ai and Gemma L4 fixture identities in varied order — read, search (`grep`/`glob`), edit and shell verification (`bash`/`shell`), adapted to the host's actual tool names/schemas — where OpenCode executes every tool in the temporary workspace, correlated results return, the file actually changes and the shell check prints `ACCEPTANCE_SHELL_OK` (`TOOL_LOOP_OK` per site); and a malformed marker is refused with `BROWSER_TOOL_CALL_INVALID` and nothing executes (`MALFORMED_REFUSAL_OK`). Exit code 0 means every non-skipped check passed, 1 means a check failed, and 2 means OpenCode was not found (`OPENCODE_NOT_FOUND`). `--json` prints a machine-readable report; `--keep` keeps the temporary directory for debugging.

Only the four driver sites (Duck.ai, Gemma, Arena candidate, DeepSeek Chat) are expected to list models in that run, and only Duck.ai/Gemma run the agent loops; the four mapping-required sites (G4F, AskAI.free, T3 Chat and Infinall) must list zero models and dispatch zero turns, and the script fails if any of them lists or dispatches — it never supplies fake models for them. The site runtime in that run is a scripted double that exists **only inside the temporary package copy**: the shipped tree is never modified and gains no fixture hook, environment switch or transport escape hatch, and no browser, live login or website turn happens. A pass therefore proves the installed-host contract only — never a live Duck.ai/Gemma model, and it changes no `liveChatVerified` flag. `--load-only` loads the unmodified shipped copy and checks version, activation and the eight listed providers without any connect attempt; the model and tool checks then report `SKIP` (`LOAD_ONLY_NO_CONNECT`), not `PASS`. The manual read-only test in step 4 above, on your own installed OpenCode with a real site, remains the live acceptance gate.

### Stalls, challenges and checkpoints

OpenCode retries provider failures by default (observed attempts 2–6 with backoff against an unreachable provider). For these eight providers the plugin vetoes every host retry, because a submitted website turn must never be resent. A stall therefore surfaces once, with its precise code (for example `BROWSER_CAPTCHA_REQUIRED`, `BROWSER_TURN_UNCERTAIN`, `BROWSER_TOOL_CALL_INVALID`) and guidance. Title generation is answered locally and compaction/generate requests fail closed, so auxiliary host requests never become website turns.

When a challenge or consent step needs you, the plugin also raises a session form in OpenCode ("action needed in the browser window"). Solve the challenge yourself in the already-open plugin browser window — it is never solved or bypassed automatically — then send a new prompt **in the same session**; the session, its history and its conversation scope survive the stall and a host restart. Switching model or site after a stall is your explicit choice only: pick the new model yourself and include a short handoff summary of what was done and what remains; the plugin never fails over or substitutes a model silently.

Before a long coding run, checkpoint the workspace so a stall or a bad edit is recoverable: commit or stash in Git (`git status`, then `git add -A && git commit -m checkpoint`), or at minimum save `git diff > checkpoint.patch`. After the run, review `git diff` before keeping changes. The plugin never creates commits for you.

### Site readiness boundary

| Site | Offline chat map | Current practical status |
|---|---|---|
| Duck.ai | Complete | Guest map is present; full runtime continuation and installed OpenCode tool-call acceptance remain unverified |
| Gemma AI | Complete | Guest runtime evidence exists, including an alternate enabled UI model; installed OpenCode tool-call acceptance remains unverified |
| G4F Chat | Incomplete | No safe assistant-response selector; chat fails closed |
| AskAI.free | Incomplete | No reviewed chat map; chat fails closed |
| T3 Chat | Partial | Assistant/completion and full picker mapping are missing; CAPTCHA/rate-limit gates are not bypassed |
| Infinall | Incomplete | No reviewed chat map; own-site cookie entry is session observation only |
| Arena | Candidate structural | Chat+Text/Code driver dispatches only when every locator validates uniquely on the signed-in page, otherwise zero dispatch; `chatMapped=false`, live plugin proof UNVERIFIED pending owner sign-in |

Four sites fail closed with zero models: G4F, AskAI, T3 and Infinall. Arena has a candidate structural driver (conditional dispatch only, no complete reviewed selector map), and DeepSeek Chat's structural toggle-mode driver is login-gated (four modes signed-in, zero signed-out), with plugin live proof UNVERIFIED pending owner sign-in (docs/DEEPSEEK-CHAT.md). All eight `liveChatVerified` flags remain false until each site's full live and installed-host criteria are met. A cookie cannot supply missing DOM selectors.

## Mode B: MCP companion (advice, or host-executed tool loop)

This mode is separate from Mode A. OpenCode's primary model performs coding and owns its local file, search, edit and shell tools. MaxRouter's local MCP server exposes only the eight tools `maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`, `maxrouter_close_conversation`, `maxrouter_model_test`, `maxrouter_accounts`, `maxrouter_bug_bundle` and `maxrouter_status`; it does not expose site models as OpenCode providers and does not itself read/write project files or run shell commands.

### 1. Build or install the package locally

From a checkout with dependencies installed:

```sh
npm ci
npm run build
```

Keep the package at a permanent absolute path. The MCP server is stdio-only; it does not start an HTTP listener. Do not expose its private config directory to untrusted users.

### 2. Configure OpenCode's local MCP server

Merge this `mcp.servers` entry into the OpenCode configuration. Replace both example paths with absolute paths on your machine. The config example names the one-root default config directory (`~/.local/share/maxrouter/config/`, under the single `~/.local/share/maxrouter/` root that also holds `browser/` and `bug-monitor/`); omit `MAXROUTER_CONFIG_DIR` entirely to use that default, and set it only to pin that same directory (or another private directory you deliberately choose) — a pinned directory is the sole directory read or written and is never migrated:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "maxrouter-browser": {
        "type": "local",
        "command": [
          "node",
          "/absolute/path/to/maxrouter/bin/maxrouter-mcp.mjs"
        ],
        "environment": {
          "MAXROUTER_CONFIG_DIR": "/absolute/path/to/.local/share/maxrouter/config"
        }
      }
    }
  }
}
```

The matching example is [examples/opencode-mcp.json](../examples/opencode-mcp.json). OpenCode starts the process locally. Use the same `MAXROUTER_CONFIG_DIR` when authorizing a site so the MCP server reads the connection saved by the CLI. Keep this directory private; it stores local profile references and browser-profile state, not an upstream API key.

### 3. Connect a site locally

Set the same private directory, then authorize a site in a local graphical browser. For example:

```sh
export MAXROUTER_CONFIG_DIR="$HOME/.local/share/maxrouter/config"
node /absolute/path/to/maxrouter/bin/maxrouter.mjs connect gemma
```

The separate legacy CLI cookie-file mode is:

```sh
node /absolute/path/to/maxrouter/bin/maxrouter.mjs connect gemma --cookies
```

The cookie file is selected in the local helper, validated, and imported into the isolated browser profile. Never paste cookies into OpenCode prompts, MCP config, source files, issues or this chat. Google-domain cookies are deliberately rejected; a Google cookie is not a site's own session cookie. The browser sends an imported cookie only as part of visiting its selected site.

### 4. Use the MCP tools

In OpenCode, keep the primary provider tool-capable and enable only the local tools you intend (for example, file read/edit and a permission-controlled shell). Confirm that the MCP server appears with the eight `maxrouter_*` tools.

A coding prompt should be handled by the primary model through OpenCode's own tools. It may call `maxrouter_chat` when website text advice is useful; without a `tools` argument that is all it gets. When the trusted primary explicitly passes its tool schemas (`tools` + `toolChoice`), `maxrouter_chat` becomes a host-executed agent loop instead: the site model may return one `toolCall`, the primary executes it under OpenCode's own permissions (read/search/edit/shell), and sends the correlated tool result back as the next message. Supplying the schemas is the host's explicit per-call decision to enable that loop for an untested identity — unlike Mode A/DSH, where tool offers follow L4 proof or a configured owner opt-in. The MCP server itself still executes no local tool, is not the primary model, and refuses a returned call naming a tool the call did not offer (`BROWSER_TOOL_CALL_NOT_ALLOWED`) or with malformed arguments (`BROWSER_TOOL_CALL_INVALID`). A response from `maxrouter_chat` is untrusted website text; it cannot itself authorize a shell command, file edit, permission change or cookie import. Verify that OpenCode actually displays its local tool calls—do not treat a text answer claiming to have read files as evidence.

## Cookie format, local import and safety

Cookie import is an **optional session-transfer method**, not a login bypass. It accepts only cookies for the site currently being connected. The parser validates the data before the isolated browser profile is changed; it does not decrypt cookies, fetch sessions, extract cookies from your everyday Chrome profile or sign in to Google.

### Accepted paste formats

The OpenCode provider's **Paste own site cookies** sign-in method accepts plain text in a masked password prompt. Where the host cannot display that prompt, the plugin opens a nonce-protected local helper page with a paste field. The paste is processed on your computer and imported into the plugin's isolated browser profile.

Use one of these forms. The values below are **synthetic placeholders**, not working credentials.

**1. One cookie as `name=value`:**

```text
session=REPLACE_WITH_YOUR_OWN_COOKIE_VALUE
```

The selected site's exact host is applied automatically. A bare token value without a cookie name is rejected for every site except the narrow Infinall case below.

**2. Several cookies copied as a Cookie-header value:**

```text
session=REPLACE_WITH_VALUE; csrf=REPLACE_WITH_VALUE
```

Paste only the pairs. Remove a literal `Cookie:` header prefix if the copied text includes one. Do not include cookies for other sites.

**3. A Set-Cookie-style value with attributes:**

```text
session=REPLACE_WITH_VALUE; Domain=duck.ai; Path=/; Secure; HttpOnly; SameSite=Lax
```

Supported attributes are `Domain`, `Path`, `Expires`, `Max-Age`, `SameSite`, `Secure` and `HttpOnly`. For example, `Expires=Wed, 01 Jan 2030 00:00:00 GMT` or `Max-Age=3600` may be used, but not both on the same cookie. Repeated/unknown attributes are rejected. Use the actual selected site's allowed domain; `duck.ai` above is only an example.

**4. A JSON cookie export:**

```json
[
  {
    "name": "session",
    "value": "REPLACE_WITH_YOUR_OWN_COOKIE_VALUE",
    "domain": "duck.ai",
    "path": "/",
    "secure": true,
    "httpOnly": true,
    "sameSite": "Lax"
  }
]
```

The parser accepts either a JSON array of cookie rows or an object containing only a `cookies` array, for example `{"cookies":[...]}`. It recognizes common browser-export fields such as `expirationDate`, `expires`, `hostOnly` and `session`; unrelated exporter metadata is ignored. A host-only cookie stays scoped to the exact site host. A leading-dot domain or explicit domain-cookie setting is retained only when that domain belongs to the selected site.

### Infinall's narrow value-only case

Infinall has one separately reviewed exception: a three-part base64url-style value may be pasted by itself and is assigned the cookie name `refresh_token`. This exception applies to Infinall only. The plugin does not decode the value, verify its signature, infer its owner or expiry, or treat it as proof of authentication. For every other site, a value without its actual cookie name is rejected; the plugin never guesses cookie names.

### Where to import it

| Path | What to provide | What happens |
|---|---|---|
| OpenCode provider sign-in method | Plain `name=value`, several semicolon-separated pairs, Set-Cookie-style text, or JSON export | The masked host prompt validates the paste before the local browser import. If prompt entry is unavailable, the method uses the local helper paste field. |
| CLI `connect <site-id> --cookies` | A JSON cookie-export file for that selected site | The local helper offers a file picker and imports the file into a fresh isolated profile. The CLI file path is JSON-file import, not a shell argument containing the cookie value. |
| Normal **Connect website** method | No cookie data | Opens an empty isolated browser profile; complete sign-in yourself on the website. It does not import your personal Chrome cookies. |

The CLI command must run in an interactive terminal on a local graphical desktop. Example:

```sh
node bin/maxrouter.mjs connect gemma --cookies
```

Do not put cookie values in shell commands, environment variables, project configuration, MCP configuration, source files, GitHub issues, logs or this chat. Never send them to an assistant. A cookie is a bearer session credential: anyone who obtains a valid one may be able to use that website session.

### Validation and failure behavior

- Input is limited to **64 KiB** and **100 cookie rows**.
- Cookie names and values must be valid and non-empty; malformed, expired, duplicate, partitioned or unsupported cookie rows are rejected.
- Every cookie domain must belong to the selected site's allowed domains. Cross-site cookies and Google domains (including `google.com` and its subdomains) are refused. Google cookies are never accepted.
- Expired cookies and expiries more than ten years in the future are refused. Unsupported `SameSite` values, insecure `SameSite=None`, invalid `__Host-`/`__Secure-` prefix combinations and ambiguous repeated attributes are refused.
- Error messages may show a row number and a fixed validation rule, but never echo cookie names, domains or values.
- A parsing error happens before browser mutation and can be corrected. If applying cookies or navigating the site fails after mutation begins, the profile is marked unsafe for another import. Cancel that attempt and start a new connection with a fresh profile; do not paste a second file into the partially modified profile.

After import, inspect the visible website browser, complete any site-required consent manually, then return to the local helper and choose **Confirm session and discover models**. That check observes the selected site's session/model UI; it does not send a chat message. The helper explicitly reports that **import alone does not verify login**. A cookie may be expired, revoked, rejected by the site, or blocked by an additional sign-in/challenge gate.

### Cookie support does not mean chat support

A valid cookie can establish a website session only where the website accepts it. It cannot create missing selectors, unlock a CAPTCHA, bypass a rate limit, turn an Upgrade-only model into an enabled model, or prove that a site-backed provider can complete an OpenCode coding turn.

| Site | Current chat-map state | Cookie-based chat status |
|---|---|---|
| Duck.ai | Structural map present; guest path is available | Cookie login has not been live-verified; guest is the documented default |
| Gemma AI | Structural map present; guest flows have narrow evidence | Cookie login and installed OpenCode tool-call flow remain unverified |
| G4F Chat | Incomplete: no safe assistant-response selector | A cookie cannot repair the map; chat remains disabled |
| AskAI.free | No reviewed chat map | Cookie entry is setup/observation only |
| T3 Chat | Partial map; assistant/completion and full picker remain missing | A cookie cannot solve the CAPTCHA gate or fill the map |
| Infinall | No reviewed chat map; email/login session not accepted here | Cookie entry is setup/observation only; value-only `refresh_token` parsing is not live login proof |
| Arena | Candidate structural driver; no complete reviewed selector map, conditional dispatch only | Cookie entry is setup/observation only and cannot supply the signed-in structural evidence |

For incomplete maps, the plugin fails closed rather than guessing selectors or claiming success. On a map-incomplete site, cookie entry can be enabled only as a session-observation step where the setup explicitly says so; it still cannot connect chat or confirm a completed model integration. Four sites fail closed with zero models (G4F, AskAI, T3, Infinall), Arena is candidate-structural only, and all eight `liveChatVerified` flags remain false until separate live-site and installed-host acceptance is completed. See [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md), [BROWSER-MAPPING.md](BROWSER-MAPPING.md) and [SEVEN-SITE-COMPLETION-AUDIT.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md).
