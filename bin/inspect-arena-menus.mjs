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
import { appendBugRecord, bugMonitorPath, newBugFlowKey, withBugFlow } from "../src/browser/bug-monitor.mjs"
import { hasVisibleChallenge, observeAuthenticatedSession } from "../src/browser/ui.mjs"
import {
  ARENA_CAPTURE_PHASES, classifyArenaMenuCapture,
  sanitizeArenaTriggerCaptures, deriveArenaCapturePhase,
  verifyArenaCaptureScope, validateArenaSideBySideMentions
} from "../src/browser/arena-evidence.mjs"

export const ARENA_VIEWS = Object.freeze({
  home: "/",
  direct: "/direct",
  text: "/text",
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
// Discovery is deliberately wider than dialog/listbox/menu: signed-in
// Arena axes may be radiogroups/tablists and the picker a tree/grid or
// an alertdialog. Widening discovery enables nothing — every container
// still has to pass the strict Mode/Modality/Model classification in
// arenaMenuMetadata, and no selector here is a chat/dispatch selector.
export const ARENA_MENU_ROLES = Object.freeze([
  "dialog", "alertdialog", "listbox", "menu", "tree", "grid", "radiogroup", "tablist"
])
export const ARENA_MENU_SELECTOR = ARENA_MENU_ROLES.map((role) => `[role="${role}"]`).join(", ")
  + ', dialog[open], select'
export const ARENA_OPTION_ROLES = Object.freeze([
  "option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "tab", "treeitem"
])
export const ARENA_OPTION_SELECTOR = ARENA_OPTION_ROLES.map((role) => `[role="${role}"]`).join(", ")
  + ", button, option"
// Triggers are captured wherever they sit (menu open or closed) so the
// owner capture proves trigger count/label/popup semantics, especially
// one-vs-two Side-by-Side pickers. Phase nodes prove the lifecycle
// shape (terms gate / generating / completed) from exact labels only.
export const ARENA_TRIGGER_SELECTOR =
  'button[aria-haspopup], [role="button"][aria-haspopup], [role="combobox"], select[aria-label], select'
export const ARENA_PHASE_SELECTOR =
  'button, [role="button"], textarea, [contenteditable="true"], input, [role="dialog"], [role="alertdialog"], [role="status"], [aria-live]'
export const ARENA_PHASES = Object.freeze([
  "terms-gate", "generating", "menu-open", "completed", "idle", "unknown"
])
export const ARENA_ROUTE_TEMPLATES = Object.freeze([
  "/", "/direct", "/text", "/text/direct", "/side-by-side", "/agent", "/code",
  "/image/direct", "/video", "/search/direct",
  "/c/:id", "/chat/:id", "/conversation/:id", "/direct/:id", "/text/:id",
  "/code/:id", "/side-by-side/:id", "/other"
])
// Attribute presence (never values, except closed enums below) is the
// evidence a reviewed map is pinned from: which semantics exist on a
// container/row/trigger, without exporting ids or account text.
export const ARENA_ATTRIBUTE_PRESENCE = Object.freeze([
  "aria-label", "aria-selected", "aria-checked", "aria-pressed", "aria-expanded",
  "aria-haspopup", "aria-controls", "aria-owns", "aria-activedescendant",
  "aria-disabled", "aria-setsize", "aria-posinset", "data-state", "data-value",
  "data-model-id", "data-locked", "type", "placeholder", "title"
])

// Terminal stop codes. Any of these ends the inspection (the temporary
// profile is still removed); there is no retry, alternate route or bypass.
export const ARENA_STOP_CODES = Object.freeze({
  http401: "ARENA_STOP_HTTP_401",
  http403: "ARENA_STOP_HTTP_403",
  http429: "ARENA_STOP_HTTP_429",
  http4xx: "ARENA_STOP_HTTP_4XX",
  http5xx: "ARENA_STOP_HTTP_5XX",
  challengeReported: "ARENA_STOP_CHALLENGE_REPORTED",
  termsGate: "ARENA_STOP_TERMS_GATE",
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
    // Bidi embedding/override/isolate and zero-width decoration are
    // display spoofing, never exported label text.
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2069) || code === 0xfeff) continue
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
  // separators, standing alone (not glued to a letter/hyphen label).
  // Date-suffixed model labels (claude-3-5-sonnet-20241022) and short
  // version digits (gpt-6, sonnet-5-5) are preserved; a standalone
  // phone number is still redacted.
  const withoutPhones = normalized.replace(
    /(?<![A-Za-z0-9_-])\+?\d(?:[ ().-]*\d){6,}(?![A-Za-z0-9_-])/g, "[redacted]")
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
  // Only visible labels, boolean states, attribute *presence* and closed
  // enum state values leave the page: never attribute values (ids, search
  // text), model IDs, titles or identity-shaped text.
  const optionSelector = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="radio"], [role="tab"], [role="treeitem"], button, option'
  const menuRoles = ["dialog", "alertdialog", "listbox", "menu", "tree", "grid", "radiogroup", "tablist"]
  const optionRoles = ["option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "tab", "treeitem", "button"]
  const attributeNames = [
    "aria-label", "aria-selected", "aria-checked", "aria-pressed", "aria-expanded",
    "aria-haspopup", "aria-controls", "aria-owns", "aria-activedescendant",
    "aria-disabled", "aria-setsize", "aria-posinset", "data-state", "data-value",
    "data-model-id", "data-locked", "type", "placeholder", "title"
  ]
  const dataStates = ["open", "closed", "active", "inactive", "checked", "unchecked", "on", "off", "selected"]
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
    const withoutPhones = text.replace(
      /(?<![A-Za-z0-9_-])\+?\d(?:[ ().-]*\d){6,}(?![A-Za-z0-9_-])/g, "[redacted]")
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
    const vocabulary = /\b(?:model|models|suggestion|suggestions|search|select|selection|choose|picker|mode|modality|chat|agent|direct|code|text|image|video|auto|router)\b|side-by-side/i
    return label && vocabulary.test(label) ? label : null
  }
  const attributesOf = (node) => Object.fromEntries(attributeNames.map((name) => {
    const value = node.getAttribute?.(name)
    return [name, value !== null && value !== undefined]
  }))
  const triState = (value) => ["true", "false", "mixed"].includes(value) ? value : null
  const stateOf = (node) => ({
    ariaSelected: triState(node.getAttribute?.("aria-selected")),
    ariaChecked: triState(node.getAttribute?.("aria-checked")),
    ariaPressed: triState(node.getAttribute?.("aria-pressed")),
    ariaExpanded: triState(node.getAttribute?.("aria-expanded")),
    ariaDisabled: triState(node.getAttribute?.("aria-disabled")),
    dataState: dataStates.includes(node.getAttribute?.("data-state"))
      ? node.getAttribute("data-state") : null
  })
  const styleOf = (node) => {
    try {
      if (typeof getComputedStyle === "function") return getComputedStyle(node)
    } catch { /* fall through to inline style */ }
    return node.style && typeof node.style === "object" ? node.style : null
  }
  const parentOf = (node) => node.parentElement ||
    (node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null) ||
    node.getRootNode?.()?.host || null
  // Visible means actually shown: layout rects plus no aria-hidden /
  // hidden / inert ancestor, no display:none or opacity:0 anywhere up
  // the chain, and the nearest explicit visibility value (a descendant
  // may legitimately override an ancestor's visibility:hidden) is not
  // hidden/collapse. Hidden menus are never exported.
  const visible = (node) => {
    if (!node.getClientRects?.().length) return false
    let visibilityDecided = false
    const seen = new Set()
    for (let current = node; current && !seen.has(current); current = parentOf(current)) {
      seen.add(current)
      if (current.getAttribute?.("aria-hidden") === "true") return false
      if (current.hidden === true || current.getAttribute?.("hidden") !== null &&
        current.getAttribute?.("hidden") !== undefined) return false
      if (current.inert === true || current.getAttribute?.("inert") !== null &&
        current.getAttribute?.("inert") !== undefined) return false
      const style = styleOf(current)
      if (style) {
        if (style.display === "none") return false
        if (style.opacity !== undefined && style.opacity !== "" &&
          Number(style.opacity) === 0) return false
        if (style.contentVisibility === "hidden") return false
        if (!visibilityDecided && style.visibility) {
          if (style.visibility === "hidden" || style.visibility === "collapse") return false
          visibilityDecided = true
        }
      }
    }
    return true
  }
  // Disabled includes an aria-disabled ancestor; locked includes
  // paywall/subscription attribute and class markers (booleans only).
  const disabled = (node) => {
    if (node.disabled || node.matches?.(":disabled")) return true
    for (let current = node; current; current = parentOf(current))
      if (current.getAttribute?.("aria-disabled") === "true") return true
    return false
  }
  const lockedAttrs = (node) => {
    const truthy = (name) => {
      const value = node.getAttribute(name)
      return value !== null && value !== undefined && value !== "false" && value !== ""
    }
    return truthy("data-locked") || truthy("data-paywall") ||
      truthy("data-requires-subscription") ||
      node.getAttribute("aria-locked") === "true" ||
      String(node.getAttribute("class") || "").split(/\s+/)
        .some((token) => ["locked", "paywalled", "upgrade-required", "requires-upgrade"].includes(token))
  }
  const filterLabels = ["text", "code", "image", "search", "video", "auto", "web search", "all"]
  const chromeLabels = ["close", "cancel", "back", "clear", "clear search", "search models",
    "upgrade", "upgrade to pro", "see all", "show more", "load more", "done",
    "info", "details", "more info", "copy", "favorite", "favourite", "pin"]
  const modalityPrefixes = ["web search", "text", "code", "auto", "image", "video"]
  const entries = []
  for (const container of containers.slice(0, 40)) {
    if (!visible(container)) continue
    const allControls = [...container.querySelectorAll(optionSelector)]
    const controls = allControls.slice(0, 250)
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
      const locked = upgrade || /\blocked\b|🔒|🔐/i.test(flagText) || lockedAttrs(node)
        || (lockedMarker !== null && lockedMarker !== undefined && lockedMarker !== "false")
      const state = stateOf(node)
      return {
        node,
        label,
        exact: label ? label.toLowerCase() : "",
        role: optionRoles.includes(role) ? role
          : node.tagName === "OPTION" ? "option" : node.tagName === "BUTTON" ? "button" : null,
        disabled: disabled(node),
        selected: ["true", "mixed"].includes(state.ariaSelected) ||
          ["true", "mixed"].includes(state.ariaChecked) ||
          ["true", "mixed"].includes(state.ariaPressed) ||
          state.dataState === "checked" || state.dataState === "active" ||
          state.dataState === "selected" || state.dataState === "on",
        locked,
        upgrade,
        attributes: attributesOf(node),
        state,
        setSize: Number.isInteger(Number(node.getAttribute("aria-setsize"))) &&
          Number(node.getAttribute("aria-setsize")) > 0
          ? Number(node.getAttribute("aria-setsize")) : null,
        posInset: Number.isInteger(Number(node.getAttribute("aria-posinset"))) &&
          Number(node.getAttribute("aria-posinset")) > 0
          ? Number(node.getAttribute("aria-posinset")) : null,
        hasModelMarker: !!(node.getAttribute("data-model-id") || node.getAttribute("data-value")),
        // Attribute PRESENCE only; values never leave the page.
        attr: {
          ariaSelected: node.getAttribute("aria-selected") !== null &&
            node.getAttribute("aria-selected") !== undefined,
          ariaChecked: node.getAttribute("aria-checked") !== null &&
            node.getAttribute("aria-checked") !== undefined,
          ariaPressed: node.getAttribute("aria-pressed") !== null &&
            node.getAttribute("aria-pressed") !== undefined,
          ariaDisabled: node.getAttribute("aria-disabled") !== null &&
            node.getAttribute("aria-disabled") !== undefined,
          ariaHaspopup: node.getAttribute("aria-haspopup") !== null &&
            node.getAttribute("aria-haspopup") !== undefined,
          ariaExpanded: node.getAttribute("aria-expanded") !== null &&
            node.getAttribute("aria-expanded") !== undefined
        }
      }
    }).filter((row) => row.label)
    // Unified picker chrome: a search field (value never read) and
    // exact-label filter chips share the container with model rows.
    // Without this, Text/Code/Image/Search chips misclassify the whole
    // picker as a Modality menu and plain-button model rows vanish.
    let searchNode = null
    try {
      searchNode = [...container.querySelectorAll('input, [role="searchbox"], [role="combobox"]')]
        .filter(visible).find((node) => {
          const role = node.getAttribute("role")
          if (node.tagName !== "INPUT" && role !== "searchbox" && role !== "combobox") return false
          const hint = `${node.getAttribute("placeholder") || ""} ${node.getAttribute("aria-label") || ""}`
          return node.getAttribute("type") === "search" || role === "searchbox" ||
            /\b(?:search|model|models|filter)\b/i.test(hint)
        }) ?? null
    } catch { searchNode = null }
    let heading = null
    try {
      heading = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
        .filter(visible)
        .filter((node) => /^H[1-6]$/.test(node.tagName || "") ||
          node.getAttribute?.("role") === "heading")
        .map((node) => menuLabel(node.textContent)).find(Boolean) ?? null
    } catch { heading = null }
    const accessibleRaw = container.getAttribute("aria-label")
    const hasModelMarker = raw.some((row) => row.hasModelMarker)
    const filterRows = raw.filter((row) => filterLabels.includes(row.exact))
    const chromeRows = raw.filter((row) => chromeLabels.includes(row.exact))
    const modeRows = raw.filter((row) => row.exact.startsWith("chat") || row.exact.startsWith("agent"))
    const modalityRows = raw.filter((row) =>
      modalityPrefixes.some((prefix) => row.exact.startsWith(prefix)))
    const otherRows = raw.filter((row) => !filterLabels.includes(row.exact) &&
      !chromeLabels.includes(row.exact) &&
      !row.exact.startsWith("chat") && !row.exact.startsWith("agent"))
    const hasRouterRow = raw.some((row) => /^max[\s_-]?router(?:\s*\(router\))?$/.test(row.exact))
    const modelSignal = hasModelMarker || hasRouterRow ||
      /model|suggestions/i.test(accessibleRaw || "") || /model|suggestions/i.test(heading || "") ||
      (!!searchNode && otherRows.length > 0) ||
      (filterRows.length >= 2 && otherRows.length >= 2)
    // One container may carry several axes (unified picker / axis
    // menu): emit each proven kind instead of forcing a single guess.
    // An ambiguous plain list (account menu) proves no kind at all.
    const kinds = []
    if (modelSignal) kinds.push("model")
    const modePair = modeRows.some((row) => row.exact.startsWith("chat")) &&
      modeRows.some((row) => row.exact.startsWith("agent"))
    if (modePair) kinds.push("mode")
    // Mixed picker-filter + modality vocabulary without picker
    // context is ambiguous, never proven modality: exact "Search"
    // is a filter spelling, not Web Search.
    const mixedFilterAxis = !modelSignal && !modePair &&
      raw.some((row) => row.exact === "search") && modalityRows.length > 0
    if (mixedFilterAxis) kinds.push("unknown")
    else if (!modelSignal && modalityRows.length > 0 &&
      otherRows.length <= modalityRows.length) kinds.push("modality")
    for (const kind of kinds) {
      const filtered = raw.filter((row) => {
        if (chromeLabels.includes(row.exact)) return false
        if (kind === "model") {
          if (filterLabels.includes(row.exact)) return false
          if (kinds.includes("mode") && (row.exact === "chat" || row.exact === "agent")) return false
          return row.role !== null
        }
        if (kind === "mode")
          return (row.exact.startsWith("chat") || row.exact.startsWith("agent")) && row.role !== null
        if (kind === "unknown") return row.role !== null
        return modalityPrefixes.some((prefix) => row.exact.startsWith(prefix)) && row.role !== null
      })
      const optionRows = filtered.slice(0, 120)
      const options = optionRows
        .map(({ hasModelMarker: _marker, setSize: _set, posInset: _pos, exact: _exact, node: _node, ...row }) => row)
      if (!options.length) continue
      // Virtualization evidence: aria-setsize / aria-rowcount declares
      // the full catalogue size, and aria-posinset positions reveal
      // windows that never rendered the head/tail. A rendered window
      // smaller than the declared total is truncated, never complete.
      const declaredTotals = filtered.map((row) => row.setSize).filter(Boolean)
      const rowCount = Number(container.getAttribute("aria-rowcount"))
      if (Number.isInteger(rowCount) && rowCount > 0) declaredTotals.push(rowCount)
      const declaredTotal = declaredTotals.length ? Math.max(...declaredTotals) : null
      const posInsets = filtered.map((row) => row.posInset).filter(Boolean)
      const posInsetWindow = posInsets.length > 0 &&
        (Math.min(...posInsets) > 1 || Math.max(...posInsets) > filtered.length ||
          new Set(posInsets).size !== posInsets.length ||
          Math.max(...posInsets) - Math.min(...posInsets) + 1 !== new Set(posInsets).size)
      const roleCounts = {}
      for (const row of raw) {
        const key = row.role ?? "none"
        roleCounts[key] = (roleCounts[key] ?? 0) + 1
      }
      const attributeCounts = { ariaSelected: 0, ariaChecked: 0, ariaPressed: 0,
        ariaDisabled: 0, ariaHaspopup: 0, ariaExpanded: 0,
        dataModelMarker: 0, ariaSetSize: 0, ariaPosInset: 0 }
      for (const row of raw) {
        for (const key of ["ariaSelected", "ariaChecked", "ariaPressed",
            "ariaDisabled", "ariaHaspopup", "ariaExpanded"])
          if (row.attr?.[key]) attributeCounts[key] += 1
        if (row.hasModelMarker) attributeCounts.dataModelMarker += 1
        if (row.setSize) attributeCounts.ariaSetSize += 1
        if (row.posInset) attributeCounts.ariaPosInset += 1
      }
      // Picker search/filter facts and identity attribute NAMES only:
      // whether a search input exists and is prefilled (never its
      // text), which filter chips exist and which is active, and
      // which attribute names rows carry (never values), so a
      // reviewed modelIdAttribute can be pinned from the capture
      // without exporting backend IDs. `filters` stays the rich chip
      // array; this summary rides alongside as `filterSummary`.
      let pickerFacts = { search: null, filterSummary: { labels: [], activeLabels: [] },
        identityAttributeNames: [] }
      if (kind === "model") {
        const rowNodes = new Set(optionRows.map((row) => row.node))
        let searchInputs = []
        try {
          searchInputs = [...container.querySelectorAll(
            'input,textarea,[role="searchbox"],[role="combobox"]')]
            .filter((node) => visible(node) &&
              (node.tagName === "INPUT" || node.tagName === "TEXTAREA" ||
                ["searchbox", "combobox"].includes(node.getAttribute("role") || "")) &&
              !["hidden", "checkbox", "radio", "button", "submit"]
                .includes(String(node.getAttribute("type") || "").toLowerCase()))
        } catch { searchInputs = [] }
        if (searchNode && !searchInputs.includes(searchNode)) searchInputs.push(searchNode)
        const PICKER_FILTER_LABELS = new Set(["all", "text", "code", "image", "search",
          "web search", "video", "free", "pro", "plus", "premium",
          "favorites", "favourites", "recent"])
        let chipCandidates = []
        try {
          chipCandidates = [...container.querySelectorAll(
            'button,[role="tab"],[role="button"]')]
            .filter((node) => visible(node) && !rowNodes.has(node) &&
              !["menuitem", "menuitemradio", "option", "radio"]
                .includes(node.getAttribute("role") || "") &&
              ![...rowNodes].some((row) => typeof row.contains === "function" &&
                row.contains(node)))
            .map((node) => ({
              label: (normalize(node.getAttribute("aria-label")) ||
                normalize(node.textContent) || "").toLowerCase(),
              stated: node.getAttribute("aria-pressed") !== null &&
                  node.getAttribute("aria-pressed") !== undefined ||
                node.getAttribute("aria-selected") !== null &&
                  node.getAttribute("aria-selected") !== undefined ||
                node.getAttribute("role") === "tab",
              active: node.getAttribute("aria-pressed") === "true" ||
                node.getAttribute("aria-selected") === "true"
            }))
            .filter((chip) => PICKER_FILTER_LABELS.has(chip.label))
        } catch { chipCandidates = [] }
        const title = (label) => label.replace(/\b\w/g, (c) => c.toUpperCase())
        const chipsPresent = chipCandidates.length >= 2 ||
          chipCandidates.some((chip) => chip.stated)
        const attributeCounts = new Map()
        const NAME_OK = /^(?:data-[a-z0-9-]+|aria-[a-z-]+|id|value|role|title)$/
        const KNOWN_NAMES = ["data-model-id", "data-value", "data-testid",
          "data-id", "id", "value", "aria-checked", "aria-selected",
          "aria-pressed", "aria-disabled", "aria-label", "role", "title"]
        for (const row of optionRows) {
          let names = []
          try {
            names = row.node.attributes
              ? [...row.node.attributes].map((attr) => String(attr.name || "").toLowerCase())
              : KNOWN_NAMES.filter((name) => {
                  const value = row.node.getAttribute(name)
                  return value !== null && value !== undefined
                })
          } catch { names = [] }
          for (const name of new Set(names))
            if (name.length <= 64 && NAME_OK.test(name))
              attributeCounts.set(name, (attributeCounts.get(name) || 0) + 1)
        }
        pickerFacts = {
          search: { present: searchInputs.length > 0,
            prefilled: searchInputs.some((node) =>
              (typeof node.value === "string" ? node.value : node.textContent || "")
                .trim().length > 0) },
          filterSummary: chipsPresent
            ? { labels: [...new Set(chipCandidates.map((chip) => title(chip.label)))],
                activeLabels: [...new Set(chipCandidates.filter((chip) => chip.active)
                  .map((chip) => title(chip.label)))] }
            : { labels: [], activeLabels: [] },
          identityAttributeNames: [...attributeCounts.entries()]
            .sort(([a], [b]) => a.localeCompare(b)).slice(0, 32)
            .map(([name, rowCount]) => ({ name, rowCount }))
        }
      }
      entries.push({
        node: container,
        menu: {
          kind,
          // HEAD evidence fields, unioned with the night shape:
          // exact filter labels separated from rows, classification
          // proven only with a known container role, presence counts.
          filterLabels: [...new Set(filterRows.map((row) => row.label)
            .filter((label) => ["Text", "Code", "Image", "Search", "Video",
              "Auto", "Web Search", "All"].includes(label)))],
          classification: { kind,
            state: kind === "unknown" ? "ambiguous"
              : menuRoles.includes(container.getAttribute("role"))
                ? "proven" : "ambiguous" },
          roleCounts,
          attributeCounts,
          role: menuRoles.includes(container.getAttribute("role")) ? container.getAttribute("role") : null,
          tag: typeof container.tagName === "string" ? container.tagName.toLowerCase() : null,
          label: menuLabel(accessibleRaw),
          heading,
          hasSearch: kind === "model" && !!searchNode,
          searchAttributes: kind === "model" && searchNode ? attributesOf(searchNode) : null,
          filters: kind === "model" ? filterRows.slice(0, 12).map((row) => ({
            label: row.label, role: row.role, disabled: row.disabled,
            selected: row.selected, attributes: row.attributes, state: row.state
          })) : [],
          search: pickerFacts.search,
          filterSummary: pickerFacts.filterSummary,
          identityAttributeNames: pickerFacts.identityAttributeNames,
          attributes: attributesOf(container),
          state: stateOf(container),
          optionCount: declaredTotal ?? Math.max(options.length, filtered.length),
          // Truncated when rows were cut by a cap or a virtualized window
          // never rendered the declared catalogue. Exactly at a cap
          // (250 controls / 120 options) is not truncation.
          truncated: filtered.length > 120 || allControls.length > 250 ||
            (declaredTotal !== null && declaredTotal > filtered.length) || posInsetWindow,
          options
        }
      })
    }
  }
  // Nested containers for the same picker (dialog > listbox) are one
  // menu: keep the outermost, which also carries search/filter chrome.
  return entries.filter((entry, index) => !entries.some((other, otherIndex) => {
    if (otherIndex === index || other.menu.kind !== entry.menu.kind) return false
    if (other.node === entry.node) return otherIndex < index
    const seen = new Set()
    for (let current = parentOf(entry.node); current && !seen.has(current); current = parentOf(current)) {
      if (current === other.node) return true
      seen.add(current)
    }
    return false
  })).map((entry) => entry.menu)
}
// Trigger evidence: popup semantics and attribute presence for every
// visible popup trigger, with the label exported only when it reads
// like Mode/Modality/Model vocabulary or a model-shaped label (digit
// or hyphenated token). An account trigger's structure is evidence;
// the person name on it is not. Serialized into the page: keep local.
export function arenaTriggerMetadata(nodes) {
  const attributeNames = [
    "aria-label", "aria-selected", "aria-checked", "aria-pressed", "aria-expanded",
    "aria-haspopup", "aria-controls", "aria-owns", "aria-activedescendant",
    "aria-disabled", "aria-setsize", "aria-posinset", "data-state", "data-value",
    "data-model-id", "data-locked", "type", "placeholder", "title"
  ]
  const dataStates = ["open", "closed", "active", "inactive", "checked", "unchecked", "on", "off", "selected"]
  const popups = ["menu", "listbox", "tree", "grid", "dialog", "true", "false"]
  const normalize = (value) => typeof value === "string"
    ? value.replace(/[\s ]+/g, " ").trim() : null
  const triggerKinds = { "Chat": "mode", "Agent": "mode", "Auto": "modality",
    "Text": "modality", "Code": "modality", "Web Search": "modality",
    "Image": "modality", "Video": "modality", "Model": "model",
    "Max Router": "model", "MaxRouter": "model", "Search": "filter",
    "Stop": "stop", "Generating...": "generating",
    "Ask followup": "followup", "Like": "answer-action",
    "Dislike": "answer-action", "Copy": "answer-action",
    "New Chat": "new-chat", "Send": "send" }
  const exactLabelOf = (node) =>
    normalize(node.getAttribute?.("aria-label")) || normalize(node.textContent)
  const labelOf = (node) => {
    const label = exactLabelOf(node)
    if (!label || label.length > 160) return null
    if (triggerKinds[label]) return label
    if (/[:@/]/.test(label) || label.includes("=")) return null
    if ((label.match(/[0-9]/g) ?? []).length >= 7) return null
    const vocabulary = /\b(?:model|models|mode|modality|chat|agent|direct|code|text|image|video|auto|router|max|search|select|picker|side-by-side)\b/i
    const modelShaped = /[0-9]/.test(label) || /^[A-Za-z]+(?:-[A-Za-z0-9.]+)+$/.test(label)
    return vocabulary.test(label) || modelShaped ? label : null
  }
  const visible = (node) => {
    if (!node.getClientRects?.().length) return false
    let current = node
    const seen = new Set()
    while (current && !seen.has(current)) {
      seen.add(current)
      if (current.getAttribute?.("aria-hidden") === "true") return false
      if (current.hidden === true) return false
      const style = (() => {
        try { return typeof getComputedStyle === "function" ? getComputedStyle(current) : current.style }
        catch { return current.style }
      })()
      if (style && (style.display === "none" ||
        (style.opacity !== undefined && style.opacity !== "" && Number(style.opacity) === 0))) return false
      current = current.parentElement ||
        (current.parentNode && current.parentNode.nodeType === 1 ? current.parentNode : null)
    }
    return true
  }
  const triState = (value) => ["true", "false", "mixed"].includes(value) ? value : null
  return nodes.slice(0, 60).filter(visible).filter((node) => {
    const popup = node.getAttribute?.("aria-haspopup")
    // Popup triggers (night) plus exact lifecycle controls (HEAD:
    // Stop/Generating/Ask followup); Send/New Chat/answer actions
    // are phase evidence, not triggers, and arbitrary text never
    // qualifies.
    return popups.includes(popup) || node.getAttribute?.("role") === "combobox" ||
      node.tagName === "SELECT" ||
      ["Stop", "Generating...", "Ask followup"].includes(exactLabelOf(node))
  }).slice(0, 24).map((node) => ({
    kind: triggerKinds[labelOf(node)] ?? null,
    label: labelOf(node),
    tag: typeof node.tagName === "string" ? node.tagName.toLowerCase() : null,
    role: ["button", "combobox", "listbox", "textbox", "tab", "menuitem",
        "option", "radio", "link"].includes(node.getAttribute?.("role"))
      ? node.getAttribute("role")
      : node.tagName === "BUTTON" ? "button"
      : node.tagName === "TEXTAREA" || node.tagName === "INPUT" ? "textbox"
      : node.tagName === "A" ? "link" : null,
    hasPopup: popups.includes(node.getAttribute?.("aria-haspopup"))
      ? node.getAttribute("aria-haspopup") : null,
    expanded: triState(node.getAttribute?.("aria-expanded")) === null ? null
      : node.getAttribute("aria-expanded") === "true",
    disabled: !!node.disabled || node.getAttribute?.("aria-disabled") === "true",
    attributes: Object.fromEntries(attributeNames.map((name) => {
      const value = node.getAttribute?.(name)
      return [name, value !== null && value !== undefined]
    })),
    state: {
      ariaSelected: triState(node.getAttribute?.("aria-selected")),
      ariaChecked: triState(node.getAttribute?.("aria-checked")),
      ariaPressed: triState(node.getAttribute?.("aria-pressed")),
      ariaExpanded: triState(node.getAttribute?.("aria-expanded")),
      ariaDisabled: triState(node.getAttribute?.("aria-disabled")),
      dataState: dataStates.includes(node.getAttribute?.("data-state"))
        ? node.getAttribute("data-state") : null
    }
  }))
}

