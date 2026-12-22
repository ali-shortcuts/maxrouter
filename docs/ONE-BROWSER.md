# MaxRouter — one browser, one window per site

## Primary architecture (owner decision, 2026-12-21): the already-open browser

The primary surface is **the owner's already-open Chrome/Edge**: each
site opens as **one tab in that browser**, and **MaxRouter never
launches a second Chrome** for Connect, sign-in, security
verification, discovery, or chat in the default path. There is **no
MaxRouter Confirm tab** in the default path (owner rule
2026-12-22): security verification and sign-in happen only in the
site tab, then MaxRouter detects the signed-in tab in the
background, discovers models and lists them in the host
automatically. The Confirm tab exists only in the explicit
isolated-profile opt-in (`"existingBrowser": false` or an
account-slot entry), whose window model is described below.

Driving a tab inside an already-running everyday browser requires a
**MaxRouter browser extension** (per-site host permissions only,
content script on the exact site origin, native-messaging/localhost
bridge to the plugin). Playwright/CDP cannot attach to an
ordinary already-open Chrome profile, and MaxRouter must not enable
remote debugging on, copy cookies from, or read the everyday
profile. The extension never exports cookies/passwords, never
solves or bypasses a security check, and only acts on tabs the
owner opened through MaxRouter. Until that extension ships, the
fallback is the single isolated MaxRouter window below with the
site tab and Confirm tab together in it — the host helper URL is
never opened in personal Chrome. Account separation inside one
everyday profile is one signed-in identity per site; simultaneous
isolated accounts remain an explicit profile-switch exception, not
a silently launched second Chrome.

The window model, in one paragraph: there is **one MaxRouter
browser**. Each **site** gets at most **one window** inside it, and
all of that site's models live inside that one site window —
switching models uses the website's own picker in the site tab,
and there is **never a window or tab per model**. A site can hold
up to five accounts, but only the **active account** is open in
the site window; the other account profiles stay closed on disk
until you switch to them, because accounts must stay separated.
The open window is labelled with the site, the account label and
its slot, and everything is bounded by the resource budget below.
The default is reuse: one site tab serves model discovery, model
switching and serial chat. Parallel tabs exist only where truly
needed, each with a stated reason.

> Status: the decision layer is implemented and tested
> (`src/browser/one-browser.mjs`: `planOpenSiteWindow`,
> `planAccountSwitch`, `planSiteTab`, `planIdleCleanup`,
> `oneBrowserStatus`, `normalizeBudget`), and context acquisition
> in the runtime is planner-gated: one open profile per site
> (an idle account switch closes the previous window first; live
> work — including a held profile work lease, queued maintenance
> and a window already closing — refuses precisely with
> `ONE_BROWSER_SWITCH_BLOCKED`), at most three site windows open
> at once by default with least-recently-used idle eviction or a
> precise `ONE_BROWSER_WINDOW_BUDGET` refusal, and idle cleanup
> closing the idle site context after the window idle bound.
> Acquisition validates the profile before any planner action, so
> an invalid/nonexistent profile closes and evicts nothing; work
> arriving while a window is planner-closing waits for the close
> and reacquires through the planner instead of using the dying
> context; new managed tabs refuse precisely at the hard tab
> ceilings (`ONE_BROWSER_TAB_BUDGET`), with the budget check and
> the asynchronous tab open held as one reservation so concurrent
> conversation/catalogue/probe opens cannot overshoot the cap;
> the planner queue and
> profile work leases are bounded; and a crashed/closed context
> clears its anchor, catalogue and challenge state so it cannot
> block or brick the next acquisition. A planner-initiated close
> never deletes the profile/sign-in and reopens on next use.
> Still integration work: the account-card tab, the default
> (lower) tab budget and parallel-tab planning inside the window
> (the parallel probe lane legitimately exceeds that default, so
> only the hard ceilings are enforced), a confirmation surface
> for completed conversation tabs, unsent-draft tracking, budget
> options in config, doctor/MCP status wiring (the runtime
> exposes a sanitised `oneBrowserWindows()` snapshot), and a
> cross-process window cap (the gate is in-process; a second host
> process is stopped only by the Chromium profile lock, precisely,
> at launch). Nothing here changes any site's map or
> `liveChatVerified` flag, and no account, model or sign-in is
> created by this design.

