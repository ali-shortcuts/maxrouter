import { test, expect } from "bun:test"
import {
  ARENA_MENU_SELECTOR, ARENA_OPTION_SELECTOR, ARENA_TRIGGER_SELECTOR,
  ARENA_PHASE_SELECTOR, arenaMenuMetadata, arenaTriggerMetadata,
  arenaPhaseMetadata, arenaRouteTemplate, arenaInspectorBugRecord,
  arenaModelInventory, captureArenaMenuSnapshot
} from "../../bin/inspect-arena-menus.mjs"
import { sanitizedBugRecord } from "../../src/browser/bug-monitor.mjs"

// Selector-aware fake DOM: enough for the inspector's structural queries.
function matchesPart(node, part) {
  const trimmed = part.trim()
  const tag = trimmed.match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0]?.toLowerCase()
  if (tag && node.tagName.toLowerCase() !== tag) return false
  for (const [, name, value] of trimmed.matchAll(/\[([a-zA-Z-]+)(?:="([^"]*)")?\]/g)) {
    const actual = node.getAttribute(name)
    if (actual === null || actual === undefined) return false
    if (value !== undefined && actual !== value) return false
  }
  return true
}
function node(tagName, attrs = {}, textContent = "", children = []) {
  const element = {
    tagName: tagName.toUpperCase(), textContent, disabled: attrs.disabled === true,
    children, parentElement: null,
    getAttribute: (name) => attrs[name] ?? null,
    getClientRects: () => [{}], matches: () => false,
    querySelectorAll: (selector) => {
      const parts = selector.split(",")
      const found = []
      const walk = (current) => {
        for (const child of current.children) {
          if (parts.some((part) => matchesPart(child, part))) found.push(child)
          walk(child)
        }
      }
      walk(element)
      return found
    }
  }
  children.forEach((child) => { child.parentElement = element })
  return element
}
const SECRET = "synthetic-raw-id-1234567890"

