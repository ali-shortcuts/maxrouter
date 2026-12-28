// Bug hunt cycle 66 Arena regressions (H65-1, H65-8):
// H65-1: the Arena origin was only proven when the page was
// resolved / a snapshot started; a tab that navigated off-origin
// after that proof still received mutating clicks/fills, leaking
// the prompt to a foreign site. Origin is now re-proven before
// every evaluate and atomically inside the page-side evaluate.
// H65-8: the mutating-entry guard read draft/attachment proof from
// a snapshot that reports value null / attachmentCount 0 whenever
// the composer is duplicated or unresolvable, so it failed open
// over a possibly foreign draft/attachment. A composer count other
// than exactly one now refuses every mutating entry.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { BUG_INNER_STAGES } from "../../src/browser/bug-monitor.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

const snapShape = (overrides = {}) => structuredClone({
  path: "/text", mode: { count: 1, current: "Chat" },
  modality: { count: 1, current: "Image" }, modelTrigger: { count: 1 },
  composer: { count: 1, name: "Ask anything…", value: "",
    editable: true, attachmentCount: 0, attachmentKinds: [] },
  send: { count: 0, enabled: false },
  newChat: { count: 1, kind: "button" },
  answers: [], answersAmbiguous: 0, generatingText: false,
  stop: { count: 0, enabled: false }, termsDialog: false,
  loginCount: 0, errorCount: 0, errorTexts: [], composerKey: "K1",
  urlKey: "U1", promptEcho: null, quotaGate: null, mentions: [],
  battleMode: false, picker: null, modeOptions: [],
  modalityOptions: [{ title: "Code", disabled: false }],
  ...overrides
})

describe("H65-1 Arena origin re-proven before every mutation", () => {
  test("tab navigating off-origin after the entry snapshot gets no click", async () => {
    let modality = "Image", snapshots = 0
    let currentUrl = "https://arena.ai/text"
    const clicks = []
    const page = {
      url: () => currentUrl,
      isClosed: () => false,
      keyboard: { press: async () => {} },
      async evaluate(fn, arg) {
        if (typeof arg === "string") return false
        const { action } = arg
        if (action === "snapshot") {
          const snap = snapShape()
          snap.modality.current = modality
          // Navigation lands after the last snapshot the old code
          // origin-checked; the mutating clicks must now refuse.
          if (++snapshots === 3)
            currentUrl = "https://evil.example/text"
          return snap
        }
        clicks.push(`${action} @ ${currentUrl}`)
        if (action === "clickModalityOption") modality = "Code"
        return { ok: true, what: action, count: 1 }
      }
    }
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    const error = await rejects(driver.activateSection("code"))
    expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(BUG_INNER_STAGES).toContain(error.innerStage)
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toContain("arena.ai")
    expect(clicks).toEqual([])
  })

  test("page-side foreignOrigin refusal becomes the exact origin error", async () => {
    // Simulates navigation between the driver-side check and the
    // evaluate running: arenaDom refuses atomically in-page and
    // the driver surfaces the same exact verdict, never a click.
    const page = {
      url: () => "https://arena.ai/text",
      isClosed: () => false,
      keyboard: { press: async () => {} },
      async evaluate(fn, arg) {
        if (typeof arg === "string") return false
        if (arg.action === "snapshot") return snapShape()
        return { ok: false, what: arg.action, count: 0,
          foreignOrigin: true }
      }
    }
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    const error = await rejects(driver.activateSection("code"))
    expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
  })

  test("unreadable page url fails closed before any evaluate", async () => {
    let evaluates = 0
    const page = {
      url: () => { throw new Error("gone") },
      isClosed: () => false,
      keyboard: { press: async () => {} },
      async evaluate() { evaluates++; return snapShape() }
    }
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    const error = await rejects(driver.activateSection("code"))
    expect(error.innerStage).toBe("origin-mismatch")
    expect(evaluates).toBe(0)
  })
})

describe("H65-1 page-side atomic origin proof", () => {
  test("arenaDom refuses every action on a foreign origin", async () => {
    let captured = null
    const page = {
      isClosed: () => false,
      url: () => "https://arena.ai/text",
      keyboard: { press: async () => {} },
      evaluate: async (fn, arg) => {
        if (!arg || typeof arg !== "object" || !arg.action) return false
        captured = fn
        return { answers: [], answersAmbiguous: 0 }
      }
    }
    await createArenaCandidateDriver().snapshot(page)
    expect(typeof captured).toBe("function")
    const saved = globalThis.location
    globalThis.location = { origin: "https://evil.example",
      pathname: "/text", href: "https://evil.example/text" }
    try {
      for (const action of ["snapshot", "clickSend", "fillComposer",
        "clickNewChat", "clickModalityOption"]) {
        const result = captured({ action, arg: { text: "prompt" } })
        expect(result.ok).toBe(false)
        expect(result.foreignOrigin).toBe(true)
      }
    } finally { globalThis.location = saved }
  })
})

describe("H65-8 mutating-entry guard fails closed on composer count", () => {
  const entryPage = (composer) => {
    const clicks = []
    let modality = "Image"
    const page = {
      url: () => "https://arena.ai/text",
      isClosed: () => false,
      keyboard: { press: async () => {} },
      async evaluate(fn, arg) {
        if (typeof arg === "string") return false
        const { action } = arg
        if (action === "snapshot") {
          const snap = snapShape({ composer })
          snap.modality.current = modality
          return snap
        }
        clicks.push(action)
        if (action === "clickModalityOption") modality = "Code"
        return { ok: true, what: action, count: 1 }
      }
    }
    return { page, clicks }
  }

  test("duplicated composer refuses section activation, zero clicks", async () => {
    const { page, clicks } = entryPage(
      { count: 2, name: null, value: null, editable: false,
        attachmentCount: 0, attachmentKinds: [] })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    const error = await rejects(driver.activateSection("code"))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("composer-fill")
    expect(BUG_INNER_STAGES).toContain(error.innerStage)
    expect(error.notDispatched).toBe(true)
    expect(error.message).toContain("2")
    expect(error.nextStep).toContain("composer")
    expect(clicks).toEqual([])
  })

  test("missing composer refuses section activation, zero clicks", async () => {
    const { page, clicks } = entryPage(
      { count: 0, name: null, value: null, editable: false,
        attachmentCount: 0, attachmentKinds: [] })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    const error = await rejects(driver.activateSection("code"))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("composer-fill")
    expect(error.notDispatched).toBe(true)
    expect(clicks).toEqual([])
  })

  test("unique empty composer still activates (no over-refusal)", async () => {
    const { page, clicks } = entryPage(
      { count: 1, name: "Ask anything…", value: "", editable: true,
        attachmentCount: 0, attachmentKinds: [] })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    await expect(driver.activateSection("code"))
      .resolves.toEqual({ section: "code" })
    expect(clicks).toEqual(
      ["clickModalityTrigger", "clickModalityOption"])
  })
})
