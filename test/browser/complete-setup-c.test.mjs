// Lane D group C regressions: bridge/runtime/window bounds,
// abort/dispose, catalogue TTL, never-resend saturation,
// one-browser caps, WindowManager queue/lease/popup classification,
// diagnostics cross-process locking, LOGIN_REQUIRED sub-causes.
// Fixture evidence only: no real site, sign-in, or live claim.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  EXISTING_BROWSER_LIMITS, ExistingBrowserRuntime,
  NativeMessageDecoder, encodeNativeMessage,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { WindowManager, playwrightWindowHost }
  from "../../src/browser/window-manager.mjs"
import {
  planSiteTab, planOpenSiteWindow, oneBrowserStatus,
  safeAccountLabel, memoryGuidance
} from "../../src/browser/one-browser.mjs"
import { appendDiagnosticsLog, diagnosticsLogPath }
  from "../../src/browser/diagnostics.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const profile = "00000000-0000-4000-8000-000000000001"
function runtime(sender, siteId = "duckai") {
  const rt = new ExistingBrowserRuntime(siteId, {}, sender)
  rt.bugMonitor = () => {}
  return rt
}
const discoverReply = (command, label = "GPT-6 Luna") => ({
  requestId: command.requestId, ok: true, dispatched: false,
  models: [{ label, value: "gpt-6-luna" }]
})

