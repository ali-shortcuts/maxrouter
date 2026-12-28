# Cookie entry — per-site map

Where: cookie paste belongs to the isolated profile only. The default
Connect path is the existing-browser tab, where there is no cookie
paste entry at all — the signed-in tab session is used in place and no
cookie is read. To reach **Paste own site cookies** for a site, first
opt that site into the isolated profile: set `"existingBrowser": false`
for it in `browser.json` (Windows:
`%USERPROFILE%\.local\share\maxrouter\config\browser.json`), for example
`{"sites":{"duckai":{"existingBrowser":false}}}`, then restart the host
(Magpie/OpenCode) and choose the site, then **Paste own site cookies**
(masked prompt; if the host passes nothing, the empty nonce-protected
local helper field). An account-slot entry is already an isolated
profile and shows the same paste entry without that setting. This also
applies to the fail-closed sites: their cookie observation step 1 is
reachable only through that isolated opt-in, never in the default tab
mode.

Rule for every site: export **all cookies for the site's own domain**
(JSON array, `{cookies:[...]}`, a JSON name-to-value object map with no
export-metadata keys such as `version`/`exportedAt`, Netscape
cookies.txt, a two-column name/value tab-separated copy, a `Cookie:` /
`Set-Cookie:` header, or a curl `-b` / `--header=Cookie:` fragment). A website session often
needs several cookies together; one `name=value` may import cleanly yet
not sign you in. Cookie names are never guessed — the only reviewed
name is Infinall's `refresh_token`. Google-domain cookies are always
refused; wrong-site/expired rows in a multi-row export are dropped and
counted in the bug monitor (`cookieRows` kept, `failures` dropped,
dropped rows bucketed by rule family — `droppedExpired`,
`droppedWrongSite`, `droppedGoogle`, `droppedPartitioned`,
`droppedMissingDomain`, `droppedMalformed`, `droppedTooLarge` — and
`cookieRow` names a failing row), never imported. One exception: when
the dropped row is the known session row itself (Infinall
`refresh_token`, an Arena `arena-auth-prod*` chunk) and no valid row
with that name survives, the whole paste refuses precisely
(`session-row-<reason>`, e.g. `session-row-expired`) before anything
is applied, so a dead export can never clear a live session already
preserved in the profile.

| Site | Paste cookies for | Also accepted | After a valid paste |
|---|---|---|---|
| Duck.ai | `duck.ai` (+ subdomains) | — | Guest chat already works without cookies; paste only for a signed-in session. Discovery/chat run in the isolated profile. |
| G4F Chat | `g4f.dev` (+ subdomains) | — | Session observed only; chat stays fail-closed until a reviewed map exists. |
| AskAI.free | `askai.free` (+ subdomains) | — | Session observed only; signup/trial gate and missing map keep chat fail-closed. |
| T3 Chat | `t3.chat` (+ subdomains) | — | Session observed only; chat stays fail-closed until a reviewed map exists. |
| Gemma AI | `gemmaai.online` (+ subdomains) | — | Guest chat works without cookies; paste for a signed-in session (durable quota). Discovery/chat in the isolated profile. |
| Infinall | `app.infinall.ai` | exact parent `infinall.ai`; the `refresh_token` value alone | Session observed only; chat stays fail-closed until a reviewed map exists. One refresh cookie is not proof of login. |
| Arena | `arena.ai` (+ subdomains) | — | Candidate driver validates the signed-in page structurally; challenge/Terms/login stop with zero dispatch. |
| DeepSeek Chat | `chat.deepseek.com` | exact parent `deepseek.com` | Four DeepThink/Search modes list only on the signed-in surface; login wall fails closed with zero dispatch. |

Sibling subdomains (e.g. `auth.deepseek.com`, `evil.infinall.ai`) are a
different site's cookies and are refused/dropped. An explicit paste
replaces that site's cookies in the isolated profile (own-scope rows
cleared by domain pattern first, values never read); other domains stay.
If discovery then fails (consent/language/login screen), the profile is
preserved and reused by the next Connect — no re-paste needed. The bug
monitor records `cookie-validate` and `cookie-import` particles with
kept/dropped counts and the failing row, never a cookie name or value.

