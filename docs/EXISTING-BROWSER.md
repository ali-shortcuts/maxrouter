# Existing-browser mode

Current version: 0.8 (latest release: 0.8).

Owner requirement (2026-12-21, made the default 2026-12-22): when
Chrome/Edge is already open, MaxRouter must open the site as a tab in
that same browser, not start a second browser window/profile, and
there is no MaxRouter Confirm tab. This is the normal/default Connect
path for all eight sites: you sign in manually in the site tab
(including Continue with Google and human verification), then
MaxRouter detects the signed-in tab in the background, discovers the
models and lists them in Magpie automatically. Only explicit
`"existingBrowser": false` for a site (or an account-slot entry) opts
into the isolated profile, with its second Chrome window, Confirm tab
and cookie paste.

## Route evaluation

| Route | Same already-open browser? | Control | Verdict |
| --- | --- | --- | --- |
| Extension + Native Messaging | Yes. The extension runs in the user's Chrome/Edge and creates/focuses a tab there. | Narrow extension APIs; host permissions can be limited to the eight sites. | **Chosen.** |
| CDP attach | No for a normally opened default profile. Chrome 136+ ignores remote-debugging switches for the default data directory; they require a non-standard `--user-data-dir`, which is another profile/browser. Chrome 144+ has an opt-in inspect-page remote-debugging flow, but it is version-specific, permission-prompted, and exposes broad DevTools control. | Very broad. | Rejected for this mode. |
| Launch default profile with a URL | Usually opens a tab in the running browser. | None: MaxRouter cannot reliably find the tab, read state, discover models, or dispatch/observe a turn. | Rejected except as a manual fallback. |
| Isolated Playwright profile (explicit opt-in only) | No; this is the second Chrome icon the owner rejected as the default. | Full reviewed runtime. | Only on explicit `existingBrowser: false` or an account-slot entry. |

References: Chrome Native Messaging documentation
<https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging>
and Chrome remote-debugging change
<https://developer.chrome.com/blog/remote-debugging-port>.

## Implemented slice

- `extension/` is a Manifest V3 extension for Chrome/Edge.
- Permissions are only `nativeMessaging` and `tabs`; host permissions and
  content-script matches are exactly Duck.ai, G4F Chat, AskAI.free, T3 Chat,
  Gemma AI, Infinall, Arena, and DeepSeek Chat origins.
- No `cookies`, `debugger`, `scripting`, or `webRequest` permission. The
  extension cannot extract cookies or bypass a challenge. Its content
  script reports tab state and, only for the four chat-wired sites and
  only on an explicit MaxRouter command, runs the bounded reviewed
  discover/select/chat/follow-up operations in that tab. It never reads
  cookies/storage and never clicks a human-verification, login or
  Terms control.
- `open-site` focuses the existing tab for that exact origin when present
  so sign-in stays manual there, and watches it read-only through a
  sign-in redirect; otherwise it creates one tab in the already-open
  browser. It never closes or navigates the user's other tabs.
  Discovery/chat dispatch only into the managed tab MaxRouter itself
  opened: a pre-existing user tab is never adopted as the conversation
  or dispatched into, and after an extension worker restart the next
  operation opens a fresh managed tab instead of guessing ownership.
  The state probe reports the exact gate (`challenge`,
  `terms-required`, `rate-limited`, `login-required` with its
  sub-cause) rather than `ready` from a visible composer beside that
  gate. Operation timeouts share one 1000–600000 ms bound end to end
  (outside it, refused naming `timeoutMs`, never silently clamped),
  and a queued `open-site` past its deadline is dropped before it can
  create or focus a tab late (a bounded `timeoutMs` on `open-site`
  is honored end to end; `site-state` takes none). Replies are
  fail-closed coherent (success payload required and non-empty
  where the contract requires it, no success payload on failure,
  chat failures stamp `dispatched` true/false/null with null =
  unknown), IPC error replies preserve sanitized precision fields
  (code, inner stage, field, sub-cause, dispatch stamp), and the
  popup reports connected-but-timed-out/host-error distinctly from
  not-connected with cause, stage and next step.
