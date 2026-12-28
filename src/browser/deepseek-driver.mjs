// DeepSeek Chat structural driver (reviewed signed-in evidence,
// 2026-12-21, cloud browser; website reply + follow-up proven there,
// plugin-profile live proof still pending owner sign-in).
//
// The signed-in surface has NO model selector and no Instant/Expert
// labels. The only selectable controls are the composer toggles
// DeepThink and Search, whose state is styling-only (no ARIA
// pressed/selected). Host entries are therefore toggle combinations
// named "DeepSeek Chat (...)" — never an invented backend model
// name — and every dispatch re-verifies the exact toggle state from
// computed styling. Ambiguous styling, duplicated controls, an
// unnamed-send shape that is not exactly attachment+send, or a done
// shape without exactly one new Read aloud + Usage cost pair all
// fail closed with zero dispatch / no resend.
//
// Sign-in is manual only: the plugin never fills credentials, clicks
// Google/Apple, solves a challenge, or fetches/enters a verification
// code. The login wall, challenge, quota/capacity and verification
// shapes are precise human stops.
import { createHash } from "node:crypto"
import { createModelIdentity } from "./model-identity.mjs"
import { navigateSite, assertNavigationAllowed } from "./navigation.mjs"
import { createHostTurnDeadline } from "./turn-deadline.mjs"

export const DEEPSEEK_MODES = Object.freeze([
  Object.freeze({ value: "deepseek-chat:search-on+deepthink-off",
    name: "DeepSeek Chat (Search on)", search: true, deepThink: false }),
  Object.freeze({ value: "deepseek-chat:search-on+deepthink-on",
    name: "DeepSeek Chat (DeepThink + Search)", search: true, deepThink: true }),
  Object.freeze({ value: "deepseek-chat:search-off+deepthink-on",
    name: "DeepSeek Chat (DeepThink)", search: false, deepThink: true }),
  Object.freeze({ value: "deepseek-chat:search-off+deepthink-off",
    name: "DeepSeek Chat (Search off)", search: false, deepThink: false })
])
export function deepSeekModeForValue(value) {
  return DEEPSEEK_MODES.find((mode) => mode.value === value) ?? null
}
export function deepSeekModeForState({ search, deepThink } = {}) {
  return DEEPSEEK_MODES.find((mode) =>
    mode.search === search && mode.deepThink === deepThink) ?? null
}

function parseColor(value) {
  if (typeof value !== "string") return null
  const match = value.match(/rgba?\(([^)]+)\)/i)
  if (!match) return null
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part)))
    return null
  const alpha = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1
  return { r: parts[0], g: parts[1], b: parts[2], alpha }
}
// Styling-only toggle state. "on" requires a clearly blue computed
// color somewhere on the toggle (text, background, border, outline
// or shadow) and no saturated non-blue color contradicting it.
// "off" requires neutral styling only. Anything else (red/green
// accent, missing styles, blue+red mix) is ambiguous and the caller
// fails closed: a guessed toggle state would dispatch under a mode
// identity the page never proved.
export function classifyDeepSeekToggleStyle(style = {}) {
  // R11: a blue outline/border COLOUR with no rendered outline/
  // border (style none/hidden or zero width — the default computed
  // outlineColor often mirrors currentColor) is invisible styling,
  // never "on" proof. The real scan emits the style/width facts;
  // a style object without them (older fixtures) keeps the prior
  // colour-only reading. A zero-geometry box-shadow likewise
  // paints nothing.
  const rendered = (styleKey, widthKey) => {
    const kind = style?.[styleKey]
    if (typeof kind === "string"
        && ["none", "hidden"].includes(kind.trim().toLowerCase()))
      return false
    const width = style?.[widthKey]
    if (typeof width === "string" && width.trim()
        && !(parseFloat(width) > 0)) return false
    if (typeof width === "number" && !(width > 0)) return false
    return true
  }
  const shadowPaints = () => {
    const value = style?.boxShadow
    if (typeof value !== "string" || value.trim() === "none")
      return false
    const lengths = [...value.matchAll(/-?\d+(?:\.\d+)?px/g)]
      .map((match) => Math.abs(parseFloat(match[0])))
    return !lengths.length || lengths.some((length) => length > 0)
  }
  const keys = ["color", "backgroundColor", "fill", "stroke",
    ...(rendered("borderTopStyle", "borderTopWidth")
      && rendered("borderStyle", "borderWidth")
      ? ["borderColor", "borderTopColor"] : []),
    ...(rendered("outlineStyle", "outlineWidth")
      ? ["outlineColor"] : []),
    ...(shadowPaints() ? ["boxShadow"] : [])]
  const colors = keys
    .flatMap((key) => {
      const value = style?.[key]
      if (typeof value !== "string") return []
      return [...value.matchAll(/rgba?\([^)]+\)/gi)]
        .map((match) => parseColor(match[0])).filter(Boolean)
    })
    .filter((color) => color.alpha > 0.05)
  if (!colors.length) return "ambiguous"
  let blue = false, saturatedOther = false, neutral = false
  for (const { r, g, b } of colors) {
    const spread = Math.max(r, g, b) - Math.min(r, g, b)
    if (b >= 110 && b - r >= 40 && b - g >= 18) blue = true
    else if (spread >= 45) saturatedOther = true
    else neutral = true
  }
  if (blue && saturatedOther) return "ambiguous"
  if (blue) return "on"
  if (saturatedOther || !neutral) return "ambiguous"
  return "off"
}

export function deepSeekCatalogueRows() {
  const rows = new Map()
  for (const mode of DEEPSEEK_MODES) {
    const identity = createModelIdentity({
      site: "deepseek", mode: "chat", value: mode.value, name: mode.name })
    rows.set(identity.id, Object.freeze({
      id: identity.id, name: mode.name, fullName: mode.name,
      // Reviewed toggle combinations have no locked state; these
      // rows are returned only after discovery proves the signed-in
      // surface with no gate (discoverDeepSeekModels), so locked
      // false is evidence here, not a default (H53-3).
      value: mode.value, selectable: true, locked: false,
      backendModelKnown: false,
      kind: "router", orchestratorChosen: true,
      identity: Object.freeze({ site: "deepseek", mode: "chat",
        modality: null, provider: null, value: mode.value }),
      scope: Object.freeze({ site: "deepseek", mode: "chat",
        modality: null, provider: null, value: mode.value }),
      deepSeekMode: mode
    }))
  }
  Object.defineProperty(rows, "catalogue", { value: Object.freeze({
    complete: true,
    scope: Object.freeze({ site: "deepseek", mode: "chat",
      modality: null, provider: null })
  }) })
  return rows
}

// Pure turn verdict over one structural observation. Done is only a
// candidate: the caller still requires text stability, idle busy
// and an empty composer across samples before returning an answer.
export function evaluateDeepSeekTurn({ expectedAnswers = 0, doneCount = 0,
  lastAnswer = "", busy = false, composerEmpty = false,
  errorKind = null } = {}) {
  if (errorKind) return Object.freeze({ state: "error", errorKind })
  if (!Number.isInteger(expectedAnswers) || expectedAnswers < 0
      || !Number.isInteger(doneCount) || doneCount < expectedAnswers
      || doneCount > expectedAnswers + 1)
    return Object.freeze({ state: "ambiguous" })
  if (busy) return Object.freeze({ state: "busy" })
  if (doneCount === expectedAnswers + 1) {
    if (!String(lastAnswer || "").trim() || !composerEmpty)
      return Object.freeze({ state: "waiting" })
    return Object.freeze({ state: "done-candidate",
      answer: String(lastAnswer).trim() })
  }
  return Object.freeze({ state: "waiting" })
}

function coded(code, detail, extra = {}) {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, {
    code: { value: code, configurable: true },
    automaticRetry: { value: false, configurable: true },
    ...Object.fromEntries(Object.entries(extra).map(([key, value]) =>
      [key, { value, configurable: true }]))
  })
  return error
}
// Every DeepSeek throw carries its exact innerStage (closed
// monitor enum, mirrored in the extension): a bare generic code
// gave the owner a repeat streak with no pinpoint (2026-12-25
// deepseek-unnamed-buttons, no success ever). The default
// stage keeps an unclassified surface read precise too.
const layoutError = (detail, innerStage = "deepseek-surface-read") =>
  coded("BROWSER_LAYOUT_CHANGED",
    `deepseek ${detail}; nothing was dispatched`,
    { notDispatched: true, innerStage })
// Exact reviewed origin (cycle 56 H55-2): structural shape alone
// never proves the tab is DeepSeek — a foreign page mimicking the
// composer/toggles/send shape could receive the prompt. The real
// in-page scan always emits location.origin and a real page always
// exposes url(); either one present and foreign fails closed
// before any fill/click/mutation. Scans/pages without the field
// (older fixtures) keep the prior behaviour, matching the
// sendProof/hit-proof fixture rule in this driver.
export const DEEPSEEK_ORIGIN = "https://chat.deepseek.com"
const originError = (phase, dispatched = false) => coded(
  "BROWSER_LOGIN_REQUIRED",
  "the tab is not on https://chat.deepseek.com at origin-mismatch "
  + `(phase: ${phase}); the DeepSeek surface was not trusted, `
  + (dispatched
    ? "the dispatched turn was not resent"
    : "nothing was filled, clicked or dispatched"),
  { resumable: true, dispatched, notDispatched: !dispatched,
    authState: "off-origin-redirect", innerStage: "origin-mismatch",
    nextStep: dispatched
      ? "return the tab to https://chat.deepseek.com and check "
        + "the thread for the dispatched turn; do not resend it"
      : "open https://chat.deepseek.com/ in the DeepSeek tab, "
        + "sign in manually if asked, then send again; nothing "
        + "was filled, clicked or dispatched" })
const scanOriginForeign = (scan) =>
  typeof scan?.origin === "string" && scan.origin !== DEEPSEEK_ORIGIN
function assertDeepSeekPageOrigin(page, phase) {
  if (typeof page?.url !== "function") return
  let origin = null
  try { origin = new URL(page.url()).origin } catch { origin = null }
  if (origin !== DEEPSEEK_ORIGIN) throw originError(phase)
}
const loginError = (phase, dispatched = false, authState = null) =>
  coded("BROWSER_LOGIN_REQUIRED",
  "sign in manually in the open plugin browser window (email/phone flow, "
  + "or Log in with Google / Login with Apple only if visibly offered), "
  + "solve any website check and enter any verification code yourself, "
  + (dispatched
    ? "then reconcile the dispatched turn; it was not resent "
    : "then send the same turn again ")
  + `(phase: ${phase})`,
  { resumable: true, loginPhase: phase, dispatched,
    notDispatched: !dispatched,
    nextStep: dispatched
      ? "sign in manually in the DeepSeek tab, then check the "
        + "thread for the dispatched turn; do not resend it"
      : "sign in manually in the DeepSeek tab, then send again; "
        + "nothing was dispatched",
    authState: authState ?? "login-wall",
    innerStage: authState === "verification-required"
      ? "deepseek-verification-banner"
      : authState === "session-expired"
        ? "deepseek-login-banner"
        : authState ? "deepseek-composer" : "gate-login" })
// Terms guidance is dispatch-aware like the challenge stop
// (D31-8): before the send click nothing was dispatched, so
// "send again" after the human choice is safe. After the click
// the turn may already be in the thread (busy signals here are
// animation-only, so a retained draft proves nothing); guidance
// must never invite a resend — make the choice in the tab and
// check the thread instead, dispatched stamp preserved.
const termsError = (phase, dispatched = false) => coded(
  "BROWSER_TERMS_REQUIRED",
  "DeepSeek Chat is showing a Terms dialog. Accept or decline it "
  + "yourself in the open plugin browser window; it is never "
  + "accepted automatically. "
  + (dispatched
    ? "The turn was already dispatched before the dialog appeared; "
      + "check the thread for it and do not resend it, resending "
      + "could duplicate the turn "
    : "Nothing was dispatched; make the choice, then send again ")
  + `(phase: ${phase})`,
  { termsGate: true, resumable: true, dispatched,
    innerStage: "gate-terms",
    notDispatched: !dispatched,
    nextStep: dispatched
      ? "make the Terms choice yourself in the DeepSeek tab and "
        + "check the thread for the dispatched turn; do not resend it"
      : "make the Terms choice yourself in the DeepSeek tab, then "
        + "send again; nothing was dispatched" })
// Challenge guidance is dispatch-aware (cycle 23 H22-3): before
// the send click nothing was dispatched, so "send again" after
// solving is safe. After the click the turn may already be in
// the thread; guidance must never invite a resend (that would
// duplicate the turn) — solve in the site tab and check the
// thread instead, with the dispatched stamp preserved.
const challengeError = (phase, dispatched = false) => coded(
  "BROWSER_CAPTCHA_REQUIRED",
  dispatched
    ? "the website is showing a CAPTCHA/bot check after the turn was "
      + "dispatched. Solve it yourself in the open plugin browser tab, "
      + "then check the thread for the dispatched turn; do not resend "
      + "it, resending could duplicate the turn. It is never solved "
      + `or bypassed automatically (phase: ${phase})`
    : "the website is showing a CAPTCHA/bot check. Solve it yourself in the "
      + "open plugin browser window, then send again. It is never solved "
      + `or bypassed automatically (phase: ${phase})`,
  { challengeWaiting: true, challengePhase: phase,
    innerStage: "gate-challenge",
    challengeKind: "visible-interactive", resumable: true, dispatched,
    notDispatched: !dispatched,
    nextStep: dispatched
      ? "solve the challenge in the DeepSeek tab and check the thread "
        + "for the dispatched turn; do not resend it"
      : "solve the challenge in the DeepSeek tab, then send again; "
        + "nothing was dispatched" })
// Post-submit guard: once the Send click has been delivered, no
// assert/read failure may surface as notDispatched — reconciliation
// treats that flag as proof of non-delivery and could resend the
// turn. Convert any escaping error in place (code/flags preserved),
// scrubbing wording that claims nothing was dispatched.
function asDispatched(error) {
  const scrub = (message) => String(message ?? "")
    .replace(/nothing was (?:cleared or )?dispatched(?: or resent)?/gi,
      "the dispatched turn was not resent")
    .replace(/then send the same turn again/gi,
      "then reconcile the dispatched turn")
    // A pre-submit challenge/login stop escaping past the click
    // must not keep its send-again guidance (cycle 23 H22-3).
    .replace(/then send again/gi,
      "then check the thread for the dispatched turn; do not resend it")
  if (error && typeof error === "object") {
    try {
      Object.defineProperties(error, {
        dispatched: { value: true, configurable: true },
        notDispatched: { value: false, configurable: true }
      })
      if (typeof error.message === "string")
        error.message = scrub(error.message)
      if (typeof error.nextStep === "string"
          && /send (?:the same turn )?again/i.test(error.nextStep))
        Object.defineProperty(error, "nextStep", { configurable: true,
          value: "check the thread for the dispatched turn; "
            + "do not resend it" })
      return error
    } catch { /* frozen error: fall through to a coded copy */ }
  }
  return coded(
    typeof error?.code === "string" ? error.code : "BROWSER_TURN_UNCERTAIN",
    scrub(error?.message) || "DeepSeek turn outcome is uncertain; "
      + "the dispatched turn was not resent",
    { dispatched: true, notDispatched: false })
}

