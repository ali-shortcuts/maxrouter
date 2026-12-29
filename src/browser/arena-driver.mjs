// Arena candidate selector map + production structural driver.
//
// Evidence basis (structural labels/states only, NO DOM selectors):
// signed-in cloud session 2026-12-20 plus fresh signed-in structural
// evidence 2026-12-21, both recorded in sites.mjs
// ARENA_SIGNED_IN_EVIDENCE / ARENA_CANDIDATE_DRIVER. The candidate map
// below is therefore a set of role / accessible-name / text-anchored
// structural locators, never guessed CSS classes or element IDs, and
// never an internal API, cookie or token path: every read and click
// goes through the visible page UI exactly like a human.
//
// Honesty bound (load-bearing): this is a CANDIDATE map. It has not
// been live-proven through the plugin on the owner machine, so
// liveChatVerified stays false and the status stays
// "candidate-structural" with live plugin proof pending owner
// sign-in. The driver is enabled for a dispatch only when EVERY
// required locator validates uniquely (exactly one visible, usable
// match in its scope) on the current page at dispatch time; any
// ambiguity, drift, Terms dialog, challenge, quota gate or missing
// control fails closed with zero dispatch. An uncertain dispatched
// turn is recorded as uncertain and never resent.
import { createHash } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { createHostTurnDeadline } from "./turn-deadline.mjs"
import { classifyArenaPickerLabel, isSitePage, siteById } from "./sites.mjs"
import { createModelIdentity, isPlaceholderModelLabel }
  from "./model-identity.mjs"
import { hasVisibleChallenge } from "./ui.mjs"

const freeze = (value) => Object.freeze(value)
const digest = (text) => createHash("sha256").update(text).digest("hex")
const delay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return }
  const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => {
    signal?.removeEventListener?.("abort", onAbort); resolve()
  }, ms)
  signal?.addEventListener?.("abort", onAbort, { once: true })
})
// Bounded observation windows (mirrors DeepSeek/generic): a NaN or
// infinite caller value must never mint an unbounded completion
// loop (every deadline comparison against NaN is false forever);
// invalid values fall back to the documented defaults, every
// window is capped.
export function arenaObservationBounds({
  timeoutMs = 120_000, captchaWaitMs = 300_000 } = {}) {
  return freeze({
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(Math.floor(timeoutMs), 600_000) : 120_000,
    captchaWaitMs: Number.isFinite(captchaWaitMs)
      ? Math.min(Math.max(0, Math.floor(captchaWaitMs)), 900_000)
      : 300_000
  })
}
// Per-turn async context: the host deadline + dispatch state ride
// with this turn's async execution only, so every nested evaluate
// (selection, validation, observation) is capped by the remaining
// budget without shared instance state racing parallel turns.
const turnContext = new AsyncLocalStorage()
const DOM_EVALUATE_CAP_MS = 5_000
// H68-2 mutation-gate ids: unique per gated evaluate in this
// process, opaque, never derived from page or prompt content.
let arenaGateSequence = 0

export const ARENA_CANDIDATE_STATUS = freeze({
  status: "candidate-structural",
  evidenceSource: "candidate-structural",
  liveChatVerified: false,
  livePluginProof: "pending-owner-sign-in",
  chatMapped: false,
  dispatch: "enabled-only-when-every-locator-validates-uniquely-on-current-page",
  sections: freeze(["text", "code"]),
  explicitOnlySections: freeze(["search", "image", "video", "auto"]),
  note: "role/accessible-name/text-anchored candidate locators from signed-in structural evidence (2026-12-20/21); no guessed CSS/IDs, no internal API/cookie/token; ambiguity/drift/Terms/challenge fail closed with zero dispatch"
})

// The candidate map. Every slot is a structural locator descriptor:
// a role plus an exact accessible name (or an exact name prefix where
// the evidence shows title+description), scoped to a named container.
// There is deliberately no CSS selector, class or id anywhere here;
// a test asserts that. `phase` marks controls that only exist in one
// turn phase (Send message appears only with a non-empty draft).
const slot = (name, locator) => freeze({ name, ...locator })
export const ARENA_CANDIDATE_MAP = freeze({
  version: 1,
  status: ARENA_CANDIDATE_STATUS.status,
  liveChatVerified: false,
  locators: freeze([
    slot("modeTrigger", { kind: "role", role: "combobox",
      names: freeze(["Mode", "Chat", "Agent"]), scope: "page",
      note: "accessible name Mode with value Chat/Agent; hydration may name the combobox Chat/Agent; a bare Chat button elsewhere is ambiguous and never used" }),
    slot("modeOptions", { kind: "role", role: "option",
      namePrefixes: freeze(["Chat", "Agent"]), scope: "mode-listbox",
      note: "listbox options carry title+description; exact title prefix, unique" }),
    slot("modalityTrigger", { kind: "role", role: "button",
      namePrefix: "Modality: ", haspopup: "dialog", scope: "page",
      note: "current modality is read from the trigger name suffix; option selected state is not exposed" }),
    slot("modalityOptions", { kind: "role", role: "button",
      namePrefixes: freeze(["Video", "Image", "Web Search", "Code", "Text", "Auto"]),
      scope: "modality-dialog",
      note: "plain buttons with full title+description; exact title prefix, unique" }),
    slot("modelTrigger", { kind: "role", role: "button", name: "Model",
      haspopup: "dialog", scope: "page",
      note: "accessible name stays Model even in an existing conversation; the routed model is read from message attribution, never from this trigger" }),
    slot("pickerDialog", { kind: "role", role: "dialog",
      name: "Mention a model", scope: "page",
      note: "@ mention opens the same dialog; Battle Mode is separate and is not Side-by-Side" }),
    slot("pickerSearch", { kind: "role", role: "combobox",
      name: "Search models", scope: "picker-dialog",
      note: "searching the exact label Max Router returns No models found (site bug); select from the unfiltered list or search Max and match the exact option" }),
    slot("pickerFilters", { kind: "role", role: "button",
      names: freeze(["Text", "Code", "Image", "Search"]),
      scope: "picker-dialog",
      note: "pressed filter scopes the catalogue; other filters may be disabled with a conversation-keeps-model-type suffix" }),
    slot("pickerOptions", { kind: "role", role: "option",
      scope: "picker-listbox",
      note: "listbox Suggestions under a Top Text Models heading; role=option with selected state; vendor prefixes are inconsistent so model IDs suffix-match" }),
    slot("composer", { kind: "role", role: "textbox",
      namePrefixes: freeze(["Ask anything", "Ask followup"]),
      scope: "page",
      note: "new-chat placeholder Ask anything with ellipsis rotates; follow-up is Ask followup one word; unique editable textbox outside the picker" }),
    slot("send", { kind: "role", role: "button", name: "Send message",
      scope: "page", phase: "draft-non-empty",
      note: "only present while the draft is non-empty; never required in an empty composer" }),
    slot("busyText", { kind: "text", text: "Generating...",
      scope: "page", phase: "generating" }),
    slot("stop", { kind: "role", role: "button", name: "Stop",
      scope: "page", phase: "generating" }),
    slot("newChat", { kind: "role",
      alternatives: freeze([
        freeze({ role: "button", name: "New Chat" }),
        freeze({ role: "link", name: "New chat" })]),
      scope: "page",
      note: "capital-C button in the wide sidebar, lowercase-c link in narrow/conversation layouts; role+case+visibility, exactly one visible" }),
    slot("answerActions", { kind: "role", role: "button",
      names: freeze(["Like", "Dislike", "Copy"]), scope: "assistant-message",
      note: "per-assistant Like/Dislike/Copy (Retry latest only); Copy also exists per user message, so assistant scope is the container holding exactly one Like+Dislike+Copy trio; DOM order is newest-first, opposite the visual order" }),
    slot("termsDialog", { kind: "role", role: "dialog",
      textIncludes: "Terms", scope: "page", phase: "first-send",
      note: "human choice only; the driver never accepts, clicks through or resends around it" }),
    slot("error", { kind: "role", role: "alert", scope: "page" })
  ])
})
export const ARENA_CANDIDATE_SECTIONS = freeze({
  text: freeze({ mapped: true, evidenceSource: "candidate-structural" }),
  code: freeze({ mapped: true, evidenceSource: "candidate-structural" })
})

export function arenaCandidateError(code, detail, extra = {}) {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true },
    ...(extra.notDispatched !== undefined
      ? { notDispatched: { value: extra.notDispatched, configurable: true } }
      : {}),
    ...(extra.challengeWaiting
      ? { challengeWaiting: { value: true, configurable: true } } : {}),
    ...(extra.quotaGate
      ? { quotaGate: { value: extra.quotaGate, configurable: true } } : {}),
    ...(extra.humanChoiceRequired
      ? { humanChoiceRequired: { value: true, configurable: true } } : {}),
    // Exact identity element that failed (closed stage enum), so
    // the bug monitor never records a bare state-unproven drift.
    ...(typeof extra.innerStage === "string"
      ? { innerStage: { value: extra.innerStage, configurable: true } }
      : {}),
    // Exact owner next step (fixed local string) beside the stage.
    ...(typeof extra.nextStep === "string"
      ? { nextStep: { value: extra.nextStep, configurable: true } }
      : {}),
    ...(extra.clickNotDelivered !== undefined
      ? { clickNotDelivered: { value: extra.clickNotDelivered,
          configurable: true } }
      : {}),
    ...(extra.mutationMayHaveLanded
      ? { mutationMayHaveLanded: { value: true, configurable: true } }
      : {})
  })
  return error
}
// Exact closed-enum innerStage per ambiguous locator, so the bug
// monitor records WHICH control broke instead of a bare layout
// drift. Every value already exists in BUG_INNER_STAGES /
// EXISTING_BROWSER_ERROR_STAGES / the extension stage lists; the
// picker filter has no stage of its own and rides the picker-scope
// stage the scope proof already uses. An unmapped locator falls
// back to the generic control stage, never an invented stage.
const AMBIGUOUS_INNER_STAGE = freeze({
  modeTrigger: "arena-mode-trigger",
  modalityTrigger: "arena-modality-trigger",
  modelTrigger: "arena-picker-trigger",
  "pickerDialog/search": "arena-picker-dialog",
  pickerSearch: "arena-picker-search",
  newChat: "new-chat",
  composer: "composer-fill",
  send: "send-click"
})
const ambiguousInnerStage = (what) => {
  if (AMBIGUOUS_INNER_STAGE[what]) return AMBIGUOUS_INNER_STAGE[what]
  if (what.startsWith("modeOption:")) return "arena-mode-option"
  if (what.startsWith("modalityOption:"))
    return "arena-modality-option"
  if (what.startsWith("pickerRow:")) return "arena-select"
  if (what.startsWith("pickerFilter:"))
    return "arena-identity-picker-scope"
  return "control"
}
const ambiguous = (what, count) => arenaCandidateError(
  "BROWSER_LAYOUT_CHANGED",
  `Arena candidate locator for ${what} matched ${count} visible controls; exactly one is required, nothing was clicked or dispatched`,
  { notDispatched: true, innerStage: ambiguousInnerStage(what) })
// H55-1: the page refused a mutating evaluate that only ran after
// its bound, so the click/fill provably never happened late.
const staleMutationError = (what) => arenaCandidateError(
  "BROWSER_UI_TIMEOUT",
  `Arena page evaluate for ${what} only ran after its bound and was refused before any click or edit, so nothing was clicked, filled or dispatched late; the page is stuck or drifted`,
  { notDispatched: true,
    innerStage: what === "fillComposer" ? "composer-fill"
      : what === "setSearch" ? "arena-picker-search"
      : what === "scrollPicker" ? "arena-picker-dialog"
      : ambiguousInnerStage(what),
    nextStep: "check the Arena tab is responsive, then retry deliberately; the stale step made no click or edit" })
// H68-2: exact innerStage per page evaluate action, reusing the
// closed stage enum, so an abort/timeout verdict names WHICH step
// never ran (or may have landed) instead of a bare cancellation.
const arenaDomStage = (action) => {
  if (action === "snapshot") return "turn-snapshot"
  if (action === "fillComposer") return "composer-fill"
  if (action === "clickSend") return "send-click"
  if (action === "clickNewChat") return "new-chat"
  if (action === "setSearch") return "arena-picker-search"
  if (action === "scrollPicker") return "arena-picker-dialog"
  if (action === "clickModeTrigger") return "arena-mode-trigger"
  if (action === "clickModalityTrigger")
    return "arena-modality-trigger"
  if (action === "clickModelTrigger") return "arena-picker-trigger"
  if (action === "clickModeOption") return "arena-mode-option"
  if (action === "clickModalityOption")
    return "arena-modality-option"
  if (action === "clickPickerRow") return "arena-select"
  if (action === "clickFilter") return "arena-identity-picker-scope"
  if (action === "escapePress") return "arena-picker-close"
  return "control"
}
// H68-2 abort verdict with the exact dispatch truth: an abort
// before the mutating evaluate was handed to the page (or before
// its page-side gate was released) proves no click/fill landed, so
// it is not-dispatched with clickNotDelivered proof. An abort
// after the gate release (or after an ungated handoff) cannot
// recall the mutation: a Send is then uncertain and must never be
// resent, and a lesser mutation is named as possibly landed
// instead of claiming nothing was clicked or filled. A fresh
// error is built instead of tagging signal.reason, which may be a
// shared/frozen DOMException other waiters also hold; the reason's
// name/message ride along so the monitor still classifies
// BROWSER_CANCELLED.
const arenaAbortError = (ctx, action,
  { mutationMayHaveLanded = false, stage: stageOverride = null,
    challengeWaiting = false } = {}) => {
  const reason = ctx?.signal?.reason
  const stage = stageOverride ?? arenaDomStage(action)
  const dispatched = ctx?.dispatched === true
  const notDispatched = mutationMayHaveLanded
    ? !(dispatched || action === "clickSend")
    : !(dispatched && action !== "clickSend")
  const error = new Error(
    (typeof reason?.message === "string" && reason.message
      ? reason.message : "The operation was aborted")
    + `; Arena ${action} aborted at ${stage}: `
    // H72-4: a post-dispatch read/wait abort (snapshot, challenge
    // pause, completion wait) is not a never-released mutation:
    // the Send click already landed, so the verdict must say
    // dispatched/uncertain, never "nothing was dispatched".
    + (!notDispatched
      ? (mutationMayHaveLanded
        ? "the step had already been released to the page, so the turn may have been dispatched and is recorded uncertain"
        : "the turn was already dispatched before this step, so it is recorded uncertain and must not be resent")
      : mutationMayHaveLanded
        ? "the step had already been released to the page, so its click or edit may have landed, but this turn was not dispatched"
        : "the step was never released to the page, so no click or edit landed and nothing was dispatched")
    + (challengeWaiting
      ? "; a human challenge is still showing in the Arena tab"
      : ""),
    reason ? { cause: reason } : undefined)
  error.name = typeof reason?.name === "string" && reason.name
    ? reason.name : "AbortError"
  Object.defineProperties(error, {
    code: { value: "BROWSER_CANCELLED", configurable: true },
    automaticRetry: { value: false, configurable: true },
    notDispatched: { value: notDispatched, configurable: true },
    clickNotDelivered: { value: !mutationMayHaveLanded,
      configurable: true },
    ...(challengeWaiting
      ? { challengeWaiting: { value: true, configurable: true } }
      : {}),
    innerStage: { value: stage, configurable: true },
    nextStep: { value: !notDispatched
      ? (challengeWaiting
        ? "solve the challenge yourself in the Arena tab and check the thread for the dispatched turn first; do not resend it"
        : "check the Arena tab/thread for the dispatched turn first; do not resend it")
      : challengeWaiting
        ? "solve the challenge yourself in the Arena tab, then send again deliberately; nothing was dispatched"
        : mutationMayHaveLanded
          ? "check the Arena tab composer/dialog state yourself, then retry deliberately; this turn was not dispatched"
          : "start a new deliberate turn; nothing was dispatched and no Arena click or edit landed",
      configurable: true }
  })
  return error
}
// H72-4: classify a snapshot failure inside a bounded wait. An
// abort and an origin mismatch are terminal precise verdicts that
// must surface at once with their exact code/stage/next step;
// flattening them to
// a null snapshot hung the turn to the deadline/challenge pool
// and then reported a generic uncertain/captcha verdict. Only a
// transient read failure (evaluate cap, navigation context) is
// retried inside the bound, and its bounded code/stage is kept
// so the eventual deadline verdict still names where reads broke.
const arenaSnapshotWaitVerdict = (error, ctx,
  { challengeWaiting = false } = {}) => {
  if (ctx?.signal?.aborted || error?.code === "BROWSER_CANCELLED"
      || error?.name === "AbortError")
    return error?.code === "BROWSER_CANCELLED" && error?.innerStage
      && !challengeWaiting
      ? error
      : arenaAbortError(ctx, "snapshot",
        { challengeWaiting,
          ...(challengeWaiting ? { stage: "gate-challenge" } : {}) })
  if (error?.innerStage === "origin-mismatch") return error
  return null
}
const arenaSnapshotErrorTag = (error) => {
  const code = typeof error?.code === "string"
    && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.code) ? error.code : null
  const stage = typeof error?.innerStage === "string"
    && /^[a-z][a-z0-9-]{2,63}$/.test(error.innerStage)
    ? error.innerStage : null
  return code || stage
    ? ` (last snapshot read failed${code ? ` with ${code}` : ""}`
      + `${stage ? ` at ${stage}` : ""})`
    : ""
}
// H68-4: the draft in the composer at the atomic click evaluate
// is not the exact draft the driver proved, so Send/New Chat
// refuse before clicking and the held draft is preserved.
const arenaDraftDriftError = (action) => arenaCandidateError(
  action === "clickSend"
    ? "BROWSER_CONVERSATION_CONFLICT"
    : "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
  action === "clickSend"
    ? "Arena composer draft changed between the dispatch-surface proof and the atomic Send click re-proof; Send was not clicked, nothing was dispatched and the held draft was not edited or sent — check the draft in the Arena tab, then send again deliberately"
    : "Arena composer draft changed between the fresh-chat entry guard and the atomic New Chat click re-proof; New Chat was not clicked, nothing was dispatched and the held draft was not edited, cleared or destroyed — send or clear that draft yourself in the Arena tab, then retry deliberately",
  { notDispatched: true, innerStage: "composer-draft",
    clickNotDelivered: true,
    nextStep: action === "clickSend"
      ? "check the draft and thread in the Arena tab, then send again deliberately; nothing was dispatched"
      : "send or clear the held draft yourself in the Arena tab, then retry deliberately; nothing was dispatched" })
// H68-4 identity leg: the composer element at the atomic click
// evaluate is not the element whose draft was proved (a foreign
// thread can hold the same draft text), so the click refuses.
const arenaComposerIdentityError = (action) => arenaCandidateError(
  "BROWSER_CONVERSATION_CONFLICT",
  `Arena composer identity changed between the surface proof and the atomic ${action === "clickSend" ? "Send" : "New Chat"} click re-proof; the control was not clicked, nothing was dispatched and the held draft was not edited, sent or destroyed — check the Arena tab/thread, then retry deliberately`,
  { notDispatched: true, innerStage: "composer-identity",
    clickNotDelivered: true,
    nextStep: "check the Arena tab/thread and draft yourself, then retry deliberately; nothing was dispatched" })

// Canonical catalogue label from a picker option accessible name.
// Vendor prefixes are inconsistent ("Anthropic claude-..." beside a
// bare "claude-..."), so the label starts at the model-ID-shaped
// token and keeps every variant suffix word after it ("GPT-5 Mini"
// stays distinct from "GPT-5"); the full accessible name is kept
// as fullName. Labels without an ID-shaped token (Max Router) keep
// their full exact spelling.
// H55-9: a picker accessible name is page-controlled and unbounded;
// the old ID-token regexes backtracked catastrophically on a huge
// separator run (one drifted/hostile row wedged canonicalization).
// Names past a generous label bound fail closed (null: the row is
// unadvertisable, never guessed), and the ID-token test is a linear
// scan with exactly the old regexes' semantics: first char a letter,
// rest word/dot/hyphen, and either a separator before a digit, or a
// hyphen with every dot after a digit.
const MAX_ARENA_LABEL_CHARS = 1024
const isArenaIdToken = (token) => {
  if (!token || !/[A-Za-z]/.test(token[0])) return false
  let separatorAt = -1, digitAfterSeparator = false
  let hyphen = false, dotBeforeDigit = false, digitSeen = false
  for (let i = 1; i < token.length; i++) {
    const ch = token[i]
    if (!/[\w.-]/.test(ch)) return false
    if (ch === "-" || ch === ".") {
      if (separatorAt < 0) separatorAt = i
      if (ch === "-") hyphen = true
      if (ch === "." && !digitSeen) dotBeforeDigit = true
    } else if (ch >= "0" && ch <= "9") {
      digitSeen = true
      if (separatorAt >= 0 && i > separatorAt)
        digitAfterSeparator = true
    }
  }
  return digitAfterSeparator
    || (hyphen && digitSeen && !dotBeforeDigit)
}
// H79-10: only a KNOWN vendor prefix may drop. Dropping any
// prefix before the ID token laundered a distinct row into the
// base model ("Clone GPT-5" / "Fake GPT-5" canonicalized to
// "GPT-5", colliding with the real row and satisfying its
// selection/attribution proofs). An unknown prefix is part of
// the identity and keeps the row distinct; a known vendor
// beside extra words is likewise not a bare vendor prefix and
// stays whole. Mirrored inside arenaDom (self-contained page
// function); keep both lists identical.
const ARENA_VENDOR_PREFIXES = new Set([
  "anthropic", "openai", "google", "google deepmind", "deepmind",
  "meta", "xai", "x.ai", "deepseek", "moonshot", "moonshot ai",
  "alibaba", "alibaba cloud", "qwen", "mistral", "mistral ai",
  "cohere", "microsoft", "amazon", "nvidia", "perplexity",
  "zhipu", "zhipu ai", "baidu", "tencent", "bytedance", "minimax",
  "stepfun", "01.ai", "ai21", "ai21 labs", "inflection",
  "stability ai", "hugging face", "ibm", "oracle", "salesforce",
  "samsung", "lg", "naver", "kakao", "reka", "writer", "poe",
  "nous research", "allen institute", "ai2", "together ai",
  "fireworks ai", "groq", "cerebras", "sambanova", "liquid ai",
  "arcee ai", "inclusionai", "kuaishou", "meituan", "iflytek",
  "sensetime", "01-ai", "deepseek ai", "meta ai",
  "x ai", "z.ai", "moonshotai", "alibaba qwen"
])
export function canonicalArenaModelLabel(rawName) {
  if (typeof rawName !== "string"
    || rawName.length > MAX_ARENA_LABEL_CHARS) return null
  const name = rawName.replace(/\s+/g, " ").trim()
  if (!name) return null
  const tokens = name.split(" ")
  const idIndex = tokens.findIndex(isArenaIdToken)
  if (idIndex <= 0) return name
  // Drop only a known vendor prefix before the ID token; variant
  // suffix words after it ("GPT-5 Mini") are part of the label,
  // so distinct variants never collide with the base model, and
  // an unknown prefix ("Clone GPT-5") stays part of the label.
  const prefix = tokens.slice(0, idIndex).join(" ")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, "").toLowerCase()
  return ARENA_VENDOR_PREFIXES.has(prefix)
    ? tokens.slice(idIndex).join(" ") : name
}
// Busy/generating evidence is disjunctive (D35-5): the Generating
// text and an enabled Stop control are independent renderings of
// the same live generation, and either one can drift, lag or be
// clipped while the other still shows. Requiring both read a live
// generation as between-turns, so observe() opened dialogs and
// freshChat clicked New Chat into it. Every busy gate (observe,
// inspectTurnState, freshChat, dispatch surface, completion)
// therefore triggers on either signal alone; idle is proven only
// when both are absent.
const arenaGenerating = (snap) => Boolean(snap?.generatingText
  || (snap?.stop?.count >= 1 && snap?.stop?.enabled))
// H58-5/H58-4 mutating-entry guard: every entry that clicks,
// switches, selects, scrolls or fills first proves the tab is
// idle, holds no foreign draft (only a caller-proven expected
// draft may ride along) and holds no foreign composer
// attachment. Refusals are exact and provably not-dispatched;
// the draft/attachment is never edited, sent or destroyed.
// H65-1 exact reviewed origin, re-proven at every step: proving
// arena.ai once when the page was resolved (or a snapshot started)
// never proved the tab stayed there — a navigation landing after
// that proof received the mutating click/fill on a foreign site,
// leaking the prompt. The driver re-proves page.url() before every
// evaluate and before the Escape press, and arenaDom re-proves
// location.origin atomically inside the same synchronous evaluate
// as the click/fill, so no navigation can interleave between the
// proof and the mutation. Unreadable is foreign, never proven.
const arenaOriginError = (what) => {
  const dispatched = turnContext.getStore()?.dispatched === true
  return arenaCandidateError("BROWSER_MAPPING_REQUIRED",
    `Arena candidate driver page is not on arena.ai at origin-mismatch (${what}); the foreign surface was not trusted and `
    + (dispatched
      ? "the dispatched turn was not resent"
      : "nothing was clicked, filled or dispatched"),
    { notDispatched: !dispatched, innerStage: "origin-mismatch",
      nextStep: dispatched
        ? "return the tab to https://arena.ai/ and check the thread for the dispatched turn; do not resend it"
        : "open https://arena.ai/ in the Arena tab, sign in manually if asked, then retry; nothing was clicked, filled or dispatched" })
}
const assertArenaOrigin = (page, what) => {
  let url = null
  try { url = page?.url?.() } catch { /* unreadable is foreign */ }
  if (!isSitePage(siteById("arena"), url))
    throw arenaOriginError(what)
}
// H65-8: draft/attachment proof exists only for exactly one
// composer — the snapshot reports value null and attachmentCount 0
// whenever the composer is duplicated or missing, so reading those
// as "empty" failed open over a possibly foreign draft/attachment
// in one of the composers. Any other count refuses the mutation.
const arenaComposerAmbiguousError = (what, count) =>
  arenaCandidateError("BROWSER_LAYOUT_CHANGED",
    `Arena composer matched ${count} visible controls at ${what}; exactly one is required to prove no foreign draft or attachment is held, so nothing was clicked, filled or dispatched and any draft or attachment was not edited, sent or destroyed`,
    { notDispatched: true, innerStage: "composer-fill",
      nextStep: "check the Arena tab shows exactly one composer and send or clear any draft or attachment yourself, then retry deliberately; nothing was clicked, filled or dispatched" })
const arenaBusyError = (what) => arenaCandidateError(
  "BROWSER_CONVERSATION_BUSY",
  `Arena generation is running (Generating text or an enabled Stop control showing); ${what} was not started and nothing was clicked or dispatched — wait for the reply to finish in the Arena tab, then retry`,
  { notDispatched: true, innerStage: "conversation-busy",
    nextStep: "wait for the running Arena generation in the tab to finish, then retry; nothing was clicked or dispatched" })
const arenaDraftError = (what) => arenaCandidateError(
  "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
  `The Arena composer holds a foreign draft; ${what} was not started and the draft was not edited, cleared or dispatched — send or clear that draft yourself in the Arena tab, then retry deliberately`,
  { notDispatched: true, innerStage: "composer-draft",
    nextStep: "send or clear the foreign draft yourself in the Arena tab, then retry deliberately; nothing was edited, cleared or dispatched" })
