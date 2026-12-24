# MaxRouter — eight-site browser bridge for Magpie / OpenCode

**Current version: 0.8** (latest release: 0.7) · Browser-only · No API keys · No direct-HTTP fallback

MaxRouter connects Magpie / OpenCode to eight AI chat websites through a
**tab in your already-open Chrome/Edge** (the normal/default path since
0.7: one-time extension setup, then Connect opens or focuses the site
tab in that same browser — never a second Chrome window/profile, and
no MaxRouter Confirm tab. You sign in manually in the site tab,
including Continue with Google where offered; MaxRouter then detects
the signed-in tab in the background, discovers the models and lists
them in Magpie automatically. The isolated-profile mode, with its
Confirm tab and cookie paste, runs only when you explicitly set
`"existingBrowser": false` for a site, or on an account-slot entry). Every model list, message and answer goes
through the website's own user interface, exactly as a person would use it.
There is no official-API adapter, no API-key method, no protocol replay and no
hidden transport: if the website UI cannot do it, the plugin does not do it.

## The eight sites

| Site | Access | Status |
| --- | --- | --- |
| Duck.ai | Guest, no account needed | Reviewed map; **6 models**. Live-proven in the Muse environment 2026-12-21: one guest dispatch, exact reply, no HTTP 418 and no resend (bounded repeats). Still **unproven on the owner's Windows/browser/network**, where earlier turns met 418/uncertain endings; the site can still return 418 on some networks/profiles — MaxRouter detects it precisely and never resends or bypasses it. live reply/continuation/cache acceptance still pending on the owner's machine |
| Gemma AI | Guest, no account needed | Reviewed map; **10 selectable models** (helper = refresh = gateway; Duck.ai 6, 16 total) after Upgrade-tagged rows are excluded, two-turn guest runtime flows verified live earlier, and live Edge/Magpie evidence 2026-12-21 proved chat, follow-up, agent work and the final answer in that run — not a 100%-complete or L4/`tool_call` claim, which still needs a validated exact-identity claim record |
| G4F Chat | Guest-capable | Map incomplete — fails closed, 0 models, nothing dispatched. A first-visit dialog blocks the surface and must be handled by the human normally; Observe now names that dialog instead of hanging |
| AskAI.free | Signup/trial gate | No map — fails closed, 0 models. Signup/trial is an owner decision: nothing creates an account, activates a trial, or accepts terms/payment; Observe names the trial offer and never claims the hero form is a composer or that a cookie paste proved sign-in |
| T3 Chat | Sign-in | Map incomplete — fails closed, 0 models. A signed-in cloud-browser attempt met an invisible hCaptcha token timeout with no reply; that is not plugin chat proof |
| Infinall | Sign-in / Terms gate | No chat map — fails closed, 0 models. Continue-with-Google/Terms/Cloudflare are owner decisions handled manually; cookie step 1 only observes, and the preserved mapping profile is reused by the next Connect |
| Arena | Sign-in | Candidate structural driver (Chat+Text/Code): role/accessible-name locators from signed-in evidence, enabled only when every locator validates uniquely on the current signed-in page; ambiguity/drift/Terms/challenge fail closed with zero dispatch. `liveChatVerified=false` — live plugin proof pending owner sign-in in the isolated browser (signed-in Arena in a separate cloud browser is not plugin proof) |
| DeepSeek Chat | Sign-in, no guest | Structural driver ready: no model selector, four DeepThink/Search toggle modes listed only on the signed-in plugin-profile surface, zero modes signed-out. Website reply + follow-up proven in cloud browser 2026-12-21; plugin live proof pending owner manual sign-in. Terms bar robot/automatic capture-copying, free chat has an unpublished daily quota (never unlimited), data stored/processed in China; explicit opt-in at owner account risk; see [docs/DEEPSEEK-CHAT.md](docs/DEEPSEEK-CHAT.md) |

These are **not eight live-verified integrations**: Gemma guest chat,
follow-up and agent read/write/Done and one Duck.ai guest dispatch are
live-proven in the Muse environment (2026-12-21; Duck.ai on the owner's
Windows/browser is still unproven), Arena's and DeepSeek Chat's drivers
are built pending the owner's manual sign-in, G4F/T3 are candidate
drivers that fail closed, AskAI/Infinall are gated on owner decisions,
and Arena's candidate driver stays fail-closed (zero dispatch)
unless every locator validates uniquely on the current signed-in page
(in the 2026-12-21 live Magpie test environment Arena connect instead
hit a Cloudflare navigation failure and stayed fail-closed, zero
dispatch). A seeded fixture/simulator acceptance matrix covers every
host-visible model/mode row across all eight sites (fault injection,
per-model pass/fail-closed/blocked counts, `liveProof: false`): see
[docs/ACCEPTANCE-MATRIX.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ACCEPTANCE-MATRIX.md), regenerated by
`npm run acceptance:matrix -- --write` and enforced in the default
tests; simulator evidence never promotes a site or model. Note:
Every listed model explicitly carries `tool_call:false` plus
`capabilities.toolcall:false` / `capabilities.tools:false` until
L4 proof or a labelled owner opt-in for that exact identity.
Magpie's gateway nevertheless shows `tool_call:true` (and
`supported_parameters: [tools, tool_choice]`) for every chat model:
its plugin-host summary drops the toolcall field entirely, so the
gateway defaults it to true whatever the plugin sends — a host
limitation proven live against Magpie 0.1.6914 with a stub plugin
(every spelling false, gateway still true), not a MaxRouter tool
claim. Judge tool proof by the model's tested flags, not the
gateway flag. Only models that
are actually selectable in the site's UI are advertised.
Disabled or Upgrade-tagged choices are never presented as usable models, and
model names, limits or prices are never invented. A site with an incomplete
map never sends chat; it fails closed with a precise diagnostic instead of
guessing selectors. Full per-site evidence: [docs/READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md)
and [docs/SEVEN-SITE-COMPLETION-AUDIT.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md). The public Arena Mode/Modality/model-label snapshot is [here](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md); it is not a chat-readiness claim.

## Arena: owner-local read-only menu inspection

For an optional local inspection of your own Arena account, run `npm run inspect:arena` from the package checkout. It opens a fresh isolated browser so you can sign in manually and open Arena's Mode, Modality or Model menu yourself. Capture each surface with `view direct`, `view text`, `view side`, `view agent`, `view code`, `view image`, `view video` or `view search`; these are one-shot navigations, and any HTTP 429, challenge or access error is a stop condition with no retry. `summary` then prints a per-surface inventory and a deduplicated label index across the latest capture for each surface. Earlier captures remain in the history but are not merged into the current catalogue, because Arena's menu changes between views/sessions. `clear` resets the in-memory captures. The inspector only reads visible menu labels/states; it never clicks, selects, sends, uploads, reads chat text, or exports credentials/cookies. Its temporary profile is removed on exit. This gathers UI catalogue evidence only and has **not yet been proven on the owner's machine** — it is separate from the candidate structural driver above, which still needs live plugin proof with the owner's sign-in in the isolated browser. It does not make Arena chat-ready, reveal backend IDs, or turn Agent Mode's hidden orchestrator into a selectable model. For the full owner procedure — manual sign-in capture for Chat + Text, Chat + Code and Side-by-Side, the L0–L5 evidence bar, `MaxRouter` label proof, 403/429/challenge stop rules, and what evidence to send or never send — follow [docs/ARENA-RUNBOOK.md](docs/ARENA-RUNBOOK.md). Token harvesting, cookie forwarding and direct internal-API (arena2api-style) access are rejected there and by project policy; Arena's candidate driver stays fail-closed on any ambiguity/drift/Terms/challenge with `liveChatVerified=false` until live plugin evidence exists. Its picker catalogue is complete only when collected rows satisfy any `aria-setsize` proof within a 512-row bound (missing rows are incomplete, never complete at a scroll bottom); a Send-click evaluate failure after dispatch is claimed is recorded uncertain and never resent; the driver's own exact-selection picker search is cleared on every exit and observation dialogs are closed on success and on throw, so neither wedges later discovery; and Arena observations must report every boolean explicitly, since a missing boolean is unknown evidence, never default-clear. The Arena driver honors the shared runtime turn contract: the host deadline bounds preparation and observation (invalid/NaN timeout values clamp to finite windows, never an unbounded loop), every page evaluate is capped by the remaining budget or abort, a challenge after submit pauses bounded for the human under `captchaPause`/`onChallenge` and then resumes observation without resending, and `onDispatch` fires once the Send click settles. A virtualized picker row proven by collection is scrolled back into the rendered window before clicking; catalogue completeness requires `aria-setsize` proof or a detected scroller proven at its bottom, and dropped identity rows mark the catalogue incomplete instead of complete. Programmatic clicks fail closed on overlay obstruction, clipping, off-viewport, `aria-hidden`, inert or `pointer-events:none` targets, and a composer matching neither reviewed Ask pattern is never used. Coded driver stops keep their exact code, stop kind and next step across the section switcher and its wiring boundary — `ARENA_TERMS_HUMAN_CHOICE_REQUIRED`, `BROWSER_CATALOGUE_INCOMPLETE`/`BROWSER_CATALOGUE_AMBIGUOUS`/`BROWSER_CATALOGUE_EMPTY`, `BROWSER_MODEL_UNAVAILABLE` and `BROWSER_LAYOUT_CHANGED` are never collapsed to `BROWSER_ARENA_SWITCH_UNCERTAIN` (only a failure with no allowlisted code is), and every driver observe/activate/picker-scroll, switch and announce await is time-bounded (`BROWSER_UI_TIMEOUT`/`BROWSER_CANCELLED` on expiry or abort) so a wedged page or announcer fails closed and re-verifies instead of hanging or re-clicking. The human-clearance watch after a 403 polls at its configured interval (an early-returning sleep cannot busy-loop it) and removes its abort listeners on every settle. Awaited bound timers (Arena evaluate cap, host-deadline expiry) are ref'd, never unref'd: with a page evaluate that never settles and no other handle holding the event loop, an unref'd bound lets the process drain with the turn promise still pending instead of rejecting at the bound; each such timer is cleared on settle.

