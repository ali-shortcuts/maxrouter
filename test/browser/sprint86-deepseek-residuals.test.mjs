// Sprint 86 deepseek-residuals lane regressions:
// D4/D8/D35-7/H22-7/D31-10/D31-11 already-fixed evidence is in
// the lane report; this file pins the fixes landed here:
// R11 invisible toggle outline/border, H22-9 toggle busy/draft
// re-guard, D35-9/H22-12 final-scan drift, D31-7 duplicate
// target across windows, D31-9 trusted user clear, D35-3
// done-marker baseline, D35-6 quota-unknown veto, D35-10
// fresh-chat busy recheck, H61-7 finalGate model order,
// H61-8 Send scope vs filled composer, H61-9 sniffer label
// vocabulary, H22-8 catalogue scope pass-through.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  captureStructuralSnapshot, collectPickerRows,
  compactSnifferDetail, resolveSendControl
} from "../../src/browser/ui.mjs"
import {
  classifyDeepSeekToggleStyle, selectDeepSeekMode,
  sendDeepSeekChat
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const uiSource = readFileSync(
  new URL("../../src/browser/ui.mjs", import.meta.url), "utf8")

describe("R11 invisible toggle styling is never on-proof", () => {
  const neutral = { color: "rgb(55, 65, 81)",
    backgroundColor: "rgba(0, 0, 0, 0)" }
  test("blue outline colour with no rendered outline reads off", () => {
    expect(classifyDeepSeekToggleStyle({ ...neutral,
      outlineColor: "rgb(37, 99, 235)",
      outlineStyle: "none", outlineWidth: "0px" })).toBe("off")
    expect(classifyDeepSeekToggleStyle({ ...neutral,
      borderColor: "rgb(37, 99, 235)",
      borderTopColor: "rgb(37, 99, 235)",
      borderTopStyle: "hidden", borderTopWidth: "0px" })).toBe("off")
    expect(classifyDeepSeekToggleStyle({ ...neutral,
      boxShadow: "rgb(37, 99, 235) 0px 0px 0px 0px" })).toBe("off")
  })
  test("rendered blue outline/border still reads on", () => {
    expect(classifyDeepSeekToggleStyle({ ...neutral,
      outlineColor: "rgb(37, 99, 235)",
      outlineStyle: "solid", outlineWidth: "2px" })).toBe("on")
    expect(classifyDeepSeekToggleStyle({ ...neutral,
      borderTopColor: "rgb(37, 99, 235)",
      borderTopStyle: "solid", borderTopWidth: "1px" })).toBe("on")
  })
})

const BLUE = { color: "rgb(37, 99, 235)",
  backgroundColor: "rgba(37, 99, 235, 0.12)" }
const NEUTRAL = { color: "rgb(55, 65, 81)",
  backgroundColor: "rgba(0, 0, 0, 0)",
  borderColor: "rgb(209, 213, 219)" }
const toggle = (style) => ({ count: 1, style,
  rect: { centerX: 100, centerY: 620 }, hit: { ok: true } })
const deepSeekScan = (overrides = {}) => ({
  origin: "https://chat.deepseek.com", pathname: "/",
  urlKey: "k1", composerCount: 1, composerRect: null,
  composerValue: "", composerEditable: true,
  deepThink: toggle(NEUTRAL), search: toggle(NEUTRAL),
  unnamedButtons: [], composerAttachments: 0,
  sendProof: { kind: "pair", count: 2,
    sendRect: { centerX: 700, centerY: 620 }, hit: { ok: true } },
  newChatCount: 1, newChatRect: null, readAloudCount: 0,
  usageCostCount: 0, answers: [], answerShapeAmbiguous: false,
  busy: false, animatedCount: 0, errorKind: null,
  challenge: false, termsOverlay: false, loginWall: false,
  freshHeading: true, ...overrides
})

describe("H22-9 toggle loop re-proves busy/draft before each click", () => {
  test("busy appearing before the second toggle blocks its click", async () => {
    const scans = [
      deepSeekScan(), // initial: both off, idle, empty
      deepSeekScan(), // deepThink already matches (off)
      deepSeekScan({ busy: true }) // search scan: generation started
    ]
    let reads = 0, clicks = 0
    const page = {
      url: () => "https://chat.deepseek.com/",
      evaluate: async () => scans[Math.min(reads++, scans.length - 1)],
      mouse: { click: async () => { clicks++ } }
    }
    const error = await selectDeepSeekMode(page,
      { value: "deepseek-chat:search-on+deepthink-off" })
      .then(() => null, (caught) => caught)
    expect(error?.code).toBe("BROWSER_CONVERSATION_BUSY")
    expect(error?.innerStage).toBe("deepseek-busy")
    expect(error?.notDispatched).toBe(true)
    expect(clicks).toBe(0)
  })
  test("draft appearing before a toggle click blocks it", async () => {
    const scans = [deepSeekScan(), deepSeekScan(),
      deepSeekScan({ composerValue: "user draft" })]
    let reads = 0, clicks = 0
    const page = {
      url: () => "https://chat.deepseek.com/",
      evaluate: async () => scans[Math.min(reads++, scans.length - 1)],
      mouse: { click: async () => { clicks++ } }
    }
    const error = await selectDeepSeekMode(page,
      { value: "deepseek-chat:search-on+deepthink-off" })
      .then(() => null, (caught) => caught)
    expect(error?.innerStage).toBe("deepseek-toggle-empty-composer")
    expect(clicks).toBe(0)
  })
})

describe("D35-9/H22-12 final-scan drift resets, never loses or serves", () => {
  test("mode drift on the final scan re-proves and returns", async () => {
    const prompt = "hello deepseek"
    const on = { search: toggle(BLUE) }
    const done = deepSeekScan({ ...on, answers: ["the answer"],
      readAloudCount: 1, usageCostCount: 1 })
    const scans = [
      deepSeekScan(on), // initial
      deepSeekScan(on), // pre-fill
      deepSeekScan({ ...on, composerValue: prompt }), // after fill
      deepSeekScan({ ...on, composerValue: prompt }), // final gate
      deepSeekScan({ ...on, busy: true }), // generation evidence
      ...Array(9).fill(done), // candidate stability window
      deepSeekScan({ answers: ["the answer"], // final scan: mode drifted
        readAloudCount: 1, usageCostCount: 1 }),
      ...Array(9).fill(done), // re-prove stability
      done, // final scan clean
      done // confirm scan clean
    ]
    let reads = 0, clicks = 0
    const composer = {
      filter: () => composer,
      count: async () => 1,
      inputValue: async () => prompt,
      evaluate: async () => ({ ok: true, value: prompt })
    }
    const page = {
      url: () => "https://chat.deepseek.com/",
      evaluate: async () => scans[Math.min(reads++, scans.length - 1)],
      locator: () => composer,
      mouse: { click: async () => { clicks++ } }
    }
    const answer = await sendDeepSeekChat(page, siteById("deepseek"), {
      prompt, expectedAnswers: 0, timeoutMs: 30_000,
      expectedModel: { value: "deepseek-chat:search-on+deepthink-off" },
      expectedDrafts: []
    })
    expect(answer).toBe("the answer")
    expect(clicks).toBe(1)
  }, 30_000)
})

const pickerRow = (value, posinset) => ({
  value, name: `Model ${value}`, badges: [], disabled: false,
  upgrade: false, locked: false, checked: false,
  posinset, setsize: 3
})
const pickerProbe = (overrides = {}) => ({
  rendered: 2, setSize: 3, setSizes: [3], hasPosinset: true,
  maxPosinset: 3, scrollable: true, scrollTop: 0,
  atBottom: false, windowSignals: [], scrolled: false,
  filter: { present: false, count: 0, prefilled: false,
    composerInsideMenu: false, filterIsComposer: false,
    chips: { present: false, labels: [], activeLabels: [] } },
  ...overrides
})
function pickerPage(windows) {
  let index = 0
  const locator = {
    filter: () => locator,
    evaluateAll: async (fn, arg) => {
      if (arg.action === "scroll" || arg.action === "scrollUp") {
        index += arg.action === "scroll" ? 1 : -1
        const win = windows[Math.max(0, Math.min(index,
          windows.length - 1))]
        return { rows: win.rows,
          probe: { ...win.probe, scrolled: true } }
      }
      return windows[Math.max(0, Math.min(index,
        windows.length - 1))]
    }
  }
  return { locator: () => locator }
}
const PICKER_SELECTORS = { composer: "#c", send: "#s",
  modelTrigger: "#t", modelOptions: '[role="menuitemradio"]',
  modelIdAttribute: "data-testid" }

describe("D31-7 duplicate target rows across windows refuse", () => {
  test("second target position in a later window is ambiguous", async () => {
    const page = pickerPage([
      { rows: [pickerRow("target", 1), pickerRow("b", 2)],
        probe: pickerProbe() },
      { rows: [pickerRow("b", 2), pickerRow("target", 3)],
        probe: pickerProbe({ atBottom: true, scrollTop: 100 }) }
    ])
    const error = await collectPickerRows(page, PICKER_SELECTORS,
      { targetValue: "target", settleMs: 1, stabilityMs: 1 })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("duplicate target rows")
    expect(error?.innerStage).toBe("picker-discover")
  })
  test("unique target is collected whole and brought back", async () => {
    const page = pickerPage([
      { rows: [pickerRow("target", 1), pickerRow("b", 2)],
        probe: pickerProbe() },
      { rows: [pickerRow("b", 2), pickerRow("c", 3)],
        probe: pickerProbe({ atBottom: true, scrollTop: 100 }) }
    ])
    const collected = await collectPickerRows(page, PICKER_SELECTORS,
      { targetValue: "target", settleMs: 1, stabilityMs: 1 })
    expect(collected.targetFound).toBe(true)
    expect(collected.targetRow.value).toBe("target")
    expect(collected.rawRows).toHaveLength(3)
  })
})

const rect = (left, top, width, height) => ({
  left, top, width, height, right: left + width,
  bottom: top + height })
function fakeNode({ tag = "DIV", type = null, label = null,
  rect: nodeRect, parent = null, stamp = null }) {
  const node = {
    tagName: tag, type, form: null, parentElement: parent,
    attrs: {}, __maxrouterComposerKey: stamp,
    __style: { display: "block", visibility: "visible",
      opacity: "1", pointerEvents: "auto" },
    getBoundingClientRect: () => nodeRect,
    getAttribute: (name) => name === "aria-label" ? label
      : node.attrs[name] ?? null,
    setAttribute: (name, value) => { node.attrs[name] = value },
    removeAttribute: (name) => { delete node.attrs[name] },
    matches: (selector) => selector === ":disabled" ? false : false,
    contains: (other) => {
      for (let n = other; n; n = n.parentElement)
        if (n === node) return true
      return false
    },
    closest: () => null,
    getRootNode: () => ({})
  }
  return node
}

describe("H61-8 Send scope binds the filled composer", () => {
  test("foreign Ask beside a foreign composer never wins", async () => {
    const row = fakeNode({ rect: rect(90, 590, 1100, 70) })
    const realComposer = fakeNode({ tag: "TEXTAREA",
      rect: rect(100, 600, 400, 50), parent: row, stamp: "stamp-1" })
    const realAsk = fakeNode({ tag: "BUTTON", type: "submit",
      label: "Ask", rect: rect(520, 605, 40, 40), parent: row })
    const foreignComposer = fakeNode({ tag: "TEXTAREA",
      rect: rect(800, 600, 300, 50), parent: row })
    const foreignAsk = fakeNode({ tag: "BUTTON", type: "submit",
      label: "Ask", rect: rect(1120, 595, 90, 60), parent: row })
    const all = [realComposer, foreignComposer, realAsk, foreignAsk]
    globalThis.document = {
      querySelectorAll: (selector) =>
        selector === "[data-maxrouter-send]"
          ? all.filter((n) => n.attrs["data-maxrouter-send"])
          : selector === "#c" ? [realComposer, foreignComposer]
            : [realAsk, foreignAsk]
    }
    globalThis.innerWidth = 1400
    globalThis.innerHeight = 800
    globalThis.getComputedStyle = (node) => node.__style
    const page = { evaluate: async (fn, arg) => fn(arg),
      locator: (selector) => ({ selector }) }
    await resolveSendControl(page, { composer: "#c", send: "#s" },
      { settleMs: 250, composerStamp: "stamp-1" })
    expect(realAsk.attrs["data-maxrouter-send"]).toBeTruthy()
    expect(foreignAsk.attrs["data-maxrouter-send"]).toBeUndefined()
  })
})

describe("H61-9 sniffer labels are a closed vocabulary", () => {
  test("private label/testid/name never enter the snapshot", async () => {
    const page = {
      viewportSize: () => ({ width: 1280, height: 800 }),
      locator: () => ({ filter: () => ({ count: async () => 1 }) }),
      evaluate: async (fn, arg) => arg === "#c" ? {
        modeLabel: null,
        composer: { tag: "textarea", name: "ali-private-name",
          placeholderPresent: true, editable: true },
        buttons: [
          { role: "button", label: "Ali Hekmati", type: "button",
            testid: "ali-account-button", disabled: false,
            w: 40, h: 40, pos: "right" },
          { role: "button", label: "Send", type: "submit",
            testid: "send-button", disabled: false,
            w: 40, h: 40, pos: "right" }
        ]
      } : false
    }
    const snapshot = await captureStructuralSnapshot(page,
      { composer: "#c" }, { stage: "send" })
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain("Ali")
    expect(serialized).not.toContain("ali-")
    expect(snapshot.buttons[0].label).toBeNull()
    expect(snapshot.buttons[1].label).toBe("Send")
    expect(compactSnifferDetail(snapshot)).toContain("btns=Send")
    expect(compactSnifferDetail({ counts: {},
      buttons: [{ label: "Private Chat Title" }] })).toBeNull()
  })
})

describe("gate-order wiring (D35-3/D35-6/D35-10/H61-7/D31-9/H22-8)", () => {
  test("done-marker baseline unknown disables the leg", () => {
    expect(uiSource).toContain("Number.isInteger(preDoneCount)")
    const at = uiSource.indexOf("const preDoneCount")
    expect(uiSource.slice(at, at + 300)).toContain("null")
  })
  test("quota unknown vetoes completion serving", () => {
    const at = uiSource.indexOf('quotaGateRaw?.kind === "unknown"')
    expect(at).toBeGreaterThan(-1)
    expect(uiSource.slice(at, at + 400)).toContain("continue")
  })
  test("fresh-chat busy is re-proved at the click", () => {
    const at = uiSource.indexOf("D35-10:")
    const click = uiSource.indexOf(
      'clickUIControl(button, { stage: "new-chat-click"', at)
    expect(at).toBeGreaterThan(-1)
    expect(click).toBeGreaterThan(at)
    expect(uiSource.slice(at, click))
      .toContain("hasActiveGeneration")
  })
  test("model proof is last in finalGate", () => {
    const gate = uiSource.slice(uiSource.indexOf("const finalGate"),
      uiSource.indexOf("await finalGate()"))
    expect(gate.indexOf("proveExpectedModel()"))
      .toBeGreaterThan(gate.indexOf("composer-readback"))
    expect(gate.indexOf("proveExpectedModel()"))
      .toBeGreaterThan(gate.indexOf("hasGemmaQuotaGate"))
  })
  test("trusted user clear blocks hydration refill", () => {
    expect(uiSource).toContain("__maxrouterUserEdited")
    expect(uiSource).toContain("event?.isTrusted")
  })
  test("catalogue scope reaches completeness assessment", () => {
    const at = uiSource.indexOf("assessCatalogueCompleteness({")
    const call = uiSource.slice(at, at + 500)
    expect(call).toContain("mode: scope.mode")
    expect(call).toContain("modality: scope.modality")
    expect(call).toContain("provider: scope.provider")
  })
  test("picker link proof never skips an unresolvable trigger", () => {
    // Whole function body, not a fixed-width slice: the settle
    // comment grew past the old 700-character window and cut the
    // guard identifier in half. Both refusals are exact: an
    // unresolvable trigger and a disproven container link throw
    // pickerOwnershipUnproven, never a skipped proof.
    const at = uiSource.indexOf("async function assertPickerLinkIntact")
    expect(at).toBeGreaterThan(-1)
    const body = uiSource.slice(at,
      uiSource.indexOf("\nasync function ", at + 1))
    expect(body).toContain("if (!trigger)\n"
      + "    throw pickerOwnershipUnproven(page, selectors,\n"
      + "      \"the model picker trigger no longer resolves "
      + "after collection\")")
    expect(body).toContain(
      "if (await pickerLinkProof(trigger, options, signal) === false)\n"
      + "    throw pickerOwnershipUnproven(page, selectors,")
  })
})