- The native host (`com.maxrouter.browser`) is started by the browser for
  the one allowed extension ID. It bridges native messages to a local
  Unix socket/Windows named pipe authenticated by a random token file in
  the MaxRouter config directory. There is no TCP/HTTP listener. One
  live native host owns the IPC endpoint: a second browser/profile
  starting its own host finds the first host's live socket, exits, and
  leaves it serving (it never unlinks or steals the socket); only a
  stale socket left by a dead host is reclaimed. Close the first
  browser/profile (or its extension) before expecting a second one to
  take over the bridge.
- The extension identity is pinned by a `key` in
  `extension/manifest.json`: Chrome/Edge derive the unpacked
  extension ID from that key, not the folder path, so moving or
  re-extracting the folder keeps ID `ibpmmkagcnggbcpcfpabebjlmcnlfebj`
  and the native-host allowlist stays valid. Setup verifies a
  supplied `--extension-id` against the pinned ID and refuses a
  mismatch precisely (old/wrong copy) instead of installing a dead
  bridge; the flag may be omitted. `ping` reports
  `extensionId`/`extensionVersion`/`hostVersion` plus this client's
  version, an `identityMismatch` verdict and a `versionSkew` flag,
  so a stale second package copy is a named state, not a generic
  failure. Identity is part of skew: a connected extension whose
  reported ID is not the pinned ID (or an old copy reporting none)
  fails ping closed with
  `EXISTING_BROWSER_EXTENSION_ID_MISMATCH` and the exact next step,
  even if its versions match. `open`/`state` replies carry
  `contentExtensionVersion` (the version of the content script
  actually running in that tab) plus `contentVersionSkew`, so a
  stale content script left in an already-open tab after an
  extension reload is visible; reload the tab to update it. The
  pinned public key is identity stability, not authentication —
  anyone can copy a public key — so the setup token/HMAC remains
  the command authentication boundary; rotating identity means a
  new key, a new ID, and re-running setup plus one browser restart.
- G4F Chat, AskAI.free, T3 Chat and Infinall are tab/sign-in-watch
  only in this mode: `open-site`/`site-state` work so manual sign-in
  stays in your already-open browser, but `discover-models` and
  `chat-turn` refuse before any DOM read with
  `EXISTING_BROWSER_SITE_UNSUPPORTED` and the exact inner stage
  (`<site>-unsupported-discovery` / `<site>-unsupported-chat`),
  zero models and zero dispatch. The host error names the
  site-specific reason and the evidence that would enable a
  reviewed driver; a login/challenge/Terms/quota gate observed
  during the Connect watch never masks that verdict, and switching
  to the isolated browser alone does not enable these sites either
  (no reviewed map exists there; Connect/Observe or cookie entry
  only preserves a session for mapping work).
- CLI: `maxrouter existing-browser setup [--extension-id <id>]
  [--browser chrome|edge]`, `ping`, `open <site-id>`, and
  `state <site-id>`.

## No cookie paste in this mode

Existing-browser mode deliberately makes the cookie-paste method
unnecessary. If the user is already signed in to a site in their open
Chrome/Edge, that same tab/session is used in place by the browser. If not,
the user signs in manually once in that tab (including Continue with Google
and human verification where the site offers/requires them). MaxRouter and
the extension never read, copy, export, import, or store the site's cookies,
and the extension has no `cookies` permission. `state` reports
`session: "browser-managed"` plus `guidance: "manual-sign-in"` or
`"manual-verification"` when the user's own action in the tab is needed.
Cookie paste remains only for the separate isolated-profile mode.

