// Lane 1 model discovery/listing hardening: adversarial duplicate
// labels, mixed-classification duplicates, aria drift, native-select
// (G4F) zero-enabled shapes, long/router labels, scoped-identity and
// stale-cache collisions. Stub DOM only; no live site, no dispatch.
import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { discoverUIModels } from "../../src/browser/ui.mjs"
import {
  assessCatalogueCompleteness, createModelIdentity, legacyModelId
} from "../../src/browser/model-identity.mjs"
import { modelRecords } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const FAST = { pickerCollect: { settleMs: 2, stabilityMs: 2, maxSteps: 8, maxMs: 5_000 } }
const gemma = siteById("gemma")
const g4f = siteById("g4f")

// --- Minimal picker fake ----------------------------------------------------
class FakeNode {
  constructor(tag, { attrs = {}, text = "" } = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.ownText = text
    this.children = []
    this.parentElement = null
    this.__style = { overflowY: "visible", display: "block", visibility: "visible", opacity: "1", pointerEvents: "auto" }
    this.__rect = { width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }
    this.scrollHeight = 0
    this.clientHeight = 0
    this.scrollTop = 0
    this.value = attrs.value ?? ""
    this.isContentEditable = false
  }
  get innerText() {
    return [this.ownText, ...this.children.map((child) => child.innerText)].filter(Boolean).join("\n")
  }
  get textContent() { return this.innerText }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node) } return this }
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
      const attr = /^([a-z]*)\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(part)
      if (attr) return (!attr[1] || this.tagName === attr[1].toUpperCase()) &&
        (attr[3] === undefined ? attr[2] in this.attrs : String(this.attrs[attr[2]]) === attr[3])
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

function pickerFixture(rows, { containerError = false } = {}) {
  const state = { open: true }
  const body = new FakeNode("body")
  const html = new FakeNode("html"); html.append(body)
  const composer = new FakeNode("textarea", { attrs: { id: "composer" } })
  const trigger = new FakeNode("button", { attrs: { id: "trigger", "aria-expanded": "true" } })
  const menu = new FakeNode("div", { attrs: { role: "menu", id: "menu" } })
  const optionNodes = rows.map((row) => {
    const attrs = { role: "menuitemradio", "data-testid": row.value,
      "aria-checked": row.checked ? "true" : "false" }
    if (row.locked) attrs["data-locked"] = "true"
    if (row.disabled) attrs.disabled = ""
    const node = new FakeNode("button", { attrs, text: row.name })
    if (row.outside) body.append(node); else menu.append(node)
    return node
  })
  body.append(trigger, menu, composer)
  menu.clientHeight = rows.length * 32
  menu.scrollHeight = menu.clientHeight
  const selectors = {
    composer: "#composer", send: "#send", modelTrigger: "#trigger",
    modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid"
  }
  const withGlobals = (fn, arg) => {
    const prevDoc = globalThis.document, prevStyle = globalThis.getComputedStyle
    globalThis.document = {
      documentElement: html, body,
      querySelectorAll: (selector) => {
        if (selector === selectors.composer) return [composer]
        if (selector === selectors.modelTrigger) return [trigger]
        if (selector === selectors.modelOptions) return state.open ? optionNodes : []
        return body.querySelectorAll(selector)
      },
      getElementById: (id) => body.descendants().find((node) => node.attrs.id === id) || null
    }
    globalThis.getComputedStyle = (node) => node.__style
    try { return fn(arg) } finally {
      globalThis.document = prevDoc; globalThis.getComputedStyle = prevStyle
    }
  }
  const control = (node, extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, innerText: async () => node?.innerText ?? "",
      getAttribute: async (name) => node?.getAttribute(name) ?? null,
      evaluate: async (fn, arg) => withGlobals(() => fn(node, arg)),
      evaluateAll: async (fn, arg) => withGlobals(() => fn([], arg)),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async (key) => { if (key === "Escape") state.open = false } },
    evaluate: async (fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : withGlobals(fn, arg),
    locator: (selector) => {
      if (selector === selectors.modelOptions) return control(null, {
        count: async () => state.open ? optionNodes.length : 0,
        evaluateAll: async (fn, arg) => {
          if (containerError && fn.toString().includes("closest"))
            throw new Error("detached")
          return withGlobals(() => fn(state.open ? optionNodes : [], arg))
        },
        first: () => ({ waitFor: async ({ state: wanted }) => {
          if (wanted === "hidden" && state.open) throw new Error("still visible")
          if (wanted === "visible" && !state.open) throw new Error("not visible")
        } })
      })
      if (selector === selectors.modelTrigger) return control(trigger)
      if (selector === selectors.composer) return control(composer)
      return control(null)
    }
  }
  return { page, selectors, state }
}