// Lifecycle phase from exact visible labels only. A Terms dialog is a
// human gate: its presence/counts are recorded, its text is not, and
// nothing here clicks Accept. Generating.../Stop and the completed
// Like/Dislike/Copy + Ask followup shape are the signed-in lifecycle
// evidence a reviewed map needs. Serialized into the page: keep local.
export function arenaPhaseMetadata(nodes) {
  const normalize = (value) => typeof value === "string"
    ? value.replace(/[\s ]+/g, " ").trim().toLowerCase() : ""
  const visible = (node) => {
    if (!node.getClientRects?.().length) return false
    let current = node
    const seen = new Set()
    while (current && !seen.has(current)) {
      seen.add(current)
      if (current.getAttribute?.("aria-hidden") === "true") return false
      if (current.hidden === true) return false
      const style = (() => {
        try { return typeof getComputedStyle === "function" ? getComputedStyle(current) : current.style }
        catch { return current.style }
      })()
      if (style && (style.display === "none" ||
        (style.opacity !== undefined && style.opacity !== "" && Number(style.opacity) === 0))) return false
      current = current.parentElement ||
        (current.parentNode && current.parentNode.nodeType === 1 ? current.parentNode : null)
    }
    return true
  }
  const counts = {
    composerControls: 0, followUpComposers: 0, sendControls: 0, stopControls: 0,
    newChatControls: 0, answerActions: 0, generatingMarkers: 0, termsDialogs: 0,
    dialogControls: 0, loginControls: 0
  }
  for (const node of nodes.slice(0, 400).filter(visible)) {
    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : ""
    const role = node.getAttribute?.("role")
    const label = normalize(node.getAttribute?.("aria-label")) || normalize(node.textContent)
    const placeholder = normalize(node.getAttribute?.("placeholder"))
    if (tag === "TEXTAREA" || node.getAttribute?.("contenteditable") === "true") {
      counts.composerControls++
      if (placeholder.startsWith("ask followup") || placeholder.startsWith("ask a followup"))
        counts.followUpComposers++
      continue
    }
    if (role === "dialog" || role === "alertdialog" || tag === "DIALOG") {
      counts.dialogControls++
      // Terms evidence is the dialog's own accessible label / heading
      // shape plus accept/decline affordances inside it — booleans
      // and counts only, never the dialog text.
      const dialogLabel = normalize(node.getAttribute?.("aria-label"))
      let affordances = 0
      try {
        affordances = [...node.querySelectorAll('button, [role="button"]')]
          .filter((child) => /^(?:accept|agree|continue|decline|reject|i agree|accept terms)$/
            .test(normalize(child.getAttribute?.("aria-label")) || normalize(child.textContent))).length
      } catch { affordances = 0 }
      if (/\bterms\b/.test(dialogLabel) || affordances >= 2) counts.termsDialogs++
      continue
    }
    if (role === "status" || node.getAttribute?.("aria-live")) {
      if (label.startsWith("generating")) counts.generatingMarkers++
      continue
    }
    if (tag !== "BUTTON" && role !== "button" && tag !== "INPUT") continue
    if (label === "stop" || label.startsWith("stop generating")) counts.stopControls++
    else if (label === "send" || label.startsWith("send message") ||
      node.getAttribute?.("type") === "submit") counts.sendControls++
    else if (label === "new chat") counts.newChatControls++
    else if (["like", "dislike", "copy"].includes(label)) counts.answerActions++
    else if (label === "log in" || label === "sign in" ||
      label.startsWith("continue with google")) counts.loginControls++
    if (label.startsWith("generating")) counts.generatingMarkers++
  }
  const phase = counts.termsDialogs > 0 ? "terms-gate"
    : counts.stopControls > 0 || counts.generatingMarkers > 0 ? "generating"
    : counts.answerActions >= 2 ? "completed"
    : counts.composerControls > 0 ? "idle" : "unknown"
  return { phase, counts }
}

