import { describe, test, expect } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { mkdtemp, rm, stat, symlink, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SITES, siteById, isSitePage, selectorMap, requireChatMapping, siteChatMapped } from "../../src/browser/sites.mjs"
import { validateOptions, profileOf, BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId, profilePath } from "../../src/browser/profiles.mjs"
import { transcriptOf, hasActiveGeneration, discoverUIModels } from "../../src/browser/ui.mjs"
import { safeFailure, responseFor, defineBrowserProvider } from "../../src/browser/provider.mjs"

const uuid = newProfileId()
describe("closed browser-only policy", () => {
  test("exactly the requested sites; deeply immutable", () => {
    expect(SITES.map((site) => site.id)).toEqual(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"])
    expect(SITES.every((site) => Object.isFrozen(site) && Object.isFrozen(site.selectors))).toBe(true)
    expect(siteById("gemma").url).toBe("https://gemmaai.online/chat")
    expect(() => siteById("openrouter")).toThrow("UNKNOWN_SITE")
    expect(SITES.every((site) => !/chatID=|#[a-f0-9-]{36}|\/chat\/[a-f0-9-]{36}/.test(site.url))).toBe(true)
  })
  test("strict origin matching, not suffix or prefix matching", () => {
    const site = siteById("duckai")
    expect(isSitePage(site, "https://duck.ai/?chatID=local")).toBe(true)
    for (const url of ["https://duck.ai.evil.test/", "https://evil.test/duck.ai", "http://duck.ai/", "https://accounts.google.com/", "invalid"]) expect(isSitePage(site, url)).toBe(false)
  })
  for (const key of ["apiBase", "apiKey", "baseURL", "url", "headers", "fetch", "solver", "oauthTokenPath", "recaptchaToken", "providerId", "args", "headless"]) {
    test(`rejects transport escape hatch ${key}`, () => {
      expect(() => validateOptions({ [key]: "forbidden" })).toThrow("BROWSER_ONLY_POLICY")
    })
  }
  test("valid options cannot change origin", () => {
    expect(() => validateOptions({ channel: "chrome", timeoutMs: 1000, selectors: {} })).not.toThrow()
    expect(() => validateOptions({ channel: "arbitrary" })).toThrow()
    expect(() => validateOptions({ timeoutMs: Infinity })).toThrow()
    expect(() => selectorMap(siteById("duckai"), { url: "https://evil.test/" })).toThrow()
    expect(() => selectorMap(siteById("duckai"), { modelIdAttribute: "onclick" })).toThrow()
    expect(() => requireChatMapping({ composer: "textarea" })).toThrow("BROWSER_MAPPING_REQUIRED")
  })
  for (const site of SITES.filter((site) => site.id !== "arena" && !siteChatMapped(site, site.selectors))) {
    test(`${site.id} browser: opens setup without falsely connecting an unmapped site`, async () => {
      const runtime = new BrowserRuntime(site.id)
      // Catalogues are shared per site across runtime instances in one
      // process, so an absolute size is order-dependent: assert this
      // authorize adds/removes none, whatever a prior instance cached.
      const catalogueKeysBefore = [...runtime.catalogues.keys()]
      const navigations = []
      let opened = 0, closed = 0
      const page = { goto: async (url) => { navigations.push(url); return { status: () => 200 } } }
      runtime.context = async () => {
        opened++
        return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), close: async () => { closed++ } }
      }
      try {
        const flow = await runtime.authorize("browser")
        expect(opened).toBe(1)
        expect(navigations).toEqual([site.url])
        expect(flow.instructions).toContain("not configured")
        const html = await (await fetch([...runtime.helpers][0].url)).text()
        expect(html).toContain("BROWSER_MAPPING_REQUIRED")
        expect(html).toContain("not a successful plugin connection")
        const response = await fetch([...runtime.helpers][0].url, { method: "POST", headers: { origin: new URL([...runtime.helpers][0].url).origin } })
        expect(response.status).toBe(409)
        expect(await response.text()).toContain("BROWSER_MAPPING_REQUIRED")
        expect([...runtime.catalogues.keys()]).toEqual(catalogueKeysBefore)
        await runtime.dispose()
        await expect(flow.callback()).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
        expect(closed).toBe(1)
      } finally { await runtime.dispose() }
    })
    test(`${site.id} cookies: fails fast with BROWSER_MAPPING_REQUIRED before any launch`, async () => {
      // Two-path gap G2/G4: a cookie-file path must never create a profile
      // and launch a browser for a connection that cannot confirm. The
      // browser path keeps its setup-only launch for inspection; the
      // cookies path refuses in authorize() itself, with no helper page.
      const runtime = new BrowserRuntime(site.id)
      const catalogueKeysBefore = [...runtime.catalogues.keys()]
      const navigations = []
      let opened = 0
      const page = { goto: async (url) => { navigations.push(url); return { status: () => 200 } } }
      runtime.context = async () => {
        opened++
        return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), close: async () => {} }
      }
      try {
        await expect(runtime.authorize("cookies")).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
        await expect(runtime.authorize("cookies")).rejects.toThrow("no browser was opened and no profile was created")
        expect(opened).toBe(0)
        expect(navigations).toEqual([])
        expect(runtime.helpers.size).toBe(0)
        expect(runtime.authorization).toBeUndefined()
        expect([...runtime.catalogues.keys()]).toEqual(catalogueKeysBefore)
      } finally { await runtime.dispose() }
    })
  }
  test("arena candidate: browser/cookies setup is labelled candidate, confirm fails closed without validated locators", async () => {
    const runtime = new BrowserRuntime("arena")
    expect(runtime.arenaCandidate).toBe(true)
    expect(runtime.arenaCandidateStatus.liveChatVerified).toBe(false)
    const catalogueKeysBefore = [...runtime.catalogues.keys()]
    const navigations = []
    let opened = 0, closed = 0
    const page = { url: () => "https://arena.ai/",
      goto: async (url) => { navigations.push(url); return { status: () => 200 } },
      locator: () => { throw new Error("unobservable") }, isClosed: () => false }
    runtime.context = async () => {
      opened++
      return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), close: async () => { closed++ }, clearCookies: async () => {}, addCookies: async () => {} }
    }
    try {
      const flow = await runtime.authorize("browser")
      expect(opened).toBe(1)
      expect(navigations).toEqual([siteById("arena").url])
      expect(flow.instructions).toContain("Candidate driver")
      expect(flow.instructions).toContain("liveChatVerified is false")
      const html = await (await fetch([...runtime.helpers][0].url)).text()
      expect(html).toContain("Candidate driver")
      expect(html).toContain("liveChatVerified is false")
      const response = await fetch([...runtime.helpers][0].url, { method: "POST", headers: { origin: new URL([...runtime.helpers][0].url).origin } })
      expect(response.status).toBe(409)
      expect([...runtime.catalogues.keys()]).toEqual(catalogueKeysBefore)
      await runtime.dispose()
      await expect(flow.callback()).rejects.toThrow()
      expect(closed).toBe(1)
    } finally { await runtime.dispose() }
    // Cookie-file path for the candidate opens the helper without
    // launching a browser before a valid import.
    const cookiesRuntime = new BrowserRuntime("arena")
    let cookieOpened = 0
    cookiesRuntime.context = async () => { cookieOpened++; return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), close: async () => {} } }
    try {
      const flow = await cookiesRuntime.authorize("cookies")
      expect(flow.instructions).toContain("Candidate driver")
      expect(cookieOpened).toBe(1) // fresh isolated window, blank until import
      const html = await (await fetch([...cookiesRuntime.helpers][0].url)).text()
      expect(html).toContain("Candidate driver")
    } finally { await cookiesRuntime.dispose() }
  })
  test("credentials are local profile references, bound to a site", () => {
    const auth = { type: "oauth", access: uuid, refresh: "browser:duckai" }
    expect(profileOf(auth, "duckai")).toBe(uuid)
    expect(profileOf(auth, "arena")).toBeNull()
    for (const value of [null, { type: "api", key: uuid }, { ...auth, access: "../escape" }, { ...auth, access: "token" }]) expect(profileOf(value, "duckai")).toBeNull()
  })
})
describe("browser profile hygiene", () => {
  test("permissions and site/account isolation", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "browser-profiles-")))
    try {
      const a = await profilePath("duckai", uuid, { root })
      const b = await profilePath("arena", uuid, { root })
      const c = await profilePath("duckai", newProfileId(), { root })
      expect(new Set([a, b, c]).size).toBe(3)
      if (process.platform !== "win32") expect((await stat(a)).mode & 0o777).toBe(0o700)
      for (const id of ["../escape", "", "00000000-0000-0000-0000-000000000000"]) await expect(profilePath("duckai", id, { root })).rejects.toThrow("INVALID_BROWSER_PROFILE")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test.skipIf(!canCreateSymlink)("rejects symlink profile directories", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "browser-symlink-")))
    const outside = await realpath(await mkdtemp(join(tmpdir(), "browser-outside-")))
    try {
      await symlink(outside, join(root, "duckai"), "junction")
      await expect(profilePath("duckai", uuid, { root })).rejects.toThrow("UNSAFE_BROWSER_PROFILE")
    } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) }
  })
})
describe("honest text-only compatibility", () => {
  test("all transcript turns are forwarded, roles are explicitly text", () => {
    const text = transcriptOf([{ role: "system", content: "be concise" }, { role: "user", content: [{ type: "text", text: "hello" }] }])
    expect(text).toContain("SYSTEM:\nbe concise")
    expect(text).toContain("USER:\nhello")
    expect(text).toContain("plain text")
  })
  for (const messages of [[], [{ role: "tool", content: "secret" }], [{ role: "user", content: [{ type: "image_url", image_url: "x" }] }], [{ role: "assistant", content: "done" }], [{ role: "user", content: "a".repeat(256001) }], [{ role: "user", content: "   " }], [{ role: "user", content: "" }]]) {
    test("refuses unsupported or oversized transcript", () => { expect(() => transcriptOf(messages)).toThrow() })
  }
  test("never emits raw browser exception messages or invents usage", async () => {
    expect(safeFailure(new Error("https://site.test/?token=secret"))).toBe("BROWSER_OPERATION_FAILED")
    expect(safeFailure(new Error("BROWSER_SITE_ERROR: secret"))).toBe("BROWSER_SITE_ERROR")
    const json = await responseFor("hello", "current", false).json()
    expect(json.choices[0].message.content).toBe("hello")
    expect(json.usage).toBeUndefined()
    const sse = await responseFor("hello", "current", true).text()
    expect(sse).toContain('"finish_reason":"stop"')
    expect(sse).toEndWith("data: [DONE]\n\n")
  })
})

