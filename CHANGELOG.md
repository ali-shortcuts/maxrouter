# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8] - unreleased

Version 0.8 is integrated locally (not yet released; live
Windows proof still owed). Beyond the migration entry
below, 0.8 contains: empty host session ID treated as absent identity
(guest chat dispatches; `BROWSER_INVALID_CONVERSATION` names the exact
identity field); guest sites report not-connected instead of
login-required, discovery polling notes coalesce, bridge refusals
name the rejected field; legacy Multiverse aliases removed (bins,
`multiverse_*` MCP tools, `MULTIVERSE_*` env, legacy header identity,
legacy marker execution) with a guard test; bug-monitor hardening
(secret-shaped labels refused, disabled mode writes nothing, planted
lines untrusted) and precise closed-enum cause/next-action for
failure paths; layout/catalogue failures record the exact inner
control stage; clean-machine doctor prints the ordered setup path;
extension update integrity/liveness and fail-closed correctness
fixes from the bug hunt (all 14 High findings); isolated test files
(`bun test --isolate`). Full record:
docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md.

- Extension/misc lows verification (group 3): every hunter low in
  this group re-verified against the current tree with file/test
  evidence; residual gaps fixed fail-closed — popup/update sender
  check can no longer pass on an unprovable popup URL, closePicker
  re-checks the human gate before every dismissal attempt, Arena
  picker discovery fails incomplete instead of returning a partial
  catalogue past its scroll bound, popup labels are prototype-safe,
  one-browser labels refuse the full bidi/zero-width/format set,
  self-update requires the native host's import closure in the
  archive, and setup-windows reinstalls half-installed runtime
  dependencies and degrades clipboard/Explorer/registry steps to
  manual guidance. Fixture evidence only; live Windows proof owed.

- Driver-mediums A2 fixes: DeepSeek post-submit challenge time now
- Driver fixes: DeepSeek post-submit challenge time now
  draws one shared `captchaWaitMs` credit pool past `timeoutMs`
  (flaps never mint a fresh window), `onChallenge(false)` balances
  on bound/error exits when a bounded re-probe proves clearance
  (a still-visible challenge keeps the gate), and NaN/infinite
  observation windows sanitize to bounded defaults; human-clearance
  probing is bounded end to end (hung title/observe/evaluate reads
  and a hung probe can no longer outlive the wait or its abort);
  a profile-rebind reseed retires the parent checkpoint to the
  terminal switched phase so a repeat cannot mint a duplicate
  child, and a zero-budget stall call invokes no side effect; a
  terminal 3xx document is navigation failure, never success;
  already-aborted DeepSeek delays reject at once; the host-turn
  expiry timer is cancelled when its race settles. Live DeepSeek
  proof remains owed (owner sign-in); no live claim is made here.
- Driver completion: Arena catalogue completeness is bound to
  `aria-setsize` proof (missing rows are incomplete, never complete
  at a scroll bottom), an uncertain Send failure is recorded
  uncertain and never resent, the driver's picker search and
  observation dialogs are always cleaned up, Arena observations
  must report every boolean explicitly (a missing boolean is
  unknown evidence, never default-clear), and each guard pass uses
  one shared visible-control snapshot.
- Host-shape completion: DSH `toolChoice:"none"` is plain chat and
  skips the tool-evidence gate, string message content and null
  toolChoice are accepted, `required` without tools is refused, a
  harness load failure is not cached, and dispose never constructs
  the harness; OpenCode2 bridge throws substitute a coded response
  instead of leaving the host to dispatch to the dummy base,
  first-discovery waits run concurrently under one 60s bound, mixed
  flat/per-site config merges, and scope headers work on `Headers`
  instances; account-slot inner failures surface precisely; the
  `bugs` CLI refuses contradictory flags and unknown sites;
  chunking errors carry `.code` and delivery IDs bind tool name and
  failed state; package exports carry types for every entry; and
  the stale `integrations/browser-extension` prototype is deleted.
- CI truth and Windows proof: opt-in review scripts exit non-zero
  on a recorded failure instead of green-on-failed-review, docs-only
  PRs run the docs-truth tests, the installed-tarball smoke and a
  synthetic Chromium smoke run on `windows-latest` as well as
  Ubuntu, symlink-refusal tests run on Windows whenever link
  creation is permitted instead of blanket-skipping, stale write/IPC
  locks are reclaimed past a hard age bound so a recycled PID cannot
  deadlock writes forever, inspector cleanup failure exits non-zero
  and extra inspector args are refused, and the release workflow is
  rerun-safe after a partial npm publish.
- Setup/extension completion: one canonical home for setup, CLI,
  host and native host, atomic setup with rollback and
  hardlink/symlink-ancestor refusal, paste-safe guidance, bridge
  size bounds that never kill the connection, visible-only state
  probes, catalogue expiry, abort/dispose that quarantines instead
  of resending, and login/quota stops carrying a closed-enum
  sub-cause.
- Node 20/22 compatibility: secret-prefix label matching uses split
  case-sensitive/case-insensitive regexes instead of ES2025 inline
  flag groups, so every module loads on Node 20/22 as well as
  Node 24 (a guard test keeps inline flag groups out of shipped
  source).

- New-root migration (owner decision 2026-12-23): a legacy-only
  `~/.local/share/opencode-multiverse-auth/browser` root (profiles,
  diagnostics/bug monitor, checkpoints, accounts) now migrates once,
  automatically, to `~/.local/share/maxrouter/browser` by rename on
  first profile use, bug-monitor write/export, diagnostics write, or
  doctor run, and every old diagnostics folder (legacy and
  `maxrouter/browser/diagnostics/`) moves into the one bug folder
  `~/.local/share/maxrouter/bug-monitor/` (timeline, summary, bundle,
  per-site logs for all sites), verified, with the old folders
  deleted; nothing bug/log-related is written anywhere else after
  migration, and profiles/cookies are never deleted. It refuses precisely while an isolated browser is
  running (`BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING`), while another
  process migrates, or when the legacy root is unsafe; the legacy
  root stays authoritative and untouched until migration succeeds,
  and an env-pinned root is never migrated. Doctor gains a
  `profile-root` check naming the active root in generic folder
  terms (no absolute local path) and its migration state. New MCP
  tool `maxrouter_bug_bundle` writes the shareable bug bundle and
  returns its path, so Magpie-only installs with no Node
  on PATH and no clone folder no longer need the CLI for it.
  One-root layout completed: config (browser.json, connections,
  accounts, claims, native-host token/manifest/wrapper, updates)
  moves from `~/.config/maxrouter` into
  `~/.local/share/maxrouter/config/` (old config folders merged,
  then deleted), so everything MaxRouter owns lives under
  `~/.local/share/maxrouter/`. New `maxrouter uninstall
  [--confirm] [--json]` (dry-run by default) and
  `scripts/uninstall-windows.ps1` remove the root, legacy/previous
  folders, native-messaging manifest copies and Windows registry
  keys, and name the three manual steps outside the folder:
  remove Chrome's extension registration, remove the host plugin
  registration, and restart Chrome/Edge once.

- Completion and audit rounds: driver/host/setup completion lanes,
  bug-monitor per-site verdicts with cause chain and environment
  fingerprint (`maxrouter bugs report`, `bugs self-test`), Windows
  unit proof (spawn paths via `fileURLToPath`, NTFS hardlink
  refusal, platform-parameter path separators, named-pipe
  disconnect, SID-native ACL probe for `executablePath` with the
  PowerShell 5.1 assignment-first `ConvertFrom-Json` parse), and a
  whole-project audit fix round (docs/version truth, DSH adapter
  import failures fail loud instead of silently skipping, ACL test
  timeouts above the probe bound, a skip-count budget guard, and a
  Windows CI job that executes both PowerShell scripts in a sandbox
  home). Live Windows proof remains owed; no live claim is made.

## [0.7] - 2026-12-23

- Existing-browser Connect validation (owner live defect 2026-12-23:
  Arena and Duck.ai tabs opened in the already-open Chrome, then
  Magpie showed `EXISTING_BROWSER_RESPONSE_INVALID` instantly): the
  command sender annotates open-site/site-state replies with
  `clientVersion`/`contentVersionSkew`, and the runtime revalidator
  rejected its own annotation fields. The validator now accepts the
  strictly-shaped own-sender annotations (and ping verdict fields)
  only on their commands, and every rejection names the failed field
  (`field <name> failed validation`, no values); the bug monitor
  records class `response-invalid` plus `validationField` instead of
  `unknown`/null. Regression test replays the exact annotated
  open-site reply into discover-models. New CLI diagnostic:
  `existing-browser discover <site-id>`.
- First-run existing-browser setup (owner live defect 2026-12-23:
  every site showed a long `EXISTING_BROWSER_NOT_SET_UP` paragraph
  with no folder path): the error is short plain English, names the
  exact extension folder and helper script on this machine, and
  points at one guided command, `scripts/setup-windows.ps1`
  (shipped in the tarball), which covers missing Node.js (winget
  offer + reopen PowerShell for stale PATH), `npm.cmd` instead of
  execution-policy-blocked `npm.ps1`, dependencies, manual Load
  unpacked with the path copied, setup, registry Yes, full browser
  restart including background/tray exit, and ping verification.
  `docs/QUICKSTART.md` gains the one-command route plus a bootstrap
  for Magpie-only installs. No second-browser fallback.