const arenaAttachmentError = (what) => arenaCandidateError(
  "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
  `The Arena composer holds a foreign attachment; ${what} was not started and the attachment was not sent, removed or destroyed — send or remove that attachment yourself in the Arena tab, then retry deliberately`,
  { notDispatched: true, innerStage: "composer-attachment",
    nextStep: "send or remove the foreign attachment yourself in the Arena tab, then retry deliberately; nothing was sent, removed or dispatched" })
const assertArenaMutatingEntry = (snap, what,
  { expectedDrafts = [] } = {}) => {
  if (arenaGenerating(snap)) throw arenaBusyError(what)
  // H65-8: with a duplicated/missing composer the draft and
  // attachment readings below are unproven (value null, count 0),
  // never evidence of an empty composer.
  if (snap?.composer?.count !== 1)
    throw arenaComposerAmbiguousError(what, snap?.composer?.count ?? 0)
  if ((snap?.composer?.attachmentCount ?? 0) > 0)
    throw arenaAttachmentError(what)
  const held = String(snap?.composer?.value ?? "")
  const normalize = (text) => String(text ?? "")
    .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
  if (held.trim() && !expectedDrafts.some((draft) =>
    normalize(draft) === normalize(held)))
    throw arenaDraftError(what)
}
// H83-13: human-gate verdict before any section/mode/modality/
// picker click. Section switching used to click first and only
// classify Terms/challenge/quota/login afterwards (freshChat
// ensured the section before its named-stop checks; #ensureSection
// itself never checked), so a gate the human must decide could be
// clicked around, dismissed or mutated under. Every mutating
// section path now proves the gate clear on the exact snapshot it
// is about to click from, and re-proves it on each settle snapshot
// before the next click. Priority order mirrors #requireValid.
// Fields absent from a #dom settle snapshot (challenge is probed
// separately by snapshot()) simply do not trigger; the full
// snapshot() verdict at entry covers the challenge leg.
// Deadline verdicts carry the exact stage/next step the monitor
// records, beside the deadline's own browserStage.
const arenaDeadlineError = (deadline, stage, dispatched) => {
  const error = deadline.timeoutError(stage, { dispatched })
  try {
    Object.defineProperties(error, {
      innerStage: { value: stage, configurable: true },
      nextStep: { value: dispatched
        ? "check the Arena tab/thread for the dispatched turn first; do not resend it"
        : "start a new deliberate turn; nothing was dispatched",
        configurable: true }
    })
  } catch { /* deadline verdict stands */ }
  return error
}
const assertArenaHumanGateClear = (snap, what) => {
  if (snap?.challenge)
    throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
      `Arena challenge is showing; ${what} was not started and no section, mode, modality or picker control was clicked — solve it yourself in the browser window, nothing was dispatched`,
      { notDispatched: true, challengeWaiting: true,
        innerStage: "gate-challenge",
        nextStep: "solve the challenge yourself in the Arena tab, then retry deliberately; nothing was clicked or dispatched" })
  if (snap?.termsDialog)
    throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      `Arena Terms dialog requires a human choice; ${what} was not started and no section, mode, modality or picker control was clicked — Terms are never accepted, dismissed or clicked around automatically and nothing was dispatched`,
      { notDispatched: true, humanChoiceRequired: true,
        innerStage: "gate-terms",
        nextStep: "make the Arena Terms choice yourself in the browser window, then retry deliberately; nothing was clicked or dispatched" })
  if (snap?.quotaGate)
    throw arenaCandidateError("BROWSER_SITE_ERROR",
      `Arena quota/limit gate is showing; ${what} was not started and no section, mode, modality or picker control was clicked, nothing was dispatched or resent`,
      { notDispatched: true, quotaGate: snap.quotaGate,
        innerStage: "gate-quota",
        nextStep: "wait for the Arena quota/limit gate to clear in the tab, then retry deliberately; nothing was clicked or dispatched" })
  if ((snap?.loginCount ?? 0) > 0)
    throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
      `Arena sign-in is required; ${what} was not started and no section, mode, modality or picker control was clicked, nothing was dispatched`,
      { notDispatched: true, innerStage: "gate-login",
        nextStep: "sign in manually in the Arena tab, then retry deliberately; nothing was clicked or dispatched" })
}
export function arenaLabelMatches(rawName, label) {
  if (typeof rawName !== "string" || typeof label !== "string") return false
  // H55-9: oversized page-controlled names fail closed fast.
  if (rawName.length > MAX_ARENA_LABEL_CHARS
    || label.length > MAX_ARENA_LABEL_CHARS) return false
  const raw = rawName.replace(/\s+/g, " ").trim()
  const wanted = label.replace(/\s+/g, " ").trim()
  if (!raw || !wanted) return false
  if (raw === wanted || canonicalArenaModelLabel(raw) === wanted) return true
  // No prefix/suffix word matching: extra words beside a multi-word
  // label are a different row until proven otherwise ("Claude
  // Sonnet 4.5" / "GPT 5 Mini" / "Max Router Pro" are variants of
  // "Claude Sonnet" / "GPT 5" / "Max Router", and "Not Claude
  // Sonnet" is not that model either). Discovery canonicalizes a
  // vendor-prefixed ID token to the label itself, so the closed
  // discovery->selection loop needs only exact/canonical equality;
  // anything else fails closed instead of clicking a variant and
  // then verifying it with the same loose match.
  return false
}

