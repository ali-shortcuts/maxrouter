# T3 Chat — browser-only connection

The v5 HTTP/protocol adapter has been removed. No direct endpoint, API key, pasted token or token-refresh integration is supported. The separate legacy CLI `--cookies` JSON-file path seeds only the isolated local browser; it is not an HTTP adapter or proof of a valid login. Current host option two is a masked own-site-cookie prompt where supported, with a local-helper fallback only when the host supplies no prompt value. T3's missing chat map means host cookie entry can open a session for observation but authorization remains `BROWSER_MAPPING_REQUIRED` and never connects or sends chat; browser-mode confirmation and legacy CLI cookie-file import remain blocked while the map is incomplete.

## Current browser evidence (2026-12-10)

An earlier clean-browser review returned HTTP 429 (route-dependent). Later owner-authorized guest probes (2026-12-10) loaded the site with HTTP 200 and recorded a reviewed partial map: composer, send, newChat, busy and a role-based error selector are production defaults; the model-picker trigger was observed but its option elements are unmapped, so the picker stays unconfigured. No reply has ever rendered in a probe: the chat request waits on an hCaptcha token that timed out in the headless VM and surfaced as the mapped error. Assistant/completion selectors are therefore still missing and `requireChatMapping` fails. Google is not offered in the reviewed guest UI. Do not substitute an API adapter, attempt a challenge solver, or run another VM load/send without fresh owner authorization.

## BLOCKED — exact live evidence still required

The remaining evidence must come from a normally accessible graphical session (owner's machine, where hCaptcha renders), in order:

- **B8 access + Terms/Privacy first:** a normal manual visit (no retry loop, no rotation, no bypass), plus a human review of Terms/Privacy (guest use permitted? sign-in required?).
- **B1 composer, B2 send, B3 newChat, B5 busy, B6 error:** recorded 2026-12-10 as partial defaults (see `src/browser/sites.mjs`); re-verify if the layout changes.
- **B4 assistant, B5 completion:** from an ALREADY completed response inspected read-only — final-answer element with 0/1/2-answer counts and a terminal marker inside the answer (or "none observed"). No raw chat text, no private thread URL.
- **B7 model picker:** trigger observed; option elements, identity attribute, checked-state proof and disabled-row exclusion still required.
- **B9 Google:** resolved 2026-12-10 — not offered in the reviewed guest UI; `manualGoogleStatus("t3-chat")` is "not-offered" and the Google path fails closed with BROWSER_GOOGLE_NOT_AVAILABLE. The plugin never clicks Google and never captures cookies/tokens.
- **B10 cookie entry:** the host's masked own-site-cookie prompt (or its local-helper fallback) accepts a valid t3.chat paste as step 1 when the chat map is missing, so the authenticated page can be observed. Authorization still returns `BROWSER_MAPPING_REQUIRED` and never connects or sends chat. Limits remain 64 KiB/100 cookies with fixed t3.chat domains and no Google cookies. The separate legacy CLI cookie-file flow remains refused before import while the map is missing; neither path can repair the map by itself.

Until B4/B7 are supplied, no plugin turn, follow-up, cache test, or installed-host acceptance can be attempted for T3 Chat.

**Not a live-verified integration.** Use website Google sign-in manually only where actually offered, or guest access where permitted. Never bypass CAPTCHA, access gates, quota, payment or browser restrictions. Never silently resend an uncertain message or switch models to obtain a reply.

See the [current seven-site readiness summary](docs/READINESS.md), [detailed mapping guide](docs/BROWSER-MAPPING.md), [browser evidence](docs/PUBLIC-UI-REVIEW.md) and [tests](docs/TESTING.md). Installation/migration is documented in [README.md](README.md).