const delay = (ms, signal) => new Promise((resolve, reject) => {
  // An already-aborted signal never fires its abort event again:
  // reject at once instead of resolving after the full wait as if
  // the cancellation had not happened.
  if (signal?.aborted) { reject(signal.reason); return }
  const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => {
    signal?.removeEventListener?.("abort", onAbort)
    resolve()
  }, ms)
  signal?.addEventListener("abort", onAbort, { once: true })
})

// Bounded observation windows for one dispatched turn. A NaN or
// infinite caller value must never mint an unbounded wait (the
// deadline comparison against NaN is false forever); invalid
// values fall back to the documented defaults and every window is
// capped, matching turn-deadline.mjs semantics.
export function deepSeekObservationBounds({
  timeoutMs = 120_000, captchaWaitMs = 300_000, abortObserveMs = 15_000
} = {}) {
  return Object.freeze({
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(Math.floor(timeoutMs), 600_000) : 120_000,
    captchaWaitMs: Number.isFinite(captchaWaitMs)
      ? Math.min(Math.max(0, Math.floor(captchaWaitMs)), 900_000)
      : 300_000,
    abortObserveMs: Number.isFinite(abortObserveMs)
      ? Math.min(Math.max(0, Math.floor(abortObserveMs)), 600_000)
      : 15_000
  })
}

// One structural scan capped by the caller's remaining window: a
// wedged evaluate is unknown (null), never a hang past the bound
// and never clearance. Late rejections are swallowed.
async function boundedDeepSeekRead(invoke, capMs, fallback) {
  if (!(capMs > 0)) return fallback
  let timer = null
  try {
    return await Promise.race([
      Promise.resolve().then(invoke),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), capMs)
        // Awaited bound: keep the timer ref'd. An unref'd bound lets the
        // event loop drain while this promise is still unsettled.
      })
    ])
  } finally { if (timer) clearTimeout(timer) }
}
const observeDeepSeekBounded = (page, capMs, prompt) =>
  boundedDeepSeekRead(
    () => observeDeepSeekSurface(page, { prompt }).catch(() => null),
    capMs, null)

