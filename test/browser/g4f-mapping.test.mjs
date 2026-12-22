import { describe, test, expect } from "bun:test"
import { siteById, selectorMap, requireChatMapping, manualGoogleStatus } from "../../src/browser/sites.mjs"
import { parseSiteCookies, MAX_COOKIE_BYTES } from "../../src/browser/cookies.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// G4F live evidence 2026-12-10 (guest-only Playwright; first two fresh
// profiles 0 sends, then one probe with 1 completed guest send):
// the first-visit gate is a same-origin full-viewport
// iframe.hljs-iframe[title="Language selection"] that does not clear on its
// own; the probe cleared it via Continue, then the authorized consent
// accept click removed the modal and toggling the cake panel OFF un-covered
// Send; the send completed in ~6 s with the exact reply "OK". Catalogue:
// #model 97/97 enabled, value "auto" (94 -> 95 -> 97 across loads, never
// hardcoded). busy is proven (div.stop_generating visible during
// generation, -hidden + 0x0 when done). Assistant is UNPROVEN and the old
// default was REMOVED: it matched 0 live elements (both turns are plain
// div.message with no ".assistant" child and no class-level
// user-vs-assistant distinction), so keeping it would let a connection
// confirm and then send a real message on every chat attempt only to time
// out. These tests pin the honest partial state. They invent no selector
// and perform no live browser, network, or send action.
describe("g4f map is partial: controls and busy proven, assistant removed as disproven", () => {
  test("current map: reviewed controls present, assistant/done/error absent", () => {
    const g4f = siteById("g4f")
    expect(g4f.url).toBe("https://g4f.dev/chat/")
    expect(g4f.anonymous).toBe(true)
    expect(g4f.selectors.composer).toBe("#userInput")
    expect(g4f.selectors.send).toBe("#sendButton")
    expect(g4f.selectors.newChat).toBe('button[aria-label="Start a new conversation"]')
    // REMOVED 2026-12-10: the prior default
    // ".message:has(> .assistant) .content_inner" matched 0 elements in
    // the live probe (no ".assistant" child exists on either turn). No
    // replacement satisfies the runtime's counting contract (see
    // sites.mjs); it stays absent until the evidence listed there
    // settles it. A VM guest send does not make this live-verified.
    expect(g4f.selectors.assistant).toBeUndefined()
    expect(g4f.selectors.busy).toBe(".stop_generating:not(.stop_generating-hidden)")
    expect(g4f.selectors.modelSelect).toBe("#model")
    expect(g4f.selectors.done).toBeUndefined()
    expect(g4f.selectors.error).toBeUndefined()
    expect(g4f.selectors.modelTrigger).toBeUndefined()
    expect(g4f.selectors.modelOptions).toBeUndefined()
    expect(g4f.selectors.modelIdAttribute).toBeUndefined()
    expect(manualGoogleStatus("g4f")).toBe("not-offered")
  })
  test("requireChatMapping fails closed naming only the missing assistant", () => {
    // Partial only. The language gate, consent, cake, catalogue and busy
    // are proven, but without an assistant selector no chat turn can be
    // observed, so the map must not pass as complete. liveChatVerified
    // stays false for G4F. This pin keeps a future map change deliberate.
    expect(() => requireChatMapping(siteById("g4f").selectors)).toThrow("BROWSER_MAPPING_REQUIRED: configure assistant; see docs/BROWSER-MAPPING.md")
  })
  test("manual Google fails closed before any browser launch", async () => {
    const runtime = new BrowserRuntime("g4f")
    try {
      await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE: G4F Chat does not offer Continue with Google; use guest access or paste own site cookies instead")
      expect(runtime.contexts.size).toBe(0)
      expect(runtime.helpers.size).toBe(0)
    } finally { await runtime.dispose() }
  })
  test("cookie-paste offers the enabled local field for g4f; the map does not block it", async () => {
    const runtime = new BrowserRuntime("g4f")
    try {
      const flow = await runtime.authorize("cookie-paste")
      try {
        const html = await (await fetch(flow.url)).text()
        expect(html).toContain('<textarea id="site-cookies"')
        expect(html).not.toContain(' disabled></textarea>')
        expect(html).toContain("Never paste Google cookies")
        expect(html).toContain("Cookie entry is step 1")
        expect(html).not.toContain("Cookie import is unavailable until the chat map is configured")
        // Cookie-first: the field is enabled and the paste is step 1
        // toward observing the map, but chat stays unavailable until a
        // reviewed map exists (assistant was removed as disproven).
        expect(flow.instructions).toContain("Cookie entry is step 1")
        expect(flow.instructions).toContain("paste your own selected-site cookie into the empty local field (name=value, or the JSON export)")
        expect(flow.instructions).toContain("Chat stays unavailable until a reviewed map exists")
        expect(runtime.contexts.size).toBe(0)
      } finally {
        for (const helper of runtime.helpers) helper.cancel()
        await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
      }
    } finally { await runtime.dispose() }
  })
})

