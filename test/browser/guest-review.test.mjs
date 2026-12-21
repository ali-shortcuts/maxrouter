import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { reviewGemmaBridge } from "../../scripts/review-gemma-bridge.mjs"
import { selectorMap, siteById } from "../../src/browser/sites.mjs"
import { reviewGuestDOM, GUEST_CONTROLS, inspectOneGuestTurn } from "../../scripts/review-guest-dom.mjs"

test("guest DOM research requires explicit opt-in and cannot run on unreviewed sites", async () => {
  const previous = process.env.MULTIVERSE_GUEST_DOM_REVIEW
  delete process.env.MULTIVERSE_GUEST_DOM_REVIEW
  try { await expect(reviewGuestDOM()).rejects.toThrow("GUEST_DOM_REVIEW_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_GUEST_DOM_REVIEW
    else process.env.MULTIVERSE_GUEST_DOM_REVIEW = previous
  }
  expect(Object.keys(GUEST_CONTROLS).sort()).toEqual(["duckai", "gemma"])
  await expect(inspectOneGuestTurn({}, "infinall")).rejects.toThrow("GUEST_SITE_NOT_REVIEWED")
  await expect(inspectOneGuestTurn({ url: () => "https://evil.test/" }, "duckai")).rejects.toThrow("GUEST_ORIGIN_NOT_REVIEWED")
})
test("guest DOM probe has exactly one conservative dispatch attempt and no account or transport escape hatch", () => {
  const source = readFileSync(new URL("../../scripts/review-guest-dom.mjs", import.meta.url), "utf8")
  expect(source.match(/await send\.click\(/g)).toHaveLength(1)
  expect(source.indexOf("result.dispatchAttempted = true")).toBeLessThan(source.indexOf("await send.click("))
  expect(source).not.toMatch(/\.(?:cookies|addCookies|storageState|launchPersistentContext|screenshot)\s*\(/)
  expect(source).not.toContain("ignoreHTTPSErrors")
  expect(source).not.toContain("fetch(")
  expect(source).toContain("liveChatVerified: false")
})

test("full Gemma bridge research requires separate opt-in; text identity is an explicit mapping mode", async () => {
  const previous = process.env.MULTIVERSE_GEMMA_BRIDGE_REVIEW
  delete process.env.MULTIVERSE_GEMMA_BRIDGE_REVIEW
  try { await expect(reviewGemmaBridge()).rejects.toThrow("GEMMA_BRIDGE_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_GEMMA_BRIDGE_REVIEW
    else process.env.MULTIVERSE_GEMMA_BRIDGE_REVIEW = previous
  }
  expect(() => selectorMap(siteById("gemma"), { modelTrigger: "#picker", modelOptions: '[role="menuitem"]', modelIdAttribute: "text" })).not.toThrow()
  expect(() => selectorMap(siteById("gemma"), { modelTrigger: "#picker", modelOptions: '[role="menuitem"]', modelIdAttribute: "onclick" })).toThrow("INVALID_MODEL_ATTRIBUTE")
})

test("Gemma preparation mode has no guest dispatch path", async () => {
  const source = readFileSync(new URL("../../scripts/review-gemma-bridge.mjs", import.meta.url), "utf8")
  const preparation = source.split("if (preparationOnly) {")[1].split("} else {")[0]
  expect(preparation).toContain('runtime.sendTurn = async () => { throw new Error("BROWSER_RESEARCH_NO_DISPATCH") }')
  expect(preparation).toContain("await runtime.chatTurn(")
  expect(preparation).toContain('report.stage = "preparation-complete-no-dispatch"')
  expect(preparation).not.toContain("sendChat(")
  expect(source).toContain('report.dispatchAttempted = false')
})

test("Duck.ai no-dispatch review has independent opt-in and the live assistant map", async () => {
  const { reviewDuckAIUI, DUCKAI_UI } = await import("../../scripts/review-duckai-ui.mjs")
  const previous = process.env.MULTIVERSE_DUCKAI_UI_REVIEW
  delete process.env.MULTIVERSE_DUCKAI_UI_REVIEW
  try { await expect(reviewDuckAIUI()).rejects.toThrow("DUCKAI_UI_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_DUCKAI_UI_REVIEW
    else process.env.MULTIVERSE_DUCKAI_UI_REVIEW = previous
  }
  expect(DUCKAI_UI.modelIdAttribute).toBe("data-testid")
  expect(DUCKAI_UI.assistant).toBe('h3[data-response-heading="active"] ~ div div.space-y-4.whitespace-normal')
  const source = readFileSync(new URL("../../scripts/review-duckai-ui.mjs", import.meta.url), "utf8")
  expect(source).not.toMatch(/\.(?:fill|pressSequentially|addCookies|cookies|storageState|screenshot|request|fetch)\s*\(/)
  expect(source).not.toContain("sendChat(")
  expect(source).toContain("dispatchAttempted: false")
})

test("new live flow cannot run accidentally or replay the old guest prompt", async () => {
  const { reviewLiveFlow, runLiveFlow, LIVE_FLOW_SITES, LIVE_FLOW_PROMPT } = await import("../../scripts/review-live-flow.mjs")
  const previous = process.env.MULTIVERSE_NEW_LIVE_FLOW
  delete process.env.MULTIVERSE_NEW_LIVE_FLOW
  try { await expect(reviewLiveFlow()).rejects.toThrow("LIVE_FLOW_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_NEW_LIVE_FLOW
    else process.env.MULTIVERSE_NEW_LIVE_FLOW = previous
  }
  expect(LIVE_FLOW_SITES).toEqual(["gemma", "g4f", "duckai"])
  expect(LIVE_FLOW_PROMPT).not.toBe("Reply with the single word OK.")
  await expect(runLiveFlow({}, "t3-chat")).rejects.toThrow("BROWSER_FLOW_SITE_NOT_REVIEWED")
  const source = readFileSync(new URL("../../scripts/review-live-flow.mjs", import.meta.url), "utf8")
  expect(source).not.toMatch(/\.(?:addCookies|cookies|storageState|screenshot|fetch|request)\s*\(/)
  expect(source).toContain('if (!report.firstExactExpected) throw new Error(')
  expect(source).toContain('report.dispatchCount++')
})

test("public access-gate review cannot launch accidentally, sign in or submit an unreviewed site", async () => {
  const { reviewAccessGates, inspectAccessGate, ACCESS_GATE_SITES } = await import("../../scripts/review-access-gates.mjs")
  const previous = process.env.MULTIVERSE_ACCESS_GATE_REVIEW
  delete process.env.MULTIVERSE_ACCESS_GATE_REVIEW
  try { await expect(reviewAccessGates()).rejects.toThrow("ACCESS_GATE_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_ACCESS_GATE_REVIEW
    else process.env.MULTIVERSE_ACCESS_GATE_REVIEW = previous
  }
  expect(ACCESS_GATE_SITES).toEqual(["askai", "arena", "infinall"])
  await expect(inspectAccessGate({}, "t3-chat")).rejects.toThrow("ACCESS_SITE_NOT_REVIEWED")
  await expect(inspectAccessGate({ url: () => "https://evil.test/" }, "arena")).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  const source = readFileSync(new URL("../../scripts/review-access-gates.mjs", import.meta.url), "utf8")
  expect(source).not.toMatch(/\.(?:addCookies|cookies|storageState|screenshot|request|fetch)\s*\(/)
  // The AskAI hero form is a landing form, never a chat composer:
  // the research script observes it and must not fill or submit it.
  expect(source).toContain("askai-hero-form-observed-not-submitted")
  expect(source).not.toContain('getByRole("button", { name: "Ask AI"')
  expect(source).not.toMatch(/#heroTextarea"[\s\S]{0,200}\.fill\(/)
})

test("Gemma guest-validated production map is the same one exercised by research", async () => {
  const { GEMMA_CANDIDATE } = await import("../../scripts/review-gemma-bridge.mjs")
  const { requireChatMapping } = await import("../../src/browser/sites.mjs")
  expect(GEMMA_CANDIDATE).toBe(siteById("gemma").selectors)
  expect(() => requireChatMapping(GEMMA_CANDIDATE)).not.toThrow()
  expect(GEMMA_CANDIDATE.assistant).toBe(".chat-markdown.bg-transparent.text-foreground")
  expect(GEMMA_CANDIDATE.modelOptions).toBe('[role="menuitem"]')
})

test("focused Duck diagnostic has its own opt-in, one explicit choice and no transport or credential access", async () => {
  const { reviewDuckDiagnostic, inspectDuckDiagnostic, DUCK_DIAGNOSTIC_CHOICE } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const previous = process.env.MULTIVERSE_DUCK_DIAGNOSTIC
  delete process.env.MULTIVERSE_DUCK_DIAGNOSTIC
  try { await expect(reviewDuckDiagnostic()).rejects.toThrow("DUCK_DIAGNOSTIC_OPT_IN_REQUIRED") }
  finally {
    if (previous === undefined) delete process.env.MULTIVERSE_DUCK_DIAGNOSTIC
    else process.env.MULTIVERSE_DUCK_DIAGNOSTIC = previous
  }
  expect(DUCK_DIAGNOSTIC_CHOICE).toBe("model-picker-row-mistral-small-2603")
  await expect(inspectDuckDiagnostic({ url: () => "https://evil.test/" })).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  const source = readFileSync(new URL("../../scripts/review-duckai-diagnostic.mjs", import.meta.url), "utf8")
  expect(source.match(/report\.dispatchCount\+\+/g)).toHaveLength(1)
  expect(source).not.toMatch(/\.(?:addCookies|cookies|storageState|screenshot|request|fetch|route)\s*\(/)
  expect(source).not.toContain("userAgent")
  expect(source).not.toContain("proxy:")
  expect(source).toContain('"browser-access-status-stop-no-retry"')
})

test("a stalled browser diagnostic observation has a bounded deadline", async () => {
  const { observationDeadline } = await import("../../scripts/review-duckai-diagnostic.mjs")
  let cancelled = false
  await expect(observationDeadline(new Promise(() => {}), 20, () => { cancelled = true })).rejects.toThrow("BROWSER_DIAGNOSTIC_DEADLINE")
  expect(cancelled).toBe(true)
  expect(await observationDeadline(Promise.resolve("done"), 1000)).toBe("done")
  const source = readFileSync(new URL("../../scripts/review-duckai-diagnostic.mjs", import.meta.url), "utf8")
  expect(source.indexOf('stage("dispatch-marked-before-click")')).toBeLessThan(source.indexOf('await clickUIControl(send)'))
  expect(source).toContain('renameSync(`${path}.tmp`, path)')
})

test("independent Gemma second-model research requires explicit first-attempt CI opt-in and cannot rerun old scenarios", async () => {
  const { reviewGemmaSecondModel, SECOND_MODEL_PROMPT } = await import("../../scripts/review-gemma-second-model.mjs")
  const keys = ["CI", "MULTIVERSE_GEMMA_SECOND_MODEL_REVIEW", "GITHUB_RUN_ATTEMPT"]
  const previous = keys.map((key) => process.env[key])
  try {
    for (const [ci, enabled, attempt] of [["true", "no", "1"], ["false", "yes", "1"], ["true", "yes", "2"], ["true", "yes", undefined]]) {
      for (const [index, value] of [ci, enabled, attempt].entries()) {
        if (value === undefined) delete process.env[keys[index]]
        else process.env[keys[index]] = value
      }
      await expect(reviewGemmaSecondModel()).rejects.toThrow("GEMMA_SECOND_MODEL_OPT_IN_REQUIRED_NO_RERUN")
    }
    expect(SECOND_MODEL_PROMPT).not.toMatch(/\b(?:OK|READY|DONE|PING)\b/)
    const source = readFileSync(new URL("../../scripts/review-gemma-second-model.mjs", import.meta.url), "utf8")
    expect(source).not.toMatch(/\.(?:fetch|request|addCookies|cookies|storageState|screenshot)\s*\(/)
    expect(source).toContain("liveChatVerified: false")
    expect(source).toContain("headless: false")
    expect(source).toContain("report.turnUncertain = true")
  } finally {
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index] })
  }
})
