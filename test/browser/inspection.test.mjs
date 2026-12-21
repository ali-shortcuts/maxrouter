import { test, expect } from "bun:test"
import { controlMetadata, ACTION_LABELS, CONTROL_SELECTOR, inspectionCommand, captureControls } from "../../bin/inspect-controls.mjs"

function node(tag, attrs = {}, text = "", parent = null) {
  const element = { tagName: tag.toUpperCase(), textContent: text, parentElement: parent, children: [], disabled: false,
    getAttribute: (name) => attrs[name] ?? null, getClientRects: () => [{}] }
  parent?.children.push(element)
  return element
}

test("inspection exports constant action hints and structural paths, never raw page metadata", () => {
  const root = node("html"), body = node("body", {}, "", root)
  const secret = "private-session@example.test"
  const a = node("button", { "aria-label": "Send message", title: secret, id: secret, class: secret }, "", body)
  const b = node("button", { "aria-label": secret, "aria-haspopup": "listbox", "aria-expanded": "true" }, secret, body)
  const c = node("textarea", { placeholder: secret, value: secret }, secret, body)
  const rows = controlMetadata([a, b, c], ACTION_LABELS)
  expect(rows[0].hints).toEqual(["send"])
  expect(rows[0].path).toBe("html:nth-of-type(1) > body:nth-of-type(1) > button:nth-of-type(1)")
  expect(rows[1].path).toEndWith("button:nth-of-type(2)")
  expect(rows[1].hints).toEqual([])
  expect(rows[1].popup).toBe("listbox")
  expect(rows[1].expanded).toBe("true")
  expect(JSON.stringify(rows)).not.toContain(secret)
  for (const key of ["textContent", "value", "title", "id", "class", "placeholder", "aria-label"]) expect(rows[0][key]).toBeUndefined()
})

test("inspection does not use fuzzy matches or reflect arbitrary attribute values", () => {
  const a = node("button", { role: "private-role", "aria-haspopup": "private-popup", "aria-selected": "private-state" }, "Send a message about my private account")
  const row = controlMetadata([a], ACTION_LABELS)[0]
  expect(row.hints).toEqual([])
  expect(row.path).toBeNull()
  expect(row.role).toBeUndefined()
  expect(row.popup).toBeUndefined()
  expect(row.selected).toBeUndefined()
  expect(JSON.stringify(row)).not.toContain("private")
})

test("inspection handles exact UI hints, hidden/disabled controls, and caps exported rows", () => {
  const a = node("button", { "aria-label": " NEW   CHAT ", "aria-disabled": "true" })
  a.getClientRects = () => []
  const b = node("button", { role: "menuitemradio", "aria-checked": "true" }, "unexported model name")
  const rows = controlMetadata([a, b], ACTION_LABELS)
  expect(rows[0].hints).toEqual(["newChat"])
  expect(rows[0].visible).toBe(false)
  expect(rows[0].disabled).toBe(true)
  expect(rows[1].role).toBe("menuitemradio")
  expect(rows[1].checked).toBe("true")
  expect(JSON.stringify(rows)).not.toContain("unexported model name")
  expect(controlMetadata(Array.from({ length: 510 }, () => a), ACTION_LABELS)).toHaveLength(500)
  expect(CONTROL_SELECTOR).toContain('[role="menuitemradio"]')
})

test("inspection accepts only bounded whole-second delays and explicit exit", () => {
  expect(inspectionCommand("")).toEqual({ seconds: 0 })
  expect(inspectionCommand(" Q ")).toEqual({ close: true })
  for (const seconds of [1, 10, 30]) expect(inspectionCommand(String(seconds))).toEqual({ seconds })
  for (const text of ["0", "31", "-1", "1.5", "1e2", "10;exit", "foo"]) expect(inspectionCommand(text)).toBeNull()
})

