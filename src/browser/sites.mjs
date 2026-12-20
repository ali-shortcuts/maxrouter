import { canonicalModelLabelKey, classifyModelLabel, isPlaceholderModelLabel } from "./model-identity.mjs"

// This is a closed allowlist, not a configurable endpoint registry.
// Conversation URLs are deliberately not defaults: never reopen somebody's old chat.
const definitions = [
  {
    id: "duckai", label: "Duck.ai", url: "https://duck.ai/", anonymous: true,
    // Assistant selector from LIVE DOM evidence (owner DevTools, 2026-12-10,
    // completed guest chat, one turn, model GPT-6 Luna; Elements find
    // "Hello! What would you like to work on?", 1 of 1):
    //   h3[data-response-heading="active"] ("Duck.ai said", visually hidden)
    //   ~ div div.space-y-4.whitespace-normal > p (final-answer text)
    //   then div[data-message-actions="true"] (action row), then
    //   form[data-chat-footer="true"] (composer).
    // The selector anchors on the stable per-turn heading attribute plus
    // stable Tailwind utilities (space-y-4, whitespace-normal). NO
    // build-hashed class is pinned anywhere: the observed classes
    // (lowRs8AJr4CRGAgaWAlx, NqEKrz_7_m5WAEP0iQsi, IBx5GIRzX4uCP2RiGcHQ,
    // Ev3dKFMTWJVQqppdyOo3, P_VbgfSc1lfUKVx4fL38, FiWIqx2iP14IVKqQ2gf8,
    // oAlVHwqPROPOzHV0Ivi2, mdf7OSVQjJReJd0mRUCv, euqpt1GULXCjy40V7MUd,
    // MQia3ACWPen6rnvdhnil) look build-hashed and may change on redeploy.
    // The container (not the <p>) is the assistant element so a
    // multi-paragraph answer renders as one element; selecting the <p>
    // would trip BROWSER_AMBIGUOUS_RESPONSE. Residual risks: whether
    // older turns keep data-response-heading="active" is UNVERIFIED
    // (one turn only), so multi-turn counting is not proven; the
    // collapsed lowRs8AJr4CRGAgaWAlx sibling and the collapsed
    // MQia3ACWPen6rnvdhnil div are UNSEEN (contents unknown); the
    // data-dark-theme wrapper div's class was cut off in the evidence
    // (unknown). A markup change fails closed, never silently misreads.
    // done stays undefined: no terminal marker was observed INSIDE the
    // answer container, and sendChat only checks done as an answer
    // descendant. div[data-message-actions="true"] and "Jump to latest
    // response" are siblings/page-level corroborating markers, recorded
    // here but not wired as done. Completion is Stop detach plus 300 ms
    // text stability (the Gemma pattern). error is role-based:
    // p[role="alert"] was seen in both stalled VM runs; its hashed class
    // is NOT pinned, and no alert was present in the completed chat.
    // Guest-only for this integration: manualGoogleStatus("duckai") is
    // "not-offered". Never invent Google support for Duck.ai.
    // Send control, live guest evidence 2026-12-16: the empty composer
    // has NO send button (rightmost is Start voice chat, plus Dictate);
    // typing hides voice/dictate and reveals an enabled blue up-arrow
    // whose accessible name is "Send" (role button), NOT "Ask". The
    // post-answer Reply composer repeats the empty state. The previous
    // map selector button[type="submit"][aria-label="Ask"] matched zero
    // visible elements after fill (owner v0.1.10 banner send=0).
    // Readiness/discovery must never require Send in an empty composer;
    // sendChat resolves it after fill through the candidate set in
    // ui.mjs (map selector, Send/Ask/Submit labels, composer-form
    // submit), failing closed on ambiguity.
    // Send-label DRIFT correction, live evidence 2026-12-19: after
    // typing, the revealed control's accessible name was "Ask" and
    // button[aria-label="Send"] matched n=0. That supersedes any
    // reading of the 2026-12-16 evidence as a stable "Send, NOT Ask"
    // label: the label drifts between loads/variants. The production
    // selector below stays button[aria-label="Send"] unchanged: the
    // ui.mjs candidate tiers already cover the map selector, then
    // "Send", then "Ask"/"Send message"/"Submit" after fill, and
    // re-pinning the map to "Ask" on one sighting would only pin the
    // opposite drift. Candidate-tier safety is ui.mjs territory; no
    // selector change is justified by this observation alone.
    selectors: {
      composer: 'textarea[name="user-prompt"]', send: 'button[aria-label="Send"]',
      newChat: 'button:has-text("New Chat")', busy: 'button[aria-label="Stop generating"]',
      assistant: 'h3[data-response-heading="active"] ~ div div.space-y-4.whitespace-normal',
      error: 'p[role="alert"]',
      modelTrigger: 'button[data-testid="model-picker-button"]',
      modelOptions: 'button[role="menuitemradio"]', modelIdAttribute: "data-testid"
    }
  },
  {
    id: "g4f", label: "G4F Chat", url: "https://g4f.dev/chat/", anonymous: true,
    // PARTIAL MAP. Guest chat PROVEN working by live probe 2026-12-10
    // (guest-only Playwright, 1 send "Reply with exactly: OK", completed
    // ~6 s, exact "OK"; oma-round3-evidence/result.json) — but the
    // plugin still cannot run chat: no assistant selector satisfies the
    // runtime's consumption contract (see below), so requireChatMapping
    // fails and liveChatVerified stays false. A VM guest send does NOT
    // by itself satisfy installed-host acceptance.
    // First-visit gate (earlier evidence, two fresh profiles, 0 sends):
    // a same-origin full-viewport iframe.hljs-iframe[title="Language
    // selection"] holding a "Continue" button; it does NOT clear on its
    // own. The 2026-12-10 probe cleared it via Continue (4th
    // consecutive clear). Completing it is a human graphical choice
    // inside the iframe; the plugin must never click inside it, force a
    // click, or remove it.
    // Consent modal: GONE after the authorized
    // button#ai-consent-accept click (overlay/dialog/button
    // visible=false, rect 0x0). Cake panel: toggle OFF once collapsed
    // it (panel shrank, "CAKE BAKER OFF", elementFromPoint at the Send
    // centre now the paper-plane icon — no longer covered). The plugin
    // never clicks consent or the cake toggle; these are human choices
    // in the isolated browser, recorded here as observed facts.
    // newChat button[aria-label="Start a new conversation"] opens a
    // usable composer textarea#userInput.box + #sendButton. select#model
    // 97/97 enabled, value "auto" (catalogue 94 -> 95 -> 97 across
    // loads — never hardcode it; discovery reads live options only).
    // busy is PROVEN: div.stop_generating visible without
    // -hidden at 3 s during generation, then gains class
    // stop_generating-hidden + 0x0 rect when done. The selector below
    // matches exactly that.
    // assistant: REMOVED, not replaced. The prior source-reviewed
    // default ".message:has(> .assistant) .content_inner" matched 0
    // live elements: both turns are plain div.message with NO
    // ".assistant" child and NO class-level user-vs-assistant
    // distinction. Assistant turn = the 2nd div.message in
    // main.chat-container; its answer is in div.content_inner > p
    // ("OK"), prefixed with provider text (the probe records the exact
    // prefix — a provider host plus model id plus "OK (1 words, 2 chars,
    // 101 tokens, 0.01$) Edit"). User turn = the 1st div.message ("Reply with
    // exactly: OK (4 words, 18 chars, 13 tokens) Edit"). The only
    // discriminator is order + provider-prefix text.
    // Why no selector safely satisfies the contract: the runtime
    // counts assistant matches (expectedAnswers before submit,
    // expectedAnswers + 1 after) and reads nth(expectedAnswers), and
    // checks done only as a DESCENDANT of that element. "div.message"
    // matches BOTH turns (count 2 after one turn, so the runtime would
    // refuse with BROWSER_AMBIGUOUS_RESPONSE). Order-based forms
    // (nth-child / nth=) assume a sibling structure and strict
    // alternation the probe did not establish (main.chat-container has
    // 6 children; the turns' parent/sibling relation is not in the
    // evidence) and would break multi-turn. A provider-prefix match
    // cannot be pinned because the prefix varies per provider/model.
    // div.stop_generating is page-level, not inside div.message, so it
    // can only serve as busy, never as done. Error behaviour is NOT
    // proven (no error occurred in the probe). Do NOT force a selector.
    // What would settle assistant: (1) a DOM snapshot showing each
    // turn's children (does the user turn have .content_inner? any
    // distinguishing child/attribute?), (2) a multi-turn snapshot (2
    // user + 2 assistant div.message) confirming the counting form
    // holds across turns, (3) either a descendant completion marker
    // inside the assistant element or a runtime change to accept a
    // page-level done signal. Until then chat is blocked before any
    // submit; catalogue inspection still works via discoverUIModels.
    // NEW STRUCTURE, probe evidence 2026-12-19 (supersedes the
    // 2026-12-10 "no .assistant child" structure above; the layout
    // changed): turns are now siblings under section.chat-body.
    //   user:      div.message[data-index] > div.user
    //              + div.content > div.content_inner
    //   assistant: div.message (no data-index) > div.assistant
    //              + div.provider[data-provider] + content_inner
    // ".message:has(> .assistant)" matches again, so the candidate
    // extraction form ".message:has(> .assistant) .content_inner"
    // is structurally plausible once more (descendant form: whether
    // the assistant content_inner is additionally wrapped in
    // div.content is not established by the evidence shorthand, and
    // the descendant form matches either nesting while excluding the
    // div.provider sibling). BUT the same probe proved three
    // blockers: (i) catalogue empty — model select 1 placeholder /
    // 0 enabled values, page text "Models 0", while the provider
    // select showed 88/40 enabled; provider choices are not models
    // and must never be advertised as the catalogue. (ii) Fallback
    // multiplicity — one dispatch produced TWO assistant messages
    // (default provider, then kilo fallback; both provider errors;
    // busy ~82 s), so a turn does not reliably yield exactly one
    // assistant element, and provider error text sits where an
    // answer would be read. The probe's counting contract rightly
    // refused that turn. (iii) Multi-turn alternation under the new
    // structure is unproven (no 2 user + 2 assistant snapshot).
    // Probe deviation, recorded honestly: 2 dispatches total, the
    // second after a misclassified error completion. That is probe
    // behaviour, not plugin behaviour; the plugin never retries a
    // submitted message or fails over to another provider.
    // DECISION (2026-12-19): the candidate assistant selector is
    // recorded in this comment and the SITE_SURFACES inventory only,
    // NOT in selectors below. There is no "partial/reviewed but
    // disabled" selector field: recording it in the map would make
    // requireChatMapping PASS (composer/send/newChat/assistant/busy
    // all present) and enable dispatch against a zero-enabled-model
    // catalogue with a proven two-assistant fallback — the opposite
    // of fail-closed. Assistant-mode surplus handling makes it
    // worse: distinct surplus texts are accepted as thinking+final
    // in ui.mjs, so two distinct provider-error messages could
    // return the second error as the "answer"; only the strict
    // turn-pair count refuses surplus turns outright. The map stays
    // fail-closed until ALL of: (1) enabled model values exist in
    // #model, (2) a successful turn on a human-chosen provider
    // yields exactly one assistant message, (3) multi-turn
    // alternation is proven under the new structure. Only then may
    // a reviewed map change pin the candidate; never from fixtures
    // or this comment alone.
    // TURN-PAIR MECHANISM (fixture-proven, NOT enabled here): the
    // runtime now supports an explicit opt-in turnMode:"turn-pair"
    // map (turn + turnAnswer selectors, strict user/assistant
    // alternation proof, reviewed turnExclude metadata removal; see
    // validateTurnMode below and ui.mjs). This production map stays
    // FAIL-CLOSED because the evidence is still insufficient:
    // (a) turn structure now observed for one turn (2026-12-19,
    // above) and a turnAnswer form discriminated by the .assistant
    // child is structurally plausible, but it is NOT reviewed for
    // production: exact content_inner nesting on the assistant turn
    // and the location of the "(N words, ... tokens, $) Edit"
    // metadata under the new structure are unestablished, and
    // arbitrary regex/prefix guessing is forbidden; (b) multi-turn
    // alternation unproven — no 2+2 turn snapshot exists under the
    // new structure; (c) one dispatch yielded TWO assistant
    // messages via provider fallback (both provider errors), which
    // strict turn counting refuses but which proves a successful
    // exactly-one-assistant turn on a human-chosen provider has not
    // been observed; (d) the model select had ZERO enabled values
    // at the 2026-12-19 check (1 placeholder, "Models 0"), so even
    // discovery currently fails closed. Enabling requires the three
    // conditions in the DECISION above, then a reviewed map change;
    // never enable from fixtures alone.
    // No Google button exists anywhere in the reviewed UI, so
    // manualGoogleStatus("g4f") is "not-offered".
    selectors: {
      composer: "#userInput", send: "#sendButton", newChat: 'button[aria-label="Start a new conversation"]',
      busy: ".stop_generating:not(.stop_generating-hidden)", modelSelect: "#model"
    }
  },
  {
    id: "askai", label: "AskAI.free", url: "https://askai.free/", anonymous: true,
    // No map. Live guest DOM re-checked 2026-12-10 (Playwright, guest only,
    // no login/trial/cookie, 0 sends) on https://askai.free/ AND
    // https://askai.free/ai-chat — HTTP 200, no CAPTCHA, body class
    // "landing". The stale IDs #messageInput, #sendButton and #newChatButton
    // are ABSENT (count 0 on both pages) and were REMOVED here; do not
    // re-add them without live DOM evidence from a permitted usable chat
    // session. The only textarea is the landing hero form
    // textarea#heroTextarea.lp-textarea (name="initialQuery") inside
    // form#heroForm (GET /chatgpt-4o) — NOT a chat composer; never submit
    // it as chat. No model picker exists for guests (no select, no picker
    // trigger; the /ai-chat headings only name models in landing links —
    // never hardcode them). No assistant/busy/done/error marker exists.
    // Google IS offered in the DOM as a hidden link
    // a.btn.btn-google[href="/auth/google"] ("Sign In with Google") inside
    // the login modal: manual user click only, plugin never clicks or
    // captures; manualGoogleStatus stays "if-offered". Chat confirmation
    // stays disabled (BROWSER_MAPPING_REQUIRED) until a reviewed map
    // exists, so a guest session can never confirm a Google connection.
    // Host cookie entry stays enabled as step 1 (observation only): a
    // valid own-site paste opens the authenticated page so the map can be
    // observed, confirmation reports the observation with a 409 and never
    // connects. The legacy CLI cookie-file path remains unavailable while
    // the map is missing.
    selectors: {}
  },
  {
    id: "t3-chat", label: "T3 Chat", url: "https://t3.chat/", anonymous: true,
    // PARTIAL MAP (2026-12-10). Live probe, guest-only Playwright, 1 send,
    // under the user's explicit 21:30 authorization; result in
    // oma-round3-evidence/t3-result.json. HTTP 200 on every attempt in
    // this probe (net 200:128, 0 errors) — the HTTP 429 seen at 18:31 the
    // same day is route-dependent, not a standing block.
    // composer: textarea#chat-input (name="input", aria-label="Message
    // input"), the only visible composer on landing and after send.
    // send: button[type="submit"][aria-label="Send message"]; the probe
    // clicked it and the page navigated to a new thread URL
    // (private thread ID redacted; never commit conversation URLs).
    // newChat: A "New Chat" href="/" (same before and after send). The
    // "New Thread" link is NOT used: its href was null before send and
    // "/" after, so its form is ambiguous.
    // busy: a button with text "Cancel message" during generation.
    // PROVENANCE DIFFERENCE: the research lane observed it at 21 s;
    // the probe at 3 s saw no stop button. Chosen form
    // button:has-text("Cancel message") follows the repo's text-match
    // convention (Duck.ai newChat). It is busy-only evidence, not a
    // completion proof.
    // modelTrigger button[aria-label^="Select model"] was OBSERVED
    // ("Select model. Current model: GPT-6 Luna") but is NOT in the
    // selectors below: selectorMap requires the complete picker triple
    // and the picker items are UNMAPPED (0 structured items found, only
    // partial menu text — Claude Sonnet 5.5, Claude Opus 5.5, Gemini
    // 3.8 Flash, Gemini 3.5 Flash-Lite, Nano Banana 2, GPT...). A lone
    // trigger would throw INVALID_MODEL_PICKER, so it stays comment-only
    // until reviewed option elements exist.
    // error: div[role="alert"] — ONE SIGHTING ONLY (corrected re-run
    // 2026-12-10, load #4 + send #3 under the user's explicit 22:10
    // authorization, on a private thread URL
    // (thread ID redacted; never commit conversation URLs); result in
    // oma-round3-evidence/t3-rerun2-result.json). The app rendered a red
    // div[role="alert"] ~60 s after send whose text is a raw JS stack
    // trace starting "HcaptchaRenderTimeoutError … getHcaptchaToken …
    // doChatFetchRequest": the chat request waits for an hCaptcha token
    // that cannot render in this headless VM, times out, and the
    // exception surfaces as the chat error; no chat POST was ever sent.
    // The pin is role-based only (no hashed class pinned) and changes
    // error surfacing only. A second sighting would strengthen it.
    // assistant/done are still MISSING: completion is UNPROVEN — no
    // reply ever rendered in any probe. requireChatMapping still FAILS
    // correctly, naming only assistant, until a completed reply supplies
    // assistant/done. Do NOT run another VM load/send without fresh
    // user authorization; the corrected re-run already consumed load #4
    // / send #3.
    // Google NOT offered: zero Google buttons/links on landing and
    // after send, bodyMentionsGoogle false; manualGoogleStatus is
    // "not-offered" below.
    selectors: {
      composer: "textarea#chat-input", send: 'button[type="submit"][aria-label="Send message"]',
      newChat: 'a:has-text("New Chat")', busy: 'button:has-text("Cancel message")',
      error: 'div[role="alert"]'
    }
  },
  {
    id: "gemma", label: "Gemma AI", url: "https://gemmaai.online/chat", anonymous: true,
    // Guest runtime two-turn/same-tab flow observed in CI 48361249310.
    // Not Google/cookie/Magpie acceptance or independent model verification.
    // Google: LIVE 2026-12-10, guest-only Playwright, 0 sends at check time:
    // no Google button/link anywhere on the guest page itself, but the
    // visible "Login" button opens a "Sign in to Gemma AI" dialog that DOES
    // contain a visible button "Continue with Google" (never clicked).
    // manualGoogleStatus("gemma") therefore stays "if-offered": the user
    // clicks Login, then Continue with Google, manually in the isolated
    // browser. The plugin never clicks either button.
    // No done/error selector: completion is Stop detaching plus stable text.
    // LIVE 2026-12-10, guest-only Playwright, 2 sends total: turn 1 on the
    // default model completed with the exact reply "OK" (~2 s after Send;
    // POST /api/chat/guest observed as the site's own UI endpoint, never
    // replayed by the plugin). The FIRST click did NOT submit (no chat was
    // created, "No chats yet" on reload) — submit is flaky until the app
    // hydrates, so type only after a ~10 s settle and never resend blindly.
    // Acceptance round 2, 2026-12-10, guest-only Playwright, 2 sends:
    // multi-turn AND model-switch now re-verified in this VM. Turn 1 on
    // Gemma 4 26B -> exact "OK" (~3 s); picker opened with 23 menuitems
    // (no aria-disabled/aria-checked on any item; UPGRADE is a visible
    // badge. The picker maps every menuitem and the UI parser excludes the
    // explicit badge element, never a model name; trigger label is the
    // selection proof); switched to GPT-5.4
    // Mini (label changed); turn 2 same tab on the new model -> exact
    // "OK" (~2 s) recalling the prior word. Stop detached both turns,
    // no error text, no failed requests. Open, not claimed: only one
    // POST /api/chat/guest response was observed for the two sends, and
    // only one assistant element was present after two turns. Never
    // hardcode the 23-item catalogue. Every load throws one uncaught
    // ReferenceError ("e is not defined", inline chat:2:2254) yet the app
    // still works after hydration; no failed requests, no error element seen.
    // LIVE 2026-12-16, guest, one "hi" sent, reply completed (owner
    // parity order: every Duck.ai fix must reach Gemma): send is
    // "Send message", present but DISABLED in the empty composer,
    // enabled after typing, disabled again post-answer — readiness must
    // tolerate disabled Send and resolve it after fill (candidate tier
    // 2 also covers the label). Composer textbox "Ask Gemma AI";
    // composer buttons Add files / picker labelled with the current
    // model / Search Pro / Send message; suggestion chips below
    // (Summary/Code/Design/Research/Get Inspired/Think Deeply/Learn
    // Gently) must never be clicked as send/model. TWO new-chat
    // controls: the mapped sidebar aria-label plus "New Chat ⌘⇧U";
    // freshChat resolves the text-labelled alt when the sidebar is
    // hidden instead of reloading home. Picker: 23 items, NONE marked
    // disabled; 13 carry a clickable UPGRADE badge. The role-only map
    // leaves them visible to the UI parser, which excludes the explicit
    // nested/sibling badge rather than guessing from a model name. Generic
    // composer/trigger selectors are bounded
    // to the send-button neighbourhood so a decoy textarea/menu cannot
    // shadow them; a pre-hydration fill wipe is refilled pre-submit.
    selectors: {
      composer: "textarea", send: 'button[aria-label="Send message"]',
      newChat: 'button[aria-label="Start a new chat from the sidebar"]',
      // Reasoning uses chat-markdown too; never combine it with final answers.
      assistant: ".chat-markdown.bg-transparent.text-foreground", busy: 'button[aria-label^="Stop"]',
      modelTrigger: 'button[aria-haspopup="menu"]',
      modelOptions: '[role="menuitem"]', modelIdAttribute: "text"
    }
  },
  {
    id: "infinall", label: "Infinall", url: "https://app.infinall.ai/", anonymous: false, cookieDomains: Object.freeze(["app.infinall.ai", "infinall.ai"])
    // Cautious observation 2026-12-19: an email gate is present, a
    // Google GSI iframe is present, and the text "Continue with
    // Google" was found twice, but NO Google button was visibly
    // rendered. Text/iframe presence is not a manual sign-in route a
    // user can click, so manualGoogleStatus("infinall") stays
    // "not-observed": "if-offered" would claim a manual Google route
    // exists, and "not-offered" would claim an absence the GSI
    // iframe contradicts. Revisit only when a visibly rendered
    // button is observed (the plugin never clicks it). No selectors:
    // the signed-in chat surface is unobserved and
    // requireChatMapping fails closed.
  },
  { id: "arena", label: "Arena", url: "https://arena.ai/", anonymous: false }
]
export const SITES = Object.freeze(definitions.map((site) => Object.freeze({
  ...site, selectors: Object.freeze(site.selectors ?? {})
})))
export function siteById(id) {
  const site = SITES.find((entry) => entry.id === id)
  if (!site) throw new Error("UNKNOWN_SITE: only the seven browser sites are supported")
  return site
}
// Availability of a manual method is not proof of a completed Google login.
// Do not invent Google support for the reviewed guest-only/email-only UIs.
export function manualGoogleStatus(id) {
  siteById(id)
  if (id === "duckai") return "not-offered"
  // Live 2026-12-10, guest-only Playwright, two fresh profiles: no button or
  // link mentioning Google anywhere in the reviewed g4f.dev/chat UI (four
  // snapshots plus timed samples), so Google sign-in is not offered for G4F.
  if (id === "g4f") return "not-offered"
  // Live 2026-12-10, guest-only Playwright probe, 1 send: zero Google
  // buttons/links on the t3.chat landing AND after send, and the page
  // body never mentions Google, so Google sign-in is not offered for T3.
  if (id === "t3-chat") return "not-offered"
  // 2026-12-19: email gate + Google GSI iframe + "Continue with
  // Google" text x2, but no visibly rendered button; neither
  // "if-offered" nor "not-offered" is evidence-backed yet.
  if (id === "infinall") return "not-observed"
  return "if-offered"
}
export function isSitePage(site, url) {
  try { return new URL(url).origin === new URL(site.url).origin } catch { return false }
}

