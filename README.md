# MaxRouter — eight-site browser bridge for Magpie / OpenCode

**Current version: 0.8** (latest release: 0.8) · Browser-only · No API keys · No direct-HTTP fallback

MaxRouter connects Magpie / OpenCode to eight AI chat websites through a
**tab in your already-open Chrome/Edge** (the normal/default path since
0.7: one-time extension setup, then Connect opens or focuses the site
tab in that same browser — never a second Chrome window/profile, and
no MaxRouter Confirm tab. The extension never runs in an incognito
window (`incognito: "not_allowed"` in its manifest) and its site tab is
created only in a regular window — with only an incognito window open,
Connect refuses precisely at inner stage `tab-incognito-window` (next
step: open a regular browser window) instead of signing in as a guest
session whose history would evaporate (bug-hunt cycle 84). You sign in manually in the site tab,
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
| Arena | Sign-in | Candidate structural driver (Chat+Text/Code): role/accessible-name locators from signed-in evidence, enabled only when every locator validates uniquely on the current signed-in page; ambiguity/drift/Terms/challenge fail closed with zero dispatch; fresh and continuation answers require dispatch-bound evidence (busy/streaming beside both identity pins, or prompt echo beside busy/streaming on the exact answering composer+URL pair — a single pin, matching history/attribution, or a cleared composer on a continuation never suffices, cycles 67/73); aborts during the challenge pause or post-dispatch completion wait and origin drift surface promptly with exact stage/next step instead of hanging to the deadline/challenge pool (cycle 73). `liveChatVerified=false` — live plugin proof pending owner sign-in in the isolated browser (signed-in Arena in a separate cloud browser is not plugin proof) |
| DeepSeek Chat | Sign-in, no guest | Structural driver ready: no model selector, four DeepThink/Search toggle modes listed only on the signed-in plugin-profile surface, zero modes signed-out. Website reply + follow-up proven in cloud browser 2026-12-21; plugin live proof pending owner manual sign-in. Terms bar robot/automatic capture-copying, free chat has an unpublished daily quota (never unlimited), data stored/processed in China; explicit opt-in at owner account risk; see [docs/DEEPSEEK-CHAT.md](docs/DEEPSEEK-CHAT.md). Existing-browser discovery/chat use a proven composer send shape (role=button row, named attachment, "Message is empty" send tooltip, third row icon tolerated) with exact inner-stage sub-causes instead of the former exactly-two-unnamed-buttons proof that failed every live attempt (2026-12-25); an unnamed Stop/voice icon in the send position is never proven Send (identity tokens/square glyph, `deepseek-send-stop`/`deepseek-send-voice`) and busy reads named-Stop/aria-busy/progressbar/status proof beyond animation, while a generic/Arena Send under an ancestor `aria-disabled`/`inert`/`aria-hidden` subtree reads disabled and is never clicked (cycle 86); fresh and continuation answers require dispatch-bound prompt-echo/thread-bound busy evidence and a fresh turn pins the opaque URL key before the Send click (cycle 66), Send/toggle/New chat clicks require an unobstructed hit proof, non-send surface reads are bounded/abort-aware, and answer stability covers the post-scan interval with a confirm re-sample (cycle 53); the exact https://chat.deepseek.com origin is verified before any fill/click (foreign origin fails closed not-dispatched at origin-mismatch), fresh-chat refuses to destroy a non-empty user draft, the Send click is bounded with dispatch-unknown timeout classification, and turn-state inspection reports login/Terms/challenge/ambiguous gates exactly instead of clean idle (cycle 56) |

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

For an optional local inspection of your own Arena account, run `npm run inspect:arena` from the package checkout. It opens a fresh isolated browser so you can sign in manually and open Arena's Mode, Modality or Model menu yourself. Capture each surface with `view direct`, `view text`, `view side`, `view agent`, `view code`, `view image`, `view video` or `view search`; these are one-shot navigations, and any HTTP 429, challenge or access error is a stop condition with no retry. `summary` then prints a per-surface inventory and a deduplicated label index across the latest capture for each surface. Earlier captures remain in the history but are not merged into the current catalogue, because Arena's menu changes between views/sessions. `clear` resets the in-memory captures. The inspector only reads visible menu labels/states; it never clicks, selects, sends, uploads, reads chat text, or exports credentials/cookies. Its temporary profile is removed on exit. This gathers UI catalogue evidence only and has **not yet been proven on the owner's machine** — it is separate from the candidate structural driver above, which still needs live plugin proof with the owner's sign-in in the isolated browser. It does not make Arena chat-ready, reveal backend IDs, or turn Agent Mode's hidden orchestrator into a selectable model. For the full owner procedure — manual sign-in capture for Chat + Text, Chat + Code and Side-by-Side, the L0–L5 evidence bar, `MaxRouter` label proof, 403/429/challenge stop rules, and what evidence to send or never send — follow [docs/ARENA-RUNBOOK.md](docs/ARENA-RUNBOOK.md). Token harvesting, cookie forwarding and direct internal-API (arena2api-style) access are rejected there and by project policy; Arena's candidate driver stays fail-closed on any ambiguity/drift/Terms/challenge with `liveChatVerified=false` until live plugin evidence exists. Its picker catalogue is complete only when collected rows satisfy any `aria-setsize` proof within a 512-row bound (missing rows are incomplete, never complete at a scroll bottom); a Send-click evaluate failure after dispatch is claimed is recorded uncertain and never resent; the driver's own exact-selection picker search is cleared on every exit and observation dialogs are closed on success and on throw, so neither wedges later discovery; and Arena observations must report every boolean explicitly, since a missing boolean is unknown evidence, never default-clear. The Arena driver honors the shared runtime turn contract: the host deadline bounds preparation and observation (invalid/NaN timeout values clamp to finite windows, never an unbounded loop), every page evaluate is capped by the remaining budget or abort (mutating evaluates carry that bound into the page and refuse stale instead of clicking or filling after a not-dispatched timeout verdict; dialog cleanup never sends Escape over a Terms, challenge or login gate and bounds the press itself; an ambiguous Like scope fails the snapshot closed at `answer-count` instead of under-counting answers; oversized picker names fail closed under a linear label scan), a challenge after submit pauses bounded for the human under `captchaPause`/`onChallenge` and then resumes observation without resending, and `onDispatch` fires once the Send click settles. A virtualized picker row proven by collection is scrolled back into the rendered window before clicking; catalogue completeness requires `aria-setsize` proof or a detected scroller proven at its bottom, and dropped identity rows mark the catalogue incomplete instead of complete. Programmatic clicks fail closed on overlay obstruction, clipping, off-viewport, `aria-hidden`, inert or `pointer-events:none` targets, and a composer matching neither reviewed Ask pattern is never used. Coded driver stops keep their exact code, stop kind and next step across the section switcher and its wiring boundary — `ARENA_TERMS_HUMAN_CHOICE_REQUIRED`, `BROWSER_CATALOGUE_INCOMPLETE`/`BROWSER_CATALOGUE_AMBIGUOUS`/`BROWSER_CATALOGUE_EMPTY`, `BROWSER_MODEL_UNAVAILABLE` and `BROWSER_LAYOUT_CHANGED` are never collapsed to `BROWSER_ARENA_SWITCH_UNCERTAIN` (only a failure with no allowlisted code is), and every driver observe/activate/picker-scroll, switch and announce await is time-bounded (`BROWSER_UI_TIMEOUT`/`BROWSER_CANCELLED` on expiry or abort) so a wedged page or announcer fails closed and re-verifies instead of hanging or re-clicking. The human-clearance watch after a 403 polls at its configured interval (an early-returning sleep cannot busy-loop it) and removes its abort listeners on every settle. Awaited bound timers (Arena evaluate cap, host-deadline expiry) are ref'd, never unref'd: with a page evaluate that never settles and no other handle holding the event loop, an unref'd bound lets the process drain with the turn promise still pending instead of rejecting at the bound; each such timer is cleared on settle. At the dispatch boundary the Arena driver re-proves identity after the caller gate: a fresh turn's selected picker row is collected again immediately before the Send click (verify only, never a silent switch back) and a continuation's routed attribution is re-read, so selection/attribution drift during the gate fails closed not-dispatched with the draft left in the composer and an exact identity inner stage; the full surface (challenge, Terms, quota, exact draft, answer count, no mention chip) is re-read after that re-proof. A Terms dialog after the Send click proves non-dispatch only when the exact draft is retained with no new answer and no generation evidence (no Generating text, no enabled Stop, no busy phase seen); retained draft beside generation evidence is recorded uncertain and must not be resent until the Arena tab/thread is checked. Every Arena mutating entry (model selection, catalogue discovery, section activation, picker scrolling, observation dialogs, fresh chat, turn preparation) refuses a live generation, a foreign composer draft or a foreign composer attachment before any click (`conversation-busy` / `composer-draft` / `composer-attachment`, not-dispatched, draft and attachment untouched), and fresh chat waits out a generation before switching section; attachments are detected structurally (remove-attachment control, file input holding files, filename chip, blob/data image preview — counts/kinds only, never the filename) and re-proved atomically at fill and at the Send/New Chat click. The Arena origin is re-proven before every page evaluate and Escape press and atomically inside the page-side evaluate, so a tab that navigates off arena.ai after a snapshot receives no click or fill (`origin-mismatch`, nothing dispatched) instead of leaking the prompt to a foreign site; a duplicated or missing composer, where draft/attachment readings are unproven, refuses every mutating entry and the Send/New Chat click instead of failing open. Arena answer extraction separates table cells, keeps PRE indentation and blank lines verbatim, keeps http(s) link hrefs and image alt text, strips only exact action-bar buttons, and preserves plain Copy/Edit answer lines. Arena busy/generating gates trigger on either signal alone — Generating text or an enabled Stop control — before observation dialogs, New Chat, or dispatch, since either rendering can drift or lag while a generation is live; idle requires both absent. A completed Arena answer landing while the exact prompt draft is still retained in the composer is never served as this turn's answer; it fails ambiguous/do-not-resend at `composer-draft`, since the delivered click plus a completed answer does not prove non-dispatch. A completed Arena answer is served as the routed/selected model's answer only when the landed answer's own model attribution proves that model; a different or missing/unproven attribution fails closed `BROWSER_ARENA_IDENTITY_DRIFT` (`arena-identity-attribution`), dispatched/uncertain and never resent. Arena section derivation is identity-first everywhere (dispatch, exact selection, model-test selection): a Code-identity model is selected and dispatched in the Code section even when a legacy scope alias is absent or stale or the catalogue scope defaults to Text, and a recognised search/image/video/auto modality keeps its own section for the driver's precise explicit-owner-choice refusal instead of collapsing to Text. Picker catalogue collection re-proves its exact scope (empty search, exact pressed filter, Chat mode and section modality, human gate clear) on every scroll window before unioning that window's rows, so a mid-collection scope change never advertises foreign-scope rows as the section catalogue (bug-hunt cycle 84, H83-11). Standalone Arena fresh-chat, exact-selection, catalogue-discovery and section-activation calls accept a caller `signal`/`deadline`/`timeoutMs` and run inside the same turn bounds as a dispatched turn — aborts gate-cancel mutating evaluates and surface as precise staged `BROWSER_CANCELLED` verdicts, deadline expiry as staged `BROWSER_HOST_TURN_TIMEOUT`, both not-dispatched with an exact next step (H83-12). No Arena mode, modality, section, picker or observation control is clicked before a human-gate verdict (challenge, Terms, quota, login, in that priority) on the exact snapshot being clicked from, re-proved on each settle snapshot before the next click, so a gate the human must decide is never clicked around or mutated under (H83-13).

## Install (Magpie)

The repository rename is done (`ali-shortcuts/maxrouter`, formerly
`ali-shortcuts/opencode-multiverse-auth`). The latest published release is **0.8** (released 2026-12-28);
the v0.8 GitHub release carries `maxrouter-0.8.tgz` and the SBOM.
Download `maxrouter-0.8.tgz` from the v0.8 GitHub release, or use
the git-clone route below for the current 0.8 source. Live
Windows proof is still owed after updating to 0.8; no flawless
claim is made.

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
`prepare` script, `scripts/prepare.mjs`: it builds when the
TypeScript compiler is installed, skips the build when a complete
prebuilt `dist/` already ships in a release tarball, and otherwise
fails with the exact cause and next step instead of an opaque
`tsc: not found`). From an extracted release tarball (download
`maxrouter-0.8.tgz` from the v0.8 GitHub release), install its
runtime dependencies first, then add the extracted `package` folder:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\maxrouter-0.8" | Out-Null
tar -xf "$env:USERPROFILE\Downloads\maxrouter-0.8.tgz" -C "$env:USERPROFILE\maxrouter-0.8"
npm install --prefix "$env:USERPROFILE\maxrouter-0.8\package" --omit=dev --ignore-scripts --no-audit --no-fund
magpie plugin add "$env:USERPROFILE\maxrouter-0.8\package"
```

Then restart Magpie.

**One-time extension setup (required for the default tab mode):**
Chrome/Edge cannot silently install an extension, so this is manual
once. Follow the exact Windows steps in
[docs/EXISTING-BROWSER.md](docs/EXISTING-BROWSER.md#install) — either
download the `maxrouter-0.8.tgz` release asset from the v0.8
GitHub release and extract it, or
use a git clone after `npm ci`;
**Load unpacked** that copy's `extension` folder, run the setup script
by full path (`--extension-id` may be omitted: the ID is pinned by
the manifest key, `ibpmmkagcnggbcpcfpabebjlmcnlfebj`, not derived from
the folder path), double-click the generated `.reg` file once, restart
the browser once, then restart Magpie only. Setup validates the Node
executable, the package's non-empty native-host script and the
extension folder (manifest with its pinned key, `manifest_version`
3, `nativeMessaging`/`tabs` permissions, host permissions and
content-script matches for all eight sites, and referenced
background/content/popup files — a manifest missing any connecting
piece is refused by name instead of reporting success) before
writing anything, runs under an exclusive setup lock that appears
atomically complete so a concurrent setup run refuses busy
(`EXISTING_BROWSER_SETUP_BUSY`, inner stage `setup-lock`) instead of
rolling back over the installed bridge, and reclaims an unchanged
empty/corrupt lock past its stale bound (a younger one refuses
naming the lock file and its exact recovery) instead of bricking
later runs, refuses `MAXROUTER_CONFIG_DIR`/`MAXROUTER_BROWSER_DIR` pins uninstall could not remove later (driveless, device/ADS, root, shallow, home, or parent-of-a-default-MaxRouter-folder paths such as `~/.config` — accepting one would tighten that shared parent to owner-only permissions and strand the token where uninstall refuses to delete; inner stage `setup-validate`; bug-hunt cycle 82, H81-3) and embeds accepted pins in the native-host wrapper so the browser-launched host reads the same token/socket, writes each file atomically, and on failure rolls back to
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
merged upgrade bumps the two-number version (0.2 → 0.3 → …) and, once it
passes the release gate, is published as a GitHub release; a merged
upgrade that has not yet passed that gate is not a published release.
If you still have an old 6.x install, remove it once and reinstall
from the string above; after that, Update works normally.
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
  Every MCP failure returns the exact envelope `{error,
  automaticRetry:false, dispatchAttempted, innerStage, nextStep}`:
  `dispatchAttempted` is `true` only for a stamped dispatched turn,
  `false` only when proven not dispatched (validation failures,
  dispatch-free tools/tests, stamped refusals), and `null` when a
  chat/model-test dispatch state is unknown — unknown is never
  reported as `false`, and the next step for a dispatched or
  unknown turn is always inspect-the-tab / do-not-resend. The bug
  monitor merges dispatch evidence the same way (cycle 54): every
  stamp spelling and bag (detail/retry/source states, counts bags,
  contradictory second spellings) is read most-severe-wins, so a
  dispatched or uncertain turn is never recorded not-dispatched
  with retry guidance from a stale claim.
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
  by the guards; it never executes. Model JSON is never silently
  rewritten: duplicate keys, lone surrogates, non-finite numbers
  and any number whose exact value would change when re-serialized
  (unsafe integers in plain, decimal or exponent notation alike)
  are refused. A host schema `pattern` with three or more competing
  flexible quantifiers (`a*a*a*b`, `a?a?a?b`) escalates to the host
  instead of running against model-supplied text; ordinary
  separator-broken patterns (email, version, slug shapes) validate
  locally. An unfilled repair-template placeholder (`<path>`,
  `<count:integer>`) never dispatches at any depth: nested in an
  object or inside an array it repair-loops naming its exact path
  (`config.path`, `items[0]`), while another field's sentinel at
  the top level remains ordinary data (cycle 85). Tool-result
  content parts are fragments of one result and concatenate
  byte-exactly, with no invented newline between parts. A
  compaction record is trusted only when its partition (system
  indices, recent tail, summarized range), after-state bounds,
  transcript framing floors and creation date are all internally
  possible; an impossible record is corrupt at
  `compaction-record-validate` even with recomputed integrity.
- **Inspector/review format tags** are `maxrouter-*`
  (`maxrouter-arena-model-inventory-v1`,
  `maxrouter-arena-menu-snapshot-v1`, `maxrouter-controls-v2`,
  `maxrouter-guest-dom-v1`, `maxrouter-public-ui-review-v1`).
- **Error codes:** brand-neutral `BROWSER_*` / `COOKIE_IMPORT_*`;
  the DeepSeek Harness wrapper prefix is `MAXROUTER_<code>`. A
  precise failure code is never masked as captcha/cancelled by an
  ambient challenge-waiting or host-abort flag (the flag rides
  beside the code); only timing-only or unknown failures take the
  flag's code. A DeepSeek Harness host abort during or after a chat
  turn likewise never reads as a plain cancellation unless the turn
  is proven not dispatched: it surfaces `MAXROUTER_BROWSER_TURN_UNCERTAIN`
  (or the precise coded failure) with its inner stage
  (`host-abort-after-dispatch`, `host-abort-dispatch-unknown` or
  `host-abort-after-completion`), the truthful dispatch state and a
  do-not-resend next step. An empty/whitespace final DeepSeek Harness
  user turn refuses precisely (`MAXROUTER_BROWSER_USER_TURN_REQUIRED`,
  inner stage `request-user-turn`, `dispatchAttempted: false`, nothing
  sent) instead of dropping so the previous user turn is re-dispatched,
  and an unstamped DSH failure whose code can arise at/after dispatch
  reads dispatch-unknown with do-not-resend guidance while proven
  pre-dispatch codes keep their exact guidance (cycle 55). A cancel
  landing during the isolated
  driver's send-click actionability wait or its Enter-recovery
  proof stops before any dispatch and is reported as a proven
  not-dispatched cancellation naming the exact inner stage
  (`send-click` / `send-recovery-trial`), never a late submit and
  never uncertain; likewise, model-picker ownership that cannot be
  proven because tagging the pre-existing rows or reading them back
  failed refuses with `BROWSER_LAYOUT_CHANGED` at `model-picker`
  (close other open menus and retry) instead of listing unowned
  rows as the catalogue. On the OpenCode 2.x face, a loader fetch
  that throws after hand-off (or returns a non-Response) becomes a
  coded 502 dispatch-unknown reply (`dispatch_attempted:null`,
  `inner_stage:"loader-fetch"`, do-not-resend next step), never a
  raw throw a host could retry as a network error. Liveness there
  is per provider: a provider whose setup failed after some hooks
  were already registered, and every provider after dispose,
  refuses exactly through every retained callback (`http.request`,
  the aisdk fetch fallback and sign-in authorize alike:
  `BROWSER_RUNTIME_CLOSED`, `inner_stage:"provider-setup-failed"`
  or `"provider-disposed"`, proven `dispatch_attempted:false`,
  next step named) and never dispatches a website turn — including
  when dispose lands while the loader is still building — while
  healthy sibling providers keep working; and a sign-in
  "success" carrying an empty access/key fails as an empty
  credential instead of being stored with a far-future expiry. A challenge gate whose pages have all closed is
  stale evidence, not a live challenge, for Arena routing and
  error classification alike.
- **Plugin identity:** the OpenCode/Magpie plugin id is `maxrouter`;
  remove any old registration once instead of loading both copies.
  Site provider IDs (`duckai`, `gemma`, ...) are unchanged.

Paths (Windows shown; same layout under the home directory elsewhere).
Everything MaxRouter owns lives under the **one root**
`%USERPROFILE%\.local\share\maxrouter\`:

- Config: `%USERPROFILE%\.local\share\maxrouter\config\`
  (`browser.json`, `connections.json`, native-host manifest/wrapper/
  token, updates); `MAXROUTER_CONFIG_DIR` pins another directory.
  Registry writes (connections, accounts, model-test claims) take a
  single-writer lock that is published atomically complete, so it
  never appears empty/corrupt; a stranded empty/corrupt lock from
  an older build is reclaimed automatically once it is over
  60 minutes old, while a younger or live lock refuses busy with
  the exact inner stage (`registry-lock-held` /
  `registry-lock-corrupt` / `registry-lock-untrusted`) and next
  step instead of bricking later writes.
  The previous `%USERPROFILE%\.config\maxrouter\` and legacy
  `%USERPROFILE%\.config\opencode-multiverse-auth\` folders are
  merged/migrated into the root config on first use and then deleted;
  `browser.json` layers merge per option (the newer file wins only
  the options it sets, so a legacy `existingBrowser: false` is never
  dropped by a newer entry that sets something else).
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
the extension so the popup shows the version actually running.
An apply journal is written before the first install file is
replaced and cleared only after the complete apply verifies (or
a rollback fully restores the prior install), so a crash
mid-apply leaves a mixed install that the check reports as
`SELF_UPDATE_INCOMPLETE_APPLY` at inner stage `update-apply`,
never up-to-date, and Update now repairs it by re-applying the
complete release. An update may keep or narrow the installed
extension's permission-bearing manifest fields (permissions, host
and optional permissions, content-script and web-accessible
matches, `externally_connectable`, content security policy); a
release expanding any of them beyond the current install refuses
as `SELF_UPDATE_PERMISSION_EXPANSION` at inner stage
`package-validate`, naming each added entry, with nothing written
and the previous version intact. Existing-browser setup likewise
requires the extension manifest key to equal the pinned MaxRouter identity
key exactly; a missing or foreign key refuses before any write
at `setup-validate` instead of installing a bridge for an
extension ID that could never connect.
Apply re-proves every target immediately before writing or
deleting it, so a folder swapped for a symlink/junction after
preflight can never redirect a write or removal outside the
install folder, and the check-cache/SBOM state files are written
by temp-file rename that replaces a planted symlink itself
instead of truncating its target. A package whose dynamic
import builds its specifier by concatenating a literal with a
non-literal part is refused before anything is applied (the
closure cannot be proven), and the same closure proof covers
worker-script helper loads (`importScripts`), import-map
entries in shipped pages, and `Worker`/`SharedWorker`
constructor script references: a static form must resolve to
a shipped file, an interpolated template is proven from its
static bound, and a non-literal concatenation refuses with
the previous version intact. Backup pruning deletes only
backups MaxRouter provably created — a foreign `backup-*`
folder in the state directory is never removed.
That reload never kills work in flight: it is deferred until
every accepted site operation (including a chat turn already
dispatched to its tab) has settled with its real verdict, and
new site work arriving while the reload is pending is refused
before dispatch as proven not-dispatched at inner stage
`update-reload` (bug monitor: `conversation-busy`, wait for the
current operation, then retry after the reload) instead of
being queued into a worker about to be replaced or misreported
as a dead tab. A
failed recheck never erases a known available update or its badge.
The popup check is always a forced fresh check: it never joins an
automatic install/startup check still in flight (whose verdict may
be the native host's 6-hour cached result) but queues behind it and
then refetches, so opening the popup cannot report a stale
up-to-date.
An unknown or malformed update state from the native host is
validated at the extension boundary and shown as exact update
status unknown (field, received value, expected states, next
step), never as up to date. Every update failure names its exact
cause and next step in the popup and in the bug monitor
(`update-failed` cause), including
download-refused and apply-timeout (do not click Update again;
reopen the popup). The popup always shows the installed extension
version (from the manifest even when the bridge is down), native
host and client versions, version skew naming all three copies,
bridge connection (if the native host disconnects, queued work is
cancelled not-dispatched and never replayed after reconnect, while
an already-dispatched chat fails dispatch-unknown: do not resend,
check the site tab), per-site tab state (including a stale content
script version left in an open tab), last error with stage/field,
and bug-monitor recording/counts. A mixed-version install is judged
against the newest of package and extension manifest, so a release
between the two halves reads ahead-of-release and never downgrades
the newer half, while the complete release at exactly the newest
half still repairs a stale copy instead of reading up-to-date. An
archive carrying a file and a directory with colliding prefix
paths (in any letter case) refuses at archive validation with
nothing written, so it cannot leave a folder that bricks every
later update, and path identity folds case on Windows and macOS
so a case-only rename is never removed as dropped;
executable files keep their POSIX mode across an update, recorded
removals can only delete shipped package paths (never
`node_modules`, `.git` or user files; recorded root `.d.mts`
type entries are shipped paths and are removed when a release
drops them), and the release SBOM is
parsed and bound to the release version before anything applies.
The release workflow proves the same SBOM shape (CycloneDX,
identity, root component name and version bound to the release,
non-empty components, no absolute local paths or
credential-shaped strings) and that
the release title is exactly the two-number tag before any asset
attaches, so a malformed SBOM or mistitled release fails in CI
instead of on the owner's machine.
Package completeness is proven before any file is touched:
every reference the new version names must resolve inside the
archive, including hash-prefixed package-imports specifiers
through the `imports` map (exact, pattern and conditional
entries) and resolve calls behind grouping parentheses around
the base, the member or an alias; a missing target or an
unprovable parenthesized form refuses the whole package with
the exact problem named and the previous version intact.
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
loads plus the native host's own import closure (including
no-space side-effect imports, comments between the
import/export/from/require keyword and its specifier,
static string-concatenation dynamic imports, the static
parts of template-literal dynamic imports, and every
`require.resolve` / `import.meta.resolve` target: static
string forms, simple aliases included, must resolve inside
the archive, self-reference and `#imports` targets must
resolve through `package.json`, and a dynamic or otherwise
unprovable resolve form refuses the package at inner stage
`package-validate` -- bug monitor `update-failed`, wait for
a complete release, never retry the refused one; a shipped directory such as
`integrations/deepseek-harness` must contain its specific
entry files, never just any one file under it), its
`package.json` and extension manifest must be JSON objects
proving the package name, release version and pinned extension
key (a falsy or non-object identity file, or a missing/wrong
identity field, refuses naming the exact file and field), and
every shipped file must parse under its own grammar (JSON,
classic script, or ES module, checked without executing it), so a
partial or truncated tarball can never replace a working
install with one that cannot start; the Windows setup helper
reinstalls runtime dependencies when either dependency is missing or half-installed, and its
clipboard/Explorer/registry steps degrade to exact manual
guidance instead of aborting setup.