// ---- in-page structural engine -------------------------------------
// One self-contained function serialized into the page. It computes
// roles and accessible names from DOM semantics only (explicit role,
// implicit role, aria-label/labelledby, associated label, placeholder,
// visible text) and performs each action only after re-proving the
// target is the unique visible match in its scope, atomically in the
// same evaluate, so a layout shift between read and click cannot
// turn into a guessed click.
function arenaDom({ action, arg = {} } = {}) {
  // H65-1 atomic origin re-proof: this evaluate is synchronous, so
  // no navigation can interleave between this check and the
  // click/fill below. A real page always exposes location.origin
  // (an opaque origin reads "null" and refuses); a present foreign
  // origin refuses every action, snapshot included, before any DOM
  // read or mutation. Absent only in older fake-DOM fixtures, which
  // keep the prior behaviour (DeepSeek H55-2 fixture rule); the
  // driver-side page.url() proof still gates every real evaluate.
  if (typeof location !== "undefined"
      && typeof location.origin === "string"
      && location.origin !== "https://arena.ai")
    return { ok: false, what: action, count: 0, foreignOrigin: true }
  // H68-2 page-side mutation gate: a mutating evaluate carrying a
  // gate id registers itself and waits (yielding the main thread)
  // for the driver's release/cancel evaluate, which queues behind
  // it even on a stuck page. An abort before release therefore
  // provably prevents the click/fill instead of merely stopping
  // the driver's wait while the queued evaluate mutates late; the
  // mutation deadline still refuses a gate nobody releases. The
  // gate map holds only the opaque id and its state, never page
  // text. Ungated evaluates keep the exact synchronous shape.
  if (action === "__arenaGatePoll"
      || action === "__arenaGateRelease"
      || action === "__arenaGateCancel") {
    const gates = typeof window !== "undefined"
      ? window.__maxrouterArenaGates : null
    const gate = gates?.[arg?.__gateId]
    if (action === "__arenaGatePoll")
      return { ok: true, what: action,
        registered: Boolean(gate) }
    if (gate)
      gate.state = action === "__arenaGateRelease"
        ? "released" : "cancelled"
    else if (gates && typeof arg?.__gateId === "string")
      // Cancel/release landing before registration (queued
      // evaluates can reorder around a navigation): remember the
      // verdict so the gated evaluate refuses/releases on sight
      // instead of waiting for a second signal that never comes.
      gates[arg.__gateId] = { state:
        action === "__arenaGateRelease" ? "released" : "cancelled" }
    return { ok: true, what: action }
  }
  if (action !== "snapshot"
      && typeof arg?.__gateId === "string" && arg.__gateId
      && typeof window !== "undefined") {
    const gates = window.__maxrouterArenaGates
      ?? (window.__maxrouterArenaGates = {})
    const gate = gates[arg.__gateId] ?? (gates[arg.__gateId] =
      { state: "waiting" })
    return (async () => {
      try {
        while (gate.state === "waiting") {
          if (Number.isFinite(arg?.__mutateDeadlineEpochMs)
              && Date.now() > arg.__mutateDeadlineEpochMs)
            return { ok: false, what: action, count: 0,
              stale: true }
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        if (gate.state !== "released")
          return { ok: false, what: action, count: 0,
            cancelled: true }
        const { __gateId, ...rest } = arg
        return arenaDom({ action, arg: rest })
      } finally {
        delete gates[arg.__gateId]
      }
    })()
  }
  // H55-1: a mutating evaluate that only runs after its bound
  // refuses stale before any other verdict, so the timeout's
  // not-dispatched proof is never masked by a later drift shape.
  if (action !== "snapshot"
      && Number.isFinite(arg?.__mutateDeadlineEpochMs)
      && Date.now() > arg.__mutateDeadlineEpochMs)
    return { ok: false, what: action, count: 0, stale: true }
  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim()
  // H55-1: a mutating evaluate carries the driver's bound as an
  // epoch deadline. If the page only runs it after that bound (the
  // driver already returned its not-dispatched timeout verdict),
  // the mutation must not happen late: every click/fill/scroll
  // re-checks immediately before mutating and refuses stale.
  const staleMutation = () =>
    Number.isFinite(arg?.__mutateDeadlineEpochMs)
    && Date.now() > arg.__mutateDeadlineEpochMs
  // H55-9 linear ID-token scan, mirroring isArenaIdToken: the old
  // regexes backtracked on unbounded page-controlled names.
  const isIdToken = (token) => {
    if (!token || token.length > 1024
      || !/[A-Za-z]/.test(token[0])) return false
    let separatorAt = -1, digitAfterSeparator = false
    let hyphen = false, dotBeforeDigit = false, digitSeen = false
    for (let i = 1; i < token.length; i++) {
      const ch = token[i]
      if (!/[\w.-]/.test(ch)) return false
      if (ch === "-" || ch === ".") {
        if (separatorAt < 0) separatorAt = i
        if (ch === "-") hyphen = true
        if (ch === "." && !digitSeen) dotBeforeDigit = true
      } else if (ch >= "0" && ch <= "9") {
        digitSeen = true
        if (separatorAt >= 0 && i > separatorAt)
          digitAfterSeparator = true
      }
    }
    return digitAfterSeparator
      || (hyphen && digitSeen && !dotBeforeDigit)
  }
  // H79-10 mirror of ARENA_VENDOR_PREFIXES: only a known vendor
  // prefix may drop before the ID token; an unknown prefix
  // ("Clone GPT-5") is part of the identity, never the base model.
  const vendorPrefixes = new Set([
  "anthropic", "openai", "google", "google deepmind", "deepmind",
  "meta", "xai", "x.ai", "deepseek", "moonshot", "moonshot ai",
  "alibaba", "alibaba cloud", "qwen", "mistral", "mistral ai",
  "cohere", "microsoft", "amazon", "nvidia", "perplexity",
  "zhipu", "zhipu ai", "baidu", "tencent", "bytedance", "minimax",
  "stepfun", "01.ai", "ai21", "ai21 labs", "inflection",
  "stability ai", "hugging face", "ibm", "oracle", "salesforce",
  "samsung", "lg", "naver", "kakao", "reka", "writer", "poe",
  "nous research", "allen institute", "ai2", "together ai",
  "fireworks ai", "groq", "cerebras", "sambanova", "liquid ai",
  "arcee ai", "inclusionai", "kuaishou", "meituan", "iflytek",
  "sensetime", "01-ai", "deepseek ai", "meta ai",
  "x ai", "z.ai", "moonshotai", "alibaba qwen"
])
  const canonicalLabel = (raw) => {
    const text = clean(raw)
    if (!text) return text
    const tokens = text.split(" ")
    const idIndex = tokens.findIndex(isIdToken)
    if (idIndex <= 0) return text
    const prefix = tokens.slice(0, idIndex).join(" ")
      .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, "").toLowerCase()
    return vendorPrefixes.has(prefix)
      ? tokens.slice(idIndex).join(" ") : text
  }
  const visible = (el) => {
    if (!el || el.nodeType !== 1) return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.display === "none" || style.visibility === "hidden"
        || Number(style.opacity) === 0) return false
      if (node.hidden) return false
    }
    return true
  }
  const implicitRole = (el) => {
    const tag = el.tagName.toLowerCase()
    if (tag === "button") return "button"
    if (tag === "a") return el.hasAttribute("href") ? "link" : null
    if (tag === "textarea") return "textbox"
    if (tag === "select") return "combobox"
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase()
      if (["button", "submit", "reset"].includes(type)) return "button"
      if (type === "checkbox") return "checkbox"
      if (type === "radio") return "radio"
      if (["hidden", "file", "image"].includes(type)) return null
      return "textbox"
    }
    if (el.isContentEditable) return "textbox"
    return null
  }
  const roleOf = (el) =>
    (el.getAttribute("role") || implicitRole(el) || "").toLowerCase() || null
  const nameOf = (el) => {
    const labelledby = el.getAttribute("aria-labelledby")
    if (labelledby) {
      const text = labelledby.split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText ?? "")
        .join(" ")
      if (clean(text)) return clean(text)
    }
    const aria = el.getAttribute("aria-label")
    if (clean(aria)) return clean(aria)
    if (el.id) {
      const label = document.querySelector(
        `label[for="${CSS.escape(el.id)}"]`)
      if (clean(label?.innerText)) return clean(label.innerText)
    }
    const wrapping = el.closest("label")
    if (clean(wrapping?.innerText) && wrapping !== el)
      return clean(wrapping.innerText)
    const content = clean(el.innerText ?? el.textContent ?? "")
      || (el.tagName === "INPUT" ? clean(el.value ?? "") : "")
    // Name-from-content roles take their visible text before
    // placeholder/title (H49-11, accessible-name order): a
    // control visibly labelled "Delete" with title="Send
    // message" is Delete, never the Send control, and a picker
    // row's visible label outranks its tooltip. Placeholder and
    // title stay as fallbacks for icon-only controls, and for
    // textbox/combobox/dialog shapes whose content is a draft,
    // a selected value or a whole subtree — there the
    // placeholder (composer "Ask anything...") must still
    // outrank the text inside.
    if (content && ["button", "link", "option", "tab", "radio",
      "checkbox", "switch", "menuitem", "menuitemradio",
      "menuitemcheckbox", "treeitem", "heading", "cell",
      "columnheader", "rowheader"].includes(roleOf(el)))
      return content
    const placeholder = el.getAttribute("placeholder")
    if (clean(placeholder)) return clean(placeholder)
    const title = el.getAttribute("title")
    if (clean(title)) return clean(title)
    return content
  }
  // Ancestor disabled state (H85-4): a Send (or composer, picker
  // row, Stop) inside an aria-disabled group, an inert subtree
  // or an aria-hidden subtree read enabled from its own
  // attributes alone; snapshot reported it enabled and
  // clickUnique clicked it (its obstruction walk covered only
  // inert/aria-hidden, never ancestor aria-disabled). Walk
  // ancestors (shadow hosts too): inert and aria-hidden have no
  // override; the nearest explicit aria-disabled value decides
  // the group state, matching ui.mjs picker-row classification.
  const disabledOf = (el) => {
    if (el.disabled === true) return true
    try { if (el.matches?.(":disabled") === true) return true }
    catch { /* fixture shape: own disabled already read */ }
    let ariaDisabledOverridden = false
    for (let node = el; node;
      node = node.parentElement || node.getRootNode?.()?.host) {
      const inert = node.getAttribute?.("inert")
      if (inert !== null && inert !== undefined) return true
      if (node.inert === true) return true
      if (node.getAttribute?.("aria-hidden") === "true") return true
      if (!ariaDisabledOverridden) {
        const state = node.getAttribute?.("aria-disabled")
        if (state === "true") return true
        if (state === "false") ariaDisabledOverridden = true
      }
    }
    return false
  }
  const pressedOf = (el) => el.getAttribute("aria-pressed") === "true"
    || el.getAttribute("aria-selected") === "true"
    || el.getAttribute("aria-checked") === "true"
    || el.hasAttribute("aria-current")
  const all = () => [...document.querySelectorAll("body *")]
  const controls = () => all().filter((el) => visible(el) && roleOf(el))
  const byRoleName = (roles, names, root = document) =>
    [...root.querySelectorAll("*")].filter((el) => visible(el)
      && roles.includes(roleOf(el)) && names.includes(nameOf(el)))
  const dialogs = () => all().filter((el) => visible(el)
    && ["dialog", "alertdialog"].includes(roleOf(el)))
  const pickerDialog = () => dialogs().filter((el) =>
    nameOf(el) === "Mention a model"
    || byRoleName(["combobox", "textbox"], ["Search models"], el).length > 0)
  const inPicker = (el) => pickerDialog().some((d) => d.contains(el))
  const modeTriggers = () => controls().filter((el) =>
    roleOf(el) === "combobox" && !inPicker(el)
    && (nameOf(el) === "Mode"
      || (["Chat", "Agent"].includes(nameOf(el))
        && ["Chat", "Agent"].includes(clean(el.innerText ?? el.value ?? "")))))
  const modeValue = (el) => {
    const text = clean(el.innerText ?? "")
    if (["Chat", "Agent"].includes(text)) return text
    if (["Chat", "Agent"].includes(clean(el.value ?? "")))
      return clean(el.value)
    return ["Chat", "Agent"].includes(nameOf(el)) ? nameOf(el) : null
  }
  const modalityTriggers = () => byRoleName(["button"], [], document)
    .concat(controls().filter((el) => roleOf(el) === "button"
      && nameOf(el).startsWith("Modality: ")))
    .filter((el, index, list) => list.indexOf(el) === index)
  const modelTriggers = () => controls().filter((el) =>
    roleOf(el) === "button" && nameOf(el) === "Model" && !inPicker(el))
  const composers = () => {
    const boxes = controls().filter((el) => roleOf(el) === "textbox"
      && !inPicker(el) && nameOf(el) !== "Search models"
      && (el.isContentEditable || el.tagName === "TEXTAREA"
        || el.tagName === "INPUT"))
    // Fail closed: a textbox that matches neither reviewed
    // composer pattern is never the composer, however unique.
    return boxes.filter((el) =>
      nameOf(el).startsWith("Ask anything")
      || nameOf(el).startsWith("Ask followup"))
  }
  const composerValue = (el) => el.isContentEditable
    ? (el.innerText ?? "") : (el.value ?? "")
  const newChats = () => controls().filter((el) =>
    (roleOf(el) === "button" && nameOf(el) === "New Chat")
    || (roleOf(el) === "link" && nameOf(el) === "New chat"))
  const sendButtons = () => byRoleName(["button"], ["Send message"])
  const stopButtons = () => byRoleName(["button"], ["Stop"])
  const answers = (knownLabels = []) => {
    // Assistant scope: the smallest ancestor of a Like button that
    // holds exactly one Like+Dislike+Copy trio. Copy buttons in user
    // messages have no Like sibling and never form an answer. DOM
    // order is newest-first; reverse into chronological order.
    // Containers ride along (never serialized) so quota/Generating
    // scoping can exclude quoted text inside answers.
    const likes = byRoleName(["button"], ["Like"])
    const found = [], containers = []
    // H55-7: a Like whose scope never proves a unique trio (an
    // ancestor already holds 2+ Likes, or no ancestor holds the
    // trio) is an ambiguous answer scope. Dropping it silently
    // under-counted answers, so a wrong count read as proven and
    // completion/identity gates decided on it. Count them and let
    // the driver fail closed instead of serving the short count.
    let ambiguous = 0
    for (const like of likes) {
      let node = like.parentElement, container = null
      while (node && node !== document.body) {
        const names = [...node.querySelectorAll("*")]
          .filter((el) => visible(el) && roleOf(el) === "button")
          .map((el) => nameOf(el))
        const count = (name) => names.filter((n) => n === name).length
        if (count("Like") === 1 && count("Dislike") === 1
          && count("Copy") >= 1) { container = node; break }
        if (count("Like") > 1) break
        node = node.parentElement
      }
      if (!container) { ambiguous++; continue }
      containers.push(container)
      const clone = container.cloneNode(true)
      // H52-4: only action buttons are stripped. Link text is
      // answer content (citations) and is kept; hidden, script,
      // style, noscript, template and aria-hidden subtrees are
      // excluded so their text never enters the served answer.
      // Hiddenness is judged on the live container (computed
      // style), never on the detached clone, and without a rect
      // test so display:contents wrappers keep their text.
      const hiddenInAnswer = (el) => {
        for (let node = el; node; node = node.parentElement) {
          if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]
            .includes(node.tagName)) return true
          if (node.hidden
            || node.getAttribute("aria-hidden") === "true")
            return true
          const style = getComputedStyle(node)
          if (style.display === "none"
            || style.visibility === "hidden"
            || style.visibility === "collapse"
            || Number(style.opacity) === 0) return true
          if (node === container) break
        }
        return false
      }
      const originals = [...container.querySelectorAll("*")]
      const clones = [...clone.querySelectorAll("*")]
      // H58-9: only exact action-bar buttons are stripped. A
      // content button inside the answer ("Submit the form") is
      // answer text; stripping every button dropped it, while a
      // plain "Copy"/"Edit" answer line must survive beside the
      // action-bar Copy button that is stripped.
      const actionNames = new Set(["Like", "Dislike", "Copy",
        "Retry", "Edit", "Share", "Regenerate", "More options",
        "More", "Stop"])
      originals.forEach((el, index) => {
        const role = (el.getAttribute("role")
          || implicitRole(el) || "").toLowerCase()
        if ((role === "button" && actionNames.has(nameOf(el)))
          || hiddenInAnswer(el))
          clones[index]?.remove()
      })
      // Strip a first line only when it is a proven model label:
      // a separate non-semantic leaf element before the body (never
      // a paragraph/heading/list/code first line, however short)
      // whose text is model-shaped — an ID-shaped token, the known
      // router label, or a label the caller bound as known for this
      // turn. Anything else is answer text and is preserved; an
      // unproven pretty name stays in the answer with modelLabel
      // null rather than corrupting the reply or the identity.
      let modelLabel = null
      const semanticTags = new Set(["P", "LI", "PRE", "BLOCKQUOTE",
        "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "TABLE", "TR"])
      const idTokenOf = (text) => {
        const tokens = text.split(" ")
        if (!tokens.some(isIdToken)) return undefined
        // Mirror canonicalArenaModelLabel (H79-10): known vendor
        // prefix drops, unknown prefix and variant suffix words
        // stay ("Clone GPT-5" / "GPT-5 Mini" are not "GPT-5").
        return canonicalLabel(text)
      }
      const provenLabel = (text) => Boolean(text)
        && text.length <= 80 && text.split(" ").length <= 4
        && !/[.!?:;]$/.test(text)
        && (Boolean(idTokenOf(text))
          || text === "Max Router" || text === "MaxRouter"
          || (knownLabels ?? []).some((known) => known
            && (text === known || idTokenOf(text) === known
              || (String(known).includes(" ")
                && (text.endsWith(` ${known}`)
                  || text.startsWith(`${known} `))))))
      let labelNode = clone
      for (let depth = 0; depth < 6; depth++) {
        const kids = [...labelNode.children]
          .filter((kid) => clean(kid.innerText ?? kid.textContent))
        if (kids.length >= 2) {
          const first = kids[0]
          const firstText = clean(first.innerText ?? first.textContent)
          const leaf = !semanticTags.has(first.tagName)
            && ![...first.querySelectorAll("*")].some((el) =>
              semanticTags.has(el.tagName) || el.tagName === "DIV")
          if (leaf && provenLabel(firstText)) {
            modelLabel = firstText
            first.remove()
          }
          break
        }
        if (kids.length === 1
            && ["DIV", "SECTION", "ARTICLE"].includes(kids[0].tagName)) {
          labelNode = kids[0]
          continue
        }
        break
      }
      // Detached clone innerText loses block boundaries; walk text
      // nodes into lines. H58-9: table cells are separated (never
      // glued), PRE text is verbatim (indentation and blank lines
      // are code), http(s) link hrefs and image alt text are kept
      // beside their visible text, and BR/HR break lines.
      const blockTags = new Set(["P","DIV","LI","PRE","BLOCKQUOTE",
        "H1","H2","H3","H4","H5","H6","TR","TABLE","THEAD","TBODY",
        "TFOOT","UL","OL","SECTION","ARTICLE","FIGURE","FIGCAPTION"])
      const lines = []
      let current = "", currentPre = false, preDepth = 0
      const flush = () => {
        if (currentPre) lines.push(current.replace(/\s+$/, ""))
        else if (current.trim()) lines.push(current.trim())
        current = ""; currentPre = preDepth > 0
      }
      const walk = (node) => {
        if (node.nodeType === 3) {
          if (preDepth > 0) {
            const parts = String(node.textContent).split("\n")
            currentPre = true
            current += parts[0]
            for (const part of parts.slice(1)) {
              flush(); currentPre = true; current = part
            }
          } else current += node.textContent
          return
        }
        const tag = node.tagName
        if (tag === "BR" || tag === "HR") { flush(); return }
        if (tag === "IMG") {
          const alt = clean(node.getAttribute?.("alt") ?? "")
          if (alt) current += (current && !/\s$/.test(current)
            ? " " : "") + alt
          return
        }
        if (tag === "TD" || tag === "TH") {
          if (current.trim()
            && !current.trimEnd().endsWith("|")) current += " | "
          for (const child of node.childNodes) walk(child)
          return
        }
        const block = blockTags.has(tag)
        if (block) flush()
        if (tag === "PRE") { preDepth++; currentPre = true }
        for (const child of node.childNodes) walk(child)
        if (tag === "A") {
          const href = String(node.getAttribute?.("href") ?? "")
          if (/^https?:\/\//i.test(href)
            && !current.includes(href))
            current += ` (${href})`
        }
        if (tag === "PRE") { flush(); preDepth--; currentPre = false }
        else if (block) flush()
      }
      walk(clone)
      flush()
      while (lines.length && !lines[0].trim()) lines.shift()
      while (lines.length && !lines.at(-1).trim()) lines.pop()
      const actions = [...container.querySelectorAll("*")]
        .filter((el) => visible(el) && roleOf(el) === "button")
        .map((el) => nameOf(el))
      found.push({ text: lines.join("\n").trim(), modelLabel,
        actions: { like: actions.includes("Like"),
          dislike: actions.includes("Dislike"),
          copy: actions.includes("Copy"),
          retry: actions.includes("Retry") } })
    }
    return { list: found.reverse(), containers, ambiguous }
  }
  // The picker scroller is the nearest overflow auto/scroll
  // ancestor; a merely overflowing visible spacer (virtualized
  // list) is not scrollable and must never shadow the real
  // scroller. Fallback: an ancestor whose content overflows.
  const pickerScroller = (options) => {
    let overflowed = null
    for (let node = options[0]?.parentElement; node
      && node !== document.body; node = node.parentElement) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === "auto" || overflowY === "scroll") return node
      if (!overflowed && node.scrollHeight > node.clientHeight + 4)
        overflowed = node
    }
    return overflowed
  }
  const pickerState = () => {
    const found = pickerDialog()
    if (!found.length) return null
    const dialog = found[0]
    const search = byRoleName(["combobox", "textbox"],
      ["Search models"], dialog)
    const filters = ["Text", "Code", "Image", "Search"].map((name) => {
      const matches = [...dialog.querySelectorAll("*")].filter((el) =>
        visible(el) && ["button", "tab", "radio"].includes(roleOf(el))
        && (nameOf(el) === name || nameOf(el).startsWith(`${name} (`)
          || nameOf(el).startsWith(`${name} `)))
      return { name, count: matches.length,
        pressed: matches.some((el) => pressedOf(el)),
        disabled: matches.length > 0
          && matches.every((el) => disabledOf(el)) }
    })
    const options = [...dialog.querySelectorAll("*")].filter((el) =>
      visible(el) && roleOf(el) === "option")
    const scroller = pickerScroller(options)
    return { dialogCount: found.length,
      searchCount: search.length,
      searchValue: search.length === 1
        ? String(search[0].value ?? search[0].innerText ?? "") : null,
      filters,
      rows: options.map((el) => ({ rawName: nameOf(el),
        selected: el.getAttribute("aria-selected") === "true"
          || pressedOf(el),
        disabled: disabledOf(el),
        setSize: Number(el.getAttribute("aria-setsize")) || null })),
      noModelsFound: clean(dialog.innerText).includes("No models found"),
      scroll: scroller ? {
        scrollable: scroller.scrollHeight > scroller.clientHeight + 4,
        scrollerDetected: true,
        atBottom: scroller.scrollTop + scroller.clientHeight
          >= scroller.scrollHeight - 4,
        scrollTop: scroller.scrollTop } : { scrollable: false,
        scrollerDetected: false, atBottom: false, scrollTop: 0 } }
  }
  // R8: mode/modality options were read (and clicked) from ANY
  // listbox/dialog on the page, so a foreign dialog carrying a
  // "Chat"/"Text" control satisfied the settle proof and received
  // the section click. A container now counts only when it is
  // scoped to its trigger: aria-controls/aria-owns from the unique
  // trigger, the reviewed container name ("Mode"/"Modality"), or
  // the complete reviewed option shape beside an expanded trigger.
  // Picker and Terms containers never count.
  const optionContainers = (kind) => {
    const names = kind === "mode" ? ["Chat", "Agent"]
      : ["Video", "Image", "Web Search", "Code", "Text", "Auto"]
    const roles = kind === "mode" ? ["option"] : ["button"]
    const triggers = kind === "mode" ? modeTriggers()
      : modalityTriggers()
    const linkedIds = triggers.length === 1
      ? [triggers[0].getAttribute("aria-controls"),
          triggers[0].getAttribute("aria-owns")]
          .flatMap((value) => String(value ?? "").split(/\s+/))
          .filter(Boolean)
      : []
    const expanded = triggers.length === 1
      && triggers[0].getAttribute("aria-expanded") === "true"
    const titlesOf = (container) => {
      const titles = new Set()
      for (const el of container.querySelectorAll("*")) {
        if (!visible(el) || !roles.includes(roleOf(el))) continue
        const name = nameOf(el)
        const title = names.find((candidate) => name === candidate
          || (name.startsWith(candidate)
            && !/[a-z0-9-]/.test(name[candidate.length] ?? "")))
        if (title) titles.add(title)
      }
      return titles
    }
    return all().filter((el) => {
      if (!visible(el)
        || !(kind === "mode"
          ? roleOf(el) === "listbox"
          : ["dialog", "alertdialog", "menu"].includes(roleOf(el)))
        || pickerDialog().includes(el)) return false
      if (linkedIds.length)
        return Boolean(el.id) && linkedIds.includes(el.id)
      if (clean(el.innerText).includes("Terms")) return false
      if (nameOf(el) === (kind === "mode" ? "Mode" : "Modality"))
        return true
      if (!expanded) return false
      const titles = titlesOf(el)
      return kind === "mode"
        ? titles.size === names.length
        : titles.size >= 4
    })
  }
  const dialogOptions = (kind) => {
    // Mode listbox options / modality dialog buttons, read only
    // while their scoped container is open (R8).
    const containers = optionContainers(kind)
    const names = kind === "mode" ? ["Chat", "Agent"]
      : ["Video", "Image", "Web Search", "Code", "Text", "Auto"]
    const roles = kind === "mode" ? ["option"] : ["button"]
    const out = []
    for (const container of containers)
      for (const el of container.querySelectorAll("*")) {
        if (!visible(el) || !roles.includes(roleOf(el))) continue
        const name = nameOf(el)
        const title = names.find((candidate) => name === candidate
          || (name.startsWith(candidate)
            && !/[a-z0-9-]/.test(name[candidate.length] ?? "")))
        if (title) out.push({ title, disabled: disabledOf(el) })
      }
    return out
  }
  const snapshot = () => {
    const modes = modeTriggers()
    const modalities = modalityTriggers()
    const composerList = composers()
    const loginCandidates = controls().filter((el) =>
      ["button", "link"].includes(roleOf(el))
      && ["Sign in", "Log in", "Continue with Google", "Sign up"]
        .includes(nameOf(el)))
    const terms = dialogs().filter((el) =>
      clean(el.innerText).includes("Terms")
      && !pickerDialog().includes(el))
    // Quota/Generating are scoped structural signals, never
    // whole-body text: an answer (or prompt/history) quoting
    // "usage limit ... upgrade" or "Generating..." must not read
    // as a quota gate or a busy turn — the former blocked dispatch,
    // the latter blocked completion of the very answer quoting it.
    const answerData = answers(arg.knownLabels ?? [])
    const inAnswer = (el) =>
      answerData.containers.some((c) => c.contains(el))
    const inComposer = (el) => composerList.some((c) => c.contains(el))
    const scoped = (el) => visible(el) && !inAnswer(el)
      && !answerData.containers.some((c) => el.contains(c))
      && !inComposer(el) && !inPicker(el)
    const alerts = all().filter((el) =>
      scoped(el) && roleOf(el) === "alert")
    const composerRect = composerList.length === 1
      ? composerList[0].getBoundingClientRect() : null
    const banners = composerRect ? all().filter((el) => {
      if (!scoped(el)) return false
      const position = getComputedStyle(el).position
      if (position !== "fixed" && position !== "sticky") return false
      const text = clean(el.innerText)
      if (text.length < 8 || text.length > 300) return false
      const rect = el.getBoundingClientRect()
      const near = rect.right >= composerRect.left - 40
        && rect.left <= composerRect.right + 40
        && rect.bottom >= composerRect.top - 180
        && rect.top <= composerRect.bottom + 40
      return near && ![...el.children]
        .some((child) => clean(child.innerText) === text)
    }) : []
    const quotaTexts = [
      ...alerts,
      ...dialogs().filter((el) => scoped(el)
        && !pickerDialog().includes(el)),
      ...all().filter((el) => scoped(el)
        && (roleOf(el) === "status"
          || ["polite", "assertive"].includes(
            el.getAttribute("aria-live")))),
      ...banners
    ].map((el) => clean(el.innerText))
      .filter((text) => text && text.length <= 600)
    const quota = quotaTexts.some((text) =>
      /quota|usage limit|limit reached|out of (?:free )?(?:messages|credits)/i
        .test(text))
    // Generating... counts only as the exact text of a leaf-most
    // status/live element, or in a short cluster with the Stop
    // control — the generating UI shape — never quoted prose.
    const stops = stopButtons()
    const generatingText = all().some((el) => {
      if (!scoped(el)) return false
      if (dialogs().some((d) => d.contains(el))) return false
      if (clean(el.innerText) !== "Generating...") return false
      if ([...el.children].some(
        (child) => clean(child.innerText) === "Generating..."))
        return false
      if (roleOf(el) === "status"
          || ["polite", "assertive"].includes(
            el.getAttribute("aria-live"))) return true
      let node = el
      for (let depth = 0; depth < 5 && node?.parentElement; depth++) {
        node = node.parentElement
        if (stops.some((stop) => node.contains(stop))
            && clean(node.innerText).length <= 120) return true
      }
      return false
    })
    // A32: a "Sign in" button or "@model" chip quoted inside an
    // answer (or the picker/composer) is answer content, never a
    // login wall or a side-by-side mention on this surface.
    const login = loginCandidates.filter((el) => scoped(el)
      && !dialogs().some((d) => d.contains(el)
        && !pickerDialog().includes(d)
        && clean(d.innerText).includes("Terms")))
    const mentions = controls().filter((el) =>
      ["button", "link"].includes(roleOf(el)) && scoped(el)
      && /^@\S/.test(nameOf(el)))
      .map((el) => nameOf(el).slice(1))
    // Opaque in-memory identity tokens for fresh-thread transition
    // proof (content-script ensureFreshThread parity): the composer
    // element identity and a hash of the page URL, compared for
    // equality only across snapshots of one turn. The URL itself
    // (which may carry a conversation id) is never returned, stored
    // or reported; the composer stamp is an invisible expando, not
    // an attribute, and dies with the element.
    const composerEl = composerList.length === 1 ? composerList[0] : null
    if (composerEl && !composerEl.__maxrouterComposerKey) {
      try {
        composerEl.__maxrouterComposerKey =
          Math.random().toString(36).slice(2)
          + Date.now().toString(36)
      } catch { /* frozen element: key stays null, no proof */ }
    }
    const href = String(location.href ?? "")
    let hashA = 0x811c9dc5, hashB = 0x01000193
    for (let i = 0; i < href.length; i++) {
      hashA = Math.imul(hashA ^ href.charCodeAt(i), 0x01000193)
      hashB = Math.imul(hashB ^ href.charCodeAt(i), 0x85ebca6b)
    }
    const urlKey = (hashA >>> 0).toString(36)
      + "-" + (hashB >>> 0).toString(36)
    // Prompt echo (cycle 47 H46-1, content-script H42-2/H45-2
    // parity): counts only, compared in memory against the
    // pre-fill baseline, never reported. The exact leg counts a
    // leaf element whose exact cleaned text is the prompt (the
    // user bubble) outside the composer, the picker and every
    // answer container, so an answer quoting the prompt cannot
    // self-prove; the body leg discounts every occurrence inside
    // an answer container or the composer the same way.
    let promptEcho = null
    if (typeof arg.echoPrompt === "string" && clean(arg.echoPrompt)) {
      const needle = clean(arg.echoPrompt)
      let exact = 0
      const elements = all()
      if (elements.length <= 5000) {
        for (const el of elements) {
          // Visible conversation surface only (H52-2): a hidden
          // template/sidebar duplicate of the prompt is not the
          // user bubble and earns no dispatch evidence.
          if (!visible(el) || inComposer(el)
            || composerList.some((c) => el.contains(c))
            || inAnswer(el)
            || answerData.containers.some((c) => el.contains(c))
            || inPicker(el)) continue
          if (["BUTTON", "A", "TEXTAREA", "INPUT", "SELECT"]
            .includes(el.tagName)) continue
          if (el.children?.length) continue
          const text = clean(el.innerText ?? el.textContent ?? "")
          if (text.length <= needle.length * 2 + 64
            && text === needle) exact++
        }
      }
      let body = 0
      if (needle.length >= 12) {
        const occurrences = (haystack) => {
          let count = 0
          for (let at = haystack.indexOf(needle); at !== -1;
            at = haystack.indexOf(needle, at + needle.length))
            count++
          return count
        }
        body = occurrences(clean(document.body?.innerText ?? ""))
        for (const container of answerData.containers)
          body -= occurrences(clean(container.innerText ?? ""))
        for (const composer of composerList)
          body -= occurrences(clean(composerValue(composer)))
        if (body < 0) body = 0
      }
      promptEcho = { exact, body }
    }
    // H58-4: a foreign composer attachment is invisible to the
    // draft guard (the composer text can be empty beside it), so
    // it could be sent with the prompt or destroyed by New Chat /
    // a section switch. Structural signals only, counts/kinds
    // only — the filename itself never leaves the page: a visible
    // remove-attachment control outside answers/picker/dialogs, a
    // file input holding files, a filename chip or a blob/data
    // image preview inside the composer cluster. The Attach
    // button itself and an empty file input are not attachments.
    const composerAttachments = () => {
      if (composerList.length !== 1)
        return { count: 0, kinds: [] }
      const composer = composerList[0]
      let cluster = composer
      for (let depth = 0; depth < 8; depth++) {
        const parent = cluster.parentElement
        if (!parent || parent === document.body) break
        if (answerData.containers.some((c) => parent.contains(c))
          || pickerDialog().some((d) => parent.contains(d))) break
        cluster = parent
      }
      const inCluster = (el) => cluster.contains(el)
      const removeControls = controls().filter((el) =>
        ["button", "link"].includes(roleOf(el))
        && !inAnswer(el) && !inPicker(el)
        && !dialogs().some((d) => d.contains(el))
        && (/^(?:remove|delete|detach|clear|dismiss)\b[^]*\b(?:attachment|file|image|upload|document|photo)\b/i
          .test(nameOf(el))
          || /^(?:remove|delete)\s+\S+\.[a-z0-9]{2,5}$/i
            .test(nameOf(el))))
      const fileInputs = all().filter((el) =>
        el.tagName === "INPUT"
        && (el.getAttribute("type") || "").toLowerCase() === "file"
        && (el.files?.length ?? 0) > 0 && !inAnswer(el))
      const fileCount = fileInputs.reduce(
        (sum, el) => sum + (el.files?.length ?? 0), 0)
      const chips = all().filter((el) => {
        if (!visible(el) || !inCluster(el) || el === composer
          || composer.contains(el) || inAnswer(el)) return false
        if (["BUTTON", "A", "TEXTAREA", "INPUT", "SELECT"]
          .includes(el.tagName)) return false
        const text = clean(el.innerText ?? el.textContent ?? "")
        return text.length > 0 && text.length <= 160
          && /\S+\.(?:pdf|png|jpe?g|gif|webp|svg|txt|md|csv|tsv|json|docx?|xlsx?|pptx?|zip|mp3|mp4|wav|mov)$/i
            .test(text)
          && ![...el.children].some((child) =>
            clean(child.innerText ?? child.textContent ?? "")
              === text
            && !["BUTTON", "A", "IMG"].includes(child.tagName))
      })
      const previews = all().filter((el) =>
        el.tagName === "IMG" && visible(el) && inCluster(el)
        && !inAnswer(el)
        && /^(?:blob:|data:image\/)/i.test(
          String(el.getAttribute("src") ?? "")))
      const kinds = []
      if (removeControls.length) kinds.push("remove-control")
      if (fileCount) kinds.push("file-input")
      if (chips.length) kinds.push("file-chip")
      if (previews.length) kinds.push("image-preview")
      // One attachment commonly shows several signals at once
      // (chip + remove control + file input); the count is the
      // strongest single signal, never a double-counted sum.
      const count = Math.max(removeControls.length, fileCount,
        chips.length, previews.length)
      return { count, kinds }
    }
    const attachments = composerAttachments()
    return {
      path: location.pathname,
      mode: { count: modes.length,
        current: modes.length === 1 ? modeValue(modes[0]) : null,
        nameKind: modes.length === 1
          ? (nameOf(modes[0]) === "Mode" ? "mode" : "hydration") : null },
      modality: { count: modalities.length,
        current: modalities.length === 1
          ? nameOf(modalities[0]).slice("Modality: ".length) : null },
      modelTrigger: { count: modelTriggers().length },
      composer: { count: composerList.length,
        name: composerList.length === 1 ? nameOf(composerList[0]) : null,
        value: composerList.length === 1
          ? String(composerValue(composerList[0])) : null,
        editable: composerList.length === 1
          && !disabledOf(composerList[0])
          && composerList[0].readOnly !== true,
        attachmentCount: attachments.count,
        attachmentKinds: attachments.kinds },
      send: { count: sendButtons().length,
        enabled: sendButtons().some((el) => !disabledOf(el)) },
      newChat: { count: newChats().length,
        kind: newChats().length === 1 ? roleOf(newChats()[0]) : null },
      answers: answerData.list,
      answersAmbiguous: answerData.ambiguous ?? 0,
      generatingText,
      stop: { count: stopButtons().length,
        enabled: stopButtons().some((el) => !disabledOf(el)) },
      termsDialog: terms.length > 0,
      loginCount: login.length,
      errorCount: alerts.length,
      // Bounded alert texts so a turn can tell a banner that
      // already existed before dispatch from a new/changed one;
      // compared in memory only, never logged or reported.
      errorTexts: alerts.slice(0, 8)
        .map((el) => clean(el.innerText).slice(0, 600)),
      composerKey: composerEl?.__maxrouterComposerKey ?? null,
      urlKey,
      promptEcho,
      quotaGate: quota ? "limit" : null,
      mentions,
      battleMode: controls().some((el) => nameOf(el) === "Battle Mode"
        || nameOf(el).startsWith("Battle Mode ")),
      picker: pickerState(),
      modeOptions: dialogOptions("mode"),
      modalityOptions: dialogOptions("modality")
    }
  }
  const clickUnique = (matches, what) => {
    // H55-1: late evaluate past its bound never clicks.
    if (staleMutation())
      return { ok: false, what, count: matches.length, stale: true }
    if (matches.length !== 1)
      return { ok: false, what, count: matches.length }
    const el = matches[0]
    // Fail closed like generic clickUIControl: a programmatic
    // click must never fire through an overlay, an aria-hidden /
    // inert subtree, pointer-events:none, or a clipped /
    // off-viewport box a human could not click. Scroll into view
    // first (Playwright click semantics), then prove hit-testing.
    // The aria-hidden/inert obstruction walk runs before the
    // disabled check: disabledOf (H85-4) also reads those
    // subtrees as disabled for snapshot purposes, but at click
    // time they are obstructions with their own exact verdict
    // (BROWSER_CONTROL_OBSTRUCTED), not a locked section.
    const obstructed = (reason) =>
      ({ ok: false, what, count: 1, obstructed: true, reason })
    for (let node = el; node; node = node.parentElement) {
      if (node.getAttribute?.("aria-hidden") === "true")
        return obstructed("aria-hidden")
      if (node.inert === true || node.hasAttribute?.("inert"))
        return obstructed("inert")
      if (getComputedStyle(node).pointerEvents === "none")
        return obstructed("pointer-events-none")
    }
    if (disabledOf(el))
      return { ok: false, what, count: 1, disabled: true }
    try { el.scrollIntoView({ block: "nearest", inline: "nearest" }) }
    catch { /* geometry checks below decide */ }
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return obstructed("clipped")
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    if (centerX < 0 || centerY < 0
        || centerX > window.innerWidth || centerY > window.innerHeight)
      return obstructed("outside-viewport")
    for (let node = el.parentElement; node;
      node = node.parentElement) {
      const style = getComputedStyle(node)
      if (["hidden", "clip", "auto", "scroll"].includes(style.overflow)
          || ["hidden", "clip", "auto", "scroll"].includes(style.overflowX)
          || ["hidden", "clip", "auto", "scroll"].includes(style.overflowY)) {
        const box = node.getBoundingClientRect()
        if (centerX < box.left - 1 || centerX > box.right + 1
            || centerY < box.top - 1 || centerY > box.bottom + 1)
          return obstructed("clipped")
      }
    }
    const top = document.elementFromPoint(centerX, centerY)
    if (!top || (top !== el && !el.contains(top)))
      return obstructed("obstructed")
    if (staleMutation())
      return { ok: false, what, count: 1, stale: true }
    el.click()
    return { ok: true, what, count: 1 }
  }
  if (action === "snapshot") return snapshot()
  // A3: every mutator re-proves idle atomically in the click/fill
  // evaluate. Entry guards proved idle on an earlier snapshot; a
  // generation starting after that proof (foreign/manual turn)
  // must not receive a section/mode/picker click, a fill, a
  // search edit or a scroll from this driver. Send/New Chat run
  // the same proof in their own branch below.
  if (action !== "clickSend" && action !== "clickNewChat") {
    // Lightweight busy probe (no full snapshot): an enabled Stop
    // control, or the exact Generating... leaf in a status/live
    // region or a short cluster with Stop — the same shapes the
    // snapshot's generatingText proof accepts, minus answer
    // scoping (a quoted Generating... beside no Stop/status
    // earns nothing here either).
    const stops = stopButtons()
    const generating = stops.some((el) => !disabledOf(el))
      || all().some((el) => {
        if (!visible(el) || clean(el.innerText) !== "Generating...")
          return false
        if ([...el.children].some(
          (child) => clean(child.innerText) === "Generating..."))
          return false
        if (roleOf(el) === "status"
            || ["polite", "assertive"].includes(
              el.getAttribute("aria-live"))) return true
        let node = el
        for (let depth = 0; depth < 5 && node?.parentElement;
          depth++) {
          node = node.parentElement
          if (stops.some((stop) => node.contains(stop))
              && clean(node.innerText).length <= 120) return true
        }
        return false
      })
    if (generating)
      return { ok: false, what: action, count: 1, busy: true }
  }
  if (action === "clickModeTrigger")
    return clickUnique(modeTriggers(), "modeTrigger")
  if (action === "clickModalityTrigger")
    return clickUnique(modalityTriggers(), "modalityTrigger")
  if (action === "clickModelTrigger")
    return clickUnique(modelTriggers(), "modelTrigger")
  if (action === "clickNewChat" || action === "clickSend") {
    // H58-5/H58-4 atomic re-proof in the click evaluate: a
    // generation or attachment that appeared after the entry
    // guard refuses here instead of being disturbed, destroyed
    // or sent. (Send beside an enabled Stop is a live foreign
    // generation; our own turn has not clicked yet.)
    const snapNow = snapshot()
    // H65-8 atomic leg: a composer duplicated after the entry
    // guard makes the attachment reading below unproven (0), so
    // Send/New Chat refuse instead of sending or destroying a
    // possibly foreign draft/attachment.
    if (snapNow.composer.count !== 1)
      return { ok: false, what: action,
        count: snapNow.composer.count, composerAmbiguous: true }
    if ((snapNow.composer.attachmentCount ?? 0) > 0)
      return { ok: false, what: action, count: 1,
        foreignAttachment: true }
    if (snapNow.generatingText
      || (snapNow.stop.count >= 1 && snapNow.stop.enabled))
      return { ok: false, what: action, count: 1, busy: true }
    // H68-4 atomic draft + identity re-proof in the same evaluate
    // as the click: the busy/attachment/count proof above never
    // compared the held draft, so a draft swapped after the
    // driver's surface proof was sent by Send or destroyed by
    // New Chat, and a foreign composer holding the same text
    // passed as ours. The driver always passes the exact proven
    // draft (the prompt for Send, the proven-empty value for
    // New Chat) and the proven composer key; any drift refuses
    // before the click, preserving the held draft. Only editor
    // artifacts are normalized (CRLF, trailing whitespace,
    // matching the fill read-back gate).
    const normalizeHeldDraft = (text) => String(text ?? "")
      .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
    if (typeof arg.expectedDraft === "string"
        && normalizeHeldDraft(snapNow.composer.value)
          !== normalizeHeldDraft(arg.expectedDraft))
      return { ok: false, what: action, count: 1,
        draftDrift: true }
    if (typeof arg.expectedComposerKey === "string"
        && arg.expectedComposerKey
        && snapNow.composerKey !== arg.expectedComposerKey)
      return { ok: false, what: action, count: 1,
        composerIdentityDrift: true }
    return action === "clickNewChat"
      ? clickUnique(newChats(), "newChat")
      : clickUnique(sendButtons(), "send")
  }
  if (action === "clickModeOption" || action === "clickModalityOption") {
    const kind = action === "clickModeOption" ? "mode" : "modality"
    const roles = kind === "mode" ? ["option"] : ["button"]
    // R8: the click searches the same trigger-scoped containers
    // the snapshot reads; a foreign dialog never receives it.
    const containers = optionContainers(kind)
    const matches = []
    for (const container of containers)
      for (const el of container.querySelectorAll("*")) {
        if (!visible(el) || !roles.includes(roleOf(el))) continue
        const name = nameOf(el)
        if (name === arg.title || name.startsWith(`${arg.title} `))
          matches.push(el)
      }
    return clickUnique(matches, `${kind}Option:${arg.title}`)
  }
  if (action === "clickFilter") {
    const dialog = pickerDialog()[0]
    if (!dialog) return { ok: false, what: "pickerDialog", count: 0 }
    const matches = [...dialog.querySelectorAll("*")].filter((el) =>
      visible(el) && ["button", "tab", "radio"].includes(roleOf(el))
      && (nameOf(el) === arg.name
        || nameOf(el).startsWith(`${arg.name} (`)
        || nameOf(el).startsWith(`${arg.name} `)))
    return clickUnique(matches, `pickerFilter:${arg.name}`)
  }
  if (action === "clickPickerRow") {
    const dialog = pickerDialog()[0]
    if (!dialog) return { ok: false, what: "pickerDialog", count: 0 }
    const canonical = (raw) => {
      if (typeof raw !== "string" || raw.length > 1024)
        return clean(raw).slice(0, 1024)
      // Mirror canonicalArenaModelLabel (H79-10): only a known
      // vendor prefix drops; unknown prefix / variant suffix
      // words stay, so "Clone GPT-5" never satisfies "GPT-5".
      return canonicalLabel(raw)
    }
    const matches = [...dialog.querySelectorAll("*")].filter((el) => {
      if (!visible(el) || roleOf(el) !== "option") return false
      const raw = nameOf(el)
      // Exact/canonical only, mirroring arenaLabelMatches: a
      // variant row ("Claude Sonnet 4.5") must never satisfy a
      // selection for its prefix label ("Claude Sonnet").
      return raw === arg.label || canonical(raw) === arg.label
    })
    return clickUnique(matches, `pickerRow:${arg.label}`)
  }
  if (action === "setSearch" || action === "fillComposer") {
    const targets = action === "setSearch"
      ? byRoleName(["combobox", "textbox"], ["Search models"],
        pickerDialog()[0] ?? document)
      : composers()
    if (targets.length !== 1)
      return { ok: false, what: action, count: targets.length }
    const el = targets[0]
    if (action === "fillComposer") {
      // H58-4 atomic attachment re-proof in the same evaluate as
      // the fill: an attachment that appeared after the driver's
      // entry guard must never ride along with the prompt.
      if ((snapshot().composer.attachmentCount ?? 0) > 0)
        return { ok: false, what: action, count: 1,
          foreignAttachment: true }
      // H52-1 atomic draft re-proof in the same evaluate as the
      // fill: a foreign draft that appeared after the driver's
      // guard (user typing during selection/validation) is never
      // overwritten. Only an empty composer, the exact prompt, or
      // a caller-proven expected draft may be replaced.
      const normalizeDraft = (text) => String(text ?? "")
        .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
      const heldDraft = String(composerValue(el) ?? "")
      if (heldDraft.trim()
        && normalizeDraft(heldDraft) !== normalizeDraft(arg.text)
        && !(arg.expectedDrafts ?? []).some((draft) =>
          normalizeDraft(draft) === normalizeDraft(heldDraft)))
        return { ok: false, what: action, count: 1,
          foreignDraft: true }
    }
    // H55-1: late fill/search evaluate past its bound never edits.
    if (staleMutation())
      return { ok: false, what: action, count: 1, stale: true }
    el.focus()
    if (el.isContentEditable) {
      el.textContent = arg.text
    } else {
      const proto = el.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
      if (setter) setter.call(el, arg.text)
      else el.value = arg.text
    }
    el.dispatchEvent(new InputEvent("input",
      { bubbles: true, inputType: "insertText", data: arg.text }))
    el.dispatchEvent(new Event("change", { bubbles: true }))
    return { ok: true, what: action, count: 1,
      value: String(composerValue(el)) }
  }
  if (action === "scrollPicker") {
    const dialog = pickerDialog()[0]
    if (!dialog) return { ok: false, what: "pickerDialog", count: 0 }
    const options = [...dialog.querySelectorAll("*")].filter((el) =>
      visible(el) && roleOf(el) === "option")
    const scroller = pickerScroller(options)
    if (!scroller) return { ok: true, what: "scrollPicker",
      scrollable: false, scrollerDetected: false, atBottom: false,
      atTop: false, moved: false }
    if (staleMutation())
      return { ok: false, what: "scrollPicker", count: 1, stale: true }
    const before = scroller.scrollTop
    scroller.scrollTop = arg.toTop ? 0
      : arg.direction === "up"
        ? Math.max(0, before - scroller.clientHeight)
        : Math.min(scroller.scrollHeight,
          before + scroller.clientHeight)
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }))
    return { ok: true, what: "scrollPicker",
      scrollable: scroller.scrollHeight > scroller.clientHeight + 4,
      scrollerDetected: true,
      moved: scroller.scrollTop !== before,
      atTop: scroller.scrollTop <= 4,
      atBottom: scroller.scrollTop + scroller.clientHeight
        >= scroller.scrollHeight - 4 }
  }
  return { ok: false, what: action, count: 0 }
}