const SELECTORS = new Set(["composer", "send", "newChat", "assistant", "busy", "done", "error", "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute", "turn", "turnAnswer", "turnExclude", "turnMode", "doneScope"])
const ENUM_FIELDS = { turnMode: ["assistant", "turn-pair"], doneScope: ["answer", "page"] }
const PICKER_KEYS = ["modelTrigger", "modelOptions", "modelIdAttribute"]
const TURN_KEYS = ["turn", "turnAnswer", "turnExclude"]
function validateSelectorFields(selectors) {
  if (!selectors || typeof selectors !== "object" || Array.isArray(selectors)) throw new Error("INVALID_SELECTORS")
  for (const [key, value] of Object.entries(selectors)) {
    if (ENUM_FIELDS[key]) {
      if (!ENUM_FIELDS[key].includes(value)) throw new Error(`INVALID_TURN_MODE: ${key} must be one of ${ENUM_FIELDS[key].join(", ")}`)
      continue
    }
    if (!SELECTORS.has(key) || typeof value !== "string" || !value.trim() || value.length > 512) {
      throw new Error("INVALID_SELECTORS: use only documented CSS selector fields")
    }
  }
  if (selectors.modelIdAttribute && selectors.modelIdAttribute !== "text" && !/^(?:data-[a-z0-9-]+|value|id)$/.test(selectors.modelIdAttribute)) throw new Error("INVALID_MODEL_ATTRIBUTE")
  if (selectors.modelSelect && PICKER_KEYS.some((key) => selectors[key])) throw new Error("INVALID_MODEL_PICKER: configure one model selection mechanism")
  // One layer must not contradict itself on extraction mode: the
  // merge below drops the opposite mode's fields only across layers
  // (an override switching mode wholesale), so assistant plus turn
  // fields in the SAME layer would silently discard reviewed fields
  // (e.g. turnExclude metadata exclusion) instead of failing closed.
  if (selectors.assistant && TURN_KEYS.some((key) => selectors[key]))
    throw new Error("INVALID_TURN_MODE: assistant and turn-pair fields must not be combined")
  if (selectors.turnMode === "assistant" && TURN_KEYS.some((key) => selectors[key]))
    throw new Error("INVALID_TURN_MODE: turn fields require turnMode turn-pair")
}
// Turn extraction mode. Default "assistant": one selector matches each
// completed answer element (every production map today). Opt-in
// "turn-pair": one selector matches every turn element in strict
// user/assistant alternation and turnAnswer matches the answer inside
// odd turns only — for sites whose turns carry no class-level
// user-vs-assistant distinction. The two modes never mix: assistant
// plus any turn field is rejected, missing turn fields are rejected,
// and a done marker in turn-pair mode must be explicitly page-level
// (doneScope:"page") because the turn element is not the answer.
// turnExclude optionally names reviewed metadata descendants (provider
// prefix, word/token counts, Edit affordance) removed structurally
// before text comparison; arbitrary regex/prefix guessing is never a
// substitute for that reviewed selector.
export function turnModeOf(selectors) {
  return selectors?.turnMode === "turn-pair" ? "turn-pair" : "assistant"
}
export function validateTurnMode(selectors) {
  if (!selectors || typeof selectors !== "object") throw new Error("INVALID_SELECTORS")
  if (selectors.turnMode !== undefined && !ENUM_FIELDS.turnMode.includes(selectors.turnMode))
    throw new Error("INVALID_TURN_MODE: turnMode must be assistant or turn-pair")
  if (selectors.doneScope !== undefined && !ENUM_FIELDS.doneScope.includes(selectors.doneScope))
    throw new Error("INVALID_TURN_MODE: doneScope must be answer or page")
  if (selectors.doneScope === "page" && !selectors.done)
    throw new Error("INVALID_TURN_MODE: doneScope page requires a done selector")
  if (turnModeOf(selectors) === "turn-pair") {
    if (selectors.assistant)
      throw new Error("INVALID_TURN_MODE: assistant and turn-pair fields must not be combined")
    if (!selectors.turn || !selectors.turnAnswer)
      throw new Error("INVALID_TURN_MODE: turn-pair requires turn and turnAnswer selectors")
    if (selectors.done && selectors.doneScope !== "page")
      throw new Error("INVALID_TURN_MODE: turn-pair done must declare doneScope page")
  } else if (TURN_KEYS.some((key) => selectors[key])) {
    throw new Error("INVALID_TURN_MODE: turn fields require turnMode turn-pair")
  }
}
// Merge each trusted local layer without retaining the opposite picker type.
// Validate both layers before an override can hide malformed saved fields.
// Completeness is checked only after the site defaults are applied, so an
// intentional same-type partial override can inherit reviewed fields.
export function mergeSelectorMaps(base = {}, custom = {}) {
  validateSelectorFields(base)
  validateSelectorFields(custom)
  const merged = { ...base, ...custom }
  if (custom.modelSelect) for (const key of PICKER_KEYS) delete merged[key]
  else if (PICKER_KEYS.some((key) => custom[key])) delete merged.modelSelect
  // Switching extraction mode wholesale drops the opposite mode's
  // fields, exactly like the picker mechanism above; a partial
  // same-mode override still inherits reviewed fields.
  if (custom.turnMode === "turn-pair") delete merged.assistant
  else if (custom.turnMode === "assistant" || custom.assistant) {
    for (const key of TURN_KEYS) delete merged[key]
    if (custom.assistant && !custom.turnMode) delete merged.turnMode
  }
  return Object.freeze(merged)
}
export function selectorMap(site, custom = {}) {
  const merged = mergeSelectorMaps(site.selectors, custom)
  const picker = PICKER_KEYS.filter((key) => merged[key])
  if (picker.length && (picker.length !== 3 || merged.modelSelect)) throw new Error("INVALID_MODEL_PICKER: configure either modelSelect or the complete custom picker")
  validateTurnMode(merged)
  return merged
}
export function requireChatMapping(selectors) {
  validateTurnMode(selectors)
  const answerKeys = turnModeOf(selectors) === "turn-pair" ? ["turn", "turnAnswer"] : ["assistant"]
  const missing = ["composer", "send", "newChat", ...answerKeys].filter((key) => !selectors[key])
  if (!selectors.busy && !selectors.done) missing.push("busy or done")
  if (missing.length) throw new Error(`BROWSER_MAPPING_REQUIRED: configure ${missing.join(", ")}; see docs/BROWSER-MAPPING.md`)
}

