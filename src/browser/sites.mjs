import { canonicalModelLabelKey, classifyModelLabel, isPlaceholderModelLabel } from "./model-identity.mjs"
import { validateLocatorProposal } from "./hardening.mjs"

// Evaluator verdicts name an unknown field only when it is a benign
// bounded identifier. An untrusted field name can carry bidi/control
// characters, newlines or unbounded text (log/display spoofing), so
// anything else is withheld rather than echoed into a report.
const safeFieldName = (name) =>
  typeof name === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)
    ? name : "(untrusted field name withheld)"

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
    // newChat is a substring (:has-text) selector: freshChat in
    // ui.mjs resolves it exact-label-only outside history lists
    // (H85-2), so a history entry "New Chat ideas" is never the
    // clicked control; the map selector itself stays as reviewed.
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
      busy: ".stop_generating:not(.stop_generating-hidden)", modelSelect: "#model", providerSelect: "#provider"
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
    // reply ever rendered in any probe. The site gate still FAILS
    // correctly, naming assistant and the model picker, until a
    // completed reply supplies assistant/done and the picker triple
    // is reviewed. Do NOT run another VM load/send without fresh
    // user authorization; the corrected re-run already consumed load #4
    // / send #3.
    // Google NOT OBSERVED in that scope: zero Google buttons/links
    // on the guest landing and after send, bodyMentionsGoogle false.
    // No sign-in surface was opened, so absence there is unproven and
    // manualGoogleStatus is "not-observed" below, never "not-offered".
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
      assistant: ".chat-markdown.bg-transparent.text-foreground",
      // Exact Stop labels only: a prefix match reads "Stopwatch"
      // (or any Stop*) control as a live generation forever.
      busy: 'button[aria-label="Stop"], button[aria-label="Stop generating"], button[aria-label="Stop response"], button[aria-label="Stop generation"]',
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
  { id: "arena", label: "Arena", url: "https://arena.ai/", anonymous: false },
  {
    id: "deepseek", label: "DeepSeek Chat", url: "https://chat.deepseek.com/", anonymous: false, cookieDomains: Object.freeze(["chat.deepseek.com", "deepseek.com"]),
    driver: "deepseek-structural"
    // Public inspection 2026-12-21: the root redirects to /sign_in;
    // no guest composer or model UI. Signed-in cloud evidence the
    // same day (website reply + follow-up proven) shows NO model
    // selector: only DeepThink/Search styling-only toggles, a
    // Message DeepSeek composer, unnamed attachment/send, typing
    // dots, and a Read aloud + Usage cost done row. Chat uses the
    // reviewed structural driver (deepseek-driver.mjs), not a CSS
    // selector map, so selectors stay empty and generic CSS
    // dispatch can never fire. Listing still requires the signed-in
    // surface in the plugin profile; plugin live proof is pending
    // owner manual sign-in. The plugin never fills credentials,
    // clicks Google/Apple, solves a challenge, or enters a
    // verification code. Free chat is not unlimited: a daily quota
    // of unpublished size and capacity refusals are reported, so
    // quota/busy stops are terminal, never retried or evaded.
    // Terms bar robot/automatic capture-copying and account
    // sharing; see docs/DEEPSEEK-CHAT.md.
  }
]
export const SITES = Object.freeze(definitions.map((site) => Object.freeze({
  ...site, selectors: Object.freeze(site.selectors ?? {})
})))
export function siteById(id) {
  const site = SITES.find((entry) => entry.id === id)
  if (!site) throw new Error("UNKNOWN_SITE: only the eight browser sites are supported")
  return site
}
// Fail-closed-by-design sites (lane 5): G4F/AskAI/T3/Infinall have no
// reviewed discover/chat driver on either surface. Connect may open
// the tab/window and watch manual sign-in for mapping, but discovery
// and chat must refuse with this exact descriptor — site, operation,
// innerStage, why, and what evidence/wiring would enable it — with
// zero models advertised and zero dispatch. A login, layout, quota or
// catalogue observation must never mask this predetermined stop, and
// switching browser mode alone never enables any of the four: the
// isolated surface is missing the same reviewed map/driver.
export const FAIL_CLOSED_SITE_IDS = Object.freeze(
  ["g4f", "askai", "t3-chat", "infinall"])
export const FAIL_CLOSED_OPERATIONS = Object.freeze(
  ["connect", "discovery", "chat"])
export const FAIL_CLOSED_INNER_STAGES = Object.freeze(
  FAIL_CLOSED_SITE_IDS.flatMap((siteId) =>
    FAIL_CLOSED_OPERATIONS.map(
      (operation) => `${siteId}-unsupported-${operation}`)))
const FAIL_CLOSED_FACTS = Object.freeze({
  g4f: Object.freeze({
    why: "no reviewed assistant-answer extraction exists: the last "
      + "reviewed catalogue check showed zero enabled model values, "
      + "one dispatch produced two assistant messages through provider "
      + "fallback, and multi-turn alternation is unproven, so neither "
      + "a model list nor an answer can be trusted",
    evidence: "enabled model values in the model select, one "
      + "successful turn on a human-chosen provider yielding exactly "
      + "one assistant message, and a two-user/two-assistant snapshot "
      + "proving multi-turn alternation"
  }),
  askai: Object.freeze({
    why: "only the guest landing page is reviewed: it has no chat "
      + "composer, no model picker and no assistant/busy markers, and "
      + "the signed-in chat surface is unobserved, so there is no "
      + "reviewed control to discover from or dispatch to",
    evidence: "manual sign-in observation of the signed-in chat "
      + "surface proving the composer, send, new-chat, assistant, "
      + "busy/completion and model-picker controls"
  }),
  "t3-chat": Object.freeze({
    why: "no completed reply has ever been observed (the reviewed "
      + "send stalled on an invisible hCaptcha token), so the "
      + "assistant/completion markers are unproven and the model "
      + "picker items are unmapped",
    evidence: "a completed reply in a manually cleared session "
      + "proving the assistant and completion markers, plus the "
      + "reviewed model-picker trigger/options/identity triple"
  }),
  infinall: Object.freeze({
    why: "only the email sign-in gate is reviewed and the signed-in "
      + "chat surface is unobserved, so no composer, picker, assistant "
      + "or completion control is known",
    evidence: "manual sign-in observation of the signed-in chat "
      + "surface proving the composer, send, new-chat, assistant, "
      + "busy/completion and model-picker controls"
  })
})
export function failClosedSiteDetail(siteId, operation = "discovery",
  surface = "existing-browser") {
  if (!FAIL_CLOSED_SITE_IDS.includes(siteId)) return null
  const op = FAIL_CLOSED_OPERATIONS.includes(operation)
    ? operation : "discovery"
  const existing = surface !== "isolated"
  const site = siteById(siteId)
  const facts = FAIL_CLOSED_FACTS[siteId]
  const code = existing
    ? "EXISTING_BROWSER_SITE_UNSUPPORTED" : "BROWSER_MAPPING_REQUIRED"
  const surfaceLabel = existing
    ? "existing-browser" : "isolated-browser"
  const nextStep = existing
    ? `collect ${facts.evidence}, then wire a reviewed `
      + `existing-browser discover/chat driver for ${site.label}; `
      + "until that driver exists, use a wired site (Duck.ai, Gemma "
      + "AI, Arena or DeepSeek Chat)"
    : `collect ${facts.evidence}, then add the reviewed selector `
      + `map/driver for ${site.label} (docs/BROWSER-MAPPING.md); `
      + "Connect/Observe or cookie entry only preserves the session "
      + "for that mapping work"
  const message = `${code}: ${site.label} ${op} is unsupported by `
    + `design in ${surfaceLabel} mode: ${facts.why}. Zero models are `
    + "listed and nothing was dispatched. Signing in, refreshing, "
    + "or switching browser mode alone will not enable it. "
    + `Next step: ${nextStep}. `
    + `Inner stage: ${siteId}-unsupported-${op}.`
  return Object.freeze({
    site: siteId, label: site.label, operation: op,
    surface: surfaceLabel, code,
    innerStage: `${siteId}-unsupported-${op}`,
    why: facts.why, nextStep, message,
    models: 0, dispatchAttempted: false, notDispatched: true,
    automaticRetry: false
  })
}
export function failClosedSiteError(siteId, operation = "discovery",
  surface = "existing-browser", extra = {}) {
  const detail = failClosedSiteDetail(siteId, operation, surface)
  if (!detail) return null
  const suffix = typeof extra?.messageSuffix === "string"
    && extra.messageSuffix ? ` ${extra.messageSuffix}` : ""
  const { messageSuffix: _suffix, ...fields } = extra ?? {}
  // Descriptor wins: caller extras (observedGateCode, authState,
  // quotaGate) only fill gaps. Spreading them last let an extra
  // override code/site/innerStage/nextStep and the fail-closed
  // flags, and the bug monitor classifies by code, so the exact
  // why/where/next-step would be silently lost.
  return Object.assign(new Error(detail.message + suffix), fields, {
    name: "Error", message: detail.message + suffix,
    code: detail.code, innerStage: detail.innerStage,
    siteId: detail.site, site: detail.site, label: detail.label,
    operation: detail.operation, surface: detail.surface,
    why: detail.why, models: detail.models,
    nextStep: detail.nextStep, unsupportedByDesign: true,
    dispatchAttempted: false, notDispatched: true,
    automaticRetry: false
  })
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
  // buttons/links on the t3.chat guest landing AND after send, and
  // the page body never mentions Google. That scope never opened a
  // sign-in surface, so it cannot prove Google is not offered there:
  // status is "not-observed", scoped by manualGoogleEvidence below.
  if (id === "t3-chat") return "not-observed"
  // 2026-12-19: email gate + Google GSI iframe + "Continue with
  // Google" text x2, but no visibly rendered button; neither
  // "if-offered" nor "not-offered" is evidence-backed yet.
  if (id === "infinall") return "not-observed"
  return "if-offered"
}
// Scoped evidence behind manualGoogleStatus: what surface was
// actually observed, and what remains unobserved. A status without
// its scope overclaims (T3 guest landing vs its sign-in surface;
// Infinall GSI iframe/text vs a visibly rendered button; G4F guest
// chat UI vs its signed-in surface). Cloud/other-browser sign-in
// evidence never transfers into the isolated MaxRouter profile and
// never widens this scope; only owner-machine observation in the
// isolated browser, recorded in a reviewed change, may move it.
const GOOGLE_EVIDENCE = Object.freeze({
  duckai: Object.freeze({ scope: "guest-only integration; no Google route in the reviewed UI",
    observed: Object.freeze(["guest chat UI"]), unobserved: Object.freeze([]) }),
  g4f: Object.freeze({ scope: "reviewed guest chat UI (four snapshots plus timed samples, 2026-12-10)",
    observed: Object.freeze(["guest chat UI with no Google button or link"]),
    unobserved: Object.freeze(["signed-in surface"]) }),
  askai: Object.freeze({ scope: "guest landing plus login modal DOM (2026-12-10)",
    observed: Object.freeze(["hidden Sign In with Google link in the login modal"]),
    unobserved: Object.freeze(["signed-in chat surface"]) }),
  "t3-chat": Object.freeze({ scope: "guest landing and after-send page only (2026-12-10); zero Google buttons/links, body never mentions Google",
    observed: Object.freeze(["guest landing", "after-send page"]),
    unobserved: Object.freeze(["sign-in surface", "signed-in chat surface"]) }),
  gemma: Object.freeze({ scope: "guest page plus Login dialog (2026-12-10)",
    observed: Object.freeze(["visible Continue with Google button inside the Login dialog"]),
    unobserved: Object.freeze([]) }),
  infinall: Object.freeze({ scope: "login gate only (2026-12-19): email gate, Google GSI iframe and Continue with Google text twice, no visibly rendered button",
    observed: Object.freeze(["email gate", "Google GSI iframe", "Continue with Google text"]),
    unobserved: Object.freeze(["visibly rendered Google button", "signed-in chat surface"]) }),
  arena: Object.freeze({ scope: "anonymous menus (2026-12-19) plus signed-in structural evidence in a separate cloud browser (2026-12-20/21); that session does not transfer to the isolated MaxRouter profile",
    observed: Object.freeze(["anonymous menu surface",
      "signed-in Chat+Text/Code structure in a separate cloud browser"]),
    unobserved: Object.freeze(["sign-in and live plugin proof in the isolated owner profile"]) }),
  deepseek: Object.freeze({ scope: "sign-in page plus signed-in cloud surface (2026-12-21); in the cloud browser Log in with Google stopped at an OAuth destination-unavailable page after hCaptcha, while manual email/password + verification code signed in",
    observed: Object.freeze(["sign-in page with Log in with Google and Login with Apple",
      "signed-in cloud chat surface with website reply and follow-up proven"]),
    unobserved: Object.freeze(["plugin isolated-profile Google outcome",
      "plugin isolated-profile listing/chat/agent live proof"]) })
})
export function manualGoogleEvidence(id) {
  siteById(id)
  const evidence = GOOGLE_EVIDENCE[id]
  return Object.freeze({ status: manualGoogleStatus(id), scope: evidence.scope,
    observed: evidence.observed, unobserved: evidence.unobserved })
}
export function isSitePage(site, url) {
  try { return new URL(url).origin === new URL(site.url).origin } catch { return false }
}