// ---- driver ---------------------------------------------------------
const SECTION_BY_ID = freeze({
  text: freeze({ id: "text", modality: "Text", filter: "Text" }),
  code: freeze({ id: "code", modality: "Code", filter: "Code" }),
  search: freeze({ id: "search", modality: "Web Search", filter: "Search" }),
  image: freeze({ id: "image", modality: "Image", filter: "Image" }),
  video: freeze({ id: "video", modality: "Video", filter: null }),
  auto: freeze({ id: "auto", modality: "Auto", filter: null })
})
const MODALITY_TO_SECTION = freeze(Object.fromEntries(
  Object.values(SECTION_BY_ID).map((s) => [s.modality, s.id])))

// Picker rows are bounded evidence (mirrors the switcher picker
// bound): a catalogue past this is unadvertisable, never collected
// unbounded from a hostile or drifted page.
const MAX_PICKER_ROWS = 512

export class ArenaCandidateDriver {
  #resolvePage; #onEvent; #profileSeed = null; #context = null
  // Exact picker search query this driver itself set during exact
  // selection. Only that query may be cleared by a later collect;
  // any other prefilled search stays fail-closed.
  #ownSearchQuery = null
  // A1: one driver instance is shared across profiles/turns by
  // the runtime, and its profile/context/search state is mutable.
  // Rebinding that state while an operation is in flight silently
  // re-attributed the running turn to another profile/model, so a
  // differing rebind during an operation fails closed instead.
  #activeOps = 0
  candidate = true
  status = ARENA_CANDIDATE_STATUS
  constructor({ resolvePage = null, onEvent = null } = {}) {
    this.#resolvePage = resolvePage
    this.#onEvent = onEvent
  }
  // Profile binding: only a hash of the isolated profile identity
  // ever crosses into observations/checkpoints, never the raw id.
  bindProfile(profile) {
    const seed = typeof profile === "string" && profile
      ? profile : null
    if (this.#activeOps > 0 && seed !== this.#profileSeed)
      throw arenaCandidateError("BROWSER_ARENA_PROFILE_CONFLICT",
        "Arena driver profile cannot be rebound while an operation is in flight; the running operation keeps its bound profile and nothing was dispatched under the new profile",
        { notDispatched: true, innerStage: "arena-profile-binding",
          nextStep: "wait for the running Arena operation to finish, then retry deliberately; nothing was dispatched" })
    if (seed !== this.#profileSeed) {
      // Driver-owned picker search state belongs to the old
      // profile's page; never clear another profile's search.
      this.#ownSearchQuery = null
      if (this.#context?.profile
          && this.#context.profile !== seed)
        this.#context = null
    }
    this.#profileSeed = seed
    return this
  }
  async #tracked(step) {
    this.#activeOps++
    try { return await step() }
    finally { this.#activeOps-- }
  }
  // Dispatch context bound by the runtime before switch/guard:
  // which exact catalogue label this turn will dispatch, and whether
  // it is a fresh start (picker selection may be ensured) or a
  // continuation (routed model attribution is the identity, the
  // mention selection is never changed).
  bindContext(context = null) {
    const next = context && typeof context === "object"
      ? freeze({ section: context.section ?? null,
        modelLabel: context.modelLabel ?? null,
        freshStart: context.freshStart === true,
        profile: context.profile ?? null }) : null
    const same = JSON.stringify(next) === JSON.stringify(this.#context)
    if (this.#activeOps > 0 && !same)
      throw arenaCandidateError("BROWSER_ARENA_PROFILE_CONFLICT",
        "Arena driver dispatch context cannot be rebound while an operation is in flight; the running operation keeps its bound section/model/profile and nothing was dispatched under the new context",
        { notDispatched: true, innerStage: "arena-profile-binding",
          nextStep: "wait for the running Arena operation to finish, then retry deliberately; nothing was dispatched" })
    this.#context = next
    if (this.#context?.profile) this.bindProfile(this.#context.profile)
    return this
  }
  accountFingerprint() {
    return this.#profileSeed
      ? `arena-account-${digest(`arena-candidate:${this.#profileSeed}`)}`
      : null
  }
  #emit(step, fields = {}) {
    try { this.#onEvent?.(step, fields) } catch { /* monitor best-effort */ }
  }
  async #page(explicit = null) {
    const page = explicit ?? await this.#resolvePage?.()
    if (!page || page.isClosed?.())
      throw arenaCandidateError("BROWSER_MAPPING_REQUIRED",
        "Arena candidate driver has no signed-in page to validate; "
        + "sign in manually in the isolated browser, then retry; "
        + "nothing was dispatched", { notDispatched: true })
    assertArenaOrigin(page, "page resolution")
    return page
  }
  async #dom(page, action, arg = {}) {
    // Every evaluate is bounded: a stuck page can never hang the
    // driver past the per-evaluate cap, the turn deadline's
    // remaining budget, or an abort. Late settlements are
    // swallowed; the timeout verdict stands.
    // H65-1: re-prove the origin immediately before this evaluate;
    // a tab that navigated off arena.ai since the last snapshot
    // receives no read, click or fill from this step.
    assertArenaOrigin(page, action)
    const ctx = turnContext.getStore()
    const mutating = action !== "snapshot"
    // H68-2: an already-aborted signal refuses before the
    // evaluate is even scheduled, with the exact stage and
    // not-dispatched proof (a claimed Send that was never handed
    // to the page provably did not dispatch).
    if (ctx?.signal?.aborted)
      throw arenaAbortError(ctx, action)
    const remaining = ctx?.deadline
      ? ctx.deadline.remainingMs() : Infinity
    const capMs = Math.min(DOM_EVALUATE_CAP_MS, remaining)
    if (!(capMs > 0)) {
      if (ctx?.deadline?.expired?.())
        throw ctx.deadline.timeoutError("arena-evaluate",
          { dispatched: ctx.dispatched === true
            && action !== "clickSend" })
      throw arenaCandidateError("BROWSER_UI_TIMEOUT",
        "Arena page evaluate had no remaining budget; nothing further was clicked or dispatched by this read",
        { notDispatched: ctx?.dispatched !== true
            || action === "clickSend",
          innerStage: arenaDomStage(action),
          nextStep: "check the Arena tab is responsive, then retry deliberately; nothing was dispatched" })
    }
    let timer = null, onAbort = null
    // H55-1: mutating actions carry this bound into the page, so an
    // evaluate that only runs after the timeout verdict below
    // refuses instead of clicking/filling late.
    // H68-2: under an abort signal a mutating evaluate also
    // carries a page-side gate id: arenaDom registers and waits
    // for the driver's release, so an abort during the wait
    // cancels the gate instead of leaving a queued evaluate to
    // click/fill after the cancellation verdict. Without a signal
    // there is no abort to honour and the evaluate runs ungated,
    // exactly as before.
    const gateId = mutating && ctx?.signal
      ? `arena-gate-${++arenaGateSequence}-${Date.now()}` : null
    const mutateDeadlineEpochMs = Date.now() + capMs
    const pageArg = mutating
      ? { ...arg, __mutateDeadlineEpochMs: mutateDeadlineEpochMs,
          ...(gateId ? { __gateId: gateId } : {}) }
      : arg
    let handedOff = false, gateReleased = false, settled = false
    const evaluate = Promise.resolve().then(() => {
      // H68-2 deferred re-check immediately before mutation: an
      // abort or deadline expiry landing between scheduling and
      // this callback must never hand the click/fill to the page.
      if (ctx?.signal?.aborted)
        throw arenaAbortError(ctx, action)
      if (mutating && (ctx?.deadline?.expired?.()
          || Date.now() > mutateDeadlineEpochMs))
        throw arenaCandidateError("BROWSER_UI_TIMEOUT",
          `Arena page evaluate (${action}) only ran after its bound and was refused before any click or edit, so nothing was clicked, filled or dispatched late; the page is stuck or drifted`,
          { notDispatched: ctx?.dispatched !== true
              || action === "clickSend",
            clickNotDelivered: true,
            innerStage: arenaDomStage(action),
            nextStep: "check the Arena tab is responsive, then retry deliberately; the stale step made no click or edit" })
      assertArenaOrigin(page, action)
      handedOff = true
      return page.evaluate(arenaDom, { action, arg: pageArg })
    })
    evaluate.then(() => { settled = true },
      () => { settled = true })
    evaluate.catch(() => { /* late rejection after bound */ })
    const gateEvaluate = (gateAction) => {
      // Gate control evaluates ride the same origin proof; a tab
      // that left arena.ai receives no gate signal either (the
      // gated evaluate died with its context, and its deadline
      // refuses any survivor).
      try { assertArenaOrigin(page, gateAction) }
      catch { return Promise.resolve(null) }
      try {
        return Promise.resolve(page.evaluate(arenaDom,
          { action: gateAction, arg: { __gateId: gateId } }))
          .catch(() => null)
      } catch { return Promise.resolve(null) }
    }
    if (gateId) {
      // Release only once the gated evaluate has registered
      // page-side and the abort/deadline re-check still passes
      // immediately before release. A fast evaluate settles
      // before the first poll and pays no extra evaluate; a stuck
      // page never registers, the release is never sent, and the
      // page-side deadline refuses the queued mutation.
      void (async () => {
        while (!settled && !gateReleased) {
          await delay(10)
          if (settled || gateReleased) return
          if (ctx.signal.aborted
              || Date.now() > mutateDeadlineEpochMs) {
            await gateEvaluate("__arenaGateCancel")
            return
          }
          const poll = await gateEvaluate("__arenaGatePoll")
          if (settled || gateReleased) return
          if (poll?.registered) {
            if (ctx.signal.aborted
                || Date.now() > mutateDeadlineEpochMs) {
              await gateEvaluate("__arenaGateCancel")
              return
            }
            gateReleased = true
            await gateEvaluate("__arenaGateRelease")
            return
          }
        }
      })().catch(() => { /* gate loop is best-effort */ })
    }
    try {
      const result = await Promise.race([
        evaluate,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            // H68-2: a timeout before the gate release cancels
            // the gate, so the queued evaluate cannot mutate
            // after the not-dispatched timeout verdict either.
            if (gateId && !gateReleased)
              void gateEvaluate("__arenaGateCancel")
            // A2: a mutating evaluate already handed off (ungated,
            // or gate-released) may land its click/edit inside
            // the bound even though its reply timed out; only a
            // never-released gate or a never-handed-off evaluate
            // proves no mutation. The page-side deadline refuses
            // any click/edit that would start after the bound.
            const mayHaveLanded = mutating && handedOff
              && (!gateId || gateReleased)
            reject(arenaCandidateError(
            "BROWSER_UI_TIMEOUT",
            `Arena page evaluate (${action}) exceeded its ${Math.round(capMs)}ms bound; the page is stuck or drifted and this step did not complete${mutating ? ", and the page-side deadline refuses any late click or edit from it" : ""}${mayHaveLanded ? "; the step had already been released to the page, so its click or edit may have landed inside the bound" : ""}`,
            { notDispatched: ctx?.dispatched !== true
                || Boolean(gateId && !gateReleased),
              clickNotDelivered: !mayHaveLanded,
              ...(mayHaveLanded
                ? { mutationMayHaveLanded: true } : {}),
              innerStage: arenaDomStage(action),
              nextStep: ctx?.dispatched === true
                  && !(gateId && !gateReleased)
                ? "check the Arena tab/thread before any resend; this turn may already be dispatched"
                : mayHaveLanded
                  ? "check the Arena tab composer/dialog/selection state yourself, then retry deliberately; this turn was not dispatched but the timed-out step may have landed"
                  : "check the Arena tab is responsive, then retry deliberately; nothing was dispatched" }))
          }, capMs)
          // No unref: this timer is the awaited bound itself. With
          // an unref'd timer and a page evaluate that never
          // settles, nothing else may hold the event loop (no
          // browser handle in a stuck-page host), so the process
          // drains with the turn promise still pending instead of
          // rejecting at the bound (CI files-3/3 cancelled tests).
          // The timer is cleared on settle, so a ref'd bound can
          // delay exit by at most capMs for an abandoned turn.
          if (ctx?.signal) {
            onAbort = () => {
              // H68-2: abort before the gate release cancels the
              // gate (provably no click/fill, not-dispatched);
              // abort after release, or after an ungated
              // handoff, may already have landed and is stamped
              // exactly that way, never as a clean cancellation.
              const mayHaveLanded = mutating && handedOff
                && (!gateId || gateReleased)
              if (gateId && !gateReleased)
                void gateEvaluate("__arenaGateCancel")
              reject(arenaAbortError(ctx, action,
                { mutationMayHaveLanded: mayHaveLanded }))
            }
            if (ctx.signal.aborted) onAbort()
            else ctx.signal.addEventListener?.("abort", onAbort,
              { once: true })
          }
        })
      ])
      // H65-1 page-side leg: navigation landed between the
      // driver-side proof above and the evaluate running; arenaDom
      // refused atomically in-page, surfaced as the exact verdict.
      if (result?.foreignOrigin) throw arenaOriginError(action)
      if (result?.cancelled)
        throw arenaAbortError(ctx, action)
      return result
    } catch (error) {
      // Pre-dispatch stamp completeness (D35-12/H42-8): a raw
      // page-evaluate rejection (navigation context destroyed,
      // page crash, DOM throw) escaped with no notDispatched
      // stamp and its extra fields dropped, so callers could
      // not tell a proven non-dispatch from an uncertain turn.
      // Stamp the exact truth here, preserving any code/stage/
      // flags the error already carries: a Send evaluate that
      // was handed off may have landed (notDispatched:false);
      // every other pre-dispatch step provably did not dispatch
      // this turn, with mutationMayHaveLanded naming a lesser
      // click/edit that may have landed inside the bound.
      if (error && typeof error === "object"
          && error.notDispatched === undefined) {
        const mayHaveLanded = mutating && handedOff
          && (!gateId || gateReleased)
        const notDispatched = !(ctx?.dispatched === true)
          && !(action === "clickSend" && mayHaveLanded)
        try {
          Object.defineProperties(error, {
            notDispatched: { value: notDispatched,
              configurable: true },
            ...(error.innerStage ? {} : { innerStage: {
              value: arenaDomStage(action), configurable: true } }),
            ...(error.nextStep ? {} : { nextStep: {
              value: notDispatched
                ? "check the Arena tab yourself, then retry deliberately; this turn was not dispatched"
                : "check the Arena tab/thread for the dispatched turn first; do not resend it",
              configurable: true } }),
            ...(mayHaveLanded && !error.mutationMayHaveLanded
              ? { mutationMayHaveLanded: { value: true,
                  configurable: true } } : {}),
            ...(error.clickNotDelivered === undefined
              ? { clickNotDelivered: { value: !mayHaveLanded,
                  configurable: true } } : {})
          })
        } catch { /* frozen error keeps its exact shape */ }
      }
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) ctx?.signal?.removeEventListener?.("abort", onAbort)
    }
  }
  // H83-12: a delay abort is a precise verdict (exact stage,
  // not-dispatched truth, next step), never the raw signal reason
  // the monitor cannot classify.
  // H42-9: a raw signal.throwIfAborted() escaped as the bare
  // AbortError reason with no dispatch truth, stage or next
  // step, and post-dispatch waits swallowed it to the deadline.
  // Every abort check in the turn path stamps the exact arena
  // verdict for its stage instead.
  #throwIfAborted(ctx, stage) {
    if (ctx?.signal?.aborted)
      throw arenaAbortError(ctx, "snapshot", { stage })
  }
  async #delayBounded(ms, action, stage = null) {
    const ctx = turnContext.getStore()
    try { await delay(ms, ctx?.signal) }
    catch {
      throw arenaAbortError(ctx ?? { signal: null, dispatched: false },
        action, stage ? { stage } : {})
    }
    if (ctx?.deadline?.expired())
      throw arenaDeadlineError(ctx.deadline,
        stage ?? arenaDomStage(action), ctx.dispatched === true)
  }
  // Bounded settle poll replacing fixed 180-300ms single-sample
  // waits: a slow render (menu/picker/filter/composer state
  // landing after the fixed delay) used to read as layout drift
  // or a wrong section on the one sample taken. Poll the DOM
  // snapshot until the predicate holds or the bound expires, and
  // return the last snapshot either way — the caller's existing
  // exact error then decides, with the same code and innerStage
  // as before. The first sample is immediate, so an already-
  // settled page pays no delay. Each sample still rides #dom's
  // evaluate cap and the turn deadline; an abort rejects via
  // delay's signal. A predicate that throws on a partial snapshot
  // shape counts as not settled, never as success.
  async #settleSnapshot(page, predicate,
    { timeoutMs = 3_000,
      signal = turnContext.getStore()?.signal ?? null } = {}) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const snap = await this.#dom(page, "snapshot")
      let settled = false
      try { settled = predicate(snap) === true } catch {}
      if (settled || Date.now() >= deadline) return snap
      try {
        await delay(Math.min(100, Math.max(1, deadline - Date.now())),
          signal)
      } catch {
        const ctx = turnContext.getStore()
        throw arenaAbortError(
          ctx ?? { signal, dispatched: false }, "snapshot")
      }
    }
  }
  // After a picker-row click the selection may register late (or
  // the picker may close on select): settle until either proof is
  // visible before dialogs close and the verify collect re-proves
  // the exact selected row. Timeout is not an error here — the
  // verify collect's identity-drift verdict decides, as before.
  async #settleSelection(page, label) {
    await this.#settleSnapshot(page, (s) => !s.picker
      || (s.picker.rows ?? []).some((row) => row.selected
        && arenaLabelMatches(row.rawName, label)))
      .catch((error) => {
        // H83-12: an abort/deadline verdict is never swallowed as
        // a settle miss; only a transient read failure defers to
        // the verify collect's identity verdict.
        if (turnContext.getStore()?.signal?.aborted
          || error?.code === "BROWSER_CANCELLED"
          || error?.hostTurnTimeout) throw error
        return null
      })
  }
  async snapshot(page = null, { knownLabels = [], echoPrompt = null } = {}) {
    const target = await this.#page(page)
    // The bound context label is a proven model label for first-line
    // stripping; unbound pretty names are never guessed.
    const labels = [...knownLabels,
      ...(this.#context?.modelLabel ? [this.#context.modelLabel] : [])]
    const snap = await this.#dom(target, "snapshot",
      { knownLabels: labels,
        ...(typeof echoPrompt === "string" && echoPrompt
          ? { echoPrompt } : {}) })
    // Unknown is a stop, never proven absent: a probe failure reads
    // as challenge present so dispatch gates fail closed.
    const ctx = turnContext.getStore()
    const remaining = ctx?.deadline
      ? ctx.deadline.remainingMs() : 1500
    // H65-1: the challenge probe evaluates in the page too; never
    // run it on a tab that left arena.ai after the snapshot.
    assertArenaOrigin(target, "challenge probe")
    snap.challenge = remaining > 0
      ? await hasVisibleChallenge(target,
        { timeoutMs: Math.min(1500, remaining) }).catch(() => true)
      : true
    // H55-7: never serve an under-count as proven. An ambiguous
    // Like scope means the true answer count is unknown, so every
    // count/identity/completion decision on this snapshot would be
    // deciding on a wrong number; fail closed with the exact stage.
    if (Number.isInteger(snap.answersAmbiguous)
        && snap.answersAmbiguous > 0)
      throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
        `Arena answer scope is ambiguous: ${snap.answersAmbiguous} Like control(s) have no unique Like/Dislike/Copy answer container, so the answer count (${snap.answers?.length ?? 0} proven) is an under-count and is not served as proven`,
        { notDispatched: ctx?.dispatched !== true,
          innerStage: "answer-count",
          nextStep: ctx?.dispatched === true
            ? "check the Arena tab/thread and reconcile this turn before any resend; the answer count could not be proven"
            : "check the Arena tab/thread layout, then retry deliberately; nothing was dispatched" })
    return snap
  }
  async #click(page, action, arg, what) {
    const result = await this.#dom(page, action, arg)
    if (!result?.ok) {
      if (result?.composerAmbiguous)
        throw arenaComposerAmbiguousError(what, result.count ?? 0)
      if (result?.foreignAttachment)
        throw arenaAttachmentError(what)
      if (result?.busy) throw arenaBusyError(what)
      if (result?.draftDrift)
        throw arenaDraftDriftError(action)
      if (result?.composerIdentityDrift)
        throw arenaComposerIdentityError(action)
      if (result?.stale) throw staleMutationError(what)
      if (result?.obstructed)
        throw arenaCandidateError("BROWSER_CONTROL_OBSTRUCTED",
          `Arena candidate control ${what} is obstructed/clipped/inert (${result.reason ?? "obstructed"}); resolve the website overlay manually, no forced click and nothing was dispatched`,
          { notDispatched: true })
      if (result?.disabled)
        throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
          `Arena candidate control ${what} is disabled/locked; nothing was dispatched`,
          { notDispatched: true })
      throw ambiguous(what, result?.count ?? 0)
    }
    return result
  }
  // H83-12: standalone freshChat/selectExact/discoverCatalogue/
  // activateSection used to accept no signal or deadline at all,
  // so a caller abort or host budget could not stop their clicks,
  // scroll windows or settle delays (only sendTurn's nested calls
  // inherited the turn context). They now accept {signal,
  // deadline, timeoutMs} and run inside the same turn context
  // #dom/#closeDialogs already honour: mutating evaluates are
  // gate-cancelled on abort, every evaluate is capped by the
  // remaining budget, and delays reject on abort. Inside an
  // existing turn (sendTurn) the parent context already bounds
  // the work and stays authoritative; a separately supplied
  // signal/deadline is still checked at entry so an already-dead
  // caller never starts clicks.
  async #withCallerBounds({ signal = null, deadline = null,
    timeoutMs = null } = {}, stage, step) {
    const existing = turnContext.getStore()
    const validDeadline = deadline
      && typeof deadline.remainingMs === "function"
      && typeof deadline.expired === "function"
      && typeof deadline.timeoutError === "function"
      ? deadline : null
    if (existing) {
      if (signal?.aborted)
        throw arenaAbortError({ signal, dispatched: existing.dispatched },
          "snapshot", { stage })
      if (validDeadline?.expired())
        throw arenaDeadlineError(validDeadline, stage,
          existing.dispatched === true)
      return this.#tracked(step)
    }
    const bounds = arenaObservationBounds(
      timeoutMs === null ? {} : { timeoutMs })
    const ctx = { signal: signal ?? null,
      deadline: validDeadline
        ?? (timeoutMs === null ? null
          : createHostTurnDeadline({ timeoutMs: bounds.timeoutMs,
              captchaWaitMs: bounds.captchaWaitMs })),
      dispatched: false, captchaPause: false,
      onChallenge: null, onDispatch: null,
      challengeActive: false, endChallenge: null }
    if (ctx.signal?.aborted)
      throw arenaAbortError(ctx, "snapshot", { stage })
    if (ctx.deadline?.expired())
      throw arenaDeadlineError(ctx.deadline, stage, false)
    return this.#tracked(() => turnContext.run(ctx, step))
  }
  async #closeDialogs(page) {
    // H55-3: Escape is only for the driver's own picker/mode/
    // modality dialogs. It must never be sent while a Terms,
    // challenge or login gate is showing (Escape could dismiss the
    // gate the human must decide), and the press itself is bounded
    // by deadline/abort instead of hanging cleanup forever.
    const ctx = turnContext.getStore()
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = await this.#dom(page, "snapshot")
      const open = snap.picker || snap.modeOptions.length
        || snap.modalityOptions.length
      if (!open) return
      if (snap.termsDialog)
        throw arenaCandidateError(
          "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
          "Arena Terms dialog is showing beside an open candidate dialog; Escape was not sent over the Terms gate and nothing was dispatched",
          { notDispatched: true, humanChoiceRequired: true,
            innerStage: "gate-terms",
            nextStep: "make the Arena Terms choice yourself in the browser window, then retry; Terms are never accepted or dismissed automatically" })
      if (snap.loginCount > 0)
        throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
          "Arena sign-in controls are showing beside an open candidate dialog; Escape was not sent over the login gate and nothing was dispatched",
          { notDispatched: true, innerStage: "gate-login",
            nextStep: "sign in manually in the Arena tab, then retry; nothing was dispatched" })
      const remaining = ctx?.deadline
        ? ctx.deadline.remainingMs() : 1500
      assertArenaOrigin(page, "challenge probe")
      const challenge = remaining > 0
        ? await hasVisibleChallenge(page,
          { timeoutMs: Math.min(1500, remaining) }).catch(() => true)
        : true
      if (challenge)
        throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
          "Arena challenge is showing or could not be proven absent beside an open candidate dialog; Escape was not sent over the challenge gate and nothing was dispatched",
          { notDispatched: true, challengeWaiting: true,
            innerStage: "gate-challenge",
            nextStep: "solve the challenge yourself in the Arena tab, then retry; nothing was dispatched" })
      const pressBoundMs = Math.max(1, Math.min(2_000,
        ctx?.deadline ? ctx.deadline.remainingMs() : 2_000))
      let pressTimer = null, onAbort = null
      // H65-1: Escape is a keystroke into the tab; re-prove the
      // origin immediately before pressing it.
      assertArenaOrigin(page, "Escape press")
      const press = Promise.resolve().then(() => {
        // H68-2 deferred re-check: an abort/deadline expiry or
        // navigation landing between scheduling and this callback
        // must never send the keystroke late.
        if (ctx?.signal?.aborted)
          throw arenaAbortError(ctx, "escapePress")
        if (ctx?.deadline?.expired?.())
          throw arenaCandidateError("BROWSER_UI_TIMEOUT",
            "Arena Escape press only ran after its bound and was refused before the keystroke; the dialog close is unproven",
            { notDispatched: ctx?.dispatched !== true,
              clickNotDelivered: true,
              innerStage: "arena-picker-close",
              nextStep: "check the Arena tab and close the picker/dialog manually, then retry; nothing was dispatched" })
        assertArenaOrigin(page, "Escape press")
        return page.keyboard.press("Escape")
      })
      press.catch(() => { /* late rejection after bound */ })
      try {
        await Promise.race([
          press.catch(() => {}),
          new Promise((_, reject) => {
            pressTimer = setTimeout(() => reject(arenaCandidateError(
              "BROWSER_UI_TIMEOUT",
              `Arena Escape press to close the candidate dialog exceeded its ${Math.round(pressBoundMs)}ms bound; the page is stuck or drifted and the dialog close is unproven`,
              { notDispatched: ctx?.dispatched !== true,
                clickNotDelivered: false, mutationMayHaveLanded: true,
                innerStage: "arena-picker-close",
                nextStep: ctx?.dispatched === true
                  ? "check the Arena tab/thread for the dispatched turn first; do not resend it"
                  : "check the Arena tab and close the picker/dialog manually, then retry; nothing was dispatched" })),
              pressBoundMs)
            if (ctx?.signal) {
              // A2: an abort during the Escape press is the exact
              // arena verdict, never the raw signal reason with
              // no dispatch truth or stage.
              onAbort = () => reject(arenaAbortError(ctx,
                "escapePress", { mutationMayHaveLanded: true }))
              if (ctx.signal.aborted) onAbort()
              else ctx.signal.addEventListener?.("abort", onAbort,
                { once: true })
            }
          })
        ])
      } finally {
        if (pressTimer) clearTimeout(pressTimer)
        if (onAbort)
          ctx?.signal?.removeEventListener?.("abort", onAbort)
      }
      await this.#delayBounded(120, "escapePress")
    }
    const snap = await this.#dom(page, "snapshot")
    if (snap.picker || snap.modeOptions.length
      || snap.modalityOptions.length)
      throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
        "Arena candidate dialog did not close after bounded Escape presses; failing closed, nothing was dispatched",
        { notDispatched: true, innerStage: "arena-picker-close",
          nextStep: "close the Arena picker/dialog manually in the tab, then retry; nothing was dispatched" })
  }
  // Run a dialog-mutating step and always close what it opened: a
  // throw mid-observation/selection must not leave picker/mode/
  // modality dialogs (or a narrowed picker) behind to wedge the
  // next discovery. Cleanup failure never masks the original error;
  // on success it propagates, since an unclosed dialog is drift.
  async #withDialogCleanup(page, step) {
    let result
    try { result = await step() }
    catch (error) {
      await this.#closeDialogs(page).catch(() => {})
      throw error
    }
    await this.#closeDialogs(page)
    return result
  }
  // Clear only the search query this driver itself set. Best
  // effort: if the picker already closed, the query stays recorded
  // so the next collect clears it on reopen instead of wedging.
  async #clearOwnSearch(page) {
    if (!this.#ownSearchQuery) return
    const cleared = await this.#dom(page, "setSearch", { text: "" })
      .catch(() => null)
    if (cleared?.ok) {
      const snap = await this.#settleSnapshot(page,
        (s) => Boolean(s.picker && !s.picker.searchValue),
        { timeoutMs: 1_500 }).catch(() => null)
      if (snap?.picker && !snap.picker.searchValue)
        this.#ownSearchQuery = null
    }
  }
  // Validate every required locator uniquely on the current page.
  // This is the enable gate: dispatch/discovery proceed only when it
  // returns enabled:true for the exact section (and, in the draft
  // phase, the Send message control).
  async validate(page = null, { section = null, phase = "idle",
    expectedAnswers = null } = {}) {
    const target = await this.#page(page)
    const snap = await this.snapshot(target)
    const failures = []
    const need = (name, ok) => { if (!ok) failures.push(name) }
    need("modeTrigger", snap.mode.count === 1 && snap.mode.current === "Chat")
    need("modalityTrigger", snap.modality.count === 1
      && Boolean(snap.modality.current)
      && (!section || MODALITY_TO_SECTION[snap.modality.current] === section))
    need("modelTrigger", snap.modelTrigger.count === 1)
    need("composer", snap.composer.count === 1 && snap.composer.editable)
    need("newChat", snap.newChat.count === 1)
    if (phase === "draft")
      need("send", snap.send.count === 1 && snap.send.enabled)
    if (expectedAnswers !== null)
      need("answers", snap.answers.length === expectedAnswers)
    need("termsDialogAbsent", !snap.termsDialog)
    need("challengeAbsent", !snap.challenge)
    need("loginAbsent", snap.loginCount === 0)
    need("quotaAbsent", !snap.quotaGate)
    need("sideBySideAbsent", snap.mentions.length === 0)
    const verdict = freeze({ enabled: failures.length === 0,
      failures: freeze(failures), section,
      mode: snap.mode.current, modality: snap.modality.current,
      answers: snap.answers.length,
      status: ARENA_CANDIDATE_STATUS.status,
      liveChatVerified: false })
    this.#emit("arena-candidate-validate",
      { section, enabled: verdict.enabled, failures })
    return verdict
  }
  async #requireValid(page, options) {
    const verdict = await this.validate(page, options)
    if (!verdict.enabled) {
      // A named stop is never collapsed into a mapping failure:
      // challenge/Terms/quota/login keep their exact code and
      // human-action flags (classifyArenaStop priority order).
      const failures = verdict.failures
      if (failures.includes("challengeAbsent"))
        throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
          "Arena challenge is showing; solve it yourself in the browser window, nothing was dispatched",
          { notDispatched: true, challengeWaiting: true,
            innerStage: "gate-challenge",
            nextStep: "solve the challenge yourself in the Arena tab, then retry deliberately; nothing was dispatched" })
      if (failures.includes("termsDialogAbsent"))
        throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
          "Arena Terms dialog requires a human choice; never accepted automatically and nothing was dispatched",
          { notDispatched: true, humanChoiceRequired: true,
            innerStage: "gate-terms",
            nextStep: "make the Arena Terms choice yourself in the browser window, then retry deliberately; nothing was dispatched" })
      if (failures.includes("quotaAbsent"))
        throw arenaCandidateError("BROWSER_SITE_ERROR",
          "Arena quota/limit gate is showing; nothing was dispatched or resent",
          { notDispatched: true, quotaGate: "limit",
            innerStage: "gate-quota",
            nextStep: "wait for the Arena quota/limit gate to clear in the tab, then retry deliberately; nothing was dispatched" })
      if (failures.includes("loginAbsent"))
        throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
          "Arena sign-in is required; nothing was dispatched",
          { notDispatched: true, innerStage: "gate-login",
            nextStep: "sign in manually in the Arena tab, then retry deliberately; nothing was dispatched" })
      throw arenaCandidateError("BROWSER_MAPPING_REQUIRED",
        `Arena candidate locators did not validate uniquely on the current page (${verdict.failures.join(", ")}); failing closed with zero dispatch. Live plugin proof is pending owner sign-in.`,
        { notDispatched: true })
    }
    return verdict
  }
  // Open the Mention dialog and collect the complete picker for one
  // scope. Search must be empty (a narrowed catalogue proves
  // nothing), the pressed filter must be the scope filter, duplicate
  // canonical labels are ambiguous, and a virtualized list that
  // cannot be scrolled to a proven bottom is incomplete.
  async #openPicker(page) {
    let snap = await this.#dom(page, "snapshot")
    assertArenaHumanGateClear(snap, "picker opening")
    if (!snap.picker) {
      await this.#click(page, "clickModelTrigger", {}, "modelTrigger")
      snap = await this.#settleSnapshot(page, (s) => Boolean(s.picker))
    }
    if (!snap.picker || snap.picker.dialogCount !== 1
      || snap.picker.searchCount !== 1)
      throw ambiguous("pickerDialog/search", snap.picker?.dialogCount ?? 0)
    return snap
  }
  async #collectPicker(page, sectionId) {
    const section = SECTION_BY_ID[sectionId]
    let snap = await this.#openPicker(page)
    if (snap.picker.searchValue
        && snap.picker.searchValue === this.#ownSearchQuery) {
      // The driver's own exact-selection query persisted past a
      // closed picker: clear it and re-prove the search is empty
      // before collecting, instead of wedging every later
      // discovery on a query nobody else set.
      await this.#clearOwnSearch(page)
      snap = await this.#dom(page, "snapshot")
      if (!snap.picker)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          "Arena picker closed while clearing the driver search query; catalogue scope unproven, nothing was advertised or dispatched",
          { notDispatched: true })
    }
    if (snap.picker.searchValue)
      throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
        "Arena picker search is prefilled; the narrowed catalogue proves no complete scope, nothing was advertised or dispatched",
        { notDispatched: true })
    const pressed = snap.picker.filters.filter((f) => f.pressed)
    if (section.filter && !(pressed.length === 1
      && pressed[0].name === section.filter)) {
      const target = snap.picker.filters.find((f) => f.name === section.filter)
      if (!target || target.count !== 1 || target.disabled)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker filter ${section.filter} is not uniquely enabled (pressed: ${pressed.map((f) => f.name).join(",") || "none"}); catalogue scope unproven, nothing was dispatched`,
          { notDispatched: true })
      await this.#click(page, "clickFilter", { name: section.filter },
        `pickerFilter:${section.filter}`)
      snap = await this.#settleSnapshot(page, (s) => {
        const pressedNow = (s.picker?.filters ?? [])
          .filter((f) => f.pressed)
        return pressedNow.length === 1
          && pressedNow[0].name === section.filter
      })
      const nowPressed = (snap.picker?.filters ?? [])
        .filter((f) => f.pressed)
      if (!(nowPressed.length === 1
        && nowPressed[0].name === section.filter))
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          "Arena picker filter did not settle on the catalogue scope; nothing was advertised or dispatched",
          { notDispatched: true,
            innerStage: "arena-identity-picker-scope" })
    }
    // H83-11: the scope proven above (empty search, exact pressed
    // filter) was never re-proved per scroll window, so a filter/
    // search/mode/modality change mid-collection (site re-render,
    // human tab edit) unioned rows from a foreign scope into this
    // catalogue and could advertise/select them as this section's.
    // Every window below re-proves the exact scope before its rows
    // are unioned or any further scroll is clicked.
    const provenPressed = (snap.picker.filters ?? [])
      .filter((f) => f.pressed).map((f) => f.name).sort()
    // Collection walks downward only, so it must start at the
    // top: a picker reopened after a previous collection keeps
    // its bottom scroll position, and collecting from there
    // unioned only the bottom window yet proved "complete" at
    // the bottom, hiding every early row from selection.
    if (snap.picker.scroll?.scrollable
        && snap.picker.scroll.scrollTop > 4) {
      const scrolled = await this.#dom(page, "scrollPicker",
        { toTop: true })
      if (scrolled?.busy) throw arenaBusyError("picker catalogue collection")
      if (scrolled?.stale) throw staleMutationError("scrollPicker")
      if (!scrolled?.ok)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          "Arena picker could not be scrolled back to the top before catalogue collection; completeness is unproven, no partial catalogue is advertised and nothing was dispatched",
          { notDispatched: true })
      await this.#delayBounded(150, "scrollPicker")
    }
    const byLabel = new Map()
    let stableWindows = 0, complete = false, provenSetSize = 0
    let droppedRows = 0, scrollerDetected = false
    for (let window = 0; window < 32; window++) {
      snap = await this.#dom(page, "snapshot")
      if (!snap.picker) break
      assertArenaHumanGateClear(snap, "picker catalogue collection")
      if (snap.picker.dialogCount !== 1
          || snap.picker.searchCount !== 1)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker dialog/search stopped matching exactly one control during scroll window ${window + 1}; catalogue scope unproven, no partial catalogue is advertised and nothing was dispatched`,
          { notDispatched: true, innerStage: "arena-picker-dialog",
            nextStep: "check the Arena tab picker dialog yourself, then retry deliberately; nothing was advertised or dispatched" })
      if (snap.picker.searchValue)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker search became prefilled during scroll window ${window + 1}; the narrowed catalogue proves no complete ${sectionId} scope, no rows from this window were unioned and nothing was advertised or dispatched`,
          { notDispatched: true, innerStage: "arena-picker-search",
            nextStep: "clear the Arena picker search yourself in the tab, then retry deliberately; nothing was advertised or dispatched" })
      const windowPressed = (snap.picker.filters ?? [])
        .filter((f) => f.pressed).map((f) => f.name).sort()
      if (windowPressed.join("\u0000") !== provenPressed.join("\u0000"))
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker filter scope changed during scroll window ${window + 1} (proven pressed: ${provenPressed.join(",") || "none"}; now pressed: ${windowPressed.join(",") || "none"}); rows from a foreign scope are never unioned into the ${sectionId} catalogue and nothing was advertised or dispatched`,
          { notDispatched: true,
            innerStage: "arena-identity-picker-scope",
            nextStep: "check the Arena tab picker filter yourself, then retry deliberately; nothing was advertised or dispatched" })
      if ((snap.mode?.current && snap.mode.current !== "Chat")
          || (snap.modality?.current
            && snap.modality.current !== section.modality))
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena mode/modality scope changed during scroll window ${window + 1} (mode: ${snap.mode?.current ?? "unknown"}, modality: ${snap.modality?.current ?? "unknown"}, expected Chat/${section.modality}); rows from a foreign scope are never unioned into the ${sectionId} catalogue and nothing was advertised or dispatched`,
          { notDispatched: true,
            innerStage: "arena-identity-section",
            nextStep: "check the Arena tab mode/modality yourself, then retry deliberately; nothing was advertised or dispatched" })
      if (!Array.isArray(snap.picker.rows)
          || snap.picker.rows.length > MAX_PICKER_ROWS)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker window exceeds the ${MAX_PICKER_ROWS}-row evidence bound; no partial catalogue is advertised and nothing was dispatched`,
          { notDispatched: true })
      const before = byLabel.size
      // Duplicate rows in ONE visible window are ambiguous identity
      // (the same row re-seen across scroll windows is not): a
      // catalogue that lists a label twice cannot be selected
      // uniquely, so it must not be advertised as selectable.
      const windowLabels = new Map()
      scrollerDetected = scrollerDetected
        || snap.picker.scroll?.scrollerDetected === true
      for (const row of snap.picker.rows) {
        const windowLabel = canonicalArenaModelLabel(row.rawName)
        // R7: a placeholder row ("Loading...", "Select a model",
        // "No models found") is the absence of a catalogue, never
        // a model: it drops like an identity-less row, so the
        // catalogue can never complete or advertise it.
        if (!windowLabel || isPlaceholderModelLabel(windowLabel)
            || isPlaceholderModelLabel(row.rawName)) {
          droppedRows++; continue
        }
        if (windowLabels.has(windowLabel))
          throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
            `Arena picker label ${windowLabel} appears on duplicate rows; identity ambiguous, nothing was dispatched`,
            { notDispatched: true })
        windowLabels.set(windowLabel, row.rawName)
      }
      for (const row of snap.picker.rows) {
        const label = canonicalArenaModelLabel(row.rawName)
        if (!label || isPlaceholderModelLabel(label)
            || isPlaceholderModelLabel(row.rawName)) continue
        if (row.setSize !== null && row.setSize !== undefined
            && (!Number.isInteger(row.setSize) || row.setSize <= 0))
          throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
            "Arena picker aria-setsize is not a positive integer; catalogue completeness evidence is malformed and nothing was dispatched",
            { notDispatched: true,
              innerStage: "arena-picker-setsize",
              nextStep: "check the Arena tab picker yourself, then retry deliberately; nothing was advertised or dispatched" })
        const existing = byLabel.get(label)
        if (existing && existing.rawName !== row.rawName)
          throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
            `Arena picker label ${label} names two rows; identity ambiguous, nothing was dispatched`,
            { notDispatched: true })
        // R6: re-seeing a row in a later scroll window silently
        // overwrote its selected/disabled/setSize state, and
        // contradictory aria-setsize values collapsed to the max,
        // so drifted or self-contradicting evidence completed a
        // catalogue. Collection clicks nothing, so any state
        // change or setsize disagreement is drift: fail closed.
        if (existing
            && (Boolean(existing.selected) !== Boolean(row.selected)
              || Boolean(existing.disabled) !== Boolean(row.disabled)
              || (existing.setSize != null && row.setSize != null
                && existing.setSize !== row.setSize)))
          throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
            `Arena picker row ${label} changed selected/disabled/aria-setsize state during catalogue collection; the catalogue evidence drifted, no partial catalogue is advertised and nothing was dispatched`,
            { notDispatched: true,
              innerStage: "arena-picker-row-state",
              nextStep: "check the Arena tab picker yourself, then retry deliberately; nothing was advertised or dispatched" })
        byLabel.set(label, { label, rawName: row.rawName,
          selected: row.selected, disabled: row.disabled,
          setSize: row.setSize ?? existing?.setSize ?? null })
        if (byLabel.size > MAX_PICKER_ROWS)
          throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
            `Arena picker exceeds the ${MAX_PICKER_ROWS}-row evidence bound; no partial catalogue is advertised and nothing was dispatched`,
            { notDispatched: true })
      }
      // R6: distinct aria-setsize values across rows contradict
      // each other; taking the max laundered the disagreement
      // into completeness proof.
      const setSizes = new Set([...byLabel.values()]
        .map((r) => r.setSize).filter((value) => value != null))
      if (setSizes.size > 1)
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          `Arena picker aria-setsize values contradict each other (${[...setSizes].sort((a, b) => a - b).join(", ")}); catalogue completeness evidence is inconsistent, no partial catalogue is advertised and nothing was dispatched`,
          { notDispatched: true, innerStage: "arena-picker-setsize",
            nextStep: "check the Arena tab picker yourself, then retry deliberately; nothing was advertised or dispatched" })
      provenSetSize = Math.max(0,
        ...[...byLabel.values()].map((r) => r.setSize ?? 0))
      // aria-setsize is completeness evidence, not decoration: when
      // it proves rows are still missing, no scroll state (not
      // scrollable, at bottom, stable windows) may mark the
      // catalogue complete. Missing rows stay incomplete.
      const missing = provenSetSize > 0 && byLabel.size < provenSetSize
      // Completeness needs proof: aria-setsize satisfied, or a
      // detected scroller proven at its bottom. No setsize proof
      // and no scroller detection is unknown, never complete;
      // dropped identity rows likewise mark it incomplete.
      const proven = droppedRows === 0 && !missing
        && (provenSetSize > 0 || scrollerDetected)
      if (provenSetSize > MAX_PICKER_ROWS) break
      if (!missing && provenSetSize) { complete = proven; break }
      if (!snap.picker.scroll.scrollable) {
        complete = proven && (provenSetSize > 0
          || snap.picker.scroll.atBottom === true)
        break
      }
      if (snap.picker.scroll.atBottom && byLabel.size === before) {
        stableWindows++
        if (stableWindows >= 2) { complete = proven; break }
      } else stableWindows = 0
      const scrolled = await this.#dom(page, "scrollPicker")
      if (scrolled?.busy) throw arenaBusyError("picker catalogue collection")
      if (scrolled?.stale) throw staleMutationError("scrollPicker")
      if (!scrolled?.ok) break
      scrollerDetected = scrollerDetected
        || scrolled.scrollerDetected === true
      await this.#delayBounded(150, "scrollPicker")
      if (scrolled.atBottom && !scrolled.moved && byLabel.size === before) {
        stableWindows++
        if (stableWindows >= 2) {
          complete = droppedRows === 0 && !missing
            && (provenSetSize > 0 || scrollerDetected)
          break
        }
      }
    }
    if (!complete)
      throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
        droppedRows > 0
          ? `Arena picker dropped ${droppedRows} row(s) with no canonical identity; the catalogue is incomplete, no partial catalogue is advertised as complete and nothing was dispatched`
          : provenSetSize > byLabel.size
          ? `Arena picker aria-setsize proves ${provenSetSize} rows but only ${byLabel.size} were collected; no partial catalogue is advertised and nothing was dispatched`
          : !provenSetSize && !scrollerDetected
          ? "Arena picker offers neither aria-setsize proof nor a detectable scroller; completeness is unproven, no catalogue is advertised as complete and nothing was dispatched"
          : "Arena picker is virtualized and could not be collected to a proven bottom; no partial catalogue is advertised and nothing was dispatched",
        { notDispatched: true })
    const rows = [...byLabel.values()]
    // R7: more than one selected row is an ambiguous selection
    // surface; a complete catalogue advertising it (checkedValue
    // silently the first) invites dispatch on an unproven model.
    if (rows.filter((row) => row.selected).length > 1)
      throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
        "Arena picker shows more than one selected model row; the selected model is ambiguous, no catalogue is advertised as complete and nothing was dispatched",
        { notDispatched: true, innerStage: "arena-identity-multiple",
          nextStep: "check the Arena tab picker selection yourself, then retry deliberately; nothing was advertised or dispatched" })
    if (!rows.length)
      throw arenaCandidateError("BROWSER_CATALOGUE_EMPTY",
        "Arena picker offers no selectable models in this scope right now",
        { notDispatched: true })
    return freeze({ rows: freeze(rows.map((row) => freeze(row))),
      filter: section.filter, complete, droppedRows })
  }
  // Exact model selection. Unfiltered first (the exact-label search
  // for Max Router is a known site bug returning No models found);
  // only when the unfiltered collection cannot prove the row absent
  // do we search the first word (Max) and match the exact option.
  // Virtualized picker: collection unions scroll windows, so the
  // proven row may be unmounted by click time. Scroll back to the
  // top, then stepwise down re-checking each rendered window until
  // the row renders or the bounded walk proves it absent. An
  // obstructed/disabled/duplicate rendered row fails closed at
  // once; only count 0 keeps scrolling.
  async #clickPickerRow(page, label) {
    const attempt = () => this.#dom(page, "clickPickerRow", { label })
    let result = await attempt()
    for (let step = 0; step < 40 && result && !result.ok
      && result.count === 0 && !result.obstructed
      && !result.disabled; step++) {
      const scrolled = await this.#dom(page, "scrollPicker",
        step === 0 ? { toTop: true } : {})
      if (scrolled?.busy) throw arenaBusyError("model selection")
      if (scrolled?.stale) throw staleMutationError("scrollPicker")
      if (!scrolled?.ok || scrolled.scrollerDetected !== true) break
      await this.#delayBounded(120, "scrollPicker")
      result = await attempt()
      if (scrolled.atBottom && step > 0
          && result && !result.ok && result.count === 0) break
    }
    if (!result?.ok) {
      if (result?.busy) throw arenaBusyError("model selection")
      if (result?.stale) throw staleMutationError(`pickerRow:${label}`)
      if (result?.obstructed)
        throw arenaCandidateError("BROWSER_CONTROL_OBSTRUCTED",
          `Arena picker row ${label} is obstructed/clipped/inert (${result.reason ?? "obstructed"}); no forced click and nothing was dispatched`,
          { notDispatched: true })
      if (result?.disabled)
        throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
          `Arena model ${label} is locked/disabled; never substituted`,
          { notDispatched: true })
      throw ambiguous(`pickerRow:${label}`, result?.count ?? 0)
    }
    return result
  }
  async selectExact(page, label, sectionId,
    { expectedDrafts = [], signal = null, deadline = null,
      timeoutMs = null } = {}) {
    return this.#withCallerBounds({ signal, deadline, timeoutMs },
      "arena-select",
      () => this.#selectExactInner(page, label, sectionId,
        { expectedDrafts }))
  }
  async #selectExactInner(page, label, sectionId,
    { expectedDrafts = [] } = {}) {
    // Battle/Battle Mode/Side-by-Side are surfaces, never picker
    // model labels: selecting one fails closed before any click,
    // even if a drifted picker row carries the name.
    if (typeof label === "string"
        && ["battle", "battle mode", "side-by-side", "side by side"]
          .includes(label.replace(/\s+/g, " ").trim().toLowerCase()))
      throw arenaCandidateError("BROWSER_MODEL_UNAVAILABLE",
        `Arena ${label} is a surface, not a selectable model label; nothing was dispatched`,
        { notDispatched: true })
    const target = await this.#page(page)
    // H58-5/H58-4: picker selection mutates the tab; refuse a
    // live generation, foreign draft or foreign attachment
    // before the first click.
    assertArenaMutatingEntry(await this.snapshot(target),
      "model selection", { expectedDrafts })
    await this.#requireValid(target, { section: sectionId })
    return this.#withDialogCleanup(target, async () => {
      const collected = await this.#collectPicker(target, sectionId)
      const matches = collected.rows.filter((row) =>
        arenaLabelMatches(row.rawName, label) || row.label === label)
      if (matches.length > 1)
        throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
          `Arena picker label ${label} is ambiguous; nothing was dispatched`,
          { notDispatched: true })
      if (matches.length === 1) {
        if (matches[0].disabled)
          throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
            `Arena model ${label} is locked/disabled; never substituted`,
            { notDispatched: true })
        if (!matches[0].selected) {
          await this.#clickPickerRow(target, label)
          await this.#settleSelection(target, label)
        }
      } else {
        // Complete unfiltered collection proves absence; still try the
        // first-word search once for labels the virtualized list may
        // have hidden, matching the exact option only. The query is
        // driver-owned state: record it before setting it and clear
        // it on every exit, or the narrowed picker wedges the verify
        // collect below and every later discovery.
        const query = label.split(" ")[0]
        this.#ownSearchQuery = query
        try {
          const searched = await this.#dom(target, "setSearch",
            { text: query })
          if (searched?.busy) throw arenaBusyError("model selection")
          if (searched?.stale) throw staleMutationError("setSearch")
          if (!searched?.ok) throw ambiguous("pickerSearch",
            searched?.count ?? 0)
          let snap = await this.#settleSnapshot(target, (s) =>
            (s.picker?.rows ?? []).some((row) =>
              arenaLabelMatches(row.rawName, label)))
          let found = (snap.picker?.rows ?? []).filter((row) =>
            arenaLabelMatches(row.rawName, label))
          // A29: the searched list is virtualized too; the exact
          // row may render only in a later scroll window, so walk
          // bounded windows before declaring it unavailable.
          for (let step = 0; step < 16 && found.length === 0
              && snap.picker?.scroll?.scrollable; step++) {
            const scrolled = await this.#dom(target, "scrollPicker")
            if (scrolled?.busy) throw arenaBusyError("model selection")
            if (scrolled?.stale) throw staleMutationError("scrollPicker")
            if (!scrolled?.ok
              || scrolled.scrollerDetected !== true) break
            await this.#delayBounded(120, "scrollPicker")
            snap = await this.#dom(target, "snapshot")
            if (!snap.picker) break
            found = (snap.picker.rows ?? []).filter((row) =>
              arenaLabelMatches(row.rawName, label))
            if (scrolled.atBottom && !scrolled.moved) break
          }
          if (found.length !== 1)
            throw arenaCandidateError("BROWSER_MODEL_UNAVAILABLE",
              `Arena model ${label} is not in the observed ${sectionId} picker catalogue; nothing was substituted or dispatched`,
              { notDispatched: true })
          if (found[0].disabled)
            throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
              `Arena model ${label} is locked/disabled; never substituted`,
              { notDispatched: true })
          await this.#clickPickerRow(target, label)
          await this.#settleSelection(target, label)
        } finally {
          await this.#clearOwnSearch(target)
          await this.#closeDialogs(target).catch(() => {})
        }
      }
      await this.#closeDialogs(target)
      // Re-open and prove the selected row is exactly the target; a
      // mention selection that did not take is drift, never dispatch.
      const verify = await this.#collectPicker(target, sectionId)
      const selected = verify.rows.filter((row) => row.selected)
      await this.#closeDialogs(target)
      if (selected.length !== 1
        || !(selected[0].label === label
          || arenaLabelMatches(selected[0].rawName, label)))
        throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
          `Arena picker selection did not settle on ${label}; nothing was dispatched`,
          { notDispatched: true,
            innerStage: selected.length === 0
              ? "arena-identity-none"
              : selected.length > 1
                ? "arena-identity-multiple" : "arena-identity-stale" })
      this.#emit("arena-candidate-select", { section: sectionId, label })
      return freeze({ label, section: sectionId, selected: true })
    })
  }
  // Dispatch-boundary identity re-proof (cycle 23, H22-4): the
  // selection proven before the composer fill can drift during
  // the fill, the caller dispatch gate (beforeSubmit can wait
  // long) or any other tab edit, and the Model trigger name stays
  // "Model", so only a fresh picker collect proves which row is
  // selected at the send instant. Verify only — never click a row
  // here: a drifted selection fails closed before the Send click
  // instead of silently dispatching on the new model or silently
  // switching back. The caller re-reads the full surface after
  // this returns, so a picker open/close that disturbed the draft
  // also fails closed with zero dispatch.
  async #verifySelectedAtDispatch(page, label, sectionId) {
    let collected
    try {
      collected = await this.#withDialogCleanup(page,
        () => this.#collectPicker(page, sectionId))
    } catch (error) {
      // Identity unproven at dispatch is a stop, never a send:
      // keep the exact collect code/flags, name the dispatch
      // boundary and the next step, stamp not-dispatched.
      throw arenaCandidateError(
        typeof error?.code === "string" ? error.code
          : "BROWSER_ARENA_IDENTITY_DRIFT",
        `Arena selected model ${label} could not be re-proved at dispatch (${error?.message ?? error}); nothing was dispatched and the draft is left in the composer — check the Arena tab picker selection yourself, then send again deliberately`,
        { notDispatched: true,
          innerStage: typeof error?.innerStage === "string"
            ? error.innerStage : "arena-identity-incomplete",
          ...(error?.humanChoiceRequired
            ? { humanChoiceRequired: true } : {}),
          ...(error?.challengeWaiting
            ? { challengeWaiting: true } : {}),
          ...(error?.quotaGate ? { quotaGate: error.quotaGate } : {}),
          // Preserve the collect verdict's exact next step (e.g. a
          // login gate's sign-in step); wrapping for the dispatch
          // boundary must not drop monitor precision.
          nextStep: typeof error?.nextStep === "string"
            ? error.nextStep
            : "check the Arena tab picker selection yourself, then send again deliberately; nothing was dispatched" })
    }
    const selected = collected.rows.filter((row) => row.selected)
    if (selected.length !== 1
      || !(selected[0].label === label
        || arenaLabelMatches(selected[0].rawName, label)))
      throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
        `Arena selected model drifted before dispatch: expected ${label}, picker now proves ${selected.length === 1 ? selected[0].label : `${selected.length} selected rows`}; nothing was dispatched to the drifted model and the draft is left in the composer — check the Arena tab, reselect ${label} yourself if that is still intended, then send again deliberately`,
        { notDispatched: true,
          innerStage: selected.length === 0
            ? "arena-identity-none"
            : selected.length > 1
              ? "arena-identity-multiple" : "arena-identity-stale",
          nextStep: "check the Arena tab picker selection yourself, then send again deliberately; nothing was dispatched" })
  }
  async discoverCatalogue(page, scope,
    { signal = null, deadline = null, timeoutMs = null } = {}) {
    return this.#withCallerBounds({ signal, deadline, timeoutMs },
      "arena-discover",
      () => this.#discoverCatalogueInner(page, scope))
  }
  async #discoverCatalogueInner(page, scope) {
    const target = await this.#page(page)
    const modality = scope?.modality
    const sectionId = MODALITY_TO_SECTION[modality]
    if (!sectionId || !["text", "code"].includes(sectionId)
      || scope?.mode !== "Chat")
      throw arenaCandidateError("BROWSER_CATALOGUE_UNAVAILABLE",
        "Arena candidate discovery requires catalogueScope {mode:\"Chat\", modality:\"Text\"|\"Code\"}",
        { notDispatched: true })
    // An existing conversation keeps its model type: discovery for
    // another section on a conversation tab would disturb it.
    const before = await this.snapshot(target)
    // H83-13: full gate verdict (quota included) before the
    // section switch below clicks anything.
    assertArenaHumanGateClear(before, "catalogue discovery")
    // H58-5/H58-4: discovery switches section and opens the
    // picker; never into a live generation, foreign draft or
    // foreign attachment.
    assertArenaMutatingEntry(before, "catalogue discovery")
    if (before.answers.length > 0
      && before.modality.current !== modality)
      throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
        "Arena conversation keeps its model type; catalogue discovery for another section needs a fresh catalogue tab",
        { notDispatched: true })
    await this.#ensureSection(target, sectionId)
    await this.#requireValid(target, { section: sectionId })
    const collected = await this.#withDialogCleanup(target,
      () => this.#collectPicker(target, sectionId))
    const models = new Map()
    let droppedIdentityRows = 0
    for (const row of collected.rows) {
      if (row.disabled) continue
      let identity
      try {
        identity = createModelIdentity({ site: "arena", mode: "Chat",
          modality, provider: null, value: row.label, name: row.label })
      } catch { droppedIdentityRows++; continue }
      if (models.has(identity.id))
        throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
          "duplicate Arena model identity in picker catalogue",
          { notDispatched: true })
      models.set(identity.id, {
        id: identity.id, name: row.label, fullName: row.rawName,
        value: row.label, kind: identity.kind,
        orchestratorChosen: identity.orchestratorChosen,
        // H53-3: an enabled picker row is proven selectable, but
        // the Arena picker read carries no locked/badge evidence,
        // so locked stays null (unknown), never fabricated false.
        selectable: true, locked: null,
        selected: row.selected,
        scope: freeze({ site: "arena", mode: "Chat", modality,
          provider: null })
      })
    }
    if (!models.size)
      throw arenaCandidateError("BROWSER_CATALOGUE_EMPTY",
        "Arena picker offers no selectable models in this scope right now",
        { notDispatched: true })
    const catalogueComplete = collected.complete === true
      && droppedIdentityRows === 0
    Object.defineProperty(models, "catalogue", { value: freeze({
      complete: catalogueComplete,
      status: catalogueComplete ? "complete" : "incomplete",
      counts: freeze({ rows: collected.rows.length,
        selectable: models.size, dropped: droppedIdentityRows }),
      filterPresent: true, pickerSearchFact: null,
      checkedValue: collected.rows.find((r) => r.selected)?.label ?? null,
      scope: freeze({ site: "arena", mode: "Chat", modality,
        provider: null }),
      candidateDriver: ARENA_CANDIDATE_STATUS.status,
      liveChatVerified: false }) })
    this.#emit("arena-candidate-discovery",
      { section: sectionId, models: models.size })
    return models
  }
  async #ensureModeChat(page) {
    let snap = await this.snapshot(page)
    // H83-13: gate verdict on this exact snapshot before the
    // first mode click, and again on the settle snapshot before
    // the option click (a gate landing between clicks stops the
    // switch instead of being clicked around).
    assertArenaHumanGateClear(snap, "Arena mode selection")
    if (snap.mode.count !== 1 || !snap.mode.current)
      throw ambiguous("modeTrigger", snap.mode.count)
    if (snap.mode.current === "Chat") return snap
    await this.#click(page, "clickModeTrigger", {}, "modeTrigger")
    snap = await this.#settleSnapshot(page,
      (s) => (s.modeOptions ?? []).length > 0)
    assertArenaHumanGateClear(snap, "Arena mode selection")
    await this.#click(page, "clickModeOption", { title: "Chat" },
      "modeOption:Chat")
    snap = await this.#settleSnapshot(page,
      (s) => s.mode?.current === "Chat")
    if (snap.mode.current !== "Chat")
      throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
        "Arena Mode did not settle on Chat; nothing was dispatched",
        { notDispatched: true, innerStage: "arena-mode-settle" })
    return snap
  }
  async #ensureSection(page, sectionId) {
    const section = SECTION_BY_ID[sectionId]
    if (!section)
      throw arenaCandidateError("BROWSER_ARENA_SECTION_UNKNOWN",
        `unknown Arena section ${sectionId}`,
        { notDispatched: true, innerStage: "arena-section-unknown",
          nextStep: "pick a listed Arena section explicitly; nothing was clicked, substituted or dispatched" })
    await this.#ensureModeChat(page)
    let snap = await this.snapshot(page)
    assertArenaHumanGateClear(snap, "Arena section selection")
    if (snap.modality.count !== 1 || !snap.modality.current)
      throw ambiguous("modalityTrigger", snap.modality.count)
    if (snap.modality.current === section.modality) return snap
    await this.#click(page, "clickModalityTrigger", {}, "modalityTrigger")
    snap = await this.#settleSnapshot(page,
      (s) => (s.modalityOptions ?? []).length > 0)
    assertArenaHumanGateClear(snap, "Arena section selection")
    await this.#click(page, "clickModalityOption",
      { title: section.modality }, `modalityOption:${section.modality}`)
    snap = await this.#settleSnapshot(page,
      (s) => s.modality?.current === section.modality)
    if (snap.modality.current !== section.modality)
      throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
        `Arena Modality did not settle on ${section.modality}; nothing was dispatched`,
        { notDispatched: true, innerStage: "arena-modality-settle" })
    return snap
  }
  // Switcher driver interface.
  async activateSection(sectionId,
    { signal = null, deadline = null, timeoutMs = null } = {}) {
    return this.#withCallerBounds({ signal, deadline, timeoutMs },
      "arena-modality-trigger",
      () => this.#activateSectionInner(sectionId))
  }
  async #activateSectionInner(sectionId) {
    const page = await this.#page()
    const snap = await this.snapshot(page)
    if (snap.termsDialog)
      throw arenaCandidateError("BROWSER_ARENA_TERMS_GATE",
        "Arena Terms dialog requires a human choice; never auto-accepted",
        { notDispatched: true, humanChoiceRequired: true,
          innerStage: "gate-terms",
          nextStep: "make the Arena Terms choice yourself in the browser window, then send again; Terms are never accepted automatically" })
    if (snap.challenge)
      throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
        "Arena challenge is showing; solve it yourself in the browser window",
        { notDispatched: true, challengeWaiting: true })
    assertArenaMutatingEntry(snap, "section activation")
    await this.#ensureSection(page, sectionId)
    return freeze({ section: sectionId })
  }
  async scrollPicker() {
    return this.#tracked(() => this.#scrollPickerInner())
  }
  async #scrollPickerInner() {
    const page = await this.#page()
    const entrySnap = await this.snapshot(page)
    assertArenaHumanGateClear(entrySnap, "picker scrolling")
    assertArenaMutatingEntry(entrySnap, "picker scrolling")
    const result = await this.#dom(page, "scrollPicker")
    if (result?.busy) throw arenaBusyError("picker scrolling")
    if (result?.stale) throw staleMutationError("scrollPicker")
    await this.#delayBounded(120, "scrollPicker")
    const snap = await this.#dom(page, "snapshot")
    if (!snap.picker) return null
    const dropped = snap.picker.rows.some((row) =>
      !canonicalArenaModelLabel(row.rawName))
    const rows = snap.picker.rows.map((row) => ({
      label: canonicalArenaModelLabel(row.rawName),
      rowKey: canonicalArenaModelLabel(row.rawName),
      selected: row.selected === true,
      disabled: row.disabled === true, locked: false }))
    // At-bottom is not completeness when aria-setsize proves rows
    // beyond this window: report the proven total and let the
    // collector union windows against it.
    const setSize = Math.max(0, ...snap.picker.rows.map((row) =>
      Number.isInteger(row.setSize) && row.setSize > 0
        ? row.setSize : 0))
    return { open: true,
      virtualized: snap.picker.scroll.scrollable === true,
      complete: !dropped && (setSize
        ? rows.length >= setSize
        : snap.picker.scroll.scrollerDetected === true
          && snap.picker.scroll.atBottom === true),
      totalCount: setSize || null,
      filter: snap.picker.filters.find((f) => f.pressed)?.name ?? null,
      searchQuery: snap.picker.searchValue || null, rows }
  }
  async observe() {
    return this.#tracked(() => this.#observeInner())
  }
  async #observeInner() {
    const page = await this.#page()
    let snap = await this.snapshot(page)
    // A live generation (either signal alone, D35-5) is a stop for
    // observation too: observe() mutates the page (opens dialogs,
    // may select the bound model), and none of that may run into a
    // generating turn. The busy verdict below still reports it.
    const stopped = snap.termsDialog || snap.challenge
      || snap.loginCount > 0 || snap.quotaGate
      || arenaGenerating(snap)
      // H58-5/H58-4: observation opens dialogs and may select the
      // bound model; a foreign draft or attachment stops that
      // mutation exactly like a live generation does.
      || Boolean(snap.composer.value?.trim())
      || (snap.composer.attachmentCount ?? 0) > 0
      // H65-8: a duplicated/missing composer makes the draft and
      // attachment readings above unproven, so observation stops
      // instead of opening dialogs over a possibly foreign draft.
      || snap.composer.count !== 1
    let modeCandidates = [], candidates = [], picker = null
    let selectedLabel = null
    const currentSection = snap.modality.current
      ? MODALITY_TO_SECTION[snap.modality.current] ?? null : null
    // observe() mutates the page (opens mode/modality/picker, may
    // select the bound model): every dialog it opens is closed on
    // success and on throw, so observation never wedges discovery.
    if (!stopped && snap.mode.count === 1 && snap.modality.count === 1)
      await this.#withDialogCleanup(page, async () => {
        // Prove the axis controls exist by opening each container,
        // reading its options, and closing it again.
        assertArenaHumanGateClear(snap, "Arena observation")
        await this.#click(page, "clickModeTrigger", {}, "modeTrigger")
        snap = await this.#settleSnapshot(page,
          (s) => (s.modeOptions ?? []).length > 0)
        modeCandidates = snap.modeOptions.map((option) => ({
          mode: option.title, label: option.title,
          active: option.title === snap.mode.current,
          disabled: option.disabled, locked: false }))
        await this.#closeDialogs(page)
        assertArenaHumanGateClear(snap, "Arena observation")
        await this.#click(page, "clickModalityTrigger", {}, "modalityTrigger")
        snap = await this.#settleSnapshot(page,
          (s) => (s.modalityOptions ?? []).length > 0)
        candidates = snap.modalityOptions
          .filter((option) => MODALITY_TO_SECTION[option.title])
          .map((option) => ({
            section: MODALITY_TO_SECTION[option.title],
            label: option.title === "Web Search" ? "Search" : option.title,
            active: option.title === snap.modality.current,
            disabled: option.disabled, locked: false }))
        await this.#closeDialogs(page)
        snap = await this.snapshot(page)
        const context = this.#context
        const answers = snap.answers
        if (context && !context.freshStart && answers.length) {
          // Continuation identity is the routed model attribution on
          // the latest assistant message, never the mention selection.
          selectedLabel = answers.at(-1).modelLabel
            ? canonicalArenaModelLabel(answers.at(-1).modelLabel) : null
        } else if (currentSection
          && ["text", "code"].includes(currentSection)) {
          if (context?.freshStart && context.modelLabel
            && context.section === currentSection) {
            await this.selectExact(page, context.modelLabel, currentSection)
          }
          const collected = await this.#collectPicker(page, currentSection)
          await this.#closeDialogs(page)
          const selected = collected.rows.filter((row) => row.selected)
          selectedLabel = selected.length === 1 ? selected[0].label : null
          picker = { open: true, virtualized: false,
            complete: collected.complete === true,
            totalCount: collected.rows.length,
            filter: collected.filter, searchQuery: null,
            rows: collected.rows.map((row) => ({ label: row.label,
              rowKey: row.label, selected: row.selected,
              disabled: row.disabled, locked: false })) }
          snap = await this.snapshot(page)
        }
      })
    const signedIn = snap.newChat.count === 1
      && snap.composer.count === 1 && snap.modelTrigger.count === 1
      && snap.loginCount === 0
    const busy = arenaGenerating(snap)
    return {
      mode: snap.mode.count === 1 ? snap.mode.current : null,
      modeCandidates,
      modality: snap.modality.count === 1 ? snap.modality.current : null,
      section: currentSection,
      candidates,
      turnState: busy ? "generating" : "between-turns",
      busy,
      draftPresent: Boolean(snap.composer.value?.trim()),
      attachmentPresent: (snap.composer.attachmentCount ?? 0) > 0,
      challenge: snap.challenge === true,
      rateLimited: Boolean(snap.quotaGate), httpStatus: null, locked: false,
      loginRequired: snap.loginCount > 0 && !signedIn,
      termsRequired: false,
      termsGate: snap.termsDialog === true,
      accountState: signedIn ? "signed-in"
        : snap.loginCount > 0 ? "guest" : "unknown",
      accountFingerprint: signedIn ? this.accountFingerprint() : null,
      selectedLabel,
      composer: { sideBySideActive: snap.mentions.length >= 1,
        mentionEntry: snap.mentions.length >= 1 ? "@" : null,
        mentionModels: snap.mentions.slice(0, 2) },
      picker
    }
  }
  async lifecycleObservation(page = null, context = {}) {
    const target = await this.#page(page)
    const snap = await this.snapshot(target)
    const latest = snap.answers.at(-1)
    return {
      // Page-relative: the gate proves no Terms/busy/error stop on
      // this page; exact turn counting is proven in sendTurn on the
      // conversation tab against expectedAnswers.
      assistantBefore: snap.answers.length,
      assistantCount: snap.answers.length,
      dispatchState: context.dispatchState ?? "not-dispatched",
      termsDialog: snap.termsDialog,
      generatingText: snap.generatingText,
      stopControl: { visible: snap.stop.count >= 1,
        enabled: snap.stop.enabled, opacityHidden: false },
      answerActions: latest ? { like: latest.actions.like,
        dislike: latest.actions.dislike, copy: latest.actions.copy }
        : { like: false, dislike: false, copy: false },
      followUpComposer: Boolean(snap.composer.name
        ?.startsWith("Ask followup")),
      errorCount: snap.errorCount,
      challenge: snap.challenge === true,
      login: snap.loginCount > 0,
      draftRetained: Boolean(snap.composer.value?.trim())
    }
  }
  async inspectTurnState(page, { prompt = null } = {}) {
    const target = await this.#page(page)
    const snap = await this.snapshot(target,
      { echoPrompt: typeof prompt === "string" && prompt.trim()
        ? prompt : null })
    return { busy: arenaGenerating(snap),
      challenge: snap.challenge === true,
      errors: snap.errorCount + (snap.quotaGate ? 1 : 0),
      guestQuotaGate: false, quotaGate: snap.quotaGate,
      quotaGateUnknown: false,
      composerValue: snap.composer.count === 1
        ? snap.composer.value : null,
      answers: snap.answers.length,
      // H56-4 binding evidence: prompt-echo counts + the section
      // the tab is actually in, so reconciliation never serves a
      // foreign-thread or wrong-section answer as this turn's.
      promptEcho: snap.promptEcho ?? null,
      arenaSection: ["text", "code"].includes(
        String(snap.modality?.current ?? "").toLowerCase())
        ? String(snap.modality.current).toLowerCase() : null,
      lastAnswer: snap.answers.at(-1)?.text ?? "" }
  }
  // Fresh-thread rollover with positive proof (extension
  // ensureFreshThread parity, cycle 11 S2): "no answers visible"
  // is NOT proof of a fresh thread — a user-only thread, an answer
  // shape the locators no longer match, or answers outside the
  // visible window all read as zero answers in the old thread.
  // Fresh is proven only by clicking exactly one New Chat control
  // and settling into the positively-fresh shape (zero answers,
  // unique editable "Ask anything" composer — the reviewed
  // new-chat placeholder, never the "Ask followup" shape — empty
  // draft, not generating, no enabled Stop), with an observable
  // transition when the page was not already in that shape: prior
  // answers cleared, composer element replaced, URL changed, or
  // the composer kind flipped followup -> Ask anything. A page
  // already in the fresh shape still gets the one control click
  // (control proof) and must remain in the shape. No unique
  // control, or no proven settle, fails closed not-dispatched
  // (new-chat / new-chat-settle) instead of mixing histories.
  async freshChat(page, sectionId,
    { settleTimeoutMs = 10_000, signal = null, deadline = null,
      timeoutMs = null } = {}) {
    return this.#withCallerBounds({ signal, deadline, timeoutMs },
      "new-chat",
      () => this.#freshChatInner(page, sectionId, { settleTimeoutMs }))
  }
  async #freshChatInner(page, sectionId,
    { settleTimeoutMs = 10_000 } = {}) {
    const target = await this.#page(page)
    const settleMs = Number.isFinite(settleTimeoutMs)
      && settleTimeoutMs > 0
      ? Math.min(Math.floor(settleTimeoutMs), 60_000) : 10_000
    // H58-5/H58-4: busy wait and the draft/attachment guard run
    // BEFORE any section switch — switching section (or clicking
    // New Chat) into a live generation or over a foreign
    // draft/attachment disturbs or destroys it.
    let snap = await this.snapshot(target)
    const busyOf = (value) => arenaGenerating(value)
    const waitIdle = async () => {
      if (!busyOf(snap)) return
      // Never click New Chat into a live generation: wait bounded
      // for it to finish, then prove fresh from the settled page.
      const busyDeadline = Date.now() + 15_000
      while (busyOf(snap) && Date.now() < busyDeadline) {
        await this.#delayBounded(250, "snapshot", "conversation-busy")
        snap = await this.snapshot(target)
      }
      if (busyOf(snap))
        throw arenaCandidateError("BROWSER_CONVERSATION_BUSY",
          `Arena generation did not finish (${snap.generatingText ? "Generating text still showing" : "an enabled Stop control still showing"}); New Chat was not clicked and nothing was dispatched — wait for the reply to finish in the Arena tab, then retry`,
          { notDispatched: true, innerStage: "conversation-busy",
            nextStep: "wait for the running Arena generation in the tab to finish, then retry; New Chat was not clicked and nothing was dispatched" })
    }
    await waitIdle()
    assertArenaMutatingEntry(snap, "fresh chat")
    await this.#ensureSection(target, sectionId)
    snap = await this.snapshot(target)
    await waitIdle()
    assertArenaMutatingEntry(snap, "fresh chat")
    // Named stops keep their exact code/stage before any click.
    assertArenaHumanGateClear(snap, "fresh chat")
    if (snap.newChat.count !== 1)
      throw ambiguous("newChat", snap.newChat.count)
    const freshShape = (value) => value.answers.length === 0
      && value.composer.count === 1 && value.composer.editable
      && String(value.composer.name ?? "").startsWith("Ask anything")
      && !String(value.composer.value ?? "").trim()
      && (value.composer.attachmentCount ?? 0) === 0
      && !arenaGenerating(value)
    const before = snap
    const beforeFresh = freshShape(before)
    // H68-4: the click evaluate re-proves this exact proven-empty
    // draft and composer identity atomically; a draft typed (or a
    // foreign composer swapped in) after the entry guard refuses
    // instead of being destroyed by New Chat.
    await this.#click(target, "clickNewChat",
      { expectedDraft: String(snap.composer.value ?? ""),
        expectedComposerKey: snap.composerKey ?? null }, "newChat")
    const deadline = Date.now() + settleMs
    // H22-6: one fresh-shaped sample can be the transient blank
    // of an old thread still loading; fresh is proven only by
    // two consecutive fresh samples across a settle interval.
    let freshSamples = 0
    for (;;) {
      await this.#delayBounded(200, "snapshot", "new-chat-settle")
      snap = await this.snapshot(target)
      if (snap.challenge || snap.termsDialog || snap.quotaGate
        || snap.loginCount > 0)
        // Throws the precise named stop; never returns here.
        await this.#requireValid(target,
          { section: sectionId, expectedAnswers: 0 })
      const transition =
        (before.answers.length > 0 && snap.answers.length === 0)
        || (Boolean(before.composerKey) && Boolean(snap.composerKey)
          && before.composerKey !== snap.composerKey)
        || (Boolean(before.urlKey) && Boolean(snap.urlKey)
          && before.urlKey !== snap.urlKey)
        || before.path !== snap.path
        || (String(before.composer.name ?? "")
            .startsWith("Ask followup")
          && String(snap.composer.name ?? "")
            .startsWith("Ask anything"))
      if (freshShape(snap) && (transition || beforeFresh)) {
        freshSamples++
        if (freshSamples >= 2) break
      } else freshSamples = 0
      if (Date.now() >= deadline)
        throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
          "Arena New Chat click did not prove a fresh thread: no observable transition into the empty Ask-anything shape was seen at fresh-chat settle (absence of answers alone never proves fresh); nothing was dispatched — open a new chat in the tab, then retry",
          { notDispatched: true, innerStage: "new-chat-settle" })
    }
    // A New Chat click may reset the modality; re-ensure the
    // section, then re-prove the fresh shape on the final page —
    // a section switch that restores an old thread is not fresh.
    await this.#ensureSection(target, sectionId)
    snap = await this.snapshot(target)
    if (!freshShape(snap))
      throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
        "Arena fresh shape did not survive section selection at fresh-chat settle; nothing was dispatched — open a new chat in the tab, then retry",
        { notDispatched: true, innerStage: "new-chat-settle" })
    await this.#requireValid(target,
      { section: sectionId, expectedAnswers: 0 })
    return freeze({ fresh: true, section: sectionId })
  }
  async assertContinuation(page, { sectionId, expectedAnswers,
    expectedAnswerHashes = [] } = {}) {
    const target = await this.#page(page)
    await this.#requireValid(target,
      { section: sectionId, expectedAnswers })
    const snap = await this.snapshot(target)
    // Retained-tail semantics: hashes may be only the last
    // MAX_ANSWER_HASH_TAIL of expectedAnswers; compare at offset.
    const tailOffset = Math.max(0,
      expectedAnswers - expectedAnswerHashes.length)
    for (let i = 0; i < expectedAnswerHashes.length; i++) {
      const text = snap.answers[tailOffset + i]?.text ?? ""
      if (digest(text.trim()) !== expectedAnswerHashes[i])
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena answer history drifted; nothing was dispatched or resent",
          { notDispatched: true })
    }
    return freeze({ answers: snap.answers.length })
  }
  // One dispatch. Exactly one Send click, only after every locator
  // validates uniquely in the draft phase; busy/done/error/Terms/
  // challenge/quota are classified from structural shapes; partial
  // text is never returned as a final answer; timeout or an
  // unclassifiable post-click shape is uncertain and never resent.
  // Bounded human-challenge pause (runtime contract, mirroring
  // DeepSeek/generic): never clicks/solves the challenge; polls
  // structural visibility only, draws from the deadline's one
  // shared challenge pool, balances onChallenge on clear, and
  // resumes observation. Pool/deadline exhaustion is the precise
  // challenge stop, never a resend.
  async #pauseForChallenge(page, knownLabels, ctx, snap) {
    if (!ctx.challengeActive) {
      ctx.challengeActive = true
      ctx.endChallenge = ctx.deadline.beginChallenge?.() ?? null
      try { ctx.onChallenge?.(true) } catch { /* best-effort */ }
    }
    let current = snap
    let lastSnapshotError = null
    while (current?.challenge) {
      // H72-4: an abort during the human-challenge pause is a
      // prompt precise verdict (gate-challenge, exact dispatched
      // truth), never swallowed until the challenge pool/deadline
      // expires into a generic captcha verdict.
      if (ctx.signal?.aborted)
        throw arenaAbortError(ctx, "snapshot",
          { stage: "gate-challenge", challengeWaiting: true })
      if (ctx.deadline.expired()
          || ctx.deadline.challengeRemainingMs() <= 0) {
        throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
          (ctx.dispatched
            ? "Arena challenge appeared after dispatch and the bounded human window expired; the dispatched turn is never resent"
            : "Arena challenge is showing and the bounded human window expired; solve it yourself in the browser window, nothing was dispatched")
          + arenaSnapshotErrorTag(lastSnapshotError),
          { notDispatched: !ctx.dispatched, challengeWaiting: true,
            innerStage: "gate-challenge",
            nextStep: ctx.dispatched
              ? "solve the challenge yourself in the Arena tab and check the thread for the dispatched turn first; do not resend it"
              : "solve the challenge yourself in the Arena tab, then send again deliberately; nothing was dispatched" })
      }
      try {
        await delay(Math.min(300,
          Math.max(10, ctx.deadline.remainingMs())), ctx.signal)
      } catch {
        throw arenaAbortError(ctx, "snapshot",
          { stage: "gate-challenge", challengeWaiting: true })
      }
      current = await this.snapshot(page, { knownLabels })
        .catch((error) => {
          const verdict = arenaSnapshotWaitVerdict(error, ctx,
            { challengeWaiting: true })
          if (verdict) throw verdict
          // The deadline's own timeout verdict must not overwrite
          // the last precise read failure it interrupted.
          if (!error?.hostTurnTimeout) lastSnapshotError = error
          return null
        })
      if (!current) {
        if (ctx.deadline.expired())
          throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
            "Arena challenge state could not be read within the bounded human window; nothing was resent"
            + arenaSnapshotErrorTag(lastSnapshotError),
            { notDispatched: !ctx.dispatched, challengeWaiting: true,
              innerStage: "gate-challenge",
              nextStep: ctx.dispatched
                ? "solve the challenge yourself in the Arena tab and check the thread for the dispatched turn first; do not resend it"
                : "solve the challenge yourself in the Arena tab, then send again deliberately; nothing was dispatched" })
        current = { challenge: true }
      } else lastSnapshotError = null
    }
    ctx.challengeActive = false
    ctx.endChallenge?.(); ctx.endChallenge = null
    try { ctx.onChallenge?.(false) } catch { /* best-effort */ }
    return current
  }
  async sendTurn(page, options = {}) {
    const bounds = arenaObservationBounds(options)
    const supplied = options.deadline
    const deadline = supplied
      && typeof supplied.remainingMs === "function"
      && typeof supplied.assert === "function"
      && typeof supplied.beginChallenge === "function"
      && typeof supplied.challengeRemainingMs === "function"
      && typeof supplied.expired === "function"
      ? supplied
      : createHostTurnDeadline({ timeoutMs: bounds.timeoutMs,
        turnTimeoutMs: options.turnTimeoutMs ?? null,
        captchaWaitMs: bounds.captchaWaitMs })
    const ctx = { deadline, bounds, signal: options.signal ?? null,
      dispatched: false, captchaPause: options.captchaPause === true,
      onChallenge: options.onChallenge ?? null,
      onDispatch: options.onDispatch ?? null,
      challengeActive: false, endChallenge: null }
    return this.#tracked(() => turnContext.run(ctx, async () => {
      try { return await this.#sendTurnInner(page, options, ctx) }
      finally {
        // Balance onChallenge on exit only on proven clearance; a
        // still-visible/unreadable challenge keeps the gate.
        if (ctx.challengeActive) {
          const target = await this.#page(page).catch(() => null)
          const snap = target
            ? await this.snapshot(target).catch(() => null) : null
          if (snap && snap.challenge === false) {
            ctx.challengeActive = false
            ctx.endChallenge?.(); ctx.endChallenge = null
            try { ctx.onChallenge?.(false) } catch { /* verdict stands */ }
          }
        }
      }
    }))
  }
  async #sendTurnInner(page, options, ctx) {
    const target = await this.#page(page)
    const { prompt, signal, expectedAnswers = 0,
      expectedAnswerHashes = [], expectedModel = null,
      section: sectionId = this.#context?.section ?? "text",
      onSubmit = null, beforeSubmit = null, onEvent = null,
      expectedDrafts = [] } = options
    const timeoutMs = ctx.bounds.timeoutMs
    const knownLabels = [expectedModel?.name, expectedModel?.fullName,
      expectedModel?.label].filter(Boolean)
    if (!["text", "code"].includes(sectionId))
      throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
        `Arena section ${sectionId} is explicit-owner-choice only and not dispatchable by the candidate driver; nothing was dispatched`,
        { notDispatched: true })
    const emit = (step, fields = {}) => {
      try { onEvent?.(step, fields) } catch { /* best-effort */ }
      this.#emit(step, fields)
    }
    this.#throwIfAborted(ctx, "arena-prepare")
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    // H58-5/H58-4: prove idle / no foreign draft / no foreign
    // attachment BEFORE the section switch mutates the tab. Only
    // the exact prompt or a caller-proven expected draft may
    // already sit in the composer.
    let pre = await this.snapshot(target, { knownLabels })
    if (ctx.captchaPause && pre.challenge) {
      await this.#pauseForChallenge(target, knownLabels, ctx, pre)
      pre = await this.snapshot(target, { knownLabels })
    }
    assertArenaMutatingEntry(pre, "this turn",
      { expectedDrafts: [prompt, ...expectedDrafts] })
    // R4: the section switch below mutates the tab, so the gate
    // and answer-history preflight must pass on this exact
    // snapshot BEFORE it — a drifted history or a human gate was
    // discovered only after the tab had already been switched
    // into another section, disturbing the conversation.
    assertArenaHumanGateClear(pre, "this turn")
    if (pre.answers.length !== expectedAnswers)
      throw arenaCandidateError("BROWSER_CHAT_NOT_EMPTY",
        `Arena answer count ${pre.answers.length} does not match expected ${expectedAnswers} before section selection; no section control was clicked and nothing was dispatched`,
        { notDispatched: true, innerStage: "conflict-answer-count",
          nextStep: "check the Arena tab/thread first, then send again deliberately; nothing was clicked or dispatched" })
    {
      const preTailOffset = Math.max(0,
        expectedAnswers - expectedAnswerHashes.length)
      for (let i = 0; i < expectedAnswerHashes.length; i++)
        if (digest((pre.answers[preTailOffset + i]?.text ?? "").trim())
          !== expectedAnswerHashes[i])
          throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
            "Arena answer history drifted before section selection; no section control was clicked and nothing was dispatched or resent",
            { notDispatched: true,
              innerStage: "conflict-answer-history",
              nextStep: "reopen the proven thread in the Arena tab, then send again deliberately; nothing was clicked or dispatched" })
    }
    await this.#ensureSection(target, sectionId)
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    // Fresh turn (cycle 47 H46-1): the answer-history proof at
    // completion is vacuous with zero prior answers, so serving
    // needs dispatch-bound evidence (content-script H42-2/H45-2
    // parity). The prompt-echo baseline is scanned now, before
    // fill: an echo already on the page can never prove this
    // turn later. Counts only, memory-only, never reported.
    const freshTurn = expectedAnswers === 0
    const echoNeedleLength = String(prompt ?? "")
      .replace(/\s+/g, " ").trim().length
    let snap = await this.snapshot(target, { knownLabels,
      echoPrompt: prompt })
    // Echo baseline is refreshed again immediately before the
    // click (H52-2/H52-3): only an echo appearing after dispatch
    // is evidence; one that appeared during preparation (manual
    // send, thread switch, sidebar render) is discounted. The
    // scan also runs on continuations so the post-click Terms
    // verdict can check echo evidence there too.
    let baselineEcho = Number.isInteger(snap.promptEcho?.exact)
      && Number.isInteger(snap.promptEcho?.body)
      ? { ...snap.promptEcho } : null
    const refreshEchoBaseline = (value) => {
      if (!Number.isInteger(value?.promptEcho?.exact)
        || !Number.isInteger(value?.promptEcho?.body)) return
      baselineEcho = baselineEcho
        ? { exact: Math.max(baselineEcho.exact,
              value.promptEcho.exact),
            body: Math.max(baselineEcho.body,
              value.promptEcho.body) }
        : { ...value.promptEcho }
    }
    if (snap.termsDialog)
      throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
        "Arena Terms dialog requires a human choice in the browser window; it is never accepted automatically and nothing was dispatched",
        { notDispatched: true, humanChoiceRequired: true })
    if (snap.challenge)
      throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
        "Arena challenge is showing; solve it yourself in the browser window",
        { notDispatched: true, challengeWaiting: true })
    if (snap.quotaGate)
      throw arenaCandidateError("BROWSER_SITE_ERROR",
        "Arena quota/limit gate is showing; nothing was dispatched or resent",
        { notDispatched: true, quotaGate: snap.quotaGate })
    if (snap.answers.length !== expectedAnswers)
      throw arenaCandidateError("BROWSER_CHAT_NOT_EMPTY",
        `Arena answer count ${snap.answers.length} does not match expected ${expectedAnswers}; nothing was dispatched`,
        { notDispatched: true })
    // Retained-tail offset, as in assertContinuation.
    const tailOffset = Math.max(0,
      expectedAnswers - expectedAnswerHashes.length)
    for (let i = 0; i < expectedAnswerHashes.length; i++)
      if (digest((snap.answers[tailOffset + i]?.text ?? "").trim())
        !== expectedAnswerHashes[i])
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena answer history drifted; nothing was dispatched or resent",
          { notDispatched: true })
    const normalize = (text) => String(text ?? "")
      .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
    const foreignDraftError = (when) => arenaCandidateError(
      "BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
      `The Arena composer holds a foreign draft ${when}; it was not edited, cleared or dispatched — send or clear that draft yourself in the Arena tab, then send again deliberately`,
      { notDispatched: true, innerStage: "composer-draft",
        nextStep: "send or clear the foreign draft yourself in the Arena tab, then send again deliberately; nothing was edited, cleared or dispatched" })
    const assertNoForeignDraft = (value, when) => {
      const held = value.composer?.value ?? ""
      if (held.trim() && normalize(held) !== normalize(prompt)
        && !expectedDrafts.some((draft) =>
          normalize(draft) === normalize(held)))
        throw foreignDraftError(when)
    }
    assertNoForeignDraft(snap, "before preparation")
    // Identity proven here is re-proved at the dispatch boundary
    // below (H22-4): dispatchLabel for a fresh turn's picker
    // selection, dispatchAttribution for a continuation's routed
    // label. An expected model with no provable label at all is
    // drift, never a silent unproven dispatch.
    let dispatchLabel = null, dispatchAttribution = null
    if (expectedModel) {
      const label = expectedModel.name ?? expectedModel.label
        ?? canonicalArenaModelLabel(expectedModel.fullName ?? "")
      // Fresh turns prove the exact picker selection; continuations
      // prove routed attribution and never change the mention model.
      if (expectedAnswers === 0) {
        if (!label)
          throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
            "Arena expected model carries no name/label/fullName to prove the picker selection against; nothing was substituted or dispatched — reselect the intended model in the Arena tab, then send again deliberately",
            { notDispatched: true,
              innerStage: "arena-identity-label" })
        dispatchLabel = label
        await this.selectExact(target, label, sectionId,
          { expectedDrafts: [prompt, ...expectedDrafts] })
      } else {
        // Continuation identity is the routed attribution: it must be
        // present and match. An absent label (or an expected model
        // with no name/label to match against) proves nothing.
        dispatchAttribution = label
        const routed = snap.answers.at(-1)?.modelLabel
        if (!label || !routed
          || (!arenaLabelMatches(routed, label)
            && canonicalArenaModelLabel(routed) !== label))
          throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
            "Arena routed model attribution does not match the selected catalogue model; nothing was substituted or dispatched",
            { notDispatched: true,
              innerStage: "arena-identity-attribution" })
      }
    }
    // D35-4: the landed answer's own attribution must prove the
    // routed/selected model at completion, not only the picker
    // selection (fresh) or the prior answer (continuation) before
    // dispatch — Arena can route, substitute or drift past the
    // click, and an answer attributed to another model (or to no
    // proven model) must never be served as this model's answer.
    // The expected label is the dispatch-proven one; with no
    // expected model, a bound context label is the routed model.
    // With neither, no model identity is claimed for the turn and
    // there is nothing to attribute against.
    const landedLabel = dispatchLabel ?? dispatchAttribution
      ?? this.#context?.modelLabel ?? null
    const landedLabelForms = landedLabel
      ? [...new Set([landedLabel, ...knownLabels].filter(Boolean))]
      : []
    await this.#requireValid(target,
      { section: sectionId, expectedAnswers })
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    emit("turn-prepare", { counts: { expected: expectedAnswers } })
    // H52-1: re-prove the draft/composer state immediately before
    // fill. The first guard ran before model selection/validation;
    // a user draft typed in that window must refuse here, never be
    // silently overwritten and sent. The fill evaluate re-proves
    // atomically as well, closing the snapshot-to-fill race.
    snap = await this.snapshot(target, { knownLabels,
      echoPrompt: prompt })
    refreshEchoBaseline(snap)
    if (snap.answers.length !== expectedAnswers)
      throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
        "Arena answer count drifted before the composer fill; nothing was edited or dispatched — check the Arena tab/thread, then send again deliberately",
        { notDispatched: true,
          innerStage: "conflict-answer-count",
          nextStep: "check the Arena tab/thread first, then send again deliberately; nothing was dispatched" })
    assertNoForeignDraft(snap, "immediately before the composer fill")
    if ((snap.composer.attachmentCount ?? 0) > 0)
      throw arenaAttachmentError("this turn")
    if (arenaGenerating(snap)) throw arenaBusyError("this turn")
    const filled = await this.#dom(target, "fillComposer",
      { text: prompt, expectedDrafts })
    if (filled?.busy) throw arenaBusyError("this turn")
    if (filled?.stale) throw staleMutationError("fillComposer")
    if (filled?.foreignAttachment)
      throw arenaAttachmentError("this turn")
    if (filled?.foreignDraft)
      throw foreignDraftError("at the composer fill")
    if (!filled?.ok) throw ambiguous("composer", filled?.count ?? 0)
    // The composer state may land after the fill evaluate returns;
    // poll for the exact prompt instead of one fixed-delay sample
    // misreading a slow render as an altered prompt. The draft
    // validation right below re-reads the full snapshot (challenge
    // included), so this settle only proves the composer value.
    snap = await this.#settleSnapshot(target,
      (s) => normalize(s.composer?.value) === normalize(prompt),
      { signal })
    if (normalize(snap.composer.value) !== normalize(prompt))
      throw arenaCandidateError("BROWSER_COMPOSER_MISMATCH",
        "The Arena composer altered the prompt; nothing was sent",
        { notDispatched: true, innerStage: "composer-fill" })
    emit("composer-filled", { counts: { expected: expectedAnswers } })
    // Send message exists only with a non-empty draft: validate the
    // full locator set in the draft phase immediately before dispatch.
    const sendDeadline = Date.now() + 5_000
    for (;;) {
      snap = await this.snapshot(target, { knownLabels })
      if (snap.send.count === 1 && snap.send.enabled) break
      if (Date.now() > sendDeadline)
        throw arenaCandidateError("BROWSER_SEND_DISABLED",
          "Arena Send message control did not appear uniquely after filling the composer; nothing was dispatched",
          { notDispatched: true })
      try { await delay(150, signal) } catch {
        throw arenaAbortError(ctx, "snapshot", { stage: "send" })
      }
    }
    await this.#requireValid(target,
      { section: sectionId, phase: "draft", expectedAnswers })
    if (beforeSubmit) {
      // Bounded dispatch gate (H49-9): the caller gate (probe
      // stagger / checkpoint stamp) was awaited unbounded and
      // abort-blind, so a hung gate held the filled turn past its
      // host-turn budget and an abort during the wait was seen
      // only if the gate eventually resolved. Race the gate
      // against the abort signal and the deadline (polled, so
      // challenge/pacing credit pushing the deadline out is
      // honoured); any stop here is provably before the click:
      // exact not-dispatched, zero Send clicks, and a late gate
      // settlement is swallowed, never a late dispatch.
      const stampGateStop = (error) => {
        // An explicit dispatch verdict from the gate stands: a
        // checkpoint refusal after an earlier internal send landed
        // carries notDispatched:false, and stamping true here would
        // launder the whole turn into a resendable non-dispatch.
        const priorVerdict = error?.notDispatched === false
          || error?.dispatched === true
        try {
          Object.defineProperties(error, {
            ...(error?.notDispatched === undefined
              && error?.dispatched === undefined
              ? { notDispatched: { value: true, configurable: true } }
              : {}),
            ...(error?.innerStage ? {} : { innerStage: {
              configurable: true, value: error?.hostTurnTimeout
                ? "turn-deadline" : "arena-prepare" } }),
            ...(error?.nextStep ? {} : { nextStep: {
              configurable: true, value: priorVerdict
                ? "do not resend this turn; an earlier send already "
                  + "reached the website and must be reconciled "
                  + "from tab evidence"
                : "start a new deliberate turn; nothing was "
                  + "dispatched and the Arena Send control was "
                  + "not clicked" } })
          })
        } catch { /* a frozen abort reason keeps its exact shape */ }
        return error
      }
      try {
        signal?.throwIfAborted()
        ctx.deadline.assert("arena-prepare", { dispatched: false })
      } catch (error) { throw stampGateStop(error) }
      const gate = Promise.resolve().then(() => beforeSubmit())
      gate.catch(() => { /* late settlement after the bound */ })
      let onAbort = null, pollTimer = null
      const bound = new Promise((_, reject) => {
        if (signal) {
          onAbort = () => reject(signal.reason)
          signal.addEventListener("abort", onAbort, { once: true })
        }
        const poll = () => {
          if (ctx.deadline.expired()) {
            try {
              ctx.deadline.assert("arena-prepare",
                { dispatched: false })
            } catch (error) { reject(error); return }
            reject(arenaCandidateError("BROWSER_HOST_TURN_TIMEOUT",
              "Arena dispatch gate exceeded the host-turn deadline; nothing was dispatched",
              { notDispatched: true, innerStage: "turn-deadline" }))
            return
          }
          pollTimer = setTimeout(poll,
            Math.min(250, Math.max(10, ctx.deadline.remainingMs())))
        }
        poll()
      })
      try { await Promise.race([gate, bound]) }
      catch (error) { throw stampGateStop(error) }
      finally {
        if (pollTimer) clearTimeout(pollTimer)
        if (onAbort) signal?.removeEventListener?.("abort", onAbort)
      }
      try {
        signal?.throwIfAborted()
        ctx.deadline.assert("arena-prepare", { dispatched: false })
      } catch (error) { throw stampGateStop(error) }
      snap = await this.snapshot(target, { knownLabels })
      if (normalize(snap.composer.value) !== normalize(prompt)
        || snap.answers.length !== expectedAnswers
        || snap.termsDialog || snap.challenge)
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena surface changed during the dispatch gate; nothing was dispatched and the draft state must be checked in the Arena tab before sending again",
          { notDispatched: true,
            innerStage: "conflict-surface-drift" })
      await this.#requireValid(target,
        { section: sectionId, phase: "draft", expectedAnswers })
    }
    // Dispatch-boundary surface proof, run on the snapshot taken
    // immediately before the click and again after the identity
    // re-proof below (which opens/closes the picker): the FULL
    // surface validate() proved earlier — mode, modality/section,
    // login, generating, Send, composer/model/new-chat locators —
    // plus challenge, Terms, quota, exact draft, exact answer
    // count and history hashes, no mention chip, and — for
    // continuations — the routed attribution must still match
    // (D31-3: a subset proof let mode/login/generating drift
    // during the picker re-proof fire Send). Any drift is
    // not-dispatched with its exact code/stage/next step, never a
    // send on an unproven surface.
    const assertDispatchSurface = (value) => {
      if (value.challenge)
        throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
          "Arena challenge appeared before dispatch; solve it yourself in the browser window, nothing was dispatched",
          { notDispatched: true, challengeWaiting: true,
            innerStage: "gate-challenge",
            nextStep: "solve the challenge in the Arena tab, then send again; nothing was dispatched" })
      if (value.termsDialog)
        throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
          "Arena Terms dialog appeared before dispatch; it is never accepted automatically and nothing was dispatched",
          { notDispatched: true, humanChoiceRequired: true,
            innerStage: "gate-terms",
            nextStep: "make the Arena Terms choice yourself in the Arena tab, then send again; nothing was dispatched" })
      if (value.quotaGate)
        throw arenaCandidateError("BROWSER_SITE_ERROR",
          "Arena quota/limit gate appeared before dispatch; nothing was dispatched or resent",
          { notDispatched: true, quotaGate: value.quotaGate,
            innerStage: "gate-quota",
            nextStep: "wait for the Arena quota/limit gate to clear in the Arena tab, then send again; nothing was dispatched" })
      if (value.loginCount > 0)
        throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
          "Arena sign-in wall appeared before dispatch; nothing was dispatched",
          { notDispatched: true, innerStage: "gate-login",
            nextStep: "sign in manually in the Arena tab, then send again; nothing was dispatched" })
      if (value.mode?.count !== 1 || value.mode?.current !== "Chat")
        throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
          `Arena mode drifted before dispatch: expected exactly one Mode trigger on Chat, now ${value.mode?.count ?? 0} trigger(s) on ${value.mode?.current ?? "unknown"}; nothing was dispatched and the draft is left in the composer`,
          { notDispatched: true, innerStage: "arena-mode-value",
            nextStep: "check the Mode control in the Arena tab is on Chat, then send again; nothing was dispatched" })
      if (value.modality?.count !== 1
        || MODALITY_TO_SECTION[value.modality?.current] !== sectionId)
        throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
          `Arena modality drifted before dispatch: expected section ${sectionId}, now ${value.modality?.count ?? 0} trigger(s) on ${value.modality?.current ?? "unknown"}; nothing was dispatched and the draft is left in the composer`,
          { notDispatched: true, innerStage: "arena-identity-section",
            nextStep: "check the Modality control in the Arena tab matches this conversation's section, then send again; nothing was dispatched" })
      if ((value.composer?.attachmentCount ?? 0) > 0)
        throw arenaAttachmentError("this turn")
      if (arenaGenerating(value))
        throw arenaCandidateError("BROWSER_CONVERSATION_BUSY",
          `An Arena generation started before dispatch (${value.generatingText ? "Generating text showing" : "an enabled Stop control showing"}); nothing was dispatched and the draft is left in the composer`,
          { notDispatched: true, innerStage: "conversation-busy",
            nextStep: "wait for the running Arena generation in the tab to finish, check the thread, then send again; nothing was dispatched" })
      if (value.composer?.count !== 1 || !value.composer?.editable
        || value.modelTrigger?.count !== 1
        || value.newChat?.count !== 1)
        throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
          `Arena dispatch locators drifted before dispatch (composer ${value.composer?.count ?? 0}${value.composer?.editable ? "" : " not editable"}, model trigger ${value.modelTrigger?.count ?? 0}, new chat ${value.newChat?.count ?? 0}); exactly one of each is required, nothing was dispatched`,
          { notDispatched: true,
            innerStage: value.composer?.count !== 1
              || !value.composer?.editable ? "composer"
              : value.modelTrigger?.count !== 1
                ? "arena-picker-trigger" : "new-chat",
            nextStep: "check the Arena tab layout yourself, then send again; nothing was dispatched" })
      if (value.send?.count !== 1 || !value.send?.enabled)
        throw arenaCandidateError("BROWSER_SEND_DISABLED",
          `Arena Send message control drifted before dispatch (${value.send?.count ?? 0} control(s)${value.send?.enabled ? "" : ", disabled"}); it was not clicked and nothing was dispatched`,
          { notDispatched: true, innerStage: "send",
            nextStep: "check the Arena tab composer enables exactly one Send message control, then send again; nothing was dispatched" })
      if (normalize(value.composer.value) !== normalize(prompt)
        || value.answers.length !== expectedAnswers)
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena surface changed immediately before dispatch; nothing was dispatched and the draft state must be checked in the Arena tab before sending again",
          { notDispatched: true,
            innerStage: "conflict-surface-drift",
            nextStep: "check the draft and thread in the Arena tab, then send again deliberately; nothing was dispatched" })
      // Same-count thread switch at the boundary: the retained-tail
      // history hashes must still prove this exact thread.
      for (let i = 0; i < expectedAnswerHashes.length; i++)
        if (digest((value.answers[tailOffset + i]?.text ?? "").trim())
          !== expectedAnswerHashes[i])
          throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
            "Arena answer history drifted immediately before dispatch; nothing was dispatched or resent",
            { notDispatched: true,
              innerStage: "conflict-answer-history",
              nextStep: "reopen the proven thread in the Arena tab, then send again deliberately; nothing was dispatched" })
      if (value.mentions?.length)
        throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
          "Arena mention chip appeared before dispatch; the selected-model surface drifted, nothing was dispatched — check the Arena tab composer, then send again deliberately",
          { notDispatched: true,
            innerStage: "arena-identity-mentions",
            nextStep: "check the Arena tab composer mention chip, then send again deliberately; nothing was dispatched" })
      if (dispatchAttribution) {
        const routed = value.answers.at(-1)?.modelLabel
        if (!routed
          || (!arenaLabelMatches(routed, dispatchAttribution)
            && canonicalArenaModelLabel(routed)
              !== dispatchAttribution))
          throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
            `Arena routed model attribution drifted before dispatch: expected ${dispatchAttribution}; nothing was substituted or dispatched — check the Arena tab thread, then send again deliberately`,
            { notDispatched: true,
              innerStage: "arena-identity-attribution" })
      }
    }
    snap = await this.snapshot(target, { knownLabels,
      echoPrompt: prompt })
    assertDispatchSurface(snap)
    refreshEchoBaseline(snap)
    // H22-4: re-prove the fresh turn's selected picker row at the
    // dispatch boundary, after the caller gate. Drift (or an
    // unprovable selection) fails closed here, before the Send
    // click, with the draft left in the composer.
    if (dispatchLabel) {
      await this.#verifySelectedAtDispatch(
        target, dispatchLabel, sectionId)
      this.#throwIfAborted(ctx, "arena-prepare")
      snap = await this.snapshot(target, { knownLabels,
        echoPrompt: prompt })
      assertDispatchSurface(snap)
      refreshEchoBaseline(snap)
    }
    // Pre-dispatch error baseline, refreshed immediately before
    // the click: an error banner that already exists here must
    // never be read after dispatch as this turn's terminal
    // failure. Only a new/changed banner (count growth or a text
    // not in the baseline multiset) is this turn's evidence; an
    // unchanged banner beside no answer is indistinguishable from
    // a refusal and ends uncertain, never a clean failure that
    // invites a resend.
    const errorBaseline = { count: snap.errorCount ?? 0,
      texts: Array.isArray(snap.errorTexts)
        ? [...snap.errorTexts] : null }
    // Answer-history baseline from this same final pre-click
    // snapshot (D31-4): completion re-proves every prior answer
    // hash, so a same-count thread switch past the click cannot
    // return another thread's answer as this turn — including
    // when the caller supplied no expectedAnswerHashes.
    const baselineAnswerHashes = snap.answers.map((answer) =>
      digest((answer.text ?? "").trim()))
    // Dispatch identity baseline from this same final pre-click
    // snapshot (H46-1): the exact composer element holding the
    // proven draft and the conversation path/url identity, so a
    // fresh-turn answer can be bound to this dispatch instead of
    // a foreign thread switched to past the click.
    const dispatchComposerKey = snap.composerKey ?? null
    const dispatchUrlKey = snap.urlKey ?? null
    const dispatchPath = snap.path ?? null
    const errorEvidence = (value) => {
      const count = value.errorCount ?? 0
      if (!count) return "none"
      if (count > errorBaseline.count) return "new"
      if (Array.isArray(value.errorTexts) && errorBaseline.texts) {
        const remaining = new Map()
        for (const text of errorBaseline.texts)
          remaining.set(text, (remaining.get(text) ?? 0) + 1)
        for (const text of value.errorTexts) {
          const left = remaining.get(text) ?? 0
          if (!left) return "new"
          remaining.set(text, left - 1)
        }
        // Truncated text evidence cannot prove the banner is the
        // same one that existed before dispatch.
        if (count > value.errorTexts.length
          || errorBaseline.count > errorBaseline.texts.length)
          return "indistinguishable"
        return "pre-existing"
      }
      return errorBaseline.count ? "indistinguishable" : "new"
    }
    this.#throwIfAborted(ctx, "send-click")
    ctx.deadline.assert("dispatch", { dispatched: false })
    ctx.dispatched = true
    try { onSubmit?.() } catch (error) {
      // The claim callback threw before any click evaluate was
      // handed off: provably not dispatched, never a raw error
      // beside a claimed-dispatch flag (D35-12/H42-8).
      ctx.dispatched = false
      if (error && typeof error === "object"
          && error.notDispatched === undefined) {
        try {
          Object.defineProperties(error, {
            notDispatched: { value: true, configurable: true },
            ...(error.innerStage ? {} : { innerStage: {
              value: "send-click", configurable: true } }),
            ...(error.nextStep ? {} : { nextStep: {
              value: "start a new deliberate turn; nothing was dispatched and the Arena Send control was not clicked",
              configurable: true } })
          })
        } catch { /* frozen error keeps its exact shape */ }
      }
      throw error
    }
    // Re-gate after onSubmit (H49-10): an abort or deadline
    // expiry landing inside the onSubmit callback must stop the
    // click here, provably not dispatched. The #dom abort race
    // cannot recall an evaluate already handed to the page, so
    // checking only before onSubmit still fired Send after a
    // cancel. Reset the claimed-dispatch flag and stamp the
    // exact stage/next step so the monitor and the runtime's
    // submitted-reset read not-dispatched, never uncertain.
    try {
      signal?.throwIfAborted()
      ctx.deadline.assert("dispatch", { dispatched: false })
    } catch (error) {
      ctx.dispatched = false
      try {
        Object.defineProperties(error, {
          notDispatched: { value: true, configurable: true },
          innerStage: { configurable: true, value:
            error?.hostTurnTimeout ? "turn-deadline" : "send-click" },
          nextStep: { configurable: true, value:
            "start a new deliberate turn; nothing was dispatched "
            + "and the Arena Send control was not clicked" }
        })
      } catch { /* a frozen abort reason keeps its exact shape */ }
      throw error
    }
    emit("dispatch", { outcome: "dispatched", dispatchCount: 1,
      counts: { expected: expectedAnswers } })
    // Past onSubmit the turn is claimed dispatched: an evaluate
    // throw here may mean the click landed, so it is classified
    // uncertain/notDispatched:false, never a raw error a caller
    // could misread as not-delivered and resend.
    let clicked
    try {
      // H68-4: the click evaluate re-proves the exact prompt
      // draft and the proven composer identity atomically; a
      // swapped draft or foreign composer refuses not-dispatched
      // instead of being sent.
      clicked = await this.#dom(target, "clickSend",
        { expectedDraft: prompt,
          expectedComposerKey: dispatchComposerKey })
    } catch (error) {
      // H68-2: an abort/deadline verdict proving the click was
      // never released to the page (notDispatched with
      // clickNotDelivered proof) stands exactly; only a failure
      // that may have landed is uncertain. Reset the claimed
      // dispatch so downstream classification reads the truth.
      if (error?.notDispatched === true
          && error?.clickNotDelivered === true) {
        ctx.dispatched = false
        throw error
      }
      throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
        "Arena Send click evaluate failed after dispatch was claimed; the turn may have been delivered, is recorded uncertain and will not be resent",
        { notDispatched: false, innerStage: "send-click",
          nextStep: "check the Arena tab/thread for the dispatched turn first; do not resend it" })
    }
    if (!clicked?.ok) {
      // clickUnique returns ok:false only BEFORE el.click()
      // (count !== 1, disabled, or obstructed), so this send
      // provably never clicked: not-dispatched and safe to retry
      // deliberately, never uncertain. Only an evaluate throw
      // above (click may have landed) stays uncertain. Reset the
      // claimed-dispatch flag so deadline/challenge classification
      // downstream also reads not-dispatched; the runtime resets
      // entry.submitted from the notDispatched flag.
      ctx.dispatched = false
      if (clicked?.composerAmbiguous)
        throw arenaComposerAmbiguousError("this turn",
          clicked.count ?? 0)
      if (clicked?.draftDrift)
        throw arenaDraftDriftError("clickSend")
      if (clicked?.composerIdentityDrift)
        throw arenaComposerIdentityError("clickSend")
      if (clicked?.foreignAttachment)
        throw arenaAttachmentError("this turn")
      if (clicked?.busy) throw arenaBusyError("this turn")
      if (clicked?.stale) throw staleMutationError("send")
      if (clicked?.obstructed)
        throw arenaCandidateError("BROWSER_CONTROL_OBSTRUCTED",
          `Arena Send message control is obstructed/clipped/inert (${clicked.reason ?? "obstructed"}) at dispatch; it was not clicked and nothing was dispatched — resolve the website overlay manually, then send again`,
          { notDispatched: true, innerStage: "send-click" })
      if (clicked?.disabled)
        throw arenaCandidateError("BROWSER_SEND_DISABLED",
          "Arena Send message control was disabled at dispatch; it was not clicked and nothing was dispatched — wait for the composer to enable Send, then send again",
          { notDispatched: true, innerStage: "send-click" })
      throw ambiguous("send", clicked?.count ?? 0)
    }
    try { ctx.onDispatch?.() } catch { /* best-effort */ }
    void timeoutMs
    let lastText = null, stableSince = Date.now(), sawBusy = false,
      quotaSince = null, preExistingErrorSince = null,
      dispatchEvidence = false, echoBoundEvidence = false,
      strongEvidence = false, prevCandidateText = null,
      strongCandidateText = null
    // Thread identity pairs (composer element + URL) on which a
    // prompt echo was sampled beside busy/streaming activity
    // (H65-2): the genuine fresh turn remounts the composer and
    // lands on its conversation URL before the first poll, so
    // neither dispatch pin survives, yet echo+activity sampled on
    // the exact pair that later serves is dispatch-bound proof.
    const echoActivityPairs = new Set()
    let lastSnapshotError = null
    for (;;) {
      // H72-4: the completion wait honours an abort promptly at
      // arena-uncertain-turn (dispatched, do-not-resend). The old
      // signal-blind delay plus catch-to-null snapshot swallowed
      // the snapshot's own precise abort verdict every poll, so
      // the turn hung to the deadline and reported a generic
      // uncertain verdict with no stage or next step.
      try { await delay(300, signal) } catch {
        throw arenaAbortError(ctx, "snapshot",
          { stage: "arena-uncertain-turn" })
      }
      snap = await this.snapshot(target, { knownLabels,
        echoPrompt: prompt }).catch((error) => {
          const verdict = arenaSnapshotWaitVerdict(error, ctx)
          if (verdict) throw verdict
          if (!error?.hostTurnTimeout) lastSnapshotError = error
          return null
        })
      if (!snap) {
        if (signal?.aborted)
          throw arenaAbortError(ctx, "snapshot",
            { stage: "arena-uncertain-turn" })
        if (ctx.deadline.expired())
          throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
            "Arena turn outcome could not be read within the bound"
            + arenaSnapshotErrorTag(lastSnapshotError)
            + "; recorded uncertain, never resent — check the Arena tab/thread first",
            { notDispatched: false, innerStage: "turn-snapshot",
              nextStep: "check the Arena tab/thread for the dispatched turn first; do not resend it" })
        continue
      }
      lastSnapshotError = null
      // Dispatch identity + echo are computed before every verdict
      // below (H52-2/H52-3) so no branch decides dispatch truth
      // without them. echoNow means the prompt echo newly appeared
      // after dispatch, against the baseline refreshed immediately
      // before the click.
      const sameComposer = Boolean(dispatchComposerKey)
        && snap.composerKey === dispatchComposerKey
      const pathPin = dispatchUrlKey
        ? snap.urlKey === dispatchUrlKey
        : Boolean(dispatchPath) && snap.path === dispatchPath
      const identityNow = sameComposer || pathPin
      // Both pins, where both were provable at dispatch: the exact
      // composer element that held the draft AND the pinned
      // conversation path/url. A reused composer element in a
      // foreign thread (path moved) is not strong identity.
      const strongIdentity = pathPin
        && (sameComposer || !dispatchComposerKey)
      const composerEmptyNow = snap.composer?.count === 1
        && !String(snap.composer.value ?? "").trim()
      const echoNow = Boolean(baselineEcho
        && Number.isInteger(snap.promptEcho?.exact)
        && Number.isInteger(snap.promptEcho?.body)
        && (snap.promptEcho.exact > baselineEcho.exact
          || (echoNeedleLength >= 12
            && snap.promptEcho.body > baselineEcho.body)))
      // Generation is finished only when BOTH signals clear: an
      // enabled Stop control alone (Generating text already gone
      // or drifted), or Generating text alone, still means the
      // turn is generating, so its text is partial and must never
      // be served as final. sawBusy records either signal too
      // (D35-5): a busy phase proven by one signal is still a busy
      // phase for the Terms/error uncertain stamps below.
      const generating = arenaGenerating(snap)
      if (generating && !sawBusy) {
        sawBusy = true; emit("busy-seen", {}) }
      // Dispatch-bound evidence (fresh H46-1, tightened H52-2 and
      // H65-2; continuation H72-3), sampled every poll and bound
      // to this dispatch. The single-pin identity (identityNow)
      // is neither sufficient nor necessary proof on its own:
      // - NOT sufficient: busy/streaming beside only one pin — a
      //   reused composer element in a foreign thread (path moved,
      //   no prompt echo), or the generic fresh path beside a
      //   remounted foreign composer — earned evidence and served
      //   the foreign answer. Activity evidence now requires BOTH
      //   pins (strongIdentity), or the echo leg below.
      // - NOT necessary: the genuine turn can remount the composer
      //   AND land on its conversation URL before the first poll,
      //   so neither dispatch pin survives; it was refused despite
      //   its prompt echo. Echo newly appearing after dispatch,
      //   sampled beside busy/streaming activity on the exact
      //   composer+URL pair that later serves, is bound proof.
      // Echo alone beside a foreign composer+path still earns
      // nothing (a foreign thread can hold the same prompt
      // bubble), and a static empty composer beside a reused
      // element in a foreign thread earns nothing.
      // H72-3: a continuation's history hashes prove only that
      // the prior answers still match — a foreign/manual answer
      // landing in the same proven thread (our click never
      // producing a generation, no prompt echo newly visible)
      // grew the count by one beside matching history, matching
      // attribution and a cleared composer, and was served as
      // this turn. Continuations therefore earn evidence only
      // from busy/streaming beside both pins or a newly visible
      // prompt echo leg; a cleared composer beside both pins is
      // fresh-turn evidence only, because on a continuation the
      // click itself clears the composer even when the landed
      // answer is not this prompt's.
      const pairKey = typeof snap.composerKey === "string"
          && snap.composerKey
          && (typeof snap.urlKey === "string" && snap.urlKey
            || typeof snap.path === "string" && snap.path)
        ? `${snap.composerKey}\0${snap.urlKey ?? snap.path}` : null
      {
        if (echoNow && strongIdentity) {
          echoBoundEvidence = true
          dispatchEvidence = true
        }
        const candidateText = snap.answers.length
            === expectedAnswers + 1
          ? snap.answers.at(-1).text : null
        const streaming = Boolean(candidateText
          && prevCandidateText
          && candidateText.length > prevCandidateText.length
          && candidateText.startsWith(prevCandidateText))
        if (strongIdentity && snap.answers.length <= expectedAnswers + 1
          && (generating || streaming
            || (freshTurn && composerEmptyNow))) {
          strongEvidence = true
          dispatchEvidence = true
        }
        if (echoNow && pairKey && (generating || streaming)
          && snap.answers.length <= expectedAnswers + 1) {
          echoActivityPairs.add(pairKey)
          dispatchEvidence = true
        }
        // Continuity leg: a candidate prefix first sampled beside
        // BOTH pins, then growing beside a surviving pin while
        // the other lands (conversation URL), is the same bound
        // turn. A foreign candidate first appears after the move,
        // so it has no strong-sampled prefix and earns nothing.
        if (streaming && identityNow && strongCandidateText
          && prevCandidateText?.startsWith(strongCandidateText)) {
          strongEvidence = true
          dispatchEvidence = true
        }
        if (strongIdentity && candidateText)
          strongCandidateText = candidateText
        if (candidateText !== null)
          prevCandidateText = candidateText
      }
      if (snap.termsDialog) {
        const retained = normalize(snap.composer.value)
          === normalize(prompt)
        // H22-2/H52-3: a retained draft alone never proves
        // non-dispatch beside dispatch evidence — generation
        // (Generating text, an enabled Stop, or a busy phase
        // already seen), a prompt echo newly visible after the
        // click, evidence latched on an earlier poll, or a new
        // answer. The click may have delivered the turn while the
        // draft text still shows, so that shape is
        // uncertain/do-not-resend, never the not-dispatched stamp
        // that invites a duplicate resend.
        const evidencePresent = generating || sawBusy || echoNow
          || dispatchEvidence
          || snap.answers.length !== expectedAnswers
        if (retained && snap.answers.length === expectedAnswers
          && !evidencePresent)
          throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
            "Arena Terms dialog appeared on first send with the exact draft retained in the composer, no new answer, no generation running (no Generating text, no enabled Stop) and no prompt echo newly visible; that proves this turn was not dispatched. Accept or decline the Terms yourself in the Arena tab, check the thread and retained draft there first, then send again deliberately. Nothing was auto-accepted or resent.",
            { notDispatched: true, humanChoiceRequired: true,
              innerStage: "gate-terms",
              nextStep: "make the Arena Terms choice yourself in the Arena tab, check the thread and retained draft there, then send again deliberately; nothing was dispatched" })
        if (retained && snap.answers.length === expectedAnswers)
          throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
            "Arena Terms dialog appeared after the Send click with the draft retained but generation/dispatch evidence present (generation running or already seen, a prompt echo newly visible after the click, or dispatch evidence latched on an earlier poll); the turn may already be dispatched, so it is recorded uncertain and must not be resent — check the Arena tab/thread first, make the Terms choice yourself there, and only send again if the thread proves no turn was delivered",
            { notDispatched: false, humanChoiceRequired: true,
              innerStage: "gate-terms",
              nextStep: "check the Arena tab/thread first and make the Terms choice yourself there; do not resend the dispatched turn" })
        throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
          "Arena Terms dialog appeared after dispatch with no retained draft proof; recorded uncertain and must not be resent — check the Arena tab/thread first and make the Terms choice yourself there",
          { notDispatched: false, humanChoiceRequired: true,
            innerStage: "gate-terms",
            nextStep: "check the Arena tab/thread first and make the Terms choice yourself there; do not resend the dispatched turn" })
      }
      if (snap.challenge) {
        if (!ctx.captchaPause) {
          // Notify even when not pausing in-call (DeepSeek/generic
          // contract): the runtime persists the paused checkpoint
          // and holds the site gate from this signal.
          if (!ctx.challengeActive) {
            ctx.challengeActive = true
            try { ctx.onChallenge?.(true) } catch { /* best-effort */ }
          }
          throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
            "Arena challenge appeared after dispatch; the dispatched turn is never resent",
            { notDispatched: false, challengeWaiting: true,
              innerStage: "gate-challenge",
              nextStep: "solve the challenge yourself in the Arena tab and check the thread for the dispatched turn first; do not resend it" })
        }
        snap = await this.#pauseForChallenge(
          target, knownLabels, ctx, snap)
        continue
      }
      // Quota gate after dispatch with no new answer is terminal
      // site-refused evidence even beside a parked Stop/Generating
      // (busy must not veto it into an uncertain bound-length
      // timeout). A short stability window keeps a transient banner
      // flap from killing a recovering turn; an answer landing
      // resets it and the landed-answer branch decides instead.
      if (snap.quotaGate && snap.answers.length === expectedAnswers) {
        quotaSince ??= Date.now()
        if (Date.now() - quotaSince >= 1000)
          throw arenaCandidateError("BROWSER_SITE_ERROR",
            "Arena quota/limit gate refused the turn; never resent",
            { notDispatched: false, quotaGate: snap.quotaGate,
              innerStage: "gate-quota",
              nextStep: "wait for the Arena quota/limit gate to clear in the Arena tab and check the thread first; do not resend the dispatched turn" })
      } else quotaSince = null
      if (snap.answers.length > expectedAnswers + 1)
        throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
          "More than one new Arena assistant answer appeared in one turn; refusing to merge or guess, never resent",
          { notDispatched: false, innerStage: "answer-shape",
            nextStep: "check the Arena tab/thread first; do not resend the dispatched turn" })
      if (snap.answers.length === expectedAnswers + 1) {
        const latest = snap.answers.at(-1)
        if (latest.text !== lastText) {
          lastText = latest.text; stableSince = Date.now()
        }
        preExistingErrorSince = null
        const done = !generating
          && latest.actions.like && latest.actions.dislike
          && latest.actions.copy
          && Boolean(snap.composer.name?.startsWith("Ask followup"))
        // Only a new/changed error (or the quota gate, which was
        // proven absent immediately before dispatch) beside a
        // landed answer is ambiguous. A banner unchanged from
        // before dispatch is not this turn's failure and must not
        // veto a completing answer. This verdict runs BEFORE the
        // completion return (D31-6): a completed answer beside a
        // fresh error banner was previously returned with the
        // banner silently ignored.
        if ((errorEvidence(snap) === "new" || snap.quotaGate)
          && !generating)
          throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
            "Arena new error/quota surface beside a landed answer is ambiguous; the answer is not served as final; do not resend the dispatched turn — check the Arena tab/thread first",
            { notDispatched: false,
              innerStage: snap.quotaGate ? "gate-quota" : "answer-shape",
              ...(snap.quotaGate ? { quotaGate: snap.quotaGate } : {}),
              nextStep: "check the Arena tab/thread and its error banner first; do not resend the dispatched turn" })
        if (done && Date.now() - stableSince >= 600) {
          // H42-4: the exact prompt draft still sitting in the
          // composer beside a completed answer means this turn's
          // dispatch is not proven to be what produced that answer
          // (another prompt's answer can land while our draft stays
          // unsent). A retained draft beside generation evidence
          // never proves non-dispatch either (H22-2: the Send click
          // was delivered), so this is ambiguous/do-not-resend at
          // composer-draft, never the foreign answer served as ours
          // and never a clean retry. A different follow-up draft
          // typed during generation does not veto the answer.
          if (String(prompt ?? "").trim()
              && normalize(snap.composer.value) === normalize(prompt))
            throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
              "Arena completed answer landed while the exact prompt draft is still retained in the composer; the answer is not proven to belong to this turn, is not served as final, and the dispatched turn is recorded uncertain — check the Arena tab/thread and the retained draft first; do not resend the dispatched turn",
              { notDispatched: false, innerStage: "composer-draft",
                nextStep: "check the Arena tab/thread and the retained draft first; do not resend the dispatched turn" })
          // D31-4: re-prove the prior answer history at
          // completion against the dispatch baseline (and the
          // caller's retained-tail hashes). Drift means the
          // landed answer belongs to an unproven thread: fail
          // closed dispatched/do-not-resend, never serve it.
          for (let i = 0; i < baselineAnswerHashes.length; i++)
            if (digest((snap.answers[i]?.text ?? "").trim())
              !== baselineAnswerHashes[i])
              throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
                "Arena answer history drifted after dispatch; the landed answer is not proven to belong to this conversation, is not served as final; do not resend the dispatched turn — check the Arena tab/thread first",
                { notDispatched: false,
                  innerStage: "conflict-answer-history",
                  nextStep: "check the Arena tab/thread first; do not resend the dispatched turn" })
          if (!latest.text.trim())
            throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
              "Arena completed answer is empty; refusing to serve it as a final answer",
              { notDispatched: false, innerStage: "answer-empty",
                nextStep: "check the Arena tab/thread first; do not resend the dispatched turn" })
          // D35-4: prove the landed answer is attributed to the
          // routed/selected model before serving it as that
          // model's answer. A different attribution is a
          // substitution/routing drift; a missing/unproven label
          // proves nothing. Either way the dispatched turn is
          // uncertain/do-not-resend, never a clean retry.
          if (landedLabelForms.length) {
            const landed = latest.modelLabel
            const attributed = Boolean(landed)
              && landedLabelForms.some((form) =>
                arenaLabelMatches(landed, form)
                || canonicalArenaModelLabel(landed) === form
                || canonicalArenaModelLabel(landed)
                  === canonicalArenaModelLabel(form))
            if (!attributed)
              throw arenaCandidateError(
                "BROWSER_ARENA_IDENTITY_DRIFT",
                `Arena landed answer attribution ${landed ? `is ${canonicalArenaModelLabel(landed) ?? landed}` : "is missing/unproven"}, not the routed/selected model ${landedLabel}; the answer is not served as that model's answer and the dispatched turn is recorded uncertain — do not resend it, check the Arena tab/thread and its model attribution first`,
                { notDispatched: false,
                  innerStage: "arena-identity-attribution",
                  nextStep: "check the Arena tab/thread model attribution first; do not resend the dispatched turn" })
          }
          // H46-1/H52-2/H65-2/H72-3 serving gate: every answer
          // (fresh or continuation) is served only on evidence
          // bound to this dispatch — busy->clear/streaming (plus
          // composer-clear on a fresh turn only) sampled beside
          // BOTH identity pins with a pin still in view; prompt
          // echo newly appearing after dispatch sampled beside
          // both pins and still visible; echo still visible beside
          // a dispatch pin with the composer cleared; or echo
          // sampled beside busy/streaming on the exact
          // composer+URL pair now serving (the genuine remount +
          // conversation-URL landing that breaks both pins).
          // Busy beside a single pin (reused composer in a foreign
          // thread, or the generic fresh path beside a foreign
          // composer), echo alone beside a foreign composer+path,
          // a static empty composer beside a reused element, and
          // the identity pin alone are corroboration only, never
          // proof: a foreign thread can present all of them. On a
          // continuation a cleared composer beside both pins is
          // also only corroboration: the click clears it even when
          // a foreign/manual answer lands in the proven thread.
          // Without bound evidence the landed answer may be a
          // foreign/manual answer, so it fails dispatched
          // conflict-thread-unproven, never served and never a
          // clean retry (never a false not-dispatched either:
          // the Send click was delivered).
          if (!(strongEvidence && identityNow)
            && !(echoBoundEvidence && echoNow)
            && !(echoNow && identityNow && composerEmptyNow)
            && !(echoNow && pairKey && echoActivityPairs.has(pairKey)))
            throw arenaCandidateError(
              "BROWSER_CONVERSATION_CONFLICT",
              `Arena ${freshTurn ? "fresh-turn" : "continuation"} answer landed without dispatch-bound evidence (no busy->clear or streaming growth${freshTurn ? " or composer-clear" : ""} sampled beside both the baseline composer and path pins, no prompt echo newly appearing after dispatch sampled beside both pins or beside busy/streaming on this exact composer+URL pair, and no echo still visible beside a dispatch pin with the composer cleared; busy beside a single pin, echo alone beside a foreign composer/path, ${freshTurn ? "a static empty composer beside a reused element" : "a cleared composer beside both pins"}, matching answer history/attribution, and the identity pin alone are not dispatch proof); the answer is not proven to belong to this turn, is not served as final, and the dispatched turn is recorded uncertain — check the Arena tab/thread first; do not resend the dispatched turn`,
              { notDispatched: false,
                innerStage: "conflict-thread-unproven",
                nextStep: "check the Arena tab/thread first; do not resend the dispatched turn" })
          emit("completion", { outcome: "complete", dispatchCount: 1,
            counts: { ans: snap.answers.length,
              expected: expectedAnswers,
              ansTextLen: Math.min(100_000, latest.text.length) } })
          return latest.text
        }
      } else if (snap.answers.length === expectedAnswers) {
        const evidence = errorEvidence(snap)
        if (!generating && evidence === "new")
          throw arenaCandidateError("BROWSER_SITE_ERROR",
            snap.quotaGate
              ? "Arena quota/limit gate refused the turn; never resent"
              : "Arena site error refused the turn; never resent",
            { notDispatched: false,
              innerStage: snap.quotaGate ? "gate-quota" : "answer-shape",
              nextStep: "check the Arena tab/thread and its error banner first; do not resend the dispatched turn",
              ...(snap.quotaGate ? { quotaGate: snap.quotaGate } : {}) })
        if (!generating && evidence !== "none" && !snap.quotaGate) {
          // Pre-existing/indistinguishable banner, generation
          // idle, no new answer: the banner cannot be told apart
          // from this turn's refusal. A short continuous-idle
          // window (or a busy phase that ended answerless) ends
          // the turn uncertain/dispatch-unknown — never a clean
          // site failure that invites a resend.
          preExistingErrorSince ??= Date.now()
          if (sawBusy
            || Date.now() - preExistingErrorSince >= 3_000)
            throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
              "Arena error banner that already existed before dispatch is still showing with generation idle and no new answer; it cannot be distinguished from this turn's refusal, so the dispatched turn is recorded uncertain (dispatch-unknown) and must not be resent — reconcile the tab before sending again",
              { notDispatched: false, innerStage: "generation-stall",
                nextStep: "check the Arena tab/thread and its error banner first; do not resend the dispatched turn" })
        } else preExistingErrorSince = null
      }
      if (signal?.aborted && !ctx.challengeActive)
        throw arenaAbortError(ctx, "snapshot",
          { stage: "arena-uncertain-turn" })
      if (ctx.deadline.expired())
        throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
          "Arena turn did not complete within the bound; partial text is never served as final and the turn is never resent — check the Arena tab/thread first",
          { notDispatched: false, innerStage: "turn-deadline",
            nextStep: "check the Arena tab/thread for the dispatched turn first; do not resend it" })
    }
  }
}
export function createArenaCandidateDriver(options = {}) {
  return new ArenaCandidateDriver(options)
}
