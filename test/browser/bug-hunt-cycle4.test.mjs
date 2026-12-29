// Bug hunt cycle 4 regressions:
// H1: native-host stdin-end handler referenced `let server`
// declared after a top-level token await — stdin ending during
// startup threw a TDZ ReferenceError instead of exiting cleanly.
// H2: MCP bin shutdown during startup closed nothing (harness/
// server still undefined) and exited 0 mid registry-migration.
// H3: JS uninstall lacked the PowerShell twin's root-home refusal;
// HOME="/" or USERPROFILE="C:\\" anchored recursive deletes at
// the filesystem/drive root.
// D3: Arena driver fixed 180-300ms single-sample waits read slow
// renders as layout drift/wrong section, and ambiguous() carried
// no innerStage for the bug monitor.
// Fixture evidence only: fake page / structural pins / local spawn
// smoke, no live claim.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { uninstallPlan } from "../../src/browser/uninstall.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { BUG_INNER_STAGES } from "../../src/browser/bug-monitor.mjs"

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8")

describe("H1 native-host TDZ", () => {
  test("server is declared once, before the stdin-end handler",
    async () => {
      const source = await read("../../bin/maxrouter-native-host.mjs")
      const declarations = source.match(/^let server\b/gm) ?? []
      expect(declarations.length).toBe(1)
      const declaredAt = source.indexOf("let server = null")
      const handlerAt = source.indexOf('process.stdin.on("end"')
      const tokenAwaitAt = source.indexOf(
        "await readExistingBrowserToken")
      expect(declaredAt).toBeGreaterThan(-1)
      expect(handlerAt).toBeGreaterThan(declaredAt)
      // The hazard window: handler registered before the token
      // await, so the declaration must precede both.
      expect(tokenAwaitAt).toBeGreaterThan(handlerAt)
    })
})