Model discovery, exact select, chat and follow-up are wired through the
extension for Duck.ai, Gemma AI, Arena and DeepSeek Chat and proven in
Chromium fixtures plus a simulated-extension Magpie route test. Live
evidence so far (2026-12-21, Muse environment): the extension installed
in real Edge found the same-browser Duck.ai tab (`ping`/`open`/`state`).
Live model discovery/chat through the extension is still fixture-only:
do not claim any site works live through existing-browser mode until it
is proven in Magpie against the owner's already-open signed-in browser
on Windows. Human verification and
sign-in remain manual in the tab. No per-site config is needed: this is the default for every site
after the one-time extension setup below. Restart Magpie, then
Connect website; sign in manually in the tab if asked, and the
models are discovered in the background and listed automatically —
no Confirm tab to click. The second connect entry is the same flow
with no cookie paste. The same default is honored by
Magpie/OpenCode, the MCP/local harness and the DeepSeek Harness
adapter, and by `maxrouter connect <site>`: none of them silently
substitutes the isolated profile or a cookie paste, and if the
extension bridge is unreachable they fail precisely with setup
guidance instead of opening a second Chrome window. Per-account
entries remain explicit isolated profiles (set
`"existingBrowser": false` for a site to use them for its main
entry too). All eight sites open as a tab in the same browser;
G4F/AskAI/T3/Infinall then fail closed with zero models until a
reviewed driver exists for them. Existing-browser
chat returns answer text only: host tools and routing metadata are
refused precisely instead of being dropped, and one tab holds one
conversation at a time (close it before starting another).

## Install

Chrome/Edge cannot silently install an extension, so this one-time
setup is manual. It works from a plain git clone — no release
tarball is required. Use the git clone (Route A) or the
release tarball (download `maxrouter-0.8.tgz` from the v0.8
GitHub release — folder
`%USERPROFILE%\maxrouter-0.8`, Route B); either way its
`package\extension` folder takes
the place of the clone's `extension` folder and it carries the same
default tab mode described here. The unpacked extension ID is
pinned by the manifest `key` (`ibpmmkagcnggbcpcfpabebjlmcnlfebj`),
not derived from the folder path, so moving or re-extracting the
folder keeps the same ID; the native host still points into that
folder, though, so keep it permanently — moving or deleting it
breaks the bridge until you re-run setup and the `.reg` step below
and restart the browser once. The `github:ali-shortcuts/maxrouter`
Magpie route has not been verified in Magpie, and Magpie does not
document a stable on-disk plugin directory, so do not hunt for its
internal copy: it gives no path to `extension/`, the setup script
or the CLI. Use one of the two routes below instead; both keep
those files at a known path.

### Windows: exact steps (git clone, or 0.8 release tarball)

**Route A — git clone.**

1. In PowerShell, clone the repo and install the CLI dependencies
   (the setup script and native host are dependency-free; the CLI
   verify step imports `playwright-core`):

   ```powershell
   git clone https://github.com/ali-shortcuts/maxrouter.git "$env:USERPROFILE\maxrouter"
   npm install --prefix "$env:USERPROFILE\maxrouter" --omit=dev --ignore-scripts --no-audit --no-fund
   ```

   The extension folder is now exactly
   `%USERPROFILE%\maxrouter\extension`, the setup script is
   `%USERPROFILE%\maxrouter\scripts\setup-existing-browser.mjs` and
   the CLI is `%USERPROFILE%\maxrouter\bin\maxrouter.mjs`.

**Route B — release tarball (0.8).** Download `maxrouter-0.8.tgz`
from the v0.8 GitHub release, then extract
it to `%USERPROFILE%\maxrouter-0.8`, install its CLI
dependencies before verifying:
`npm install --prefix "$env:USERPROFILE\maxrouter-0.8\package" --omit=dev --ignore-scripts --no-audit --no-fund`,
and substitute `%USERPROFILE%\maxrouter-0.8\package\extension`,
`%USERPROFILE%\maxrouter-0.8\package\scripts\setup-existing-browser.mjs`
and `%USERPROFILE%\maxrouter-0.8\package\bin\maxrouter.mjs` for the
clone paths in steps 2-7 below.

**One-time setup (both routes).**

Recommended: run the guided helper shipped in the package; it does
dependencies, walks through the manual Load unpacked click (Chrome/
Edge cannot install an extension by themselves), runs setup, opens
the `.reg` confirmation, prompts the full browser restart and
verifies with ping:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\maxrouter\scripts\setup-windows.ps1" -Browser chrome
```

Tarball route: use
`%USERPROFILE%\maxrouter-0.8\package\scripts\setup-windows.ps1`.
Use `-Browser edge` for Edge. The manual steps below are the same
sequence if you prefer doing them yourself.

2. In the Chrome/Edge you already keep open, open `chrome://extensions`
   (Edge: `edge://extensions`), turn on **Developer mode**, choose
   **Load unpacked**, and select that `extension` folder. The
   **ID** on the "MaxRouter Existing Browser" card must read
   `ibpmmkagcnggbcpcfpabebjlmcnlfebj` (pinned by the manifest key,
   independent of the folder path); any other ID is an old copy —
   remove it and load this package's folder instead.