// Deep ordered mapping inventory: what each site's surface is known to
// contain, recorded as data so completeness is reported per site/mode
// instead of implied by a selector bag. Every entry is evidence-bound:
// "unknown" means not observed, never a guessed capability. A mode is
// chatMapped only when a reviewed selector map covers that mode's
// chat lifecycle; visible menu choices alone never enable chat.
// Uniqueness vocabulary: "unique" exactly one visible control required,
// "usable-unique" responsive duplicates resolve to one usable control
// or fail closed (usableVisible), "counted" multiplicity is the proof
// (answers/turns), "unmapped" no reviewed selector exists. The
// controls list is canonical and complete for every site (composer,
// send, newChat, assistant, busy, done, error, plus the picker
// mechanism) so a missing inventory row can never hide a missing
// selector: uniqueness is "unmapped" exactly when the production map
// has no selector for that control. stateEvidence marks each turn
// state "observed" only when a probe actually saw it on that site;
// the legacy `states` list is the vocabulary, not a claim.
// auth.guestChat separates an anonymous landing page from an observed
// guest chat (AskAI is anonymous with no guest chat), so doctor
// guestEligible must be derived from it, never from `anonymous`
// alone. enablingEvidence is the exact evidence checklist that must
// exist before an incomplete site's map may be completed; it is
// empty only for the two mapped guest sites. driverEdges records
// observed driver edge shapes (Duck/Gemma) as data. None of this
// inventory enables dispatch or claims live verification.
const TURN_STATES = Object.freeze(["empty", "typing", "generating", "done", "error", "challenge", "login"])
const stateEvidence = (observed) => Object.freeze(Object.fromEntries(
  TURN_STATES.map((state) => [state, observed.includes(state) ? "observed" : "unknown"])))
