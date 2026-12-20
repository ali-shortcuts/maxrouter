#!/usr/bin/env node
// Local, read-only Arena menu inspection. It never clicks, selects, submits,
// exports credentials/cookies, or reads chat-message content. Sign-in is
// manual, inside the isolated browser only; the owner opens every menu.
import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { optionsForSite } from "../src/browser/config.mjs"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { newProfileId, removeProfile } from "../src/browser/profiles.mjs"

export const ARENA_VIEWS = Object.freeze({
  home: "/",
  direct: "/direct",
  text: "/text/direct",
  side: "/side-by-side",
  agent: "/agent",
  code: "/code",
  image: "/image/direct",
  video: "/video",
  search: "/search/direct"
})
// Surfaces the guided capture flow codes for completeness: Text, Code and
// Side-by-Side. Other views may still be captured, but they never substitute
// for a required surface.
export const ARENA_REQUIRED_VIEWS = Object.freeze(["text", "code", "side"])
const ARENA_VIEW_NAMES = Object.freeze({ text: "Text", code: "Code", side: "Side-by-Side" })
export const ARENA_MENU_SELECTOR = '[role="dialog"], [role="listbox"], [role="menu"]'
export const ARENA_OPTION_SELECTOR = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, option'

// Terminal stop codes. Any of these ends the inspection (the temporary
// profile is still removed); there is no retry, alternate route or bypass.
export const ARENA_STOP_CODES = Object.freeze({
  http401: "ARENA_STOP_HTTP_401",
  http403: "ARENA_STOP_HTTP_403",
  http429: "ARENA_STOP_HTTP_429",
  http4xx: "ARENA_STOP_HTTP_4XX",
  http5xx: "ARENA_STOP_HTTP_5XX",
  challengeReported: "ARENA_STOP_CHALLENGE_REPORTED",
  navigationFailed: "ARENA_STOP_NAVIGATION_FAILED",
  captureFailed: "ARENA_STOP_CAPTURE_FAILED",
  ownerRequested: "ARENA_STOP_OWNER_REQUESTED"
})

export function arenaStopCodeForHttpStatus(status) {
  if (!Number.isInteger(status) || status < 400) return null
  if (status === 401) return ARENA_STOP_CODES.http401
  if (status === 403) return ARENA_STOP_CODES.http403
  if (status === 429) return ARENA_STOP_CODES.http429
  return status < 500 ? ARENA_STOP_CODES.http4xx : ARENA_STOP_CODES.http5xx
}

function normalizeArenaLabel(value) {
  if (typeof value !== "string") return null
  let normalized = ""
  let previousSpace = true
  for (const character of value) {
    const code = character.codePointAt(0)
    const whitespace = code <= 32 || code === 160
    if (whitespace) {
      if (!previousSpace) normalized += " "
      previousSpace = true
    } else {
      normalized += character
      previousSpace = false
    }
  }
  return normalized.trim()
}

function safeArenaToken(token, previousToken) {
  if (!token) return false
  if (previousToken && previousToken.toLowerCase() === "bearer") return true
  if (token.includes("://") || token.includes("@") || token.includes("=")) return true
  if (/^www\./i.test(token)) return true
  const core = token.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9._-]+$/, "")
  if (/^(?:sk|ghp|gho|ghu|ghs|ghr|xox[baprs]|akia)[-_]/i.test(core)) return true
  // JWT-shaped values: three long base64url segments.
  if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(core)) return true
  const hex = core.replaceAll("-", "")
  if (hex.length >= 24 && [...hex].every((character) => "0123456789abcdefABCDEF".includes(character))) return true
  // One long opaque segment mixing letters and digits (session/token shaped).
  // Hyphenated model labels such as kimi-k3.1-pro-max keep short segments and
  // are preserved.
  if (core.length >= 20 && /^[A-Za-z0-9_]+$/.test(core)
    && /[A-Za-z]/.test(core) && /[0-9]/.test(core)) return true
  return false
}

/**
 * Redact identity-shaped parts of a visible menu label: email addresses,
 * URLs, phone-like digit runs, key=value pairs, bearer/JWT/opaque tokens.
 * Ordinary model labels are preserved. This cannot recognise a plain person
 * name, so menu-container labels get the stricter vocabulary check below and
 * the owner is told to review the JSON before sharing it.
 */
export function safeArenaLabel(value) {
  const normalized = normalizeArenaLabel(value)
  if (!normalized || normalized.length > 500) return null
  // Phone-like runs: at least seven digits, allowing +, spaces and ().-
  // separators. Short model version digits (gpt-6, sonnet-5-5) never match.
  const withoutPhones = normalized.replace(/\+?\d(?:[ ().-]*\d){6,}/g, "[redacted]")
  const tokens = withoutPhones.split(" ")
  return tokens
    .map((token, index) => safeArenaToken(token, tokens[index - 1]) ? "[redacted]" : token)
    .join(" ").slice(0, 160) || null
}

