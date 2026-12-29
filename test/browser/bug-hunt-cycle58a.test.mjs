import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { EXISTING_BROWSER_PROFILE_ID } from "../../src/browser/existing-browser.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { isAllowlistedFailureCode, siteGuidance } from "../../src/browser/provider.mjs"
import { classifyBugCode, classifyBugError, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

// H57-1: existingBrowser was re-read live on every harness call
// while the per-site runtime stayed cached from first use. Flipping
// the config mid-session paired the old runtime class (the
// already-open tab session, or the isolated profile) with the new
// mode's profile/account, dispatching a turn through the wrong
// browser session/account. The session mode is now pinned when the
// runtime is created; a later flip refuses precisely, before any
// dispatch, until the host restarts or the config flips back.
const message = [{ role: "user", content: "fixture question" }]

async function withConfig(site, existingBrowser, run, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c58a-"))
  const previous = process.env.MAXROUTER_CONFIG_DIR
  process.env.MAXROUTER_CONFIG_DIR = root
  const write = (value, more = {}) => writeFile(join(root, "browser.json"),
    JSON.stringify({ sites: { [site]: { existingBrowser: value, ...more } } }),
    { mode: 0o600 })
  try {
    await write(existingBrowser, extra)
    return await run(write)
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}

function fakeHarness(calls, created, profile, site = "gemma") {
  return new BrowserHarness({
    connections: { [site]: profile },
    runtimeFactory: (createdSite, existingBrowser) => {
      created.push([createdSite, existingBrowser])
      return {
        models: async (p) => {
          calls.push(["models", p])
          return new Map([["ui-real", { id: "ui-real", name: "Observed" }]])
        },
        chatTurn: async (p) => {
          calls.push(["chat", p])
          return { text: "fixture answer", conversationId: "conv", cached: false }
        },
        closeConversation: async (p) => { calls.push(["close", p]); return true },
        dispose: async () => {}
      }
    }
  })
}

async function expectModeRefusal(promise, pinnedMode, currentMode) {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  expect(error.code).toBe("BROWSER_SESSION_MODE_CHANGED")
  expect(error.message).toContain("BROWSER_SESSION_MODE_CHANGED:")
  expect(error.innerStage).toBe("session-mode-pin")
  expect(error.dispatchAttempted).toBe(false)
  expect(error.dispatched).toBe(false)
  expect(error.notDispatched).toBe(true)
  expect(error.automaticRetry).toBe(false)
  expect(error.pinnedMode).toBe(pinnedMode)
  expect(error.currentMode).toBe(currentMode)
  expect(error.nextStep).toContain("restart")
  expect(error.nextStep).toContain("nothing was dispatched")
  return error
}

test("H57-1: existing-browser to isolated flip refuses chat, never dispatches via the tab session", async () => {
  await withConfig("gemma", true, async (write) => {
    const calls = [], created = [], profile = newProfileId()
    const harness = fakeHarness(calls, created, profile)
    try {
      const listed = await harness.models({ site: "gemma" })
      expect(listed.models).toHaveLength(1)
      expect(calls).toEqual([["models", EXISTING_BROWSER_PROFILE_ID]])
      expect(created).toEqual([["gemma", true]])

      await write(false)
      await expectModeRefusal(
        harness.chat({ site: "gemma", model: "ui-real", messages: message,
          conversationId: "session", agent: "planner" }),
        "existing-browser", "isolated-profile")
      // The cached tab-session runtime was never asked to chat, and
      // no second runtime was created under the flipped config.
      expect(calls).toEqual([["models", EXISTING_BROWSER_PROFILE_ID]])
      expect(created).toEqual([["gemma", true]])
      await expectModeRefusal(harness.models({ site: "gemma" }),
        "existing-browser", "isolated-profile")
      const discoveryError = harness.lastDiscoveryError("gemma")
      expect(discoveryError.code).toBe("BROWSER_SESSION_MODE_CHANGED")
      expect(discoveryError.innerStage).toBe("session-mode-pin")
      expect(discoveryError.nextStep).toContain("restart")
      expect(discoveryError.automaticRetry).toBe(false)
      await expectModeRefusal(
        harness.closeConversation({ site: "gemma",
          conversationId: "conv", agent: "planner" }),
        "existing-browser", "isolated-profile")
      expect(calls).toHaveLength(1)

      // Flipping back to the pinned mode restores service on the
      // same runtime; the refusal never poisoned the session.
      await write(true)
      const answer = await harness.chat({ site: "gemma", model: "ui-real",
        messages: message, conversationId: "session", agent: "planner" })
      expect(answer.text).toBe("fixture answer")
      expect(calls.at(-1)).toEqual(["chat", EXISTING_BROWSER_PROFILE_ID])
      expect(created).toEqual([["gemma", true]])
    } finally { await harness.dispose() }
  })
})

test("H57-1: isolated to existing-browser flip refuses discovery, never dispatches via the isolated profile", async () => {
  await withConfig("gemma", false, async (write) => {
    const calls = [], created = [], profile = newProfileId()
    const harness = fakeHarness(calls, created, profile)
    try {
      const answer = await harness.chat({ site: "gemma", model: "ui-real",
        messages: message, conversationId: "session", agent: "planner" })
      expect(answer.text).toBe("fixture answer")
      expect(calls).toEqual([["chat", profile]])
      expect(created).toEqual([["gemma", false]])

      await write(true)
      await expectModeRefusal(harness.models({ site: "gemma" }),
        "isolated-profile", "existing-browser")
      await expectModeRefusal(
        harness.chat({ site: "gemma", model: "ui-real", messages: message,
          conversationId: "session", agent: "planner" }),
        "isolated-profile", "existing-browser")
      expect(calls).toEqual([["chat", profile]])
      expect(created).toEqual([["gemma", false]])
    } finally { await harness.dispose() }
  })
})

test("H57-1: a flip before first use takes effect; the factory gets the pinned mode", async () => {
  await withConfig("gemma", true, async (write) => {
    const calls = [], created = [], profile = newProfileId()
    const harness = fakeHarness(calls, created, profile)
    try {
      await write(false)
      const answer = await harness.chat({ site: "gemma", model: "ui-real",
        messages: message, conversationId: "session", agent: "planner" })
      expect(answer.text).toBe("fixture answer")
      expect(calls).toEqual([["chat", profile]])
      expect(created).toEqual([["gemma", false]])
    } finally { await harness.dispose() }
  })
})

test("H57-1: a flip during discovery does not reshape the pinned turn; the next call refuses", async () => {
  const now = Date.now()
  const optedId = `ui2-${"a".repeat(32)}`
  const optIn = { modelId: optedId, acknowledged: "enable tools (untested)",
    issuedAt: now - 1_000, expiresAt: now + 3_600_000 }
  await withConfig("duckai", false, async (write) => {
    const profile = newProfileId()
    let discoveries = 0
    const harness = new BrowserHarness({
      connections: { duckai: profile }, now: () => now,
      runtimeFactory: () => ({
        models: async () => {
          discoveries++
          // Config flips to existing-browser mid-discovery: row
          // shaping must stay on the pinned isolated snapshot, not
          // suppress the owner opt-in under the flipped mode.
          await write(true, { toolOptIns: [optIn] })
          return new Map([[optedId, { id: optedId, name: "Opted" }]])
        },
        dispose: async () => {}
      })
    })
    try {
      const listed = await harness.models({ site: "duckai" })
      expect(listed.models[0].toolOptIn).toEqual(optIn)
      expect(listed.models[0].tool_call).toBe(true)
      await expectModeRefusal(harness.models({ site: "duckai" }),
        "isolated-profile", "existing-browser")
      expect(discoveries).toBe(1)
    } finally { await harness.dispose() }
  }, { toolOptIns: [optIn] })
})

test("H57-1: the refusal code is precise in provider guidance and the bug monitor", () => {
  const code = "BROWSER_SESSION_MODE_CHANGED"
  expect(isAllowlistedFailureCode(code)).toBe(true)
  const guidance = siteGuidance(code, "gemma")
  expect(guidance).toContain("existingBrowser")
  expect(guidance).toContain("Restart")
  expect(guidance).toContain("nothing was dispatched")

  expect(classifyBugCode(code).errorClass).toBe("conversation-state")
  const error = new Error(`${code}: fixture`)
  error.code = code
  error.innerStage = "session-mode-pin"
  error.dispatchAttempted = false
  error.dispatched = false
  error.notDispatched = true
  const classified = classifyBugError(error)
  expect(classified.class).toBe("conversation-state")
  expect(classified.retrySafety).toBe("manual")
  expect(classified.innerStage).toBe("session-mode-pin")

  const event = sanitizeBugEvent({
    site: "gemma", operation: "chat", stage: "chat-turn",
    outcome: "failed", error, retry: { dispatched: false } })
  expect(event.error.class).toBe("conversation-state")
  expect(event.detail.cause).toBe("session-mode-changed")
  expect(event.detail.nextAction).toBe("restart-host-then-retry")
  expect(event.detail.innerStage).toBe("session-mode-pin")

  // An unstamped particle still derives the exact inner stage from
  // the code, and unknown dispatch never earns restart-and-resend
  // guidance over a chat turn.
  const unstamped = sanitizeBugEvent({
    site: "gemma", operation: "chat", stage: "chat-turn",
    outcome: "failed", error: new Error(code) })
  expect(unstamped.detail.innerStage).toBe("session-mode-pin")
  expect(unstamped.detail.cause).toBe("session-mode-changed")
  expect(unstamped.detail.nextAction).toBe("do-not-resend-check-site-tab")
})