test("M3: worst legal control-heavy answer/prompt fits every bound", () => {
  const answer = "\u0001".repeat(EXISTING_BROWSER_LIMITS.textChars)
  const line = JSON.stringify({ requestId: "request-1", ok: true,
    text: answer, dispatched: true })
  expect(line.length).toBeLessThan(EXISTING_BROWSER_LIMITS.ipcChars)
  // Extension -> host native frame: decoder accepts it whole.
  const body = Buffer.from(line, "utf8")
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  const decoded = new NativeMessageDecoder()
    .push(Buffer.concat([header, body]))
  expect(decoded[0].text.length)
    .toBe(EXISTING_BROWSER_LIMITS.textChars)
  // Host -> extension prompt frame stays under Chrome's 1MB cap.
  const prompt = "\u0001".repeat(EXISTING_BROWSER_LIMITS.promptChars)
  expect(encodeNativeMessage({ type: "chat-turn", prompt }).length)
    .toBeLessThan(1024 * 1024 + 4)
  // Past the bound is a precise too-large, never a silent kill.
  const big = Buffer.alloc(4)
  big.writeUInt32LE(EXISTING_BROWSER_LIMITS.nativeReplyBytes + 1)
  expect(() => new NativeMessageDecoder().push(big))
    .toThrow("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
})

test("M14: catalogue expires by TTL and rediscoveries replace it", async () => {
  let discoveries = 0
  const rt = runtime(async (command) => {
    if (command.type === "discover-models") {
      discoveries++
      return discoverReply(command,
        discoveries === 1 ? "GPT-6 Luna" : "GPT-6 Nova")
    }
    throw new Error("unexpected")
  })
  const first = await rt.models(profile)
  expect([...first.values()][0].name).toBe("GPT-6 Luna")
  await rt.models(profile)
  expect(discoveries).toBe(1)
  rt.catalogueAt = Date.now() - 11 * 60_000
  expect(rt.cachedCatalogue(profile)).toBeNull()
  const second = await rt.models(profile)
  expect(discoveries).toBe(2)
  expect([...second.values()][0].name).toBe("GPT-6 Nova")
  await rt.dispose()
})

test("M12/M13: dispose aborts in-flight turn, quarantines, no resurrection", async () => {
  let releaseChat
  const rt = runtime(async (command) => {
    if (command.type === "discover-models")
      return discoverReply(command)
    if (command.type === "chat-turn")
      return new Promise((resolve) => { releaseChat = () => resolve({
        requestId: command.requestId, ok: true, text: "late",
        dispatched: true }) })
    throw new Error("unexpected")
  })
  const turn = rt.chatTurn(profile, { model: "gpt-6-luna",
    messages: [{ role: "user", content: "hello" }] })
  const settled = turn.then(() => null, (error) => error)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await rt.dispose()
  const error = await settled
  expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(error.dispatchAttempted).toBe(true)
  expect(rt.uncertainTurns.size).toBe(1)
  releaseChat()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(rt.establishedHistory).toBeNull()
  expect(rt.poolEntries.size).toBe(0)
  expect(rt.catalogue).toBeNull()
})

test("M13: caller abort reaches bridge send; chat abort is uncertain", async () => {
  let seenSignal = null
  const rt = runtime(async (command, options) => {
    if (command.type === "discover-models")
      return discoverReply(command)
    seenSignal = options?.signal
    return new Promise(() => {})
  })
  const controller = new AbortController()
  const turn = rt.chatTurn(profile, { model: "gpt-6-luna",
    messages: [{ role: "user", content: "hello" }] },
    controller.signal)
  const settled = turn.then(() => null, (error) => error)
  await new Promise((resolve) => setTimeout(resolve, 20))
  controller.abort()
  const error = await settled
  expect(seenSignal?.aborted).toBe(true)
  expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(rt.uncertainTurns.size).toBe(1)
  await rt.dispose()
})

test("quarantine/closed saturation fails closed, never evicts", async () => {
  const rt = runtime(async (command) => {
    if (command.type === "discover-models")
      return discoverReply(command)
    return { requestId: command.requestId, ok: true, text: "ok",
      dispatched: true }
  })
  rt.quarantineSaturated = true
  await expect(rt.chatTurn(profile, { model: "gpt-6-luna",
    messages: [{ role: "user", content: "hello" }] }))
    .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  rt.quarantineSaturated = false
  await rt.closeConversation(profile, "conv-closed-1")
  await expect(rt.chatTurn(profile, { model: "gpt-6-luna",
    conversation_id: "conv-closed-1",
    messages: [{ role: "user", content: "hello" }] }))
    .rejects.toThrow("BROWSER_CONVERSATION_CLOSED")
  // Tombstones are hash-only.
  expect([...rt.closedConversations][0]).toMatch(/^[0-9a-f]{64}$/)
  rt.closedSaturated = true
  await expect(rt.chatTurn(profile, { model: "gpt-6-luna",
    conversation_id: "conv-unknown-1",
    messages: [{ role: "user", content: "hello" }] }))
    .rejects.toThrow("BROWSER_CONVERSATION_CLOSED")
  await rt.dispose()
})

test("LOGIN sub-causes cross the bridge as closed enums only", async () => {
  const reply = validateExistingBrowserResponse({
    requestId: "request-1", ok: false, error: "BROWSER_LOGIN_REQUIRED",
    dispatched: false, authState: "guest-quota", quotaGate: "guest"
  }, "request-1", "chat-turn")
  expect(reply.authState).toBe("guest-quota")
  expect(() => validateExistingBrowserResponse({
    requestId: "request-1", ok: false, error: "BROWSER_LOGIN_REQUIRED",
    dispatched: false, authState: "page text here"
  }, "request-1", "chat-turn")).toThrow("field authState")
  const rt = new ExistingBrowserRuntime("gemma",
    { captchaWaitMs: 1000 }, async (command) => {
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: false,
        error: "BROWSER_LOGIN_REQUIRED", dispatched: false,
        authState: "guest-quota", quotaGate: "guest" }
    if (command.type === "site-state")
      return { requestId: command.requestId, ok: true,
        siteId: "gemma", state: "login-required",
        authState: "guest-quota", session: "browser-managed",
        guidance: "manual-sign-in" }
    throw new Error("unexpected")
  })
  rt.bugMonitor = () => {}
  const error = await rt.models(profile)
    .then(() => null, (caught) => caught)
  expect(error.authState).toBe("guest-quota")
  expect(error.message).toContain("BROWSER_LOGIN_REQUIRED")
  await rt.dispose()
  // Monitor: precise cause/nextAction from the sub-cause.
  const event = sanitizeBugEvent({ site: "gemma",
    operation: "discovery", stage: "catalogue", outcome: "blocked",
    error: Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
      { authState: "guest-quota", quotaGate: "guest",
        dispatchAttempted: false, notDispatched: true }),
    retry: { dispatched: false } })
  expect(event.detail.authState).toBe("guest-quota")
  expect(event.detail.quotaGate).toBe("guest")
  expect(event.detail.cause).toBe("quota")
  expect(event.detail.nextAction).toBe("sign-in-manually-in-site-tab")
  const expired = sanitizeBugEvent({ site: "deepseek",
    operation: "chat", stage: "chat-turn", outcome: "blocked",
    error: Object.assign(new Error("BROWSER_LOGIN_REQUIRED"),
      { authState: "session-expired", dispatchAttempted: false,
        notDispatched: true }),
    retry: { dispatched: false } })
  expect(expired.detail.cause).toBe("login-required")
  expect(expired.detail.authState).toBe("session-expired")
})

