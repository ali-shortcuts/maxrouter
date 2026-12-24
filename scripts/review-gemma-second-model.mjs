// One explicitly authorized, independent second-model guest scenario. Never
// replay the earlier OK/READY/DONE scenarios or fall back after an uncertain turn.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { mkdirSync, writeFileSync, renameSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { siteById, isSitePage } from "../src/browser/sites.mjs"

export const SECOND_MODEL_MARKER = "ORCHID"
export const SECOND_MODEL_PROMPT = "In this independent second-model UI acceptance test, remember the marker ORCHID and reply with that marker only."
const FOLLOW_UP = "Which marker did I ask you to remember in my previous message? Reply with that marker only."
export async function runGemmaSecondModel(context, report, checkpoint = () => {}) {
  const site = siteById("gemma")
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 45_000 })
  runtime.context = async () => context // CI-only disposable graphical browser
  const profile = newProfileId()
  const stage = (value) => { report.stage = value; checkpoint(report) }
  const sendTurn = runtime.sendTurn.bind(runtime)
  runtime.sendTurn = (page, options) => sendTurn(page, { ...options, onSubmit: () => {
    options.onSubmit?.()
    report.dispatchAttempts++ // conservative boundary, persisted BEFORE clicking
    report.turnUncertain = true
    checkpoint(report)
  } })
  try {
    stage("public-access")
    const initial = await context.newPage()
    const response = await initial.goto(site.url, { waitUntil: "domcontentloaded", timeout: 35000 })
    if (!response || response.status() >= 400 || !isSitePage(site, initial.url())) throw new Error("BROWSER_PUBLIC_ACCESS_STOP")
    await delay(1500)
    if (await initial.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) throw new Error("BROWSER_CHALLENGE_STOP")
    stage("discover-enabled-models")
    const models = [...(await runtime.models(profile)).values()]
    report.enabledUiModelCount = models.length
    const currentName = (await runtime.cataloguePages.get(profile).locator(site.selectors.modelTrigger).innerText()).replace(/\s+/g, " ").trim()
    const current = models.filter(({ name }) => name === currentName)
    if (current.length !== 1) throw new Error("BROWSER_CURRENT_MODEL_AMBIGUOUS")
    const second = models.find(({ id }) => id !== current[0].id)
    if (!second) throw new Error("BROWSER_SECOND_MODEL_UNAVAILABLE")
    report.initialUiModelId = current[0].id
    report.secondUiModelId = second.id
    report.differentFromInitialSelection = true
    stage("independent-second-model-first-turn")
    const messages = [{ role: "user", content: SECOND_MODEL_PROMPT }]
    const first = await runtime.chatTurn(profile, { model: second.id, messages }, undefined, { key: "gemma-second-model-acceptance" })
    report.turnUncertain = false
    report.firstCompleted = true
    report.firstExactExpected = first.text.trim() === SECOND_MODEL_MARKER
    checkpoint(report)
    if (!report.firstExactExpected) throw new Error("BROWSER_UNEXPECTED_RESEARCH_REPLY")
    const firstPage = runtime.pool(profile).entries.get(first.conversationId)?.page
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: FOLLOW_UP })
    const request = { model: second.id, conversation_id: first.conversationId, messages }
    stage("same-tab-follow-up")
    const next = await runtime.chatTurn(profile, request)
    report.turnUncertain = false
    report.secondCompleted = true
    report.sameConversationId = next.conversationId === first.conversationId
    report.sameTab = runtime.pool(profile).entries.get(next.conversationId)?.page === firstPage
    report.followUpExactExpected = next.text.trim() === SECOND_MODEL_MARKER
    checkpoint(report)
    if (!report.followUpExactExpected || !report.sameConversationId || !report.sameTab) throw new Error("BROWSER_UNEXPECTED_RESEARCH_REPLY")
    stage("completed-request-cache-check")
    const cached = await runtime.chatTurn(profile, request)
    report.cachedWithoutThirdAttempt = cached.cached === true && cached.text === next.text && report.dispatchAttempts === 2
    report.secondModelGuestFlowPassed = report.cachedWithoutThirdAttempt
    stage(report.secondModelGuestFlowPassed ? "second-model-guest-flow-passed" : "cache-not-verified")
    // liveChatVerified remains false: auth/cookie/installed-host gates separate.
  } finally { await runtime.dispose() }
}
function checkpoint(report) {
  mkdirSync("test-results/gemma-second-model", { recursive: true })
  const path = "test-results/gemma-second-model/report.json"
  writeFileSync(`${path}.tmp`, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}
export async function reviewGemmaSecondModel() {
  if (process.env.CI !== "true" || process.env.MAXROUTER_GEMMA_SECOND_MODEL_REVIEW !== "yes" || process.env.GITHUB_RUN_ATTEMPT !== "1") throw new Error("GEMMA_SECOND_MODEL_OPT_IN_REQUIRED_NO_RERUN")
  const report = { id: "gemma", liveChatVerified: false, secondModelGuestFlowPassed: false, dispatchAttempts: 0, turnUncertain: false, stage: "launch", automaticRetry: false }
  let browser, context
  checkpoint(report)
  try {
    // Hosted-runner research only, never a production/account-login browser.
    browser = await chromium.launch({ headless: false, chromiumSandbox: false })
    context = await browser.newContext({ acceptDownloads: false })
    await runGemmaSecondModel(context, report, checkpoint)
  } catch (error) {
    report.error = String(error?.message || "").match(/^BROWSER_[A-Z_]+/)?.[0] || "BROWSER_REVIEW_FAILED"
    // A persisted pre-Send checkpoint remains conservative on timeout/kill.
  } finally {
    await context?.close().catch(() => {})
    await browser?.close().catch(() => {})
    checkpoint(report)
  }
  console.log(`::notice title=Gemma second-model guest evidence (not full acceptance)::${JSON.stringify(report).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewGemmaSecondModel()
