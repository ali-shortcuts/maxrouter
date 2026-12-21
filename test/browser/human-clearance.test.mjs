import { test, expect } from "bun:test"
import { classifyClearanceState, waitForHumanClearance, probeClearanceState,
  clearanceInstructions } from "../../src/browser/human-clearance.mjs"
import { navigateSite, recordedNavigationFailure,
  clearRecordedNavigationFailure } from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"

test("clearance classification: challenge/unknown/drift never clear", () => {
  const chat = { composer: true, picker: true, newChat: true }
  expect(classifyClearanceState({ challenge: true, observed: chat,
    loginControls: 1, onSite: true })).toBe("challenge")
  expect(classifyClearanceState({ challenge: null, observed: chat,
    loginControls: 1, onSite: true })).toBe("challenge")
  expect(classifyClearanceState({ challenge: false, observed: chat,
    loginControls: 0, onSite: false })).toBe("unknown-drift")
  expect(classifyClearanceState({ challenge: false,
    observed: { composer: false, picker: false, newChat: false },
    loginControls: 0, onSite: true })).toBe("unknown-drift")
  expect(classifyClearanceState({ challenge: false,
    observed: { composer: false, picker: false, newChat: false },
    loginControls: 2, onSite: true })).toBe("cleared-login")
  expect(classifyClearanceState({ challenge: false, observed: chat,
    loginControls: 0, onSite: true })).toBe("cleared-chat")
})

test("403 -> human clearance -> login UI resumes, zero plugin action", async () => {
  const states = ["challenge", "challenge", "cleared-login"]
  let clock = 0
  const result = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 60_000, pollMs: 1000, now: () => clock,
    sleep: async (ms) => { clock += ms },
    probe: async () => ({ state: states.shift() ?? "cleared-login" })
  })
  expect(result.cleared).toBe(true)
  expect(result.state).toBe("cleared-login")
  expect(result.polls).toBe(3)
})

test("clearance timeout preserves stop; drift never clears", async () => {
  let clock = 0
  const timedOut = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 3000, pollMs: 1000, now: () => clock,
    sleep: async (ms) => { clock += ms },
    probe: async () => ({ state: "challenge" })
  })
  expect(timedOut.cleared).toBe(false)
  expect(timedOut.state).toBe("challenge")
  clock = 0
  const drift = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 2000, pollMs: 1000, now: () => clock,
    sleep: async (ms) => { clock += ms },
    probe: async () => ({ state: "unknown-drift" })
  })
  expect(drift.cleared).toBe(false)
  expect(drift.state).toBe("unknown-drift")
})

test("clearance watch aborts promptly on helper completion", async () => {
  const controller = new AbortController()
  const pending = waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 60_000, pollMs: 60_000, signal: controller.signal,
    probe: async () => ({ state: "challenge" })
  })
  controller.abort()
  const result = await pending
  expect(result.cleared).toBe(false)
  expect(result.aborted).toBe(true)
})

test("recorded 403 clears only by exact code after structural proof", async () => {
  const page = { goto: async () => ({ status: () => 403 }) }
  await expect(navigateSite(page, siteById("arena")))
    .rejects.toThrow("BROWSER_ACCESS_DENIED")
  expect(recordedNavigationFailure(page)).toBe("BROWSER_ACCESS_DENIED")
  expect(clearRecordedNavigationFailure(page, "BROWSER_RATE_LIMITED"))
    .toBe(false)
  expect(recordedNavigationFailure(page)).toBe("BROWSER_ACCESS_DENIED")
  expect(clearRecordedNavigationFailure(page, "BROWSER_ACCESS_DENIED"))
    .toBe(true)
  expect(recordedNavigationFailure(page)).toBeNull()
})

test("instructions name the human click and no plugin solving", () => {
  const text = clearanceInstructions("Arena")
  expect(text).toContain("Verify you are human")
  expect(text).toContain("never clicks, solves, reloads or retries")
  expect(text).toContain("Continue with Google")
  expect(text).toContain("Nothing was dispatched")
})

test("interstitial probe never evaluates in the challenge page", async () => {
  let evaluates = 0
  const page = { url: () => "https://arena.ai/",
    title: async () => "Just a moment...",
    evaluate: async () => { evaluates += 1; return false } }
  const result = await probeClearanceState(page, siteById("arena"))
  expect(result.state).toBe("challenge")
  expect(evaluates).toBe(0)
})
