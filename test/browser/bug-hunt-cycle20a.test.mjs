// Bug-hunt cycle 20, fixer lane A regressions:
// - H3: the background dedupe fingerprint omitted
//   freshConversation and timeoutMs, so a same-requestId twin
//   differing only in either joined the first run's execution
//   and verdict. Both (normalized) are now part of the identity;
//   an identical retry, including omitted-vs-default forms,
//   still dedupes to one dispatch.
// - H9: an unknown/malformed self-update status was unvalidated
//   and the popup's fall-through rendered it as up to date. The
//   background validates the native-host reply (state enum per
//   operation plus version fields) and the popup validates again
//   before rendering; unknown shapes surface exact unknown
//   status (field, received value, expected states, next step),
//   never up-to-date, while known states are unchanged.
// Stub tabs/ops only; no website traffic, no network.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const updateJs = await readFile(
  new URL("../../extension/update.js", import.meta.url), "utf8")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadBackground({ onOp } = {}) {
  const tabs = []
  const opMessages = []
  const nativeSent = []
  const runtimeHandlers = []
  const badgeTexts = []
  let nativeHandler = null
  let reloads = 0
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
      getURL: (path) =>
        `chrome-extension://${"a".repeat(32)}/${path}`,
      reload() { reloads++ }
    },
    action: {
      setBadgeText: async ({ text }) => { badgeTexts.push(text) },
      setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}
    },
    tabs: {
      query: async () => [...tabs],
      create: async ({ url }) => {
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true,
          lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (_id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.8" }
        opMessages.push(message)
        return onOp(message)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  const popupSender = { id: "a".repeat(32),
    url: `chrome-extension://${"a".repeat(32)}/popup.html` }
  return {
    opMessages, nativeSent, badgeTexts,
    reloads: () => reloads,
    hostSend(message) { nativeHandler(message) },
    runtimeSend(message) {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler(message, popupSender, resolve)
      })
    },
    async waitNative(predicate, label) {
      const deadline = Date.now() + 8000
      for (;;) {
        const found = nativeSent.filter(predicate)
        if (found.length) return found
        if (Date.now() >= deadline)
          throw new Error(`no native reply: ${label}`)
        await sleep(10)
      }
    },
    // One popup update request answered by one host reply.
    async updateRoundTrip(kind, reply) {
      const pending = this.runtimeSend(
        { type: `maxrouter-update-${kind}` })
      await sleep(20)
      const request = nativeSent.filter((sent) =>
        sent.type === `self-update-${kind}`).at(-1)
      expect(request).toBeDefined()
      nativeHandler({ requestId: request.requestId, ...reply })
      return pending
    }
  }
}
const chat = (requestId, extra = {}) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "m" }, prompt: "hello",
  timeoutMs: 10000, ...extra })
const slowOk = async () => {
  await sleep(200)
  return { ok: true, text: "FIRST", dispatched: true }
}