/**
 * Route template for evidence/bug records: known Arena routes verbatim,
 * conversation routes with the id segment replaced, everything else
 * "/other". Raw ids, queries and hashes never survive.
 */
export function arenaRouteTemplate(url) {
  let pathname
  try { pathname = new URL(url).pathname } catch { return "/other" }
  const normalized = pathname.replace(/\/+$/, "") || "/"
  if (ARENA_ROUTE_TEMPLATES.includes(normalized)) return normalized
  const match = normalized.match(/^\/(c|chat|conversation|direct|text|code|side-by-side)\/[^/]+$/)
  return match ? `/${match[1]}/:id` : "/other"
}

const ARENA_BUG_COUNT_KEYS = Object.freeze([
  "menus", "modeOptions", "modalityOptions", "modelOptions", "modelPickers",
  "triggers", "filters", "composerControls", "sendControls", "stopControls",
  "newChatControls", "answerActions", "generatingMarkers", "termsDialogs",
  "selectedModels", "captures"
])
/**
 * One inspector bug-monitor record: route template + phase + bounded
 * counts, and dispatchCount pinned to 0 — the inspector never sends,
 * so a caller claim otherwise is discarded, not recorded.
 */
export function arenaInspectorBugRecord({ step, view = null, section = null,
  outcome = "observed", code = null, routeTemplate = null, phase = null,
  counts = {}, ...rest } = {}) {
  const bounded = {}
  for (const key of ARENA_BUG_COUNT_KEYS) {
    if (Number.isInteger(counts?.[key]))
      bounded[key] = Math.min(100000, Math.max(0, counts[key]))
  }
  return {
    ...rest,
    step,
    section: section ?? (view === "side" ? "side-by-side"
      : ["text", "code"].includes(view) ? view : null),
    outcome, code,
    routeTemplate: ARENA_ROUTE_TEMPLATES.includes(routeTemplate) ? routeTemplate : null,
    phase: ARENA_PHASES.includes(phase) ? phase : null,
    counts: bounded,
    dispatchCount: 0
  }
}
// Signed-in Text was observed at /text (2026-12-20); the anonymous
// capture used /text/direct. Both classify as the Text view for
// inspector inventory only — aliasing proves no dispatch equivalence.
export const ARENA_VIEW_ALIASES = Object.freeze({ "/text/direct": "text" })
export function arenaViewForUrl(url) {
  let pathname
  try { pathname = new URL(url).pathname } catch { return "other" }
  const normalized = pathname.replace(/\/+$/, "") || "/"
  return ARENA_VIEW_ALIASES[normalized]
    ?? Object.entries(ARENA_VIEWS).find(([, path]) => path === normalized)?.[0] ?? "other"
}

