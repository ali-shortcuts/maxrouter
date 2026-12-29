// Bug hunt cycle 45 lane B regressions (H44-2/H44-3, runtime):
// H44-2: modelTestProbe never read key.auth, so one live session
// could mint both guest and signed-in claims. Every probe method
// now verifies live auth against the claim identity first and
// fails closed blocked (MODEL_TEST_AUTH_UNVERIFIED/MISMATCH,
// innerStage model-test-auth-verify) before dispatch.
// H44-3: discovery/connectedPage adopted unmanaged user tabs and
// could navigate an open thread view home. Unmanaged tabs are
// never adopted or navigated; discovery opens its own managed
// catalogue tab or refuses precise. Managed warm/catalogue tabs
// still serve discovery.
// Synthetic stub surfaces only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

// Fake page: url/closed state, goto recorder, assistant-answer
// count for conversation evidence.
function fakePage(initialUrl, { answers = 0, closed = false } = {}) {
  let url = initialUrl
  const page = {
    navigations: [],
    answers,
    closed,
    url: () => url,
    isClosed: () => page.closed,
    goto: async (target) => {
      page.navigations.push(target)
      // 914e9787 (cycle 81 H79-12): navigation success binds the
      // final document origin, so a real goto moves page.url().
      url = target
      return { status: () => 200 }
    },
    close: async () => { page.closed = true },
    locator: () => ({
      filter: () => ({ count: async () => page.answers })
    }),
    context: () => page.ownerContext ?? null
  }
  return page
}
const GEMMA = "https://gemmaai.online/chat"

describe("H44-2 probe claims bind to verified live auth", () => {
  test("arena guest session cannot mint signed-in; signed-in shape verifies", async () => {
    const runtime = new BrowserRuntime("arena")
    const records = []
    runtime.recordBug = async (record) => { records.push(record) }
    const page = fakePage("https://arena.ai/")
    runtime.cataloguePages.set("p1", page)
    const key = (auth) => ({ site: "arena", model: "m1", auth })
    try {
      runtime.arenaCandidateDriver.snapshot = async () => ({
        newChat: { count: 0 }, composer: { count: 1 },
        modelTrigger: { count: 1 }, loginCount: 1, answers: []
      })
      expect(await runtime.verifyModelTestAuth("p1", key("guest")))
        .toBe("guest")
      const mismatch = await rejects(
        runtime.verifyModelTestAuth("p1", key("signed-in")))
      expect(mismatch.message).toStartWith("MODEL_TEST_AUTH_MISMATCH")
      expect(mismatch.innerStage).toBe("model-test-auth-verify")
      expect(mismatch.authState).toBe("guest")
      expect(mismatch.notDispatched).toBe(true)
      expect(mismatch.nextStep).toContain("sign in manually")
      expect(records.at(-1)).toMatchObject({
        step: "model-test-auth-verify", outcome: "blocked",
        code: "MODEL_TEST_AUTH_MISMATCH",
        innerStage: "model-test-auth-verify", authState: "guest",
        dispatchCount: 0
      })
      runtime.arenaCandidateDriver.snapshot = async () => ({
        newChat: { count: 1 }, composer: { count: 1 },
        modelTrigger: { count: 1 }, loginCount: 0, answers: []
      })
      expect(await runtime.verifyModelTestAuth("p1", key("signed-in")))
        .toBe("signed-in")
      const guestMismatch = await rejects(
        runtime.verifyModelTestAuth("p1", key("guest")))
      expect(guestMismatch.message).toStartWith("MODEL_TEST_AUTH_MISMATCH")
      expect(guestMismatch.authState).toBe("signed-in")
      // Ambiguous shape verifies neither state.
      runtime.arenaCandidateDriver.snapshot = async () => ({
        newChat: { count: 0 }, composer: { count: 1 },
        modelTrigger: { count: 1 }, loginCount: 0, answers: []
      })
      for (const auth of ["guest", "signed-in"]) {
        const unverified = await rejects(
          runtime.verifyModelTestAuth("p1", key(auth)))
        expect(unverified.message)
          .toStartWith("MODEL_TEST_AUTH_UNVERIFIED")
        expect(unverified.innerStage).toBe("model-test-auth-verify")
      }
    } finally { await runtime.dispose() }
  })

  test("no managed live tab and missing auth fail closed unverified", async () => {
    const runtime = new BrowserRuntime("gemma")
    runtime.recordBug = async () => {}
    try {
      for (const auth of ["guest", "signed-in"]) {
        const error = await rejects(runtime.verifyModelTestAuth("p1",
          { site: "gemma", model: "m1", auth }))
        expect(error.message).toStartWith("MODEL_TEST_AUTH_UNVERIFIED")
        expect(error.nextStep).toContain("refresh models")
      }
      const noAuth = await rejects(runtime.verifyModelTestAuth("p1",
        { site: "gemma", model: "m1" }))
      expect(noAuth.message).toStartWith("MODEL_TEST_AUTH_UNVERIFIED")
    } finally { await runtime.dispose() }
  })

  test("probe dispatch and listing refuse on auth mismatch, zero dispatch", async () => {
    const runtime = new BrowserRuntime("gemma")
    const row = { id: "m1", name: "M1", value: "m1",
      identity: { mode: null, modality: null, provider: null } }
    runtime.catalogueFor = async () => new Map([["m1", row]])
    runtime.resolveCatalogueModel = () => row
    runtime.models = async () => {
      const models = new Map([["m1", row]])
      models.catalogue = { complete: true }
      return models
    }
    // Live session is guest; signed-in identity must refuse.
    runtime.verifyModelTestAuth = async (profile, key) => {
      if (key.auth !== "guest") {
        const error = new Error("MODEL_TEST_AUTH_MISMATCH: guest session")
        error.innerStage = "model-test-auth-verify"
        throw error
      }
      return "guest"
    }
    let dispatches = 0
    runtime.chatTurn = async () => {
      dispatches++
      return { text: "ok", toolCall: null, conversationId: "c1",
        dispatchCount: 1, answerCountBefore: 0, answerCountAfter: 1,
        completionStable: true, onlyNewTurnSent: true }
    }
    try {
      const probe = await runtime.modelTestProbe("p1")
      const signedIn = { site: "gemma", model: "m1", auth: "signed-in" }
      const guest = { site: "gemma", model: "m1", auth: "guest" }
      await rejects(probe.listModels(signedIn))
      await rejects(probe.sendTurn({ key: signedIn, tier: 2,
        prompt: "hi", conversation: "fresh" }))
      await rejects(probe.selectModel(signedIn))
      expect(dispatches).toBe(0)
      // Same session, matching guest identity: listing + turn pass.
      expect((await probe.listModels(guest)).models).toHaveLength(1)
      expect((await probe.sendTurn({ key: guest, tier: 2,
        prompt: "hi", conversation: "fresh" })).answerText).toBe("ok")
      expect(dispatches).toBe(1)
      // Key without explicit auth mints nothing.
      const invalid = await rejects(probe.listModels(
        { site: "gemma", model: "m1" }))
      expect(invalid.message).toStartWith("MODEL_TEST_KEY_INVALID")
    } finally { await runtime.dispose() }
  })
})

