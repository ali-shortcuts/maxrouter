// Wave8-3 Arena-style picker discovery robustness. Stub DOM only:
// no live Arena, no dispatch. Fixtures model the observed Arena
// catalogue shape (22 Text / 19 Code labels, MaxRouter first) plus
// adversarial virtualization, locking, filtering and scoping.
import { test, expect } from "bun:test"
import { siteById, selectorMap, mergeSelectorMaps, mappingReport, classifyArenaPickerLabel, evaluateArenaCandidateMapping, ARENA_CANDIDATE_EVIDENCE } from "../../src/browser/sites.mjs"
import { assessCatalogueCompleteness } from "../../src/browser/model-identity.mjs"
import {
  discoverUIModels, selectModel, probePickerWindow, collectPickerRows,
  clampPickerCollectBounds, PICKER_COLLECT_BOUNDS
} from "../../src/browser/ui.mjs"
import { createArenaSimulator } from "../fixtures/arena-simulator.mjs"
import { collectArenaPicker, resolveArenaPickerIdentity } from "../../src/browser/arena-switcher.mjs"

const arena = siteById("arena")
const FAST = { pickerCollect: { settleMs: 2, stabilityMs: 2, maxSteps: 64, maxMs: 10_000 } }
const TEXT = { scope: { mode: "Chat", modality: "Text" } }
const CODE = { scope: { mode: "Chat", modality: "Code" } }

// --- Minimal fake DOM -------------------------------------------------------
class FakeNode {
  constructor(tag, { attrs = {}, text = "", style = {}, rect = null } = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.ownText = text
    this.children = []
    this.parentElement = null
    this.__explicitStyle = { ...style }
    this.__style = { overflowY: "visible", display: "block", visibility: "visible", opacity: "1", pointerEvents: "auto", ...style }
    this.__rect = rect || { width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }
    this.scrollHeight = 0
    this.clientHeight = 0
    this._scrollTop = 0
    this.value = attrs.value ?? ""
    this.isContentEditable = attrs.contenteditable === "true"
  }
  get scrollTop() { return this._scrollTop }
  set scrollTop(next) {
    const clamped = Math.max(0, Math.min(next, Math.max(0, this.scrollHeight - this.clientHeight)))
    this._scrollTop = clamped
    this.onScrollTop?.(clamped)
  }
  get innerText() {
    return [this.ownText, ...this.children.map((child) => child.innerText)].filter(Boolean).join("\n")
  }
  get textContent() { return this.innerText }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node) } return this }
  replaceChildren(...nodes) { this.children = []; return this.append(...nodes) }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]) }
  contains(node) { return node === this || this.descendants().includes(node) }
  getAttribute(name) { return name in this.attrs ? String(this.attrs[name]) : null }
  hasAttribute(name) { return name in this.attrs }
  setAttribute(name, value) { this.attrs[name] = value }
  getBoundingClientRect() { return this.__rect }
  getRootNode() { return {} }
  matches(selector) {
    return selector.split(",").some((part) => {
      part = part.trim()
      if (part === "*") return true
      if (part === ":disabled") return "disabled" in this.attrs
      if (part.startsWith("#")) return this.attrs.id === part.slice(1)
      const attr = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(part)
      if (attr) return attr[2] === undefined ? attr[1] in this.attrs : String(this.attrs[attr[1]]) === attr[2]
      const tagAttr = /^([a-z]+)\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(part)
      if (tagAttr) return this.tagName === tagAttr[1].toUpperCase() &&
        (tagAttr[3] === undefined ? tagAttr[2] in this.attrs : String(this.attrs[tagAttr[2]]) === tagAttr[3])
      return this.tagName === part.toUpperCase()
    })
  }
  querySelectorAll(selector) {
    if (selector === "*") return this.descendants()
    return this.descendants().filter((node) => node.matches(selector))
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
}