// --- Native select fake -----------------------------------------------------
function nativeFixture(options, { busy = false, enabled = true, selectAttrs = {} } = {}) {
  const queried = []
  // One persistent composer element (H58-3 identity stamp): a
  // fresh object per evaluate models a remount and the catalogue
  // boundary rightly refuses BROWSER_CONVERSATION_CONFLICT.
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      locator: (selector) => {
        queried.push(selector)
        return control({ evaluateAll: async (fn, arg) => fn(options, arg) })
      },
      ...extra
    }
    return locator
  }
  const select = control({
    isEnabled: async () => enabled,
    getAttribute: async (name) =>
      name === "aria-busy" && busy ? "true" : selectAttrs[name] ?? null
  })
  const providerOptions = [
    nativeOption("provider-a", "Provider A", { selected: true }),
    nativeOption("provider-b", "Provider B")
  ]
  const providerSelect = control({
    locator: (selector) => {
      queried.push(selector)
      return control({ evaluateAll: async (fn, arg) => fn(providerOptions, arg) })
    }
  })
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : { width: 1, height: 1 },
    locator: (selector) => { queried.push(selector)
      return selector === "#model" ? select
        : selector === "#provider" ? providerSelect : control() }
  }
  return { page, queried }
}
const nativeOption = (value, label, extra = {}) => {
  const { attrs = {}, group = null, ...rest } = extra
  return {
    value, label, textContent: label, disabled: false, hidden: false, selected: false,
    getAttribute: (name) => attrs[name] ?? null,
    closest: (selector) => {
      if (!group) return null
      if (selector === "optgroup[disabled]") return group.disabled ? group : null
      const match = /\[([a-z-]+)="([^"]*)"\]/.exec(selector)
      return match && group.attrs?.[match[1]] === match[2] ? group : null
    },
    ...rest
  }
}
async function withFastClock(fn) {
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => (fakeNow += 31_000)
  try { return await fn() } finally { Date.now = realNow }
}

// --- Mixed-classification duplicate identity --------------------------------
test("assess: selectable value also rendered locked/disabled/upgrade is ambiguous, never complete", () => {
  for (const flag of [{ locked: true }, { disabled: true }, { upgrade: true }]) {
    const rawRows = [
      { value: "a", name: "Model A" },
      { value: "a", name: "Model A", ...flag },
      { value: "b", name: "Model B" }
    ]
    const assessment = assessCatalogueCompleteness({
      site: "gemma", rawRows,
      parsedRows: [{ value: "a", name: "Model A" }, { value: "b", name: "Model B" }],
      secondReadRows: rawRows, allowExactDuplicates: true
    })
    expect(assessment.complete).toBe(false)
    expect(assessment.reasons.map((r) => r.code)).toContain("duplicate-value-conflict")
  }
})

