# Install MaxRouter (experimental build) in Magpie

This is an experimental browser-only build, not eight accepted live integrations. The v0.1 (patch 15) GitHub release carries the exact tarball and SBOM; npm publication depends on the repository's release configuration. Verify the exact registry version before installing by package name. Current evidence is in [READINESS.md](READINESS.md) and the [seven-site audit](SEVEN-SITE-COMPLETION-AUDIT.md).

## Requirements and backup

- Windows 10/11 only (macOS and Linux are not supported). Node.js 20+, a graphical desktop, and local Chrome or Edge on Windows.
- Back up the host configuration. Remove only this package's obsolete registration; do not modify unrelated providers or delete browser profiles/cookies as an upgrade step.
- Do not share browser profiles, cookies, tokens, account screenshots or private conversation exports.
- Stop active agent work normally before replacing the plugin. Uncertain website turns must not be resent after restart.

## Build a local tarball

From the source checkout:

```sh
npm ci
npm run build
npm run typecheck
npm run test:unit
npm pack
mv maxrouter-*.tgz maxrouter-0.4.tgz
```

`npm pack` writes the archive under npm's internal three-part filename; rename it to the two-number display name `maxrouter-0.4.tgz` before installing or sharing it (the release workflow performs this rename before attaching the tarball to a GitHub release). Run tests before packing; `npm pack` alone is not a complete regression check. The archive contains compiled output and must be kept outside tracked source control.

## Remove the old host registration, not unrelated data

First stop/exit the running Magpie UI normally. For the old registry-name installation, use the supported plugin-manager removal interface:

```sh
magpie plugin rm opencode-multiverse-auth
```

For an old local-folder or GitHub installation, the removal argument must instead be **the exact spec/path originally registered**, for example:

```sh
magpie plugin rm /absolute/path/to/old/package
```

Choose only the command matching that installation; do not remove all plugins, uninstall the host, delete its configuration or erase the isolated website profiles. A path is an example, not an instruction to delete that directory. An old registry installation is not necessarily registered under its package name if it was installed by another spec.