// Self-contained in-page structural scan. Returns counts, geometry
// and styling facts only, plus assistant answer texts (needed for
// the turn result; never logged by callers). No account label,
// history title, cookie, token or conversation id is read.
function deepSeekScanInPage(arg) {
  // Hit proof for a coordinate click (cycle 53 H52-6): the
  // control itself must be enabled and topmost at its centre.
  // A modal/overlay stealing the click, a disabled/aria-disabled
  // control, or an inert/aria-hidden/pointer-events-none subtree
  // is named exactly instead of clicking through blind.
  const hitProof = (node) => {
    if (!node) return { ok: false, reason: "missing" }
    for (let el = node; el; el = el.parentElement) {
      if (el.disabled === true) return { ok: false, reason: "disabled" }
      if (el.getAttribute?.("aria-disabled") === "true")
        return { ok: false, reason: "aria-disabled" }
      if (el.inert === true || el.hasAttribute?.("inert"))
        return { ok: false, reason: "inert" }
      if (el.getAttribute?.("aria-hidden") === "true")
        return { ok: false, reason: "aria-hidden" }
      if (getComputedStyle(el).pointerEvents === "none")
        return { ok: false, reason: "pointer-events-none" }
    }
    const rect = node.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0))
      return { ok: false, reason: "clipped" }
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    if (centerX < 0 || centerY < 0
        || centerX > window.innerWidth || centerY > window.innerHeight)
      return { ok: false, reason: "outside-viewport" }
    const top = document.elementFromPoint(centerX, centerY)
    if (!top || (top !== node && !node.contains(top)))
      return { ok: false, reason: "obstructed" }
    return { ok: true, reason: null }
  }
  const visible = (node) => {
    if (!node?.getBoundingClientRect) return false
    const rect = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    return rect.width > 0 && rect.height > 0 && style.display !== "none"
      && style.visibility !== "hidden" && Number(style.opacity) !== 0
  }
  const rectOf = (node) => {
    const rect = node.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      centerX: rect.left + rect.width / 2, centerY: rect.top + rect.height / 2 }
  }
  // H76-7: bounded text reads. textContent on an ancestor div
  // aggregates the whole thread, and the scan compared it for
  // every div/span per poll: quadratic in history length. Short
  // label comparisons now walk text nodes accumulating at most a
  // small cap (truncation reads as not-equal, fail closed), and
  // geometry filters run before any text read where the control
  // shape allows it.
  const boundedText = (node, cap = 512) => {
    let text = "", truncated = false, visited = 0
    const stack = [node]
    while (stack.length && !truncated) {
      const current = stack.pop()
      if (!current || ++visited > 1024) { truncated = true; break }
      if (current.nodeType === 3) {
        const data = String(current.textContent ?? "")
        if (text.length + data.length > cap) {
          text += data.slice(0, cap - text.length)
          truncated = true
        } else text += data
        continue
      }
      const kids = current.childNodes
      if (kids?.length) {
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
      } else {
        // Leaf/test-double shape: one sliced read.
        const raw = String(current.textContent ?? "")
        if (text.length + raw.length > cap) {
          text += raw.slice(0, cap - text.length)
          truncated = true
        } else text += raw
      }
    }
    return { text: text.replace(/\s+/g, " ").trim(), truncated }
  }
  const textOf = (node) => boundedText(node).text
  const textEquals = (node, label) => {
    const read = boundedText(node, label.length + 64)
    return !read.truncated && read.text === label
  }
  const labelOf = (node) => String(
    node?.getAttribute?.("aria-label") || node?.getAttribute?.("title") || "")
    .slice(0, 512).replace(/\s+/g, " ").trim()
  const clickable = (node) => node.tagName === "BUTTON"
    || node.getAttribute?.("role") === "button"
    || getComputedStyle(node).cursor === "pointer"

  const composers = [...document.querySelectorAll("textarea")]
    .filter((node) => visible(node)
      && node.getAttribute("placeholder") === "Message DeepSeek")
  const composer = composers.length === 1 ? composers[0] : null
  const composerRect = composer ? rectOf(composer) : null
  const nearComposer = (rect, padX = 90, padTop = 60, padBottom = 110) =>
    composerRect && rect.right >= composerRect.left - padX
    && rect.left <= composerRect.right + padX
    && rect.bottom >= composerRect.top - padTop
    && rect.top <= composerRect.bottom + padBottom

  const toggleScan = (label) => {
    if (!composerRect) return { count: 0, style: null, rect: null }
    const candidates = [...document.querySelectorAll(
      "button, [role='button'], div, span")]
      .filter((node) => {
        if (!visible(node)) return false
        const rect = rectOf(node)
        // Toggle shape first: a thread ancestor div is tall/wide
        // and far from the composer row, so its text is never read.
        if (rect.width > 320 || rect.height > 80
          || !nearComposer(rect)
          || rect.centerX >= composerRect.centerX) return false
        return textEquals(node, label) && clickable(node)
          && ![...node.querySelectorAll("*")].slice(0, 64).some(
            (child) => textEquals(child, label) && clickable(child))
      })
    if (candidates.length !== 1)
      return { count: candidates.length, style: null, rect: null }
    const node = candidates[0]
    const style = getComputedStyle(node)
    const childStyles = [...node.querySelectorAll("*")].slice(0, 8)
      .map((child) => getComputedStyle(child))
    return { count: 1, rect: rectOf(node), hit: hitProof(node), style: {
      color: style.color, backgroundColor: style.backgroundColor,
      borderColor: style.borderColor, borderTopColor: style.borderTopColor,
      borderTopStyle: style.borderTopStyle,
      borderTopWidth: style.borderTopWidth,
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      boxShadow: style.boxShadow,
      fill: childStyles.map((child) => child.fill).join(" "),
      stroke: childStyles.map((child) => child.stroke).join(" ")
    } }
  }

  // Composer icon row + send proof, mirroring the content
  // script: role=button generics count, a named attachment or
  // the evidenced "Message is empty" send title does not break
  // the proof, a third row icon left of the pair is tolerated,
  // and icons above the composer (answer actions) never count.
  // Send is a unique evidenced send name or the unique unnamed
  // rightmost row-aligned icon; anything else names its exact
  // sub-stage instead of the old exactly-two-unnamed failure.
  const iconPool = composerRect
    ? [...document.querySelectorAll("button, [role='button']")]
      .filter((node) => {
        if (!visible(node)) return false
        const rect = rectOf(node)
        if (!nearComposer(rect)
          || rect.centerX <= composerRect.centerX
          || rect.width < 20 || rect.width > 72
          || rect.height < 20 || rect.height > 72
          || rect.centerY < composerRect.top - 4
          || rect.centerY > composerRect.bottom + 80) return false
        const read = boundedText(node, 64)
        return !read.truncated && !read.text
      })
    : []
  const iconCandidates = iconPool
    .filter((node) => !iconPool.some((other) =>
      other !== node && node.contains(other)))
    .map((node) => ({ node, rect: rectOf(node), name: labelOf(node),
      animated: [node, ...[...node.querySelectorAll("*")].slice(0, 64)]
        .some((child) =>
          getComputedStyle(child).animationName !== "none") }))
    .sort((a, b) => a.rect.centerX - b.rect.centerX)
  const unnamedButtons = iconCandidates
    .filter((icon) => !icon.name)
    .map(({ rect, animated }) => ({ rect, animated }))
  const sendNames = ["Send", "Send message", "Message is empty"]
  const namedSend = iconCandidates
    .filter((icon) => sendNames.includes(icon.name))
  // H58-7: a send NAME alone never wins the proof. A foreign
  // control labelled Send near the composer (another surface's
  // button in the band) previously beat the real unnamed pair.
  // The named control must also be the unique rightmost icon,
  // clear of a tie, row-aligned with another composer icon —
  // the evidenced attachment+send row shape — or the proof
  // fails closed with its exact sub-stage.
  const sendIcons = iconCandidates.map((icon) => ({
    nameKind: sendNames.includes(icon.name) ? "send"
      : icon.name ? "other" : "unnamed",
    rect: icon.rect }))
  let sendProof
  if (namedSend.length === 1) {
    const named = namedSend[0]
    const rightmost = iconCandidates.at(-1)
    const prev = iconCandidates.at(-2)
    if (iconCandidates.length === 1)
      sendProof = { kind: null, count: 1, sendRect: null,
        reason: "deepseek-send-single" }
    else if (named !== rightmost
        || !iconCandidates.slice(0, -1).some((icon) =>
          Math.abs(icon.rect.centerY - named.rect.centerY) <= 24))
      sendProof = { kind: null, count: iconCandidates.length,
        sendRect: null, reason: "deepseek-send-row" }
    else if (prev
        && Math.abs(rightmost.rect.centerX - prev.rect.centerX) < 4)
      sendProof = { kind: null, count: iconCandidates.length,
        sendRect: null, reason: "deepseek-send-tie" }
    else
      sendProof = { kind: "named", count: iconCandidates.length,
        sendRect: named.rect, hit: hitProof(named.node),
        reason: null }
  } else if (namedSend.length > 1)
    sendProof = { kind: null, count: iconCandidates.length,
      sendRect: null, reason: "deepseek-send-tie" }
  else if (iconCandidates.length === 0)
    sendProof = { kind: null, count: 0, sendRect: null,
      reason: "deepseek-send-none" }
  else if (iconCandidates.length === 1)
    sendProof = { kind: null, count: 1, sendRect: null,
      reason: "deepseek-send-single" }
  else {
    const rightmost = iconCandidates.at(-1)
    const prev = iconCandidates.at(-2)
    if (Math.abs(rightmost.rect.centerX - prev.rect.centerX) < 4)
      sendProof = { kind: null, count: iconCandidates.length,
        sendRect: null, reason: "deepseek-send-tie" }
    else if (rightmost.name)
      sendProof = { kind: null, count: iconCandidates.length,
        sendRect: null, reason: "deepseek-send-named-unknown" }
    else if (!iconCandidates.slice(0, -1).some((icon) =>
      Math.abs(icon.rect.centerY - rightmost.rect.centerY) <= 24))
      sendProof = { kind: null, count: iconCandidates.length,
        sendRect: null, reason: "deepseek-send-row" }
    else
      sendProof = { kind: iconCandidates.length === 2 ? "pair" : "row",
        count: iconCandidates.length, sendRect: rightmost.rect,
        hit: hitProof(rightmost.node), reason: null }
  }

  // H58-4: a foreign composer attachment (the user's own file
  // staged in the tab) was invisible to every driver: Send
  // would dispatch it with the prompt, New chat / home
  // navigation would destroy it. Count only — never a file
  // name — of staged-attachment evidence in the composer band:
  // a file input holding files, a remove/delete-attachment
  // control, an attachment/file chip or preview thumbnail in
  // the chip row above the composer. The paperclip/add control
  // itself, toggles and the icon row never count.
  const composerAttachments = (() => {
    if (!composerRect) return 0
    const staged = new Set()
    for (const input of document.querySelectorAll(
      "input[type='file']"))
      if ((input.files?.length ?? 0) > 0) staged.add(input)
    const chipBand = (rect) =>
      rect.right >= composerRect.left - 10
      && rect.left <= composerRect.right + 10
      && rect.bottom >= composerRect.top - 160
      && rect.top <= composerRect.bottom + 10
    const iconNodes = new Set(iconCandidates.map((icon) => icon.node))
    for (const node of document.querySelectorAll(
      "button, [role='button'], img, [class*='attach'], "
      + "[class*='file-chip'], [class*='upload-preview'], "
      + "[data-testid*='attach'], [data-testid*='file-chip']")) {
      if (!visible(node) || iconNodes.has(node)) continue
      if (node === composer || node.contains?.(composer)) continue
      const rect = rectOf(node)
      if (!chipBand(rect)) continue
      const label = labelOf(node)
      const marker = `${node.getAttribute?.("class") || ""} `
        + `${node.getAttribute?.("data-testid") || ""}`
      const removeControl = /^(remove|delete|close|discard)\b/i
        .test(label)
        && /(attach|file|image|document|upload)/i.test(label)
      const chip = /(attach|file-chip|upload-preview)/i.test(marker)
        && !/^(attach|add|upload)\b/i.test(label)
      // A preview thumbnail in the chip row above the composer
      // text area; avatars/icons elsewhere never reach here.
      const thumbnail = node.tagName === "IMG"
        && rect.bottom <= composerRect.top + 24
        && rect.width >= 24 && rect.height >= 24
      if (removeControl || chip || thumbnail) staged.add(node)
    }
    // Nested chip + its remove control/thumbnail are one staged
    // attachment, not several.
    return [...staged].filter((node) =>
      ![...staged].some((other) =>
        other !== node && other.contains?.(node))).length
  })()

  const newChatCandidates = [...document.querySelectorAll(
    "button, a, [role='button'], div, span")]
    .filter((node) => {
      if (!visible(node) || !clickable(node)) return false
      const rect = rectOf(node)
      if (rect.width > 480 || rect.height > 96) return false
      return (textEquals(node, "New chat")
        || /^New chat(?:\s|$)/.test(labelOf(node)))
        && ![...node.querySelectorAll("*")].slice(0, 64).some((child) =>
          textEquals(child, "New chat") && clickable(child))
    })
  const sidebarNewChat = newChatCandidates.filter(
    (node) => rectOf(node).left < 340)

  const readAloud = [...document.querySelectorAll("button, [role='button']")]
    .filter((node) => visible(node) && textEquals(node, "Read aloud"))
  const usageCost = [...document.querySelectorAll("button, [role='button']")]
    .filter((node) => visible(node)
      && /^Usage cost(?:\s|$)/.test(boundedText(node, 128).text))
  const answers = []
  let answerShapeAmbiguous = readAloud.length !== usageCost.length
  for (const marker of readAloud) {
    let node = marker.parentElement, answer = null
    for (let depth = 0; node && depth < 14; depth++, node = node.parentElement) {
      // Count known markers inside the ancestor with early stop,
      // instead of re-scanning every button in a thread-sized
      // ancestor for each answer (H76-7).
      let markerCount = 0, usageCount = 0
      for (const child of readAloud)
        if (node.contains?.(child) && ++markerCount > 1) break
      if (markerCount !== 1) continue
      for (const child of usageCost)
        if (node.contains?.(child) && ++usageCount > 1) break
      if (usageCount !== 1) continue
      const clone = node.cloneNode(true)
      for (const control of clone.querySelectorAll(
        "button, [role='button'], [aria-hidden='true']")) control.remove()
      // Duplicated message body (a11y dup=1/2 + dup=2/2 shape) is a
      // structural fact, not a text pattern: exactly two identical
      // container subtrees (same tag, descendant tags and text) at
      // the answer-body level are one answer. Text-level dedupe
      // (consecutive lines, doubled halves/string) corrupted
      // legitimate repeated lines — choruses, code, "Ha/Ha", "OKOK"
      // — so repeated lines inside one body, repeated paragraphs
      // and repeated halves are all preserved verbatim. Residual
      // ambiguity: a legitimate answer rendered as exactly two
      // identical top-level container blocks is indistinguishable
      // from the duplicated-body shape and collapses to one.
      const containerTags = new Set(["DIV", "SECTION", "ARTICLE"])
      const signature = (el) => {
        // Bounded signature (H76-7): tag structure capped, text
        // compared by length + hash over a capped prefix, never
        // by aggregating a whole answer body per duplicate check.
        let length = 0, hash = 0x811c9dc5, hashed = 0
        const stack = [el]
        let visited = 0
        while (stack.length && visited <= 8192) {
          const current = stack.pop()
          visited++
          if (current.nodeType === 3) {
            const data = String(current.textContent ?? "")
            length += data.length
            const take = Math.min(data.length,
              Math.max(0, 65_536 - hashed))
            for (let i = 0; i < take; i++)
              hash = Math.imul(hash ^ data.charCodeAt(i), 0x01000193)
            hashed += take
            continue
          }
          const kids = current.childNodes || []
          for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
          if (!kids.length && current !== el) {
            const data = String(current.textContent ?? "")
            length += data.length
          }
        }
        return el.tagName + "|"
          + [...el.querySelectorAll("*")].slice(0, 4096)
            .map((c) => c.tagName).join(",")
          + "|" + length + "|" + (hash >>> 0).toString(36)
      }
      let bodyNode = clone
      for (let depth = 0; depth < 6; depth++) {
        const kids = [...bodyNode.children]
          .filter((kid) => boundedText(kid, 64).text)
        if (kids.length === 2
            && kids.every((kid) => containerTags.has(kid.tagName))
            && signature(kids[0]) === signature(kids[1])) {
          kids[1].remove()
          break
        }
        if (kids.length === 1 && containerTags.has(kids[0].tagName)) {
          bodyNode = kids[0]
          continue
        }
        break
      }
      // Detached clone innerText loses block/<br> boundaries; walk
      // text nodes with block markers so lines stay apart.
      // H58-9 (DeepSeek extraction): hidden subtrees (hidden
      // attr, inline display/visibility, sr-only class) are not
      // answer text; table cells keep a separator instead of
      // gluing; PRE content keeps its indentation verbatim
      // (sentinel-wrapped past the line trim); a link keeps its
      // destination when the text is not the URL; plain answer
      // lines reading Copy/Edit are content — the controls
      // themselves were already removed above, so only the
      // action-row labels Read aloud / Usage cost are dropped.
      const blockTags = new Set(["P", "DIV", "LI", "BLOCKQUOTE",
        "H1", "H2", "H3", "H4", "H5", "H6", "TR", "SECTION", "ARTICLE",
        "UL", "OL", "TABLE"])
      const hiddenNode = (el) => el.hasAttribute?.("hidden")
        || el.getAttribute?.("aria-hidden") === "true"
        || /(?:^|;)\s*display\s*:\s*none/i
          .test(el.getAttribute?.("style") || "")
        || /(?:^|;)\s*visibility\s*:\s*hidden/i
          .test(el.getAttribute?.("style") || "")
        || /(?:^|\s)(sr-only|visually-hidden|screen-reader-only)(?:\s|$)/
          .test(el.getAttribute?.("class") || "")
      let raw = "", rawOverflow = false
      const appendRaw = (data) => {
        if (raw.length + data.length > 2_000_001) {
          raw += data.slice(0, 2_000_001 - raw.length)
          rawOverflow = true
        } else raw += data
      }
      const walk = (current) => {
        if (rawOverflow) return
        if (current.nodeType === 3) { appendRaw(String(current.textContent ?? "")); return }
        if (hiddenNode(current)) return
        if (current.tagName === "BR") { raw += "\n"; return }
        if (current.tagName === "PRE") {
          appendRaw("\n\u0001"
            + String(current.textContent || "").replace(/\n$/, "")
            + "\u0002\n")
          return
        }
        if (current.tagName === "TD" || current.tagName === "TH") {
          for (const child of current.childNodes) walk(child)
          appendRaw(" | ")
          return
        }
        const block = blockTags.has(current.tagName)
        if (block) appendRaw("\n")
        for (const child of current.childNodes) walk(child)
        if (current.tagName === "A") {
          const href = String(current.getAttribute?.("href") || "")
          const linkText = textOf(current)
          if (/^https?:\/\//i.test(href) && href !== linkText)
            appendRaw(` (${href})`)
        }
        if (block) appendRaw("\n")
      }
      walk(clone)
      const text = raw.split(/(\u0001[^\u0002]*\u0002)/)
        .map((part) => part.startsWith("\u0001")
          ? part.slice(1, -1).replace(/^\n+|\n+$/g, "")
          : part.split("\n")
            .map((line) => line.trim().replace(/\s*\|\s*$/, ""))
            .filter(Boolean)
            .filter((line) => !/^(Read aloud|Usage cost.*)$/.test(line))
            .join("\n"))
        .filter((part) => part.trim())
        .join("\n").trim()
      // Overflow is ambiguous, never a partial answer served.
      if (text && !rawOverflow) { answer = text; break }
    }
    if (answer === null) answerShapeAmbiguous = true
    else answers.push(answer)
  }

  const animated = [...document.querySelectorAll("div, span, svg, button")]
    .filter((node) => {
      if (!visible(node)) return false
      const rect = rectOf(node)
      if (rect.width > 120 || rect.height > 48) return false
      if (composerRect && (rect.bottom > composerRect.bottom + 30
          || rect.left < composerRect.left - 140)) return false
      return getComputedStyle(node).animationName !== "none"
    })

  const alertTexts = [...document.querySelectorAll(
    "[role='alert'], [role='dialog'], [aria-live='assertive']")]
    .filter(visible)
    .map((node) => boundedText(node, 4096))
    .filter((read) => !read.truncated && read.text
      && read.text.length <= 600)
    .map((read) => read.text)
  // Banner heuristic is deliberately narrow: only fixed/sticky
  // short bars near the composer, so answer/history text mentioning
  // a limit can never masquerade as a quota gate.
  const bannerTexts = composerRect
    ? [...document.querySelectorAll("div, p, span")]
      .filter((node) => {
        if (!visible(node)) return false
        const position = getComputedStyle(node).position
        if (position !== "fixed" && position !== "sticky") return false
        const rect = rectOf(node)
        if (rect.height > 160 || !nearComposer(rect, 40, 180, 40))
          return false
        const read = boundedText(node, 1024)
        const text = read.text
        return !read.truncated && text.length >= 8 && text.length <= 300
          && ![...node.querySelectorAll("*")].slice(0, 64).some(
            (child) => boundedText(child, 1024).text === text)
      }).map((node) => boundedText(node, 1024).text)
    : []
  const gateText = [...alertTexts, ...bannerTexts].join("\n")
  const errorKind = /daily (?:usage )?limit|usage limit|quota|too many (?:requests|messages)|rate limit/i.test(gateText)
    ? "quota"
    : /server (?:is )?busy|capacity|try again later/i.test(gateText)
      ? "capacity"
      : /verify your account|verification code/i.test(gateText)
        ? "verification"
        : /session (?:has )?expired|please log in|sign in to continue/i.test(gateText)
          ? "login"
          : /failed to send|something went wrong|network error/i.test(gateText)
            ? "site-error" : null

  const challenge = [...document.querySelectorAll(
    "iframe[src*='hcaptcha'], iframe[title*='hCaptcha'], "
    + "iframe[src*='recaptcha'], iframe[title*='reCAPTCHA'], "
    + "iframe[src*='challenges.cloudflare.com'], iframe[src*='turnstile'], "
    + ".cf-turnstile")]
    .some((node) => {
      // The permanent invisible-reCAPTCHA badge is not a check
      // (ui.mjs rule); counting it blocks every turn forever.
      if ((node.getAttribute("src") || "").includes("size=invisible"))
        return false
      if (node.closest(".grecaptcha-badge")) return false
      const rect = rectOf(node)
      return visible(node) && rect.width >= 140 && rect.height >= 60
    })

  // Terms overlay, same structural shape as the extension guard:
  // a visible dialog naming terms with an agree/accept/continue
  // control inside it. Answer prose mentioning terms is not a
  // dialog and never counts; the control is never clicked.
  const termsOverlay = [...document.querySelectorAll(
    "[role='dialog'], [role='alertdialog']")]
    .filter(visible)
    .some((dialog) => /\bterms\b/i.test(boundedText(dialog, 8192).text)
      && [...dialog.querySelectorAll("button, a, [role='button']")]
        .slice(0, 128).filter(visible)
        .some((node) => /^(agree|i agree|accept|accept all|i accept|accept (&|and) continue|agree (&|and) continue|continue)$/i
          .test(labelOf(node) || boundedText(node, 128).text)))
  const labels = [...document.querySelectorAll("button, a, [role='button']")]
    .slice(0, 512).filter(visible)
    .map((node) => labelOf(node) || boundedText(node, 128).text)
  // Opaque in-memory identity tokens for fresh-thread transition
  // proof (extension ensureFreshThread parity): composer element
  // identity and a hash of the page URL, compared for equality
  // only across scans of one operation. The URL itself (which may
  // carry a conversation id) is never returned, stored or
  // reported; the composer stamp is an invisible expando, not an
  // attribute, and dies with the element.
  if (composer && !composer.__maxrouterComposerKey) {
    try {
      composer.__maxrouterComposerKey =
        Math.random().toString(36).slice(2) + Date.now().toString(36)
    } catch { /* frozen element: key stays null, no proof */ }
  }
  // Prompt echo (cycle 53 H52-5): visible conversation-surface
  // leaf occurrences of this turn's prompt, counted only when
  // the caller supplies it; memory-only, never reported. Chrome
  // (nav/aside/header/footer, aria-hidden/inert subtrees) and
  // controls/composer never count, mirroring the extension.
  const echoNeedle = String(arg?.prompt ?? "")
    .replace(/\s+/g, " ").trim()
  let promptEcho = null
  if (echoNeedle) {
    let exact = 0, surfaceChars = 0, truncated = false
    const surfaceTexts = []
    const elements = [...document.querySelectorAll("*")]
    if (elements.length > 5000) truncated = true
    else for (const el of elements) {
      if (el === composer || el.contains?.(composer)
          || composer?.contains?.(el)) continue
      if (["BUTTON", "A", "TEXTAREA", "INPUT", "SELECT"]
        .includes(el.tagName)) continue
      if (el.children?.length) continue
      const echoRead = boundedText(el, echoNeedle.length * 2 + 65)
      const text = echoRead.text
      if (echoRead.truncated || !text
        || text.length > echoNeedle.length * 2 + 64) continue
      let chrome = false
      for (let node = el; node; node = node.parentElement) {
        if (["NAV", "ASIDE", "HEADER", "FOOTER"].includes(node.tagName)
            || node.getAttribute?.("aria-hidden") === "true"
            || node.hasAttribute?.("inert")) { chrome = true; break }
      }
      if (chrome || !visible(el)) continue
      if (text === echoNeedle) exact++
      surfaceChars += text.length + 1
      if (surfaceChars > 2_000_000) truncated = true
      else surfaceTexts.push(text)
    }
    let body = 0
    if (echoNeedle.length >= 12 && !truncated) {
      const haystack = surfaceTexts.join(" ")
      for (let at = haystack.indexOf(echoNeedle); at !== -1;
        at = haystack.indexOf(echoNeedle, at + echoNeedle.length)) body++
    }
    promptEcho = { exact, body, truncated }
  }
  const newChatNode = sidebarNewChat.length === 1 ? sidebarNewChat[0]
    : newChatCandidates.length === 1 ? newChatCandidates[0] : null
  const href = String(location.href ?? "")
  let hashA = 0x811c9dc5, hashB = 0x01000193
  for (let i = 0; i < href.length; i++) {
    hashA = Math.imul(hashA ^ href.charCodeAt(i), 0x01000193)
    hashB = Math.imul(hashB ^ href.charCodeAt(i), 0x85ebca6b)
  }
  const urlKey = (hashA >>> 0).toString(36)
    + "-" + (hashB >>> 0).toString(36)
  return {
    origin: location.origin,
    pathname: location.pathname,
    composerCount: composers.length,
    composerRect,
    composerValue: composer ? String(composer.value ?? "") : null,
    composerEditable: composer
      ? !composer.disabled && !composer.readOnly : false,
    deepThink: toggleScan("DeepThink"),
    search: toggleScan("Search"),
    unnamedButtons, sendProof, sendIcons, composerAttachments,
    newChatCount: newChatCandidates.length,
    newChatRect: sidebarNewChat.length === 1
      ? rectOf(sidebarNewChat[0])
      : newChatCandidates.length === 1 ? rectOf(newChatCandidates[0]) : null,
    readAloudCount: readAloud.length,
    usageCostCount: usageCost.length,
    answers, answerShapeAmbiguous,
    busy: animated.length > 0
      || unnamedButtons.at(-1)?.animated === true,
    animatedCount: animated.length,
    errorKind, challenge, termsOverlay,
    // Email-first sign-in (email field + Log in, password step not
    // yet shown, no Google/Apple offered) is the same login wall;
    // requiring the full password+social shape misfiled it as
    // layout drift. Still bounded: exact /sign_in path, a visible
    // credential field, a Log in control and no chat composer.
    loginWall: location.pathname === "/sign_in"
      && ([...document.querySelectorAll("input[type='password']")].some(visible)
        || [...document.querySelectorAll("input[type='email']")].some(visible))
      && labels.includes("Log in")
      && composers.length === 0,
    freshHeading: [...document.querySelectorAll("h1, h2, div")]
      .some((node) => visible(node)
        && rectOf(node).height <= 120
        && textEquals(node, "Hello, let's start chatting")),
    composerKey: composer?.__maxrouterComposerKey ?? null,
    newChatHit: newChatNode ? hitProof(newChatNode) : null,
    promptEcho,
    urlKey
  }
}

