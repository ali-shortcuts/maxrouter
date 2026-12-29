# Clean install and live proof on the owner's Windows

Current version: 0.8 (latest release: 0.8).

This is the exact owner runbook for the first clean install after the
0.8 merge and release, and for proving MaxRouter live on the owner's
own Windows machine. Every command, path and tool name below was
cross-checked against the code in this repository. Steps whose exact
wording belongs to Magpie or Chrome/Edge are marked
**(Magpie/Chrome UI wording)** — the button names there are the host's,
not MaxRouter's, and may differ between host versions.

Nothing here is live proof by itself. A site counts as proven only
when its Connect, model list and (for chat-wired sites) one real chat
answer are observed on this machine, in the already-open Chrome.

## 0. Before you start

- Windows 10/11, Node.js 20 or newer on PATH (`node --version`),
  Chrome or Edge installed and kept open.
- Close Magpie completely before removing or replacing the plugin.
- Never paste a cookie, password or token into a chat or a file. The
  bug files below are sanitized by design; send only those.

## 1. Remove the old extension copy

In the Chrome you keep open, open `chrome://extensions`
(Edge: `edge://extensions`) **(Magpie/Chrome UI wording)**. If a
"MaxRouter Existing Browser" card from an old install is present,
remove it (the card's Remove action) so no stale copy survives. You
will load the new package's copy in step 3; its ID is pinned by the
manifest key and must read `ibpmmkagcnggbcpcfpabebjlmcnlfebj`.

## 2. Install the plugin in Magpie

The install string is:

```text
github:ali-shortcuts/maxrouter
```

Honest limit, stated in the README: that route has **not been
verified in Magpie**, and Magpie documents no stable on-disk plugin
directory, so it gives no path to the bundled `extension/` folder,
setup script or CLI. The extension and CLI steps below therefore use
a known-path copy: the release tarball
(download `maxrouter-0.8.tgz` from the v0.8 GitHub release) or a
git clone. Either copy is the same code; keep its folder permanently
where you put it, because the native host points into it.

Release-tarball route (PowerShell):

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.8" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.8.tgz" -C "$env:USERPROFILE\maxrouter-0.8"
npm install --prefix "$env:USERPROFILE\maxrouter-0.8\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.8\package"
$pkg = "$env:USERPROFILE\maxrouter-0.8\package"
```

Git-clone route instead:

```powershell
git clone https://github.com/ali-shortcuts/maxrouter.git "$env:USERPROFILE\maxrouter"
npm ci --prefix "$env:USERPROFILE\maxrouter" --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter"
$pkg = "$env:USERPROFILE\maxrouter"
```

If Magpie still shows an old registration (`opencode-multiverse-auth`
or an old MaxRouter copy), remove only that entry first — in Magpie's
Plugins UI **(Magpie/Chrome UI wording)** or with
`magpie plugin rm <exact spec originally registered>` — then add the
new one. Do not load two copies. Then restart Magpie once.

Every command below uses `$pkg` from this step; if you open a new
PowerShell window, set `$pkg` again first.

## 3. One-time extension setup

Guided helper (recommended; it installs dependencies if needed, walks
the manual Load unpacked click, runs setup, opens the `.reg`
confirmation, prompts the browser restart and verifies with ping):

```powershell
powershell -ExecutionPolicy Bypass -File "$pkg\scripts\setup-windows.ps1" -Browser chrome
```

Use `-Browser edge` for Edge. The manual equivalent, same sequence:

1. In the already-open Chrome, open `chrome://extensions`, turn on
   **Developer mode**, choose **Load unpacked**
   **(Magpie/Chrome UI wording)** and select `$pkg\extension`. The
   card must say "MaxRouter Existing Browser" with ID
   `ibpmmkagcnggbcpcfpabebjlmcnlfebj`; any other ID is an old copy —
   remove it and load this folder instead.
2. Run setup by full path:

   ```powershell
   node "$pkg\scripts\setup-existing-browser.mjs" --browser chrome
   ```

3. Double-click
   `%USERPROFILE%\.local\share\maxrouter\config\maxrouter-existing-browser.reg`
   once and confirm **Yes** **(Magpie/Chrome UI wording)**. This
   registers the native host for your user only.
4. Restart the browser **once**, fully (all windows closed, then
   reopen), and keep it open. Chrome/Edge only pick up a newly
   registered native-messaging host at browser start.
5. Restart Magpie only (not the browser).

## 4. Verify the single root and no legacy paths

Everything MaxRouter owns lives under one root,
`C:\Users\Ali\.local\share\maxrouter\` (in general
`%USERPROFILE%\.local\share\maxrouter\`), with all bug output in its
`bug-monitor\` folder. After setup (step 3, which creates
`config\`) and the first doctor/bugs run in step 5, check exactly:

```powershell
Test-Path "$env:USERPROFILE\.local\share\maxrouter"                 # True
Test-Path "$env:USERPROFILE\.local\share\maxrouter\bug-monitor"     # True
Test-Path "$env:USERPROFILE\.local\share\maxrouter\config"          # True
Test-Path "$env:USERPROFILE\.local\share\opencode-multiverse-auth"  # False
Test-Path "$env:USERPROFILE\.config\opencode-multiverse-auth"       # False
Test-Path "$env:USERPROFILE\.config\maxrouter"                      # False
Test-Path "$env:USERPROFILE\.local\share\maxrouter\browser\diagnostics" # False
Get-ItemProperty "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.maxrouter.browser" # present after setup
```

The first three must be `True` and the legacy paths `False`: no old
Multiverse folder and no old `diagnostics\` folder may be recreated.
(Edge registers under `HKCU:\Software\Microsoft\Edge\...` instead.)
If a legacy path is `True`, do not delete it by hand while Magpie or
an isolated browser is running; send the `bugs report` output from
step 8 — migration state is named there and by doctor's
`profile-root` check.

## 5. Doctor, self-test, report

```powershell
node "$pkg\bin\maxrouter.mjs" existing-browser ping
node "$pkg\bin\maxrouter.mjs" doctor
node "$pkg\bin\maxrouter.mjs" bugs self-test
node "$pkg\bin\maxrouter.mjs" bugs report
```

Expected: ping answers from the extension; doctor's
`existing-browser-bridge` check says the bridge is reachable, its
`profile-root` check names the single root, and its
`bug-monitor-health` check is healthy. Doctor may still exit 1 while
sites are unconnected or fail-closed by design — read the named
checks, not only the exit code. `bugs self-test` must print
`Bug monitor self-test OK`, proving recording works end to end (the
synthetic particle is excluded from verdicts and stats).
`bugs report` prints one verdict line per site; before any Connect,
unrecorded sites read `unknown-no-evidence` with next step
`run-connect-once`. That is correct, not a failure.

## 6. Connect each site and prove it live

In Magpie, Connect each site **(Magpie/Chrome UI wording)**. Normal
Connect opens the site as a tab in your already-open Chrome — no
second Chrome window, no Confirm tab. Sign in manually in that tab
where asked, including **Continue with Google** where the site
offers it, and complete any human verification yourself; MaxRouter
never clicks sign-in, verification or Terms controls. Models are
then discovered in the background and listed in Magpie
automatically. If the list looks stale, run the provider's
**Refresh models from connected session** action once
**(Magpie/Chrome UI wording)** before judging it.

| Site (ID) | Expected live result |
| --- | --- |
| Duck.ai (`duckai`) | Guest tab, models listed, chat answers |
| Gemma AI (`gemma`) | Guest tab, models listed, chat answers |
| Arena (`arena`) | Manual sign-in in the tab, then models listed |
| DeepSeek Chat (`deepseek`) | Manual sign-in in the tab, then its toggle modes listed |
| G4F Chat (`g4f`), AskAI.free (`askai`), T3 Chat (`t3-chat`), Infinall (`infinall`) | Tab opens; fail-closed with zero models by design until a reviewed driver exists — verdict `unsupported-by-design`, not a bug |

Chat proof for Duck.ai and Gemma: pick a listed model in Magpie,
send one short message, and observe the prompt dispatched in the
site tab and the answer returned in Magpie. One dispatch, one
answer. If a turn ever reports uncertain, do **not** resend it;
check the site tab and send the bug report instead.

After connecting, re-run `bugs report`: each proven site should read
`working`; Arena/DeepSeek before sign-in read `blocked-login` with
the exact next step.

## 7. Extension self-update check

Click the MaxRouter toolbar button to open the extension popup. It
shows the running extension version (0.8), bridge state, per-site tab
state and bug-monitor status, and an Update section with a
**Check for updates** button. When a newer release exists, a `NEW`
badge appears and **Update now** downloads, verifies and installs it,
then reloads the extension; sign-ins and tabs are untouched and no
browser restart or new Load unpacked step is needed. If the popup
names version skew between extension, host and client, follow the
exact fix it prints and include it in the bug report.

## 8. If a site fails: what to send back

Do not guess and do not resend an uncertain turn. Send exactly these
two things:

1. The copy-paste verdict block:

   ```powershell
   node "$pkg\bin\maxrouter.mjs" bugs report | Set-Clipboard
   ```

   Paste it into the support message. It names, per site, the state,
   exact root cause and stage (including the inner control stage for
   layout/catalogue failures), failure streak, worked-before, and
   the single exact next step.

2. The one shareable bundle file:

   ```powershell
   node "$pkg\bin\maxrouter.mjs" bugs bundle
   ```

   It prints the exact path of
   `%USERPROFILE%\.local\share\maxrouter\bug-monitor\maxrouter-bug-bundle.json`;
   send only that file. It is allowlist-only: no cookies, tokens,
   passwords, prompt/reply text, URLs or local paths, and nothing is
   uploaded automatically. With no Node on PATH, ask the host/agent
   to call the `maxrouter_bug_bundle` MCP tool instead; it writes the
   same bundle and returns the same report block and path.

Verdicts you may see, and what they mean: `working` (proven),
`blocked-login` (sign in in the tab, then Connect again),
`blocked-layout` / `blocked-catalogue` (the site changed; the inner
stage names the control — send the bundle), `bridge-down` (extension
or native host unreachable; re-check step 3), 
`blocked-human-verification` / `blocked-terms` (your manual action
in the tab), `blocked-network`, `blocked-uncertain` (never resend;
check the tab), `unsupported-by-design` (no reviewed driver yet),
`unknown-no-evidence` (run Connect once).

## Done criteria

Live proof is complete when, on this machine: the single root and
`bug-monitor\` exist with no legacy path recreated, doctor's bridge
check is reachable, `bugs self-test` is OK, Duck.ai and Gemma each
list models and answer one real chat, Arena and DeepSeek list models
after your manual sign-in, the four fail-closed sites report
`unsupported-by-design`, and the popup shows version 0.8 with no
unexplained skew. Anything less is partial, and the `bugs report`
output says exactly which piece is missing.