## Why it is shaped this way (the exact trade-off)

Chromium and Playwright set hard limits, and this design does not
pretend otherwise:

- **A browser profile is a directory with its own cookie jar.**
  Starting Chrome/Edge on a profile directory starts one
  browser process for that profile, with its own window(s). Tabs
  from different profiles can never share one window or one tab
  strip, and Playwright has no API to merge profile windows.
- **Tab groups do not separate accounts.** Groups inside one
  profile share one cookie jar, so signing in to a second account
  in a second tab/group overwrites the first account's session
  cookie for that site. Tab groups organise tabs inside the
  active account; they are not an account boundary. (Playwright
  also exposes no tab-group API, so MaxRouter does not promise
  groups.)
- **Several Playwright contexts are not several profiles in one
  window.** `browser.newContext()` contexts are incognito-like:
  they are not persistent profile directories, headed contexts
  open as separate windows, and seeding one per account would
  mean copying cookies or storage state between profiles — which
  MaxRouter forbids. Cookies are never copied, exported or moved
  between accounts.
- **A window per account or per model is the sprawl being
  removed:** up to 40 account windows (8 sites × 5 accounts),
  each a browser process with its own memory, before any model
  tabs.

So "one browser, each site one window" is realised as **one
window per site slot**: at most eight site windows exist, they
open on demand, idle ones close, and the budget caps how many are
open at once (three by default). Inside a site slot, account
switching is serialised: the current account's window closes,
then the target account's profile window opens in its place.
Other sites' windows are untouched. The honest cost: accounts of
the same site are never open in parallel, and a literal single
window holding tabs for several isolated accounts is not
something Chromium offers — the only way to get that literal
window would be one shared profile for everything, giving up
account separation, which this design rejects. Setting
`maxOpenSiteWindows: 1` gives the strictest one-window-at-a-time
behaviour: opening another site first closes the idle site
window, or refuses precisely while it is busy.

## Inside a site window: reuse first, parallel only when needed

Tab order is fixed: **account card, site tab, then any justified
parallel tabs.**

- **Account card (first tab).** A static local tab titled
  `MaxRouter · <Site> · <Label> · account <slot> of 5`. This is
  how the window is labelled. Website tabs keep the website's own
  title — MaxRouter never rewrites `document.title` on a site tab
  (the site would overwrite it, and it would tamper with the
  page). The card loads no network content and holds no cookies.
  Closing it does not close the account; it is recreated on the
  next open/switch of the site window, never mid-turn, and status
  warns while it is missing. The slot number is always shown, so
  even duplicate labels stay unambiguous; an email-, cookie- or
  URL-shaped label is never echoed and shows as `Account N`.
- **Site tab (reused by default).** Catalogue discovery, model
  switching and serial chat all reuse this one tab. Model
  switching is the site picker inside this tab — never a new tab
  or window per model.
- **Parallel tabs, only with a truly-needed reason:**
  - a live conversation that must stay open while another runs
    (parallel agents/continuations);
  - a dedicated catalogue tab, only when the site tab holds a
    conversation discovery must not disturb — and exactly one:
    a second catalogue tab is never opened, discovery reuses it
    and concurrent discovery coalesces per site+account;
  - an explicit parallel model-test round (probes), bounded and
    warm tabs expire quickly;
  - sign-in, while you complete the website's own flow.
  Anything else is refused with `ONE_BROWSER_TAB_NOT_JUSTIFIED`
  instead of opening a tab "just in case".

## Switching accounts inside a site

Switching is always explicit. A chat or discovery request for an
account that is not open never auto-switches the window and never
substitutes another account; it reports that a switch is required.

1. If the target account is already open, the site window is
   reused — nothing reopens.
2. If the open account has live work — a turn in flight, a tool
   call awaiting its result, an uncertain dispatched turn, a
   challenge waiting for you, queued work, or an unsent draft —
   the switch is refused precisely
   (`ONE_BROWSER_SWITCH_BLOCKED`, naming the blockers). The
   window is not closed, nothing is resent, and no other account
   is substituted. Finish or handle the work, then switch.
3. If completed conversation tabs are open, switching asks for
   confirmation first: closing the window ends those live tabs.
   Sign-ins and profiles stay on disk; returning to the account
   starts from host history / the hash-only checkpoint, never
   from a resurrected tab and never from copied cookies.