const ARENA_OPTION_ROLE_SET = new Set([...ARENA_OPTION_ROLES, "button"])
// Duplicate/identity key for visible labels: case, spacing, NBSP,
// NFC/NFD and bidi/zero-width decoration do not make two rows
// distinguishable, and the router label's spelling variants
// ("Max Router" / "MaxRouter" / "max-router") are one label.
export function arenaLabelKey(label) {
  if (typeof label !== "string") return ""
  const folded = label.normalize("NFKC")
    .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ").trim().toLowerCase()
  return folded.replace(/[\s_-]+/g, "") === "maxrouter" ? "maxrouter" : folded
}
const ARENA_PICKER_FILTER_LABELS = Object.freeze(["All", "Text", "Code", "Image",
  "Search", "Web Search", "Video", "Free", "Pro", "Plus", "Premium",
  "Favorites", "Favourites", "Recent"])
// Snapshot picker facts are untrusted input: only the closed shapes
// below survive into the inventory. Search text, filter prose and
// attribute values have no field to ride in on. The summary is read
// from `filterSummary`, from a legacy `filters: {labels, activeLabels}`
// object, or derived from the rich `filters` chip array, so captures
// from either inspector shape keep their completeness semantics.
function sanitizePickerFacts(menu, optionCount) {
  const search = menu.search && typeof menu.search === "object" &&
      typeof menu.search.present === "boolean"
    ? { present: menu.search.present,
        prefilled: menu.search.present && menu.search.prefilled === true } : null
  const vocab = (labels) => [...new Set((Array.isArray(labels) ? labels : [])
    .filter((label) => ARENA_PICKER_FILTER_LABELS.includes(label)))].slice(0, 16)
  const summarySource = menu.filterSummary && typeof menu.filterSummary === "object"
    ? menu.filterSummary
    : menu.filters && typeof menu.filters === "object" && !Array.isArray(menu.filters)
      ? menu.filters : null
  let filterSummary = summarySource
    ? { labels: vocab(summarySource.labels),
        activeLabels: vocab(summarySource.activeLabels) }
    : { labels: [], activeLabels: [] }
  if (!summarySource && Array.isArray(menu.filters)) {
    filterSummary = {
      labels: vocab(menu.filters.map((filter) => filter?.label)),
      activeLabels: vocab(menu.filters
        .filter((filter) => filter?.selected === true)
        .map((filter) => filter?.label))
    }
  }
  const identityAttributeNames = (Array.isArray(menu.identityAttributeNames)
    ? menu.identityAttributeNames : [])
    .filter((entry) => entry && typeof entry.name === "string" &&
      entry.name.length <= 64 &&
      /^(?:data-[a-z0-9-]+|aria-[a-z-]+|id|value|role|title)$/.test(entry.name))
    .slice(0, 32)
    .map((entry) => ({ name: entry.name,
      rowCount: Number.isInteger(entry.rowCount)
        ? Math.min(Math.max(entry.rowCount, 0), optionCount) : 0 }))
  return { search, filterSummary, identityAttributeNames,
    filterConflict: menu.filterConflict === true }
}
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

// Attribute-presence / state-semantics sanitizers for imported or
// captured snapshots: allowlisted names, presence booleans (true
// entries only) and closed enum values. Raw attribute values — ids,
// search text, account text — have no field to land in.
function sanitizeArenaAttributes(attributes) {
  const out = {}
  if (attributes && typeof attributes === "object" && !Array.isArray(attributes))
    for (const name of ARENA_ATTRIBUTE_PRESENCE)
      if (attributes[name] === true) out[name] = true
  return out
}
const ARENA_DATA_STATES = new Set([
  "open", "closed", "active", "inactive", "checked", "unchecked", "on", "off", "selected"
])
function sanitizeArenaState(state) {
  const source = state && typeof state === "object" && !Array.isArray(state) ? state : {}
  const tri = (value) => ["true", "false", "mixed"].includes(value) ? value : null
  return {
    ariaSelected: tri(source.ariaSelected), ariaChecked: tri(source.ariaChecked),
    ariaPressed: tri(source.ariaPressed), ariaExpanded: tri(source.ariaExpanded),
    ariaDisabled: tri(source.ariaDisabled),
    dataState: ARENA_DATA_STATES.has(source.dataState) ? source.dataState : null
  }
}
const ARENA_MENU_ROLE_SET = new Set(ARENA_MENU_ROLES)
const ARENA_TAG_SET = new Set(["div", "button", "select", "dialog", "span", "ul", "li", "a", "input"])
const ARENA_FILTER_LABELS = new Set([
  "Text", "Code", "Image", "Search", "Video", "Auto", "Web Search", "All"
])
function sanitizeArenaFilters(filters) {
  return (Array.isArray(filters) ? filters : []).slice(0, 12)
    .filter((filter) => ARENA_FILTER_LABELS.has(filter?.label))
    .map((filter) => ({
      label: filter.label,
      role: ARENA_OPTION_ROLE_SET.has(filter.role) ? filter.role : null,
      disabled: filter.disabled === true,
      selected: filter.selected === true,
      attributes: sanitizeArenaAttributes(filter.attributes),
      state: sanitizeArenaState(filter.state)
    }))
}
function sanitizeArenaMenuShape(menu) {
  return {
    role: ARENA_MENU_ROLE_SET.has(menu?.role) ? menu.role : null,
    tag: ARENA_TAG_SET.has(menu?.tag) ? menu.tag : null,
    heading: safeArenaMenuLabel(typeof menu?.heading === "string" ? menu.heading : null),
    hasSearch: menu?.hasSearch === true,
    searchAttributes: menu?.hasSearch === true
      ? sanitizeArenaAttributes(menu.searchAttributes) : null,
    filters: sanitizeArenaFilters(menu?.filters),
    attributes: sanitizeArenaAttributes(menu?.attributes),
    state: sanitizeArenaState(menu?.state)
  }
}
function sanitizeArenaTriggers(triggers) {
  const vocabulary = /\b(?:model|models|mode|modality|chat|agent|direct|code|text|image|video|auto|router|max|search|select|picker|side-by-side)\b/i
  return (Array.isArray(triggers) ? triggers : []).slice(0, 24).map((trigger) => {
    const label = safeArenaLabel(typeof trigger?.label === "string" ? trigger.label : null)
    const keepLabel = label && !label.includes("[redacted]") &&
      (label.match(/[0-9]/g) ?? []).length < 7 &&
      (vocabulary.test(label) || /[0-9]/.test(label) ||
        ["Stop", "Generating...", "Ask followup", "Like", "Dislike",
          "Copy", "New Chat", "Send"].includes(label) ||
        /^[A-Za-z]+(?:-[A-Za-z0-9.]+)+$/.test(label))
    const kindByLabel = { "Chat": "mode", "Agent": "mode", "Auto": "modality",
      "Text": "modality", "Code": "modality", "Web Search": "modality",
      "Image": "modality", "Video": "modality", "Model": "model",
      "Max Router": "model", "MaxRouter": "model", "Search": "filter",
      "Stop": "stop", "Generating...": "generating",
      "Ask followup": "followup", "Like": "answer-action",
      "Dislike": "answer-action", "Copy": "answer-action",
      "New Chat": "new-chat", "Send": "send" }
    return {
      // Kind is recomputed from the exact label, never trusted.
      kind: keepLabel ? kindByLabel[label] ?? null : null,
      label: keepLabel ? label : null,
      tag: ARENA_TAG_SET.has(trigger?.tag) ? trigger.tag : null,
      role: ["button", "combobox", "listbox", "textbox", "tab", "menuitem",
        "option", "radio", "link"].includes(trigger?.role) ? trigger.role : null,
      hasPopup: ["menu", "listbox", "tree", "grid", "dialog", "true", "false"]
        .includes(trigger?.hasPopup) ? trigger.hasPopup : null,
      expanded: typeof trigger?.expanded === "boolean" ? trigger.expanded : null,
      disabled: trigger?.disabled === true,
      attributes: sanitizeArenaAttributes(trigger?.attributes),
      state: sanitizeArenaState(trigger?.state)
    }
  })
}
const ARENA_PHASE_COUNT_KEYS = Object.freeze([
  "composerControls", "followUpComposers", "sendControls", "stopControls",
  "newChatControls", "answerActions", "generatingMarkers", "termsDialogs",
  "dialogControls", "loginControls"
])
function sanitizeArenaPhaseCounts(counts) {
  const out = {}
  for (const key of ARENA_PHASE_COUNT_KEYS)
    out[key] = Number.isInteger(counts?.[key])
      ? Math.min(100000, Math.max(0, counts[key])) : 0
  return out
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
    role: ARENA_OPTION_ROLE_SET.has(option.role) ? option.role : null,
    disabled: option.disabled === true,
    selected: option.selected === true,
    locked: option.locked === true || flags.locked,
    upgrade: option.upgrade === true || flags.upgrade,
    attributes: sanitizeArenaAttributes(option.attributes),
    state: sanitizeArenaState(option.state)
  }
}

const ARENA_ATTRIBUTE_COUNT_KEYS = ["ariaSelected", "ariaChecked",
  "ariaPressed", "ariaDisabled", "ariaHaspopup", "ariaExpanded",
  "dataModelMarker", "ariaSetSize", "ariaPosInset"]
function sanitizeAttributeCounts(menus) {
  const counts = {}
  for (const key of ARENA_ATTRIBUTE_COUNT_KEYS) {
    let total = 0, seen = false
    for (const menu of menus) {
      const value = menu?.attributeCounts?.[key]
      if (Number.isInteger(value) && value >= 0 && value <= 10000) {
        total += value; seen = true
      }
    }
    if (seen) counts[key] = total
  }
  return counts
}
// Classification is recomputed from sanitized rows, never trusted
// from snapshot metadata: a forged "proven" claim proves nothing.
function sanitizeMenuClassification(menus, kind) {
  const states = menus.map((menu) => classifyArenaMenuCapture({
    role: menu?.role, label: menu?.label,
    attributeCounts: menu?.attributeCounts,
    options: Array.isArray(menu?.options) ? menu.options : []
  }))
  const proven = states.length > 0
    && states.every((entry) => entry.kind === kind && entry.state === "proven")
  return { kind, state: proven ? "proven" : "ambiguous" }
}