test("M21: plans never exceed their own caps", () => {
  const full = Array.from({ length: 4 }, () => ({ kind: "unmanaged" }))
  expect(planSiteTab({ need: "chat", tabs: full }).action).toBe("refuse")
  expect(planSiteTab({ need: "chat", tabs: [{ kind: "account-card" }],
    totalTabsAcrossSites: 12 }).action).toBe("refuse")
  expect(planSiteTab({ need: "sign-in",
    tabs: [{ kind: "account-card" }, { kind: "site" },
      { kind: "sign-in" }] }).action).toBe("reuse-sign-in-tab")
  // Already over the window cap: evict enough, or refuse.
  const windows = ["duckai", "gemma", "arena", "deepseek", "g4f"]
    .map((site, index) => ({ site, lastUsedAt: index, activity: {} }))
  const plan = planOpenSiteWindow({ site: "t3-chat",
    openWindows: windows })
  expect(plan.action).toBe("evict-idle-then-open")
  expect(plan.evictAll).toHaveLength(3)
  const busy = windows.map((w) => ({ ...w, activity: { busy: true } }))
  expect(planOpenSiteWindow({ site: "t3-chat", openWindows: busy })
    .action).toBe("refuse")
  // Bidi labels refused; unknown tab kinds count; projection gaps.
  expect(safeAccountLabel("Work\u202eevil", 1)).toBe("Account 1")
  expect(memoryGuidance({ tabs: [{ kind: "mystery" }],
    openSiteWindows: -2 }).estimate.highMb).toBe(0)
  const status = oneBrowserStatus({
    accounts: [{ site: "arena", accountId: "a1", slot: 1,
      label: "Work", active: true },
      { site: "arena", accountId: "a2", slot: 1, label: "Home",
        active: true }],
    openWindows: [{ account: { site: "gemma", accountId: "g1",
      slot: 1, label: "Gem" }, tabs: [{ kind: "site" }] }]
  })
  expect(status.sites.map((s) => s.site)).toContain("gemma")
  expect(status.warnings.join(" ")).toContain("duplicate account slots")
  expect(status.warnings.join(" ")).toContain("more than one account")
})

function fakeWindowHost() {
  let seq = 0
  const host = { launches: 0, failNextTab: false,
    async launch() {
      host.launches++
      const win = { tabs: [], closeListeners: [],
        async newTab() {
          if (host.failNextTab) {
            host.failNextTab = false
            throw new Error("tab boom")
          }
          const tab = { id: ++seq, closed: false, title: null,
            async bringToFront() {},
            async setTitle(title) { tab.title = title },
            isClosed: () => tab.closed,
            onClose(cb) { tab.closeCb = cb },
            async close() { tab.closed = true } }
          win.tabs.push(tab)
          return tab
        },
        onClose(cb) { win.closeListeners.push(cb) },
        onUnmanagedTab(cb) { win.unmanagedCb = cb },
        async setState() {}, async focus() {}, async close() {} }
      host.win = win
      return win
    } }
  return host
}

test("M22: queue bound counts would-not-wait bursts", async () => {
  const host = fakeWindowHost()
  const manager = new WindowManager({ host, queueMaximum: 2 })
  const first = manager.acquire({ siteId: "duckai" })
  const second = manager.acquire({ siteId: "duckai" })
  await expect(manager.acquire({ siteId: "duckai" }))
    .rejects.toThrow("BROWSER_WINDOW_TAB_CAP")
  const lease = await first
  await lease.release()
  const lease2 = await second
  await lease2.release()
  await manager.dispose()
})

test("M22: launch failure rejects only waiters needing the launch", async () => {
  const host = fakeWindowHost()
  const manager = new WindowManager({ host })
  const lease = await manager.acquire({ siteId: "duckai" })
  await lease.release()
  host.failNextTab = true
  const needsTab = manager.acquire({ siteId: "gemma" })
  const reuse = manager.acquire({ siteId: "duckai" })
  await expect(needsTab).rejects.toThrow("BROWSER_WINDOW_LAUNCH_FAILED")
  const reused = await reuse
  expect(reused.siteId).toBe("duckai")
  await reused.release()
  await manager.dispose()
})

