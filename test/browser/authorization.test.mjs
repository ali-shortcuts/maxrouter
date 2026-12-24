import { test, expect } from "bun:test"
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { manualGoogleStatus, siteById } from "../../src/browser/sites.mjs"

async function fixture(check, siteId = "duckai") {
  const runtime = new BrowserRuntime(siteId)
  const previous = process.env.MAXROUTER_BROWSER_DIR
  const root = await realpath(await mkdtemp(join(tmpdir(), "multiverse-auth-reuse-")))
  process.env.MAXROUTER_BROWSER_DIR = root
  const seen = { opened: 0, closed: 0, navigations: [], profiles: [], added: [] }
  runtime.context = async (profile) => {
    seen.opened++
    seen.profiles.push(profile)
    await mkdir(join(root, siteId, profile), { recursive: true })
    const target = siteById(siteId)
    const counts = { textarea: 1, 'button[type="submit"]': 1 }
    const page = {
      url: () => target.url,
      goto: async (url) => { seen.navigations.push(url); return { status: () => 200 } },
      locator: (selector) => ({ filter: () => ({ count: async () => counts[selector] ?? 0 }) })
    }
    return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), clearCookies: async () => {}, addCookies: async (rows) => { seen.added.push(rows) }, close: async () => { seen.closed++ }, once: () => {}, off: () => {} }
  }
  try { await check(runtime, seen) }
  finally {
    await runtime.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}
async function cancel(runtime, flow) {
  for (const helper of runtime.helpers) helper.cancel()
  await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
}

test("repeated simultaneous browser authorization reuses one pending profile and helper", async () => {
  await fixture(async (runtime, seen) => {
    const flows = await Promise.all(Array.from({ length: 8 }, () => runtime.authorize("browser")))
    expect(seen.opened).toBe(1)
    expect(new Set(seen.profiles).size).toBe(1)
    expect(new Set(flows.map((flow) => [...runtime.helpers][0].url)).size).toBe(1)
    expect(flows.every((flow) => flow === flows[0])).toBe(true)
    expect(seen.navigations).toEqual(["https://duck.ai/"])
    expect(runtime.helpers.size).toBe(1)
    await cancel(runtime, flows[0])
    expect(seen.closed).toBe(1)
    const next = await runtime.authorize("browser")
    expect(next.url).toBe("")
    expect(seen.opened).toBe(2)
    await cancel(runtime, next)
  })
})

