import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  cookieMonitorCounts, parseSiteCookies, SITE_COOKIE_MAP
} from "../../src/browser/cookies.mjs"
import { SITES, siteById, SITE_SURFACES } from "../../src/browser/sites.mjs"
import { sanitizedBugRecord } from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// Lane D cookie defects 1-8 + inline monitor particles.
// Synthetic fixtures only: no real cookies, no live sites.
const NOW = 1_800_000_000
const arena = siteById("arena")
const ruleOf = (fn) => {
  try { fn() } catch (error) { return `${error.message}:${error.rule}` }
  return "no-throw"
}

describe("defect 3: DevTools TSV columns honoured", () => {
  test("expired Expires refuses; flags/path/expiry exact", () => {
    expect(ruleOf(() => parseSiteCookies(
      "a\tv1\tarena.ai\t/\t2020-01-01T00:00:00.000Z\t10\t✓\t✓\tStrict",
      arena, NOW))).toBe("COOKIE_IMPORT_EXPIRED:expired")
    const rows = parseSiteCookies(
      "a\tv1\tarena.ai\t/x\t2030-01-01T00:00:00.000Z\t10\t✓\t✓\tStrict",
      arena, NOW)
    expect(rows[0]).toEqual({ name: "a", value: "v1", domain: "arena.ai",
      path: "/x", secure: true, httpOnly: true, sameSite: "Strict",
      expires: 1893456000 })
    // Unknown SameSite drops in bulk, never downgrades to Lax.
    const bulk = parseSiteCookies(
      "a\tv1\tarena.ai\t/\tSession\t10\t\t✓\tBogus\n"
      + "b\tv2\tarena.ai\t/\tSession\t10\t✓\t✓\tLax", arena, NOW)
    expect(bulk.map((row) => row.name)).toEqual(["b"])
    expect(bulk.droppedRules).toEqual(["bad-samesite"])
  })
  test("header row skipped; empty-value row drops and counts", () => {
    const rows = parseSiteCookies(
      "Name\tValue\tDomain\tPath\n"
      + "a\tv1\tarena.ai\t/\n"
      + "b\t\tarena.ai\t/", arena, NOW)
    expect(rows.map((row) => row.name)).toEqual(["a"])
    expect(rows.droppedCount).toBe(1)
    expect(rows.droppedRules).toEqual(["bad-value"])
  })
})

describe("defect 4: bare values", () => {
  test("cookie name alone never imports as Infinall refresh_token", () => {
    const infinall = siteById("infinall")
    for (const bare of ["refresh_token", "session", "abc123"])
      expect(ruleOf(() => parseSiteCookies(bare, infinall, NOW)))
        .toBe("COOKIE_IMPORT_NAME_REQUIRED:missing-name")
    expect(parseSiteCookies("synthetic-bare-value-123", infinall, NOW)[0]
      .name).toBe("refresh_token")
  })
  test("short/percent-encoded padded bare values are missing-name", () => {
    for (const bare of ["abc123==", "abc%3Ddef=="])
      expect(ruleOf(() => parseSiteCookies(bare, arena, NOW)))
        .toBe("COOKIE_IMPORT_NAME_REQUIRED:missing-name")
    // A real name=value whose value contains padding still works.
    expect(parseSiteCookies("a=abc123==", arena, NOW)[0].value)
      .toBe("abc123==")
  })
})

describe("defect 5: full curl cookie arguments", () => {
  test("repeated -b/--cookie/Cookie: args all import", () => {
    const rows = parseSiteCookies(
      "curl 'https://arena.ai/' -b 'a=1' --cookie=b=2 "
      + "-H 'Cookie: c=3' -b 'd=4'", arena, NOW)
    expect(rows.map((row) => row.name)).toEqual(["a", "b", "c", "d"])
  })
  test("no-cookie and @file curl refuse precisely", () => {
    expect(ruleOf(() => parseSiteCookies(
      "curl 'https://arena.ai/' -H 'x-note: y'", arena, NOW)))
      .toBe("COOKIE_IMPORT_INVALID:curl-no-cookie")
    expect(ruleOf(() => parseSiteCookies(
      "curl 'https://arena.ai/' -b @cookies.txt", arena, NOW)))
      .toBe("COOKIE_IMPORT_INVALID:curl-cookie-file")
  })
})