test("disabled Stop controls are not active generation evidence", async () => {
  let enabled = []
  const page = { locator: () => ({ filter: () => ({ evaluateAll: async (read) => read(enabled.map((value) => ({ matches: () => !value, getAttribute: () => null, getRootNode: () => ({}) }))) }) }) }
  expect(await hasActiveGeneration(page)).toBe(false)
  enabled = [false, false]
  expect(await hasActiveGeneration(page, ".stop")).toBe(false)
  enabled = [false, true]
  expect(await hasActiveGeneration(page, ".stop")).toBe(true)
})

test("every website exposes exactly two browser methods without promising unavailable Google login", async () => {
  // Default (owner rule 2026-12-22): existing-browser tab, no cookie
  // paste, no prompts; unwired sites are labelled chat-map-missing
  // and fail closed. Wired: duckai/gemma/arena/deepseek.
  for (const site of SITES) {
    const plugin = await defineBrowserProvider(site.id)({})
    try {
      expect(plugin.auth.methods).toHaveLength(2)
      expect(plugin.auth.methods.every((method) => method.type === "oauth")).toBe(true)
      expect(plugin.auth.methods.every((method) => method.prompts === undefined)).toBe(true)
      expect(plugin.auth.methods.every((method) => method.label.includes("existing browser"))).toBe(true)
      expect(plugin.auth.methods[1].label).toContain("no cookie paste")
      expect(plugin.auth.methods.every((method) => !method.label.includes("Paste own site cookies"))).toBe(true)
      expect(plugin.auth.methods.every((method) => !method.label.includes("isolated browser"))).toBe(true)
      expect(plugin.auth.methods.every((method) => !method.label.includes("Google"))).toBe(true)
      const wired = ["duckai", "gemma", "arena", "deepseek"].includes(site.id)
      expect(plugin.auth.methods[0].label.includes("chat map missing")).toBe(!wired)
      if (wired) expect(plugin.auth.methods[0].label).toBe("Connect website · existing browser tab")
    } finally { await plugin.dispose() }
  }
  // Explicit existingBrowser: false keeps the isolated profile with
  // its two entries: browser/guest and own-site cookie paste.
  for (const site of SITES) {
    const plugin = await defineBrowserProvider(site.id)({}, { existingBrowser: false })
    try {
      expect(plugin.auth.methods).toHaveLength(2)
      expect(plugin.auth.methods.every((method) => method.type === "oauth")).toBe(true)
      expect(plugin.auth.methods[1].label).toContain("Paste own site cookies")
      expect(plugin.auth.methods[1].label).not.toContain("Google")
      if (site.id === "duckai" || site.id === "gemma") expect(plugin.auth.methods[0].label).toContain("Guest (no registration)")
      else expect(plugin.auth.methods[0].label).toContain("isolated browser")
      expect(plugin.auth.methods[0].label).not.toContain("Google")
      const missing = !siteChatMapped(site, site.selectors)
      if (site.id === "arena") {
        // Candidate structural driver: labelled candidate with live
        // proof pending, never plain "Connect" and never Google.
        expect(plugin.auth.methods[0].label).toContain("candidate driver, live proof pending")
        expect(plugin.auth.methods[0].label).not.toContain("chat map missing")
        expect(plugin.auth.methods[1].label).toContain("candidate driver, live proof pending")
      } else expect(plugin.auth.methods[0].label.includes("chat map missing")).toBe(missing)
      expect(plugin.auth.methods[0].label).not.toContain("Continue with Google")
    } finally { await plugin.dispose() }
  }
})

