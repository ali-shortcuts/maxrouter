import { test, expect } from "bun:test"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"

// Deterministic "operation is now running" signal: a fixed sleep
// only assumes the first fetch reached the helper and set its
// in-progress flag within 50 ms, which scheduler starvation breaks
// (the second request then wins instead of being refused).
function entrySignal() {
  let entered
  const promise = new Promise((resolve) => { entered = resolve })
  return { entered, promise }
}

test("confirmation success states the discovered model count", async () => {
  for (const [count, text] of [[3, "Discovered 3 enabled models"], [1, "Discovered 1 enabled model"]]) {
    const helper = await confirmationPage({ label: "Gemma AI", validate: async () => count })
    const origin = new URL(helper.url).origin
    try {
      const response = await fetch(helper.url, { method: "POST", headers: { origin } })
      expect(response.status).toBe(200)
      expect(await response.text()).toContain(text)
      await helper.completion
    } finally { helper.cancel() }
  }
})

test("first Confirm succeeds only with a positive discovered model count", async () => {
  // Duck first-confirm readiness: a validation result that is not a
  // positive model count (zero models, or no count at all) is not a
  // connection, however it was produced. It stays retryable on the
  // same helper; only a real catalogue settles the host flow.
  const results = [0, undefined, 6]
  let calls = 0
  const helper = await confirmationPage({
    label: "Duck.ai", guestOnly: true,
    validate: async () => results[calls++]
  })
  const origin = new URL(helper.url).origin
  let settled = false
  helper.completion.then(() => { settled = true }, () => { settled = true })
  try {
    for (const expected of [409, 409]) {
      const response = await fetch(helper.url, { method: "POST", headers: { origin } })
      expect(response.status).toBe(expected)
      const text = await response.text()
      expect(text).toContain("Not ready")
      expect(text).not.toContain("Browser connected")
      expect(settled).toBe(false)
    }
    const response = await fetch(helper.url, { method: "POST", headers: { origin } })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("Discovered 6 enabled models")
    await helper.completion
    expect(calls).toBe(3)
  } finally { helper.cancel() }
})

test("cookie rows name their failing row and rule without echoing cookie names or values", async () => {
  const helper = await confirmationPage({ label: "Gemma AI", pasteCookies: true, importCookies: async (text) => parseSiteCookies(text, siteById("gemma")), validate: async () => 1 })
  const origin = new URL(helper.url).origin
  const send = (cookies) => fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin }, body: new URLSearchParams({ cookies }) })
  try {
    const good = { name: "session", value: "synthetic-good", domain: "gemmaai.online", path: "/", secure: true, httpOnly: true, sameSite: "lax" }
    const wrongSiteOnly = await send(JSON.stringify([{ ...good, name: "other-session", value: "synthetic-wrong-site", domain: "example.com" }]))
    expect(wrongSiteOnly.status).toBe(409)
    const wrongSiteOnlyText = await wrongSiteOnly.text()
    expect(wrongSiteOnlyText).toContain("Cookie row 1: wrong-site")
    expect(wrongSiteOnlyText).not.toContain("other-session")
    expect(wrongSiteOnlyText).not.toContain("synthetic-wrong-site")
    expect(wrongSiteOnlyText).not.toContain("example.com")
    const expired = await send(JSON.stringify([{ ...good, name: "old-session", value: "synthetic-expired", expires: 1 }]))
    expect(expired.status).toBe(409)
    const expiredText = await expired.text()
    expect(expiredText).toContain("Cookie row 1: expired")
    expect(expiredText).not.toContain("old-session")
    expect(expiredText).not.toContain("synthetic-expired")
    const google = await send(JSON.stringify([{ ...good, name: "google-session", value: "synthetic-google", domain: "google.com" }]))
    expect(google.status).toBe(409)
    const googleText = await google.text()
    expect(googleText).toContain("Cookie row 1: google-domain")
    expect(googleText).not.toContain("google-session")
    expect(googleText).not.toContain("synthetic-google")
    const wrongSite = await send(JSON.stringify([good, { ...good, name: "other-session", value: "synthetic-wrong-site", domain: "example.com" }]))
    // Mixed export: unrelated row skipped, own-site row imported.
    expect(wrongSite.status).toBe(200)
    const wrongSiteText = await wrongSite.text()
    expect(wrongSiteText).toContain("Discovered 1 enabled model")
    expect(wrongSiteText).not.toContain("other-session")
    expect(wrongSiteText).not.toContain("synthetic-wrong-site")
    expect(wrongSiteText).not.toContain("example.com")
  } finally { helper.cancel() }
})

