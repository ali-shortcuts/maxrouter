# MaxRouter — Arena owner runbook: manual sign-in, capture and evidence

This runbook is the exact owner procedure for moving Arena from
"public menu labels observed" toward a reviewed chat map, without inventing
readiness. Read [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md),
[ARENA-PUBLIC-CATALOGUE.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md) and
[BROWSER-MAPPING.md](BROWSER-MAPPING.md) first. The mandatory project policy
in [../AGENTS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/AGENTS.md) governs every step below.

## Current status — this runbook changes nothing by itself

- Arena has a **candidate structural driver** (Chat+Text and Chat+Code
  only) built from the signed-in evidence below: role/accessible-name/
  text-anchored locators, no guessed CSS/IDs, no internal API/cookie/
  token. It is enabled only when every locator validates uniquely on
  the current signed-in page; ambiguity, drift, Terms or challenge
  fail closed with zero dispatch, and an uncertain turn is recorded
  and never resent. Web Search/Image/Video/Auto and the `Max Router`
  label are explicit-owner-choice only; Side-by-Side `@` attribution
  is never merged. `liveChatVerified` for Arena stays **`false`**:
  live plugin proof is pending the owner's sign-in in the isolated
  plugin browser, and fixture passes prove decision logic only.
- Signed-in structural evidence was obtained 2026-12-20 in Muse's cloud
  browser (separate from the plugin profile, not the owner machine):
  Mode Chat/Agent; Modality Auto/Text/Code/Web Search/Image/Video;
  picker search with Text/Code/Image/Search filters; Text Models dynamic
  with exact spaced `Max Router` selected plus 19 specific labels in that
  snapshot (never bake the list); side-by-side via `@` adding up to 2
  models; Text at `/text`; a selected named label completed one reply
  and a follow-up after a first-send Terms dialog, with
  `Generating...`/Stop busy shape and Like/Dislike/Copy + Ask followup
  completion shape. This is label/state evidence only — no DOM
  selectors — so Arena remains unmapped/fail-closed until the
  owner-machine inspector capture below supplies roles, attributes and
  counts. Terms acceptance is always the owner's visible choice, never
  automated.
- The lifecycle decision rules over that shape are coded in
  `src/browser/arena-lifecycle.mjs` (pure counts/flags, fixture-proven,
  still no selectors and no dispatch): the Terms dialog is the coded
  stop state `ARENA_TERMS_HUMAN_CHOICE_REQUIRED` checkpointed as
  `paused-terms`; generating requires `Generating...` plus a visible
  enabled Stop; done requires exactly one new assistant element plus
  Like/Dislike/Copy and the Ask-followup composer (the same rule counts
  follow-up turns); error/challenge/checkpoint resume reconciles from
  evidence and never resends. Bug-monitor phases are `terms-gate-seen`,
  `busy-seen`, `completion`, `follow-up-ready`, `turn-error`,
  `challenge-seen` and `checkpoint-resume`.
- Earlier recorded evidence also includes anonymous public-UI menu
  snapshots on 2026-12-19: Mode **Chat** and **Agent**; modalities **Text, Code, Auto,
  Image, Web Search and Video**; 22 visible model labels on Text Direct and
  Side-by-Side and 19 on Code in the latest focused snapshot, with one
  shared Model trigger on Side-by-Side in that anonymous layout. An earlier
  snapshot differed, so the menu is dynamic. Direct returned HTTP 200 but
  exposed no visible picker controls in the latest capture; Agent exposed
  no enabled individual Model selector. See
  [ARENA-PUBLIC-CATALOGUE.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/ARENA-PUBLIC-CATALOGUE.md) for the exact
  labels and run references.
- A later Arena probe stopped at a Cloudflare **HTTP 403** and was not
  bypassed or retried. Image, Video and Search page routes previously
  returned **HTTP 429** and were excluded, not revisited.