test("browser action timeouts expose a bounded actionable code, never raw URLs or selector text", () => {
  const error = new Error("locator.click: Timeout on https://site.test/private?token=secret")
  error.name = "TimeoutError"
  expect(safeFailure(error)).toBe("BROWSER_UI_TIMEOUT")
  expect(safeFailure(new Error("BROWSER_UI_TIMEOUT: private diagnostic"))).toBe("BROWSER_UI_TIMEOUT")
  const hostTimeout = new Error("The operation was aborted due to timeout")
  hostTimeout.name = "TimeoutError"
  Object.defineProperties(hostTimeout, { hostAborted: { value: true } })
  expect(safeFailure(hostTimeout)).toBe("BROWSER_CANCELLED")
  // A challenge waiting for the human stays precise even when the
  // host timed out during the pause.
  const captcha = new Error("BROWSER_CAPTCHA_REQUIRED: solve it in the browser window")
  Object.defineProperties(captcha, { hostAborted: { value: true }, challengeWaiting: { value: true } })
  expect(safeFailure(captcha)).toBe("BROWSER_CAPTCHA_REQUIRED")
  // Host timeout while queued behind a waiting challenge (no captcha
  // code on the abort itself) still names the challenge, never a
  // bare cancellation (owner v0.1.11 rounds 4-5).
  const queued = new Error("The operation was aborted due to timeout")
  queued.name = "TimeoutError"
  Object.defineProperties(queued, { hostAborted: { value: true }, challengeWaiting: { value: true } })
  expect(safeFailure(queued)).toBe("BROWSER_CAPTCHA_REQUIRED")
})

