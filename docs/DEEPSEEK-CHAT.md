# DeepSeek Chat in MaxRouter

DeepSeek Chat (`https://chat.deepseek.com/`, site id `deepseek`) is the
eighth MaxRouter site, added by explicit owner decision on 2026-12-21.
It appears in Magpie/OpenCode, OpenCode 2.x, DeepSeek Harness
(`maxrouter-deepseek`, no legacy alias) and MCP with the same two
connection methods as every site (open website in the isolated
browser, or paste own-site cookies), accounts 1–5 isolation and the
one-window rule.

**Current state:** a reviewed structural driver exists
(`src/browser/deepseek-driver.mjs`) from signed-in cloud-browser
evidence. It lists four toggle-combination modes **only on the
signed-in surface in the plugin's isolated profile** and fails closed
with zero modes signed-out, challenged, or ambiguous. Website chat
and follow-up are proven in the cloud browser; **plugin live proof
(listing in the host gateway, reply, follow-up, agent loop) is still
pending the owner's manual sign-in in the isolated profile.** The
cloud session/cookies never transfer.

## Signed-in evidence (cloud browser, 2026-12-21)

- Public root redirects to `/sign_in`: phone/email and password
  fields, **Log in**, **Log in with Google**, **Login with Apple**,
  Forgot password, Sign up, Terms/Privacy consent sentence. There is
  **no guest composer and no model UI** before sign-in.
- Sign-in path observed: **Log in with Google** led through hCaptcha
  to an OAuth "destination unavailable" page in the cloud browser.
  The manual email/password flow with a verification code
  (Verify your account → Send code → hCaptcha → code) signed in.
  The plugin automates none of this: credentials, Google/Apple
  clicks, challenges and verification codes are always manual in the
  isolated browser window.
- Signed-in surface: **no model selector and no Instant/Expert
  labels.** The only selectable controls are the composer toggles
  **DeepThink** and **Search**. Default state is Search visually
  on/blue, DeepThink off/plain. Neither toggle exposes ARIA
  pressed/selected; state is read from computed styling only (blue =
  on, neutral = off, anything else ambiguous → fail closed).
- Composer textbox **Message DeepSeek** (unique), **New chat**
  generic clickable in the sidebar, unnamed attachment/send icon
  buttons bottom-right (send pale when empty with "Message is empty"
  tooltip, solid with text, spinner/stop glyph while generating, no
  disabled state).
- Busy: animated typing dots, composer empty, no action row. Done:
  assistant text plus an action row with **Read aloud** and
  **Usage cost**. Message text is duplicated in the accessibility
  tree, so completion is proven by exactly one new action-row pair
  plus stable text, never by text alone.
- Exact website reply and same-conversation follow-up were proven,
  each dispatched once, never resent. No quota/banner/dialog was
  observed in that session.

## Host entries: toggle combinations, never invented models

Because there is no selectable model label, MaxRouter never invents a
DeepSeek backend model name. The four host entries are the actual
selectable toggle combinations, with scoped `ui2-` identity
(site `deepseek`, mode `chat`, backend model unknown):

- `DeepSeek Chat (Search on)` — the observed default
- `DeepSeek Chat (DeepThink + Search)`
- `DeepSeek Chat (DeepThink)`
- `DeepSeek Chat (Search off)`

Mode selection is explicit only: toggles switch between messages,
one at a time, with styling state verified before and after. A
silent toggle change, ambiguous styling, a duplicated toggle, or an
unnamed-button shape that is not exactly attachment+send fails
closed with zero dispatch. Tool calling stays untested for every
mode until exact-mode owner tool opt-in or a recorded L4 proof.

## Lifecycle guarantees

- Dispatch exactly once per turn, checkpoint-stamped before the
  click; uncertain turns are never resent.
- Done requires exactly one new Read aloud + Usage cost pair, stable
  answer text across samples, idle busy state and an empty composer.
  Partial text without the action row never completes as final.
- Login wall, challenge, quota/capacity and verification shapes are
  precise human stops (`BROWSER_LOGIN_REQUIRED`,
  `BROWSER_CAPTCHA_REQUIRED`, `BROWSER_RATE_LIMITED`), recorded in
  the bug monitor with closed enums only (gate `deepseek-login`).
- Follow-up stays in the same conversation; prior answer hashes are
  revalidated before the next dispatch.

## Limits and Terms risk (read before enabling)

- Free chat is **not unlimited**. A daily usage quota of unpublished
  size, a prompt-length cap and capacity ("server busy") refusals are
  reported since 2026-11. Quota/busy stops are terminal: MaxRouter
  surfaces them exactly and never retry-loops, rotates accounts or
  creates bulk accounts to evade them.
- DeepSeek's Terms (last updated 2026-03-27) bar capturing/copying
  service content using robots, spiders or other automatic setups,
  bar transferring/lending/providing your account to others, reserve
  rights not expressly granted, and allow warning, restriction,
  suspension or account closure for violations. There is no explicit
  sentence permitting browser automation of the consumer chat; the
  sanctioned programmatic route is DeepSeek's official API/Open
  Platform, which MaxRouter deliberately does not use (browser-UI
  only). Enablement is explicit per-user opt-in at your own account
  risk: one own account only, no pooling/sharing/rotation,
  human-paced use, immediate stop on challenge or enforcement
  signals. MaxRouter does not claim DeepSeek permits this use.
- Privacy: prompts, files and chat history sent to DeepSeek Chat are
  collected, processed and stored in the People's Republic of China,
  retained while the account exists, and may be used to improve/train
  models unless you turn off "Improve the model for everyone" in
  DeepSeek settings. Do not send secrets or sensitive data.
- Sign-in may create a DeepSeek account and activate the sign-in
  page's Terms/Privacy consent.

## Owner sign-in step (plugin live proof)

1. In Magpie, choose **DeepSeek Chat → Open website setup** (or paste
   own-site cookies). The isolated browser opens the sign-in page.
2. Sign in manually (email/phone flow, or Log in with Google /
   Login with Apple only if visibly offered). Solve any website
   check and enter any verification code yourself.
3. Confirm: the four DeepThink/Search modes should list in the host.
   Signed-out, the list stays empty with a login-required error.
4. Send one bounded reply, then a same-conversation follow-up, then
   the agent loop (read/search/edit/shell/final) with exact-mode
   tool opt-in. If anything stops, send the complete
   `maxrouter-bugs.jsonl` — never cookies or codes.

Until that proof: `chatReady=true` and `pickerReady=true` describe
the reviewed structural driver only; `guestEligible=false` and
`liveChatVerified=false` remain exact.