- **Battle and Max modes are not in the evidence** and must not be
  documented or requested as available surfaces. `MaxRouter` seen in the
  picker is a website model/router **label** — not this project, not a
  mode, and not evidence of a named backend model (see "MaxRouter label
  proof" below).
- No Arena identity currently holds an L0–L5 tested claim for signed-in
  plugin use. The public snapshot is catalogue evidence only; do not
  relabel it as an owner-account L0 pass, a selectable-model list, or chat
  readiness.

## Rejected approach: arena2api-style token harvesting and direct API use

The following are **rejected for this project, even if they would work,
be faster, or expose more models**:

- Harvesting an Arena session token or cookie from the owner's everyday
  browser, developer tools, storage, or network traffic — by the owner, a
  script, or a third-party "arena2api"-style tool — and forwarding it to a
  local server, another machine, a maintainer, or any other process.
- Replaying Arena's internal/private HTTP or WebSocket endpoints,
  reverse-engineering its request protocol, or calling an unofficial
  Arena API/SDK/client as a chat or model-discovery transport.
- Cookie forwarding, header replay, or any hidden transport that turns a
  browser session into an API credential.

Why: this project's policy is **browser-UI-only**. All upstream chat and
model discovery must use the visible local browser UI, exactly as a person
uses the site; there is no official-API adapter, API-key method, direct
HTTP protocol replay, upstream SDK client, or fallback to one. Website
cookies and tokens stay inside isolated local browser profiles and are
never exported or sent off-machine. A harvested token is an account
credential: forwarding it creates leak and replay risk, can bypass the
site's visible quota, challenge, payment and entitlement controls, and
proves nothing about the visible picker identity, final-answer extraction,
or completion lifecycle that this bridge must verify. If the only way to
make Arena "work" is a token or an internal API, the correct outcome is
that **Arena stays unmapped and fail-closed**.

One narrow exception is not harvesting: the owner may explicitly choose
the plugin's own **Paste own site cookies** entry and paste Arena's own
cookie text (`name=value` or a JSON export) into the host's masked prompt
or the nonce-protected local helper. It is validated before launch,
applied once to a fresh isolated browser profile, never stored in host
config or logs, never exported, and — while the map is missing — is only
step 1 that opens the signed-in page for observation. It never enables
chat by itself, and the cookie value must never be sent to a maintainer as
evidence. An unnamed token on Arena is rejected
(`COOKIE_IMPORT_NAME_REQUIRED`); never paste Google or unrelated-site
cookies, and never paste a cookie into chat, an issue, or a commit.

Also rejected throughout: CAPTCHA/anti-bot solvers or bypasses, proxy or
IP rotation, fingerprint or user-agent spoofing to evade a block, forced
clicks, overlay removal, hidden-DOM dispatch, and switching
account/model/session to evade a quota or rate limit.

## Surfaces in scope and exact identity

This runbook covers exactly three capture surfaces. Every observation and
every later claim is bound to one exact identity tuple — site, surface,
Mode, Modality, provider as shown in the UI (if any), exact model label,
and guest/signed-in state. Evidence never transfers between tuples.

| Surface label used here | What to set and record in the visible UI | Surface-specific risk |
|---|---|---|
| **Chat + Text** | Mode `Chat`, Modality `Text` (the Text Direct view in the public snapshot). Record the exact view name the UI shows; do not conflate it with Direct. | Baseline single-answer surface. Still needs its own composer/send/picker/assistant/completion evidence. |
| **Chat + Code** | Mode `Chat`, Modality `Code` (the Code view; its public picker showed 19 labels and a dialog button whose visible text is `Model` with no `aria-label`). | Code modality is not a coding loop and not local tool calling. Code blocks, copy buttons and any run/preview controls must not be mistaken for the final answer or its terminal marker. |
| **Side-by-Side** | The Side-by-Side view, recording the exact Mode and Modality actually shown (do not assume Chat + Text). | The anonymous layout showed **one shared Model trigger**, not two independent slots. If the signed-in layout shows two triggers, capture each separately; if one, record one. If it renders more than one answer branch, a single-assistant selector is insufficient — see L2 below. Never click a vote/preference control as a side effect; if voting is required to reveal or continue, stop and record that. |

Agent Mode, and the Image, Video, Search, Auto and Web Search modalities,
are out of scope for this runbook. Agent Mode's hidden orchestrator is not
a selectable model, and a modality name being visible in a menu does not
establish access or generation support.

## Preparation (before opening anything)

1. Use the owner's own computer with a graphical desktop, normal network
   access, and the owner's own Arena account. Authenticated capture cannot
   be done from a bot-walled VM; do not try to route around that.
2. Record, without account data: date and time with timezone, OS, browser
   name/version, plugin version and checkout commit, host name/version
   (Magpie/OpenCode/DSH) if used, window size, and the sign-in method
   category you will use (manual website sign-in, or cookie step 1). Do
   not record email, name, avatar, or account ID.
3. Use only the plugin's isolated browser profile or the inspector's
   temporary profile. Never attach, copy, or inspect the everyday browser
   profile.
4. Plan on **sending nothing** in the capture phase. Arena warns about
   conversation sharing/public research: never use confidential material
   in any later probe; only disposable non-sensitive probe turns, and only
   after the separate opt-in in Phase C.
5. One surface at a time, one navigation attempt per surface. If a stop
   rule fires, the session stops — see "Stop rules".

## Phase A — owner manual sign-in and capture (sends nothing)

### A1. Menu inventory with the Arena inspector

1. In the repository checkout on the owner's machine, run
   `npm run inspect:arena`.
2. A temporary isolated Arena browser opens. If sign-in is needed, sign in
   **manually inside that browser** using Arena's normal visible flow,
   including **Continue with Google** performed manually where the site
   offers it. The plugin/inspector never clicks Google, never collects a
   Google password, and never intercepts Google tokens. Never type a
   password or cookie into the terminal. If Google is unavailable, report
   that for the Google route and stop; do not silently substitute another
   method.
3. For each in-scope surface, navigate once with the inspector command
   (`view text` for Chat + Text, `view code` for Chat + Code,
   `view side` for Side-by-Side). These are one-shot navigations: any
   403/429/challenge/access error is a stop condition with no retry. Do
   not visit `view image`, `view video` or `view search` in this runbook;
   those routes previously returned 429.
4. In the browser, yourself set Mode `Chat` and the surface's Modality
   (for Side-by-Side, record the Mode/Modality actually shown), then open
   the Model menu yourself. The inspector never clicks, selects, or sends.
5. Press Enter in the terminal to capture. The inspector emits only
   visible menu labels and simple option states (enabled/disabled/
   selected), redacting raw `data-model-id`/`data-value` attributes.
   It also records menu container/option roles, attribute-presence
   counts (never values), picker filter labels (`Text`/`Code`/
   `Image`/`Search` — exact `Search` is a filter, never the
   `Web Search` modality), exact-vocabulary trigger captures
   (Mode/Modality/Model/Stop/Ask followup), capture phase and route
   scope. If a Terms dialog appears, type `terms`: that is a coded
   stop (`ARENA_STOP_TERMS_GATE`); Terms acceptance is your visible
   choice only and is never automated, clicked through or resent
   around. For Side-by-Side, record the ordered `@` mentions (up to
   2 models); one mention is not a comparison and per-mention
   attribution/vote requirement remain unproven until captured.
   Discovery covers dialog/alertdialog/listbox/menu/tree/grid/
   radiogroup/tablist containers and option/menuitem/radio/tab/
   treeitem rows; a unified picker (search field + Text/Code/Image/
   Search filter chips + model rows in one container) is captured as
   one model picker with `hasSearch` and its filters, never as a
   Modality menu. Each capture also records popup triggers (label
   only when Mode/Modality/Model vocabulary, popup/expanded state),
   attribute *presence* and state semantics (aria-selected/checked/
   pressed, data-state enum — never attribute values or ids), the
   route template (conversation ids replaced) and the lifecycle
   phase (terms-gate / generating / menu-open / completed / idle)
   from exact labels such as `Generating...`/Stop and
   Like/Dislike/Copy. A Terms dialog is recorded as a human gate
   only; the inspector never accepts it. Every inspector stage is
   recorded in `maxrouter-bugs.jsonl` with route template, phase,
   bounded counts and `dispatchCount: 0`.
6. Declare the auth state in the terminal: `signed-in` only if you
   actually signed in manually in this isolated browser (owner-declared;
   the inspector never reads credentials or account identity), or
   `guest` for an anonymous capture. `ownerMappingReady` in the summary
   is true only for a complete Text/Code/Side-by-Side capture with
   signed-in declared, no stop code, AND complete
   trigger/attribute/phase/scope evidence (`scopeEvidence.complete`:
   view, route path, selected Mode/Modality, picker filter and auth
   must agree per surface; the legacy `/text/direct` alias never
   proves `/text` scope). Menu completeness alone is not mapping
   readiness; anonymous captures are catalogue evidence only. Even
   then, dispatch stays fail-closed until a reviewed map change.
7. After all three surfaces, enter `summary` for the latest-per-surface
   inventory and deduplicated label index. Review the JSON before sharing
   it (see "Evidence to send"). Do not merge captures from different
   sessions into one catalogue; a label that disappears is drift, not a
   current listing.
8. Quit with `q`. The temporary profile is deleted on exit. This is a
   catalogue/structure diagnostic only — not a chat map, not a persistent
   connection, and not generation acceptance.

### A2. Signed-in structural capture through the host connection

1. In Magpie/OpenCode, choose **Arena**, then exactly one of the two host
   entries:
   - **Connect website** — an isolated browser opens; sign in manually in
     the visible website flow as in A1 step 2; or
   - **Paste own site cookies** — paste only Arena's own cookie text
     (`name=value` or a JSON export) into the masked prompt, or the
     nonce-protected local helper if the host supplies no prompt value.
     Validation happens before any browser launch; a valid paste starts
     the isolated browser on the signed-in site. Never paste Google
     cookies or a password, and never paste a cookie anywhere else.
2. On **Connect website**, choose **Observe page and report (chat map
   missing)** on the local helper after manual sign-in; on the cookie
   path, confirm after the paste. Expect the helper to report only which
   generic controls are visible (or the precise access stop, below) and
   to return `BROWSER_MAPPING_REQUIRED` with HTTP 409. That is the
   correct fail-closed outcome: it does not connect chat and sends
   nothing. Do not loop through repeated sign-in/import attempts to
   "fix" it — no cookie can supply the missing map. Keep the session
   open for inspection, or cancel; cancelling closes the window and
   keeps the isolated profile on your computer for later mapping.
   The separate CLI `--google` path fails fast while the map is missing
   (no browser/profile, Continue with Google not reached) and names
   Connect website / this inspector as the signed-in mapping route;
   that is not a Google sign-in failure and starts no fallback.
   Every stage above is recorded in the local bug monitor
   `~/.local/share/maxrouter/browser/diagnostics/maxrouter-bugs.jsonl`
   (structured site/step/section/model-label/timing/error-class/
   page-fingerprint/outcome only; no credentials, cookies, personal
   data or prompt/page content). Send that file complete with the
   capture packet.
3. Manually set each in-scope surface in the visible UI (Mode, Modality,
   view) and record structural evidence only, per surface:
   - composer: exactly one visible editable composer, or the exact count
     if not one;
   - Send control: exact count, visible label/accessible name, and its
     enabled state with an empty composer. Only if the capture plan
     explicitly includes it, type a disposable non-sensitive placeholder,
     record whether Send becomes enabled, then delete the draft without
     sending. Never press Enter to "test" Send in this phase;
   - New Chat control: exact count and label; whether using it (only if
     explicitly in the capture plan) settles to an empty composer/history;
   - model picker: trigger count (especially Side-by-Side: one shared
     trigger or two), trigger label/accessible name, option count, and
     per-option visible label with enabled/disabled and checked/selected
     state; whether the menu closes and reopens with the same labels and
     selection. The inspector also records picker search presence and
     whether it is prefilled (never the search text), filter chip labels
     and the active chip, and identity attribute NAMES with row counts
     (never attribute values or backend IDs) so `modelIdAttribute` can be
     pinned from the capture. Capture with the search empty and the
     filter on All or this surface's modality: a prefilled search or a
     mismatched/unknown active filter is a filtered subset and the
     surface stays partial (`ARENA_SURFACE_PARTIAL_FILTERED_MODEL_MENU`),
     never a complete catalogue. Duplicate labels in any visual
     spelling (including `Max Router` beside `MaxRouter`) stay
     ambiguous; the exact spaced `Max Router` is a router label, never
     a named backend model;
   - Mode and Modality menus: exact visible choices and which is selected.
4. Assistant/completion structure may only be observed from an
   **already-completed non-sensitive reply** if one exists on that exact
   surface: final-answer element counts for 0/1/2 answers, reasoning vs
   final-answer separation, any terminal marker inside the answer,
   busy/Stop lifecycle states, and any visible error marker. Record
   counts and states, never the reply text. If no completed reply exists,
   record "assistant structure unobserved" and stop that surface — do not
   send a message in Phase A to create one. A manual website turn to
   create mapping evidence is a dispatch and needs its own explicit
   opt-in, one surface at a time, exactly one non-sensitive turn, no
   retry; it is still not a plugin L2 result.
5. A manual model selection during capture is an observation only. It is
   not plugin L1 (see below), and selection must never be followed by a
   send in this phase.

### Phase B — reviewed map and offline fixtures (maintainer, no live sends)

The maintainer turns Phase A evidence into a proposed selector map plus
synthetic fixtures (ambiguity, disabled/duplicate options, delayed
rendering, selection failure, error states, no duplicate Send), and the
map must pass the offline `requireChatMapping` gate per surface. A
chat-shaped map alone is not model evidence, and passing the offline gate
is not live acceptance: `liveChatVerified` stays `false`. A layout change
after this point fails closed and requires reviewed selector updates —
never autonomous selector guessing.

Section-switcher wiring (`src/browser/arena-switch-wiring.mjs`, lane B3)
already connects the routing decision to the switcher state machine on
the runtime/provider path: every dispatch-allowed Arena turn — a routed
switch, an explicit section choice (`arenaSection` / `arenaOwnerChoice`
host metadata), an explicit Auto/MaxRouter router choice, or a plain
stay in the remembered section — must be verified or landed between
turns and announced before dispatch, with wrong-section observations
refusing dispatch. A remembered section is a claim, not evidence: a
page that drifted to another section refuses instead of dispatching
under the wrong section-scoped identity. Placeholder trigger text
(for example a bare `Model` button), duplicate picker labels in any
visual spelling, and HTTP 401/403/other error observations are coded
fail-closed stops, never a model identity or a dispatch. Production installs no section driver or signed-in section
evidence, so those turns fail closed
(`BROWSER_ARENA_SECTION_UNMAPPED`) with no guessed selectors and no
announcement; Auto/MaxRouter remain explicit-owner-choice only and
switching to Auto/Search/Side-by-Side never enables agent dispatch.
Tool-bearing agent turns may switch Text <-> Code only between tool
turns: a pending tool call, marker/guard/ack repair, chunk delivery,
generating, dispatched-uncertain or Terms gate blocks the switch, a
checkpoint carrying a pending call or repair stamp is never reused
across sections, and a landed switch re-instructs the sequential
text-marker bridge under a new checkpoint scope. Web Search,
Side-by-Side/`@`, Auto, Agent, Image, Video and the `Max Router`
label-as-section never carry tool turns; exact `Max Router` inside
Text/Code requires explicit owner choice plus observed catalogue
scope and is never a named backend model or native tool calling.
Fixture/simulated-evidence tests prove the wiring offline only and
change no readiness flag.
Section-switcher and lifecycle production wiring
(`src/browser/arena-production.mjs`, round 3) connects the routing
decision, the `ArenaSectionSwitcher` state machine, its dispatch
guard, and the lifecycle evaluator on the runtime/provider path:
every dispatch-allowed Arena turn — a routed switch, an explicit
section choice (`arenaSection` / `arenaOwnerChoice` host metadata),
an explicit Auto/MaxRouter router choice, or a plain stay in the
remembered section — must be verified or landed between turns,
announced, guard-re-verified, and pass the lifecycle gate (only an
observed empty/not-dispatched turn proceeds) before dispatch, with
wrong-section observations refusing dispatch. A remembered section
is a claim, not evidence: a page that drifted to another section
refuses instead of dispatching under the wrong section-scoped
identity. Placeholder trigger text (for example a bare `Model`
button), duplicate picker labels in any visual spelling, and HTTP
401/403/other error observations are coded fail-closed stops, never
a model identity or a dispatch. Production always installs the
switcher with an absent driver and no lifecycle reader, so those
turns fail closed with exact `BROWSER_MAPPING_REQUIRED`, no guessed
selectors, no announcement and no dispatch; a Terms observation is
`ARENA_TERMS_HUMAN_CHOICE_REQUIRED` (human choice only, never
auto-accepted). Auto/MaxRouter remain explicit-owner-choice only
and switching to Auto/Search/Side-by-Side never enables agent
dispatch. Fixture/simulated-evidence tests prove switch, guard,
Terms and lifecycle integration offline only and change no
readiness flag.

### Phase C — plugin live probes (explicit opt-in, per exact identity)

Only after Phase B, and only with explicit owner opt-in for that exact
identity tuple, may L2-and-above probe turns be dispatched through the
plugin: fresh nonce per probe, exactly one uncached dispatch per probe
turn, no retry, resend, failover, or silent model switch. A blocked
result (challenge, login, rate limit) is inconclusive, never a pass. An
uncertain dispatch is never resent; it is reconciled from evidence.

### Phase D — installed-host acceptance (separate per host)

Magpie, OpenCode and DeepSeek Harness acceptance are separate gates per
host and version. A scripted-double host proof, a fixture tool loop, or
another host's result does not transfer to Arena or to a different host.

## Evidence bar L0–L5, per surface

Tiers are L0 Listed, L1 Selectable, L2 Answers, L3 Continues, L4 Tool
marker, L5 Coding loop. A model may be claimed only at the highest
**contiguous, unexpired** tier proven for one exact identity tuple; never
skip tiers or infer a claim from another model, surface, mode, modality,
provider, account state, or session. Failure or identity drift downgrades
the claim. Evidence records carry hashes, counts and flags only — never
prompt or answer text, nonces, conversation IDs, private URLs, or
cookies. Unit, fixture, or injected-probe passes prove decision logic
only.

- **L0 Listed** — sends and selects nothing. The exact label is visible in
  the picker for that surface/Mode/Modality in the signed-in state, with
  trigger count, option count, and enabled/disabled/selected state
  recorded from a fresh capture. Applies identically to Chat + Text,
  Chat + Code, and Side-by-Side; a label listed on one surface is not
  listed on another. A disabled/Upgrade row is "observed, not selectable"
  and is never advertised as usable.
- **L1 Selectable** — still no dispatch. Plugin discovery lists the model
  under its scoped identity for that tuple, selection is confirmed by
  checked state and/or the reviewed trigger label, the selection survives
  menu close/reopen and the pre-Send recheck after composer input, and
  duplicate/ambiguous labels fail closed instead of guessing. On
  Side-by-Side, each trigger is proven separately: one shared trigger
  supports one identity scope, never two model slots. Manual clicking in
  Phase A is not L1.
- **L2 Answers** — explicit opt-in; one dispatch; the final answer is
  extracted exactly (fresh-nonce match recorded as a flag/hash), busy/Stop
  reaches a genuine terminal state with stable final text, no mapped
  error is present, and the assistant count increments by exactly the
  expected amount with reasoning, user text, and sidebar content excluded.
  Chat + Code must additionally prove code-block content is extracted as
  final text without copy/run controls contaminating it. Side-by-Side
  must additionally define, in the reviewed map, how many answer branches
  render, that every branch reached a terminal state, and which branch
  text the bridge returns — picking the first branch or clicking a vote
  control without that reviewed rule is not L2.
- **L3 Continues** — same tab, conversation, model, account, surface,
  Mode and Modality; only the new turn is sent; a second fresh-nonce
  answer is exact; prior-answer history validates; repeating the completed
  request returns cache with no extra dispatch; model drift is refused
  rather than reselected. A new chat, surface switch, or model switch
  starts a new identity and a new claim. On Side-by-Side, continuation
  must prove the same branch structure across both turns.
- **L4 Tool marker** — the model returns exactly one sequential
  `[[MAXROUTER_TOOL_CALL]]` request for an allowed host tool, the host
  executes it under its own permissions, the correlated result is
  returned, and the model continues to a final answer. Malformed or
  multiple markers are not executed. L4 proves only this text-marker
  bridge, never native website tool calling — including on Chat + Code,
  where the modality name proves nothing about tools.
- **L5 Coding loop** — a host-run loop in a disposable workspace (read,
  edit/write, and a verification step through the host's own tools, with
  the file change checked), for that exact identity and that exact host.
  The built-in probe has no coding loop, so L5 stays blocked/unproven
  unless the host supplies its own probe; it must never be faked, and
  never run against a real project for evidence.

`tool_call` may be advertised only for a validated, unexpired L4-or-above
claim for the exact identity. Until then Arena models — if listed at
all — read as untested with `tool_call: false`, and `liveChatVerified`
remains `false` until full site acceptance (reviewed map, completed
runtime response, same-conversation follow-up, and installed-host flow)
is separately verified.

## MaxRouter label proof

`MaxRouter` must be extracted and listed like any other visible picker
label when it is actually present and enabled — and proven, not assumed:

1. Capture it in the Phase A1 inspector `summary` for the exact surface,
   showing the exact spelling/case `MaxRouter`, the surface it came from,
   and its enabled/disabled and selected state. A label seen on Chat +
   Text does not prove it on Chat + Code or Side-by-Side; capture each
   surface separately.
2. Record the full option count and trigger count for that picker, so the
   label's presence is bound to a complete menu capture, not a cropped
   fragment. Position in the list is not identity.
3. Reopen the menu in the same session and confirm the label and its state
   are unchanged. If it disappears or changes state between captures,
   record the drift and do not merge snapshots into a claim.
4. If more than one `MaxRouter` row or more than one trigger shows it,
   record each occurrence separately. Duplicate labels with
   indistinguishable identity fail closed; never deduplicate by label
   alone, and never send raw opaque attributes (`data-model-id`,
   `data-value`) as evidence — counts, states, and the inspector's
   redacted output are the evidence.
5. Classification is fixed: `MaxRouter` is a **router label**
   (`kind: "router"` in discovery), never presented as a named backend
   model, provider, mode, or this project. Listing it (L0) does not make
   it selectable (L1), answering (L2), tool-capable (L4), or a coding
   agent (L5); each tier needs its own proof above, and whatever backend
   the site routes it to remains unknown and unclaimed.

## Stop rules — 403 / 429 / challenge and friends

Stop means: no retry, no resend, no failover, no model/account/session
switch to evade, no bypass attempt, and no further surfaces in the same
session to work around the block. Record only the surface, time, status
or error code, and dispatch count (including "unknown" if uncertain).
A blocked result is inconclusive — it neither passes nor fails the model.

| Signal | Required action |
|---|---|
| **HTTP 403 / access denied / bot wall** | Stop the session. The isolated window/profile are preserved open (inspector: until you quit with `q`, then its temporary profile is removed) so an ordinary website check can be completed manually there; Continue with Google was not reached. Do not retry, reload, rotate IP/proxy, spoof fingerprint or user-agent, forward cookies, or fall back to an internal API. Report surface + status + time and send `maxrouter-bugs.jsonl` complete; any later attempt needs fresh owner authorization and normal manual access. |
| **HTTP 429 / rate limited** | Hard stop for Arena in this session. Do not retry, do not revisit excluded routes, and do not switch model, account, or network to evade the limit. |
| **CAPTCHA / interactive challenge** | Nothing is dispatched while a challenge is present; the plugin pauses (`BROWSER_CAPTCHA_REQUIRED`) and never solves or bypasses it. The owner may complete an ordinary visible challenge manually, once, in the already-open isolated browser. If it loops, escalates, demands payment, or access is still denied afterwards, stop. If a turn's dispatch is uncertain because of the challenge, never resend it. |
| **Login loop / 401 / session expired** | Stop. Do not automate email/password sign-in, collect credentials, or repeatedly re-import cookies. Report the sign-in method category and where it stopped. |
| **Payment, Upgrade, quota or entitlement gate** | Stop that identity. A gated label is not selectable; do not advertise it and do not try another account to evade the gate. |
| **Layout drift** (composer/Send/trigger count not exactly as mapped, duplicate labels, hidden controls, changed menu) | Fail closed for that surface. Record counts and window size; do not hunt through repeated resizes, forced clicks, or overlay removal. Selector changes need reviewed evidence (Phase B). |
| **Send/model anomalies** (Send enabled on empty composer, disabled after input, selected label changes before Send, assistant count unexpected, reasoning merged into final text, Stop never clears, mapped error appears) | Stop; no second send. Record counts/states and the error code only. |
| **Uncertain dispatch** (timeout, crash, closed tab, unknown whether Send landed) | Never resend or replay. Record dispatch count as unknown and reconcile only from visible evidence under maintainer direction. |

## Blocked? Legitimate alternatives only

Research verdicts with sources are in
[HARDENING-PATTERNS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/HARDENING-PATTERNS.md) (Arena night research,
rows 15–22). In short: a block changes the *evidence route*, never
the transport. Owner-machine manual access in the isolated profile,
observe-only inspector capture, owner-proposed locators judged by the
offline locator-quality gate (fragile/positional/opaque-attribute
selectors are rejected by slot + code, values never echoed), and
synthetic-fixture regression are the alternatives. Cloud/residential
browsers, proxy/IP rotation, attaching to the everyday Chrome
profile, HAR/trace recording or sharing, vision/coordinate clicking,
self-healing selectors, CAPTCHA solving, and token/cookie export are
rejected — each is the arena2api-style approach under another name,
and Arena stays fail-closed instead.


## Evidence to send

Send one packet per surface/session, reviewed and redacted first:

```text
Arena capture packet
- Date/time + timezone:
- OS / browser + version / window size:
- Plugin version + checkout commit / host + version:
- Surface: Chat + Text | Chat + Code | Side-by-Side
- Mode / Modality exactly as shown:
- Sign-in method category: manual website sign-in | cookie step 1
  (never the credential itself)
- Inspector summary JSON for this surface (reviewed, redacted):
- Trigger count / option count / MaxRouter label state:
- Composer / Send / New Chat counts and states:
- Assistant structure: observed counts/states, or "unobserved":
- Dispatch count this session: 0 for Phase A (state any exception)
- Status / error codes exactly as shown (403, 429,
  BROWSER_MAPPING_REQUIRED, BROWSER_CAPTCHA_REQUIRED, ...):
- What stopped the session, if anything:
```

Also send, complete and after review: the bug monitor file
`~/.local/share/maxrouter/browser/diagnostics/maxrouter-bugs.jsonl`
(structured stage/outcome/error-class/timing/page-fingerprint events;
no credentials, cookies, personal data or prompt/page content; see
[DIAGNOSTICS.md](DIAGNOSTICS.md)). Also acceptable: the sanitized
diagnostics file `~/.local/share/maxrouter/browser/diagnostics/arena.jsonl`
(structural counts and allowlisted control labels only), and
screenshots cropped tightly to the
picker or controls with sidebar, account area, chat text, and URL bar
excluded. Prefer inspector JSON over screenshots. For Phase C probes,
send hashes, counts, flags, tier attempted, and exact-match yes/no — not
the nonce or the text.

## Never send

- Cookies, session tokens, passwords, one-time codes, Google credentials,
  or API keys — in any form, including "just the value", screenshots of
  cookie/storage panels, or exports from the everyday browser.
- HAR files, network request/response payloads or headers, storage state,
  `localStorage` dumps, browser profile directories, or raw page HTML/DOM
  that contains chat or account content.
- Private conversation URLs or IDs, email, name, avatar, account ID, or
  billing details.
- Prompt or answer text, probe nonces, or screenshots showing sidebar
  history, conversation titles, or the account area.
- Raw opaque model attributes (`data-model-id`, `data-value`) or any
  internal endpoint URL discovered in page or network inspection. Finding
  such an endpoint is not evidence to use it; using it is the rejected
  approach above.

If a credential is accidentally exposed anywhere, stop, do not forward it
further, sign out/revoke that session through Arena's normal UI, and tell
the maintainer only that an exposure occurred — never the value.

## Done criteria for this runbook

A capture session is complete when each in-scope surface has either a
reviewed evidence packet as above or an explicit stop record, the
dispatch count is stated, and no readiness flag has been changed on the
basis of capture alone. Arena remains fail-closed with
`liveChatVerified=false` until Phase B–D evidence exists and is recorded
in [READINESS.md](https://github.com/ali-shortcuts/maxrouter/blob/main/docs/READINESS.md).
