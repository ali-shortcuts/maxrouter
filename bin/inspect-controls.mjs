#!/usr/bin/env node
// This file can also be copied alone into bin/ of the 6.0.1 source checkout.
import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { optionsForSite } from "../src/browser/config.mjs"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { newProfileId, removeProfile } from "../src/browser/profiles.mjs"
import { formatCliError } from "../src/browser/cli-errors.mjs"

// Exact known UI labels are reduced to constant hints. Never export raw labels:
// buttons in a sidebar can contain a user's name or conversation title.
export const ACTION_LABELS = Object.freeze({
  send: ["send", "send message", "send prompt", "submit", "submit message", "\u0627\u0631\u0633\u0627\u0644", "\u0627\u0631\u0633\u0627\u0644 \u067e\u06cc\u0627\u0645"],
  newChat: ["new chat", "start new chat", "start a new chat", "new conversation", "\u06af\u0641\u062a\u06af\u0648\u06cc \u062c\u062f\u06cc\u062f", "\u06af\u0641\u062a\u200c\u0648\u06af\u0648\u06cc \u062c\u062f\u06cc\u062f"],
  model: ["model", "models", "select model", "select a model", "choose model", "choose a model", "change model", "\u0627\u0646\u062a\u062e\u0627\u0628 \u0645\u062f\u0644"],
  stop: ["stop", "stop generating", "stop generation", "stop response", "\u062a\u0648\u0642\u0641", "\u062a\u0648\u0642\u0641 \u062a\u0648\u0644\u06cc\u062f"],
  copy: ["copy", "copy response", "copy message", "\u06a9\u067e\u06cc", "\u06a9\u067e\u06cc \u067e\u0627\u0633\u062e"],
  // DeepSeek Chat reviewed labels (2026-12-21): toggles are styling-only,
  // done row carries Read aloud + Usage cost; hints only, never raw text.
  deepThinkToggle: ["deepthink"],
  searchToggle: ["search"],
  readAloud: ["read aloud"],
  usageCost: ["usage cost"],
  messageDeepSeek: ["message deepseek"]
})
export const CONTROL_SELECTOR = 'input[type="radio"], label, [tabindex], textarea, [contenteditable="true"], button, select, [role="button"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="listbox"], [role="menu"], [role="radio"], [role="combobox"]'

