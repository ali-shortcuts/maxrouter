import { describe, test, expect } from "bun:test"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { siteById, requireChatMapping, manualGoogleStatus } from "../../src/browser/sites.mjs"
import { parseSiteCookies, MAX_COOKIE_BYTES } from "../../src/browser/cookies.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// AskAI.free has NO live map. Live guest DOM re-checked 2026-12-10
// (Playwright, guest only, no login/trial/cookie, 0 sends) on
// https://askai.free/ and https://askai.free/ai-chat: HTTP 200, body class
// "landing"; #messageInput, #sendButton and #newChatButton all count 0.
// The only textarea is the landing hero form (textarea#heroTextarea in
// form#heroForm, GET /chatgpt-4o) — NOT a chat composer. No model picker
// exists for guests, so no model list is hardcoded here either. These tests
// pin the fail-closed state. They invent no selector and perform no live
// browser, network, or send action.
describe("askai has no live map after the stale IDs were removed", () => {
  test("site entry keeps only its identity; every chat key is absent", () => {
    const askai = siteById("askai")
    expect(askai.url).toBe("https://askai.free/")
    expect(askai.anonymous).toBe(true)
    expect(askai.selectors).toEqual({})
    for (const key of ["composer", "send", "newChat", "assistant", "busy", "done", "error", "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute"]) expect(askai.selectors[key]).toBeUndefined()
    // The /ai-chat landing headings name models in links only; they are
    // never a picker and must never be hardcoded into the map.
    const source = readFileSync(new URL("../../src/browser/sites.mjs", import.meta.url), "utf8")
    expect(source).not.toContain("ChatGPT 6")
    // The removed IDs may appear only in the removal comment, never in a
    // selector value.
    expect(JSON.stringify(askai.selectors)).not.toContain("#messageInput")
    expect(JSON.stringify(askai.selectors)).not.toContain("#sendButton")
    expect(JSON.stringify(askai.selectors)).not.toContain("#newChatButton")
  })
  test("requireChatMapping fails closed naming all five missing keys", () => {
    expect(() => requireChatMapping(siteById("askai").selectors)).toThrow("BROWSER_MAPPING_REQUIRED: configure composer, send, newChat, assistant, busy or done; see docs/BROWSER-MAPPING.md")
  })
  test("Google is offered in the DOM, so the method is not hidden — but it cannot confirm without a map", () => {
    // Live evidence: a.btn.btn-google[href="/auth/google"], "Sign In with
    // Google", hidden inside the login modal. Manual user click only; the
    // plugin never clicks or captures. Confirmation stays disabled while
    // the map is missing, so a guest session can never confirm a Google
    // connection. The open + blocked behaviour is pinned in the flow test
    // below; this pins the status value itself.
    expect(manualGoogleStatus("askai")).toBe("if-offered")
  })
})

describe("askai cookie validation stays site-only while the map is missing", () => {
  const cookie = { name: "session", value: "synthetic-only", domain: "askai.free", path: "/", httpOnly: true, secure: true, sameSite: "lax" }
  const parse = (rows) => parseSiteCookies(JSON.stringify(rows), siteById("askai"))
  test("accepts own-site askai.free cookies only", () => {
    expect(parse([cookie])).toHaveLength(1)
    expect(parse([{ ...cookie, domain: ".askai.free" }])).toHaveLength(1)
  })
  for (const domain of ["google.com", ".google.com", "accounts.google.com"]) {
    test(`rejects Google cookie domain ${domain} explicitly`, () => {
      expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
    })
  }
  for (const domain of ["duck.ai", "askai.free.evil.test", "askai.com", undefined]) {
    test(`rejects non-site cookie domain ${domain}`, () => {
      expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_WRONG_SITE")
    })
  }
  test("rejects oversized, expired and partitioned exports; bulk duplicates dedupe", () => {
    expect(() => parseSiteCookies("x".repeat(MAX_COOKIE_BYTES + 1), siteById("askai"))).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, expires: 1 }])).toThrow("COOKIE_IMPORT_EXPIRED")
    // Bulk-export duplicate policy: identical rows (common in merged
    // real exports) dedupe to one; conflicting rows keep the later one.
    expect(parse([cookie, cookie])).toHaveLength(1)
    const conflicting = parse([cookie, { ...cookie, value: "synthetic-newer" }])
    expect(conflicting).toHaveLength(1)
    expect(conflicting[0].value).toBe("synthetic-newer")
    // A strict plain paste stays precise: duplicate names reject.
    expect(() => parseSiteCookies("session=a; session=b", siteById("askai"))).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, partitionKey: { topLevelSite: "https://askai.free" } }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse(Array.from({ length: 101 }, (_, index) => ({ ...cookie, name: `session${index}` })))).toThrow("COOKIE_IMPORT_INVALID")
    // Rejections are coded and never echo the pasted value.
    let caught
    try { parse([{ ...cookie, value: "SECRET-MARKER-9f3c", partitionKey: { topLevelSite: "https://askai.free" } }]) }
    catch (error) { caught = error }
    expect(caught.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
    expect(caught.message).not.toContain("SECRET-MARKER-9f3c")
  })
})