test("M23: lease state never leaks across leases/accounts", async () => {
  const host = fakeWindowHost()
  const manager = new WindowManager({ host })
  const first = await manager.acquireCatalogue({ siteId: "arena",
    accountSlot: "work", modelLabel: "Model X",
    conversationKey: "conv-1", checkpoint: async () => "cp-1" })
  await first.release()
  const second = await manager.acquireCatalogue({ siteId: "gemma",
    accountSlot: "home" })
  const snap = manager.snapshot()
  const record = snap.tabs.find((tab) => tab.kind === "catalogue")
  expect(record.siteId).toBe("gemma")
  expect(record.accountSlot).toBe("home")
  expect(record.modelLabel).toBeNull()
  expect(record.holdsConversation).toBe(false)
  expect(record.conversationDigest).toBeNull()
  expect(second.label).not.toContain("Model X")
  await second.release()
  // No stale checkpoint hook: idle sweep suspends without it.
  const swept = await manager.sweep()
  expect(swept.kept).toHaveLength(0)
  await manager.dispose()
})

test("M24: popup during newTab is unmanaged, managed tab stays managed", async () => {
  const listeners = []
  const pages = []
  const makePage = (opener) => {
    const page = { closed: false,
      isClosed: () => page.closed,
      on() {}, async bringToFront() {}, async evaluate() {},
      async close() { page.closed = true },
      async opener() { return opener } }
    pages.push(page)
    return page
  }
  const initial = makePage(null)
  let popupPage = null
  const context = {
    pages: () => pages.filter((page) => !page.closed),
    on(event, cb) { if (event === "page") listeners.push(cb) },
    async newPage() {
      // Site popup lands first, then our managed page.
      popupPage = makePage(initial)
      for (const cb of listeners) cb(popupPage)
      const page = makePage(null)
      for (const cb of listeners) cb(page)
      return page
    },
    async newCDPSession() { throw new Error("unused") },
    async close() {}
  }
  const host = playwrightWindowHost({
    launchPersistentContext: async () => context,
    profileDir: "/tmp/profile-fixture" })
  const win = await host.launch()
  const unmanaged = []
  win.onUnmanagedTab((tab) => unmanaged.push(tab))
  const first = await win.newTab()
  expect(first.page).toBe(initial)
  const second = await win.newTab()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(unmanaged).toHaveLength(1)
  expect(unmanaged[0].page).toBe(popupPage)
  expect(second.page).not.toBe(popupPage)
})

test("diagnostics append is cross-process locked", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-diag-"))
  const path = diagnosticsLogPath("duckai", { root })
  const dir = join(path, "..")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  // Another process holds a fresh lock: bounded wait, precise code,
  // entry dropped rather than racing the rotation.
  await writeFile(join(dir, ".maxrouter-diagnostics.lock"),
    "other-process\n", { mode: 0o600 })
  await expect(appendDiagnosticsLog("duckai",
    { stage: "layout", code: "BROWSER_LAYOUT_CHANGED" }, { root }))
    .rejects.toThrow("BROWSER_DIAGNOSTICS_LOCK_TIMEOUT")
  // Lock released: append works and leaves no lock behind.
  const { unlink } = await import("node:fs/promises")
  await unlink(join(dir, ".maxrouter-diagnostics.lock"))
  await appendDiagnosticsLog("duckai",
    { stage: "layout", code: "BROWSER_LAYOUT_CHANGED" }, { root })
  const text = await readFile(path, "utf8")
  expect(text.trim().split("\n")).toHaveLength(1)
  await expect(readFile(join(dir, ".maxrouter-diagnostics.lock"),
    "utf8")).rejects.toThrow()
}, 15_000)

test("extension fixtures: visibility probe + no-pin poll wired", async () => {
  const content = await readFile(
    new URL("../../extension/content.js", import.meta.url), "utf8")
  const background = await readFile(
    new URL("../../extension/background.js", import.meta.url), "utf8")
  expect(content).toContain(".find((el) => visible(el))")
  // Password probe now reads the visibility-filtered control
  // snapshot (controls(document, snapshot)), not a raw all().
  expect(content).toContain("controls(document, snapshot).some((el) =>")
  expect(background).toContain("observedTab(message.siteId)")
  expect(background).toContain("authState")
  expect(content).toContain("guest-quota")
})
