// Wave2-1 listing gaps: virtualized/filtered pickers, locked rows,
// catalogue completeness honesty, scoped ui2 identity, 160-char names,
// assistant surplus, Persian byte bounds. Stub DOM only, no website.
import { test, expect } from "bun:test"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import {
  discoverUIModels, selectModel, sendChat, transcriptOf,
  probePickerWindow, collectPickerRows, displayModelName,
  PICKER_COLLECT_BOUNDS
} from "../../src/browser/ui.mjs"

const FA = "\u0633\u0644\u0627\u0645" // Persian, 2 UTF-8 bytes per letter
const gemma = siteById("gemma")
const duck = siteById("duckai")
const FAST = { pickerCollect: { settleMs: 5, stabilityMs: 5, maxSteps: 8, maxMs: 5_000 } }

// --- Minimal fake DOM -------------------------------------------------------
let nodeSeq = 0
class FakeNode {
  constructor(tag, { attrs = {}, text = "", style = {}, rect = null } = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.ownText = text
    this.children = []
    this.parentElement = null
    this.__style = { overflowY: "visible", display: "block", visibility: "visible", opacity: "1", pointerEvents: "auto", ...style }
    this.__rect = rect || { width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }
    this.scrollHeight = 0
    this.clientHeight = 0
    this._scrollTop = 0
    this.value = attrs.value ?? ""
    this.isContentEditable = false
    this.seq = nodeSeq++
  }
  get scrollTop() { return this._scrollTop }
  set scrollTop(next) {
    this._scrollTop = Math.max(0, Math.min(next, Math.max(0, this.scrollHeight - this.clientHeight)))
    this.onScrollTop?.(this._scrollTop)
  }
  get innerText() {
    const parts = [this.ownText, ...this.children.map((child) => child.innerText)].filter(Boolean)
    return parts.join("\n")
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

// Picker fixture: rows rendered through a window; scrolling the menu
// container shifts the window like a virtualized list.
function pickerFixture({
  rows, attribute = "data-testid", windowSize = null, scrollable = false,
  filter = null, composerInsideMenu = false, composerValue = "",
  triggerLabel = "", onScroll = null, growOnScroll = false, unstable = false,
  url = "https://gemmaai.online/chat"
} = {}) {
  const state = {
    open: true, checked: new Set(rows.filter((row) => row.checked).map((row) => row.value)),
    windowStart: 0, composerValue, triggerLabel, clicks: [], fills: 0, keys: [],
    filterValue: filter?.value ?? "", scrolls: 0, reads: 0
  }
  const body = new FakeNode("body")
  const html = new FakeNode("html"); html.append(body)
  body.scrollHeight = 4000; body.clientHeight = 800
  const composer = new FakeNode("textarea", { attrs: { id: "composer" } })
  Object.defineProperty(composer, "value", { get: () => state.composerValue, set: (v) => { state.composerValue = v } })
  const trigger = new FakeNode("button", { attrs: { id: "trigger", "aria-expanded": "true" } })
  Object.defineProperty(trigger, "innerText", { get: () => state.triggerLabel })
  const menu = new FakeNode("div", {
    attrs: { role: "menu", id: "menu" },
    style: scrollable ? { overflowY: "auto" } : {},
    rect: { width: 300, height: 64, top: 0, bottom: 64, left: 0, right: 300 }
  })
  const rowHeight = 32
  const total = windowSize ?? rows.length
  menu.clientHeight = total * rowHeight
  menu.scrollHeight = scrollable ? Math.max(menu.clientHeight, rows.length * rowHeight) : menu.clientHeight
  let filterNode = null
  if (filter) {
    filterNode = new FakeNode("input", { attrs: { type: "search", role: "searchbox", "aria-controls": "menu" } })
    Object.defineProperty(filterNode, "value", { get: () => state.filterValue, set: (v) => { state.filterValue = v } })
  }
  const optionNode = (row) => {
    const attrs = { role: attribute === "text" ? "menuitem" : "menuitemradio" }
    if (attribute !== "text") attrs[attribute] = row.value
    if (state.checked.has(row.value)) attrs["aria-checked"] = "true"
    else if (attribute !== "text") attrs["aria-checked"] = "false"
    if (row.setsize) attrs["aria-setsize"] = String(row.setsize)
    if (row.posinset) attrs["aria-posinset"] = String(row.posinset)
    if (row.disabled) attrs.disabled = ""
    if (row.ariaDisabled) attrs["aria-disabled"] = "true"
    if (row.locked) attrs["data-locked"] = "true"
    const node = new FakeNode("button", { attrs, text: row.name, style: row.style || {} })
    for (const badge of row.badges || []) node.append(new FakeNode("span", { text: badge }))
    if (row.siblingBadge) {
      const wrap = new FakeNode("div")
      wrap.append(node, new FakeNode("span", { text: row.siblingBadge }))
      return wrap
    }
    return node
  }
  const renderedRows = () => {
    state.reads++
    if (unstable) return rows.slice(0, 1 + (state.reads % rows.length))
    if (!windowSize) return rows
    return rows.slice(state.windowStart, state.windowStart + windowSize)
  }
  const syncMenu = () => {
    const children = []
    if (filterNode) children.push(filterNode)
    if (composerInsideMenu) children.push(composer)
    children.push(...renderedRows().map(optionNode))
    menu.replaceChildren(...children)
  }
  menu.onScrollTop = (top) => {
    state.scrolls++
    if (growOnScroll) menu.scrollHeight += menu.clientHeight
    if (windowSize) state.windowStart = Math.min(
      Math.max(0, rows.length - windowSize), Math.floor(top / rowHeight))
    onScroll?.(state)
    syncMenu()
  }
  body.append(trigger, menu)
  if (!composerInsideMenu) body.append(composer)
  syncMenu()

  const withGlobals = (fn, arg) => {
    const prevDoc = globalThis.document, prevStyle = globalThis.getComputedStyle
    globalThis.document = {
      documentElement: html, body,
      querySelectorAll: (selector) => {
        if (selector === SELECTORS.modelOptions) return state.open ? menu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]') : []
        if (selector === SELECTORS.composer) return [composer]
        if (selector === SELECTORS.modelTrigger) return [trigger]
        return body.querySelectorAll(selector)
      },
      querySelector: (selector) => globalThis.document.querySelectorAll(selector)[0] || null
    }
    globalThis.getComputedStyle = (node) => node.__style
    try { return fn(arg) } finally {
      globalThis.document = prevDoc; globalThis.getComputedStyle = prevStyle
    }
  }
  const optionNodes = () => { if (state.open) syncMenu(); return state.open ? menu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]') : [] }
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
  const SELECTORS = {
    composer: "#composer", send: "#send", modelTrigger: "#trigger",
    modelOptions: '[role="menuitemradio"]', modelIdAttribute: attribute
  }
  if (attribute === "text") SELECTORS.modelOptions = '[role="menuitem"]'
  const page = {
    url: () => url,
    isClosed: () => false,
    keyboard: { press: async (key) => { state.keys.push(key); if (key === "Escape") { state.open = false; trigger.attrs["aria-expanded"] = "false" } } },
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
          const value = attribute === "text" ? node.innerText.replace(/\s+/g, " ").trim() : node.getAttribute(attribute)
          return control({
            innerText: async () => node.innerText,
            getAttribute: async (name) => name === "aria-checked"
              ? (state.checked.has(value) ? "true" : attribute === "text" ? null : "false")
              : node.getAttribute(name),
            evaluate: async (fn, arg) => withGlobals(() => fn(node, arg)),
            click: async () => {
              state.clicks.push(value)
              state.checked = new Set([value])
              const row = rows.find((entry) => entry.value === value)
              state.triggerLabel = row?.name || value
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
        click: async () => { state.open = true; trigger.attrs["aria-expanded"] = "true"; syncMenu() }
      })
      if (selector === SELECTORS.composer) return control({
        evaluate: async (fn, arg) => withGlobals(() => fn(composer, arg))
      })
      return control()
    }
  }
  return { page, state, selectors: SELECTORS, menu, syncMenu }
}
const row = (value, name = value, extra = {}) => ({ value, name, ...extra })

test("collect bounds are bounded", () => {
  expect(PICKER_COLLECT_BOUNDS.maxSteps).toBeLessThanOrEqual(64)
  expect(PICKER_COLLECT_BOUNDS.maxMs).toBeLessThanOrEqual(15_000)
  expect(PICKER_COLLECT_BOUNDS.maxRows).toBeLessThanOrEqual(2000)
})

test("virtualized picker without aria-setsize collects the full window union", async () => {
  const rows = [row("a", "Model A", { checked: true }), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const { page, state, selectors, menu } = pickerFixture({ rows, windowSize: 2, scrollable: true, composerValue: "draft " })
  const probe = await probePickerWindow(page, selectors)
  expect(probe.rendered).toBe(2)
  expect(probe.scrollable).toBe(true)
  expect(probe.setSize).toBeNull()
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  expect([...models.values()].map((model) => model.name)).toEqual(["Model A", "Model B", "Model C", "Model D"])
  expect([...models.keys()].every((id) => /^ui2-[0-9a-f]{32}$/.test(id))).toBe(true)
  expect(menu.scrollTop).toBe(0) // restored
  expect(state.composerValue).toBe("draft ") // byte-identical, never typed into
  expect(state.fills).toBe(0)
  expect(models.catalogue.complete).toBe(true)
  expect(models.catalogue.counts.raw).toBe(4)
})

test("virtualized picker that cannot reach completeness fails incomplete, never partial", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const stuck = pickerFixture({ rows, windowSize: 2, scrollable: true, growOnScroll: true })
  await expect(discoverUIModels(stuck.page, gemma, stuck.selectors,
    { pickerCollect: { settleMs: 5, stabilityMs: 5, maxSteps: 3, maxMs: 5_000 } }))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("long fully-rendered scrollable menu lists all rows without false incomplete", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(`m${i}`, `Model ${i}`))
  const { page, selectors } = pickerFixture({ rows, scrollable: true })
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  expect(models.size).toBe(30)
})

test("aria-posinset without setsize is a virtualization tell and duplicate labels reconcile by position", async () => {
  const rows = [1, 2, 3, 4].map((i) => row(`v${i}`, "Same Name", { posinset: i }))
  const { page, selectors } = pickerFixture({ rows, windowSize: 2, scrollable: true })
  const probe = await probePickerWindow(page, selectors)
  expect(probe.hasPosinset).toBe(true)
  expect(probe.windowSignals.length).toBeGreaterThan(0)
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  expect(models.size).toBe(4)
})

test("pre-filled type-to-filter is incomplete; filter and composer untouched, never typed", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B")]
  const { page, state, selectors } = pickerFixture({ rows, filter: { value: "mod" }, composerValue: "hello" })
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  expect(state.filterValue).toBe("mod")
  expect(state.composerValue).toBe("hello")
  expect(state.fills).toBe(0)
})