// Atomic composer fill (cycle 80 H79-4): the locator fill ran
// after the proven scan and an awaited composer count with no
// re-proof, so a tab that navigated to a foreign origin (or
// switched thread) in that window received the prompt in its
// composer — disclosure before the after-fill scan ever refused
// dispatch. This synchronous in-page function re-proves, in the
// same JS tick as the mutation so no navigation can interleave:
// exact origin, the pinned pathname and opaque URL key (same
// hash as the scan; the URL itself never leaves the page), the
// resolved node is still the unique visible editable
// "Message DeepSeek" composer, and its held draft is empty, the
// exact prompt, or a caller-proven expected draft. Any drift
// returns a reason and edits nothing. The native value setter
// plus input/change events mirror the Arena fill, so the site's
// controlled textarea observes the same edit a locator fill made.
function deepSeekFillComposerInPage(node, arg) {
  if (typeof location === "undefined"
      || location.origin !== arg.origin)
    return { ok: false, reason: "origin" }
  if (arg.pathname !== null && location.pathname !== arg.pathname)
    return { ok: false, reason: "thread" }
  if (arg.urlKey !== null) {
    const href = String(location.href ?? "")
    let hashA = 0x811c9dc5, hashB = 0x01000193
    for (let i = 0; i < href.length; i++) {
      hashA = Math.imul(hashA ^ href.charCodeAt(i), 0x01000193)
      hashB = Math.imul(hashB ^ href.charCodeAt(i), 0x85ebca6b)
    }
    const urlKey = (hashA >>> 0).toString(36)
      + "-" + (hashB >>> 0).toString(36)
    if (urlKey !== arg.urlKey) return { ok: false, reason: "thread" }
  }
  const visible = (el) => {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return rect.width > 0 && rect.height > 0
      && style.display !== "none" && style.visibility !== "hidden"
      && Number(style.opacity) !== 0
  }
  const composers = [...document.querySelectorAll("textarea")]
    .filter((el) => visible(el)
      && el.getAttribute("placeholder") === "Message DeepSeek")
  if (composers.length !== 1 || composers[0] !== node
      || node.disabled || node.readOnly)
    return { ok: false, reason: "composer",
      count: composers.length }
  const held = String(node.value ?? "")
  if (held.trim() && held !== arg.text
      && !(arg.expectedDrafts ?? []).includes(held))
    return { ok: false, reason: "draft" }
  node.focus()
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype, "value")?.set
  if (setter) setter.call(node, arg.text)
  else node.value = arg.text
  node.dispatchEvent(new InputEvent("input",
    { bubbles: true, inputType: "insertText", data: arg.text }))
  node.dispatchEvent(new Event("change", { bubbles: true }))
  return { ok: true, value: String(node.value ?? "") }
}

export async function observeDeepSeekSurface(page, { prompt } = {}) {
  if (!page?.evaluate) throw layoutError("page is not readable", "deepseek-surface-read")
  let scan
  try {
    scan = prompt
      ? await page.evaluate(deepSeekScanInPage, { prompt })
      : await page.evaluate(deepSeekScanInPage)
  }
  catch { throw layoutError("surface read failed", "deepseek-surface-read") }
  if (!scan || typeof scan !== "object") throw layoutError("surface read failed", "deepseek-surface-read")
  const toggleState = (toggle) => toggle?.count === 1
    ? classifyDeepSeekToggleStyle(toggle.style) : "ambiguous"
  return Object.freeze({ ...scan,
    deepThinkState: toggleState(scan.deepThink),
    searchState: toggleState(scan.search),
    doneCount: scan.answerShapeAmbiguous ? -1 : scan.answers.length })
}

// Bounded, abort-aware surface read for every non-send path
// (cycle 53 H52-8, cycle 48 pre-click pattern): discovery,
// select, ready, fresh-chat, history and inspect reads were
// unbounded and signal-blind, so a wedged evaluate hung the
// operation past any abort. A read past its cap is a precise
// not-dispatched timeout; an abort stops it at once. Nothing
// here dispatches, so notDispatched is always truthful.
export async function observeDeepSeekSurfaceBounded(page,
  { signal, readCapMs = 5_000, prompt = null } = {}) {
  signal?.throwIfAborted()
  const capMs = Number.isFinite(readCapMs) && readCapMs > 0
    ? Math.min(Math.max(50, Math.floor(readCapMs)), 30_000) : 5_000
  const work = Promise.resolve().then(() => observeDeepSeekSurface(page, { prompt }))
  work.catch(() => { /* late settlement after the bound */ })
  let timer = null, onAbort = null
  const bound = new Promise((_, reject) => {
    if (signal) {
      onAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onAbort, { once: true })
    }
    timer = setTimeout(() => reject(coded("BROWSER_UI_TIMEOUT",
      `DeepSeek surface read exceeded its ${capMs}ms bound at `
      + "deepseek-surface-read; the page is stuck or drifted and "
      + "nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-surface-read",
        nextStep: "check the DeepSeek tab is responsive, then "
          + "retry; nothing was dispatched" })), capMs)
  })
  try { return await Promise.race([work, bound]) }
  catch (error) {
    if (signal?.aborted && error === signal.reason
        && error && typeof error === "object") {
      try {
        Object.defineProperties(error, {
          notDispatched: { value: true, configurable: true },
          innerStage: { value: "deepseek-surface-read",
            configurable: true },
          nextStep: { configurable: true, value:
            "start a new deliberate turn; nothing was dispatched" }
        })
      } catch { /* a frozen abort reason keeps its exact shape */ }
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal?.removeEventListener?.("abort", onAbort)
  }
}

export function assertDeepSeekSurface(scan,
  { phase = "pre-submit", dispatched = false,
    allowComposerAttachment = false } = {}) {
  if (scanOriginForeign(scan)) throw originError(phase, dispatched)
  if (scan.loginWall) throw loginError(phase, dispatched, "sign-in-page")
  if (scan.challenge) throw challengeError(phase, dispatched)
  if (scan.termsOverlay) throw termsError(phase, dispatched)
  if (scan.composerCount !== 1 || !scan.composerEditable)
    throw layoutError("composer is missing, duplicated or not editable",
      "deepseek-composer")
  if (scan.deepThink.count !== 1)
    throw layoutError("DeepThink toggle is missing or duplicated",
      "deepseek-deepthink-toggle")
  if (scan.search.count !== 1)
    throw layoutError("Search toggle is missing or duplicated",
      "deepseek-search-toggle")
  if (scan.deepThinkState === "ambiguous")
    throw layoutError("DeepThink toggle styling state is ambiguous",
      "deepseek-deepthink-state")
  if (scan.searchState === "ambiguous")
    throw layoutError("Search toggle styling state is ambiguous",
      "deepseek-search-state")
  // Proven send shape; scans without sendProof (older fixtures)
  // fall back to the unnamed count with the same sub-stages.
  const proof = scan.sendProof ?? (scan.unnamedButtons.length >= 2
    ? { sendRect: scan.unnamedButtons.at(-1).rect, reason: null }
    : { sendRect: null,
        reason: scan.unnamedButtons.length === 1
          ? "deepseek-send-single" : "deepseek-send-none" })
  if (!proof.sendRect)
    throw layoutError("composer send control is not proven",
      proof.reason ?? "deepseek-send-none")
  // H58-7 host-side re-proof: when the scan carries the icon
  // row geometry, the proven send rect must be the unique
  // rightmost row-aligned icon of that row (named kind: that
  // icon is the send-named one; pair/row: it is unnamed). A
  // foreign named Send winning the in-page proof, or a rect
  // that is not in the row at all, fails closed here even if
  // the in-page proof was fooled. Scans without sendIcons
  // (older fixtures) keep the prior behaviour.
  if (Array.isArray(scan.sendIcons)) {
    const icons = scan.sendIcons
    const rightmost = icons.at(-1)
    const prev = icons.at(-2)
    const rectMatches = rightmost
      && Math.abs(rightmost.rect.centerX - proof.sendRect.centerX) <= 2
      && Math.abs(rightmost.rect.centerY - proof.sendRect.centerY) <= 2
    const rowMate = rightmost && icons.slice(0, -1).some((icon) =>
      Math.abs(icon.rect.centerY - rightmost.rect.centerY) <= 24)
    const kindMatches = proof.kind === "named"
      ? rightmost?.nameKind === "send"
      : rightmost?.nameKind === "unnamed"
    if (icons.length < 2 || !rectMatches || !rowMate || !kindMatches
        || (prev
          && Math.abs(rightmost.rect.centerX - prev.rect.centerX) < 4))
      throw layoutError(
        "composer send control is not the proven rightmost "
        + "row-aligned icon", icons.length < 2
          ? "deepseek-send-single" : "deepseek-send-row")
  }
  // H58-4: a staged foreign attachment is refused before any
  // fill/click/navigation that would send or destroy it, with
  // the exact stage and a manual-removal next step. Read-only
  // discovery explicitly allows it (listing sends/destroys
  // nothing); a dispatched turn's history read never converts
  // it into a not-dispatched claim. Scans without the field
  // (older fixtures) read as zero.
  if (!dispatched && !allowComposerAttachment
      && Number(scan.composerAttachments) > 0)
    throw coded("BROWSER_COMPOSER_NOT_EMPTY",
      "DeepSeek composer holds a staged attachment at "
      + "deepseek-composer-draft; nothing was filled, clicked, "
      + "navigated or dispatched and the attachment was "
      + "preserved untouched",
      { notDispatched: true, innerStage: "deepseek-composer-draft",
        nextStep: "remove or send the attachment manually in "
          + "the DeepSeek tab, then retry; it was not sent or "
          + "discarded" })
  if (scan.answerShapeAmbiguous)
    throw coded("BROWSER_AMBIGUOUS_RESPONSE",
      "deepseek assistant action-row shape is ambiguous; refusing to guess",
      { notDispatched: true, innerStage: "deepseek-answers" })
  return deepSeekModeForState({
    search: scan.searchState === "on",
    deepThink: scan.deepThinkState === "on" })
}

// Quota/capacity/verification/login/site-error banner gate: the
// precise coded stop for the observed banner, never a generic
// layout/site error and never a dispatch or toggle click into it.
// Discovery, ready and select all respect it exactly like send.
function assertNoDeepSeekGate(scan,
  { dispatched = false, phase = null } = {}) {
  if (scan.errorKind)
    throw siteRefusal(scan.errorKind, dispatched, phase)
}
// Every human gate on one scan, for paths that must stop rather
// than navigate/click around the gate (fresh-chat, cycle 48
// H46-7): login wall, challenge, Terms overlay and the banner
// gate all throw their precise coded stop with phase, innerStage
// and next step; none is ever navigated past.
function assertNoDeepSeekHumanGate(scan, phase) {
  if (scan.loginWall) throw loginError(phase, false, "sign-in-page")
  if (scan.challenge) throw challengeError(phase)
  if (scan.termsOverlay) throw termsError(phase)
  assertNoDeepSeekGate(scan, { phase })
}

export async function discoverDeepSeekModels(page,
  { signal, readCapMs } = {}) {
  signal?.throwIfAborted()
  assertDeepSeekPageOrigin(page, "discovery")
  const scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  // Listing requires the signed-in surface proven on this page:
  // login wall / challenge / drift list zero models, never a fake
  // catalogue from the cloud session or a cached guess. A quota/
  // capacity/verification/site-error banner lists zero too: the
  // modes are not selectable while the site is refusing turns.
  // Read-only listing sends/destroys nothing, so a staged
  // attachment (H58-4) does not block discovery; every
  // mutating path refuses it in assertDeepSeekSurface.
  assertDeepSeekSurface(scan, { phase: "discovery",
    allowComposerAttachment: true })
  assertNoDeepSeekGate(scan)
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running; discovery dispatched nothing",
    { notDispatched: true, innerStage: "deepseek-busy" })
  return deepSeekCatalogueRows()
}

// Coordinate click gated by the hit proof from the scan taken
// immediately before it (cycle 53 H52-6): an obstructed,
// disabled, aria-disabled or inert control is refused
// not-dispatched at deepseek-control-click instead of letting
// a modal steal the toggle/new-chat click. Scans without a hit
// proof (older fixtures) keep the prior behaviour; the real
// in-page scan always emits one. The click await itself is
// bounded/abort-aware like every non-send step (H52-8).
// H58-1: the bound only stops WAITING. The click is invoked
// synchronously in the same tick as the last abort check (no
// microtask gap for an abort to land in, then the click fire
// anyway), and once invoked, an abort/cap/rejection outcome
// is mutation-unknown — the click may still land after this
// error returns — never a false not-dispatched. Only the
// pre-invocation refusals above prove zero mutation.
async function clickRect(page, rect, signal,
  { hit = null, what = "control", clickCapMs = 5_000 } = {}) {
  signal?.throwIfAborted()
  if (!rect || !page?.mouse?.click) throw layoutError("control is not clickable",
      "deepseek-control-click")
  if (hit && hit.ok !== true)
    throw coded("BROWSER_LAYOUT_CHANGED",
      `DeepSeek ${what} control is not clickable `
      + `(${hit.reason ?? "obstructed"}) at deepseek-control-click; `
      + "it was not clicked and nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-control-click",
        nextStep: "resolve the overlay or disabled state in the "
          + "DeepSeek tab yourself, then retry; nothing was dispatched" })
  const capMs = Number.isFinite(clickCapMs) && clickCapMs > 0
    ? Math.min(Math.max(50, Math.floor(clickCapMs)), 30_000) : 5_000
  signal?.throwIfAborted()
  let work
  try {
    work = Promise.resolve(page.mouse.click(rect.centerX, rect.centerY))
  } catch (error) { work = Promise.reject(error) }
  work.catch(() => { /* late settlement after the bound */ })
  let timer = null, onAbort = null
  const bound = new Promise((_, reject) => {
    if (signal) {
      onAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onAbort, { once: true })
    }
    timer = setTimeout(() => reject(new Error(
      "control click bound exceeded")), capMs)
  })
  try { await Promise.race([work, bound]) }
  catch {
    throw coded("BROWSER_TURN_UNCERTAIN",
      `DeepSeek ${what} click outcome is unknown at `
      + "deepseek-control-click (click rejected, aborted, or "
      + `exceeded its ${capMs}ms bound after it was invoked; it `
      + "may still land); nothing was resent",
      { dispatched: true, notDispatched: false,
        mutationUnknown: true, innerStage: "deepseek-control-click",
        nextStep: `check the DeepSeek tab ${what} state yourself `
          + "before retrying; do not retry blindly and do not "
          + "resend any turn" })
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal?.removeEventListener?.("abort", onAbort)
  }
}

