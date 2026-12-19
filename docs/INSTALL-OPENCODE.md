# OpenCode 2.x integration — site models with host coding tools

There are **two different integration modes**. Use Mode A when you want Duck.ai, Gemma or another registered website model to act as the OpenCode model and request OpenCode's local file/edit/shell tools. Use Mode B only when you want a separate primary model to ask a site for text advice through MCP.

## Mode A: OpenCode provider plugin

**Experimental host-tool bridge.**

In this mode, the package is loaded as an OpenCode plugin and registers the seven site-backed providers through the package root. A site model receives the function-tool schemas supplied by OpenCode. If it needs a local operation, it must return the bridge's exact text marker; the plugin converts that marker into a standard assistant `tool_calls` response. **OpenCode executes the actual tool** (read, edit, search, terminal, etc.) with its own permission and workspace rules. The tool result is then returned to the site model as untrusted data so the model can continue.

This is not native function calling implemented by Duck.ai/Gemma/Arena. It is an experimental adapter over their text UI. It supports one sequential function call per turn, not parallel calls. A model may ignore the marker format or produce invalid arguments; those cases fail closed or remain ordinary text and do not prove that a tool ran. The host remains responsible for validating the function arguments against its registered tool schema and applying permissions.

### 1. Build the local package

Requirements for this repository: Windows 10/11, Node.js 20+, a graphical desktop, and installed Chrome or Edge. Use a stable checkout path; do not point OpenCode at a temporary download directory.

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
    "C:/path/to/opencode-multiverse-auth"
  ]
}
```

The matching template is [examples/opencode-provider.jsonc](../examples/opencode-provider.jsonc). OpenCode loads local plugins from directories configured in the `plugins` array; a directory path is required. This package root exports the V2 `{ id, setup }` shape. See the official [Plugins guide](https://opencode.ai/docs/plugins/), [Building plugins](https://opencode.ai/docs/build/plugins/) and [V1 migration guide](https://opencode.ai/docs/build/plugins/migrate-v1/) for the current loader contract. The provider's SDK-fetch interception is an experimental adapter detail and still requires verification against your installed OpenCode build.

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

A sentence claiming "I read the file" is not evidence. There must be an actual host tool invocation and result. For edits, use a small, reviewable change and inspect the diff before accepting it.

**Bridge constraints:** one call at a time; no parallel calls; OpenAI-compatible `tools` function schema only; legacy `functions` fields and other tool types are rejected; each result must match the pending call ID; tool outputs and website text are untrusted. The plugin itself never opens local project files or executes shell commands. The site model can only request a tool that the host already supplied in that request. Buffered SSE is compatibility output, not token-by-token streaming from the website.

**Verification status:** the bridge parsing, conversation correlation and OpenAI-compatible response shape are covered by synthetic tests. The package's OpenCode 2.x setup/provider adapter has synthetic contract tests, but an installed OpenCode session performing an actual file read/edit through Duck.ai or Gemma has not yet been accepted. Do not mark this integration "complete" until you pass the read-only test above on your own installed OpenCode version.

### Site readiness boundary

| Site | Offline chat map | Current practical status |
|---|---|---|
| Duck.ai | Complete | Guest map is present; full runtime continuation and installed OpenCode tool-call acceptance remain unverified |
| Gemma AI | Complete | Guest runtime evidence exists, including an alternate enabled UI model; installed OpenCode tool-call acceptance remains unverified |
| G4F Chat | Incomplete | No safe assistant-response selector; chat fails closed |
| AskAI.free | Incomplete | No reviewed chat map; chat fails closed |
| T3 Chat | Partial | Assistant/completion and full picker mapping are missing; CAPTCHA/rate-limit gates are not bypassed |
| Infinall | Incomplete | No reviewed chat map; own-site cookie entry is session observation only |
| Arena | Incomplete | Authenticated chat map and reply extraction are missing; cookie entry is session observation only |

Five website maps remain incomplete: G4F, AskAI, T3, Infinall and Arena. All seven `liveChatVerified` flags remain false until each site's full live and installed-host criteria are met. A cookie cannot supply missing DOM selectors.

## Mode B: MCP companion (text advice only)

This mode is separate from Mode A. OpenCode's primary model performs coding and owns its local file, search, edit and shell tools. Multiverse's local MCP server exposes only `multiverse_sites`, `multiverse_models`, `multiverse_chat` and `multiverse_close_conversation`; it does not expose site models as OpenCode providers and does not itself read/write project files or run shell commands.

### 1. Build or install the package locally

From a checkout with dependencies installed:

```sh
npm ci
npm run build
```

Keep the package at a permanent absolute path. The MCP server is stdio-only; it does not start an HTTP listener. Do not expose its private config directory to untrusted users.

### 2. Configure OpenCode's local MCP server

Merge this `mcp.servers` entry into the OpenCode configuration. Replace both example paths with absolute paths on your machine:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "multiverse-browser": {
        "type": "local",
        "command": [
          "node",
          "/absolute/path/to/opencode-multiverse-auth/bin/multiverse-mcp.mjs"
        ],
        "environment": {
          "MULTIVERSE_CONFIG_DIR": "/absolute/path/to/private/multiverse-config"
        }
      }
    }
  }
}
```