const ARENA_MENU_LABEL_VOCABULARY =
  /\b(?:model|models|suggestion|suggestions|search|select|selection|choose|picker|mode|modality|chat|agent|direct|code|text|image|video|auto)\b|side-by-side/i

/**
 * A menu container's accessible label is exported only when it reads like
 * menu vocabulary. Anything else (for example an account or person name) is
 * dropped to null rather than exported.
 */
export function safeArenaMenuLabel(value) {
  const label = safeArenaLabel(value)
  return label && ARENA_MENU_LABEL_VOCABULARY.test(label) ? label : null
}

const ARENA_UPGRADE_PATTERN =
  /\b(?:upgrade|unlock|subscribe|subscription|premium|paid plan|paid only|pro only|plus only|members only)\b/i
const ARENA_LOCKED_PATTERN = /\blocked\b|🔒|🔐/i

/**
 * Classify a visible row as locked and/or upgrade-gated from its own label
 * text. A "-pro-max" model suffix alone is never an upgrade row.
 */
export function arenaOptionFlags(label, extraText = "") {
  const text = `${typeof label === "string" ? label : ""} ${typeof extraText === "string" ? extraText : ""}`
  const upgrade = ARENA_UPGRADE_PATTERN.test(text)
  return { locked: upgrade || ARENA_LOCKED_PATTERN.test(text), upgrade }
}

export function arenaMenuMetadata(containers) {
  // This function is serialized into the page context by Playwright; keep all
  // constants and helpers local so no Node/module closure is required there.
  // Only visible labels and boolean states leave the page: never attribute
  // values, model IDs, titles or identity-shaped text.
  const optionSelector = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, option'
  const normalize = (value) => {
    if (typeof value !== "string") return null
    let text = ""
    let previousSpace = true
    for (const character of value) {
      const code = character.codePointAt(0)
      const whitespace = code <= 32 || code === 160
      if (whitespace) {
        if (!previousSpace) text += " "
        previousSpace = true
      } else {
        text += character
        previousSpace = false
      }
    }
    return text.trim()
  }
  const clean = (value) => {
    const text = normalize(value)
    if (!text || text.length > 500) return null
    const withoutPhones = text.replace(/\+?\d(?:[ ().-]*\d){6,}/g, "[redacted]")
    const tokens = withoutPhones.split(" ")
    const redacted = tokens.map((token, index) => {
      if (index > 0 && tokens[index - 1].toLowerCase() === "bearer") return "[redacted]"
      if (token.includes("://") || token.includes("@") || token.includes("=") || /^www\./i.test(token)) return "[redacted]"
      const core = token.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9._-]+$/, "")
      if (/^(?:sk|ghp|gho|ghu|ghs|ghr|xox[baprs]|akia)[-_]/i.test(core)) return "[redacted]"
      if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(core)) return "[redacted]"
      const hex = core.replaceAll("-", "")
      if (hex.length >= 24 && [...hex].every((character) => "0123456789abcdefABCDEF".includes(character))) return "[redacted]"
      if (core.length >= 20 && /^[A-Za-z0-9_]+$/.test(core) && /[A-Za-z]/.test(core) && /[0-9]/.test(core)) return "[redacted]"
      return token
    })
    return redacted.join(" ").slice(0, 160) || null
  }
  const menuLabel = (value) => {
    const label = clean(value)
    const vocabulary = /\b(?:model|models|suggestion|suggestions|search|select|selection|choose|picker|mode|modality|chat|agent|direct|code|text|image|video|auto)\b|side-by-side/i
    return label && vocabulary.test(label) ? label : null
  }
  const visible = (node) => !!node.getClientRects?.().length && node.getAttribute("aria-hidden") !== "true"
  const disabled = (node) => !!node.disabled || !!node.matches?.(":disabled") || node.getAttribute("aria-disabled") === "true"
  const containersOut = []
  for (const container of containers.slice(0, 40)) {
    if (!visible(container)) continue
    const controls = [...container.querySelectorAll(optionSelector)].slice(0, 250)
    const raw = controls.filter(visible).map((node) => {
      const role = node.getAttribute("role")
      const aria = node.getAttribute("aria-label")
      const title = node.getAttribute("title")
      const text = node.textContent
      const label = clean(aria) || clean(text) || clean(title)
      // Locked/upgrade classification reads the row's own visible text, but
      // only the resulting booleans are exported.
      const flagText = [aria, title, text].filter((part) => typeof part === "string").join(" ")
      const upgrade = /\b(?:upgrade|unlock|subscribe|subscription|premium|paid plan|paid only|pro only|plus only|members only)\b/i.test(flagText)
      const lockedMarker = node.getAttribute("data-locked")
      const locked = upgrade || /\blocked\b|🔒|🔐/i.test(flagText)
        || (lockedMarker !== null && lockedMarker !== "false")
      return {
        label,
        role: ["option", "menuitem", "menuitemradio", "radio", "button"].includes(role) ? role
          : node.tagName === "OPTION" ? "option" : node.tagName === "BUTTON" ? "button" : null,
        disabled: disabled(node),
        selected: ["true", "mixed"].includes(node.getAttribute("aria-selected")) ||
          ["true", "mixed"].includes(node.getAttribute("aria-checked")) ||
          ["true", "mixed"].includes(node.getAttribute("aria-pressed")),
        locked,
        upgrade,
        hasModelMarker: !!(node.getAttribute("data-model-id") || node.getAttribute("data-value"))
      }
    }).filter((row) => row.label)
    const labels = raw.map((row) => row.label.toLowerCase())
    const accessibleRaw = container.getAttribute("aria-label")
    const hasModelMarker = raw.some((row) => row.hasModelMarker)
    let kind = null
    if (hasModelMarker || /model|suggestions/i.test(accessibleRaw || "")) kind = "model"
    else if (labels.some((label) => label.startsWith("chat")) && labels.some((label) => label.startsWith("agent"))) kind = "mode"
    else if (labels.some((label) => ["image", "web search", "code", "text", "auto", "video"].some((prefix) => label.startsWith(prefix)))) kind = "modality"
    if (!kind) continue
    const filtered = raw.filter((row) => {
      if (kind === "model") return row.hasModelMarker || ["option", "menuitemradio", "radio"].includes(row.role)
      if (kind === "mode") return row.role === "option" || row.role === "menuitem" || row.role === "button"
      return row.role === "button" || row.role === "option" || row.role === "menuitem"
    })
    const options = filtered.slice(0, 120).map(({ hasModelMarker: _marker, ...row }) => row)
    if (!options.length) continue
    containersOut.push({
      kind,
      role: ["dialog", "listbox", "menu"].includes(container.getAttribute("role")) ? container.getAttribute("role") : null,
      label: menuLabel(accessibleRaw),
      optionCount: options.length,
      // Truncated when rows were cut by either cap, so completeness coding
      // never calls a partially seen model menu complete.
      truncated: filtered.length > 120 || controls.length >= 250,
      options
    })
  }
  return containersOut
}
export function arenaViewForUrl(url) {
  let pathname
  try { pathname = new URL(url).pathname } catch { return "other" }
  return Object.entries(ARENA_VIEWS).find(([, path]) => path === pathname)?.[0] ?? "other"
}