- English-only repository (owner rule 2026-12-23): all Persian text
  removed (`QUICKSTART-FA.md` replaced by English `QUICKSTART.md`,
  guidance/bug-bundle copy English-only) and the language test now
  scans every project file for Arabic-script characters with no
  allowlist, so it cannot return.
- Extension popup and bug monitor: clicking the MaxRouter toolbar
  button now shows native-host bridge status, extension/host/client
  versions (with version skew named), read-only state for all eight
  sites, the last error with its exact stage and rejected field, and
  a bug-monitor summary, plus one-click copy/download of a bounded
  sanitized bug export. The native host serves the summary over
  bounded `popup-status`/`popup-export` native messages (the
  extension still cannot read local files, cookies or page text, and
  no new permission was added). Bridge-level failures only the host
  can name exactly (reply refused by validation, IPC timeout,
  malformed authenticated command) are now recorded as
  `bridge-<command>` bug-monitor particles with the exact field.
  Bug-monitor coverage audit: every known error code now classifies
  to a named class, cause and next action (no known code is
  `unknown`; a source-scanning coverage test enforces it), and
  failure particles carry extension/host/client versions where
  known.
- Extension self-update: the extension popup shows the running
  version, a Check for updates button, and an Update now button
  (plus a toolbar `NEW` badge) when a newer MaxRouter release
  exists. The native host checks the pinned GitHub repository,
  downloads the release tarball and SBOM, verifies both SHA-256
  digests against the GitHub API, extracts with a
  traversal/symlink-proof parser, replaces the install files in
  place with a rollback backup, and the extension reloads itself
  and re-checks. No new extension permission; downgrades refuse;
  a mid-update failure restores the previous version. An unpacked
  extension cannot use Chrome Web Store silent updates — this is
  the honest equivalent, and every future release appears in the
  popup the same way.

## [0.6] - 2026-12-23

- Cookie import size truth (synthetic-Chrome proof, every paste
  shape x all eight sites): a cookie whose name+value exceeds
  Chromium's 4096-byte storage limit now refuses at paste
  validation (`cookie-too-large`, failing row named, counted as
  `droppedTooLarge` in bulk) before any browser mutation.
  Previously it passed validation, cleared the profile's existing
  own-site session, then failed inside Chromium and misreported
  `COOKIE_IMPORT_RESTART_REQUIRED`. The helper page now names
  every parser rule (several row rules were silently omitted).
- CI hardening: node 24 unit leg, full-tree (incl. dev) dependency
  audit, shard heartbeat/timeouts, SHA-pinned actions, and the
  wave2 checkpoint-timeout / Duck.ai 418 profile-race root-cause
  fixes. The release CI gate now requires all 24 checks on the
  exact tagged commit.
- CI speed and maintenance: browser shards rebalanced to the
  20-job ceiling (9 UI + 3 files) with a docs-only fast path, and
  GitHub Actions updated (CodeQL init+analyze together,
  setup-node, checkout, upload-artifact), each merged only on
  exact-head green CI.

## [0.5] - 2026-12-22

- One-command bug bundle: `maxrouter bugs bundle` writes one
  allowlist-only diagnostics file and prints, in Persian and English,
  exactly which single file to send. It contains tallies, site status
  and doctor check IDs only — no cookie/token values, account labels,
  message text or local paths.
- Persian owner guidance: `docs/QUICKSTART.md` plus Persian/English
  Windows setup, doctor and CLI error guidance. CLI failures keep
  their precise local next step (browser.json, extension ID, browser
  choice, site ID, account binding); raw browser/site error detail
  stays code-only and no token, cookie or credential is shown.
- Security bounds for the confirmation helper: oversized or malformed
  confirmation input is refused within fixed limits instead of being
  processed unbounded.
- Release tarball trimmed: internal working docs (completion plan,
  seven-site audit, readiness, acceptance matrix, public-UI review,
  OSS harness research, hardening patterns, testing notes, Arena
  public catalogue and the agent policy) no longer ship; the tarball
  carries an explicit allowlist of user docs (install, existing
  browser, cookies, diagnostics and the other user guides). Links
  from shipped docs to the internal docs now point at GitHub.
- Account isolation for discovery errors: one account's model
  discovery failure no longer invalidates another account's fresh
  cached catalogue, is no longer reported as another account's
  `lastDiscoveryError`, and is no longer erased by another account's
  successful discovery. The same account's later failure still
  invalidates its own cache, and the legacy site-level read still
  names the latest recorded failure.
- Cookie paste follow-ups: a long lowercase/hex Infinall
  `refresh_token` value pasted bare imports (short word-shaped tokens
  still refuse), JSON object-map export-metadata keys (`version` and
  friends) refuse precisely instead of importing as cookies, a
  two-column tab-separated copy drops and counts an empty-value row
  instead of voiding the paste, trailing empty tab-separated columns
  are ignored as copy artefacts, a pure-digit long token refuses
  instead of importing as a bare value, and curl `--header=Cookie:`,
  `-H 'Cookie: ...'` and attached `-H'Cookie: ...'` forms import
  (including inside a whole curl command, other headers ignored). Own-site scope and
  fail-closed rules are unchanged; no cookie value is logged or shown.
- Harden uncertain-turn replay protection: retain all 1024 detailed
  fingerprints without FIFO eviction, quarantine overflow evidence, and
  fail closed before further website dispatches when the guard reaches
  capacity. Exact completed caches remain readable; the saturated pool
  requires a host/plugin restart. Add regression tests and a sanitized
  saturation diagnostic.
- Version consistency is test-enforced across the package, extension
  and integration manifests and the latest changelog section, and the
  0.3 changelog section is restored.
- Existing-browser is now the normal/default Connect path for all
  eight sites (owner rule 2026-12-22): Connect opens or focuses the
  site as a tab in the already-open Chrome/Edge, the owner signs in
  manually there (including Continue with Google), and MaxRouter
  detects the signed-in tab in the background, discovers models and
  lists them in the host automatically. There is no MaxRouter
  Confirm tab and no second Chrome window/profile in the default
  path; the background watch is bounded (`captchaWaitMs`, default
  5 minutes) with precise login/challenge timeout errors, and
  nothing is clicked, read from cookies/storage, or dispatched
  while a gate is up. Only explicit `"existingBrowser": false`
  opts into the isolated profile (Confirm tab + cookie paste);
  account-slot entries remain explicit isolated account profiles.
  Duck.ai/Gemma/Arena/DeepSeek discover and chat through the
  extension; G4F/AskAI/T3/Infinall open their tab, allow manual
  sign-in, then fail closed with zero invented models. If the
  extension bridge is not installed/reachable, Connect fails
  precisely with one-time setup guidance instead of launching a
  second browser; doctor now probes the bridge and says plainly
  whether it is reachable and which one-time step is missing.
  Documented setup works from a git clone or the v0.5 release
  tarball. Live model/chat through the
  extension is still fixture-only until owner Windows proof.
- Cookie paste recognised against an explicit per-site cookie map
  (`SITE_COOKIE_MAP`, mirrored in docs/COOKIES.md; owner sequencing
  rule 2026-12-22: map first, then recognise). Primary session
  cookie names are recorded only where established: Infinall
  `refresh_token` (exact) and Arena's `arena-auth-prod*` chunked
  name family (owner DevTools evidence, names only); every other
  site's primary name remains honestly unknown, never invented.
  Paste shapes broken before this release and accepted now, for
  every site: DevTools tab-separated name/value rows, JSON
  name→value object maps, JSON rows without a domain (they belong
  to the selected site host), full curl commands carrying a cookie
  argument, and far-future exporter expiries (clamped to the
  browser cap instead of rejected). A bare value now maps to
  Infinall's reviewed `refresh_token`; for other sites it refuses
  precisely, naming the exact accepted forms (Arena guidance names
  the `arena-auth-prod*` rows to paste together). Multi-row
  exports containing Google-domain rows beside own-site rows import
  the own-site rows and drop/count the Google rows. After a valid
  import, model discovery runs automatically in the background
  with no Confirm-tab click (Duck.ai/Gemma can discover as guest,
  so import success there does not prove a signed-in session;
  fail-closed sites stay observation-only; Arena/DeepSeek login
  walls fail precisely with zero dispatch).
- Cookie defects round (Lane D audit): DevTools rows honour
  Expires/HttpOnly/SameSite and header/empty rows no longer void
  the paste; a cookie name alone never imports as Infinall's
  bare `refresh_token` value and padded bare values refuse as
  missing-name; repeated curl cookie arguments all import and a
  cookie-less/`@file` curl refuses precisely; JSON object-map
  metadata never imports as cookies, domain-less rows in a mixed
  bulk export drop instead of importing as own-site, and a row
  `url` path is honoured exactly; ambiguous dual expiries stay
  ambiguous after clamping and huge Max-Age clamps like
  far-future Expires; the inline paste path records the same
  cookie-import/confirm-failure monitor particles as the helper
  path with dropped rows bucketed by rule family.