const AUTH_MODES = Object.freeze(["browser-or-guest", "paste-own-site-cookies"])
const authFacts = (id, guestChat) => Object.freeze({
  authModes: AUTH_MODES, guestChat, manualGoogle: manualGoogleStatus(id),
  // Cookie entry on an unmapped site is observation step 1 only; it
  // never connects chat until a reviewed map exists (AGENTS.md).
  cookieEntry: guestChat === "mapped" ? "available" : "observation-only-until-mapped"
})
const mode = (name, kind, availability, chatMapped, reason, agentCandidate = false) =>
  Object.freeze({ name, kind, availability, chatMapped, reason, agentCandidate })
const CONTROL_ROLES = {
  composer: "textbox", send: "button", newChat: "button", assistant: "answer-element",
  busy: "button", done: "completion-marker", error: "alert",
  modelTrigger: "button", modelOptions: "menuitem", modelSelect: "select"
}
const CONTROL_UNIQUENESS = {
  composer: "usable-unique", send: "usable-unique", newChat: "usable-unique",
  assistant: "counted", busy: "counted", done: "counted", error: "counted",
  modelTrigger: "usable-unique", modelOptions: "counted", modelSelect: "unique"
}
// mapped: control names with a reviewed production selector.
// picker: "select" (native) or "menu" (trigger + options).
const controls = (mapped, picker, roleOverrides = {}) => Object.freeze(
  ["composer", "send", "newChat", "assistant", "busy", "done", "error",
    ...(picker === "select" ? ["modelSelect"] : ["modelTrigger", "modelOptions"])]
    .map((name) => Object.freeze({
      name, role: roleOverrides[name] ?? CONTROL_ROLES[name],
      uniqueness: mapped.includes(name) ? CONTROL_UNIQUENESS[name] : "unmapped"
    })))
const pickerFacts = (facts) => Object.freeze({
  mechanism: "unmapped", checkedState: "unknown", disabledSemantics: "unknown",
  upgradeBadge: "unknown", search: "unknown", scroll: "unknown", virtualized: "unknown",
  routerLabels: Object.freeze([]), ...facts
})
const checklist = (items) => Object.freeze(items)

// ---- Arena surface taxonomy (WAVE8-2) -------------------------------------
// Typed axes, evidence-bound to docs/ARENA-PUBLIC-CATALOGUE.md (anonymous
// read-only review, 2026-12-19). Mode and Modality are separate axes and
// Side-by-Side is a comparison surface, not a mode or modality; "Battle",
// "Max" and "MaxRouter" are none of the three (MaxRouter is a picker
// router label, below). A matrix cell existing in this taxonomy does NOT
// claim that combination was observed signed-in, is selectable for an
// account, or has a mapped lifecycle: every cell is chatMapped:false and
// dispatch fail-closed until signed-in evidence plus a reviewed map
// change exist. The only honest agent candidates are Chat+Text and
// Chat+Code (enabled individual Model picker observed anonymous: 22
// labels Text, 19 labels Code). Agent mode exposed no enabled individual
// picker and no Modality picker on the Agent view; Auto is site-chosen;
// both are orchestrator-chosen and can never promise a chosen model.
export const ARENA_MODES = Object.freeze(["Chat", "Agent"])
export const ARENA_MODALITIES = Object.freeze(
  ["Text", "Code", "Auto", "Image", "Web Search", "Video"])