const ARENA_OPTION_ROLES = new Set(["option", "menuitem", "menuitemradio", "radio", "button"])
const ARENA_MENU_KINDS = ["mode", "modality", "model"]

function validCapturedAt(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null
  return Number.isFinite(Date.parse(value)) ? value : null
}

// A newer capture replaces an older one for the same menu kind. Captures can
// be replayed/imported out of order: prefer actual capture time, and use
// insertion order only when neither side has a parseable timestamp.
function replacesCapture(candidateAt, currentAt) {
  if (!currentAt) return true
  const candidateMs = Date.parse(candidateAt ?? "")
  const currentMs = Date.parse(currentAt)
  if (Number.isFinite(candidateMs)) return candidateMs >= currentMs
  return false
}

function sanitizeArenaOption(option, counters) {
  const rawLabel = typeof option?.label === "string" ? option.label : null
  const label = safeArenaLabel(rawLabel)
  if (!label) {
    if (rawLabel && rawLabel.trim()) counters.droppedLabelCount += 1
    return null
  }
  if (label.includes("[redacted]")) counters.redactedLabelCount += 1
  const flags = arenaOptionFlags(label)
  return {
    label,
    role: ARENA_OPTION_ROLES.has(option.role) ? option.role : null,
    disabled: option.disabled === true,
    selected: option.selected === true,
    locked: option.locked === true || flags.locked,
    upgrade: option.upgrade === true || flags.upgrade
  }
}