## Install (Magpie)

The repository rename is done (`ali-shortcuts/maxrouter`, formerly
`ali-shortcuts/opencode-multiverse-auth`). The latest release is **0.7**;
its GitHub release carries `maxrouter-0.7.tgz` and the SBOM.

The GitHub install string is:

```text
github:ali-shortcuts/maxrouter
```

That route has **not been verified in Magpie**, and Magpie does not
document a stable on-disk plugin directory, so it gives you no path to
the bundled `extension/` folder, setup script or CLI. For the
already-open-Chrome/Edge setup below, use the release-tarball or
git-clone route instead, which keeps those files at a known path.

From a local git checkout on Windows (PowerShell) — a fresh clone has
no `dist/` or `node_modules/`, so the dependency install/build step is
required before Magpie can load it:

```powershell
git clone https://github.com/ali-shortcuts/maxrouter.git "$env:USERPROFILE\maxrouter"
Set-Location "$env:USERPROFILE\maxrouter"
npm ci --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter"
```

`npm ci` installs the dependencies and builds `dist/` (via the
`prepare` script). From an extracted release tarball, install its
runtime dependencies first, then add the extracted `package` folder:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.7" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.7.tgz" -C "$env:USERPROFILE\maxrouter-0.7"
npm install --prefix "$env:USERPROFILE\maxrouter-0.7\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.7\package"
```

Then restart Magpie.

**One-time extension setup (required for the default tab mode):**
Chrome/Edge cannot silently install an extension, so this is manual
once. Follow the exact Windows steps in
[docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md#install) — either
download the `maxrouter-0.7.tgz` release asset and extract it, or
use a git clone after `npm ci`;
**Load unpacked** that copy's `extension` folder, run the setup script
by full path (`--extension-id` may be omitted: the ID is pinned by
the manifest key, `ibpmmkagcnggbcpcfpabebjlmcnlfebj`, not derived from
the folder path), double-click the generated `.reg` file once, restart
the browser once, then restart Magpie only. Setup validates the Node
executable and the package's native-host script exist before writing
anything, writes each file atomically, and on failure rolls back to
the exact prior files and permissions (naming any file it could not
restore); on Windows the wrapper switches cmd to UTF-8 and the
`.reg` file is UTF-16LE, so non-ASCII profile/package paths register
correctly. No per-site config is
needed after that: Connect opens the site as a tab in that same
browser, you sign in manually there, and the models appear in Magpie
automatically — no Confirm tab. Keep that folder where it is: the
native host points into it, so moving it breaks the bridge until
setup is re-run and the browser restarted. If the extension bridge
is not set up, Connect fails precisely with setup guidance instead
of opening a second Chrome window. Live model/chat through the
extension is still fixture-proven only; the extension finding the
same-browser tab is live-proven in Edge (2026-12-21), and live proof
on the owner's Windows is pending.

Updates arrive through Magpie's **Update** button: every
merged upgrade bumps the two-number version (0.2 → 0.3 → …) and is published
as a GitHub release. If you still have an old 6.x install, remove it once and
reinstall from the string above; after that, Update works normally.
Remove those connections from the old install before reconnecting sites, so
no stale registration survives the upgrade.

## Names, paths and legacy removal (source of truth)

This README is the complete English source of truth for MaxRouter:
upgrades, paths, fixes and completed work are recorded here. The
project, package, repository and install string are **MaxRouter** /
`maxrouter` / `ali-shortcuts/maxrouter` /
`github:ali-shortcuts/maxrouter`. The package is **not published to
npm**; do not `npm install maxrouter` expecting this project.

Pre-rename Multiverse identifiers have been removed, not kept as
aliases:

- **Binaries:** only `maxrouter`, `maxrouter-doctor` and
  `maxrouter-mcp` (`bin/maxrouter.mjs`, `bin/maxrouter-doctor.mjs`,
  `bin/maxrouter-mcp.mjs`).
  The old binary names and `bin/opencode-multiverse-auth.mjs` /
  `bin/multiverse-mcp.mjs` files are deleted.
- **MCP tools:** only the eight `maxrouter_*` tools are registered
  (`maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`,
  `maxrouter_close_conversation`, `maxrouter_model_test`,
  `maxrouter_accounts`, `maxrouter_bug_bundle`, `maxrouter_status`).
  The `multiverse_*` aliases are deleted; a host config still naming
  them must be updated to the `maxrouter_*` names.
  `maxrouter_bug_bundle` writes the one shareable bug bundle into the
  `bug-monitor/` folder and returns its exact path, so a Magpie-only
  install with no Node on PATH and no clone folder can still produce
  it without the CLI. The server enforces each tool's advertised
  input schema (types, enums, string/numeric bounds, array lengths,
  required keys, no extra keys at any nesting level) before the
  harness is reached: malformed arguments fail `INVALID_MESSAGES`
  and an unknown tool name fails the distinct `MCP_UNKNOWN_TOOL`.
  If `maxrouter-mcp` cannot start, stderr names the precise coded
  cause beside `MCP_START_FAILED` (for example
  `ACCOUNT_INVALID_REGISTRY` for a corrupt account registry); raw
  errors, local paths and credentials are never shown.
- **Environment:** only `MAXROUTER_CONFIG_DIR` and
  `MAXROUTER_BROWSER_DIR` pin directories. The `MULTIVERSE_*` env
  aliases are deleted and ignored. CI review gates use
  `MAXROUTER_*_REVIEW` names.
- **Headers:** only `x-maxrouter-conversation-id` and
  `x-maxrouter-agent-scope` are read or emitted. Pre-rename
  `x-multiverse-*` headers carry no identity and are stripped on
  emit so a stale value cannot ride alongside the fresh one.
  Identity agreement still spans `x-opencode-session` and body
  `conversation_id`; disagreement fails `BROWSER_INVALID_CONVERSATION`.
- **Tool markers:** only `[[MAXROUTER_TOOL_CALL]]` executes, and only
  `[[MAXROUTER_TOOL_RESULT_ACK]]` /
  `[[MAXROUTER_TOOL_RESULT_MISSING]]` chunk replies parse. The legacy
  MULTIVERSE envelope is recognised only as drift/refusal material
  by the guards; it never executes.
- **Inspector/review format tags** are `maxrouter-*`
  (`maxrouter-arena-model-inventory-v1`,
  `maxrouter-arena-menu-snapshot-v1`, `maxrouter-controls-v2`,
  `maxrouter-guest-dom-v1`, `maxrouter-public-ui-review-v1`).
- **Error codes:** brand-neutral `BROWSER_*` / `COOKIE_IMPORT_*`;
  the DeepSeek Harness wrapper prefix is `MAXROUTER_<code>`.
- **Plugin identity:** the OpenCode/Magpie plugin id is `maxrouter`;
  remove any old registration once instead of loading both copies.
  Site provider IDs (`duckai`, `gemma`, ...) are unchanged.

Paths (Windows shown; same layout under the home directory elsewhere).
Everything MaxRouter owns lives under the **one root**
`%USERPROFILE%\.local\share\maxrouter\`:

- Config: `%USERPROFILE%\.local\share\maxrouter\config\`
  (`browser.json`, `connections.json`, native-host manifest/wrapper/
  token, updates); `MAXROUTER_CONFIG_DIR` pins another directory.
  The previous `%USERPROFILE%\.config\maxrouter\` and legacy
  `%USERPROFILE%\.config\opencode-multiverse-auth\` folders are
  merged/migrated into the root config on first use and then deleted.
- Browser profiles: `%USERPROFILE%\.local\share\maxrouter\browser\`;
  `MAXROUTER_BROWSER_DIR` pins another root (a pinned root is never
  migrated). A legacy-only profile root migrates once, automatically,
  by rename on first profile/bug-monitor/doctor use; migration never
  runs under a running isolated browser
  (`BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING`) and the legacy root
  stays authoritative and untouched until it succeeds.
- Bug monitor: `%USERPROFILE%\.local\share\maxrouter\bug-monitor\`
  holds **all** bug output for all eight sites — the one canonical
  timeline, per-site diagnostics, summary and the one-file bug
  bundle; nothing bug/log-related is written anywhere else. Run
  `maxrouter bugs` for the exact paths on the current machine,
  `maxrouter bugs timeline --limit 50` for recent events, and
  `maxrouter bugs bundle` to write the single shareable
  `maxrouter-bug-bundle.json` (sanitized: no cookies, tokens,
  prompts or answers; nothing is uploaded automatically). See
  [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md) and
  [docs/BUG-BUNDLE.md](docs/BUG-BUNDLE.md).

Still read for data survival (owner-decision keeps, each with its
reason): the legacy config directory
`~/.config/opencode-multiverse-auth` is dual-read under the root
config until migration moves it, so existing settings are not lost;
the dummy provider base
`https://multiverse-browser.invalid/v1` is a never-fetched
placeholder that saved host configuration and fetch interception
match on; DeepSeek Harness `multiverse-<site>` route aliases remain
accepted so saved DSH configs keep working (registering both
spellings of one site is rejected). Everything else with the old
name is gone.