test("empty filter with unknown fact fails closed; reviewed fact lists", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B")]
  const unknown = pickerFixture({ rows, filter: { value: "" } })
  await expect(discoverUIModels(unknown.page, gemma, unknown.selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  const reviewed = pickerFixture({ rows, filter: { value: "" } })
  const models = await discoverUIModels(reviewed.page, gemma, reviewed.selectors,
    { ...FAST, pickerSearch: "present-empty-is-complete" })
  expect(models.size).toBe(2)
  expect(models.catalogue.filterPresent).toBe(true)
})

test("composer inside the menu container is never treated as a filter", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B")]
  const { page, state, selectors } = pickerFixture({ rows, composerInsideMenu: true, composerValue: "draft" })
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  expect(state.composerValue).toBe("draft")
  expect(state.fills).toBe(0)
})

test("locked-but-not-disabled rows are excluded; locked words in names are not badges", async () => {
  const rows = [
    row("free", "Free Model", { checked: true }),
    row("pro", "Pro Model", { badges: ["Pro"] }),
    row("prem", "Premium Model", { badges: ["Premium"] }),
    row("signin", "Signin Model", { badges: ["Sign in"] }),
    row("locked", "Locked Model", { locked: true }),
    row("sibling", "Sibling Model", { siblingBadge: "Locked" }),
    row("upgrade", "Upgrade Model", { badges: ["Upgrade"] }),
    row("named-pro", "Search Pro"),
    row("named-upgrade", "Upgrade Preview")
  ]
  const { page, selectors } = pickerFixture({ rows })
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  expect([...models.values()].map((model) => model.value).sort())
    .toEqual(["free", "named-pro", "named-upgrade"])
  expect(models.catalogue.counts.locked).toBeGreaterThanOrEqual(4)
})

