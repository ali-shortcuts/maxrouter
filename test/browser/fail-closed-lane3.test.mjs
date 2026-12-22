import { describe, test, expect } from "bun:test"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { siteById, selectorMap, mergeSelectorMaps } from "../../src/browser/sites.mjs"
import { pageObservation, assessPreflight } from "../../src/browser/preflight.mjs"

// Lane 3: G4F / AskAI / T3 / Infinall fail-closed paths. No live
// browser, network dispatch or login: every page/context is a mock
// that records whether it was touched at all.
const INCOMPLETE = ["g4f", "askai", "t3-chat", "infinall"]
const PROFILE = "11111111-1111-4111-8111-111111111111"
const COOKIE_DOMAIN = {
  g4f: "g4f.dev", askai: "askai.free", "t3-chat": "t3.chat", infinall: "app.infinall.ai"
}

function untouchedRuntime(siteId) {
  const runtime = new BrowserRuntime(siteId)
  const seen = { opened: 0, navigations: [] }
  const page = {
    url: () => "about:blank", isClosed: () => false,
    goto: async (url) => { seen.navigations.push(url); return { status: () => 200 } },
    locator: () => ({ filter: () => ({ count: async () => 0 }) })
  }
  runtime.context = async () => {
    seen.opened++
    return { pages: () => [page], newPage: async () => page,
      close: async () => {}, once: () => {}, off: () => {} }
  }
  return { runtime, seen }
}

