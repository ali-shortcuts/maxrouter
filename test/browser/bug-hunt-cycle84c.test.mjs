// Bug-hunt cycle 84 fixer lane C regressions (H83-9, H83-10):
// - H83-10: the selector alias gate missed bare-namespace
//   attribute spellings ([|aria-label="Send"], [|id="provider"],
//   [|id^="prov"]) and unquoted Playwright text phrases
//   (button:has-text(Send)), so a discovery trigger could alias
//   the Send button and a model picker could alias the provider
//   select. Namespace prefixes and unquoted/regex text phrases
//   are now judged by what they can match, exactly like the
//   plain spellings; distinct controls still pass.
// - H83-9: the extension manifest had no incognito key (Chrome's
//   spanning default) and tabs.create named no window, so with
//   an incognito window focused MaxRouter's site tab landed in
//   incognito: guest/foreign session, history evaporating with
//   the window. The manifest now declares incognito
//   "not_allowed", the worker creates its tab only in a regular
//   window (refusing proven-not-dispatched at
//   tab-incognito-window when none exists), never adopts,
//   watches, focuses or dispatches into an incognito tab, and
//   self-update refuses a release that widens incognito reach.
// Fixture evidence only; no live Chrome/Windows claim. Residual:
// a guest-profile window is indistinguishable from a regular
// window through the windows API, and which account a regular
// profile is signed into cannot be proven without widening
// permissions; both need live Chrome proof.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { selectorMap, siteById }
  from "../../src/browser/sites.mjs"
