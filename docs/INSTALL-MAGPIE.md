# Install MaxRouter (experimental build) in Magpie

This is an experimental browser-only build, not eight accepted live integrations. Current version is **0.8** (unreleased; live Windows proof still owed) and the latest published release is **0.7**; the GitHub release carries the exact tarball (`maxrouter-0.7.tgz`) and SBOM, and npm publication is off unless explicitly enabled in the repository's release configuration — do not install by registry name. The `github:ali-shortcuts/maxrouter` install string exists, but that route has **not been verified in Magpie** and Magpie documents no stable on-disk plugin directory, so it gives no path to the bundled `extension/` folder, setup script or CLI. The documented routes are therefore the release tarball and the git clone below, which keep those files at a known path. The already-open-Chrome/Edge tab mode is the default Connect path: after installing the plugin, do the one-time extension setup in [EXISTING-BROWSER.md](EXISTING-BROWSER.md#install) (works from a git clone, no release tarball needed). Current evidence is in [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md) and the [seven-site audit](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md).
This is an experimental browser-only build, not eight accepted live integrations. Current version is **0.8** (integrated, not yet released) and the latest published release is **0.7**; the v0.7 GitHub release carries the exact latest-release tarball (`maxrouter-0.7.tgz`) and SBOM, and npm publication is off unless explicitly enabled in the repository's release configuration — do not install by registry name. The `github:ali-shortcuts/maxrouter` install string exists, but that route has **not been verified in Magpie** and Magpie documents no stable on-disk plugin directory, so it gives no path to the bundled `extension/` folder, setup script or CLI. The documented routes are therefore the latest-release tarball (0.7, not the current 0.8) and the git clone below (current 0.8 source), which keep those files at a known path. Until v0.8 is published there is no `maxrouter-0.8.tgz` release download; do not rename the 0.7 tarball or its folder to 0.8. The already-open-Chrome/Edge tab mode is the default Connect path: after installing the plugin, do the one-time extension setup in [EXISTING-BROWSER.md](EXISTING-BROWSER.md#install) (works from a git clone, no release tarball needed). Current evidence is in [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md) and the [seven-site audit](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md).

## Requirements and backup

- Windows 10/11 only (macOS and Linux are not supported). Node.js 20+, a graphical desktop, and local Chrome or Edge on Windows.
- Back up the host configuration. Remove only this package's obsolete registration; do not modify unrelated providers or delete browser profiles/cookies as an upgrade step.
- Do not share browser profiles, cookies, tokens, account screenshots or private conversation exports.
- Stop active agent work normally before replacing the plugin. Uncertain website turns must not be resent after restart.

## Build a local tarball

MaxRouter is a Windows-only product, so the PowerShell form comes
first. From the source checkout:

```powershell
Set-Location "$env:USERPROFILE\maxrouter"
npm ci --no-audit --no-fund
npm run build
npm run typecheck
npm run test:unit
npm pack
Move-Item -Force (Get-ChildItem maxrouter-*.tgz | Select-Object -First 1).FullName maxrouter-0.8.tgz
```

POSIX-shell equivalent, for a source checkout on a POSIX host:

```sh
npm ci
npm run build
npm run typecheck
npm run test:unit
npm pack
mv maxrouter-*.tgz maxrouter-0.8.tgz
```

`npm pack` writes the archive under npm's internal three-part filename; rename it to the two-number display name `maxrouter-0.8.tgz` (a local pack of the current 0.8 source; this is not a published release tarball) before installing or sharing it (the release workflow performs this rename before attaching the tarball to a GitHub release). Run tests before packing; `npm pack` alone is not a complete regression check. The archive contains compiled output and must be kept outside tracked source control.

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

## Install the latest-release tarball (0.7), not the registry release