function sanitizeArenaMenus(menus, kind) {
  const counters = { redactedLabelCount: 0, droppedLabelCount: 0 }
  const matching = menus.filter((menu) => menu?.kind === kind)
  if (kind !== "model") {
    const options = matching.flatMap((menu) =>
      (Array.isArray(menu.options) ? menu.options : []).slice(0, 120)
        .flatMap((option) => sanitizeArenaOption(option, counters) ?? []))
    return matching.length ? { options, counters } : null
  }
  const pickers = matching.slice(0, 8).map((menu, index) => {
    const rawMenuLabel = typeof menu.label === "string" ? menu.label : null
    const label = safeArenaMenuLabel(rawMenuLabel)
    if (rawMenuLabel && rawMenuLabel.trim() && (!label || label.includes("[redacted]"))) {
      counters.redactedLabelCount += 1
    }
    const options = (Array.isArray(menu.options) ? menu.options : []).slice(0, 120)
      .flatMap((option) => sanitizeArenaOption(option, counters) ?? [])
    const declared = Number.isInteger(menu.optionCount) ? menu.optionCount : options.length
    return {
      pickerIndex: index,
      label,
      optionCount: Math.min(Math.max(declared, 0), 10000),
      truncated: menu.truncated === true,
      options
    }
  })
  return matching.length ? { pickers, counters } : null
}

function surfaceCompleteness(view, result) {
  if (!result.captured) {
    return { view, code: "ARENA_SURFACE_NOT_CAPTURED", complete: false, missing: [...ARENA_MENU_KINDS], truncated: false, ambiguous: false }
  }
  const missing = ARENA_MENU_KINDS.filter((kind) => !result.menuKindsObserved[kind])
  const truncated = result.modelPickers.some((picker) => picker.truncated)
  const ambiguous = result.counts.duplicateWithinPickerLabelCount > 0
    || result.modelPickers.some((picker) => picker.options.filter((option) => option.selected).length > 1)
  let code = "ARENA_SURFACE_COMPLETE"
  if (missing.length) code = "ARENA_SURFACE_PARTIAL_MISSING_MENUS"
  else if (truncated) code = "ARENA_SURFACE_PARTIAL_TRUNCATED_MODEL_MENU"
  else if (ambiguous) code = "ARENA_SURFACE_PARTIAL_AMBIGUOUS_MODEL_ROWS"
  return { view, code, complete: code === "ARENA_SURFACE_COMPLETE", missing, truncated, ambiguous }
}

function guidanceFromInventory(inventory) {
  const steps = []
  if (inventory.capturedSurfaceCount === 0) {
    steps.push({
      code: "ARENA_GUIDE_MANUAL_SIGN_IN", view: null, menu: null, command: null,
      instruction: "Sign in manually inside the isolated browser if you choose (Arena's own visible flow). Never type passwords or cookie values into this terminal. If a challenge, 403 or 429 appears, type challenge and stop; do not bypass or retry it."
    })
  }
  for (const view of ARENA_REQUIRED_VIEWS) {
    const surface = inventory.completeness.surfaces[view]
    if (surface.complete) continue
    if (surface.missing.length) {
      for (const menu of surface.missing) {
        steps.push({
          code: "ARENA_GUIDE_CAPTURE_MENU", view, menu, command: `view ${view}`,
          instruction: `On the ${ARENA_VIEW_NAMES[view]} view, open the ${menu} menu yourself in the browser (do not select anything), then press Enter in this terminal to capture it.`
        })
      }
    } else if (surface.truncated) {
      steps.push({
        code: "ARENA_GUIDE_SCROLL_MODEL_MENU_MANUALLY", view, menu: "model", command: `view ${view}`,
        instruction: `The ${ARENA_VIEW_NAMES[view]} model menu was truncated. Scroll it yourself in the browser to reveal more rows, then capture again; do not select a model.`
      })
    } else if (surface.ambiguous) {
      steps.push({
        code: "ARENA_GUIDE_REVIEW_AMBIGUOUS_ROWS", view, menu: "model", command: `view ${view}`,
        instruction: `The ${ARENA_VIEW_NAMES[view]} model menu had duplicate labels inside one picker or multiple selected rows. Recapture with exactly one model menu open; duplicates across the two Side-by-Side pickers are expected.`
      })
    }
  }
  if (!steps.length) {
    steps.push({
      code: "ARENA_GUIDE_SUMMARY_READY", view: null, menu: null, command: "summary",
      instruction: "Text, Code and Side-by-Side are complete. Run summary, review the JSON for anything personal before sharing it, then quit with q."
    })
  }
  return steps
}

/**
 * Guided next steps for the manual capture flow, derived only from the
 * structured summary. Synthetic snapshots are enough; nothing is dispatched.
 */
export function arenaCaptureGuidance(snapshots) {
  return arenaModelInventory(snapshots).guidance
}