describe("H3 dedupe fingerprint binds freshConversation/timeoutMs", () => {
  test("freshConversation twin refuses, never joins or dispatches",
    async () => {
      const bg = loadBackground({ onOp: slowOk })
      bg.hostSend(chat("req-h3-fresh"))
      await sleep(30)
      bg.hostSend(chat("req-h3-fresh", { freshConversation: true }))
      const refusals = await bg.waitNative((sent) =>
        sent.requestId === "req-h3-fresh" && sent.ok === false,
        "fresh twin refusal")
      expect(refusals).toHaveLength(1)
      // Cycle 34 (f61be104): a mismatched twin of a running chat
      // is dispatch-unknown/do-not-resend, never dispatched:false
      // (that invited resending over the original turn).
      expect(refusals[0]).toMatchObject({
        error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
        errorStage: "op-in-flight", field: "requestId" })
      const oks = await bg.waitNative((sent) =>
        sent.requestId === "req-h3-fresh" && sent.ok === true,
        "first turn reply")
      await sleep(50)
      expect(oks).toHaveLength(1)
      expect(oks[0].text).toBe("FIRST")
      expect(bg.opMessages).toHaveLength(1)
      expect(bg.opMessages[0].freshConversation).toBeUndefined()
    })
  test("timeoutMs twin refuses, never joins or dispatches",
    async () => {
      const bg = loadBackground({ onOp: slowOk })
      bg.hostSend(chat("req-h3-timeout"))
      await sleep(30)
      bg.hostSend(chat("req-h3-timeout", { timeoutMs: 20000 }))
      const refusals = await bg.waitNative((sent) =>
        sent.requestId === "req-h3-timeout" && sent.ok === false,
        "timeout twin refusal")
      expect(refusals).toHaveLength(1)
      expect(refusals[0]).toMatchObject({
        error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
        errorStage: "op-in-flight", field: "requestId" })
      await bg.waitNative((sent) =>
        sent.requestId === "req-h3-timeout" && sent.ok === true,
        "first turn reply")
      await sleep(50)
      expect(bg.opMessages).toHaveLength(1)
    })
  test("identical retry still dedupes to one dispatch", async () => {
    const bg = loadBackground({ onOp: slowOk })
    const command = chat("req-h3-same", { freshConversation: true })
    bg.hostSend(command)
    await sleep(30)
    bg.hostSend({ ...command })
    await sleep(400)
    const oks = bg.nativeSent.filter((sent) =>
      sent.requestId === "req-h3-same" && sent.ok === true)
    expect(oks).toHaveLength(2)
    expect(oks.every((reply) => reply.text === "FIRST")).toBe(true)
    expect(bg.nativeSent.filter((sent) =>
      sent.requestId === "req-h3-same" && sent.ok === false))
      .toHaveLength(0)
    expect(bg.opMessages).toHaveLength(1)
    expect(bg.opMessages[0].freshConversation).toBe(true)
  })
  test("omitted vs explicit defaults still dedupe (normalized)",
    async () => {
      const bg = loadBackground({ onOp: slowOk })
      const first = chat("req-h3-defaults")
      delete first.timeoutMs
      bg.hostSend(first)
      await sleep(30)
      // freshConversation:false and the chat default timeout are
      // the same normalized command as omitting both.
      bg.hostSend(chat("req-h3-defaults",
        { freshConversation: false, timeoutMs: 180000 }))
      await sleep(400)
      const oks = bg.nativeSent.filter((sent) =>
        sent.requestId === "req-h3-defaults" && sent.ok === true)
      expect(oks).toHaveLength(2)
      expect(bg.opMessages).toHaveLength(1)
    })
})