const SELECTORS = new Set(["composer", "send", "newChat", "assistant", "busy", "done", "error", "modelSelect", "providerSelect", "modelTrigger", "modelOptions", "modelIdAttribute", "turn", "turnAnswer", "turnExclude", "turnMode", "doneScope"])
const ENUM_FIELDS = { turnMode: ["assistant", "turn-pair"], doneScope: ["answer", "page"],
  // Reviewed picker-search completeness fact (ui.mjs discovery): the
  // picker has a type-to-filter input and its empty state was proven
  // to render the complete catalogue. It is a fact about one exact
  // picker, never a selector, and the only value that exists.
  pickerSearchFact: ["present-empty-is-complete"] }
const ENUM_ERRORS = { pickerSearchFact: "INVALID_PICKER_SEARCH_FACT" }
const PICKER_KEYS = ["modelTrigger", "modelOptions", "modelIdAttribute"]
const TURN_KEYS = ["turn", "turnAnswer", "turnExclude"]
// Playwright engine selectors are not CSS and the duplicate/alias
// gate below cannot judge what they match (cycle 79 H79-6):
// text=Send, role=button[name="Send"], xpath=//button[...],
// css=/id=/data-testid=/label=/placeholder=/alt=/title= engines,
// internal:* engines, bare // or .. XPath, >> chaining (including
// >> nth=0, which hid the Send compound from the gate) and regex
// text pseudos (:text-matches, :has-text(/.../)) all aliased the
// Send control as e.g. modelTrigger, so a discovery click could
// send the held draft. The documented map is CSS only (the
// reviewed :has-text("...")/ :text("...") quoted forms stay: the
// gate judges those phrases), so every engine form refuses here
// in every layer, before merging. Quoted attribute/text values
// are stripped first, so a CSS selector whose quoted value merely
// contains "text=" or ">>" is judged by its structure, never by
// its data; CSS escapes decode after stripping, so an escaped
// engine name (t\65xt=Send) refuses exactly like the plain form.
// The refusal names the slot only, never the selector text.
function selectorUsesPlaywrightEngine(value) {
  const unquoted = value
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex) => {
      const code = Number.parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code) : "\uFFFD"
    })
    .replace(/\\(.)/g, "$1")
  // Attribute groups are CSS structure, never an engine: a
  // spaced [ aria-label = "Send" ] must not read as an engine
  // assignment, and role=button[name="Send"] is already caught
  // by its leading engine name outside the brackets.
  const unbracketed = unquoted.replace(/\[[^\]]*\]/g, "[]")
  return unquoted.includes(">>")
    || /(^|[,(\s>+~])(?:\/\/|\.\.)/.test(unbracketed)
    || /(^|[,(\s>+~])[a-z][a-z0-9-]*\s*=/i.test(unbracketed)
    || /(^|[,(\s>+~])internal:/i.test(unbracketed)
    || /:text-matches\(/i.test(unquoted)
    || /:(?:has-text|text-is|text)\(\s*\//i.test(unquoted)
}
function validateSelectorFields(selectors) {
  if (!selectors || typeof selectors !== "object" || Array.isArray(selectors)) throw new Error("INVALID_SELECTORS")
  for (const [key, value] of Object.entries(selectors)) {
    if (ENUM_FIELDS[key]) {
      if (!ENUM_FIELDS[key].includes(value)) throw new Error(`${ENUM_ERRORS[key] || "INVALID_TURN_MODE"}: ${key} must be one of ${ENUM_FIELDS[key].join(", ")}`)
      continue
    }
    if (!SELECTORS.has(key) || typeof value !== "string" || !value.trim() || value.length > 512) {
      throw new Error("INVALID_SELECTORS: use only documented CSS selector fields")
    }
    if (key !== "modelIdAttribute"
        && selectorUsesPlaywrightEngine(value)) {
      const error = new Error(
        `INVALID_SELECTORS: Playwright engine selector for ${key} `
        + "is not a documented CSS selector; engine, XPath, "
        + "chained and regex-text forms bypass the duplicate/"
        + "alias gate and could point a discovery or dispatch "
        + "click at another control such as Send")
      Object.defineProperties(error, {
        innerStage: { value: "selector-map", configurable: true },
        nextStep: { configurable: true, value:
          `point ${key} at its distinct reviewed element with a `
          + "documented CSS selector, then retry" }
      })
      throw error
    }
  }
  if (selectors.modelIdAttribute && selectors.modelIdAttribute !== "text" && !/^(?:data-[a-z0-9-]+|value|id)$/.test(selectors.modelIdAttribute)) throw new Error("INVALID_MODEL_ATTRIBUTE")
  if (selectors.modelSelect && PICKER_KEYS.some((key) => selectors[key])) throw new Error("INVALID_MODEL_PICKER: configure one model selection mechanism")
  if (selectors.modelSelect && selectors.pickerSearchFact)
    throw new Error("INVALID_PICKER_SEARCH_FACT: a native model select has no picker search; the fact binds only to the complete custom picker")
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
  if (custom.modelSelect) {
    for (const key of PICKER_KEYS) delete merged[key]
    delete merged.pickerSearchFact
  } else if (PICKER_KEYS.some((key) => custom[key])) {
    delete merged.modelSelect
    // The search fact was reviewed for the previous picker identity;
    // changing any picker field without re-stating it drops it, so a
    // new picker can never inherit a completeness proof it never had.
    if (custom.pickerSearchFact === undefined) delete merged.pickerSearchFact
  }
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
// Does a selector reference one exact element id, in any spelling
// (#provider, select#provider, [id="provider"], :is(#provider),
// CSS-escaped forms)? Exact-string equality alone let
// "select#provider" pose as the model picker while "#provider"
// stayed the provider scope: discovery would then read provider
// options as models under a provider scope read from the model
// select. Judge the id the browser would match, escapes decoded.
// A bare-namespace spelling ([|id="provider"], [|aria-label=...])
// names the same no-namespace HTML attribute as the plain form,
// and a named prefix is judged the same fail-closed way (H83-10:
// [|id=...] and [|aria-label="Send"] aliased past this gate).
// The pattern operators are judged by what they can match, not by
// exact text: [id^="prov"], [id$="vider"] and [id*="rovid"] all
// match the provider element, so each aliases it exactly like
// #provider does (an empty pattern matches nothing in CSS and is
// the one exception). The i flag folds case the same way.
function selectorReferencesId(selector, id) {
  if (typeof selector !== "string") return false
  // :not(#provider) excludes the element and :has(#provider)
  // scopes to a descendant; neither references it as the target.
  const decoded = stripExcludedPseudos(selector
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex) => {
      const code = Number.parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code) : "\uFFFD"
    })
    .replace(/\\(.)/g, "$1"))
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  if (new RegExp(`#${escaped}(?![A-Za-z0-9_-])`).test(decoded)
    || new RegExp(`\\[\\s*(?:\\*\\|)?id\\s*(?:=|~=|\\|=)\\s*(?:"${escaped}"|'${escaped}'|${escaped})(?:\\s+[is])?\\s*\\]`, "i")
      .test(decoded)) return true
  for (const match of decoded.matchAll(
    /\[\s*(?:(?:\*|[\w-]+)?\|)?id\s*(\^=|\$=|\*=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))(?:\s+([is]))?\s*\]/gi)) {
    const pattern = match[2] ?? match[3] ?? match[4]
    if (!pattern) continue
    const fold = match[5]?.toLowerCase() === "i"
    const haystack = fold ? id.toLowerCase() : id
    const needle = fold ? pattern.toLowerCase() : pattern
    if (match[1] === "^=" ? haystack.startsWith(needle)
      : match[1] === "$=" ? haystack.endsWith(needle)
        : haystack.includes(needle)) return true
  }
  return false
}
const selectorIdOf = (selector) =>
  typeof selector === "string"
    && /^#([A-Za-z][A-Za-z0-9_-]*)$/.test(selector.trim())
    ? selector.trim().slice(1) : null
// The control a selector branch actually targets is its LAST
// compound: "main > button[aria-label=\"Send\"]", "body #sendButton"
// and "form ~ #sendButton" click the same Send element as the bare
// compound, so descendant/child/sibling spelling must not hide the
// alias from the duplicate gate (cycle 62 H61-3: a discovery click
// on a descendant-spelled modelTrigger sent the draft). Ancestor
// compounds are shared scope, never the control identity. Splitting
// respects []/() nesting and quoted text (:has-text("New Chat")).
const decodeCssEscapes = (selector) => selector
  .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex) => {
    const code = Number.parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code) : "\uFFFD"
  })
  .replace(/\\(.)/g, "$1")
function selectorTargetCompound(branch) {
  let depth = 0, quote = null, start = 0, target = branch
  for (let i = 0; i < branch.length; i++) {
    const char = branch[i]
    if (quote) { if (char === quote) quote = null; continue }
    if (char === '"' || char === "'") quote = char
    else if (char === "[" || char === "(") depth++
    else if (char === "]" || char === ")") depth--
    else if (depth === 0 && /[\s>+~]/.test(char)) {
      const segment = branch.slice(start, i).trim()
      if (segment) target = segment
      start = i + 1
    }
  }
  const last = branch.slice(start).trim()
  return last || target.trim()
}
// :not(...) excludes and :has(...) scopes to descendants; neither
// names the target element, so their contents are not identity
// evidence. :is()/:where() alternatives ARE the target and stay.
function stripExcludedPseudos(compound) {
  let result = "", i = 0
  while (i < compound.length) {
    const match = /^:(?:not|has)\(/i.exec(compound.slice(i))
    if (!match) { result += compound[i++]; continue }
    let depth = 0, quote = null, j = i + match[0].length - 1
    for (; j < compound.length; j++) {
      const char = compound[j]
      if (quote) { if (char === quote) quote = null; continue }
      if (char === '"' || char === "'") quote = char
      else if (char === "(") depth++
      else if (char === ")" && --depth === 0) { j++; break }
    }
    i = j
  }
  return result
}
// Element ids the target compound names (#userInput,
// textarea#userInput, [id="userInput"], body > #sendButton).
function selectorTargetIds(selector) {
  if (typeof selector !== "string") return []
  const target = stripExcludedPseudos(decodeCssEscapes(
    selectorTargetCompound(selector.trim())))
  const ids = new Set()
  for (const match of target.matchAll(/#([A-Za-z][A-Za-z0-9_-]*)/g))
    ids.add(match[1])
  for (const match of target.matchAll(
    /\[\s*(?:(?:\*|[\w-]+)?\|)?id\s*(?:=|~=|\|=)\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z][A-Za-z0-9_-]*))(?:\s+[is])?\s*\]/gi))
    ids.add(match[1] ?? match[2] ?? match[3])
  return [...ids]
}
// Duplicate/alias gate for the GENERATED map (cycle 53 H52-7):
// candidate submissions already refused one selector in two
// slots, but selectorMap merged production + custom layers with
// no such check, so modelTrigger could be the Send button,
// composer could be send, or a picker field could alias another
// control (exact string, one branch of a selector list, an id
// spelling/pattern, or a shared identity attribute such as
// aria-label/data-testid/name) and discovery/dispatch would
// click/read the wrong element as two controls. Distinct
// control slots must name distinct elements; the refusal names
// both slots at the selector-map stage and never echoes the
// selector text. Enum/attribute-name fields are not selectors.
// Cycle 62 H61-3: the gate judged only exact identity-attribute
// values on a bare compound, so pattern operators
// ([aria-label^="Se"], [aria-label*="en"], [aria-label~="Send"]),
// case variants ([aria-label="send" i]) and descendant/combinator
// spelling (main button[aria-label="Send"], body #sendButton)
// aliased Send as the discovery trigger and the discovery click
// sent the draft. Identity constraints are now judged on the
// target compound by what they can match, case-folded, exactly
// like id patterns already were.
const SELECTOR_CONTROL_SLOTS = ["composer", "send", "newChat",
  "assistant", "busy", "done", "error", "modelSelect",
  "providerSelect", "modelTrigger", "modelOptions", "turn",
  "turnAnswer", "turnExclude"]
