// Deep ordered mapping mechanism fixtures: surface/mode inventory,
// completeness reporting, picker completeness. Evidence names only:
// Arena modes/modalities come from docs/ARENA-PUBLIC-CATALOGUE.md
// (2026-12-19 anonymous review); un-evidenced names are not invented.
import { test, expect } from "bun:test"
import { SITES, siteById, selectorMap, mappingReport, SITE_SURFACES } from "../../src/browser/sites.mjs"
import { discoverUIModels } from "../../src/browser/ui.mjs"

test("every site has a surface inventory with states, controls and picker facts", () => {
  for (const site of SITES) {
    const surface = SITE_SURFACES[site.id]
    expect(surface).toBeDefined()
    expect(surface.states).toEqual(expect.arrayContaining(
      ["empty", "typing", "generating", "done", "error", "challenge", "login"]))
    expect(surface.controls.length).toBeGreaterThan(0)
    for (const control of surface.controls) {
      expect(typeof control.role).toBe("string")
      expect(["unique", "usable-unique", "counted", "unmapped"]).toContain(control.uniqueness)
    }
    expect(surface.picker).toBeDefined()
    for (const flag of ["checkedState", "disabledSemantics", "upgradeBadge", "search", "scroll", "virtualized"])
      expect(surface.picker[flag]).toBeDefined()
  }
})

test("arena modes are evidence-named, chat unmapped for every mode", () => {
  const arena = SITE_SURFACES.arena
  const names = arena.modes.map((mode) => mode.name)
  // Evidenced 2026-12-19: Mode choices Chat/Agent; modalities
  // Image/Web Search/Code/Text/Auto (+Video on the Code view).
  expect(names).toEqual(expect.arrayContaining(["Chat", "Agent", "Text", "Code", "Auto", "Image", "Web Search"]))
  // Not in repo evidence: never represented as real modes.
  expect(names).not.toContain("Battle")
  expect(names).not.toContain("Max")
  for (const mode of arena.modes) {
    expect(mode.chatMapped).toBe(false)
    expect(["selectable", "orchestrator-chosen", "unavailable"]).toContain(mode.availability)
    expect(typeof mode.reason).toBe("string")
    expect(mode.reason.length).toBeGreaterThan(0)
  }
  const agent = arena.modes.find((mode) => mode.name === "Agent")
  expect(agent.availability).toBe("orchestrator-chosen")
  const report = mappingReport(siteById("arena"), selectorMap(siteById("arena")))
  expect(report.chatReady).toBe(false)
  expect(report.modes.every((mode) => !mode.chatMapped)).toBe(true)
})

test("mapping report names missing pieces per site, ready only for duck/gemma/deepseek-driver", () => {
  const reports = SITES.map((site) => mappingReport(site, selectorMap(site)))
  expect(reports.filter((report) => report.chatReady).map((report) => report.site))
    .toEqual(["duckai", "gemma", "deepseek"])
  const g4f = reports.find((report) => report.site === "g4f")
  expect(g4f.turnMode).toBe("assistant")
  expect(g4f.missing).toContain("assistant")
  expect(g4f.pickerReady).toBe(true)
  const t3 = reports.find((report) => report.site === "t3-chat")
  expect(t3.missing).toContain("assistant")
  expect(t3.pickerReady).toBe(false)
  for (const report of reports) expect(report.liveChatVerified).toBe(false)
})

test("duplicate visible model labels refuse discovery instead of guessing", async () => {
  const rows = [
    { value: "Same Model", name: "Same Model" },
    { value: "Same Model", name: "Same Model" }
  ]
  const page = pickerPage(rows)
  await expect(discoverUIModels(page, siteById("gemma"), selectorMap(siteById("gemma"))))
    .rejects.toThrow("BROWSER_CATALOGUE_AMBIGUOUS")
})

test("virtualized picker (aria-setsize beyond rendered) scrolls the visible menu or fails precise", async () => {
  // Rendered window grows as the menu is scrolled through the visible UI.
  let windowSize = 2
  const all = ["Model A", "Model B", "Model C", "Model D"]
  const page = pickerPage(() => all.slice(0, windowSize).map((name) => ({ value: name, name })),
    { setSize: 4, onScroll: () => { windowSize = Math.min(4, windowSize + 2) } })
  const models = await discoverUIModels(page, siteById("gemma"), selectorMap(siteById("gemma")))
  expect([...models.values()].map((model) => model.name).sort()).toEqual(all)

  // A menu that never renders the rest fails closed, never advertises partial.
  const stuck = pickerPage(() => all.slice(0, 2).map((name) => ({ value: name, name })),
    { setSize: 4, onScroll: () => {} })
  await expect(discoverUIModels(stuck, siteById("gemma"), selectorMap(siteById("gemma"))))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

function pickerPage(rowsOrFn, { setSize = null, onScroll = null } = {}) {
  const rows = () => typeof rowsOrFn === "function" ? rowsOrFn() : rowsOrFn
  // Every row sits in the one picker menu container: aria-expanded
  // alone no longer proves ownership (H79-7).
  const menuContainer = { getAttribute: () => null }
  const optionNodes = () => rows().map((row) => {
    const attrs = {}
    return {
      innerText: row.name,
      getAttribute: (name) => name === "aria-setsize" && setSize
        ? String(setSize) : attrs[name] ?? null,
      setAttribute: (name, value) => { attrs[name] = value },
      hasAttribute: (name) => name in attrs,
      matches: () => false,
      closest: () => menuContainer,
      querySelectorAll: () => [],
      parentElement: menuContainer,
      getRootNode: () => ({})
    }
  })
  // Persistent composer element + evaluate argument (H61-6 stamp).
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const selectors = selectorMap(siteById("gemma"))
  return {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (typeof arg === "string" && arg.includes("recaptcha")) return false
      if (arg && typeof arg === "object" && arg.scrollPicker) { onScroll?.(); return true }
      return { width: 1280, height: 800 }
    },
    locator: (selector) => {
      if (selector === selectors.modelOptions) return control({
        count: async () => rows().length,
        evaluateAll: async (fn, arg) => fn(optionNodes(), arg)
      })
      if (selector === selectors.modelTrigger) return control({
        getAttribute: async (name) => name === "aria-expanded" ? "true" : null
      })
      return control()
    }
  }
}