test("switching connection methods cannot open another profile while a flow is pending", async () => {
  await fixture(async (runtime, seen) => {
    const flow = await runtime.authorize("browser")
    await expect(runtime.authorize("cookies")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
    expect(seen.opened).toBe(1)
    expect((await runtime.authorize("browser")).url).toBe("")
    await cancel(runtime, flow)
    const cookies = await runtime.authorize("cookies")
    expect(seen.opened).toBe(2)
    expect(seen.navigations).toEqual(["https://duck.ai/"])
    await cancel(runtime, cookies)
  })
})

for (const mode of ["google", "cookies"]) {
  test(`unmapped askai ${mode} path fails fast with BROWSER_MAPPING_REQUIRED before any profile`, async () => {
    // Two-path gap G2/G4: a google/cookie path must never create a profile
    // and launch a browser for a connection that cannot confirm. AskAI is
    // unmapped but Google is offered (if-offered), so the Google check
    // passes and the map check is what fails — before any launch.
    await fixture(async (runtime, seen) => {
      await expect(runtime.authorize(mode)).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      await expect(runtime.authorize(mode)).rejects.toThrow("no browser was opened and no profile was created")
      expect(seen.opened).toBe(0)
      expect(seen.navigations).toEqual([])
      expect(runtime.helpers.size).toBe(0)
      expect(runtime.authorization).toBeUndefined()
    }, "askai")
  })
}

test("mode-switch error names the pending mode and the requested mode", async () => {
  await fixture(async (runtime) => {
    const flow = await runtime.authorize("browser")
    await expect(runtime.authorize("cookies")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS: a browser connection is already pending; finish or cancel it before starting a cookies connection")
    await cancel(runtime, flow)
    const cookies = await runtime.authorize("cookies")
    await expect(runtime.authorize("browser")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS: a cookies connection is already pending; finish or cancel it before starting a browser connection")
    await cancel(runtime, cookies)
  })
})

test("failed browser startup releases authorization without caching a failed launch", async () => {
  await fixture(async (runtime, seen) => {
    const context = runtime.context
    runtime.context = async () => { throw new Error("BROWSER_LAUNCH_FAILED") }
    await expect(runtime.authorize()).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    runtime.context = context
    const flow = await runtime.authorize()
    expect(seen.opened).toBe(1)
    await cancel(runtime, flow)
  })
})

test("a disposed runtime cannot open a new Chrome setup from a stale Connect action", async () => {
  await fixture(async (runtime, seen) => {
    await runtime.dispose()
    await expect(runtime.authorize()).rejects.toThrow("BROWSER_RUNTIME_CLOSED")
    expect(seen.opened).toBe(0)
    expect(runtime.helpers.size).toBe(0)
  })
})

for (const mode of ["browser", "cookies"]) {
  test(`closing the pending ${mode} website browser cancels its helper without waiting five minutes`, async () => {
    const { EventEmitter } = await import("node:events")
    await fixture(async (runtime) => {
      const context = new EventEmitter()
      let closed = false
      context.pages = () => closed ? [] : [{ goto: async () => ({ status: () => 200 }), bringToFront: async () => {} }]
      context.newPage = async () => ({ goto: async () => ({ status: () => 200 }), close: async () => {}, once: () => {} })
      context.close = async () => { if (!closed) { closed = true; context.emit("close") } }
      runtime.context = async () => context
      const flow = await runtime.authorize(mode)
      try {
        await context.close()
        const outcome = await Promise.race([
          flow.callback().then(() => "unexpected-success", (error) => error.message),
          new Promise((resolve) => setTimeout(() => resolve("still-pending"), 1000))
        ])
        expect(outcome).toBe("BROWSER_SIGN_IN_CANCELLED")
        expect(runtime.helpers.size).toBe(0)
        expect(runtime.authorization).toBeNull()
        expect(context.listenerCount("close")).toBe(0)
      } finally { await cancel(runtime, flow) }
    })
  })
}


test("manual Google opens only the website, reuses pending setup and exposes no cookie import", async () => {
  await fixture(async (runtime, seen) => {
    const flow = await runtime.authorize("google")
    expect(seen.navigations).toEqual(["https://gemmaai.online/chat"])
    expect((await runtime.authorize("google")).url).toBe("")
    await expect(runtime.authorize("browser")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
    expect(seen.opened).toBe(1)
    expect(flow.instructions).toContain("manually")
    const html = await (await fetch([...runtime.helpers][0].url)).text()
    expect(html).toContain("Manual Google sign-in")
    expect(html).not.toContain('type="file"')
    expect(html).not.toContain('type="password"')
    const response = await fetch(`${[...runtime.helpers][0].url}/cookies`, { method: "POST", headers: { origin: new URL([...runtime.helpers][0].url).origin } })
    expect(response.status).toBe(403)
    await cancel(runtime, flow)
  }, "gemma")
})

for (const id of ["duckai", "g4f", "infinall"]) {
  test(`${id} manual Google does not invent support or open a replacement cookie flow`, async () => {
    await fixture(async (runtime, seen) => {
      await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE")
      expect(seen.opened).toBe(0)
      expect(runtime.helpers.size).toBe(0)
    }, id)
  })
}

test("duckai manual Google names the site and its two real methods, before any launch", async () => {
  await fixture(async (runtime, seen) => {
    await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE: Duck.ai does not offer Continue with Google; use guest access or paste own site cookies instead")
    expect(seen.opened).toBe(0)
    expect(seen.navigations).toEqual([])
    expect(runtime.helpers.size).toBe(0)
    expect(runtime.authorization).toBeUndefined()
  }, "duckai")
})

test("g4f manual Google names the site and its two real methods, before any launch", async () => {
  await fixture(async (runtime, seen) => {
    await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE: G4F Chat does not offer Continue with Google; use guest access or paste own site cookies instead")
    expect(seen.opened).toBe(0)
    expect(seen.navigations).toEqual([])
    expect(runtime.helpers.size).toBe(0)
    expect(runtime.authorization).toBeUndefined()
  }, "g4f")
})

test("gemma manual Google stays if-offered: Continue with Google lives in the Login dialog", () => {
  // Live 2026-12-10, guest-only Playwright: no Google button/link on the
  // guest page itself, but the visible "Login" button opens a "Sign in to
  // Gemma AI" dialog containing a visible "Continue with Google" button
  // (never clicked). So Google is offered — behind Login — and the plugin
  // must keep the manual-click path, never auto-click either button.
  expect(manualGoogleStatus("gemma")).toBe("if-offered")
  expect(manualGoogleStatus("duckai")).toBe("not-offered")
  expect(manualGoogleStatus("g4f")).toBe("not-offered")
})

test("duckai cookie entry accepts own-site JSON now that the live map is complete", async () => {
  // Live assistant evidence 2026-12-10 (owner DevTools): requireChatMapping
  // passes for Duck.ai, so the map gate no longer disables cookie entry.
  // Validation is unchanged: site-only duck.ai JSON, one mutation only.
  await fixture(async (runtime, seen) => {
    const added = []
    const old = runtime.context
    runtime.context = async (...args) => { const context = await old(...args); context.clearCookies = async () => {}; context.addCookies = async (rows) => { added.push(rows) }; return context }
    const flow = await runtime.authorize("cookie-paste")
    const send = (cookies) => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies }) })
    expect(seen.opened).toBe(0)
    expect((await send("invalid-json")).status).toBe(409)
    expect((await send(JSON.stringify([{ name: "session", value: "fixture", domain: "accounts.google.com" }]))).status).toBe(409)
    expect(seen.opened).toBe(0)
    const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "duck.ai" }])
    // Import auto-validates; the mock page is not ready, so the
    // precise failure returns with the import retained.
    expect((await send(value)).status).toBe(409)
    expect(seen.opened).toBe(1)
    expect(added).toHaveLength(1)
    expect(seen.navigations).toEqual(["https://duck.ai/"])
    expect((await send(value)).status).toBe(409)
    expect(added).toHaveLength(1)
    expect(await (await fetch(flow.url)).text()).not.toContain("fixture-only")
    await cancel(runtime, flow)
    expect(seen.closed).toBe(1)
  }, "duckai")
})