function selectorBranches(selector) {
  const branches = []
  let depth = 0, quote = null, start = 0
  for (let i = 0; i < selector.length; i++) {
    const char = selector[i]
    if (quote) { if (char === quote) quote = null; continue }
    if (char === '"' || char === "'") quote = char
    else if (char === "[" || char === "(") depth++
    else if (char === "]" || char === ")") depth--
    else if (char === "," && depth === 0) {
      branches.push(selector.slice(start, i)); start = i + 1
    }
  }
  branches.push(selector.slice(start))
  return branches.map((branch) => branch.trim()
    .replace(/\s+/g, " ")
    .replace(/\s*([>+~])\s*/g, "$1")).filter(Boolean)
}
// Identity constraints of the target compound: identity
// attributes with ANY operator (or bare presence), #id, .class
// tokens and :has-text phrases, all case-folded. Tag names are
// case-insensitive in HTML and a namespace prefix (*|button)
// names the same element, so both normalize away.
function selectorIdentityAttrs(branch) {
  const target = stripExcludedPseudos(decodeCssEscapes(
    selectorTargetCompound(branch)))
  const tagMatch = target.match(
    /^(?:\*|[a-zA-Z][\w-]*)(?:\|(\*|[a-zA-Z][\w-]*))?/)
  const rawTag = tagMatch ? (tagMatch[1] ?? tagMatch[0]) : null
  const tag = rawTag && rawTag !== "*" ? rawTag.toLowerCase() : null
  const identities = []
  for (const match of target.matchAll(
    /\[\s*(?:(?:\*|[\w-]+)?\|)?(aria-label|data-testid|data-test|name|title|id|class)\s*(?:(\^=|\$=|\*=|~=|\|=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+?))(?:\s+[is])?)?\s*\]/gi))
    identities.push({ tag, attr: match[1].toLowerCase(),
      op: match[2] ?? null,
      value: (match[3] ?? match[4] ?? match[5] ?? "").toLowerCase() })
  for (const match of target.matchAll(/#([A-Za-z][A-Za-z0-9_-]*)/g))
    identities.push({ tag, attr: "id", op: "=",
      value: match[1].toLowerCase() })
  const classScan = target
    .replace(/"[^"]*"|'[^']*'/g, '""')
    .replace(/\[[^\]]*\]/g, "")
  for (const match of classScan.matchAll(/\.(-?[A-Za-z_][\w-]*)/g))
    identities.push({ tag, attr: "class", op: "class-token",
      value: match[1].toLowerCase() })
  // Quoted and unquoted phrases alike: Playwright accepts
  // :has-text(Send) with no quotes, and that spelling named the
  // Send button while the quoted-only scan saw no text identity
  // (H83-10). A /regex/ phrase is judged by its literal body.
  for (const match of target.matchAll(
    /:(?:has-text|text-is|text)\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim()
    const regexBody = /^\/(.*)\/[a-z]*$/s.exec(raw)
    identities.push({ tag, attr: "text", op: "text",
      value: (regexBody ? regexBody[1] : raw)
        .trim().replace(/\s+/g, " ").toLowerCase() })
  }
  return identities
}
const constraintImpossible = (constraint) =>
  (["^=", "$=", "*="].includes(constraint.op) && !constraint.value)
  || (constraint.op === "~="
    && (!constraint.value || /\s/.test(constraint.value)))
function constraintMatchesValue(constraint, value) {
  const needle = constraint.value
  switch (constraint.op) {
    case null: return true
    case "=": return value === needle
    case "~=": return value.split(/\s+/).includes(needle)
    case "|=": return value === needle || value.startsWith(`${needle}-`)
    case "^=": return needle !== "" && value.startsWith(needle)
    case "$=": return needle !== "" && value.endsWith(needle)
    case "*=": return needle !== "" && value.includes(needle)
    default: return false
  }
}
// Can one element satisfy both identity constraints? Judged by
// what the operators can match, not by exact text: a prefix,
// suffix, substring, word or dash constraint that can land on
// the other control's value aliases it, and two compatible
// patterns ([aria-label^="Se"] vs [aria-label$="nd"]) alias
// each other. Class tokens and :has-text phrases are the
// exception: classes are shared by design and text phrases are
// substring searches, so those alias only on token equality /
// phrase containment, never merely for coexisting.
function identityConstraintsOverlap(left, right) {
  if (left.tag && right.tag && left.tag !== right.tag) return false
  // A :has-text phrase can land on the same button its aria-label
  // names (has-text("Send") vs aria-label="Send message"), so text
  // is judged against the label attributes too, not only itself.
  if (left.attr !== right.attr) {
    const [text, label] = left.op === "text" ? [left, right]
      : right.op === "text" ? [right, left] : [null, null]
    if (!text || !["aria-label", "title"].includes(label.attr)
      || !text.value || constraintImpossible(label)) return false
    if (label.op === null) return true
    if (label.op === "=")
      return label.value.includes(text.value)
        || text.value.includes(label.value)
    // A label pattern aliases the phrase only on direct evidence
    // (has-text("Send") vs [aria-label^="Se"]); a pattern naming a
    // different control ([aria-label^="Select model"] beside
    // has-text("Cancel message")) stays a distinct control.
    return label.value !== ""
      && (text.value.includes(label.value)
        || label.value.includes(text.value))
  }
  if (constraintImpossible(left) || constraintImpossible(right))
    return false
  if (left.op === "text" || right.op === "text")
    return left.op === right.op && left.value !== ""
      && (left.value.includes(right.value)
        || right.value.includes(left.value))
  if (left.op === "class-token" || right.op === "class-token") {
    const [token, other] = left.op === "class-token"
      ? [left, right] : [right, left]
    if (other.op === "class-token") return token.value === other.value
    if (other.op === null) return true
    return constraintMatchesValue(other, token.value)
      || (other.op === "=" && other.value.split(/\s+/)
        .includes(token.value))
  }
  if (left.op === null || right.op === null) return true
  if (left.op === "=") return constraintMatchesValue(right, left.value)
  if (right.op === "=") return constraintMatchesValue(left, right.value)
  const [a, b] = [left, right]
  if (a.op === "~=" || b.op === "~=") return true
  if (a.op === "|=" && b.op === "|=")
    return a.value === b.value
      || a.value.startsWith(`${b.value}-`)
      || b.value.startsWith(`${a.value}-`)
  if (a.op === "|=" || b.op === "|=") {
    const [dash, pattern] = a.op === "|=" ? [a, b] : [b, a]
    if (pattern.op !== "^=") return true
    return `${dash.value}-`.startsWith(pattern.value)
      || pattern.value.startsWith(`${dash.value}-`)
  }
  if (a.op === "^=" && b.op === "^=")
    return a.value.startsWith(b.value) || b.value.startsWith(a.value)
  if (a.op === "$=" && b.op === "$=")
    return a.value.endsWith(b.value) || b.value.endsWith(a.value)
  return true
}
// Spelling-normalized selector text for equality: case, quote
// style, spacing around operators/combinators, namespace prefix
// and attribute-group order never make one element two controls.
function normalizeSelectorText(text) {
  return decodeCssEscapes(text).trim().toLowerCase()
    .replace(/'([^']*)'/g, '"$1"')
    .replace(/\s+/g, " ")
    .replace(/\s*([>+~])\s*/g, "$1")
    .replace(/\[\s+/g, "[").replace(/\s+\]/g, "]")
    .replace(/\s*(\^=|\$=|\*=|~=|\|=|=)\s*/g, "$1")
    .replace(/\[\s*(?:\*|[\w-]+)?\|/g, "[")
    .replace(/(^|[\s>+~,(])(?:\*|[\w-]+)?\|/g, "$1")
    .replace(/(\[[^\]]*\])+/g, (groups) =>
      groups.match(/\[[^\]]*\]/g).sort().join(""))
}
function normalizeTargetCompound(branch) {
  let target = selectorTargetCompound(branch).trim()
  const wrapped = target.match(/^:(?:is|where)\((.*)\)$/is)
  if (wrapped && selectorBranches(wrapped[1]).length === 1)
    target = wrapped[1].trim()
  return normalizeSelectorText(target)
}
function assertNoDuplicateSelectors(merged) {
  const entries = SELECTOR_CONTROL_SLOTS
    .filter((slot) => typeof merged[slot] === "string")
    .map((slot) => ({ slot, branches: selectorBranches(merged[slot]) }))
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j]
      const branchShared = a.branches.some((branch) =>
        b.branches.some((other) =>
          normalizeSelectorText(branch) === normalizeSelectorText(other)
          || normalizeTargetCompound(branch)
            === normalizeTargetCompound(other)))
      const aIds = a.branches.flatMap(selectorTargetIds)
      const bIds = b.branches.flatMap(selectorTargetIds)
      const aTargets = a.branches.map(selectorTargetCompound)
      const bTargets = b.branches.map(selectorTargetCompound)
      const idShared = aIds.some((id) =>
          bIds.some((other) => other.toLowerCase() === id.toLowerCase()))
        || aTargets.some((target) =>
          bIds.some((id) => selectorReferencesId(target, id)))
        || bTargets.some((target) =>
          aIds.some((id) => selectorReferencesId(target, id)))
      const aIdentities = a.branches.flatMap(selectorIdentityAttrs)
      const bIdentities = b.branches.flatMap(selectorIdentityAttrs)
      const identityShared = aIdentities.some((left) =>
        bIdentities.some((right) =>
          identityConstraintsOverlap(left, right)))
      if (!branchShared && !idShared && !identityShared) continue
      const error = new Error(
        `INVALID_SELECTORS: duplicate or aliased selector for distinct controls ${a.slot} and ${b.slot}; one element cannot be two controls; point each control at its reviewed element`)
      Object.defineProperties(error, {
        innerStage: { value: "selector-map", configurable: true },
        nextStep: { value: `point ${a.slot} and ${b.slot} at distinct reviewed elements, then retry`,
          configurable: true }
      })
      throw error
    }
}
export function selectorMap(site, custom = {}) {
  // Provider-as-model gate: a provider control's options are
  // providers, never models. Local reviewed mappings stay possible,
  // but no layer may point the model picker at the provider select
  // (or vice versa), and providerSelect exists only where the
  // reviewed site map declares it (G4F #provider).
  const providerSelect = custom.providerSelect ?? site.selectors.providerSelect
  if (custom.providerSelect !== undefined && !site.selectors.providerSelect)
    throw new Error("INVALID_SELECTORS: providerSelect is reviewed only where the site map declares it")
  const providerId = selectorIdOf(site.selectors.providerSelect)
  const modelId = selectorIdOf(site.selectors.modelSelect)
  // Every model-picker field is judged, not only modelSelect: a
  // custom trigger/options selector aliasing the provider element
  // (exact, prefix, suffix or substring id pattern) is the same
  // provider-as-model alias, and a custom provider/model id is
  // protected exactly like the reviewed site ids.
  const pickerSelectors = [custom.modelSelect, custom.modelTrigger,
    custom.modelOptions]
  const providerIds = [providerId, selectorIdOf(custom.providerSelect)]
    .filter(Boolean)
  const modelIds = [modelId, selectorIdOf(custom.modelSelect)]
    .filter(Boolean)
  if (providerSelect && (custom.modelSelect === providerSelect
      || custom.providerSelect !== undefined
        && custom.providerSelect === (custom.modelSelect ?? site.selectors.modelSelect)
      || providerIds.some((id) => pickerSelectors
        .some((selector) => selectorReferencesId(selector, id)))
      || modelIds.some((id) =>
        selectorReferencesId(custom.providerSelect, id))))
    {
      const error = new Error("INVALID_SELECTORS: the provider control can never be the model picker; provider options are not models; point the model picker at the reviewed model control and providerSelect at the reviewed provider control")
      Object.defineProperties(error, {
        innerStage: { value: "selector-map", configurable: true },
        nextStep: { value: "point the model picker at the reviewed model control and providerSelect at the reviewed provider control, then retry",
          configurable: true }
      })
      throw error
    }
  // Reviewed provider/model elements keep their identity even
  // when their own slot is overridden away: send/composer/
  // newChat (or any other slot) pointing at the reviewed
  // #provider/#model element is the same alias the picker gate
  // above refuses, through a slot that gate never judged.
  for (const [slot, value] of Object.entries(custom)) {
    if (typeof value !== "string") continue
    if (providerId && slot !== "providerSelect"
      && selectorReferencesId(value, providerId)
      || modelId && slot !== "modelSelect"
        && slot !== "providerSelect"
        && selectorReferencesId(value, modelId)) {
      const error = new Error(
        `INVALID_SELECTORS: duplicate or aliased selector for distinct controls ${slot} and ${providerId && slot !== "providerSelect" && selectorReferencesId(value, providerId) ? "providerSelect" : "modelSelect"}; one element cannot be two controls; point each control at its reviewed element`)
      Object.defineProperties(error, {
        innerStage: { value: "selector-map", configurable: true },
        nextStep: { value: `point ${slot} at its distinct reviewed element, then retry`,
          configurable: true }
      })
      throw error
    }
  }
  const merged = mergeSelectorMaps(site.selectors, custom)
  assertNoDuplicateSelectors(merged)
  const picker = PICKER_KEYS.filter((key) => merged[key])
  if (picker.length && (picker.length !== 3 || merged.modelSelect)) throw new Error("INVALID_MODEL_PICKER: configure either modelSelect or the complete custom picker")
  if (merged.pickerSearchFact && picker.length !== 3)
    throw new Error("INVALID_PICKER_SEARCH_FACT: the picker-search fact requires the complete modelTrigger/modelOptions/modelIdAttribute picker it was reviewed for")
  validateTurnMode(merged)
  return merged
}
// Reviewed model picker present: native modelSelect or the
// complete modelTrigger/modelOptions/modelIdAttribute triple.
export function pickerMapped(selectors) {
  return Boolean(selectors?.modelSelect
    || selectors?.modelTrigger && selectors?.modelOptions
      && selectors?.modelIdAttribute)
}
// Closed-enum missing-control list for diagnostics/bug records:
// control names only, never selector text. "busy or done" and
// "model picker" are the compound entries. A chat-shaped map
// without a reviewed model picker is not chat-ready: no model
// identity can be proven or selected, so reporting chatReady for
// it (T3/AskAI/Infinall custom maps with only the chat controls
// filled in) advertised a dispatchable surface with no catalogue
// behind it. This full list is the site-readiness truth used by
// mappingReport, requireSiteChatMapping and bug records.
export function missingChatControls(selectors) {
  validateTurnMode(selectors)
  const answerKeys = turnModeOf(selectors) === "turn-pair" ? ["turn", "turnAnswer"] : ["assistant"]
  const missing = ["composer", "send", "newChat", ...answerKeys].filter((key) => !selectors[key])
  if (!selectors.busy && !selectors.done) missing.push("busy or done")
  if (!pickerMapped(selectors)) missing.push("model picker")
  return Object.freeze(missing)
}
// Chat-lifecycle gate only (composer/send/newChat/answer/busy):
// the ui.mjs lifecycle functions judge the turn surface, while
// picker readiness is the site gate below — every runtime
// dispatch/discovery/confirm path goes through
// requireSiteChatMapping plus a catalogue-minted model, so a
// picker-less map can never dispatch or confirm through them.
export function requireChatMapping(selectors) {
  const missing = missingChatControls(selectors)
    .filter((entry) => entry !== "model picker")
  if (missing.length) throw new Error(`BROWSER_MAPPING_REQUIRED: configure ${missing.join(", ")}; see docs/BROWSER-MAPPING.md`)
}
// Site-aware mapping gate. DeepSeek's reviewed map is the structural
// driver, not CSS: it counts only with the untouched empty selector
// map, so a partial custom CSS map can never half-enable or shadow
// the driver, and generic CSS dispatch never fires for DeepSeek.
// Every other site counts mapped only with the full chat lifecycle
// AND a reviewed model picker.
export function siteChatMapped(site, selectors = site?.selectors ?? {}) {
  if (site?.driver === "deepseek-structural")
    return Object.keys(selectors ?? {}).length === 0
  try {
    requireChatMapping(selectors)
    return pickerMapped(selectors)
  } catch { return false }
}
export function requireSiteChatMapping(site, selectors = site?.selectors ?? {}) {
  if (!siteChatMapped(site, selectors))
    throw new Error("BROWSER_MAPPING_REQUIRED: configure "
      + `${missingChatControls(selectors).join(", ")}; see docs/BROWSER-MAPPING.md`)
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
  manualGoogleEvidence: manualGoogleEvidence(id),
  // Cookie entry on an unmapped site is observation step 1 only; it
  // never connects chat until a reviewed map exists (AGENTS.md).
  cookieEntry: guestChat === "mapped" || guestChat === "login-gated-mapped"
    ? "available" : "observation-only-until-mapped"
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
  // Bidi embedding/override/isolate controls are display spoofing,
  // not label text: a label carrying one can render as a different
  // model name, so it is invalid identity evidence, never cleaned
  // into a selectable label. Zero-width/bidi marks are decoration
  // and NBSP/extra spacing is not identity: the exact spaced label
  // ("Max Router") is the canonical form.
  if (typeof label !== "string" || !label.trim() || label.trim().length > 256
      || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label)
      || isPlaceholderModelLabel(label))
    throw new Error("INVALID_ARENA_PICKER_LABEL: a non-empty visible picker label is required; placeholder trigger text (for example a bare Model button) is not a model label")
  const trimmed = label.replace(/[\u00ad\u061c\u200b-\u200f\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ").trim()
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
    else if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(slot.modelLabel))
      // Bidi/control characters are display-spoofing, not label
      // text (classifyArenaPickerLabel throws on them): the
      // evaluator must return this verdict, never throw, and never
      // echo the spoofing label.
      reasons.push(`${slot.slot}: model label contains display-spoofing controls`)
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
  "modelTrigger", "modelOptions", "modelIdAttribute",
  // Optional reviewed fact, not a selector: only after the picker
  // search empty state is proven complete on the owner machine.
  "pickerSearchFact"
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
    "picker option capture with disabled/checked semantics and option counts for this surface, plus picker search/filter state (search present/prefilled, filter labels and the active filter) and identity attribute NAMES only (never values) so modelIdAttribute can be pinned without exporting backend IDs",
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
    if (!ARENA_CANDIDATE_EVIDENCE.includes(name)) rejected.push(`unknown evidence field: ${safeFieldName(name)}`)
  for (const name of ARENA_CANDIDATE_EVIDENCE)
    if (evidence[name] !== true) missing.push(`evidence:${name}`)
  const selectors = submission.selectors && typeof submission.selectors === "object"
    && !Array.isArray(submission.selectors) ? submission.selectors : {}
  for (const name of Object.keys(selectors))
    if (!ARENA_SKELETON_SELECTORS.includes(name))
      rejected.push(`selector slot not in the ${key} skeleton: ${safeFieldName(name)}`)
  const provided = Object.fromEntries(Object.entries(selectors)
    .filter(([name, value]) => ARENA_SKELETON_SELECTORS.includes(name) && value !== null && value !== undefined))
  for (const name of ["composer", "send", "newChat", "assistant",
    "modelTrigger", "modelOptions", "modelIdAttribute"])
    if (!provided[name]) missing.push(`selector:${name}`)
  if (!provided.busy && !provided.done) missing.push("selector:busy or done")
  // Locator-quality gate (docs/HARDENING-PATTERNS.md): a complete
  // evidence bundle still cannot pin a fragile/leaking selector.
  // modelIdAttribute is an attribute NAME, not a selector, so it is
  // judged by selectorMap's allowlist, not here. Issues name only
  // slot + closed code; selector values are never echoed.
  const locatorVerdict = validateLocatorProposal(
    Object.fromEntries(Object.entries(provided)
      .filter(([name]) => name !== "modelIdAttribute")),
    { uniqueSlots: ["composer", "send", "newChat", "modelTrigger"] })
  for (const issue of locatorVerdict.issues)
    rejected.push(`locator:${issue.slot}:${issue.code}`)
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
// Fresh signed-in structural evidence 2026-12-21 (no dispatch) plus
// the candidate driver built from it (arena-driver.mjs). Role /
// accessible-name / text-anchored locators only, no guessed CSS/IDs,
// no internal API/cookie/token. Status stays honest: candidate,
// liveChatVerified false, live plugin proof pending owner sign-in;
// a dispatch is enabled only when every locator validates uniquely
// on the current page, otherwise zero dispatch.
export const ARENA_CANDIDATE_DRIVER = Object.freeze({
  status: "candidate-structural",
  evidenceSource: "candidate-structural",
  date: "2026-12-21", source: "signed-in-structural-evidence",
  ownerMachine: false, chatMapped: false, liveChatVerified: false,
  livePluginProof: "pending-owner-sign-in",
  dispatch: "enabled-only-when-every-locator-validates-uniquely-on-current-page",
  sections: Object.freeze(["text", "code"]),
  explicitOnlySections: Object.freeze(["search", "image", "video", "auto"]),
  facts: Object.freeze([
    "Mode combobox accessible name Mode value Chat (hydration may name it Chat); listbox Chat/Agent with descriptions; bare Chat elsewhere is ambiguous",
    "Modality button named Modality: Text with dialog; options are plain buttons Video/Image/Web Search/Code/Text/Auto title+description; current modality from the trigger, option selected state not exposed",
    "Model trigger button exact name Model with dialog; accessible name stays Model in an existing conversation, routed model is message attribution",
    "picker dialog Mention a model; search combobox Search models; filters Text pressed, Code/Image/Search may be disabled with conversation-keeps-model-type suffix; listbox Suggestions, Top Text Models, role=option selected, Max Router first/selected exact",
    "searching exact Max Router returns No models found; searching Max returns Max Router plus minimax rows; select unfiltered or search Max and match the exact option",
    "vendor prefixes inconsistent in option accessible names; model IDs suffix-match",
    "composer textbox Ask anything with rotating ellipsis placeholder; follow-up Ask followup one word; Send message button only while the draft is non-empty",
    "New Chat button capital C in the wide sidebar; New chat link lowercase c in narrow/conversation layouts; role+case+visibility",
    "messages have no article/region/labels; DOM order newest-first opposite visual; assistant preceded by model-name text; Like/Dislike/Copy per assistant, Retry latest only, Copy also per user message",
    "@ opens the same Mention dialog, up to 2 models, attribution never merged; Battle Mode is separate and is not Side-by-Side; mention selection is not necessarily the routed model"
  ])
})
// Cloud mapping evidence (2026-12-20): observations from a cloud
// browser session, recorded for mapping/inspector planning ONLY. A
// signed-in cloud Google session does not transfer to the isolated
// MaxRouter profile; no cookie/session is copied, no selector is
// pinned from this, no manualGoogleStatus moves, and no chat or
// selectable model is enabled. Magpie/owner-machine proof in the
// isolated browser is a separate, still-required step. Gates named
// here (trial, Terms, Cloudflare verifying) are stop/report gates:
// no account creation, trial activation, terms/payment acceptance
// or CAPTCHA bypass without specific owner approval.
const cloudEvidence = (observations, gates, ownerDecision = null) => Object.freeze({
  source: "cloud-mapping-only", date: "2026-12-20",
  transfersSession: false, enablesChat: false,
  observations: Object.freeze(observations),
  gates: Object.freeze(gates), ownerDecision
})
export const CLOUD_MAPPING_EVIDENCE = Object.freeze({
  duckai: cloudEvidence([
    "no login; 8 model labels plus View all; Fast mode label visible",
    "label count is a snapshot, never a hardcoded catalogue"], []),
  g4f: cloudEvidence([
    "guest composer visible; Provider set to Auto; Model combobox with 122 entries including duplicates and a favorites group",
    "an AI dialog blocks the surface; a Login control is present",
    "duplicate/favorite rows mean catalogue identity must dedupe or fail ambiguous, never list duplicates as selectable models"],
    ["AI dialog must be handled by the human normally; plugin never clicks consent/dialog choices"]),
  askai: cloudEvidence([
    "Google signup offered; 67 model cards; no composer observed",
    "cards are not a selectable catalogue and no chat surface was reached"],
    ["3-day trial gate: do not create an account, activate a trial, or accept terms/payment without specific owner approval"],
    "queued for owner decision in the morning: whether to sign up / accept the trial at all; no creation or acceptance before that decision"),
  "t3-chat": cloudEvidence([
    "signed-in cloud composer and model picker observed; picker groups Favorites/OpenAI/Anthropic/Google/xAI/DeepSeek/Moonshot/Meta with Show more",
    "current model label GPT-6 Luna in the cloud session",
    "grouped picker structure is mapping evidence only; option element semantics, disabled/checked state and completion structure remain unproven in the isolated profile",
    "one signed-in cloud send: busy state showed Response in progress with Cancel and disabled controls, then ended with HcaptchaRenderTimeoutError plus a Failed toast and no reply; no follow-up was sent and nothing was resent",
    "busy shape is mapping evidence only (no selector pinned); a Failed toast plus hCaptcha alert with no reply is a site-refused/challenge terminal shape, never a completed answer"],
    ["invisible hCaptcha token flow and any 429 remain wait/human gates; never bypass or rotate session",
     "challenge resume design is fail-closed: pause named as invisible-token, human lets the check run or completes it normally in the visible isolated browser, the dispatched turn is never auto-resent or retried, and only an explicit new deliberate owner send may follow after reconciliation shows no reply landed"]),
  gemma: cloudEvidence([
    "no login; 23 picker labels observed",
    "label count is a snapshot, never a hardcoded catalogue"], []),
  infinall: cloudEvidence([
    "Continue with Google presented in the cloud session; no composer or models observed",
    "cloud visibility does not prove a visibly rendered button in the isolated owner profile, so manualGoogleStatus stays not-observed"],
    ["Terms acceptance and Cloudflare verifying are stop/report gates: do not accept terms or bypass verification without specific owner approval"],
    "queued for owner decision in the morning: whether to accept Terms / proceed past verification at all; no acceptance before that decision"),
  arena: cloudEvidence([], ["signed-in owner-machine mapping still required"]),
  deepseek: cloudEvidence([
    "public root redirects to /sign_in; no guest composer or model UI (2026-12-21)",
    "sign-in controls observed: phone/email and password fields, Log in, Log in with Google, Login with Apple, Forgot password, Sign up, Terms/Privacy consent sentence",
    "signed-in cloud surface: no model selector and no Instant/Expert; only DeepThink/Search styling-only toggles (Search on/blue by default, no ARIA pressed/selected), Message DeepSeek composer, New chat, unnamed attachment/send, typing dots, done action row with Read aloud + Usage cost, duplicated message text",
    "exact website reply and same-conversation follow-up proven in the cloud browser, each dispatched once",
    "Google path in the cloud browser stopped at OAuth destination unavailable after hCaptcha; manual email/password + verification code signed in"],
    ["manual sign-in in the plugin isolated profile still required before listing/chat; plugin never fills credentials, clicks Google/Apple, solves challenges, or enters codes",
     "Terms bar robot/automatic capture-copying and account sharing; daily quota/capacity limits reported with unpublished size — never claim unlimited, never rotate accounts to evade limits",
     "cloud session/cookies never transfer; plugin live proof pending owner sign-in"])
})
// ---- G4F/T3 candidate maps + AskAI/Infinall entry gates ------------
// Candidate data and pure offline decision logic only. Nothing here is
// merged into a production selector map, clicks a page, creates an
// account, activates a trial, accepts Terms/payment, solves/bypasses a
// challenge, or sends a message. Cloud/fixture evidence can describe a
// candidate shape; only owner-machine isolated-browser evidence plus a
// separate reviewed production map change may enable dispatch, and
// liveChatVerified stays false throughout.
const locatorSpec = (slot, role, label, scope, uniqueness, evidence) =>
  Object.freeze({ slot, role, label, scope, uniqueness, evidence })
const entryGate = (id, kind, forbiddenActions, resume) => Object.freeze({
  id, kind, action: "stop-report", humanOnly: true, driverMayClear: false,
  ownerDecisionRequired: true,
  forbiddenActions: Object.freeze(forbiddenActions), resume
})
export const SITE_ENTRY_GATES = Object.freeze({
  g4f: Object.freeze([entryGate("ai-dialog", "dialog",
    ["click consent/dialog choices", "force-click through the dialog", "remove the dialog"],
    "human handles the dialog normally in the visible isolated browser, then mapping is re-observed")]),
  askai: Object.freeze([entryGate("signup-trial", "signup-trial",
    ["create an account", "activate the 3-day trial", "accept terms or payment", "click Google signup"],
    "explicit owner decision first; any signup/sign-in is manual by the owner, never a mapping shortcut")]),
  "t3-chat": Object.freeze([
    entryGate("invisible-hcaptcha", "challenge",
      ["solve or bypass hCaptcha", "rotate session/profile/account", "resend or retry a dispatched turn"],
      "human lets the invisible token flow run in the visible isolated browser; only an explicit new deliberate owner send may follow reconciliation"),
    entryGate("rate-limit", "rate-limit",
      ["rotate session/profile/account", "re-paste cookies to evade the limit", "retry automatically"],
      "wait for normal access to return, then explicit reconnect only")]),
  infinall: Object.freeze([
    entryGate("terms", "terms",
      ["accept Terms", "create an account", "click sign-in controls for the owner"],
      "explicit owner decision first; any Terms acceptance is manual by the owner"),
    entryGate("cloudflare-verifying", "challenge",
      ["bypass Cloudflare verification", "rotate session/profile/account", "automate the verification"],
      "human completes verification normally in the visible isolated browser after the owner decision")])
})
export const CANDIDATE_EVIDENCE_KEYS = Object.freeze({
  g4f: Object.freeze(["composerSendNewChatStructure", "providerScopeReRead",
    "modelCatalogueDuplicatesResolved", "exactlyOneAssistantTurn",
    "multiTurnAlternation", "busyLifecycle", "errorBehaviourObserved",
    "dialogGateObserved"]),
  "t3-chat": Object.freeze(["composerSendNewChatStructure",
    "groupedPickerComplete", "pickerOptionSemantics", "modelSelectionProof",
    "completedReplyStructure", "multiTurnCounting", "busyLifecycle",
    "errorBehaviourObserved", "challengeOutcomeObserved"]),
  askai: Object.freeze(["authenticatedSurfaceObserved",
    "composerSendNewChatStructure", "pickerOptionSemantics",
    "modelSelectionProof", "completedReplyStructure", "multiTurnCounting",
    "busyLifecycle", "errorBehaviourObserved"]),
  infinall: Object.freeze(["authenticatedSurfaceObserved",
    "composerSendNewChatStructure", "pickerOptionSemantics",
    "modelSelectionProof", "completedReplyStructure", "multiTurnCounting",
    "busyLifecycle", "errorBehaviourObserved"])
})
export const CANDIDATE_MAPS = Object.freeze({
  g4f: Object.freeze({
    site: "g4f", status: "candidate-fixture-only", chatMapped: false,
    dispatch: "fail-closed", liveChatVerified: false,
    evidence: "cloud 2026-12-20: guest composer, Provider Auto, Model combobox 122 entries with duplicates and a favorites group, AI dialog blocking; 2026-12-19 turn structure under section.chat-body",
    // Candidate selectors are NOT production selectors. The turn-pair
    // shape is fixture-proven only; recording it in the production map
    // would enable dispatch before the evidence conditions below hold.
    selectors: Object.freeze({
      composer: "#userInput", send: "#sendButton",
      newChat: 'button[aria-label="Start a new conversation"]',
      busy: ".stop_generating:not(.stop_generating-hidden)",
      turnMode: "turn-pair", turn: "section.chat-body > div.message",
      turnAnswer: ".message:has(> .assistant) .content_inner",
      modelSelect: "#model", providerSelect: "#provider"
    }),
    locators: Object.freeze([
      locatorSpec("composer", "textbox", "Message", "guest chat surface", "usable-unique", "guest composer visible (cloud)"),
      locatorSpec("send", "button", "Send", "composer neighbourhood", "usable-unique", "reviewed #sendButton"),
      locatorSpec("newChat", "button", "Start a new conversation", "chat header", "usable-unique", "reviewed aria-label"),
      locatorSpec("modelSelect", "combobox", "Model", "model panel", "unique", "122 entries incl. duplicates/favorites (cloud snapshot, never hardcoded)"),
      locatorSpec("providerSelect", "combobox", "Provider", "provider panel", "unique", "Provider set to Auto (cloud); provider options are never models"),
      locatorSpec("turn", "group", "Conversation turns", "section.chat-body", "counted", "2026-12-19 sibling turn structure"),
      locatorSpec("turnAnswer", "group", "Assistant answer", "assistant turn only", "counted", "candidate content_inner discriminated by .assistant child"),
      locatorSpec("busy", "status", "Stop generating", "chat surface", "counted", "stop_generating visible only while generating")
    ]),
    gates: SITE_ENTRY_GATES.g4f,
    requiredEvidence: CANDIDATE_EVIDENCE_KEYS.g4f,
    driverRules: Object.freeze([
      "Provider Auto is a provider scope value, never a model; re-read the selected provider immediately before any future dispatch and never change it",
      "exact duplicate model rows dedupe only when value and full label match; conflicting duplicates fail ambiguous and no catalogue is advertised",
      "favorites-group rows are the same identity space as the full list, never a second catalogue",
      "two assistant messages from provider fallback refuse ambiguous; provider error text is never an answer and nothing is resent",
      "the AI dialog is a human gate: stop/report, never click consent/dialog choices"])
  }),
  "t3-chat": Object.freeze({
    site: "t3-chat", status: "candidate-partial", chatMapped: false,
    dispatch: "fail-closed", liveChatVerified: false,
    evidence: "cloud 2026-12-20: signed-in composer and grouped model picker (Favorites/OpenAI/Anthropic/Google/xAI/DeepSeek/Moonshot/Meta, Show more), current label GPT-6 Luna; one cloud send ended HcaptchaRenderTimeoutError + Failed toast, no reply",
    // Partial only: assistant/done and picker option semantics are
    // unproven, so those slots stay null. The observed trigger is a
    // locator candidate, never a lone production modelTrigger.
    selectors: Object.freeze({
      composer: "textarea#chat-input",
      send: 'button[type="submit"][aria-label="Send message"]',
      error: 'div[role="alert"]',
      assistant: null, done: null, modelOptions: null, modelIdAttribute: null
    }),
    locators: Object.freeze([
      locatorSpec("composer", "textbox", "Message input", "chat composer form", "usable-unique", "reviewed textarea#chat-input aria-label"),
      locatorSpec("send", "button", "Send message", "composer form", "usable-unique", "reviewed submit aria-label"),
      locatorSpec("newChat", "link", "New Chat", "chat navigation", "usable-unique", "exact text link; New Thread form is ambiguous and unused"),
      locatorSpec("modelTrigger", "button", "Select model", "composer toolbar", "usable-unique", "observed aria-label prefix incl. current model; option semantics unproven"),
      locatorSpec("modelOptions", "option", "Model options", "grouped picker only", "counted", "groups + Show more observed (cloud); element role/disabled/checked unproven"),
      locatorSpec("busy", "button", "Cancel message", "composer form", "counted", "Cancel/Response in progress shape; busy-only evidence"),
      locatorSpec("error", "alert", "Chat error", "thread surface", "counted", "role=alert hCaptcha stack-trace sighting")
    ]),
    gates: SITE_ENTRY_GATES["t3-chat"],
    requiredEvidence: CANDIDATE_EVIDENCE_KEYS["t3-chat"],
    driverRules: Object.freeze([
      "grouped picker must be proven complete (Show more expanded or proven absent) before any catalogue is advertised; a partial group list fails incomplete",
      "duplicate selectable identities across groups (incl. Favorites) fail ambiguous; favorites are not a separate catalogue",
      "invisible hCaptcha has no checkbox: stop/report as a challenge, never solve/bypass, never resend the dispatched turn",
      "a Failed toast plus hCaptcha alert with no reply is terminal site-refused/challenge, never a completed answer",
      "current-model label text alone is not selection proof; trigger label must change after a scoped selection"])
  }),
  askai: Object.freeze({
    site: "askai", status: "gate-only-no-candidate-map", chatMapped: false,
    dispatch: "fail-closed", liveChatVerified: false,
    evidence: "cloud 2026-12-20: Google signup offered, 67 model cards, no composer; landing hero form is not a composer and cards are not a catalogue",
    selectors: Object.freeze({}), locators: Object.freeze([]),
    gates: SITE_ENTRY_GATES.askai,
    requiredEvidence: CANDIDATE_EVIDENCE_KEYS.askai,
    driverRules: Object.freeze([
      "no signup, trial activation, terms/payment acceptance or Google-signup click without the explicit owner decision, and then only manually by the owner",
      "model cards and landing links are never a selectable catalogue; no selector is guessed from the landing page"])
  }),
  infinall: Object.freeze({
    site: "infinall", status: "gate-only-no-candidate-map", chatMapped: false,
    dispatch: "fail-closed", liveChatVerified: false,
    evidence: "cloud 2026-12-20: Continue with Google presented plus Terms/Cloudflare verifying, no composer/models; isolated-profile button still not-observed",
    selectors: Object.freeze({}), locators: Object.freeze([]),
    gates: SITE_ENTRY_GATES.infinall,
    requiredEvidence: CANDIDATE_EVIDENCE_KEYS.infinall,
    driverRules: Object.freeze([
      "no Terms acceptance or Cloudflare-verification bypass without the explicit owner decision, and then only manually by the owner",
      "cloud visibility never moves manualGoogleStatus and never pins a selector; signed-in surface must be captured in the isolated owner profile"])
  })
})
const CANDIDATE_SELECTOR_SLOTS = {
  g4f: ["composer", "send", "newChat", "busy", "error", "turnMode", "turn",
    "turnAnswer", "turnExclude", "modelSelect", "providerSelect"],
  "t3-chat": ["composer", "send", "newChat", "assistant", "busy", "done",
    "error", "modelTrigger", "modelOptions", "modelIdAttribute", "pickerSearchFact"],
  askai: ["composer", "send", "newChat", "assistant", "busy", "done", "error",
    "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute", "pickerSearchFact"],
  infinall: ["composer", "send", "newChat", "assistant", "busy", "done", "error",
    "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute", "pickerSearchFact"]
}
const CANDIDATE_REQUIRED_SELECTORS = {
  g4f: ["composer", "send", "newChat", "busy", "turn", "turnAnswer",
    "modelSelect", "providerSelect"],
  "t3-chat": ["composer", "send", "newChat", "assistant", "error",
    "modelTrigger", "modelOptions", "modelIdAttribute"],
  askai: ["composer", "send", "newChat", "assistant"],
  infinall: ["composer", "send", "newChat", "assistant"]
}
const CANDIDATE_REQUIRED_LOCATORS = {
  g4f: ["composer", "send", "newChat", "modelSelect", "providerSelect", "turn", "turnAnswer", "busy"],
  "t3-chat": ["composer", "send", "newChat", "modelTrigger", "modelOptions", "assistant", "busy", "error"],
  askai: ["composer", "send", "newChat", "assistant", "busy"],
  infinall: ["composer", "send", "newChat", "assistant", "busy"]
}
const UNIQUE_LOCATOR_SLOTS = new Set(["composer", "send", "newChat",
  "modelSelect", "providerSelect", "modelTrigger"])
const LOCATOR_ROLES = new Set(["textbox", "button", "link", "combobox",
  "listbox", "option", "menuitem", "menuitemradio", "alert", "dialog",
  "group", "status"])
const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)
const boundedText = (value, max = 128) => typeof value === "string"
  && value.trim().length > 0 && value.trim().length <= max
  && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)