What 0.8 fixes (live Windows retest of the final build still owed): a host sending an empty session ID (Magpie's
no-session requests) is absent identity, not invalid, so guest chat
dispatches instead of dying pre-dispatch with
`BROWSER_INVALID_CONVERSATION`, and that refusal now names the exact
identity field; guest sites report not-connected instead of demanding
login, hourly discovery polling notes coalesce, and bridge response
refusals name the rejected field; the one-root layout, `bug-monitor/`
folder, automatic migration and complete uninstall above; the legacy
purge, bug-monitor hardening and precise cause/next-action naming
above; layout/catalogue failures record the exact inner control stage
(`detail.innerStage`), queue/deadline timeouts keep their exact
inner stage (`queue-deadline`/`turn-deadline`) through classification,
dedupe and verdict (extension request dedupe binds the whole
command, including normalized `freshConversation` and
`timeoutMs`), and a full session guard reports cause
`session-capacity` with restart-the-host guidance instead of a generic
busy/wait (a stamped full queue still waits); an error after an
earlier internal send already landed is never reported not-dispatched
(it carries dispatch-attempted truth and do-not-resend guidance), and
a queued manual claim that loses a race re-waits within its bound
instead of failing busy; doctor on a clean machine prints the ordered
setup path and no longer fails forever on the four by-design
fail-closed sites; extension update integrity (no mid-replacement
kill, timeouts that cover the host worst case, late replies still
reload, orphaned content scripts named `reload-required` with
reload-tab guidance, managed-tab ownership (user tabs never adopted), tab-state timeout, bounded
native-host reconnect); fail-closed correctness (Arena challenge probe
unknown means stop, cookie import checks access stops before mutating
the session, Arena Terms/continuation identity, expired checkpoints
refused, confirmation cancel stops in-flight import); test files run
isolated in parallel (`bun test --isolate` via
`scripts/test-unit.mjs`: 4 workers, 2 on Windows with a 30-second
default per-test timeout there, where process creation is slower;
exact source-shape tests are checkout-stable via `.gitattributes`
LF pinning) so full-suite
results are deterministic and finish inside the CI unit-job
timeout; secret-prefix label matching uses split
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
`integrations/browser-extension` prototype is deleted); CI truth and Windows CI/unit evidence (not live Windows proof) (opt-in review scripts exit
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

**Wired agent mechanisms (fixture/synthetic evidence, not live acceptance):** scoped model identity v2 is in discovery — models are emitted as `ui2-…` IDs binding site/mode/modality/provider/exact UI value, router labels such as Arena's `MaxRouter` are listed but flagged `kind: "router"` (never a named backend model), and a stored legacy `ui-…` ID migrates only through a unique live catalogue match, otherwise it fails closed with no substitution. The tiered model-test protocol (L0 Listed → L1 Selectable → L2 Answers → L3 Continues → L4 Tool marker → L5 Coding loop, fresh-nonce evidence, no tier skipping) is wired through the harness/MCP `maxrouter_model_test`: the default run is dispatch-free (`upTo` L1), L2+ explicitly opts into probe turns, claims expire; the shipped MCP/DSH harness persists them in `model-test-claims.json` in the shared private config directory and reseeds on restart (a single-auth claim surfaces only on exact-auth MCP listing/status; proof in both auth states also surfaces on the auth-blind Magpie/OpenCode/DSH faces), and L5 stays blocked/unproven unless the host supplies its own coding-loop probe — it is never faked. The L0 listing probe passes each catalogue row's selectable/locked evidence through faithfully and reports null (unknown/unproven) where discovery stamped none — locked or disabled rows are never reported selectable, and unknown selectability fails L0 precisely as `MODEL_TEST_LISTED_SELECTABILITY_UNPROVEN` instead of minting a Listed claim from fabricated state. Advertised `tool_call` follows only a validated, unexpired L4+ claim for that exact identity; untested, L3-or-below, expired or forged/inconsistent flags read as untested with `tool_call: false`. Long-session compaction rollover is wired in the runtime but only on explicit host request (`compaction_summary` + `compaction_explicit: true`; no summary is invented, otherwise the bounds refusal stands), and oversized tool results are delivered by ordered chunk parts with exact acknowledgements or an explicit verified spill descriptor (never silent truncation). Host reachability is narrower than the runtime mechanism, and reaudit **R6 (chunk-ack/spill host wiring) and R7 (compaction host wiring) remain open** on exactly that point: chunk-ack delivery itself is automatic inside the runtime on every tool-continuation path that reaches it (provider/OpenCode primary, harness/MCP chat with tools, DSH adapter), but a spill descriptor (`spill` / `spill_summary` / `spill_read_tool`, or a tool-message `spill`) and the compaction fields only reach the runtime when a host puts them in the provider primary request body (passed through whole) or, for message-level `spill` only, in a direct harness tool message — standard Magpie/OpenCode generates none of these fields, OpenCode's auxiliary compaction request fails closed instead of becoming a website turn (only an exact `primary` OpenCode 2.x request kind may dispatch; a missing, empty or malformed kind refuses pre-dispatch with `BROWSER_UNSUPPORTED_PARAMETER` / `auxiliary-request` and `dispatch_attempted:false`), and the harness top-level allowlist, the MCP `maxrouter_chat` schema and the DSH adapter expose no spill/compaction fields at all (DSH core's spill locator text and a DSH summary in presented history pass through as ordinary message text, not as a verified descriptor or a rollover). Beyond chunking bounds on those hosts the result still fails pre-dispatch with `BROWSER_TOOL_RESULT_SPILL_REQUIRED`, and an over-bound history still gets the bounds refusal. Agent loop/prose/marker-drift/deep-schema guards observe tool turns and **fail closed**: a guard exception, malformed decision or unprovable schema keyword (`$ref`, `format`, …) refuses with a precise code (`BROWSER_AGENT_GUARD_INVALID_INPUT` / `BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED`) instead of handing the call to the host. Stall/checkpoint/preflight handling is likewise wired (above). Honest limits: identity proves only the observed UI row in its scope, not the backend model or account; chunk parts are real website turns that enter the site's history/quota; guards are heuristic, run only when tools are enabled, and keep in-memory state a restart loses; none of this promotes any site — five maps still fail closed, Arena remains candidate-only, and all `liveChatVerified` flags remain false. Selector-map validation refuses prefix/suffix/substring id selectors that can match the reviewed provider control as a model picker (or the model control as provider scope), and model-identity minting and revalidation read name, label, fullName and boolean router flags together so router evidence in any of those fields can never mint or revalidate as a named model. On the OpenCode 2.x face, an event naming a MaxRouter provider beside another provider (conflicting ownership) is partly ours on every path, never purely foreign: `http.request` answers the coded 502 `provider-identity-conflict` with `dispatch_attempted: null` and `automatic_retry: false`, the retry hook still vetoes (a host retry could resend a turn another hook may already have dispatched), the title hook still answers locally, and the AI SDK wrap still claims the options with SDK retries disabled and a conflict-refusing fetch — no path falls through to a host retry or a real network request to the `.invalid` dummy base, and none claims the turn was not dispatched, while a purely foreign event stays untouched. One `http.request` event is handled exactly once even when a host fires every provider's hook for it: the first hook claims the event (an unnamed primary turn is never dispatched to several websites), later hooks await that handling, a live provider may take over a provably-undispatched closed/auxiliary claim, and an event later naming one provider after a sibling dispatched it unnamed answers the coded `provider-identity-conflict` 502 instead of a second dispatch or the sibling's reply. AI SDK options claimed by a MaxRouter provider and then reused naming a foreign provider have their exact pre-wrap fetch/API key/retry count restored and the claim dropped (fail-closed conflict refusal when no pre-wrap snapshot exists), so a foreign turn never dispatches through a MaxRouter loader. Account removal forgets the migrated account's legacy connection pointer before the registry removal commits (after the active-account refusal check), so a forget failure removes nothing instead of leaving a pointer that resurrects the removed account on the next legacy merge.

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
(default 12s, inside the host IPC wait; a caller may name a bounded
`timeoutMs`, honored end to end) is dropped before it can
create or focus a tab late. Bridge replies are fail-closed
coherent: a success must carry its payload (a non-empty catalogue,
a tab state, a ready ping), a failure carries no success payload,
and a chat failure stamps its dispatch truth exactly
(`dispatched` true/false, or null when unknown after forwarding —
never invented false, so an uncertain turn is quarantined, not
resent). A model identity scoped to another site is never
advertised, tool-claimed or account-translated on this site,
contradictory dispatch/done flags resolve fail-closed in the
provider sanitizers, and an empty model projection reports
`BROWSER_CATALOGUE_EMPTY` at inner stage `catalogue-validate`
instead of a green empty list. Native-host IPC error replies
preserve the computed precision fields (code, inner stage, rejected field, auth/quota
sub-cause, dispatch stamp) sanitized to closed enums. The
extension popup distinguishes a connected bridge whose popup
reply timed out or whose request failed from a genuinely
not-connected bridge, naming cause, stage and next step. The remaining budget forwarded to
the content script is a hard deadline there too, never raised
to a floor: expiry before the send click (or any picker,
identity, fill, or toggle step) fails proven not-dispatched as
`BROWSER_UI_TIMEOUT` at inner stage `op-deadline`, so a turn is
never dispatched into a host that already timed out. Discovered
catalogues expire after ten minutes and are rediscovered, and
abort/dispose stops bridge
waits — an aborted chat turn is reported uncertain and
quarantined, never resent. Login/quota stops carry a closed-enum
sub-cause (`authState` / `quotaGate`, never page text) so the bug
monitor and the extension popup name the exact cause and next
action (guest quota, quota limit, session expired, login wall,
password form, sign-in page/control, off-origin redirect), and
layout/catalogue failures keep their exact inner `errorStage`
through the popup last-error and bug export. A pinned tab that
no longer shows the proven thread (navigated to a personal
thread, closed, or replaced) refuses continuation/discovery
proven not-dispatched at inner stage `pinned-thread-drift`
instead of dispatching into that thread, and a pin left
off-origin past its grace is dropped with exact
`pinned-tab-off-origin` guidance instead of being reported
forever as a login wall.

