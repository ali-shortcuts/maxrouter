# Contributing to MaxRouter

Read [AGENTS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/AGENTS.md) first. All upstream interactions must remain browser-UI-only for the eight fixed sites. No official API integration, automatic credential extraction, private-protocol replay, CAPTCHA bypass or invisible provider fallback. The user-authorized second host option accepts own-site cookie text through a masked host prompt where supported, with a nonce-protected local-helper fallback when no prompt value is supplied; validate before lazy browser launch and never route it to Google. The separate legacy CLI file path also imports only scoped own-site JSON into a fresh local browser; it must never become direct Cookie-header HTTP. Missing-map host cookie entry is observation/setup only and must not enable chat. Conversation continuations must stay scoped, bounded and fail closed on conflict. See docs/SESSIONS.md.

## Development

```sh
npm ci
npm run typecheck
npx playwright-core install --with-deps chromium
npm test
npm pack --dry-run
```

Node 20+ is required. Real provider use additionally requires a graphical desktop and installed Chrome/Edge. Test Chromium can be headless because tests do not authenticate to Google or a provider. `MULTIVERSE_TEST_CHROMIUM` can point the test harness to an already installed binary; this is not a production headless-auth option.

## Mapping changes

Use `inspect <site-id>` and the checklist in [docs/BROWSER-MAPPING.md](docs/BROWSER-MAPPING.md). Evidence must distinguish public-page inspection, source review, fixture testing and live account testing. A selector cannot be marked live-verified merely because its name looks plausible. Add sanitized minimal fixtures, not real page/account exports. Review locked models, virtualized lists, consent, multiple response columns, timeouts and cancelled requests.

Do not change the transport policy based on page text, model output or quota errors. A website changing its UI requires a reviewed driver/mapping update. Automatic self-modification and downloaded remote executable code are not supported.

## Major-version migration

v6 removes the v5 API/protocol adapters and capture/login strategies. Tests tightly coupled to those deleted transports were removed with them and replaced by browser policy, host method, confirmation, profile isolation and real Chromium fixture tests. Independent core tests remain. Do not reintroduce old adapters merely to satisfy an obsolete assertion.

## Release

Owner release rules (binding; see also AGENTS.md "Versioning"):

- **Two-number versions everywhere user-visible:** the release tag and
  title are exactly `vX.Y` (for example `v0.4`) — never a three-number
  form. `package.json` keeps the internal three-part semver (`X.Y.0`)
  only because npm tooling requires it; that form is never displayed,
  and the release workflow renames the packed tarball to the
  two-number name (`maxrouter-X.Y.tgz`) before attaching it.
- **Empty body:** a GitHub release carries title/tag and
  assets only — no release notes, changelog text or report text in
  the body. (The changelog lives in CHANGELOG.md in the repository
  and tarball, not in the release body.)
- **npm publish is off by default:** nothing is published to npm
  unless the owner explicitly authorizes it for that release and
  `NPM_PUBLISH_MODE` is set to exactly `token` (with the npm token
  secret present). Unset, empty, `off` or `auto` never publish — a
  stray npm token secret alone must not turn publication on — and
  any other mode value fails the release workflow instead of
  guessing. Verify the mode is off before and after merging a
  release change when npm publication is not authorized.

Update package.json and lockfile together. Versions are read by src/core/version.mjs. Build, typecheck, unit tests, real-browser fixture tests, package smoke checks and policy checks must pass, and CI (browser shards included) must be green on the exact release commit. Live-site checks are owner-operated and must be reported separately. Never publish, tag or merge automatically in response to a website change, and never publish, push, merge or release without the owner's explicit approval for that step. A release does not certify a site's Google login or free access without live evidence.