function sanitizeArenaMenus(menus, kind) {
  const counters = { redactedLabelCount: 0, droppedLabelCount: 0 }
  const matching = menus.filter((menu) => menu?.kind === kind)
  if (kind !== "model") {
    const truncated = matching.some((menu) => menu.truncated === true ||
      (Array.isArray(menu.options) && menu.options.length > 120) ||
      (Number.isInteger(menu.optionCount) && Array.isArray(menu.options) &&
        menu.optionCount > menu.options.length))
    const options = matching.flatMap((menu) =>
      (Array.isArray(menu.options) ? menu.options : []).slice(0, 120)
        .flatMap((option) => sanitizeArenaOption(option, counters) ?? []))
    const shapes = matching.slice(0, 8).map((menu) => ({
      kind, label: safeArenaMenuLabel(typeof menu.label === "string" ? menu.label : null),
      ...sanitizeArenaMenuShape(menu),
      optionCount: Number.isInteger(menu.optionCount)
        ? Math.min(Math.max(menu.optionCount, 0), 10000) : options.length,
      truncated: menu.truncated === true
    }))
    return matching.length ? { options, counters, truncated, shapes,
      classification: sanitizeMenuClassification(matching, kind),
      attributeCounts: sanitizeAttributeCounts(matching),
      filterLabels: [...new Set(matching.flatMap((menu) =>
        Array.isArray(menu.filterLabels) ? menu.filterLabels : [])
        .filter((label) => ARENA_FILTER_LABELS.has(label)))] } : null
  }
  const pickers = matching.slice(0, 8).map((menu, index) => {
    const rawMenuLabel = typeof menu.label === "string" ? menu.label : null
    const label = safeArenaMenuLabel(rawMenuLabel)
    if (rawMenuLabel && rawMenuLabel.trim() && (!label || label.includes("[redacted]"))) {
      counters.redactedLabelCount += 1
    }
    const rawOptions = Array.isArray(menu.options) ? menu.options : []
    const options = rawOptions.slice(0, 120)
      .flatMap((option) => sanitizeArenaOption(option, counters) ?? [])
    const declared = Number.isInteger(menu.optionCount)
      ? Math.min(Math.max(menu.optionCount, 0), 10000) : options.length
    // A declared total beyond the captured rows is a virtualized
    // window, however the snapshot labelled it: truncated, never
    // complete. windowTruncated marks truncation with no declared
    // total to reconcile a scroll union against.
    const truncated = menu.truncated === true || rawOptions.length > 120 ||
      declared > rawOptions.length || options.length < Math.min(rawOptions.length, 120)
    const shape = sanitizeArenaMenuShape(menu)
    const pickerFacts = sanitizePickerFacts(menu, options.length)
    if (!shape.filters.length && pickerFacts.filterSummary.labels.length)
      shape.filters = pickerFacts.filterSummary.labels.map((filterLabel) => ({
        label: filterLabel, role: null, disabled: false,
        selected: pickerFacts.filterSummary.activeLabels.includes(filterLabel),
        attributes: {}, state: sanitizeArenaState(null)
      }))
    return {
      pickerIndex: index,
      label,
      ...sanitizeArenaMenuShape(menu),
      classification: sanitizeMenuClassification([menu], "model"),
      attributeCounts: sanitizeAttributeCounts([menu]),
      filterLabels: [...new Set((Array.isArray(menu.filterLabels)
        ? menu.filterLabels : sanitizeArenaFilters(menu.filters)
          .map((filter) => filter.label))
        .filter((label) => ARENA_FILTER_LABELS.has(label)))],
      ...shape,
      hasSearch: shape.hasSearch || pickerFacts.search?.present === true,
      ...pickerFacts,
      optionCount: declared,
      declaredOptionCount: declared,
      captureWindowCount: 1,
      truncated,
      windowTruncated: truncated && declared <= rawOptions.length,
      options
    }
  })
  // Pickers beyond the reviewed cap are counted, never silently
  // dropped: their presence keeps the surface partial.
  return matching.length
    ? { pickers, counters, droppedPickerCount: Math.max(0, matching.length - 8) }
    : null
}

// Union two truncated scroll windows of the same picker (by index):
// rows are deduplicated by label with the newest state winning, and
// truncation clears only when a consistent declared total is fully
// covered by the union. A later complete capture replaces instead
// (see arenaModelInventory), so stale labels never survive it.
function mergeModelBuckets(current, bucket, capturedAt) {
  const pickers = current.pickers.map((picker) => ({ ...picker, options: [...picker.options] }))
  for (const incoming of bucket.pickers) {
    const existing = pickers[incoming.pickerIndex]
    if (!existing) { pickers.push({ ...incoming, options: [...incoming.options] }); continue }
    const byLabel = new Map(existing.options.map((option) => [arenaLabelKey(option.label), option]))
    for (const option of incoming.options) {
      const key = arenaLabelKey(option.label)
      if (byLabel.has(key)) Object.assign(byLabel.get(key), option)
      else { byLabel.set(key, option); existing.options.push(option) }
    }
    const declaredConsistent = existing.declaredOptionCount > 0 &&
      existing.declaredOptionCount === incoming.declaredOptionCount
    // Scroll windows captured under different search/filter states
    // are different subsets; their union is not one catalogue.
    const factsOf = (picker) => JSON.stringify([
      picker.search?.prefilled === true,
      [...(picker.filterSummary?.activeLabels || [])].sort()])
    if (existing.search && incoming.search && factsOf(existing) !== factsOf(incoming))
      existing.filterConflict = true
    existing.search = incoming.search ?? existing.search
    existing.filterSummary = incoming.filterSummary ?? existing.filterSummary
    existing.filterConflict = existing.filterConflict || incoming.filterConflict === true
    existing.identityAttributeNames = incoming.identityAttributeNames?.length
      ? incoming.identityAttributeNames : existing.identityAttributeNames
    existing.label = incoming.label ?? existing.label
    for (const key of ["role", "tag", "heading", "hasSearch", "searchAttributes", "filters", "attributes", "state"])
      if (incoming[key] !== undefined) existing[key] = incoming[key]
    existing.optionCount = Math.max(existing.optionCount, incoming.optionCount)
    existing.declaredOptionCount = existing.optionCount
    existing.captureWindowCount += incoming.captureWindowCount
    existing.windowTruncated = existing.windowTruncated || incoming.windowTruncated
    existing.truncated = existing.options.length < existing.declaredOptionCount ||
      (existing.windowTruncated &&
        !(declaredConsistent && existing.options.length >= existing.declaredOptionCount))
  }
  const droppedPickerCount = Math.max(
    current.droppedPickerCount ?? 0, bucket.droppedPickerCount ?? 0)
  if (droppedPickerCount > 0)
    for (const picker of pickers) picker.truncated = true
  return {
    pickers,
    droppedPickerCount,
    counters: {
      redactedLabelCount: current.counters.redactedLabelCount + bucket.counters.redactedLabelCount,
      droppedLabelCount: current.counters.droppedLabelCount + bucket.counters.droppedLabelCount
    },
    capturedAt
  }
}

const ARENA_EXPECTED_SELECTION = Object.freeze({
  text: { mode: "chat", modality: "text" },
  code: { mode: "chat", modality: "code" },
  // Side-by-Side records the Mode/Modality actually shown; neither is
  // assumed, but exactly one selected value on each axis is required.
  side: { mode: null, modality: null }
})
const ARENA_MODE_PREFIXES = ["chat", "agent"]
const ARENA_MODALITY_PREFIXES = ["web search", "text", "code", "auto", "image", "video"]
function selectedAxisValue(choices, prefixes) {
  const selected = choices.filter((choice) => choice.selected)
  if (selected.length !== 1) return null
  const label = selected[0].label.toLowerCase()
  return prefixes.find((prefix) => label.startsWith(prefix)) ?? null
}
function surfaceCompleteness(view, result) {
  if (!result.captured) {
    return { view, code: "ARENA_SURFACE_NOT_CAPTURED", complete: false, missing: [...ARENA_MENU_KINDS], truncated: false, ambiguous: false, filtered: false, mismatch: false, selectedMode: null, selectedModality: null, droppedModelPickerCount: 0 }
  }
  const missing = ARENA_MENU_KINDS.filter((kind) => !result.menuKindsObserved[kind])
  const droppedModelPickerCount = result.droppedModelPickerCount ?? 0
  const truncated = result.modelPickers.some((picker) => picker.truncated) ||
    droppedModelPickerCount > 0 || result.menuTruncated === true
  const ambiguous = result.counts.duplicateWithinPickerLabelCount > 0
    || result.modelPickers.some((picker) => picker.options.filter((option) => option.selected).length > 1)
  // A prefilled search, conflicting scroll-window filter states, or
  // filter chips whose single active chip is neither All nor this
  // surface's modality mean the captured rows are a filtered
  // subset, however many rows were captured. Absent facts (legacy
  // captures) are unknown and do not block; new captures always
  // record them.
  const expectedModality = ARENA_EXPECTED_SELECTION[view].modality
  const filtered = result.modelPickers.some((picker) => {
    if (picker.search?.prefilled || picker.filterConflict) return true
    const labels = picker.filterSummary?.labels || []
    if (!labels.length) return false
    const active = picker.filterSummary.activeLabels || []
    const modality = expectedModality ??
      selectedAxisValue(result.modalityChoices, ARENA_MODALITY_PREFIXES)
    return !(active.length === 1 &&
      (active[0] === "All" || active[0].toLowerCase() === modality))
  })
  // Identity is bound to the selected Mode/Modality actually shown:
  // a Text capture with Agent/Code selected (or no unique selection)
  // is a different surface, never a complete Text capture.
  const selectedMode = selectedAxisValue(result.modeChoices, ARENA_MODE_PREFIXES)
  const selectedModality = selectedAxisValue(result.modalityChoices, ARENA_MODALITY_PREFIXES)
  const expected = ARENA_EXPECTED_SELECTION[view]
  const mismatch = !missing.length && (!selectedMode || !selectedModality ||
    (expected.mode !== null && selectedMode !== expected.mode) ||
    (expected.modality !== null && selectedModality !== expected.modality))
  let code = "ARENA_SURFACE_COMPLETE"
  if (missing.length) code = "ARENA_SURFACE_PARTIAL_MISSING_MENUS"
  else if (truncated) code = "ARENA_SURFACE_PARTIAL_TRUNCATED_MODEL_MENU"
  else if (ambiguous) code = "ARENA_SURFACE_PARTIAL_AMBIGUOUS_MODEL_ROWS"
  else if (filtered) code = "ARENA_SURFACE_PARTIAL_FILTERED_MODEL_MENU"
  else if (mismatch) code = "ARENA_SURFACE_PARTIAL_MODE_MODALITY_MISMATCH"
  return { view, code, complete: code === "ARENA_SURFACE_COMPLETE", missing, truncated, ambiguous, filtered, mismatch, selectedMode, selectedModality, droppedModelPickerCount }
}

