#!/usr/bin/env node
// Local, read-only Arena menu inspection. It never clicks, selects, submits,
// exports credentials/cookies, or reads chat-message content.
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
export const ARENA_MENU_SELECTOR = '[role="dialog"], [role="listbox"], [role="menu"]'
export const ARENA_OPTION_SELECTOR = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, option'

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

function safeArenaToken(token) {
  if (!token) return false
  if (token.includes("://") || token.includes("@")) return true
  const hex = token.replaceAll("-", "")
  return hex.length >= 24 && [...hex].every((character) => "0123456789abcdefABCDEF".includes(character))
}

export function safeArenaLabel(value) {
  const normalized = normalizeArenaLabel(value)
  if (!normalized || normalized.length > 500) return null
  const tokens = normalized.split(" ").map((token) => safeArenaToken(token) ? "[redacted]" : token)
  return tokens.join(" ").slice(0, 160) || null
}

export function arenaMenuMetadata(containers) {
  // This function is serialized into the page context by Playwright; keep all
  // constants and helpers local so no Node/module closure is required there.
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
    if (text.includes("://") || text.includes("@")) return "[redacted]"
    const parts = text.split(" ").map((token) => {
      const hex = token.replaceAll("-", "")
      return hex.length >= 24 && [...hex].every((character) => "0123456789abcdefABCDEF".includes(character))
        ? "[redacted]" : token
    })
    return parts.join(" ").slice(0, 160) || null
  }
  const visible = (node) => !!node.getClientRects?.().length && node.getAttribute("aria-hidden") !== "true"
  const disabled = (node) => !!node.disabled || !!node.matches?.(":disabled") || node.getAttribute("aria-disabled") === "true"
  const containersOut = []
  for (const container of containers.slice(0, 40)) {
    if (!visible(container)) continue
    const controls = [...container.querySelectorAll(optionSelector)].slice(0, 250)
    const raw = controls.filter(visible).map((node) => {
      const role = node.getAttribute("role")
      const aria = clean(node.getAttribute("aria-label"))
      const title = clean(node.getAttribute("title"))
      const text = clean(node.textContent)
      const label = aria || text || title
      return {
        label,
        role: ["option", "menuitem", "menuitemradio", "radio", "button"].includes(role) ? role
          : node.tagName === "OPTION" ? "option" : node.tagName === "BUTTON" ? "button" : null,
        disabled: disabled(node),
        selected: ["true", "mixed"].includes(node.getAttribute("aria-selected")) ||
          ["true", "mixed"].includes(node.getAttribute("aria-checked")) ||
          ["true", "mixed"].includes(node.getAttribute("aria-pressed")),
        hasModelMarker: !!(node.getAttribute("data-model-id") || node.getAttribute("data-value"))
      }
    }).filter((row) => row.label)
    const labels = raw.map((row) => row.label.toLowerCase())
    const accessible = clean(container.getAttribute("aria-label"))
    const hasModelMarker = raw.some((row) => row.hasModelMarker)
    let kind = null
    if (hasModelMarker || /model|suggestions/i.test(accessible || "")) kind = "model"
    else if (labels.some((label) => label.startsWith("chat")) && labels.some((label) => label.startsWith("agent"))) kind = "mode"
    else if (labels.some((label) => ["image", "web search", "code", "text", "auto", "video"].some((prefix) => label.startsWith(prefix)))) kind = "modality"
    if (!kind) continue
    const options = raw.filter((row) => {
      if (kind === "model") return row.hasModelMarker || ["option", "menuitemradio", "radio"].includes(row.role)
      if (kind === "mode") return row.role === "option" || row.role === "menuitem" || row.role === "button"
      return row.role === "button" || row.role === "option" || row.role === "menuitem"
    }).slice(0, 120).map(({ hasModelMarker: _marker, ...row }) => row)
    if (!options.length) continue
    containersOut.push({
      kind,
      role: ["dialog", "listbox", "menu"].includes(container.getAttribute("role")) ? container.getAttribute("role") : null,
      label: accessible,
      optionCount: options.length,
      truncated: raw.length > 120,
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

/**
 * Build an account-local inventory from manually opened, visible Arena menus.
 * Only the latest capture for each surface contributes to the current union;
 * older captures remain in history so changing catalogues are not conflated.
 */
export function arenaModelInventory(snapshots) {
  const latest = new Map()
  const history = []
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    if (!snapshot || snapshot.site !== "arena" || !Object.hasOwn(ARENA_VIEWS, snapshot.view)) continue
    const menus = Array.isArray(snapshot.menus) ? snapshot.menus : []
    const optionsOf = (kind) => menus.filter((menu) => menu?.kind === kind).flatMap((menu) =>
      (Array.isArray(menu.options) ? menu.options : []).slice(0, 120).flatMap((option) => {
        const label = safeArenaLabel(option?.label)
        if (!label) return []
        return [{
          label,
          role: typeof option.role === "string" ? option.role : null,
          disabled: option.disabled === true,
          selected: option.selected === true
        }]
      }))
    const modelPickers = menus.filter((menu) => menu?.kind === "model").slice(0, 8).map((menu, index) => ({
      pickerIndex: index,
      label: safeArenaLabel(menu.label),
      optionCount: Number.isInteger(menu.optionCount) ? menu.optionCount : (Array.isArray(menu.options) ? menu.options.length : 0),
      truncated: menu.truncated === true,
      options: (Array.isArray(menu.options) ? menu.options : []).slice(0, 120).flatMap((option) => {
        const label = safeArenaLabel(option?.label)
        if (!label) return []
        return [{
          label,
          role: typeof option.role === "string" ? option.role : null,
          disabled: option.disabled === true,
          selected: option.selected === true
        }]
      })
    }))
    const view = {
      path: ARENA_VIEWS[snapshot.view],
      capturedAt: typeof snapshot.capturedAt === "string" ? snapshot.capturedAt : null,
      modeChoices: optionsOf("mode"),
      modalityChoices: optionsOf("modality"),
      modelPickerCount: modelPickers.length,
      modelPickers,
      status: modelPickers.length ? "model-picker-observed" : "no-model-picker-observed"
    }
    const previous = latest.get(snapshot.view)
    const capturedMs = Date.parse(view.capturedAt ?? "")
    const previousMs = Date.parse(previous?.capturedAt ?? "")
    // Captures can be replayed/imported out of order in tests or future
    // persisted reports. Prefer actual capture time; use insertion order
    // only when neither snapshot has a parseable timestamp.
    if (!previous
      || Number.isFinite(capturedMs) && (!Number.isFinite(previousMs) || capturedMs >= previousMs)
      || !Number.isFinite(capturedMs) && !Number.isFinite(previousMs)) {
      latest.set(snapshot.view, view)
    }
    history.push({
      view: snapshot.view,
      capturedAt: view.capturedAt,
      modelPickerCount: view.modelPickerCount,
      modelOptionCount: modelPickers.reduce((total, picker) => total + picker.options.length, 0)
    })
  }

  const byView = {}
  for (const [view, path] of Object.entries(ARENA_VIEWS)) {
    byView[view] = latest.get(view) ?? {
      path, capturedAt: null, modeChoices: [], modalityChoices: [],
      modelPickerCount: 0, modelPickers: [], status: "not-captured"
    }
  }

  const labels = new Map()
  for (const [view, result] of Object.entries(byView)) {
    for (const picker of result.modelPickers) for (const option of picker.options) {
      const key = option.label.toLowerCase()
      let row = labels.get(key)
      if (!row) {
        row = { label: option.label, views: [], enabledInObservedMenu: false, selectedInObservedMenu: false }
        labels.set(key, row)
      }
      if (!row.views.includes(view)) row.views.push(view)
      if (!option.disabled) row.enabledInObservedMenu = true
      if (option.selected) row.selectedInObservedMenu = true
    }
  }

  const latestUniqueModelLabels = [...labels.values()].sort((a, b) => a.label.localeCompare(b.label))
  return {
    format: "multiverse-arena-model-inventory-v1",
    site: "arena",
    generatedAt: new Date().toISOString(),
    source: "visible-ui-menu-labels",
    scope: "Latest capture per surface only. Labels are not backend IDs, entitlement guarantees or proof of chat readiness.",
    capturedSurfaceCount: [...latest.keys()].length,
    distinctModelLabelCount: latestUniqueModelLabels.length,
    captureHistory: history,
    byView,
    latestUniqueModelLabels
  }
}

export function arenaInspectionCommand(answer) {
  const value = answer.trim().toLowerCase()
  if (value === "q") return { action: "close" }
  if (value === "summary") return { action: "summary" }
  if (value === "clear") return { action: "clear" }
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
  try {
    runtime = new BrowserRuntime("arena", optionsForSite("arena"))
    const context = await runtime.context(profile, { create: true })
    const page = context.pages()[0] || await context.newPage()
    const initial = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    console.log("Temporary isolated Arena browser opened. You may sign in manually if you choose; never type passwords or cookie values into this terminal.")
    console.log("The inspector reads labels only from visible Mode/Modality/Model menus. It never clicks a control, selects a model, sends a message, uploads a file, or reads chat content, cookies, local storage, network payloads or raw model IDs.")
    console.log("Your temporary browser profile is removed when you quit. Do not use this profile for private long-term chats.")
    console.log(`Initial navigation HTTP status: ${initial?.status() ?? "unknown"}`)
    console.log("Commands: Enter/capture = inspect the menu you opened manually; view direct|text|side|agent|code|image|video|search = open that fixed Arena view once; summary = combine the latest capture per view; clear = reset captures; 1-30 = delayed capture; q = close.")
    console.log("The Image/Video/Search routes returned HTTP 429 in earlier anonymous CI research. A local attempt is one navigation only; stop on 429/challenge and do not retry or bypass it.")
    let snapshot = 0
    const captures = []
    while (true) {
      const answer = await terminal.question("Arena menu inspector> ")
      const command = arenaInspectionCommand(answer)
      if (!command) {
        console.log("Use Enter, capture, view <known-view>, a delay from 1 to 30, or q.")
        continue
      }
      if (command.action === "close") break
      if (command.action === "summary") {
        console.log(JSON.stringify(arenaModelInventory(captures), null, 2))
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
        try {
          const response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 35_000 })
          console.log(`View ${command.view}; HTTP status: ${response?.status() ?? "unknown"}. Open the desired menu manually, then press Enter to capture.`)
          if (response && response.status() >= 400) console.log("Access stop: no retry or alternate route was attempted.")
        } catch {
          console.log("BROWSER_ARENA_NAVIGATION_FAILED: stop here; no retry was attempted.")
        }
        continue
      }
      if (command.seconds) {
        console.log(`Capture in ${command.seconds} seconds. Open the desired menu in the browser now; no controls will be clicked by the inspector.`)
        await delay(command.seconds * 1000)
      }
      try {
        const report = await captureArenaMenuSnapshot(page)
        captures.push(report)
        console.log(JSON.stringify({ ...report, snapshot: ++snapshot, inventory: arenaModelInventory(captures) }, null, 2))
        if (!report.menuCount) console.log("No recognized Mode/Modality/Model menu is open. Open one manually and capture again.")
      } catch (error) {
        const code = String(error?.message || "").split(":")[0]
        console.log(code === "BROWSER_ARENA_ORIGIN_REQUIRED"
          ? "BROWSER_ARENA_ORIGIN_REQUIRED: return to arena.ai before capture."
          : "BROWSER_ARENA_CAPTURE_FAILED: stop; no raw page data was exported.")
      }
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
