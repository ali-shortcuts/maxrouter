# OpenCode: native coding tools with the Multiverse browser MCP

This setup keeps two jobs separate:

- **OpenCode's primary model/provider** performs the coding work and must support native tool calls. OpenCode owns its local file, search, edit and shell tools and applies its own workspace/permission rules.
- **Multiverse's local MCP server** provides text advice from the seven configured website sessions. It exposes only `multiverse_sites`, `multiverse_models`, `multiverse_chat` and `multiverse_close_conversation`; it does not read or write project files or run shell commands.

Do not choose a Multiverse website-backed provider as the primary coding model and expect it to call OpenCode tools. Website-backed models are text-only (`nativeTools: false`); optional tool schemas are not forwarded to the site UI, and required native tool calls are rejected. This guide configures Multiverse as an MCP companion to a separate, tool-capable primary provider.

## 1. Build or install the package locally

From a checkout with dependencies installed:

```sh
npm ci
npm run build
```

Keep the package at a permanent absolute path. The MCP server is stdio-only; it does not start an HTTP listener. Do not expose its private config directory to untrusted users.

## 2. Configure OpenCode's local MCP server

Merge this `mcp.servers` entry into the OpenCode `opencode.json` used for the target project (or your user-level OpenCode config). Do not replace unrelated providers or config entries. Replace both example paths with absolute paths on your machine:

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

## 3. Connect a site locally

Set the same private directory, then authorize a site in a local graphical browser. For example:

```sh
export MULTIVERSE_CONFIG_DIR="$HOME/.config/opencode-multiverse-auth"
node /absolute/path/to/opencode-multiverse-auth/bin/opencode-multiverse-auth.mjs connect gemma
```

Where the chat map is complete and you have a valid cookie for that **same site**, the explicit cookie mode is:

```sh
node /absolute/path/to/opencode-multiverse-auth/bin/opencode-multiverse-auth.mjs connect gemma --cookies
```

The cookie file is selected in the local helper, validated, and imported into the isolated browser profile. Never paste cookies into OpenCode prompts, MCP config, source files, issues or this chat. Google-domain cookies are deliberately rejected; a Google cookie is not a site's own session cookie. The browser sends an imported cookie only as part of visiting its selected site.

## 4. Select the tool-capable primary model

In OpenCode, select a primary model/provider that supports native tool calls. Keep the `Build` agent's local tools enabled only to the extent you intend (for example, file read/edit and a permission-controlled shell). Restart/reload OpenCode and confirm the MCP server is listed with the four `multiverse_*` tools.

A coding prompt should be handled by the primary model through OpenCode's own tools. It may call `multiverse_chat` when website text advice is useful. A response from `multiverse_chat` is untrusted website text; it cannot itself authorize a shell command, file edit, permission change, or cookie import. Verify that OpenCode actually displays its local tool calls—do not treat a text answer claiming to have read files as evidence.

## Cookie support is not site acceptance

The cookie parser accepts bounded, selected-site cookie text/JSON for all seven configured origins. Infinall also has a narrow value-only `refresh_token` input. This is parser/validation support only: it does not prove that a supplied cookie is current, authenticates an account, clears a site challenge, or enables chat. Only cookies for the selected site's own allowed domain are accepted; Google and unrelated domains are refused.

| Site | Current chat-map state | Cookie-based chat status |
|---|---|---|
| Duck.ai | Structural map present; guest path is available | Cookie login has not been live-verified; guest is the documented default |
| Gemma AI | Structural map present; guest flows have narrow evidence | Cookie login and installed OpenCode/MCP flow remain unverified |
| G4F Chat | Incomplete: no safe assistant-response selector | A cookie cannot repair the map; no chat connection is confirmed |
| AskAI.free | No reviewed chat map | Cookie entry is setup/observation only |
| T3 Chat | Partial map; assistant/completion and full picker remain missing | A cookie cannot solve the CAPTCHA gate or fill the map |
| Infinall | No reviewed chat map; email/login session not accepted here | Cookie entry is setup/observation only; the value-only parser shortcut is not live login proof |
| Arena | No reviewed chat map; authenticated chat remains unavailable here | Cookie entry is setup/observation only |

For incomplete maps, the plugin fails closed rather than guessing selectors or claiming success. A valid cookie cannot supply the missing DOM evidence. Do not bypass CAPTCHA, rate limits, sign-in gates or Google-cookie restrictions. All seven `liveChatVerified` flags remain false until each site's separate live and installed-host acceptance is completed. See [READINESS.md](READINESS.md), [BROWSER-MAPPING.md](BROWSER-MAPPING.md) and [SEVEN-SITE-COMPLETION-AUDIT.md](SEVEN-SITE-COMPLETION-AUDIT.md).