## [0.4] - 2026-12-21

- Proof status aligned to the 2026-12-21 live evidence: Gemma guest
  (10 models, chat + follow-up + agent read/write/Done) and Duck.ai
  guest (6 models, one dispatch, exact reply, no 418) are live-proven
  in the Muse environment; Duck.ai on the owner's Windows/browser
  remains unproven and the site may still return 418 there (detected
  precisely, never resent/bypassed). The existing-browser extension
  in real Edge found the same-browser Duck.ai tab
  (`ping`/`open`/`state`); live model/chat through the extension is
  still fixture-only. Arena/DeepSeek drivers are built, manual
  sign-in pending; G4F/T3 candidate drivers fail closed;
  AskAI/Infinall stay gated. Exact Windows extension-install steps
  are in `docs/EXISTING-BROWSER.md`. The prototype
  `integrations/browser-extension` is no longer shipped in the
  package (kept in the repo; the shipped extension is `extension/`).

- Host projection consistency (overnight audit): the DSH adapter
  and the MCP `maxrouter_chat` schema now mirror the shared
  128-tool bridge bound (they still refused at the retired 64, so
  DSH agent turns with 65–128 tools died pre-dispatch); capability
  suffixes from either host family (` · …` and ` (…)`) are
  stripped on every face — provider records, Magpie/OpenCode
  projection, harness/MCP and DSH — and before Arena router
  classification, so `Auto (untested)` / `Auto · tool marker
  proven (L4)` can no longer hide the Auto router label or forge a
  display claim; DSH catalogue listing/resolution/tool gate bind
  rows to the route site and the adapter-resolved account (only
  that account's ui3 rows on an account route, only unscoped rows
  in legacy mode, foreign-site identity rows never list). Clean
  display names stay the exact site label everywhere.

- Magpie gateway tool advertisement is a host limitation: every
  Magpie-facing record (provider records, the shared host
  projection, the Magpie/V1 records object and the OpenCode 2.x
  face) carries explicit `tool_call` plus
  `capabilities.toolcall` / `capabilities.tools` mirroring the one
  validated boolean — false unless validated L4+ proof or a live
  labelled owner opt-in for that exact identity; a row's own
  capabilities claim is never forwarded. Magpie 0.1.6914's
  plugin-host summary nevertheless drops the toolcall field, so
  its gateway shows `tool_call:true` for every chat model whatever
  the plugin sends (proven live 2026-12-21 with a stub plugin:
  13 variants, every spelling false including a complete OpenCode
  Model object, all gateway-true; reasoning was honoured as the
  control). That gateway flag is not a MaxRouter claim and no
  plugin-side field fixes it; the explicit booleans stay for hosts
  that read them and for a fixed Magpie.

- Live Edge/Magpie evidence (2026-12-21): Gemma AI listed 10
  selectable models and chat, follow-up, agent work and the final
  answer were proven live in that run. Duck.ai listed 6 models; an
  earlier Edge/Magpie turn ended uncertain with no reply, but a later
  bounded guest run in the Muse environment proved one dispatch with
  an exact reply and no 418/resend. Duck.ai on the owner's
  Windows/browser remains **unproven**. This is not a 100%-complete claim and
  promotes no model to L4/`tool_call: true` by itself — that still
  needs a validated exact-identity claim record. The Duck turn also
  exposed an error-labelling bug, now fixed: an identical host retry
  of an uncertain submitted turn whose tab had closed surfaced
  `BROWSER_CONVERSATION_CONFLICT`; it now stays
  `BROWSER_TURN_UNCERTAIN` and nothing is redispatched. Gateway
  stale-list diagnosis: the plugin side is pull-only
  (`provider.models` plus the Refresh models action; there is no
  push/invalidation signal in the host plugin API), and enumeration
  serves the authorize-time live discovery from the shared
  per-site in-process catalogue within its 10-minute TTL — proven
  also on a fresh plugin instance. If the Magpie gateway shows
  0/stale models after connect, the host has not re-pulled since
  connect; run **Refresh models from connected session** once (or
  reload the provider/restart the host) before judging the list.

- Live Edge evidence, Arena/DeepSeek (2026-12-21): the Edge
  sandbox stayed intact; Arena connect met a Cloudflare 403 with
  zero dispatch, and connect now pauses with the isolated window
  in front for the owner to clear the human check themselves —
  structural detection of the real site/sign-in UI then resumes
  the exact connect step (manual sign-in/discovery) with no
  plugin click, reload, retry, resend or CAPTCHA bypass; still-
  challenge/drift/timeout keeps the precise 403 stop and preserved
  profile. DeepSeek Chat showed its exact login wall with zero modes
  signed-out. Neither is live chat proof. Browser launch failures
  now name the exact cause when classifiable (too-long
  TMPDIR/profile socket path, no graphical display, profile locked
  by an orphaned browser, sandbox start failure) without leaking
  raw local paths from the launch error.

- Eight-site acceptance matrix over the eight registered
  providers (DeepSeek Chat eighth: login-gated structural
  toggle-mode driver, four DeepThink/Search modes signed-in, zero
  signed-out; never eight live-verified integrations). A bounded seeded
  fixture/simulator matrix now runs in the default tests over
  every host-visible model/mode row — including Arena Text/Code,
  explicit Max Router/Auto/Web Search, @SideBySide, gated
  Agent/Image/Video and the four DeepSeek DeepThink/Search toggle
  combinations — with randomized order/timing and fault injection
  (slow, burst, partial, quota, challenge, drift, duplicate,
  ambiguous, restart, account-switch, one-window, tool-errors,
  fake-completion). The per-model pass/fail-closed/blocked report
  is `docs/ACCEPTANCE-MATRIX.md` with `liveProof: false`; simulator
  evidence promotes no site, model or L-tier. Version is two-number
  0.4 everywhere user-visible (0.3 was the previous release). Live Magpie retest
  (2026-12-21) resolved the Gemma count: 10 selectable models
  (helper = refresh = gateway; Duck.ai 6, 16 total); gateway
  `tool_call:true` on untested models is Magpie host defaulting —
  the plugin explicitly reports false/untested. Arena connect in
  that test environment hit a Cloudflare navigation failure and
  stayed fail-closed with zero dispatch.

- Host enumeration/tool-claim honesty: model enumeration right
  after connect serves that profile's authorize-time live
  discovery within its 10-minute in-memory TTL instead of
  depending on a second discovery (which could render a proven
  catalogue as a gateway list of zero); explicit Refresh models
  and the L0 model-test probe always rediscover, and a later
  discovery error, expired/ambiguous cache or missing chat map
  never serves the cached list. Every host projection now carries
  explicit `tool_call: false` for untested models (harness/MCP
  rows and capabilities included; true only on validated L4+
  proof or a labelled live owner opt-in), and DSH treats an
  explicit `tool_call: false` as outranking contradictory
  flag/opt-in claims. The OpenCode acceptance script now expects
  exactly the two mapped sites to list/run and the five
  mapping-required sites to list zero models and dispatch zero
  turns, instead of demanding fake models from all seven.

- Accounts 2–5 activation: both authorize methods on an
  account-bound host entry now connect the named account on its
  registered isolated profile (Connect website with manual
  sign-in/Google where offered, and Paste own-site cookies; no
  fresh unregistered profile, no copying between accounts, a
  cancelled/failed connect never deletes the registered profile,
  and the minted credential names the account so another
  account's credential never serves the entry; the legacy
  Account 1 credential form still serves its own bound entry).
  Account management ships in the CLI (`maxrouter accounts
  list|add|rename|enable|disable|set-active|remove`,
  `maxrouter connect <site> --account <slot> [--google|--cookies]`;
  legacy-only installs migrate Account 1 in place on add, the
  sixth account is refused, removal needs explicit confirmation
  plus a keep/delete profile choice, and CLI output shows no
  email, cookie, profile path or UUID) and in MCP
  (`maxrouter_accounts` / `multiverse_accounts`:
  list/add/rename/enable/disable/set-active/remove/connect, strict
  per-action schema; connect returns the exact CLI/host next step
  instead of launching an interactive sign-in or accepting a
  cookie through MCP). Newly added accounts appear in the running
  MCP harness immediately and in OpenCode 2.x / DeepSeek Harness
  on host restart/provider reload. Magpie/OpenCode 1.x registers
  per-account entries through 28 predeclared slot exports (seven
  sites x slots 2–5; absent/disabled slots return empty hooks and
  register no fake provider or sign-in, present slots bind the
  account profile/ui3 identities/bound authorize). Five sites
  still fail
  closed without a reviewed map, on every account.

- DeepSeek Chat added as the eighth site (owner decision
  2026-12-21): registered in Magpie/OpenCode, OpenCode 2.x,
  DeepSeek Harness (`maxrouter-deepseek`, no legacy alias) and MCP
  with connect-website + own-site-cookie methods, accounts 1–5 and
  one-window isolation. Public inspection found a login wall
  (`/sign_in`, Log in with Google / Login with Apple, no guest
  chat); Observe detects it structurally and the bug monitor
  records the `deepseek-login` gate. Signed-in cloud evidence
  (2026-12-21, website reply + follow-up proven) shows no model
  selector: the structural driver lists four DeepThink/Search
  toggle-combination modes only on the signed-in plugin-profile
  surface and fails closed signed-out/ambiguous; plugin live proof
  is pending owner manual sign-in. Terms/quota/China
  data-storage risk is documented in docs/DEEPSEEK-CHAT.md; free
  chat is never described as unlimited.

