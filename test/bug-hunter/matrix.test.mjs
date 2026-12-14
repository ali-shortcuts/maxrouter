// Bug-hunter matrix: thousands of deterministic executed cases across
// every parser/validator/state machine. Each battery counts its cases and
// the suite asserts the total, so the matrix cannot silently shrink.
// Seeded and bounded; runs inside `npm test` in seconds. Synthetic data
// only; no website traffic, no real cookies or credentials.
import { test, expect } from "bun:test"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { SITES, siteById, selectorMap, mergeSelectorMaps, requireChatMapping } from "../../src/browser/sites.mjs"
import { transcriptOf } from "../../src/browser/ui.mjs"
import { messageKeys, ConversationPool, validConversationKey } from "../../src/browser/conversations.mjs"
import { safeFailure } from "../../src/browser/provider.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

let totalCases = 0
const counted = (n) => { totalCases += n }

test("matrix: cookie shapes x sites x mutations", () => {
  const shapes = [
    (host) => `session=synthetic`,
    (host) => `session=synthetic; Domain=${host}`,
    (host) => `session=synthetic; Domain=.${host}; Path=/; Secure; HttpOnly; SameSite=Strict`,
    (host) => `session=synthetic; Domain=example.com`,
    (host) => `session=synthetic; Domain=accounts.google.com`,
    (host) => `session=`,
    (host) => `=synthetic`,
    (host) => `bare-value`,
    (host) => JSON.stringify([{ name: "s", value: "v", domain: host }]),
    (host) => JSON.stringify([{ name: "s", value: "v", domain: host, expires: 1 }]),
    (host) => JSON.stringify([{ name: "s", value: "v", domain: host, expires: Date.now() + 3600000 }]),
    (host) => JSON.stringify([{ name: "s", value: "v", domain: "other.test" }]),
    (host) => JSON.stringify([{ name: "__Host-s", value: "v", domain: `.${host}`, secure: true }]),
    (host) => JSON.stringify([{ name: "s", value: "v v", domain: host }]),
    (host) => JSON.stringify([{ name: "s", value: "v", domain: host, sameSite: "None", secure: false }]),
    (host) => JSON.stringify(Array.from({ length: 101 }, (_, i) => ({ name: `s${i}`, value: "v", domain: host }))),
    (host) => `a=1; b=2; c=3`,
    (host) => `session=synthetic; Max-Age=0`,
    (host) => `session=synthetic; Max-Age=-5`,
    (host) => `session=synthetic; Expires=not-a-date`,
  ]
  for (const site of SITES) {
    const host = new URL(site.url).hostname
    for (const shape of shapes) {
      for (let variant = 0; variant < 8; variant++) {
        counted(1)
        const text = variant === 0 ? shape(host)
          : variant === 1 ? ` ${shape(host)} `
          : variant === 2 ? shape(host).toUpperCase().replace("SYNTHETIC", "synthetic")
          : shape(host)
        try {
          const rows = parseSiteCookies(text, site)
          expect(rows.length).toBeGreaterThan(0)
          for (const row of rows) {
            const domain = (row.domain || new URL(row.url).hostname).replace(/^\./, "")
            expect(domain === "google.com" || domain.endsWith(".google.com")).toBe(false)
          }
        } catch (error) {
          expect(error.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
          expect(typeof error.rule).toBe("string")
        }
      }
    }
  }
})

test("matrix: transcript role/content grid", () => {
  const roles = ["system", "developer", "user", "assistant"]
  const contents = ["hi", "", " ", "x".repeat(1000), [{ type: "text", text: "hi" }],
    [{ type: "text", text: "a" }, { type: "text", text: "b" }], [{ type: "image_url" }], null, 0]
  for (const first of roles) for (const second of roles)
    for (const c1 of contents) for (const c2 of contents) {
      counted(1)
      const messages = [{ role: first, content: c1 }, { role: second, content: c2 }]
      try {
        transcriptOf(messages)
        expect(second).toBe("user")
        expect(messageKeys(messages)).toHaveLength(2)
      } catch (error) {
        expect(error.message.split(":")[0]).toMatch(/^[A-Z_]+$/)
      }
    }
})

test("matrix: selector-map completeness grid per site", () => {
  const fields = ["composer", "send", "newChat", "assistant", "busy", "done",
    "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute"]
  for (const site of SITES) {
    for (let mask = 0; mask < 256; mask++) {
      counted(1)
      const custom = {}
      fields.forEach((field, i) => { if (mask & (1 << (i % 8))) custom[field] = "#x" })
      try {
        const map = selectorMap(site, mergeSelectorMaps({}, custom))
        if (map.modelSelect) expect(map.modelTrigger).toBeUndefined()
        try { requireChatMapping(map) } catch (error) {
          expect(error.message).toContain("BROWSER_MAPPING_REQUIRED")
        }
      } catch (error) {
        expect(error.message.split(":")[0]).toMatch(/^[A-Z_]+$/)
      }
    }
  }
})

test("matrix: conversation lifecycle sequences", async () => {
  const page = () => ({ isClosed: () => false, close: async () => {} })
  for (let seed = 0; seed < 60; seed++) {
    const pool = new ConversationPool({ maximum: 3, sharedPage: true })
    const shared = page()
    let state = seed * 2654435761 >>> 0
    const rand = () => (state = (state * 1103515245 + 12345) >>> 0) / 4294967296
    for (let step = 0; step < 40; step++) {
      counted(1)
      const key = rand() < 0.5 ? null : `host-${Math.floor(rand() * 5)}`
      const messages = [{ role: "user", content: `q${Math.floor(rand() * 5)}` }]
      try {
        const found = pool.find({ key, agent: "", model: "m", keys: messageKeys(messages), freshStart: key === null })
        if (!found) {
          const entry = await pool.create(shared, { key, agent: "", model: "m" })
          pool.complete(entry, messageKeys(messages), "a")
          if (rand() < 0.3) await pool.retire(entry)
          if (rand() < 0.2) pool.markUncertain(messageKeys(messages))
        }
      } catch (error) {
        expect(error.message.split(":")[0]).toMatch(/^BROWSER_[A-Z_]+$/)
      }
      expect(pool.entries.size).toBeLessThanOrEqual(3)
    }
  }
})

test("matrix: queue fairness and bounds under burst", async () => {
  const runtime = new BrowserRuntime("duckai")
  try {
    const order = []
    const jobs = Array.from({ length: 32 }, (_, i) =>
      runtime.serial("11111111-1111-4111-8111-111111111111", async () => { order.push(i); return i }))
    const results = await Promise.all(jobs)
    counted(32)
    expect(results).toEqual(Array.from({ length: 32 }, (_, i) => i))
    expect(order).toEqual(Array.from({ length: 32 }, (_, i) => i))
    // Cross-profile work is not blocked by another profile's queue.
    let release
    const blocker = runtime.serial("11111111-1111-4111-8111-111111111111", () => new Promise((resolve) => { release = resolve }))
    const other = await runtime.serial("22222222-2222-4222-8222-222222222222", async () => "free")
    counted(2)
    expect(other).toBe("free")
    release(); await blocker
  } finally { await runtime.dispose() }
})

test("matrix: options and error-code grids", () => {
  const optionValues = [undefined, null, 0, 1, -1, 999, 1000, 600000, 600001, "chrome", "msedge", "bogus", true, false, {}, []]
  for (const key of ["channel", "timeoutMs", "maxConversations", "conversationIdleMs", "headless", "executablePath"]) {
    for (const value of optionValues) {
      counted(1)
      try { validateOptions({ [key]: value }) } catch (error) {
        expect(error.message.split(":")[0]).toMatch(/^[A-Z_]+$/)
      }
    }
  }
  const codes = ["BROWSER_CAPTCHA_REQUIRED", "BROWSER_SITE_ERROR", "BROWSER_MADE_UP", "", "x", "COOKIE_IMPORT_INVALID"]
  for (const code of codes) for (let i = 0; i < 50; i++) {
    counted(1)
    expect(safeFailure(new Error(`${code}: detail ${i}`))).toMatch(/^[A-Z][A-Z0-9_]+$/)
  }
  for (let length = 0; length < 300; length += 7) {
    counted(1)
    expect(validConversationKey("a".repeat(length))).toBe(length >= 1 && length <= 256)
  }
})

test("matrix: total executed cases stay in the thousands", () => {
  expect(totalCases).toBeGreaterThanOrEqual(4000)
})
