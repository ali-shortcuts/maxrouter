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
  const colors = ["color", "backgroundColor", "borderColor",
    "borderTopColor", "outlineColor", "boxShadow", "fill", "stroke"]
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
      value: mode.value, selectable: true, backendModelKnown: false,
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
const layoutError = (detail) => coded("BROWSER_LAYOUT_CHANGED",
  `deepseek ${detail}; nothing was dispatched`, { notDispatched: true })
const loginError = (phase, dispatched = false) => coded("BROWSER_LOGIN_REQUIRED",
  "sign in manually in the open plugin browser window (email/phone flow, "
  + "or Log in with Google / Login with Apple only if visibly offered), "
  + "solve any website check and enter any verification code yourself, "
  + (dispatched
    ? "then reconcile the dispatched turn; it was not resent "
    : "then send the same turn again ")
  + `(phase: ${phase})`,
  { resumable: true, loginPhase: phase, dispatched,
    notDispatched: !dispatched })
const termsError = (phase, dispatched = false) => coded(
  "BROWSER_TERMS_REQUIRED",
  "DeepSeek Chat is showing a Terms dialog. Accept or decline it "
  + "yourself in the open plugin browser window; it is never "
  + `accepted automatically (phase: ${phase})`,
  { termsGate: true, resumable: true, dispatched,
    notDispatched: !dispatched })
