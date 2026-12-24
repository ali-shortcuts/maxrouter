// Explicit no-dispatch Duck.ai research. No account, prompt fill, send, retry,
// model switching, session rotation or private/official HTTP replay.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { discoverUIModels, selectModel, uniqueVisible, hasActiveGeneration } from "../src/browser/ui.mjs"
import { publicControlMetadata } from "./review-public-ui.mjs"

// Only controls already observed in clean public/guest reviews. The
// assistant selector in src/browser/sites.mjs comes from live DOM evidence
// (owner DevTools, 2026-12-10); it is not invented here, and this script
// does not verify it. This is NOT a chat map on its own.
export const DUCKAI_UI = siteById("duckai").selectors

// '[data-testid="user-message"]' IS a reviewed user-turn locator.
// Live DOM (Playwright, 2026-12-10, one completed guest chat): the user turn
// is div[data-testid="user-message"][data-user-prompt="true"] (observed
// class Bv5Wo4yecFnVB1ycIq5L — a hashed class, never pinned). A count of 0
// therefore proves an empty user history; a count > 0 is still a stop
// (non-empty / busy), never a map. This locator identifies USER turns only;
// it says nothing about the assistant turn. The assistant selector lives in
// src/browser/sites.mjs (attribute-anchored, from owner DevTools evidence
// 2026-12-10); done is intentionally absent and error is p[role="alert"].
export const VERIFIED_USER_MESSAGE = '[data-testid="user-message"]'

export async function inspectDuckAIUI(page) {
  const site = siteById("duckai")
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
  const result = { id: "duckai", liveChatVerified: false, dispatchAttempted: false, assistantMappingVerified: false, historyEmptyProven: false, stage: "catalogue" }
  const input = await uniqueVisible(page, DUCKAI_UI.composer)
  if (!await input.isEditable() || await input.inputValue() || await page.locator(VERIFIED_USER_MESSAGE).count() || await hasActiveGeneration(page, DUCKAI_UI.busy)) throw new Error("BROWSER_RESEARCH_NOT_EMPTY_IDLE")
  const first = await discoverUIModels(page, site, DUCKAI_UI)
  const second = await discoverUIModels(page, site, DUCKAI_UI)
  result.modelCount = first.size
  result.sameRepeatedCatalogue = JSON.stringify([...first]) === JSON.stringify([...second])
  result.models = [...second.values()].map(({ id, name }) => ({ id, name }))
  result.stage = "checked-current-model"
  await (await uniqueVisible(page, DUCKAI_UI.modelTrigger)).click({ timeout: 5000 })
  let current
  try {
    const options = page.locator(DUCKAI_UI.modelOptions).filter({ visible: true })
    await options.first().waitFor({ state: "visible", timeout: 10000 })
    const checked = options.and(page.locator('[aria-checked="true"]'))
    if (await checked.count() !== 1 || !await checked.isEnabled()) throw new Error("BROWSER_CURRENT_MODEL_AMBIGUOUS")
    const value = await checked.getAttribute("data-testid")
    current = [...second.values()].find((model) => model.value === value)
    if (!current) throw new Error("BROWSER_CURRENT_MODEL_AMBIGUOUS")
  } finally {
    await page.keyboard.press("Escape")
    await page.locator(DUCKAI_UI.modelOptions).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 5000 })
  }
  // This may only dismiss the checked option, never choose a different model.
  await selectModel(page, DUCKAI_UI, current, { preserveCurrent: true })
  result.currentUiModelId = current.id
  result.stage = "empty-new-chat"
  const newChat = await uniqueVisible(page, DUCKAI_UI.newChat)
  await newChat.click({ timeout: 5000 })
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
  result.composerEmptyAfterNewChat = await (await uniqueVisible(page, DUCKAI_UI.composer)).inputValue() === ""
  result.userMessageCount = await page.locator(VERIFIED_USER_MESSAGE).count()
  result.activeGeneration = await hasActiveGeneration(page, DUCKAI_UI.busy)
  // The user-message locator is verified live, so a zero count after New
  // Chat, with an empty composer and no active generation, proves the
  // visible user history is empty.
  result.historyEmptyProven = result.userMessageCount === 0 && result.composerEmptyAfterNewChat && !result.activeGeneration
  result.controls = (await page.locator('button, textarea').evaluateAll(publicControlMetadata)).filter((row) => row.visible && (row.tag === "textarea" || /ask|stop|new chat|model/i.test(`${row.text || ""} ${row.attributes["aria-label"] || ""} ${row.attributes["data-testid"] || ""}`))).slice(0, 8)
  result.stage = "catalogue-current-choice-new-chat-no-dispatch"
  return result
}
export async function reviewDuckAIUI() {
  if (process.env.CI !== "true" || process.env.MAXROUTER_DUCKAI_UI_REVIEW !== "yes") throw new Error("DUCKAI_UI_OPT_IN_REQUIRED")
  const report = { id: "duckai", liveChatVerified: false, dispatchAttempted: false, stage: "launch", timestamp: new Date().toISOString() }
  const browser = await chromium.launch({ headless: false, chromiumSandbox: false })
  const context = await browser.newContext({ acceptDownloads: false })
  try {
    const page = await context.newPage()
    report.stage = "public-access"
    const response = await page.goto(siteById("duckai").url, { waitUntil: "domcontentloaded", timeout: 35000 })
    report.httpStatus = response?.status()
    if (!report.httpStatus || report.httpStatus >= 400) throw new Error("BROWSER_PUBLIC_ACCESS_DENIED")
    await delay(2000)
    if (await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) throw new Error("BROWSER_CHALLENGE_STOP")
    Object.assign(report, await inspectDuckAIUI(page))
  } catch (error) {
    report.error = String(error.message).match(/^BROWSER_[A-Z_]+|net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "BROWSER_UI_TIMEOUT" : "DUCKAI_UI_REVIEW_FAILED")
  } finally { await context.close(); await browser.close() }
  await mkdir("test-results/duckai-ui", { recursive: true })
  await writeFile("test-results/duckai-ui/report.json", JSON.stringify(report, null, 2) + "\n")
  while (Buffer.byteLength(JSON.stringify(report)) > 3400 && report.controls?.length) report.controls.pop()
  console.log(`::notice title=Duck.ai no-dispatch UI research::${JSON.stringify(report).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewDuckAIUI()
