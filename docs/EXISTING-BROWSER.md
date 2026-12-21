# Existing-browser mode

Owner requirement (2026-12-21): when Chrome/Edge is already open, MaxRouter
must open the site as a tab in that same browser, not start a second browser
window/profile. Arena human verification is completed manually in that tab.

## Route evaluation

| Route | Same already-open browser? | Control | Verdict |
| --- | --- | --- | --- |
| Extension + Native Messaging | Yes. The extension runs in the user's Chrome/Edge and creates/focuses a tab there. | Narrow extension APIs; host permissions can be limited to the eight sites. | **Chosen.** |
| CDP attach | No for a normally opened default profile. Chrome 136+ ignores remote-debugging switches for the default data directory; they require a non-standard `--user-data-dir`, which is another profile/browser. Chrome 144+ has an opt-in inspect-page remote-debugging flow, but it is version-specific, permission-prompted, and exposes broad DevTools control. | Very broad. | Rejected for this mode. |
| Launch default profile with a URL | Usually opens a tab in the running browser. | None: MaxRouter cannot reliably find the tab, read state, discover models, or dispatch/observe a turn. | Rejected except as a manual fallback. |
| Isolated Playwright profile (current default) | No; this is the second Chrome icon the owner rejected. | Full reviewed runtime. | Keep only as the explicit isolated mode. |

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
  script only reports `ready`, `challenge`, `loading`, or `unknown`; it never
  clicks, types, or reads cookies/storage.
- `open-site` focuses the existing tab for that exact origin when present;
  otherwise it creates one tab in the already-open browser. It never closes
  or navigates the user's other tabs.
- The native host (`com.maxrouter.browser`) is started by the browser for
  the one allowed extension ID. It bridges native messages to a local
  Unix socket/Windows named pipe authenticated by a random token file in
  the MaxRouter config directory. There is no TCP/HTTP listener.
- CLI: `maxrouter existing-browser ping`, `open <site-id>`, and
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
Chromium fixtures plus a simulated-extension Magpie route test. That is
fixture evidence only: do not claim any site works live through
existing-browser mode until it is proven in Magpie against the owner's
already-open signed-in browser on Windows. Human verification and
sign-in remain manual in the tab. Enable per site in `browser.json`:
`{"sites":{"arena":{"existingBrowser":true}}}` (same shape for
`duckai`, `gemma`, `deepseek`), restart Magpie, then Connect website.
The second connect entry is the same flow with no cookie paste.

## Install (developer/unpacked slice)

1. Open `chrome://extensions` or `edge://extensions`, enable Developer mode,
   choose **Load unpacked**, and select this package's `extension/` folder.
2. Copy the extension ID shown there.
3. Run:

   ```text
   node scripts/setup-existing-browser.mjs --extension-id <id> --browser chrome
   ```

   Use `--browser edge` for Edge. On Windows the script creates a `.reg`
   file in the MaxRouter config directory; double-click it once to register
   the native host under the current user. On macOS/Linux it installs the
   native-host manifest in the browser's per-user directory.
4. Restart Chrome/Edge, keep it open, then run:

   ```text
   maxrouter existing-browser ping
   maxrouter existing-browser open arena
   maxrouter existing-browser state arena
   ```

   Arena must appear as a tab in the same browser. If it shows
   `state: "challenge"`, complete **Verify you are human** yourself in that
   tab; MaxRouter will not click it.

## Security boundaries

- Commands are a closed set (`ping`, `open-site`, `site-state`,
  `discover-models`, `chat-turn`) with a closed site allowlist (chat ops
  only Duck.ai/Gemma/Arena/DeepSeek; the other four fail closed);
  arbitrary URLs and script evaluation are rejected. Model label/value,
  prompt, reply and timeout are bounded and shape-validated both ways.
- State responses contain no page title, URL path/query, cookie, or
  storage value. Chat responses carry only the proven reply text.
- The local IPC token is random, stored with owner-only permissions where
  the platform supports them, and compared in constant time.
- Existing-browser mode uses the user's signed-in browser session in place.
  Nothing is copied out of it. This is an explicit owner-selected mode and
  does not replace the isolated-profile mode's account separation.