export async function selectDeepSeekMode(page, model,
  { signal, preserveCurrent = false, readCapMs,
    controlClickCapMs } = {}) {
  const desired = deepSeekModeForValue(model?.value ?? model?.identity?.value)
  if (!desired) throw coded("BROWSER_MODEL_UNAVAILABLE",
    "DeepSeek mode identity is not a reviewed toggle combination",
    { notDispatched: true, innerStage: "deepseek-model" })
  assertDeepSeekPageOrigin(page, "model-select")
  let scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  const current = assertDeepSeekSurface(scan, { phase: "model-select" })
  assertNoDeepSeekGate(scan)
  if (current.value === desired.value) return desired
  if (preserveCurrent) throw coded("BROWSER_MODEL_IDENTITY_DRIFT",
    "DeepSeek toggle state changed after selection; nothing was dispatched",
    { notDispatched: true, innerStage: "deepseek-verify-selection",
      nextStep: "reselect the exact DeepSeek mode in the browser window, then send a new deliberate message; no model was substituted" })
  // H22-9: busy/draft are re-proved on EVERY scan that can lead
  // to a toggle click, not only the first: a generation or a
  // user draft appearing during the first toggle's settle was
  // previously switched beside (toggles switch only between
  // messages, and a draft beside a mode switch can be sent
  // under a mode the user never chose for it).
  const assertToggleSwitchAllowed = (value) => {
    if (value.busy) throw coded("BROWSER_CONVERSATION_BUSY",
      "DeepSeek toggles switch only between messages; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-busy",
        nextStep: "wait for the running DeepSeek generation to finish, then select the mode again; nothing was dispatched" })
    if (String(value.composerValue || "").trim())
      throw layoutError("toggle switch requires an empty composer between messages",
        "deepseek-toggle-empty-composer")
  }
  assertToggleSwitchAllowed(scan)
  // Explicit mode selection only: click exactly the mismatched
  // toggles, one at a time, verifying the styling state after each.
  for (const [key, want] of [["deepThink", desired.deepThink],
    ["search", desired.search]]) {
    scan = await observeDeepSeekSurfaceBounded(page,
      { signal, readCapMs })
    assertDeepSeekSurface(scan, { phase: "model-select" })
    assertNoDeepSeekGate(scan)
    assertToggleSwitchAllowed(scan)
    const state = key === "deepThink" ? scan.deepThinkState : scan.searchState
    if ((state === "on") === want) continue
    await clickRect(page, scan[key].rect, signal,
      { hit: scan[key].hit ?? null, what: key,
        clickCapMs: controlClickCapMs })
    // Bounded settle poll (content-script parity): a styling
    // transition slower than one sample is not a layout change.
    const settleDeadline = Date.now() + 5_000
    for (;;) {
      await delay(200, signal)
      scan = await observeDeepSeekSurfaceBounded(page,
        { signal, readCapMs })
      assertDeepSeekSurface(scan, { phase: "model-select" })
      assertNoDeepSeekGate(scan)
      const after = key === "deepThink"
        ? scan.deepThinkState : scan.searchState
      if ((after === "on") === want) break
      if (Date.now() >= settleDeadline)
        throw layoutError(
          `${key} toggle did not reach the selected state`,
          key === "deepThink" ? "deepseek-deepthink-settle"
            : "deepseek-search-settle")
    }
  }
  scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  const landed = assertDeepSeekSurface(scan, { phase: "model-select" })
  assertNoDeepSeekGate(scan)
  if (landed.value !== desired.value)
    throw layoutError("toggle state does not match the selected mode",
      "deepseek-select-state")
  return desired
}

export async function assertDeepSeekReady(page,
  { signal, readCapMs } = {}) {
  signal?.throwIfAborted()
  assertDeepSeekPageOrigin(page, "pre-submit")
  const scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  assertDeepSeekSurface(scan)
  assertNoDeepSeekGate(scan)
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running",
    { notDispatched: true, innerStage: "deepseek-busy" })
  return scan
}

// Fresh-thread rollover with positive proof (extension
// ensureFreshThread parity, cycle 11 S2): "no answers visible"
// is NOT proof of a fresh thread — a user-only thread, an answer
// shape the scan no longer matches, or answers outside the
// visible window all read as zero answers in the old thread.
// Fresh is proven only by clicking the one proven New chat
// control (unique sidebar/total candidate rect) and settling
// into the positively-fresh shape (zero done answers, unique
// composer, empty draft, not busy, and the fresh heading
// "Hello, let's start chatting" visible), with an observable
// transition when the page was not already in that shape: prior
// answers cleared, fresh heading appeared, composer element
// replaced, or URL changed. A page already in the fresh shape
// still gets the one control click (control proof) and must
// remain in the shape. The bounded same-tab home-navigation
// fallback must land in the same positively-fresh shape;
// absence of answers alone never passes either route. No proven
// settle fails closed not-dispatched (new-chat-settle) instead
// of mixing histories. Human gates are stops at every scan of
// this path (cycle 48 H46-7): a Terms overlay or quota/capacity
// banner already up, appearing during the busy wait, or appearing
// in either settle poll throws its precise gate error — the New
// chat click and the home-navigation fallback never navigate
// past it, and a fresh shape beside a gate never settles.
export async function freshDeepSeekChat(page, site,
  { signal, settleTimeoutMs = 10_000, readCapMs,
    expectedDrafts = [], controlClickCapMs } = {}) {
  signal?.throwIfAborted()
  assertDeepSeekPageOrigin(page, "fresh-chat")
  assertNavigationAllowed(page)
  const settleMs = Number.isFinite(settleTimeoutMs)
    && settleTimeoutMs > 0
    ? Math.min(Math.floor(settleTimeoutMs), 60_000) : 10_000
  let scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  assertDeepSeekSurface(scan, { phase: "fresh-chat" })
  assertNoDeepSeekGate(scan, { phase: "fresh-chat" })
  // Foreign-draft guard (cycle 56 H55-5): New chat / home
  // navigation destroys whatever sits in the composer. A
  // non-empty draft that is not an exact caller-proven expected
  // draft is the user's text: refuse not-dispatched at
  // deepseek-composer-draft and preserve it untouched.
  const assertNoForeignDraft = (value) => {
    const draft = String(value.composerValue || "")
    if (draft.trim() && !expectedDrafts.includes(draft))
      throw coded("BROWSER_COMPOSER_NOT_EMPTY",
        "DeepSeek composer holds a draft at deepseek-composer-draft; "
        + "New chat was not clicked and nothing was cleared, "
        + "navigated or dispatched",
        { notDispatched: true, innerStage: "deepseek-composer-draft",
          nextStep: "send or clear the draft manually in the "
            + "DeepSeek tab, then retry; the draft was preserved" })
  }
  assertNoForeignDraft(scan)
  // H58-4: same preservation for a staged attachment on the
  // latest scan before either destructive step (the settle
  // scans do not run the full surface assert until the end).
  const assertNoForeignAttachment = (value) => {
    if (Number(value.composerAttachments) > 0)
      throw coded("BROWSER_COMPOSER_NOT_EMPTY",
        "DeepSeek composer holds a staged attachment at "
        + "deepseek-composer-draft; New chat was not clicked "
        + "and nothing was cleared, navigated or dispatched",
        { notDispatched: true, innerStage: "deepseek-composer-draft",
          nextStep: "remove or send the attachment manually in "
            + "the DeepSeek tab, then retry; it was preserved" })
  }
  assertNoForeignAttachment(scan)
  const emptyIdle = (value) => value.doneCount === 0 && !value.busy
    && !String(value.composerValue || "").trim()
    && !(Number(value.composerAttachments) > 0)
  const freshShape = (value) => value.composerCount === 1
    && emptyIdle(value) && value.freshHeading === true
  if (scan.busy) {
    const deadline = Date.now() + 15_000
    while (scan.busy && Date.now() < deadline) {
      await delay(250, signal)
      scan = await observeDeepSeekSurfaceBounded(page,
        { signal, readCapMs })
      assertDeepSeekSurface(scan, { phase: "fresh-chat" })
      assertNoDeepSeekGate(scan, { phase: "fresh-chat" })
    }
    if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
      "DeepSeek generation did not finish; New chat was not clicked",
      { notDispatched: true, innerStage: "deepseek-busy" })
    assertNoForeignDraft(scan)
  }
  const before = scan
  const beforeFresh = freshShape(before)
  // Poll for the positively-fresh shape, stable across samples,
  // gated by the caller's transition proof. Returns the proven
  // scan or null at the bound; login/challenge/Terms/banner-gate
  // stops throw precisely on the scan that shows them and are
  // never navigated around (H46-7).
  const settleFresh = async (transitionOf) => {
    const deadline = Date.now() + settleMs
    let stableSince = null
    for (;;) {
      await delay(200, signal)
      scan = await observeDeepSeekSurfaceBounded(page,
        { signal, readCapMs })
      if (scanOriginForeign(scan)) throw originError("fresh-chat")
      assertNoDeepSeekHumanGate(scan, "fresh-chat")
      if (freshShape(scan) && transitionOf(scan)) {
        stableSince ??= Date.now()
        if (Date.now() - stableSince >= 400) {
          assertDeepSeekSurface(scan, { phase: "fresh-chat" })
          assertNoDeepSeekGate(scan, { phase: "fresh-chat" })
          return scan
        }
      } else stableSince = null
      if (Date.now() >= deadline) return null
    }
  }
  const hadControl = Boolean(scan.newChatRect)
  if (hadControl) {
    assertNoDeepSeekHumanGate(scan, "fresh-chat")
    assertNoForeignDraft(scan)
    assertNoForeignAttachment(scan)
    await clickRect(page, scan.newChatRect, signal,
      { hit: scan.newChatHit ?? null, what: "new-chat",
        clickCapMs: controlClickCapMs })
    const settled = await settleFresh((value) => beforeFresh
      || (before.doneCount > 0 && value.doneCount === 0)
      || (!before.freshHeading && value.freshHeading === true)
      || (Boolean(before.composerKey) && Boolean(value.composerKey)
        && before.composerKey !== value.composerKey)
      || (Boolean(before.urlKey) && Boolean(value.urlKey)
        && before.urlKey !== value.urlKey)
      || before.pathname !== value.pathname)
    if (settled) return settled
    // One bounded same-tab home fallback; never a second New chat
    // click and never navigation around a human-gate stop
    // (settleFresh already threw those precisely).
  }
  assertNoDeepSeekHumanGate(scan, "fresh-chat")
  // A draft typed during the settle poll must not be destroyed
  // by the home-navigation fallback either (H55-5), nor a
  // staged attachment (H58-4).
  assertNoForeignDraft(scan)
  assertNoForeignAttachment(scan)
  if (scanOriginForeign(scan)) throw originError("fresh-chat")
  // H58-1: the home-navigation fallback was signal-blind — an
  // abort during goto still landed the navigation (destroying
  // the thread/draft) and only surfaced afterwards as a clean
  // not-dispatched abort. Invoke synchronously after the last
  // abort check and race the abort: once invoked, an abort is
  // mutation-unknown (navigation may still land), never
  // not-dispatched. A navigation rejection keeps its precise
  // recorded code from navigateSite.
  signal?.throwIfAborted()
  {
    let work
    try { work = Promise.resolve(navigateSite(page, site)) }
    catch (error) { work = Promise.reject(error) }
    work.catch(() => { /* late settlement after an abort */ })
    let onAbort = null
    const bound = new Promise((_, reject) => {
      if (signal) {
        onAbort = () => reject(signal.reason)
        signal.addEventListener("abort", onAbort, { once: true })
      }
    })
    try { await Promise.race([work, bound]) }
    catch (error) {
      if (signal?.aborted && error === signal.reason)
        throw coded("BROWSER_TURN_UNCERTAIN",
          "DeepSeek home-navigation fallback outcome is unknown "
          + "at new-chat-settle (aborted after navigation was "
          + "invoked; it may still land and replace the thread); "
          + "nothing was resent",
          { dispatched: true, notDispatched: false,
            mutationUnknown: true, innerStage: "new-chat-settle",
            nextStep: "check the DeepSeek tab thread yourself "
              + "before retrying; do not retry blindly and do "
              + "not resend any turn" })
      throw error
    } finally {
      if (onAbort) signal?.removeEventListener?.("abort", onAbort)
    }
  }
  // The navigation itself is the transition; the landing shape
  // must still be positively fresh, not merely answerless.
  const settled = await settleFresh(() => true)
  if (settled) return settled
  throw coded("BROWSER_LAYOUT_CHANGED",
    hadControl
      ? "DeepSeek New chat click and home navigation did not prove a fresh thread: no observable transition into the fresh-heading empty-idle shape was seen at fresh-chat settle (absence of answers alone never proves fresh); nothing was dispatched — open a new chat in the tab, then retry"
      : "DeepSeek has no unique New chat control and home navigation did not prove a fresh thread: no fresh-heading empty-idle shape was seen at fresh-chat settle (absence of answers alone never proves fresh); nothing was dispatched — open a new chat in the tab, then retry",
    { notDispatched: true, innerStage: "new-chat-settle" })
}

export async function inspectDeepSeekTurnState(page,
  { signal, readCapMs, prompt = null } = {}) {
  try {
    const scan = await observeDeepSeekSurfaceBounded(page,
      { signal, readCapMs,
        prompt: typeof prompt === "string" && prompt.trim()
          ? prompt : null })
    // Gate/ambiguous states are reported exactly, never masked as
    // clean idle (cycle 56 H55-12): login wall, Terms overlay,
    // challenge, banner gate, foreign origin and ambiguous answer
    // shape each name their gate + innerStage, count as errors and
    // clear done, so reconciliation can never read landed/draft
    // proof from a gated or unreadable surface. An ambiguous or
    // foreign surface has an UNKNOWN answer count: answers stays
    // -1 (unknown is never zero), which satisfies neither the
    // landed, draft nor site-refused shapes downstream.
    const foreign = scanOriginForeign(scan)
    const ambiguous = scan.answerShapeAmbiguous === true
    const gate = foreign ? "origin-mismatch"
      : scan.loginWall ? "login"
      : scan.termsOverlay ? "terms"
      : scan.challenge ? "challenge"
      : scan.errorKind ? scan.errorKind
      : ambiguous ? "ambiguous" : null
    const innerStage = foreign ? "origin-mismatch"
      : scan.loginWall ? "gate-login"
      : scan.termsOverlay ? "gate-terms"
      : scan.challenge ? "gate-challenge"
      : scan.errorKind === "quota" ? "deepseek-quota-banner"
      : scan.errorKind === "capacity" ? "deepseek-capacity-banner"
      : scan.errorKind === "verification"
        ? "deepseek-verification-banner"
      : scan.errorKind === "login" ? "deepseek-login-banner"
      : scan.errorKind ? "deepseek-site-error-banner"
      : ambiguous ? "deepseek-answers" : null
    const nextStep = foreign
      ? "return the tab to https://chat.deepseek.com, then "
        + "reconcile from the thread; do not resend"
      : scan.loginWall || scan.errorKind === "login"
          || scan.errorKind === "verification"
        ? "sign in manually in the DeepSeek tab, then check the "
          + "thread; do not resend"
      : scan.termsOverlay
        ? "make the Terms choice yourself in the DeepSeek tab, "
          + "then check the thread; do not resend"
      : scan.challenge
        ? "solve the challenge in the DeepSeek tab, then check "
          + "the thread; do not resend"
      : ambiguous
        ? "inspect the DeepSeek tab manually; the answer shape "
          + "is ambiguous and nothing was resent"
      : gate
        ? "inspect the DeepSeek tab, then check the thread; "
          + "do not resend"
        : null
    return {
      answers: foreign || ambiguous ? -1 : Math.max(0, scan.doneCount),
      busy: scan.busy, challenge: scan.challenge,
      errors: gate ? 1 : 0,
      composerValue: scan.composerCount === 1 ? scan.composerValue : null,
      // H58-4: staged-attachment count (never a file name), so
      // reconciliation sees it instead of clean idle.
      composerAttachments: Number(scan.composerAttachments) || 0,
      lastAnswer: foreign || ambiguous ? "" : scan.answers.at(-1) ?? "",
      done: !gate && scan.doneCount > 0,
      guestQuotaGate: false,
      quotaGate: scan.errorKind === "quota" ? "limit" : null,
      quotaGateUnknown: false,
      loginWall: scan.loginWall === true,
      termsOverlay: scan.termsOverlay === true,
      ambiguous, gate, innerStage, nextStep,
      // H56-4 binding evidence, counts only; a gated/foreign
      // surface earns no echo proof.
      promptEcho: gate ? null : scan.promptEcho ?? null
    }
  } catch { return null }
}

