import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { reviewPublicUI, REVIEW_PICKERS, ARENA_SURFACES, ARENA_PUBLIC_REVIEW_PATHS, ARENA_SURFACE_PICKERS, reviewArenaSurfaceMenus, reviewModelPicker } from "../../scripts/review-public-ui.mjs"
import { arenaInspectionCommand, arenaModelInventory } from "../../bin/inspect-arena-menus.mjs"

test("public review cannot accidentally inspect a local browser or run without explicit opt in", async () => {
  const previous = process.env.MULTIVERSE_PUBLIC_UI_REVIEW
  delete process.env.MULTIVERSE_PUBLIC_UI_REVIEW
  try { await expect(reviewPublicUI()).rejects.toThrow("PUBLIC_UI_REVIEW_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_PUBLIC_UI_REVIEW
    else process.env.MULTIVERSE_PUBLIC_UI_REVIEW = previous
  }
})
test("public review is not chat acceptance and has no login, typing, cookie or trace capture", () => {
  const source = readFileSync(new URL("../../scripts/review-public-ui.mjs", import.meta.url), "utf8")
  expect(source).toContain("liveChatVerified: false")
  expect(source).toContain("browser.newContext(")
  expect(source).not.toMatch(/\.(?:fill|addCookies|cookies|storageState|screenshot|launchPersistentContext)\s*\(/)
  expect(source).not.toContain("ignoreHTTPSErrors")
  expect(source).not.toContain("process.env.GITHUB_TOKEN")
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8")
  expect(workflow).toContain("[public-ui-review]")
  expect(workflow).toContain("github.event_name == 'push'")
})

test("only three observed model triggers may be opened; missing/ambiguous triggers never click", async () => {
  expect(Object.keys(REVIEW_PICKERS).sort()).toEqual(["arena", "duckai", "gemma"])
  expect(await reviewModelPicker({}, "infinall")).toEqual({ status: "not-reviewed" })
  for (const count of [0, 2]) {
    const page = { locator: () => ({ filter: () => ({ count: async () => count }) }) }
    expect((await reviewModelPicker(page, "duckai")).status).toBe("missing-or-ambiguous-trigger")
  }
})

test("Arena-only public review excludes previously rate-limited routes and all other sites", () => {
  expect(ARENA_PUBLIC_REVIEW_PATHS).toEqual(["/direct", "/text/direct", "/side-by-side", "/agent", "/code"])
  expect(ARENA_SURFACES.filter((surface) => ARENA_PUBLIC_REVIEW_PATHS.includes(surface.path)).map((surface) => surface.id))
    .toEqual(["direct", "text-direct", "side-by-side", "agent", "code"])
  const source = readFileSync(new URL("../../scripts/review-public-ui.mjs", import.meta.url), "utf8")
  expect(source).toContain('process.env.MULTIVERSE_ARENA_SURFACE_REVIEW === "yes"')
  expect(source).toContain('SITES.filter((site) => site.id === "arena")')
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8")
  expect(workflow).toContain("[arena-surface-review]")
  expect(workflow).toContain("Arena public modes and model pickers (read-only)")
})

test("Arena public surfaces inspect observed Mode, Modality and up to two Model pickers without selecting", async () => {
  const events = []
  const menuControls = [{ tag: "button", attributes: { role: "option" }, text: "Public model option", visible: true, disabled: false }]
  const counts = new Map([
    [ARENA_SURFACE_PICKERS.mode, 1],
    [ARENA_SURFACE_PICKERS.modality, 1],
    [ARENA_SURFACE_PICKERS.model, 2]
  ])
  const page = {
    locator(selector) {
      if (selector === ARENA_SURFACE_PICKERS.mode || selector === ARENA_SURFACE_PICKERS.modality || selector === ARENA_SURFACE_PICKERS.model) {
        return {
          filter: () => ({
            count: async () => counts.get(selector),
            nth: (index) => ({
              isEnabled: async () => true,
              click: async () => events.push(`click:${selector}:${index}`)
            })
          })
        }
      }
      return { evaluateAll: async () => menuControls }
    },
    keyboard: { press: async (key) => events.push(`key:${key}`) }
  }
  const result = await reviewArenaSurfaceMenus(page, "arena")
  expect(result.mode.status).toBe("reviewed-read-only")
  expect(result.modality.status).toBe("reviewed-read-only")
  expect(ARENA_SURFACE_PICKERS.model).toContain('button[aria-label="Model"][aria-haspopup="dialog"]')
  expect(ARENA_SURFACE_PICKERS.model).toContain('button[aria-haspopup="dialog"]:has-text("Model")')
  expect(result.model.status).toBe("reviewed-read-only")
  expect(result.model.triggerCount).toBe(2)
  expect(result.model.pickers).toHaveLength(2)
  expect(events.filter((event) => event.startsWith("click:")).length).toBe(4)
  expect(events.filter((event) => event === "key:Escape")).toHaveLength(4)
  expect(await reviewArenaSurfaceMenus(page, "gemma")).toEqual({ status: "not-reviewed" })
})

test("guest message research requires an independent explicit opt-in and is limited to G4F", () => {
  const source = readFileSync(new URL("../../scripts/review-public-ui.mjs", import.meta.url), "utf8")
  expect(source).toContain('site.id === "g4f"')
  expect(source).toContain('process.env.MULTIVERSE_GUEST_CHAT_REVIEW === "yes"')
  expect(source.match(/await sendChat\(/g)).toHaveLength(1)
  expect(source).toContain('prompt: "Reply with the single word OK."')
  expect(source).not.toContain("row.guestChat.response =")
})

test("Arena inspector summarizes latest model labels per surface without merging stale catalogues", () => {
  const modelMenu = (labels) => ({
    kind: "model", optionCount: labels.length, truncated: false,
    options: labels.map((label, index) => ({ label, role: "option", disabled: index === 1, selected: index === 0 }))
  })
  const modeMenu = (label) => ({
    kind: "mode", options: [{ label, role: "option", disabled: false, selected: true }]
  })
  const snapshots = [
    // Deliberately out of timestamp order: the newest capture must win.
    { site: "arena", view: "direct", capturedAt: "2026-12-19T10:00:00Z", menus: [modelMenu(["Current model", "Common model"])] },
    { site: "arena", view: "direct", capturedAt: "2026-12-18T10:00:00Z", menus: [modelMenu(["Old model", "Common model"])] },
    { site: "arena", view: "side", capturedAt: "2026-12-19T10:01:00Z", menus: [modelMenu(["Common model"]), modelMenu(["Side-only model"])] },
    { site: "arena", view: "agent", capturedAt: "2026-12-19T10:02:00Z", menus: [modeMenu("Agent")] },
    { site: "arena", view: "code", capturedAt: "2026-12-19T10:03:00Z", menus: [modelMenu(["Code model"])] }
  ]
  const inventory = arenaModelInventory(snapshots)
  expect(inventory.format).toBe("multiverse-arena-model-inventory-v1")
  expect(inventory.capturedSurfaceCount).toBe(4)
  expect(inventory.byView.direct.modelPickers[0].options.map((option) => option.label))
    .toEqual(["Current model", "Common model"])
  expect(inventory.byView.direct.status).toBe("model-picker-observed")
  expect(inventory.byView.side.modelPickerCount).toBe(2)
  expect(inventory.byView.agent.status).toBe("no-model-picker-observed")
  expect(inventory.byView.agent.modeChoices[0].label).toBe("Agent")
  expect(inventory.byView.text.status).toBe("not-captured")
  expect(inventory.latestUniqueModelLabels.find((item) => item.label === "Common model").views)
    .toEqual(["direct", "side"])
  expect(inventory.latestUniqueModelLabels.some((item) => item.label === "Old model")).toBe(false)
  expect(inventory.latestUniqueModelLabels.find((item) => item.label === "Current model").enabledInObservedMenu).toBe(true)
  expect(inventory.captureHistory).toHaveLength(5)
})

test("Arena inspector supports explicit summary and clear commands", () => {
  expect(arenaInspectionCommand("summary")).toEqual({ action: "summary" })
  expect(arenaInspectionCommand("clear")).toEqual({ action: "clear" })
  expect(arenaInspectionCommand("view side")).toEqual({ action: "view", view: "side" })
  expect(arenaInspectionCommand("view agent")).toBeNull()
  expect(arenaInspectionCommand("view image")).toBeNull()
  expect(arenaInspectionCommand("view all")).toBeNull()
})