const ROW_H = 32
function pickerFixture({
  rows, attribute = "data-testid", windowSize = null, clientRows = null,
  startRow = 0, snapRows = 0, spacer = false, stuckRow = null,
  filter = null, filterChips = null, composerValue = "", triggerLabel = "", open = true
} = {}) {
  const state = {
    open, checked: new Set(rows.filter((r) => r.checked).map((r) => r.value)),
    windowStart: startRow, composerValue, triggerLabel, clicks: [],
    triggerClicks: 0, fills: 0, keys: [], filterValue: filter?.value ?? "",
    lastTop: startRow * ROW_H
  }
  const body = new FakeNode("body")
  const html = new FakeNode("html"); html.append(body)
  const composer = new FakeNode("textarea", { attrs: { id: "composer" } })
  Object.defineProperty(composer, "value", { get: () => state.composerValue, set: (v) => { state.composerValue = v } })
  const trigger = new FakeNode("button", { attrs: { id: "trigger", "aria-expanded": String(open) } })
  Object.defineProperty(trigger, "innerText", { get: () => state.triggerLabel })
  const rendered = windowSize ?? rows.length
  const clientHeight = (clientRows ?? rendered) * ROW_H
  const menu = new FakeNode("div", {
    attrs: { role: "menu", id: "menu" },
    style: windowSize ? { overflowY: "auto" } : {},
    rect: { width: 300, height: clientHeight, top: 0, bottom: clientHeight, left: 0, right: 300 }
  })
  menu.clientHeight = clientHeight
  menu.scrollHeight = windowSize ? rows.length * ROW_H : clientHeight
  menu._scrollTop = startRow * ROW_H

  let filterNode = null, filterOutside = false
  if (filter) {
    const kind = filter.kind || "input"
    if (kind === "searchbox-div" || kind === "outside-searchbox") {
      filterNode = new FakeNode("div", {
        attrs: { role: "searchbox", contenteditable: "true", "aria-controls": "menu" },
        text: state.filterValue
      })
      delete filterNode.value // a real contenteditable div has no value property
      filterOutside = kind === "outside-searchbox"
    } else if (kind === "textarea") {
      filterNode = new FakeNode("textarea", { attrs: { "aria-label": "Search models" } })
      Object.defineProperty(filterNode, "value", { get: () => state.filterValue, set: (v) => { state.filterValue = v } })
    } else {
      filterNode = new FakeNode("input", {
        attrs: { type: "search", role: "searchbox", "aria-controls": "menu", placeholder: "Search models" },
        rect: kind === "sr-only"
          ? { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 }
          : { width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }
      })
      Object.defineProperty(filterNode, "value", { get: () => state.filterValue, set: (v) => { state.filterValue = v } })
    }
  }

  const optionNode = (row, index) => {
    const attrs = { role: attribute === "text" ? "menuitem" : "menuitemradio" }
    if (attribute !== "text") attrs[attribute] = row.value
    if (state.checked.has(row.value)) attrs["aria-checked"] = "true"
    else if (attribute !== "text") attrs["aria-checked"] = "false"
    if (row.setsize) attrs["aria-setsize"] = String(row.setsize)
    if (row.posinset) attrs["aria-posinset"] = String(row.posinset)
    if (row.disabled) attrs.disabled = ""
    if (row.ariaDisabled) attrs["aria-disabled"] = "true"
    if (row.locked) attrs["data-locked"] = "true"
    if (row.ariaLabel) attrs["aria-label"] = row.ariaLabel
    if (row.className) attrs.class = row.className
    const rect = row.rect || { width: 200, height: ROW_H, top: index * ROW_H, bottom: (index + 1) * ROW_H, left: 0, right: 200 }
    const badgeNodes = (row.badges || []).map((badge) => new FakeNode("span", { text: badge }))
    const extras = [...badgeNodes]
    if (row.iconLabel) extras.push(new FakeNode("span", { attrs: { "aria-label": row.iconLabel } }))
    if (row.desc) extras.push(new FakeNode("span", { text: row.desc }))
    let node
    if (row.badgeFirst) {
      node = new FakeNode("button", { attrs, rect, style: row.style || {} })
      node.append(...extras, new FakeNode("span", { text: row.name }))
    } else {
      node = new FakeNode("button", { attrs, text: row.name, rect, style: row.style || {} })
      node.append(...extras)
    }
    if (row.wrapperAttrs || row.siblingBadge || row.wrapperStyle) {
      const wrap = new FakeNode("div", { attrs: row.wrapperAttrs || {}, style: row.wrapperStyle || {} })
      wrap.append(node)
      if (row.siblingBadge) wrap.append(new FakeNode("span", { text: row.siblingBadge }))
      return wrap
    }
    return node
  }
  const syncMenu = () => {
    const visible = windowSize
      ? rows.slice(state.windowStart, state.windowStart + windowSize) : rows
    const children = []
    if (filterNode && !filterOutside) children.push(filterNode)
    for (const chip of filterChips || []) {
      const attrs = {}
      if (chip.role) attrs.role = chip.role
      if (chip.active) attrs[chip.role === "tab" ? "aria-selected" : "aria-pressed"] = "true"
      else if (chip.role === "tab") attrs["aria-selected"] = "false"
      else attrs["aria-pressed"] = "false"
      children.push(new FakeNode("button", { attrs, text: chip.label }))
    }
    if (spacer) children.push(new FakeNode("div", {
      rect: { width: 200, height: rows.length * ROW_H, top: 0, bottom: rows.length * ROW_H, left: 0, right: 200 }
    }))
    children.push(...visible.map((row, i) => optionNode(row, i)))
    menu.replaceChildren(...children)
  }
  menu.onScrollTop = (top) => {
    let effective = top
    if (snapRows) {
      const page = snapRows * ROW_H
      effective = top > state.lastTop ? Math.ceil(top / page) * page
        : top < state.lastTop ? Math.floor(top / page) * page : top
      effective = Math.max(0, Math.min(effective, Math.max(0, menu.scrollHeight - menu.clientHeight)))
    }
    if (stuckRow !== null) effective = Math.min(effective, stuckRow * ROW_H)
    menu._scrollTop = effective
    state.lastTop = effective
    if (windowSize) state.windowStart = Math.min(
      Math.max(0, rows.length - windowSize), Math.floor(effective / ROW_H))
    syncMenu()
  }
  body.append(trigger, menu, composer)
  if (filterNode && filterOutside) body.append(filterNode)
  syncMenu()

  const SELECTORS = {
    composer: "#composer", send: "#send", modelTrigger: "#trigger",
    modelOptions: attribute === "text" ? '[role="menuitem"]' : '[role="menuitemradio"]',
    modelIdAttribute: attribute
  }
  const withGlobals = (fn, arg) => {
    const prevDoc = globalThis.document, prevStyle = globalThis.getComputedStyle
    globalThis.document = {
      documentElement: html, body,
      querySelectorAll: (selector) => {
        if (selector === SELECTORS.modelOptions)
          return state.open ? menu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]') : []
        if (selector === SELECTORS.composer) return [composer]
        if (selector === SELECTORS.modelTrigger) return [trigger]
        return body.querySelectorAll(selector)
      },
      querySelector: (selector) => globalThis.document.querySelectorAll(selector)[0] || null
    }
    // Computed style resolves inherited visibility/pointer-events.
    globalThis.getComputedStyle = (node) => {
      const inherited = (key, fallback) => {
        for (let n = node; n; n = n.parentElement)
          if (n.__explicitStyle && key in n.__explicitStyle) return n.__explicitStyle[key]
        return fallback
      }
      return { ...node.__style,
        visibility: inherited("visibility", "visible"),
        pointerEvents: inherited("pointerEvents", "auto") }
    }
    try { return fn(arg) } finally {
      globalThis.document = prevDoc; globalThis.getComputedStyle = prevStyle
    }
  }
  const optionNodes = () => {
    if (state.open) syncMenu()
    return state.open ? menu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]') : []
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      fill: async () => { state.fills++ },
      evaluate: async (fn, arg) => withGlobals(() => fn(composer, arg)),
      evaluateAll: async (fn, arg) => withGlobals(() => fn([], arg)),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://arena.ai/",
    isClosed: () => false,
    keyboard: { press: async (key) => {
      state.keys.push(key)
      if (key === "Escape") { state.open = false; trigger.attrs["aria-expanded"] = "false" }
    } },
    evaluate: async (fn, arg) => {
      if (typeof arg === "string" && arg.includes("recaptcha")) return false
      return withGlobals(fn, arg)
    },
    locator: (selector) => {
      if (selector === SELECTORS.modelOptions) return control({
        count: async () => optionNodes().length,
        evaluateAll: async (fn, arg) => withGlobals(() => fn(optionNodes(), arg)),
        first: () => ({ waitFor: async ({ state: wanted }) => {
          if (wanted === "hidden" && state.open) throw new Error("still visible")
          if (wanted === "visible" && !state.open) throw new Error("not visible")
        } }),
        nth: (index) => {
          const node = optionNodes()[index]
          const rawValue = attribute === "text"
            ? node.innerText.split("\n").map((s) => s.trim()).filter(Boolean)[0]
            : node.getAttribute(attribute)
          return control({
            innerText: async () => node.innerText,
            getAttribute: async (name) => name === "aria-checked"
              ? (state.checked.has(rawValue) ? "true" : attribute === "text" ? null : "false")
              : node.getAttribute(name),
            evaluate: async (fn, arg) => withGlobals(() => fn(node, arg)),
            click: async () => {
              state.clicks.push(rawValue)
              state.checked = new Set([rawValue])
              const row = rows.find((entry) => entry.value === rawValue || entry.name === rawValue)
              state.triggerLabel = row?.name || rawValue
              state.open = false; trigger.attrs["aria-expanded"] = "false"
            }
          })
        },
        and: () => ({ count: async () => optionNodes().filter(
          (node) => state.checked.has(node.getAttribute(attribute))).length })
      })
      if (selector === SELECTORS.modelTrigger) return control({
        innerText: async () => state.triggerLabel,
        getAttribute: async (name) => name === "aria-expanded" ? String(state.open) : null,
        click: async () => {
          state.triggerClicks++; state.open = true
          trigger.attrs["aria-expanded"] = "true"; syncMenu()
        }
      })
      if (selector === SELECTORS.composer) return control({
        evaluate: async (fn, arg) => withGlobals(() => fn(composer, arg))
      })
      return control()
    }
  }
  return { page, state, selectors: SELECTORS, menu }
}
const row = (value, name = value, extra = {}) => ({ value, name, ...extra })
// Arena-shaped catalogue: MaxRouter first, then named models.
const arenaRows = (count, extra = {}) => [
  row("maxrouter", "MaxRouter", { checked: true }),
  ...Array.from({ length: count - 1 }, (_, i) =>
    row(`model-${i + 1}`, `Model ${i + 1}`, extra))
]
const values = (models) => [...models.values()].map((m) => m.value)
const discover = (fixture, options = {}) =>
  discoverUIModels(fixture.page, arena, fixture.selectors, { ...FAST, ...TEXT, ...options })

