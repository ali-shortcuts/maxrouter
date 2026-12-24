// Focused, independently opted-in UI model-selection/response diagnosis.
// One NEW PING scenario on the observed enabled Mistral menu choice. This is
// not a replay/fallback of the previous default-model OK/READY conversations.
// No retries, account/session rotation, stealth, forced clicks or HTTP replay.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { mkdirSync, writeFileSync, renameSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { discoverUIModels, selectModel, uniqueVisible, clickUIControl, hasActiveGeneration, resolveSendControl } from "../src/browser/ui.mjs"
import { DUCKAI_UI, VERIFIED_USER_MESSAGE } from "./review-duckai-ui.mjs"
import { observeBrowserNetwork } from "./browser-network-summary.mjs"
import { messageStructure } from "./review-live-flow.mjs"

// This exact radio value was observed enabled in the earlier clean UI review.
export const DUCK_DIAGNOSTIC_CHOICE = "model-picker-row-mistral-small-2603"
export const DUCK_DIAGNOSTIC_PROMPT = "For this independent Mistral UI selection test, reply with exactly PING."
export function summarizeDuckNotices(nodes) {
  const visible = (node) => !!node.getClientRects().length && getComputedStyle(node).visibility !== "hidden"
  return nodes.filter(visible).slice(0, 100).map((node) => {
    const text = (node.innerText || "").trim()
    return { tag: node.tagName.toLowerCase(), role: ["alert", "dialog", "status", "log", "alertdialog"].includes(node.getAttribute("role")) ? node.getAttribute("role") : null, characters: text.length,
      // Diagnostic hints only, not selectors or permission to bypass a gate.
      challengeHint: /verify you are human|checking your browser|security verification|captcha/i.test(text),
      limitHint: /rate limit|usage limit|reached.{0,30}limit|try again later|too many requests/i.test(text),
      consentHint: /agree|consent|accept.{0,20}terms/i.test(text),
      errorHint: /something went wrong|unable to|could not|couldn't|error/i.test(text) }
  })
}
export async function observationDeadline(operation, timeoutMs, onTimeout = () => {}) {
  let timer
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => { try { onTimeout() } finally { reject(new Error("BROWSER_DIAGNOSTIC_DEADLINE")) } }, timeoutMs)
    })])
  } finally { clearTimeout(timer) }
}
async function sample(page, report) {
  report.activeGeneration = await hasActiveGeneration(page, DUCKAI_UI.busy)
  report.sawBusy ||= report.activeGeneration
  report.notices = await page.locator('[role="alert"], [role="dialog"], dialog, [aria-live]').evaluateAll(summarizeDuckNotices)
  report.structure = (await page.locator('main [data-testid], main [data-message-author-role], main [data-role], main article, main p').evaluateAll(messageStructure, "PING"))
    .filter((row) => row.exactExpected || /message|assistant|response|error/i.test(JSON.stringify(row.attributes))).slice(0, 12)
}
export async function inspectDuckDiagnostic(page, report = { id: "duckai", liveChatVerified: false, dispatchCount: 0 }, networkSnapshot = () => ({ groups: [] }), { preparationOnly = false, onProgress = () => {}, signal } = {}) {
  const site = siteById("duckai")
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
  const stage = (value) => { signal?.throwIfAborted(); report.stage = value; onProgress(value) }
  stage("read-catalogue")
  const input = await uniqueVisible(page, DUCKAI_UI.composer)
  if (!await input.isEditable() || await input.inputValue() || await hasActiveGeneration(page, DUCKAI_UI.busy) || await page.locator(VERIFIED_USER_MESSAGE).count()) throw new Error("BROWSER_RESEARCH_NOT_EMPTY_IDLE")
  const models = await discoverUIModels(page, site, DUCKAI_UI)
  const selected = [...models.values()].filter((model) => model.value === DUCK_DIAGNOSTIC_CHOICE)
  if (selected.length !== 1) throw new Error("BROWSER_REVIEWED_MODEL_UNAVAILABLE")
  stage("explicit-reviewed-model-selection")
  await selectModel(page, DUCKAI_UI, selected[0])
  await delay(500)
  // Prove selection from the live checked radio, not merely from a click.
  await clickUIControl(await uniqueVisible(page, DUCKAI_UI.modelTrigger))
  const checked = page.locator(`${DUCKAI_UI.modelOptions}[aria-checked="true"]`).filter({ visible: true })
  try {
    await checked.first().waitFor({ state: "visible", timeout: 5000 })
    if (await checked.count() !== 1 || await checked.getAttribute("data-testid") !== DUCK_DIAGNOSTIC_CHOICE) throw new Error("BROWSER_MODEL_SELECTION_NOT_CONFIRMED")
    report.selectedUiLabel = selected[0].name
    report.selectionConfirmed = true
  } finally {
    await page.keyboard.press("Escape")
    await page.locator(DUCKAI_UI.modelOptions).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 5000 })
  }
  stage("inspect-selected-view")
  await sample(page, report)
  if (report.notices.some((row) => row.challengeHint || row.limitHint || row.consentHint || row.errorHint) || report.activeGeneration || await input.inputValue()) throw new Error("BROWSER_RESEARCH_GATE_STOP")
  if (preparationOnly) { stage("selected-model-preparation-no-dispatch"); return report }
  stage("one-new-ping-turn")
  await clickUIControl(input, { timeoutMs: 2000, trial: true })
  signal?.throwIfAborted()
  await input.fill(DUCK_DIAGNOSTIC_PROMPT)
  const send = await resolveSendControl(page, DUCKAI_UI)
  const enabledAt = Date.now() + 2000
  while (!await send.isEnabled() && Date.now() < enabledAt) { signal?.throwIfAborted(); await delay(50) }
  if (!await send.isEnabled() || !isSitePage(site, page.url())) throw new Error("BROWSER_SEND_DISABLED")
  signal?.throwIfAborted()
  report.dispatchCount++
  // Persist BEFORE the one click: even a killed runner cannot report zero
  // after a possibly submitted message. No prompt/response text is written.
  stage("dispatch-marked-before-click")
  await clickUIControl(send)
  stage("observe-new-ping-turn")
  const deadline = Date.now() + 120000
  do {
    signal?.throwIfAborted()
    if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
    await sample(page, report)
    if (networkSnapshot().groups.some((group) => ["xhr", "fetch", "eventsource"].includes(group.type) && (group.statuses[429] || group.statuses[403]))) {
      report.stage = "browser-access-status-stop-no-retry"; return report
    }
    if (report.notices.some((row) => row.challengeHint || row.limitHint || row.errorHint)) { report.stage = "visible-notice-stop-no-retry"; return report }
    if (!report.activeGeneration && report.structure.some((row) => row.exactExpected)) {
      report.stage = "expected-text-observed-not-runtime-acceptance"; report.exactReplyObserved = true; return report
    }
    await delay(500)
  } while (Date.now() < deadline)
  report.stage = "no-confirmed-reply-no-retry"
  return report
}
export async function reviewDuckDiagnostic() {
  const mode = process.env.MAXROUTER_DUCK_DIAGNOSTIC
  if (process.env.CI !== "true" || !["yes", "prepare"].includes(mode)) throw new Error("DUCK_DIAGNOSTIC_OPT_IN_REQUIRED")
  const preparationOnly = mode === "prepare"
  const report = { id: "duckai", liveChatVerified: false, dispatchCount: 0, preparationOnly, stage: "launch", timestamp: new Date().toISOString() }
  let browser, context, observer
  const abort = new AbortController()
  mkdirSync("test-results/duckai-diagnostic", { recursive: true })
  const checkpoint = () => {
    if (observer) report.network = observer.summary()
    const path = "test-results/duckai-diagnostic/report.json"
    writeFileSync(`${path}.tmp`, JSON.stringify(report, null, 2) + "\n")
    renameSync(`${path}.tmp`, path)
    console.log(`::notice title=Duck.ai diagnostic checkpoint::${JSON.stringify({ stage: report.stage, dispatchCount: report.dispatchCount, preparationOnly, selectionConfirmed: report.selectionConfirmed === true })}`)
  }
  checkpoint()
  try {
    await observationDeadline((async () => {
      browser = await chromium.launch({ headless: false, chromiumSandbox: false })
      context = await browser.newContext({ acceptDownloads: false })
      context.setDefaultTimeout(10000)
      const page = await context.newPage()
      const site = siteById("duckai")
      observer = observeBrowserNetwork(page, new URL(site.url).origin)
      report.stage = "public-access"; checkpoint()
      const response = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 35000 })
      report.httpStatus = response?.status()
      if (!report.httpStatus || report.httpStatus >= 400) throw new Error("BROWSER_PUBLIC_ACCESS_STOP")
      await delay(2000)
      const challenge = await observationDeadline(page.locator("body").evaluate((body) => /verify you are human|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000))), 10000)
      if (challenge) throw new Error("BROWSER_CHALLENGE_STOP")
      await inspectDuckDiagnostic(page, report, observer.summary, { preparationOnly, onProgress: checkpoint, signal: abort.signal })
    })(), 180000, () => abort.abort(new Error("BROWSER_DIAGNOSTIC_DEADLINE")))
  } catch (error) {
    report.error = String(error.message).match(/^BROWSER_[A-Z_]+|net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "BROWSER_UI_TIMEOUT" : "DUCK_DIAGNOSTIC_FAILED")
  } finally {
    checkpoint(); observer?.dispose()
    if (context) await observationDeadline(context.close(), 5000).catch(() => {})
    if (browser) await observationDeadline(browser.close(), 5000).catch(() => {})
  }
  const notice = { ...report, structure: report.structure?.slice(0, 2), notices: report.notices?.slice(0, 6), network: report.network ? { ...report.network, groups: [...report.network.groups].sort((a, b) => Number(["xhr", "fetch", "eventsource"].includes(b.type)) - Number(["xhr", "fetch", "eventsource"].includes(a.type))) } : { groups: [] } }
  while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.structure?.length) notice.structure.pop()
  while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.notices?.length) notice.notices.pop()
  while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.network.groups.length) notice.network.groups.pop()
  console.log(`::notice title=Duck.ai focused diagnostic not runtime acceptance::${JSON.stringify(notice).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
  markReviewFailure(report)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewDuckDiagnostic()
