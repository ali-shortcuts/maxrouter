# MaxRouter quick start

Current version **0.8** (latest release: 0.8), released
2026-12-28. The install steps below use the 0.8 release tarball:
download `maxrouter-0.8.tgz` from the v0.8 GitHub release. You can
also install the current 0.8 source from a git clone (see
[INSTALL-MAGPIE.md](INSTALL-MAGPIE.md)). Live Windows proof is
still owed after updating; no flawless claim is made. The
normal default is a site tab in your already-open
Chrome/Edge. No second browser window opens.

MaxRouter connects Magpie to eight AI chat websites through your own
browser window: Duck.ai, G4F Chat, AskAI.free, T3 Chat, Gemma AI,
Infinall, Arena and DeepSeek Chat. No API key is used; messages go
through the website's own page, like chatting there yourself. Only
models actually selectable on the page are listed. If a site's page
changes or its map is incomplete, MaxRouter sends nothing and stops
with a precise message (fail-closed: it stays closed and does not
guess).

Never send a password, cookie or token in chat, an issue or a
screenshot. You sign in yourself in the browser tab.

Requirements: Windows 10/11, Node.js 20+, Chrome or Edge, Magpie.
If Node.js is missing, Magpie itself is fine; that piece is outside
Magpie. The setup helper offers to install it, or run in PowerShell:
`winget install --id OpenJS.NodeJS.LTS -e`, then close and reopen
PowerShell.

## Step 1 - Install in Magpie (Windows, 0.8 release tarball)

Download `maxrouter-0.8.tgz` from the v0.8 GitHub release into
Downloads, then in PowerShell:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.8" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.8.tgz" -C "$env:USERPROFILE\maxrouter-0.8"
npm.cmd install --prefix "$env:USERPROFILE\maxrouter-0.8\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.8\package"
```

Use `npm.cmd`, not `npm`: PowerShell execution policy can block
`npm.ps1`. Then close and reopen Magpie. Do not move or delete the
`maxrouter-0.8` folder afterwards; the browser extension loads from
inside it. Full details: [INSTALL-MAGPIE.md](INSTALL-MAGPIE.md).

## Step 2 - One-time setup in your already-open browser

Run one guided command in PowerShell (use `-Browser edge` for Edge)
and follow the steps it prints:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\maxrouter-0.8\package\scripts\setup-windows.ps1" -Browser chrome
```

The helper installs dependencies if needed, copies the exact
extension folder path, opens it in Explorer, and walks through:
Developer mode + **Load unpacked** in `chrome://extensions`
(`edge://extensions` in Edge) - the browser cannot install the
extension by itself, this click is manual - then setup, the `.reg`
file confirmation (**Yes**), a full browser restart (close all
windows; if Chrome keeps running in the background, exit it from the
system tray first), and a ping check. The extension card must read
**MaxRouter Existing Browser** with ID
`ibpmmkagcnggbcpcfpabebjlmcnlfebj`.

If you only updated inside Magpie and have no known folder, download
the 0.8 release first (download `maxrouter-0.8.tgz` from the
v0.8 GitHub release):

```powershell
Invoke-WebRequest "https://github.com/ali-shortcuts/maxrouter/releases/download/v0.8/maxrouter-0.8.tgz" -OutFile "$env:USERPROFILE\Downloads\maxrouter-0.8.tgz"
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.8" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.8.tgz" -C "$env:USERPROFILE\maxrouter-0.8"
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\maxrouter-0.8\package\scripts\setup-windows.ps1" -Browser chrome
```

Manual equivalent and security details:
[EXISTING-BROWSER.md](EXISTING-BROWSER.md).

## Step 3 - Connect a site

Close and reopen Magpie only (not the browser), then **Connect
website**. The site opens as a tab in your already-open browser;
sign in yourself there if asked (including the site's own
**Continue with Google** button). Models are then discovered in the
background and listed automatically. There is no Confirm tab and no
cookie paste in this mode. If the site shows a human check, complete
it yourself in that tab; MaxRouter never clicks or bypasses it.

Chat is wired for Duck.ai, Gemma AI, Arena and DeepSeek Chat. G4F
Chat, AskAI.free, T3 Chat and Infinall open their tab but stay
closed with 0 models until their human step and reviewed map are
complete; signing in again cannot fix that.

Diagnostic commands (full paths):

```powershell
node "$env:USERPROFILE\maxrouter-0.8\package\bin\maxrouter.mjs" existing-browser ping
node "$env:USERPROFILE\maxrouter-0.8\package\bin\maxrouter.mjs" existing-browser state arena
node "$env:USERPROFILE\maxrouter-0.8\package\bin\maxrouter.mjs" existing-browser discover arena
node "$env:USERPROFILE\maxrouter-0.8\package\bin\maxrouter.mjs" doctor
```

## Step 4 - Test models

**Test models** in Magpie tests each connected model one by one.
Keep the browser and site tab open during the test. If a reply is
uncertain, MaxRouter never resends it and never substitutes another
model; it shows the exact error. A model failing with no request at
all, or zero requests in later rounds, is a defect: report it.

## Report a problem

Send a single bug bundle: run

```powershell
node "$env:USERPROFILE\maxrouter-0.8\package\bin\maxrouter.mjs" bugs bundle
```

(or, with no Node/CLI reachable, ask the host/agent to call the
`maxrouter_bug_bundle` tool), then send only the one file it names,
`maxrouter-bug-bundle.json` in
`%USERPROFILE%\.local\share\maxrouter\bug-monitor\`, together
with a screenshot of the exact error (cover any private text first),
the exact version, and the site and step. Do not send the raw
timeline/summary files separately; the single bundle already carries
the sanitized summary and events. It contains no message text,
cookies, tokens or passwords and is never sent automatically. Never
send cookies, tokens or passwords.

## Update

Use **Update** in Magpie, then close and reopen Magpie. Keep the
install folder in place; moving it breaks the browser extension
bridge until setup runs again.