Bug-monitor hardening in this upgrade: every failure event names a
precise closed-enum cause and exact next action (extension not set
up, bridge token refused, IPC occupied, site tab open failed,
catalogue empty/ambiguous/incomplete, answer too large, monitor lock
contended, account disabled/not found, checkpoint corrupt/expired,
conversation closed, composer draft present, network/proxy) instead
of a generic bucket. Secret-shaped values with underscore prefixes
(for example `sk_live_`, `whsec_`, `rk_live_`, `npm_`) are refused in
every monitor/diagnostics field, including error codes and structural
tokens. `MAXROUTER_BUG_MONITOR=off` stops diagnostics recording too.
Planted sequence/repeat counts, duplicate-key lines and ancient
timestamps are not trusted; dedupe only merges particles with the
same stage, outcome and error code; summary first/last times are
chronological and started-without-terminal counts only real
terminals. Diagnostics refuse hardlinks, fsync before rename, and a
one-entry limit keeps exactly one entry.

Extension self-update: opening the extension popup checks the
pinned GitHub release through the native host (the extension itself
never fetches the network); a new version shows a NEW toolbar badge
whose title names the version, and Update now downloads, verifies
the published checksum, installs with rollback backup, then reloads
the extension so the popup shows the version actually running. A
failed recheck never erases a known available update or its badge.
Every update failure names its exact cause and next step in the
popup and in the bug monitor (`update-failed` cause), including
download-refused and apply-timeout (do not click Update again;
reopen the popup). The popup always shows the installed extension
version (from the manifest even when the bridge is down), native
host and client versions, version skew naming all three copies,
bridge connection, per-site tab state (including a stale content
script version left in an open tab), last error with stage/field,
and bug-monitor recording/counts. The install version is the older
of package and extension manifest, so a stale extension copy is
offered the release and repaired instead of reading up-to-date;
executable files keep their POSIX mode across an update, recorded
removals can only delete shipped package paths (never
`node_modules`, `.git` or user files), and the release SBOM is
parsed and bound to the release version before anything applies.
The update state files commit inside the same rollback transaction
as the package files (a state-write failure rolls everything back
and reports failure; success means files and state agree), a
Windows case-only rename is never treated as a removal, archive
entries with Windows reserved names (`CON`, `NUL`, `COM1`, ...),
trailing dots/spaces or NTFS stream colons refuse before any
write, and file replacement retries the bounded Windows transient
rename collision. Native-host startup failures are likewise
distinct instead of a silent exit 1: missing token, refused token,
IPC claim lost to another host, untrusted bridge directory and
listen failure each produce a coded stderr line, a distinct exit
code (2/3/4/5/6) and a `native-host-status.json` record in the
config directory (claim-lost never overwrites the serving host's
record) that the client reads to name the exact last failure and
next step; no token value or path is ever recorded. An invalid
popup request always receives the precise
`EXISTING_BROWSER_POPUP_REQUEST_INVALID` reply instead of silence.
The update archive must also contain every file the extension
loads plus the native host's own import closure, so a partial
tarball can never replace a working install with one that cannot
start; the Windows setup helper reinstalls runtime dependencies
when either dependency is missing or half-installed, and its
clipboard/Explorer/registry steps degrade to exact manual
guidance instead of aborting setup.

What 0.8 fixes (integrated locally; not yet released, live Windows
proof still owed): a host sending an empty session ID (Magpie's
no-session requests) is absent identity, not invalid, so guest chat
dispatches instead of dying pre-dispatch with
`BROWSER_INVALID_CONVERSATION`, and that refusal now names the exact
identity field; guest sites report not-connected instead of demanding
login, hourly discovery polling notes coalesce, and bridge response
refusals name the rejected field; the one-root layout, `bug-monitor/`
folder, automatic migration and complete uninstall above; the legacy
purge, bug-monitor hardening and precise cause/next-action naming
above; layout/catalogue failures record the exact inner control stage
(`detail.innerStage`); doctor on a clean machine prints the ordered
setup path and no longer fails forever on the four by-design
fail-closed sites; extension update integrity (no mid-replacement
kill, timeouts that cover the host worst case, late replies still
reload, orphaned content scripts named `reload-required` with
reload-tab guidance, managed-tab ownership (user tabs never adopted), tab-state timeout, bounded
native-host reconnect); fail-closed correctness (Arena challenge probe
unknown means stop, cookie import checks access stops before mutating
the session, Arena Terms/continuation identity, expired checkpoints
refused, confirmation cancel stops in-flight import); test files run
isolated (`bun test --isolate`) so full-suite results are
deterministic; secret-prefix label matching uses split
case-sensitive/case-insensitive regexes instead of ES2025 inline
flag groups, so every module loads on Node 20/22 as well as Node 24
(a guard test keeps inline flag groups out of shipped source);
host-shape completion (DSH `toolChoice:"none"` is plain
chat and skips the tool-evidence gate, string message content and null
toolChoice accepted, `required` without tools refused, harness load
failure not cached, dispose never constructs the harness; OpenCode2
bridge throws substitute a coded response instead of leaving the host
to dispatch to the dummy base, first-discovery waits run concurrently
under one 60s bound, mixed flat/per-site config merges, scope headers
work on `Headers` instances; account-slot inner failures surface
precisely; `bugs` CLI refuses contradictory flags and unknown sites;
chunking errors carry `.code` and delivery IDs bind tool name and
failed state; package exports carry types for every entry; the stale
`integrations/browser-extension` prototype is deleted); CI truth and Windows proof (opt-in review scripts exit
non-zero on a recorded failure instead of green-on-failed-review,
docs-only PRs run the docs-truth tests, the installed-tarball smoke
and a synthetic Chromium smoke run on `windows-latest` as well as
Ubuntu, symlink-refusal tests run on Windows whenever link creation
is permitted instead of blanket-skipping, stale write/IPC locks are
reclaimed past a hard age bound so a recycled PID cannot deadlock
writes forever, inspector cleanup failure exits non-zero and extra
inspector args are refused, spawned CLI/script paths are built with
`fileURLToPath` (never `URL.pathname`, which is `/D:/...` on Windows),
home/config/data path helpers honour their platform parameter's
separators (`path.win32`/`path.posix`) instead of the host OS, and
the release workflow is rerun-safe
after a partial npm publish); setup/extension completion (one
canonical home for setup, CLI, host and native host, atomic setup
with rollback and hardlink/symlink-ancestor refusal, paste-safe
guidance, bridge size bounds that never kill the connection,
visible-only state probes, catalogue expiry, abort/dispose that
quarantines instead of resending, and login/quota stops carrying a
closed-enum sub-cause); driver completion (Arena catalogue
completeness bound to `aria-setsize` proof, uncertain Send failures
never resent, picker search and observation dialogs always cleaned
up, explicit-boolean Arena observations, and a shared
visible-control snapshot per guard pass); whole-project audit fix
round (SECURITY/docs state the existing-browser default correctly,
DSH adapter import failures fail loud instead of silently skipping
their contract tests, ACL tests carry explicit timeouts above the
30s probe bound, a skip-count budget guard locks the audited skip
inventory, Dependabot watches the npm pins as well as the Actions,
and a Windows CI job executes both PowerShell scripts in a sandbox
home instead of only string-matching them). Full record:
`docs/HANDOFF-2026-12-24-V0.8-INTEGRATION.md` in the repository.

Requirements: Windows 10/11, Node.js 20+, a local graphical desktop, and
installed Chrome or Edge. The package depends on `playwright-core` and does
**not** download a browser at install time. macOS and Linux are not supported.
Step-by-step guide: [docs/INSTALL-MAGPIE.md](docs/INSTALL-MAGPIE.md).
Clean-install and live-proof owner runbook (remove old extension,
install, one-time setup, single-root and legacy-path checks, doctor,
bug-monitor self-test/report, per-site Connect and chat proof, what
to send back on failure): [docs/LIVE-PROOF.md](docs/LIVE-PROOF.md).

## Use Duck.ai, Gemma and other site models as OpenCode coding models