test("confirmation is nonce-protected, loopback-only, no credential form", async () => {
  let validated = 0
  const helper = await confirmationPage({ label: "Duck.ai", validate: async () => { validated++; return 1 } })
  const origin = new URL(helper.url).origin
  try {
    const page = await fetch(helper.url)
    expect(page.headers.get("cache-control")).toBe("no-store")
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
    const html = await page.text()
    expect(html).not.toContain("<input")
    expect(validated).toBe(0)
    expect((await fetch(`${origin}/wrong`)).status).toBe(403)
    expect((await fetch(helper.url, { method: "POST", headers: { origin: "https://evil.test" } })).status).toBe(403)
    expect((await fetch(helper.url, { method: "POST" })).status).toBe(403)
    expect((await fetch(helper.url, { method: "POST", body: "cookie=must-not-be-accepted", headers: { origin } })).status).toBe(403)
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(200)
    await helper.completion
    expect(validated).toBe(1)
  } finally { helper.cancel() }
})
test("not-ready session can retry confirmation without leaking validation errors", async () => {
  let ready = false
  const helper = await confirmationPage({ label: "Arena", validate: async () => { if (!ready) throw new Error("secret-cookie"); return 1 } })
  const origin = new URL(helper.url).origin
  try {
    const denied = await fetch(helper.url, { method: "POST", headers: { origin } })
    expect(denied.status).toBe(409)
    expect(await denied.text()).not.toContain("secret-cookie")
    ready = true
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(200)
    await helper.completion
  } finally { helper.cancel() }
})
test("expiry and cancellation settle the pending host flow", async () => {
  const helper = await confirmationPage({ label: "Arena", validate: async () => {}, timeoutMs: 20 })
  await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_TIMEOUT")
  const cancelled = await confirmationPage({ label: "Arena", validate: async () => {} })
  cancelled.cancel()
  await expect(cancelled.completion).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
})

test("unmapped setup explains isolated profiles, disables confirmation and does not suggest another Google attempt", async () => {
  let validated = 0
  const helper = await confirmationPage({ label: "Duck.ai", mappingRequired: true, guestOnly: true, validate: async () => { validated++ } })
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain("not a Google sign-in error")
    expect(html).toContain("personal Chrome profile")
    expect(html).toContain("Do not sign in to Chrome")
    expect(html).toContain("Guest access")
    expect(html).not.toContain("Choose Google")
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Confirm session and discover models<\/button>/)
    const response = await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })
    expect(response.status).toBe(409)
    expect(validated).toBe(0)
  } finally { helper.cancel() }
})

test("a local cancel button settles authorization but rejects cross-origin and nonempty cancellation", async () => {
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => {} })
  const origin = new URL(helper.url).origin
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain(`action="${new URL(helper.url).pathname}/cancel"`)
    expect(html).toContain("Cancel connection")
    expect((await fetch(`${helper.url}/cancel`)).status).toBe(403)
    expect((await fetch(`${helper.url}/cancel`, { method: "POST", headers: { origin: "https://evil.test" } })).status).toBe(403)
    expect((await fetch(`${helper.url}/cancel`, { method: "POST" })).status).toBe(403)
    expect((await fetch(`${helper.url}/cancel`, { method: "POST", headers: { origin }, body: "not-empty" })).status).toBe(403)
    expect((await fetch(`${helper.url}/cancel`, { method: "POST", headers: { origin } })).status).toBe(200)
    await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
  } finally { helper.cancel() }
})

