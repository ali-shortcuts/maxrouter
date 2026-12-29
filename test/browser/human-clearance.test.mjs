import { test, expect } from "bun:test"
import { classifyClearanceState, waitForHumanClearance, probeClearanceState,
  clearanceInstructions } from "../../src/browser/human-clearance.mjs"
import { navigateSite, recordedNavigationFailure,
  clearRecordedNavigationFailure } from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { getEventListeners } from "node:events"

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

test("real sleep rhythm: probes spaced pollMs, count bounded by window", async () => {
  // Real default sleep, short pollMs: the cap timer must not race
  // the sleep at the same duration and turn polling into a busy
  // loop. ~640ms window at 50ms spacing is about 13 probes, each
  // gap at least roughly one interval. The window is doubled from
  // 320ms: under parallel suite load sleep overshoot once cut a
  // 320ms window to 2 probes, below the >=3 rhythm floor.
  const times = []
  const started = Date.now()
  const result = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 640, pollMs: 50,
    probe: async () => {
      times.push(Date.now() - started)
      return { state: "challenge" }
    }
  })
  expect(result.cleared).toBe(false)
  expect(result.polls).toBe(times.length)
  expect(times.length).toBeGreaterThanOrEqual(3)
  expect(times.length).toBeLessThanOrEqual(14)
  for (let i = 1; i < times.length; i++)
    expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(40)
  expect(Date.now() - started).toBeGreaterThanOrEqual(600)
  expect(Date.now() - started).toBeLessThan(4_000)
}, 10_000)

test("early-returning sleep cannot busy-loop the poll", async () => {
  // A sleep that resolves immediately (broken/injected) must not
  // spin probes: the remainder of each interval is waited out.
  let probes = 0
  const started = Date.now()
  const result = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 200, pollMs: 40,
    sleep: async () => {},
    probe: async () => { probes++; return { state: "challenge" } }
  })
  expect(result.cleared).toBe(false)
  expect(probes).toBeLessThanOrEqual(8)
  expect(Date.now() - started).toBeGreaterThanOrEqual(180)
  expect(Date.now() - started).toBeLessThan(2_000)
}, 10_000)

test("abort listeners do not leak per poll or on abort", async () => {
  const controller = new AbortController()
  const result = await waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 170, pollMs: 25, signal: controller.signal,
    probe: async () => ({ state: "challenge" })
  })
  expect(result.polls).toBeGreaterThanOrEqual(3)
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
  const aborted = new AbortController()
  const pending = waitForHumanClearance({}, siteById("arena"), {
    timeoutMs: 60_000, pollMs: 5_000, signal: aborted.signal,
    probe: async () => ({ state: "challenge" })
  })
  setTimeout(() => aborted.abort(), 30)
  const abortedResult = await pending
  expect(abortedResult.aborted).toBe(true)
  expect(getEventListeners(aborted.signal, "abort")).toHaveLength(0)
}, 10_000)