1. **Connect website** — opens an isolated browser profile. Guest sites
   (Duck.ai, Gemma) work immediately. For sign-in sites you use the website's
   own visible sign-in (including its Google button) yourself; the plugin
   never asks for or automates your password.
2. **Paste own-site cookie** — a masked prompt (or a nonce-protected local
   helper) accepts a cookie for that one site only, recognised against
   the per-site cookie map in [docs/COOKIES.md](docs/COOKIES.md)
   (`name=value`, DevTools rows, JSON/Netscape exports, Cookie headers
   and curl forms; Google-domain rows in a multi-row export are
   dropped, never imported, but a multi-row export whose known
   session row itself is unusable — an expired Infinall
   `refresh_token`, a dropped Arena `arena-auth-prod*` chunk — with
   no valid same-name row refuses whole (`session-row-<reason>`)
   before anything is applied, so it can never clear a live session
   already preserved in the profile). Cookies stay in the isolated local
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
rows never rendered, and likewise when the menu closes
mid-collection (a window rendering no rows is never the proven
end, so the partial window is never listed as complete and a
target missing from a closed menu is incomplete at
`picker-select`, never unavailable); opening that picker
re-resolves its trigger live (never a stale snapshot), waits at
most 10 seconds for the trigger to appear after sign-in, never
clicks a trigger already reporting `aria-expanded="true"` (that
would toggle its menu
shut), and re-clicks a swallowed click at most 3 times inside a
15-second window only while the re-resolved trigger stays
unexpanded, so a menu rendering more than 5 seconds after
expanding is awaited, not toggled closed; a picker that still
cannot open fails `BROWSER_LAYOUT_CHANGED` with the exact stage
`picker-trigger`, `picker-trigger-ambiguous`,
`picker-open-expanded` (expanded, no menu items rendered) or
`picker-open-unexpanded` (clicks never expanded it), and a model
row missing from an opened picker is staged `picker-select`;
dispatch re-proof accepts a picker trigger unchanged since the
checked row was verified for the exact label/value (a stale
checked row elsewhere still refuses); the main browser driver
likewise records the abbreviated trigger label shown beside a
fresh checked-row proof and consumes that single-use proof at the
dispatch gate, so Duck.ai probes stay at two picker cycles instead
of one cycle per gate, and a rate-limit alert proven to appear
after the single submit beside the stamped, cleared composer
resolves that turn site-refused so later deliberate rounds keep
dispatching named instead of silent zero, while an unbound banner
found later keeps the uncertain guard; exact picker-row identity
for attribute-identified models is read in one in-page batch
instead of one locator round-trip per row (paid twice per
selection), under the same deadline, abort and exactly-one-match
rules, so host load alone no longer burns a per-probe timeout in
model selection before dispatch; the challenge guard
recognises a visible Turnstile element beside its iframe form,
and deep element traversal preserves document order so follow-up
history proof reads answers as rendered; control settle and gate
reads use the normal 5-second class (the Send-enable window
outlasts and retries one slow read, and the diagnostic sniffer
snapshot capture is bounded at 5 seconds inside the post-expiry
grace), so host load alone does not turn a slow-but-present
composer or Send into a layout/UI timeout, while a control that
never resolves still fails closed with the same precise code; a
generation starting during preparation (a concurrent ask on the
tab) refuses `BROWSER_CONVERSATION_BUSY` promptly inside the
Send-enable window instead of waiting it out, the independent
gate-bundle and completion-poll reads run concurrently with
refusal precedence unchanged, and unknown quota/final reads veto
serving that poll without resetting earned completion stability,
so slow reads under host load do not stack past the host-turn
budget beside a landed answer; final verification re-reads busy,
error, done and the atomic count/text snapshot after history
validation (and the dispatch gate re-reads Send-enabled and the
composer contents after it), so a render landing during that
validation is never served or cached as a stale success; a
user draft typed while a turn is being
prepared is never overwritten, and the prompt is removed from the
composer on any pre-dispatch failure; picker cleanup never presses
Escape while a challenge/Terms/login gate is up, so it cannot
dismiss the human gate. The Arena page guard shares one
visible-control snapshot per poll instead of re-scanning per
sub-check. Arena identity proof in the existing-browser tab
reseeds the virtualized model picker to the top before every
discovery/select/verify scan (the dialog keeps its scroll
position across close/open, so a downward-only scan from a
retained bottom never renders top rows and read a legitimate
tab as `BROWSER_ARENA_IDENTITY_DRIFT`), re-proves the checked
row in bounded passes while selection settles asynchronously,
reseeds one swallowed select click pre-dispatch, reads the
same selected markers as the reviewed Arena driver
(`aria-checked`/`aria-selected`/`aria-pressed`/truthy
`aria-current`), and names the exact drift shape in
`errorStage` (`arena-identity-stale`/`-none`/`-multiple`/
`-missing`/`-incomplete`, plus `-attribution`/`-account`/
`-section`/`-label`/`-mentions`/`-picker-scope`/`-trigger`
on the isolated-driver/switcher paths) through the popup and bug monitor.
Nothing is dispatched into an unproven model, and an uncertain
dispatched turn is never resent by this recovery.