test("overlay diagnostics are classified without exporting the browser call log", () => {
  expect(safeFailure(new Error("BROWSER_CONTROL_OBSTRUCTED: private selector details"))).toBe("BROWSER_CONTROL_OBSTRUCTED")
})

test("blocked model-picker opening never sends Escape to an unrelated website gate", async () => {
  const keys = []
  const blocked = new Error("A website dialog intercepts pointer events")
  blocked.name = "TimeoutError"
  const control = (values) => { const locator = { filter: () => locator, ...values }; return locator }
  // Persistent composer element so the identity stamp (H61-6)
  // proves before the picker opening is judged obstructed.
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const input = control({ count: async () => 1, isEditable: async () => true,
    evaluate: async (fn, arg) => fn(composerNode, arg) })
  const trigger = control({ count: async () => 1, getAttribute: async () => "false", click: async () => { throw blocked } })
  const options = control({ count: async () => 0 })
  const page = { url: () => "https://duck.ai/", locator: (selector) => ({ "#input": input, "#trigger": trigger, "#options": options })[selector], keyboard: { press: async (key) => keys.push(key) } }
  await expect(discoverUIModels(page, siteById("duckai"), { composer: "#input", modelTrigger: "#trigger", modelOptions: "#options", modelIdAttribute: "data-testid" })).rejects.toThrow("BROWSER_CONTROL_OBSTRUCTED")
  expect(keys).toEqual([])
})