for (const id of ["arena", "infinall"]) {
  test(`${id} cookie entry: valid paste opens the session, confirm never connects without a validated map/driver`, async () => {
    await fixture(async (runtime, seen) => {
      const flow = await runtime.authorize("cookie-paste")
      expect((await runtime.authorize("cookie-paste")).url).toBe(flow.url)
      await expect(runtime.authorize("browser")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
      const html = await (await fetch(flow.url)).text()
      expect(html).toContain('<textarea id="site-cookies"')
      expect(html).not.toContain(' disabled></textarea>')
      expect(html).not.toContain('type="file"')
      if (id === "arena") {
        // Candidate structural driver: cookie entry is a connect
        // path, but confirmation validates every locator uniquely
        // on the signed-in page and liveChatVerified stays false.
        expect(html).toContain("Candidate driver")
        expect(html).toContain("liveChatVerified is false")
      } else expect(html).toContain("Cookie entry is step 1")
      expect(seen.opened).toBe(0)
      const send = (cookies) => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies }) })
      expect((await send("{private-not-parsed")).status).toBe(409)
      expect(await (await send("{private-not-parsed")).text()).not.toContain("private-not-parsed")
      expect(seen.opened).toBe(0)
      const domain = id === "arena" ? "arena.ai" : "app.infinall.ai"
      const value = JSON.stringify([{ name: "session", value: "fixture-only", domain, path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
      const catalogueKeysBefore = [...runtime.catalogues.keys()]
      const observed = await send(value)
      expect(observed.status).toBe(409)
      expect(seen.opened).toBe(1)
      expect(seen.added).toHaveLength(1)
      expect(seen.navigations).toEqual([siteById(id).url])
      const text = await observed.text()
      if (id === "arena") {
        // Mock page cannot validate candidate locators: fail closed,
        // no catalogue claimed, nothing dispatched.
        expect(text).toContain("Not ready")
        expect(text).toContain("No chat message was sent")
      } else {
        expect(text).toContain("BROWSER_MAPPING_REQUIRED")
        expect(text).toContain("Observed on the website page (sign-in state not proven): composer yes, send yes, new chat no, model picker no")
        expect(text).toContain("No chat was sent")
      }
      expect([...runtime.catalogues.keys()]).toEqual(catalogueKeysBefore)
      if (id === "arena") await cancel(runtime, flow)
      else {
        // Confirm settled the attempt promptly with the precise code.
        for (const helper of runtime.helpers) helper.cancel()
        await expect(flow.callback()).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      }
      expect(seen.closed).toBe(1)
    }, id)
  })
}

