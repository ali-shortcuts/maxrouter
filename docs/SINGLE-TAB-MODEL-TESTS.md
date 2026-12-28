# MaxRouter — Gemma / Duck.ai model-test tabs

> Superseded in part 2026-12-15 (owner request): keyless fresh-start
> model-test probes now run on bounded parallel tabs (max 4) in the
> same isolated browser window, because serializing them on the one
> connected tab burned queued probes' host timeouts under slow
> generation (filled-but-never-sent drafts, round-2 zero dispatch).
> Keyed/agent/continuation turns remain serial on their conversation
> tab with exact memory continuity. If the connected tab closes, an
> already-open same-origin warm probe may be promoted only when it has
> no uncertain turn or recorded navigation failure; no replacement
> tab/context is opened. With no safe existing page, the retained stop
> remains. The historical single-tab design below is kept for context.

## Cause and scope

The previous new-conversation path always called `context.newPage()` and navigated the fixed site root, even when discovery had already connected to a usable website tab. A host's multi-model test therefore created a tab/navigation per model. The owner screenshots show ten discovered Gemma choices followed by `BROWSER_NAVIGATION_FAILED` test failures. That error identifies a navigation-stage failure, not proof of a particular model-picker failure or a backend model identity.

Gemma and Duck.ai keep the connected page for keyed agent conversations and continuations. Keyless model-test probes run on bounded parallel tabs in the same isolated browser context; they reuse completed warm probe tabs when possible and otherwise open a page inside that existing context. Each probe checks an empty chat, selects the exact requested UI identity and verifies it before its single Send. The connected tab is not navigated for parallel probe dispatch. There is no automatic retry, alternative model/provider or direct website HTTP/API request. Existing exact-selection safeguards are retained rather than replaced by permissive matching. Other sites' conversation-tab lifecycle is unchanged. No saved configuration, login flow, cookie policy or production selector was changed.

## Safety and limits

- One tab can carry **one live website conversation**, not arbitrarily interleaved agent histories. A new conversation detaches older ones; old continuations stop with `BROWSER_CONVERSATION_CLOSED`. Retained explicit-ID cached replies remain readable locally. No guessed URL replay or silent transcript injection.
- Same initial probe text can be sent to distinct UI models without a completed-model duplicate collision. Exact uncertain-turn guards remain independent of model and host ID, preventing replay after timeout/cancellation.
- Busy generation prevents resetting the connected chat. Abort does not close the tab or promise server-side cancellation. No automatic stop click or resend.
- Sequencing (owner report 2026-12-14, Duck.ai in Magpie: first model answered, later tests failed in ~50 ms without reaching the website): New Chat settling is awaited, bounded, until the empty idle chat renders and holds across a stability window; reading the DOM once, instantly, after the click mistook the SPA transition's still-rendered previous chat for a non-empty chat. A queued probe also awaits natural idle (bounded) while the previous turn finishes. A repeated no-ID probe with no assistant history (pressing Test again) is a fresh start and begins a new conversation instead of failing for the runtime's lifetime; uncertain identical submissions are still never replayed. When the connected tab is gone, a clean same-origin warm probe may be promoted in place; without one, `BROWSER_SESSION_TAB_CLOSED` still requires explicit reconnection.
- Close, idle expiry, eviction and failed-turn cleanup retire local metadata without closing the connected tab. Explicit runtime disposal still closes its owned browser contexts normally.
- If the connected tab closes but the same isolated context remains open, recovery may promote an existing same-origin warm probe; an unmanaged tab the user reopened is never adopted, read as the catalogue, or navigated (discovery opens its own managed catalogue tab instead). The candidate must be idle, certain, and free of a recorded navigation failure; a warm page in its brief cleanup window is waited on for at most five seconds and is never reused while busy. Recovery itself opens no replacement tab/context. If no safe page appears, or the context closes, `BROWSER_SESSION_TAB_CLOSED` remains the stop. A later independent model probe may open its own page within the still-open context. On a fresh runtime opening a saved profile, its initial existing blank page can navigate to the fixed root once.
- This is same-instance reuse of the isolated website profile, not attachment to personal Chrome or cross-process sharing.

## Regression evidence (intercepted Chromium, not live acceptance)

Before the fix, both new ten-model tests failed on forbidden `newPage()`; the shared-pool regressions also failed. After the fix:

- Both sites: ten concurrent host-style same-prompt model probes serialize on the original page; exact model recorded per Send; zero new tabs and zero navigations.
- Gemma production custom picker: all ten enabled fixture choices selected correctly on the original tab, with exact synthetic replies. Duck production checked custom picker: each enabled fixture identity is verified per Send on the original tab.
- Continuation/cache, archived-agent rejection, three-turn history, model drift, LRU/idle metadata and exactly-once safeguards remain tested.
- Timeout, cancellation, closed-tab handling and retained 403/429 navigation stops are tested without replay or new pages.
- Historical local result at that checkpoint (superseded; do not quote as current totals — run `npm run check` and `npm run test:browser` for present counts): `npm run check` passed (399 tests across 39 files, 25,936 assertions; typecheck and build passed) and `npm run test:browser` passed (201/201 intercepted Chromium tests). The browser suite used a temporary sandbox Chromium binary via `MAXROUTER_TEST_CHROMIUM`; it made no live-provider requests.

Synthetic results do not certify real desktop Magpie acceptance or that all advertised website models are entitled/operational. Live selectors were not changed or inferred from these fixtures. No user browser session, token or real model request was used for this change.

## Rollback backup

Historical note: before editing, source commit `27b986d` was archived and an installable package built. Those local backup paths are not part of this repository and may no longer exist; the supported rollback is reinstalling a published release tarball. The paths recorded at the time were:

- `backups/before-single-tab/source-27b986d.tgz`
  SHA-256 `aff924af44ffefe8d09fe1a64fbddbc943c0e7747c19d88ec87c27b0fdf9b0c8`
- `backups/before-single-tab/opencode-multiverse-auth-6.0.1.tgz`
  SHA-256 `0da0821d046fa0239633cbf74cf75c279f811056c3be1be731cd8ee9aa8885c5`

These ignored local artifacts are provided separately, not published to npm or committed. They back up the application code/package, **not** the owner's browser profiles, account cookies or host settings. To revert the plugin, use the backup package with the host's existing local-package installation method instead of the updated package; preserve the existing host settings/profile directories. No profile deletion or cookie re-import is needed to restore the old code.