test("capture checks the origin and never performs focus, click or keyboard operations", async () => {
  const calls = []
  const page = {
    url: () => "https://duck.ai/",
    locator: (selector) => {
      calls.push(selector)
      return { evaluateAll: async () => ({ controls: [{ tag: "label" }], documentFocused: true }) }
    },
    evaluate: async () => true
  }
  const report = await captureControls(page, { url: "https://duck.ai/" })
  expect(report.documentFocused).toBe(true)
  expect(report.controls).toEqual([{ tag: "label" }])
  expect(calls).toHaveLength(1)
  page.url = () => "https://accounts.google.com/"
  await expect(captureControls(page, { url: "https://duck.ai/" })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  expect(calls).toHaveLength(1)
  for (const delay of [-1, 31, NaN, 1.5]) await expect(captureControls(page, { url: "https://duck.ai/" }, delay)).rejects.toThrow("INVALID_CAPTURE_DELAY")
})

test("inspection includes native radio state without its value or raw label", () => {
  const input = node("input", { type: "radio", value: "private-model-id" })
  input.checked = true
  const label = node("label", {}, "private-model-label")
  const rows = controlMetadata([input, label], ACTION_LABELS)
  expect(rows[0].checked).toBe(true)
  expect(JSON.stringify(rows)).not.toContain("private-model")
  expect(CONTROL_SELECTOR).toContain('input[type="radio"]')
  expect(CONTROL_SELECTOR).toContain("[tabindex]")
})

test("inspection distinguishes detached nodes, deep paths and shadow paths instead of unexplained null", () => {
  const root = node("html"), body = node("body", {}, "", root)
  let parent = body
  for (let depth = 0; depth < 30; depth++) parent = node("div", {}, "", parent)
  const deep = node("button", {}, "", parent)
  const detached = node("button")
  detached.isConnected = false
  const host = node("div", {}, "", body)
  const shadowButton = node("button")
  const shadowRoot = { host, children: [shadowButton] }
  shadowButton.parentNode = shadowRoot
  shadowButton.getRootNode = () => shadowRoot
  const rows = controlMetadata([deep, detached, shadowButton], ACTION_LABELS)
  expect(rows[0].pathStatus).toBe("complete")
  expect(rows[0].path).not.toBeNull()
  expect(rows[1].pathStatus).toBe("detached")
  expect(rows[1].connected).toBe(false)
  expect(rows[2].pathStatus).toBe("complete")
  expect(rows[2].rootKind).toBe("shadow")
  expect(rows[2].path).toContain(" >> css=button")
})


test("Arena menu inspector captures only visible Mode, Modality and Model labels", async () => {
  const {
    arenaMenuMetadata, safeArenaLabel, ARENA_MENU_SELECTOR
  } = await import("../../bin/inspect-arena-menus.mjs")
  expect(safeArenaLabel("vendor/model-v2")).toBe("vendor/model-v2")
  expect(safeArenaLabel("private@example.test")).toBe("[redacted]")
  expect(safeArenaLabel("https://example.test/private")).toBe("[redacted]")
  expect(safeArenaLabel("a".repeat(32))).toBe("[redacted]")

  const makeNode = (tagName, attrs = {}, textContent = "", children = []) => ({
    tagName: tagName.toUpperCase(), textContent, disabled: false,
    getAttribute: (name) => attrs[name] ?? null,
    getClientRects: () => [{}],
    matches: () => false,
    querySelectorAll: (selector) => {
      if (selector.includes("button") && selector.includes('role="option"')) return children
      if (selector.includes('role="option"')) return children.filter((x) => x.getAttribute("role") === "option" || x.getAttribute("role") === "menuitem")
      return children
    }
  })
  const chat = makeNode("div", { role: "option" }, "ChatCompare and test latest models")
  const agent = makeNode("div", { role: "option" }, "AgentLet agents do work")
  const mode = makeNode("div", { role: "listbox" }, "", [chat, agent])
  const modelOption = makeNode("div", { role: "option", "data-model-id": "private-backend-id", "aria-selected": "true" }, "MaxRouter")
  const model = makeNode("div", { role: "listbox", "aria-label": "Suggestions" }, "", [modelOption])
  const modalityOption = makeNode("button", { type: "button" }, "ImageGenerate and edit images")
  const modality = makeNode("div", { role: "dialog" }, "", [modalityOption])
  const ignored = makeNode("div", { role: "menu" }, "", [makeNode("div", { role: "menuitem" }, "Private conversation title")])
  const result = arenaMenuMetadata([mode, model, modality, ignored])
  expect(result.map((x) => x.kind)).toEqual(["mode", "model", "modality"])
  expect(result[0].options.map((x) => x.label)).toEqual(["ChatCompare and test latest models", "AgentLet agents do work"])
  expect(result[1].options).toHaveLength(1)
  expect(result[1].options[0]).toMatchObject({ label: "MaxRouter", role: "option", disabled: false, selected: true, locked: false, upgrade: false })
  expect(result[1].options[0].attributes).toMatchObject({ "data-model-id": true, "aria-selected": true })
  expect(result[1].options[0].state).toMatchObject({ ariaSelected: "true", ariaChecked: null })
  expect(result[2].options[0].label).toBe("ImageGenerate and edit images")
  expect(JSON.stringify(result)).not.toContain("private-backend-id")
  expect(JSON.stringify(result)).not.toContain("Private conversation title")
  expect(ARENA_MENU_SELECTOR).toContain('[role="dialog"]')
})

test("Arena inspector commands allow only fixed first-party views and read-only capture", async () => {
  const { arenaInspectionCommand, ARENA_VIEWS } = await import("../../bin/inspect-arena-menus.mjs")
  expect(arenaInspectionCommand("")).toEqual({ action: "capture", seconds: 0 })
  expect(arenaInspectionCommand("capture")).toEqual({ action: "capture", seconds: 0 })
  expect(arenaInspectionCommand("10")).toEqual({ action: "capture", seconds: 10 })
  expect(arenaInspectionCommand("view code")).toEqual({ action: "view", view: "code" })
  expect(arenaInspectionCommand("view text")).toEqual({ action: "view", view: "text" })
  expect(arenaInspectionCommand("view side")).toEqual({ action: "view", view: "side" })
  // Runbook scope only: Image/Video/Search (previously HTTP 429) and
  // Home/Direct/Agent are not inspector navigation targets.
  for (const view of ["image", "video", "search", "home", "direct", "agent"])
    expect(arenaInspectionCommand(`view ${view}`)).toBeNull()
  expect(arenaInspectionCommand("q")).toEqual({ action: "close" })
  for (const command of ["view https://evil.test", "view arbitrary", "send", "click model", "31", "-1"]) {
    expect(arenaInspectionCommand(command)).toBeNull()
  }
  expect(ARENA_VIEWS).toMatchObject({ direct: "/direct", text: "/text", side: "/side-by-side", agent: "/agent", code: "/code" })
})

test("Arena local inspector is manual-only and does not automate login, selection or submission", async () => {
  const { readFileSync } = await import("node:fs")
  const source = readFileSync(new URL("../../bin/inspect-arena-menus.mjs", import.meta.url), "utf8")
  expect(source).toContain("You may sign in manually")
  expect(source).toContain("never clicks a control")
  for (const operation of [".click(", ".fill(", ".press(", ".addCookies(", ".storageState(", ".screenshot("]) {
    expect(source).not.toContain(operation)
  }
  expect(source).not.toContain("data-model-id:")
})

const arenaMenu = (kind, options, extra = {}) => ({
  kind, label: extra.label ?? (kind === "model" ? "Model" : null),
  optionCount: extra.optionCount ?? options.length, truncated: extra.truncated === true,
  options: options.map((option) => typeof option === "string"
    ? { label: option, role: "option", disabled: false, selected: false }
    : { role: "option", disabled: false, selected: false, ...option })
})
const arenaSnap = (view, menus, capturedAt = "2026-12-19T10:00:00Z") => ({ site: "arena", view, capturedAt, menus })
const completeArenaSnap = (view, at) => arenaSnap(view, [
  arenaMenu("mode", [{ label: "Chat", selected: true }, "Agent"]),
  arenaMenu("modality", [
    { label: "Text", selected: view !== "code" },
    { label: "Code", selected: view === "code" }, "Image"]),
  arenaMenu("model", [{ label: "MaxRouter", selected: true }, "kimi-k3.1-pro-max", "gpt-6-luna-max"])
], at)

test("Arena summary codes Text/Code/Side-by-Side completeness and merges latest capture per menu kind", async () => {
  const { arenaModelInventory, arenaCaptureGuidance, ARENA_REQUIRED_VIEWS } =
    await import("../../bin/inspect-arena-menus.mjs")
  expect(ARENA_REQUIRED_VIEWS).toEqual(["text", "code", "side"])
  const captures = [
    // Mode/Modality captured first, Model in a later capture of the same view:
    // guided capture must retain both instead of latest-snapshot-wins losing menus.
    arenaSnap("text", [arenaMenu("mode", [{ label: "Chat", selected: true }, "Agent"]), arenaMenu("modality", [{ label: "Text", selected: true }, "Code"])]),
    arenaSnap("text", [arenaMenu("model", [{ label: "MaxRouter", selected: true }])], "2026-12-19T10:05:00Z"),
    completeArenaSnap("code", "2026-12-19T10:06:00Z"),
    arenaSnap("side", [arenaMenu("mode", ["Chat"]), arenaMenu("model", ["MaxRouter"])], "2026-12-19T10:07:00Z")
  ]
  const inventory = arenaModelInventory(captures)
  expect(inventory.byView.text.modeChoices.map((x) => x.label)).toEqual(["Chat", "Agent"])
  expect(inventory.byView.text.modalityChoices.map((x) => x.label)).toEqual(["Text", "Code"])
  expect(inventory.byView.text.capturedAtByKind).toEqual({
    mode: "2026-12-19T10:00:00Z", modality: "2026-12-19T10:00:00Z", model: "2026-12-19T10:05:00Z"
  })
  expect(inventory.completeness.code).toBe("ARENA_CAPTURE_PARTIAL")
  expect(inventory.completeness.complete).toBe(false)
  expect(inventory.completeness.surfaces.text.code).toBe("ARENA_SURFACE_COMPLETE")
  expect(inventory.completeness.surfaces.code.code).toBe("ARENA_SURFACE_COMPLETE")
  expect(inventory.completeness.surfaces.side).toMatchObject({
    code: "ARENA_SURFACE_PARTIAL_MISSING_MENUS", complete: false, missing: ["modality"]
  })
  expect(inventory.guidance).toContainEqual(expect.objectContaining({
    code: "ARENA_GUIDE_CAPTURE_MENU", view: "side", menu: "modality", command: "view side"
  }))

  const done = arenaModelInventory([
    completeArenaSnap("text", "2026-12-19T11:00:00Z"),
    completeArenaSnap("code", "2026-12-19T11:01:00Z"),
    completeArenaSnap("side", "2026-12-19T11:02:00Z")
  ])
  expect(done.completeness).toMatchObject({ code: "ARENA_CAPTURE_COMPLETE", complete: true, completeSurfaceCount: 3 })
  // Anonymous/undeclared captures are catalogue evidence only: the
  // owner must declare signed-in before summary is mapping-ready.
  expect(done.ownerMappingReady).toBe(false)
  expect(done.guidance).toEqual([expect.objectContaining({ code: "ARENA_GUIDE_DECLARE_AUTH_STATE", command: "signed-in" })])
  const signedDone = arenaModelInventory([
    completeArenaSnap("text", "2026-12-19T11:00:00Z"),
    completeArenaSnap("code", "2026-12-19T11:01:00Z"),
    completeArenaSnap("side", "2026-12-19T11:02:00Z")
  ], { authState: "signed-in" })
  // Menu completeness alone is no longer mapping-ready: trigger/
  // attribute/phase/scope evidence is also required (fail-closed).
  expect(signedDone.ownerMappingReady).toBe(false)
  expect(signedDone.scopeEvidence.complete).toBe(false)
  expect(signedDone.guidance.map((step) => step.code))
    .toContain("ARENA_GUIDE_CAPTURE_SCOPE_EVIDENCE")

  const empty = arenaModelInventory([])
  expect(empty.completeness.code).toBe("ARENA_CAPTURE_NOT_STARTED")
  expect(empty.guidance[0].code).toBe("ARENA_GUIDE_MANUAL_SIGN_IN")
  expect(arenaCaptureGuidance([])).toEqual(empty.guidance)

  const truncated = arenaModelInventory([
    arenaSnap("text", [
      arenaMenu("mode", ["Chat"]), arenaMenu("modality", ["Text"]),
      arenaMenu("model", ["MaxRouter"], { truncated: true })
    ])
  ])
  expect(truncated.completeness.surfaces.text.code).toBe("ARENA_SURFACE_PARTIAL_TRUNCATED_MODEL_MENU")
  expect(truncated.guidance).toContainEqual(expect.objectContaining({
    code: "ARENA_GUIDE_SCROLL_MODEL_MENU_MANUALLY", view: "text", menu: "model"
  }))
})

test("Arena summary lists MaxRouter and -max labels, locked/upgrade rows and uniqueness counts", async () => {
  const { arenaModelInventory } = await import("../../bin/inspect-arena-menus.mjs")
  const inventory = arenaModelInventory([
    arenaSnap("text", [
      arenaMenu("mode", [{ label: "Chat", selected: true }]),
      arenaMenu("modality", [{ label: "Text", selected: true }]),
      arenaMenu("model", [
        { label: "MaxRouter", selected: true },
        "kimi-k3.1-pro-max",
        { label: "gpt-6-luna-max", disabled: true },
        { label: "premium-model-max Upgrade to unlock", disabled: true },
        "kimi-k3.1-pro-max"
      ])
    ]),
    // Same label in both Side-by-Side pickers is expected, not ambiguity.
    arenaSnap("side", [
      arenaMenu("mode", [{ label: "Chat", selected: true }]),
      arenaMenu("modality", [{ label: "Text", selected: true }]),
      arenaMenu("model", [{ label: "MaxRouter", selected: true }, "kimi-k3.1-pro-max"]),
      arenaMenu("model", [{ label: "MaxRouter", selected: true }, "side-only-max"])
    ], "2026-12-19T10:10:00Z")
  ])
  expect(inventory.routerLabels.maxRouter).toMatchObject({ present: true, views: ["text", "side"] })
  expect(inventory.routerLabels.maxRouter.enabledViews).toEqual(["text", "side"])
  expect(inventory.routerLabels.maxSuffixLabels.map((x) => x.label)).toEqual([
    "gpt-6-luna-max", "kimi-k3.1-pro-max", "premium-model-max Upgrade to unlock", "side-only-max"
  ])
  expect(inventory.routerLabels.maxSuffixLabelCount).toBe(4)
  const kimi = inventory.routerLabels.maxSuffixLabels.find((x) => x.label === "kimi-k3.1-pro-max")
  expect(kimi.views).toEqual(["text", "side"])
  // A "-pro-max" model suffix is a model label, never an upgrade/locked row.
  const kimiRow = inventory.byView.text.modelPickers[0].options.find((x) => x.label === "kimi-k3.1-pro-max")
  expect(kimiRow).toMatchObject({ locked: false, upgrade: false })
  expect(inventory.lockedUpgrade).toMatchObject({ lockedOptionCount: 1, upgradeOptionCount: 1 })
  expect(inventory.lockedUpgrade.rows).toEqual([
    expect.objectContaining({ view: "text", label: "premium-model-max Upgrade to unlock", locked: true, upgrade: true, disabled: true })
  ])
  expect(inventory.byView.text.counts).toMatchObject({
    modelOptionCount: 5, distinctModelLabelCount: 4, duplicateWithinPickerLabelCount: 1,
    selectedModelCount: 1, disabledModelCount: 2, lockedModelCount: 1, upgradeModelCount: 1
  })
  expect(inventory.byView.text.duplicateWithinPickerLabels).toEqual([{ label: "kimi-k3.1-pro-max", count: 2 }])
  expect(inventory.completeness.surfaces.text.code).toBe("ARENA_SURFACE_PARTIAL_AMBIGUOUS_MODEL_ROWS")
  expect(inventory.byView.side.counts.duplicateWithinPickerLabelCount).toBe(0)
  expect(inventory.completeness.surfaces.side.code).toBe("ARENA_SURFACE_COMPLETE")
  expect(inventory.uniqueness).toMatchObject({ distinctModelLabelCount: inventory.distinctModelLabelCount })
  expect(inventory.uniqueness.modelOptionRowCount).toBe(9)
  expect(inventory.uniqueness.duplicateModelLabels).toContainEqual(
    expect.objectContaining({ label: "MaxRouter", count: 3, views: ["text", "side"] }))
})

test("Arena summary redacts identity-shaped labels and never trusts snapshot metadata", async () => {
  const { arenaModelInventory, safeArenaLabel } = await import("../../bin/inspect-arena-menus.mjs")
  expect(safeArenaLabel("kimi-k3.1-pro-max")).toBe("kimi-k3.1-pro-max")
  expect(safeArenaLabel("Anthropicclaude-sonnet-5-5-high")).toBe("Anthropicclaude-sonnet-5-5-high")
  expect(safeArenaLabel("owner@example.test")).toBe("[redacted]")
  expect(safeArenaLabel("call +93 700 123 4567")).not.toContain("700")
  expect(safeArenaLabel("session=syntheticvalue123")).toBe("[redacted]")
  expect(safeArenaLabel("Bearer syntheticTokenValue123456")).toBe("Bearer [redacted]")
  expect(safeArenaLabel("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123")).toBe("[redacted]")

  const secrets = ["owner@example.test", "+93 700 123 4567", "syntheticTokenValue123456", "Private Owner Name"]
  const inventory = arenaModelInventory([{
    site: "arena", view: "text", capturedAt: "owner@example.test",
    menus: [
      arenaMenu("mode", [{ label: "Chat owner@example.test", role: "owner@example.test" }]),
      arenaMenu("modality", ["Text"]),
      {
        kind: "model", label: "Private Owner Name", optionCount: 999999, truncated: false,
        options: [
          { label: "MaxRouter", role: "option", disabled: false, selected: true },
          { label: "owner@example.test", role: "option", disabled: false, selected: false },
          { label: "model-x +93 700 123 4567", role: "option", disabled: false, selected: false },
          { label: "x".repeat(600), role: "option", disabled: false, selected: false }
        ]
      }
    ]
  }])
  const json = JSON.stringify(inventory)
  for (const secret of secrets) expect(json).not.toContain(secret)
  expect(inventory.byView.text.capturedAt).toBeNull()
  expect(inventory.byView.text.modeChoices[0].role).toBeNull()
  expect(inventory.byView.text.modelPickers[0].label).toBeNull()
  expect(inventory.byView.text.modelPickers[0].optionCount).toBeLessThanOrEqual(10000)
  expect(inventory.redaction.redactedLabelCount).toBeGreaterThanOrEqual(3)
  expect(inventory.redaction.droppedLabelCount).toBe(1)
})

test("Arena inspector has explicit stop codes for HTTP blocks, challenges and owner stop", async () => {
  const { arenaStopCodeForHttpStatus, arenaInspectionCommand, arenaModelInventory, ARENA_STOP_CODES } =
    await import("../../bin/inspect-arena-menus.mjs")
  expect(arenaStopCodeForHttpStatus(200)).toBeNull()
  expect(arenaStopCodeForHttpStatus(302)).toBeNull()
  expect(arenaStopCodeForHttpStatus(401)).toBe("ARENA_STOP_HTTP_401")
  expect(arenaStopCodeForHttpStatus(403)).toBe("ARENA_STOP_HTTP_403")
  expect(arenaStopCodeForHttpStatus(429)).toBe("ARENA_STOP_HTTP_429")
  expect(arenaStopCodeForHttpStatus(404)).toBe("ARENA_STOP_HTTP_4XX")
  expect(arenaStopCodeForHttpStatus(503)).toBe("ARENA_STOP_HTTP_5XX")
  expect(arenaStopCodeForHttpStatus("403")).toBeNull()
  expect(Object.values(ARENA_STOP_CODES)).toContain("ARENA_STOP_CHALLENGE_REPORTED")
  expect(arenaInspectionCommand("guide")).toEqual({ action: "guide" })
  expect(arenaInspectionCommand("stop")).toEqual({ action: "stop", stopCode: "ARENA_STOP_OWNER_REQUESTED" })
  expect(arenaInspectionCommand("challenge")).toEqual({ action: "stop", stopCode: "ARENA_STOP_CHALLENGE_REPORTED" })
  expect(arenaInspectionCommand("stop challenge")).toEqual({ action: "stop", stopCode: "ARENA_STOP_CHALLENGE_REPORTED" })
  expect(arenaModelInventory([], { stopCode: "ARENA_STOP_HTTP_429" }).stopCode).toBe("ARENA_STOP_HTTP_429")
  expect(arenaModelInventory([], { stopCode: "owner@example.test" }).stopCode).toBeNull()
  expect(arenaModelInventory([]).stopCode).toBeNull()
})

test("Arena menu metadata flags locked/upgrade rows and drops identity-shaped picker labels", async () => {
  const { arenaMenuMetadata } = await import("../../bin/inspect-arena-menus.mjs")
  const makeNode = (tagName, attrs = {}, textContent = "", children = []) => ({
    tagName: tagName.toUpperCase(), textContent, disabled: attrs.disabled === true,
    getAttribute: (name) => attrs[name] ?? null,
    getClientRects: () => [{}], matches: () => false,
    querySelectorAll: () => children
  })
  const rows = [
    makeNode("div", { role: "option", "data-model-id": "synthetic-backend", "aria-selected": "true" }, "MaxRouter"),
    makeNode("div", { role: "option", "data-model-id": "synthetic-backend-2", disabled: true, title: "Upgrade to unlock" }, "locked-model-max"),
    makeNode("div", { role: "option", "data-model-id": "synthetic-backend-3" }, "kimi-k3.1-pro-max")
  ]
  const menu = makeNode("div", { role: "listbox", "aria-label": "Private Owner Name" }, "", rows)
  const [result] = arenaMenuMetadata([menu])
  expect(result.kind).toBe("model")
  expect(result.label).toBeNull()
  expect(result.options[0]).toMatchObject({
    label: "MaxRouter", role: "option", disabled: false, selected: true, locked: false, upgrade: false
  })
  expect(result.options[0].attributes).toMatchObject({ "data-model-id": true })
  expect(result.options[0].state).toMatchObject({ ariaSelected: "true" })
  expect(result.options[1]).toMatchObject({ label: "locked-model-max", locked: true, upgrade: true })
  expect(result.options[2]).toMatchObject({ label: "kimi-k3.1-pro-max", locked: false, upgrade: false })
  expect(JSON.stringify(result)).not.toContain("Private Owner Name")
  expect(JSON.stringify(result)).not.toContain("synthetic-backend")
})

test("Arena inspector: virtualized windows union, declared totals and picker cap stay honest", async () => {
  const { arenaModelInventory, arenaMenuMetadata, safeArenaLabel, arenaViewForUrl,
    arenaViewNavigationDecision } = await import("../../bin/inspect-arena-menus.mjs")
  const selected = (label) => ({ label, selected: true })
  // Two truncated scroll windows covering a declared total of 4 union
  // into a complete catalogue; neither window alone was complete.
  const unioned = arenaModelInventory([
    arenaSnap("text", [
      arenaMenu("mode", [selected("Chat")]), arenaMenu("modality", [selected("Text")]),
      arenaMenu("model", ["a-max", "b-max"], { optionCount: 4, truncated: true })
    ]),
    arenaSnap("text", [
      arenaMenu("model", ["c-max", "d-max"], { optionCount: 4, truncated: true })
    ], "2026-12-19T10:01:00Z")
  ])
  expect(unioned.byView.text.modelPickers[0].options.map((x) => x.label))
    .toEqual(["a-max", "b-max", "c-max", "d-max"])
  expect(unioned.byView.text.modelPickers[0].captureWindowCount).toBe(2)
  expect(unioned.completeness.surfaces.text.code).toBe("ARENA_SURFACE_COMPLETE")
  // A declared total beyond the captured rows is truncated even when
  // the snapshot claims otherwise (virtualized window).
  const virtualized = arenaModelInventory([arenaSnap("text", [
    arenaMenu("mode", [selected("Chat")]), arenaMenu("modality", [selected("Text")]),
    arenaMenu("model", ["only-max"], { optionCount: 30, truncated: false })
  ])])
  expect(virtualized.completeness.surfaces.text.code)
    .toBe("ARENA_SURFACE_PARTIAL_TRUNCATED_MODEL_MENU")
  // More than 8 pickers: counted and partial, never silently dropped.
  const manyPickers = arenaModelInventory([arenaSnap("text", [
    arenaMenu("mode", [selected("Chat")]), arenaMenu("modality", [selected("Text")]),
    ...Array.from({ length: 9 }, (_, i) => arenaMenu("model", [selected(`m${i}`)]))
  ])])
  expect(manyPickers.byView.text.modelPickerCountObserved).toBe(9)
  expect(manyPickers.byView.text.droppedModelPickerCount).toBe(1)
  expect(manyPickers.completeness.surfaces.text.complete).toBe(false)
  // Selected Mode/Modality mismatch is a different surface.
  const mismatch = arenaModelInventory([arenaSnap("text", [
    arenaMenu("mode", [selected("Agent")]), arenaMenu("modality", [selected("Code")]),
    arenaMenu("model", [selected("MaxRouter")])
  ])])
  expect(mismatch.completeness.surfaces.text).toMatchObject({
    code: "ARENA_SURFACE_PARTIAL_MODE_MODALITY_MISMATCH", complete: false,
    mismatch: true, selectedMode: "agent", selectedModality: "code"
  })
  expect(mismatch.guidance).toContainEqual(expect.objectContaining({
    code: "ARENA_GUIDE_SET_MODE_MODALITY", view: "text"
  }))
  // Date-suffixed model labels survive redaction; phones do not.
  expect(safeArenaLabel("claude-3-5-sonnet-20241022")).toBe("claude-3-5-sonnet-20241022")
  expect(safeArenaLabel("gpt-4-2024-08-06")).toBe("gpt-4-2024-08-06")
  expect(safeArenaLabel("call +93 700 123 4567")).not.toContain("700")
  // Trailing-slash URLs classify to their view.
  expect(arenaViewForUrl("https://arena.ai/text/direct/")).toBe("text")
  expect(arenaViewForUrl("https://arena.ai/side-by-side/")).toBe("side")
  expect(arenaViewForUrl("https://arena.ai/")).toBe("home")
  // MaxRouter (router) presence and underscore/space -max forms.
  const routers = arenaModelInventory([arenaSnap("text", [
    arenaMenu("mode", [selected("Chat")]), arenaMenu("modality", [selected("Text")]),
    arenaMenu("model", [selected("MaxRouter (router)"), "model_one_max", "Model Two Max"])
  ])])
  expect(routers.routerLabels.maxRouter.present).toBe(true)
  expect(routers.routerLabels.maxSuffixLabels.map((x) => x.label))
    .toEqual(["Model Two Max", "model_one_max"])
  // One navigation attempt per surface.
  expect(arenaViewNavigationDecision(new Set(), "text").allowed).toBe(true)
  expect(arenaViewNavigationDecision(new Set(["text"]), "text"))
    .toEqual({ allowed: false, code: "ARENA_VIEW_ALREADY_VISITED" })
  expect(arenaViewNavigationDecision(new Set(), "image").allowed).toBe(false)

  // Metadata level: aria-setsize window is truncated with the declared
  // total; exactly 250 controls is not false truncation; hidden rows
  // (aria-hidden ancestor, visibility:hidden, opacity:0) never export.
  const makeNode = (tagName, attrs = {}, textContent = "", children = [], extra = {}) => {
    const element = {
      tagName: tagName.toUpperCase(), textContent, disabled: false, children,
      parentElement: null, ...extra,
      getAttribute: (name) => attrs[name] ?? null,
      getClientRects: () => [{}], matches: () => false,
      querySelectorAll: () => children
    }
    children.forEach((child) => { child.parentElement = element })
    return element
  }
  const windowRows = Array.from({ length: 20 }, (_, i) => makeNode("div",
    { role: "option", "data-model-id": `m${i}`, "aria-setsize": "30", "aria-posinset": String(i + 1) },
    `model-${i}`))
  const [windowMenu] = arenaMenuMetadata([
    makeNode("div", { role: "listbox", "aria-label": "Model" }, "", windowRows)])
  expect(windowMenu).toMatchObject({ truncated: true, optionCount: 30 })
  expect(windowMenu.options).toHaveLength(20)
  const manyControls = Array.from({ length: 250 }, (_, i) => i < 10
    ? makeNode("div", { role: "option", "data-model-id": `m${i}` }, `model-${i}`)
    : makeNode("button", {}, `btn-${i}`))
  const [fullMenu] = arenaMenuMetadata([
    makeNode("div", { role: "listbox", "aria-label": "Model" }, "", manyControls)])
  // Plain-button rows inside a proven model picker are model rows
  // (unified search+filter picker), so 250 rows cap at 120 truncated;
  // exactly 120 rows is not truncation.
  expect(fullMenu.truncated).toBe(true)
  expect(fullMenu.options).toHaveLength(120)
  const exactRows = Array.from({ length: 120 }, (_, i) =>
    makeNode("button", {}, `model-${i}`))
  const [exactMenu] = arenaMenuMetadata([
    makeNode("div", { role: "dialog", "aria-label": "Text Models" }, "", exactRows)])
  expect(exactMenu.truncated).toBe(false)
  expect(exactMenu.options).toHaveLength(120)
  for (const wrap of [
    makeNode("div", { "aria-hidden": "true" }),
    makeNode("div", {}, "", [], { style: { visibility: "hidden" } }),
    makeNode("div", {}, "", [], { style: { opacity: "0" } })
  ]) {
    const option = makeNode("div", { role: "option", "data-model-id": "x" }, "HiddenModel")
    wrap.children = [option]; option.parentElement = wrap
    const container = makeNode("div", { role: "listbox", "aria-label": "Model" }, "", [wrap])
    container.querySelectorAll = () => [option]
    expect(JSON.stringify(arenaMenuMetadata([container]))).not.toContain("HiddenModel")
  }
})

test("Arena inspector records picker search/filter facts and identity attribute names only", async () => {
  const { arenaMenuMetadata, arenaModelInventory, safeArenaLabel } =
    await import("../../bin/inspect-arena-menus.mjs")
  // Bidi/ZW decoration never exports raw; the exact label survives.
  expect(safeArenaLabel("Max\u202eRouter")).toBe("MaxRouter")
  expect(safeArenaLabel("Max\u200b Router")).toBe("Max Router")
  const makeNode = (tagName, attrs = {}, textContent = "", children = [], extra = {}) => {
    const element = {
      tagName: tagName.toUpperCase(), textContent, disabled: false, children,
      parentElement: null,
      attributes: Object.entries(attrs).map(([name, value]) => ({ name, value: String(value) })),
      getAttribute: (name) => attrs[name] ?? null,
      getClientRects: () => [{}], matches: () => false,
      querySelectorAll: (selector) => {
        if (selector.includes('role="heading"')) return []
        if (selector.includes("searchbox")) return children.filter((x) => x.tagName === "INPUT")
        // The unified option selector also names tab/treeitem/button;
        // route it before the chip selector so rows and chips both show.
        if (selector.includes('role="option"'))
          return children.filter((x) => x.getAttribute("role") === "option" || x.tagName === "BUTTON")
        if (selector.includes('role="tab"')) return children.filter((x) => x.tagName === "BUTTON")
        return children.filter((x) => x.getAttribute("role") === "option")
      },
      ...extra
    }
    children.forEach((child) => { child.parentElement = element })
    return element
  }
  const search = makeNode("input", { type: "search", role: "searchbox", placeholder: "Search models" }, "", [], { value: "private query text" })
  const chips = ["Text", "Code", "Image", "Search"].map((label) =>
    makeNode("button", { "aria-pressed": label === "Code" ? "true" : "false" }, label))
  const rows = [
    makeNode("div", { role: "option", "data-model-id": "private-backend-1", "data-testid": "private-1", "aria-checked": "true", class: "hashed-class" }, "Max Router"),
    makeNode("div", { role: "option", "data-model-id": "private-backend-2", "aria-checked": "false" }, "model-a")
  ]
  const menu = makeNode("div", { role: "dialog", "aria-label": "Text Models" }, "", [search, ...chips, ...rows])
  const [result] = arenaMenuMetadata([menu])
  expect(result.kind).toBe("model")
  expect(result.search).toEqual({ present: true, prefilled: true })
  // Unified shape: rich chip array plus the label/active summary.
  expect(result.filterSummary).toEqual({ labels: ["Text", "Code", "Image", "Search"], activeLabels: ["Code"] })
  expect(result.filters).toEqual([
    expect.objectContaining({ label: "Text", selected: false }),
    expect.objectContaining({ label: "Code", selected: true }),
    expect.objectContaining({ label: "Image", selected: false }),
    expect.objectContaining({ label: "Search", selected: false })
  ])
  expect(result.identityAttributeNames).toContainEqual({ name: "data-model-id", rowCount: 2 })
  expect(result.identityAttributeNames).toContainEqual({ name: "data-testid", rowCount: 1 })
  expect(result.identityAttributeNames).toContainEqual({ name: "aria-checked", rowCount: 2 })
  expect(result.identityAttributeNames.map((x) => x.name)).not.toContain("class")
  const json = JSON.stringify(result)
  for (const secret of ["private-backend", "private-1", "private query", "hashed-class"])
    expect(json).not.toContain(secret)

  // Inventory: a prefilled search or a filter that does not match the
  // surface modality is a filtered subset, never a complete capture.
  const filteredSnap = (pickerFacts) => arenaSnap("text", [
    arenaMenu("mode", [{ label: "Chat", selected: true }, "Agent"]),
    arenaMenu("modality", [{ label: "Text", selected: true }, "Code"]),
    { ...arenaMenu("model", [{ label: "Max Router", selected: true }, "model-a"]), ...pickerFacts }
  ])
  const prefilled = arenaModelInventory([filteredSnap({ search: { present: true, prefilled: true } })])
  expect(prefilled.completeness.surfaces.text).toMatchObject({
    code: "ARENA_SURFACE_PARTIAL_FILTERED_MODEL_MENU", complete: false, filtered: true })
  expect(prefilled.guidance).toContainEqual(expect.objectContaining({
    code: "ARENA_GUIDE_CLEAR_PICKER_FILTER", view: "text", menu: "model" }))
  const codeFiltered = arenaModelInventory([filteredSnap({
    search: { present: true, prefilled: false },
    filters: { labels: ["Text", "Code"], activeLabels: ["Code"] } })])
  expect(codeFiltered.completeness.surfaces.text.code).toBe("ARENA_SURFACE_PARTIAL_FILTERED_MODEL_MENU")
  const matching = arenaModelInventory([filteredSnap({
    search: { present: true, prefilled: false },
    filters: { labels: ["Text", "Code", "Image", "Search"], activeLabels: ["Text"] },
    identityAttributeNames: [{ name: "data-model-id", rowCount: 2 },
      { name: "owner@example.test", rowCount: 1 }, { name: "data-x", rowCount: 99999 }]
  })])
  expect(matching.completeness.surfaces.text.code).toBe("ARENA_SURFACE_COMPLETE")
  expect(matching.byView.text.modelPickers[0].identityAttributeNames)
    .toEqual([{ name: "data-model-id", rowCount: 2 }, { name: "data-x", rowCount: 2 }])
  expect(JSON.stringify(matching)).not.toContain("owner@example.test")
  // Duplicate spelling variants of the router label are ambiguous.
  const dupRouter = arenaModelInventory([arenaSnap("text", [
    arenaMenu("mode", [{ label: "Chat", selected: true }]),
    arenaMenu("modality", [{ label: "Text", selected: true }]),
    arenaMenu("model", [{ label: "Max Router", selected: true }, "MaxRouter", "model-a"])
  ])])
  expect(dupRouter.byView.text.counts.duplicateWithinPickerLabelCount).toBe(1)
  expect(dupRouter.completeness.surfaces.text.code).toBe("ARENA_SURFACE_PARTIAL_AMBIGUOUS_MODEL_ROWS")
})