describe("H2 MCP shutdown during startup", () => {
  test("shutdown waits for startup to settle before close/exit",
    async () => {
      const source = await read("../../bin/maxrouter-mcp.mjs")
      const shutdownAt = source.indexOf("const shutdown")
      const shutdownBody = source.slice(shutdownAt,
        source.indexOf('process.once("SIGINT"', shutdownAt))
      expect(shutdownBody).toContain("await startupSettled")
      expect(shutdownBody.indexOf("await startupSettled"))
        .toBeLessThan(shutdownBody.indexOf("await close()"))
      expect(shutdownBody)
        .toContain("process.exit(process.exitCode ?? 0)")
      // Both startup outcomes release a waiting shutdown; the
      // failure path sets exit code 1 before releasing it, so a
      // queued shutdown can never dress failure as clean exit 0.
      expect(source.match(/markStartupSettled\(\)/g)?.length).toBe(2)
      const catchAt = source.indexOf("MCP_START_FAILED")
      const failure = source.slice(catchAt)
      expect(failure.indexOf("process.exitCode = 1"))
        .toBeLessThan(failure.indexOf("markStartupSettled()"))
    })

  test("stdin ending immediately exits 0 with no start failure",
    async () => {
      const home = await mkdtemp(join(tmpdir(), "maxrouter-mcp-h2-"))
      try {
        // fileURLToPath, not URL.pathname ("/D:/a/..." on
        // Windows): the spawned runtime cannot find that module.
        const child = spawn(process.execPath,
          [fileURLToPath(new URL("../../bin/maxrouter-mcp.mjs",
            import.meta.url))],
          { env: { ...process.env, HOME: home },
            stdio: ["pipe", "pipe", "pipe"] })
        let stderr = ""
        child.stderr.on("data", (chunk) => { stderr += chunk })
        child.stdin.end()
        const code = await Promise.race([
          new Promise((resolve) => child.once("exit", resolve)),
          new Promise((resolve) =>
            setTimeout(() => resolve("timeout"), 15_000))
        ])
        if (code === "timeout") child.kill("SIGKILL")
        expect(code).toBe(0)
        expect(stderr).not.toContain("MCP_START_FAILED")
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }, 20_000)
})

describe("H3 uninstall root-home refusal", () => {
  test("filesystem/drive/UNC-share root homes are refused", () => {
    for (const [home, platform] of [
      ["/", "linux"],
      ["C:\\", "win32"],
      ["\\\\server\\share", "win32"]
    ]) {
      let error = null
      try { uninstallPlan({ env: {}, home, platform }) }
      catch (caught) { error = caught }
      expect(error?.message).toContain("INVALID_BROWSER_ENV_PATH")
      expect(error?.message).toContain("filesystem root")
      expect(error?.message).toContain("Nothing was deleted")
    }
  })

  test("ordinary homes still plan normally", () => {
    expect(uninstallPlan({ env: {}, home: "/home/ali",
      platform: "linux" }).root)
      .toBe("/home/ali/.local/share/maxrouter")
    expect(uninstallPlan({ env: {}, home: "C:\\Users\\Ali",
      platform: "win32" }).root)
      .toBe("C:\\Users\\Ali\\.local\\share\\maxrouter")
  })
})

// Fake Arena page: evaluate(arenaDom, {action, arg}) is scripted;
// the challenge probe evaluate(fn, selector) answers false.
function fakeArenaPage(state) {
  const snap = () => ({
    path: "/text",
    mode: { count: state.modeCount ?? 1, current: state.mode },
    modality: { count: state.modalityCount ?? 1,
      current: state.modality },
    modelTrigger: { count: 1 },
    composer: { count: 1, value: "", editable: true },
    send: { count: 0, enabled: false },
    newChat: { count: 1 },
    answers: [],
    generatingText: false,
    stop: { count: 0, enabled: false },
    termsDialog: false,
    loginCount: 0,
    errorCount: 0,
    quotaGate: null,
    mentions: [],
    modeOptions: state.modeOptionsVisible
      ? [{ title: "Chat", disabled: false },
        { title: "Agent", disabled: false }] : [],
    modalityOptions: state.modalityOptionsVisible
      ? [{ title: "Text", disabled: false },
        { title: "Code", disabled: false }] : [],
    picker: state.pickerOpen ? {
      dialogCount: 1, searchCount: 1, searchValue: "",
      filters: [
        { name: "Text", pressed: state.pressedFilter === "Text",
          count: 1, disabled: false },
        { name: "Code", pressed: state.pressedFilter === "Code",
          count: 1, disabled: false }
      ],
      rows: [{ rawName: "claude-fixture-1", selected: true,
        disabled: false, setSize: 1 }],
      scroll: { scrollable: false, atBottom: true,
        scrollerDetected: true }
    } : null
  })
  return {
    url: () => "https://arena.ai/text",
    isClosed: () => false,
    keyboard: { press: async () => { state.pickerOpen = false
      state.modeOptionsVisible = false
      state.modalityOptionsVisible = false } },
    evaluate: async (_fn, arg) => {
      if (typeof arg === "string") return false // challenge probe
      const { action } = arg
      state.actions.push(action)
      switch (action) {
        case "snapshot": return snap()
        case "clickModeTrigger":
          setTimeout(() => { state.modeOptionsVisible = true },
            state.modeOptionsDelayMs ?? 0)
          return { ok: true, count: 1 }
        case "clickModeOption":
          if (!state.modeOptionsVisible)
            return { ok: false, count: 0 }
          setTimeout(() => { state.mode = "Chat"
            state.modeOptionsVisible = false },
            state.modeSettleDelayMs ?? 0)
          return { ok: true, count: 1 }
        case "clickFilter":
          setTimeout(() => { state.pressedFilter = arg.arg.name },
            state.filterSettleDelayMs ?? 0)
          return { ok: true, count: 1 }
        default: return { ok: true, count: 1 }
      }
    }
  }
}
const baseState = (overrides = {}) => ({
  mode: "Chat", modality: "Text", pressedFilter: "Text",
  pickerOpen: false, modeOptionsVisible: false,
  modalityOptionsVisible: false, actions: [], ...overrides
})

describe("D3 Arena settle polls + ambiguous innerStage", () => {
  test("slow mode menu/settle no longer reads as drift", async () => {
    // Options render 450ms after the trigger click (old fixed
    // wait: 200ms, then the option click matched 0) and Mode
    // settles 600ms after the option click (old single sample at
    // 250ms read Agent and threw WRONG_SECTION).
    const state = baseState({ mode: "Agent",
      modeOptionsDelayMs: 450, modeSettleDelayMs: 600 })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => fakeArenaPage(state) })
    const started = Date.now()
    const settled = await driver.activateSection("text")
    expect(settled.section).toBe("text")
    expect(state.mode).toBe("Chat")
    expect(state.actions.filter(
      (a) => a === "clickModeOption").length).toBe(1)
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000)
  }, 15_000)

  test("slow picker filter settle still proves catalogue scope",
    async () => {
      const state = baseState({ pickerOpen: true,
        pressedFilter: "Code", filterSettleDelayMs: 500 })
      const driver = createArenaCandidateDriver()
      const models = await driver.discoverCatalogue(
        fakeArenaPage(state), { mode: "Chat", modality: "Text" })
      expect([...models.values()].map((row) => row.name))
        .toContain("claude-fixture-1")
      expect(models.catalogue.complete).toBe(true)
    }, 15_000)

  test("ambiguous mode/modality triggers carry exact innerStage",
    async () => {
      for (const [overrides, stage] of [
        [{ modeCount: 2 }, "arena-mode-trigger"],
        [{ modalityCount: 2 }, "arena-modality-trigger"]
      ]) {
        const state = baseState(overrides)
        const driver = createArenaCandidateDriver(
          { resolvePage: async () => fakeArenaPage(state) })
        let error = null
        try { await driver.activateSection("text") }
        catch (caught) { error = caught }
        expect(error?.code).toBe("BROWSER_LAYOUT_CHANGED")
        expect(error?.innerStage).toBe(stage)
        expect(BUG_INNER_STAGES).toContain(stage)
        expect(error?.notDispatched).toBe(true)
      }
    })
})