const arenaAxisEntry = (name, kind, facts) => Object.freeze({ name, kind, ...facts })
export function classifyArenaSurface(modeName, modalityName) {
  if (!ARENA_MODES.includes(modeName) || !ARENA_MODALITIES.includes(modalityName))
    throw new Error("INVALID_ARENA_SURFACE: mode must be Chat or Agent and modality one of "
      + `${ARENA_MODALITIES.join(", ")}; Side-by-Side is a comparison surface and `
      + "MaxRouter/-max are picker router labels, never a mode or modality")
  const agentCandidate = modeName === "Chat" && (modalityName === "Text" || modalityName === "Code")
  const orchestratorChosen = modeName === "Agent" || modalityName === "Auto"
  const reason = agentCandidate
    ? `honest agent candidate: anonymous Model menu observed (${modalityName === "Text" ? "22" : "19"} labels, 2026-12-19); signed-in lifecycle unmapped, fail-closed`
    : modeName === "Agent"
      ? "orchestrator-chosen: no enabled individual model picker and no Modality picker observed on the Agent view; hidden orchestrator is never a listed model"
      : modalityName === "Auto"
        ? "orchestrator-chosen: the site chooses; not a selectable individual model"
        : modalityName === "Web Search"
          ? "search modality lifecycle unmapped; never an agent route"
          : `${modalityName.toLowerCase()} generation is outside this text bridge; unmapped`
  return Object.freeze({
    mode: modeName, modality: modalityName, agentCandidate, orchestratorChosen,
    chatMapped: false, dispatch: "fail-closed", reason
  })
}
// Router labels: "MaxRouter", any label ending in a "-max" suffix
// (separator -, _ or space), router-word/camel-Router spellings and
// the exact "Auto" label are orchestrator-chosen router labels scoped
// to the Arena picker. They may be listed as visible labels and,
// after signed-in selection proof, as selectable router rows — never as
// a named backend model, a mode, or this plugin. Every Arena picker
// label is a visible UI label only (backendModelClaim:false); anonymous
// visibility never proves signed-in selectability for any label.
// Classification delegates to model-identity's classifyModelLabel:
// one visible label has exactly one kind across modules.
export function classifyArenaPickerLabel(label) {
  if (typeof label !== "string" || !label.trim() || label.trim().length > 256
      || isPlaceholderModelLabel(label))
    throw new Error("INVALID_ARENA_PICKER_LABEL: a non-empty visible picker label is required; placeholder trigger text (for example a bare Model button) is not a model label")
  const trimmed = label.trim()
  const router = classifyModelLabel({ site: "arena", name: trimmed }).kind === "router"
  return Object.freeze({
    label: trimmed,
    kind: router ? "router" : "named-label",
    orchestratorChosen: router,
    backendModelClaim: false,
    selectable: "unknown-signed-in",
    listing: router
      ? "visible router label only; selectable only after signed-in selection proof, presented as orchestrator-chosen, never as a named backend model"
      : "visible label only; selectable only after signed-in selection proof"
  })
}
// Side-by-Side attribution design. Anonymous capture showed ONE shared
// Model trigger (22 labels); two slots, per-slot pickers and answer
// attribution are unproven. Design slots are slot-a/slot-b (local design
// names, not observed UI labels). Two answers are two answers: they are
// never merged, concatenated, voted into one, or returned as a direct
// answer, and a single/surplus/incomplete/unattributed answer fails
// closed. Whether a vote is required (at all, or before a next turn) is
// UNKNOWN, and unknown fails closed; the driver never votes
// automatically or guesses the requirement.
export const ARENA_SIDE_BY_SIDE = Object.freeze({
  name: "Side-by-Side", kind: "comparison-surface",
  status: "unmapped-fail-closed", chatMapped: false, agentCandidate: false,
  pickerEvidence: "anonymous capture showed one shared Model trigger (2026-12-19); signed-in cloud session 2026-12-20 entered side-by-side via @ adding up to 2 models; per-slot picker/attribution selectors unproven",
  attribution: Object.freeze({
    slots: Object.freeze(["slot-a", "slot-b"]),
    mergeAnswers: false, answerIdentity: "per-slot",
    requiredPerSlot: Object.freeze(["model label (or explicit unknown)", "answer element", "completion state"]),
    unknownAttribution: "fail-closed",
    singleAnswer: "fail-closed: never returned as a direct answer",
    surplusAnswers: "fail-closed"
  }),
  vote: Object.freeze({
    requirement: "unknown",
    requiredBeforeNextTurn: "unknown",
    driverAction: "never vote automatically and never guess the requirement",
    unknownRequirement: "fail-closed"
  }),
  requiredEvidence: checklist([
    "signed-in capture: one-vs-two model pickers and how each slot's model is chosen or revealed",
    "per-slot answer containers and completion markers proving which answer belongs to which slot/model",
    "whether model identity is revealed before or only after any vote",
    "vote requirement observed signed-in: required or not, and whether a next turn is blocked until a human votes",
    "multi-turn behaviour after a completed (and, if required, human-voted) Side-by-Side turn"
  ])
})
// Pure decision logic for a future reviewed Side-by-Side reader, proven
// on synthetic fixtures only. It consumes an observation, never a page,
// and returns no answers at all unless attribution is complete and the
// vote requirement is known and satisfied by a human.
export function evaluateArenaSideBySideTurn(observation = {}) {
  const reasons = []
  if (!observation || typeof observation !== "object" || Array.isArray(observation))
    return Object.freeze({ usable: false, answers: Object.freeze([]), mergedAnswer: null,
      reasons: Object.freeze(["observation must be an object with per-slot answers"]) })
  if (typeof observation.answer === "string" || typeof observation.mergedAnswer === "string")
    reasons.push("merged/single answer text is never accepted for Side-by-Side")
  const slots = observation.slots
  if (!Array.isArray(slots) || slots.length !== 2)
    reasons.push("exactly two attributed slots are required")
  const seen = new Set()
  for (const slot of Array.isArray(slots) ? slots : []) {
    if (!slot || typeof slot !== "object" || Array.isArray(slot)
      || !ARENA_SIDE_BY_SIDE.attribution.slots.includes(slot.slot)
      || seen.has(slot.slot)) { reasons.push("slots must be exactly slot-a and slot-b, once each"); continue }
    seen.add(slot.slot)
    if (Object.keys(slot).some((key) =>
        !["slot", "modelLabel", "answer", "complete"].includes(key)))
      reasons.push(`${slot.slot}: unknown attribution fields are never accepted`)
    if (typeof slot.modelLabel !== "string" || !slot.modelLabel.trim()
      || isPlaceholderModelLabel(slot.modelLabel))
      reasons.push(`${slot.slot}: model attribution unknown`)
    else if (slot.modelLabel.trim().length > 256)
      // An over-long label is malformed attribution evidence: fail
      // closed with a verdict, never throw out of the evaluator.
      reasons.push(`${slot.slot}: model label exceeds the reviewed bound`)
    if (typeof slot.answer !== "string" || !slot.answer.trim())
      reasons.push(`${slot.slot}: answer missing`)
    if (slot.complete !== true)
      reasons.push(`${slot.slot}: completion unproven`)
  }
  // Indistinguishable slots prove nothing: one duplicated DOM node
  // rendered twice would carry the same label and the same answer in
  // both slots. Same label with different answers, or different
  // labels with the same answer, remain attributable per slot.
  if (Array.isArray(slots) && slots.length === 2 && seen.size === 2) {
    const [a, b] = slots
    if (typeof a.modelLabel === "string" && typeof b.modelLabel === "string"
        && typeof a.answer === "string" && typeof b.answer === "string"
        && canonicalModelLabelKey(a.modelLabel) === canonicalModelLabelKey(b.modelLabel)
        && a.answer.replace(/\s+/g, " ").trim()
          === b.answer.replace(/\s+/g, " ").trim() && a.answer.trim())
      reasons.push("slots are indistinguishable: identical model label and answer in both slots")
  }
  if (!["unknown", "not-required", "required"].includes(observation.voteRequirement))
    reasons.push("vote requirement must be observed as required or not-required")
  else if (observation.voteRequirement === "unknown")
    reasons.push("vote requirement unknown: fail closed")
  else if (observation.voteRequirement === "required" && observation.voteCastByHuman !== true)
    reasons.push("vote required and not cast by a human: driver never votes automatically")
  const usable = reasons.length === 0
  return Object.freeze({
    usable,
    // Separate per-slot answers, in slot order; never merged.
    answers: usable ? Object.freeze([...slots]
      .sort((a, b) => a.slot.localeCompare(b.slot))
      .map((slot) => Object.freeze({
        slot: slot.slot, modelLabel: slot.modelLabel.trim(), answer: slot.answer,
        pickerLabel: classifyArenaPickerLabel(slot.modelLabel)
      }))) : Object.freeze([]),
    mergedAnswer: null,
    reasons: Object.freeze(reasons)
  })
}
export const ARENA_SURFACE_TAXONOMY = Object.freeze({
  modes: Object.freeze([
    arenaAxisEntry("Chat", "mode", { orchestratorChosen: false, chatMapped: false,
      evidence: "visible Mode choice on Direct/Text Direct/Side-by-Side/Code views (anonymous, 2026-12-19)" }),
    arenaAxisEntry("Agent", "mode", { orchestratorChosen: true, chatMapped: false,
      evidence: "visible Mode choice; Agent view showed no enabled individual Model picker and no Modality picker (anonymous, 2026-12-19)" })
  ]),
  modalities: Object.freeze(ARENA_MODALITIES.map((name) => arenaAxisEntry(name, "modality", {
    orchestratorChosen: name === "Auto",
    agentCandidate: name === "Text" || name === "Code",
    chatMapped: false,
    evidence: name === "Video"
      ? "visible only in the Code view Modality menu (anonymous, 2026-12-19)"
      : "visible in Direct/Text Direct/Side-by-Side/Code Modality menus (anonymous, 2026-12-19); not observed on the Agent view"
  }))),
  matrix: Object.freeze(ARENA_MODES.flatMap((modeName) =>
    ARENA_MODALITIES.map((modalityName) => classifyArenaSurface(modeName, modalityName)))),
  comparisonSurfaces: Object.freeze([ARENA_SIDE_BY_SIDE])
})
// Fail-closed mapping skeletons for the two candidates, ready to receive
// signed-in evidence. Every selector slot is null: no production
// selector is invented here, and filling a slot in this data structure
// enables nothing. Enabling requires ALL of: evidence gathered in a
// signed-in session on the owner machine (anonymous menus and synthetic
// fixtures never qualify), a complete selector bundle satisfying
// requireChatMapping, and a separate reviewed map change pinning those
// selectors into the production Arena map.
export const ARENA_CANDIDATE_EVIDENCE = Object.freeze([
  "signedInSessionObserved",
  "modeModalitySelectionProof",
  "pickerOptionSemantics",
  "modelSelectionProof",
  "composerSendNewChatStructure",
  "completedReplyStructure",
  "multiTurnCounting", "followUpTurnCounting",
  "termsGateObserved", "busyStopLifecycle",
  "errorBehaviourObserved"
])
const ARENA_SKELETON_SELECTORS = Object.freeze([
  "composer", "send", "newChat", "assistant", "busy", "done", "error",
  "modelTrigger", "modelOptions", "modelIdAttribute"
])
const arenaCandidateSkeleton = (modalityName) => Object.freeze({
  key: `Chat+${modalityName}`, mode: "Chat", modality: modalityName,
  status: "awaiting-signed-in-evidence", chatMapped: false, dispatch: "fail-closed",
  selectors: Object.freeze(Object.fromEntries(
    ARENA_SKELETON_SELECTORS.map((name) => [name, null]))),
  requiredSelectorSlots: Object.freeze([
    "composer", "send", "newChat", "assistant",
    "modelTrigger", "modelOptions", "modelIdAttribute", "busy or done"
  ]),
  evidenceKeys: ARENA_CANDIDATE_EVIDENCE,
  evidence: Object.freeze(Object.fromEntries(
    ARENA_CANDIDATE_EVIDENCE.map((name) => [name, false]))),
  requiredEvidence: checklist([
    "signed-in session in the isolated browser on the owner machine (human clears any challenge normally; anonymous menus never qualify)",
    `Chat mode + ${modalityName} modality selection proof (trigger label / checked state after selecting each)`,
    "picker option capture with disabled/checked semantics and option counts for this surface",
    "model selection proof scoped to this picker (trigger label change after selecting a label; MaxRouter/-max rows additionally proven as router rows)",
    "composer, send and newChat structure from the signed-in surface",
    "one completed non-sensitive reply: assistant element plus busy/done completion structure",
    "multi-turn counting proof (two turns, exactly one new assistant element per turn)",
    "error behaviour observed (error surface structure, or its proven absence across the captured turns)",
    "reviewed map change pinning the evidenced selectors only after all of the above; this skeleton never self-enables"
  ])
})
export const ARENA_CANDIDATE_SKELETONS = Object.freeze([
  arenaCandidateSkeleton("Text"), arenaCandidateSkeleton("Code")
])
// Evidence gate for a proposed candidate bundle. Pure and offline: it
// judges completeness of a submission, it does not read a page, pin a
// selector, or enable dispatch — even a complete bundle only becomes
// readyForReviewedMapChange, with chatMapped still false.
export function evaluateArenaCandidateMapping(key, submission = {}) {
  const skeleton = ARENA_CANDIDATE_SKELETONS.find((entry) => entry.key === key)
  if (!skeleton)
    throw new Error("ARENA_SURFACE_NOT_CANDIDATE: only Chat+Text and Chat+Code have mapping skeletons; "
      + "Agent/Auto are orchestrator-chosen, Image/Web Search/Video are unmapped, Side-by-Side is a comparison surface")
  const missing = [], rejected = []
  if (!submission || typeof submission !== "object" || Array.isArray(submission))
    return Object.freeze({ key, readyForReviewedMapChange: false, chatMapped: false,
      dispatch: "fail-closed", missing: Object.freeze(["submission"]),
      rejected: Object.freeze([]),
      nextStep: "collect signed-in evidence on the owner machine" })
  if (submission.evidenceSource !== "signed-in-owner-machine")
    missing.push("evidenceSource:signed-in-owner-machine (anonymous menus and synthetic fixtures never qualify)")
  const evidence = submission.evidence && typeof submission.evidence === "object"
    && !Array.isArray(submission.evidence) ? submission.evidence : {}
  for (const name of Object.keys(evidence))
    if (!ARENA_CANDIDATE_EVIDENCE.includes(name)) rejected.push(`unknown evidence field: ${name}`)
  for (const name of ARENA_CANDIDATE_EVIDENCE)
    if (evidence[name] !== true) missing.push(`evidence:${name}`)
  const selectors = submission.selectors && typeof submission.selectors === "object"
    && !Array.isArray(submission.selectors) ? submission.selectors : {}
  for (const name of Object.keys(selectors))
    if (!ARENA_SKELETON_SELECTORS.includes(name))
      rejected.push(`selector slot not in the ${key} skeleton: ${name}`)
  const provided = Object.fromEntries(Object.entries(selectors)
    .filter(([name, value]) => ARENA_SKELETON_SELECTORS.includes(name) && value !== null && value !== undefined))
  for (const name of ["composer", "send", "newChat", "assistant",
    "modelTrigger", "modelOptions", "modelIdAttribute"])
    if (!provided[name]) missing.push(`selector:${name}`)
  if (!provided.busy && !provided.done) missing.push("selector:busy or done")
  if (Object.keys(provided).length) {
    try {
      const map = selectorMap(siteById("arena"), provided)
      requireChatMapping(map)
    } catch (error) { rejected.push(String(error?.message || "INVALID_SELECTORS").split(";")[0]) }
  }
  const ready = missing.length === 0 && rejected.length === 0
  return Object.freeze({
    key, readyForReviewedMapChange: ready, chatMapped: false, dispatch: "fail-closed",
    missing: Object.freeze(missing), rejected: Object.freeze(rejected),
    nextStep: ready
      ? "reviewed map change pinning the evidenced selectors; dispatch stays fail-closed until that change lands"
      : "collect the missing signed-in evidence on the owner machine; dispatch stays fail-closed"
  })
}
// Signed-in structural evidence from Muse's cloud browser on
// 2026-12-20 (separate from the plugin profile and NOT the owner
// machine). It proves the signed-in lifecycle shape exists — picker
// search/filters, exact spaced "Max Router" selected, @ side-by-side
// entry, /text, first-send Terms dialog, Generating.../Stop, exact
// completed + follow-up replies, Like/Dislike/Copy and Ask followup —
// but supplies no DOM selectors. It therefore changes no selector,
// enables no dispatch, and never substitutes for owner-machine
// inspector evidence. Model counts/labels are one dynamic snapshot.
export const ARENA_SIGNED_IN_EVIDENCE = Object.freeze({
  date: "2026-12-20", source: "signed-in-cloud-browser", ownerMachine: false,
  chatMapped: false, dispatch: "fail-closed", liveChatVerified: false,
  modes: Object.freeze(["Chat", "Agent"]),
  modalities: Object.freeze(["Auto", "Text", "Code", "Web Search", "Image", "Video"]),
  picker: Object.freeze({
    search: true, filters: Object.freeze(["Text", "Code", "Image", "Search"]),
    textModelsDynamic: true, textModelCountObserved: 20,
    routerLabel: Object.freeze({ label: "Max Router", selectedObserved: true,
      kind: "router", orchestratorChosen: true, backendModelClaim: false }),
    namedLabelSelectedObserved: "gemini-3.8-flash-high"
  }),
  sideBySide: Object.freeze({ entry: "@", maxModels: 2, attributionMapped: false,
    voteRequirement: "unknown" }),
  lifecycle: Object.freeze({
    textPath: "/text", termsDialogOnFirstSend: true,
    busyText: "Generating...", stopControl: true,
    completedReply: true, followUpReply: true,
    answerActions: Object.freeze(["Like", "Dislike", "Copy"]),
    followUpComposer: "Ask followup"
  }),
  selectorEvidence: "none: structural labels/states only; owner-machine inspector must capture roles/attributes/counts before any selector is pinned"
})
export const SITE_SURFACES = Object.freeze({
  duckai: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "done", "error"]),
    auth: authFacts("duckai", "mapped"),
    modes: Object.freeze([
      mode("Chat", "mode", "selectable", true,
        "guest chat mapped; Send/Ask label drifts (Ask after typing, Send n=0, 2026-12-19); multi-turn heading behaviour unverified live", true),
      mode("New Voice Chat", "mode", "selectable", false, "visible 2026-12-19; voice is outside this text bridge, unmapped"),
      mode("New Image", "modality", "selectable", false, "visible 2026-12-19; image generation is outside this text bridge, unmapped"),
      mode("Reasoning", "tool", "selectable", false, "reasoning-mode toggle visible 2026-12-19; lifecycle unmapped, never toggled by the driver"),
      mode("Tools", "tool", "selectable", false, "tools menu visible 2026-12-19; contents unmapped, never opened by the driver")
    ]),
    controls: controls(
      ["composer", "send", "newChat", "assistant", "busy", "error", "modelTrigger", "modelOptions"],
      "menu", { modelOptions: "menuitemradio" }),
    picker: pickerFacts({
      mechanism: "custom-menu", checkedState: "aria-checked radio, exactly one checked",
      disabledSemantics: "disabled/aria-disabled/inert excluded (4/10 Plus/Pro rows disabled 2026-12-19)",
      upgradeBadge: "explicit badge excluded",
      search: "not-observed in the 2026-12-19 picker capture",
      scroll: "not-observed; all rows rendered when open",
      virtualized: "not observed: 10/10 menuitemradio rows in DOM when open (2026-12-19)"
    }),
    enablingEvidence: checklist([]),
    driverEdges: checklist([
      "empty composer may show no send control; after typing the control is enabled but its label drifts between Send and Ask (Ask after typing, Send n=0, 2026-12-19) — resolve after fill via candidate tiers, never require Send when empty",
      "Stop generating is present but hidden/disabled when idle — busy requires visible+enabled, presence alone is not generating",
      "Stop generating parked at opacity:0 (self or ancestor) is not generation — busy detection and the sniffer busy count both exclude opacity-hidden Stop (live shape 2026-12-20: busy=1 with no Stop among composer-nearest buttons, Submit/Dictate idle composer)",
      "div[data-message-actions] is already present during generation — the action row is not a completion marker",
      "picker contains a non-model 'Try for free' menuitem among menuitemradio rows — role-scoped options exclude it",
      "4/10 picker radios disabled (Plus/Pro) — disabled rows are never selectable models",
      "multi-turn heading behaviour unverified: whether older turns keep data-response-heading=\"active\" is unknown until two completed guest turns are captured on the owner machine",
      "p[role=\"alert\"] seen in stalled runs, absent in the completed chat — error is role-based, no hashed class pinned"
    ])
  }),
  g4f: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "done", "error"]),
    auth: authFacts("g4f", "observed-unmapped"),
    modes: Object.freeze([
      mode("Chat", "mode", "unavailable", false,
        "assistant structure observed 2026-12-19 but not enabled: zero enabled model values (Models 0), two-assistant provider fallback with provider errors, multi-turn alternation unproven"),
      mode("Private conversation", "mode", "selectable", false, "visible 2026-12-19; a human privacy choice, never selected by the driver, unmapped"),
      mode("Live Feed", "surface", "selectable", false, "visible 2026-12-19; outside this text bridge, unmapped"),
      mode("Addons", "tool", "selectable", false, "visible 2026-12-19; contents unmapped, never opened by the driver")
    ]),
    // assistant stays "unmapped": the 2026-12-19 candidate selector
    // is comment-only evidence, not a reviewed production selector.
    controls: controls(["composer", "send", "newChat", "busy", "modelSelect"],
      "select", { busy: "stop-indicator" }),
    picker: pickerFacts({
      mechanism: "native-select (#model); the provider select is not a model picker and its entries are never models",
      checkedState: "selected option",
      disabledSemantics: "disabled/hidden options and disabled optgroups excluded",
      search: "#picker_search observed in the model panel with 0 items (2026-12-19); search behaviour unproven",
      virtualized: "unknown: catalogue empty at last check (1 placeholder, 0 enabled values)"
    }),
    enablingEvidence: checklist([
      "enabled model values in #model observed on the owner machine (not provider choices; 'Models 0' with 0 enabled values on 2026-12-19)",
      "one successful turn on a human-chosen working provider yielding exactly one assistant message (no two-assistant provider fallback pair)",
      "multi-turn snapshot (2 user + 2 assistant) proving alternation, exact content_inner nesting and metadata (word/token count, Edit) location under the 2026-12-19 structure",
      "provider selection re-read immediately before dispatch (opening the model panel changed provider state in the probe)",
      "reviewed map change pinning the candidate selector only after the above; never from fixtures or comments alone"
    ]),
    driverEdges: checklist([])
  }),
  askai: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["login"]),
    auth: authFacts("askai", "no-guest-chat-observed"),
    modes: Object.freeze([
      mode("Chat", "mode", "unavailable", false,
        "no guest chat surface observed; landing hero form is not a composer"),
      mode("AI Image", "modality", "unavailable", false, "landing nav label only; signed-in surface unknown, unmapped"),
      mode("AI Video", "modality", "unavailable", false, "landing nav label only; signed-in surface unknown, unmapped"),
      mode("Writing Tools", "tool", "unavailable", false, "landing nav label only; signed-in surface unknown, unmapped")
    ]),
    controls: controls([], "menu"),
    picker: pickerFacts({
      mechanism: "unmapped: no guest picker observed (no select, no picker trigger; model names are landing marketing links); signed-in picker unknown"
    }),
    enablingEvidence: checklist([
      "manual sign-in in the isolated browser (visible 'Sign up free with Google' / hidden 'Sign In with Google' link, or own-site cookie entry); plugin never clicks it and trial activation is never a mapping shortcut",
      "authenticated chat surface capture: composer, send, newChat structure from the signed-in page (hero form and marketing mockup are never a composer)",
      "authenticated picker capture: trigger, option elements, disabled/checked semantics; landing model links are never a catalogue",
      "one completed non-sensitive reply capturing assistant, done/completion and error structure, plus multi-turn counting",
      "reviewed map change only after the above; stale #messageInput/#sendButton/#newChatButton stay removed"
    ]),
    driverEdges: checklist([])
  }),
  "t3-chat": Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "error", "challenge"]),
    auth: authFacts("t3-chat", "observed-unmapped"),
    modes: Object.freeze([
      mode("Chat", "mode", "unavailable", false,
        "no completed reply observed; hCaptcha token blocked headless probes, picker items unmapped; other modes/modalities unknown, not invented")
    ]),
    controls: controls(["composer", "send", "newChat", "busy", "error"],
      "menu", { newChat: "link" }),
    picker: pickerFacts({
      mechanism: "unmapped: trigger observed (button[aria-label^=\"Select model\"]) but option elements unmapped; a lone trigger must never be wired (INVALID_MODEL_PICKER)"
    }),
    enablingEvidence: checklist([
      "owner-machine load that reaches the app (2026-12-19 probe got HTTP 429 Vercel Security Checkpoint, no app DOM; never bypass, human handles any hCaptcha in the visible browser)",
      "model picker option capture: option element role/tag and disabled/checked counts behind the observed Select model trigger",
      "one completed reply capturing assistant element and done/completion structure (no reply has ever rendered in a probe)",
      "multi-turn counting proof and a second sighting of the div[role=\"alert\"] error surface",
      "reviewed map change completing the picker triple and assistant only after the above"
    ]),
    driverEdges: checklist([])
  }),
  gemma: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "done", "login"]),
    auth: authFacts("gemma", "mapped"),
    modes: Object.freeze([
      mode("Chat", "mode", "selectable", true,
        "guest chat mapped; suggestion chips are not modes and are never clicked", true),
      mode("Compare", "surface", "selectable", false, "visible 2026-12-19; comparison lifecycle unmapped, never a chat route"),
      mode("Code", "surface", "selectable", false, "visible 2026-12-19; separate surface, lifecycle unmapped"),
      mode("Slides", "surface", "selectable", false, "visible 2026-12-19; outside this text bridge, unmapped"),
      mode("New project", "surface", "selectable", false, "visible 2026-12-19; project surface unmapped")
    ]),
    controls: controls(
      ["composer", "send", "newChat", "assistant", "busy", "modelTrigger", "modelOptions"], "menu"),
    picker: pickerFacts({
      mechanism: "custom-menu", checkedState: "none observed; trigger label is selection proof",
      disabledSemantics: "disabled/aria-disabled/inert excluded",
      upgradeBadge: "explicit UPGRADE badge excluded (13/23 badged, none aria-disabled), never name-guessed",
      search: "not-observed in the 2026-12-19 picker capture",
      scroll: "not-observed; all items rendered when open",
      virtualized: "not observed: 23/23 menuitems in DOM when open (2026-12-19)"
    }),
    enablingEvidence: checklist([]),
    driverEdges: checklist([
      "Send message present but disabled when empty, enabled after typing, disabled again post-answer — readiness must tolerate disabled Send and resolve after fill",
      "13/23 picker items carry a clickable UPGRADE badge and none is aria-disabled — badge exclusion is load-bearing, never name-guessed",
      "menuitem text concatenates name+description+badge — text identity parsing must keep excluding badge/description",
      "no aria-checked/aria-disabled on picker items — trigger label is the only selection proof",
      "two new-chat controls (sidebar aria-label plus 'New Chat' text alt) — resolve the usable one, fail closed on ambiguity",
      "suggestion chips (Summary/Code/Design/Research/...) are never clicked as send/model controls",
      "reasoning also uses chat-markdown — final-answer selector must keep excluding reasoning elements",
      "submit is flaky until hydration (first click once did not submit) — settle before typing, never resend blindly",
      "guest quota banner above the composer ('Guest quota exceeded. Please sign in to continue.' plus Continue with Google, live 2026-12-20 after a read/write tool loop) is a terminal login gate, not a slow generation — pre-submit login-required with nothing dispatched, post-submit site-refused, never uncertain-by-timeout and never resent"
    ])
  }),
  infinall: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["login"]),
    auth: authFacts("infinall", "login-gated-unobserved"),
    modes: Object.freeze([
      mode("Chat", "mode", "unavailable", false,
        "email gate and Google GSI iframe observed 2026-12-19 with no visibly rendered Google button; no authorized signed-in session evidence, chat surface unobserved; signed-in modes/modalities unknown")
    ]),
    controls: controls([], "menu"),
    picker: pickerFacts({
      mechanism: "unmapped: signed-in picker unobserved behind the login gate"
    }),
    enablingEvidence: checklist([
      "manual sign-in in the isolated browser on the owner machine (Google button if visibly rendered, email flow, or own-site cookie entry); plugin never clicks or collects credentials",
      "visibly rendered Google button observation before manualGoogleStatus may move from not-observed to if-offered (GSI iframe/text presence alone is not a clickable route)",
      "authenticated chat surface capture: composer, send, newChat and picker trigger/options with disabled/checked semantics",
      "one completed non-sensitive reply capturing assistant, done/completion and error structure, plus multi-turn counting",
      "reviewed map change only after the above; no selectors guessed from the login gate"
    ]),
    driverEdges: checklist([])
  }),
  arena: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "done", "challenge", "login"]),
    auth: authFacts("arena", "anonymous-menus-only-unmapped"),
    // Names verbatim from docs/ARENA-PUBLIC-CATALOGUE.md (anonymous
    // read-only review, 2026-12-19): Mode choices Chat/Agent,
    // Modality choices Image/Web Search/Code/Text/Auto, plus Video
    // on the Code view, and the Side-by-Side surface. "Battle" and
    // "Max" do not appear in repo evidence (MaxRouter is a scoped
    // picker router label, below) and are not represented as modes.
    // Honest agent candidates are only Chat mode with the Text or
    // Code modality (enabled individual Model picker observed);
    // Agent/Auto are orchestrator-chosen and Side-by-Side showed one
    // shared picker with unproven attribution, so none of those can
    // promise a chosen model. Every mode stays chatMapped:false
    // until signed-in lifecycle evidence exists.
    modes: Object.freeze([
      mode("Chat", "mode", "selectable", false,
        "visible mode choice only; honest agent candidate with Text/Code modality, but no signed-in chat lifecycle mapped", true),
      mode("Agent", "mode", "orchestrator-chosen", false,
        "no enabled individual model picker exposed; orchestrator not revealed, never mapped to a listed model"),
      mode("Text", "modality", "selectable", false,
        "visible modality choice only; honest agent candidate under Chat mode (22-label Model menu observed anonymous), completion lifecycle unmapped", true),
      mode("Code", "modality", "selectable", false,
        "visible modality choice only; honest agent candidate under Chat mode (19-label Model menu observed anonymous), completion lifecycle unmapped", true),
      mode("Side-by-Side", "surface", "selectable", false,
        "one shared Model trigger with 22 labels in the anonymous capture (2026-12-19); two independent pickers/slots and answer attribution unproven, never an agent route"),
      mode("Auto", "modality", "orchestrator-chosen", false,
        "site chooses; not a selectable individual model"),
      mode("Image", "modality", "unavailable", false,
        "image generation is outside this text bridge"),
      mode("Web Search", "modality", "unavailable", false,
        "search modality lifecycle unmapped"),
      mode("Video", "modality", "unavailable", false,
        "video generation is outside this text bridge")
    ]),
    // Typed Mode x Modality taxonomy, evidence-gated candidate
    // skeletons and the Side-by-Side attribution design (WAVE8-2,
    // above). Data and pure decision logic only: none of it pins a
    // selector or enables dispatch.
    taxonomy: ARENA_SURFACE_TAXONOMY,
    candidateSkeletons: ARENA_CANDIDATE_SKELETONS,
    sideBySide: ARENA_SIDE_BY_SIDE,
    signedInEvidence: ARENA_SIGNED_IN_EVIDENCE,
    controls: controls([], "menu"),
    picker: pickerFacts({
      search: "observed signed-in 2026-12-20 with Text/Code/Image/Search filters; selector unmapped",
      mechanism: "unmapped selectors: signed-in cloud picker observed 2026-12-20 with search and Text/Code/Image/Search filters; Text Models dynamic (exact Max Router selected plus 19 specific labels in that snapshot), but no DOM selector/role/attribute evidence and no owner-machine capture",
      routerLabels: Object.freeze([Object.freeze({
        label: "Max Router", kind: "router", orchestratorChosen: true,
        scope: "Arena Text Models label, exact spaced spelling selected in signed-in cloud session 2026-12-20 (anonymous snapshots spelled it MaxRouter); a router label scoped to that picker, not a mode and not this plugin",
        selectable: "selected observed signed-in in cloud browser 2026-12-20; still not advertised from the plugin until owner-machine picker selectors are captured and reviewed"
      }), Object.freeze({
        label: "*-max", pattern: "-max suffix", kind: "router", orchestratorChosen: true,
        scope: "any Arena Model menu label ending in a -max suffix is an orchestrator-chosen router-tier label scoped to that picker, not a named backend model, mode or modality",
        selectable: "unknown for a signed-in account; listed as a visible label only, never advertised as selectable until selection is proven signed-in"
      })])
    }),
    enablingEvidence: checklist([
      "signed-in session in the isolated browser on the owner machine (human clears any Cloudflare check normally; 2026-12-19 probe was challenge-blocked with zero app DOM)",
      "per-candidate capture for Chat+Text and Chat+Code: mode/modality/model trigger presence and enabled state, picker option counts with disabled/checked semantics",
      "composer, send, newChat, assistant, done/completion and error structure from one completed non-sensitive reply per candidate surface, plus multi-turn counting",
      "Side-by-Side signed-in capture: one-vs-two pickers, per-slot assistant attribution and the vote requirement (required or not, and whether a next turn is blocked until a human votes) before any Side-by-Side claim; unknown vote requirement fails closed and the driver never votes automatically (anonymous capture showed one shared Model trigger)",
      "Max Router/-max selection proof scoped to the Arena picker (trigger label change after selecting the label) before either is listed as a selectable router row; Agent/Auto stay orchestrator-chosen",
      "reviewed map change only after the above; anonymous menu labels alone never enable chat"
    ]),
    driverEdges: checklist([
      "first send may present a Terms dialog (signed-in cloud, 2026-12-20): a human terms choice, never auto-accepted by the driver; dispatch must pause/fail closed until the owner accepts in the visible browser",
      "busy shape observed signed-in: Generating... text with a Stop control; completion showed Like/Dislike/Copy actions and an Ask followup composer — labels only, no selector pinned until inspector captures roles/counts",
      "side-by-side entry observed via @ adding up to 2 models; per-slot attribution and vote requirement remain unmapped, so comparison answers still fail closed",
      "Text modality path observed as /text signed-in; legacy anonymous /text/direct is retained only as an inspector alias, never assumed equivalent for dispatch"
    ])
  })
})
// Per-site/mode completeness report for the doctor and diagnostics.
// Pure and offline: it reads the map and inventory, never a page, and
// never claims live verification. guestEligible means a guest chat
// surface was actually observed (mapped or observed-unmapped); it is
// deliberately NOT site.anonymous, which is true for AskAI's
// anonymous landing page even though no guest chat exists there.
export function mappingReport(site, selectors) {
  const surface = SITE_SURFACES[site.id]
  let missing = []
  try { requireChatMapping(selectors) } catch (error) {
    const match = /configure ([^;]+);/.exec(String(error?.message || ""))
    missing = match ? match[1].split(", ") : [String(error?.message || "INVALID").split(":")[0]]
  }
  const pickerReady = Boolean(selectors.modelSelect
    || selectors.modelTrigger && selectors.modelOptions && selectors.modelIdAttribute)
  const guestChat = surface?.auth.guestChat ?? "unknown"
  return {
    site: site.id,
    turnMode: turnModeOf(selectors),
    chatReady: missing.length === 0,
    missing,
    pickerReady,
    picker: surface?.picker ?? pickerFacts({}),
    states: surface?.states ?? TURN_STATES,
    stateEvidence: surface?.stateEvidence ?? stateEvidence([]),
    controls: surface?.controls ?? [],
    modes: (surface?.modes ?? []).map((entry) => ({ ...entry })),
    auth: surface?.auth ?? null,
    authModes: surface?.auth.authModes ?? AUTH_MODES,
    guestChat,
    guestEligible: guestChat === "mapped" || guestChat === "observed-unmapped",
    manualGoogleStatus: manualGoogleStatus(site.id),
    enablingEvidence: surface?.enablingEvidence ?? [],
    driverEdges: surface?.driverEdges ?? [],
    liveChatVerified: false
  }
}