3. Run setup with the full path (`maxrouter` need not be on `PATH`).
   The `--browser` value must match the browser that holds the
   extension and that you restart in step 5 — Chrome first here; use
   `--browser edge` only for Edge. `--extension-id` may be omitted
   (the pinned ID is assumed); if you pass it, it must be that ID:

   ```powershell
   node "$env:USERPROFILE\maxrouter\scripts\setup-existing-browser.mjs" --browser chrome
   ```

4. Double-click `%USERPROFILE%\.local\share\maxrouter\config\maxrouter-existing-browser.reg`
   once and confirm **Yes**. This registers the native host for your user
   only. (Setup prints this exact path; if `MAXROUTER_CONFIG_DIR` is set,
   the file is in that directory instead.)
5. Restart the browser **once** — Chrome/Edge only pick up a newly
   registered native-messaging host at browser start — then keep it open.
   Later MaxRouter updates do not need another browser restart unless the
   extension ID or folder changes.
6. Verify from PowerShell (full paths again):

   ```powershell
   node "$env:USERPROFILE\maxrouter\bin\maxrouter.mjs" existing-browser ping
   node "$env:USERPROFILE\maxrouter\bin\maxrouter.mjs" doctor
   ```

   Doctor's `existing-browser-bridge` check must say the bridge is
   reachable; if it does not, it names the one-time step still
   missing. Optionally open a site tab directly:
   `node "$env:USERPROFILE\maxrouter\bin\maxrouter.mjs" existing-browser open deepseek`
   — it must appear as a tab in that same browser. If it shows
   `state: "challenge"`, complete the website check yourself in
   that tab; MaxRouter will not click it.
7. Restart **Magpie only** (not the browser), then Connect website
   for any site. No `browser.json` edit is needed — existing-browser
   is the default. The site opens as a tab in your already-open
   browser; sign in manually there if asked (including Continue
   with Google), and MaxRouter detects the signed-in tab in the
   background and lists the discovered models in Magpie
   automatically. There is no Confirm tab and no cookie paste.
   To explicitly use the isolated profile for one site instead
   (second Chrome window, Confirm tab, cookie paste), set
   `"existingBrowser": false` for that site in
   `%USERPROFILE%\.local\share\maxrouter\config\browser.json`.

MaxRouter is a Windows-only product (macOS and Linux are not
supported; see README). The POSIX setup path below exists for
source-checkout/CI use only and is not a supported macOS/Linux
route: load this package's `extension/` folder the same way,
then from the package root first install the CLI's dependencies:
`npm install --omit=dev --ignore-scripts --no-audit --no-fund`, then run
`node scripts/setup-existing-browser.mjs [--extension-id <id>]
--browser chrome|edge`; setup installs the
native-host manifest in the browser's per-user directory (no `.reg`
step). Invalid input is refused before anything is written; the token
file is owner-only and setup never writes through a symlink. Setup
also validates that the Node executable and this package's
native-host script exist before writing, writes each target
atomically, and rolls a failed setup back to the exact prior files
and permissions, naming any file rollback could not restore. On
Windows the native-host wrapper switches cmd to UTF-8 (`chcp 65001`)
before the quoted paths and the `.reg` file is UTF-16LE with a
byte-order mark, so non-ASCII profile/package paths work.

## Updating from the extension

An unpacked (Load unpacked) extension cannot use Chrome Web Store
silent updates, so MaxRouter updates itself honestly instead: the
extension popup shows the version you are running, a **Check for
updates** button, and — when a newer MaxRouter release exists — an
**Update now** button plus a `NEW` badge on the toolbar icon. The
extension checks on browser start, on install, and whenever the
popup opens, so every future release
appears there without any other step.