describe("defect 6: JSON object-map and domain-less rows", () => {
  test("export metadata never imports as cookies", () => {
    expect(ruleOf(() => parseSiteCookies(JSON.stringify(
      { exportedAt: "2026-01-01", session: "x1" }), arena, NOW)))
      .toBe("COOKIE_IMPORT_INVALID:json-object-map-metadata")
    expect(parseSiteCookies(JSON.stringify({ a: "1", b: "2" }),
      arena, NOW).map((row) => row.name)).toEqual(["a", "b"])
  })
  test("domain-less row in mixed bulk drops; all-domain-less assigns host", () => {
    const mixed = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai" },
      { name: "b", value: "2" }]), arena, NOW)
    expect(mixed.map((row) => row.name)).toEqual(["a"])
    expect(mixed.droppedRules).toEqual(["missing-domain"])
    expect(parseSiteCookies(JSON.stringify([
      { name: "a", value: "1" }, { name: "b", value: "2" }]),
      arena, NOW).map((row) => row.name)).toEqual(["a", "b"])
  })
  test("url path honoured exactly, never widened to /", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", url: "https://arena.ai/chat/room" }]),
      arena, NOW)
    expect(rows[0].path).toBe("/chat/room")
    expect(ruleOf(() => parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", path: "/other",
        url: "https://arena.ai/chat" }]), arena, NOW)))
      .toBe("COOKIE_IMPORT_INVALID:ambiguous-path")
  })
})

describe("defect 7: map/docs drift", () => {
  test("guestChatMapped matches mapped guest chat, not anonymous", () => {
    for (const site of SITES) {
      const mapped = SITE_SURFACES[site.id]?.auth?.guestChat === "mapped"
      expect(SITE_COOKIE_MAP[site.id].guestChatMapped).toBe(mapped)
    }
    expect(SITE_COOKIE_MAP.g4f.guestChatMapped).toBe(false)
    expect(siteById("g4f").anonymous).toBe(true)
  })
  test("COOKIES.md: no cf_clearance supporting claim, no fresh profile, no false login claim", async () => {
    const docs = await readFile(
      new URL("../../docs/COOKIES.md", import.meta.url), "utf8")
    expect(docs).not.toContain("cf_clearance")
    expect(docs).not.toContain("fresh isolated profile")
    expect(docs).not.toContain(
      "precise login-required failure")
    expect(docs).toContain("signed-in-unproven")
    expect(docs).toContain("existingBrowser")
  })
  test("representative shapes assert exact fields, not just count", () => {
    expect(parseSiteCookies("a=1", arena, NOW)[0]).toEqual({
      name: "a", value: "1", url: "https://arena.ai/", secure: true,
      httpOnly: false, sameSite: "Lax" })
    expect(parseSiteCookies(
      "Set-Cookie: a=1; Domain=.arena.ai; Path=/x; Secure; HttpOnly; SameSite=Strict",
      arena, NOW)[0]).toEqual({
      name: "a", value: "1", domain: ".arena.ai", path: "/x",
      secure: true, httpOnly: true, sameSite: "Strict" })
    expect(parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai", path: "/",
        httpOnly: true, sameSite: "none" }]), arena, NOW)[0]).toEqual({
      name: "a", value: "1", url: "https://arena.ai/", secure: true,
      httpOnly: true, sameSite: "None" })
  })
})