describe("H44-3 unmanaged tabs are never adopted or navigated", () => {
  test("closed anchor: unmanaged same-origin tab is not adopted", async () => {
    const runtime = new BrowserRuntime("gemma")
    const anchor = fakePage(GEMMA, { closed: true })
    const userTab = fakePage(GEMMA, { answers: 2 })
    const context = { pages: () => [userTab], close: async () => {} }
    userTab.ownerContext = context
    runtime.contexts.set("p1", context)
    runtime.connectedPages.set("p1", anchor)
    try {
      const error = await rejects(runtime.connectedPage("p1"))
      expect(error.message).toStartWith("BROWSER_SESSION_TAB_CLOSED")
      expect(error.innerStage).toBe("connected-tab-closed")
      expect(error.nextStep).toContain("never adopted")
      expect(runtime.cataloguePages.get("p1")).toBeUndefined()
      expect(runtime.connectedPages.get("p1")).toBe(anchor)
      expect(userTab.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })

  test("closed anchor: managed warm tab still promotes", async () => {
    const runtime = new BrowserRuntime("gemma")
    const anchor = fakePage(GEMMA, { closed: true })
    const warm = fakePage(GEMMA)
    const userTab = fakePage(GEMMA, { answers: 1 })
    const context = { pages: () => [userTab, warm], close: async () => {} }
    runtime.contexts.set("p1", context)
    runtime.connectedPages.set("p1", anchor)
    runtime.pool("p1").warmPages.set(warm, Date.now())
    try {
      expect(await runtime.connectedPage("p1")).toBe(warm)
      expect(runtime.cataloguePages.get("p1")).toBe(warm)
      expect(userTab.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })

  test("profile reopen: thread tab is refused, never recorded or navigated", async () => {
    const runtime = new BrowserRuntime("gemma")
    const thread = fakePage(GEMMA, { answers: 3 })
    runtime.context = async () => ({ pages: () => [thread], close: async () => {} })
    try {
      const error = await rejects(runtime.connectedPage("p1"))
      expect(error.message)
        .toStartWith("BROWSER_DISCOVERY_WOULD_DISTURB")
      expect(error.innerStage).toBe("unmanaged-thread-tab")
      expect(runtime.connectedPages.get("p1")).toBeUndefined()
      expect(thread.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })

  test("discovery opens its own managed tab instead of navigating thread tabs", async () => {
    const runtime = new BrowserRuntime("gemma")
    const anchor = fakePage(GEMMA, { answers: 1 })
    const thread = fakePage(GEMMA, { answers: 2 })
    const dedicated = fakePage("about:blank")
    const context = {
      pages: () => [anchor, thread, dedicated],
      newPage: async () => dedicated,
      close: async () => {}
    }
    runtime.contexts.set("p1", context)
    runtime.connectedPages.set("p1", anchor)
    runtime.cataloguePages.set("p1", thread)
    let discoveredOn = null
    runtime.discoverOnPage = async (page) => {
      discoveredOn = page
      return new Map()
    }
    try {
      await runtime.discoverCatalogue("p1")
      expect(discoveredOn).toBe(dedicated)
      expect(runtime.cataloguePages.get("p1")).toBe(dedicated)
      expect(thread.navigations).toEqual([])
      expect(anchor.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })

  test("layout-changed conversation on a pre-existing tab is not navigated home", async () => {
    const runtime = new BrowserRuntime("gemma")
    const catalogue = fakePage(GEMMA)
    runtime.cataloguePages.set("p1", catalogue)
    runtime.discoverOnPage = async () => {
      // Conversation evidence appears during the read (Reply
      // shape): navigate-home recovery must refuse on this
      // pre-existing tab instead of destroying the thread view.
      catalogue.answers = 1
      throw new Error("BROWSER_LAYOUT_CHANGED: no picker")
    }
    try {
      const error = await rejects(runtime.discoverCatalogue("p1"))
      expect(error.message)
        .toStartWith("BROWSER_DISCOVERY_WOULD_DISTURB")
      expect(error.innerStage).toBe("catalogue-conversation-no-picker")
      expect(error.nextStep).toContain("never navigated home")
      expect(catalogue.navigations).toEqual([])
    } finally { await runtime.dispose() }
  })
})