const challengeError = (phase, dispatched = false) => coded(
  "BROWSER_CAPTCHA_REQUIRED",
  "the website is showing a CAPTCHA/bot check. Solve it yourself in the "
  + "open plugin browser window, then send again. It is never solved "
  + `or bypassed automatically (phase: ${phase})`,
  { challengeWaiting: true, challengePhase: phase,
    challengeKind: "visible-interactive", resumable: true, dispatched,
    notDispatched: !dispatched })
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
  if (error && typeof error === "object") {
    try {
      Object.defineProperties(error, {
        dispatched: { value: true, configurable: true },
        notDispatched: { value: false, configurable: true }
      })
      if (typeof error.message === "string")
        error.message = scrub(error.message)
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
const observeDeepSeekBounded = (page, capMs) =>
  boundedDeepSeekRead(
    () => observeDeepSeekSurface(page).catch(() => null), capMs, null)

// Self-contained in-page structural scan. Returns counts, geometry
// and styling facts only, plus assistant answer texts (needed for
// the turn result; never logged by callers). No account label,
// history title, cookie, token or conversation id is read.
function deepSeekScanInPage() {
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
  const textOf = (node) =>
    String(node?.textContent || "").replace(/\s+/g, " ").trim()
  const labelOf = (node) => String(
    node?.getAttribute?.("aria-label") || node?.getAttribute?.("title") || "")
    .replace(/\s+/g, " ").trim()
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
      .filter((node) => visible(node) && textOf(node) === label
        && clickable(node) && nearComposer(rectOf(node))
        && rectOf(node).centerX < composerRect.centerX
        && ![...node.querySelectorAll("*")].some(
          (child) => textOf(child) === label && clickable(child)))
    if (candidates.length !== 1)
      return { count: candidates.length, style: null, rect: null }
    const node = candidates[0]
    const style = getComputedStyle(node)
    const childStyles = [...node.querySelectorAll("*")].slice(0, 8)
      .map((child) => getComputedStyle(child))
    return { count: 1, rect: rectOf(node), style: {
      color: style.color, backgroundColor: style.backgroundColor,
      borderColor: style.borderColor, borderTopColor: style.borderTopColor,
      outlineColor: style.outlineColor, boxShadow: style.boxShadow,
      fill: childStyles.map((child) => child.fill).join(" "),
      stroke: childStyles.map((child) => child.stroke).join(" ")
    } }
  }

  const unnamedButtons = composerRect
    ? [...document.querySelectorAll("button")]
      .filter((node) => visible(node) && !textOf(node) && !labelOf(node)
        && nearComposer(rectOf(node))
        && rectOf(node).centerX > composerRect.centerX
        && rectOf(node).width >= 20 && rectOf(node).width <= 72
        && rectOf(node).height >= 20 && rectOf(node).height <= 72)
      .map((node) => ({ rect: rectOf(node),
        animated: [node, ...node.querySelectorAll("*")].some((child) =>
          getComputedStyle(child).animationName !== "none") }))
      .sort((a, b) => a.rect.centerX - b.rect.centerX)
    : []

  const newChatCandidates = [...document.querySelectorAll(
    "button, a, [role='button'], div, span")]
    .filter((node) => visible(node) && clickable(node)
      && (textOf(node) === "New chat"
        || /^New chat(?:\s|$)/.test(labelOf(node)))
      && ![...node.querySelectorAll("*")].some((child) =>
        textOf(child) === "New chat" && clickable(child)))
  const sidebarNewChat = newChatCandidates.filter(
    (node) => rectOf(node).left < 340)

  const readAloud = [...document.querySelectorAll("button, [role='button']")]
    .filter((node) => visible(node) && textOf(node) === "Read aloud")
  const usageCost = [...document.querySelectorAll("button, [role='button']")]
    .filter((node) => visible(node) && /^Usage cost(?:\s|$)/.test(textOf(node)))
  const answers = []
  let answerShapeAmbiguous = readAloud.length !== usageCost.length
  for (const marker of readAloud) {
    let node = marker.parentElement, answer = null
    for (let depth = 0; node && depth < 14; depth++, node = node.parentElement) {
      const markers = [...node.querySelectorAll("button, [role='button']")]
        .filter((child) => visible(child) && textOf(child) === "Read aloud")
      const usages = [...node.querySelectorAll("button, [role='button']")]
        .filter((child) => visible(child)
          && /^Usage cost(?:\s|$)/.test(textOf(child)))
      if (markers.length !== 1 || usages.length !== 1) continue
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
      const signature = (el) => el.tagName + "|"
        + [...el.querySelectorAll("*")].map((c) => c.tagName).join(",")
        + "|" + String(el.textContent || "").replace(/\s+/g, " ").trim()
      let bodyNode = clone
      for (let depth = 0; depth < 6; depth++) {
        const kids = [...bodyNode.children]
          .filter((kid) => textOf(kid))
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
      const blockTags = new Set(["P", "DIV", "LI", "PRE", "BLOCKQUOTE",
        "H1", "H2", "H3", "H4", "H5", "H6", "TR", "SECTION", "ARTICLE",
        "UL", "OL", "TABLE"])
      let raw = ""
      const walk = (current) => {
        if (current.nodeType === 3) { raw += current.textContent; return }
        if (current.tagName === "BR") { raw += "\n"; return }
        const block = blockTags.has(current.tagName)
        if (block) raw += "\n"
        for (const child of current.childNodes) walk(child)
        if (block) raw += "\n"
      }
      walk(clone)
      const text = raw.split("\n").map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !/^(Read aloud|Usage cost.*|Copy|Edit)$/.test(line))
        .join("\n").trim()
      if (text) { answer = text; break }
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
    .filter(visible).map(textOf).filter((text) => text && text.length <= 600)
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
        const text = textOf(node)
        return text.length >= 8 && text.length <= 300
          && nearComposer(rect, 40, 180, 40)
          && ![...node.querySelectorAll("*")].some(
            (child) => textOf(child) === text)
      }).map(textOf)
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
    .some((dialog) => /\bterms\b/i.test(textOf(dialog))
      && [...dialog.querySelectorAll("button, a, [role='button']")]
        .filter(visible)
        .some((node) => /^(agree|i agree|accept|accept all|i accept|accept (&|and) continue|agree (&|and) continue|continue)$/i
          .test(labelOf(node) || textOf(node))))
  const labels = [...document.querySelectorAll("button, a, [role='button']")]
    .filter(visible).map((node) => labelOf(node) || textOf(node))
  return {
    pathname: location.pathname,
    composerCount: composers.length,
    composerRect,
    composerValue: composer ? String(composer.value ?? "") : null,
    composerEditable: composer
      ? !composer.disabled && !composer.readOnly : false,
    deepThink: toggleScan("DeepThink"),
    search: toggleScan("Search"),
    unnamedButtons,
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
        && textOf(node) === "Hello, let's start chatting")
  }
}

export async function observeDeepSeekSurface(page) {
  if (!page?.evaluate) throw layoutError("page is not readable")
  let scan
  try { scan = await page.evaluate(deepSeekScanInPage) }
  catch { throw layoutError("surface read failed") }
  if (!scan || typeof scan !== "object") throw layoutError("surface read failed")
  const toggleState = (toggle) => toggle?.count === 1
    ? classifyDeepSeekToggleStyle(toggle.style) : "ambiguous"
  return Object.freeze({ ...scan,
    deepThinkState: toggleState(scan.deepThink),
    searchState: toggleState(scan.search),
    doneCount: scan.answerShapeAmbiguous ? -1 : scan.answers.length })
}