describe("defect 8: expiry clamp consistency", () => {
  test("ambiguous dual far-future expiries stay ambiguous", () => {
    expect(ruleOf(() => parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai",
        expires: 9999999999, expirationDate: 8888888888 }]), arena, NOW)))
      .toBe("COOKIE_IMPORT_INVALID:ambiguous-expiry")
    const same = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai",
        expires: 9999999999, expirationDate: 9999999999 }]), arena, NOW)
    expect(same[0].expires).toBe(NOW + 400 * 86400)
  })
  test("huge Max-Age clamps like far-future Expires", () => {
    const rows = parseSiteCookies("a=1; Max-Age=999999999", arena, NOW)
    expect(rows[0].expires).toBe(NOW + 400 * 86400)
  })
})

describe("monitor dropped-rule buckets", () => {
  test("counts bucket by rule family and survive sanitization", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "a", value: "1", domain: "arena.ai" },
      { name: "b", value: "2", domain: "duck.ai" },
      { name: "c", value: "3", domain: ".google.com" },
      { name: "d", value: "4", domain: "arena.ai", expires: 1 },
      { name: "e", value: "5" }]), arena, NOW)
    const counts = cookieMonitorCounts(rows)
    expect(counts).toEqual({ cookieRows: 1, failures: 4,
      droppedWrongSite: 1, droppedGoogle: 1, droppedExpired: 1,
      droppedMissingDomain: 1 })
    const event = sanitizedBugRecord("arena", {
      step: "cookie-import", outcome: "succeeded",
      code: "COOKIE_IMPORT_OK", counts, dispatchCount: 0 })
    expect(event.counts.droppedGoogle).toBe(1)
    expect(event.counts.droppedMissingDomain).toBe(1)
  })
})

test("inline paste records import-OK and confirm-failure particles, precise code", async () => {
  const runtime = new BrowserRuntime("gemma")
  const previous = process.env.MULTIVERSE_BROWSER_DIR
  const root = await realpath(await mkdtemp(join(tmpdir(), "mr-lane-d-")))
  process.env.MULTIVERSE_BROWSER_DIR = root
  const events = []
  runtime.recordBug = async (record) => { events.push(record); return null }
  runtime.context = async (profile) => {
    await mkdir(join(root, "gemma", profile), { recursive: true })
    const page = { url: () => "https://gemmaai.online/chat",
      goto: async () => ({ status: () => 200 }),
      locator: () => ({ filter: () => ({ count: async () => 0 }) }) }
    return { pages: () => [page], clearCookies: async () => {},
      addCookies: async () => {}, close: async () => {},
      once: () => {}, off: () => {} }
  }
  try {
    const paste = JSON.stringify([
      { name: "session", value: "fixture-only", domain: "gemmaai.online" },
      { name: "SID", value: "fixture-google", domain: ".google.com" }])
    const flow = await runtime.authorize("cookie-paste", paste)
    // Mocked page has no composer: discovery fails closed, but the
    // exact code and both particles must be recorded (defect:
    // inline path discarded the error as generic not-ready).
    await expect(flow.callback()).rejects.toThrow(/BROWSER_[A-Z_]+:/)
    const importOk = events.find((event) =>
      event.step === "cookie-import" && event.code === "COOKIE_IMPORT_OK")
    expect(importOk).toBeTruthy()
    expect(importOk.counts.cookieRows).toBe(1)
    expect(importOk.counts.droppedGoogle).toBe(1)
    expect(importOk.detailRule).toBe("signed-in-unproven")
    const confirmFailures = events.filter((event) =>
      event.step === "cookie-paste"
      && ["blocked", "failed"].includes(event.outcome))
    expect(confirmFailures.length).toBeGreaterThan(0)
    expect(JSON.stringify(events)).not.toContain("fixture-only")
    expect(JSON.stringify(events)).not.toContain("fixture-google")
  } finally {
    await runtime.dispose()
    if (previous === undefined) delete process.env.MULTIVERSE_BROWSER_DIR
    else process.env.MULTIVERSE_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})
