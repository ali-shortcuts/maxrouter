# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-14

- Deep hardening + bug-hunter release. New deterministic bug-hunter layer in `npm test`: seeded invariant/fuzz batteries over every parser, validator and state machine, a counted 7,081-case matrix, end-to-end host-path contracts (Magpie → provider → validation → routing → browser seam → response shape), and agent-coding scenarios (very large code payloads with exact fill/read-back, hundreds of parameters preserved, long code answers intact, multi-turn exactness) — over 11,000 executed cases. Unit tests 327 → 371; intercepted-Chromium fixtures 152/152.
- Send path: final pre-submit gate bundle closes the wrong-answer attribution window; completion requires ≥3 stable samples over 1 s (was a 300 ms truncation risk); fast no-Stop answers complete via corroboration; transient alert/duplicate-node settle; terminal empty answers fail precisely; New Chat never enters a live generation.
- Conversations: pool no longer bricks after 1,024 keyless probes; guard sets FIFO-bounded; reconnect clears stale closed markers; a pre-submit abort or transient failure no longer destroys an established conversation; unsubmitted drafts are cleared from the shared composer (exact-match only).
- Cookies: host-only scope by default, never widened to subdomains; scope-aware duplicate detection; expiry type/bounds/millisecond normalization; every rejection names the row and rule; a bare value reports `COOKIE_IMPORT_NAME_REQUIRED` everywhere.
- CAPTCHA: never solved or bypassed. Structural detection (reCAPTCHA/hCaptcha/Turnstile) pauses with `BROWSER_CAPTCHA_REQUIRED` and zero dispatch; after the human clears it in the open browser, the plugin resumes; a persistent challenge fails precisely. Unit + fixture tested.
- Diagnostics: per-code next-step guidance, completed error allowlist, precise doctor/CLI codes, unknown config site IDs isolated per provider.
- Repository cleanup at the owner's request: old PROTOCOL-*.md and DIAGNOSIS.md removed, changelog trimmed to the 0.1.x line, fresh organized English README. Site status unchanged: Duck.ai/Gemma maps complete (guest); G4F/AskAI/T3/Infinall/Arena incomplete and fail closed. Fixture evidence only from the build VM; live proof is the owner's Magpie test after updating.

## [0.1.1] - 2026-12-14

- Fix multi-model testing in one connected tab (owner report: first model answers, the rest fail instantly). `freshChat` now waits (bounded, observation only) for the empty idle chat to actually render after New Chat instead of reading the DOM once and failing on the still-rendered previous answer (`BROWSER_CHAT_NOT_EMPTY` in ~45 ms). A queued probe waits for natural idle (bounded) instead of an instant busy verdict; a live generation is never cleared or stopped. A request with no conversation ID and no assistant history (a model-test probe or retest) begins a new conversation instead of being bricked by duplicate/closed initial-request guards, so pressing Test again works; keyed continuation, ambiguous-branch and uncertain-turn guards are unchanged, and uncertain turns are never replayed. Regression coverage: rapid sequential and concurrent-burst model tests completing in order on one tab, probe during generation, host abort mid-generation, tab closed mid-sequence. Fixture evidence only; live multi-model sequencing on Duck.ai/Gemma still needs live proof (this build VM's Chromium cannot tunnel to the sites; zero live sends were made).

## [0.1.0] - 2026-12-14

- Version restarted at 0.1.0 at the owner's request. The plugin, the seven sites and all behaviour are exactly as in 6.1.0; only the version number changed. Earlier releases under the old numbering were deleted at the owner's request; only the 0.1.x line remains. Future fixes bump from 0.1.0 (0.1.1, 0.2.0, …) so host update checks see each merged upgrade.