describe("H9 background validates update status", () => {
  test("unknown check state is exact unknown, never up-to-date",
    async () => {
      const bg = loadBackground({ onOp: slowOk })
      const result = await bg.updateRoundTrip("check",
        { ok: true, state: "banana", currentVersion: "0.8",
          latestVersion: "0.8" })
      expect(result.ok).toBe(false)
      expect(result.error).toBe("SELF_UPDATE_STATE_UNKNOWN")
      expect(result.detail).toMatchObject({
        stage: "update-state-validation",
        operation: "self-update-check", field: "state",
        receivedState: "banana" })
      expect(result.detail.expectedStates)
        .toEqual(["up-to-date", "update-available",
          "ahead-of-release"])
      expect(result.detail.nextStep).toContain("Check again")
      expect(result.detail.nextStep)
        .toContain("Do not treat this as up to date")
      expect(bg.badgeTexts.at(-1)).toBe("")
      const stored = await bg.runtimeSend(
        { type: "maxrouter-update-state" })
      expect(stored.error).toBe("SELF_UPDATE_STATE_UNKNOWN")
      expect(stored.state).toBeUndefined()
    })
  test("malformed and cross-operation states refuse precisely",
    async () => {
      const cases = [
        ["check", { ok: true, currentVersion: "0.8",
          latestVersion: "0.8" }, "state"],
        ["check", { ok: "yes", state: "up-to-date",
          currentVersion: "0.8", latestVersion: "0.8" }, "ok"],
        ["check", { ok: true, state: "up-to-date",
          currentVersion: "0.8" }, "latestVersion"],
        ["check", { ok: true, state: "update-available",
          currentVersion: "0.8", latestVersion: "banana" },
          "latestVersion"],
        ["check", { ok: false, error: "weird" }, "error"],
        ["check", { ok: true, state: "updated",
          fromVersion: "0.7", toVersion: "0.8" }, "state"],
        ["apply", { ok: true, state: "up-to-date",
          currentVersion: "0.8", latestVersion: "0.8" }, "state"],
        ["apply", { ok: true, state: "updated",
          fromVersion: "0.7" }, "toVersion"]
      ]
      for (const [kind, reply, field] of cases) {
        const bg = loadBackground({ onOp: slowOk })
        const result = await bg.updateRoundTrip(kind, reply)
        expect(result.ok).toBe(false)
        expect(result.error).toBe("SELF_UPDATE_STATE_UNKNOWN")
        expect(result.detail.field).toBe(field)
        expect(bg.reloads()).toBe(0)
      }
      // Raw non-object host reply.
      const bg = loadBackground({ onOp: slowOk })
      const pending = bg.runtimeSend(
        { type: "maxrouter-update-check" })
      await sleep(20)
      const request = bg.nativeSent.find((sent) =>
        sent.type === "self-update-check")
      bg.hostSend({ requestId: request.requestId })
      const result = await pending
      expect(result.error).toBe("SELF_UPDATE_STATE_UNKNOWN")
      expect(result.detail.receivedState).toBeNull()
      expect(result.detail.receivedStateType).toBe("undefined")
    })
  test("known states and errors pass through unchanged", async () => {
    const bg = loadBackground({ onOp: slowOk })
    const upToDate = await bg.updateRoundTrip("check",
      { ok: true, state: "up-to-date", currentVersion: "0.8",
        latestVersion: "0.8" })
    expect(upToDate).toMatchObject({ ok: true, state: "up-to-date",
      currentVersion: "0.8", latestVersion: "0.8" })
    expect(bg.badgeTexts.at(-1)).toBe("")
    const available = await bg.updateRoundTrip("check",
      { ok: true, state: "update-available",
        currentVersion: "0.8", latestVersion: "0.9" })
    expect(available.state).toBe("update-available")
    expect(bg.badgeTexts.at(-1)).toBe("NEW")
    const ahead = await bg.updateRoundTrip("check",
      { ok: true, state: "ahead-of-release",
        currentVersion: "0.9", latestVersion: "0.8" })
    expect(ahead.state).toBe("ahead-of-release")
    const failed = await bg.updateRoundTrip("check",
      { ok: false, error: "SELF_UPDATE_CHECK_FAILED" })
    expect(failed).toMatchObject({ ok: false,
      error: "SELF_UPDATE_CHECK_FAILED" })
    const updated = await bg.updateRoundTrip("apply",
      { ok: true, state: "updated", fromVersion: "0.8",
        toVersion: "0.9" })
    expect(updated).toMatchObject({ ok: true, state: "updated",
      fromVersion: "0.8", toVersion: "0.9" })
  })
  test("unknown recheck never erases a known available update",
    async () => {
      const bg = loadBackground({ onOp: slowOk })
      await bg.updateRoundTrip("check",
        { ok: true, state: "update-available",
          currentVersion: "0.8", latestVersion: "0.9" })
      expect(bg.badgeTexts.at(-1)).toBe("NEW")
      const unknown = await bg.updateRoundTrip("check",
        { ok: true, state: "banana", currentVersion: "0.8",
          latestVersion: "0.9" })
      expect(unknown.error).toBe("SELF_UPDATE_STATE_UNKNOWN")
      const stored = await bg.runtimeSend(
        { type: "maxrouter-update-state" })
      expect(stored.state).toBe("update-available")
      expect(bg.badgeTexts.at(-1)).toBe("NEW")
    })
})

