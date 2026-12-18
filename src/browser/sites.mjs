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
  { id: "infinall", label: "Infinall", url: "https://app.infinall.ai/", anonymous: false, cookieDomains: Object.freeze(["app.infinall.ai", "infinall.ai"]) },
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
  if (id === "infinall") return "not-observed"
  return "if-offered"
}
export function isSitePage(site, url) {
  try { return new URL(url).origin === new URL(site.url).origin } catch { return false }
}

const SELECTORS = new Set(["composer", "send", "newChat", "assistant", "busy", "done", "error", "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute"])
const PICKER_KEYS = ["modelTrigger", "modelOptions", "modelIdAttribute"]
function validateSelectorFields(selectors) {
  if (!selectors || typeof selectors !== "object" || Array.isArray(selectors)) throw new Error("INVALID_SELECTORS")
  for (const [key, value] of Object.entries(selectors)) {
    if (!SELECTORS.has(key) || typeof value !== "string" || !value.trim() || value.length > 512) {
      throw new Error("INVALID_SELECTORS: use only documented CSS selector fields")
    }
  }
  if (selectors.modelIdAttribute && selectors.modelIdAttribute !== "text" && !/^(?:data-[a-z0-9-]+|value|id)$/.test(selectors.modelIdAttribute)) throw new Error("INVALID_MODEL_ATTRIBUTE")
  if (selectors.modelSelect && PICKER_KEYS.some((key) => selectors[key])) throw new Error("INVALID_MODEL_PICKER: configure one model selection mechanism")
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
  return Object.freeze(merged)
}
export function selectorMap(site, custom = {}) {
  const merged = mergeSelectorMaps(site.selectors, custom)
  const picker = PICKER_KEYS.filter((key) => merged[key])
  if (picker.length && (picker.length !== 3 || merged.modelSelect)) throw new Error("INVALID_MODEL_PICKER: configure either modelSelect or the complete custom picker")
  return merged
}
export function requireChatMapping(selectors) {
  const missing = ["composer", "send", "newChat", "assistant"].filter((key) => !selectors[key])
  if (!selectors.busy && !selectors.done) missing.push("busy or done")
  if (missing.length) throw new Error(`BROWSER_MAPPING_REQUIRED: configure ${missing.join(", ")}; see docs/BROWSER-MAPPING.md`)
}