- Arena production wiring (round 3): `ArenaSectionSwitcher` and the
  lifecycle evaluator are wired into the runtime/provider dispatch
  path fail-closed. Production installs the switcher with an absent
  driver and no lifecycle reader, so switch/guard/lifecycle refuse
  exact `BROWSER_MAPPING_REQUIRED` with no guessed selectors and no
  dispatch; a landed switch is guard-re-verified and only an
  observed empty/not-dispatched lifecycle may proceed, with Terms
  as `ARENA_TERMS_HUMAN_CHOICE_REQUIRED` (human choice only).
  Fixture-driver tests prove switch/guard/Terms/lifecycle
  integration offline; Arena chat remains unmapped/fail-closed.

- Arena round-3 full audit: a `kind: "named"` claim no longer
  overrides a router label in the same catalogue record — Arena
  tool-claim eligibility (and its DeepSeek Harness mirror, which
  also judged exact `Auto` / `-max` display names only via the UI
  value) now fails closed for `Max Router` / `Auto` / `-max`
  labels however the kind field reads, matching
  `createModelIdentity`. The locator-proposal gate judges CSS
  escapes decoded, so an escaped opaque attribute, positional
  pseudo-class or credential-shaped name cannot slip a rejected
  selector shape past it. Arena chat remains fail-closed without
  a reviewed signed-in map.

- Arena security round 2: restored section-switch snapshots are
  untrusted (unkeyed integrity), so resume requires explicit owner
  re-authorization in the live call before it may click, announce
  or become dispatch-eligible, and snapshot-carried explicit-choice
  claims authorize nothing after restore. Arena identity scope,
  switch checkpoint (snapshot v3) and routing conversation/
  checkpoint scope now bind an opaque hashed account/profile
  fingerprint; unknown or changed account identity fails closed
  and raw account identifiers are never accepted or stored. Arena
  chat remains fail-closed without a reviewed signed-in map.

- Arena multi-account hardening: fixture proof for five Arena
  accounts in one window (isolated profiles, no session copying,
  switch blocked by live work/challenge/queue/sign-in, challenge
  checkpoints resumable only on their own account and never
  capacity-evicted, per-account Chat/Text vs Chat/Code identities,
  idle eviction skipping a live-challenge Arena window and never
  closing an unmanaged sign-in popup). Managed tab opens now hold
  a synchronous reservation across the asynchronous open, so
  concurrent conversation/catalogue opens cannot overshoot the
  hard tab cap. Arena chat remains fail-closed without a reviewed
  signed-in map.

- Arena picker completeness: the reviewed `pickerSearchFact`
  (`present-empty-is-complete`) now actually plumbs through
  config/selector-map merging into discovery (it was previously
  rejected by the selector allowlist, so no production map could
  carry it); it binds to one exact custom picker and is dropped
  when the picker identity changes. Filter chips inside a picker
  (Arena Text/Code/Image/Search) scope discovery like a prefilled
  search: only a single provably active All/scope-modality chip
  lists, everything else fails `BROWSER_CATALOGUE_INCOMPLETE` with
  no partial list. Exact spaced `Max Router` is canonical;
  `Max Router` beside `MaxRouter`, duplicate Arena visible names,
  bidi-spoofed labels and invisible (opacity/visibility/display/
  pointer-events/zero-rect) rows fail closed or are excluded. The
  Arena inspector records picker search presence/prefilled state,
  filter labels/active chip and identity attribute names with row
  counts only (never search text or attribute values); a filtered
  capture stays partial. Arena remains unmapped/fail-closed.

- Duck.ai stall diagnosis: the live guest turn (GPT-6 Luna, Fast
  mode) dispatched in under a second, then held heading=1 ans=0
  actions=0 with Stop generating present for the full bound, and the
  persisted chat afterwards held only the user turn — a genuine
  generation/site stall, not an extraction miss. Turn events now
  record a closed-enum `detail.diagnosis` (`site-http-refusal`,
  `stream-no-token`, `chat-request-failed`, `no-chat-request`,
  `heading-only`, `answer-partial`), last chat-POST HTTP status,
  Fast/Reasoning mode, and chat request/response/refusal plus
  heading/actions/partial-length counts (statuses/counts only, never
  URL/query/headers/body or prompt/answer content). Repeated
  chat-POST refusals (403/418/429/5xx) with no later success fail
  precise and early; a single refusal still allows the site's own
  token-refresh retry to complete. Uncertain turns are still never
  resent.

- Bug monitor: bounded `maxrouter-bugs.jsonl` + summary JSON under
  the diagnostics directory record connect/discovery/chat/tool-loop/
  Arena-section stage, timing, model identity, error class/code,
  structural fingerprint and retry/resend safety (allowlist-only; no
  prompt/reply content, credentials, cookies, tokens, IDs, URLs or
  error messages). `doctor` surfaces the file path and totals;
  `maxrouter bugs` / `maxrouter bugs export` print/write the summary
  for support. Atomic locked replacement, rotation, planted-line
  dropping and symlink refusal included.
- Duck.ai busy detection + bug monitor: a Stop control parked at
  `opacity:0` (self or ancestor) no longer counts as active
  generation, and the structural snapshot's busy count uses the same
  active-generation semantics (the live stall read `busy=1` with no
  Stop among the composer-nearest buttons). Every website turn now
  records structured JSON step events (site, step, model identity
  hash, timing, error class, page-state fingerprint/counts, outcome;
  never prompt/answer content or credentials) to
  the canonical `diagnostics/maxrouter-bugs.jsonl`, so a busy/uncertain turn is
  recorded precisely for the next fix.
- Arena bug monitor (OMNIX-style): connect, Google-path, cookie-paste,
  inspector, model-discovery, routing and section-switch stages now
  record structured events in
  `~/.local/share/maxrouter/browser/diagnostics/maxrouter-bugs.jsonl`
  (the one canonical JSONL monitor, schema 1,
  capped/deduped/atomic, planted/corrupt lines dropped) with site/step/section/model-label/timing/
  error-class/HTTP-status/page-fingerprint/outcome and window/profile
  state — no credentials, cookies, personal data or prompt/page
  content. A Cloudflare HTTP 403 on Connect website now states
  precisely that Continue with Google was not reached, preserves the
  isolated window/profile open for a manual website check (never
  bypassed, reloaded or retried), and the helper's Observe button
  reports generic controls or the access stop with
  `BROWSER_MAPPING_REQUIRED` without connecting or sending. The Arena
  inspector stops guidance after 403/429/challenge, preserves its
  window until quit, requires an owner-declared signed-in state for
  owner-mapping readiness, and records every stop in the bug monitor.
  Section switching additionally refuses router labels without an
  explicit exact-label owner choice and null/guest/malformed picker
  identities, and no longer echoes untrusted routing/switcher values.
  Arena remains unmapped and fail-closed; `liveChatVerified` stays
  false pending owner signed-in mapping on his machine.