test("inspector menu discovery covers ARIA container/option roles beyond dialog/listbox/menu", () => {
  for (const role of ["dialog", "alertdialog", "listbox", "menu", "tree", "grid", "radiogroup", "tablist"])
    expect(ARENA_MENU_SELECTOR).toContain(`[role="${role}"]`)
  for (const role of ["option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "tab", "treeitem"])
    expect(ARENA_OPTION_SELECTOR).toContain(`[role="${role}"]`)

  // Mode as a radiogroup of radios: checked semantics survive, role is kept.
  const mode = node("div", { role: "radiogroup", "aria-label": "Mode" }, "", [
    node("div", { role: "radio", "aria-checked": "true" }, "Chat"),
    node("div", { role: "radio", "aria-checked": "false" }, "Agent")
  ])
  // Modality as a tablist of tabs (signed-in axis, exact labels).
  const modality = node("div", { role: "tablist", "aria-label": "Modality" }, "", [
    "Auto", "Text", "Code", "Web Search", "Image", "Video"
  ].map((label) => node("button", { role: "tab", "aria-selected": label === "Text" ? "true" : "false" }, label)))
  // Model picker as a tree of treeitems carrying raw ids that must not leak.
  const model = node("div", { role: "tree", "aria-label": "Text Models" }, "", [
    node("div", { role: "treeitem", "data-model-id": SECRET, "aria-selected": "true" }, "Max Router"),
    node("div", { role: "treeitem", "data-value": SECRET }, "gemini-3.8-flash-high")
  ])
  const result = arenaMenuMetadata([mode, modality, model])
  expect(result.map((menu) => [menu.kind, menu.role])).toEqual([
    ["mode", "radiogroup"], ["modality", "tablist"], ["model", "tree"]
  ])
  expect(result[0].options[0]).toMatchObject({ label: "Chat", role: "radio", selected: true })
  expect(result[0].options[0].state).toMatchObject({ ariaChecked: "true", ariaSelected: null })
  expect(result[1].options.map((option) => option.label))
    .toEqual(["Auto", "Text", "Code", "Web Search", "Image", "Video"])
  expect(result[1].options[1]).toMatchObject({ role: "tab", selected: true })
  expect(result[2].options.map((option) => option.label)).toEqual(["Max Router", "gemini-3.8-flash-high"])
  expect(result[2].options[0].attributes).toMatchObject({ "data-model-id": true, "data-value": false })
  expect(JSON.stringify(result)).not.toContain(SECRET)

  // A plain account menu is never guessed into a model/mode/modality menu.
  const account = node("div", { role: "menu" }, "", [
    node("button", {}, "Profile"), node("button", {}, "Settings"), node("button", {}, "Log out")
  ])
  expect(arenaMenuMetadata([account])).toEqual([])
})

test("unified search+filter picker is a model picker, never a modality menu", () => {
  const picker = node("div", { role: "dialog", "data-state": "open" }, "", [
    node("input", { type: "search", placeholder: "Search models", value: SECRET }),
    node("button", { "aria-pressed": "true" }, "Text"),
    node("button", { "aria-pressed": "false" }, "Code"),
    node("button", { "aria-pressed": "false" }, "Image"),
    node("button", { "aria-pressed": "false" }, "Search"),
    node("button", { "aria-pressed": "true", "data-value": SECRET }, "Max Router"),
    node("button", {}, "gemini-3.8-flash-high"),
    node("button", { disabled: true }, "kimi-k3.1-pro-max"),
    node("button", { "aria-label": "Close" }, "")
  ])
  const [menu] = arenaMenuMetadata([picker])
  expect(menu.kind).toBe("model")
  expect(menu.hasSearch).toBe(true)
  expect(menu.filters).toEqual([
    expect.objectContaining({ label: "Text", selected: true }),
    expect.objectContaining({ label: "Code", selected: false }),
    expect.objectContaining({ label: "Image", selected: false }),
    expect.objectContaining({ label: "Search", selected: false })
  ])
  // Filter chips and chrome are not model rows; plain-button model rows are kept.
  expect(menu.options.map((option) => option.label))
    .toEqual(["Max Router", "gemini-3.8-flash-high", "kimi-k3.1-pro-max"])
  expect(menu.options[0]).toMatchObject({ role: "button", selected: true })
  expect(menu.attributes).toMatchObject({ "data-state": true, "aria-label": false })
  expect(menu.state).toMatchObject({ dataState: "open" })
  expect(JSON.stringify(menu)).not.toContain(SECRET)

  // Nested dialog > listbox for the same picker is one menu, keeping search.
  const inner = node("div", { role: "listbox", "aria-label": "Text Models" }, "", [
    node("div", { role: "option", "aria-selected": "true" }, "Max Router"),
    node("div", { role: "option" }, "gemini-3.8-flash-high")
  ])
  const outer = node("div", { role: "dialog" }, "", [
    node("input", { role: "searchbox", "aria-label": "Search models" }),
    node("button", { "aria-pressed": "true" }, "Text"),
    node("button", { "aria-pressed": "false" }, "Code"),
    inner
  ])
  const nested = arenaMenuMetadata([outer, inner])
  expect(nested).toHaveLength(1)
  expect(nested[0]).toMatchObject({ kind: "model", hasSearch: true })
  expect(nested[0].options.map((option) => option.label)).toEqual(["Max Router", "gemini-3.8-flash-high"])
})

test("trigger capture records popup/expanded/attribute presence without raw ids or person names", () => {
  expect(ARENA_TRIGGER_SELECTOR).toContain("aria-haspopup")
  const triggers = arenaTriggerMetadata([
    node("button", {
      "aria-haspopup": "listbox", "aria-expanded": "true",
      "aria-controls": SECRET, "data-state": "open"
    }, "Max Router"),
    node("button", { "aria-haspopup": "menu", "aria-expanded": "false" }, "Chat"),
    node("button", { "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Private Owner Name" }, ""),
    node("button", { type: "submit" }, "Send")
  ])
  expect(triggers).toHaveLength(3)
  expect(triggers[0]).toMatchObject({
    label: "Max Router", tag: "button", hasPopup: "listbox", expanded: true,
    attributes: { "aria-haspopup": true, "aria-expanded": true, "aria-controls": true, "data-state": true }
  })
  expect(triggers[0].state).toMatchObject({ dataState: "open" })
  expect(triggers[1]).toMatchObject({ label: "Chat", hasPopup: "menu", expanded: false })
  // Account trigger structure is evidence; its person-name label is not exported.
  expect(triggers[2].label).toBeNull()
  expect(JSON.stringify(triggers)).not.toContain(SECRET)
  expect(JSON.stringify(triggers)).not.toContain("Private Owner Name")
})

test("phase capture distinguishes terms gate, generating, completed and idle without page text", () => {
  expect(ARENA_PHASE_SELECTOR).toContain("button")
  const terms = arenaPhaseMetadata([
    node("div", { role: "dialog", "aria-label": "Terms" }, "Terms of use private text", [
      node("button", {}, "Accept"), node("button", {}, "Decline")
    ]),
    node("textarea", { placeholder: "Ask anything" })
  ])
  expect(terms.phase).toBe("terms-gate")
  expect(terms.counts).toMatchObject({ termsDialogs: 1, composerControls: 1 })
  expect(JSON.stringify(terms)).not.toContain("private text")

  const generating = arenaPhaseMetadata([
    node("div", { role: "status" }, "Generating..."),
    node("button", { "aria-label": "Stop" }, ""),
    node("textarea", { placeholder: "Ask followup" })
  ])
  expect(generating.phase).toBe("generating")
  expect(generating.counts).toMatchObject({ stopControls: 1, generatingMarkers: 1 })

  const completed = arenaPhaseMetadata([
    node("button", { "aria-label": "Like" }), node("button", { "aria-label": "Dislike" }),
    node("button", { "aria-label": "Copy" }), node("button", {}, "New Chat"),
    node("textarea", { placeholder: "Ask followup" }),
    node("button", { type: "submit", "aria-label": "Send" })
  ])
  expect(completed.phase).toBe("completed")
  expect(completed.counts).toMatchObject({
    answerActions: 3, newChatControls: 1, sendControls: 1, followUpComposers: 1
  })

  const idle = arenaPhaseMetadata([node("textarea", { placeholder: "Ask anything" })])
  expect(idle.phase).toBe("idle")
  expect(arenaPhaseMetadata([]).phase).toBe("unknown")
})

test("route templates keep known Arena routes and replace conversation ids", () => {
  expect(arenaRouteTemplate("https://arena.ai/text")).toBe("/text")
  expect(arenaRouteTemplate("https://arena.ai/text/direct/")).toBe("/text/direct")
  expect(arenaRouteTemplate("https://arena.ai/side-by-side")).toBe("/side-by-side")
  expect(arenaRouteTemplate(`https://arena.ai/c/${SECRET}?x=${SECRET}`)).toBe("/c/:id")
  expect(arenaRouteTemplate(`https://arena.ai/chat/${SECRET}`)).toBe("/chat/:id")
  expect(arenaRouteTemplate("https://arena.ai/settings/profile")).toBe("/other")
  expect(arenaRouteTemplate("not a url")).toBe("/other")
})

test("bug records carry route template, phase, counts and inspector dispatchCount zero", () => {
  const record = arenaInspectorBugRecord({
    step: "inspector-capture", view: "text", routeTemplate: "/text",
    phase: "menu-open", dispatchCount: 7,
    counts: { menus: 1, modelPickers: 1, modelOptions: 20, triggers: 3, filters: 4, secretCount: 9 }
  })
  expect(record.dispatchCount).toBe(0)
  const event = sanitizedBugRecord("arena", record)
  expect(event.detail).toMatchObject({ routeTemplate: "/text", phase: "menu-open" })
  expect(event.counts).toMatchObject({
    dispatchCount: 0, menus: 1, modelPickers: 1, modelOptions: 20, triggers: 3, filters: 4
  })
  expect(event.counts.secretCount).toBeUndefined()

  // Raw routes / free-text phases never survive sanitization.
  const forged = sanitizedBugRecord("arena", {
    step: "inspector-capture", outcome: "observed", dispatchCount: 0,
    routeTemplate: `/c/${SECRET}`, phase: SECRET,
    counts: { menus: 999999999, modelOptions: -3 }
  })
  expect(forged.detail.routeTemplate).toBeUndefined()
  expect(forged.detail.phase).toBeUndefined()
  expect(forged.counts.menus).toBeLessThanOrEqual(100000)
  expect(JSON.stringify(forged)).not.toContain(SECRET)

  // Different phase/count captures do not dedupe-collapse into one record.
  const a = sanitizedBugRecord("arena", arenaInspectorBugRecord({
    step: "inspector-capture", view: "text", routeTemplate: "/text", phase: "idle",
    counts: { menus: 0 } }))
  const b = sanitizedBugRecord("arena", arenaInspectorBugRecord({
    step: "inspector-capture", view: "text", routeTemplate: "/text", phase: "menu-open",
    counts: { menus: 1 } }))
  expect(a.detail.fingerprint).not.toBe(b.detail.fingerprint)
})

test("inventory preserves sanitized trigger/phase/route/menu structure per view", () => {
  const inventory = arenaModelInventory([{
    site: "arena", view: "text", capturedAt: "2026-12-20T10:00:00Z",
    routeTemplate: "/text", phase: "menu-open",
    triggers: [
      { label: "Max Router", tag: "button", role: null, hasPopup: "listbox", expanded: true,
        disabled: false, attributes: { "aria-controls": true, "data-secret": true },
        state: { dataState: "open" } },
      { label: "Private Owner Name", tag: "button", hasPopup: SECRET, expanded: "yes" }
    ],
    phaseCounts: { stopControls: 0, sendControls: 1, composerControls: 1, answerActions: 0 },
    menus: [{
      kind: "model", role: "dialog", tag: "div", label: "Text Models",
      hasSearch: true, optionCount: 1, truncated: false,
      filters: [{ label: "Text", role: "button", selected: true, disabled: false },
        { label: SECRET, role: "button", selected: false, disabled: false }],
      attributes: { "data-state": true }, state: { dataState: "open" },
      options: [{ label: "Max Router", role: "button", disabled: false, selected: true,
        attributes: { "data-value": true }, state: { ariaPressed: "true" } }]
    }]
  }])
  const view = inventory.byView.text
  expect(view.routeTemplate).toBe("/text")
  expect(view.phase).toBe("menu-open")
  expect(view.triggers[0]).toMatchObject({ label: "Max Router", hasPopup: "listbox", expanded: true })
  expect(view.triggers[0].attributes).toEqual({ "aria-controls": true })
  expect(view.triggers[1]).toMatchObject({ label: null, hasPopup: null, expanded: null })
  expect(view.modelPickers[0]).toMatchObject({ role: "dialog", hasSearch: true })
  expect(view.modelPickers[0].filters).toEqual([
    expect.objectContaining({ label: "Text", selected: true })])
  expect(view.modelPickers[0].options[0]).toMatchObject({
    label: "Max Router", attributes: { "data-value": true }, state: { ariaPressed: "true" } })
  expect(JSON.stringify(inventory)).not.toContain(SECRET)
  expect(JSON.stringify(inventory)).not.toContain("Private Owner Name")
})

test("snapshot capture includes menus, triggers, phase, route template and zero dispatch", async () => {
  const menu = node("div", { role: "dialog" }, "", [
    node("input", { type: "search", placeholder: "Search models" }),
    node("button", { "aria-pressed": "true" }, "Text"),
    node("button", { "aria-pressed": "false" }, "Code"),
    node("button", { "aria-selected": "true" }, "Max Router")
  ])
  const trigger = node("button", { "aria-haspopup": "listbox", "aria-expanded": "true" }, "Max Router")
  const composer = node("textarea", { placeholder: "Ask anything" })
  const page = {
    url: () => "https://arena.ai/text",
    evaluate: async () => false,
    locator: (selector) => ({
      evaluateAll: async (fn) => {
        if (selector === ARENA_MENU_SELECTOR) return fn([menu])
        if (selector === ARENA_TRIGGER_SELECTOR) return fn([trigger])
        if (selector === ARENA_PHASE_SELECTOR) return fn([composer])
        return []
      },
      filter: () => ({ count: async () => 0 })
    })
  }
  const snap = await captureArenaMenuSnapshot(page)
  expect(snap).toMatchObject({
    view: "text", routeTemplate: "/text", phase: "menu-open",
    menuCount: 1, dispatchCount: 0
  })
  expect(snap.menus[0]).toMatchObject({ kind: "model", hasSearch: true })
  expect(snap.triggers).toHaveLength(1)
  expect(snap.phaseCounts).toMatchObject({ composerControls: 1 })
})