test("failed confirmation keeps a safe Back link and cancellation instead of a dead-end error page", async () => {
  let ready = false, calls = 0
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => { calls++; if (!ready) throw new Error("private-url-token-and-selector"); return 1 } })
  const origin = new URL(helper.url).origin
  try {
    const response = await fetch(helper.url, { method: "POST", headers: { origin } })
    expect(response.status).toBe(409)
    expect(response.headers.get("content-type")).toContain("text/html")
    const html = await response.text()
    expect(html).toContain(`href="${new URL(helper.url).pathname}"`)
    expect(html).toContain("Back to connection")
    expect(html).toContain("Cancel connection")
    expect(html).not.toContain("private-url-token-and-selector")
    expect(calls).toBe(1) // rendering recovery must not retry validation
    expect((await fetch(helper.url)).status).toBe(200)
    ready = true
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(200)
    await helper.completion
    expect(calls).toBe(2)
  } finally { helper.cancel() }
})

test("direct unmapped confirmation settles promptly; missing cookie import remains recoverable but never connects", async () => {
  for (const options of [{ mappingRequired: true }, { importCookies: async () => {} }]) {
    let calls = 0
    const helper = await confirmationPage({ label: "Fixture site", ...options, validate: async () => { calls++ } })
    try {
      const response = await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })
      expect(response.status).toBe(409)
      expect(response.headers.get("content-type")).toContain("text/html")
      const html = await response.text()
      if (options.mappingRequired) {
        // Known missing map: settle now, not after 30 minutes.
        expect(html).toContain("This attempt has finished")
        await expect(helper.completion).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      } else {
        expect(html).toContain("Back to connection")
        expect(html).toContain("Cancel connection")
      }
      expect(calls).toBe(0)
    } finally { helper.cancel() }
  }
})

test("browser connection explains browser-managed session without suggesting cookie extraction", async () => {
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => {} })
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain("The isolated website browser manages its own session cookies")
    expect(html).toContain("No cookie extraction or re-import is needed for browser sign-in")
    expect(html).not.toContain('type="file"')
    expect(html).not.toContain("document.cookie")
  } finally { helper.cancel() }
})


test("manual Google helper explains user-only sign-in and never accepts a cookie upload", async () => {
  const helper = await confirmationPage({ label: "Arena", manualGoogle: true, mappingRequired: true, validate: async () => { throw new Error("must not confirm missing map") } })
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain("Manual Google sign-in")
    expect(html).toContain("Click the website's Google option yourself")
    expect(html).toContain("BROWSER_MAPPING_REQUIRED")
    expect(html).not.toContain('type="file"')
    expect((await fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin: new URL(helper.url).origin } })).status).toBe(403)
    expect((await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })).status).toBe(409)
  } finally { helper.cancel() }
})

test("cookie-first entry for a missing map accepts the paste, then reports the observation without connecting", async () => {
  const helper = await confirmationPage({ label: "AskAI.free", mappingRequired: true, pasteCookies: true, cookieFirst: true,
    importCookies: async () => {}, validate: async () => ({ observed: { composer: true, send: true, newChat: false, picker: false, assistant: false, done: false, error: false } }) })
  const origin = new URL(helper.url).origin
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain('<textarea id="site-cookies"')
    expect(html).not.toContain(' disabled></textarea>')
    expect(html).toContain("Cookie entry is step 1")
    expect(html).not.toContain("Import is disabled because the chat map is missing")
    // Confirm before import is refused without running validation.
    const early = await fetch(helper.url, { method: "POST", headers: { origin } })
    expect(early.status).toBe(409)
    expect(await early.text()).toContain("Import your site cookies first")
    // Import auto-observes in the background: no Confirm click.
    const observed = await fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin }, body: new URLSearchParams({ cookies: "fixture-paste" }) })
    expect(observed.status).toBe(409)
    const text = await observed.text()
    expect(text).toContain("BROWSER_MAPPING_REQUIRED")
    expect(text).toContain("Observed on the website page (sign-in state not proven): composer yes, send yes, new chat no, model picker no")
    expect(text).toContain("need a completed chat")
    expect(text).toContain("No chat was sent")
    // Observe settles promptly as mapping-required: never a
    // connection, never 30 minutes of host "connecting".
    await expect(helper.completion).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  } finally { helper.cancel() }
})