/**
 * Build the structured, redacted summary from manually opened, visible Arena
 * menus. The latest capture per view AND per menu kind contributes, so the
 * owner may capture Mode, Modality and Model menus one at a time without a
 * later capture erasing an earlier menu; a newer model capture still replaces
 * the older model catalogue instead of merging stale labels. Older captures
 * remain in history only.
 */
export function arenaModelInventory(snapshots, options = {}) {
  const latestByView = new Map()
  const history = []
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    if (!snapshot || snapshot.site !== "arena" || !Object.hasOwn(ARENA_VIEWS, snapshot.view)) continue
    const menus = Array.isArray(snapshot.menus) ? snapshot.menus : []
    const capturedAt = validCapturedAt(snapshot.capturedAt)
    let entry = latestByView.get(snapshot.view)
    if (!entry) {
      entry = { capturedAt: null, kinds: { mode: null, modality: null, model: null } }
      latestByView.set(snapshot.view, entry)
    }
    if (capturedAt && replacesCapture(capturedAt, entry.capturedAt)) entry.capturedAt = capturedAt
    for (const kind of ARENA_MENU_KINDS) {
      const bucket = sanitizeArenaMenus(menus, kind)
      if (!bucket) continue
      const current = entry.kinds[kind]
      if (!current || replacesCapture(capturedAt, current.capturedAt)
        || (!capturedAt && !current.capturedAt)) {
        entry.kinds[kind] = { ...bucket, capturedAt }
      }
    }
    const modelMenus = menus.filter((menu) => menu?.kind === "model")
    history.push({
      view: snapshot.view,
      capturedAt,
      modelPickerCount: Math.min(modelMenus.length, 8),
      modelOptionCount: modelMenus.slice(0, 8).reduce(
        (total, menu) => total + (Array.isArray(menu.options) ? Math.min(menu.options.length, 120) : 0), 0)
    })
  }

  const byView = {}
  const redaction = { redactedLabelCount: 0, droppedLabelCount: 0 }
  for (const [view, path] of Object.entries(ARENA_VIEWS)) {
    const entry = latestByView.get(view)
    const modeChoices = entry?.kinds.mode?.options ?? []
    const modalityChoices = entry?.kinds.modality?.options ?? []
    const modelPickers = entry?.kinds.model?.pickers ?? []
    for (const kind of ARENA_MENU_KINDS) {
      const counters = entry?.kinds[kind]?.counters
      if (counters) {
        redaction.redactedLabelCount += counters.redactedLabelCount
        redaction.droppedLabelCount += counters.droppedLabelCount
      }
    }
    const modelRows = modelPickers.flatMap((picker) => picker.options)
    const distinctLabels = new Set(modelRows.map((row) => row.label.toLowerCase()))
    const duplicateCounts = new Map()
    for (const picker of modelPickers) {
      const perPicker = new Map()
      for (const row of picker.options) {
        const key = row.label.toLowerCase()
        const seen = perPicker.get(key) ?? { label: row.label, count: 0 }
        seen.count += 1
        perPicker.set(key, seen)
      }
      for (const [key, seen] of perPicker) {
        if (seen.count > 1) {
          const total = duplicateCounts.get(key) ?? { label: seen.label, count: 0 }
          total.count += seen.count
          duplicateCounts.set(key, total)
        }
      }
    }
    const duplicateWithinPickerLabels = [...duplicateCounts.values()]
      .sort((a, b) => a.label.localeCompare(b.label))
    byView[view] = {
      path,
      captured: !!entry,
      capturedAt: entry?.capturedAt ?? null,
      capturedAtByKind: {
        mode: entry?.kinds.mode?.capturedAt ?? null,
        modality: entry?.kinds.modality?.capturedAt ?? null,
        model: entry?.kinds.model?.capturedAt ?? null
      },
      menuKindsObserved: {
        mode: modeChoices.length > 0,
        modality: modalityChoices.length > 0,
        model: modelRows.length > 0
      },
      modeChoices,
      modalityChoices,
      modelPickerCount: modelPickers.length,
      modelPickers,
      duplicateWithinPickerLabels,
      counts: {
        modeOptionCount: modeChoices.length,
        modalityOptionCount: modalityChoices.length,
        modelOptionCount: modelRows.length,
        distinctModelLabelCount: distinctLabels.size,
        duplicateWithinPickerLabelCount: duplicateWithinPickerLabels.length,
        selectedModelCount: modelRows.filter((row) => row.selected).length,
        enabledModelCount: modelRows.filter((row) => !row.disabled && !row.locked).length,
        disabledModelCount: modelRows.filter((row) => row.disabled).length,
        lockedModelCount: modelRows.filter((row) => row.locked).length,
        upgradeModelCount: modelRows.filter((row) => row.upgrade).length
      },
      status: !entry ? "not-captured"
        : modelPickers.length ? "model-picker-observed" : "no-model-picker-observed"
    }
  }

  const labels = new Map()
  const lockedUpgradeRows = []
  let modelOptionRowCount = 0
  for (const [view, result] of Object.entries(byView)) {
    const rowsByKind = [
      ["mode", result.modeChoices],
      ["modality", result.modalityChoices],
      ["model", result.modelPickers.flatMap((picker) => picker.options)]
    ]
    for (const [menu, rows] of rowsByKind) {
      for (const row of rows) {
        if (row.locked || row.upgrade) {
          lockedUpgradeRows.push({
            view, menu, label: row.label, disabled: row.disabled,
            selected: row.selected, locked: row.locked, upgrade: row.upgrade
          })
        }
      }
    }
    for (const picker of result.modelPickers) for (const option of picker.options) {
      modelOptionRowCount += 1
      const key = option.label.toLowerCase()
      let row = labels.get(key)
      if (!row) {
        row = {
          label: option.label, views: [], rowCount: 0,
          enabledInObservedMenu: false, selectedInObservedMenu: false,
          lockedInObservedMenu: false, upgradeInObservedMenu: false
        }
        labels.set(key, row)
      }
      row.rowCount += 1
      if (!row.views.includes(view)) row.views.push(view)
      if (!option.disabled && !option.locked) row.enabledInObservedMenu = true
      if (option.selected) row.selectedInObservedMenu = true
      if (option.locked) row.lockedInObservedMenu = true
      if (option.upgrade) row.upgradeInObservedMenu = true
    }
  }

  const latestUniqueModelLabels = [...labels.values()].sort((a, b) => a.label.localeCompare(b.label))
  const duplicateModelLabels = latestUniqueModelLabels
    .filter((row) => row.rowCount > 1)
    .map((row) => ({ label: row.label, count: row.rowCount, views: row.views }))

  const maxRouterRows = []
  for (const [view, result] of Object.entries(byView)) {
    for (const picker of result.modelPickers) for (const option of picker.options) {
      if (option.label.toLowerCase() === "maxrouter") maxRouterRows.push({ view, ...option })
    }
  }
  const viewsOf = (rows) => [...new Set(rows.map((row) => row.view))]
  const maxSuffixLabels = latestUniqueModelLabels
    .filter((row) => /-max(?=$|[\s,;:)\]])/i.test(row.label))
    .map((row) => ({
      label: row.label, views: row.views,
      enabledInObservedMenu: row.enabledInObservedMenu,
      selectedInObservedMenu: row.selectedInObservedMenu,
      lockedInObservedMenu: row.lockedInObservedMenu,
      upgradeInObservedMenu: row.upgradeInObservedMenu
    }))

  const surfaces = {}
  for (const view of ARENA_REQUIRED_VIEWS) {
    surfaces[view] = surfaceCompleteness(view, byView[view])
    byView[view].completenessCode = surfaces[view].code
  }
  const completeSurfaceCount = ARENA_REQUIRED_VIEWS.filter((view) => surfaces[view].complete).length
  const capturedRequiredCount = ARENA_REQUIRED_VIEWS.filter((view) => byView[view].captured).length
  const completeness = {
    code: completeSurfaceCount === ARENA_REQUIRED_VIEWS.length ? "ARENA_CAPTURE_COMPLETE"
      : capturedRequiredCount === 0 && latestByView.size === 0 ? "ARENA_CAPTURE_NOT_STARTED"
        : "ARENA_CAPTURE_PARTIAL",
    complete: completeSurfaceCount === ARENA_REQUIRED_VIEWS.length,
    requiredViews: [...ARENA_REQUIRED_VIEWS],
    requiredSurfaceCount: ARENA_REQUIRED_VIEWS.length,
    completeSurfaceCount,
    partialSurfaceCount: capturedRequiredCount - completeSurfaceCount,
    missingSurfaceCount: ARENA_REQUIRED_VIEWS.length - capturedRequiredCount,
    surfaces
  }

  const inventory = {
    format: "multiverse-arena-model-inventory-v1",
    site: "arena",
    generatedAt: new Date().toISOString(),
    source: "visible-ui-menu-labels",
    scope: "Latest capture per surface and menu kind only. Labels are not backend IDs, entitlement guarantees or proof of chat readiness.",
    stopCode: Object.values(ARENA_STOP_CODES).includes(options.stopCode) ? options.stopCode : null,
    capturedSurfaceCount: latestByView.size,
    distinctModelLabelCount: latestUniqueModelLabels.length,
    completeness,
    guidance: [],
    routerLabels: {
      note: "MaxRouter here is a visible Arena picker/router label, not this plugin, a mode, or proof of a named backend model.",
      maxRouter: {
        present: maxRouterRows.length > 0,
        views: viewsOf(maxRouterRows),
        enabledViews: viewsOf(maxRouterRows.filter((row) => !row.disabled && !row.locked)),
        lockedViews: viewsOf(maxRouterRows.filter((row) => row.locked)),
        selectedViews: viewsOf(maxRouterRows.filter((row) => row.selected))
      },
      maxSuffixLabelCount: maxSuffixLabels.length,
      maxSuffixLabels
    },
    lockedUpgrade: {
      lockedOptionCount: lockedUpgradeRows.filter((row) => row.locked).length,
      upgradeOptionCount: lockedUpgradeRows.filter((row) => row.upgrade).length,
      rows: lockedUpgradeRows.slice(0, 240),
      truncated: lockedUpgradeRows.length > 240
    },
    uniqueness: {
      distinctModelLabelCount: latestUniqueModelLabels.length,
      modelOptionRowCount,
      duplicateModelLabelCount: duplicateModelLabels.length,
      duplicateModelLabels,
      duplicateWithinPickerLabelCount: Object.values(byView)
        .reduce((total, result) => total + result.counts.duplicateWithinPickerLabelCount, 0)
    },
    redaction,
    captureHistory: history,
    byView,
    latestUniqueModelLabels
  }
  inventory.guidance = guidanceFromInventory(inventory)
  return inventory
}