async function withRuntime(check) {
  const runtime = new BrowserRuntime("askai")
  const previous = process.env.MULTIVERSE_BROWSER_DIR
  const root = await realpath(await mkdtemp(join(tmpdir(), "multiverse-askai-")))
  process.env.MULTIVERSE_BROWSER_DIR = root
  const seen = { opened: 0, closed: 0, navigations: [], added: [] }
  const counts = { textarea: 1, 'button[type="submit"]': 1, 'button:has-text("New Chat"), a:has-text("New Chat")': 1, "select, button[aria-haspopup='menu'], button[aria-haspopup='listbox'], [role='combobox']": 1 }
  const page = {
    url: () => "https://askai.free/",
    goto: async (url) => { seen.navigations.push(url); return { status: () => 200 } },
    locator: (selector) => ({ filter: () => ({ count: async () => counts[selector] ?? 0 }) })
  }
  runtime.context = async () => {
    seen.opened++
    return { pages: () => [page], clearCookies: async () => {}, addCookies: async (rows) => { seen.added.push(rows) }, close: async () => { seen.closed++ }, once: () => {}, off: () => {} }
  }
  try { await check(runtime, seen) }
  finally {
    await runtime.dispose()
    if (previous === undefined) delete process.env.MULTIVERSE_BROWSER_DIR
    else process.env.MULTIVERSE_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}
async function cancel(runtime, flow) {
  for (const helper of runtime.helpers) helper.cancel()
  await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
}

describe("askai two-path auth stays fail-closed without a map", () => {
  test("cookie-paste is step 1 for a missing map: valid paste applies cookies (sign-in not proven), confirm reports the observation and never connects", async () => {
    await withRuntime(async (runtime, seen) => {
      const flow = await runtime.authorize("cookie-paste")
      expect((await runtime.authorize("cookie-paste")).url).toBe(flow.url)
      expect(flow.instructions).toContain("Cookie entry is step 1")
      expect(flow.instructions).toContain("Chat stays unavailable until a reviewed map exists")
      const html = await (await fetch(flow.url)).text()
      expect(html).toContain('<textarea id="site-cookies"')
      expect(html).not.toContain(' disabled></textarea>')
      expect(html).toContain("BROWSER_MAPPING_REQUIRED")
      expect(html).toContain("Cookie entry is step 1")
      const send = (cookies) => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies }) })
      // Invalid and Google-domain pastes are still refused before launch.
      expect((await send("invalid-json")).status).toBe(409)
      expect((await send(JSON.stringify([{ name: "session", value: "fixture", domain: "google.com" }]))).status).toBe(409)
      expect(seen.opened).toBe(0)
      const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "askai.free", path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
      expect((await send(value)).status).toBe(200)
      expect(seen.opened).toBe(1)
      expect(seen.added).toHaveLength(1)
      expect(seen.navigations).toEqual(["https://askai.free/"])
      expect((await send(value)).status).toBe(409)
      expect(seen.added).toHaveLength(1)
      expect(await (await fetch(flow.url)).text()).not.toContain("fixture-only")
      // Confirming observes the page (sign-in not proven) and settles
      // 409 with the observation, no credential, no chat, no catalogue.
      const observed = await fetch(flow.url, { method: "POST", headers: { origin: new URL(flow.url).origin } })
      expect(observed.status).toBe(409)
      const text = await observed.text()
      expect(text).toContain("BROWSER_MAPPING_REQUIRED")
      expect(text).toContain("Observed on the website page (sign-in state not proven): composer yes, send yes, new chat yes, model picker yes")
      expect(text).toContain("need a completed chat")
      expect(text).toContain("No chat was sent")
      expect(runtime.catalogues.size).toBe(0)
      await expect(flow.callback()).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      expect(seen.closed).toBe(1)
    })
  })
  test("Google fails fast with BROWSER_MAPPING_REQUIRED before any launch; no Google error is invented", async () => {
    // Two-path gap G2/G4: a Google path must never create a profile and
    // launch a browser for a connection that cannot confirm. The Google
    // status stays "if-offered" (a real link exists in the login modal),
    // but authorize("google") fails before any launch; the error names the
    // missing map, never an invented Google failure.
    await withRuntime(async (runtime, seen) => {
      await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      await expect(runtime.authorize("google")).rejects.toThrow("no browser was opened and no profile was created")
      expect(seen.opened).toBe(0)
      expect(seen.navigations).toEqual([])
      expect(runtime.helpers.size).toBe(0)
      expect(runtime.authorization).toBeUndefined()
    })
  })
})