The matching example is [examples/opencode-mcp.json](../examples/opencode-mcp.json). OpenCode starts the process locally. Use the same `MULTIVERSE_CONFIG_DIR` when authorizing a site so the MCP server reads the connection saved by the CLI. Keep this directory private; it stores local profile references and browser-profile state, not an upstream API key.

### 3. Connect a site locally

Set the same private directory, then authorize a site in a local graphical browser. For example:

```sh
export MULTIVERSE_CONFIG_DIR="$HOME/.config/opencode-multiverse-auth"
node /absolute/path/to/opencode-multiverse-auth/bin/opencode-multiverse-auth.mjs connect gemma
```

The separate legacy CLI cookie-file mode is:

```sh
node /absolute/path/to/opencode-multiverse-auth/bin/opencode-multiverse-auth.mjs connect gemma --cookies
```

The cookie file is selected in the local helper, validated, and imported into the isolated browser profile. Never paste cookies into OpenCode prompts, MCP config, source files, issues or this chat. Google-domain cookies are deliberately rejected; a Google cookie is not a site's own session cookie. The browser sends an imported cookie only as part of visiting its selected site.

### 4. Use the MCP tools

In OpenCode, keep the primary provider tool-capable and enable only the local tools you intend (for example, file read/edit and a permission-controlled shell). Confirm that the MCP server appears with the four `multiverse_*` tools.

A coding prompt should be handled by the primary model through OpenCode's own tools. It may call `multiverse_chat` when website text advice is useful. A response from `multiverse_chat` is untrusted website text; it cannot itself authorize a shell command, file edit, permission change or cookie import. Verify that OpenCode actually displays its local tool calls—do not treat a text answer claiming to have read files as evidence.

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
node bin/opencode-multiverse-auth.mjs connect gemma --cookies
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
| Arena | No reviewed chat map; authenticated chat remains unavailable here | Cookie entry is setup/observation only |

For incomplete maps, the plugin fails closed rather than guessing selectors or claiming success. On a map-incomplete site, cookie entry can be enabled only as a session-observation step where the setup explicitly says so; it still cannot connect chat or confirm a completed model integration. Five maps remain incomplete (G4F, AskAI, T3, Infinall and Arena), and all seven `liveChatVerified` flags remain false until separate live-site and installed-host acceptance is completed. See [READINESS.md](READINESS.md), [BROWSER-MAPPING.md](BROWSER-MAPPING.md) and [SEVEN-SITE-COMPLETION-AUDIT.md](SEVEN-SITE-COMPLETION-AUDIT.md).