export function arenaInspectionCommand(answer) {
  const value = answer.trim().toLowerCase()
  if (value === "q") return { action: "close" }
  if (value === "summary") return { action: "summary" }
  if (value === "clear") return { action: "clear" }
  if (value === "guide") return { action: "guide" }
  if (value === "stop") return { action: "stop", stopCode: ARENA_STOP_CODES.ownerRequested }
  if (value === "challenge" || value === "stop challenge") {
    return { action: "stop", stopCode: ARENA_STOP_CODES.challengeReported }
  }
  if (!value || value === "capture") return { action: "capture", seconds: 0 }
  if (/^(?:[1-9]|[12][0-9]|30)$/.test(value)) return { action: "capture", seconds: Number(value) }
  const match = value.match(/^view (home|direct|text|side|agent|code|image|video|search)$/)
  if (match) return { action: "view", view: match[1] }
  return null
}

export async function captureArenaMenuSnapshot(page) {
  const site = siteById("arena")
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_ARENA_ORIGIN_REQUIRED")
  const menus = await page.locator(ARENA_MENU_SELECTOR).evaluateAll(arenaMenuMetadata)
  return {
    format: "multiverse-arena-menu-snapshot-v1",
    site: "arena",
    view: arenaViewForUrl(page.url()),
    capturedAt: new Date().toISOString(),
    menuCount: menus.length,
    menus
  }
}