export function assertDeepSeekSurface(scan, { phase = "pre-submit" } = {}) {
  if (scan.loginWall) throw loginError(phase)
  if (scan.challenge) throw challengeError(phase)
  if (scan.termsOverlay) throw termsError(phase)
  if (scan.composerCount !== 1 || !scan.composerEditable)
    throw layoutError("composer is missing, duplicated or not editable")
  if (scan.deepThink.count !== 1 || scan.search.count !== 1)
    throw layoutError("DeepThink/Search toggles are missing or duplicated")
  if (scan.deepThinkState === "ambiguous" || scan.searchState === "ambiguous")
    throw layoutError("toggle styling state is ambiguous")
  if (scan.unnamedButtons.length !== 2)
    throw layoutError("unnamed composer buttons are not exactly attachment+send")
  if (scan.answerShapeAmbiguous)
    throw coded("BROWSER_AMBIGUOUS_RESPONSE",
      "deepseek assistant action-row shape is ambiguous; refusing to guess",
      { notDispatched: true })
  return deepSeekModeForState({
    search: scan.searchState === "on",
    deepThink: scan.deepThinkState === "on" })
}

// Quota/capacity/verification/login/site-error banner gate: the
// precise coded stop for the observed banner, never a generic
// layout/site error and never a dispatch or toggle click into it.
// Discovery, ready and select all respect it exactly like send.
function assertNoDeepSeekGate(scan, dispatched = false) {
  if (scan.errorKind) throw siteRefusal(scan.errorKind, dispatched)
}

export async function discoverDeepSeekModels(page, { signal } = {}) {
  signal?.throwIfAborted()
  const scan = await observeDeepSeekSurface(page)
  // Listing requires the signed-in surface proven on this page:
  // login wall / challenge / drift list zero models, never a fake
  // catalogue from the cloud session or a cached guess. A quota/
  // capacity/verification/site-error banner lists zero too: the
  // modes are not selectable while the site is refusing turns.
  assertDeepSeekSurface(scan, { phase: "discovery" })
  assertNoDeepSeekGate(scan)
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running; discovery dispatched nothing",
    { notDispatched: true })
  return deepSeekCatalogueRows()
}

async function clickRect(page, rect, signal) {
  signal?.throwIfAborted()
  if (!rect || !page?.mouse?.click) throw layoutError("control is not clickable")
  await page.mouse.click(rect.centerX, rect.centerY)
}

export async function selectDeepSeekMode(page, model,
  { signal, preserveCurrent = false } = {}) {
  const desired = deepSeekModeForValue(model?.value ?? model?.identity?.value)
  if (!desired) throw coded("BROWSER_MODEL_UNAVAILABLE",
    "DeepSeek mode identity is not a reviewed toggle combination",
    { notDispatched: true })
  let scan = await observeDeepSeekSurface(page)
  const current = assertDeepSeekSurface(scan, { phase: "model-select" })
  assertNoDeepSeekGate(scan)
  if (current.value === desired.value) return desired
  if (preserveCurrent) throw coded("BROWSER_MODEL_IDENTITY_DRIFT",
    "DeepSeek toggle state changed after selection; nothing was dispatched",
    { notDispatched: true })
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "DeepSeek toggles switch only between messages; nothing was dispatched",
    { notDispatched: true })
  if (String(scan.composerValue || "").trim())
    throw layoutError("toggle switch requires an empty composer between messages")
  // Explicit mode selection only: click exactly the mismatched
  // toggles, one at a time, verifying the styling state after each.
  for (const [key, want] of [["deepThink", desired.deepThink],
    ["search", desired.search]]) {
    scan = await observeDeepSeekSurface(page)
    assertDeepSeekSurface(scan, { phase: "model-select" })
    assertNoDeepSeekGate(scan)
    const state = key === "deepThink" ? scan.deepThinkState : scan.searchState
    if ((state === "on") === want) continue
    await clickRect(page, scan[key].rect, signal)
    await delay(350, signal)
    scan = await observeDeepSeekSurface(page)
    assertDeepSeekSurface(scan, { phase: "model-select" })
    assertNoDeepSeekGate(scan)
    const after = key === "deepThink" ? scan.deepThinkState : scan.searchState
    if ((after === "on") !== want)
      throw layoutError(`${key} toggle did not reach the selected state`)
  }
  scan = await observeDeepSeekSurface(page)
  const landed = assertDeepSeekSurface(scan, { phase: "model-select" })
  assertNoDeepSeekGate(scan)
  if (landed.value !== desired.value)
    throw layoutError("toggle state does not match the selected mode")
  return desired
}