Clicking **Update now** asks the native host (which knows the exact
install folder it was started from) to do the work: it checks the
pinned `ali-shortcuts/maxrouter` GitHub repository's latest
release, downloads that release's `maxrouter-<version>.tgz` and
`sbom.cyclonedx.json`, verifies both SHA-256 digests against the
GitHub API asset digests, validates the archive (regular files
under `package/` only; no links, no path traversal), confirms the
package is MaxRouter at exactly the release version with the same
pinned extension ID, then replaces the install files in place,
keeping a backup of the previous version under
`~/.local/share/maxrouter/config/updates/` (`%USERPROFILE%\.local\share\maxrouter\config\updates`
on Windows). The extension then reloads itself and re-checks, so
the popup shows the version actually running. Tabs, site sign-ins
and the native-host registration are untouched; no browser restart
and no new Load unpacked step is needed. Downgrades are refused,
and a failure part-way restores the previous version automatically
and says so in the popup.

Boundaries, plainly: this updates the install folder the native
host points into (the clone or extracted tarball folder from the
install steps above). A separate plugin copy inside Magpie is
Magpie's to update. Files that are not part of the release
(`node_modules`, `.git`, your own files) are never touched. If the
popup reports an update error, it names the exact stage that
failed; nothing is changed unless the download verified.

## Windows troubleshooting

Plain guide — if Connect fails, keep only one browser open (the Chrome
or Edge that holds the MaxRouter extension; never a second browser)
and check in order:

1. The extension is enabled in that same browser
   (`chrome://extensions` or `edge://extensions`, Developer mode on,
   the "MaxRouter Existing Browser" card enabled).
2. Setup was run for that same browser (`--browser chrome` for
   Chrome, `--browser edge` for Edge; never both in one command).
3. `maxrouter-existing-browser.reg` was double-clicked once and
   confirmed with **Yes**.
4. The browser was **fully** closed (all windows) and reopened once
   after setup; closing one window while it keeps running in the
   background is not enough.
5. The MaxRouter folder was not moved or deleted; if it was, re-run
   setup and the `.reg` step.
6. Then run `existing-browser ping` with the full path (setup prints
   the ready command; `maxrouter` need not be on PATH). The output is
   JSON with a plain English next step under it, and `doctor`
   prints the first step at the top of its report.

Sign-in and "Verify you are human" are always yours to do in that
tab. Never send a cookie, password or token in chat, an issue or a
file.

## Extension popup and bug monitor

Click the MaxRouter toolbar button to open the extension popup. It
shows, in one place:

- **Bridge**: whether the native host is connected, plus the
  extension, native-host and client versions (two numbers each).
  Client version reads `unknown` until a MaxRouter client has
  connected to that native-host process once and reported its
  version; differing known versions are named as version skew.
- **Sites**: the state of all eight sites (`Ready`, `Tab not open`,
  `Sign-in needed in tab`, `Human check in tab`,
  `Terms review needed in tab`, `Usage quota reached in tab`,
  `Loading`, `Unknown`), with the exact auth/quota sub-cause when a
  gate is showing. This probe is read-only: it never creates,
  focuses, pins or adopts a tab, and it never reads page text.
- **Last error**: the exact error code with its site, stage (for
  example `bridge-discover-models`), the exact rejected field
  when the bridge recorded one (for example `field: clientVersion`),
  the exact inner error stage / auth sub-cause / quota gate /
  cause / next action when recorded, plus whether a turn may
  already be in the tab.
- **Bug monitor**: recording on/off, event/failure/success counts,
  last event time and latest stage.
- **Copy bug export** / **Download bug export**: one click produces
  a bounded, sanitized JSON export (versions, site states, monitor
  tallies and the latest 100 projected events) to send for support.
  It is an allowlist projection: no prompt/reply content, cookies,
  tokens, passwords, page text, profile/conversation IDs, URLs or
  local paths. Nothing is uploaded. The full one-file bundle remains
  `maxrouter bugs bundle` (docs/BUG-BUNDLE.md).

How it works: the extension cannot read local files, so the popup
asks the background worker, which asks the native host over bounded
`popup-status` / `popup-export` native messages; the host serves the
sanitized bug-monitor summary. The popup adds **no new permission**
(still only `nativeMessaging` and `tabs`; no `cookies`, `debugger`,
`scripting` or `webRequest`), and only this extension's own popup
page can use the popup channel.

