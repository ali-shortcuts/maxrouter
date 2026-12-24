// A NEW, explicitly gated DONE scenario, not replay of earlier uncertain OK/READY
// turns. One first turn per site; follow-up only on a confirmed runtime reply.
// No model switches, accounts, imported sessions, retries or HTTP replay.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { BrowserRuntime } from "../src/browser/runtime.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"
import { uniqueVisible, hasActiveGeneration, resolveSendControl } from "../src/browser/ui.mjs"
import { GEMMA_CANDIDATE } from "./review-gemma-bridge.mjs"
import { DUCKAI_UI, VERIFIED_USER_MESSAGE } from "./review-duckai-ui.mjs"

export const LIVE_FLOW_EXPECTED = "DONE"
export const LIVE_FLOW_PROMPT = "For this final-answer selection test, reply with exactly the word DONE."
export const LIVE_FLOW_FOLLOW_UP = "What word did you just reply with? Reply with that word only."
export const LIVE_FLOW_SITES = Object.freeze(["gemma", "g4f", "duckai"])
export function messageStructure(nodes, expected = "DONE") {
  const describe = (node) => {
    const attributes = {}
    for (const key of ["data-testid", "data-message-author-role", "data-role", "role"]) {
      const value = node.getAttribute(key)
      if (value && /^[a-z][a-z0-9_/-]{0,70}$/i.test(value) && !/[a-f0-9]{24,}/i.test(value)) attributes[key] = value
    }
    return { tag: node.tagName.toLowerCase(), attributes, classes: [...node.classList].filter((name) => /^[a-z][a-z0-9_/-]{0,50}$/i.test(name)).slice(0, 8) }
  }
  return nodes.slice(0, 300).map((node) => {
    const ancestors = []
    for (let p = node.parentElement; p && ancestors.length < 3; p = p.parentElement) ancestors.push(describe(p))
    return { ...describe(node), visible: !!node.getClientRects().length, characters: (node.innerText || "").length,
      exactExpected: (node.innerText || "").trim().replace(/[.!]/g, "") === expected, ancestors }
  }).filter((row) => row.visible)
}
const CANDIDATES = 'main [data-testid], main [data-message-author-role], main [data-role], .chat-markdown, .message .content_inner, main article, main p'
async function snapshot(page, report) {
  report.messageStructure = (await page.locator(CANDIDATES).evaluateAll(messageStructure, LIVE_FLOW_EXPECTED)).filter((row) => row.exactExpected || row.characters && (/message|assistant|response|error/i.test(JSON.stringify(row.attributes)) || row.classes.includes("chat-markdown"))).slice(0, 12)
  report.alertCount = await page.locator('[role="alert"]').filter({ visible: true }).count()
}
async function openPublic(context, site) {
  const page = await context.newPage()
  const response = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 35000 })
  if (!response || response.status() >= 400 || !isSitePage(site, page.url())) throw new Error("BROWSER_PUBLIC_ACCESS_STOP")
  await delay(2000)
  if (await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) throw new Error("BROWSER_CHALLENGE_STOP")
  return page
}
export async function runLiveFlow(context, id, { preparationOnly = false } = {}) {
  if (!LIVE_FLOW_SITES.includes(id)) throw new Error("BROWSER_FLOW_SITE_NOT_REVIEWED")
  const report = { id, liveChatVerified: false, dispatchCount: 0, firstCompleted: false, secondCompleted: false, stage: "public-access" }
  let runtime
  try {
    const site = siteById(id)
    const page = await openPublic(context, site)
    if (id === "duckai") {
      // The assistant selector is mapped in src/browser/sites.mjs from live
      // DOM evidence (owner DevTools, 2026-12-10). Observe structural
      // evidence, never claim this direct DOM probe is a successful runtime
      // integration.
      report.stage = "single-new-scenario"
      const baseline = await page.locator(CANDIDATES).evaluateAll(messageStructure, LIVE_FLOW_EXPECTED)
      if (baseline.some((row) => row.exactExpected) || await page.locator(VERIFIED_USER_MESSAGE).count() || await hasActiveGeneration(page, DUCKAI_UI.busy)) throw new Error("BROWSER_FLOW_NOT_EMPTY_IDLE")
      const input = await uniqueVisible(page, DUCKAI_UI.composer)
      if (!await input.isEditable() || await input.inputValue()) throw new Error("BROWSER_FLOW_NOT_EMPTY_IDLE")
      await input.fill(LIVE_FLOW_PROMPT, { timeout: 5000 })
      const send = await resolveSendControl(page, DUCKAI_UI)
      if (!await send.isEnabled() || !isSitePage(site, page.url())) throw new Error("BROWSER_SEND_DISABLED")
      report.dispatchCount++
      await send.click({ timeout: 5000 })
      const deadline = Date.now() + 120000
      do {
        if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
        report.activeGeneration = await hasActiveGeneration(page, DUCKAI_UI.busy)
        report.sawBusy ||= report.activeGeneration
        await snapshot(page, report)
        if (report.alertCount) throw new Error("BROWSER_SITE_ALERT_STOP")
        if (report.messageStructure.some((row) => row.exactExpected) && !report.activeGeneration) { report.exactReplyObserved = true; break }
        await delay(500)
      } while (Date.now() < deadline)
      report.stage = report.exactReplyObserved ? "duck-expected-text-observed-not-runtime-acceptance" : "duck-no-confirmed-reply-no-retry"
      return report
    }
    runtime = new BrowserRuntime(id, { timeoutMs: 90000 })
    runtime.context = async () => context
    // Capture only structural control state before runtime cleanup closes a
    // failed preparation tab. This research context has no account/private chat.
    const observePage = (observedPage) => {
      const closePage = observedPage.close.bind(observedPage)
      observedPage.close = async (...args) => {
        try {
          report.preCloseControls = {}
          for (const [key, selector] of Object.entries(runtime.selectors)) {
            if (!["composer", "send", "newChat", "modelTrigger", "modelOptions", "modelSelect", "busy", "assistant"].includes(key)) continue
            report.preCloseControls[key] = await observedPage.locator(selector).evaluateAll((nodes) => nodes.slice(0, 4).map((node) => ({
              tag: node.tagName.toLowerCase(), visible: !!node.getClientRects().length && getComputedStyle(node).visibility !== "hidden",
              disabled: !!node.disabled || node.getAttribute("aria-disabled") === "true", editable: node.isContentEditable || ["TEXTAREA", "INPUT"].includes(node.tagName) && !node.readOnly && !node.disabled,
              expanded: node.getAttribute("aria-expanded"), state: node.getAttribute("data-state"),
              hitTarget: (() => {
                const rect = node.getBoundingClientRect()
                const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
                return hit ? { tag: hit.tagName.toLowerCase(), role: hit.getAttribute("role"), targetOrDescendant: hit === node || node.contains(hit),
                  label: (hit.getAttribute("aria-label") || "").replace(/https?:\/\/\S+/g, "[redacted]").slice(0, 60) } : null
              })()
            })))
          }
        } catch {}
        return closePage(...args)
      }
    }
    context.on("page", observePage)
    const sendTurn = runtime.sendTurn.bind(runtime)
    runtime.sendTurn = async (turnPage, options) => {
      if (preparationOnly) throw new Error("BROWSER_RESEARCH_NO_DISPATCH")
      try { return await sendTurn(turnPage, { ...options, onSubmit: () => { report.dispatchCount++; options.onSubmit?.() } }) }
      finally { await snapshot(turnPage, report).catch(() => {}) }
    }
    const profile = newProfileId()
    report.stage = "catalogue"
    const models = await runtime.models(profile)
    report.modelCount = models.size
    const selected = []
    // Resolve only the website's existing selection. Never choose another model.
    let value
    if (id === "gemma") {
      const name = (await page.locator(GEMMA_CANDIDATE.modelTrigger).innerText()).replace(/\s+/g, " ").trim()
      selected.push(...[...models.values()].filter((model) => model.name === name))
    } else {
      value = await page.locator(site.selectors.modelSelect).inputValue()
      selected.push(...[...models.values()].filter((model) => model.value === value))
    }
    if (selected.length !== 1) throw new Error("BROWSER_CURRENT_MODEL_AMBIGUOUS")
    report.selectedUiLabel = selected[0].name
    const messages = [{ role: "user", content: LIVE_FLOW_PROMPT }]
    report.stage = "runtime-first-turn"
    let first
    try { first = await runtime.chatTurn(profile, { model: selected[0].id, messages }) }
    catch (error) {
      if (!preparationOnly || error.message !== "BROWSER_RESEARCH_NO_DISPATCH") throw error
      report.stage = "runtime-preparation-complete-no-dispatch"
      return report
    }
    report.firstCompleted = true
    report.firstExactExpected = first.text.trim().replace(/[.!]/g, "") === LIVE_FLOW_EXPECTED
    if (!report.firstExactExpected) throw new Error("BROWSER_UNEXPECTED_RESEARCH_REPLY")
    const firstTab = runtime.pool(profile).entries.get(first.conversationId).page
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: LIVE_FLOW_FOLLOW_UP })
    report.stage = "runtime-same-tab-follow-up"
    const request = { model: selected[0].id, conversation_id: first.conversationId, messages }
    const second = await runtime.chatTurn(profile, request)
    report.secondCompleted = true
    report.followUpExactExpected = second.text.trim().replace(/[.!]/g, "") === LIVE_FLOW_EXPECTED
    report.sameConversationId = first.conversationId === second.conversationId
    report.sameTab = firstTab === runtime.pool(profile).entries.get(first.conversationId).page
    const cached = await runtime.chatTurn(profile, request)
    report.cachedWithoutDispatch = cached.cached === true && cached.text === second.text && report.dispatchCount === 2
    report.stage = "runtime-two-turn-flow-completed"
  } catch (error) {
    report.error = String(error.message).match(/^BROWSER_[A-Z_]+|net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "BROWSER_UI_TIMEOUT" : "BROWSER_FLOW_FAILED")
    if (error.browserStage) report.runtimeStage = error.browserStage
    report.pointerInterception = /intercepts pointer events/.test(String(error.message))
    report.unstableControl = /element is not stable/.test(String(error.message))
    if (!report.dispatchCount) report.operationDiagnostic = String(error.message).split("\n")[0].replace(/https?:\/\/\S+|[a-f0-9]{8}-[a-f0-9-]{27,}/gi, "[redacted]").slice(0, 160)
  } finally { await runtime?.dispose() }
  return report
}
export async function reviewLiveFlow() {
  const preparationOnly = process.env.MAXROUTER_NEW_LIVE_FLOW === "prepare"
  if (process.env.CI !== "true" || !["yes", "prepare", "gemma"].includes(process.env.MAXROUTER_NEW_LIVE_FLOW)) throw new Error("LIVE_FLOW_OPT_IN_REQUIRED")
  const browser = await chromium.launch({ headless: false, chromiumSandbox: false })
  const report = { timestamp: new Date().toISOString(), scenario: "new-DONE-final-answer-selection-not-replay", sites: [] }
  try {
    for (const id of process.env.MAXROUTER_NEW_LIVE_FLOW === "gemma" ? ["gemma"] : preparationOnly ? ["gemma", "g4f"] : LIVE_FLOW_SITES) {
      const context = await browser.newContext({ acceptDownloads: false })
      try {
        const result = await runLiveFlow(context, id, { preparationOnly })
        report.sites.push(result)
        const notice = { ...result, messageStructure: result.messageStructure?.slice(0, 3) }
        while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.messageStructure?.length) notice.messageStructure.pop()
        console.log(`::notice title=New live flow ${id} not seven-site acceptance::${JSON.stringify(notice).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
      } finally { await context.close() }
    }
  } finally { await browser.close() }
  await mkdir("test-results/live-flow", { recursive: true })
  await writeFile("test-results/live-flow/report.json", JSON.stringify(report, null, 2) + "\n")
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewLiveFlow()