test("cookie-first confirmation settles as mapping-required, never as a connection, even if validation returns a count", async () => {
  const helper = await confirmationPage({ label: "AskAI.free", mappingRequired: true, pasteCookies: true, cookieFirst: true,
    importCookies: async () => {}, validate: async () => 3 })
  const origin = new URL(helper.url).origin
  try {
    const response = await fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin }, body: new URLSearchParams({ cookies: "fixture-paste" }) })
    expect(response.status).toBe(409)
    expect(await response.text()).toContain("BROWSER_MAPPING_REQUIRED")
    await expect(helper.completion).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  } finally { helper.cancel() }
})

test("cookie paste is an empty same-origin field, accepts only one bounded value and never reflects secrets", async () => {
  const values = []
  const helper = await confirmationPage({ label: "Fixture site", pasteCookies: true, importCookies: async (text) => values.push(text), validate: async () => 1 })
  const origin = new URL(helper.url).origin
  const send = (body, headers = {}) => fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin, ...headers }, body })
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain('<textarea id="site-cookies"')
    expect(html).toContain('required></textarea>')
    expect(html).not.toContain('type="file"')
    expect((await send(new URLSearchParams({ cookies: "private-value" }), { origin: "https://unrelated.test" })).status).toBe(403)
    expect((await send(new URLSearchParams([["cookies", "a"], ["cookies", "b"]]))).status).toBe(409)
    expect((await send(new URLSearchParams({ cookies: "a", extra: "b" }))).status).toBe(409)
    expect((await send(new URLSearchParams({ cookies: "x".repeat(65537) }))).status).toBe(409)
    expect((await send("arbitrary", { "content-type": "text/plain" })).status).toBe(413)
    expect(values).toEqual([])
    const result = await send(new URLSearchParams({ cookies: "fixture-secret-not-reflected" }))
    expect(result.status).toBe(200)
    expect(await result.text()).not.toContain("fixture-secret-not-reflected")
    expect(values).toEqual(["fixture-secret-not-reflected"])
    // Import already auto-validated and completed; no Confirm click.
    await helper.completion
  } finally { helper.cancel() }
})

test("cancel settles the helper even while validation is still running", async () => {
  let releaseValidate
  const gate = new Promise((resolve) => { releaseValidate = resolve })
  const validating = entrySignal()
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => { validating.entered(); await gate; return 1 } })
  const origin = new URL(helper.url).origin
  try {
    const confirming = fetch(helper.url, { method: "POST", headers: { origin } })
    await validating.promise
    const cancel = await fetch(`${helper.url}/cancel`, { method: "POST", headers: { origin } })
    expect(cancel.status).toBe(200)
    await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    releaseValidate()
    await confirming.catch(() => {})
  } finally { releaseValidate(); helper.cancel() }
})

test("confirmation helper HTML-escapes the site label on both helper pages", async () => {
  const label = `<script>alert("x")</script> & 'Site'`
  const escaped = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Site&#39;"
  for (const options of [{}, { pasteCookies: true, importCookies: async () => {} }]) {
    const helper = await confirmationPage({ label, ...options, validate: async () => {} })
    try {
      const html = await (await fetch(helper.url)).text()
      expect(html).toContain(escaped)
      expect(html).not.toContain(label)
      expect(html).not.toContain("<script>")
    } finally { helper.cancel() }
  }
})

test("browser-mode confirm 409 names the real blocker, never a cookie file, and stays retryable", async () => {
  let ready = false
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => {
    if (!ready) throw new Error("BROWSER_LOGIN_REQUIRED: private-detail-must-not-leak")
    return 2
  } })
  const origin = new URL(helper.url).origin
  try {
    const denied = await fetch(helper.url, { method: "POST", headers: { origin } })
    expect(denied.status).toBe(409)
    const text = await denied.text()
    expect(text).toContain("BROWSER_LOGIN_REQUIRED")
    expect(text).toContain("sign in manually in the website tab")
    expect(text).toContain("confirm again")
    expect(text).not.toContain("cookie file")
    expect(text).not.toContain("private-detail-must-not-leak")
    ready = true
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(200)
    await helper.completion
  } finally { helper.cancel() }
})