test("cookie text validates own-site JSON before launch, applies once then navigates exactly once", async () => {
  await fixture(async (runtime, seen) => {
    const added = []
    const old = runtime.context
    runtime.context = async (...args) => { const context = await old(...args); context.clearCookies = async () => {}; context.addCookies = async (rows) => { added.push(rows) }; return context }
    const flow = await runtime.authorize("cookie-paste")
    const send = (cookies) => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies }) })
    expect(seen.opened).toBe(0)
    expect((await send("invalid-json")).status).toBe(409)
    expect((await send(JSON.stringify([{ name: "session", value: "fixture", domain: "accounts.google.com" }]))).status).toBe(409)
    expect(seen.opened).toBe(0)
    const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "gemmaai.online" }])
    expect((await send(value)).status).toBe(409)
    expect(seen.opened).toBe(1)
    expect(added).toHaveLength(1)
    expect(seen.navigations).toEqual(["https://gemmaai.online/chat"])
    expect((await send(value)).status).toBe(409)
    expect(added).toHaveLength(1)
    expect(await (await fetch(flow.url)).text()).not.toContain("fixture-only")
    await cancel(runtime, flow)
    expect(seen.closed).toBe(1)
  }, "gemma")
})

test("failed cookie browser launch cannot silently retry or fall back to Google", async () => {
  await fixture(async (runtime, seen) => {
    let launches = 0
    runtime.context = async () => { launches++; throw new Error("private-launch-detail") }
    const flow = await runtime.authorize("cookie-paste")
    const send = () => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies: JSON.stringify([{ name: "session", value: "fixture", domain: "gemmaai.online" }]) }) })
    const result = await send()
    expect(result.status).toBe(409)
    expect(await result.text()).not.toContain("private-launch-detail")
    expect((await send()).status).toBe(409)
    expect(launches).toBe(1)
    expect(seen.navigations).toEqual([])
    await cancel(runtime, flow)
  }, "gemma")
})

test("cancelling cookie entry during slow browser startup cannot apply cookies afterwards", async () => {
  await fixture(async (runtime) => {
    let release, started, didClose, applied = 0, closed = 0
    const closing = new Promise((resolve) => { didClose = resolve })
    const starting = new Promise((resolve) => { started = resolve })
    const gate = new Promise((resolve) => { release = resolve })
    runtime.context = async () => { started(); await gate; return { close: async () => { closed++; didClose() }, clearCookies: async () => {}, addCookies: async () => { applied++ } } }
    const flow = await runtime.authorize("cookie-paste")
    const request = fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies: JSON.stringify([{ name: "session", value: "fixture", domain: "gemmaai.online" }]) }) }).catch(() => null)
    await starting
    await cancel(runtime, flow)
    release()
    await request
    // Wait for the delayed context, not a timer or a network socket heuristic.
    await closing
    expect(applied).toBe(0)
    expect(closed).toBe(1)
  }, "gemma")
})

test("cookie mutation failure cannot accept a second paste or navigate as guest", async () => {
  await fixture(async (runtime, seen) => {
    let applied = 0
    const old = runtime.context
    runtime.context = async (...args) => { const context = await old(...args); context.clearCookies = async () => {}; context.addCookies = async () => { applied++; throw new Error("private-cookie-error") }; return context }
    const flow = await runtime.authorize("cookie-paste")
    const send = () => fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin: new URL(flow.url).origin }, body: new URLSearchParams({ cookies: JSON.stringify([{ name: "session", value: "fixture", domain: "gemmaai.online" }]) }) })
    const first = await send()
    expect(first.status).toBe(409)
    expect(await first.text()).not.toContain("private-cookie-error")
    expect((await send()).status).toBe(409)
    expect(applied).toBe(1)
    expect(seen.opened).toBe(1)
    expect(seen.navigations).toEqual([])
    await cancel(runtime, flow)
  }, "gemma")
})

