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
      if (selector.includes('role="option"')) return children.filter((x) => x.getAttribute("role") === "option" || x.getAttribute("role") === "menuitem")
      if (selector === '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], button, option') return children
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
  expect(result[1].options).toEqual([{ label: "MaxRouter", role: "option", disabled: false, selected: true }])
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
  expect(arenaInspectionCommand("view search")).toEqual({ action: "view", view: "search" })
  expect(arenaInspectionCommand("q")).toEqual({ action: "close" })
  for (const command of ["view https://evil.test", "view arbitrary", "send", "click model", "31", "-1"]) {
    expect(arenaInspectionCommand(command)).toBeNull()
  }
  expect(ARENA_VIEWS).toMatchObject({ direct: "/direct", text: "/text/direct", side: "/side-by-side", agent: "/agent", code: "/code" })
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
