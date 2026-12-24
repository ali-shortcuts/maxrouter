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
import { createModelIdentity } from "./model-identity.mjs"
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
      ? { humanChoiceRequired: { value: true, configurable: true } } : {})
  })
  return error
}
const ambiguous = (what, count) => arenaCandidateError(
  "BROWSER_LAYOUT_CHANGED",
  `Arena candidate locator for ${what} matched ${count} visible controls; exactly one is required, nothing was clicked or dispatched`,
  { notDispatched: true })

// Canonical catalogue label from a picker option accessible name.
// Vendor prefixes are inconsistent ("Anthropic claude-..." beside a
// bare "claude-..."), so a model-ID-shaped token is the label and the
// full accessible name is kept as fullName; selection suffix-matches
// either form. Labels without an ID-shaped token (Max Router) keep
// their full exact spelling.
export function canonicalArenaModelLabel(rawName) {
  const name = typeof rawName === "string"
    ? rawName.replace(/\s+/g, " ").trim() : ""
  if (!name) return null
  const tokens = name.split(" ")
  const idToken = tokens.find((token) =>
    /^[A-Za-z][\w.]*[-.][\w.-]*\d[\w.-]*$/.test(token)
    || /^[A-Za-z][\w-]*\d[\w.-]*$/.test(token) && token.includes("-"))
  return idToken ?? name
}
export function arenaLabelMatches(rawName, label) {
  if (typeof rawName !== "string" || typeof label !== "string") return false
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
  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim()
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
    const placeholder = el.getAttribute("placeholder")
    if (clean(placeholder)) return clean(placeholder)
    const title = el.getAttribute("title")
    if (clean(title)) return clean(title)
    return clean(el.innerText ?? el.textContent ?? "")
  }
  const disabledOf = (el) => el.disabled === true
    || el.getAttribute("aria-disabled") === "true"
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
      if (!container) continue
      containers.push(container)
      const clone = container.cloneNode(true)
      for (const el of clone.querySelectorAll("*"))
        if (["button", "link"].includes(
          (el.getAttribute("role") || implicitRole(el) || "").toLowerCase()))
          el.remove()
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
      const idTokenOf = (text) => text.split(" ").find((token) =>
        /^[A-Za-z][\w.]*[-.][\w.-]*\d[\w.-]*$/.test(token)
        || /^[A-Za-z][\w-]*\d[\w.-]*$/.test(token)
          && token.includes("-"))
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
      // nodes with block markers so lines stay apart.
      const blockTags = new Set(["P","DIV","LI","PRE","BLOCKQUOTE",
        "H1","H2","H3","H4","TR","SECTION","ARTICLE"])
      let raw = ""
      const walk = (node) => {
        if (node.nodeType === 3) { raw += node.textContent; return }
        const block = blockTags.has(node.tagName)
        if (block) raw += "\n"
        for (const child of node.childNodes) walk(child)
        if (block) raw += "\n"
      }
      walk(clone)
      const lines = raw.split("\n").map((line) => line.trim())
        .filter(Boolean)
      const actions = [...container.querySelectorAll("*")]
        .filter((el) => visible(el) && roleOf(el) === "button")
        .map((el) => nameOf(el))
      found.push({ text: lines.join("\n").trim(), modelLabel,
        actions: { like: actions.includes("Like"),
          dislike: actions.includes("Dislike"),
          copy: actions.includes("Copy"),
          retry: actions.includes("Retry") } })
    }
    return { list: found.reverse(), containers }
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
  const dialogOptions = (kind) => {
    // Mode listbox options / modality dialog buttons, read only while
    // their container is open. Picker dialog is excluded by scope.
    const containers = all().filter((el) => visible(el)
      && (kind === "mode"
        ? roleOf(el) === "listbox"
        : ["dialog", "alertdialog", "menu"].includes(roleOf(el)))
      && !pickerDialog().includes(el))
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
    const login = controls().filter((el) =>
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
    const mentions = controls().filter((el) =>
      ["button", "link"].includes(roleOf(el)) && !inPicker(el)
      && /^@\S/.test(nameOf(el)))
      .map((el) => nameOf(el).slice(1))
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
          && composerList[0].readOnly !== true },
      send: { count: sendButtons().length,
        enabled: sendButtons().some((el) => !disabledOf(el)) },
      newChat: { count: newChats().length,
        kind: newChats().length === 1 ? roleOf(newChats()[0]) : null },
      answers: answerData.list,
      generatingText,
      stop: { count: stopButtons().length,
        enabled: stopButtons().some((el) => !disabledOf(el)) },
      termsDialog: terms.length > 0,
      loginCount: login.length,
      errorCount: alerts.length,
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
    if (matches.length !== 1)
      return { ok: false, what, count: matches.length }
    const el = matches[0]
    if (disabledOf(el))
      return { ok: false, what, count: 1, disabled: true }
    // Fail closed like generic clickUIControl: a programmatic
    // click must never fire through an overlay, an aria-hidden /
    // inert subtree, pointer-events:none, or a clipped /
    // off-viewport box a human could not click. Scroll into view
    // first (Playwright click semantics), then prove hit-testing.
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
    el.click()
    return { ok: true, what, count: 1 }
  }
  if (action === "snapshot") return snapshot()
  if (action === "clickModeTrigger")
    return clickUnique(modeTriggers(), "modeTrigger")
  if (action === "clickModalityTrigger")
    return clickUnique(modalityTriggers(), "modalityTrigger")
  if (action === "clickModelTrigger")
    return clickUnique(modelTriggers(), "modelTrigger")
  if (action === "clickNewChat")
    return clickUnique(newChats(), "newChat")
  if (action === "clickSend") return clickUnique(sendButtons(), "send")
  if (action === "clickModeOption" || action === "clickModalityOption") {
    const kind = action === "clickModeOption" ? "mode" : "modality"
    const roles = kind === "mode" ? ["option"] : ["button"]
    const containers = all().filter((el) => visible(el)
      && (kind === "mode"
        ? roleOf(el) === "listbox"
        : ["dialog", "alertdialog", "menu"].includes(roleOf(el)))
      && !pickerDialog().includes(el))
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
      const tokens = clean(raw).split(" ")
      return tokens.find((token) =>
        /^[A-Za-z][\w.]*[-.][\w.-]*\d[\w.-]*$/.test(token)
        || /^[A-Za-z][\w-]*\d[\w.-]*$/.test(token)
          && token.includes("-")) ?? clean(raw)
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
  candidate = true
  status = ARENA_CANDIDATE_STATUS
  constructor({ resolvePage = null, onEvent = null } = {}) {
    this.#resolvePage = resolvePage
    this.#onEvent = onEvent
  }
  // Profile binding: only a hash of the isolated profile identity
  // ever crosses into observations/checkpoints, never the raw id.
  bindProfile(profile) {
    this.#profileSeed = typeof profile === "string" && profile
      ? profile : null
    return this
  }
  // Dispatch context bound by the runtime before switch/guard:
  // which exact catalogue label this turn will dispatch, and whether
  // it is a fresh start (picker selection may be ensured) or a
  // continuation (routed model attribution is the identity, the
  // mention selection is never changed).
  bindContext(context = null) {
    this.#context = context && typeof context === "object"
      ? freeze({ section: context.section ?? null,
        modelLabel: context.modelLabel ?? null,
        freshStart: context.freshStart === true,
        profile: context.profile ?? null }) : null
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
    let url = null
    try { url = page.url() } catch { /* unreadable */ }
    if (!isSitePage(siteById("arena"), url))
      throw arenaCandidateError("BROWSER_MAPPING_REQUIRED",
        "Arena candidate driver page is not on arena.ai; nothing was dispatched",
        { notDispatched: true })
    return page
  }
  async #dom(page, action, arg = {}) {
    // Every evaluate is bounded: a stuck page can never hang the
    // driver past the per-evaluate cap, the turn deadline's
    // remaining budget, or an abort. Late settlements are
    // swallowed; the timeout verdict stands.
    const ctx = turnContext.getStore()
    const remaining = ctx?.deadline
      ? ctx.deadline.remainingMs() : Infinity
    const capMs = Math.min(DOM_EVALUATE_CAP_MS, remaining)
    if (!(capMs > 0)) {
      if (ctx?.deadline?.expired?.())
        throw ctx.deadline.timeoutError("arena-evaluate",
          { dispatched: ctx.dispatched === true })
      throw arenaCandidateError("BROWSER_UI_TIMEOUT",
        "Arena page evaluate had no remaining budget; nothing further was clicked or dispatched by this read",
        { notDispatched: ctx?.dispatched !== true })
    }
    let timer = null, onAbort = null
    const evaluate = Promise.resolve()
      .then(() => page.evaluate(arenaDom, { action, arg }))
    evaluate.catch(() => { /* late rejection after bound */ })
    try {
      return await Promise.race([
        evaluate,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(arenaCandidateError(
            "BROWSER_UI_TIMEOUT",
            `Arena page evaluate (${action}) exceeded its ${Math.round(capMs)}ms bound; the page is stuck or drifted and this step did not complete`,
            { notDispatched: ctx?.dispatched !== true })), capMs)
          // No unref: this timer is the awaited bound itself. With
          // an unref'd timer and a page evaluate that never
          // settles, nothing else may hold the event loop (no
          // browser handle in a stuck-page host), so the process
          // drains with the turn promise still pending instead of
          // rejecting at the bound (CI files-3/3 cancelled tests).
          // The timer is cleared on settle, so a ref'd bound can
          // delay exit by at most capMs for an abandoned turn.
          if (ctx?.signal) {
            onAbort = () => reject(ctx.signal.reason)
            if (ctx.signal.aborted) onAbort()
            else ctx.signal.addEventListener?.("abort", onAbort,
              { once: true })
          }
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) ctx?.signal?.removeEventListener?.("abort", onAbort)
    }
  }
  async snapshot(page = null, { knownLabels = [] } = {}) {
    const target = await this.#page(page)
    // The bound context label is a proven model label for first-line
    // stripping; unbound pretty names are never guessed.
    const labels = [...knownLabels,
      ...(this.#context?.modelLabel ? [this.#context.modelLabel] : [])]
    const snap = await this.#dom(target, "snapshot",
      { knownLabels: labels })
    // Unknown is a stop, never proven absent: a probe failure reads
    // as challenge present so dispatch gates fail closed.
    const ctx = turnContext.getStore()
    const remaining = ctx?.deadline
      ? ctx.deadline.remainingMs() : 1500
    snap.challenge = remaining > 0
      ? await hasVisibleChallenge(target,
        { timeoutMs: Math.min(1500, remaining) }).catch(() => true)
      : true
    return snap
  }
  async #click(page, action, arg, what) {
    const result = await this.#dom(page, action, arg)
    if (!result?.ok) {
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
  async #closeDialogs(page) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = await this.#dom(page, "snapshot")
      const open = snap.picker || snap.modeOptions.length
        || snap.modalityOptions.length
      if (!open) return
      await page.keyboard.press("Escape").catch(() => {})
      await delay(120)
    }
    const snap = await this.#dom(page, "snapshot")
    if (snap.picker || snap.modeOptions.length
      || snap.modalityOptions.length)
      throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
        "Arena candidate dialog did not close; failing closed, nothing was dispatched",
        { notDispatched: true })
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
      await delay(150)
      const snap = await this.#dom(page, "snapshot").catch(() => null)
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
          { notDispatched: true, challengeWaiting: true })
      if (failures.includes("termsDialogAbsent"))
        throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
          "Arena Terms dialog requires a human choice; never accepted automatically and nothing was dispatched",
          { notDispatched: true, humanChoiceRequired: true })
      if (failures.includes("quotaAbsent"))
        throw arenaCandidateError("BROWSER_SITE_ERROR",
          "Arena quota/limit gate is showing; nothing was dispatched or resent",
          { notDispatched: true, quotaGate: "limit" })
      if (failures.includes("loginAbsent"))
        throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
          "Arena sign-in is required; nothing was dispatched",
          { notDispatched: true })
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
    if (!snap.picker) {
      await this.#click(page, "clickModelTrigger", {}, "modelTrigger")
      await delay(200)
      snap = await this.#dom(page, "snapshot")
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
      await delay(200)
      snap = await this.#dom(page, "snapshot")
      const nowPressed = snap.picker.filters.filter((f) => f.pressed)
      if (!(nowPressed.length === 1
        && nowPressed[0].name === section.filter))
        throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
          "Arena picker filter did not settle on the catalogue scope; nothing was advertised or dispatched",
          { notDispatched: true })
    }
    const byLabel = new Map()
    let stableWindows = 0, complete = false, provenSetSize = 0
    let droppedRows = 0, scrollerDetected = false
    for (let window = 0; window < 32; window++) {
      snap = await this.#dom(page, "snapshot")
      if (!snap.picker) break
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
        if (!windowLabel) { droppedRows++; continue }
        if (windowLabels.has(windowLabel))
          throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
            `Arena picker label ${windowLabel} appears on duplicate rows; identity ambiguous, nothing was dispatched`,
            { notDispatched: true })
        windowLabels.set(windowLabel, row.rawName)
      }
      for (const row of snap.picker.rows) {
        const label = canonicalArenaModelLabel(row.rawName)
        if (!label) continue
        if (row.setSize !== null && row.setSize !== undefined
            && (!Number.isInteger(row.setSize) || row.setSize <= 0))
          throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
            "Arena picker aria-setsize is not a positive integer; catalogue completeness evidence is malformed and nothing was dispatched",
            { notDispatched: true })
        const existing = byLabel.get(label)
        if (existing && existing.rawName !== row.rawName)
          throw arenaCandidateError("BROWSER_CATALOGUE_AMBIGUOUS",
            `Arena picker label ${label} names two rows; identity ambiguous, nothing was dispatched`,
            { notDispatched: true })
        byLabel.set(label, { label, rawName: row.rawName,
          selected: row.selected, disabled: row.disabled,
          setSize: row.setSize })
        if (byLabel.size > MAX_PICKER_ROWS)
          throw arenaCandidateError("BROWSER_CATALOGUE_INCOMPLETE",
            `Arena picker exceeds the ${MAX_PICKER_ROWS}-row evidence bound; no partial catalogue is advertised and nothing was dispatched`,
            { notDispatched: true })
      }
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
      if (!scrolled?.ok) break
      scrollerDetected = scrollerDetected
        || scrolled.scrollerDetected === true
      await delay(150)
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
      if (!scrolled?.ok || scrolled.scrollerDetected !== true) break
      await delay(120)
      result = await attempt()
      if (scrolled.atBottom && step > 0
          && result && !result.ok && result.count === 0) break
    }
    if (!result?.ok) {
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
  async selectExact(page, label, sectionId) {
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
          await delay(200)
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
          if (!searched?.ok) throw ambiguous("pickerSearch",
            searched?.count ?? 0)
          await delay(250)
          const snap = await this.#dom(target, "snapshot")
          const found = (snap.picker?.rows ?? []).filter((row) =>
            arenaLabelMatches(row.rawName, label))
          if (found.length !== 1)
            throw arenaCandidateError("BROWSER_MODEL_UNAVAILABLE",
              `Arena model ${label} is not in the observed ${sectionId} picker catalogue; nothing was substituted or dispatched`,
              { notDispatched: true })
          if (found[0].disabled)
            throw arenaCandidateError("BROWSER_ARENA_SECTION_LOCKED",
              `Arena model ${label} is locked/disabled; never substituted`,
              { notDispatched: true })
          await this.#clickPickerRow(target, label)
          await delay(200)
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
          { notDispatched: true })
      this.#emit("arena-candidate-select", { section: sectionId, label })
      return freeze({ label, section: sectionId, selected: true })
    })
  }
  async discoverCatalogue(page, scope) {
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
    if (before.challenge)
      throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
        "Arena challenge/access stop is showing; solve it yourself in the browser window, nothing was dispatched",
        { notDispatched: true, challengeWaiting: true })
    if (before.termsDialog)
      throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
        "Arena Terms dialog requires a human choice; never accepted automatically",
        { notDispatched: true, humanChoiceRequired: true })
    if (before.loginCount > 0)
      throw arenaCandidateError("BROWSER_LOGIN_REQUIRED",
        "Arena sign-in is required before candidate discovery can validate",
        { notDispatched: true })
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
    if (snap.mode.count !== 1 || !snap.mode.current)
      throw ambiguous("modeTrigger", snap.mode.count)
    if (snap.mode.current === "Chat") return snap
    await this.#click(page, "clickModeTrigger", {}, "modeTrigger")
    await delay(200)
    await this.#click(page, "clickModeOption", { title: "Chat" },
      "modeOption:Chat")
    await delay(250)
    snap = await this.snapshot(page)
    if (snap.mode.current !== "Chat")
      throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
        "Arena Mode did not settle on Chat; nothing was dispatched",
        { notDispatched: true })
    return snap
  }
  async #ensureSection(page, sectionId) {
    const section = SECTION_BY_ID[sectionId]
    if (!section)
      throw arenaCandidateError("BROWSER_ARENA_SECTION_UNKNOWN",
        `unknown Arena section ${sectionId}`, { notDispatched: true })
    await this.#ensureModeChat(page)
    let snap = await this.snapshot(page)
    if (snap.modality.count !== 1 || !snap.modality.current)
      throw ambiguous("modalityTrigger", snap.modality.count)
    if (snap.modality.current === section.modality) return snap
    await this.#click(page, "clickModalityTrigger", {}, "modalityTrigger")
    await delay(200)
    await this.#click(page, "clickModalityOption",
      { title: section.modality }, `modalityOption:${section.modality}`)
    await delay(300)
    snap = await this.snapshot(page)
    if (snap.modality.current !== section.modality)
      throw arenaCandidateError("BROWSER_ARENA_WRONG_SECTION",
        `Arena Modality did not settle on ${section.modality}; nothing was dispatched`,
        { notDispatched: true })
    return snap
  }
  // Switcher driver interface.
  async activateSection(sectionId) {
    const page = await this.#page()
    const snap = await this.snapshot(page)
    if (snap.termsDialog)
      throw arenaCandidateError("BROWSER_ARENA_TERMS_GATE",
        "Arena Terms dialog requires a human choice; never auto-accepted",
        { notDispatched: true, humanChoiceRequired: true })
    if (snap.challenge)
      throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
        "Arena challenge is showing; solve it yourself in the browser window",
        { notDispatched: true, challengeWaiting: true })
    await this.#ensureSection(page, sectionId)
    return freeze({ section: sectionId })
  }
  async scrollPicker() {
    const page = await this.#page()
    const result = await this.#dom(page, "scrollPicker")
    await delay(120)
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
    const page = await this.#page()
    let snap = await this.snapshot(page)
    const stopped = snap.termsDialog || snap.challenge
      || snap.loginCount > 0 || snap.quotaGate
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
        await this.#click(page, "clickModeTrigger", {}, "modeTrigger")
        await delay(180)
        snap = await this.#dom(page, "snapshot")
        modeCandidates = snap.modeOptions.map((option) => ({
          mode: option.title, label: option.title,
          active: option.title === snap.mode.current,
          disabled: option.disabled, locked: false }))
        await this.#closeDialogs(page)
        await this.#click(page, "clickModalityTrigger", {}, "modalityTrigger")
        await delay(180)
        snap = await this.#dom(page, "snapshot")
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
    const busy = Boolean(snap.generatingText && snap.stop.count >= 1
      && snap.stop.enabled)
    return {
      mode: snap.mode.count === 1 ? snap.mode.current : null,
      modeCandidates,
      modality: snap.modality.count === 1 ? snap.modality.current : null,
      section: currentSection,
      candidates,
      turnState: busy ? "generating" : "between-turns",
      busy,
      draftPresent: Boolean(snap.composer.value?.trim()),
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
  async inspectTurnState(page) {
    const target = await this.#page(page)
    const snap = await this.snapshot(target)
    return { busy: snap.generatingText && snap.stop.enabled,
      challenge: snap.challenge === true,
      errors: snap.errorCount + (snap.quotaGate ? 1 : 0),
      guestQuotaGate: false, quotaGate: snap.quotaGate,
      quotaGateUnknown: false,
      composerValue: snap.composer.count === 1
        ? snap.composer.value : null,
      answers: snap.answers.length,
      lastAnswer: snap.answers.at(-1)?.text ?? "" }
  }
  async freshChat(page, sectionId) {
    const target = await this.#page(page)
    await this.#ensureSection(target, sectionId)
    let snap = await this.snapshot(target)
    if (snap.answers.length || snap.composer.value?.trim()) {
      if (snap.newChat.count !== 1) throw ambiguous("newChat", snap.newChat.count)
      await this.#click(target, "clickNewChat", {}, "newChat")
      const deadline = Date.now() + 10_000
      for (;;) {
        await delay(200)
        snap = await this.snapshot(target)
        if (!snap.answers.length && !snap.composer.value?.trim()) break
        if (Date.now() > deadline)
          throw arenaCandidateError("BROWSER_LAYOUT_CHANGED",
            "Arena New Chat did not settle to an empty composer; nothing was dispatched",
            { notDispatched: true })
      }
      await this.#ensureSection(target, sectionId)
    }
    await this.#requireValid(target, { section: sectionId, expectedAnswers: 0 })
    return freeze({ fresh: true, section: sectionId })
  }
  async assertContinuation(page, { sectionId, expectedAnswers,
    expectedAnswerHashes = [] } = {}) {
    const target = await this.#page(page)
    await this.#requireValid(target,
      { section: sectionId, expectedAnswers })
    const snap = await this.snapshot(target)
    for (let i = 0; i < expectedAnswerHashes.length; i++) {
      const text = snap.answers[i]?.text ?? ""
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
    while (current?.challenge) {
      if (ctx.deadline.expired()
          || ctx.deadline.challengeRemainingMs() <= 0) {
        throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
          ctx.dispatched
            ? "Arena challenge appeared after dispatch and the bounded human window expired; the dispatched turn is never resent"
            : "Arena challenge is showing and the bounded human window expired; solve it yourself in the browser window, nothing was dispatched",
          { notDispatched: !ctx.dispatched, challengeWaiting: true })
      }
      await delay(Math.min(300,
        Math.max(10, ctx.deadline.remainingMs())))
      current = await this.snapshot(page, { knownLabels })
        .catch(() => null)
      if (!current) {
        if (ctx.deadline.expired())
          throw arenaCandidateError("BROWSER_CAPTCHA_REQUIRED",
            "Arena challenge state could not be read within the bounded human window; nothing was resent",
            { notDispatched: !ctx.dispatched, challengeWaiting: true })
        current = { challenge: true }
      }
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
    return turnContext.run(ctx, async () => {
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
    })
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
    signal?.throwIfAborted()
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    if (ctx.captchaPause) {
      const pre = await this.snapshot(target, { knownLabels })
      if (pre.challenge)
        await this.#pauseForChallenge(target, knownLabels, ctx, pre)
    }
    await this.#ensureSection(target, sectionId)
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    let snap = await this.snapshot(target, { knownLabels })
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
    for (let i = 0; i < expectedAnswerHashes.length; i++)
      if (digest((snap.answers[i]?.text ?? "").trim())
        !== expectedAnswerHashes[i])
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena answer history drifted; nothing was dispatched or resent",
          { notDispatched: true })
    const held = snap.composer.value ?? ""
    const normalize = (text) => String(text ?? "")
      .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
    if (held.trim() && normalize(held) !== normalize(prompt)
      && !expectedDrafts.some((draft) =>
        normalize(draft) === normalize(held)))
      throw arenaCandidateError("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY",
        "The Arena composer already holds a foreign draft; nothing was edited, cleared or dispatched",
        { notDispatched: true })
    if (expectedModel) {
      const label = expectedModel.fullName && expectedAnswers > 0
        ? null : (expectedModel.name ?? expectedModel.label ?? null)
      // Fresh turns prove the exact picker selection; continuations
      // prove routed attribution and never change the mention model.
      if (label && expectedAnswers === 0)
        await this.selectExact(target, label, sectionId)
      else if (expectedAnswers > 0) {
        // Continuation identity is the routed attribution: it must be
        // present and match. An absent label (or an expected model
        // with no name/label to match against) proves nothing.
        const wanted = expectedModel.name ?? expectedModel.label ?? null
        const routed = snap.answers.at(-1)?.modelLabel
        if (!wanted || !routed
          || (!arenaLabelMatches(routed, wanted)
            && canonicalArenaModelLabel(routed) !== wanted))
          throw arenaCandidateError("BROWSER_ARENA_IDENTITY_DRIFT",
            "Arena routed model attribution does not match the selected catalogue model; nothing was substituted or dispatched",
            { notDispatched: true })
      }
    }
    await this.#requireValid(target,
      { section: sectionId, expectedAnswers })
    ctx.deadline.assert("turn-prepare", { dispatched: false })
    emit("turn-prepare", { counts: { expected: expectedAnswers } })
    const filled = await this.#dom(target, "fillComposer", { text: prompt })
    if (!filled?.ok) throw ambiguous("composer", filled?.count ?? 0)
    await delay(250, signal)
    snap = await this.snapshot(target, { knownLabels })
    if (normalize(snap.composer.value) !== normalize(prompt))
      throw arenaCandidateError("BROWSER_COMPOSER_MISMATCH",
        "The Arena composer altered the prompt; nothing was sent",
        { notDispatched: true })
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
      await delay(150, signal)
    }
    await this.#requireValid(target,
      { section: sectionId, phase: "draft", expectedAnswers })
    if (beforeSubmit) {
      await beforeSubmit()
      signal?.throwIfAborted()
      snap = await this.snapshot(target, { knownLabels })
      if (normalize(snap.composer.value) !== normalize(prompt)
        || snap.answers.length !== expectedAnswers
        || snap.termsDialog || snap.challenge)
        throw arenaCandidateError("BROWSER_CONVERSATION_CONFLICT",
          "Arena surface changed during the dispatch gate; nothing was dispatched",
          { notDispatched: true })
      await this.#requireValid(target,
        { section: sectionId, phase: "draft", expectedAnswers })
    }
    signal?.throwIfAborted()
    ctx.deadline.assert("dispatch", { dispatched: false })
    ctx.dispatched = true
    emit("dispatch", { outcome: "dispatched", dispatchCount: 1,
      counts: { expected: expectedAnswers } })
    onSubmit?.()
    // Past onSubmit the turn is claimed dispatched: an evaluate
    // throw here may mean the click landed, so it is classified
    // uncertain/notDispatched:false, never a raw error a caller
    // could misread as not-delivered and resend.
    let clicked
    try { clicked = await this.#dom(target, "clickSend") }
    catch {
      throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
        "Arena Send click evaluate failed after dispatch was claimed; the turn may have been delivered, is recorded uncertain and will not be resent",
        { notDispatched: false })
    }
    if (!clicked?.ok)
      throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
        "Arena Send click could not be proven unique at dispatch; the turn is recorded uncertain and will not be resent",
        { notDispatched: false })
    try { ctx.onDispatch?.() } catch { /* best-effort */ }
    void timeoutMs
    let lastText = null, stableSince = Date.now(), sawBusy = false, quotaSince = null
    for (;;) {
      await delay(300)
      snap = await this.snapshot(target, { knownLabels }).catch(() => null)
      if (!snap) {
        if (ctx.deadline.expired())
          throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
            "Arena turn outcome could not be read; recorded uncertain, never resent",
            { notDispatched: false })
        continue
      }
      if (snap.termsDialog) {
        const retained = normalize(snap.composer.value)
          === normalize(prompt)
        if (retained && snap.answers.length === expectedAnswers)
          throw arenaCandidateError("ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
            "Arena Terms dialog appeared on first send with the draft retained; accept or decline it yourself in the browser window, then send again deliberately. Nothing was auto-accepted or resent.",
            { notDispatched: true, humanChoiceRequired: true })
        throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
          "Arena Terms dialog appeared after dispatch with no retained draft proof; recorded uncertain, never resent",
          { notDispatched: false, humanChoiceRequired: true })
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
            { notDispatched: false, challengeWaiting: true })
        }
        snap = await this.#pauseForChallenge(
          target, knownLabels, ctx, snap)
        continue
      }
      const busy = snap.generatingText && snap.stop.enabled
      if (busy && !sawBusy) { sawBusy = true; emit("busy-seen", {}) }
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
            { notDispatched: false, quotaGate: snap.quotaGate })
      } else quotaSince = null
      if (snap.answers.length > expectedAnswers + 1)
        throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
          "More than one new Arena assistant answer appeared in one turn; refusing to merge or guess, never resent",
          { notDispatched: false })
      if (snap.answers.length === expectedAnswers + 1) {
        const latest = snap.answers.at(-1)
        if (latest.text !== lastText) {
          lastText = latest.text; stableSince = Date.now()
        }
        const done = !busy && !snap.generatingText
          && latest.actions.like && latest.actions.dislike
          && latest.actions.copy
          && Boolean(snap.composer.name?.startsWith("Ask followup"))
        if (done && Date.now() - stableSince >= 600) {
          if (!latest.text.trim())
            throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
              "Arena completed answer is empty; refusing to serve it as a final answer",
              { notDispatched: false })
          emit("completion", { outcome: "complete", dispatchCount: 1,
            counts: { ans: snap.answers.length,
              expected: expectedAnswers,
              ansTextLen: Math.min(100_000, latest.text.length) } })
          return latest.text
        }
        if ((snap.errorCount > 0 || snap.quotaGate) && !busy)
          throw arenaCandidateError("BROWSER_AMBIGUOUS_RESPONSE",
            "Arena error/quota surface beside a landed answer is ambiguous; never resent",
            { notDispatched: false })
      } else if (!busy && snap.errorCount > 0
        && snap.answers.length === expectedAnswers) {
        throw arenaCandidateError("BROWSER_SITE_ERROR",
          snap.quotaGate
            ? "Arena quota/limit gate refused the turn; never resent"
            : "Arena site error refused the turn; never resent",
          { notDispatched: false,
            ...(snap.quotaGate ? { quotaGate: snap.quotaGate } : {}) })
      }
      if (signal?.aborted && !ctx.challengeActive)
        throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
          "Arena turn was aborted after dispatch; recorded uncertain, never resent",
          { notDispatched: false })
      if (ctx.deadline.expired())
        throw arenaCandidateError("BROWSER_TURN_UNCERTAIN",
          "Arena turn did not complete within the bound; partial text is never served as final and the turn is never resent",
          { notDispatched: false })
    }
  }
}
export function createArenaCandidateDriver(options = {}) {
  return new ArenaCandidateDriver(options)
}
