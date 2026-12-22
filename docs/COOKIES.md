# Cookie entry — per-site map

Where: in the host, choose the site, then **Paste own site cookies**
(masked prompt; if the host passes nothing, the empty nonce-protected
local helper field). In existing-browser mode there is no cookie paste:
the signed-in tab session is used in place and no cookie is read.

Rule for every site: export **all cookies for the site's own domain**
(JSON array, `{cookies:[...]}`, Netscape cookies.txt, a `Cookie:` /
`Set-Cookie:` header, or a curl `-b` fragment). A website session often
needs several cookies together; one `name=value` may import cleanly yet
not sign you in. Cookie names are never guessed — the only reviewed
name is Infinall's `refresh_token`. Google-domain cookies are always
refused; wrong-site/expired rows in a multi-row export are dropped and
counted in the bug monitor (`cookieRows` kept, `failures` dropped,
`cookieRow` names a failing row), never imported.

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
