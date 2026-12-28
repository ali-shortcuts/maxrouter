import { describe, expect, test } from "bun:test"
import { discoverUIModels } from "../../src/browser/ui.mjs"
import { probeClearanceState, waitForHumanClearance }
  from "../../src/browser/human-clearance.mjs"
import { navigateSite, recordedNavigationFailure,
  assertNavigationAllowed } from "../../src/browser/navigation.mjs"
import { selectorMap, siteById } from "../../src/browser/sites.mjs"

// Cycle 81 lane A: H79-7 picker ownership unlinked, H79-11 human
// clearance on a foreign page, H79-12 foreign-origin 2xx redirect.

describe("H79-12 navigation origin binding", () => {
  test("foreign-origin 2xx redirect refuses and preserves hard failure", async () => {
    let status = 403, url = "https://arena.ai/"
    const page = { url: () => url,
      goto: async () => { url = "https://arena.ai/"; return { status: () => status } } }
    await expect(navigateSite(page, siteById("arena")))
      .rejects.toThrow("BROWSER_ACCESS_DENIED")
    status = 200
    page.goto = async () => { url = "https://evil.example/phish"; return { status: () => 200 } }
    const error = await navigateSite(page, siteById("arena")).catch((e) => e)
    expect(error.message).toBe("BROWSER_NAVIGATION_FAILED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.nextStep).toContain("different origin")
    // The recorded 403 is neither cleared nor laundered.
    expect(recordedNavigationFailure(page)).toBe("BROWSER_ACCESS_DENIED")
    expect(() => assertNavigationAllowed(page)).toThrow("BROWSER_ACCESS_DENIED")
  })

  test("response URL foreign origin refuses even if page URL lags", async () => {
    const page = { url: () => "https://arena.ai/",
      goto: async () => ({ status: () => 200, url: () => "https://evil.example/" }) }
    const error = await navigateSite(page, siteById("arena")).catch((e) => e)
    expect(error.message).toBe("BROWSER_NAVIGATION_FAILED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(recordedNavigationFailure(page)).toBe("BROWSER_NAVIGATION_FAILED")
  })

  test("on-origin 2xx still clears; unreadable URL evidence fails closed", async () => {
    let status = 429
    const page = { url: () => "https://arena.ai/chat",
      goto: async () => ({ status: () => status, url: () => "https://arena.ai/chat" }) }
    await expect(navigateSite(page, siteById("arena")))
      .rejects.toThrow("BROWSER_RATE_LIMITED")
    status = 200
    expect((await navigateSite(page, siteById("arena"))).status()).toBe(200)
    expect(recordedNavigationFailure(page)).toBeNull()
    const broken = { goto: async () => ({ status: () => 200,
      url: () => { throw new Error("raw") } }) }
    await expect(navigateSite(broken, siteById("arena")))
      .rejects.toThrow("BROWSER_NAVIGATION_FAILED")
  })
})

describe("H79-11 human clearance origin binding", () => {
  test("page leaving origin mid-probe never clears", async () => {
    let url = "https://arena.ai/", evaluates = 0
    const page = { url: () => url, title: async () => "Arena",
      evaluate: async () => { evaluates += 1
        url = "https://evil.example/"
        return evaluates === 1 ? false : 1 } }
    const result = await probeClearanceState(page, siteById("arena"),
      { timeoutMs: 2000 })
    expect(result.state).toBe("unknown-drift")
    expect(result.onSite).toBe(false)
    expect(result.innerStage).toBe("origin-mismatch")
    expect(result.nextStep).toContain("left the website origin")
  })

  test("foreign page at probe start is never evaluated", async () => {
    let evaluates = 0
    const page = { url: () => "https://evil.example/",
      title: async () => "Arena",
      evaluate: async () => { evaluates += 1; return 1 } }
    const result = await probeClearanceState(page, siteById("arena"))
    expect(result.state).toBe("unknown-drift")
    expect(evaluates).toBe(0)
  })

  test("wait loop downgrades cleared verdict with off-origin proof", async () => {
    const result = await waitForHumanClearance({}, siteById("arena"), {
      timeoutMs: 120, pollMs: 25,
      probe: async () => ({ state: "cleared-login", onSite: false })
    })
    expect(result.cleared).toBe(false)
    expect(result.state).toBe("unknown-drift")
  })
})

// Minimal picker fake: rows are real nodes the in-page functions run
// against, so container/link/tagging proofs execute for real.
function pickerPage({ linkId = null, linked = false, container = null,
  onTriggerClick = null } = {}) {
  const site = siteById("gemma")
  const selectors = selectorMap(site)
  const rows = ["Model A", "Delete chat", "Manage subscription"].map((name) => {
    const attrs = new Map()
    return { name, attrs,
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, v),
      closest: () => container }
  })
  const state = { triggerClicks: 0, rowClicks: 0, selectors }
  const catalogueRows = rows.map((row, i) => ({
    value: row.name, name: row.name, badges: [], disabled: false,
    upgrade: false, locked: false, checked: i === 0,
    posinset: null, setsize: null }))
  const probe = { rendered: 3, setSize: null, setSizes: [],
    hasPosinset: false, maxPosinset: null, posinsets: [],
    scrollable: false, scrollTop: null, scrollHeight: null,
    clientHeight: null, atBottom: true, canScrollDown: false,
    clipped: false, spacer: false, transformed: false, bottomGap: false,
    windowSignals: [], checkedValues: ["Model A"], scrolled: false,
    filter: { present: false, count: 0, prefilled: false,
      composerInsideMenu: false, filterIsComposer: false,
      chips: { present: false, labels: [], activeLabels: [] } } }
  const withDocument = (fn) => {
    const prev = globalThis.document
    globalThis.document = { getElementById: (id) => id === linkId
      ? { contains: (node) => linked && rows.includes(node) } : null }
    try { return fn() } finally { globalThis.document = prev }
  }
  function loc(sel) {
    const l = {
      filter: () => l, first: () => l, nth: () => l,
      count: async () => sel === selectors.modelOptions ? rows.length : 1,
      evaluate: async (fn, arg) => {
        // H85-2 (8f51ce8d): usableVisible passes an options
        // object ({ anchorSelector, exactTextLabel }), not the
        // bare anchor selector string this fixture first read.
        if (arg === selectors.send || arg === null
            || arg?.anchorSelector === selectors.send)
          return { viewportArea: 1000, near: true, anchorSeen: true,
            sharedDepth: 1, distance: 0, labelKind: 1, disabled: false,
            readOnly: false, exactLabelOk: true }
        if (typeof arg === "string") { page._stamp = arg; return arg }
        if (String(fn).includes("__maxrouterComposerKey")) return page._stamp
        return ""
      },
      evaluateAll: async (fn, arg) => {
        if (Array.isArray(arg)) return withDocument(() => fn(rows, arg))
        if (arg && typeof arg === "object")
          return { rows: catalogueRows, probe }
        return fn(rows, arg)
      },
      isEditable: async () => true, isEnabled: async () => true,
      innerText: async () => "Model A",
      getAttribute: async (name) => name === "aria-expanded" ? "true"
        : name === "aria-controls" ? linkId : null,
      click: async () => {
        if (sel === selectors.modelOptions) state.rowClicks += 1
        else { state.triggerClicks += 1; onTriggerClick?.() }
      },
      waitFor: async () => {}
    }
    return l
  }
  const page = { url: () => "https://gemmaai.online/chat",
    isClosed: () => false, locator: loc,
    evaluate: async () => false,
    keyboard: { press: async () => {} }, on: () => {}, off: () => {} }
  return { page, site, selectors, state }
}

describe("H79-7 picker ownership link", () => {
  test("expanded trigger beside container-less foreign rows refuses, nothing clicked", async () => {
    const { page, site, selectors, state } = pickerPage()
    const error = await discoverUIModels(page, site, selectors)
      .catch((e) => e)
    expect(error.message).toContain("BROWSER_LAYOUT_CHANGED")
    expect(error.message).toContain("could not be proven to belong")
    expect(error.innerStage).toBe("model-picker")
    expect(error.nextStep).toContain("never read or clicked")
    expect(state.rowClicks).toBe(0)
  }, 10_000)

  test("trigger naming a container that excludes visible rows refuses before any click", async () => {
    const { page, site, selectors, state } =
      pickerPage({ linkId: "model-menu", linked: false })
    const error = await discoverUIModels(page, site, selectors)
      .catch((e) => e)
    expect(error.message).toContain("does not contain the visible rows")
    expect(error.innerStage).toBe("model-picker")
    expect(state.triggerClicks).toBe(0)
    expect(state.rowClicks).toBe(0)
  })

  test("trigger-linked rows in one container still catalogue", async () => {
    const container = {}
    const { page, site, selectors } =
      pickerPage({ linkId: "model-menu", linked: true, container })
    const models = await discoverUIModels(page, site, selectors)
    expect([...models.values()].map((m) => m.name))
      .toContain("Model A")
  })
})