test("rejected cookie paste 409 says correct and apply again, not confirm again", async () => {
  let imported = null
  const helper = await confirmationPage({ label: "Gemma AI", pasteCookies: true,
    importCookies: async (text) => {
      if (text === "bad") { const e = new Error("COOKIE_IMPORT_INVALID"); e.rowIndex = 0; e.rule = "wrong-site"; throw e }
      imported = text
    },
    validate: async () => 1 })
  const origin = new URL(helper.url).origin
  const send = (cookies) => fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin }, body: new URLSearchParams({ cookies }) })
  try {
    const denied = await send("bad")
    expect(denied.status).toBe(409)
    const text = await denied.text()
    expect(text).toContain("Cookie row 1: wrong-site")
    expect(text).toContain("apply the corrected paste again")
    expect(text).not.toContain("try confirmation again")
    expect(text).not.toContain("cookie file")
    expect((await send("good")).status).toBe(200)
    expect(imported).toBe("good")
    await helper.completion
  } finally { helper.cancel() }
})

test("concurrent 409 names the operation actually running and the one refused", async () => {
  // Import attempted while a confirmation check is running.
  let releaseConfirm
  const confirmGate = new Promise((resolve) => { releaseConfirm = resolve })
  const confirmingEntered = entrySignal()
  const first = await confirmationPage({ label: "Gemma AI", pasteCookies: true,
    importCookies: async () => {}, validate: async () => { confirmingEntered.entered(); await confirmGate; return 1 } })
  const firstOrigin = new URL(first.url).origin
  try {
    // Import auto-validates; the confirmation check runs in the
    // background with no Confirm click.
    const confirming = fetch(`${first.url}/cookies`, { method: "POST", headers: { origin: firstOrigin }, body: new URLSearchParams({ cookies: "x" }) }); confirming.catch(() => {})
    await confirmingEntered.promise
    const refusedImport = await fetch(`${first.url}/cookies`, { method: "POST", headers: { origin: firstOrigin }, body: new URLSearchParams({ cookies: "y" }) })
    expect(refusedImport.status).toBe(409)
    const importText = await refusedImport.text()
    expect(importText).toContain("confirmation check is already in progress")
    expect(importText).toContain("before importing cookies")
    expect(importText).not.toContain("before confirming again")
    releaseConfirm()
    expect((await confirming).status).toBe(200)
    await first.completion
  } finally { releaseConfirm(); first.cancel() }
  // Confirm attempted while a cookie import is running.
  let releaseImport
  const importGate = new Promise((resolve) => { releaseImport = resolve })
  const importingEntered = entrySignal()
  const second = await confirmationPage({ label: "Gemma AI", pasteCookies: true,
    importCookies: async () => { importingEntered.entered(); await importGate }, validate: async () => 1 })
  const secondOrigin = new URL(second.url).origin
  try {
    const importing = fetch(`${second.url}/cookies`, { method: "POST", headers: { origin: secondOrigin }, body: new URLSearchParams({ cookies: "x" }) }); importing.catch(() => {})
    await importingEntered.promise
    const refusedConfirm = await fetch(second.url, { method: "POST", headers: { origin: secondOrigin } })
    expect(refusedConfirm.status).toBe(409)
    const confirmText = await refusedConfirm.text()
    expect(confirmText).toContain("cookie import is already in progress")
    expect(confirmText).toContain("before confirming")
    releaseImport()
    expect((await importing).status).toBe(200)
    await second.completion
  } finally { releaseImport(); second.cancel() }
})