This route installs the latest published release, **0.7 — not the
current 0.8**, which has no release tarball until v0.8 is published.
On Windows (PowerShell), download `maxrouter-0.7.tgz` from the v0.7
GitHub release into Downloads, then extract it into a permanent
dedicated directory, install its runtime dependencies (an extracted
tarball has no `node_modules/`), and register that folder with Magpie:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.7" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.7.tgz" -C "$env:USERPROFILE\maxrouter-0.7"
npm install --prefix "$env:USERPROFILE\maxrouter-0.7\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.7\package"
```

Keep that folder where it is: the already-open-browser extension is
loaded from `package\extension` inside it, its unpacked extension ID
is pinned by the manifest key (`ibpmmkagcnggbcpcfpabebjlmcnlfebj`),
not derived from that path, and the native host points into the same
folder. Moving or deleting it breaks that bridge until setup is
re-run and the browser restarted (see
[EXISTING-BROWSER.md](EXISTING-BROWSER.md#install)).

## Install from a local git checkout

A fresh clone has no `dist/` and no `node_modules/` (both are
gitignored), so the dependency install/build step is required before
Magpie can load the checkout. On Windows (PowerShell):

```powershell
git clone https://github.com/ali-shortcuts/maxrouter.git "$env:USERPROFILE\maxrouter"
Set-Location "$env:USERPROFILE\maxrouter"
npm ci --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter"
```

`npm ci` installs the dependencies and builds `dist/` (via the
`prepare` script). This clone route is also a first-class route for
the already-open-Chrome/Edge setup: the extension folder is
`%USERPROFILE%\maxrouter\extension` and the setup script is
`%USERPROFILE%\maxrouter\scripts\setup-existing-browser.mjs`.

The following POSIX-shell commands are the tarball equivalent on a
POSIX host, using a permanent dedicated directory. Run from the source
checkout after packing the current 0.8 source, or replace `TARBALL`
with the absolute downloaded latest-release archive path and use the
matching `maxrouter-0.7` names for that 0.7 archive:

```sh
TARBALL="$PWD/maxrouter-0.8.tgz"
INSTALL_ROOT="$HOME/.local/share/maxrouter-0.8"
mkdir -p "$INSTALL_ROOT"
npm install --prefix "$INSTALL_ROOT" --omit=dev --ignore-scripts --no-audit --no-fund "$TARBALL"
magpie plugin add "$INSTALL_ROOT/node_modules/maxrouter"
```

The release workflow installs the packed tarball in a separate empty consumer and checks public imports, eight two-method providers, stdio MCP handshake and strict TypeScript declarations. That does not certify Magpie loading or a live website session. Do not put the archive inside `INSTALL_ROOT/node_modules`; keep the installation directory in place. If upgrading an existing local path, unregister its stale entry first instead of loading two copies of the same provider.

Dependency installation requires internet. `--ignore-scripts` is appropriate for this already compiled archive; the plugin uses `playwright-core` and does not download a browser at installation. A bare `magpie plugin add maxrouter` would use the registry package, but npm publishing is off, so that name is not this project; this tarball pins the GitHub release. (Historical: the pre-rename v0.1 (patch 15) release was published as `opencode-multiverse-auth`; do not mix the two registrations.)

## Restart

There is no verified `magpie restart` subcommand in this repository. For a foreground terminal session, use its normal exit action (or Ctrl+C once, allowing browser/runtime cleanup to settle), then launch a new host process from another terminal:

```sh
magpie
```

For a desktop launcher, Quit and reopen the application. Do not use a broad `pkill`, kill an unrelated Chrome process, delete profile locks, or clear cookies to force an upgrade. A restart loses memory-only conversation IDs/cache; it does not resume a website thread or make uncertain submissions safe to repeat.

After replacement, choose the intended provider and connection method in the actual host. Remove obsolete saved registrations only for this package if the host still displays them. Installation into a standalone consumer is not registration in an already running Magpie process.

## Offline check and expected status

Run the installed CLI without a registry lookup. On Windows, for the
extracted latest-release (0.7) tarball route above:

```powershell
node "$env:USERPROFILE\maxrouter-0.7\package\bin\maxrouter.mjs" doctor --json
```

For a git-clone install, use
`node "$env:USERPROFILE\maxrouter\bin\maxrouter.mjs" doctor --json`.
POSIX-host tarball equivalent:

```sh
node "$INSTALL_ROOT/node_modules/maxrouter/bin/maxrouter.mjs" doctor --json
```

- Exactly eight sites: `duckai`, `g4f`, `askai`, `t3-chat`, `gemma`, `infinall`, `arena`, `deepseek` — one legacy provider entry each (Account 1, registered only while slot 1 is enabled once an account registry exists; a legacy-only install with no registry keeps all eight), plus a per-account entry for each enabled account in slots 2–5 (predeclared slot exports; absent/disabled slots register nothing). Add accounts with `maxrouter accounts add <site> --label <label>`, then restart Magpie so the new entry appears; connect it from its own entry or `maxrouter connect <site> --account <slot>`. See [ACCOUNTS.md](ACCOUNTS.md).
- Two host entries each. By default both are the existing-browser tab flow (no cookie paste, no Confirm tab): Connect opens the site as a tab in your already-open Chrome/Edge, you sign in manually there, and models are discovered in the background and listed automatically. Only with explicit `"existingBrowser": false` for a site (or an account-slot entry) do the entries become browser/permitted guest and **Paste own site cookies** on the isolated profile; where the host supports prompts, that option two requests one masked own-site cookie value (name=value or bounded JSON) and validates it before launching the isolated website browser, with a nonce-protected local-helper fallback. No Google flow or file picker is automated in either mode.
- Live status (2026-12-21): Gemma guest (10 models, chat + follow-up + agent read/write/Done) and Duck.ai guest (6 models, one dispatch, exact reply, no 418) are live-proven in the Muse environment; Duck.ai on the owner's Windows/browser is still unproven. Arena/DeepSeek drivers are built pending the owner's manual sign-in; G4F/T3 candidate drivers fail closed; AskAI/Infinall are gated. See READINESS.md for per-site evidence and remaining gates.
- Unmapped sites (G4F/AskAI/T3/Infinall) open their tab in the default mode and allow manual sign-in, then fail closed with `EXISTING_BROWSER_SITE_UNSUPPORTED` and zero models until a reviewed driver exists. Repeating login cannot supply a missing map.
- A chat map without a reviewed model picker cannot discover models or confirm a session. Discovery fails with `BROWSER_CATALOGUE_UNAVAILABLE`; there is no synthetic `current` model.
- `doctor` probes the extension bridge (`existing-browser-bridge` check) and otherwise stays offline; exit code 1 is expected while setup/mappings are incomplete. A present map does not prove browser installation, website access or live chat. All `liveChatVerified` values remain false.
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

After Connect website succeeds, run the provider's **Refresh models from connected session** action once before judging the gateway/model list: connect discovers and caches the catalogue in the plugin, enumeration serves that discovery within its TTL, and Refresh always rediscovers live — a gateway list read before any refresh, or from a host inventory cached before connect, can legitimately show zero and is not proof the site offered no models. This stale list is a host-side limitation, not a plugin cache miss: the host plugin API is pull-only (`provider.models` plus the Refresh models action) and offers the plugin no push/invalidation signal to make the gateway re-read after connect, while enumeration — including on a fresh plugin instance, since catalogues are shared per site in-process — serves the authorize-time discovery within its TTL whenever the host does pull, and enumeration that arrives while a discovery is already running waits for that one discovery instead of queueing a second full catalogue run behind it. A gateway list read while a site's discovery is still running can therefore show a partial list (for example only Gemma's models, no Duck.ai yet, with no error); that absence is not proof the site offers no models — the provider's discovery-status action and the harness/MCP site list/status name the precise partial state (`discoveryState.state:"discovering"`, `partial:true`) until it settles. The workaround is exactly that one Refresh models action after connect (or a provider reload/host restart if the gateway still does not re-pull). Every listed model carries explicit `tool_call: false` plus `capabilities.toolcall: false` / `capabilities.tools: false` unless validated L4+ proof usable on this auth-blind face or a live owner opt-in for that exact identity (display names stay the clean exact site label; capability state is structured). Magpie's gateway will still show `tool_call:true` for every chat model: its plugin-host summary drops the toolcall field, so the gateway defaults it to true whatever the plugin sends (proven live). That is a host limitation, not a MaxRouter claim; judge tool proof by tested flags — and the provider fetch gate enforces it anyway: a tool-bearing turn for an untested identity is refused with `BROWSER_TOOL_OPT_IN_REQUIRED` (recorded marker failure: `BROWSER_TOOL_TEST_FAILED`) before any schema or website turn is spent, while plain chat without tools is never gated. Model-test claims persist in `model-test-claims.json` in the shared private config directory and reseed the shipped MCP/DSH harness; a single-auth L4 claim surfaces only on exact-auth MCP listing/status, proof in both auth states also surfaces here, and otherwise the owner opt-in (INSTALL-OPENCODE.md) is the shipped unlock on this face. Verify actual host loading, model refresh, one complete final response, cancellation and exact same-account/model/tab/conversation follow-up/cache for each authorized site/mode. Do not count browser launch, a model menu, successful cookie parsing, package imports or synthetic tests as live acceptance. Do not replay uncertain turns or bypass access restrictions. Record only sanitized outcomes, never credentials or private transcripts. These live tasks remain open when no authorized account/client environment is available.