function loadUpdatePopup(responses) {
  const elements = {}
  for (const id of ["maxrouter-update-status",
    "maxrouter-update-detail", "maxrouter-update-check",
    "maxrouter-update-apply"])
    elements[id] = { textContent: "", disabled: false,
      hidden: false, clickHandler: null,
      addEventListener(_type, fn) { this.clickHandler = fn } }
  let index = 0
  const chrome = { runtime: {
    sendMessage: async () => responses[index++] } }
  vm.runInNewContext(updateJs, {
    chrome, console,
    document: { getElementById: (id) => elements[id] } })
  return {
    status: elements["maxrouter-update-status"],
    detail: elements["maxrouter-update-detail"],
    apply: elements["maxrouter-update-apply"],
    async checkAgain() {
      elements["maxrouter-update-check"].clickHandler()
      await sleep(20)
    }
  }
}

describe("H9 popup renders unknown status, never up-to-date", () => {
  test("unknown and malformed states render exact unknown",
    async () => {
      const popup = loadUpdatePopup([
        { ok: true, state: "banana", currentVersion: "0.8",
          latestVersion: "0.8" },
        { ok: true, state: "up-to-date", currentVersion: "0.8" },
        { ok: false, error: "SELF_UPDATE_STATE_UNKNOWN",
          detail: { stage: "update-state-validation",
            field: "state", receivedState: "banana",
            expectedStates: ["up-to-date", "update-available",
              "ahead-of-release"],
            nextStep: "Click Check again." } },
        null,
        { ok: true, state: "update-available",
          currentVersion: "0.8" }
      ])
      await sleep(20)
      expect(popup.status.textContent).toBe("Update status unknown.")
      expect(popup.detail.textContent).toContain('"banana"')
      expect(popup.detail.textContent)
        .toContain("not proof MaxRouter is up to date")
      expect(popup.detail.textContent).toContain("Next step:")
      expect(popup.apply.hidden).toBe(true)
      await popup.checkAgain()
      expect(popup.status.textContent).toBe("Update status unknown.")
      expect(popup.detail.textContent).toContain('"latestVersion"')
      await popup.checkAgain()
      expect(popup.status.textContent).toBe("Update status unknown.")
      expect(popup.detail.textContent)
        .toContain("update-state-validation")
      expect(popup.detail.textContent).toContain('"banana"')
      expect(popup.detail.textContent)
        .toContain("Click Check again.")
      await popup.checkAgain()
      expect(popup.status.textContent).toBe("Update status unknown.")
      await popup.checkAgain()
      expect(popup.status.textContent).toBe("Update status unknown.")
      expect(popup.apply.hidden).toBe(true)
    })
  test("known states render exactly as before", async () => {
    const popup = loadUpdatePopup([
      { ok: true, state: "up-to-date", currentVersion: "0.8",
        latestVersion: "0.8" },
      { ok: true, state: "update-available",
        currentVersion: "0.8", latestVersion: "0.9" },
      { ok: true, state: "ahead-of-release",
        currentVersion: "0.9", latestVersion: "0.8" },
      { ok: true, state: "updated", fromVersion: "0.8",
        toVersion: "0.9" },
      { ok: false, error: "SELF_UPDATE_CHECK_FAILED" }
    ])
    await sleep(20)
    expect(popup.status.textContent)
      .toBe("MaxRouter is up to date.")
    expect(popup.detail.textContent)
      .toBe("Version 0.8 is the latest release.")
    expect(popup.apply.hidden).toBe(true)
    await popup.checkAgain()
    expect(popup.status.textContent)
      .toBe("MaxRouter 0.9 is available.")
    expect(popup.apply.hidden).toBe(false)
    await popup.checkAgain()
    expect(popup.status.textContent).toContain("newer than the")
    expect(popup.apply.hidden).toBe(true)
    await popup.checkAgain()
    expect(popup.status.textContent)
      .toBe("Updated to MaxRouter 0.9.")
    await popup.checkAgain()
    expect(popup.status.textContent).toBe("Update check failed.")
    expect(popup.detail.textContent)
      .toContain("Could not reach GitHub")
  })
})