import { BUG_CAUSES, BUG_INNER_STAGES, BUG_NEXT_ACTIONS,
  sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { EXISTING_BROWSER_ERROR_STAGES }
  from "../../src/browser/existing-browser.mjs"

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8")

describe("H83-10 selector alias gate: namespace + unquoted text", () => {
  const rejected = (site, custom) => {
    const error = (() => {
      try { selectorMap(siteById(site), custom) } catch (e) { return e }
      return null
    })()
    expect(error, JSON.stringify(custom)).toBeInstanceOf(Error)
    expect(error.message).toContain("INVALID_SELECTORS")
    expect(error.innerStage).toBe("selector-map")
    expect(error.nextStep).toContain("reviewed")
  }
  test("bare/named namespace attribute spellings alias like plain", () => {
    rejected("duckai", { modelTrigger: '[|aria-label="Send"]' })
    rejected("duckai", { modelTrigger: '[foo|aria-label="Send"]' })
    rejected("duckai", { modelTrigger: '[|aria-label^="Se"]' })
    rejected("g4f", { modelSelect: '[|id="provider"]' })
    rejected("g4f", { modelSelect: '[|id^="prov"]' })
    rejected("g4f", { modelTrigger: '[|id="provider"]' })
  })
  test("unquoted and regex text phrases alias the Send button", () => {
    rejected("duckai", { modelTrigger: "button:has-text(Send)" })
    rejected("duckai", { modelTrigger: "button:text(Send)" })
    rejected("duckai", { modelTrigger: "button:text-is(Send)" })
    rejected("duckai", { modelTrigger: "button:has-text(/Send/)" })
    rejected("duckai", { modelTrigger: 'button:has-text("Send")' })
  })
  test("controls: distinct namespace/text selectors still pass", () => {
    expect(selectorMap(siteById("duckai"),
      { modelTrigger: "button:has-text(Models)" }).modelTrigger)
      .toBe("button:has-text(Models)")
    expect(selectorMap(siteById("duckai"),
      { modelTrigger: '[|aria-label="Models"]' }).modelTrigger)
      .toBe('[|aria-label="Models"]')
  })
})

describe("H83-9 incognito is never a MaxRouter surface", () => {
  test("manifest declares incognito not_allowed, permissions exact", async () => {
    const manifest = JSON.parse(
      await read("../../extension/manifest.json"))
    expect(manifest.incognito).toBe("not_allowed")
    expect(manifest.permissions).toEqual(["nativeMessaging", "tabs"])
    expect(manifest.host_permissions).toHaveLength(8)
  })

  test("stage/cause/next vocabularies carry the exact refusal", () => {
    expect(BUG_INNER_STAGES).toContain("tab-incognito-window")
    expect(EXISTING_BROWSER_ERROR_STAGES.has("tab-incognito-window"))
      .toBe(true)
    expect(BUG_CAUSES).toContain("incognito-window")
    expect(BUG_NEXT_ACTIONS).toContain("open-regular-browser-window")
    const event = sanitizeBugEvent({
      site: "arena", operation: "connect", stage: "tab-open",
      outcome: "failed",
      error: Object.assign(
        new Error("EXISTING_BROWSER_TAB_FAILED"),
        { code: "EXISTING_BROWSER_TAB_FAILED",
          innerStage: "tab-incognito-window", dispatched: false }),
      detail: { innerStage: "tab-incognito-window" },
      retry: { dispatched: false } })
    expect(event.detail.innerStage).toBe("tab-incognito-window")
    expect(event.detail.cause).toBe("incognito-window")
    expect(event.detail.nextAction).toBe("open-regular-browser-window")
  })

  // Minimal chrome mock (hunter proof shape): focused window and
  // window list are scenario-controlled; created tabs inherit the
  // target window's incognito flag like real Chrome.
  async function harness({ focused, windows, tabs = [] }) {
    const bg = await read("../../extension/background.js")
    let nativeHandler = null
    const replies = [], createdOpts = [], removed = [], focusedTabs = []
    const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
    let seq = 100
    const chrome = {
      runtime: {
        id: "extid",
        getManifest: () => ({ version: "0.8" }),
        getURL: (path) => `chrome-extension://extid/${path}`,
        connectNative: () => ({
          onMessage: { addListener: (fn) => { nativeHandler = fn } },
          onDisconnect: { addListener: () => {} },
          postMessage: (message) => {
            if (message.requestId
              && !String(message.type).startsWith("self-update"))
              replies.push(message)
          }
        }),
        onMessage: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        reload: () => {}
      },
      action: { setBadgeText: async () => {},
        setTitle: async () => {},
        setBadgeBackgroundColor: async () => {} },
      windows: {
        getLastFocused: async () => focused,
        getAll: async () => windows,
        update: async () => {}
      },
      tabs: {
        get: async (id) => {
          const tab = tabsById.get(id)
          if (!tab) throw new Error("no tab")
          return tab
        },
        query: async () => [...tabsById.values()],
        create: async (opts) => {
          createdOpts.push(opts)
          const win = windows.find((w) => w.id === opts.windowId)
            || focused
          const tab = { id: ++seq, windowId: win.id, url: opts.url,
            title: "Arena", status: "complete", active: true,
            incognito: win.incognito === true }
          tabsById.set(tab.id, tab)
          return tab
        },
        remove: async (id) => { removed.push(id); tabsById.delete(id) },
        update: async (id) => { focusedTabs.push(id) },
        sendMessage: async () => ({ state: "ready",
          extensionVersion: "0.8" })
      }
    }
    const context = vm.createContext({ chrome, console,
      setTimeout, clearTimeout, Promise, Date, Math, JSON,
      Object, Array, Map, Set, String, Number, RegExp, Error })
    vm.runInContext(bg, context)
    const tick = async () => {
      for (let i = 0; i < 30; i++)
        await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return { replies, createdOpts, removed, focusedTabs, tabsById,
      send: async (message) => { nativeHandler(message); await tick() } }
  }

  test("only incognito window: open-site refuses, creates nothing", async () => {
    const incognito = { id: 7, incognito: true, type: "normal" }
    const h = await harness({ focused: incognito, windows: [incognito] })
    await h.send({ type: "open-site", requestId: "r1", siteId: "arena" })
    expect(h.createdOpts).toEqual([])
    const reply = h.replies.at(-1)
    expect(reply.ok).toBe(false)
    expect(reply.error).toBe("EXISTING_BROWSER_TAB_FAILED")
    expect(reply.errorStage).toBe("tab-incognito-window")
  })

  test("incognito focused, regular exists: tab lands in regular window", async () => {
    const incognito = { id: 7, incognito: true, type: "normal" }
    const regular = { id: 8, incognito: false, type: "normal" }
    const h = await harness({ focused: incognito,
      windows: [incognito, regular] })
    await h.send({ type: "open-site", requestId: "r2", siteId: "arena" })
    expect(h.createdOpts).toHaveLength(1)
    expect(h.createdOpts[0].windowId).toBe(8)
    expect([...h.tabsById.values()].at(-1).incognito).toBe(false)
    expect(h.replies.at(-1).ok).toBe(true)
  })

  test("existing incognito site tab is never focused or adopted", async () => {
    const incognito = { id: 7, incognito: true, type: "normal" }
    const regular = { id: 8, incognito: false, type: "normal" }
    const guestTab = { id: 50, windowId: 7, url: "https://arena.ai/",
      title: "Arena", status: "complete", active: true,
      incognito: true, lastAccessed: 99 }
    const h = await harness({ focused: incognito,
      windows: [incognito, regular], tabs: [guestTab] })
    await h.send({ type: "open-site", requestId: "r3", siteId: "arena" })
    expect(h.focusedTabs).not.toContain(50)
    expect(h.createdOpts).toHaveLength(1)
    expect(h.createdOpts[0].windowId).toBe(8)
    expect(h.replies.at(-1).ok).toBe(true)
  })

  test("control: regular focused window flow unchanged", async () => {
    const regular = { id: 8, incognito: false, type: "normal" }
    const h = await harness({ focused: regular, windows: [regular] })
    await h.send({ type: "open-site", requestId: "r4", siteId: "arena" })
    expect(h.createdOpts).toEqual([
      { url: "https://arena.ai/", active: true, windowId: 8 }])
    expect(h.replies.at(-1).ok).toBe(true)
  })
})