export async function assertDeepSeekReady(page, { signal } = {}) {
  signal?.throwIfAborted()
  const scan = await observeDeepSeekSurface(page)
  assertDeepSeekSurface(scan)
  assertNoDeepSeekGate(scan)
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running", { notDispatched: true })
  return scan
}

export async function freshDeepSeekChat(page, site, { signal } = {}) {
  signal?.throwIfAborted()
  assertNavigationAllowed(page)
  let scan = await observeDeepSeekSurface(page)
  assertDeepSeekSurface(scan, { phase: "fresh-chat" })
  const emptyIdle = (value) => value.doneCount === 0 && !value.busy
    && !String(value.composerValue || "").trim()
  if (emptyIdle(scan)) return scan
  if (scan.busy) {
    const deadline = Date.now() + 15_000
    while (scan.busy && Date.now() < deadline) {
      await delay(250, signal)
      scan = await observeDeepSeekSurface(page)
      assertDeepSeekSurface(scan, { phase: "fresh-chat" })
    }
    if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
      "DeepSeek generation did not finish; New chat was not clicked",
      { notDispatched: true })
    if (emptyIdle(scan)) return scan
  }
  if (scan.newChatRect) {
    await clickRect(page, scan.newChatRect, signal)
    const deadline = Date.now() + 10_000
    let stableSince = null
    while (Date.now() < deadline) {
      await delay(200, signal)
      scan = await observeDeepSeekSurface(page)
      if (scan.loginWall) throw loginError("fresh-chat")
      if (scan.challenge) throw challengeError("fresh-chat")
      if (scan.composerCount === 1 && emptyIdle(scan)) {
        stableSince ??= Date.now()
        if (Date.now() - stableSince >= 400) {
          assertDeepSeekSurface(scan, { phase: "fresh-chat" })
          return scan
        }
      } else stableSince = null
    }
    // One bounded same-tab home fallback; never a second New chat
    // click and never navigation around a challenge/login stop.
    if (scan.challenge) throw challengeError("fresh-chat")
    if (scan.loginWall) throw loginError("fresh-chat")
  }
  await navigateSite(page, site)
  const deadline = Date.now() + 10_000
  let stableSince = null
  for (;;) {
    await delay(200, signal)
    scan = await observeDeepSeekSurface(page)
    if (scan.loginWall) throw loginError("fresh-chat")
    if (scan.challenge) throw challengeError("fresh-chat")
    if (scan.composerCount === 1 && emptyIdle(scan)) {
      stableSince ??= Date.now()
      if (Date.now() - stableSince >= 400) {
        assertDeepSeekSurface(scan, { phase: "fresh-chat" })
        return scan
      }
    } else {
      stableSince = null
      if (Date.now() >= deadline)
        throw coded("BROWSER_CHAT_NOT_EMPTY",
          "DeepSeek fresh chat did not prove empty and idle; nothing was dispatched",
          { notDispatched: true })
    }
  }
}

export async function inspectDeepSeekTurnState(page) {
  try {
    const scan = await observeDeepSeekSurface(page)
    return {
      answers: Math.max(0, scan.doneCount),
      busy: scan.busy, challenge: scan.challenge,
      errors: scan.errorKind ? 1 : 0,
      composerValue: scan.composerCount === 1 ? scan.composerValue : null,
      lastAnswer: scan.answers.at(-1) ?? "",
      done: scan.doneCount > 0,
      guestQuotaGate: false,
      quotaGate: scan.errorKind === "quota" ? "limit" : null,
      quotaGateUnknown: false
    }
  } catch { return null }
}

const hashAnswer = (text) =>
  createHash("sha256").update(String(text).trim()).digest("hex")
export async function assertDeepSeekAnswerHistory(page, hashes,
  { answerCount = hashes?.length ?? 0, additional = 0 } = {}) {
  const scan = await observeDeepSeekSurface(page)
  assertDeepSeekSurface(scan, { phase: "history" })
  if (scan.doneCount !== answerCount + additional
      || (hashes || []).some((hash, index) =>
        hashAnswer(scan.answers[index] ?? "") !== hash))
    throw coded("BROWSER_AMBIGUOUS_RESPONSE",
      "DeepSeek answer history does not match the proven prior turns; "
      + "nothing was dispatched", { notDispatched: true })
  return scan
}