test("inline cookie paste refuses invalid, Google-domain, expired and oversize pastes before any launch", async () => {
  await fixture(async (runtime, seen) => {
    const pastes = [
      ["invalid-json", "COOKIE_IMPORT_NAME_REQUIRED"],
      ["", "COOKIE_IMPORT_INVALID"],
      [JSON.stringify([{ name: "session", value: "fixture-only", domain: "accounts.google.com" }]), "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED"],
      [JSON.stringify([{ name: "session", value: "fixture-only", domain: "gemmaai.online", expires: 1 }]), "COOKIE_IMPORT_EXPIRED"],
      ["x".repeat(64 * 1024 + 1), "COOKIE_IMPORT_INVALID"],
    ]
    for (const [text, code] of pastes) {
      await expect(runtime.authorize("cookie-paste", text)).rejects.toThrow(code)
    }
    expect(seen.opened).toBe(0)
    expect(seen.navigations).toEqual([])
    expect(seen.added).toEqual([])
    expect(runtime.helpers.size).toBe(0)
    expect(runtime.authorization).toBeUndefined()
    // Refusals leave no pending setup: the helper-page fallback still works.
    const flow = await runtime.authorize("cookie-paste")
    expect(flow.url).toContain("http://127.0.0.1:")
    await cancel(runtime, flow)
  }, "gemma")
})

test("inline cookie paste on a mapped site starts the browser once and fails closed without a helper when discovery cannot run", async () => {
  await fixture(async (runtime, seen) => {
    const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "gemmaai.online", path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
    const flow = await runtime.authorize("cookie-paste", value)
    expect(flow.url).toBe("")
    expect(flow.method).toBe("auto")
    expect(flow.instructions).toContain("No helper page was opened")
    expect(runtime.helpers.size).toBe(0)
    // The mocked page has no editable composer, so discovery cannot run:
    // the inline attempt fails closed instead of connecting, with the
    // precise discovery code (not a generic BROWSER_NOT_READY mask).
    await expect(flow.callback()).rejects.toThrow(/BROWSER_[A-Z_]+: cookies were applied/)
    expect(seen.opened).toBe(1)
    expect(seen.added).toHaveLength(1)
    expect(seen.navigations).toEqual(["https://gemmaai.online/chat"])
    expect(seen.closed).toBe(1)
    expect(runtime.catalogues.size).toBe(0)
    expect(runtime.authorization).toBeNull()
  }, "gemma")
})

test("inline cookie paste for a missing map returns the observation directly and never connects", async () => {
  await fixture(async (runtime, seen) => {
    const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "app.infinall.ai", path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
    const flow = await runtime.authorize("cookie-paste", value)
    expect(flow.url).toBe("")
    expect(flow.method).toBe("auto")
    // Instructions must not promise model discovery/connection for a
    // missing map: this is step-1 observation only.
    expect(flow.instructions).toContain("step 1")
    expect(flow.instructions).toContain("does not connect chat")
    expect(flow.instructions).not.toContain("discovering models")
    expect(runtime.helpers.size).toBe(0)
    const result = await flow.callback()
    expect(result.type).toBe("failed")
    expect(result.error).toContain("BROWSER_MAPPING_REQUIRED")
    expect(result.error).toContain("Observed on the website page (sign-in state not proven): composer yes, send yes, new chat no, model picker no")
    expect(result.error).toContain("No chat was sent")
    expect(result.error).not.toContain("fixture-only")
    expect(seen.opened).toBe(1)
    expect(seen.added).toHaveLength(1)
    expect(seen.navigations).toEqual(["https://app.infinall.ai/"])
    expect(seen.closed).toBe(1)
    expect(runtime.catalogues.size).toBe(0)
    expect(runtime.authorization).toBeNull()
    // The callback is the same single attempt: a second call returns the same observation.
    expect(await flow.callback()).toEqual(result)
    // The pending record was released: a fresh inline paste starts a new profile.
    const next = await runtime.authorize("cookie-paste", value)
    expect((await next.callback()).type).toBe("failed")
    expect(seen.opened).toBe(2)
  }, "infinall")
})