test("invalid rendered rows make the catalogue incomplete, never a silent partial list", async () => {
  const rows = [row("a", "Model A"), row("x".repeat(300), "Long Value"), row("b", "Model B")]
  const { page, selectors } = pickerFixture({ rows })
  const error = await discoverUIModels(page, gemma, selectors, FAST).catch((e) => e)
  expect(error.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
  expect(error.catalogueAssessment.reasons.map((r) => r.code)).toContain("skipped-invalid-rows")
})

test("unstable lazy menu is incomplete instead of advertising the last partial read", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B"), row("c", "Model C")]
  const { page, selectors } = pickerFixture({ rows, unstable: true })
  await expect(discoverUIModels(page, gemma, selectors,
    { pickerCollect: { settleMs: 5, stabilityMs: 5, maxSteps: 4, maxMs: 5_000 } }))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("scoped ui2 identity separates provider/mode, is stable, and survives rename", async () => {
  // S18: Gemma has no provider dimension, so provider-scoped
  // identity is proven on Arena (per-slot provider), whose
  // taxonomy scope is Chat+Text with a provider.
  const arena = siteById("arena")
  const rows = [row("shared", "Shared Model")]
  const first = pickerFixture({ rows, url: "https://arena.ai/" })
  const a = await discoverUIModels(first.page, arena, first.selectors,
    { ...FAST, scope: { mode: "Chat", modality: "Text", provider: "Provider A" } })
  const second = pickerFixture({ rows, url: "https://arena.ai/" })
  const b = await discoverUIModels(second.page, arena, second.selectors,
    { ...FAST, scope: { mode: "Chat", modality: "Text", provider: "Provider B" } })
  const third = pickerFixture({ rows: [row("shared", "Renamed Model")],
    url: "https://arena.ai/" })
  const c = await discoverUIModels(third.page, arena, third.selectors,
    { ...FAST, scope: { mode: "chat", modality: "text", provider: "Provider A" } })
  expect([...a.keys()][0]).toMatch(/^ui2-[0-9a-f]{32}$/)
  expect([...a.keys()][0]).not.toBe([...b.keys()][0])
  expect([...a.keys()][0]).toBe([...c.keys()][0])
  expect([...a.values()][0].scope).toEqual(
    { site: "arena", mode: "chat", modality: "text", provider: "Provider A" })
})

test("160-char truncation keeps fullName and disambiguates attribute rows", async () => {
  const base = "M".repeat(170)
  const rows = [row("one", `${base} Alpha`), row("two", `${base} Beta`)]
  const { page, selectors } = pickerFixture({ rows })
  const models = [...(await discoverUIModels(page, gemma, selectors, FAST)).values()]
  expect(models[0].fullName).toBe(`${base} Alpha`)
  expect(models[0].name.length).toBeLessThanOrEqual(160)
  expect(models[0].name).not.toBe(models[1].name)
  expect(displayModelName("Short")).toBe("Short")
  expect(displayModelName(models[0].fullName)).toBe(models[0].name)
})

test("text-identity rows differing only after char 160 stay ambiguous; full trigger label selects", async () => {
  const base = "T".repeat(170)
  const dup = pickerFixture({
    rows: [row(`${base} Alpha`, `${base} Alpha`), row(`${base} Beta`, `${base} Beta`)],
    attribute: "text"
  })
  await expect(discoverUIModels(dup.page, gemma, dup.selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")

  const longName = `${"L".repeat(180)} Model`
  const single = pickerFixture({
    rows: [row(longName, longName), row("Other", "Other")],
    attribute: "text", triggerLabel: longName
  })
  const models = await discoverUIModels(single.page, gemma, single.selectors, FAST)
  const model = [...models.values()][0]
  expect(model.fullName).toBe(longName)
  await selectModel(single.page, single.selectors, model, { preserveCurrent: true })
  expect(single.state.clicks).toEqual([])
})

test("selection searches the same window space: off-window radio selects and proves checked union", async () => {
  const rows = [row("a", "Model A", { checked: true }), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const { page, state, selectors, menu } = pickerFixture({ rows, windowSize: 2, scrollable: true })
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  const target = [...models.values()][3]
  state.open = true
  await selectModel(page, selectors, target, FAST)
  expect(state.clicks).toEqual(["d"])
  expect([...state.checked]).toEqual(["d"])
  // Preserve-current proof with the checked model off the initial window.
  state.open = true; menu.scrollTop = 0
  await selectModel(page, selectors, target, { preserveCurrent: true, ...FAST })
  expect(state.clicks).toEqual(["d"])
})

test("collectPickerRows target mode stops at the target and reports absence at the bottom", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const { page, selectors } = pickerFixture({ rows, windowSize: 2, scrollable: true })
  const found = await collectPickerRows(page, selectors, { targetValue: "d", settleMs: 5, stabilityMs: 5 })
  expect(found.targetFound).toBe(true)
  const absentFixture = pickerFixture({ rows, windowSize: 2, scrollable: true })
  const absent = await collectPickerRows(absentFixture.page, absentFixture.selectors,
    { targetValue: "missing", settleMs: 5, stabilityMs: 5 })
  expect(absent.targetFound).toBe(false)
  expect(absent.complete).toBe(true)
})

test("selection checked proof covers the union: second checked row off-window refuses", async () => {
  const rows = [row("a", "Model A", { checked: true }), row("b", "Model B"),
    row("c", "Model C"), row("d", "Model D", { checked: true })]
  const { page, state, selectors } = pickerFixture({ rows, windowSize: 2, scrollable: true })
  await expect(selectModel(page, selectors,
    { value: "d", name: "Model D", fullName: "Model D" }, FAST))
    .rejects.toThrow("BROWSER_MODEL_UNAVAILABLE")
  expect(state.clicks).toEqual([])
})

test("checked identity flipping during discovery is incomplete, no list", async () => {
  // H49-8: a checked flip mid-collection means the windows are
  // not one snapshot, named precisely as INCOMPLETE (not the
  // older generic AMBIGUOUS); still no list is advertised.
  const rows = [row("a", "Model A", { checked: true }), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const { page, selectors } = pickerFixture({
    rows, windowSize: 2, scrollable: true,
    onScroll: (state) => { state.checked = new Set(["b"]) }
  })
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("composer mutation during read-only discovery fails precise and is not cleared", async () => {
  const rows = [row("a", "Model A"), row("b", "Model B"), row("c", "Model C"), row("d", "Model D")]
  const { page, state, selectors } = pickerFixture({
    rows, windowSize: 2, scrollable: true, composerValue: "draft",
    onScroll: (s) => { s.composerValue = "draft changed by site" }
  })
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  expect(state.composerValue).toBe("draft changed by site")
})

// --- Native select ----------------------------------------------------------
function nativeFixture(options, { busy = false, enabled = true } = {}) {
  const queried = []
  // One persistent composer element (cycle 59 H58-3 identity stamp):
  // a fresh object per evaluate models a remount, not a stable tab.
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      locator: (selector) => { queried.push(selector); return control({ evaluateAll: async (fn, arg) => fn(options, arg) }) },
      ...extra
    }
    return locator
  }
  const select = control({
    isEnabled: async () => enabled,
    getAttribute: async (name) => name === "aria-busy" && busy ? "true" : null
  })
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => typeof arg === "string" && arg.includes("recaptcha") ? false : { width: 1, height: 1 },
    locator: (selector) => { queried.push(selector)
      if (selector === "#model") return select
      if (selector === "#provider") return control({
        locator: (inner) => { queried.push(inner); return control({
          evaluateAll: async (fn, arg) => fn([
            { value: "provider-a", label: "Provider A", textContent: "Provider A",
              disabled: false, hidden: false, selected: true,
              getAttribute: () => null, closest: () => null }], arg) }) } })
      return control() }
  }
  return { page, queried }
}
const nativeOption = (value, label, extra = {}) => ({
  value, label, textContent: label, disabled: false, hidden: false,
  closest: () => null, ...extra
})

test("native zero-enabled settled catalogue is EMPTY; provider read for scope only, never listed", async () => {
  const g4f = siteById("g4f")
  const { page, queried } = nativeFixture([
    nativeOption("", "Models 0"),
    nativeOption("locked", "Locked", { disabled: true })
  ])
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => (fakeNow += 31_000)
  try {
    await expect(discoverUIModels(page, g4f, selectorMap(g4f)))
      .rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
  } finally { Date.now = realNow }
  expect(queried).toContain("#provider")
})

test("native exact duplicates dedupe, conflicting labels ambiguous, raw disabled retained in counts", async () => {
  const g4f = siteById("g4f")
  const ok = nativeFixture([
    nativeOption("", "Pick"),
    nativeOption("a", "Model A"), nativeOption("a", "Model A"),
    nativeOption("off", "Off Model", { disabled: true })
  ])
  const models = await discoverUIModels(ok.page, g4f, selectorMap(g4f))
  expect(models.size).toBe(1)
  expect(models.catalogue.counts.raw).toBe(4)
  expect(models.catalogue.counts.disabled).toBe(2)
  const conflict = nativeFixture([nativeOption("a", "Model A"), nativeOption("a", "Other A")])
  await expect(discoverUIModels(conflict.page, g4f, selectorMap(g4f)))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

// --- Assistant surplus ------------------------------------------------------
function surplusPage(texts) {
  const state = { composerValue: "", answers: [], sent: 0 }
  // One persistent composer element (H58-3 identity stamp).
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const selectors = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => typeof arg === "string" && arg.includes("recaptcha") ? false
      : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
      : arg && typeof arg === "object" && arg.token ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === selectors.assistant) return control({
        count: async () => state.answers.length,
        nth: (index) => control({
          innerText: async () => state.answers[index],
          locator: () => control({ count: async () => 1 })
        }),
        evaluateAll: async (fn, arg) => fn(state.answers.map((text) => ({ innerText: text })), arg)
      })
      if (selector === selectors.error) return control({ count: async () => 0 })
      if (selector === selectors.busy) return control({ evaluateAll: async (fn, arg) => fn([], arg) })
      if (selector === selectors.composer) return control({
        fill: async (text) => { state.composerValue = text }
      })
      if (selector === selectors.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => { state.sent++; state.composerValue = ""; state.answers.push(...texts) }
      })
      return control()
    }
  }
  return { page, state, selectors }
}

test("distinct surplus assistant texts are ambiguous, never the second provider error as answer", async () => {
  const { page, state, selectors } = surplusPage(
    ["Provider error: default unavailable", "Provider error: fallback unavailable"])
  await expect(sendChat(page, gemma, selectors, { prompt: "hello", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(state.sent).toBe(1)
})

// --- Persian byte bounds ----------------------------------------------------
test("transcript bounds count UTF-8 bytes, not UTF-16 code units (Persian)", () => {
  // 100k Persian letters = 200k bytes: inside the 256k byte bound.
  expect(transcriptOf([{ role: "user", content: FA.repeat(25_000) }]).length).toBeGreaterThan(0)
  // 140k Persian letters = 280k bytes: over, though only 140k code units.
  expect(() => transcriptOf([{ role: "user", content: FA.repeat(35_000) }]))
    .toThrow("BROWSER_TRANSCRIPT_TOO_LARGE")
  // Tool result: 50k Persian letters = 100k bytes over the 96k bound.
  expect(() => transcriptOf([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call_1", name: "read", content: FA.repeat(12_500) }
  ])).toThrow("BROWSER_TRANSCRIPT_TOO_LARGE")
})