## Cookie map (map first, then recognise)

The explicit map lives in code as `SITE_COOKIE_MAP`
(`src/browser/cookies.mjs`) and is mirrored here. A primary session
cookie name is recorded only where code/docs/owner evidence establishes
it; **unknown stays unknown and is never invented**. Cookie recognition
is not chat readiness: the driver column says whether discovery/chat can
run after a valid import.

| Site | Own domain scope | Primary session cookie | Supporting cookies | Driver after import |
|---|---|---|---|---|
| Duck.ai | `duck.ai` + subdomains | unknown | unknown | reviewed map (guest works without cookies) |
| G4F Chat | `g4f.dev` + subdomains | unknown | unknown | fail-closed, session observed only |
| AskAI.free | `askai.free` + subdomains | unknown | unknown | fail-closed, session observed only |
| T3 Chat | `t3.chat` + subdomains | unknown | unknown | fail-closed, session observed only |
| Gemma AI | `gemmaai.online` + subdomains | unknown | unknown | reviewed map (guest works without cookies) |
| Infinall | `app.infinall.ai` + exact parent `infinall.ai` | `refresh_token` (exact, reviewed) | unknown | fail-closed, session observed only |
| Arena | `arena.ai` + subdomains | `arena-auth-prod*` name family (owner DevTools evidence 2026-12-22; full suffix not established; seen split across two rows, paste every matching row together) | observed travelling with it: `arena_acq_source`, `arena_device_id`, `arena_visit_id` | candidate structural driver |
| DeepSeek Chat | `chat.deepseek.com` + exact parent `deepseek.com` | unknown | unknown | structural toggle driver (signed-in only) |

Rows dropped/refused for every site: Google-domain rows (dropped and
counted in a multi-row export, refused alone), other-site and sibling
subdomain rows, partitioned rows, expired rows. An unknown primary name
is completed by owner evidence of cookie **names only** (never values):
the name column from DevTools Application > Cookies for that site's
domain, after signing in manually.

Accepted paste shapes for every site (validated own-site only, before
any browser launch, one import mutation into the preserved isolated profile (reused by the next Connect, never a fresh profile that orphans the session),
paste never stored or logged): `name=value` (one or many, `;` or
newline separated), `Cookie:` / `Set-Cookie:` header lines, curl
`-b`/`--cookie` fragments and full curl commands carrying them, JSON
array exports (Cookie-Editor / EditThisCookie), `{cookies:[...]}`
wrappers, a single `{name,value}` object, a JSON name→value object map,
Netscape cookies.txt, and DevTools tab-separated rows (name, value,
domain, ...). Rows without a domain belong to the selected site host.
A malformed/truncated Netscape data line fails the whole paste closed
(`malformed-netscape`, row named) before any browser mutation — it is
never silently skipped while the surviving rows replace the existing
session. A DevTools row with a non-empty Partition Key column is a
partitioned cookie and refuses/drops exactly (`partitioned-cookie`);
it never imports as an unpartitioned cookie with widened scope.
A bare value alone maps only where the map names an exact primary
cookie (Infinall `refresh_token`), and only when it plausibly is a
value — a cookie name copied alone never imports as the session.
Chromium stores at most 4096 bytes of cookie name+value, so a larger
row refuses at paste validation (`cookie-too-large`, row named)
before any browser mutation — the profile's existing session is
never cleared for a row Chromium cannot store. In a multi-row
export such a row drops and counts as `droppedTooLarge`.
Elsewhere the error names the exact accepted forms instead of
guessing. After a valid import, model discovery runs automatically in
the background and models list in the host — no Confirm-tab click.
What discovery proves depends on the site: Duck.ai/Gemma can discover
as guest, so a successful import there does **not** prove the pasted
session was signed in (the bug monitor records
`signed-in-unproven`); fail-closed sites report mapping-required
observation only; Arena/DeepSeek validate their signed-in surface
structurally and a login wall fails precisely with zero dispatch.