Bridge failures that only the native host can name exactly — a
reply refused by validation, an IPC timeout, a malformed
authenticated command — are recorded in the bug monitor as
`bridge-<command>` particles with the exact rejected field, next to
the existing connect/discovery/chat and CLI ping/open/state
particles. Unauthenticated handshake refusals are not recorded, so
a local squatter cannot flood the monitor. Every known error code
classifies to a precise named class, cause and next action (the
monitor precision guard scans the source tree and fails on any
generic `state-unproven`/`check-site-tab-manually` classification
or a layout/catalogue/identity/conflict verdict missing its inner
stage), the exact rejected `field` and inner `errorStage` cross
the bridge to the host validator instead of being stripped in the
worker, and failure
particles carry site, stage, code, cause, next action,
host/runtime/version, extension/host/client versions where known,
duration and retry safety — allowlist only.

## Security boundaries

- Commands are a closed set (`ping`, `open-site`, `site-state`,
  `discover-models`, `chat-turn`, plus the extension-initiated
  `popup-status`/`popup-export` summary requests) with a closed site
  allowlist (chat ops only Duck.ai/Gemma/Arena/DeepSeek; the other
  four fail closed); arbitrary URLs and script evaluation are
  rejected. Model label/value, prompt, reply and timeout are bounded
  and shape-validated both ways. Popup payloads are allowlist
  projections (enums, versions, timestamps, counts) validated again
  in the background worker before they reach the popup page.
  `discover-models`, `chat-turn`) with a closed site allowlist (chat ops
  only Duck.ai/Gemma/Arena/DeepSeek; the other four fail closed);
  arbitrary URLs and script evaluation are rejected. Model label/value,
  prompt, reply and timeout are bounded and shape-validated both ways.
  Self-update requests from the popup are likewise a closed shape
  (`self-update-check`/`self-update-apply` plus a request ID): the
  extension cannot supply a URL, version or path, the download is
  pinned to this repository's GitHub release assets, and digest
  verification, archive validation, atomic replace and rollback
  all happen in the native host (see Updating above).
- State responses contain no page title, URL path/query, cookie, or
  storage value. Chat responses carry only the proven reply text.
- The local IPC token is setup-minted random hex, stored owner-only
  where the platform supports it, and read back only in that exact
  private form (a symlinked, loose-mode or planted token file is
  refused/rotated, never honored). The token itself never crosses
  the IPC socket/pipe: the client opens with a fresh nonce, the
  native host proves token knowledge with an HMAC, and only then is
  the command sent with its own nonce-bound HMAC, so a squatter on
  the endpoint never receives a command or prompt. On Windows the
  pipe name is additionally bound to the token by hash, so it
  cannot be created first under a fixed known name.
- Host history is never silently dropped: a first turn with
  system/developer/prior messages seeds the tab with that transcript,
  an exact continuation sends only the new user turn, an exact retry
  under the same session identity and model returns the cached answer
  without dispatching (labelled `cached: true`, `dispatch_count: 0`
  in the host response and `chat-cached` in the bug monitor, where a
  cached success never proves the site works), and a divergent
  history under the same session identity fails closed instead of
  mixing into the tab thread. A fresh Magpie session, a model-test
  probe (empty session ID, no assistant history), or a re-asked
  initial turn under a different model instead rolls the one tab
  onto a fresh thread: same-site turns serialize on the bounded
  queue, the extension clicks the site's reviewed New Chat control
  when the thread is not already empty, and dispatch happens only
  after the thread proves empty (no answers, unique composer, no
  carried draft); an unprovable fresh thread fails closed
  not-dispatched (`BROWSER_LAYOUT_CHANGED`, stage `new-chat` /
  `new-chat-settle`). An uncertain dispatched turn stays quarantined
  across model/session rollover and is never resent. Every
  conflict names its exact element as a closed-enum `innerStage`
  in the bug monitor/popup export. Tool-role/
  tool-call history is refused in this mode.
- Existing-browser mode uses the user's signed-in browser session in place.
  Nothing is copied out of it. This is the default owner-selected mode; the isolated-profile
  mode remains the explicit opt-in for account separation.