test("Infinall value-only paste reaches one browser import without claiming missing-map chat readiness", async () => {
  await fixture(async (runtime, seen) => {
    const value = "fixtureHeader.fixturePayload.fixtureSignature"
    const flow = await runtime.authorize("cookie-paste", value)
    expect(flow.url).toBe("")
    const result = await flow.callback()
    expect(seen.opened).toBe(1)
    expect(seen.added).toHaveLength(1)
    expect(seen.added[0][0].name).toBe("refresh_token")
    expect(seen.added[0][0].value).toBe(value)
    expect(seen.added[0][0].httpOnly).toBe(true)
    expect(seen.navigations).toEqual(["https://app.infinall.ai/"])
    expect(result.type).toBe("failed")
    expect(result.error).toContain("BROWSER_MAPPING_REQUIRED")
    expect(JSON.stringify(result)).not.toContain(value)
    expect(await flow.callback()).toEqual(result)
    expect(seen.opened).toBe(1)
  }, "infinall")
})

test("a known closed Gemma/Duck context cannot silently launch Chrome again", async () => {
  for (const id of ["gemma", "duckai"]) {
    const runtime = new BrowserRuntime(id)
    try {
      runtime.closedContexts.add("11111111-1111-4111-8111-111111111111")
      await expect(runtime.context("11111111-1111-4111-8111-111111111111")).rejects.toThrow("BROWSER_SESSION_TAB_CLOSED")
      expect(runtime.starting.size).toBe(0)
    } finally { await runtime.dispose() }
  }
})

test("a second inline cookie paste during a pending flow is refused, never silently ignored", async () => {
  await fixture(async (runtime, seen) => {
    const flow = await runtime.authorize("cookie-paste")
    // A corrected/different paste must not be dropped while the helper
    // flow is pending: the first session would otherwise win silently.
    await expect(runtime.authorize("cookie-paste", "session=fixture-only")).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
    expect(seen.opened).toBe(0)
    expect(seen.added).toEqual([])
    await cancel(runtime, flow)
    // After cancellation the paste is accepted as a fresh attempt.
    const next = await runtime.authorize("cookie-paste", "session=fixture-only")
    expect(next.url).toBe("")
    await expect(next.callback()).rejects.toThrow(/BROWSER_[A-Z_]+: cookies were applied/)
  }, "gemma")
})

test("inline cookie paste failure preserves profile; reconnect reuses it without re-paste profile loss", async () => {
  await fixture(async (runtime, seen) => {
    const value = "session=fixture-only"
    const first = await runtime.authorize("cookie-paste", value)
    await expect(first.callback()).rejects.toThrow(/BROWSER_[A-Z_]+: cookies were applied/)
    expect(seen.profiles).toHaveLength(1)
    const second = await runtime.authorize("cookie-paste", value)
    await expect(second.callback()).rejects.toThrow("no re-paste is needed")
    expect(seen.profiles).toHaveLength(2)
    expect(seen.profiles[1]).toBe(seen.profiles[0])
  }, "gemma")
})