// --- Virtualized window collection ------------------------------------------

test("22-row Text catalogue in an 8-row window collects completely, scroll restored", async () => {
  const fixture = pickerFixture({ rows: arenaRows(22), windowSize: 8, composerValue: "draft" })
  const probe = await probePickerWindow(fixture.page, fixture.selectors)
  expect(probe.rendered).toBe(8)
  expect(probe.scrollable).toBe(true)
  const models = await discover(fixture)
  expect(models.size).toBe(22)
  expect(values(models)[0]).toBe("maxrouter")
  expect(models.catalogue.complete).toBe(true)
  expect(models.catalogue.counts.raw).toBe(22)
  expect(fixture.menu.scrollTop).toBe(0)
  expect(fixture.state.composerValue).toBe("draft")
  expect(fixture.state.fills).toBe(0)
})

test("32-row catalogue in a 5-row window collects completely", async () => {
  const fixture = pickerFixture({ rows: arenaRows(32), windowSize: 5 })
  const models = await discover(fixture)
  expect(models.size).toBe(32)
  expect(values(models)).toContain("model-31")
})

test("picker opening mid-list (checked row scrolled into view) still proves the whole catalogue", async () => {
  // Arena may open the menu scrolled to the checked model; rows above
  // the opening window must not be silently dropped from a "complete" list.
  const rows = arenaRows(32)
  rows[0].checked = false; rows[28].checked = true
  const fixture = pickerFixture({ rows, windowSize: 8, startRow: 24 })
  const models = await discover(fixture)
  expect(models.size).toBe(32)
  expect(values(models)).toContain("maxrouter")
  expect(values(models)).toContain("model-1")
  expect([...models.values()].find((m) => m.selected)?.value).toBe("model-28")
  expect(fixture.menu.scrollTop).toBe(24 * ROW_H) // restored to opening position
})