export async function runArenaMenuInspection() {
  const site = siteById("arena")
  const profile = newProfileId()
  const terminal = createInterface({ input: stdin, output: stdout })
  let runtime
  const captures = []
  const printSummary = (stopCode = null) =>
    console.log(JSON.stringify(arenaModelInventory(captures, { stopCode }), null, 2))
  try {
    runtime = new BrowserRuntime("arena", optionsForSite("arena"))
    const context = await runtime.context(profile, { create: true })
    const page = context.pages()[0] || await context.newPage()
    let initial
    try {
      initial = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    } catch {
      console.log(`${ARENA_STOP_CODES.navigationFailed}: stop here; no retry was attempted.`)
      printSummary(ARENA_STOP_CODES.navigationFailed)
      return
    }
    console.log("Temporary isolated Arena browser opened. You may sign in manually if you choose; never type passwords or cookie values into this terminal.")
    console.log("The inspector reads labels only from visible Mode/Modality/Model menus. It never clicks a control, selects a model, sends a message, uploads a file, or reads chat content, cookies, local storage, network payloads or raw model IDs.")
    console.log("Your temporary browser profile is removed when you quit. Do not use this profile for private long-term chats.")
    console.log(`Initial navigation HTTP status: ${initial?.status() ?? "unknown"}`)
    const initialStop = arenaStopCodeForHttpStatus(initial?.status())
    if (initialStop) {
      console.log(`${initialStop}: access stop; no retry or alternate route was attempted.`)
      printSummary(initialStop)
      return
    }
    console.log("Guided capture: for Text, Code and Side-by-Side, open the Mode menu yourself and capture, then the Modality menu, then the Model menu (scroll it yourself if it is long; never select anything). Type guide any time for the next step.")
    console.log("Commands: Enter/capture = inspect the menu you opened manually; view text|code|side|direct|agent|image|video|search = open that fixed Arena view once; guide = next guided step; summary = structured redacted summary JSON; clear = reset captures; 1-30 = delayed capture; challenge = stop and report a challenge; stop = stop; q = close.")
    console.log("Any HTTP 401/403/429, other access error or challenge is a terminal stop with an explicit stop code: no retry, alternate route or bypass. The Image/Video/Search routes returned HTTP 429 in earlier anonymous CI research.")
    let snapshot = 0
    while (true) {
      const answer = await terminal.question("Arena menu inspector> ")
      const command = arenaInspectionCommand(answer)
      if (!command) {
        console.log("Use Enter, capture, view <known-view>, guide, summary, clear, challenge, stop, a delay from 1 to 30, or q.")
        continue
      }
      if (command.action === "close") break
      if (command.action === "stop") {
        console.log(`${command.stopCode}: inspection stopped; no retry or bypass was attempted.`)
        printSummary(command.stopCode)
        break
      }
      if (command.action === "guide") {
        for (const step of arenaCaptureGuidance(captures)) {
          console.log(`${step.code}${step.command ? ` (${step.command})` : ""}: ${step.instruction}`)
        }
        continue
      }
      if (command.action === "summary") {
        printSummary()
        continue
      }
      if (command.action === "clear") {
        captures.length = 0
        snapshot = 0
        console.log("Arena captures cleared.")
        continue
      }
      if (command.action === "view") {
        const target = new URL(ARENA_VIEWS[command.view], site.url)
        if (target.origin !== new URL(site.url).origin || target.search || target.hash) {
          console.log("BROWSER_ARENA_ROUTE_REFUSED")
          continue
        }
        let response
        try {
          response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 35_000 })
        } catch {
          console.log(`${ARENA_STOP_CODES.navigationFailed}: stop here; no retry was attempted.`)
          printSummary(ARENA_STOP_CODES.navigationFailed)
          break
        }
        console.log(`View ${command.view}; HTTP status: ${response?.status() ?? "unknown"}. Open the desired menu manually, then press Enter to capture.`)
        const stopCode = arenaStopCodeForHttpStatus(response?.status())
        if (stopCode) {
          console.log(`${stopCode}: access stop; no retry or alternate route was attempted.`)
          printSummary(stopCode)
          break
        }
        continue
      }
      if (command.seconds) {
        console.log(`Capture in ${command.seconds} seconds. Open the desired menu in the browser now; no controls will be clicked by the inspector.`)
        await delay(command.seconds * 1000)
      }
      let report
      try {
        report = await captureArenaMenuSnapshot(page)
      } catch (error) {
        const code = String(error?.message || "").split(":")[0]
        if (code === "BROWSER_ARENA_ORIGIN_REQUIRED") {
          // Expected while the owner is still on a manual sign-in page: this
          // is guidance, not a terminal stop, and nothing was read.
          console.log("ARENA_CAPTURE_MANUAL_SIGN_IN_REQUIRED: finish signing in manually in the browser, return to arena.ai, open a menu, then capture. Nothing was read from the sign-in page.")
          continue
        }
        console.log(`${ARENA_STOP_CODES.captureFailed}: stop; no raw page data was exported and no retry was attempted.`)
        printSummary(ARENA_STOP_CODES.captureFailed)
        break
      }
      captures.push(report)
      const inventory = arenaModelInventory(captures)
      console.log(JSON.stringify({
        snapshot: ++snapshot,
        view: report.view,
        capturedAt: report.capturedAt,
        menuCount: report.menuCount,
        inventory
      }, null, 2))
      if (!report.menuCount) console.log("No recognized Mode/Modality/Model menu is open. Open one manually and capture again.")
      const next = inventory.guidance[0]
      if (next) console.log(`Next: ${next.code}${next.command ? ` (${next.command})` : ""}: ${next.instruction}`)
    }
  } catch {
    console.error("BROWSER_ARENA_INSPECTION_FAILED: check local desktop, Chrome/Edge installation and Arena access.")
    process.exitCode = 1
  } finally {
    terminal.close()
    try { await runtime?.dispose() } catch { console.error("BROWSER_RUNTIME_CLEANUP_PENDING") }
    try { await removeProfile("arena", profile) } catch { console.error("BROWSER_PROFILE_CLEANUP_FAILED: remove the temporary profile from the plugin's local browser directory after closing Chrome.") }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (stdin.isTTY) await runArenaMenuInspection()
  else { console.error("Run in an interactive local terminal: npm run inspect:arena"); process.exitCode = 1 }
}