const hashAnswer = (text) =>
  createHash("sha256").update(String(text).trim()).digest("hex")
// Pure history proof over one already-obtained scan, so the send
// flow can re-prove thread identity on its after-fill and final
// pre-click scans without an extra evaluate widening the race
// (cycle 23 H22-1). Tail semantics, mirroring
// ui.assertAnswerHistory: `hashes` may be only the retained tail
// (conversations.MAX_ANSWER_HASH_TAIL) of a longer history whose
// exact total is answerCount. Compare the tail at its true
// offset; indexing from zero wedged every conversation past the
// tail length (tail[0] vs answer[0]).
export function deepSeekHistoryMatches(scan, hashes,
  { answerCount = hashes?.length ?? 0, additional = 0 } = {}) {
  const tail = answerCount === 0 ? []
    : (hashes || []).length > answerCount
      ? hashes.slice(-answerCount) : (hashes || [])
  const offset = answerCount - tail.length
  return scan.doneCount === answerCount + additional
    && !tail.some((hash, index) =>
      hashAnswer(scan.answers[offset + index] ?? "") !== hash)
}
export async function assertDeepSeekAnswerHistory(page, hashes,
  { answerCount = hashes?.length ?? 0, additional = 0,
    dispatched = false, signal, readCapMs } = {}) {
  if (!dispatched) assertDeepSeekPageOrigin(page, "history")
  const scan = await observeDeepSeekSurfaceBounded(page,
    { signal, readCapMs })
  assertDeepSeekSurface(scan, { phase: "history", dispatched })
  if (!deepSeekHistoryMatches(scan, hashes, { answerCount, additional }))
    throw coded("BROWSER_AMBIGUOUS_RESPONSE",
      "DeepSeek answer history does not match the proven prior turns; "
      + (dispatched
        ? "the dispatched turn may have landed in a different thread "
          + "and was not resent — check the visible thread before any "
          + "manual resend; do not resend it blindly"
        : "nothing was dispatched"),
      { dispatched, notDispatched: !dispatched,
        innerStage: "deepseek-answers",
        nextStep: dispatched
          ? "check the visible DeepSeek thread for the dispatched "
            + "turn; do not resend it"
          : "reopen the proven thread in the DeepSeek tab, then retry; "
            + "nothing was dispatched" })
  return scan
}

function siteRefusal(errorKind, dispatched, phase = null) {
  const where = phase ?? (dispatched ? "post-submit" : "pre-submit")
  if (errorKind === "quota" || errorKind === "capacity")
    return coded("BROWSER_RATE_LIMITED",
      `DeepSeek Chat stopped the turn (${errorKind} banner at `
      + `${where}); it is never retried, rotated or evaded — wait `
      + "for normal access or sign in manually; "
      + (dispatched
        ? "the dispatched turn was not resent"
        : "nothing was dispatched"),
      // Banner-derived: quotaGate names the gate in monitor
      // taxonomy; no HTTP status was observed, none is claimed.
      { dispatched, notDispatched: !dispatched, resumable: true,
        quotaGate: "limit", authState: "quota-limit",
        innerStage: errorKind === "quota"
          ? "deepseek-quota-banner" : "deepseek-capacity-banner",
        nextStep: dispatched
          ? "wait for normal access or sign in manually in the "
            + "DeepSeek tab, then check the thread for the "
            + "dispatched turn; do not resend it"
          : "wait for normal access or sign in manually in the "
            + "DeepSeek tab, then send again; nothing was dispatched" })
  if (errorKind === "verification")
    return loginError(where, dispatched, "verification-required")
  if (errorKind === "login")
    return loginError(where, dispatched, "session-expired")
  return coded("BROWSER_SITE_ERROR",
    `DeepSeek Chat reported an error (site-error banner at ${where}); `
    + "inspect the website; no retry was sent",
    { dispatched, notDispatched: !dispatched,
      innerStage: "deepseek-site-error-banner",
      nextStep: dispatched
        ? "inspect the DeepSeek tab and check the thread for the "
          + "dispatched turn; do not resend it"
        : "inspect the DeepSeek tab, then send again; "
          + "nothing was dispatched" })
}

// Dispatch boundary, mirroring generic sendChat: onSubmit fires
// immediately before the single Send click (and only there), so
// any failure before it returns provably dispatched nothing —
// surface/layout/model/fill/beforeSubmit/abort failures included,
// even after beforeSubmit stamped the checkpoint dispatch-pending.
// Tagging those notDispatched lets the runtime normalize the
// checkpoint and reset entry.submitted; without it a raw pre-click
// throw (locator fill timeout, abort reason) read as dispatched/
// uncertain and wedged the conversation. Failures at/after the
// click are never tagged here.
export async function sendDeepSeekChat(page, site, options = {}) {
  let submitStarted = false
  try {
    return await sendDeepSeekChatInner(page, site, { ...options,
      onSubmit: () => { options.onSubmit?.(); submitStarted = true } })
  } catch (error) {
    if (!submitStarted && error && typeof error === "object"
      && Object.isExtensible(error) && error.notDispatched === undefined
      && error.dispatched === undefined) {
      try {
        Object.defineProperties(error,
          { notDispatched: { value: true, configurable: true } })
      } catch { /* a frozen abort reason keeps its exact shape */ }
    }
    throw error
  }
}