test("reviewed local mappings can replace the default model-picker mechanism without combining mechanisms", () => {
  const gemma = siteById("gemma"), g4f = siteById("g4f")
  const native = selectorMap(gemma, { modelSelect: "#reviewed-models" })
  expect(native.modelSelect).toBe("#reviewed-models")
  for (const key of ["modelTrigger", "modelOptions", "modelIdAttribute"]) expect(native[key]).toBeUndefined()
  expect(native.assistant).toBe(gemma.selectors.assistant)
  const picker = { modelTrigger: "#reviewed-picker", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-model" }
  const custom = selectorMap(g4f, picker)
  expect(custom.modelSelect).toBeUndefined()
  expect(custom.modelOptions).toBe(picker.modelOptions)
  expect(custom.composer).toBe(g4f.selectors.composer)
  expect(Object.isFrozen(custom)).toBe(true)
  expect(() => selectorMap(g4f, { modelTrigger: "#incomplete" })).toThrow("INVALID_MODEL_PICKER")
  expect(() => selectorMap(gemma, { modelSelect: "#models", ...picker })).toThrow("INVALID_MODEL_PICKER")
  expect(g4f.selectors.modelSelect).toBe("#model")
  expect(gemma.selectors.modelTrigger).toBeDefined()
})

test("failed fresh browser authorization removes its new profile but does not remove an existing profile", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "multiverse-launch-cleanup-")))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  const runtime = new BrowserRuntime("duckai")
  const existing = newProfileId()
  let failedPath
  try {
    const existingPath = await profilePath("duckai", existing)
    runtime.context = async (profile) => {
      failedPath = await profilePath("duckai", profile)
      throw new Error("BROWSER_LAUNCH_FAILED")
    }
    await expect(runtime.authorize()).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    await expect(stat(failedPath)).rejects.toThrow()
    expect((await stat(existingPath)).isDirectory()).toBe(true)
  } finally {
    await runtime.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})


test("host option two invokes cookie entry, never Google", async () => {
  const original = BrowserRuntime.prototype.authorize
  const modes = []
  BrowserRuntime.prototype.authorize = async function (mode) { modes.push([this.site.id, mode]); return { method: "auto", instructions: "fixture" } }
  try {
    for (const id of ["arena", "gemma", "askai", "g4f", "t3-chat"]) {
      const plugin = await defineBrowserProvider(id)({}, { existingBrowser: false })
      try { await plugin.auth.methods[1].authorize() }
      finally { await plugin.dispose() }
    }
    expect(modes).toEqual(["arena", "gemma", "askai", "g4f", "t3-chat"].map((id) => [id, "cookie-paste"]))
  } finally { BrowserRuntime.prototype.authorize = original }
})

test("cookie-paste method declares one password prompt for the inline paste", async () => {
  for (const site of SITES) {
    const plugin = await defineBrowserProvider(site.id)({}, { existingBrowser: false })
    try {
      const method = plugin.auth.methods[1]
      expect(method.prompts).toHaveLength(1)
      const prompt = method.prompts[0]
      expect(prompt.key).toBe("cookies")
      expect(prompt.type).toBe("password")
      expect(prompt.message).toContain(site.id === "infinall" ? "refresh_token" : "export ALL cookies for that domain")
      expect(prompt.message).toContain("name=value")
      expect(prompt.message).not.toContain("Google")
      expect(prompt.placeholder).toContain(site.id === "infinall" ? "refresh_token=..." : "session=...")
      expect(typeof prompt.placeholder).toBe("string")
      expect(prompt.placeholder.length).toBeGreaterThan(0)
      expect(typeof prompt.validate).toBe("function")
      if (site.id === "infinall") {
        // Infinall's exact primary name (refresh_token) is reviewed,
        // so a bare value maps to it; no other site guesses a name.
        expect(prompt.validate("invalid-json")).toBeNull()
        expect(prompt.validate("fixture-only")).toBeNull()
      } else {
        expect(prompt.validate("invalid-json")).toContain("has no cookie name")
        expect(prompt.validate("invalid-json")).toContain("name=value")
        expect(prompt.validate("invalid-json")).not.toContain("invalid-json")
        // A bare value is refused with guidance instead of being
        // guessed at.
        expect(prompt.validate("fixture-only")).toContain("name=value")
      }
      // A plain name=value paste is accepted.
      expect(prompt.validate("session=fixture-only")).toBeNull()
      const domain = new URL(site.url).hostname
      expect(prompt.validate(JSON.stringify([{ name: "session", value: "fixture-only", domain }]))).toBeNull()
      expect(prompt.validate(JSON.stringify([{ name: "session", value: "fixture-only", domain, expires: 1 }]))).toContain("A cookie has expired")
      const google = prompt.validate(JSON.stringify([{ name: "session", value: "fixture-only", domain: "accounts.google.com" }]))
      expect(google).toContain("Google cookies are never accepted")
      expect(google).not.toContain("fixture-only")
      // The browser/guest method asks nothing: guest entry is unchanged.
      expect(plugin.auth.methods[0].prompts).toBeUndefined()
    } finally { await plugin.dispose() }
  }
})