function guidanceFromInventory(inventory) {
  // A terminal stop ends guidance: never tell the owner to capture
  // more menus after a 403/429/challenge in the same session.
  if (inventory.stopCode) {
    if (inventory.stopCode === ARENA_STOP_CODES.termsGate) {
      return [{
        code: "ARENA_GUIDE_STOPPED", view: null, menu: null, command: "summary",
        instruction: `Stopped (Terms gate, ${inventory.stopCode}): a Terms dialog is your visible choice only. The inspector and driver never auto-accept Terms, click through, or resend around it. Decide yourself in the visible browser, then run summary and send it with maxrouter-bugs.jsonl.`
      }]
    }
    const status = inventory.stopCode.includes("403") ? "HTTP 403"
      : inventory.stopCode.includes("429") ? "HTTP 429"
      : inventory.stopCode.includes("401") ? "HTTP 401" : inventory.stopCode
    return [{
      code: "ARENA_GUIDE_STOPPED", view: null, menu: null, command: "summary",
      instruction: `Stopped (${status}, ${inventory.stopCode}): Continue with Google and the Arena menus were not reached in this session. The isolated browser window is preserved open until you quit with q; its temporary profile is removed on quit. Do not retry, reload, switch route/account/network, or bypass the stop in this session. Run summary, review the JSON, and send it with maxrouter-bugs.jsonl (the local bug monitor recorded this stage with no credentials, cookies or page content). A later attempt needs fresh owner authorization and normal manual access on the owner machine.`
    }]
  }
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
        instruction: `The ${ARENA_VIEW_NAMES[view]} model menu was truncated. Scroll it yourself in the browser to reveal more rows, then capture again; scroll windows are unioned until the declared total is covered. Do not select a model.`
      })
    } else if (surface.ambiguous) {
      steps.push({
        code: "ARENA_GUIDE_REVIEW_AMBIGUOUS_ROWS", view, menu: "model", command: `view ${view}`,
        instruction: `The ${ARENA_VIEW_NAMES[view]} model menu had duplicate labels inside one picker or multiple selected rows. Recapture with exactly one model menu open; duplicates across the two Side-by-Side pickers are expected.`
      })
    } else if (surface.filtered) {
      steps.push({
        code: "ARENA_GUIDE_CLEAR_PICKER_FILTER", view, menu: "model", command: `view ${view}`,
        instruction: `The ${ARENA_VIEW_NAMES[view]} model picker was captured filtered (search text present, or a filter chip other than All/${ARENA_VIEW_NAMES[view]} active). Clear the picker search yourself, set the filter to All or ${ARENA_VIEW_NAMES[view]}, open the Model menu again and capture; do not select a model.`
      })
    } else if (surface.mismatch) {
      steps.push({
        code: "ARENA_GUIDE_SET_MODE_MODALITY", view, menu: "mode", command: `view ${view}`,
        instruction: view === "side"
          ? `The Side-by-Side capture does not show exactly one selected Mode and one selected Modality. Record the Mode/Modality actually shown, open each menu yourself, and capture again; do not assume Chat + Text.`
          : `The ${ARENA_VIEW_NAMES[view]} capture does not show Chat mode with ${ARENA_VIEW_NAMES[view]} modality selected. Set Mode Chat and Modality ${ARENA_VIEW_NAMES[view]} yourself in the browser, then capture the menus again; do not select a model.`
      })
    }
  }
  if (!steps.length && inventory.authState === "signed-in"
      && inventory.scopeEvidence
      && !inventory.scopeEvidence.complete) {
    for (const view of ARENA_REQUIRED_VIEWS) {
      if (inventory.scopeEvidence.surfaces[view]?.complete) continue
      const missingScope = inventory.scopeEvidence.surfaces[view]?.missing ?? []
      if (view === "side"
        && (inventory.scopeEvidence.surfaces[view]?.scope?.reasons ?? [])
          .includes("side-by-side-mentions-unproven")) {
        steps.push({
          code: "ARENA_GUIDE_DECLARE_MENTIONS", view, menu: null,
          command: "mentions <label A> | <label B>",
          instruction: "Side-by-Side scope evidence needs the ordered @ pair: add the two models with @ yourself in the composer (do not send), then type: mentions <label A> | <label B> with the exact visible labels, and capture the Side-by-Side view again."
        })
        continue
      }
      steps.push({
        code: "ARENA_GUIDE_CAPTURE_SCOPE_EVIDENCE", view, menu: null,
        command: `view ${view}`,
        instruction: `Menus for ${ARENA_VIEW_NAMES[view]} are captured, but trigger/attribute/phase/scope evidence is incomplete (${missingScope.join(", ") || "scope unverified"}). On that view, with Mode/Modality/Model triggers visible and the picker open, capture again so roles, attribute presence, phase and route scope are recorded. Do not select a model or send anything.`
      })
    }
  }
  if (!steps.length && inventory.authState !== "signed-in") {
    steps.push({
      code: "ARENA_GUIDE_DECLARE_AUTH_STATE", view: null, menu: null, command: "signed-in",
      instruction: "Text, Code and Side-by-Side menus are captured, but owner-mapping evidence must be signed-in. If you signed in manually in this isolated browser, type signed-in to declare it (owner-declared, never verified from credentials); if this was a guest/anonymous capture, type guest and treat it as catalogue evidence only. Then run summary."
    })
  }
  if (!steps.length) {
    steps.push({
      code: "ARENA_GUIDE_SUMMARY_READY", view: null, menu: null, command: "summary",
      instruction: "Text, Code and Side-by-Side menus plus trigger/attribute/phase/scope evidence are complete with signed-in state declared. Run summary, review the JSON for anything personal before sharing it, send it with maxrouter-bugs.jsonl, then quit with q. This still enables no dispatch; a reviewed map change is separate."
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
 * later capture erasing an earlier menu. Truncated model captures are
 * scroll windows and are unioned per picker until their declared total
 * is covered; a newer complete model capture replaces the union instead
 * of merging stale labels. Older complete captures remain in history only.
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
      entry = { capturedAt: null, structure: null, structureAt: null,
        triggers: null, phase: null, phaseCounts: null, routeTemplate: null,
        scope: null,
        pageAt: null, kinds: { mode: null, modality: null, model: null } }
      latestByView.set(snapshot.view, entry)
    }
    if (snapshot.structure && typeof snapshot.structure === "object"
      && !Array.isArray(snapshot.structure)
      && (!entry.structure || replacesCapture(capturedAt, entry.structureAt)
        || (!capturedAt && !entry.structureAt))) {
      const bool = (value) => typeof value === "boolean" ? value : null
      entry.structure = {
        composer: bool(snapshot.structure.composer),
        send: bool(snapshot.structure.send),
        newChat: bool(snapshot.structure.newChat),
        picker: bool(snapshot.structure.picker)
      }
      entry.structureAt = capturedAt
    }
    // Latest page-level evidence (triggers / phase / route template)
    // rides with the newest capture for the view, sanitized to
    // allowlisted structure only.
    if (!entry.pageAt || replacesCapture(capturedAt, entry.pageAt)
      || (!capturedAt && !entry.pageAt)) {
      if (Array.isArray(snapshot.triggers)) entry.triggers = sanitizeArenaTriggers(snapshot.triggers)
      if (ARENA_PHASES.includes(snapshot.phase) || snapshot.phase === "picker-open")
        entry.phase = snapshot.phase
      else if (menus.length && !entry.phase) entry.phase = "menu-open"
      if (snapshot.phaseCounts && typeof snapshot.phaseCounts === "object")
        entry.phaseCounts = sanitizeArenaPhaseCounts(snapshot.phaseCounts)
      if (ARENA_ROUTE_TEMPLATES.includes(snapshot.routeTemplate))
        entry.routeTemplate = snapshot.routeTemplate
      // HEAD scope evidence (path/filter/ordered mentions), sanitized
      // to closed shapes; routeTemplate is the fallback path.
      const rawScope = snapshot.scope && typeof snapshot.scope === "object"
        && !Array.isArray(snapshot.scope) ? snapshot.scope : null
      const scopePath = ARENA_ROUTE_TEMPLATES.includes(rawScope?.path)
        ? rawScope.path : entry.routeTemplate
      entry.scope = {
        path: scopePath ?? null,
        filter: ARENA_FILTER_LABELS.has(rawScope?.filter) ? rawScope.filter : null,
        mentions: (Array.isArray(rawScope?.mentions) ? rawScope.mentions : [])
          .slice(0, 8).map((mention) =>
            safeArenaLabel(typeof mention === "string" ? mention : null))
          .filter((mention) => mention && !mention.includes("[redacted]"))
      }
      entry.pageAt = capturedAt
    }
    if (capturedAt && replacesCapture(capturedAt, entry.capturedAt)) entry.capturedAt = capturedAt
    for (const kind of ARENA_MENU_KINDS) {
      const bucket = sanitizeArenaMenus(menus, kind)
      if (!bucket) continue
      const current = entry.kinds[kind]
      if (!current || replacesCapture(capturedAt, current.capturedAt)
        || (!capturedAt && !current.capturedAt)) {
        // Truncated model window: union with the windows already
        // captured for this view. Complete model capture: replace,
        // so a label that disappeared is never presented as current.
        const bucketComplete = kind === "model" &&
          !(bucket.droppedPickerCount > 0) &&
          bucket.pickers.every((picker) => !picker.truncated)
        entry.kinds[kind] = kind === "model" && current && !bucketComplete
          ? mergeModelBuckets(current, bucket, capturedAt ?? current.capturedAt)
          : { ...bucket, capturedAt }
      }
    }
    const modelMenus = menus.filter((menu) => menu?.kind === "model")
    history.push({
      view: snapshot.view,
      capturedAt,
      modelPickerCount: modelMenus.length,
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
    const distinctLabels = new Set(modelRows.map((row) => arenaLabelKey(row.label)))
    const duplicateCounts = new Map()
    for (const picker of modelPickers) {
      const perPicker = new Map()
      for (const row of picker.options) {
        const key = arenaLabelKey(row.label)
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
      menuTruncated: entry?.kinds.mode?.truncated === true ||
        entry?.kinds.modality?.truncated === true,
      modelPickerCount: modelPickers.length,
      modelPickerCountObserved: modelPickers.length +
        (entry?.kinds.model?.droppedPickerCount ?? 0),
      droppedModelPickerCount: entry?.kinds.model?.droppedPickerCount ?? 0,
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
      scope: null,
      structure: entry?.structure ?? null,
      routeTemplate: entry?.routeTemplate ?? null,
      phase: entry?.phase ?? "unknown",
      phaseCounts: entry?.phaseCounts ?? null,
      triggers: entry?.triggers ?? [],
      triggerCount: entry?.triggers?.length ?? 0,
      menus: [
        ...(entry?.kinds.mode?.shapes ?? []),
        ...(entry?.kinds.modality?.shapes ?? []),
        ...modelPickers.map((picker) => ({
          kind: "model", label: picker.label, role: picker.role ?? null,
          tag: picker.tag ?? null, heading: picker.heading ?? null,
          hasSearch: picker.hasSearch === true,
          searchAttributes: picker.searchAttributes ?? null,
          filters: picker.filters ?? [],
          search: picker.search ?? null,
          filterSummary: picker.filterSummary ?? { labels: [], activeLabels: [] },
          identityAttributeNames: picker.identityAttributeNames ?? [],
          filterConflict: picker.filterConflict === true,
          attributes: picker.attributes ?? {},
          state: picker.state ?? sanitizeArenaState(null),
          optionCount: picker.optionCount, truncated: picker.truncated
        }))
      ],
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
      const key = arenaLabelKey(option.label)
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
      if (/^max[\s_-]?router(?:\s*\(router\))?$/i.test(option.label.trim()))
        maxRouterRows.push({ view, ...option })
    }
  }
  const viewsOf = (rows) => [...new Set(rows.map((row) => row.view))]
  const maxSuffixLabels = latestUniqueModelLabels
    .filter((row) => /[a-z0-9][\s_-]+max(?=$|[\s,;:)\].])/i.test(row.label))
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
  // Scope evidence: trigger kinds, menu classification/attribute
  // presence, capture phase and verified route scope per surface.
  // Menu completeness alone never proves owner-mapping readiness.
  const authState = ["signed-in", "guest"].includes(options.authState)
    ? options.authState : "unknown"
  const scopeSurfaces = {}
  for (const view of ARENA_REQUIRED_VIEWS) {
    const result = byView[view]
    const entry = latestByView.get(view)
    const selectedMode = surfaces[view].selectedMode
    const selectedModality = surfaces[view].selectedModality
    const scope = verifyArenaCaptureScope({
      view, path: entry?.scope?.path ?? null,
      mode: selectedMode ? selectedMode[0].toUpperCase() + selectedMode.slice(1) : null,
      modality: selectedModality === "web search" ? "Web Search"
        : selectedModality
          ? selectedModality[0].toUpperCase() + selectedModality.slice(1) : null,
      filter: entry?.scope?.filter ?? null,
      authState, mentions: entry?.scope?.mentions ?? []
    })
    result.scope = scope
    const triggerKinds = new Set(result.triggers.map((t) => t.kind))
    const missing = []
    for (const kind of ["mode", "modality", "model"])
      if (!triggerKinds.has(kind)) missing.push(`${kind}-trigger`)
    const classifications = [
      entry?.kinds.mode?.classification,
      entry?.kinds.modality?.classification,
      ...(result.modelPickers.map((picker) => picker.classification))
    ]
    if (!classifications.length
        || classifications.some((entry2) => entry2?.state !== "proven"))
      missing.push("menu-classification")
    const attributeSeen = [entry?.kinds.mode?.attributeCounts,
      entry?.kinds.modality?.attributeCounts,
      ...result.modelPickers.map((picker) => picker.attributeCounts)]
      .some((counts) => counts && Object.keys(counts).length)
    if (!attributeSeen) missing.push("attribute-counts")
    if (!["picker-open", "menu-open"].includes(result.phase))
      missing.push("capture-phase")
    if (!scope.ok) missing.push("scope-verification")
    scopeSurfaces[view] = { view, complete: missing.length === 0,
      missing, scope }
  }
  const scopeEvidence = {
    complete: ARENA_REQUIRED_VIEWS.every((view) => scopeSurfaces[view].complete),
    surfaces: scopeSurfaces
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
    format: "maxrouter-arena-model-inventory-v1",
    site: "arena",
    generatedAt: new Date().toISOString(),
    source: "visible-ui-menu-labels",
    scope: "Latest capture per surface and menu kind, with truncated model scroll windows unioned per picker until their declared total is covered. Labels are not backend IDs, entitlement guarantees or proof of chat readiness.",
    stopCode: Object.values(ARENA_STOP_CODES).includes(options.stopCode) ? options.stopCode : null,
    // Owner-declared only: the inspector never reads credentials or
    // account identity to prove sign-in. Anonymous captures are
    // catalogue evidence, never owner-mapping evidence.
    authState: ["signed-in", "guest"].includes(options.authState) ? options.authState : "unknown",
    ownerMappingReady: false,
    capturedSurfaceCount: latestByView.size,
    distinctModelLabelCount: latestUniqueModelLabels.length,
    completeness,
    scopeEvidence,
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
  inventory.ownerMappingReady = completeness.complete
    && scopeEvidence.complete
    && inventory.authState === "signed-in" && !inventory.stopCode
  inventory.guidance = guidanceFromInventory(inventory)
  return inventory
}

export function arenaInspectionCommand(answer) {
  // Owner-declared Side-by-Side @ mentions keep their exact label
  // casing: `mentions <label A> | <label B>`. Same provenance model
  // as the signed-in declaration; validated before they attach.
  const mentionsMatch = answer.trim().match(/^mentions\s+(.+)$/i)
  if (mentionsMatch) {
    const mentions = mentionsMatch[1].split("|").map((part) => part.trim())
    return { action: "declare-mentions", mentions }
  }
  const value = answer.trim().toLowerCase()
  if (value === "q") return { action: "close" }
  if (value === "summary") return { action: "summary" }
  if (value === "clear") return { action: "clear" }
  if (value === "guide") return { action: "guide" }
  if (value === "signed-in") return { action: "declare-auth", authState: "signed-in" }
  if (value === "guest") return { action: "declare-auth", authState: "guest" }
  if (value === "stop") return { action: "stop", stopCode: ARENA_STOP_CODES.ownerRequested }
  if (value === "terms" || value === "stop terms") {
    return { action: "stop", stopCode: ARENA_STOP_CODES.termsGate }
  }
  if (value === "challenge" || value === "stop challenge") {
    return { action: "stop", stopCode: ARENA_STOP_CODES.challengeReported }
  }
  if (!value || value === "capture") return { action: "capture", seconds: 0 }
  if (/^(?:[1-9]|[12][0-9]|30)$/.test(value)) return { action: "capture", seconds: Number(value) }
  // Runbook scope only: Text, Code and Side-by-Side. Image/Video/
  // Search routes previously returned HTTP 429 and are excluded, and
  // Home/Direct/Agent are not capture surfaces in this runbook.
  const match = value.match(/^view (text|side|code)$/)
  if (match) return { action: "view", view: match[1] }
  return null
}

// One navigation attempt per surface per session (runbook): a repeat
// view command is refused without navigating, never a retry.
export function arenaViewNavigationDecision(visitedViews, view) {
  if (!ARENA_REQUIRED_VIEWS.includes(view))
    return Object.freeze({ allowed: false, code: "ARENA_VIEW_OUT_OF_SCOPE" })
  const visited = visitedViews instanceof Set ? visitedViews
    : new Set(Array.isArray(visitedViews) ? visitedViews : [])
  return visited.has(view)
    ? Object.freeze({ allowed: false, code: "ARENA_VIEW_ALREADY_VISITED" })
    : Object.freeze({ allowed: true, code: null })
}

export async function captureArenaMenuSnapshot(page, { mentions = [] } = {}) {
  const site = siteById("arena")
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_ARENA_ORIGIN_REQUIRED")
  // A Cloudflare/CAPTCHA interstitial is a coded stop, never an empty
  // menu capture the owner is told to retry. Structural probe only;
  // the challenge is never clicked, solved or bypassed.
  if (await hasVisibleChallenge(page).catch(() => true)) {
    const error = new Error("BROWSER_CAPTCHA_REQUIRED: a CAPTCHA/bot check is showing; stop this session, do not bypass or retry it")
    Object.defineProperties(error, {
      code: { value: "BROWSER_CAPTCHA_REQUIRED" },
      challengeWaiting: { value: true }
    })
    throw error
  }
  const menus = await page.locator(ARENA_MENU_SELECTOR).evaluateAll(arenaMenuMetadata)
  const triggers = await Promise.resolve()
    .then(() => page.locator(ARENA_TRIGGER_SELECTOR).evaluateAll(arenaTriggerMetadata))
    .catch(() => [])
  const phaseEvidence = await Promise.resolve()
    .then(() => page.locator(ARENA_PHASE_SELECTOR).evaluateAll(arenaPhaseMetadata))
    .catch(() => null)
  const structure = await observeAuthenticatedSession(page).catch(() => null)
  const phaseCounts = sanitizeArenaPhaseCounts(
    phaseEvidence && typeof phaseEvidence === "object" ? phaseEvidence.counts : null)
  // Terms/generating outrank an open menu: a first-send Terms gate or
  // a busy turn is the phase the owner must act on, never automated.
  const rawPhase = ARENA_PHASES.includes(phaseEvidence?.phase) ? phaseEvidence.phase : "unknown"
  const phase = ["terms-gate", "generating"].includes(rawPhase) ? rawPhase
    : menus.length ? "menu-open" : rawPhase
  const view = arenaViewForUrl(page.url())
  const routeTemplate = arenaRouteTemplate(page.url())
  const selectedFilter = menus.flatMap((menu) =>
    Array.isArray(menu?.filters) ? menu.filters : [])
    .find((filter) => filter?.selected === true)?.label ?? null
  return {
    format: "maxrouter-arena-menu-snapshot-v1",
    site: "arena",
    view,
    routeTemplate,
    phase,
    phaseCounts,
    dispatchCount: 0,
    capturedAt: new Date().toISOString(),
    menuCount: menus.length,
    scope: { path: ARENA_VIEWS[view] ?? routeTemplate,
      filter: ARENA_FILTER_LABELS.has(selectedFilter) ? selectedFilter : null,
      // Owner-declared @ pair, attached only to a Side-by-Side
      // capture; without this the side scope could never verify.
      mentions: view === "side" && Array.isArray(mentions) ? mentions : [],
      ...(view === "side" && mentions?.length
        ? { mentionsProvenance: "owner-declared" } : {}) },
    challenge: false,
    structure: structure ? {
      composer: structure.composer === true, send: structure.send === true,
      newChat: structure.newChat === true, picker: structure.picker === true
    } : null,
    triggers: sanitizeArenaTriggers(Array.isArray(triggers) ? triggers : []),
    menus
  }
}

export async function runArenaMenuInspection() {
  // One inspector run is one user action: every stage particle
  // (including runtime browser-launch) shares one flowKey.
  return withBugFlow(newBugFlowKey(), () => runArenaMenuInspectionInner())
}
async function runArenaMenuInspectionInner() {
  const site = siteById("arena")
  const profile = newProfileId()
  const terminal = createInterface({ input: stdin, output: stdout })
  let runtime
  const captures = []
  let declaredMentions = []
  let authState = "unknown"
  let stoppedCode = null
  const printSummary = (stopCode = stoppedCode) =>
    console.log(JSON.stringify(arenaModelInventory(captures, { stopCode, authState }), null, 2))
  // Every inspector stage records route template + phase + counts
  // with dispatchCount pinned to 0 (arenaInspectorBugRecord): the
  // bug file alone must show where capture stopped and that nothing
  // was ever dispatched.
  const recordBug = async (record) => {
    try {
      return await appendBugRecord("arena", arenaInspectorBugRecord({
        authPath: "inspector", host: { kind: "cli" },
        counts: { captures: captures.length }, ...record,
        counts: { captures: captures.length, ...(record.counts ?? {}) }
      }))
    } catch { return null }
  }
  const countsForReport = (report) => ({
    menus: report.menus.length,
    modeOptions: report.menus.filter((menu) => menu.kind === "mode")
      .reduce((total, menu) => total + menu.options.length, 0),
    modalityOptions: report.menus.filter((menu) => menu.kind === "modality")
      .reduce((total, menu) => total + menu.options.length, 0),
    modelOptions: report.menus.filter((menu) => menu.kind === "model")
      .reduce((total, menu) => total + menu.options.length, 0),
    modelPickers: report.menus.filter((menu) => menu.kind === "model").length,
    filters: report.menus.reduce((total, menu) => total +
      (Array.isArray(menu.filters) ? menu.filters.length
        : menu.filterSummary?.labels?.length ?? menu.filters?.labels?.length ?? 0), 0),
    triggers: report.triggers?.length ?? 0,
    selectedModels: report.menus.filter((menu) => menu.kind === "model")
      .reduce((total, menu) => total + menu.options.filter((option) => option.selected).length, 0),
    ...(report.phaseCounts ?? {})
  })
  const sectionForView = (view) => view === "side" ? "side-by-side"
    : ["text", "code"].includes(view) ? view : null
  // Terminal stop: record the exact stage in maxrouter-bugs.jsonl, print
  // stop-only guidance + summary, and preserve the isolated window
  // open until the owner quits with q (temporary profile is removed
  // on quit). No further navigation or capture is accepted.
  const enterStop = async (stopCode, step, extra = {}) => {
    stoppedCode = stopCode
    await recordBug({ step, outcome: "stopped", code: stopCode,
      googleReached: false, windowState: "open-preserved",
      profileState: "preserved", ...extra })
    for (const guidanceStep of arenaModelInventory(captures, { stopCode, authState }).guidance)
      console.log(`${guidanceStep.code}: ${guidanceStep.instruction}`)
    console.log(`Bug monitor: ${bugMonitorPath("arena")} (send maxrouter-bugs.jsonl complete with the summary; no credentials, cookies or page content are recorded). Type summary to reprint, q to close the preserved window.`)
    printSummary(stopCode)
  }
  try {
    runtime = new BrowserRuntime("arena", optionsForSite("arena"))
    const context = await runtime.context(profile, { create: true })
    const page = context.pages()[0] || await context.newPage()
    let initial
    const initialStarted = Date.now()
    try {
      initial = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    } catch {
      console.log(`${ARENA_STOP_CODES.navigationFailed}: stop here; no retry was attempted.`)
      await enterStop(ARENA_STOP_CODES.navigationFailed, "inspector-open",
        { routeTemplate: "/", phase: "unknown", durationMs: Date.now() - initialStarted })
    }
    console.log("Temporary isolated Arena browser opened. You may sign in manually if you choose; never type passwords or cookie values into this terminal.")
    console.log("The inspector reads labels only from visible Mode/Modality/Model menus (including a unified search+filter picker), plus popup-trigger structure, attribute presence, route template and lifecycle phase. It never clicks a control, selects a model, sends a message, uploads a file, accepts Terms, or reads chat content, cookies, local storage, network payloads, search text or raw model IDs.")
    console.log("Your temporary browser profile is removed when you quit. Do not use this profile for private long-term chats.")
    console.log(`Initial navigation HTTP status: ${initial?.status() ?? "unknown"}`)
    const initialStop = arenaStopCodeForHttpStatus(initial?.status())
    if (initialStop) {
      console.log(`${initialStop}: access stop; no retry or alternate route was attempted.`)
      await enterStop(initialStop, "inspector-open",
        { routeTemplate: arenaRouteTemplate(page.url()), phase: "unknown",
          durationMs: Date.now() - initialStarted, httpStatus: initial?.status() ?? null })
    } else if (!stoppedCode) {
      await recordBug({ step: "inspector-open", outcome: "observed", code: null,
        routeTemplate: arenaRouteTemplate(page.url()), phase: "unknown",
        httpStatus: initial?.status() ?? null, windowState: "open-preserved",
        profileState: "preserved", durationMs: Date.now() - initialStarted })
      console.log("Guided capture: for Text, Code and Side-by-Side, open the Mode menu yourself and capture, then the Modality menu, then the Model menu (scroll it yourself if it is long; never select anything). Type guide any time for the next step. After manual sign-in type signed-in to declare it (or guest for an anonymous capture).")
    }
    console.log("Commands: Enter/capture = inspect the menu you opened manually; view text|code|side = open that fixed Arena view once per session (Image/Video/Search and other views are out of runbook scope); signed-in|guest = declare auth state; mentions <label A> | <label B> = declare the two Side-by-Side @ labels you added; guide = next guided step; summary = structured redacted summary JSON; clear = reset captures; 1-30 = delayed capture; challenge = stop and report a challenge; terms = stop and report a Terms dialog (your choice only, never auto-accepted); stop = stop; q = close.")
    console.log("Any HTTP 401/403/429, other access error or challenge is a terminal stop with an explicit stop code: no retry, alternate route or bypass. The Image/Video/Search routes returned HTTP 429 in earlier anonymous CI research.")
    let snapshot = 0
    const visitedViews = new Set()
    while (true) {
      const answer = await terminal.question("Arena menu inspector> ")
      const command = arenaInspectionCommand(answer)
      if (!command) {
        console.log("Use Enter, capture, view <known-view>, signed-in, guest, guide, summary, clear, challenge, stop, a delay from 1 to 30, or q.")
        continue
      }
      if (command.action === "close") break
      if (stoppedCode && !["summary", "guide", "stop"].includes(command.action)) {
        console.log(`${stoppedCode}: session is stopped; no navigation, capture or retry is accepted. Type summary to reprint or q to close the preserved window.`)
        continue
      }
      if (command.action === "stop") {
        console.log(`${command.stopCode}: inspection stopped; no retry or bypass was attempted.`)
        if (!stoppedCode) await enterStop(command.stopCode, "inspector-capture",
          { challenge: command.stopCode === ARENA_STOP_CODES.challengeReported })
        continue
      }
      if (command.action === "declare-mentions") {
        const verdict = validateArenaSideBySideMentions(command.mentions)
        if (!verdict.ok) {
          console.log(`${verdict.code}: declare exactly two distinct visible @ labels as: mentions <label A> | <label B>. Nothing was recorded.`)
          continue
        }
        declaredMentions = verdict.mentions.map((mention) => mention.label)
        console.log("Side-by-Side @ mentions declared (owner-declared, count 2); they attach to the next Side-by-Side capture. Dispatch stays disabled.")
        continue
      }
      if (command.action === "declare-auth") {
        authState = command.authState
        console.log(`Auth state declared: ${authState} (owner-declared; no credential or account identity was read).`)
        continue
      }
      if (command.action === "guide") {
        for (const step of arenaModelInventory(captures, { stopCode: stoppedCode, authState }).guidance) {
          console.log(`${step.code}${step.command ? ` (${step.command})` : ""}: ${step.instruction}`)
        }
        continue
      }
      if (command.action === "summary") {
        const lastCapture = captures.at(-1)
        await recordBug({ step: "inspector-summary",
          outcome: stoppedCode ? "stopped" : "observed", code: stoppedCode,
          routeTemplate: lastCapture?.routeTemplate ?? arenaRouteTemplate(page.url()),
          phase: lastCapture?.phase ?? "unknown",
          counts: lastCapture ? countsForReport(lastCapture) : {},
          windowState: "open-preserved", profileState: "preserved" })
        printSummary()
        continue
      }
      if (command.action === "clear") {
        captures.length = 0
        declaredMentions = []
        snapshot = 0
        console.log("Arena captures cleared.")
        continue
      }
      if (command.action === "view") {
        const decision = arenaViewNavigationDecision(visitedViews, command.view)
        if (!decision.allowed) {
          console.log(`${decision.code}: view ${command.view} was not navigated again; one navigation attempt per surface per session, no retry.`)
          continue
        }
        visitedViews.add(command.view)
        const target = new URL(ARENA_VIEWS[command.view], site.url)
        if (target.origin !== new URL(site.url).origin || target.search || target.hash) {
          console.log("BROWSER_ARENA_ROUTE_REFUSED")
          continue
        }
        let response
        const viewStarted = Date.now()
        try {
          response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 35_000 })
        } catch {
          console.log(`${ARENA_STOP_CODES.navigationFailed}: stop here; no retry was attempted.`)
          await enterStop(ARENA_STOP_CODES.navigationFailed, "inspector-view",
            { section: sectionForView(command.view), routeTemplate: ARENA_VIEWS[command.view],
              phase: "unknown", durationMs: Date.now() - viewStarted })
          continue
        }
        console.log(`View ${command.view}; HTTP status: ${response?.status() ?? "unknown"}. Open the desired menu manually, then press Enter to capture.`)
        const stopCode = arenaStopCodeForHttpStatus(response?.status())
        if (stopCode) {
          console.log(`${stopCode}: access stop; no retry or alternate route was attempted.`)
          await enterStop(stopCode, "inspector-view",
            { section: sectionForView(command.view), routeTemplate: ARENA_VIEWS[command.view],
              phase: "unknown",
              httpStatus: response?.status() ?? null, durationMs: Date.now() - viewStarted })
          continue
        }
        await recordBug({ step: "inspector-view", section: sectionForView(command.view),
          routeTemplate: arenaRouteTemplate(page.url()), phase: "unknown",
          outcome: "observed", code: null, httpStatus: response?.status() ?? null,
          windowState: "open-preserved", profileState: "preserved",
          durationMs: Date.now() - viewStarted })
        continue
      }
      if (command.seconds) {
        console.log(`Capture in ${command.seconds} seconds. Open the desired menu in the browser now; no controls will be clicked by the inspector.`)
        await delay(command.seconds * 1000)
      }
      let report
      const captureStarted = Date.now()
      try {
        report = await captureArenaMenuSnapshot(page,
          { mentions: declaredMentions })
      } catch (error) {
        const code = String(error?.message || "").split(":")[0]
        if (code === "BROWSER_ARENA_ORIGIN_REQUIRED") {
          // Expected while the owner is still on a manual sign-in page: this
          // is guidance, not a terminal stop, and nothing was read.
          await recordBug({ step: "inspector-capture", outcome: "not-reached",
            routeTemplate: "/other", phase: "unknown",
            code, googleReached: null, windowState: "open-preserved",
            profileState: "preserved", durationMs: Date.now() - captureStarted })
          console.log("ARENA_CAPTURE_MANUAL_SIGN_IN_REQUIRED: finish signing in manually in the browser (Continue with Google only if Arena offers it), return to arena.ai, open a menu, then capture. Nothing was read from the sign-in page.")
          continue
        }
        if (code === "BROWSER_CAPTCHA_REQUIRED") {
          console.log("BROWSER_CAPTCHA_REQUIRED: a CAPTCHA/bot check is showing; stop this session. It is never solved or bypassed automatically.")
          await enterStop(ARENA_STOP_CODES.challengeReported, "inspector-capture",
            { routeTemplate: arenaRouteTemplate(page.url()), phase: "unknown",
              challenge: true, durationMs: Date.now() - captureStarted })
          continue
        }
        console.log(`${ARENA_STOP_CODES.captureFailed}: stop; no raw page data was exported and no retry was attempted.`)
        await enterStop(ARENA_STOP_CODES.captureFailed, "inspector-capture",
          { routeTemplate: arenaRouteTemplate(page.url()), phase: "unknown",
            durationMs: Date.now() - captureStarted })
        continue
      }
      captures.push(report)
      await recordBug({ step: "inspector-capture", section: sectionForView(report.view),
        routeTemplate: report.routeTemplate, phase: report.phase,
        counts: countsForReport(report),
        outcome: "observed", code: null, challenge: false,
        route: report.view, phase: report.phase,
        counts: { menuCount: report.menuCount,
          optionCount: report.menus.reduce((total, menu) =>
            total + (menu.options?.length ?? 0), 0),
          selectedCount: report.menus.reduce((total, menu) =>
            total + (menu.options ?? []).filter((o) => o.selected).length, 0),
          triggerCount: report.triggers?.length ?? 0,
          mentionCount: report.scope?.mentions?.length ?? 0,
          unknownMenuCount: report.menus
            .filter((menu) => menu.kind === "unknown").length },
        observed: report.structure, windowState: "open-preserved",
        profileState: "preserved", durationMs: Date.now() - captureStarted })
      const inventory = arenaModelInventory(captures, { authState })
      console.log(JSON.stringify({
        snapshot: ++snapshot,
        view: report.view,
        capturedAt: report.capturedAt,
        menuCount: report.menuCount,
        routeTemplate: report.routeTemplate,
        phase: report.phase,
        triggerCount: report.triggers.length,
        dispatchCount: 0,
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
    // Cleanup failure is a failure: it must not exit 0.
    try { await runtime?.dispose() } catch { console.error("BROWSER_RUNTIME_CLEANUP_PENDING"); process.exitCode = 1 }
    try { await removeProfile("arena", profile) } catch { console.error("BROWSER_PROFILE_CLEANUP_FAILED: remove the temporary profile from the plugin's local browser directory after closing Chrome."); process.exitCode = 1 }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (stdin.isTTY && process.argv.length === 2) await runArenaMenuInspection()
  else { console.error("Run in an interactive local terminal: npm run inspect:arena"); process.exitCode = 1 }
}