describe("g4f cookie validation is site-only and refuses Google cookies by name", () => {
  const cookie = { name: "session", value: "synthetic-only", domain: "g4f.dev", path: "/", httpOnly: true, secure: true, sameSite: "lax" }
  const parse = (rows) => parseSiteCookies(JSON.stringify(rows), siteById("g4f"))
  test("accepts g4f.dev cookies only", () => {
    expect(parse([cookie])[0]).toEqual({ name: "session", value: "synthetic-only", url: "https://g4f.dev/", httpOnly: true, secure: true, sameSite: "Lax" })
    expect(parse([{ ...cookie, domain: ".g4f.dev" }])[0].domain).toBe(".g4f.dev")
  })
  for (const domain of ["google.com", ".google.com", "accounts.google.com"]) {
    test(`rejects Google cookie domain ${domain} as COOKIE_IMPORT_GOOGLE_NOT_ALLOWED`, () => {
      expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
    })
  }
  test("rejects other sites as wrong-site, and expired/partitioned/oversized exports; bulk duplicates dedupe", () => {
    expect(() => parse([{ ...cookie, domain: "duck.ai" }])).toThrow("COOKIE_IMPORT_WRONG_SITE")
    expect(() => parse([{ ...cookie, expires: 1 }])).toThrow("COOKIE_IMPORT_EXPIRED")
    // Bulk-export duplicate policy: identical rows (common in merged
    // real exports) dedupe to one; conflicting rows keep the later one.
    expect(parse([cookie, cookie])).toHaveLength(1)
    const conflicting = parse([cookie, { ...cookie, value: "synthetic-newer" }])
    expect(conflicting).toHaveLength(1)
    expect(conflicting[0].value).toBe("synthetic-newer")
    // A strict plain paste stays precise: duplicate names reject.
    expect(() => parseSiteCookies("session=a; session=b", siteById("g4f"))).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, partitioned: true }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, partitionKey: { topLevelSite: "https://g4f.dev" } }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse(Array.from({ length: 101 }, (_, i) => ({ ...cookie, name: `session-${i}` })))).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parseSiteCookies("x".repeat(MAX_COOKIE_BYTES + 1), siteById("g4f"))).toThrow("COOKIE_IMPORT_INVALID")
    // Rejections are coded and never echo the pasted value.
    let caught
    try { parse([{ ...cookie, value: "SECRET-MARKER-9f3c", partitioned: true }]) }
    catch (error) { caught = error }
    expect(caught.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
    expect(caught.message).not.toContain("SECRET-MARKER-9f3c")
  })
})

test("provider control can never be repointed as the model picker", () => {
  const g4f = siteById("g4f")
  expect(selectorMap(g4f).providerSelect).toBe("#provider")
  expect(() => selectorMap(g4f, { modelSelect: "#provider" }))
    .toThrow("INVALID_SELECTORS")
  expect(() => selectorMap(siteById("duckai"), { providerSelect: "#provider" }))
    .toThrow("INVALID_SELECTORS")
  // Chat stays fail-closed: provider wiring does not enable dispatch.
  expect(() => requireChatMapping(selectorMap(g4f)))
    .toThrow("BROWSER_MAPPING_REQUIRED")
})