// Must be self-contained: Playwright serializes this function into the page.
export function controlMetadata(nodes, settings) {
  const labels = settings.labels ?? settings
  const roles = new Set(["button", "option", "menuitem", "menuitemradio", "radio", "combobox", "tab", "textbox", "switch", "menuitemcheckbox", "listbox", "menu"])
  const popups = new Set(["true", "false", "menu", "listbox", "tree", "grid", "dialog"])
  const normalize = (text) => String(text || "").replace(/\s+/g, " ").trim().toLowerCase()
  const pathOf = (node) => {
    let current = node
    const parts = [], shadowSegments = []
    for (let depth = 0; current && depth < 64; depth++) {
      const tag = current.tagName?.toLowerCase()
      if (!tag || !/^[a-z][a-z0-9-]*$/.test(tag)) return { path: null, pathStatus: "unsupported-element" }
      const parent = current.parentElement || current.parentNode
      const siblings = parent?.children ? [...parent.children].filter((sibling) => sibling.tagName === current.tagName) : [current]
      parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(current) + 1})`)
      if (tag === "html") {
        const segments = [parts.join(" > "), ...shadowSegments]
        return { path: segments.length === 1 ? segments[0] : segments.map((segment) => `css=${segment}`).join(" >> "), pathStatus: "complete" }
      }
      if (current.parentElement) current = current.parentElement
      else {
        const root = current.getRootNode?.()
        if (root?.host) {
          shadowSegments.unshift(parts.join(" > "))
          parts.length = 0
          current = root.host
        } else return { path: null, pathStatus: node.isConnected === false ? "detached" : "unsupported-root" }
      }
    }
    return { path: null, pathStatus: "depth-limit" }
  }
  const controls = nodes.slice(0, 500).map((node, index) => {
    const candidates = [node.getAttribute("aria-label"), node.getAttribute("title")]
    // Text is used locally ONLY for exact constant-label matching. It is never
    // included in output. Avoid reading large sidebar/conversation containers.
    if (node.tagName === "BUTTON" || node.getAttribute("role") === "button") {
      if ((node.textContent || "").length <= 100) candidates.push(node.textContent)
    }
    const normalized = candidates.filter((text) => typeof text === "string" && text.length <= 100).map(normalize)
    const hints = Object.entries(labels).filter(([, choices]) => choices.some((choice) => normalized.includes(normalize(choice)))).map(([hint]) => hint)
    const role = node.getAttribute("role")
    const popup = node.getAttribute("aria-haspopup")
    const root = node.getRootNode?.()
    const style = node.ownerDocument?.defaultView?.getComputedStyle(node)
    const row = { index: index + 1, tag: node.tagName.toLowerCase(), ...pathOf(node), hints,
      connected: typeof node.isConnected === "boolean" ? node.isConnected : undefined,
      rootKind: root?.host ? "shadow" : root?.nodeType === 9 ? "document" : "unknown",
      visible: !!node.getClientRects().length && !["hidden", "collapse"].includes(style?.visibility),
      disabled: !!node.disabled || !!node.matches?.(":disabled") || node.getAttribute("aria-disabled") === "true" }
    if (node.tagName === "INPUT" && node.getAttribute("type") === "radio") row.checked = !!node.checked
    if (roles.has(role)) row.role = role
    if (popups.has(popup)) row.popup = popup
    for (const name of ["expanded", "selected", "checked", "pressed", "busy"]) {
      const value = node.getAttribute(`aria-${name}`)
      if (["true", "false", "mixed"].includes(value)) row[name] = value
    }
    return row
  })
  if (settings.envelope) return { controls, documentFocused: typeof document !== "undefined" && document.hasFocus() }
  return controls
}

// Only an empty line, q, or an integer from 1 to 30 is a command.
export function inspectionCommand(answer) {
  const text = answer.trim().toLowerCase()
  if (text === "q") return { close: true }
  if (!text) return { seconds: 0 }
  if (/^(?:[1-9]|[12][0-9]|30)$/.test(text)) return { seconds: Number(text) }
  return null
}

export async function captureControls(page, site, seconds = 0) {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 30) throw new Error("INVALID_CAPTURE_DELAY")
  if (seconds) await delay(seconds * 1000)
  // Check AFTER the wait: never inspect a Google/login/unrelated tab.
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
  // Reading metadata must not bring the terminal or page to the foreground,
  // click a trigger, press keys, or otherwise dismiss a focus-sensitive menu.
  return page.locator(CONTROL_SELECTOR).evaluateAll(controlMetadata, { labels: ACTION_LABELS, envelope: true })
}

export async function runInspection(siteId) {
  let site, runtime
  const profile = newProfileId()
  const terminal = createInterface({ input: stdin, output: stdout })
  try {
    site = siteById(siteId)
    runtime = new BrowserRuntime(siteId, optionsForSite(siteId))
    const context = await runtime.context(profile, { create: true })
    const page = context.pages()[0] || await context.newPage()
    await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    console.log("Temporary browser. Do not sign in or enter real messages. No clicks or messages are automated. No cookies, values, raw labels, IDs, classes or chat text are exported.")
    console.log("For focus-sensitive menus: type 10 and Enter here, then switch to the browser and open the model menu. Stay in the browser until capture finishes; return here after 10 seconds. No menu is opened/clicked by the tool.")
    console.log("First show the empty composer. After the first report, open the model menu on the site and take another report. Reports contain structural paths and fixed action hints only, NOT a verified chat map.")
    let snapshot = 0
    while (true) {
      const answer = await terminal.question("Enter = report now; 1-30 = delayed report; q = close: ")
      const command = inspectionCommand(answer)
      if (!command) { console.log("Use Enter, q, or a whole number from 1 to 30."); continue }
      if (command.close) break
      if (command.seconds) console.log(`Capture in ${command.seconds} seconds. Switch to the browser, open the menu, and stay there until the delay has passed.`)
      try {
        const report = await captureControls(page, site, command.seconds)
        console.log(JSON.stringify({ format: "maxrouter-controls-v2", site: site.id, snapshot: ++snapshot, structuralPathsOnly: true, ...report }, null, 2))
      } catch (error) {
        if (error.message !== "BROWSER_LOGIN_REQUIRED") throw error
        console.log("BROWSER_LOGIN_REQUIRED: return to the original site before inspecting.")
      }
    }
  } catch (error) {
    console.error(`${formatCliError(error, {
      fallbackCode: "BROWSER_INSPECTION_FAILED",
      generic: "check local desktop, browser installation and site access."
    })} No credential output was produced.`)
    process.exitCode = 1
  } finally {
    terminal.close()
    // Profile removal must run even if dispose throws: the temporary
    // profile may hold a session the user was told not to create.
    // Cleanup failure is a failure: it must not exit 0.
    try { await runtime?.dispose() }
    catch { console.error("BROWSER_RUNTIME_CLEANUP_PENDING"); process.exitCode = 1 }
    if (site) await removeProfile(siteId, profile).catch(() => {
      console.error("BROWSER_PROFILE_CLEANUP_FAILED: remove the temporary profile from the plugin's local browser directory after closing Chrome.")
      process.exitCode = 1
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (stdin.isTTY && process.argv[2] && process.argv.length === 3) await runInspection(process.argv[2])
  else { console.error("Run from an interactive local terminal: node bin/inspect-controls.mjs duckai"); process.exitCode = 1 }
}