test("failed confirm 409 records a connect-confirm monitor event with the real code", async () => {
  const { BrowserRuntime } = await import("../../src/browser/runtime.mjs")
  const { mkdir, mkdtemp, realpath, rm } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const previous = process.env.MAXROUTER_BROWSER_DIR
  const root = await realpath(await mkdtemp(join(tmpdir(), "maxrouter-confirm-409-")))
  process.env.MAXROUTER_BROWSER_DIR = root
  const runtime = new BrowserRuntime("gemma")
  const events = []
  runtime.recordBug = async (record) => { events.push(record); return null }
  runtime.discoverOnPage = async () => { throw new Error("BROWSER_LOGIN_REQUIRED: private-detail") }
  runtime.context = async (profile) => {
    await mkdir(join(root, "gemma", profile), { recursive: true })
    const page = { url: () => siteById("gemma").url,
      goto: async () => ({ status: () => 200 }),
      locator: () => ({ filter: () => ({ count: async () => 0 }) }) }
    return { pages: () => [page],
      newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }),
      clearCookies: async () => {}, addCookies: async () => {}, close: async () => {}, once: () => {}, off: () => {} }
  }
  try {
    const flow = await runtime.authorize("browser")
    const helper = [...runtime.helpers][0]
    const denied = await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })
    expect(denied.status).toBe(409)
    const text = await denied.text()
    expect(text).toContain("BROWSER_LOGIN_REQUIRED")
    expect(text).not.toContain("cookie file")
    expect(text).not.toContain("private-detail")
    expect(events).toContainEqual(expect.objectContaining({
      step: "connect-confirm", authPath: "browser", outcome: "blocked",
      code: "BROWSER_LOGIN_REQUIRED", dispatchCount: 0 }))
    helper.cancel()
    await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
  } finally {
    await runtime.dispose().catch(() => {})
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}, 20_000) // dynamic runtime import + authorize/dispose flow; load exceeds 5s

test("drip-fed cookie upload hits the body deadline, frees the helper, and imports nothing", async () => {
  // Audit F3: checking is set before the body is read, so an upload
  // that never finishes must not wedge confirm/import until expiry.
  const { connect } = await import("node:net")
  const imported = []
  const helper = await confirmationPage({ label: "Gemma AI", pasteCookies: true, bodyTimeoutMs: 200,
    importCookies: async (text) => { imported.push(text) }, validate: async () => 1 })
  const url = new URL(helper.url)
  const origin = url.origin
  try {
    const responseText = await new Promise((resolve) => {
      let data = ""
      let done = false
      const socket = connect(Number(url.port), "127.0.0.1", () => {
        socket.write(`POST ${url.pathname}/cookies HTTP/1.1\r\nHost: ${url.host}\r\nOrigin: ${origin}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 1000\r\nConnection: close\r\n\r\ncookies=partial`)
      })
      const finish = () => { if (!done) { done = true; socket.destroy(); resolve(data) } }
      socket.on("data", (chunk) => { data += chunk; if (data.includes(" 408 ")) setTimeout(finish, 50) })
      socket.on("error", finish)
      socket.on("close", finish)
      setTimeout(finish, 3_000)
    })
    expect(responseText).toContain(" 408 ")
    expect(imported).toEqual([])
    // The wedge is freed: a real import still succeeds and, per the
    // post-import auto-discovery rule, immediately validates and
    // discovers models without a manual Confirm click.
    const good = await fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin },
      body: new URLSearchParams({ cookies: "session=synthetic" }) })
    expect(good.status).toBe(200)
    expect(await good.text()).toContain("Discovered 1 enabled model")
    expect(imported).toEqual(["session=synthetic"])
    await helper.completion
  } finally { helper.cancel() }
}, 15_000)

test("confirmation helper caps concurrent connections so local sockets cannot exhaust it", async () => {
  // Audit F3: no maxConnections allowed local FD exhaustion of the
  // plugin process. The cap matches the native host's 16.
  const { connect } = await import("node:net")
  const helper = await confirmationPage({ label: "Gemma AI", validate: async () => 1 })
  const url = new URL(helper.url)
  const held = []
  try {
    for (let i = 0; i < 16; i++) {
      const socket = connect(Number(url.port), "127.0.0.1")
      socket.on("error", () => {})
      held.push(socket)
      await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject) })
      // Incomplete headers hold each connection slot (headersTimeout
      // is 5 s, well past this test's overflow probe).
      socket.write(`GET ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\n`)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    const overflow = await new Promise((resolve) => {
      let data = ""
      let done = false
      const socket = connect(Number(url.port), "127.0.0.1", () => {
        socket.write(`GET ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`)
      })
      const finish = () => { if (!done) { done = true; socket.destroy(); resolve(data) } }
      socket.on("data", (chunk) => { data += chunk; if (data.includes("\r\n\r\n")) finish() })
      socket.on("error", finish)
      socket.on("close", finish)
      setTimeout(finish, 1_000)
    })
    expect(overflow).not.toContain(" 200 ")
    for (const socket of held) socket.destroy()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const after = await fetch(helper.url)
    expect(after.status).toBe(200)
    await after.text()
    const mod = await import("../../src/browser/confirmation.mjs")
    expect(mod.CONFIRMATION_MAX_CONNECTIONS).toBe(16)
    expect(mod.CONFIRMATION_BODY_TIMEOUT_MS).toBe(30_000)
  } finally { for (const socket of held) socket.destroy(); helper.cancel() }
}, 15_000)