test("picker: selectable row shadowed by a locked row with the same value is ambiguous", async () => {
  const { page, selectors } = pickerFixture([
    { value: "a", name: "Model A", checked: true },
    { value: "a", name: "Model A", locked: true },
    { value: "b", name: "Model B" }
  ])
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

test("native: selectable option shadowed by a disabled option with the same value is ambiguous", async () => {
  const { page } = nativeFixture([
    nativeOption("a", "Model A"),
    nativeOption("a", "Model A", { disabled: true }),
    nativeOption("b", "Model B")
  ])
  await expect(discoverUIModels(page, g4f, selectorMap(g4f)))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

test("picker: exact duplicate locked rows do not block the selectable catalogue", async () => {
  const { page, selectors } = pickerFixture([
    { value: "a", name: "Model A", checked: true },
    { value: "pro", name: "Pro Model", locked: true },
    { value: "pro", name: "Pro Model", locked: true },
    { value: "b", name: "Model B" }
  ])
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  expect([...models.values()].map((m) => m.value).sort()).toEqual(["a", "b"])
})

// --- Partial DOM / foreign menu options -------------------------------------
test("picker: options split between a menu container and outside it are not a catalogue", async () => {
  const { page, selectors } = pickerFixture([
    { value: "a", name: "Model A", checked: true },
    { value: "b", name: "Model B" },
    { value: "foreign", name: "Profile", outside: true }
  ])
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_LAYOUT_CHANGED")
})

test("picker: container proof failure fails closed instead of listing unproven options", async () => {
  const { page, selectors } = pickerFixture([
    { value: "a", name: "Model A", checked: true },
    { value: "b", name: "Model B" }
  ], { containerError: true })
  await expect(discoverUIModels(page, gemma, selectors, FAST))
    .rejects.toThrow("BROWSER_LAYOUT_CHANGED")
})

// --- Native aria drift / zero-enabled ---------------------------------------
test("native: aria-disabled and aria-hidden options are not selectable models", async () => {
  const variants = [
    nativeOption("a", "Model A", { attrs: { "aria-disabled": "true" } }),
    nativeOption("a", "Model A", { attrs: { "aria-hidden": "true" } }),
    nativeOption("a", "Model A", { group: { attrs: { "aria-disabled": "true" } } }),
    nativeOption("a", "Model A", { group: { attrs: { "aria-hidden": "true" } } })
  ]
  for (const shadowed of variants) {
    const { page } = nativeFixture([shadowed, nativeOption("b", "Model B")])
    const models = await discoverUIModels(page, g4f, selectorMap(g4f))
    expect([...models.values()].map((m) => m.value)).toEqual(["b"])
    expect([...models.values()][0].scope.provider).toBe("provider-a")
    expect(models.catalogue.scope.provider).toBe("provider-a")
  }
})

test("native zero-enabled via aria-disabled is EMPTY, never a listed model", async () => {
  const { page, queried } = nativeFixture([
    nativeOption("", "Models 0"),
    nativeOption("a", "Model A", { attrs: { "aria-disabled": "true" } })
  ])
  await withFastClock(async () => {
    await expect(discoverUIModels(page, g4f, selectorMap(g4f)))
      .rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
  })
  // Provider options are read only for the selected scope value,
  // never listed as models.
  expect(queried).toContain("#provider")
})

test("native: aria-disabled select is unavailable even when the disabled property is false", async () => {
  const { page } = nativeFixture(
    [nativeOption("a", "Model A")],
    { selectAttrs: { "aria-disabled": "true" } })
  await withFastClock(async () => {
    await expect(discoverUIModels(page, g4f, selectorMap(g4f)))
      .rejects.toThrow("BROWSER_CATALOGUE_UNAVAILABLE")
  })
})

test("native: multiple-select and two selected options fail closed", async () => {
  const multiple = nativeFixture(
    [nativeOption("a", "Model A"), nativeOption("b", "Model B")],
    { selectAttrs: { multiple: "" } })
  await expect(discoverUIModels(multiple.page, g4f, selectorMap(g4f)))
    .rejects.toThrow("BROWSER_CATALOGUE_UNAVAILABLE")
  const twoSelected = nativeFixture([
    nativeOption("a", "Model A", { selected: true }),
    nativeOption("b", "Model B", { selected: true })
  ])
  await expect(discoverUIModels(twoSelected.page, g4f, selectorMap(g4f)))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

// --- Long labels / router honesty -------------------------------------------
test("long label over 512 chars keeps router kind and survives host listing", async () => {
  const longRouter = `${"x".repeat(590)} Router`
  const identity = createModelIdentity({ site: "duckai", value: "long-router", name: longRouter })
  expect(identity.kind).toBe("router")
  expect(identity.orchestratorChosen).toBe(true)
  expect(identity.name).toBeNull()

  const { page, selectors } = pickerFixture([
    { value: "long-router", name: longRouter, checked: true },
    { value: "b", name: "Model B" }
  ])
  const models = await discoverUIModels(page, gemma, selectors, FAST)
  const row = [...models.values()].find((m) => m.value === "long-router")
  expect(row.kind).toBe("router")
  expect(row.orchestratorChosen).toBe(true)
  const records = modelRecords(models, "gemma")
  expect(Object.keys(records)).toHaveLength(2)
  expect(records[row.id].kind).toBe("router")
  expect(records[row.id].orchestratorChosen).toBe(true)
})

// --- Scoped identity / stale cache collision --------------------------------
test("legacy id present in two scoped cached catalogues is ambiguous, never first-scope wins", async () => {
  const runtime = new BrowserRuntime("arena", { selectors: {
    composer: "#composer", send: "#send", newChat: "#new",
    assistant: ".answer", busy: ".busy", modelSelect: "#model"
  } })
  const profile = randomUUID()
  try {
    const scoped = (modality) => {
      const identity = createModelIdentity({
        site: "arena", mode: "Chat", modality, value: "shared", name: "Shared Model" })
      const row = {
        id: identity.id, name: "Shared Model", fullName: "Shared Model", value: "shared",
        kind: "named", orchestratorChosen: false, selected: false,
        scope: { site: "arena", mode: "chat", modality, provider: null }
      }
      const models = new Map([[row.id, row]])
      Object.defineProperty(models, "catalogue", { value: Object.freeze({
        complete: true, scope: row.scope }) })
      return { identity, models }
    }
    const text = scoped("text"), code = scoped("code")
    runtime.cacheCatalogue(profile, text.models)
    runtime.cacheCatalogue(profile, code.models)
    expect(runtime.catalogueContaining(profile, text.identity.id)?.has(text.identity.id)).toBe(true)
    expect(runtime.catalogueContaining(profile, code.identity.id)?.has(code.identity.id)).toBe(true)
    expect(() => runtime.catalogueContaining(profile, legacyModelId("shared")))
      .toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
    await expect(runtime.catalogueFor(profile, legacyModelId("shared")))
      .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
  } finally { await runtime.dispose() }
})

// --- Label folding / bidi spoofing ------------------------------------------
test("text identity: labels differing only by invisible format characters are duplicates", () => {
  for (const invisible of ["\u2060", "\u00ad", "\u061c", "\u200e", "\u2063"]) {
    const rawRows = [
      { value: "Model A", name: "Model A" },
      { value: `Model${invisible} A`, name: `Model${invisible} A` }
    ]
    const assessment = assessCatalogueCompleteness({
      site: "gemma", rawRows, parsedRows: rawRows, secondReadRows: rawRows,
      requireUniqueNames: true
    })
    expect(assessment.complete).toBe(false)
    expect(assessment.reasons.map((r) => r.code)).toContain("duplicate-visible-names")
  }
})

test("bidi override in a model label makes the row invalid, never a spoofed listing", () => {
  const rawRows = [
    { value: "a", name: "Model \u202eA" },
    { value: "b", name: "Model B" }
  ]
  const assessment = assessCatalogueCompleteness({
    site: "gemma", rawRows, parsedRows: rawRows, secondReadRows: rawRows
  })
  expect(assessment.complete).toBe(false)
  expect(assessment.reasons.map((r) => r.code)).toContain("skipped-invalid-rows")
})

// --- Provider listing duplicates --------------------------------------------
test("modelRecords: conflicting rows for one scoped identity are dropped, exact duplicates dedupe", () => {
  const identity = createModelIdentity({ site: "gemma", value: "model-x", name: "Model X" })
  const row = (name) => ({
    id: identity.id, name, fullName: name, value: "model-x",
    kind: "named", orchestratorChosen: false,
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  })
  const conflict = modelRecords(new Map([["k1", row("Model X")], ["k2", row("Other X")]]), "gemma")
  expect(conflict[identity.id]).toBeUndefined()
  const exact = modelRecords(new Map([["k1", row("Model X")], ["k2", row("Model X")]]), "gemma")
  expect(exact[identity.id].name).toBe("Model X")
})
