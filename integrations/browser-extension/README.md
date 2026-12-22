# MaxRouter single-browser extension (prototype)

Owner requirement (2026-12-21): **never two browsers.** MaxRouter
must open its tab inside the Chrome/Edge window that is already
open. A second Chrome taskbar icon — even for an isolated
profile — is not acceptable as the primary architecture.

## Routes evaluated

1. **This extension (recommended primary route).** Installed once
   in the owner's Chrome/Edge. It creates the site tab in the
   existing window, attaches `chrome.debugger` only to tabs it
   created for the eight allowlisted site origins, and forwards
   only an exact allowlist of `Accessibility/DOM/Emulation/Input/Page`
   CDP methods from the local native-messaging host (`Runtime.evaluate`
   is refused: arbitrary page script could read cookies/storage
   directly; `Page.navigate` is bound to the owned tab's own site
   origin, and a tab that navigates away loses MaxRouter ownership). No `cookies`
   permission, no host permissions, no access to the owner's
   other tabs in code. Chrome shows its standard debugging
   banner on the attached tab. Trade-off: the tab runs in the
   owner's everyday profile, so per-site/per-account profile
   isolation and the five-account model do not apply to this
   route; the site session is the owner's normal signed-in
   session. That is the owner's explicit single-browser choice
   and must be confirmed as a policy change before this route
   replaces the isolated-profile route.
2. **`chrome://inspect/#remote-debugging` approval attach.**
   Chrome 144+ lets the owner enable remote debugging in the
   already-running browser; Playwright `connectOverCDP("chrome")`
   then attaches after an in-browser Allow prompt. No extension
   to install, but the client receives the whole everyday
   profile — every tab and cookie jar — with no tab-ownership
   scoping in code. Rejected as the primary route on security
   grounds; acceptable only as an owner-approved diagnostic.
3. **Direct launch on an isolated profile + loopback CDP**
   (`src/browser/cdp-launch.mjs`). Still a second browser
   process/icon, so it is now only the fallback for machines
   where the extension is not installed or no browser is open —
   and it remains the route that preserves profile isolation
   and multi-account separation.

## Status

Prototype only: manifest, policy and background bridge are in
place and policy-tested; the native-messaging host, installer
registration (Windows registry / macOS+Linux host manifest),
extension packaging/signing, and BrowserRuntime transport
wiring are not built yet. Do not present this route as working
until a live tab in the owner's already-open Chrome completes
Arena verification, sign-in, model discovery and one chat turn.