function siteRefusal(errorKind, dispatched) {
  if (errorKind === "quota" || errorKind === "capacity")
    return coded("BROWSER_RATE_LIMITED",
      `DeepSeek Chat stopped the turn (${errorKind}); it is never retried, `
      + "rotated or evaded — wait for normal access or sign in manually",
      // Banner-derived: quotaGate names the gate in monitor
      // taxonomy; no HTTP status was observed, none is claimed.
      { dispatched, notDispatched: !dispatched, resumable: true,
        quotaGate: "limit" })
  if (errorKind === "login" || errorKind === "verification")
    return loginError(dispatched ? "post-submit" : "pre-submit", dispatched)
  return coded("BROWSER_SITE_ERROR",
    "DeepSeek Chat reported an error; inspect the website; no retry was sent",
    { dispatched, notDispatched: !dispatched })
}

export async function sendDeepSeekChat(page, site, options = {}) {
  const { prompt, signal, timeoutMs = 120_000, abortObserveMs = 15_000,
    expectedAnswers = 0, expectedAnswerHashes, expectedModel,
    onSubmit, onDispatch, beforeSubmit, expectedDrafts = [],
    captchaPause = false, captchaWaitMs = 300_000, onChallenge,
    onEvent } = options
  const emit = (step, fields = {}) => {
    try { onEvent?.(step, fields) } catch { /* monitor is best-effort */ }
  }
  const bounds = deepSeekObservationBounds(
    { timeoutMs, captchaWaitMs, abortObserveMs })
  signal?.throwIfAborted()
  assertNavigationAllowed(page)
  emit("turn-prepare",
    { timeoutMs: bounds.timeoutMs, counts: { expected: expectedAnswers } })
  let scan = await observeDeepSeekSurface(page)
  const currentMode = assertDeepSeekSurface(scan)
  const desired = expectedModel
    ? deepSeekModeForValue(expectedModel.value ?? expectedModel.identity?.value)
    : currentMode
  if (!desired || desired.value !== currentMode.value)
    throw coded("BROWSER_MODEL_IDENTITY_DRIFT",
      "DeepSeek toggle state does not match the selected mode; "
      + "nothing was dispatched", { notDispatched: true })
  if (scan.busy) throw coded("BROWSER_CONVERSATION_BUSY",
    "a DeepSeek generation is already running", { notDispatched: true })
  if (scan.errorKind) throw siteRefusal(scan.errorKind, false)
  if (scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_CHAT_NOT_EMPTY",
      "DeepSeek answer count does not match the expected conversation; "
      + "nothing was dispatched", { notDispatched: true })
  if (expectedAnswerHashes?.length)
    await assertDeepSeekAnswerHistory(page, expectedAnswerHashes,
      { answerCount: expectedAnswers })
  const draft = String(scan.composerValue || "")
  if (draft.trim() && draft !== prompt
      && !expectedDrafts.includes(draft))
    throw coded("BROWSER_COMPOSER_NOT_EMPTY",
      "DeepSeek composer holds foreign text; nothing was cleared or dispatched",
      { notDispatched: true })

  const composer = page.locator(
    'textarea[placeholder="Message DeepSeek"]').filter({ visible: true })
  if (await composer.count() !== 1) throw layoutError("composer is not unique")
  await composer.fill(prompt)
  const readback = await composer.inputValue()
  if (readback !== prompt)
    throw layoutError("composer fill did not read back exactly")
  emit("composer-filled", { counts: { expected: expectedAnswers } })

  scan = await observeDeepSeekSurface(page)
  const filledMode = assertDeepSeekSurface(scan)
  // A gate banner appearing after fill keeps its precise code
  // (quota/capacity/login/verification/site-error), never a
  // generic SITE_ERROR/LAYOUT_CHANGED collapse.
  assertNoDeepSeekGate(scan)
  if (filledMode.value !== desired.value || scan.busy
      || scan.doneCount !== expectedAnswers)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek surface drifted after fill; nothing was dispatched",
      { notDispatched: true })
  const sendRect = scan.unnamedButtons.at(-1)?.rect
  emit("send-resolved", { counts: { expected: expectedAnswers } })

  // Checkpoint stamp ordering mirrors generic sendChat: beforeSubmit
  // (dispatch-pending) completes before the one click; onSubmit marks
  // submitted at the click instant; onDispatch after it settles.
  await beforeSubmit?.()
  signal?.throwIfAborted()
  // Re-verify after the checkpoint stamp/pacing wait: geometry or
  // toggle state may have drifted while waiting. A drift here is
  // provably not dispatched (exact draft still in the composer),
  // so reconciliation can resume the same turn exactly once.
  scan = await observeDeepSeekSurface(page)
  const finalMode = assertDeepSeekSurface(scan)
  assertNoDeepSeekGate(scan)
  if (finalMode.value !== desired.value || scan.busy
      || scan.doneCount !== expectedAnswers
      || String(scan.composerValue || "") !== prompt)
    throw coded("BROWSER_LAYOUT_CHANGED",
      "DeepSeek surface drifted before dispatch; nothing was dispatched",
      { notDispatched: true })
  const freshSendRect = scan.unnamedButtons.at(-1)?.rect
  onSubmit?.()
  emit("dispatch", { dispatchCount: 1, counts: { expected: expectedAnswers } })
  try { await clickRect(page, freshSendRect ?? sendRect, signal) }
  catch {
    throw coded("BROWSER_TURN_UNCERTAIN",
      "DeepSeek send click outcome is unknown; the turn was not resent",
      { dispatched: true, notDispatched: false })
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
          { dispatched: true, notDispatched: false })
      }
      await delay(150)
      // Floor of 50ms: a scan landing just past the bound still
      // names the precise state (challenge vs timeout) instead of
      // being skipped at zero budget; a wedged scan is abandoned
      // at the floor and the bound verdict follows.
      const scanCap = Math.min(5_000, Math.max(50,
        Math.min(observeDeadline(Date.now()),
          challengeActive ? Infinity : abortBound) - Date.now()))
      scan = await observeDeepSeekBounded(page, scanCap)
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
      if (scan.loginWall) throw loginError("post-submit", true)
      if (scan.busy) sawBusy = true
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
          + "evidence; the turn was not resent", { dispatched: true, notDispatched: false })
      }
      if (scan.answerShapeAmbiguous)
        throw coded("BROWSER_AMBIGUOUS_RESPONSE",
          "DeepSeek assistant action-row shape became ambiguous; no retry was sent",
          { dispatched: true, notDispatched: false })
      const verdict = evaluateDeepSeekTurn({
        expectedAnswers, doneCount: scan.doneCount,
        lastAnswer: scan.answers.at(-1) ?? "", busy: scan.busy,
        composerEmpty, errorKind: scan.errorKind })
      if (verdict.state === "error") throw siteRefusal(verdict.errorKind, true)
      if (verdict.state === "ambiguous")
        throw coded("BROWSER_AMBIGUOUS_RESPONSE",
          "DeepSeek answer count grew by more than one or shrank; no retry was sent",
          { dispatched: true, notDispatched: false })
      if (verdict.state === "done-candidate") {
        if (!candidate || candidate.text !== verdict.answer)
          candidate = { text: verdict.answer, since: now, samples: 1 }
        else candidate.samples++
        // Terminal proof is the new action-row pair itself; require
        // stability across samples so a streaming partial that briefly
        // renders actions can never return as final.
        if (candidate.samples >= 3 && now - candidate.since >= 1000) {
          const finalCap = Math.min(5_000,
            observeDeadline(Date.now()) - Date.now())
          const finalScan = await observeDeepSeekBounded(page, finalCap)
          if (!finalScan) { candidate = null; continue }
          assertDeepSeekSurface(finalScan, { phase: "completion" })
          if (finalScan.doneCount !== expectedAnswers + 1
              || finalScan.answers.at(-1)?.trim() !== candidate.text
              || finalScan.busy || finalScan.errorKind)
            { candidate = null; continue }
          if (expectedAnswerHashes?.length) {
            const historyCap = Math.min(5_000,
              observeDeadline(Date.now()) - Date.now())
            const history = await boundedDeepSeekRead(
              () => assertDeepSeekAnswerHistory(
                page, expectedAnswerHashes,
                { answerCount: expectedAnswers, additional: 1 })
                .then(() => true),
              historyCap, false)
            if (!history) { candidate = null; continue }
          }
          emit("completion", { outcome: "complete", dispatchCount: 1,
            counts: { ans: finalScan.doneCount, expected: expectedAnswers,
              ansTextLen: Math.min(100_000, candidate.text.length) } })
          return candidate.text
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
      const finalScan = await observeDeepSeekBounded(page, 1_000)
      if (finalScan && finalScan.challenge === false) {
        challengeActive = false
        try { onChallenge?.(false) } catch { /* exit verdict stands */ }
      }
    }
  }
}