test("cancel during import aborts the handler and skips auto-validation (hunter High 14)", async () => {
  const entered = entrySignal()
  let release, importSignal = null, validated = 0
  const gate = new Promise((resolve) => { release = resolve })
  const helper = await confirmationPage({
    label: "Gemma AI", pasteCookies: true,
    importCookies: async (text, signal) => {
      importSignal = signal
      entered.entered()
      await gate
    },
    validate: async () => { validated++; return 1 }
  })
  const origin = new URL(helper.url).origin
  try {
    const importing = fetch(`${helper.url}/cookies`, {
      method: "POST", headers: { origin },
      body: new URLSearchParams({ cookies: "session=fixture-only" })
    }).then((r) => r.text()).catch(() => null)
    await entered.promise
    const cancelled = await fetch(`${helper.url}/cancel`,
      { method: "POST", headers: { origin } })
    expect(cancelled.status).toBe(200)
    await cancelled.text()
    await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    // The in-flight import receives the abort, and its late return
    // must not run auto-discovery/validation after cancellation.
    expect(importSignal?.aborted).toBe(true)
    release()
    await importing
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(validated).toBe(0)
  } finally { release?.(); helper.cancel() }
})

test("timeout during validation aborts the handler signal (hunter High 14)", async () => {
  const entered = entrySignal()
  let release, validateSignal = null
  const gate = new Promise((resolve) => { release = resolve })
  const helper = await confirmationPage({
    label: "Arena", timeoutMs: 100,
    validate: async (signal) => {
      validateSignal = signal
      entered.entered()
      await gate
      return 1
    }
  })
  const origin = new URL(helper.url).origin
  try {
    const confirming = fetch(helper.url,
      { method: "POST", headers: { origin } })
      .then((r) => r.text()).catch(() => null)
    await entered.promise
    await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_TIMEOUT")
    expect(validateSignal?.aborted).toBe(true)
    release()
    await confirming
  } finally { release?.(); helper.cancel() }
})

test("cancel while the cookie body uploads prevents the import call (hunter High 14)", async () => {
  const { request } = await import("node:http")
  let imported = 0, validated = 0
  const helper = await confirmationPage({
    label: "Gemma AI", pasteCookies: true,
    importCookies: async () => { imported++ },
    validate: async () => { validated++; return 1 }
  })
  const url = new URL(`${helper.url}/cookies`)
  const origin = url.origin
  try {
    const body = new URLSearchParams(
      { cookies: "session=fixture-only" }).toString()
    const uploading = new Promise((resolve) => {
      const req = request({
        hostname: url.hostname, port: url.port, path: url.pathname,
        method: "POST",
        headers: { origin,
          "content-type": "application/x-www-form-urlencoded",
          "content-length": Buffer.byteLength(body) }
      }, (res) => { res.resume(); res.on("end", resolve) })
      req.on("error", resolve)
      // Drip: first half now, the rest only after cancellation.
      req.write(body.slice(0, 8))
      setTimeout(() => { try { req.end(body.slice(8)) } catch {} }, 150)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const cancelled = await fetch(`${helper.url}/cancel`,
      { method: "POST", headers: { origin } })
    expect(cancelled.status).toBe(200)
    await cancelled.text()
    await expect(helper.completion).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    await uploading
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(imported).toBe(0)
    expect(validated).toBe(0)
  } finally { helper.cancel() }
})