4. The switch then runs in order: stop accepting new work for the
   current account, close warm/catalogue/conversation tabs, close
   the current account window, verify the profile is closed, open
   the target account's profile window, open its account card,
   open or reuse its site tab, and verify the site + account
   label before any discovery or dispatch.
5. If the target window fails to launch, that is reported
   precisely. The previous account is not auto-reopened and no
   other account is substituted; switch back explicitly if
   wanted. The replacement window may also open at the target
   profile's own remembered position/size — it is one window per
   site at a time, not a promise of identical geometry.

A disabled account cannot be switched to for chat (enable it
first); connecting/signing in may open it. Never sign in to a
different account inside an open window — use Add account /
Switch account so each account keeps its own profile. Quota,
challenge or rate-limit stops never switch accounts
automatically.

## Resource budget

Defaults are light-first; every bound fails closed with a precise
code instead of opening another window or tab.

| Bound | Default | Hard ceiling |
|---|---|---|
| Accounts per site | 5 | 5 |
| Windows per site | 1 | 1 |
| Site windows open at once | 3 | 7 |
| Tabs per site window (card + site + parallel) | 4 | 8 |
| Managed tabs across all site windows | 12 | 24 |
| Parallel tabs per site window | 2 (derived: cap − card − site) | 4 |
| Dedicated catalogue tabs per site window | 1 | 1 |
| Queued explicit switches | 8 | 8 |

- Opening a site that is already open reuses its window. Opening
  a new site under the concurrent cap opens one window. At the
  cap, the least-recently-used **idle** site window closes first
  (its profile and sign-in stay on disk); if every open window is
  busy, awaiting a tool, uncertain or in a challenge, opening is
  refused (`ONE_BROWSER_WINDOW_BUDGET`) and nothing is closed.
- Unmanaged tabs you open yourself count toward the tab caps —
  they are never closed, adopted or navigated by MaxRouter, and
  they can block new managed tabs until you close them.
- **Idle cleanup** runs on a 60-second reaper, in this order:
  warm/probe tabs after 5 minutes idle, a dedicated catalogue tab
  after 10 minutes, completed conversation tabs after the
  conversation idle bound (20 minutes by default), and finally
  the whole site window after 30 minutes idle, when only the
  card/site tab remain. Busy, awaiting-tool, uncertain,
  challenge, queued and unmanaged tabs are never idle-closed,
  however old they look. Closing a window never deletes a
  profile or sign-in.
- **Memory guidance** is reported honestly: either a labelled
  estimate band from open windows/tabs (a planning range, because
  site pages vary widely — never shown as a measurement), or a
  caller-measured process-tree RSS passed through with warn/heavy
  thresholds (1.5 GiB / 2.5 GiB). Guidance suggests closing idle
  windows or lowering the budget; memory pressure never closes a
  live, uncertain or challenge tab. Typical light use — two site
  windows, card + site tab each — is the intended steady state;
  raising `maxOpenSiteWindows` toward 7 trades memory for
  parallel sites, and parallel accounts of one site are not
  available at any setting.

## Doctor and status fields

`oneBrowserStatus` is the projection doctor and host/MCP status
share. Offline doctor reports `state: "unknown-offline"`, the
budget and the account list, and invents no open window. Live
status adds, per site: the window title, open account label/slot,
tab counts by kind, catalogue-tab count, live blockers and last
use; plus totals (open site windows, total tabs), the bounded
switch-queue length, idle timers, memory guidance, and warnings
(duplicate labels, duplicate catalogue tabs, missing account
card, over-budget windows/tabs, more than one window for a site).
It contains labels, slots and counts only — never a profile ID or
path, an email address, a cookie value or a private URL.

## What this does not claim

- Not a literal single OS window containing isolated account
  tabs: Chromium cannot do that, and this design will not fake it
  by sharing a profile or copying cookies.
- Not parallel accounts per site, and not background generation
  in a closed account window: closing a window ends its live
  tabs, and an uncertain turn blocks switching instead of being
  abandoned or resent elsewhere.
- Not a memory guarantee: the estimate band is guidance, and only
  a measured RSS is a measurement.
- Not live verification: this is the window/resource design and
  its pure planner with tests. Real Windows/Chrome window
  behaviour still needs the owner's machine test, and site maps
  and model claims are unchanged.
