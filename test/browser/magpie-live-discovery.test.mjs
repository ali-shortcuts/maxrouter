// Magpie live proof 2026-12-20: Duck.ai connect discovered 6 models,
// but gateway catalogue discovery then failed reproducibly with
// BROWSER_LAYOUT_CHANGED "composer control is missing or duplicated"
// while the same profile/page showed exactly one visible composer
// ~1.9 s after navigation start (domcontentloaded ~1.1 s). Under
// host load (eight providers discovering) hydration crosses the
// 2 s usableVisible settle bound, so read-only discovery must wait
// longer for the composer to appear; a composer that never appears
// still fails closed. Stub DOM only, no website traffic.
import { test, expect } from "bun:test"
import { discoverUIModels } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

test("discovery waits boundedly for a late-hydrating composer", async () => {
  const selectors = { composer: "#composer", send: "#send", modelSelect: "#models" }
  const started = Date.now()
  const composerNode = {
    isContentEditable: false, value: "", innerText: "",
    getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 40, width: 200, height: 40 }),
    matches: () => false, getAttribute: () => null,
    parentElement: null, getRootNode: () => ({})
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://duck.ai/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async () => false,
    locator: (selector) => {
      if (selector === selectors.composer) return control({
        // Composer hydrates after the old 2 s settle bound.
        count: async () => Date.now() - started > 2600 ? 1 : 0
      })
      if (selector === selectors.modelSelect) return control({
        locator: () => control({
          evaluateAll: async (fn) => fn([{
            value: "a", label: "Model A", textContent: "Model A",
            disabled: false, hidden: false, selected: true,
            closest: () => null
          }])
        })
      })
      return control()
    }
  }
  const models = await discoverUIModels(page, siteById("duckai"), selectors)
  expect(models.size).toBe(1)
})