async function sendDeepSeekChatInner(page, site, options = {}) {
  const { prompt, signal, timeoutMs = 120_000, abortObserveMs = 15_000,
    expectedAnswers = 0, expectedAnswerHashes, expectedModel,
    onSubmit, onDispatch, beforeSubmit, expectedDrafts = [],
    captchaPause = false, captchaWaitMs = 300_000, onChallenge,
    onEvent, deadline: hostDeadline = null,
    sendClickCapMs = 5_000 } = options
  const emit = (step, fields = {}) => {
    try { onEvent?.(step, fields) } catch { /* monitor is best-effort */ }
  }
  const bounds = deepSeekObservationBounds(
    { timeoutMs, captchaWaitMs, abortObserveMs })
  // Pre-click bound (cycle 48 H46-8): the host-turn deadline the
  // runtime passes in was never read here, and every pre-click
  // await (surface evaluate, history read, composer count/fill/
  // readback, beforeSubmit stamp, final scan) was unbounded and
  // signal-blind, so a wedged step could deliver the Send click
  // long after the deadline or an abort — a late/duplicate send.
  // Every pre-click await now races the deadline and the abort
  // signal (evaluates also a 5s per-read cap, post-scan parity);
  // a direct caller without a host deadline gets one synthesized
  // from timeoutMs so no pre-click step is ever unbounded. The
  // dispatch boundary re-asserts both before onSubmit/the click.
  const deadline = hostDeadline ?? createHostTurnDeadline({
    timeoutMs: bounds.timeoutMs, captchaWaitMs: bounds.captchaWaitMs })
  const stampDeadlineError = (error) => {
    try {
      Object.defineProperties(error, {
        code: { value: "BROWSER_HOST_TURN_TIMEOUT",
          configurable: true },
        innerStage: { value: "turn-deadline", configurable: true },
        nextStep: { configurable: true, value:
          "start a new deliberate turn; nothing was dispatched "
          + "for this stage and it will not start later" }
      })
    } catch { /* frozen error keeps its exact shape */ }
    return error
  }
  const assertPreClick = (stage) => {
    signal?.throwIfAborted()
    try { deadline.assert?.(stage, { dispatched: false }) }
    catch (error) { throw stampDeadlineError(error) }
    if (typeof deadline.assert !== "function"
        && deadline.expired?.())
      throw stampDeadlineError(deadline.timeoutError(stage,
        { dispatched: false }))
  }
  const isPreClickStop = (error) =>
    error?.code === "BROWSER_HOST_TURN_TIMEOUT"
    || error?.code === "BROWSER_UI_TIMEOUT"
    || (signal?.aborted && error === signal.reason)
  const preClick = async (invoke, stage,
    { capMs = null, mutating = false } = {}) => {
    assertPreClick(stage)
    // H58-1: invoke synchronously in the same tick as the
    // abort/deadline assert — the old microtask deferral let
    // an abort land, report not-dispatched, and then the
    // deferred fill still fire and mutate the composer.
    let work
    try { work = Promise.resolve(invoke()) }
    catch (error) { work = Promise.reject(error) }
    work.catch(() => { /* late settlement after the bound */ })
    let timer = null, capTimer = null, onAbort = null, expiry = null
    let boundFired = false
    const bound = new Promise((_, reject) => {
      const fire = (error) => { boundFired = true; reject(error) }
      if (signal) {
        onAbort = () => fire(signal.reason)
        signal.addEventListener("abort", onAbort, { once: true })
      }
      if (typeof deadline.expiryPromise === "function") {
        expiry = deadline.expiryPromise(stage, { dispatched: false })
        expiry.catch((error) => fire(stampDeadlineError(error)))
      } else if (typeof deadline.remainingMs === "function") {
        timer = setTimeout(() => fire(stampDeadlineError(
          deadline.timeoutError(stage, { dispatched: false }))),
          Math.max(1, deadline.remainingMs()))
      }
      if (capMs !== null) {
        capTimer = setTimeout(() => fire(coded(
          "BROWSER_UI_TIMEOUT",
          `DeepSeek pre-click step at ${stage} exceeded its `
          + `${Math.round(capMs)}ms bound; the page is stuck or `
          + "drifted and nothing was dispatched",
          { notDispatched: true, innerStage: stage,
            nextStep: "check the DeepSeek tab is responsive, then "
              + "send again; nothing was dispatched" })), capMs)
        // Awaited bound: keep ref'd (boundedDeepSeekRead parity).
      }
    })
    try { return await Promise.race([work, bound]) }
    catch (error) {
      // H58-1: a bound (abort/deadline/cap) winning against a
      // MUTATING step only stops waiting — the mutation was
      // already invoked and may still land after this error
      // returns, overwriting whatever the composer holds
      // then. That is mutation-unknown, do-not-resend, never
      // the bound's not-dispatched claim. A work rejection is
      // settled (nothing lands later) and keeps its verdict.
      if (mutating && boundFired)
        throw coded("BROWSER_TURN_UNCERTAIN",
          `DeepSeek mutating step outcome is unknown at ${stage} `
          + "(aborted, deadline-expired, or bound-exceeded after "
          + "it was invoked; the mutation may still land); the "
          + "turn was not resent",
          { dispatched: true, notDispatched: false,
            mutationUnknown: true, innerStage: stage,
            nextStep: "check the DeepSeek composer yourself "
              + "before retrying; do not resend this turn" })
      throw error
    }
    finally {
      if (timer) clearTimeout(timer)
      if (capTimer) clearTimeout(capTimer)
      expiry?.cancel?.()
      if (onAbort) signal?.removeEventListener?.("abort", onAbort)
    }
  }
  const observePreClick = () => preClick(
    () => observeDeepSeekSurface(page, { prompt }),
    "deepseek-surface-read", { capMs: 5_000 })
  assertPreClick("deepseek-pre-click")
  // Foreign-origin tab fails closed before any fill/send (H55-2);
  // every scan below re-proves origin via assertDeepSeekSurface.
  assertDeepSeekPageOrigin(page, "pre-submit")
  assertNavigationAllowed(page)
  emit("turn-prepare",
    { timeoutMs: bounds.timeoutMs, counts: { expected: expectedAnswers } })
  let scan = await observePreClick()
  // Baseline prompt echo before fill (H52-5): an echo already on
  // the page now can never prove this turn at completion. Scans
  // without the field (older fixtures) leave the leg unavailable;
  // the real in-page scan always emits it when a prompt is given.
  const baselineEcho = Object.hasOwn(scan, "promptEcho")
    ? scan.promptEcho : undefined
  const currentMode = assertDeepSeekSurface(scan)
  const desired = expectedModel
    ? deepSeekModeForValue(expectedModel.value ?? expectedModel.identity?.value)
    : currentMode
  if (!desired || desired.value !== currentMode.value)
    throw coded("BROWSER_MODEL_IDENTITY_DRIFT",
      "DeepSeek toggle state does not match the selected mode; "
      + "nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-verify-selection",
        nextStep: "reselect the exact DeepSeek mode in the browser window, then send a new deliberate message; no model was substituted" })
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running",
    { notDispatched: true, innerStage: "deepseek-busy" })
  if (scan.errorKind) throw siteRefusal(scan.errorKind, false)
  if (scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_CHAT_NOT_EMPTY",
      "DeepSeek answer count does not match the expected conversation; "
      + "nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-answer-count" })
  if (expectedAnswerHashes?.length)
    await preClick(() => assertDeepSeekAnswerHistory(
      page, expectedAnswerHashes, { answerCount: expectedAnswers }),
      "deepseek-surface-read", { capMs: 5_000 })
  // Thread identity pinned at proof time and re-proved on the
  // after-fill and final pre-click scans (cycle 23 H22-1): the
  // count-only re-verifies let a thread switch between proof and
  // dispatch deliver the prompt into another thread with the same
  // answer count. Caller hashes are the proof when supplied;
  // otherwise the proven scan's own answers are hashed so a
  // count-only continuation still has an identity to re-prove.
  // Pathname and the opaque URL key are both pinned always
  // (cycle 66 H65-4): pathname alone cannot tell the fresh
  // surface from a foreign user-only thread sharing that
  // pathname (zero answers, different full URL), so a fresh
  // turn switching threads between proof and dispatch received
  // the prompt in the foreign thread. The URL key pin is
  // pre-click only — dispatch itself navigates a fresh turn to
  // its new thread, so completion never re-pins it at
  // expectedAnswers=0. Once pinned, a candidate scan that
  // drops the pathname/URL key is unproven identity, not a
  // pass (the real scan always emits both; only a proven scan
  // without them — older fixtures — leaves the leg unpinned).
  // A drift here is provably before the send click, so it
  // fails closed not-dispatched.
  const provenHashes = expectedAnswerHashes?.length
    ? expectedAnswerHashes
    : expectedAnswers > 0 ? scan.answers.map(hashAnswer) : []
  const provenPathname = typeof scan.pathname === "string"
    ? scan.pathname : null
  const provenUrlKey = typeof scan.urlKey === "string" && scan.urlKey
    ? scan.urlKey : null
  const reproveThreadIdentity = (candidate, stage) => {
    if ((provenPathname !== null
          && candidate.pathname !== provenPathname)
        || (provenUrlKey !== null
          && candidate.urlKey !== provenUrlKey))
      throw coded("BROWSER_CONVERSATION_CONFLICT",
        `DeepSeek thread identity changed ${stage}: the visible tab `
        + "no longer shows the proven thread, so the prompt would "
        + "land in a different conversation; nothing was dispatched",
        { dispatched: false, notDispatched: true,
          innerStage: "conflict-thread-unproven",
          nextStep: "reopen the proven thread in the DeepSeek tab, "
            + "then retry; nothing was dispatched" })
    if (provenHashes.length
        && !deepSeekHistoryMatches(candidate, provenHashes,
          { answerCount: expectedAnswers }))
      throw coded("BROWSER_CONVERSATION_CONFLICT",
        `DeepSeek answer history does not match the proven prior `
        + `turns ${stage}: the visible thread may have changed to `
        + "another conversation with the same answer count; "
        + "nothing was dispatched",
        { dispatched: false, notDispatched: true,
          innerStage: "conflict-answer-history",
          nextStep: "reopen the proven thread in the DeepSeek tab, "
            + "then retry; nothing was dispatched" })
  }
  const draft = String(scan.composerValue || "")
  if (draft.trim() && draft !== prompt
      && !expectedDrafts.includes(draft))
    throw coded("BROWSER_COMPOSER_NOT_EMPTY",
      "DeepSeek composer holds foreign text; nothing was cleared or dispatched",
      { notDispatched: true, innerStage: "deepseek-composer-draft",
        nextStep: "send or clear the draft manually in the DeepSeek tab, then send again; nothing was edited or discarded" })

  const composer = page.locator(
    'textarea[placeholder="Message DeepSeek"]').filter({ visible: true })
  // Raw locator throws (fill timeout, detached composer) are
  // pre-click: code them with the exact stage instead of letting
  // a flag-less Playwright error read as dispatched downstream.
  let composerCount
  try {
    composerCount = await preClick(() => composer.count(),
      "deepseek-composer")
  } catch (error) {
    if (isPreClickStop(error)) throw error
    throw layoutError("composer count read failed", "deepseek-composer")
  }
  if (composerCount !== 1)
    throw layoutError("composer is not unique", "deepseek-composer")
  // H79-4 re-proof immediately before the fill: the proven scan
  // and the awaited count above are not proof the tab stayed on
  // the proven origin/thread — a navigation or thread switch in
  // that window put the prompt into a foreign composer before
  // the after-fill scan could refuse dispatch. This fresh scan
  // re-proves origin, surface, gate, mode, busy, answer count,
  // thread identity and the held draft; the atomic fill below
  // then re-proves origin/thread/composer/draft in the same
  // in-page tick as the mutation itself.
  assertDeepSeekPageOrigin(page, "pre-submit")
  scan = await observePreClick()
  const preFillMode = assertDeepSeekSurface(scan)
  assertNoDeepSeekGate(scan)
  if (preFillMode.value !== desired.value)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek toggle state drifted before fill; nothing was filled or dispatched",
      { notDispatched: true, innerStage: "deepseek-verify-selection",
        nextStep: "reselect the exact DeepSeek mode in the browser window, then send again; nothing was filled or dispatched" })
  if (scan.busy)
    throw coded("BROWSER_CONVERSATION_BUSY",
      "a DeepSeek generation started before fill; nothing was filled or dispatched",
      { notDispatched: true, innerStage: "deepseek-busy",
        nextStep: "wait for the running DeepSeek generation to finish, then send again; nothing was filled or dispatched" })
  if (scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek answer count drifted before fill; nothing was filled or dispatched",
      { notDispatched: true, innerStage: "deepseek-answer-count",
        nextStep: "reopen the proven thread in the DeepSeek tab, then retry; nothing was filled or dispatched" })
  reproveThreadIdentity(scan, "before fill")
  const preFillDraft = String(scan.composerValue || "")
  if (preFillDraft.trim() && preFillDraft !== prompt
      && !expectedDrafts.includes(preFillDraft))
    throw coded("BROWSER_COMPOSER_NOT_EMPTY",
      "DeepSeek composer holds foreign text; nothing was cleared, filled or dispatched",
      { notDispatched: true, innerStage: "deepseek-composer-draft",
        nextStep: "send or clear the draft manually in the DeepSeek tab, then send again; nothing was edited or discarded" })
  let fillVerdict = null
  try {
    fillVerdict = await preClick(() => {
      // Same-tick origin assert at invocation, then the atomic
      // in-page fill. A real Playwright locator always exposes
      // evaluate and a foreign page cannot strip that host-side
      // method; a locator without it is an older fixture shape
      // and keeps the locator fill behind the re-proof above.
      assertDeepSeekPageOrigin(page, "pre-submit")
      return typeof composer.evaluate === "function"
        ? composer.evaluate(deepSeekFillComposerInPage, {
            origin: DEEPSEEK_ORIGIN, pathname: provenPathname,
            urlKey: provenUrlKey, text: prompt, expectedDrafts })
        : Promise.resolve(composer.fill(prompt)).then(() => null)
    }, "composer-fill", { capMs: 5_000, mutating: true })
  } catch (error) {
    if (isPreClickStop(error) || error?.mutationUnknown
        || error?.innerStage === "origin-mismatch") throw error
    throw layoutError("composer fill failed", "composer-fill")
  }
  if (fillVerdict !== null && fillVerdict?.ok !== true) {
    if (fillVerdict?.reason === "origin") throw originError("pre-submit")
    if (fillVerdict?.reason === "thread")
      throw coded("BROWSER_CONVERSATION_CONFLICT",
        "DeepSeek thread identity changed at the composer fill: "
        + "the visible tab no longer shows the proven thread, so "
        + "the prompt was not filled into a different conversation; "
        + "nothing was dispatched",
        { dispatched: false, notDispatched: true,
          innerStage: "conflict-thread-unproven",
          nextStep: "reopen the proven thread in the DeepSeek tab, "
            + "then retry; nothing was filled or dispatched" })
    if (fillVerdict?.reason === "draft")
      throw coded("BROWSER_COMPOSER_NOT_EMPTY",
        "DeepSeek composer holds foreign text; nothing was cleared, filled or dispatched",
        { notDispatched: true, innerStage: "deepseek-composer-draft",
          nextStep: "send or clear the draft manually in the DeepSeek tab, then send again; nothing was edited or discarded" })
    throw layoutError("composer is not unique", "deepseek-composer")
  }
  if (fillVerdict !== null && fillVerdict.value !== prompt)
    throw layoutError("composer fill did not read back exactly",
      "composer-fill")
  let readback
  try {
    readback = await preClick(() => composer.inputValue(),
      "composer-fill")
  } catch (error) {
    if (isPreClickStop(error)) throw error
    throw layoutError("composer readback failed", "composer-fill")
  }
  if (readback !== prompt)
    throw layoutError("composer fill did not read back exactly",
      "composer-fill")
  emit("composer-filled", { counts: { expected: expectedAnswers } })

  scan = await observePreClick()
  const filledMode = assertDeepSeekSurface(scan)
  // A gate banner appearing after fill keeps its precise code
  // (quota/capacity/login/verification/site-error), never a
  // generic SITE_ERROR/LAYOUT_CHANGED collapse.
  assertNoDeepSeekGate(scan)
  if (filledMode.value !== desired.value)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek toggle state drifted after fill; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-verify-selection" })
  if (scan.busy)
    throw coded("BROWSER_CONVERSATION_BUSY",
      "a DeepSeek generation started after fill; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-busy" })
  if (scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek answer count drifted after fill; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-answer-count" })
  reproveThreadIdentity(scan, "after fill")
  const sendRect = scan.sendProof?.sendRect
    ?? scan.unnamedButtons.at(-1)?.rect
  emit("send-resolved", { counts: { expected: expectedAnswers } })

  // Checkpoint stamp ordering mirrors generic sendChat: beforeSubmit
  // (dispatch-pending) completes before the one click; onSubmit marks
  // submitted at the click instant; onDispatch after it settles.
  if (beforeSubmit)
    await preClick(() => beforeSubmit(), "deepseek-pre-click")
  assertPreClick("deepseek-pre-click")
  // Re-verify after the checkpoint stamp/pacing wait: geometry or
  // toggle state may have drifted while waiting. A drift here is
  // provably not dispatched (exact draft still in the composer),
  // so reconciliation can resume the same turn exactly once.
  scan = await observePreClick()
  const finalMode = assertDeepSeekSurface(scan)
  assertNoDeepSeekGate(scan)
  if (finalMode.value !== desired.value)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek toggle state drifted before dispatch; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-verify-selection" })
  if (scan.busy)
    throw coded("BROWSER_CONVERSATION_BUSY",
      "a DeepSeek generation started before dispatch; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-busy" })
  if (scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek answer count drifted before dispatch; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-answer-count" })
  // Dispatch-boundary identity re-proof on this final scan: the
  // last check before onSubmit/the click, so a switch during the
  // checkpoint wait cannot silently receive the prompt.
  reproveThreadIdentity(scan, "at the dispatch boundary")
  if (String(scan.composerValue || "") !== prompt)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek composer draft drifted before dispatch; nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-composer-draft" })
  const freshSendRect = scan.sendProof?.sendRect
    ?? scan.unnamedButtons.at(-1)?.rect
  // Prove the click can be attempted BEFORE onSubmit claims the
  // dispatch: a missing rect/mouse or an abort here is provably
  // not dispatched, never uncertain. Only the mouse.click call
  // itself, once attempted, has an unknown outcome on rejection.
  const clickTarget = freshSendRect ?? sendRect
  // Last gate before onSubmit: a deadline/abort that landed
  // during the final scan stops here, provably not dispatched —
  // the click never dispatches after the deadline (H46-8).
  assertPreClick("deepseek-dispatch")
  // Hit proof on the final scan immediately before the click
  // (H52-6): a modal/disabled/inert Send is refused
  // not-dispatched instead of letting the overlay steal it.
  const sendHit = scan.sendProof?.hit ?? null
  if (sendHit && sendHit.ok !== true)
    throw coded("BROWSER_LAYOUT_CHANGED",
      `DeepSeek Send control is not clickable `
      + `(${sendHit.reason ?? "obstructed"}) at deepseek-send-click; `
      + "it was not clicked and nothing was dispatched",
      { notDispatched: true, innerStage: "deepseek-send-click",
        nextStep: "resolve the overlay or disabled state in the "
          + "DeepSeek tab yourself, then send again; nothing was dispatched" })
  if (!clickTarget || !page?.mouse?.click)
    throw layoutError("send control is not clickable",
      "deepseek-control-click")
  // Last origin proof at the dispatch boundary (H55-2): a tab
  // navigated foreign during the checkpoint wait never receives
  // the click; provably not dispatched, zero clicks.
  assertDeepSeekPageOrigin(page, "pre-submit")
  onSubmit?.()
  // Re-gate after onSubmit (H49-10): an abort or deadline expiry
  // landing inside the onSubmit callback must stop the click
  // here, provably not dispatched — checking only before
  // onSubmit still fired the mouse click after a cancel. The
  // outer wrapper no longer stamps notDispatched once onSubmit
  // ran, so stamp the exact stage/next step here; a deadline
  // error already carries turn-deadline from assertPreClick.
  try { assertPreClick("deepseek-dispatch") }
  catch (error) {
    try {
      Object.defineProperties(error, {
        notDispatched: { value: true, configurable: true },
        innerStage: { configurable: true, value:
          error?.code === "BROWSER_HOST_TURN_TIMEOUT"
            ? "turn-deadline" : "deepseek-send-click" },
        nextStep: { configurable: true, value:
          "start a new deliberate turn; nothing was dispatched "
          + "and the DeepSeek Send control was not clicked" }
      })
    } catch { /* a frozen abort reason keeps its exact shape */ }
    throw error
  }
  emit("dispatch", { dispatchCount: 1, counts: { expected: expectedAnswers } })
  // Bounded Send click (cycle 56 H55-10): a wedged mouse.click
  // must not hang the turn unbounded. The bound/abort only stops
  // WAITING — the click may still land late — so every failure
  // here is honestly dispatch-unknown (dispatched, do-not-resend
  // at deepseek-send-click), never a false not-dispatched.
  const clickCapMs = Number.isFinite(sendClickCapMs) && sendClickCapMs > 0
    ? Math.min(Math.max(50, Math.floor(sendClickCapMs)), 30_000)
    : 5_000
  // H58-1: invoke synchronously in the re-gate tick — a
  // deferred invocation let an abort report uncertain and
  // then the click still fire afterwards.
  let clickWork
  try {
    clickWork = Promise.resolve(
      page.mouse.click(clickTarget.centerX, clickTarget.centerY))
  } catch (error) { clickWork = Promise.reject(error) }
  clickWork.catch(() => { /* late settlement after the bound */ })
  let clickTimer = null, onClickAbort = null
  const clickBound = new Promise((_, reject) => {
    if (signal) {
      onClickAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onClickAbort, { once: true })
    }
    clickTimer = setTimeout(() => reject(new Error(
      "send click bound exceeded")), clickCapMs)
  })
  try { await Promise.race([clickWork, clickBound]) }
  catch {
    throw coded("BROWSER_TURN_UNCERTAIN",
      "DeepSeek send click outcome is unknown at deepseek-send-click "
      + `(click rejected, aborted, or exceeded its ${clickCapMs}ms `
      + "bound; it may have landed); the turn was not resent",
      { dispatched: true, notDispatched: false,
        innerStage: "deepseek-send-click",
        nextStep: "check the DeepSeek thread for the dispatched "
          + "turn; do not resend it" })
  } finally {
    if (clickTimer) clearTimeout(clickTimer)
    if (onClickAbort)
      signal?.removeEventListener?.("abort", onClickAbort)
  }
  // Everything past the delivered click is dispatched territory:
  // completion/history asserts and surface reads convert through
  // asDispatched so none can claim notDispatched and invite a resend.
  let challengeActive = false
  try {
    onDispatch?.()

    // A visible human challenge earns wall-clock credit on top of
    // the active timeoutMs budget, drawn from ONE shared
    // captchaWaitMs pool across every flap (turn-deadline.mjs
    // semantics): the human window extends observation, and once
    // the pool is exhausted the remaining active budget keeps
    // burning until the precise challenge/timeout stop.
    const startedAt = Date.now()
    let challengeUsedMs = 0, challengeSince = null
    let challengeGraceUntil = 0
    const creditMs = (now) => Math.min(bounds.captchaWaitMs,
      challengeUsedMs + (challengeSince === null
        ? 0 : Math.max(0, now - challengeSince)))
    const observeDeadline = (now) =>
      startedAt + bounds.timeoutMs + creditMs(now)
    let abortAt = null
    let candidate = null, sawBusy = false
    // H61-2: busy is completion proof only for the exact thread
    // it was observed on. Record each busy scan's thread identity
    // (pathname + opaque URL key); a foreign thread's generation
    // can never complete or serve this turn.
    const busyThreads = []
    let dispatchEvidence = false
    const evidenceDeadline = Date.now() + 5_000
    for (;;) {
      const now = Date.now()
      if (signal?.aborted && abortAt === null) abortAt = now
      const abortBound = abortAt === null ? Infinity
        : Math.max(abortAt + bounds.abortObserveMs, challengeGraceUntil)
      // While the challenge is up the abort-observation bound does
      // not fire (the human window is independent of the host
      // abort); the credited observe deadline still caps the wait.
      if (now >= observeDeadline(now)
          || (!challengeActive && now >= abortBound)) {
        if (challengeActive) throw challengeError("post-submit", true)
        emit("stall-timeout", { outcome: "uncertain",
          errorClass: "BROWSER_RESPONSE_TIMEOUT", dispatchCount: 1,
          counts: { ans: Math.max(0, scan?.doneCount ?? 0),
            expected: expectedAnswers } })
        throw coded("BROWSER_RESPONSE_TIMEOUT",
          "DeepSeek completion was not confirmed; no retry was sent",
          { dispatched: true, notDispatched: false,
            innerStage: "deepseek-answer-wait" })
      }
      await delay(150)
      // Floor of 50ms: a scan landing just past the bound still
      // names the precise state (challenge vs timeout) instead of
      // being skipped at zero budget; a wedged scan is abandoned
      // at the floor and the bound verdict follows.
      const scanCap = Math.min(5_000, Math.max(50,
        Math.min(observeDeadline(Date.now()),
          challengeActive ? Infinity : abortBound) - Date.now()))
      scan = await observeDeepSeekBounded(page, scanCap, prompt)
      if (!scan) continue
      const scannedAt = Date.now()
      if (scan.challenge) {
        if (!challengeActive) {
          challengeActive = true
          challengeSince = scannedAt
          onChallenge?.(true)
        }
        if (!captchaPause) throw challengeError("post-submit", true)
        if (scannedAt >= observeDeadline(scannedAt))
          throw challengeError("post-submit", true)
        continue
      }
      if (challengeActive) {
        challengeActive = false
        challengeUsedMs = Math.min(bounds.captchaWaitMs,
          challengeUsedMs + Math.max(0, scannedAt - challengeSince))
        challengeSince = null
        onChallenge?.(false)
        // Generation grace after the human clears it: overrides
        // only the shorter abort-observation bound, never the
        // credited observe deadline.
        challengeGraceUntil = scannedAt
          + Math.max(bounds.abortObserveMs,
            Math.min(30_000, bounds.captchaWaitMs))
      }
      if (scan.loginWall)
        throw loginError("post-submit", true, "sign-in-page")
      // D31-8: a Terms overlay appearing after the click was
      // ignored here, burning the bound into a generic
      // uncertain/timeout with no pinpoint. It is a precise
      // human-choice stop, dispatched/do-not-resend (a retained
      // draft beside animation-only busy signals cannot prove
      // non-delivery), never auto-accepted or resent around.
      if (scan.termsOverlay)
        throw termsError("post-submit", true)
      if (scan.busy) {
        sawBusy = true
        busyThreads.push({
          pathname: typeof scan.pathname === "string"
            ? scan.pathname : null,
          urlKey: typeof scan.urlKey === "string" && scan.urlKey
            ? scan.urlKey : null })
      }
      const composerEmpty = !String(scan.composerValue || "").trim()
      if (!dispatchEvidence
          && (composerEmpty || scan.busy || scan.doneCount > expectedAnswers)) {
        dispatchEvidence = true
        emit("dispatch-evidence", { dispatchCount: 1,
          counts: { ans: Math.max(0, scan.doneCount), expected: expectedAnswers } })
      }
      if (!dispatchEvidence
          && now >= evidenceDeadline + creditMs(now)) {
        emit("dispatch-uncertain", { outcome: "uncertain", dispatchCount: 1,
          counts: { ans: Math.max(0, scan.doneCount), expected: expectedAnswers } })
        throw coded("BROWSER_TURN_UNCERTAIN",
          "DeepSeek dispatch produced no composer-clear, busy or answer "
          + "evidence; the turn was not resent",
          { dispatched: true, notDispatched: false,
            innerStage: "deepseek-dispatch-evidence" })
      }
      if (scan.answerShapeAmbiguous)
        throw coded("BROWSER_AMBIGUOUS_RESPONSE",
          "DeepSeek assistant action-row shape became ambiguous; no retry was sent",
          { dispatched: true, notDispatched: false,
            innerStage: "deepseek-answers" })
      const verdict = evaluateDeepSeekTurn({
        expectedAnswers, doneCount: scan.doneCount,
        lastAnswer: scan.answers.at(-1) ?? "", busy: scan.busy,
        composerEmpty, errorKind: scan.errorKind })
      if (verdict.state === "error") throw siteRefusal(verdict.errorKind, true)
      if (verdict.state === "ambiguous")
        throw coded("BROWSER_AMBIGUOUS_RESPONSE",
          "DeepSeek answer count grew by more than one or shrank; no retry was sent",
          { dispatched: true, notDispatched: false,
            innerStage: "deepseek-answers" })
      if (verdict.state === "done-candidate") {
        // Stability window is measured from the post-scan sample
        // time (H52-9): timing from the pre-scan loop instant let
        // a slow scan consume the window, so a streamed partial
        // first seen at scan end could serve as final ~0ms later.
        if (!candidate || candidate.text !== verdict.answer)
          candidate = { text: verdict.answer, since: scannedAt,
            samples: 1 }
        else candidate.samples++
        // Terminal proof is the new action-row pair itself; require
        // stability across samples so a streaming partial that briefly
        // renders actions can never return as final.
        if (candidate.samples >= 3
            && scannedAt - candidate.since >= 1000) {
          const finalCap = Math.min(5_000,
            observeDeadline(Date.now()) - Date.now())
          let finalScan = await observeDeepSeekBounded(page, finalCap, prompt)
          if (!finalScan) { candidate = null; continue }
          // D35-9/H22-12: a transient final-scan drift (toggle
          // styling flicker, composer remount, send-shape drift,
          // mode/composer drift) must not terminally lose a
          // proven completion: reset the candidate and keep
          // observing; a persistent drift still ends at the
          // observe bound as uncertain, never served and never
          // resent. Human gates (origin/login/challenge/Terms)
          // keep their precise dispatched stops.
          const finalSurfaceOk = (value) => {
            try {
              assertDeepSeekSurface(value,
                { phase: "completion", dispatched: true })
            } catch (error) {
              if (["origin-mismatch", "gate-login",
                  "gate-challenge", "gate-terms"]
                  .includes(error?.innerStage)) throw error
              return false
            }
            return value.deepThinkState
                === (desired.deepThink ? "on" : "off")
              && value.searchState
                === (desired.search ? "on" : "off")
          }
          if (!finalSurfaceOk(finalScan))
            { candidate = null; continue }
          if (finalScan.doneCount !== expectedAnswers + 1
              || finalScan.answers.at(-1)?.trim() !== candidate.text
              || finalScan.busy || finalScan.errorKind)
            { candidate = null; continue }
          // Exact draft retained on the final scan is ambiguous
          // on that scan (H42-3); a later clean confirm scan
          // must not launder it into a served answer.
          const finalScanDraft = String(finalScan.composerValue || "")
            .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          const promptDraftEarly = String(prompt ?? "")
            .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          if (promptDraftEarly.trim()
              && finalScanDraft === promptDraftEarly)
            throw coded("BROWSER_AMBIGUOUS_RESPONSE",
              "DeepSeek completed answer landed while the exact "
              + "prompt draft is still retained in the composer; "
              + "the answer is not proven to belong to this turn, "
              + "is not served as final, and the dispatched turn "
              + "was not resent — check the visible thread and the "
              + "retained draft before any manual resend; do not "
              + "resend it blindly",
              { dispatched: true, notDispatched: false,
                innerStage: "deepseek-composer-draft",
                nextStep: "check the visible DeepSeek thread and "
                  + "the retained draft first; do not resend the "
                  + "dispatched turn" })
          // Re-sample after the final scan (H52-9): the served
          // text must still be identical on a later scan, so
          // stability covers the post-scan interval too and a
          // stream resuming right after the final scan resets
          // the candidate instead of serving the partial.
          await delay(250)
          const confirmCap = Math.min(5_000,
            observeDeadline(Date.now()) - Date.now())
          const confirmScan = confirmCap > 0
            ? await observeDeepSeekBounded(page, confirmCap, prompt)
            : null
          if (!confirmScan) { candidate = null; continue }
          if (!finalSurfaceOk(confirmScan))
            { candidate = null; continue }
          if (confirmScan.doneCount !== expectedAnswers + 1
              || confirmScan.answers.at(-1)?.trim() !== candidate.text
              || confirmScan.busy || confirmScan.errorKind
              || confirmScan.challenge || confirmScan.termsOverlay
              || confirmScan.loginWall)
            { candidate = null; continue }
          finalScan = confirmScan
          // H42-3: every completion proof binds THIS final scan,
          // the same scan whose last answer is returned below.
          // The old code proved the prior-answer history on a
          // second scan after this one and never bound that scan's
          // last answer to the candidate, so a thread switch
          // between the scans (foreign candidate, proven thread
          // back in view for the history proof) served the foreign
          // answer as success. No second scan is taken here.
          // The exact prompt draft retained on this scan beside a
          // completed answer is likewise unproven dispatch (the
          // click was delivered and generation evidence exists, so
          // non-dispatch is not proven either): ambiguous /
          // do-not-resend at deepseek-composer-draft. Any other
          // composer text is a follow-up draft typed during
          // generation; it only resets the candidate.
          const finalDraft = String(finalScan.composerValue || "")
            .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          const promptDraft = String(prompt ?? "")
            .replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          if (promptDraft.trim() && finalDraft === promptDraft)
            throw coded("BROWSER_AMBIGUOUS_RESPONSE",
              "DeepSeek completed answer landed while the exact "
              + "prompt draft is still retained in the composer; "
              + "the answer is not proven to belong to this turn, "
              + "is not served as final, and the dispatched turn "
              + "was not resent — check the visible thread and the "
              + "retained draft before any manual resend; do not "
              + "resend it blindly",
              { dispatched: true, notDispatched: false,
                innerStage: "deepseek-composer-draft",
                nextStep: "check the visible DeepSeek thread and "
                  + "the retained draft first; do not resend the "
                  + "dispatched turn" })
          if (finalDraft.trim()) { candidate = null; continue }
          // Completion identity proof against the pinned hashes
          // (caller-supplied or derived at proof time) and, for a
          // continuation, the pinned thread pathname/URL key, all
          // on this same final scan: a switch that landed the
          // prompt in another thread fails closed dispatched /
          // do-not-resend here instead of returning that thread's
          // answer as this conversation's turn. A fresh turn pins
          // no pathname/URL key here (dispatch itself navigates
          // from the fresh surface to the new thread; its URL
          // key was pinned pre-click only, H65-4). A continuation
          // final scan dropping the pinned pathname/URL key is
          // drift, not a pass.
          const threadDrifted = expectedAnswers > 0
            && ((provenPathname !== null
                  && finalScan.pathname !== provenPathname)
                || (provenUrlKey !== null
                  && finalScan.urlKey !== provenUrlKey))
          if (threadDrifted
              || (provenHashes.length
                && !deepSeekHistoryMatches(finalScan, provenHashes,
                  { answerCount: expectedAnswers, additional: 1 })))
            throw coded("BROWSER_AMBIGUOUS_RESPONSE",
              "DeepSeek answer history does not match the proven "
              + "prior turns on the completion scan; the dispatched "
              + "turn may have landed in a different thread and was "
              + "not resent — check the visible thread before any "
              + "manual resend; do not resend it blindly",
              { dispatched: true, notDispatched: false,
                innerStage: "deepseek-answers",
                nextStep: "check the visible DeepSeek thread for "
                  + "the dispatched turn; do not resend it" })
          // Completion identity (H52-5, H61-2, cycle 66 H65-3):
          // at expectedAnswers=0 the history/pathname proof
          // above is vacuous, and at expectedAnswers>0 it proves
          // only that the prior turns still match — a foreign
          // generation in the SAME proven thread (started by
          // hand in the tab, or our click never landing) grows
          // the count by one beside matching history and served
          // as this turn. Every turn therefore requires
          // dispatch-bound evidence: our prompt echo newly
          // visible after dispatch (beyond baseline — a repeated
          // prompt already in the thread must echo once more —
          // and beyond any quote inside the candidate), or a
          // busy generation observed after the click ON THIS
          // EXACT THREAD (busy pathname + URL key identical to
          // this final scan's) and now cleared. Busy observed on
          // any other thread, or with no proven thread identity,
          // proves nothing for this turn. Neither means the
          // answer is unproven: conflict, dispatched,
          // do-not-resend (never a false not-dispatched after
          // the click). Scans without the echo field (older
          // fixtures) leave the leg unavailable; the real scan
          // always emits it.
          const threadBoundBusy = busyThreads.some((busy) =>
            busy.pathname !== null && busy.urlKey !== null
            && busy.pathname === finalScan.pathname
            && busy.urlKey === finalScan.urlKey)
          if (!threadBoundBusy
              && baselineEcho !== undefined
              && Object.hasOwn(finalScan, "promptEcho")) {
            const needle = String(prompt ?? "")
              .replace(/\s+/g, " ").trim()
            const candidateText = String(
              finalScan.answers.at(-1) ?? "")
              .replace(/\s+/g, " ").trim()
            let inCandidate = 0
            if (needle.length >= 12)
              for (let at = candidateText.indexOf(needle); at !== -1;
                at = candidateText.indexOf(needle,
                  at + needle.length)) inCandidate++
            const echo = finalScan.promptEcho
            const echoProven = Boolean(echo && baselineEcho
              && !echo.truncated && !baselineEcho.truncated
              && (needle.length >= 12
                ? echo.body > baselineEcho.body + inCandidate
                : echo.exact > baselineEcho.exact))
            if (!echoProven)
              throw coded("BROWSER_CONVERSATION_CONFLICT",
                "DeepSeek answer has no dispatch-bound "
                + "evidence: no prompt echo newly visible after "
                + "dispatch and no busy generation was observed on "
                + "this exact thread (busy on a foreign thread "
                + "proves nothing for this turn), so the completed "
                + "answer is not proven to belong to this turn and "
                + "was not served; the dispatched turn was not "
                + "resent — do not resend it",
                { dispatched: true, notDispatched: false,
                  innerStage: "conflict-thread-unproven",
                  nextStep: "check the visible DeepSeek thread for "
                    + "the dispatched turn; do not resend it" })
          }
          const finalAnswer = finalScan.answers.at(-1).trim()
          emit("completion", { outcome: "complete", dispatchCount: 1,
            counts: { ans: finalScan.doneCount, expected: expectedAnswers,
              ansTextLen: Math.min(100_000, finalAnswer.length) } })
          return finalAnswer
        }
      } else candidate = null
      void sawBusy
    }
  } catch (error) { throw asDispatched(error) } finally {
    // Balance onChallenge on every exit: if clearance raced the
    // bound/error, one bounded re-probe proves it and the pause
    // notification closes instead of leaking true forever. A
    // still-visible (or unreadable) challenge keeps the gate:
    // releasing it would let later probes dispatch into the check.
    if (challengeActive) {
      const finalScan = await observeDeepSeekBounded(page, 1_000, prompt)
      if (finalScan && finalScan.challenge === false) {
        challengeActive = false
        try { onChallenge?.(false) } catch { /* exit verdict stands */ }
      }
    }
  }
}