test("pending Connect flow is shared per site across runtime instances; only its owner releases it", async () => {
  await fixture(async (runtime, seen) => {
    const other = new BrowserRuntime("duckai")
    other.context = runtime.context
    try {
      const flow = await runtime.authorize("browser")
      // Same mode/account from another instance returns the one
      // pending flow: no second launch, helper or profile.
      expect(await other.authorize("browser")).toBe(flow)
      expect(seen.opened).toBe(1)
      expect(runtime.helpers.size).toBe(1)
      expect(other.helpers.size).toBe(0)
      await expect(other.authorize("cookies")).rejects.toThrow(
        "BROWSER_SIGN_IN_IN_PROGRESS: a browser connection is already pending")
      await expect(other.authorize("cookie-paste", "session=fixture-only"))
        .rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
      await expect(other.authorize("browser", undefined, {
        accountId: "22222222-2222-4222-8222-222222222222",
        profileId: "33333333-3333-4333-8333-333333333333"
      })).rejects.toThrow("a connection for a different account is already pending")
      expect(seen.opened).toBe(1)
      // Disposing the non-owner instance must not release the
      // owner's pending flow.
      await other.dispose()
      expect(runtime.authorization?.mode).toBe("browser")
      expect(await runtime.authorize("browser")).toBe(flow)
      expect(seen.opened).toBe(1)
      await cancel(runtime, flow)
      expect(runtime.authorization).toBeNull()
      // After the owner releases, a fresh instance may start.
      const next = new BrowserRuntime("duckai")
      next.context = runtime.context
      try {
        const nextFlow = await next.authorize("browser")
        expect(seen.opened).toBe(2)
        await cancel(next, nextFlow)
        expect(next.authorization).toBeNull()
      } finally { await next.dispose() }
    } finally { await other.dispose() }
  })
})

test("concurrent inline cookie pastes from two instances launch only one Connect flow", async () => {
  await fixture(async (runtime, seen) => {
    const other = new BrowserRuntime("gemma")
    other.context = runtime.context
    try {
      // Both calls start before either validation await settles:
      // the shared claim is taken synchronously by the first, so
      // the second paste is refused, never applied concurrently.
      const winner = runtime.authorize("cookie-paste", "session=fixture-only")
      const loser = other.authorize("cookie-paste", "session=fixture-only")
      await expect(loser).rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
      const flow = await winner
      await expect(flow.callback()).rejects.toThrow(/cookies were applied/)
      expect(seen.opened).toBe(1)
      expect(seen.added).toHaveLength(1)
      expect(runtime.authorization).toBeNull()
    } finally { await other.dispose() }
  }, "gemma")
})

test("preserved logged-in profile survives launch failure, setup failure and cancel; fresh profile is cleaned", async () => {
  await fixture(async (runtime, seen) => {
    const root = process.env.MAXROUTER_BROWSER_DIR
    const profileDir = (profile) => join(root, "gemma", profile)
    const originalContext = runtime.context
    // Fresh-created mapped profile: cancel still cleans it up.
    const freshFlow = await runtime.authorize("browser")
    const freshProfile = seen.profiles[0]
    await cancel(runtime, freshFlow)
    await expect(stat(profileDir(freshProfile))).rejects.toThrow()
    // A cookie paste whose discovery cannot finish preserves its
    // profile (the signed-in session) for the next Connect.
    const pasteFlow = await runtime.authorize("cookie-paste", "session=fixture-only")
    await expect(pasteFlow.callback()).rejects.toThrow(/cookies were applied/)
    const preservedProfile = seen.profiles[1]
    expect(preservedProfile).not.toBe(freshProfile)
    const sentinel = join(profileDir(preservedProfile), "signed-in-session.txt")
    await writeFile(sentinel, "preserved")
    // Launch failure must not delete the preserved profile.
    runtime.context = async () => { throw new Error("BROWSER_LAUNCH_FAILED") }
    await expect(runtime.authorize("browser")).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    expect(await readFile(sentinel, "utf8")).toBe("preserved")
    // Outer setup failure (helper tab cannot open) likewise.
    runtime.context = async (...args) => {
      const context = await originalContext(...args)
      context.newPage = async () => { throw new Error("no helper tab") }
      return context
    }
    await expect(runtime.authorize("browser")).rejects.toThrow("BROWSER_SIGN_IN_FAILED")
    expect(await readFile(sentinel, "utf8")).toBe("preserved")
    // Helper cancel likewise, and the next Connect reuses the
    // same preserved profile instead of minting a fresh one.
    runtime.context = originalContext
    const flow = await runtime.authorize("browser")
    expect(seen.profiles.at(-1)).toBe(preservedProfile)
    await cancel(runtime, flow)
    expect(await readFile(sentinel, "utf8")).toBe("preserved")
    const nextFlow = await runtime.authorize("browser")
    expect(seen.profiles.at(-1)).toBe(preservedProfile)
    await cancel(runtime, nextFlow)
    expect(await readFile(sentinel, "utf8")).toBe("preserved")
  }, "gemma")
})