Existing-browser conversation rollover (fixture-proven, live proof
owed): a fresh host session, a Test-models probe (empty session ID,
no assistant history), or a re-asked initial turn under a different
model no longer conflicts with the previous tab thread or serves a
cached reply as a live answer. Same-site turns serialize on the
bounded queue; the tab rolls onto a fresh thread through the site's
reviewed New Chat control with an empty-thread proof before
dispatch, and an unprovable fresh thread fails closed
not-dispatched. An exact retry under the same session identity and
model is still cached, labelled `cached: true` / `dispatch_count: 0`
(and `chat-cached` in the bug monitor, whose verdict never counts a
cached success as live site health; its terminal monitor record
carries `dispatched: false`, never dispatch-unknown). A pre-click
stop with explicit `clickNotDelivered` proof beside a
not-dispatched stamp likewise files proven not-dispatched at
`send-click`, while a bare send-click stamp with no such proof
stays uncertain/do-not-resend. Uncertain turns stay
quarantined across model/session rollover and are never resent.

A site can hold up to five accounts, each with its own isolated
profile, label, models and readiness; your existing connection
becomes **Account 1** in place, keeping its route and sign-in.
Manage accounts from the CLI (`maxrouter accounts add gemma
--label Work`, `maxrouter accounts list`, `rename`, `enable`,
`disable`, `set-active`, `remove --confirm --keep-profile|
--delete-profile`) or MCP (`maxrouter_accounts`). Removing an
account refuses while work holds it (`ACCOUNT_IN_USE`); once a
removal begins no new work can start on that account
(`ACCOUNT_REMOVED`), so a stale snapshot can never run a turn on a
removed account, and a removal cancelled while queued or before
its commit deletes nothing and reports
`ACCOUNT_OPERATION_ABORTED`, never success. Connect the named
account with `maxrouter connect <site> --account <slot>`
(`--google` for manual Google where offered, `--cookies` for an
own-site cookie file) or from its own host entry
(`MaxRouter · <Site> · <Label>` in Magpie, OpenCode 2.x and
DeepSeek Harness; restart the host after adding so the entry
appears). Both connect
methods run on that account's isolated profile only, and another
account's credential never serves its entry. If a site is set to
`existingBrowser: true`, its per-account entries refuse both connect
methods with `EXISTING_BROWSER_ACCOUNT_UNSUPPORTED` (inner stage
`account-mode`) instead of silently creating or using an isolated
session or importing a pasted cookie: use the site's main entry and
sign in manually in the website tab in your already-open browser, or
set `existingBrowser: false` for that site to connect the account
profile. Doctor/status name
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
validated L4+. A recorded L4 marker failure is latched durably outside
the bounded claim history, so lower-tier refreshes can never evict it
back into opt-in eligibility; only an L4 pass for that exact identity
recorded strictly after the failure clears it. The durable claim file
merges through the same latch-aware claim-store merge as memory, so a
divergent process persisting a pre-failure snapshot (even with a later
lower-tier refresh) can never erase the recorded failure or resurrect
the superseded L4/L5 tiers on disk (H66-2). No live model is claimed at any tier by this document. The runtime probe retains the tool definitions given to its tool-marker turn and re-presents them on the tool-result turn with automatic tool choice, so the result is delivered under the same tool policy (the model may answer from the result, and a chained marker still parses); a result naming a different tool than the pending call, or a pending call with no retained definitions, refuses precise with nothing dispatched. Every runtime-probe method first verifies the live session auth state against the claim identity's guest/signed-in state with a reviewed reader (Arena signed-in shape/login control, DeepSeek authenticated surface, guest-mapped functional guest proof); an unverified or mismatched state refuses blocked (`MODEL_TEST_AUTH_UNVERIFIED`/`MODEL_TEST_AUTH_MISMATCH`, inner stage `model-test-auth-verify`) before dispatch, so one session can never mint both guest and signed-in claims, and signed-in is never claimed on a site with no reviewed signed-in reader.