describe("incomplete maps fail before any browser is touched", () => {
  for (const id of INCOMPLETE) {
    test(`${id} models() rejects BROWSER_MAPPING_REQUIRED without opening or navigating`, async () => {
      const { runtime, seen } = untouchedRuntime(id)
      try {
        await expect(runtime.models(PROFILE)).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
        expect(seen.opened).toBe(0)
        expect(seen.navigations).toEqual([])
        expect(runtime.lastDiscoveryError()?.code).toBe("BROWSER_MAPPING_REQUIRED")
      } finally { await runtime.dispose() }
    })
    test(`${id} chatTurn rejects BROWSER_MAPPING_REQUIRED without opening or navigating`, async () => {
      const { runtime, seen } = untouchedRuntime(id)
      try {
        await expect(runtime.chatTurn(PROFILE, {
          model: "current", messages: [{ role: "user", content: "must not send" }]
        })).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
        expect(seen.opened).toBe(0)
        expect(seen.navigations).toEqual([])
      } finally { await runtime.dispose() }
    })
  }

  test("a cached catalogue cannot resurrect model selection on an unmapped site", async () => {
    const { runtime, seen } = untouchedRuntime("g4f")
    try {
      // Seed the cache the way a stale/foreign catalogue could exist;
      // the probe must still refuse before touching a page.
      runtime.cacheCatalogue(PROFILE, new Map([["ui2-fixture", {
        id: "ui2-fixture", name: "Fixture", value: "fixture",
        scope: { site: "g4f", mode: null, modality: null, provider: null }
      }]]))
      const probe = await runtime.modelTestProbe(PROFILE)
      await expect(probe.selectModel({
        site: "g4f", model: "ui2-fixture", auth: "guest"
      })).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      expect(seen.opened).toBe(0)
      expect(seen.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })
})

describe("contradictory selector fields in one layer are rejected, never silently dropped", () => {
  test("turn-pair plus assistant in the same custom layer throws INVALID_TURN_MODE", () => {
    expect(() => selectorMap(siteById("g4f"), {
      turnMode: "turn-pair", turn: ".msg", turnAnswer: ".content_inner",
      assistant: ".answer"
    })).toThrow("INVALID_TURN_MODE")
  })
  test("assistant plus turnExclude in the same custom layer throws INVALID_TURN_MODE", () => {
    // turnExclude silently dropped would extract metadata as answer text.
    expect(() => selectorMap(siteById("g4f"), {
      assistant: ".answer", turnExclude: ".meta"
    })).toThrow("INVALID_TURN_MODE")
  })
  test("assistant mode plus turn fields in the same layer throws INVALID_TURN_MODE", () => {
    expect(() => mergeSelectorMaps({}, {
      turnMode: "assistant", turn: ".msg", turnAnswer: ".a"
    })).toThrow("INVALID_TURN_MODE")
  })
  test("cross-layer mode switch still replaces the opposite mode wholesale", () => {
    const switched = selectorMap(siteById("duckai"), {
      turnMode: "turn-pair", turn: ".msg", turnAnswer: ".a"
    })
    expect(switched.assistant).toBeUndefined()
    const back = mergeSelectorMaps(
      { turnMode: "turn-pair", turn: ".msg", turnAnswer: ".a" },
      { assistant: ".answer" })
    expect(back.assistant).toBe(".answer")
    expect(back.turn).toBeUndefined()
    expect(back.turnMode).toBeUndefined()
  })
})

describe("preflight names only the missing map, not invented unknowns", () => {
  for (const id of INCOMPLETE) {
    test(`${id} pageObservation verdict fails on chat-map alone`, async () => {
      const site = siteById(id)
      const page = {
        isClosed: () => false, url: () => site.url,
        evaluate: async () => false,
        locator: () => ({ filter: () => ({
          count: async () => 0, evaluateAll: async () => false
        }) })
      }
      const observed = await pageObservation(page, site, selectorMap(site), {})
      const verdict = assessPreflight(observed, { siteId: id, modelId: "ui2-fixture" })
      expect(verdict.ok).toBe(false)
      expect(verdict.code).toBe("BROWSER_MAPPING_REQUIRED")
      expect(verdict.checks.filter((check) => check.status === "fail")
        .map((check) => check.name)).toEqual(["chat-map"])
      expect(verdict.automaticRetry).toBe(false)
      expect(verdict.dispatched).toBe(false)
    })
  }
})

describe("cookie entry cannot repair a missing map, even when the page cannot be observed", () => {
  for (const id of INCOMPLETE) {
    test(`${id} inline paste with an off-site landing still reports BROWSER_MAPPING_REQUIRED`, async () => {
      const runtime = new BrowserRuntime(id)
      let closed = 0
      // The site redirected away (login/auth host): no on-site page to
      // observe. That must not mask the known missing map as a generic
      // not-ready, and must never finish as a connection.
      const page = {
        url: () => "https://example.invalid/login",
        goto: async () => ({ status: () => 200 }),
        locator: () => { throw new Error("unobservable") }
      }
      runtime.context = async () => ({
        pages: () => [page], clearCookies: async () => {}, addCookies: async () => {},
        close: async () => { closed++ }, once: () => {}, off: () => {}
      })
      try {
        const value = JSON.stringify([{
          name: "session", value: "fixture-only", domain: COOKIE_DOMAIN[id]
        }])
        const flow = await runtime.authorize("cookie-paste", value)
        const result = await flow.callback()
        expect(result.type).toBe("failed")
        expect(result.error).toContain("BROWSER_MAPPING_REQUIRED")
        expect(result.error).toContain("could not be observed")
        expect(result.error).toContain("No chat was sent")
        expect(result.error).not.toContain("fixture-only")
        expect(closed).toBe(1)
        expect(runtime.catalogues.size).toBe(0)
      } finally { await runtime.dispose() }
    })
  }

  test("helper confirm with an off-site landing reports the missing map, not generic not-ready", async () => {
    const runtime = new BrowserRuntime("infinall")
    const page = {
      url: () => "https://example.invalid/login",
      goto: async () => ({ status: () => 200 }),
      locator: () => { throw new Error("unobservable") }
    }
    runtime.context = async () => ({
      pages: () => [page], clearCookies: async () => {}, addCookies: async () => {},
      close: async () => {}, once: () => {}, off: () => {}
    })
    try {
      const flow = await runtime.authorize("cookie-paste")
      const origin = new URL(flow.url).origin
      const value = JSON.stringify([{
        name: "session", value: "fixture-only", domain: "app.infinall.ai"
      }])
      // Import auto-validates in the background (no Confirm click);
      // the import response itself carries the missing-map refusal.
      const confirmed = await fetch(`${flow.url}/cookies`, {
        method: "POST", headers: { origin },
        body: new URLSearchParams({ cookies: value })
      })
      expect(confirmed.status).toBe(409)
      const text = await confirmed.text()
      expect(text).toContain("BROWSER_MAPPING_REQUIRED")
      expect(text).toContain("could not be observed")
      expect(text).toContain("No chat was sent")
      expect(text).not.toContain("fixture-only")
      for (const helper of runtime.helpers) helper.cancel()
      // The confirm already settled the attempt with the precise
      // missing-map code; a later cancel cannot rewrite it.
      await expect(flow.callback()).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
    } finally { await runtime.dispose() }
  })
})

describe("cookie paste prompt diagnostics keep row-level detail", () => {
  test("a malformed row names its row and rule, never its value", async () => {
    const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
    const plugin = await defineBrowserProvider("infinall")({}, { existingBrowser: false })
    try {
      const validate = plugin.auth.methods[1].prompts[0].validate
      const bad = JSON.stringify([{
        name: "bad name!", value: "fixture-only", domain: "app.infinall.ai"
      }])
      const message = validate(bad)
      expect(message).toContain("Cookie row 1: bad-name")
      expect(message).not.toContain("fixture-only")
    } finally { await plugin.dispose() }
  })
})

describe("invalid turn-mode config surfaces precisely, never as a generic failure", () => {
  test("safeFailure preserves INVALID_TURN_MODE", async () => {
    const { safeFailure } = await import("../../src/browser/provider.mjs")
    expect(safeFailure(new Error(
      "INVALID_TURN_MODE: assistant and turn-pair fields must not be combined")))
      .toBe("INVALID_TURN_MODE")
  })
})

describe("manual Google diagnostics name the actual evidence per site", () => {
  test("t3-chat Google refusal names the site and its real methods", async () => {
    const { runtime, seen } = untouchedRuntime("t3-chat")
    try {
      await expect(runtime.authorize("google")).rejects.toThrow(
        "BROWSER_GOOGLE_NOT_AVAILABLE: no Continue with Google was observed on the T3 Chat guest landing or after-send page")
      expect(seen.opened).toBe(0)
    } finally { await runtime.dispose() }
  })
  test("infinall Google refusal says not-observed, not a proven absence", async () => {
    const { runtime, seen } = untouchedRuntime("infinall")
    try {
      await expect(runtime.authorize("google")).rejects.toThrow(
        "BROWSER_GOOGLE_NOT_AVAILABLE: no visibly rendered Continue with Google button has been observed on Infinall")
      await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      expect(seen.opened).toBe(0)
    } finally { await runtime.dispose() }
  })
})