test("cookie-paste authorize passes the host's inputs through to the runtime", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "multiverse-inline-paste-")))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  const plugin = await defineBrowserProvider("gemma")({}, { existingBrowser: false, executablePath: "/nonexistent" })
  try {
    const value = JSON.stringify([{ name: "session", value: "fixture-only", domain: "gemmaai.online", path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
    // The inputs object is unwrapped: a broken pass-through would fail
    // validation before launch, but a valid paste reaches the launch.
    const flow = await plugin.auth.methods[1].authorize({ cookies: value })
    expect(flow.url).toBe("")
    await expect(flow.callback()).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    // A raw string is accepted the same way.
    const raw = await plugin.auth.methods[1].authorize(value)
    expect(raw.url).toBe("")
    await expect(raw.callback()).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    // A plain name=value paste reaches the launch the same way.
    const plainFlow = await plugin.auth.methods[1].authorize("session=fixture-only")
    expect(plainFlow.url).toBe("")
    await expect(plainFlow.callback()).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    // An invalid paste is refused before launch either way.
    await expect(plugin.auth.methods[1].authorize({ cookies: "invalid-json" })).rejects.toThrow("COOKIE_IMPORT_NAME_REQUIRED")
    await expect(plugin.auth.methods[1].authorize("invalid-json")).rejects.toThrow("COOKIE_IMPORT_NAME_REQUIRED")
    // No argument keeps the helper-page fallback.
    const helper = await plugin.auth.methods[1].authorize()
    expect(helper.url).toContain("http://127.0.0.1:")
    await expect(plugin.auth.methods[1].authorize()).resolves.toBe(helper)
  } finally {
    await plugin.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("Infinall prompt accepts the copied refresh_token value and explains the site-only binding", async () => {
  const plugin = await defineBrowserProvider("infinall")({}, { existingBrowser: false })
  try {
    const prompt = plugin.auth.methods[1].prompts[0]
    expect(prompt.validate("fixtureHeader.fixturePayload.fixtureSignature")).toBeNull()
    expect(prompt.message).toContain("refresh_token")
    expect(plugin.auth.methods[0].prompts).toBeUndefined()
  } finally { await plugin.dispose() }
})
test("other sites explain a missing cookie name without exposing pasted token contents", async () => {
  for (const id of ["arena", "askai", "t3-chat"]) {
    const plugin = await defineBrowserProvider(id)({}, { existingBrowser: false })
    try {
      const message = plugin.auth.methods[1].prompts[0].validate("fixtureHeader.fixturePayload.fixtureSignature")
      expect(message).toContain("cookie name")
      expect(message).toContain("name=value")
      expect(message).not.toContain("fixtureHeader")
    } finally { await plugin.dispose() }
  }
})

test("safeFailure preserves bounded operational codes instead of collapsing them", () => {
  for (const code of ["BROWSER_NOT_READY", "COOKIE_IMPORT_INVALID", "COOKIE_IMPORT_WRONG_SITE", "COOKIE_IMPORT_EXPIRED", "COOKIE_IMPORT_RESTART_REQUIRED", "BROWSER_CONFIG_INVALID_JSON", "BROWSER_CONNECTIONS_UNAVAILABLE", "BROWSER_RESPONSE_TOO_LARGE", "INVALID_BROWSER_PROFILE", "UNSAFE_BROWSER_PROFILE_DIRECTORY"]) {
    expect(safeFailure(new Error(`${code}: private detail`))).toBe(code)
  }
  expect(safeFailure(new Error("SOMETHING_ELSE: private detail"))).toBe("BROWSER_OPERATION_FAILED")
})
