import { test, expect } from "bun:test"
import {
  DEEPSEEK_MODES, classifyDeepSeekToggleStyle, deepSeekModeForValue,
  deepSeekCatalogueRows, evaluateDeepSeekTurn, discoverDeepSeekModels,
  sendDeepSeekChat
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

test("DeepSeek modes are toggle combinations, never invented model names", () => {
  expect(DEEPSEEK_MODES.map((mode) => mode.value)).toEqual([
    "deepseek-chat:search-on+deepthink-off",
    "deepseek-chat:search-on+deepthink-on",
    "deepseek-chat:search-off+deepthink-on",
    "deepseek-chat:search-off+deepthink-off"
  ])
  expect(DEEPSEEK_MODES.map((mode) => mode.name)).toEqual([
    "DeepSeek Chat (Search on)",
    "DeepSeek Chat (DeepThink + Search)",
    "DeepSeek Chat (DeepThink)",
    "DeepSeek Chat (Search off)"
  ])
  for (const mode of DEEPSEEK_MODES) {
    expect(mode.name).not.toMatch(/Instant|Expert|V[0-9]|R[0-9]/)
    expect(deepSeekModeForValue(mode.value)).toBe(mode)
  }
  expect(deepSeekModeForValue("deepseek-v4")).toBeNull()
  expect(deepSeekModeForValue("")).toBeNull()
})

test("toggle state is read from blue styling only and ambiguity fails closed", () => {
  expect(classifyDeepSeekToggleStyle({
    color: "rgb(37, 99, 235)", backgroundColor: "rgba(37, 99, 235, 0.12)",
    borderColor: "rgb(37, 99, 235)"
  })).toBe("on")
  expect(classifyDeepSeekToggleStyle({
    color: "rgb(55, 65, 81)", backgroundColor: "rgba(0, 0, 0, 0)",
    borderColor: "rgb(209, 213, 219)"
  })).toBe("off")
  expect(classifyDeepSeekToggleStyle({
    color: "rgb(220, 38, 38)", backgroundColor: "rgba(0, 0, 0, 0)",
    borderColor: "rgb(220, 38, 38)"
  })).toBe("ambiguous")
  expect(classifyDeepSeekToggleStyle({})).toBe("ambiguous")
  expect(classifyDeepSeekToggleStyle({
    color: "rgb(37, 99, 235)", backgroundColor: "rgb(220, 38, 38)"
  })).toBe("ambiguous")
})

test("catalogue rows carry scoped chat identity and backend-unknown honesty", () => {
  const rows = deepSeekCatalogueRows()
  expect(rows).toBeInstanceOf(Map)
  expect(rows.size).toBe(4)
  expect(rows.catalogue).toMatchObject({ complete: true })
  for (const row of rows.values()) {
    expect(row.id).toMatch(/^ui2-[0-9a-f]{32}$/)
    expect(row.identity).toMatchObject({ site: "deepseek", mode: "chat", modality: null, provider: null })
    expect(row.backendModelKnown).toBe(false)
    expect(row.selectable).toBe(true)
  }
})

test("turn evaluation requires exactly one new done pair and stable text", () => {
  const base = { expectedAnswers: 1, doneCount: 1, lastAnswer: "old", busy: false,
    composerEmpty: true, errorKind: null }
  expect(evaluateDeepSeekTurn(base)).toMatchObject({ state: "waiting" })
  expect(evaluateDeepSeekTurn({ ...base, doneCount: 2, lastAnswer: "new" }))
    .toMatchObject({ state: "done-candidate", answer: "new" })
  expect(evaluateDeepSeekTurn({ ...base, doneCount: 3, lastAnswer: "new" }))
    .toMatchObject({ state: "ambiguous" })
  expect(evaluateDeepSeekTurn({ ...base, doneCount: 2, lastAnswer: "new", busy: true }))
    .toMatchObject({ state: "busy" })
  expect(evaluateDeepSeekTurn({ ...base, errorKind: "quota" }))
    .toMatchObject({ state: "error", errorKind: "quota" })
  expect(evaluateDeepSeekTurn({ ...base, doneCount: 0 }))
    .toMatchObject({ state: "ambiguous" })
})

test("signed-out login wall lists zero modes and dispatch fails closed", async () => {
  const scan = { pathname: "/sign_in", composerCount: 0, composerRect: null,
    composerValue: null, composerEditable: false,
    deepThink: { count: 0, style: null, rect: null },
    search: { count: 0, style: null, rect: null },
    unnamedButtons: [], newChatCount: 0, newChatRect: null,
    readAloudCount: 0, usageCostCount: 0, answers: [],
    answerShapeAmbiguous: false, busy: false, animatedCount: 0,
    errorKind: null, challenge: false, loginWall: true, freshHeading: false }
  let clicks = 0
  const page = { evaluate: async () => scan,
    mouse: { click: async () => { clicks++ } },
    locator: () => { throw new Error("must not reach composer") } }
  await expect(discoverDeepSeekModels(page)).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  await expect(sendDeepSeekChat(page, siteById("deepseek"),
    { prompt: "hello", expectedAnswers: 0 })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  expect(clicks).toBe(0)
})
