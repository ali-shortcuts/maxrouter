// Lows sweep group 3 (extension/misc) verification regressions:
// residual gaps found while verifying each hunter low against the
// current tree. Fixture evidence only: no real browser profile,
// site, sign-in, network or Windows host is exercised.
import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import vm from "node:vm"
import {
  normalizeWindowAccount, safeAccountLabel
} from "../../src/browser/one-browser.mjs"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")

// Minimal background-worker harness: two existing Duck.ai tabs, a
// native port that records everything the worker sends.
function loadBackground({ withGetUrl = true } = {}) {
  const tabs = [
    { id: 1, windowId: 1, url: "https://duck.ai/", status: "complete",
      active: true, lastAccessed: 200 },
    { id: 2, windowId: 1, url: "https://duck.ai/", status: "complete",
      active: false, lastAccessed: 100 }
  ]
  const nativeSent = []
  const opTabIds = []
  const runtimeHandlers = []
  let nativeHandler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) { nativeSent.push(value) }
  }
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
      getManifest: () => ({ version: "0.8" }),
      ...(withGetUrl
        ? { getURL: (path) =>
            `chrome-extension://${"a".repeat(32)}/${path}` }
        : {}),
      reload() {}
    },
    action: {
      setBadgeText: async () => {},
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    },
    tabs: {
      query: async () => [...tabs],
      create: async ({ url }) => {
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true, lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (tabId, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.8" }
        opTabIds.push(tabId)
        return { ok: true, text: "OK", dispatched: true }
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  return {
    tabs, nativeSent, opTabIds,
    hostSend(message) { nativeHandler(message) },
    runtimeSend(message, sender) {
      for (const handler of runtimeHandlers)
        handler(message, sender, () => {})
    },
    async waitReply(requestId) {
      const deadline = Date.now() + 8000
      for (;;) {
        const reply = nativeSent.find(
          (entry) => entry.requestId === requestId)
        if (reply) return reply
        if (Date.now() >= deadline)
          throw new Error(`no reply for ${requestId}`)
        await sleep(10)
      }
    }
  }
}

describe("lows-ext: update/popup sender check fails closed", () => {
  test("no getURL: undefined sender.url never passes as popup", async () => {
    const bg = loadBackground({ withGetUrl: false })
    // Same extension id, no URL: previously sender.url (undefined)
    // compared equal to getURL?.() (undefined) and passed.
    bg.runtimeSend({ type: "maxrouter-update-apply" },
      { id: "a".repeat(32), url: undefined })
    bg.runtimeSend({ type: "maxrouter-popup-status" },
      { id: "a".repeat(32), url: undefined })
    await sleep(50)
    expect(bg.nativeSent.filter((sent) =>
      sent.type === "self-update-apply"
      || sent.type === "popup-status")).toHaveLength(0)
  })
  test("popup sender still passes with getURL present", async () => {
    const bg = loadBackground()
    bg.runtimeSend({ type: "maxrouter-update-check" },
      { id: "a".repeat(32),
        url: `chrome-extension://${"a".repeat(32)}/popup.html` })
    await sleep(50)
    expect(bg.nativeSent.filter(
      (sent) => sent.type === "self-update-check")).toHaveLength(1)
  })
})

describe("lows-ext: site-state poll never pins the user's tab", () => {
  test("poll adopts no identity; later op uses managed tab", async () => {
    const bg = loadBackground()
    bg.hostSend({ type: "site-state", requestId: "req-poll-1",
      siteId: "duckai" })
    const poll = await bg.waitReply("req-poll-1")
    expect(poll.ok).toBe(true)
    expect(poll.tabId).toBe(1)
    // User moves to their other Duck.ai tab. The read-only poll
    // pinned no identity, and managed-tab ownership (audit-ext)
    // means the chat never dispatches into either unmanaged user
    // tab: it opens/uses its own managed tab (id 3 here).
    bg.tabs[0].active = false
    bg.tabs[1].active = true
    bg.hostSend({ type: "chat-turn", requestId: "req-chat-1",
      siteId: "duckai", model: { label: "M", value: "m" },
      prompt: "hello", timeoutMs: 10000 })
    const chat = await bg.waitReply("req-chat-1")
    expect(chat.ok).toBe(true)
    expect(bg.opTabIds).toEqual([3])
  })
})

describe("lows-ext: popup labels are prototype-safe", () => {
  test("constructor/__proto__ site never renders as a label", async () => {
    const popupJs = await readFile(
      new URL("../../extension/popup.js", import.meta.url), "utf8")
    const sandbox = { console }
    vm.runInNewContext(popupJs, sandbox)
    const popup = sandbox.MaxRouterPopup
    for (const site of ["constructor", "__proto__", "toString"]) {
      const text = popup.lastErrorText({
        errorCode: "BROWSER_UI_TIMEOUT", site,
        stage: "bridge-chat-turn", dispatched: false })
      expect(text).toContain("BROWSER_UI_TIMEOUT")
      expect(text).not.toContain("site:")
      expect(text).not.toContain("function")
      expect(text).not.toContain("[object")
    }
    // A real site still names itself exactly.
    expect(popup.lastErrorText({
      errorCode: "BROWSER_UI_TIMEOUT", site: "duckai",
      dispatched: false })).toContain("site: Duck.ai")
  })
})

describe("lows-ext: one-browser label format controls refused", () => {
  test("bidi/zero-width/format variants fall back, never echo", () => {
    for (const ch of ["\u061c", "\u200b", "\u200c", "\u200d",
      "\u2060", "\ufeff", "\u00ad", "\u202e", "\u2066", "\u200e"])
      expect(safeAccountLabel(`Work${ch}evil`, 3)).toBe("Account 3")
    expect(safeAccountLabel("Work account", 3)).toBe("Work account")
    const account = normalizeWindowAccount({
      site: "duckai", accountId: "a1", slot: 1, label: "Work",
      siteLabel: "Duck\u200bai" })
    expect(account.siteLabel).toBe("duckai")
  })
})

describe("lows-ext: self-update required files cover host imports", () => {
  const packageFiles = (omit = null) => {
    const files = {
      "package/package.json": JSON.stringify(
        { name: "maxrouter", version: "0.8.0" }),
      "package/extension/manifest.json": JSON.stringify({
        manifest_version: 3, version: "0.8",
        key: EXISTING_BROWSER_EXTENSION_KEY }),
      "package/extension/background.js": "// background\n",
      "package/extension/content.js": "// content\n",
      "package/extension/popup.html": "<!-- popup -->\n",
      "package/extension/popup.js": "// popup\n",
      "package/extension/update.js": "// update\n",
      "package/extension/update.css": "/* update */\n",
      "package/bin/maxrouter-native-host.mjs": "// host\n",
      "package/bin/maxrouter.mjs": "// cli\n",
      "package/bin/maxrouter-mcp.mjs": "// mcp\n",
      "package/src/browser/self-update.mjs": "// self-update\n",
      "package/src/browser/existing-browser.mjs": "// bridge\n",
      "package/src/browser/extension-popup.mjs": "// popup-host\n",
      "package/src/browser/profiles.mjs": "// profiles\n",
      "package/src/browser/bug-monitor.mjs": "// monitor\n"
    }
    if (omit) delete files[omit]
    return Object.entries(files).map(([path, body]) =>
      ({ path, data: Buffer.from(body) }))
  }
  test("tarball missing a host-imported module refuses pre-write",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maxrouter-lows-ext-"))
      try {
        for (const omit of [
          "package/src/browser/self-update.mjs",
          "package/src/browser/existing-browser.mjs",
          "package/src/browser/extension-popup.mjs",
          "package/src/browser/profiles.mjs",
          "package/src/browser/bug-monitor.mjs"
        ]) {
          await expect(applyExtractedUpdate({
            installRoot: join(root, "install"),
            stateDir: join(root, "state"),
            files: packageFiles(omit),
            fromVersion: "0.7", toVersion: "0.8"
          })).rejects.toThrow("SELF_UPDATE_PACKAGE_INVALID")
        }
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("lows-ext: setup-windows robustness", () => {
  test("partial deps, npm absence, explorer/clipboard/registry degrade",
    async () => {
      const ps1 = await readFile(new URL(
        "../../scripts/setup-windows.ps1", import.meta.url), "utf8")
      // Node version gate and lowercase browser selection.
      expect(ps1).toContain("$NodeMajor -lt 20")
      expect(ps1).toContain("ToLowerInvariant()")
      // Partial node_modules: both dependency package.json files
      // must exist, not just one dependency folder.
      expect(ps1).toContain(
        "node_modules\\playwright-core\\package.json")
      expect(ps1).toContain(
        "node_modules\\@modelcontextprotocol\\sdk\\package.json")
      // npm absence is guided, not a raw command-not-found abort.
      expect(ps1).toContain("Get-Command npm.cmd")
      // Explorer path with spaces stays quoted, and clipboard /
      // Explorer / registry-open failures degrade to guidance.
      expect(ps1).toContain(
        'Start-Process explorer.exe -ArgumentList "`"$ExtensionFolder`""')
      expect(ps1).toContain("try { Set-Clipboard")
      expect(ps1).toContain("try { Start-Process explorer.exe")
      expect(ps1).toContain("try { Start-Process $RegFile }")
    })
})