test("scroll-snapping virtualizer that jumps over rows is incomplete, never a partial complete list", async () => {
  // Window 8, but the site snaps scrollTop to 10-row pages: rows 8-9,
  // 18-19 are never rendered. No setsize/posinset proof exists, so
  // completeness cannot be claimed from reaching the bottom.
  const fixture = pickerFixture({ rows: arenaRows(32), windowSize: 8, snapRows: 10 })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("tall viewport rendering a short window over a spacer cannot claim completeness at the bottom", async () => {
  // Container fits 20 rows, virtualizer renders only 8 over a full-height
  // spacer; at max scroll the rendered window still ends far above the
  // content bottom, so tail rows were never observed.
  const fixture = pickerFixture({
    rows: arenaRows(32), windowSize: 8, clientRows: 20, spacer: true
  })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("aria-setsize 32 with a window that sticks at row 16 is incomplete with setsize evidence", async () => {
  const rows = arenaRows(32).map((r, i) => ({ ...r, setsize: 32, posinset: i + 1 }))
  const fixture = pickerFixture({ rows, windowSize: 8, stuckRow: 16 })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("inconsistent aria-setsize across rows (22 vs 32) is incomplete, not max()-reconciled", async () => {
  const rows = arenaRows(22).map((r, i) => ({ ...r, setsize: i < 11 ? 22 : 32 }))
  const fixture = pickerFixture({ rows })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("posinset gap while scrolling is incomplete even without setsize", async () => {
  const rows = arenaRows(32).map((r, i) => ({ ...r, posinset: i + 1 }))
  const fixture = pickerFixture({ rows, windowSize: 8, snapRows: 10 })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("collectPickerRows absence is only complete after searching above the opening window", async () => {
  const fixture = pickerFixture({ rows: arenaRows(32), windowSize: 8, startRow: 24 })
  const found = await collectPickerRows(fixture.page, fixture.selectors,
    { targetValue: "maxrouter", settleMs: 2, stabilityMs: 2 })
  expect(found.targetFound).toBe(true)
  const absentFixture = pickerFixture({ rows: arenaRows(32), windowSize: 8, startRow: 24 })
  const absent = await collectPickerRows(absentFixture.page, absentFixture.selectors,
    { targetValue: "missing", settleMs: 2, stabilityMs: 2 })
  expect(absent.targetFound).toBe(false)
  expect(absent.complete).toBe(true)
  expect(absent.rawRows.length).toBe(32)
})

// --- Scoped identity across Text/Code ---------------------------------------

test("duplicate labels across Text and Code modes get distinct scoped ids, stable within a mode", async () => {
  const textRows = arenaRows(22)
  const codeRows = arenaRows(19)
  const text1 = await discover(pickerFixture({ rows: textRows, windowSize: 8 }))
  const text2 = await discover(pickerFixture({ rows: arenaRows(22), windowSize: 8 }))
  const code = await discover(pickerFixture({ rows: codeRows, windowSize: 8 }), CODE)
  const side = await discover(pickerFixture({ rows: arenaRows(22), windowSize: 8 }),
    { scope: { mode: "Side-by-Side", modality: "Text" } })
  const byValue = (models, value) => [...models.values()].find((m) => m.value === value)
  for (const value of ["maxrouter", "model-1", "model-18"]) {
    expect(byValue(text1, value).id).toMatch(/^ui2-[0-9a-f]{32}$/)
    expect(byValue(text1, value).id).toBe(byValue(text2, value).id)
    expect(byValue(text1, value).id).not.toBe(byValue(code, value).id)
    expect(byValue(text1, value).id).not.toBe(byValue(side, value).id)
  }
  expect(byValue(text1, "model-1").scope).toEqual(
    { site: "arena", mode: "chat", modality: "text", provider: null })
  expect(byValue(code, "model-1").scope.modality).toBe("code")
  expect(text1.catalogue.scope).toEqual(
    { site: "arena", mode: "Chat", modality: "Text", provider: null })
  expect(code.size).toBe(19)
})

test("Arena discovery without explicit mode+modality scope is unavailable and never opens the picker", async () => {
  // An unscoped Arena id would collide across Text/Code; refuse before
  // touching the menu instead of minting a colliding identity.
  for (const options of [{}, { scope: { mode: "Chat" } }, { scope: { modality: "Text" } },
    { scope: { mode: "Battle", modality: "Text" } }]) {
    const fixture = pickerFixture({ rows: arenaRows(22), open: false })
    await expect(discoverUIModels(fixture.page, arena, fixture.selectors,
      { ...FAST, ...options })).rejects.toThrow("BROWSER_CATALOGUE_UNAVAILABLE")
    expect(fixture.state.triggerClicks).toBe(0)
    expect(fixture.state.open).toBe(false)
  }
})

test("duplicate visible labels within one text-identity mode are ambiguous", async () => {
  const fixture = pickerFixture({
    attribute: "text",
    rows: [row("MaxRouter", "MaxRouter"), row("Same", "Same", { desc: "One" }),
      row("Same", "Same", { desc: "Two" })]
  })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

// --- Locked / upgrade exclusion ---------------------------------------------

test("locked and upgrade row variants are excluded; locked words inside names stay selectable", async () => {
  const rows = [
    row("maxrouter", "MaxRouter", { checked: true }),
    row("free", "Free Model"),
    row("badge-pro", "Badge Pro Model", { badges: ["Pro"] }),
    row("upgrade-to", "Upgrade To Model", { badges: ["Upgrade to Pro"] }),
    row("badge-first", "Badge First Model", { badges: ["Pro"], badgeFirst: true }),
    row("icon-lock", "Icon Lock Model", { iconLabel: "Locked" }),
    row("aria-lock", "Aria Lock Model", { ariaLabel: "Aria Lock Model, locked" }),
    row("wrapper-lock", "Wrapper Lock Model", { wrapperAttrs: { "data-locked": "true" } }),
    row("sibling-upgrade", "Sibling Model", { siblingBadge: "Upgrade to Pro" }),
    row("emoji-lock", "Emoji Model \u{1F512}"),
    row("class-lock", "Class Lock Model", { className: "row locked" }),
    row("disabled", "Disabled Model", { disabled: true }),
    row("named-pro", "Search Pro"),
    row("named-upgrade", "Upgrade Preview"),
    row("desc-pro", "Desc Model", { desc: "Best for pro coding" })
  ]
  const fixture = pickerFixture({ rows })
  const models = await discover(fixture)
  expect(values(models).sort()).toEqual(
    ["desc-pro", "free", "maxrouter", "named-pro", "named-upgrade"])
  expect(models.catalogue.counts.locked + models.catalogue.counts.upgrade)
    .toBeGreaterThanOrEqual(8)
  expect(models.catalogue.counts.disabled).toBe(1)
})

test("all-locked catalogue including MaxRouter is EMPTY, not incomplete or a partial list", async () => {
  const rows = [
    row("maxrouter", "MaxRouter", { badges: ["Pro"] }),
    row("a", "Model A", { locked: true }),
    row("b", "Model B", { badges: ["Upgrade"] })
  ]
  const fixture = pickerFixture({ rows })
  await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
})

test("invalid rendered row inside a virtualized union is incomplete with assessment coding", async () => {
  const rows = arenaRows(22)
  rows[15] = row("x".repeat(300), "Long Value Model")
  const fixture = pickerFixture({ rows, windowSize: 8 })
  const error = await discover(fixture).catch((e) => e)
  expect(error.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.catalogueAssessment.reasons.map((r) => r.code))
    .toContain("skipped-invalid-rows")
})

// --- MaxRouter router label ---------------------------------------------------

test("selectable MaxRouter is listed once as a router, never as a named backend model", async () => {
  const fixture = pickerFixture({ rows: arenaRows(22), windowSize: 8 })
  const models = await discover(fixture)
  const router = [...models.values()].filter((m) => m.name === "MaxRouter")
  expect(router.length).toBe(1)
  expect(router[0].kind).toBe("router")
  expect(router[0].orchestratorChosen).toBe(true)
  expect(router[0].selected).toBe(true)
  expect(models.catalogue.counts.routers).toBe(1)
  expect([...models.values()].filter((m) => m.kind === "router").length).toBe(1)
})

test("locked, disabled or upgrade MaxRouter is not listed at all", async () => {
  for (const extra of [{ badges: ["Pro"] }, { disabled: true },
    { badges: ["Upgrade to Pro"] }, { locked: true }]) {
    const rows = arenaRows(22)
    rows[0] = { ...rows[0], ...extra, checked: false }
    rows[1].checked = true
    const models = await discover(pickerFixture({ rows, windowSize: 8 }))
    expect(values(models)).not.toContain("maxrouter")
    expect(models.size).toBe(21)
    expect(models.catalogue.counts.routers).toBe(0)
    expect(models.catalogue.counts.rawRouters).toBe(1)
  }
})

test("a named model whose description mentions MaxRouter is not reclassified as a router", async () => {
  const fixture = pickerFixture({
    attribute: "text",
    rows: [row("MaxRouter", "MaxRouter"),
      row("Foo Model", "Foo Model", { desc: "Powered by MaxRouter routing" }),
      row("Bar Model", "Bar Model", { desc: "Basic" })]
  })
  const models = await discover(fixture)
  const byName = (name) => [...models.values()].find((m) => m.name === name)
  expect(byName("MaxRouter").kind).toBe("router")
  expect(byName("Foo Model").kind).toBe("named")
  expect(byName("Foo Model").orchestratorChosen).toBe(false)
  expect(byName("Foo Model").value).toBe("Foo Model")
})

test("selecting a locked MaxRouter row refuses without clicking", async () => {
  const rows = arenaRows(22)
  rows[0] = { ...rows[0], badges: ["Upgrade to Pro"], checked: false }
  rows[1].checked = true
  const fixture = pickerFixture({ rows, windowSize: 8 })
  await expect(selectModel(fixture.page, fixture.selectors,
    { value: "maxrouter", name: "MaxRouter", fullName: "MaxRouter" }, FAST))
    .rejects.toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(fixture.state.clicks).toEqual([])
})

// --- Type-to-filter detection -------------------------------------------------

test("prefilled filter variants are incomplete and never typed into or cleared", async () => {
  for (const kind of ["input", "searchbox-div", "textarea", "outside-searchbox", "sr-only"]) {
    const fixture = pickerFixture({
      rows: arenaRows(22), windowSize: 8,
      filter: { kind, value: "model-1" }, composerValue: "draft"
    })
    await expect(discover(fixture)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
    expect(fixture.state.filterValue).toBe("model-1")
    expect(fixture.state.composerValue).toBe("draft")
    expect(fixture.state.fills).toBe(0)
  }
})

test("empty filter without a reviewed fact is incomplete; with the fact it lists and reports filterPresent", async () => {
  for (const kind of ["input", "searchbox-div", "textarea", "outside-searchbox"]) {
    const unknown = pickerFixture({ rows: arenaRows(22), filter: { kind, value: "" } })
    await expect(discover(unknown)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
    const reviewed = pickerFixture({ rows: arenaRows(22), filter: { kind, value: "" } })
    const models = await discover(reviewed, { pickerSearch: "present-empty-is-complete" })
    expect(models.size).toBe(22)
    expect(models.catalogue.filterPresent).toBe(true)
  }
})

test("probe reports filter presence for searchbox and textarea shapes", async () => {
  for (const kind of ["searchbox-div", "textarea", "outside-searchbox", "sr-only"]) {
    const fixture = pickerFixture({
      rows: arenaRows(22), filter: { kind, value: "x" }
    })
    const probe = await probePickerWindow(fixture.page, fixture.selectors)
    expect(probe.filter.present).toBe(true)
    expect(probe.filter.prefilled).toBe(true)
  }
})

test("picker collection bounds are clamped: Infinity/NaN/negative cannot widen the search", async () => {
  expect(clampPickerCollectBounds({
    maxSteps: Infinity, maxMs: Infinity, settleMs: Infinity, stabilityMs: NaN
  })).toEqual({
    maxSteps: PICKER_COLLECT_BOUNDS.maxSteps,
    maxMs: PICKER_COLLECT_BOUNDS.maxMs,
    settleMs: PICKER_COLLECT_BOUNDS.settleMs,
    stabilityMs: PICKER_COLLECT_BOUNDS.stabilityMs
  })
  expect(clampPickerCollectBounds({
    maxSteps: -5, maxMs: NaN, settleMs: -1, stabilityMs: 10 ** 9
  })).toEqual({
    maxSteps: 0,
    maxMs: PICKER_COLLECT_BOUNDS.maxMs,
    settleMs: 0,
    stabilityMs: 5_000
  })
  // A stuck virtualized window with unbounded caller bounds still
  // terminates incomplete instead of scrolling forever.
  const rows = arenaRows(32).map((entry, i) => ({ ...entry, setsize: 32, posinset: i + 1 }))
  const fixture = pickerFixture({ rows, windowSize: 8, stuckRow: 16 })
  await expect(collectPickerRows(fixture.page, fixture.selectors, {
    maxSteps: Infinity, maxMs: Infinity, settleMs: 1, stabilityMs: NaN
  })).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("text-identity fast path refuses a locked/disabled selected row in an open menu", async () => {
  for (const extra of [{ locked: true }, { disabled: true }, { badges: ["Upgrade to Pro"] }]) {
    const fixture = pickerFixture({
      attribute: "text", triggerLabel: "Locked Model",
      rows: [row("Locked Model", "Locked Model", extra), row("Foo Model", "Foo Model")]
    })
    await expect(selectModel(fixture.page, fixture.selectors,
      { value: "Locked Model", name: "Locked Model", fullName: "Locked Model" }, FAST))
      .rejects.toThrow("BROWSER_MODEL_UNAVAILABLE")
    expect(fixture.state.clicks).toEqual([])
  }
  // The same label on a selectable row in an open menu still passes
  // without a click (trigger label is the selection proof).
  const fixture = pickerFixture({
    attribute: "text", triggerLabel: "Foo Model",
    rows: [row("Foo Model", "Foo Model"), row("Bar Model", "Bar Model")]
  })
  await selectModel(fixture.page, fixture.selectors,
    { value: "Foo Model", name: "Foo Model", fullName: "Foo Model" }, FAST)
  expect(fixture.state.clicks).toEqual([])
})

// --- Picker-search fact: production plumbing --------------------------------
// The reviewed fact must survive config -> selectorMap -> discovery.
// Passing pickerSearch as a call option in tests alone proved nothing
// about production, where the fact rides the selector map.

test("pickerSearchFact survives selectorMap and drives discovery with an empty search", async () => {
  const triple = { modelTrigger: "#trigger", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid" }
  const mapped = selectorMap(arena, { ...triple, pickerSearchFact: "present-empty-is-complete" })
  expect(mapped.pickerSearchFact).toBe("present-empty-is-complete")
  expect(mappingReport(arena, mapped).pickerSearchFact).toBe("present-empty-is-complete")
  expect(mappingReport(arena, selectorMap(arena, triple)).pickerSearchFact).toBeNull()
  const fixture = pickerFixture({ rows: arenaRows(22), filter: { kind: "input", value: "" } })
  const models = await discoverUIModels(fixture.page, arena,
    { ...fixture.selectors, pickerSearchFact: mapped.pickerSearchFact }, { ...FAST, ...TEXT })
  expect(models.size).toBe(22)
  expect(models.catalogue.filterPresent).toBe(true)
  expect(models.catalogue.pickerSearchFact).toBe("present-empty-is-complete")
})

test("pickerSearchFact is a closed enum bound to the custom picker triple", () => {
  const triple = { modelTrigger: "#t", modelOptions: '[role="option"]', modelIdAttribute: "data-testid" }
  expect(() => selectorMap(arena, { ...triple, pickerSearchFact: "empty-is-complete" }))
    .toThrow("INVALID_PICKER_SEARCH_FACT")
  expect(() => selectorMap(arena, { ...triple, pickerSearchFact: true }))
    .toThrow("INVALID_PICKER_SEARCH_FACT")
  // A fact with no picker, or beside a native select, claims a
  // completeness proof for a picker that does not exist.
  expect(() => selectorMap(arena, { pickerSearchFact: "present-empty-is-complete" }))
    .toThrow("INVALID_PICKER_SEARCH_FACT")
  expect(() => selectorMap(arena, { modelSelect: "#model", pickerSearchFact: "present-empty-is-complete" }))
    .toThrow("INVALID_PICKER_SEARCH_FACT")
  // Switching mechanism or picker identity drops the inherited fact:
  // it was reviewed for the old picker, not the new one.
  const saved = { ...triple, pickerSearchFact: "present-empty-is-complete" }
  expect(mergeSelectorMaps(saved, { modelSelect: "#model" }).pickerSearchFact).toBeUndefined()
  expect(mergeSelectorMaps(saved, { modelOptions: '[role="menuitem"]' }).pickerSearchFact).toBeUndefined()
  expect(mergeSelectorMaps(saved, { composer: "#c" }).pickerSearchFact)
    .toBe("present-empty-is-complete")
  expect(mergeSelectorMaps(saved, { modelOptions: '[role="menuitem"]',
    pickerSearchFact: "present-empty-is-complete" }).pickerSearchFact)
    .toBe("present-empty-is-complete")
})

// --- Filter chips (Arena Text/Code/Image/Search) ------------------------------

const ARENA_CHIPS = (active) => ["Text", "Code", "Image", "Search"]
  .map((label) => ({ label, active: label === active }))

test("active filter chip matching the catalogue scope lists; mismatched/unknown active is incomplete", async () => {
  const matching = pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS("Text") })
  const probe = await probePickerWindow(matching.page, matching.selectors)
  expect(probe.filter.chips).toEqual({ present: true, labels: ["Text", "Code", "Image", "Search"], activeLabels: ["Text"] })
  expect((await discover(matching)).size).toBe(22)
  // Code-filtered rows are not a Text catalogue, however complete.
  const mismatched = pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS("Code") })
  await expect(discover(mismatched)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  // Chips with no provably active one: the subset state is unknown.
  const noneActive = pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS(null) })
  await expect(discover(noneActive)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  const twoActive = pickerFixture({ rows: arenaRows(22),
    filterChips: [{ label: "Text", active: true }, { label: "Code", active: true }] })
  await expect(discover(twoActive)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  // An explicit All filter is the whole catalogue.
  const all = pickerFixture({ rows: arenaRows(22),
    filterChips: [{ label: "All", active: true }, { label: "Text" }, { label: "Code" }] })
  expect((await discover(all)).size).toBe(22)
  // Mode tabs are not model filters: Chat/Agent tabs never block.
  const modeTabs = pickerFixture({ rows: arenaRows(22),
    filterChips: [{ label: "Chat", role: "tab", active: true }, { label: "Agent", role: "tab" }] })
  expect((await discover(modeTabs)).size).toBe(22)
  // Tab-role filter chips count too, and scope is exact: a Search
  // chip never proves a Web Search catalogue by aliasing.
  const tabChips = pickerFixture({ rows: arenaRows(22),
    filterChips: [{ label: "Text", role: "tab" }, { label: "Code", role: "tab", active: true }] })
  expect((await discover(tabChips, CODE)).size).toBe(22)
  await expect(discover(pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS("Search") }),
    { scope: { mode: "Chat", modality: "Web Search" } })).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("selection under a mismatched filter: rendered target selects, absent target is incomplete not unavailable", async () => {
  const rendered = pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS("Code") })
  await selectModel(rendered.page, rendered.selectors,
    { value: "model-1", name: "Model 1", fullName: "Model 1", scope: { modality: "text" } }, FAST)
  expect(rendered.state.clicks).toEqual(["model-1"])
  const absent = pickerFixture({ rows: arenaRows(22), filterChips: ARENA_CHIPS("Code") })
  await expect(selectModel(absent.page, absent.selectors,
    { value: "missing", name: "Missing", fullName: "Missing", scope: { modality: "text" } }, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  expect(absent.state.clicks).toEqual([])
})

// --- Exact Max Router, duplicates, bidi ---------------------------------------

test("exact spaced Max Router is the listed router row; spelling variants together are ambiguous", async () => {
  const exact = pickerFixture({ rows: [
    row("max-router", "Max Router", { checked: true }),
    row("a", "Model A"), row("b", "Model B")] })
  const models = await discover(exact)
  const router = [...models.values()].find((m) => m.kind === "router")
  expect(router.name).toBe("Max Router")
  expect(router.selected).toBe(true)
  // A dynamic rename must not list both spellings as two routers.
  const both = pickerFixture({ rows: [
    row("max-router", "Max Router", { checked: true }),
    row("maxrouter", "MaxRouter"), row("a", "Model A")] })
  await expect(discover(both)).rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
  // Duplicate visible names in Arena are ambiguous even with
  // attribute identity: hosts cannot tell the rows apart.
  const dupNames = pickerFixture({ rows: [
    row("max-router", "Max Router", { checked: true }),
    row("a", "Same Model"), row("b", "Same Model")] })
  await expect(discover(dupNames)).rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
  const assessment = assessCatalogueCompleteness({ site: "arena",
    rawRows: [{ value: "1", name: "Max Router" }, { value: "2", name: "Max\u00a0Router" }],
    parsedRows: [{ value: "1", name: "Max Router" }, { value: "2", name: "Max\u00a0Router" }],
    secondReadRows: [{ value: "1", name: "Max Router" }, { value: "2", name: "Max\u00a0Router" }] })
  expect(assessment.complete).toBe(false)
  expect(assessment.reasons.map((r) => r.code)).toContain("duplicate-visible-names")
})

test("bidi-spoofed picker labels fail closed; zero-width decoration is stripped, NBSP is exact", async () => {
  expect(classifyArenaPickerLabel("Max\u00a0 Router")).toMatchObject({ label: "Max Router", kind: "router" })
  expect(() => classifyArenaPickerLabel("Max\u202eRouter")).toThrow("INVALID_ARENA_PICKER_LABEL")
  expect(() => classifyArenaPickerLabel("Model\u2066A")).toThrow("INVALID_ARENA_PICKER_LABEL")
  const spoofed = pickerFixture({ rows: [
    row("max-router", "Max\u202eRouter", { checked: true }), row("a", "Model A")] })
  await expect(discover(spoofed)).rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  const decorated = pickerFixture({ rows: [
    row("max-router", "Max\u200b Router", { checked: true }), row("a", "Model A")] })
  const models = await discover(decorated)
  expect([...models.values()].find((m) => m.kind === "router").name).toBe("Max Router")
})

// --- Invisible rows -------------------------------------------------------------

test("invisible rows (opacity/visibility/display/pointer-events/zero-rect, own or ancestor) are never listed", async () => {
  const rows = [
    row("max-router", "Max Router", { wrapperStyle: { opacity: "0" } }),
    row("free", "Free Model", { checked: true }),
    row("ghost-opacity", "Ghost Opacity", { style: { opacity: "0" } }),
    row("ghost-vis", "Ghost Visibility", { wrapperStyle: { visibility: "hidden" } }),
    row("ghost-display", "Ghost Display", { style: { display: "none" } }),
    row("ghost-pointer", "Ghost Pointer", { wrapperStyle: { pointerEvents: "none" } }),
    row("ghost-rect", "Ghost Rect", { rect: { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 } }),
    row("aria-hidden", "Aria Hidden", { wrapperAttrs: { "aria-hidden": "true" } })
  ]
  const models = await discover(pickerFixture({ rows }))
  expect(values(models)).toEqual(["free"])
  expect(models.catalogue.counts.disabled).toBe(7)
  expect(models.catalogue.counts.routers).toBe(0)
})

test("candidate mapping accepts the optional pickerSearchFact slot, still fail-closed", () => {
  const selectors = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a",
    busy: ".b", modelTrigger: "#t", modelOptions: '[role="option"]',
    modelIdAttribute: "data-testid", pickerSearchFact: "present-empty-is-complete" }
  const evidence = Object.fromEntries(ARENA_CANDIDATE_EVIDENCE.map((k) => [k, true]))
  const ready = evaluateArenaCandidateMapping("Chat+Text",
    { evidenceSource: "signed-in-owner-machine", evidence, selectors })
  expect(ready.readyForReviewedMapChange).toBe(true)
  expect(ready.dispatch).toBe("fail-closed")
  const bogus = evaluateArenaCandidateMapping("Chat+Text",
    { evidenceSource: "signed-in-owner-machine", evidence,
      selectors: { ...selectors, pickerSearchFact: "trust-me" } })
  expect(bogus.readyForReviewedMapChange).toBe(false)
  expect(bogus.rejected.join("\n")).toContain("INVALID_PICKER_SEARCH_FACT")
})

// --- Shared simulator catalogue -------------------------------------------
// The simulator's deterministic picker feeds both the DOM discovery
// lane and the switcher identity lane, so search/filter/virtualization
// state cannot drift between them. Synthetic fixture only.
test("simulator catalogue discovers through the DOM picker lane, scoped per modality", async () => {
  const sim = createArenaSimulator()
  sim.openPicker()
  const picker = sim.pickerObservation()
  expect(picker.rows[0].label).toBe("Max Router")
  const fixture = pickerFixture({
    rows: picker.rows.map((r) => row(r.rowKey, r.label,
      { checked: r.selected })),
    triggerLabel: "fixture-text-a"
  })
  const models = await discover(fixture)
  expect(models.size).toBe(picker.rows.length)
  expect([...models.values()].find((m) => m.name === "Max Router").kind)
    .toBe("router")
  // The shared label is a different identity in Text and Code scope.
  const textShared = [...models.values()]
    .find((m) => m.name === "fixture-shared")
  const codeSim = createArenaSimulator({ section: "code" })
  codeSim.openPicker()
  const codeFixture = pickerFixture({
    rows: codeSim.pickerObservation().rows.map((r) => row(r.rowKey, r.label,
      { checked: r.selected })),
    triggerLabel: "fixture-code-a"
  })
  const codeModels = await discover(codeFixture, CODE)
  const codeShared = [...codeModels.values()]
    .find((m) => m.name === "fixture-shared")
  expect(textShared.id).not.toBe(codeShared.id)
})

test("simulator picker search/filter/virtualization agree across grade and identity", async () => {
  const sim = createArenaSimulator()
  sim.openPicker({ windowSize: 4 })
  expect(sim.grade().grade).toBe("unproven")
  const collected = await collectArenaPicker(sim.driver,
    sim.pickerObservation())
  expect(collected.rows).toHaveLength(12)
  expect(resolveArenaPickerIdentity("text", collected, {
    selectedLabel: sim.selectedLabel, accountState: "signed-in",
    accountFingerprint: sim.switcherObservation().accountFingerprint
  }).label).toBe("fixture-text-a")
  // A search-narrowed or wrong-filter read proves no identity, and
  // the grade says the same thing in the same words.
  sim.setPickerSearch("fixture-text")
  expect(() => resolveArenaPickerIdentity("text", sim.pickerObservation(), {
    accountState: "signed-in",
    accountFingerprint: sim.switcherObservation().accountFingerprint
  })).toThrow("narrows the catalogue")
  expect(sim.grade().blockers.join("\n")).toContain("narrows the catalogue")
  sim.setPickerSearch(null)
  sim.setPickerFilter("Image")
  expect(sim.grade().grade).toBe("unproven")
  expect(sim.grade().blockers.join("\n")).toContain("does not prove Text scope")
  expect(sim.grade().liveEvidence).toBe(false)
})