- Sign-in registration fix (live-reproduced in Magpie 0.1.6914): the
  dual-face package entry carried a default `{ id, ... }` export, which
  Magpie/OpenCode 1.x loaders treat as the single plugin, ignoring the
  seven named site providers — every site failed with "no plugin signs
  in to <site>". `exports["./server"]` now points at the OpenCode 2.x
  entry (`opencode2.mjs`, default `{ id, setup }`, no stub `server`),
  and the root/`main` entry exports exactly the seven V1 provider
  functions with no default. Live-verified in Magpie: all seven sites
  listed with both connect methods; Arena connect opens the isolated
  browser (Cloudflare check in the test environment, manual Google
  sign-in on the owner's machine); Gemma AI and Duck.ai guest connect
  discovered 23 and 6 models in Magpie, Gemma chat answered exactly and a read/write
  tool loop really edited the file through the Magpie gateway; its
  final confirmation then met the guest-quota sign-in banner (below).

- Gemma guest-quota gate + bug monitor: the live final-confirmation
  turn met the "Guest quota exceeded. Please sign in to continue."
  banner (ans=3, busy=0) and previously burned the full 120 s bound
  into `BROWSER_TURN_UNCERTAIN`. The banner is now detected
  structurally in the composer neighbourhood: before dispatch it is
  a precise resumable `BROWSER_LOGIN_REQUIRED` with nothing sent
  (the pending internal repair resumes after manual sign-in), after
  dispatch a fast site-refused `BROWSER_SITE_ERROR` that reconciles
  from evidence and is never resent. Diagnostics entries also carry
  a structured bug-monitor record (`maxrouter-bug-v1`: site, step,
  model, timing, error class, page fingerprint, tool-loop
  stage/outcome; counts/enums only, no prompt, credential, cookie or
  personal content).
- Security/config-trust hardening: relative environment directories
  are refused (`INVALID_BROWSER_ENV_PATH`, value never echoed) so a
  host working directory cannot supply config or profiles;
  prototype site keys in browser.json are refused on every read
  path; connections.json gets the same symlink/owner/world-writable
  refusal as browser.json and registry writes refuse untrusted
  directories and planted lock files; the diagnostics log
  deep-sanitizes entries, refuses symlinked log/directories, and
  drops planted or oversized prior lines; untrusted option keys and
  Arena routing hint values are no longer echoed into errors; and
  catastrophic host tool-schema patterns escalate instead of
  backtracking against model-supplied arguments.
- Model discovery/listing hardening: a selectable value shadowed by a
  locked/disabled/upgrade twin is ambiguous; native-select ARIA
  disabled/hidden drift, multiple-selects and two-selected states fail
  closed; picker options split across a menu container and outside it
  (or an unreadable container proof) are refused; exact duplicate
  locked picker rows no longer block the selectable catalogue; labels
  over 512 chars keep router classification and host listing; a legacy
  model id cached under two scopes is ambiguous instead of
  first-scope-wins; invisible-format duplicate labels and bidi-override
  label spoofing are refused; conflicting duplicate listing rows drop
  the identity instead of last-wins.
- Arena section/switching hardening (lane 4): every dispatch-allowed
  Arena turn, plain stay included, now requires visible-UI section
  verification between turns; wrong-section proof needs exactly one
  agreeing active control; HTTP 401/403/other errors are coded stops;
  placeholder trigger labels (a bare `Model` button) and duplicate
  picker/catalogue labels in any visual spelling fail closed;
  explicit section/owner choices must agree across dual namespaces
  and spellings; concurrent switch operations and restored
  snapshots cannot dispatch on stale proof. Arena remains unmapped
  and fail-closed with no live dispatch.

- One-browser/multi-account hardening: profile validation before
  any planner action (an invalid/nonexistent profile closes and
  evicts nothing), closing-window races closed (new work waits and
  reacquires through the planner instead of using a dying
  context), profile work leases wired from harness/MCP account
  resolution into the runtime gate, legacy two-window-per-site
  state reconciled on acquisition, stale challenge/anchor/
  catalogue state cleared on context close/crash, hard tab
  ceilings enforced precisely (`ONE_BROWSER_TAB_BUDGET`), and the
  planner queue, work leases and runtime teardown bounded.
  Real-Chromium fixture tests cover persistent-profile isolation
  across an account switch and SIGKILL crash recovery. Still
  integration work: account-card tab, default tab-budget/
  parallel-tab planning, completed-conversation confirmation,
  unsent-draft tracking, budget config, doctor/MCP one-browser
  status, and a cross-process window cap.
- Arena section/switching hardening (lane 4): every dispatch-allowed
  Arena turn, plain stay included, now requires visible-UI section
  verification between turns; wrong-section proof needs exactly one
  agreeing active control; HTTP 401/403/other errors are coded stops;
  placeholder trigger labels (a bare `Model` button) and duplicate
  picker/catalogue labels in any visual spelling fail closed;
  explicit section/owner choices must agree across dual namespaces
  and spellings; concurrent switch operations and restored
  snapshots cannot dispatch on stale proof. Arena remains unmapped
  and fail-closed with no live dispatch.
- Security/config-trust hardening: relative environment directories
  are refused (`INVALID_BROWSER_ENV_PATH`, value never echoed) so a
  host working directory cannot supply config or profiles;
  prototype site keys in browser.json are refused on every read
  path; connections.json gets the same symlink/owner/world-writable
  refusal as browser.json and registry writes refuse untrusted
  directories and planted lock files; the diagnostics log
  deep-sanitizes entries, refuses symlinked log/directories, and
  drops planted or oversized prior lines; untrusted option keys and
  Arena routing hint values are no longer echoed into errors; and
  catastrophic host tool-schema patterns escalate instead of
  backtracking against model-supplied arguments.
- Tool-bridge hardening: confusable/truncated/swapped marker drift
  and more English and Persian/Dari prose-completion claims repair
  instead of passing as final answers; repair-template placeholders
  are never dispatched; chunk framing is charged against the prompt
  bound and chunk call ids cannot forge framing; missing-parts
  naming only unsent parts is an ack repair; schema delivery is
  claimed only on a final dispatch, not a non-final chunk part.
- Hosts hardening: capability projection is an allowlist and
  conflicting duplicate identities fail closed on the OpenCode and
  DeepSeek Harness faces; MCP enforces its advertised schema (exact
  tool names, no extra keys) and allowlists chat results and error
  codes; DSH routes reject prototype keys; tool opt-ins may name an
  exact ui3 identity without carrying across accounts; a disposed
  OpenCode2 hook fails closed and scope headers never leak to
  foreign providers.
- Stall hardening: dispatched stalls are reconciliation-gated,
  preflight is bounded, and Enter recovery is proven before use;
  an uncertain dispatch is never blindly resent.
- Proven-pattern hardening: structural layout fingerprint (shape
  hash only, validated before it reaches the diagnostics log) with
  bounded snapshot diff, a failure taxonomy, and
  docs/HARDENING-PATTERNS.md mapping proven patterns to this code.
- One-browser runtime wiring: planner-gated context acquisition —
  one open profile per site (idle account switch closes the
  previous window; live work refuses with
  `ONE_BROWSER_SWITCH_BLOCKED`), at most three site windows open
  at once by default with least-recently-used idle eviction or a
  precise `ONE_BROWSER_WINDOW_BUDGET` refusal, and idle cleanup
  closing the idle site context. Profiles/sign-ins stay on disk
  and reopen on next use. Account-card tab, in-window tab caps,
  completed-conversation confirmation and doctor/status wiring
  remain integration work; five sites still fail closed.

## [0.3] - 2026-12-21

Released as tag `v0.3` with `maxrouter-0.3.tgz` and the SBOM. The
detailed change notes first written for this release were carried
forward and extended in the [0.4] section above when that version
superseded it a day later; this entry restores the shipped 0.3
record so the release history has no gap. In summary, 0.3 brought:

- The eighth site, DeepSeek Chat, as a login-gated structural
  toggle-mode driver, alongside candidate drivers for the other
  gated sites, all failing closed until a reviewed signed-in map
  exists; Arena signed-in structural evidence recorded with the
  driver kept fail-closed, and Arena human-clearance resume so the
  owner can clear a challenge manually and the exact connect step
  continues.
- Accounts 2–5 activation and multi-account/one-browser runtime
  wiring, the seeded eight-site acceptance matrix in the default
  tests, and the canonical `maxrouter-bugs.jsonl` bug monitor with
  Duck.ai/Gemma/Arena diagnosis.
- Connect fixes and deep hardening across the runtime, Duck.ai 418
  fail-fast with precise detection (never resent or bypassed),
  network/doctor diagnosis, and the recorded live Magpie proof for
  Gemma; Duck.ai on the owner's Windows/browser remained unproven.
- CI hardening for the release gate: browser suite sharded across
  runners, timing-sensitive fixtures given headroom, deadline
  hierarchy, retained 403 stop, and crash profile recovery.

## [0.2] - 2026-12-20

Display version is two numbers (0.2, 0.3, …, 1.0) by owner decision;
`package.json` keeps the internal three-part semver form only
because npm tooling requires three parts. Tag and release title are `v0.2`.

- Arena section routing/switching decision layers: Text/Code/
  Side-by-Side/Search taxonomy with explicit-only Auto/MaxRouter
  router labels (never silent substitution, never a named backend),
  per-section scoped identity, and fail-closed dispatch while every
  Arena section remains unmapped. The routing gate is wired into the
  runtime; the section switcher is fixture-proven and still needs a
  reviewed signed-in Arena map before any live dispatch.
- Multi-account foundation (up to 5 accounts per site): isolated
  profile per account, account registry/routing/catalogue identity,
  no silent account failover, and doctor/status account projection.
  Host-surface account selection wiring is still integration work;
  hosts without it keep using the migrated Account 1.
- One-browser/one-window-per-site decision layer and window manager:
  one window per site slot, models inside the site window (never a
  window per model/agent), bounded tabs/windows and serialised
  account switching. Runtime context/tab-management wiring is still
  integration work.
- Line-by-line hardening across the runtime, UI discovery, provider,
  harness/MCP, checkpoint/compaction/stall and tool-call paths, with
  the former GAP repros promoted to passing regressions (no
  `test.failing` cases remain). A settled zero-selectable native
  catalogue (for example G4F's gated `Models 0` shape) is
  `BROWSER_CATALOGUE_EMPTY`; `BROWSER_CATALOGUE_INCOMPLETE` is
  reserved for a catalogue that never settles or cannot be proven
  complete.
- Validation (2026-12-20): build and typecheck pass; `npm test`
  1348 passed, 3 skipped, 0 failed (1351 tests, 92044 expects,
  92 files); `npm pack --dry-run` 91 files; doctor `ok: false`,
  2/7 ready. Five sites still fail closed and all
  `liveChatVerified` flags remain false.


- Rename the project from Multiverse Auth to **MaxRouter**: package name
  `maxrouter`, install string `github:ali-shortcuts/maxrouter`, Magpie
  display name "MaxRouter · Browser only", `maxrouter` /
  `maxrouter-doctor` / `maxrouter-mcp` binaries, `maxrouter-<site>`
  DeepSeek Harness routes, `maxrouter_*` MCP tools and the
  `[[MAXROUTER_TOOL_CALL]]` marker. Compatibility is preserved:
  `~/.config/opencode-multiverse-auth` is dual-read under
  `~/.config/maxrouter` (writes go to the new directory, connection
  references carried over), an existing legacy browser-profile root is
  used in place, `MULTIVERSE_CONFIG_DIR` / `MULTIVERSE_BROWSER_DIR` are
  still read, and the `multiverse-<site>` routes, `multiverse_*` MCP
  tools, old binary names/paths and the exact legacy tool-call envelope
  remain accepted aliases. Chunk prompts instruct
  `[[MAXROUTER_TOOL_RESULT_ACK]]` / `[[MAXROUTER_TOOL_RESULT_MISSING]]`
  with the exact legacy `[[MULTIVERSE_TOOL_RESULT_*]]` forms dual-accepted
  for in-flight deliveries. Conversation/agent headers now emit only
  `x-maxrouter-conversation-id` / `x-maxrouter-agent-scope`; the legacy
  `x-multiverse-*` spellings remain accepted on read, never emitted, and
  both spellings present must agree exactly (neither takes precedence;
  a disagreeing/invalid/empty alias fails). Legacy-only internal names
  with no alias (dummy `.invalid` base, inspector format tags) are
  documented in README's rename section. Brand-neutral `BROWSER_*` error codes are
  unchanged; the DSH wrapper prefix is now `MAXROUTER_<code>`. Rename
  status: an npm registry lookup for `maxrouter` returned HTTP 404 on
  2026-12-19 (name unclaimed at check time, not reserved) and the package
  is **not published**; the GitHub repository rename to
  `ali-shortcuts/maxrouter` is pending, so that install string does not
  resolve yet.
- Tool-calling robustness in the shared runtime: malformed site tool
  requests are classified with at most two bounded repair rounds and
  precise failure codes; tool arguments bounded at 128 KB, schemas at
  96 KB, results nonce-framed as untrusted data. Sequential calls only;
  still a guarded text-marker bridge, not native website function
  calling. Exercised through the OpenCode, DeepSeek Harness and MCP
  paths.
- Stall resilience wired into the runtime: read-only preflight checks
  before dispatch, durable hash-only checkpoints for keyed/agent turns,
  pause/resume across a human-solved challenge or manual re-login, and
  explicit-only provider switching. No automatic retry, failover or
  silent model substitution; CAPTCHAs are never solved or bypassed.
- Opt-in turn-pair selector mode (`turnMode: "turn-pair"`) with strict
  user/assistant alternation proof, fixture-proven only. No production
  site map enables it; G4F, AskAI, T3, Infinall and Arena still fail
  closed and all `liveChatVerified` flags remain false.
- `doctor` emits a per-site `mappingReport` from the declared
  `SITE_SURFACES` inventory, naming missing surfaces instead of implying
  them.
- DeepSeek Harness examples corrected to profile patch overlays for the
  active profile's `cordis.patch.yml` (insert/override-by-id rows, no
  duplicate mounts of canonical `dsh-base` rows); MCP reconnect stays
  disabled. Installed-DSH acceptance remains open.
- OpenCode 2.6.4 real-host fixture proof: a real install (temporary
  home) ran the full read/edit/write tool loop against a scripted
  site-model double, including sequential calls, error results,
  malformed/parallel refusals, a 60 KB write, Persian/Unicode content,
  two-agent scope separation and stall continuation across a host
  restart. Host-contract evidence only, not live-website acceptance.
- Wire scoped model identity v2 into discovery (`ui2-…` binding
  site/mode/modality/provider/UI value, router labels flagged, legacy
  `ui-…` migration only via a unique live match, otherwise fail-closed),
  the L0–L5 tiered model-test protocol into harness/MCP
  `maxrouter_model_test` (dispatch-free to L1 by default, L5 blocked
  without a host coding-loop probe; advertised `tool_call` only at
  validated unexpired L4+, forged/expired flags read untested),
  long-session compaction rollover (explicit host summary only, never
  invented; validation before any stale retire/eviction, original-history
  aliasing after rollover), oversized tool-result chunk-ack delivery
  (exact-ack parts, missing-parts resend bounded, uncertain ack never
  resent or served as the final answer; spill only from an explicit
  verified descriptor, no silent truncation), and agent
  loop/prose/marker-drift/schema guards, now **fail-closed**: guard
  exceptions, malformed decisions and unprovable schema keywords refuse
  with precise codes instead of passing the call to the host. Stall/
  checkpoint/preflight remain wired as above. Fixture evidence only;
  no site promoted, all `liveChatVerified` flags remain false.
- Refuse untrusted local config at read time: current and legacy
  `browser.json` that is symlinked, foreign-owned or world-writable is
  refused (`BROWSER_CONFIG_UNTRUSTED`, nothing honored); group-writable
  warns via `doctor`; foreign/world-writable `executablePath` targets
  are refused. Windows ACLs are not verified.
- Retire `BROWSER_SEND_NOT_DISPATCHED`: it is no longer emitted (the
  0.1 (patch 8) entry below is historical). Absence of dispatch evidence after
  a delivered Send click — or after the bounded Enter recovery allowed
  only when the click provably never delivered — now fails
  `BROWSER_TURN_UNCERTAIN` for reconciliation from evidence, never a
  "nothing was dispatched, send again" verdict; the dead provider
  guidance message for the retired code is removed.
- Add acceptance scripts: `scripts/opencode-acceptance.mjs`
  (`npm run acceptance:opencode`; installed-OpenCode host contract
  against a scripted double, no live website) and
  `scripts/dsh-acceptance.mjs` (offline overlay/route-gate checks;
  SKIPs are never installed-DSH acceptance).
- Durable checkpoints gain a bounded hash-only `internalPhase` marker
  (kind, repair/send/part counts, nullable prompt hash; older checkpoints
  without it remain readable), so a chunk-ack/marker/guard repair answer
  that landed before a host restart fails closed instead of being served
  as the host final or resent.
- Reaudit R6/R7 host wiring remains open, named precisely: the chunk-ack
  and compaction-safety runtime mechanisms are fixture-proven and
  chunk-ack runs automatically on every tool-continuation path reaching
  the runtime, but a spill descriptor (`spill`/`spill_summary`/
  `spill_read_tool`) or compaction fields (`compaction_summary` +
  `compaction_explicit`) reach the runtime only if injected into the
  provider primary request body (standard Magpie/OpenCode generates
  none; OpenCode auxiliary compaction fails closed) or, for message-level
  `spill` only, a direct harness tool message. The harness top-level
  allowlist, MCP `maxrouter_chat` schema and DSH adapter expose no such
  fields; DSH spill-locator text and summary-in-history pass as ordinary
  message text, not a verified descriptor or rollover.

- Owner tool opt-in (`toolOptIns`): the owner may explicitly enable tools
  for one exact `ui2-…` model identity with the exact acknowledgement
  `"enable tools (untested)"` and a bounded `issuedAt`/`expiresAt` window
  (default TTL 7 days). The model stays labelled
  `· tools untested (owner enabled)` with its tested L0–L5 tier unchanged;
  malformed, duplicate, revoked, not-yet-issued or expired entries fail
  closed. This never fabricates an L4 claim; the guided
  `maxrouter_model_test` L4 probe remains the path to proven tool use.

## [0.1] - 2026-12-19 (patch 16)

- Add an experimental OpenCode 2.x provider tool bridge: site models can request one host-provided OpenAI-compatible function at a time using a strict text marker, and the adapter returns a standard assistant `tool_calls` response. OpenCode remains the only executor of local file/search/edit/shell tools and applies its own validation and permissions. Tool results are correlated to the pending call and framed as untrusted data. This is not native website function calling, does not support parallel calls, and is not yet verified in an installed OpenCode coding session.
- Preserve legacy hash-only `ConversationPool.find` continuation compatibility while still requiring exact message history and pending-call correlation for tool-result continuations. Add response-shape, marker, conversation and history regressions.
- Add an experimental native DeepSeek Harness `LlmAdapter` and seven allowlisted provider routes. Only Duck.ai and Gemma currently expose models through reviewed offline maps; the other five remain fail-closed. The adapter projects DSH text/tool history through the bounded single-call marker bridge, returns native DSH text/tool-call chunks, and disables automatic retries so uncertain browser turns are never replayed. Add the complete DSH coding-agent composition example and contract tests. The separate official DSH MCP-client companion remains supported. Neither integration claims native website function calling or installed-DSH acceptance.

## [0.1] - 2026-12-09 (patch 15)

- Fix round-2 model tests after a partial round 1 (owner v0.1 (patch 8): round 1 requests reached the models, round 2 no request reached / no answers). One model generating past the observation bound left its turn uncertain under the identical probe transcript shared by every model, so the transcript-wide uncertain mark refused all six models in round 2 with zero dispatch. Uncertain state for keyless fresh-start probes is now scoped to the model that actually dispatched (a different model's explicit test is not a replay; keyed/agent/continuation turns keep the transcript-wide guard), uncertain entries/tabs are quarantined from capacity eviction, idle sweep, retirement and warm-tab reuse so reconciliation evidence survives, and reconciliation waits bounded for background observation to settle instead of refusing instantly.

- Fix CAPTCHA mid-burst model tests (owner v0.1 (patch 6): parallel tabs dispatch and models answer, but a CAPTCHA appears, the owner solves it manually, answers are not returned/recorded, and round 2 fails 6/6 `409 BROWSER_TURN_UNCERTAIN` with the probe tab closed). Probe submit instants are now staggered (2 s apart, max 4 parallel tabs) so the burst is less bot-like, and a challenge seen on any probe tab pauses new dispatches site-wide until the human clears it. CAPTCHA handling stays detect-pause-human-resume, never solved or bypassed: a probe pauses pre-submit for a bounded human window (default 5 min, `captchaWaitMs`) and dispatches once only after the challenge clears; post-submit completion observation extends by the same window plus a generation grace, independent of the host abort, so a manually solved challenge still records the landed answer. Uncertain fresh-start probes reconcile against the originating tab's evidence on the next identical probe (landed answer recorded and served to the same model; exact undispatched draft clears the mark; no evidence keeps the refusal, nothing is replayed; keyed/continuation semantics unchanged). Probe tabs stay warm in the isolated window and are reused across rounds instead of closing/reopening; the catalogue stays cached after one discovery. A waiting challenge surfaces precisely as `BROWSER_CAPTCHA_REQUIRED` with a `challenge-waiting` detail even when the host request timed out during the pause.

- Fix filled-but-never-sent model-test probes (owner v0.1 (patch 5) screenshot: wide window, sidebar expanded, composer filled with the probe, model selected, Send visible, message never dispatched; models selected one by one without sending, page refreshing between probes). Root cause: keyless fresh-start probes serialized on the one connected tab, so with slow live generation the host's parallel probes (4 concurrent, per-probe timeout) aborted in queue or after fill, before dispatch. Keyless fresh-start probes now run on bounded parallel tabs (max 4) in the same isolated browser context/window — a new tab in the plugin's own browser, never the user's everyday Chrome or profile — while keyed/agent/continuation turns stay serial on their conversation tab so memory continuity is exact (same conversation reuses its tab and sends only the new turn). A closed connected tab remains a retained stop and is never replaced by a probe tab. Duplicated New Chat/model-trigger controls resolve to the one usable button instead of forcing a home reload per probe. A host per-probe timeout landing after fill still dispatches a fresh-start probe once and observes/records completion (user cancels still stop pre-submit; continuations never opt in). Host abort/timeout failures now report `BROWSER_CANCELLED` with their stage instead of a misleading layout/UI-timeout code.

- Recover after connected-tab closure by promoting only an already-open same-origin warm page that is idle, certain and free of a recorded navigation failure. Wait up to five seconds for short cleanup; recovery itself opens no replacement tab or context. Otherwise preserve `BROWSER_SESSION_TAB_CLOSED`; never replay an uncertain turn.
- Text-only host compatibility: ignore optional MCP/function schemas when tool choice is absent, automatic or none. Required native calls and tool-role history still fail before dispatch. Synthetic bridge tests do not claim to capture an installed OpenCode Agent payload.
- Gemma model discovery maps role-based options and excludes a paid choice only when an explicit nested/sibling Upgrade badge is present; names containing “Upgrade” are not filtered by substring, and direct selection is rechecked.
- Add a regression for Magpie's `max_tokens: 16` probe shape; unsupported sampling limits are ignored because the website UI controls generation.
- Add an OpenCode local stdio MCP example and setup guide for pairing a native tool-capable primary model with this text-only browser bridge; local file and shell actions stay owned by OpenCode.
- Exercise own-site cookie parsing for every registered site origin using synthetic values only. This verifies domain scoping, not live login; five chat maps remain incomplete and all `liveChatVerified` values remain false.
- Validation is local/synthetic only. No live prompts or site acceptance were performed; all `liveChatVerified` values remain false.

## [0.1] - 2026-12-09 (patch 14)

- Fix Gemma Test Models probes that reached a visible composer before the site's chat handlers finished hydrating, leaving the test unsent. A Playwright trial click's 10-second timeout is an actionability bound, not a 10-second settle; it returns immediately when the control can be focused. Fresh Gemma probe tabs now wait 10 seconds after the fixed-origin navigation before model selection and Send. This is restricted to Gemma keyless probe tabs: Duck.ai and connected-tab continuation behavior is unchanged. A synthetic Chromium regression proves no early dispatch and exactly one dispatch after the settle; it adds no live-site acceptance evidence.

## [0.1] - 2026-12-16 (patch 13)

- Luna zero-dispatch and rounds 5-6 silent zero: owner proof on 0.1 (patch 12) — five models green, GPT-6 Luna red with no request and no error; rounds 5-6 requests stop arriving. Reproduced: a slow default model times out at the host bound, leaves an in-flight/uncertain mark, and the next round refuses instantly (4 ms) with zero dispatch and no named cause; as models accumulate such marks, later rounds degrade model by model to silent zero. Fixes: lone user turn sends the raw prompt instead of the transcript wrapper; abbreviated picker trigger labels (6 Luna) no longer pay a redundant picker cycle per probe; in-flight identical probe waits bounded and serves the landed answer instead of instant refusal; reconcile evidence broadened (thinking-surplus, site-error/rate-limit alert clears mark, busy-stuck landed answer) with fail-fast and sniffer snapshot on every refusal; sendChat completes when the busy marker sticks after the answer landed; host timeout during send-and-wait captures ans/busy/err counts into banner and diagnostics log. Fixtures: 8 rounds x 6 models dispatched 6/6 every round; rate-limit pushback rounds dispatch 6/6 with every failure named, never silent zero; slow Luna round 2 serves late answer, round 3 fresh dispatch.

## [0.1] - 2026-12-16 (patch 12)

- Endurance rounds: owner proof on 0.1 (patch 11) — Test models rounds 1-2 exact, rounds 4-5 zero requests. Reproduced: after ~12 rapid guest chats the site raises an interactive challenge; the site-wide gate holds queued probes, host per-probe timeout dropped queued (unfilled) probes silently, and caller errors were bare timeouts with no stage/challenge/state (sniffer blind spot). Fixes: fresh-start probes survive host timeout across all prep stages (lane queue, navigate, select, fill, gate) and dispatch once when a slot frees or the human solves the challenge; user cancel still removes them. Sniffer extended: stage holder, challenge-waiting surfaced as BROWSER_CAPTCHA_REQUIRED, sanitized state counts in banner and diagnostics log, wider sniffer code coverage. Agent continuation fixed for Duck.ai Reply composer having no model-picker button (exact history-bound continuations only). Gemma parity: neighbourhood-bounded composer/model-trigger resolution against decoys, hydration fill-stability refill, alt New Chat control resolution; Gemma send 'Send message' and UPGRADE-badge exclusion verified against live evidence. Fixtures: Duck.ai 6 rounds x 6 models all dispatched; challenge-at-dispatch-13 shape recovered with exactly-once dispatch; Gemma 6 models x 3 rounds 6/6/6 plus keyed continuation.

## [0.1] - 2026-12-16 (patch 11)

- Send button found: Duck.ai's send arrow is named "Send" and appears only after typing (empty composer has no send button); the map selector `aria-label="Ask"` matched zero elements after fill (`send=0` in the banner), so messages were written but never sent. Map updated to `button[aria-label="Send"]` from live evidence, plus ordered send-candidate resolution (map selector, Send, Ask/Send message/Submit variants, form submit) bounded to the composer neighbourhood with fail-closed ambiguity — Tools/attach/voice can never be clicked. New structural error sniffer: layout/send/dispatch failures capture a sanitized snapshot (nearby button labels/types/testids, counts, viewport, stage; no page text, prompt, URLs, or chat IDs), ride the banner as `btns=...`, and append to a bounded local diagnostics log (`~/.local/share/opencode-multiverse-auth/browser/diagnostics/<site>.jsonl`, last 50 entries; see docs/DIAGNOSTICS.md).

## [0.1] - 2026-12-16 (patch 10)

- Round-2 / agent AUTH failure fixed: every sign-in result carried `expires: 0`, which hosts read as an already-expired credential. A host revalidating the stored credential between rounds dropped it, so round 1 reached some models, round 2 dispatched nothing, and a fresh agent turn failed "API key is invalid" before any request reached the site. The credential is only a local browser-profile reference and now carries a far-future expiry; older expired values are healed on re-sign-in. `BROWSER_LOGIN_REQUIRED` now maps to 502 instead of 401 so hosts surface the precise code and guidance instead of a generic API-key error. After updating, if a site shows disconnected, connect it once so a healed credential is stored.

## [0.1] - 2026-12-15 (patch 9)

- Round 2 no longer bricked by one slow model: uncertain-turn state for keyless fresh-start probes is now scoped to the dispatching model (all six probes share the identical "hi" fingerprint, so one model answering past the observation bound previously made every model fail BROWSER_TURN_UNCERTAIN in round 2 with zero dispatch). Uncertain entries/tabs are quarantined from eviction, idle sweep, retire, and warm reuse so reconciliation evidence survives; reconciliation waits boundedly for in-flight background observation and reports stage reconcile-uncertain. Keyed/agent/continuation uncertain semantics unchanged; the slow model itself is still never replayed.

## [0.1] - 2026-12-15 (patch 8)

- Filled-but-not-sent with no visible CAPTCHA fixed: Duck.ai's permanent invisible-reCAPTCHA badge iframe was counted as an interactive challenge, holding the dispatch gate so probes filled the composer and never pressed send, and the stale gate note poisoned round 2 with zero dispatch. Challenge detection now requires a visible interactive challenge (badge/invisible frames excluded), the gate re-validates and releases stale notes, send requires dispatch confirmation within 3 s with one bounded Enter recovery only when provably undispatched, and uncertain reconciliation is serialized. New precise code: BROWSER_SEND_NOT_DISPATCHED.

## [0.1] - 2026-12-15 (patch 7)

- CAPTCHA-aware model tests: probe submits are staggered (2 s apart) instead of bursting simultaneously; a challenge on any probe tab pauses new dispatches site-wide and waits up to 5 minutes for the human to solve it in the browser window (detect-pause-human-resume, never solved by the plugin), then records the landed answer; uncertain probe turns are reconciled against their tab instead of poisoning the next round with TURN_UNCERTAIN; probe tabs stay warm and are reused across rounds instead of closing and reopening.

## [0.1] - 2026-12-15 (patch 6)

- Model tests no longer fill the composer and die unsent: keyless fresh-start probes run on bounded parallel tabs (max 4) in the same isolated browser window, so slow generation cannot burn queued probes' host timeouts before dispatch; the usable New Chat/model-trigger button is clicked instead of a full home reload per probe; a host per-probe timeout landing after fill dispatches once and records completion (user cancel still stops pre-submit; continuations unaffected). Agent/conversation turns stay serial on their tab with memory continuity intact.

## [0.1] - 2026-12-15 (patch 5)

- Fix narrow-window model tests still dying `BROWSER_LAYOUT_CHANGED: stage new-chat` after the 0.1 (patch 4) home-navigation refresh (owner: page refreshes, requests never reach the site). The narrow home page breaks control uniqueness after navigation: Send/Ask hidden until the composer is non-empty, and/or duplicated composer/send variants (one usable in viewport, one parked off-viewport). Readiness no longer requires Send visibility before typing (`sendChat` resolves Send after fill and verifies it enabled at the final gate; no Send even after fill still fails precisely pre-submit), and duplicated composer/send resolve deterministically to the one usable control (editable, in viewport, clearly dominant area) while equally usable duplicates still fail closed ambiguous. Layout errors now carry bounded structural diagnostics — inner stage, visible composer/send/new-chat/model-trigger counts and viewport size, never page text/selectors/URLs — composed with the runtime outer stage in the host banner (e.g. `stage new-chat inner send composer=1 send=0 new-chat=0 viewport=800x600`), ending stage guesswork.

## [0.1] - 2026-12-14 (patch 4)

- Fix `BROWSER_LAYOUT_CHANGED: stage new-chat` bricking model tests in a narrow plugin window (owner on 0.1 (patch 3): round 1 five of six failed, round 2 six of six, zero later sends). New Chat visibility is responsive layout: a collapsed sidebar hides the button and a wide window may duplicate it, so requiring exactly one visible button was wrong. `freshChat` now uses the control when uniquely visible and otherwise navigates the same tab once to the site's own home URL (allowlisted, same-origin), then proves the fresh page empty and idle; a click that restores stale history takes the same bounded fallback, and a home page that restores history or does not match the map still fails closed. Readiness no longer requires New Chat visibility (the map must still configure it); composer/send uniqueness, site, CAPTCHA and assistant-count checks stay fail-closed. A live generation is awaited, never left; a recorded 403/429 tab is never reloaded; a non-site tab is never navigated.

## [0.1] - 2026-12-14 (patch 3)

- Fix model-test round-2 bricking (owner report: round 1 only the first model answered; round 2 no request reached the website at all). Root cause: the host fires 4 model tests concurrently with a per-probe timeout and an identical probe; a probe aborted after its single submit was marked uncertain, poisoning every later identical probe with instant `BROWSER_TURN_UNCERTAIN`. A dispatched turn is now observed to completion (bounded past the abort) and recorded, so later probes and later rounds send fresh; a turn that never lands still stays uncertain and is never replayed. Coordination state (queue, browser context, catalogue, connected tab, conversation pool) is now shared per site across runtime instances in the process, so a host instantiating the plugin per test serializes on the one tab instead of racing the model picker (`BROWSER_CATALOGUE_UNAVAILABLE` instant failures). Per-probe overhead cut: the model catalogue is discovered once and reused (exact selection still verified live before submit; stale cache invalidates and rediscovers once), and the send-time preserve check uses the unique trigger label instead of another picker cycle. A host conversation key reused with a fresh transcript (new chat in the same session, or one key across model-test rounds) starts a new conversation instead of instant conflict/closed failures; exact retries stay cached and continuations keep every guard. A same-origin tab the user reopened in the isolated window is adopted after the connected tab closes instead of bricking later tests with `BROWSER_SESSION_TAB_CLOSED`. The post-answer existing-conversation page (Reply composer, no visible model picker) is a valid starting state: discovery goes to a fresh chat first and validates there, instead of failing every later test with `BROWSER_LAYOUT_CHANGED` and zero sends; a fresh page that does not match the map still fails closed.

## [0.1] - 2026-12-14 (patch 2)

- Deep hardening + bug-hunter release. New deterministic bug-hunter layer in `npm test`: seeded invariant/fuzz batteries over every parser, validator and state machine, a counted 7,081-case matrix, end-to-end host-path contracts (Magpie → provider → validation → routing → browser seam → response shape), and agent-coding scenarios (very large code payloads with exact fill/read-back, hundreds of parameters preserved, long code answers intact, multi-turn exactness) — over 11,000 executed cases. Unit tests 327 → 371; intercepted-Chromium fixtures 152/152.
- Send path: final pre-submit gate bundle closes the wrong-answer attribution window; completion requires ≥3 stable samples over 1 s (was a 300 ms truncation risk); fast no-Stop answers complete via corroboration; transient alert/duplicate-node settle; terminal empty answers fail precisely; New Chat never enters a live generation.
- Conversations: pool no longer bricks after 1,024 keyless probes; guard sets FIFO-bounded; reconnect clears stale closed markers; a pre-submit abort or transient failure no longer destroys an established conversation; unsubmitted drafts are cleared from the shared composer (exact-match only).
- Cookies: host-only scope by default, never widened to subdomains; scope-aware duplicate detection; expiry type/bounds/millisecond normalization; every rejection names the row and rule; a bare value reports `COOKIE_IMPORT_NAME_REQUIRED` everywhere.
- CAPTCHA: never solved or bypassed. Structural detection (reCAPTCHA/hCaptcha/Turnstile) pauses with `BROWSER_CAPTCHA_REQUIRED` and zero dispatch; after the human clears it in the open browser, the plugin resumes; a persistent challenge fails precisely. Unit + fixture tested.
- Diagnostics: per-code next-step guidance, completed error allowlist, precise doctor/CLI codes, unknown config site IDs isolated per provider.
- Repository cleanup at the owner's request: old PROTOCOL-*.md and DIAGNOSIS.md removed, changelog trimmed to the 0.1 patch line, fresh organized English README. Site status unchanged: Duck.ai/Gemma maps complete (guest); G4F/AskAI/T3/Infinall/Arena incomplete and fail closed. Fixture evidence only from the build VM; live proof is the owner's Magpie test after updating.

## [0.1] - 2026-12-14 (patch 1)

- Fix multi-model testing in one connected tab (owner report: first model answers, the rest fail instantly). `freshChat` now waits (bounded, observation only) for the empty idle chat to actually render after New Chat instead of reading the DOM once and failing on the still-rendered previous answer (`BROWSER_CHAT_NOT_EMPTY` in ~45 ms). A queued probe waits for natural idle (bounded) instead of an instant busy verdict; a live generation is never cleared or stopped. A request with no conversation ID and no assistant history (a model-test probe or retest) begins a new conversation instead of being bricked by duplicate/closed initial-request guards, so pressing Test again works; keyed continuation, ambiguous-branch and uncertain-turn guards are unchanged, and uncertain turns are never replayed. Regression coverage: rapid sequential and concurrent-burst model tests completing in order on one tab, probe during generation, host abort mid-generation, tab closed mid-sequence. Fixture evidence only; live multi-model sequencing on Duck.ai/Gemma still needs live proof (this build VM's Chromium cannot tunnel to the sites; zero live sends were made).

## [0.1] - 2026-12-14

- Version restarted at 0.1 at the owner's request. The plugin, the seven sites and all behaviour are exactly as in 6.1; only the version number changed. Earlier releases under the old numbering were deleted at the owner's request; only the 0.1 patch line remains. (Pre-rule patch releases are shown in this changelog as the two-number version plus a patch qualifier, e.g. 0.1 patch 16.)