// Strict offline gate for a proposed candidate bundle. Even a complete
// bundle only becomes readyForReviewedMapChange: chatMapped stays
// false, dispatch stays fail-closed and liveChatVerified stays false
// until a separate reviewed production map change plus live proof.
export function evaluateCandidateMapping(siteId, submission = {}) {
  const candidate = CANDIDATE_MAPS[siteId]
  if (!candidate) throw new Error(
    "CANDIDATE_SITE_NOT_SUPPORTED: candidate gates exist only for g4f, askai, t3-chat and infinall")
  const missing = [], rejected = []
  const verdict = () => {
    const ready = missing.length === 0 && rejected.length === 0
    return Object.freeze({
      site: siteId, readyForReviewedMapChange: ready, chatMapped: false,
      dispatch: "fail-closed", liveChatVerified: false,
      missing: Object.freeze(missing), rejected: Object.freeze(rejected),
      nextStep: ready
        ? "reviewed production map change pinning the evidenced selectors; dispatch stays fail-closed until that change and live proof land"
        : "collect the missing owner-machine evidence / owner gate decision; dispatch stays fail-closed"
    })
  }
  if (!isPlainObject(submission)) { missing.push("submission"); return verdict() }
  for (const key of Object.keys(submission))
    if (!["evidenceSource", "evidence", "selectors", "locators",
      "catalogue", "challenge", "gates", "gateDecision"].includes(key))
      rejected.push(`unknown submission field: ${safeFieldName(key)}`)
  if (submission.evidenceSource !== "owner-machine-isolated-browser")
    missing.push("evidenceSource:owner-machine-isolated-browser (cloud, fixture and anonymous evidence never qualify)")
  const evidence = isPlainObject(submission.evidence) ? submission.evidence : {}
  for (const key of Object.keys(evidence))
    if (!candidate.requiredEvidence.includes(key))
      rejected.push(`unknown evidence field: ${safeFieldName(key)}`)
  for (const key of candidate.requiredEvidence)
    if (evidence[key] !== true) missing.push(`evidence:${key}`)
  // Entry gates: every gate must be reported human-cleared or proven
  // absent. A present gate is an owner decision, never driver work.
  const gates = isPlainObject(submission.gates) ? submission.gates : {}
  const gateIds = candidate.gates.map((gate) => gate.id)
  for (const key of Object.keys(gates))
    if (!gateIds.includes(key)) rejected.push(`unknown gate field: ${safeFieldName(key)}`)
  for (const gate of candidate.gates) {
    if (!["human-cleared", "absent-proven"].includes(gates[gate.id]))
      missing.push(`gate:${gate.id}:${gates[gate.id] === "present"
        ? "owner-decision-required" : "state-unproven"}`)
  }
  if (siteId === "askai" || siteId === "infinall") {
    if (submission.gateDecision !== "owner-approved-manual-entry")
      missing.push("gateDecision:owner-approved-manual-entry (no signup/trial/terms/verification action before the explicit owner decision)")
  } else if (submission.gateDecision !== undefined
      && submission.gateDecision !== "owner-approved-manual-entry")
    rejected.push("gateDecision:driver gate clearance is never accepted")
  // Selectors: candidate slots only, required slots present, locator
  // quality judged offline. Production defaults never fill a candidate
  // gap, so completeness is judged on the bundle alone.
  const selectors = isPlainObject(submission.selectors) ? submission.selectors : {}
  const allowedSlots = CANDIDATE_SELECTOR_SLOTS[siteId]
  for (const key of Object.keys(selectors))
    if (!allowedSlots.includes(key)) rejected.push(`selector slot not in the ${siteId} candidate: ${safeFieldName(key)}`)
  const provided = Object.fromEntries(Object.entries(selectors)
    .filter(([key, value]) => allowedSlots.includes(key)
      && value !== null && value !== undefined))
  for (const key of CANDIDATE_REQUIRED_SELECTORS[siteId])
    if (!provided[key]) missing.push(`selector:${key}`)
  // One element cannot be two controls: the identical selector
  // string in two distinct slots (composer = send, turn =
  // turnAnswer, assistant = composer, trigger = options) is
  // ambiguity wearing a complete bundle, never ready for review.
  {
    const seenSelectors = new Map(), seenTargetIds = new Map()
    for (const [key, value] of Object.entries(provided)) {
      if (["modelIdAttribute", "turnMode", "pickerSearchFact"].includes(key)
        || typeof value !== "string") continue
      const normalized = value.trim().replace(/\s+/g, " ")
      if (seenSelectors.has(normalized))
        rejected.push(`selector-duplicate:${seenSelectors.get(normalized)}:${key} (one element cannot be two controls)`)
      else seenSelectors.set(normalized, key)
      // Alias spellings of one target element (#userInput vs
      // textarea#userInput) are the same duplicate control.
      for (const id of selectorTargetIds(value)) {
        if (seenTargetIds.has(id) && seenTargetIds.get(id) !== key)
          rejected.push(`selector-duplicate:${seenTargetIds.get(id)}:${key} (one element cannot be two controls)`)
        else seenTargetIds.set(id, key)
      }
    }
  }
  if (siteId === "g4f") {
    if (provided.turnMode !== "turn-pair")
      missing.push("selector:turnMode:turn-pair (assistant-only extraction cannot refuse the two-assistant provider fallback)")
    if (provided.modelSelect && provided.providerSelect
        && provided.modelSelect === provided.providerSelect)
      rejected.push("provider-as-model: the provider control can never be the model picker")
    // Alias spellings of the reviewed ids are the same controls:
    // select#provider / [id="provider"] as the model picker (or
    // select#model as the provider scope) is provider-as-model.
    if (selectorReferencesId(provided.modelSelect, "provider")
        || selectorReferencesId(provided.providerSelect, "model"))
      rejected.push("provider-as-model: model/provider controls are swapped")
  }
  if (siteId === "askai" || siteId === "infinall") {
    const triple = ["modelTrigger", "modelOptions", "modelIdAttribute"]
      .filter((key) => provided[key]).length
    if (!provided.modelSelect && triple !== 3)
      missing.push("selector:modelSelect or complete modelTrigger/modelOptions/modelIdAttribute picker")
    if (provided.modelSelect && triple) rejected.push("picker:configure one model selection mechanism")
    if (!provided.busy && !provided.done) missing.push("selector:busy or done")
  }
  if (siteId === "t3-chat" && !provided.busy && !provided.done)
    missing.push("selector:busy or done")
  const locatorVerdict = validateLocatorProposal(
    Object.fromEntries(Object.entries(provided)
      .filter(([key]) => !["modelIdAttribute", "turnMode", "pickerSearchFact"].includes(key))),
    { uniqueSlots: [...UNIQUE_LOCATOR_SLOTS] })
  for (const issue of locatorVerdict.issues)
    rejected.push(`locator:${issue.slot}:${issue.code}`)
  if (CANDIDATE_REQUIRED_SELECTORS[siteId].every((key) => provided[key])) {
    try {
      selectorMap(siteById(siteId), provided)
      requireChatMapping(provided)
    } catch (error) {
      rejected.push(String(error?.message || "INVALID_SELECTORS").split(";")[0])
    }
  }
  // Role/label/text locator specs: scoped, uniqueness-typed, and free
  // of duplicate identities. An unscoped or duplicated role+label in
  // one scope is ambiguity, never a control identity.
  const locators = Array.isArray(submission.locators) ? submission.locators : null
  if (!locators) missing.push("locators:role/label/text specs with scope and uniqueness")
  else {
    const seenSlots = new Set(), seenIdentities = new Map()
    for (const entry of locators) {
      if (!isPlainObject(entry)
          || Object.keys(entry).some((key) =>
            !["slot", "role", "label", "text", "scope", "uniqueness"].includes(key))) {
        rejected.push("locator-spec:unknown or malformed entry"); continue
      }
      const { slot, role, scope, uniqueness } = entry
      const name = boundedText(entry.label)
        ? entry.label.trim().replace(/\s+/g, " ")
        : boundedText(entry.text)
          ? entry.text.trim().replace(/\s+/g, " ") : null
      if (!allowedSlots.includes(slot) && slot !== "modelOptions") {
        rejected.push(`locator-spec:unknown slot ${safeFieldName(slot)}`); continue
      }
      if (seenSlots.has(slot)) rejected.push(`locator-spec:duplicate slot ${slot}`)
      seenSlots.add(slot)
      if (!LOCATOR_ROLES.has(role)) rejected.push(`locator-spec:${slot}:role-unproven`)
      if (!name) rejected.push(`locator-spec:${slot}:label-or-text-required`)
      if (!boundedText(scope) || /^(page|global|document|body)$/i.test(scope.trim()))
        rejected.push(`locator-spec:${slot}:scope-required (page-wide locators are ambiguous)`)
      const expected = UNIQUE_LOCATOR_SLOTS.has(slot)
        ? ["unique", "usable-unique"] : ["counted"]
      if (!expected.includes(uniqueness))
        rejected.push(`locator-spec:${slot}:uniqueness-must-be-${expected.join("-or-")}`)
      if (name && boundedText(scope)) {
        // Whitespace spelling is not identity: "Send  message" in
        // "composer  form" is the same control as "Send message"
        // in "composer form", never a second distinct locator.
        const normalize = (text) =>
          text.trim().replace(/\s+/g, " ").toLowerCase()
        const identity = `${normalize(scope)}|${role}|${normalize(name)}`
        if (seenIdentities.has(identity) && seenIdentities.get(identity) !== slot)
          rejected.push(`locator-spec:${slot}:duplicate role/label identity in scope`)
        seenIdentities.set(identity, slot)
      }
      if (slot === "providerSelect" && name && !/\bprovider\b/i.test(name))
        rejected.push("locator-spec:providerSelect:label must name the provider control, never a model")
      if (slot === "modelSelect" && name && /\bprovider\b/i.test(name))
        rejected.push("locator-spec:modelSelect:label names the provider control, not a model picker")
      if (slot === "modelTrigger" && name && !/^select model\b/i.test(name))
        rejected.push("locator-spec:modelTrigger:label must be the Select model trigger")
      // Role/label coherence per slot (H27-11): a bundle whose
      // composer locator is a button labelled "Delete account" or
      // whose send locator is a textbox previously read ready, so
      // the reviewed-map change it justified could pin a destructive
      // or non-dispatch control as the chat surface.
      const ROLE_COHERENCE = {
        composer: ["textbox"], send: ["button"],
        newChat: ["button", "link"], assistant: ["group", "status"],
        busy: ["button", "status"], error: ["alert", "status", "group"],
        modelSelect: ["combobox", "listbox"],
        providerSelect: ["combobox", "listbox"],
        modelTrigger: ["button", "combobox"],
        modelOptions: ["option", "menuitem", "menuitemradio", "group"],
        turn: ["group"], turnAnswer: ["group"]
      }
      if (ROLE_COHERENCE[slot] && !ROLE_COHERENCE[slot].includes(role))
        rejected.push(`locator-spec:${slot}:role-must-be-${ROLE_COHERENCE[slot].join("-or-")}`)
      const LABEL_COHERENCE = {
        composer: /\b(message|prompt|ask|chat|input|type)\b/i,
        send: /\b(send|ask|submit)\b/i,
        newChat: /\bnew (chat|conversation|thread)\b|start a new/i,
        assistant: /\b(assistant|answer|response|reply)\b/i,
        busy: /\b(stop|cancel|generating|in progress)\b/i,
        error: /\b(error|alert|failed|failure)\b/i,
        modelOptions: /\bmodel\b/i,
        turnAnswer: /\b(assistant|answer|response|reply)\b/i
      }
      if (name && LABEL_COHERENCE[slot]
          && !LABEL_COHERENCE[slot].test(name))
        rejected.push(`locator-spec:${slot}:label-does-not-name-the-${slot}-control`)
    }
    for (const slot of CANDIDATE_REQUIRED_LOCATORS[siteId])
      if (!seenSlots.has(slot)) missing.push(`locator-spec:${slot}`)
    // Picker locator evidence must match the selector mechanism
    // (H27-11): AskAI/Infinall bundles previously needed no picker
    // locator at all, so a complete bundle could justify a reviewed
    // map whose model picker had never been located by role/label.
    if (provided.modelSelect && !seenSlots.has("modelSelect"))
      missing.push("locator-spec:modelSelect")
    if (provided.modelTrigger && !seenSlots.has("modelTrigger"))
      missing.push("locator-spec:modelTrigger")
    if (provided.modelOptions && !seenSlots.has("modelOptions"))
      missing.push("locator-spec:modelOptions")
  }
  // Catalogue shape: duplicates/groups are identity facts, not counts
  // to hardcode. Conflicting duplicates or an incomplete grouped
  // picker can never advertise a catalogue.
  const catalogue = isPlainObject(submission.catalogue) ? submission.catalogue : null
  if (!catalogue) missing.push("catalogue:entries/selectable/duplicate/group facts")
  else {
    for (const key of Object.keys(catalogue))
      if (!["entries", "selectable", "duplicateExact", "duplicateConflicting",
        "duplicateHandling", "groups", "showMoreState",
        "disabledSemanticsProven", "checkedSemanticsProven"].includes(key))
        rejected.push(`unknown catalogue field: ${safeFieldName(key)}`)
    const count = (key) => Number.isInteger(catalogue[key])
      && catalogue[key] >= 0 && catalogue[key] <= 10000
    for (const key of ["entries", "selectable", "duplicateExact", "duplicateConflicting"])
      if (!count(key)) rejected.push(`catalogue:${key}-must-be-a-bounded-count`)
    if (count("selectable") && catalogue.selectable === 0)
      missing.push("catalogue:selectable-models (zero enabled values fail closed; provider choices are not models)")
    if (count("entries") && count("selectable") && catalogue.selectable > catalogue.entries)
      rejected.push("catalogue:selectable-exceeds-entries")
    // Exact duplicates are rows inside entries, and selectable rows
    // are what remains after dedupe: either count beyond the entry
    // total is an internally inconsistent catalogue claim, never a
    // ready bundle (a miscounted duplicate scope hides identity).
    if (count("entries") && count("duplicateExact")
        && catalogue.duplicateExact > catalogue.entries)
      rejected.push("catalogue:duplicate-exact-exceeds-entries")
    else if (count("entries") && count("selectable")
        && count("duplicateExact")
        && catalogue.selectable + catalogue.duplicateExact > catalogue.entries)
      rejected.push("catalogue:selectable-plus-duplicate-exact-exceeds-entries")
    if (catalogue.duplicateHandling !== "dedupe-exact-fail-conflicting")
      missing.push("catalogue:duplicateHandling:dedupe-exact-fail-conflicting")
    if (count("duplicateConflicting") && catalogue.duplicateConflicting > 0)
      rejected.push("catalogue:duplicate-conflicting-identities fail ambiguous; no catalogue is advertised")
    if (catalogue.disabledSemanticsProven !== true)
      missing.push("catalogue:disabledSemanticsProven")
    if (catalogue.checkedSemanticsProven !== true)
      missing.push("catalogue:checkedSemanticsProven")
    if (siteId === "t3-chat") {
      const groups = catalogue.groups
      if (!Array.isArray(groups) || !groups.length || groups.length > 32
          || groups.some((group) => !boundedText(group, 64))
          || new Set(groups.map((group) => group.trim().toLowerCase())).size !== groups.length)
        missing.push("catalogue:groups (grouped picker groups must be captured exactly once each)")
      if (!["expanded", "absent-proven"].includes(catalogue.showMoreState))
        missing.push("catalogue:showMoreState:expanded-or-absent-proven (partial grouped picker fails incomplete)")
    }
  }
  // Challenge/dialog outcome: human-cleared or proven absent only,
  // for every candidate site. AskAI/Infinall bundles previously
  // skipped this block entirely, so a supplied challenge outcome
  // (present, driver-solved, dispatched turn resent) was ignored
  // and a bundle with no challenge evidence at all read ready.
  // Their kinds are their entry-gate ids, so gate/challenge
  // coherence below judges the same gate in both places.
  // Present/timeout is a stop; driver solving/bypassing or resending
  // a dispatched turn is rejected outright.
  {
    const challenge = isPlainObject(submission.challenge) ? submission.challenge : null
    const kind = { g4f: "ai-dialog", "t3-chat": "invisible-hcaptcha",
      askai: "signup-trial", infinall: "cloudflare-verifying" }[siteId]
    if (!challenge) missing.push(`challenge:${kind}-outcome-unproven`)
    else {
      for (const key of Object.keys(challenge))
        if (!["kind", "state", "driverAction", "dispatchedTurnResent"].includes(key))
          rejected.push(`unknown challenge field: ${safeFieldName(key)}`)
      if (challenge.kind !== kind) rejected.push(`challenge:kind-must-be-${kind}`)
      if (!["human-cleared", "absent-proven"].includes(challenge.state))
        missing.push(`challenge:${kind}:${challenge.state === "timeout"
          ? "timeout-is-terminal-never-resent" : "present-stop-report"}`)
      // Gate/challenge coherence: the entry-gate state and the
      // challenge outcome describe the same gate in one bundle.
      // "human-cleared" in one and "absent-proven" in the other
      // cannot both be ground truth, so the bundle is not ready.
      else if (["human-cleared", "absent-proven"].includes(gates[kind])
          && gates[kind] !== challenge.state)
        rejected.push(`gate-challenge-mismatch:${kind} gate is ${gates[kind]} but challenge outcome is ${challenge.state}`)
      if (!["none", "human-wait"].includes(challenge.driverAction))
        rejected.push("challenge:driver must never solve, bypass or click through a challenge/dialog")
      if (challenge.dispatchedTurnResent !== false)
        rejected.push("challenge:dispatchedTurnResent must be false; a dispatched turn is never resent")
    }
  }
  return verdict()
}
// Pure pre-dispatch driver gate for a candidate observation. It can
// never authorize dispatch (the candidate is not a production map);
// it names exactly why the driver must stop/report instead.
// "await-reviewed-production-map" is earned only by a fully proven
// observation: every required field present, exactly typed and
// clear. An empty/partial/malformed observation is unproven, never
// silently ok (a fractional duplicate count, a padded provider
// value or a "yes" picker flag previously read as no problem).
export function evaluateCandidateDriverState(siteId, observation = {}) {
  if (!CANDIDATE_MAPS[siteId]) throw new Error(
    "CANDIDATE_SITE_NOT_SUPPORTED: candidate gates exist only for g4f, askai, t3-chat and infinall")
  const reasons = []
  if (!isPlainObject(observation)) reasons.push("observation-unproven")
  else {
    const allowed = ["dialogPresent", "challengeState", "gatePresent",
      "composerCount", "sendCount", "newChatCount", "catalogueSelectable",
      "duplicateConflicting", "providerValue", "modelSource",
      "pickerGroupsComplete", "dispatchedTurnState", "rateLimitState"]
    for (const key of Object.keys(observation))
      if (!allowed.includes(key)) reasons.push(`unknown-observation-field:${safeFieldName(key)}`)
    // Dialog (G4F AI/language/consent gate): proven absent only by
    // an exact false on G4F; present anywhere is a human stop.
    if (observation.dialogPresent === true)
      reasons.push("dialog-present:human-gate-stop-report")
    else if (siteId === "g4f" && observation.dialogPresent !== false)
      reasons.push("dialog-state-unproven:human-gate-stop-report")
    else if (observation.dialogPresent !== undefined
        && typeof observation.dialogPresent !== "boolean")
      reasons.push("dialog-state-unproven:human-gate-stop-report")
    // Entry gates (AskAI trial / Infinall Terms+Cloudflare): proven
    // absent only by an exact false there; present is owner-decision.
    if (observation.gatePresent === true)
      reasons.push("entry-gate-present:owner-decision-required")
    else if ((siteId === "askai" || siteId === "infinall")
        && observation.gatePresent !== false)
      reasons.push("entry-gate-state-unproven:owner-decision-required")
    else if (observation.gatePresent !== undefined
        && typeof observation.gatePresent !== "boolean")
      reasons.push("entry-gate-state-unproven:owner-decision-required")
    // Challenge (T3 invisible hCaptcha, Infinall Cloudflare
    // verifying, AskAI's unobserved signed-in challenge surface):
    // only human-cleared or absent-proven clears it;
    // present/timeout/unknown and every malformed/absent state on
    // those sites stop, never solved or resent. An omitted
    // challengeState on AskAI/Infinall is unproven, not clear.
    // (G4F's dialog is judged by dialogPresent above.)
    if (["present", "timeout", "unknown"].includes(observation.challengeState))
      reasons.push(`challenge-${observation.challengeState}:stop-report-never-resend`)
    else if (siteId !== "g4f"
        && !["human-cleared", "absent-proven"].includes(observation.challengeState))
      reasons.push("challenge-state-unproven:stop-report-never-resend")
    else if (observation.challengeState !== undefined
        && !["human-cleared", "absent-proven"].includes(observation.challengeState))
      reasons.push("challenge-state-unproven:stop-report-never-resend")
    // Rate limit (T3 HTTP 429): its own named wait stop. Never
    // retry, rotate session/profile/account or re-paste cookies.
    if (observation.rateLimitState === "present")
      reasons.push("rate-limited:wait-never-retry-or-rotate")
    else if (siteId === "t3-chat"
        && observation.rateLimitState !== "absent-proven")
      reasons.push("rate-limit-state-unproven:wait-never-retry-or-rotate")
    else if (observation.rateLimitState !== undefined
        && observation.rateLimitState !== "absent-proven")
      reasons.push("rate-limit-state-unproven:wait-never-retry-or-rotate")
    for (const [key, label] of [["composerCount", "composer"],
      ["sendCount", "send"], ["newChatCount", "new-chat"]]) {
      const count = observation[key]
      if (!Number.isInteger(count) || count < 0)
        reasons.push(`${label}-count-unproven:fail-closed`)
      else if (count !== 1)
        reasons.push(`${label}-count-${count === 0 ? "missing" : "ambiguous"}:fail-closed`)
    }
    if (!(Number.isInteger(observation.catalogueSelectable)
        && observation.catalogueSelectable > 0))
      reasons.push("catalogue-empty-or-unproven:provider-choices-are-not-models")
    if (!Number.isInteger(observation.duplicateConflicting)
        || observation.duplicateConflicting < 0)
      reasons.push("duplicate-conflicting-unproven:fail-ambiguous")
    else if (observation.duplicateConflicting > 0)
      reasons.push("duplicate-conflicting-identities:fail-ambiguous")
    // Provider scope exists only on G4F, as one exact re-read value:
    // padded/empty/malformed text is not the selected provider.
    if (siteId === "g4f") {
      const provider = observation.providerValue
      if (!boundedText(provider, 64) || provider !== provider.trim())
        reasons.push("provider-scope-unproven:re-read-selected-provider")
    } else if (observation.providerValue !== undefined)
      reasons.push("provider-scope-unexpected:provider-dimension-is-g4f-only")
    if (observation.modelSource === "provider")
      reasons.push("provider-as-model:provider-options-are-never-models")
    else if (observation.modelSource !== "model")
      reasons.push("model-source-unproven:provider-options-are-never-models")
    // Grouped picker completeness (T3 groups + Show more; G4F
    // favorites group): exact true only, false is incomplete.
    if (observation.pickerGroupsComplete === false)
      reasons.push(siteId === "t3-chat"
        ? "grouped-picker-incomplete:show-more-unexpanded"
        : "catalogue-groups-incomplete:fail-incomplete")
    else if (siteId === "t3-chat"
        && observation.pickerGroupsComplete !== true)
      reasons.push("grouped-picker-unproven:show-more-unexpanded")
    else if (observation.pickerGroupsComplete !== undefined
        && typeof observation.pickerGroupsComplete !== "boolean")
      reasons.push("grouped-picker-unproven:show-more-unexpanded")
    if (["uncertain", "challenge-refused", "site-refused"]
        .includes(observation.dispatchedTurnState))
      reasons.push("dispatched-turn-terminal:never-resent-or-retried")
    else if (observation.dispatchedTurnState !== undefined
        && !["none", "not-dispatched", "completed"]
          .includes(observation.dispatchedTurnState))
      reasons.push("dispatched-turn-state-unproven:never-resent-or-retried")
  }
  return Object.freeze({
    site: siteId, canDispatch: false, dispatch: "fail-closed",
    liveChatVerified: false, resendAllowed: false,
    action: reasons.length ? "stop-report" : "await-reviewed-production-map",
    reasons: Object.freeze(reasons)
  })
}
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
      "owner-machine load that reaches the app (2026-12-19 probe got HTTP 429 Vercel Security Checkpoint, no app DOM; never bypass, wait out a 429 without rotating session/profile/account, and let any hCaptcha run normally in the visible browser)",
      "invisible hCaptcha outcome on the owner machine: the token flow has no checkbox to solve (HcaptchaRenderTimeoutError alert, 2026-12-10), so record whether a normal visible-browser turn completes or the alert recurs; never solve, bypass or resend around it",
      "model picker option capture: option element role/tag and disabled/checked counts behind the observed Select model trigger",
      "one completed reply capturing assistant element and done/completion structure (no reply has ever rendered in a probe)",
      "multi-turn counting proof and a second sighting of the div[role=\"alert\"] error surface",
      "reviewed map change completing the picker triple and assistant only after the above"
    ]),
    driverEdges: checklist([
      "invisible hCaptcha: the chat request waits for an hCaptcha token with no visible checkbox (HcaptchaRenderTimeoutError alert observed 2026-12-10); guidance must say there is nothing to solve, never instruct solving a CAPTCHA, and never resend/bypass around the token flow",
      "Google status is not-observed scoped to the guest landing and after-send page; the sign-in surface is unobserved, so a Google route may only be used if visibly rendered in the isolated browser",
      "HTTP 429 is a wait stop: no session/profile/account rotation, no cookie re-paste, explicit reconnect only after normal access returns",
      "signed-in cloud send ended HcaptchaRenderTimeoutError + Failed toast with no reply after a Response in progress/Cancel/disabled busy state (2026-12-20): terminal challenge/site-refused shape, follow-up not sent, dispatched turn never resent; resume is human-in-visible-browser plus an explicit new deliberate send only"
    ])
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
      "guest quota banner above the composer ('Guest quota exceeded. Please sign in to continue.' plus Continue with Google, live 2026-12-20 after a read/write tool loop) is a terminal login gate, not a slow generation — pre-submit login-required with nothing dispatched, post-submit site-refused, never uncertain-by-timeout and never resent",
      "quota gate detection must not depend on the Continue-with-Google control's aria-label agreeing with its visible text, nor on the first visible textarea being the composer (decoy search/feedback textareas): either label form counts, geometry is proven against any visible composer, and a larger decoy near the composer never receives the prompt",
      "signed-in quota wording is UNOBSERVED: a short quota/usage-limit-reached banner directly above the composer with an Upgrade/Sign-in action is classified structurally as a limit gate (resumable pre-submit, site-refused post-submit, never resent) so it cannot burn the bound into an uncertain turn; this is not a live signed-in claim",
      "slow/failing page.evaluate in the post-submit poll is unknown, never a CAPTCHA: it invents no human window, every poll read is capped by the remaining observation/cancel bound, and a landed answer still completes"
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
    auth: authFacts("arena", "signed-in-candidate-structural"),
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
        "candidate structural driver for Chat+Text/Code from signed-in evidence (2026-12-20/21); chatMapped stays false and live plugin proof is pending owner sign-in in the isolated browser", true),
      mode("Agent", "mode", "orchestrator-chosen", false,
        "no enabled individual model picker exposed; orchestrator not revealed, never mapped to a listed model"),
      mode("Text", "modality", "selectable", false,
        "candidate structural section under Chat mode; dispatch only when every role/accessible-name locator validates uniquely on the current signed-in page, otherwise zero dispatch", true),
      mode("Code", "modality", "selectable", false,
        "candidate structural section under Chat mode; dispatch only when every role/accessible-name locator validates uniquely on the current signed-in page, otherwise zero dispatch", true),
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
      search: "candidate combobox Search models (signed-in evidence 2026-12-21); searching exact Max Router returns No models found, so select from the unfiltered list or search Max and match the exact option; prefilled/ambiguous search fails closed",
      mechanism: "candidate structural picker: Model button (dialog) -> Mention a model dialog -> Search models combobox + Text/Code/Image/Search filters + Suggestions listbox of role=option rows (signed-in evidence 2026-12-20/21); no CSS selectors are pinned and pickerReady stays false for the selector map; live plugin proof pending owner sign-in",
      checkedState: "role=option selected state observed signed-in; exactly one selected row required, duplicates fail closed",
      disabledSemantics: "disabled/locked/upgrade rows are never selectable; ambiguity fails closed with zero dispatch",
      routerLabels: Object.freeze([Object.freeze({
        label: "Max Router", kind: "router", orchestratorChosen: true,
        scope: "Arena Text Models label, exact spaced spelling selected in signed-in cloud session 2026-12-20 (anonymous snapshots spelled it MaxRouter); a router label scoped to that picker, not a mode and not this plugin",
        selectable: "selected observed signed-in in cloud browser 2026-12-20; candidate driver may list/select it only when it validates uniquely on the current signed-in page, presented as orchestrator-chosen; live plugin proof pending"
      }), Object.freeze({
        label: "*-max", pattern: "-max suffix", kind: "router", orchestratorChosen: true,
        scope: "any Arena Model menu label ending in a -max suffix is an orchestrator-chosen router-tier label scoped to that picker, not a named backend model, mode or modality",
        selectable: "unknown for a signed-in account; listed as a visible label only, never advertised as selectable until selection is proven signed-in"
      })])
    }),
    enablingEvidence: checklist([
      "owner sign-in in the isolated MaxRouter browser on the owner machine (human clears any Cloudflare/Terms gate normally; signed-in cloud-browser evidence does not transfer)",
      "live plugin proof per exact identity: L0 Listed and L1 Selectable dispatch-free, then explicit opt-in L2 Answers / L3 Continues / L4 Tool marker with fresh nonce evidence and no retry or resend; L5 only via a host coding-loop probe",
      "Chat+Text and Chat+Code each proven separately; no claim transfers across section, model, router label or account state, and liveChatVerified stays false until that proof is recorded in a reviewed change",
      "Side-by-Side signed-in capture: one-vs-two pickers, per-slot assistant attribution and the vote requirement before any Side-by-Side claim; unknown vote requirement fails closed and the driver never votes automatically",
      "Agent/Auto stay orchestrator-chosen and are never listed as a chosen model; Max Router/-max stay router labels, never named backend models"
    ]),
    driverEdges: checklist([
      "first send may present a Terms dialog (signed-in evidence, 2026-12-20): a human terms choice, never auto-accepted by the driver; the draft is retained and nothing is resent around it",
      "candidate busy/completion shape: Generating... text plus a visible enabled Stop; completion is exactly one assistant increment with Like/Dislike/Copy actions and an Ask followup composer; surplus/vanished counts fail closed as ambiguous",
      "searching the exact label Max Router returns No models found (site bug): select from the unfiltered list or search Max and match the exact option; vendor prefixes are inconsistent so model IDs suffix-match uniquely or fail",
      "side-by-side entry via @ adds up to 2 models and opens the same Mention a model dialog; @ composer state blocks candidate dispatch, per-slot attribution and vote requirement remain unmapped, and comparison answers fail closed",
      "New Chat is a capital-C button in the wide sidebar and a lowercase-c New chat link in narrow/conversation layouts; role+case+visibility must match exactly one visible control",
      "Text modality path observed as /text signed-in; legacy anonymous /text/direct is retained only as an inspector alias, never assumed equivalent for dispatch"
    ])
  }),
  deepseek: Object.freeze({
    states: TURN_STATES,
    stateEvidence: stateEvidence(["empty", "typing", "generating", "done", "login", "challenge"]),
    auth: authFacts("deepseek", "login-gated-mapped"),
    modes: Object.freeze([
      mode("Chat (Search on)", "mode", "selectable", true,
        "default signed-in toggle state (Search on/blue, DeepThink off); toggle combination, never a backend model name", true),
      mode("Chat (DeepThink + Search)", "mode", "selectable", true,
        "both composer toggles on; toggle combination, never a backend model name", true),
      mode("Chat (DeepThink)", "mode", "selectable", true,
        "DeepThink on, Search off; toggle combination, never a backend model name", true),
      mode("Chat (Search off)", "mode", "selectable", true,
        "both composer toggles off; toggle combination, never a backend model name", true)
    ]),
    controls: controls(
      ["composer", "send", "newChat", "assistant", "busy", "done", "modelTrigger", "modelOptions"],
      "menu", { modelTrigger: "toggle", modelOptions: "toggle-combination" }),
    picker: pickerFacts({
      mechanism: "DeepThink/Search styling-only toggles; no model selector",
      checkedState: "no ARIA pressed/selected; blue computed styling is on, neutral is off, anything else fails closed",
      disabledSemantics: "login wall lists zero modes; duplicated toggle/unnamed-button shape fails closed",
      search: "not a picker; Search is a composer toggle and also a sidebar tooltip label",
      scroll: "not applicable; four toggle combinations",
      virtualized: "not applicable"
    }),
    enablingEvidence: checklist([
      "owner manual sign-in in the plugin isolated profile, then live mode listing in the host gateway",
      "one bounded plugin-profile reply and same-conversation follow-up for the selected toggle mode",
      "agent read/search/edit/shell/final loop in the host with exact-mode tool opt-in or recorded L4 proof",
      "quota/capacity banner shape if the unpublished daily quota is ever reached"
    ]),
    driverEdges: checklist([
      "root redirects to /sign_in: the login wall (password field plus Log in / Log in with Google / Login with Apple, no chat composer) is a resumable manual sign-in stop with zero dispatch and zero listed modes",
      "toggle state is styling-only: blue computed color is on, neutral is off, red/green/mixed/missing styling is ambiguous and fails closed with zero dispatch; toggles switch only between messages with before/after verification",
      "send/attachment are unnamed icon buttons: exactly two right-side composer buttons are required and the rightmost is send; any other count fails closed",
      "done requires exactly one new assistant turn with Read aloud + Usage cost action row, stable text, idle busy and empty composer; partial text without the action row never completes",
      "message text is duplicated in the accessibility tree: extraction scopes the assistant turn/action row and dedupes, never text-wait alone",
      "Terms bar robot/automatic capture-copying and account sharing and data is stored/processed in China with training use unless opted out: explicit per-user opt-in at owner account risk, one own account only, no pooling/rotation, immediate stop on challenge or enforcement signals",
      "reported daily quota, prompt-length cap and capacity-busy refusals are terminal site stops: surface exactly, never retry-loop, rotate accounts, or create bulk accounts"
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
  // Full readiness list, picker included: a chat-shaped map with
  // no reviewed picker is missing "model picker" and never
  // chatReady, however complete its chat controls are.
  let missing = [...missingChatControls(selectors)]
  const driverReady = site.driver === "deepseek-structural"
    && Object.keys(selectors).length === 0
  if (driverReady) missing = []
  // A custom CSS map never enables DeepSeek: siteChatMapped counts
  // only the untouched empty map, generic CSS dispatch never
  // fires, and runtime discovery refuses. Reporting chatReady
  // from a complete custom map contradicted that ground truth.
  const structuralOnly = site.driver === "deepseek-structural"
  if (structuralOnly && !driverReady && !missing.length)
    missing = ["deepseek-structural-driver"]
  const pickerReady = driverReady || (!structuralOnly
    && pickerMapped(selectors))
  const guestChat = surface?.auth.guestChat ?? "unknown"
  return {
    site: site.id,
    turnMode: turnModeOf(selectors),
    chatReady: driverReady
      || (!structuralOnly && missing.length === 0 && pickerReady),
    missing,
    pickerReady,
    driver: driverReady ? site.driver : null,
    pickerSearchFact: selectors.pickerSearchFact ?? null,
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
    manualGoogleEvidence: manualGoogleEvidence(site.id),
    cloudEvidence: CLOUD_MAPPING_EVIDENCE[site.id] ?? null,
    candidate: CANDIDATE_MAPS[site.id] ?? null,
    entryGates: SITE_ENTRY_GATES[site.id] ?? Object.freeze([]),
    enablingEvidence: surface?.enablingEvidence ?? [],
    driverEdges: surface?.driverEdges ?? [],
    candidateDriver: site.id === "arena" ? ARENA_CANDIDATE_DRIVER : null,
    liveChatVerified: false
  }
}
