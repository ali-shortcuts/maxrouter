import { describe, expect, test } from "bun:test"
import {
  cookieMonitorCounts, parseSiteCookies, SITE_COOKIE_MAP,
  COOKIE_PASTE_SHAPES
} from "../../src/browser/cookies.mjs"
import { SITES, siteById } from "../../src/browser/sites.mjs"
import { cookiePastePromptError } from "../../src/browser/provider.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"

// Map-first cookie recognition (owner rule 2026-12-22): synthetic
// fixtures only, no real cookie values, no live site testing.
describe("per-site cookie map", () => {
  test("all eight sites mapped; unknown primary names stay unknown", () => {
    expect(Object.keys(SITE_COOKIE_MAP).sort())
      .toEqual(SITES.map((site) => site.id).sort())
    for (const site of SITES) {
      const map = SITE_COOKIE_MAP[site.id]
      expect(map.host).toBe(new URL(site.url).hostname)
      expect(typeof map.driver).toBe("string")
    }
    // Only Infinall has an exact reviewed primary name; Arena has
    // an owner-evidenced prefix family; the rest are unknown.
    expect(SITE_COOKIE_MAP.infinall.primaryCookieName)
      .toBe("refresh_token")
    expect(SITE_COOKIE_MAP.arena.primaryCookieName).toBeNull()
    expect(SITE_COOKIE_MAP.arena.primaryCookieNamePrefix)
      .toBe("arena-auth-prod")
    for (const id of ["duckai", "g4f", "askai", "t3-chat", "gemma",
      "deepseek"])
      expect(SITE_COOKIE_MAP[id].primaryCookieName).toBeNull()
    expect(COOKIE_PASTE_SHAPES).toContain("devtools-row")
  })

  test("every accepted shape parses for every site (own-site rows)", () => {
    for (const site of SITES) {
      const host = new URL(site.url).hostname
      const shapes = [
        "session=synthetic1",
        "a=1; b=2",
        "a=1\nb=2",
        "Cookie: a=1; b=2",
        `Set-Cookie: a=1; Domain=${host}; Path=/; Secure; HttpOnly; SameSite=Lax`,
        "-b 'a=1; b=2'",
        `--cookie=a=1`,
        `curl 'https://${host}/' -H 'Cookie: a=1; b=2'`,
        JSON.stringify([{ name: "a", value: "1", domain: host,
          path: "/", secure: true, httpOnly: true, sameSite: "lax",
          expirationDate: 1893456000 }]),
        JSON.stringify([{ name: "a", value: "1" }]),
        JSON.stringify({ cookies: [{ name: "a", value: "1",
          domain: host }] }),
        JSON.stringify({ name: "a", value: "1" }),
        JSON.stringify({ a: "1", b: "2" }),
        `${host}\tFALSE\t/\tTRUE\t1893456000\ta\t1`,
        `a\tsynthetic1\t${host}\t/\tSession`,
        "a\tsynthetic1",
        'a="synthetic1"',
        "a=abc==def=",
        "a=abc%3D%3D%2Bxyz",
        "\uFEFFa=1",
        "  a=1  \n"
      ]
      for (const shape of shapes) {
        const rows = parseSiteCookies(shape, site)
        expect(rows.length).toBeGreaterThan(0)
      }
    }
  })

  test("bare value maps only where an exact primary name is reviewed", () => {
    const infinall = parseSiteCookies("synthetic-bare-value",
      siteById("infinall"))
    expect(infinall).toHaveLength(1)
    expect(infinall[0].name).toBe("refresh_token")
    for (const site of SITES.filter((entry) => entry.id !== "infinall"))
      expect(() => parseSiteCookies("synthetic-bare-value", site))
        .toThrow("COOKIE_IMPORT_NAME_REQUIRED")
    // Arena guidance names the prefix family and exact forms.
    const message = cookiePastePromptError("synthetic-bare-value",
      siteById("arena"))
    expect(message).toContain("arena-auth-prod")
    expect(message).toContain("name=value")
    expect(message).toContain("JSON/Netscape export of arena.ai")
    expect(message).not.toContain("synthetic-bare-value")
  })

  test("arena-auth-prod chunk rows import together; Google rows drop", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "arena-auth-prod.0", value: "synthetic0",
        domain: "arena.ai", path: "/", secure: true, httpOnly: true },
      { name: "arena-auth-prod.1", value: "synthetic1",
        domain: "arena.ai", path: "/", secure: true, httpOnly: true },
      { name: "arena_device_id", value: "synthetic2",
        domain: "arena.ai", path: "/" },
      { name: "SID", value: "synthetic-google",
        domain: ".google.com", path: "/" },
      { name: "NID", value: "synthetic-google-2",
        domain: ".google.com", path: "/" }
    ]), siteById("arena"))
    expect(rows.map((row) => row.name)).toEqual([
      "arena-auth-prod.0", "arena-auth-prod.1", "arena_device_id"])
    expect(rows.droppedCount).toBe(2)
    // name=value form with the chunked names is own-site too.
    const plain = parseSiteCookies(
      "arena-auth-prod.0=synthetic0; arena-auth-prod.1=synthetic1",
      siteById("arena"))
    expect(plain).toHaveLength(2)
  })

  test("cross-site, Google-only, partitioned and malformed rows refuse", () => {
    const arena = siteById("arena")
    expect(() => parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "duck.ai" }]), arena))
      .toThrow("COOKIE_IMPORT_WRONG_SITE")
    expect(() => parseSiteCookies(JSON.stringify([
      { name: "SID", value: "x", domain: ".google.com" }]), arena))
      .toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
    expect(() => parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai",
        partitionKey: { topLevelSite: "https://example.com" } }]),
      arena)).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parseSiteCookies("=value", arena)).toThrow()
    expect(() => parseSiteCookies("", arena)).toThrow()
  })

  test("curl extraction is quote-aware; DevTools flags never widen scope", () => {
    const arena = siteById("arena")
    // A "-b" inside another quoted header is data, not the flag:
    // only the real cookie argument is imported.
    const rows = parseSiteCookies(
      `curl 'https://arena.ai/' -H 'x-note: -b evil=1' -b 'a=1; b=2'`,
      arena)
    expect(rows.map((row) => row.name)).toEqual(["a", "b"])
    const header = parseSiteCookies(
      `curl "https://arena.ai/" -H "x-note: -b evil=1" -H "Cookie: a=1"`,
      arena)
    expect(header.map((row) => row.name)).toEqual(["a"])
    expect(() => parseSiteCookies(
      `curl 'https://arena.ai/' -b 'a=1`, arena)).toThrow()
    // DevTools row with flag columns: name/value/domain/path only,
    // Secure forced by shared validation, wrong domain still refuses.
    const devTools = parseSiteCookies(
      "a\tsynthetic1\tarena.ai\t/\tSession\t10\t✓\t✓\tLax", arena)
    expect(devTools).toHaveLength(1)
    expect(devTools[0].secure).toBe(true)
    expect(() => parseSiteCookies(
      "a\tsynthetic1\tduck.ai\t/\tSession\t10\t✓\t✓\tLax", arena))
      .toThrow("COOKIE_IMPORT_WRONG_SITE")
    // Other-site rows in a bulk export drop and count, never import.
    const bulk = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai" },
      { name: "b", value: "2", domain: "duck.ai" }]), arena)
    expect(bulk.map((row) => row.name)).toEqual(["a"])
    expect(bulk.droppedCount).toBe(1)
  })


  test("oversize name+value refuses at parse time, never in Chromium", () => {
    // Chromium stores at most 4096 bytes of name+value per cookie
    // (synthetic-Chrome proof in cookie-synthetic-chrome.node.mjs).
    // Accepting more cleared the existing session in the importer
    // and then misreported COOKIE_IMPORT_RESTART_REQUIRED.
    const arena = siteById("arena")
    const atLimit = parseSiteCookies(
      `syn_big=${"x".repeat(4096 - "syn_big".length)}`, arena)
    expect(atLimit).toHaveLength(1)
    let caught = null
    try {
      parseSiteCookies(`syn_big=${"x".repeat(4097 - "syn_big".length)}`, arena)
    } catch (error) { caught = error }
    expect(caught?.message).toBe("COOKIE_IMPORT_INVALID")
    expect(caught?.rule).toBe("cookie-too-large")
    expect(caught?.rowIndex).toBe(0)
    // Bulk: the oversize row drops and counts, the session row stays.
    const bulk = parseSiteCookies(JSON.stringify([
      { name: "syn_a", value: "1", domain: "arena.ai" },
      { name: "syn_big", value: "x".repeat(8000), domain: "arena.ai" }
    ]), arena)
    expect(bulk.map((row) => row.name)).toEqual(["syn_a"])
    expect(bulk.droppedRules).toEqual(["cookie-too-large"])
    expect(cookieMonitorCounts(bulk)).toEqual(
      { cookieRows: 1, failures: 1, droppedTooLarge: 1 })
    // Bare Infinall value obeys the same bound (refresh_token + value).
    expect(() => parseSiteCookies("Synthetic-" + "x".repeat(5000), siteById("infinall")))
      .toThrow("COOKIE_IMPORT_INVALID")
  })

  test("far-future expiry clamps instead of rejecting the session", () => {
    const now = 1_800_000_000
    const rows = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai",
        expirationDate: 9999999999 }]), siteById("arena"), now)
    expect(rows[0].expires).toBeLessThanOrEqual(now + 400 * 86400)
  })
})

