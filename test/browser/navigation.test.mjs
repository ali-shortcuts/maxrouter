import { test, expect } from "bun:test"
import { SITES, siteById } from "../../src/browser/sites.mjs"
import { navigateSite, navigationFailureCode, navigationFailureMessage, assertNavigationAllowed, recordedNavigationFailure } from "../../src/browser/navigation.mjs"
import { safeFailure } from "../../src/browser/provider.mjs"

for (const [status, code] of [[401, "BROWSER_LOGIN_REQUIRED"], [403, "BROWSER_ACCESS_DENIED"], [429, "BROWSER_RATE_LIMITED"], [404, "BROWSER_SITE_UNAVAILABLE"], [500, "BROWSER_SITE_UNAVAILABLE"], [503, "BROWSER_SITE_UNAVAILABLE"]]) {
  test(`document ${status} is a bounded ${code}, not a successful browser navigation`, async () => {
    let calls = 0
    const page = { goto: async () => { calls++; return { status: () => status,
      text: () => { throw new Error("must not inspect response body") },
      headers: () => { throw new Error("must not inspect headers") } } } }
    await expect(navigateSite(page, siteById("gemma"))).rejects.toThrow(code)
    expect(calls).toBe(1)
    expect(navigationFailureCode(new Error(code))).toBe(code)
    expect(safeFailure(new Error(`${code}: private-url-or-cookie`))).toBe(code)
    expect(navigationFailureMessage(code)).toStartWith(`${code}:`)
    expect(navigationFailureMessage(code)).not.toContain("private-url-or-cookie")
  })
}

test("navigation always uses the exact fixed origin/path and never caller-supplied private links", async () => {
  for (const site of SITES) {
    const calls = []
    const response = { status: () => 200 }
    const page = { goto: async (...args) => { calls.push(args); return response } }
    expect(await navigateSite(page, { ...site, url: "https://unrelated.invalid/private" })).toBe(response)
    expect(calls).toEqual([[site.url, { waitUntil: "domcontentloaded", timeout: 45_000 }]])
  }
})

test("null or malformed document responses fail closed without retry", async () => {
  for (const response of [null, undefined, {}, { status: 200 }, ...[0, 199, 600, NaN, "200"].map((status) => ({ status: () => status }))]) {
    let calls = 0
    await expect(navigateSite({ goto: async () => { calls++; return response } }, siteById("duckai"))).rejects.toThrow("BROWSER_NAVIGATION_FAILED")
    expect(calls).toBe(1)
  }
})

for (const timeout of [false, true]) {
  test(`browser ${timeout ? "timeout" : "network error"} is redacted and never automatically retried`, async () => {
    let calls = 0
    const raw = new Error("https://private.invalid/?session=synthetic-private-value")
    if (timeout) raw.name = "TimeoutError"
    const code = timeout ? "BROWSER_NAVIGATION_TIMEOUT" : "BROWSER_NAVIGATION_FAILED"
    try {
      await navigateSite({ goto: async () => { calls++; throw raw } }, siteById("gemma"))
      throw new Error("expected navigation failure")
    } catch (error) {
      expect(error.message).toBe(code)
      expect(error.cause).toBeUndefined()
      expect(safeFailure(error)).toBe(code)
    }
    expect(calls).toBe(1)
  })
}

test("a 200 document is only navigation evidence, not an auth/chat/Cloudflare verdict", async () => {
  const response = { status: () => 200 }
  expect(await navigateSite({ goto: async () => response }, siteById("arena"))).toBe(response)
  for (const raw of [new Error("raw-private-browser-error"), new Error("BROWSER_ACCESS_DENIED: private-extra"), null]) expect(navigationFailureCode(raw)).toBeNull()
  for (const raw of ["__proto__", "raw-private-browser-error", undefined]) expect(navigationFailureMessage(raw)).toBeNull()
})


test("403 interstitial that never reaches DOMContentLoaded fails fast as access denied", async () => {
  const listeners = new Map()
  const mainFrame = {}
  const page = {
    mainFrame: () => mainFrame,
    on: (event, fn) => listeners.set(event, fn),
    off: (event, fn) => { if (listeners.get(event) === fn) listeners.delete(event) },
    goto: () => new Promise(() => {})
  }
  const pending = navigateSite(page, siteById("arena"))
  listeners.get("response")({
    status: () => 403,
    frame: () => mainFrame,
    request: () => ({ isNavigationRequest: () => true })
  })
  await expect(pending).rejects.toThrow("BROWSER_ACCESS_DENIED")
  expect(listeners.size).toBe(0)
})

test("subframe or unverifiable-frame 403 never denies a document that loads", async () => {
  for (const withMainFrame of [true, false]) {
    const mainFrame = {}
    let listener
    const page = {
      ...(withMainFrame ? { mainFrame: () => mainFrame } : {}),
      on: (_event, fn) => { listener = fn },
      off: () => {},
      goto: () => new Promise((resolve) => setTimeout(() => resolve({ status: () => 200 }), 20))
    }
    const pending = navigateSite(page, siteById("arena"))
    listener({
      status: () => 403,
      frame: () => ({}),
      request: () => ({ isNavigationRequest: () => true })
    })
    expect((await pending).status()).toBe(200)
    expect(recordedNavigationFailure(page)).toBeNull()
  }
})

test("synchronous goto throw and throwing listener hooks stay redacted and recorded", async () => {
  const syncThrow = { goto: () => { throw new Error("raw-private-sync") } }
  await expect(navigateSite(syncThrow, siteById("arena"))).rejects.toThrow("BROWSER_NAVIGATION_FAILED")
  expect(recordedNavigationFailure(syncThrow)).toBe("BROWSER_NAVIGATION_FAILED")
  const badHooks = {
    on: () => { throw new Error("raw-private-on") },
    goto: async () => ({ status: () => 200 })
  }
  expect((await navigateSite(badHooks, siteById("arena"))).status()).toBe(200)
  const badOff = {
    on: () => {},
    off: () => { throw new Error("raw-private-off") },
    goto: async () => ({ status: () => 200 })
  }
  expect((await navigateSite(badOff, siteById("arena"))).status()).toBe(200)
})

test("a denied page stays blocked on inspection until an explicitly successful browser navigation", async () => {
  let status = 403, visits = 0
  const page = { goto: async () => { visits++; return { status: () => status } } }
  await expect(navigateSite(page, siteById("gemma"))).rejects.toThrow("BROWSER_ACCESS_DENIED")
  expect(() => assertNavigationAllowed(page)).toThrow("BROWSER_ACCESS_DENIED")
  expect(() => assertNavigationAllowed(page)).toThrow("BROWSER_ACCESS_DENIED")
  expect(visits).toBe(1)
  status = 200
  await navigateSite(page, siteById("gemma"))
  expect(() => assertNavigationAllowed(page)).not.toThrow()
  expect(visits).toBe(2)
})