`magpie plugin add` and `magpie plugin rm <spec>` follow the existing host interface (the latter is also documented by [this Magpie plugin migration example](https://github.com/harwinvoid/magpie-plugin-qwenwork#readme)). The actual Magpie executable is not installed in this test environment, so these host commands have **not** been executed or version-certified here. If an installed version does not offer `rm`, use its Plugins UI to remove only the old Multiverse entry; do not invent a destructive alternative. No universal Magpie config path or restart subcommand is assumed.

## Install this tarball, not the registry release

The following POSIX-shell commands use a permanent dedicated directory. Run from the source checkout after packing, or replace `TARBALL` with the absolute downloaded archive path:

```sh
TARBALL="$PWD/maxrouter-0.4.tgz"
INSTALL_ROOT="$HOME/.local/share/maxrouter-0.4"
mkdir -p "$INSTALL_ROOT"
npm install --prefix "$INSTALL_ROOT" --omit=dev --ignore-scripts --no-audit --no-fund "$TARBALL"
magpie plugin add "$INSTALL_ROOT/node_modules/maxrouter"
```

The release workflow installs the packed tarball in a separate empty consumer and checks public imports, eight two-method providers, stdio MCP handshake and strict TypeScript declarations. That does not certify Magpie loading or a live website session. Do not put the archive inside `INSTALL_ROOT/node_modules`; keep the installation directory in place. If upgrading an existing local path, unregister its stale entry first instead of loading two copies of the same provider.

Dependency installation requires internet. `--ignore-scripts` is appropriate for this already compiled archive; the plugin uses `playwright-core` and does not download a browser at installation. A bare `magpie plugin add maxrouter` uses the registry package and is equivalent only if npm has the exact same version; this tarball pins the GitHub release. The pre-rename v0.1 (patch 15) release was published as `opencode-multiverse-auth`; do not mix the two registrations.

## Restart

There is no verified `magpie restart` subcommand in this repository. For a foreground terminal session, use its normal exit action (or Ctrl+C once, allowing browser/runtime cleanup to settle), then launch a new host process from another terminal:

```sh
magpie
```

For a desktop launcher, Quit and reopen the application. Do not use a broad `pkill`, kill an unrelated Chrome process, delete profile locks, or clear cookies to force an upgrade. A restart loses memory-only conversation IDs/cache; it does not resume a website thread or make uncertain submissions safe to repeat.

After replacement, choose the intended provider and connection method in the actual host. Remove obsolete saved registrations only for this package if the host still displays them. Installation into a standalone consumer is not registration in an already running Magpie process.

## Offline check and expected status

Run the installed CLI without a registry lookup:

```sh
node "$INSTALL_ROOT/node_modules/maxrouter/bin/maxrouter.mjs" doctor --json
```

- Exactly eight sites: `duckai`, `g4f`, `askai`, `t3-chat`, `gemma`, `infinall`, `arena`, `deepseek` — one legacy provider entry each (Account 1), plus a per-account entry for each enabled account in slots 2–5 (predeclared slot exports; absent/disabled slots register nothing). Add accounts with `maxrouter accounts add <site> --label <label>`, then restart Magpie so the new entry appears; connect it from its own entry or `maxrouter connect <site> --account <slot>`. See [ACCOUNTS.md](ACCOUNTS.md).
- Two host entries each: browser/permitted guest and **Paste own site cookies**. Where the host supports prompts, option two requests one masked own-site cookie value (name=value or bounded JSON) and validates it before launching the isolated website browser. If the host supplies no prompt value, it falls back to a nonce-protected local helper with an empty field. No Google flow or file picker is involved. For missing maps, cookie entry remains enabled as step 1 so a valid paste can open the authenticated page for observation; the attempt still returns `BROWSER_MAPPING_REQUIRED` and never connects or sends chat. Browser-mode confirmation and the separate legacy CLI cookie-file import remain blocked without a reviewed map.
- Five default maps are incomplete: G4F, AskAI, T3 Chat, Infinall and Arena. Duck.ai and Gemma pass the offline structural map check, but neither is thereby live-verified; Gemma has recorded initial and independent alternate-enabled-UI-model two-turn/cache guest evidence, not Google/cookie/installed-Magpie acceptance. See READINESS.md for Duck.ai's narrower selector evidence and remaining runtime gates.
- Unmapped browser mode opens setup for inspection, but confirmation fails with `BROWSER_MAPPING_REQUIRED` until a reviewed chat map is configured and the connection restarted. The separate legacy CLI cookie compatibility mode navigates after import. Repeating login/import cannot supply a missing map.
- A chat map without a reviewed model picker cannot discover models or confirm a session. Discovery fails with `BROWSER_CATALOGUE_UNAVAILABLE`; there is no synthetic `current` model.
- `doctor` is offline; exit code 1 is expected while setup/mappings are incomplete. A present map does not prove browser installation, website access or live chat. All `liveChatVerified` values remain false.
- Actual selectable model choices appear only after successful UI discovery; UI hashes are not provider/backend IDs or proof of model identity. There is no invented default list, price, limit or entitlement.
- Google is manual where actually offered. The host's `oauth` name is an asynchronous browser contract, not a Google OAuth implementation or mandatory registration.

See [BROWSER-MAPPING.md](BROWSER-MAPPING.md), [SESSIONS.md](SESSIONS.md), [HOSTS-AND-AGENTS.md](HOSTS-AND-AGENTS.md) and [SECURITY.md](../SECURITY.md).

## Sampling and output controls

On the Magpie/OpenCode (OpenAI-compatible) face, `temperature`, `top_p`,
`max_tokens`, `max_completion_tokens`, `response_format`, `seed` and `stop`
are **accepted and ignored**: the website UI cannot honour them, so they
have no effect — the website decides sampling and reply length, a
`max_tokens` value does not cap the reply, and `temperature` does not
control determinism. They are ignored rather than rejected because host
probes send them unconditionally (Magpie's **Test models** probe always
sends `max_tokens: 16`). Do not rely on these settings for cost, length or
reproducibility control. (The DeepSeek Harness adapter differs: it rejects
its sampling controls explicitly with `UNSUPPORTED_OPTION`.)

## Acceptance after installation

After Connect website succeeds, run the provider's **Refresh models from connected session** action once before judging the gateway/model list: connect discovers and caches the catalogue in the plugin, enumeration serves that discovery within its TTL, and Refresh always rediscovers live — a gateway list read before any refresh, or from a host inventory cached before connect, can legitimately show zero and is not proof the site offered no models. This stale list is a host-side limitation, not a plugin cache miss: the host plugin API is pull-only (`provider.models` plus the Refresh models action) and offers the plugin no push/invalidation signal to make the gateway re-read after connect, while enumeration — including on a fresh plugin instance, since catalogues are shared per site in-process — serves the authorize-time discovery within its TTL whenever the host does pull. The workaround is exactly that one Refresh models action after connect (or a provider reload/host restart if the gateway still does not re-pull). Every listed model carries explicit `tool_call: false` plus `capabilities.toolcall: false` / `capabilities.tools: false` unless validated L4+ proof or a labelled live owner opt-in for that exact identity (Magpie's host normalization drops the flat field and its gateway defaults a missing `capabilities.toolcall` to true, so all spellings are sent); an untested model still showing tools enabled in a host/gateway view after Refresh is a bug to report with the bug-monitor file, not a MaxRouter claim. Verify actual host loading, model refresh, one complete final response, cancellation and exact same-account/model/tab/conversation follow-up/cache for each authorized site/mode. Do not count browser launch, a model menu, successful cookie parsing, package imports or synthetic tests as live acceptance. Do not replay uncertain turns or bypass access restrictions. Record only sanitized outcomes, never credentials or private transcripts. These live tasks remain open when no authorized account/client environment is available.
