// Two guest turns through the real BrowserRuntime, using reviewed candidate UI
// selectors. No account, import, provider switch, fallback or retry-on-error.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { siteById } from "../src/browser/sites.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { publicControlMetadata } from "./review-public-ui.mjs"

// Backward-compatible research alias to the production map. The guest runtime
// flow passed in 48361249310; Google/cookie/Magpie acceptance is still separate.
export const GEMMA_CANDIDATE = siteById("gemma").selectors

export async function reviewGemmaBridge() {
  const preparationOnly = process.env.MAXROUTER_GEMMA_BRIDGE_REVIEW === "prepare"
  if (process.env.CI !== "true" || !["yes", "prepare"].includes(process.env.MAXROUTER_GEMMA_BRIDGE_REVIEW)) throw new Error("GEMMA_BRIDGE_OPT_IN_REQUIRED")
  const report = { id: "gemma", timestamp: new Date().toISOString(), liveChatVerified: false, stage: "launch", firstCompleted: false, secondCompleted: false }
  const browser = await chromium.launch({ headless: false, chromiumSandbox: false })
  const context = await browser.newContext({ acceptDownloads: false })
  const runtime = new BrowserRuntime("gemma", { selectors: GEMMA_CANDIDATE, timeoutMs: 45000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    report.stage = "public-access-check"
    const initial = await context.newPage()
    const response = await initial.goto(siteById("gemma").url, { waitUntil: "domcontentloaded", timeout: 35000 })
    if (!response || response.status() >= 400) throw new Error("BROWSER_PUBLIC_ACCESS_DENIED")
    await delay(2000)
    if (await initial.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) throw new Error("BROWSER_CHALLENGE_STOP")
    report.stage = "discover-models"
    const models = await runtime.models(profile)
    report.selectableModelCount = models.size
    const catalogue = runtime.cataloguePages.get(profile)
    const selectedLabel = (await catalogue.locator(GEMMA_CANDIDATE.modelTrigger).innerText()).replace(/\s+/g, " ").trim()
    const selected = [...models.values()].filter((model) => model.name === selectedLabel)
    if (selected.length !== 1) throw new Error("BROWSER_CURRENT_MODEL_AMBIGUOUS")
    report.selectedUiLabel = selected[0].name
    if (preparationOnly) {
      // Exercise the EXACT runtime path (including its second catalogue read),
      // stopping before composer fill/click. Never retry an uncertain guest turn.
      runtime.sendTurn = async () => { throw new Error("BROWSER_RESEARCH_NO_DISPATCH") }
      report.stage = "prepare-runtime-path"
      try {
        await runtime.chatTurn(profile, { model: selected[0].id, messages: [{ role: "user", content: "Reply with the single word OK." }] })
      } catch (error) {
        if (error.message !== "BROWSER_RESEARCH_NO_DISPATCH") throw error
      }
      report.stage = "preparation-complete-no-dispatch"
      report.dispatchAttempted = false
    } else {
      const firstRequest = { model: selected[0].id, messages: [{ role: "user", content: "Reply with the single word OK." }] }
      report.stage = "first-turn"
      const first = await runtime.chatTurn(profile, firstRequest)
      report.firstCompleted = true
      report.firstExactExpected = first.text.trim().replace(/[.!]/g, "") === "OK"
      if (!report.firstExactExpected) throw new Error("BROWSER_UNEXPECTED_RESEARCH_REPLY")
      const nextRequest = { model: selected[0].id, conversation_id: first.conversationId, messages: [...firstRequest.messages,
        { role: "assistant", content: first.text }, { role: "user", content: "What word did you just reply with? Reply with that word only." }] }
      report.stage = "same-tab-follow-up"
      const second = await runtime.chatTurn(profile, nextRequest)
      report.secondCompleted = true
      report.sameConversationId = first.conversationId === second.conversationId
      report.followUpExactExpected = second.text.trim().replace(/[.!]/g, "") === "OK"
      report.managedConversationCount = runtime.pool(profile).entries.size
      report.openPageCount = context.pages().length
      report.stage = "local-cached-retry"
      const cached = await runtime.chatTurn(profile, nextRequest)
      report.retryServedFromMemory = cached.cached === true && cached.text === second.text
      report.stage = "two-turn-runtime-flow-completed"
      // Still not Magpie/Google/second-model/seven-site acceptance.
    }
  } catch (error) {
    report.error = String(error.message).match(/^BROWSER_[A-Z_]+|net::[A-Z_]+/)?.[0] || "GEMMA_BRIDGE_REVIEW_FAILED"
    report.errorType = error.name
    if (typeof error.browserStage === "string") report.runtimeStage = error.browserStage
    if (typeof error.dispatchAttempted === "boolean") report.dispatchAttempted = error.dispatchAttempted
    if (report.stage === "discover-models" || preparationOnly) {
      // Clean guest page, before any dispatch. Keep only a bounded first line
      // to distinguish selector/JS errors; no stack, paths, URLs or identifiers.
      report.discoveryDiagnostic = String(error.message).split("\n")[0]
        .replace(/https?:\/\/\S+|[a-f0-9]{8}-[a-f0-9-]{27,}/gi, "[redacted]").slice(0, 250)
    }
    if (preparationOnly) report.dispatchAttempted = false
    const pages = context.pages()
    const page = pages[pages.length - 1]
    if (page) {
      try {
        report.diagnosticControls = (await page.locator("button").evaluateAll(publicControlMetadata)).filter((row) => row.visible).slice(0, 8)
        report.assistantSelectorCount = await page.locator(GEMMA_CANDIDATE.assistant).count()
      } catch {}
    }
  } finally { await runtime.dispose(); await context.close(); await browser.close() }
  await mkdir("test-results/gemma-bridge", { recursive: true })
  await writeFile("test-results/gemma-bridge/report.json", JSON.stringify(report, null, 2) + "\n")
  while (Buffer.byteLength(JSON.stringify(report)) > 3400 && report.diagnosticControls?.length) report.diagnosticControls.pop()
  console.log(`::notice title=Gemma runtime research (not full acceptance)::${JSON.stringify(report).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewGemmaBridge()