describe("post-import auto-discovery (helper page)", () => {
  test("valid paste import validates and completes with no Confirm click", async () => {
    let imported = null
    let validated = 0
    const helper = await confirmationPage({
      label: "Arena", pasteCookies: true,
      importCookies: async (text) => { imported = text },
      validate: async () => { validated++; return 3 }
    })
    const page = await fetch(helper.url)
    const html = await page.text()
    expect(html).toContain("Apply cookies and open website")
    const response = await fetch(`${helper.url}/cookies`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded",
        origin: new URL(helper.url).origin },
      body: new URLSearchParams({
        cookies: "arena-auth-prod.0=synthetic0" }).toString()
    })
    const body = await response.text()
    expect(imported).toContain("arena-auth-prod.0")
    expect(validated).toBe(1)
    expect(body).toContain("Discovered 3 enabled models")
    await helper.completion
  })


  test("oversize paste reports its row rule on the helper page", async () => {
    const arena = siteById("arena")
    const helper = await confirmationPage({
      label: "Arena", pasteCookies: true,
      importCookies: async (text) => { parseSiteCookies(text, arena) },
      validate: async () => 0
    })
    await fetch(helper.url)
    const response = await fetch(`${helper.url}/cookies`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded",
        origin: new URL(helper.url).origin },
      body: new URLSearchParams({
        cookies: `syn_big=${"x".repeat(8000)}` }).toString()
    })
    const body = await response.text()
    expect(body).toContain("Cookie row 1: cookie-too-large")
    expect(body).not.toContain("x".repeat(64))
    helper.cancel()
    await expect(helper.completion).rejects.toThrow()
  })

  test("imported session not signed in fails precisely, zero dispatch", async () => {
    const helper = await confirmationPage({
      label: "Arena", pasteCookies: true,
      importCookies: async () => {},
      validate: async () => {
        throw new Error("BROWSER_LOGIN_REQUIRED")
      }
    })
    await fetch(helper.url)
    const response = await fetch(`${helper.url}/cookies`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded",
        origin: new URL(helper.url).origin },
      body: new URLSearchParams({
        cookies: "arena-auth-prod.0=synthetic0" }).toString()
    })
    const body = await response.text()
    expect(body).toContain("BROWSER_LOGIN_REQUIRED")
    expect(body).toContain("not signed in")
    helper.cancel()
    await expect(helper.completion).rejects.toThrow()
  })
})