**Host entry points, exactly:** Magpie loads the package root's eight
named provider exports (plus the predeclared per-account slot exports).
OpenCode 2.x loads the `./server` entrypoint (`opencode2.mjs`, default
`{ id, setup }`). **OpenCode 1.x is not supported as a provider-plugin
host:** the installed OpenCode 1.19.6 checked for this claim does not
register the root's named exports, and the compatibility shim that
1.x would need is not shipped — do not point OpenCode 1.x at this
package expecting the site providers to appear. Use Magpie, OpenCode
2.x, or the MCP companion mode below (a separate primary model calling
MaxRouter's local MCP tools).

**OpenCode 2.x provider mode (experimental):** load this package as an OpenCode plugin. The site model receives the host's OpenAI-compatible function-tool schemas; when it requests a local operation, this bridge returns a standard assistant `tool_calls` response. OpenCode—not this browser plugin—executes its own file, search, edit and shell tools under the workspace and permission rules you configured. The result is returned to the site model as untrusted tool output so it can continue. This is a guarded text-marker bridge, not native function calling provided by the website: a site model can fail to follow the marker format. Calls are sequential (one at a time); parallel tool calls are not supported.

**Sampling and output controls are accepted and ignored on the
OpenCode/Magpie face:** `temperature`, `top_p`, `max_tokens`,
`max_completion_tokens`, `response_format`, `seed` and `stop` may be sent
by the host, but the website UI cannot honour them, so they have **no
effect** — the website decides sampling and reply length, a `max_tokens`
value does not cap the reply, and `temperature` does not make answers more
or less deterministic. They are ignored rather than rejected because
standard host probes send them unconditionally (Magpie's **Test models**
probe always sends `max_tokens: 16`; rejecting it would fail every model
test although discovery worked). Do not rely on these settings for cost,
length or reproducibility control on this face. (The DeepSeek Harness
adapter differs: it rejects its sampling controls explicitly with
`UNSUPPORTED_OPTION`. Requesting more than one response, `n` other than 1,
is still rejected here.)

See [the OpenCode provider setup](docs/INSTALL-OPENCODE.md#mode-a-opencode-provider-plugin) and [the local plugin config example](examples/opencode-provider.jsonc).

**DeepSeek Harness native provider mode (experimental):** load `integrations/deepseek-harness/index.ts`. It registers eight default routes (`maxrouter-duckai`, `maxrouter-g4f`, `maxrouter-askai`, `maxrouter-t3-chat`, `maxrouter-gemma`, `maxrouter-infinall`, `maxrouter-arena`, `maxrouter-deepseek`) plus any per-account `maxrouter-<site>--<accountId>` routes you configure over the shared multi-account registry. Tool schemas reach the website only for an exact identity with validated L4 proof or a live owner tool opt-in (`MAXROUTER_BROWSER_TOOL_OPT_IN_REQUIRED` otherwise; plain chat is not gated). Each route discovers only the models exposed by its connected, reviewed UI map (Arena: its candidate structural driver, only when every locator validates uniquely on the signed-in page); at this revision Duck.ai and Gemma are selectable, DeepSeek Chat lists its four toggle modes only after owner sign-in in the isolated profile, Arena is candidate-only with `liveChatVerified=false`, and the other four fail closed with an empty model list. The adapter maps one site text-marker tool request to a DSH-native tool-call block, then DSH executes its own local tools. The website boundary is sequential, text-only and buffered (not token streaming); installed-DSH acceptance remains open. For file read/write/edit/patch, glob/grep, sandboxed PowerShell, background jobs/polling, todos and subagents, apply [the complete Windows coding-agent profile patch overlay](examples/deepseek-harness-coding.cordis.yml) to the active DSH profile (canonical rows only; it must not duplicate mounts already present in the profile). Its spawn subagent can discover and select a different child model from the routes explicitly authorized in the DSH Host's Subagent model-selection settings. See [DSH provider setup](docs/INSTALL-DEEPSEEK-HARNESS.md#native-provider-mode-experimental).

**Tool-calling and stall resilience (2026-12-19 round, fixture-proven, not live acceptance):** the text-marker bridge now classifies malformed tool requests and allows at most two bounded repair rounds, with precise failure codes (for example `BROWSER_TOOL_CALL_INVALID`, `BROWSER_TOOL_CALL_MULTIPLE`, `BROWSER_TOOL_CALL_TOO_LARGE`, `BROWSER_TOOL_SCHEMA_INVALID`); tool arguments are bounded at 128 KB and tool schemas at 96 KB, and tool results are nonce-framed as untrusted data. The repair loop lives in the shared runtime, so the OpenCode, DeepSeek Harness and local MCP paths all exercise it. A turn-pair mechanism (strict user/assistant alternation proof before counting answers) is wired as an opt-in selector mode (`turnMode: "turn-pair"`) and proven in fixtures only — no production site map enables it; G4F still fails closed, and Duck.ai multi-turn still fails precisely rather than guessing. Stall handling is wired into the runtime: read-only preflight checks before dispatch, durable hash-only checkpoints for keyed/agent turns, pause/resume across a human-solved challenge or re-login, and explicit-only provider switching — never an automatic retry, failover or model substitution. Arena mode evidence is limited to what was observed: Mode Chat/Agent and modalities Text/Code/Auto/Image/Web Search/Video. Battle and Max modes are **not** in the evidence, and `MaxRouter` is a model label, not a mode.

**OpenCode 2.6.4 real-host proof (fixture model, not a live website):** on 2026-12-19 the adapter was exercised in a real OpenCode 2.6.4 install (temporary home) with a scripted site-model double: plugin load via the `./server` entrypoint, all seven providers connecting and listing models, a full `read`/`edit`/`write` tool loop executed by OpenCode in a temporary workspace, sequential multi-step calls, error tool results, malformed/parallel marker refusals, a 60 KB write, Persian/Unicode content, two agents with separate conversation scopes, and stall-error continuation in the same session across a host restart. That proves the host contract only; an installed OpenCode session reading/editing a file through a real Duck.ai or Gemma model is still not accepted, and all `liveChatVerified` flags remain false.

**Wired agent mechanisms (fixture/synthetic evidence, not live acceptance):** scoped model identity v2 is in discovery — models are emitted as `ui2-…` IDs binding site/mode/modality/provider/exact UI value, router labels such as Arena's `MaxRouter` are listed but flagged `kind: "router"` (never a named backend model), and a stored legacy `ui-…` ID migrates only through a unique live catalogue match, otherwise it fails closed with no substitution. The tiered model-test protocol (L0 Listed → L1 Selectable → L2 Answers → L3 Continues → L4 Tool marker → L5 Coding loop, fresh-nonce evidence, no tier skipping) is wired through the harness/MCP `maxrouter_model_test`: the default run is dispatch-free (`upTo` L1), L2+ explicitly opts into probe turns, claims expire; the shipped MCP/DSH harness persists them in `model-test-claims.json` in the shared private config directory and reseeds on restart (a single-auth claim surfaces only on exact-auth MCP listing/status; proof in both auth states also surfaces on the auth-blind Magpie/OpenCode/DSH faces), and L5 stays blocked/unproven unless the host supplies its own coding-loop probe — it is never faked. Advertised `tool_call` follows only a validated, unexpired L4+ claim for that exact identity; untested, L3-or-below, expired or forged/inconsistent flags read as untested with `tool_call: false`. Long-session compaction rollover is wired in the runtime but only on explicit host request (`compaction_summary` + `compaction_explicit: true`; no summary is invented, otherwise the bounds refusal stands), and oversized tool results are delivered by ordered chunk parts with exact acknowledgements or an explicit verified spill descriptor (never silent truncation). Host reachability is narrower than the runtime mechanism, and reaudit **R6 (chunk-ack/spill host wiring) and R7 (compaction host wiring) remain open** on exactly that point: chunk-ack delivery itself is automatic inside the runtime on every tool-continuation path that reaches it (provider/OpenCode primary, harness/MCP chat with tools, DSH adapter), but a spill descriptor (`spill` / `spill_summary` / `spill_read_tool`, or a tool-message `spill`) and the compaction fields only reach the runtime when a host puts them in the provider primary request body (passed through whole) or, for message-level `spill` only, in a direct harness tool message — standard Magpie/OpenCode generates none of these fields, OpenCode's auxiliary compaction request fails closed instead of becoming a website turn, and the harness top-level allowlist, the MCP `maxrouter_chat` schema and the DSH adapter expose no spill/compaction fields at all (DSH core's spill locator text and a DSH summary in presented history pass through as ordinary message text, not as a verified descriptor or a rollover). Beyond chunking bounds on those hosts the result still fails pre-dispatch with `BROWSER_TOOL_RESULT_SPILL_REQUIRED`, and an over-bound history still gets the bounds refusal. Agent loop/prose/marker-drift/deep-schema guards observe tool turns and **fail closed**: a guard exception, malformed decision or unprovable schema keyword (`$ref`, `format`, …) refuses with a precise code (`BROWSER_AGENT_GUARD_INVALID_INPUT` / `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`) instead of handing the call to the host. Stall/checkpoint/preflight handling is likewise wired (above). Honest limits: identity proves only the observed UI row in its scope, not the backend model or account; chunk parts are real website turns that enter the site's history/quota; guards are heuristic, run only when tools are enabled, and keep in-memory state a restart loses; none of this promotes any site — five maps still fail closed, Arena remains candidate-only, and all `liveChatVerified` flags remain false.

**MCP companion mode:** connect the local MCP server for `maxrouter_sites`, `maxrouter_models`, `maxrouter_chat`, `maxrouter_close_conversation`, `maxrouter_model_test`, `maxrouter_accounts`, `maxrouter_bug_bundle` and `maxrouter_status`. It exposes site answers as tools to a separate primary model: text advice by default, or a host-executed read/search/edit/shell loop when the primary explicitly passes its tool schemas to `maxrouter_chat` (the server itself executes no local tool and refuses unlisted/malformed returned calls). The official DSH MCP-client setup remains in [the DSH guide](docs/INSTALL-DEEPSEEK-HARNESS.md#mcp-companion-mode).

## Connect a site

Normal Connect opens the site as a tab in your already-open
Chrome/Edge (one-time extension setup, see
[docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md)). You sign in
manually in that tab (including Continue with Google); MaxRouter then
detects the signed-in tab in the background, discovers models and
lists them in the host automatically — no Confirm tab, no second
Chrome window. Only explicit `"existingBrowser": false` opts into
the isolated profile, which keeps exactly two connection methods:

Existing-browser bridge bounds are consistent end to end: a legal
maximum prompt or answer (including control-heavy text, which JSON
escaping expands up to sixfold) fits the IPC line and the native
message frame, and anything past the bound fails precisely as
`EXISTING_BROWSER_MESSAGE_TOO_LARGE` instead of killing the bridge.
The state probe judges only visible controls (a hidden login form
or composer never decides ready/login-required) and, on the four
mapped sites, reports the exact gate the operation guard would
refuse on — `challenge`, `terms-required`, `rate-limited` or
`login-required` with its sub-cause — never `ready` merely because
a composer is visible beside that gate; `ready` requires the
site's own unique enabled composer with no gate present.
Discovery/chat dispatch only into the managed tab MaxRouter itself
opened for the site: your pre-existing site tab is never adopted
as the conversation or dispatched into. Connect may focus that
existing tab for manual sign-in and watch it read-only through a
sign-in redirect, then discovery opens a managed tab in the same
browser session; a read-only site-state poll likewise never pins
or adopts a tab. After an extension worker restart no tab is
provably MaxRouter's, so the next operation opens a fresh managed
tab instead of guessing ownership. Operation timeouts share one
bound end to end (1000–600000 ms); a value outside it is refused
precisely naming `timeoutMs`, never silently clamped to a shorter
deadline, and an open-site request still queued past its deadline
(default 12s, inside the host IPC wait) is dropped before it can
create or focus a tab late. Discovered catalogues expire after
ten minutes and are rediscovered, and abort/dispose stops bridge
waits — an aborted chat turn is reported uncertain and
quarantined, never resent. Login/quota stops carry a closed-enum
sub-cause (`authState` / `quotaGate`, never page text) so the bug
monitor and the extension popup name the exact cause and next
action (guest quota, quota limit, session expired, login wall,
password form, sign-in page/control, off-origin redirect), and
layout/catalogue failures keep their exact inner `errorStage`
through the popup last-error and bug export.

1. **Connect website** — opens an isolated browser profile. Guest sites
   (Duck.ai, Gemma) work immediately. For sign-in sites you use the website's
   own visible sign-in (including its Google button) yourself; the plugin
   never asks for or automates your password.
2. **Paste own-site cookie** — a masked prompt (or a nonce-protected local
   helper) accepts a cookie for that one site only, recognised against
   the per-site cookie map in [docs/COOKIES.md](docs/COOKIES.md)
   (`name=value`, DevTools rows, JSON/Netscape exports, Cookie headers
   and curl forms; Google-domain rows in a multi-row export are
   dropped, never imported). Cookies stay in the isolated local
   profile; they are never stored in host config or logs, never
   exported, and never sent off your machine. After a valid import,
   signed-in detection and model discovery run automatically with no
   Confirm click. For a site without a reviewed chat map, a valid
   paste is step 1 only: it opens your signed-in page so the map can
   be captured, and chat stays disabled (`BROWSER_MAPPING_REQUIRED`)
   until the map is reviewed. Every rejection names the exact problem
   (wrong site, missing cookie name, malformed value, expired shape).

One Connect flow per site can be pending at a time, shared across
every runtime instance in the process: a repeated Connect for the
same method and account reuses the pending setup, a different
method, account or cookie paste is refused precisely with
`BROWSER_SIGN_IN_IN_PROGRESS` (the new paste is not applied), and
only the instance that started the flow releases it. A preserved
signed-in isolated profile (for example from an earlier cookie
paste whose discovery could not finish) survives cancelling
Connect, a browser launch failure and a setup failure, and is
reused by the next Connect; only a profile freshly created by
that Connect attempt on a mapped site is removed on failure.
Deleting a preserved profile stays explicit only
(`maxrouter forget <site> --mapping-profile --confirm`).

Never paste a cookie or token into a chat, an issue, or a commit. The masked
prompt inside the plugin is the only place a cookie belongs.

Existing-browser catalogue and composer safety (fixture-proven, live
proof still owed on the owner's signed-in tabs): a discovered
catalogue expires after 10 minutes and is rediscovered instead of
serving stale models until restart; Duck.ai/Gemma picker discovery
never accepts a pre-existing (possibly foreign) menu as the
catalogue, scrolls the mapped picker container to its end, and
refuses `BROWSER_CATALOGUE_INCOMPLETE` when `aria-setsize` proves
rows never rendered; a user draft typed while a turn is being
prepared is never overwritten, and the prompt is removed from the
composer on any pre-dispatch failure; picker cleanup never presses
Escape while a challenge/Terms/login gate is up, so it cannot
dismiss the human gate. The Arena page guard shares one
visible-control snapshot per poll instead of re-scanning per
sub-check.

A site can hold up to five accounts, each with its own isolated
profile, label, models and readiness; your existing connection
becomes **Account 1** in place, keeping its route and sign-in.
Manage accounts from the CLI (`maxrouter accounts add gemma
--label Work`, `maxrouter accounts list`, `rename`, `enable`,
`disable`, `set-active`, `remove --confirm --keep-profile|
--delete-profile`) or MCP (`maxrouter_accounts`), then connect the
named account with `maxrouter connect <site> --account <slot>`
(`--google` for manual Google where offered, `--cookies` for an
own-site cookie file) or from its own host entry
(`MaxRouter · <Site> · <Label>` in Magpie, OpenCode 2.x and
DeepSeek Harness; restart the host after adding so the entry
appears). Both connect
methods run on that account's isolated profile only, and another
account's credential never serves its entry. Doctor/status name
the account label and the exact next step per account, and never
show an email address or cookie value. See
[docs/ACCOUNTS.md](docs/ACCOUNTS.md). Magpie gets
the same per-account entries through predeclared slot exports
(eight sites x slots 2–5): absent or disabled slots register
nothing, present slots bind that account; restart Magpie after
adding an account. Once an account registry exists, the legacy
slot-1 entry registers only while slot 1 is enabled — disabling,
removing or never creating slot 1 for a site registers no legacy
entry for it (a legacy-only install with no registry is unchanged);
add or enable slot 1 and restart the host to get it back. OpenCode 1.x gets none of these entries: its
installed 1.19.6 loader does not register named exports and no
1.x shim is shipped (see the host entry points above).
Likewise the one-browser/one-window-per-site model in
[docs/ONE-BROWSER.md](docs/ONE-BROWSER.md) is implemented and tested,
and runtime context acquisition is planner-gated (one open profile
per site, bounded open site windows with idle eviction, switch
blocked by live work, idle window cleanup); the account-card tab,
in-window tab caps and doctor/status wiring are still integration
work.

## Model tests

The host **Test models** probes below are the existing keyless fresh-start
probes. The tiered L0–L5 protocol described above is separate and wired
through the harness/MCP `maxrouter_model_test` tool (dispatch-free to L1 by
default; L2+ sends probe turns only on explicit opt-in). A model holds an
L-tier claim only from a completed, unexpired run for its exact identity;
discovery alone claims no tier, and `tool_call` is advertised only at
validated L4+. No live model is claimed at any tier by this document.

**Test models** probes run on bounded parallel tabs (up to 4) inside the
plugin's own isolated browser window — a new tab in that same browser, never
your everyday Chrome or profile — so slow generation cannot burn queued
probes' host timeouts before dispatch. Each probe selects its exact model,
sends once, and waits for completion on its own tab. Pressing Test again
starts fresh probes instead of failing. Keep the plugin browser window open
during tests. If the connected tab closes but a completed or provably
undispatched warm probe remains on the same site in that isolated profile, the
plugin may promote that existing tab as its anchor; it never opens a replacement
window for this recovery. With no safe same-origin tab, reconnect first — the
plugin reports `BROWSER_SESSION_TAB_CLOSED` instead of silently relaunching.
Uncertain-turn evidence tabs are never promoted or replayed.

## Conversations

Each local conversation gets a scoped, stable ID. Its tab is reused only for
exact history/model/account continuations; only the new turn is sent, so an
agent session keeps its memory in the same chat instead of opening a new chat
per request. Keyed/agent turns stay serial on their conversation tab; only
keyless fresh-start probes (model tests) use parallel tabs. Uncertain turns are never replayed, a
submitted message is never auto-retried, and the selected model is never
silently changed. Keyed/agent turns also persist a durable hash-only
checkpoint (including a bounded internal-phase marker for chunk-ack/repair
turns), so after a host restart the exact presented history can be verified
and a landed internal ack/repair answer fails closed instead of being served
as the final answer or resent; a checkpoint never resurrects a website
thread or tab. A checkpoint that expires while its dispatch outcome is
still unrecorded (dispatch-pending or dispatched-uncertain) fails closed
with `BROWSER_CHECKPOINT_EXPIRED` after a restart instead of being skipped
for a fresh resend, a checkpoint load failure during the restart scan is
surfaced rather than cached as absent, and explicitly closing a
conversation retains a dispatch-pending checkpoint like a
dispatched-uncertain one. Details: [docs/SESSIONS.md](docs/SESSIONS.md).
A reconciler
that times out waiting in its scope's reconcile queue releases its queue
slot, so the next reconciler proceeds in order once the holder settles
instead of queueing behind a dead slot forever; nothing is dispatched by
the timed-out waiter. Likewise, when a human-challenge pause expires or
aborts, or a re-login pause reports its resumable error, the live
in-memory paused flag is cleared — the profile does not stay busy forever —
while the durable paused checkpoint keeps the exact resume state.
Residual limits, stated plainly: the checkpoint identity
hashes are unsalted SHA-256, so a low-entropy input (an agent label, a
short plan label) is dictionary-reversible by anyone who can read the
checkpoint file; the model ID and workspace branch are plaintext; and
the integrity hash is unkeyed, so it detects corruption, not a local
attacker who recomputes it. Treat the checkpoint directory as sensitive
local state, though it holds no session credential. Details:
[docs/SESSIONS.md](docs/SESSIONS.md) and [SECURITY.md](SECURITY.md).

## CAPTCHA behaviour

The plugin **never solves or bypasses a CAPTCHA** or any anti-bot check. If a
site shows one, the plugin detects it, pauses with a precise
`BROWSER_CAPTCHA_REQUIRED` diagnostic, and waits: you solve it in the
already-open browser window (usually a few seconds). A pre-dispatch pause
resumes in-call once the challenge clears; a durable keyed/agent turn that
paused at its checkpoint instead reports a resumable stall and continues
only when you send the same turn again in the same session — it is never
resent automatically. Nothing is dispatched while a challenge is
present, and a persistent challenge fails precisely instead of stalling.

## Configuration

Optional `~/.local/share/maxrouter/config/browser.json` (or
`MAXROUTER_CONFIG_DIR`). Only the eight fixed site IDs are allowed; options
are restricted to `selectors`, `channel`, `executablePath`, `timeoutMs`,
`turnTimeoutMs`, `maxConversations`, `conversationIdleMs`, `captchaWaitMs`, `toolOptIns`, `existingBrowser` (absent/true = the default:
tab in your already-open Chrome/Edge via the extension, background
discovery after manual sign-in, no Confirm tab; discovery/chat wired
for Duck.ai/Gemma/Arena/DeepSeek, the other four open their tab and
fail closed; explicit false = isolated profile opt-in, a second
Chrome window; see [docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md)) and
(Arena only) `catalogueScope` — exactly
`{"mode":"Chat","modality":"Text"}` or `{"mode":"Chat","modality":"Code"}`;
any other site or shape fails closed, and scope alone never enables
Arena chat. The same options may be passed as OpenCode plugin
options (one flat object for every site, a per-site map, or a mix of
shared flat keys with per-site overrides); a mistyped plugin-options
shape — a non-object options value, a per-site non-object, or a
non-boolean `existingBrowser` — fails `INVALID_BROWSER_OPTIONS`
naming the field (never echoing its value) instead of silently
taking the default mode. With no custom selector map it only narrows the candidate
driver to one modality (structural validation still decides), and with
a custom map that map must still be complete. Browser choice per site:
no choice uses Google Chrome by default (Edge fallback only when Chrome
is missing); `"channel": "msedge"` selects Microsoft Edge explicitly
(exactly `msedge`, not `edge`; a standard Edge install needs no
`executablePath`), `"channel": "chrome"` Google Chrome and
`"channel": "chromium"` bundled Chromium. An explicit channel is never
silently substituted — `doctor` warns when that browser is not found —
and an absolute `executablePath` to a trusted local binary overrides
`channel` when both are set. There is no configurable upstream
URL, key, headers, proxy or solver: a system proxy/TLS/DNS failure
surfaces as a precise `BROWSER_NETWORK_*` code with local-network
guidance (docs/DIAGNOSTICS.md), never with the raw browser error, and
is never retried, rotated or bypassed automatically. Config trust is enforced at read time
for both the current and legacy `browser.json`: a symlinked file/directory,
another owner's file, or a world-writable file/directory is refused with
`BROWSER_CONFIG_UNTRUSTED` and nothing from it is honored (no path or value
is echoed); group-writable config is honored but warned about by `doctor`,
and a foreign-owned or world-writable `executablePath` target — or a
writable parent directory that could swap it, including the resolved
target's parent behind a link — is refused instead of run. On Windows
that executable check reads the real ACLs of the target and both
parents (mode bits do not describe ACLs there): a target or parent
writable by other users, or owned by another user, is refused, and an
ACL that cannot be verified warns in `doctor` as `acl-unverified`
instead of being claimed trusted. The probe reads the ACL through
.NET `File`/`Directory.GetAccessControl` directly — never the
`Get-Acl` cmdlet, which the spawned `powershell.exe` on
windows-latest did not have (`CommandNotFoundException` at the
get-acl stage) — and reads SIDs directly
from .NET (`GetOwner`/`GetAccessRules` with `SecurityIdentifier`;
account-name translation only as an in-script last resort if those
calls throw on a given host), travels as an encoded command to
the absolute SystemRoot `powershell.exe`, parses the paths JSON
assignment-first (Windows PowerShell 5.1 `ConvertFrom-Json` returns
a top-level array as one object, so wrapping the pipeline in `@()`
nests it and no entry ever matches), treats a probe result with
zero entries matching a wanted path as a probe failure rather than
a verdict, and falls back to
`icacls` grant parsing when PowerShell cannot run or matches
nothing — real `icacls` output (simple rights outside the
parentheses, well-known identities by name such as `Everyone`)
is parsed with those names mapped to their SIDs, so the fallback
can prove a broad writable-by-others grant but never claims a
clean ACL, so it stays `acl-unverified` alongside any proven
grant. Probe diagnostics name the failure kind and entry-shape
summary (including per-entry PowerShell error stage/kind, never
paths or exception messages) so a failing runner is identified
from one log line. Extended-length `\\?\` paths from realpath resolution are
probed in plain form, since the ACL probe/`icacls` reject that prefix
and would otherwise report a clean ACL as unverified; doctor's
per-site check also carries the warning whenever trust is
warning-level (`group-writable`/`acl-unverified`), never a silent
ok beside the permissions warning. Config/profile/checkpoint ACLs are
still not set or verified on Windows (symlinked config files and
directories still are refused), so keep the config owner-only
yourself. Hardlinked bug-monitor/diagnostics files are likewise
refused on every platform, Windows included, via the NTFS link count. See
[examples/browser.json](examples/browser.json) and
[docs/BROWSER-MAPPING.md](docs/BROWSER-MAPPING.md).

**Turn deadline and buffered streaming.** One host turn has one total
active budget: `turnTimeoutMs` (default: `timeoutMs`, 120 s) covers
queueing, preparation, catalogue/model selection and every internal
repair/chunk send together — each send gets only the remaining time,
never a fresh budget. A visible human CAPTCHA pause is credited on
top, up to `captchaWaitMs` (default 300 s) **in total per turn**:
flapping, a second pause, or a repair send hitting a new challenge
draws from the same pool and cannot extend the deadline indefinitely.
Queue waits (profile serial queue, probe lane, conversation claim,
dispatch gate) are time-capped; expired queued work is removed and
never dispatches later (`BROWSER_QUEUE_TIMEOUT`). Deadline expiry
before dispatch (queue, preparation, repair/chunk gate) is a precise
`BROWSER_HOST_TURN_TIMEOUT` and nothing was sent. Preparation bounds
(composer settle, trial click, fill) are capped by the remaining
budget, and an expired budget at the composer-fill boundary rechecks
the page gate first: a visible challenge, login wall or duplicated
composer fails with its precise gate code and zero dispatch, never
masked as a generic host timeout on a slow machine; expiry during
generation observation is the precise `BROWSER_RESPONSE_TIMEOUT`
stall diagnostic (shape, diagnosis, counts), with the expired shared
budget noted on the same error. Either way a dispatched turn is
uncertain, is never resent, and is reconciled from tab evidence.
There is no token streaming: the host sees silence until the proven
final answer arrives as one buffered
chunk (`x-maxrouter-streaming: buffered`,
`x-maxrouter-native-streaming: false`), and without an explicit
terminal marker on the site a long text-silence window must hold
before an answer may be read as final, so a burst pause is not a
completion.

## Diagnostics, bug monitor and local paths

All bug-hunter/monitor output for **all eight sites** lives in **one
single folder** under the new MaxRouter root — nothing bug/log-related
is written anywhere else:

```text
~/.local/share/maxrouter/bug-monitor/
Windows: %USERPROFILE%\.local\share\maxrouter\bug-monitor\
```

| File in `bug-monitor/` | Contents |
| --- | --- |
| `maxrouter-bugs.jsonl` | The one canonical bug-monitor timeline for all sites (bounded, allowlist-only particles: site, operation, stage, outcome, cause, next action, retry/resend safety; never prompt/reply content, cookies, tokens, passwords, URLs or error messages) |
| `maxrouter-bugs-summary.json` | Derived summary of the same timeline (totals, tallies, latest per site, per-site verdicts, self-test state) |
| `maxrouter-bug-bundle.json` | The one shareable support bundle: summary with per-site verdicts + retained events + environment fingerprint + copy-paste report + per-site diagnostics + site status + version/commit, allowlist-only |
| `<site>.jsonl` (for example `duckai.jsonl`, `arena.jsonl`) | Per-site structural diagnostics log (counts/enums only) |

Local paths at a glance (defaults; `MAXROUTER_BROWSER_DIR` /
`MAXROUTER_CONFIG_DIR` pin their roots; the pre-rename `MULTIVERSE_*`
env aliases are deleted and ignored):

| What | Path |
| --- | --- |
| Browser profiles, checkpoints, accounts | `~/.local/share/maxrouter/browser/` |
| Bug monitor, diagnostics, bundle | `~/.local/share/maxrouter/bug-monitor/` |
| Configuration (`browser.json`, connections) | `~/.local/share/maxrouter/config/` (legacy `~/.config/opencode-multiverse-auth/` is dual-read, writes go to the new directory) |

**Migration from old paths (automatic, one time).** A legacy-only
`~/.local/share/opencode-multiverse-auth/browser/` root migrates to
`~/.local/share/maxrouter/browser/` by rename on the first profile
use, bug-monitor write/export, diagnostics write, `bugs`/`doctor`
run, or bug-bundle write, so signed-in profiles and sessions move
with it. Every old diagnostics folder — legacy
`opencode-multiverse-auth/browser/diagnostics/` and
`maxrouter/browser/diagnostics/` — then moves into
`maxrouter/bug-monitor/`, is verified file by file (JSONL timelines
merge by append, nothing is lost), and the old folders are deleted.
Browser profiles, cookies and sessions are never deleted by bug-file
migration. Migration never runs under a running isolated browser:
it reports `BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING`, leaves the
legacy root authoritative and untouched, and retries on the next
run — close the isolated browser windows and Magpie, then run
doctor again. Other precise states:
`BROWSER_PROFILE_MIGRATION_IN_PROGRESS`,
`BROWSER_PROFILE_MIGRATION_FAILED`,
`UNSAFE_BROWSER_PROFILE_DIRECTORY` (symlinked/foreign-owned root,
refused and left in place). An env-pinned root is never migrated
(a pin ending in `browser` still gets the sibling `bug-monitor/`
folder). Doctor's `profile-root` check names the active root and
migration state; doctor output never echoes local paths.

**Display and copy the bugs.** With Node and a checkout:

```sh
node bin/maxrouter.mjs doctor                 # includes profile-root + bug-monitor totals
node bin/maxrouter.mjs bugs                   # bug-monitor path + summary
node bin/maxrouter.mjs bugs timeline --limit 50
node bin/maxrouter.mjs bugs --site arena      # per-site view of the one timeline
node bin/maxrouter.mjs bugs export            # rewrite summary JSON
node bin/maxrouter.mjs bugs bundle            # write maxrouter-bug-bundle.json, print its path
node bin/maxrouter.mjs bugs bundle --out <path>
node bin/maxrouter.mjs inspect duckai
```

`doctor` also reports each site's map state with precise codes,
including a per-site `mappingReport` derived from the declared
`SITE_SURFACES` inventory, so missing surfaces are named rather than
implied. `inspect` opens a temporary isolated profile for selector
mapping and deletes it on exit; never use real conversations while
mapping. Full detail: [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md) and
[docs/BUG-BUNDLE.md](docs/BUG-BUNDLE.md).

**Per-site verdicts: why, where, what next (no guessing).** Every
failure particle carries `detail.rootCause`, a closed-enum
`detail.causeChain` (outer stage, exact `innerStage` control,
rejected `validationField`/`identityField`, observed `authState`,
`quotaGate`, gate, and `dispatchedState`
dispatched/not-dispatched/unknown for never-resend clarity), and
`detail.evidence`: which evidence fields are present/missing and the
one action that completes evidence (`run-connect-once`,
`sign-in-then-connect`, `reload-tab-then-connect`,
`open-browser-then-connect`, `send-bug-bundle`). The summary, bundle
and doctor derive one **verdict per site** for all eight sites:
`working`, `blocked-login`, `blocked-layout`, `blocked-catalogue`,
`bridge-down`, `unsupported-by-design`,
`blocked-human-verification`, `blocked-terms`, `blocked-network`,
`blocked-uncertain`, `blocked-quota`, `blocked-owner-choice`,
`blocked-launch`, `blocked-timeout`, `cancelled`, `blocked-other`,
or `unknown-no-evidence`
(nothing recorded yet; next step is always `run-connect-once`).
`working` requires a chat-level success with no later unresolved
failure — a succeeded sub-particle (launch, tab, discovery,
composer) never masks a chat failure — and a user cancellation is
its own neutral `cancelled` state, never blocked or broke.
Each verdict names last success, last failure with its cause chain,
failure streak (dedupe repeats counted), `workedBefore`/`brokeAt`
regression flags, `newCauseSinceLastSuccess`, first-seen vs repeat
count for the latest failure, and the single exact next step.

```sh
node bin/maxrouter.mjs bugs report     # compact copy-paste verdict block
node bin/maxrouter.mjs bugs report --json
node bin/maxrouter.mjs bugs self-test  # prove recording works end to end
```

`bugs report` prints one line per site (state, exact next step,
streak, last success/failure, root cause, stage/inner stage,
dispatched state, evidence completeness), top causes, environment
and integrity. Copy it straight into a support message. On Windows
PowerShell, copy it to the clipboard with:

```powershell
node bin\maxrouter.mjs bugs report | Set-Clipboard
```

No Node? The `maxrouter_bug_bundle` MCP tool returns the same report
block plus verdicts and the environment fingerprint (MaxRouter,
extension and host versions with skew verdict, runtime, platform,
browser kind, root kind, bug-monitor folder state, recording on/off,
event counts and integrity) alongside the bundle path. Doctor's
`bug-monitor-health` check reports folder writability, last-event
age, summary/timeline consistency (`summaryState`: consistent,
absent-empty, missing, stale, oversized, untrusted, invalid or
unreadable, from a bounded symlink-refusing read), timeline
integrity issues by name (dropped/oversized lines, duplicate,
missing or out-of-order sequence, started-without-terminal) and
self-test state, warning whenever any of them is corrupt; doctor also
prints one verdict line per site with recorded evidence.
`bugs self-test` appends one marked synthetic particle and reads it
back; it is excluded from verdicts and failure/success stats.

**No Node, no clone folder (Magpie-only install).** The CLI above is
unreachable when Node is not on PATH, so ask the host or agent to
call the **`maxrouter_bug_bundle`** MCP tool: it migrates old paths first when it safely
can, writes `maxrouter-bug-bundle.json` into `bug-monitor/`, and
returns the exact local path plus totals and the plain next step.
Send only that one file for support; it contains no cookies, tokens,
passwords, prompt/reply text, URLs or local paths, and nothing is
uploaded automatically. To copy the raw monitor files by hand on
Windows instead:

```powershell
Copy-Item "$env:USERPROFILE\.local\share\maxrouter\bug-monitor\maxrouter-bugs.jsonl", "$env:USERPROFILE\.local\share\maxrouter\bug-monitor\maxrouter-bugs-summary.json" "$env:USERPROFILE\Desktop\"
```

Arena failures are recorded automatically in the same canonical
timeline — structured site/step/section/model-label/timing/
error-class/page-fingerprint/outcome events for connect, Google-path,
cookie, inspector, routing and section-switch stages, for example a
Cloudflare HTTP 403 before Continue with Google. Send the bundle (or
the JSONL complete) with an Arena bug report.

## Uninstall (complete removal)

Everything MaxRouter owns on disk lives under the **one root folder**
`~/.local/share/maxrouter/` (Windows
`%USERPROFILE%\.local\share\maxrouter\`): `browser/` (isolated
profiles, checkpoints, accounts), `bug-monitor/` (all bug output),
and `config/` (browser.json, connections, native-host manifest,
wrapper and token, updates). Deleting that folder removes all of it.

Three manual steps remain outside the folder:

1. **Remove Chrome/Edge's own extension registration** — it lives in
   the browser profile; only you can remove the extension in
   `chrome://extensions` (`edge://extensions` on Edge).
2. **Remove the Magpie/OpenCode plugin registration** in the host's
   own config (and any extracted package/clone folder).
3. **Restart Chrome/Edge once.**

The native-messaging registration also lives outside the folder, in
the browser's own location — the Windows registry key
`HKCU\SOFTWARE\Google\Chrome\NativeMessagingHosts\com.maxrouter.browser`
(Edge: `HKCU\SOFTWARE\Microsoft\Edge\NativeMessagingHosts\com.maxrouter.browser`),
or on Linux/macOS the manifest copy in the browser's
`NativeMessagingHosts` folder. Uninstall deletes these for you, so
they are not one of the three manual steps.

Uninstall path (dry run by default; `--confirm` deletes):

```sh
node bin/maxrouter.mjs uninstall            # print the exact plan
node bin/maxrouter.mjs uninstall --confirm  # delete root + legacy/previous folders + manifest copies + registry keys
```

No Node on Windows? Use the shipped PowerShell script instead:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-windows.ps1          # dry run
powershell -ExecutionPolicy Bypass -File scripts\uninstall-windows.ps1 -Confirm # delete
```

Both remove `~/.local/share/maxrouter/`, the legacy
`~/.local/share/opencode-multiverse-auth/`, and the previous config
folders `~/.config/maxrouter/` and
`~/.config/opencode-multiverse-auth/` when present, plus the
registry keys / manifest copies above, then name the three manual steps:
remove the extension, remove the Magpie/OpenCode plugin (and any
extracted package/clone folder), restart Chrome/Edge once. A
symlinked target is refused and named, never deleted through.
Uninstall does not revoke any website's server-side session.

Env-pinned folders are part of the plan: when
`MAXROUTER_BROWSER_DIR` or `MAXROUTER_CONFIG_DIR` pin the profile or
config root outside the one root folder, the dry run lists those
exact pinned folders labelled with the variable that pins them
(including the `bug-monitor/` sibling of a pinned `.../browser`
root), and `--confirm` / `-Confirm` deletes them too — a pinned
profile or config folder never survives an "uninstall complete". A
pin is safety-confined before it enters the plan: it must be an
absolute path (on Windows a fully qualified drive or UNC path —
relative, drive-relative and driveless rooted values such as
`\mr\browser` are refused, because they resolve against the current
drive/directory) at least two folders below the filesystem root, never
the home folder itself and never a parent of home or of a default
MaxRouter folder; an unsafe pin is refused by name and nothing is
deleted. Every target is validated (folder, not a symlink/junction)
before anything is deleted, so a bad target cannot leave a
half-deleted install. On Windows the home folder is always
`%USERPROFILE%` (a stray `HOME` from Git Bash/MSYS is ignored, the
same canonical rule profiles, bug-monitor, config and setup use),
an empty `USERPROFILE` is refused instead of becoming a
drive-rooted delete, and a registry key is only reported removed
when `reg.exe` actually succeeded — an absent key is reported
already absent, any other `reg.exe` failure stops the uninstall
with a nonzero exit before any folder is deleted.

## Testing

The plugin ships with a **bug-hunter layer** that runs in `npm test`:
seeded invariant/fuzz batteries over every parser, validator and state
machine, end-to-end host-path contracts
(Magpie → provider → validation → routing → browser seam → response shape),
and agent-coding scenarios (very large code payloads, hundreds of parameters,
long code answers, multi-turn exactness), deterministic and fast.
(Exact case/test totals change as the suite grows; run `npm test`.) Intercepted-Chromium fixtures
(`npm run test:browser`) prove the browser layer against synthetic site UIs,
including async New Chat transitions, stalls, mid-sequence tab closure, model
drift and CAPTCHA pause/resume. Fixture evidence is never presented as live
acceptance.
**Historical counts (2026-12-20, v0.2 integration checkpoint — superseded, not current totals):** at that checkpoint build/typecheck passed and `npm test` reported 1348 passed, 3 skipped, 0 failed; doctor reported 2/7 ready. The suite has grown since; do not quote these as current counts — run `npm test` for the present total.
Acceptance scripts: `npm run acceptance:opencode`
(`scripts/opencode-acceptance.mjs`, real installed OpenCode against a
scripted site-model double in a throwaway package copy — host contract only,
no live website; `--load-only` reports model/tool checks as SKIP) and
`node scripts/dsh-acceptance.mjs` (offline overlay/route-gate checks; a run
with SKIPs is never installed-DSH acceptance, and `--strict` fails on SKIP).
Neither script is live-site or installed-host acceptance for a real model.
The smoke checks (`examples/smoke.mjs`, `scripts/package-smoke.mjs`) run
against a fresh scratch `MAXROUTER_CONFIG_DIR`, never the operator's real
account registry, and package-smoke writes its type-check file only into a
unique temporary directory inside the consumer, never over an existing
consumer file. On Windows, acceptance scripts spawn `.cmd`/`.bat` host
shims through cmd.exe with every token quoted (paths/arguments with spaces
or `&` stay one argument); a token containing a quote, percent sign, or
newline is refused precisely instead of being mangled. The MCP stdio
server registers its SIGINT/SIGTERM/stdin-close handlers before harness
creation and accepts one message up to 8 MiB (full resent history plus
tool schemas can exceed 1 MiB legitimately); an over-cap message closes
it with `MCP_MESSAGE_TOO_LARGE` on stderr, nothing dispatched. The DSH
adapter's positive tool-evidence cache lasts 60 seconds at most, so a
revoked opt-in is seen by the next gate check after that window, and
gate/resolve waits stop promptly on host abort without leaking abort
listeners. Dependabot watches both GitHub Actions and npm dependencies.
Live status per site is recorded honestly in
[docs/READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md). See [docs/TESTING.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/TESTING.md).
Conditional test skips are budgeted exactly
(`test/skip-budget.test.mjs`): a new skip, or a removed one, must
update the audited inventory in the same change, and unconditional
skip/only/todo is refused. The DSH adapter contract tests skip in
the unit matrix only for the exact absence of the pinned
`@deepseek-ai` packages; the DSH CI job installs them, sets
`MAXROUTER_REQUIRE_DSH_ADAPTER=1` and runs those files, and any
other import failure is red.
Awaited bound timers stay ref'd (`test/browser/unref-sweep.test.mjs`):
an `unref`'d bound lets the event loop drain while the awaited
promise is still unsettled, so only background intervals whose work
is not awaited (lock heartbeats, the idle reaper) may `unref`.
Release-gate decision (recorded 2026-12-24, owner to revisit): a
release requires the 22 checks in `scripts/release-ci-gate.mjs`
(unit matrix, both dependency audits at high+, DSH adapter types,
both tarball smokes, Windows Chromium smoke, 12 Chromium shards)
green on the exact tagged commit. CodeQL (`analyze`), the PR-only
dependency-review workflow (moderate+, native step var-gated), the
docs gate and the Windows PowerShell scripts job are deliberately
**not** in that required set yet: dependency-review does not run
on main pushes, so requiring it would make every main commit
unreleasable, and the scripts job must first prove itself green on
main before it can gate a release. The accepted consequence, stated
plainly: a moderate-severity advisory or a CodeQL alert does not
by itself block a release today; the high+ audits on PRs and main
pushes do. Promoting any of these into the required set is a
separate owner decision, recorded here when taken.

## Deliberate limits

- The websites do not provide native function calling or token streaming.
  OpenCode 2.x has an experimental, sequential marker bridge that maps a
  requested host tool into a standard `tool_calls` response; it never runs
  local tools inside the plugin. The website model must follow the exact
  marker protocol, and the host remains responsible for schema validation,
  permissions and execution. Buffered SSE is compatibility output, not
  token-by-token website streaming.
- No automatic retry of a submitted message, no failover to another provider,
  no silent model substitution.
- A layout change fails closed with a diagnostic and requires reviewed
  selector updates; incomplete maps are never bypassed.
- Catalogue evidence is bounded and identity-exact: rendered, parsed and
  second-read row lists past the reviewed 2000-row bound are incomplete,
  and a parsed row claiming a name, router/named kind or scope must match
  the rendered row with that value, not the value alone. Evaluator
  verdicts never throw on a display-spoofing (bidi/control) label and
  never echo an untrusted field name.
- Google may refuse an automation-controlled browser; that restriction is
  not bypassed.

## Documentation

- [OpenCode provider plugin and MCP setup](docs/INSTALL-OPENCODE.md)
- [Install in Magpie](docs/INSTALL-MAGPIE.md)
- [Clean install and live proof on the owner's Windows](docs/LIVE-PROOF.md)
- [Quick start](docs/QUICKSTART.md)
- [Existing-browser mode: tab in your already-open Chrome/Edge](docs/EXISTING-BROWSER.md)
- [Readiness and live evidence](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md)
- [Browser mapping guide](docs/BROWSER-MAPPING.md)
- [Arena public catalogue and local read-only menu inspector](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md)
- [Sessions and conversation IDs](docs/SESSIONS.md)
- [Multiple accounts per site](docs/ACCOUNTS.md)
- [One browser, one window per site](docs/ONE-BROWSER.md)
- [Testing and the bug-hunter layer](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/TESTING.md)
- [Seven-site completion audit](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/SEVEN-SITE-COMPLETION-AUDIT.md) (historical, pre-DeepSeek)
- [DeepSeek Chat: toggle modes, login wall, Terms/quota/privacy risk, owner sign-in step](docs/DEEPSEEK-CHAT.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