**Test models** probes run on bounded parallel tabs (up to 4) inside the
plugin's own isolated browser window — a new tab in that same browser, never
your everyday Chrome or profile — so slow generation cannot burn queued
probes' host timeouts before dispatch. Each probe selects its exact model,
sends once, and waits for completion on its own tab. Pressing Test again
starts fresh probes instead of failing. Keep the plugin browser window open
during tests. If the connected tab closes but a completed or provably
undispatched warm probe remains on the same site in that isolated profile, the
plugin may promote that existing tab as its anchor; it never opens a replacement
window for this recovery. An unmanaged tab you opened or reopened in that
window is never adopted, read as the catalogue, or navigated — discovery
opens its own managed catalogue tab instead, and a tab holding a conversation
is never navigated home. With no managed tab remaining, reconnect first (or
refresh models so discovery opens its own catalogue tab) — the plugin reports
`BROWSER_SESSION_TAB_CLOSED` instead of silently relaunching or adopting your
tab. Uncertain-turn evidence tabs are never promoted or replayed.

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
still unrecorded (dispatch-pending or dispatched-uncertain), or while it
carries internal-resume evidence (a completed chunk-part or a ready
ack/marker/guard repair stamp, cycle 67 H66-1), fails closed
with `BROWSER_CHECKPOINT_EXPIRED` after a restart instead of being skipped
for a fresh resend, and housekeeping prune never deletes that evidence
(explicit deletion only; clean, host and switched expired checkpoints
still prune), a checkpoint load failure during the restart scan is
surfaced rather than cached as absent, and explicitly closing a
conversation retains a dispatch-pending checkpoint like a
dispatched-uncertain one. A challenge or re-login pause likewise
preserves a dispatch-pending turn as uncertain — clearance or
re-login returns it to tab-evidence reconciliation, never to a
resendable state — and an error whose dispatch state is explicitly
unknown (uncertain stamp or uncertain-family code) reports structured
`dispatch_attempted: null` with `dispatch_state: "uncertain"`,
`automatic_retry: false`, its exact `inner_stage`/`next_step` and
do-not-resend guidance rather than false or silence; a proven dispatch
beside a contradictory false stamp reports `dispatch_attempted: true`.
Tool opt-ins are likewise re-read from `browser.json` at each model
listing/tool turn, so deleting an entry and refreshing models revokes
it without a host restart.
Arena routing never dispatch-allows a generating, composing or
unknown turn state (`ARENA_TURN_IN_PROGRESS`, inner stage
`conversation-busy`), and an Arena checkpoint reads reusable only
when its section, conversation, model label, settled turn state
and bound account all match the current turn exactly; the first
unbound leg is named in the decision. Force-closing a conversation
with an uncertain turn retires the entry but quarantines its tab
open as reconciliation evidence — never closed, warmed, promoted
or reused until the guard clears — and catalogue discovery skips
any tab carrying uncertain dispatch evidence for a dedicated
catalogue tab, or refuses `BROWSER_DISCOVERY_WOULD_DISTURB`
(inner stage `reconcile-uncertain`) without mutating that tab.
Runtime checkpoint transitions and phase boundaries likewise
compare-and-swap on the checkpoint sequence they were decided from
and refuse to overwrite a dispatched-uncertain record or clear
reconciliation proof without an outcome observed in-process, so a
stale clean write can never erase uncertainty; a repair-boundary
persistence failure surfaces its exact code/inner stage/next step
and fails closed before the repair dispatch instead of being
swallowed. The re-login pause preserves the exact stall message
and dispatch proof: only a provably undispatched turn is advised
to send again after manual sign-in, while an uncertain or
dispatched turn gets do-not-resend guidance and reconciles from
tab evidence. The isolated driver's own login gate stamps the
same truth (cycle 56 H55-4): a post-submit `assertSite` login
error is dispatched, innerStage `gate-login`, with
reconcile/do-not-resend guidance, and only proven pre-dispatch
phases advise sending the same turn again. Its hydration
refill re-runs the draft guard before every refill, so a
foreign draft typed during the fill hold is preserved
notDispatched instead of refilled over (H55-6); Enter
recovery re-proves focus, exact draft and stamped composer
identity immediately before the press, and a failed press is
possibly-landed uncertain, never dispatch-stamped (H55-8);
auxiliary chat-POST spelling/subdomain variants
(`title-generation`, `generateTitle`, aux subdomain labels)
no longer count as the chat turn or veto a landed answer,
while real chat POSTs are still observed (H55-11).
Cycle 57 (H56-1..H56-12): stall reconcile serves a landed
answer only with dispatch-bound evidence (thread history,
prompt echo, or user-turn hash), else uncertain
do-not-resend; the Arena announced-fallback target section
is honoured in preflight, selection and send. Model-test
probe sessions bind to the verified auth identity, a stale
claim-store put never erases the latched L4 marker failure,
pattern safety escalates chained ambiguous alternation
groups, and the prose-claim scan is linear at its cap.
CLI/monitor dispatch merges read every stamp bag (counted
sends/chat posts and cause chains included), stage
adapters preserve exact auth/quota/identity/version
fields, dedupe separates operation/identity, doctor never
projects two default accounts, and existing-browser
guidance reflects ok/dispatch truth instead of claiming
ready.
Cycle 63a (H62-1, H62-2, H62-4, runtime side of H62-3):
agent-only (keyless) durable checkpoints are minted under the
empty conversation key and found after a restart by model plus
transcript lineage, never shared across keyless conversations
or models of one agent (legacy managed-id checkpoints and a
later managed-conversationId presentation alias-match by the
same lineage proof); parallel-probe reconciliation serves
exactly one new answer only with prompt-echo/user-turn binding
(surplus or unbound answers and unbound error banners keep the
uncertain guard, named at `reconcile-surplus-answer` /
`reconcile-unbound-answer` / `reconcile-unbound-refusal`); a
durable site-refused reconcile without binding restores
dispatched-uncertain instead of clearing the guard; and the
managed conversationId can no longer bypass the
repair-exhaustion guard.
Cycle 58 (H57-1, H57-2, H57-4, H57-5): the existingBrowser
session mode is pinned per site at runtime creation, so a
live config flip refuses precisely at `session-mode-pin`
before any dispatch instead of pairing a cached runtime
with the other mode's session/account. DSH never emits a
result the guard or Arena routing refused (a stop/repair
refusal keeps its exact guard code even beside a result shape
it did not judge; only an emittable action is judged for
kind mismatch), forced
toolChoice is honoured on the landed result, and an Arena
label at the 200-char display bound cannot claim tools.
OpenCode2 auxiliary or unclassified requests fail closed
pre-dispatch; only an exact primary request can dispatch a
website turn.
The same rule holds inside the extension content script: once the send
click has been dispatched, any later raw page/adapter failure in the
wait loop is reported as `BROWSER_TURN_UNCERTAIN` (dispatched, do not
resend), never as a not-dispatched layout error; only proven pre-click
failures keep the not-dispatched verdict. The fill/verify window
before that click is judged the same way (cycle 55 H54-5): if the
filled prompt may already have been dispatched without MaxRouter --
the site auto-sending on the fill input/change events, or a manual
send in the shared tab during the send wait or selection re-proof,
corroborated by a busy generation, moved answer history or the prompt
echo newly visible, or a proven prompt simply gone empty from the
composer -- the failure is `BROWSER_TURN_UNCERTAIN` dispatched:true at
its exact inner stage (do not resend, inspect the tab), never a
not-dispatched draft/layout/busy/gate/deadline stamp the host could
resend into a duplicate, and a fill refill over corroborated dispatch
evidence never happens. An exact draft still held in the filled
composer (or carried intact into a remounted composer) is proven
not-dispatched and keeps its exact verdict. The extension background
worker applies it too: a generic rejection after a chat was sent to the
tab fails `BROWSER_TURN_UNCERTAIN` with do-not-resend guidance, the
top-level handler catch preserves the dispatch truth and the exact
stage reached instead of flattening to `tab-open`, and an empty or
invalid `requestId` is refused pre-dispatch naming the field — it
never dispatches under a shared dedupe key. A duplicate `requestId`
carrying a different command while the original chat is still
running fails dispatch-unknown at inner stage `op-in-flight`
(do not resend), never not-dispatched; an exact repeat joins the
original run, and its settled verdict is retained briefly
(bounded tombstone) so a late exact repeat receives that verdict
instead of dispatching a second turn; the same dispatch-unknown
`op-in-flight` verdict answers a duplicate `requestId` of a chat
still in flight at the native host (wait for the original or
inspect the site tab, do not resend), a duplicate chat-turn delivered
to the content script while a chat turn is already in flight in the
tab fails the same uncertain/dispatched `op-in-flight` verdict (never
a not-dispatched busy refusal the host could resend into a duplicate
send; non-chat duplicates keep that proven busy refusal), and unknown dispatch
(`dispatched: null`) is never recorded or rendered as proven
not-dispatched in the bug monitor or popup. The extension per-site
queue is bounded (32 pending, mirroring the host cap): excess
work fails `BROWSER_SESSION_CAPACITY` at `queue-capacity` naming
the exact live depth and bound (`queueDepth`/`queueCap`),
not-dispatched, wait for the current operation. Queued work that
is cancelled (host death) or expires before it starts frees its
per-site depth slot immediately, so a dead host generation cannot
capacity-brick its replacement; started work holds its slot until
settlement. The retained queue chain itself is also bounded
(64 retained nodes and 32 max-size prompts' worth of retained
prompt chars per site, counted from enqueue until the chain node
settles): expiry/cancellation churn behind a hung head cannot
retain prompts without bound, and a refusal on that bound names
the exact retained depth/chars and bounds (`retainedDepth`/
`retainedCap`/`retainedChars`/`retainedCharsCap`) at the same
`queue-capacity` stage, not-dispatched, wait for a current
operation; once the chain drains the accounting frees and new
work is accepted again. A queued
operation's deadline is enforced while it waits — expiry answers
promptly with the not-dispatched `queue-deadline` verdict and the
expired operation never dispatches late. The queue tail's
settlement cap is the time remaining to that deadline (the same
bound sent to the tab) plus grace, never the full timeout
re-armed at dispatch, so an operation that queued most of its
budget cannot hold the queue far past its deadline. Inside the tab, a chat
turn binds its baseline thread (URL conversation identity where
the site exposes one, plus a hash of every baseline answer,
memory-only) and re-proves it immediately before the send click
and at completion: drift fails `BROWSER_CONVERSATION_CONFLICT` at
`conflict-thread-unproven` — proven not-dispatched before the
click (start a new conversation or reopen the proven thread),
dispatched after it (do not resend, check the site tab; a
foreign thread's answer is never served as this turn's). On vacuous
or weak shapes (empty baseline, or a verified history segment with
fewer than two distinct answer hashes or under 32 distinct-answer
characters — one shared short answer such as "OK" that a foreign
thread also carries, cycle 86 H85-1 — with no thread identity proven
before the click) a static appearing answer earns no serving proof:
busy/composer-clear against the exact baseline, a streaming prefix-exact
answer, or prefix growth must evidence this turn's dispatch bound to the
exact composer element that held the prompt (still current at serving,
no unbound thread identity beside it), or the prompt itself must be
observed landing as the user message in the thread before the answer
(a static echo first seen beside the already-landed answer, or a
static empty foreign composer at the pinned URL, is not
dispatch-bound and earns nothing), else the turn fails
dispatched `conflict-thread-unproven` and must not be resent -- a foreign
thread's own empty composer, busy/streaming answer or thread id earns
nothing, text inside the candidate answer itself never counts as
the prompt echo, and neither does prompt text in the history
sidebar/navigation chrome, in hidden/aria-hidden leaves, or in a
draft/textbox leaf: only a
visible leaf in the conversation surface itself (or occurrences in
that same surface) counts as the echo, and a truncated echo scan
proves no increase. The temporal echo latch is bound to the
dispatched thread (cycle 55 H54-1): it records, in memory only, the
thread identity, composer element and user-bubble element(s) observed
when the bubble landed, and a thread switch after the latch --
identity drift, the bound bubble gone, or an unbound composer
replacement on a body-leg latch -- invalidates it, so the foreign
answer fails dispatched `conflict-thread-unproven` (do not resend)
instead of being served; a same-thread remount that keeps the bound
bubble or thread identity still serves. The same dispatch-bound evidence gate guards fresh
Arena turns and isolated-driver vacuous-history turns (the
stamped-composer/pinned-URL identity pin alone, or the exact prompt
retained in the composer, is corroboration only and never serves a
static answer by itself), and Enter
recovery re-proves the selected model before pressing Enter,
refusing not-dispatched on drift. Arena and DeepSeek re-check the
abort signal and host-turn deadline after the submit stamp, so a
cancel or expiry landing inside that stamp still stops the Send
click exact not-dispatched; Arena control names take visible text
before placeholder/title for name-from-content roles, so a foreign
control titled like Send is never clicked as Send. Tool-call
arguments in the rendered transcript (and compaction) round-trip
verbatim after validation, never re-serialized into a different
call; a model-picker row whose checked state flips between scroll
windows fails catalogue collection incomplete instead of advertising
a stale selected model; Arena's pre-submit gate races the abort
signal and host-turn deadline, so a hung gate stops exact
not-dispatched with zero Send clicks. Arena re-proves the composer
draft immediately before filling it (and atomically inside the fill),
so a draft typed during model selection is never overwritten or sent;
fresh and continuation Arena answers need dispatch-bound evidence
(prompt echo newly appearing after dispatch sampled beside dispatch
identity, or sampled busy-to-clear/streaming beside both identity
pins; composer-clear with both pins counts on a fresh turn only —
echo alone beside a foreign thread, a static empty composer beside a
reused element, or a foreign/manual answer landing in the proven
continuation thread with matching history/attribution never serves);
an abort during the Arena challenge pause or post-dispatch completion
wait, and origin drift in either wait, surface promptly with exact
code, inner stage and next step instead of being swallowed by the
snapshot retry until the deadline/challenge pool; a post-click Arena
Terms dialog beside prompt-echo/dispatch evidence is uncertain
do-not-resend, never proven not-dispatched; a Terms dialog over a
generating, error or completed shape is likewise uncertain in the
lifecycle classifier (draft retained plus no assistant increment
alone never proves pre-dispatch, so a paused-terms checkpoint from
such a shape cannot resume as dispatch-once); and Arena answer text
keeps citation link text while excluding hidden/script/style text.
An unreadable site-error count is unknown, never zero: turn-state
inspection voids the snapshot (reconciliation stays uncertain) and
preflight fails closed before dispatch. Sibling MaxRouter instances
never strip each other's scope headers: the target instance claims
exactly the conversation/agent scope it set for a request (including
the invalid-identity sentinels), later sibling `chat.headers` hooks
preserve that claim, and unclaimed or other-target scope headers are
still stripped so scope never leaks to a foreign provider or degrades
into the shared unscoped namespace. Selection is also
re-proved at dispatch in the existing-browser content script for
every supported site — after the send-button wait, not before it,
and again synchronously in the no-await stretch before the click
(gate/login wall, busy, exact draft, live unique composer/send,
exact selection surface, thread continuity) — so a model, mode,
modality or toggle that drifts during filling or the send wait
(Duck/Gemma picker row, Arena surface plus selected model
identity, DeepSeek DeepThink/Search toggles) fails closed
not-dispatched with its exact code and inner stage
(`picker-select`, `arena-prepare`/identity stages,
`deepseek-verify-selection`) before any send click, with only our
own proven draft removed. Arena and DeepSeek fresh-chat
likewise requires positive proof — one New Chat control plus settling
into the positively-fresh shape (with an observable transition when the
page was not already fresh); an absence of visible answers alone never
proves a fresh thread. The generic fresh-chat settle proof likewise
requires zero visible user turns, not only zero assistant answers: an
existing user-only conversation fails closed `BROWSER_CHAT_NOT_EMPTY`
at `new-chat-settle`, not-dispatched, instead of being declared fresh
and appended to (strong structural user-turn shapes, or a reviewed
user selector when a map pins one; an unprovable generic scan is
negative evidence only and never bricks fresh-chat). The existing-browser content script applies the
same rule: answers disappearing in place (same composer, same URL) is
not fresh proof — a positive transition (composer replaced, URL
changed, or the Arena Ask-followup → Ask-anything flip) into the empty
shape, held stable across samples, is required, and the pre-click
dispatch proof re-verifies that the filled composer is still the
connected, unique current composer (a detached/replaced composer
fails closed not-dispatched at the `composer`/`composer-fill` stage).
Existing-browser clicks and composer fills also require a hit proof:
the target is scrolled into view and proven topmost at its centre, so a
covered, `aria-hidden`, inert, `pointer-events:none`, clipped or
off-viewport control/composer is never clicked or filled — it refuses
proven not-dispatched as `BROWSER_CONTROL_OBSTRUCTED` at
`click-obstructed`/`composer-obstructed` (resolve the overlay in the
site tab, then retry), and `aria-hidden` subtrees are never visible
candidates. A foreign composer attachment whose filename contains
spaces (for example `my quarterly report final.pdf`) is likewise seen
and refused at `composer-attachment`, never sent unseen or destroyed
by a fresh-thread click; so is a chip rendered as a sibling of the
composer form, outside the form itself, while an attachment chip in
answer history stays out of scope. On Arena the reviewed composer
name (`Ask anything`/`Ask followup`, optional ellipsis) matches
exactly, never by prefix, and a rival editable textbox holding a
user draft or a staged attachment makes the composer ambiguous and
fails closed not-dispatched at the `composer` stage instead of the
draft checks reading an empty decoy while Send dispatches the real
draft. On every site, a fresh/new-chat click first re-proves that no
other visible editable (textarea, text-like input, or contenteditable,
whatever its name) holds user text beside the chosen composer; a rival
draft refuses proven not-dispatched at `fresh-chat-draft` with zero
clicks, while an empty rival editable does not block the fresh turn.
Contenteditable fill likewise proves focus and selection are inside
the intended composer before any `execCommand` write, refusing
not-dispatched at `composer-identity` when focus/selection is proven
in a rival editor, so a fill can never overwrite a rival's content.
Capability-suffix stripping before router classification is
case-insensitive, so a Title-Case forged suffix (`Auto · Untested`)
cannot hide a router label as a named model. Immediately before the
Arena Send click the full dispatch surface is re-verified on a fresh
snapshot — Mode on Chat, modality/section, no login wall, no running
generation, exactly one enabled Send control, unique composer/model/
new-chat locators, exact draft, answer count and history hashes — so
drift during the picker identity re-proof fails closed not-dispatched
with its exact code, inner stage and next step instead of firing Send.
Arena completion requires generation to have
actually finished (no enabled Stop control beside the answer), re-proves
every prior answer hash against the dispatch baseline (a same-count
thread switch past the click fails conflict/do-not-resend, never serving
another thread's answer), and only
new or changed error banners count as the current turn's failure — a
fresh banner beside a landed answer is ambiguous/do-not-resend and the
answer is not served as final, while an
unchanged pre-existing banner neither vetoes a landed answer nor turns
an answerless turn into a clean, resendable site error. A DeepSeek Terms
overlay appearing after the send click likewise stops precisely as
`BROWSER_TERMS_REQUIRED` at stage `gate-terms`, dispatched with
do-not-resend guidance; it is never ignored into a generic timeout,
auto-accepted, or resent around. DeepSeek fresh-chat likewise stops
precisely on a Terms overlay or quota/capacity banner at any fresh-chat
scan — the New Chat click and home-navigation fallback never navigate
past a human gate, and a fresh shape beside a gate never settles. Every
DeepSeek pre-click step (surface/history reads, composer fill/readback,
checkpoint stamp, final scan) is bounded by the host-turn deadline and
the abort signal, so the Send click never dispatches after the deadline
or an abort; expiry before the click is `BROWSER_HOST_TURN_TIMEOUT` at
stage `turn-deadline`, not-dispatched. A substring-mapped New Chat
control (`button:has-text("New Chat")`, Duck; the Arena link form)
is resolved exact-label-only outside history lists and re-proved
before the click (cycle 86 H85-2), so a chat-history entry titled
"New Chat ideas" is never clicked open as the control; with no
exact control the bounded home-navigation fallback proves the
empty chat instead.
Details: [docs/SESSIONS.md](docs/SESSIONS.md).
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

**Fail-closed honesty for the four unwired sites (G4F Chat, AskAI.free,
T3 Chat, Infinall):** Connect still opens the site's tab in your
already-open browser and runs the bounded manual sign-in/check watch,
but discovery and chat are unsupported by design in both browser
modes until reviewed evidence and a reviewed driver/map exist.
Every connect/discovery/chat refusal carries the exact code
(`EXISTING_BROWSER_SITE_UNSUPPORTED` in existing-browser mode,
`BROWSER_MAPPING_REQUIRED` in isolated mode), a per-site inner stage
(`<site>-unsupported-connect|discovery|chat`, mirrored in the host,
extension and bug-monitor enums), the site-specific reason, and the
next step naming what evidence would enable it. Zero models are
advertised (a stale host inventory is emptied, never kept and then
failed at chat time) and nothing is dispatched. A login, challenge,
Terms or quota gate that never clears during the Connect watch is
named as the observed gate but never masks the unsupported verdict,
and no wait promises that discovery resumes after sign-in: signing
in, refreshing or switching browser mode alone will not enable
these sites. Doctor's unsupported-site warnings name that inner
stage once. Until then, use a wired site (Duck.ai, Gemma AI, Arena
or DeepSeek Chat).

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
the absolute SystemRoot `powershell.exe` (never a bare
PATH/current-directory name a planted binary could hijack: with no
fully qualified local `SystemRoot`/`windir` the probe spawns
nothing and fails closed as `acl-unverified` with failure kind
`no-trusted-system-binary`; generic-write/generic-all grants count
as writable-by-others), parses the paths JSON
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
grant; WDAC (change permissions), WO (take ownership) and MA
(maximum allowed) grants count as write-class takeover grants
there, and a rights token outside the closed `icacls` vocabulary
fails closed instead of being dropped. Probe diagnostics name the failure kind and entry-shape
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
never dispatches later (`BROWSER_QUEUE_TIMEOUT`). In the profile
serial queue an expired or aborted waiter also frees its capacity
slot at once, so new work is never refused
`BROWSER_SESSION_CAPACITY` behind only dead waiters; a genuinely
full live queue refuses with the exact bound, live counts,
`queue-capacity` inner stage and wait-then-retry step, nothing
dispatched. Deadline expiry
before dispatch (queue, preparation, repair/chunk gate) is a precise
`BROWSER_HOST_TURN_TIMEOUT` and nothing was sent. Preparation bounds
(composer settle, trial click, fill) are capped by the remaining
budget, and an expired budget at the composer-fill boundary rechecks
the page gate first: a visible challenge, login wall or duplicated
composer fails with its precise gate code and zero dispatch, never
masked as a generic host timeout on a slow machine; expiry during
generation observation is the precise `BROWSER_RESPONSE_TIMEOUT`
stall diagnostic (shape, diagnosis, counts), with the expired shared
budget noted on the same error; the inner turn gets a 10 s
post-expiry grace to land that precise verdict (diagnostic snapshots
on the error path are bounded to 1 s total) before the generic
host-turn code can surface, so a loaded host does not mask the stall
diagnosis. Either way a dispatched turn is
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
migration state; doctor output never echoes local paths. A refused
config migration (`BROWSER_PROFILE_MIGRATION_CONFLICT`) is reported
by doctor with its exact inner stage, config file name, why and
next step (allowlisted/sanitized, never a path or file content),
in both the `profile-root` check and the structured `profileRoot`
report.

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

Monitor truth fails closed (bug-hunt cycle 16): a malformed or
unexpected doctor bridge ping reply is
`EXISTING_BROWSER_RESPONSE_INVALID` at inner stage `reply-shape`
with the exact next step, never reachable; preflight never returns
`ok:true` with unknown login, unknown model availability, or an
unread busy state (a `done` selector alone never proves idle), and
the verdict names the exact `unknownFields`; a present-but-invalid
bug/turn outcome records as `failed`, never `succeeded`/`started`;
and retry/resend guidance for a chat turn is advised only when
dispatch is proven not-dispatched — unknown dispatch advises
do-not-resend/check-the-conversation-first (identity-drift manual
reselect included), and a counted dispatch (`dispatchCount > 0`)
always wins over a stale `dispatched:false` stamp in the merged
monitor/summary state. `bugs bundle --out` likewise refuses any
target inside the MaxRouter root/profile/checkpoint/config trees
or naming an existing non-bundle file, untouched, with the exact
code, inner stage and next step; a fresh path or a previous bundle
file still writes. The default bundle target gets the same
existing-file proof (a non-bundle file at
`maxrouter-bug-bundle.json` is refused untouched, never silently
overwritten), the target parent's identity and protected-target
proof are re-proven after collection and at the rename boundary
so a parent swapped during collection cannot land the bundle as a
live config file, and a diagnostics site id naming a canonical
bug-monitor file (`maxrouter-bugs` and kin) is refused reserved so
a per-site log can never overwrite the monitor timeline
(bug-hunt cycle 71). Structural dispatch evidence likewise wins
over a stale `dispatched:false` (bug-hunt cycle 75). Stall
reconcile likewise requires positive binding before an exact draft
clears uncertainty, refuses an expected-answer count below the
recorded history instead of serving an old answer, and a switch
that would evict its own parent checkpoint refuses exactly; a
near-match completion clears only its own uncertain guard and tab
closes are bounded so claim eviction cannot hang (bug-hunt
cycle 76). Parallel-probe reconcile likewise requires positive
binding (thread-history, prompt-echo or user-turn) before an
exact draft or error banner clears uncertainty — a binding
conflict or an unbound draft keeps the guard at
`reconcile-conflict-draft` / `reconcile-unbound-draft` — every
runtime uncertain-guard clear is scoped to the reconciled entry,
and a completed checkpoint refuses an exact retry at
`checkpoint-completed-exact-retry` instead of being superseded
into a fresh dispatch of the landed turn (bug-hunt cycle 79).
Checkpoint selection after a restart is safety- then
lineage-aware: a reconciliation-bound record outranks every
dispatchable one however new, and a leaf successor outranks its
parent in either direction, so neither a completed exact-retry
guard nor a live child turn is hidden by a stale parent; a
negative checkpoint lookup is re-scanned instead of cached
forever, so an uncertain record written by another host sharing
the store is never minted over as fresh; and checkpoint capacity
pressure prunes exactly one terminal guard per failed create
(expired, then oldest) instead of deleting every
completed/switched guard site-wide (bug-hunt cycle 85). The DeepSeek composer fill likewise re-proves origin, thread, composer and held draft immediately before and atomically inside the fill, so a tab that navigated foreign after the proven scan never receives the prompt, and Playwright engine selectors refuse at the `selector-map` stage instead of bypassing the duplicate/alias gate that keeps discovery clicks off Send (bug-hunt cycle 80); that gate also judges bare/named-namespace attribute spellings (`[|aria-label="Send"]`, `[|id="provider"]`) and unquoted text phrases (`button:has-text(Send)`) by what they can match, so neither spelling can alias Send or the provider select (bug-hunt cycle 84). Model-picker rows are likewise owned only when the resolved trigger names their container (`aria-controls`/`aria-owns`), every row sits in one menu/listbox/dialog container, or tagging causality proves the trigger opened them — container-less foreign menuitems (chat/profile actions) beside an expanded trigger are refused at `model-picker` and never read as models or clicked, and ownership is re-proved after collection and at the model-option click. Human-clearance verdicts are bound to the site origin for the whole probe (a tab leaving the origin mid-probe is `origin-mismatch` drift, never cleared), and a navigation 2xx landing on a foreign origin refuses at `origin-mismatch` without clearing or laundering a recorded hard failure (bug-hunt cycle 81). A pre-send failure clears the exact staged prompt from
every live remounted composer or upgrades to uncertain
do-not-resend, the attachment guard walks open shadow roots, an
Arena answer must stay silent for the full completion window
before it serves, and a late-landing Arena section activation
blocks dispatch eligibility until it settles and the live
section/model is re-verified (bug-hunt cycle 77). On a vacuous
thread-continuity proof (empty or single-answer baseline, no
pre-click thread identity) composer-clear evidence is time-boxed
to a candidate first seen within two polls of the clear sample —
a thread switch reusing the composer element makes its empty
state true in the foreign thread too, so a candidate landing
after a quiet gap demands busy, streaming prefix growth or prompt
echo bound to the turn, else dispatched
`conflict-thread-unproven` (do not resend, inspect the tab); and Duck/Gemma/Arena Send candidates are scoped
to the composer neighbourhood, so a foreign enabled Send (feedback
form, page chrome, dialog) is never clicked while the real
composer control is disabled — no proven candidate fails
not-dispatched at the send stage with the staged draft removed
(bug-hunt cycle 80). Arena discovery/selection preparation proves
the composer empty before any Mode/Modality/picker click, so it
never switches the surface beside a user draft or staged
attachment (refused not-dispatched at `composer-draft` /
`composer-attachment`, zero clicks, draft and surface intact);
a picker label naming two values (or a value naming two labels)
fails closed `BROWSER_CATALOGUE_AMBIGUOUS` instead of collapsing
into one identity or listing indistinguishable rows, exact
duplicates deduping as one identity; and Arena label
canonicalisation drops only known vendor prefixes, so an unknown
prefix (`Clone GPT-5`) stays part of the identity and never
satisfies the base model's selection or attribution proof
(bug-hunt cycle 81). Structural evidence: a busy,
answer-landed, completion or stall stage, a generating/completion/
tool-loop phase, a dispatched/landed step outcome, a stall shape,
a post-send diagnosis, counted chat requests/failures/answers, a
seen busy state or cleared composer, page/observed assistant or
done controls, a completed tool loop, or a send-click inner stage
(uncertain dispatch) files dispatched/unknown with do-not-resend
guidance naming the exact cause, stage, inner stage and next step
— never wait-then-retry-manually over a turn that may already be
in the conversation (a bare repair tally in a counts bag,
attempts and expected-answer counts are not send evidence; a
repair tally in its toolLoop/bugContext context is). The CLI
error face reads the same shared dispatch-evidence merge, and
unstamped post-dispatch-possible codes name the unknown
dispatch state instead of asserting nothing was sent
(bug-hunt cycle 78). An uncertain turn is resolved only
by a later chat success of the same turn identity (`turnKey`, else
`flowKey`); a different turn's success never clears the
blocked-uncertain/do-not-resend state. A `detail.code`-only
`PROFILE_DELETE_FAILED`/`UNINSTALL_*` particle files as that exact
failure (cause `profile-delete-failed`/`uninstall-failed`, next
step close-the-browser-then-retry or fix-local-file-permissions),
never succeeded. And a success particle carrying contradictory
blocking evidence — a login wall, quota/challenge/Terms gate, a
failed step outcome, or a counted chat failure — files
blocked/failed with the exact code, cause, inner stage and next
step, never `working`; a gate cleared by the owner still succeeds.

Dispatch truth and precise codes (bug-hunt cycle 29): exactly one
proven prior send (`dispatchCount` 1) already contradicts any
not-dispatched stamp, so provider dispatch/refusal forwarding and
message-too-large guidance resolve it to dispatched/do-not-resend,
never "never sent". A repair-boundary checkpoint write failure
keeps the queued repair/resend item as the pending item, so a
resume dispatches that repair first instead of skipping to the
next queued item. An explicit `init.body: null` clears the
original Request body (and null headers/signal clear theirs)
instead of resurrecting and dispatching them. The precise codes
`BROWSER_MODEL_IDENTITY_DRIFT`, `BROWSER_COMPOSER_NOT_EMPTY`,
`BROWSER_ARENA_TERMS_GATE`/`ARENA_TERMS_GATE`,
`BROWSER_ARENA_SNAPSHOT_INVALID` and
`BROWSER_ARENA_SECTION_UNKNOWN` surface exactly (HTTP 409) with
their inner stage (`deepseek-verify-selection`, `composer-draft`,
`gate-terms`, `arena-snapshot-restore`, `arena-section-unknown`)
and next step at the provider, CLI and bug-monitor layers instead
of collapsing to a generic failure.

Monitor/CLI truth (bug-hunt cycle 31): CLI error guidance reads the
dispatch stamps — a dispatched or dispatch-unknown chat error always
advises do-not-resend/check-the-site-tab-first (exact code and inner
stage preserved), never plain try-again/restart, while proven
not-dispatched keeps its retry guidance. That merge also reads
repair/chat tallies (`guardRepairs`/`markerRepairs`/`ackRepairs`/
`repairCount`/`chatRequests`), a repair stage/kind, an uncertain
outcome in any bag, and three-deep or shared retry/detail bags as
send evidence, and the response/site/client codes prove their own
dispatch state unstamped: `BROWSER_RESPONSE_TOO_LARGE` reads
dispatched (a completed answer landed, inner stage `answer-size`)
while unstamped `BROWSER_RESPONSE_INVALID`, `BROWSER_SITE_ERROR`
and `EXISTING_BROWSER_CLIENT_GONE` read dispatch-unknown with
check-the-tab / do-not-resend guidance (bug-hunt cycle 75). Gemma preflight reads the
full quota gate: quota-limit fails `BROWSER_RATE_LIMITED` and
quota-unknown fails `BROWSER_PREFLIGHT_UNKNOWN`, both at inner stage
`guest-quota-gate` naming the quota next step; only proven
quota-clear plus an editable composer is guest proof. In the bug
monitor, only a well-formed self-test particle (the module's own
shape) is excluded from failures/verdicts — a real failure merely
claiming `selfTest:true` counts in full, including legacy lines on
read — and a proven-undispatched chat success resolves no failure
and proves no `working` verdict; only a genuinely dispatched chat
success does.

Dispatch/pattern truth (bug-hunt cycle 33): a counted dispatch
(`dispatchCount > 0`) forwards as dispatched even when it is the
only stamp on the error, so a landed turn never reads as unsent;
`BROWSER_QUEUE_TIMEOUT` and `BROWSER_CANCELLED` keep their exact
code (and next step) when an ambient challenge gate is open,
instead of masking as `BROWSER_CAPTCHA_REQUIRED` — only
timing-only host/UI timeouts take the challenge name. Tool-schema
`pattern` safety reads inline modifier groups (`(?i:...)`,
`(?s:...)`, `(?i-m:...)`) under the flags in force, so
case-insensitive or dotAll competing quantifiers escalate to the
host instead of running catastrophically on a model-supplied
value; benign flagged patterns still validate locally. A challenge
seen before submit persists a paused not-dispatched checkpoint,
but the submit itself (and a challenge flapping back during
generation) upgrades that record to dispatched/during-generation,
so a crash after submit reconciles from tab evidence instead of
resurrecting a resendable duplicate send; a genuinely
undispatched pause stays exactly resendable, and a failed upgrade
persist reports inner stage `gate-challenge` with do-not-resend
guidance.

Dispatch/bundle truth (bug-hunt cycle 35): hard dispatch evidence
on an error (`dispatchAttempted:true`, `dispatched:true`,
`dispatchState` dispatched/uncertain) always wins over a stale
`retry.dispatched:false` in the bug monitor — the merged state is
dispatched (or unknown for uncertain), never not-dispatched, and
retry guidance is advised only on proven not-dispatched. A bridge
timeout or malformed/lost reply after a chat command went on the
wire is stamped dispatch-uncertain (`dispatched:null`, inner stage
`op-deadline`/`reply-shape`); CLI guidance for a bare/unstamped
`EXISTING_BROWSER_TIMEOUT`/`EXISTING_BROWSER_RESPONSE_INVALID`
likewise names the unknown dispatch state and check-the-site-tab /
do-not-resend-blindly, and only a proven not-dispatched stamp
keeps the plain try-again wording. `bugs bundle --out` replaces an
existing file only when it is empty or a genuine previous bundle
(full bounded parse, schema and required shape — a file merely
quoting the schema string is refused untouched with the exact
code, inner stage and next step). The bundle itself is one
verified-consistent snapshot (doctor first, then monitor and
diagnostics read twice and shipped only on exact agreement;
unstable evidence fails as `BROWSER_BUG_BUNDLE_SNAPSHOT_UNSTABLE`
at `innerStage=bundle-snapshot-verify`), and its projection screens
every token/code/stage/tally/guidance field for secret-shaped
values with the structural diagnostics fields allowlisted, so a
planted diagnostics line cannot leak a credential into the
shareable file (bug-hunt cycle 67).

Foreign-thread and install-truth guards (bug-hunt cycle 68): a
managed tab already showing an unproven thread refuses a
non-fresh chat not-dispatched at `pinned-thread-drift` (fresh or
discovery replaces the tab instead of clicking inside that
thread), and a turn that lands on a different thread than it
dispatched into is `BROWSER_TURN_UNCERTAIN` do-not-resend — the
foreign text is never served and the proven thread record
stands. Setup accepts only the exact reviewed extension
permission set; dangerous extras (cookies, debugger,
`<all_urls>`, optional permissions) refuse with nothing written.
Self-update protected-directory guards (`node_modules`, `.git`)
fold case everywhere, and the package closure requires unquoted
HTML `src`/`href` and `srcset` candidates to ship, so a truncated
release cannot apply and delete the old install. Windows path
confinement never erases a `.. ` parent segment; ambiguous
all-dots/spaces segments refuse precisely (PowerShell twin
mirrored; execution NOT_RUN on Linux).

Uncertain-turn and install-identity guards (bug-hunt cycle 70):
an uncertain fresh/root turn never records the thread the tab
landed on as continuable — only the exact pre-dispatch proven
managed identity is recorded, so a later turn refuses
not-dispatched at `pinned-thread-drift` instead of dispatching
into a personal thread. Uncertain-turn dedupe tombstones expire
only by time (24 hours), never by unrelated op volume; past a
hard cap new chat work refuses not-dispatched at
`queue-capacity` rather than forgetting a do-not-resend record.
Setup requires the extension manifest key to equal the pinned
MaxRouter identity key exactly, refusing before any write at
`setup-validate`. Self-update writes an apply journal before the
first install file is replaced and clears it only after the
complete apply verifies (or a rollback fully restores the prior
install), so a crash mid-apply is reported
`SELF_UPDATE_INCOMPLETE_APPLY` at `update-apply`, never
up-to-date, and Update repairs it by re-applying the complete
release.

Click, gate and dispatch guards (bug-hunt cycle 69): content
clicks respect native form/link semantics, so discovery cannot
submit or reset a user draft or navigate away through a link,
and a fieldset-disabled Send is never treated as dispatched;
refusals are proven not-dispatched at `click-native-action`,
while a proven Send submitting its own same-origin chat form
stays allowed. Cycle 84 tightens that guard: an ancestor
`<label>` forwarding a second click to its labelled control is
refused (a native interactive control inside a label, which
the browser does not forward, still works), a Send submitting
a GET/default/invalid-method form is refused so the named
composer value can never leak into a navigation query string
(only an exact POST same-origin `_self` submit is allowed),
and enumerated attributes (`type`/`formmethod`/`formtarget`)
match exactly without trimming, as the browser reads them.
Cycle 86: a control carrying popover/invoker activation
(`popovertarget`/`popovertargetaction` or `commandfor`/`command`,
on the control or an ancestor button) is likewise refused
not-dispatched at `click-native-action` instead of clicked;
exact-duplicate model rows (same label and value in one picker
window, in the content catalogue gate, or in the host catalogue)
refuse `BROWSER_CATALOGUE_AMBIGUOUS` instead of collapsing to
one advertised model a selection click could land on either
row of (virtualized overlap across scroll windows still
collapses); and routine discovery/chat no longer steals OS
focus -- the managed tab is created inactive and ops run in
the background tab without activating its window, textarea
fill takes no keyboard focus, and fill/click release focus so
the composer never parks the user's keystrokes. Explicit
Connect (manual sign-in) and a sign-in redirect still surface
the tab, since human action is required there. A background
tab may be timer-throttled or pause site rendering until
viewed; that live behaviour remains to be proven on the
owner's Windows and is not claimed here.
Foreign composer text after a proven fill no longer launders
dispatch truth: corroborated evidence (busy, moved history,
new prompt echo) is judged beside whatever draft now sits in
the composer, and a proven prompt replaced by foreign text
fails uncertain/dispatched do-not-resend with the foreign
draft preserved, never proven not-sent. Native `<dialog>`
surfaces join the gate scans
and an open blocking modal refuses at `gate-dialog` instead of
sending past Terms or a challenge. DeepSeek toggle state reads
explicit ARIA/checked state before styling. Arena mutations
re-check abort/deadline at the mutation boundary (an aborted
click/fill cannot land late; abort after release is uncertain
do-not-resend), and Send/New Chat re-proof compares the exact
draft and composer identity atomically with the click. A
challenge/login gate beside a landed answer is reconcile-only,
never not-dispatched, and a section hint never becomes an
explicit owner choice.

Runtime/stall follow-up: turn preflight now uses the catalogue the
turn already resolved its model from, so a cache expiry between
model resolution and preflight no longer reports the model as
unknown (genuinely unknown membership still fails closed). After a
host restart, reconcile can bind a landed first-turn answer by
hashing user-bubble text in the page against the checkpoint's
durable prompt hash — no prompt text is stored or sent into the
page, and an unmatched bubble still fails closed. An internal
repair item proven never dispatched (challenge or preflight before
the Send click) no longer strands its checkpoint at
dispatch-pending or merges into uncertain after challenge
clearance; the whole host turn still reports prior-dispatch truth
and do-not-resend. Sentence-led explanatory examples ("In this
example, everything works now because...") no longer read as
fake-completion claims, while action claims in example framing
still repair.

Monitor/CLI truth (bug-hunt cycle 44): CLI dispatch guidance also
reads a counted dispatch (`dispatchCount > 0`, top level or in
`counts`) and both dispatched-state spellings, most severe stamp
winning, so a possibly-sent turn is never told "nothing was
resent". A quota flag riding an ambiguous dispatched turn
(uncertain-family code or an explicit unknown/dispatch-pending
stamp) files as uncertain/`blocked-uncertain` with
do-not-resend/check-the-site-tab, quota gate and inner stage still
recorded; proven pre-dispatch and post-submit quota stops keep
their exact quota diagnosis. Genuine dedupe repeats explain their
consumed timeline seqs even when the merged particle is the final
retained event, so a clean timeline no longer reads as
`missingGlobalSeq` corruption; holes beyond the explained repeats
are still named missing.

Host dispatch/account truth (bug-hunt cycle 52): the DSH bridge
resolves every dispatch stamp spelling most-severe-first, and a
dispatched or dispatch-unknown failure carries exact inner stage
plus do-not-resend/check-the-site-tab guidance instead of any
nothing-was-sent wording; proven not-dispatched and unstamped setup
refusals keep their exact step. Account mutations cancelled or
disposed while queued or mid-operation refuse before commit with
exact code/innerStage/nextStep and no partial change, instead of
executing and reporting success.

Monitor guidance truth (bug-hunt cycle 51): the bug monitor's next
action is dispatch-aware for every code family — a proven-dispatched,
counted, or explicitly dispatch-uncertain failure (whatever the
operation label), and unknown dispatch in a post-dispatch-possible
class (access-denied included), advise do-not-resend/check-the-site-tab
with the exact cause, gate and inner stage still recorded, while proven
not-dispatched and unstamped human gates keep their exact manual step.

Existing-browser scope/gate truth (bug-hunt cycle 52): a conversation
identity owned by one agent scope is never served its cached answer,
continued, or closed by a foreign scope — a foreign close is a no-op
and never clears the uncertain-turn quarantine, so a possibly-sent
turn cannot be re-armed for duplicate resend by another agent. A
human-check wait that ends without the tab ever reporting ready
(last state unknown/loading/site-error) now fails closed with the
exact state, inner stage and next step on chat resume, discovery
resume and Connect, instead of dispatching into an unproven tab;
the proven not-dispatched stamp stays exact, and unwired sites keep
their unsupported verdict with zero dispatch.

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
`blocked-launch`, `blocked-timeout`, `cancelled`, `blocked-identity`
(selection/routed identity drifted), `blocked-conversation`
(conflict/busy/draft/checkpoint), `blocked-hang` (an operation
started and never reached a terminal; the verdict names the exact
open operation/stage/since and the next step is
`wait-for-current-operation`), `blocked-other`,
or `unknown-no-evidence`
(nothing recorded yet; next step is always `run-connect-once`).
`working` requires a chat-level success with no later unresolved
failure and no open started-without-terminal operation — a
succeeded sub-particle (launch, tab, discovery,
composer) never masks a chat failure; only a later resolving
success of the same operation supersedes an old open start, so a
chat success beside an open discovery start stays `blocked-hang`
with the open operation named — and a user cancellation is
its own neutral `cancelled` state, never blocked or broke.
An explicit uncertain dispatch stamp on a checkpoint or human-gate
stop is preserved end to end (uncertain outcome, unsafe retry
safety, `blocked-uncertain` verdict, `do-not-resend-check-site-tab`
next step); `start-new-conversation` guidance is given only for a
proven not-dispatched turn. A deeply nested corrupt monitor line
is dropped by name (`integrity.deepNestedLines`, a subset of
`droppedLines`) and never bricks the remaining timeline.
Precision is guarded: every known error code classifies to a
precise cause + next action (never generic
`state-unproven`/`check-site-tab-manually` for a classified
failure), one identical closed inner-stage enum is threaded
content script → background → host validator → monitor → popup
export/report/bundle, and a layout/catalogue/identity/conflict
verdict without its `innerStage` is incomplete evidence by
definition (`test/browser/monitor-precision-guard.test.mjs`).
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
deleted. Confinement compares canonical forms, never raw strings:
an extended-length (`\\?\C:\Users\<user>`), admin-share
(`\\localhost\C$\...`) or trailing-dot spelling of the home folder
is refused exactly like the plain spelling, a parent segment
spelled `.. ` (trailing space) counts as the parent step it names
and an ambiguous all-dots/spaces segment (`...`, `.. .`) is
refused at inner stage `uninstall-pin-unfoldable` rather than
erased and judged as a different folder (bug-hunt cycle 68,
H67-4; the PowerShell uninstaller mirrors this), device/stream forms
(`\\.\...`, `name::$DATA`) are refused outright, and aliases only
the filesystem can resolve (8.3 short names, subst/mapped drives,
junction ancestors) are re-checked in realpath/final-path form
before anything is deleted, with depth counted in folders below
the filesystem root only — the drive letter and the UNC
server/share are not folders, so an alias resolving to a shallow
folder (one folder below a drive or UNC share root) is refused
at inner stage `uninstall-preflight-shallow-alias`, exactly like
a shallow pin (`uninstall-pin-shallow`). Confinement alone is not ownership: a
pinned folder is deleted only with proof it is a MaxRouter-owned
root — the `.maxrouter-owned.json` marker setup/profile/bug-monitor
creation stamps into a root whose contents are MaxRouter-shaped
(a foreign or mixed folder is never stamped), strong legacy
contents evidence (a uniquely named MaxRouter file, a site profile
layout, a config file pair, or a one-root subfolder holding such
an artifact, with no foreign entry anywhere in the tree recursive
delete would remove — the proof covers the whole tree, not only
the top levels, so a foreign file nested at
`browser/<site>/keep.txt` or `config/updates/foreign/` defeats
legacy evidence and is named in the refusal; the only opaque
subtrees are a site profile directory (`<site>/<uuid>/`, a
Chromium user-data-dir) and a self-update rollback backup
(`updates/backup-<version>-.../`), which MaxRouter itself fills
with arbitrary names — generic `browser/`/`config/` names alone,
empty or foreign-filled, prove nothing and are refused by name),
or an
empty folder. A pin naming Documents is
refused by name and nothing is deleted; the fixed default folders
above are MaxRouter's namespace by path only at their expected
location below your home folder — a default folder redirected by
a symlinked/junction ancestor below home (for example
`~/.local/share` pointing elsewhere) needs the same ownership
proof as a pinned folder, and is refused by name without it. The
Linux/macOS manifest copies are held to the same canonical rule: a
copy reached through a symlinked ancestor below home (for example a
redirected `NativeMessagingHosts` folder) resolves outside its
expected location below your home folder and refuses the whole
uninstall at inner stage `uninstall-preflight-alias` before anything
is deleted, so a foreign file that merely carries the manifest name
in the redirected folder is never removed (bug-hunt cycle 82,
H81-2; only the home folder itself may be aliased). Every target is validated
(folder, not a symlink/junction) before anything is deleted, so a
bad target cannot leave a half-deleted install. On Windows the home folder is always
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
other import failure is red. The bun Chromium-fixture tests skip
in the unit matrix only when no Playwright Chromium is installed;
the browser CI job sets `MAXROUTER_REQUIRE_CHROMIUM=1`, runs the
`scripts/require-chromium.mjs` preflight (the fixture executable
must exist and launch) and fails if any fixture test skips there.
The docs gate also runs the committed-documentation truth tests
(acceptance-matrix report, private-ID scan, Magpie `tool_call`
limitation wording), so a docs-only PR cannot drift them. Its
`--ignore-scripts` install skips this package's own `prepare`
build, so the gate runs `npm run build` explicitly before the
package-surface test asserts every `files` entry (including
`dist`) exists on disk; a bare checkout without dependencies or
build output is not a supported way to run that test file.
Awaited bound timers stay ref'd (`test/browser/unref-sweep.test.mjs`):
an `unref`'d bound lets the event loop drain while the awaited
promise is still unsettled, so only background intervals whose work
is not awaited (lock heartbeats, the idle reaper) may `unref`.
The CLI entry (`bin/maxrouter.mjs`) statically imports only
pure-text modules (error/guidance wording, accounts usage lines,
pure `connect`/`bugs bundle` argument parsing); every command module loads
lazily inside the branch that runs it, so help, usage refusals
and `existing-browser setup`/`ping` never parse the doctor,
runtime, drivers or UI first. A guard test in
`test/browser/cli-errors.test.mjs` pins that static import set.
Release-gate decision (recorded 2026-12-24, owner to revisit): a
release requires the 23 checks in `scripts/release-ci-gate.mjs`
(unit matrix, both dependency audits at high+, DSH adapter types,
both tarball smokes, Windows Chromium smoke, the Windows
PowerShell scripts job, 12 Chromium shards)
green on the exact tagged commit; `test/release-ci-gate.test.mjs`
cross-checks every required name against the check names `ci.yml`
actually produces (matrix expansions included), so renaming a CI
job without updating the gate fails in CI, not at release time.
CodeQL (`analyze`), the PR-only
dependency-review workflow (moderate+, native step var-gated) and
the docs gate are deliberately
**not** in that required set yet: dependency-review does not run
on main pushes, so requiring it would make every main commit
unreleasable. The accepted consequence, stated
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
  never echo an untrusted field name. State variants of one picker row
  (disabled/upgrade/locked flags or badges flipping between scroll
  windows) are one catalogue position and never fill `aria-setsize`
  proof for rows that were never rendered; variants merge keeping the
  strongest exclusion evidence. A generic model-picker trigger (no
  identity-bearing selector component, e.g. Gemma's
  `button[aria-haspopup="menu"]`) resolves only in the composer
  neighbourhood, so a lone far profile-menu trigger is never opened as
  the picker or catalogued as models; identity-bearing triggers keep
  resolving from a header. A chat-shaped map without a reviewed model
  picker is never chat-ready (`missingControls` names `model picker`),
  an unknown challenge read after the Send click is never positive
  dispatch evidence (only a proven-visible challenge is; unknown fails
  uncertain, never resent), and AskAI/Infinall candidate bundles must
  prove their challenge outcome with no dispatched turn resent, exactly
  like G4F/T3.
- Uncertain-dispatch quarantine binds to the conversation and its exact
  history, never to the model: switching models cannot resend a possibly
  dispatched turn, stall transitions compare-and-swap on checkpoint
  sequence so a concurrent uncertain record is never erased, and an
  oversize bridge reply after dispatch is reported as possibly sent
  (check the tab, do not resend), never as nothing-sent. A picker
  reporting more than the reviewed 2000-row bound via aria-setsize is
  catalogue-incomplete, never an allocation sized by the page. A picker
  menu that closes mid-collection (a window rendering no rows) is
  catalogue-incomplete at `picker-discover` with the collected-row
  count and reopen/refresh next step, never a partial catalogue
  advertised complete or a target absence proven from a closed menu.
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
