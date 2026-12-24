// Inspect the remaining public access gates, read-only: the AskAI hero
// form is observed, never filled or submitted (it is a landing form that
// can trigger signup/trial, not a chat composer); Arena compose-only;
// Infinall read-only; never sign in, accept terms or trial.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { uniqueVisible } from "../src/browser/ui.mjs"
import { publicControlMetadata, reviewPublicNavigation } from "./review-public-ui.mjs"

export const ACCESS_GATE_SITES = Object.freeze(["askai", "arena", "infinall"])
export const ACCESS_GATE_PROMPT = "For this website access test, reply with exactly the word HELLO."
export async function inspectAccessGate(page, id, report = { id, liveChatVerified: false, dispatchCount: 0, stage: "inspect-public-access" }, { submitArena = false } = {}) {
  if (!ACCESS_GATE_SITES.includes(id)) throw new Error("ACCESS_SITE_NOT_REVIEWED")
  const site = siteById(id)
  if (!isSitePage(site, page.url())) throw new Error("BROWSER_LOGIN_REQUIRED")
  if (id === "askai") {
    // Observation only: presence/editability of the hero form is
    // recorded; it is never filled or submitted.
    const input = await uniqueVisible(page, "#heroTextarea")
    report.heroFormEditable = await input.isEditable().catch(() => false)
    report.stage = "askai-hero-form-observed-not-submitted"
  } else if (id === "arena") {
    const input = await uniqueVisible(page, '[role="textbox"][contenteditable="true"][aria-label="Ask anything…"]')
    if (!await input.isEditable() || (await input.innerText()).trim()) throw new Error("BROWSER_RESEARCH_NOT_EMPTY_IDLE")
    await input.fill(ACCESS_GATE_PROMPT, { timeout: 5000 })
    await delay(1000)
    report.stage = "arena-composer-filled-not-submitted"
    if (submitArena) {
      const send = await uniqueVisible(page, 'button[type="submit"][aria-label="Send message"]')
      if (!await send.isEnabled() || !isSitePage(site, page.url())) throw new Error("BROWSER_SEND_DISABLED")
      report.dispatchCount = 1
      try { await send.click({ timeout: 5000 }); await delay(15000) }
      catch { report.uncertainDispatch = true }
      report.stage = "arena-single-reviewed-send-no-retry"
    }
  } else report.stage = "infinall-public-login-only-no-account"
  report.sameOrigin = isSitePage(site, page.url())
  if (!report.sameOrigin) { report.stage = "redirected-access-stop"; return report }
  report.navigation = await reviewPublicNavigation(page)
  report.controls = (await page.locator('button, input, textarea, select, [role="dialog"], [role="textbox"], [role="option"]').evaluateAll(publicControlMetadata)).filter((row) => row.visible && row.tag !== "input").slice(0, 40)
  report.emailFieldCount = await page.locator('input[type="email"]').filter({ visible: true }).count()
  report.passwordFieldCount = await page.locator('input[type="password"]').filter({ visible: true }).count()
  report.dialogCount = await page.locator('[role="dialog"]').filter({ visible: true }).count()
  return report
}
export async function reviewAccessGates() {
  if (process.env.CI !== "true" || !["yes", "arena"].includes(process.env.MAXROUTER_ACCESS_GATE_REVIEW)) throw new Error("ACCESS_GATE_OPT_IN_REQUIRED")
  const browser = await chromium.launch({ headless: false, chromiumSandbox: false })
  const report = { timestamp: new Date().toISOString(), sites: [] }
  try {
    for (const id of process.env.MAXROUTER_ACCESS_GATE_REVIEW === "arena" ? ["arena"] : ACCESS_GATE_SITES) {
      const context = await browser.newContext({ acceptDownloads: false })
      let result = { id, liveChatVerified: false, dispatchCount: 0, stage: "public-access" }
      try {
        const page = await context.newPage()
        const response = await page.goto(siteById(id).url, { waitUntil: "domcontentloaded", timeout: 35000 })
        result.httpStatus = response?.status()
        if (!result.httpStatus || result.httpStatus >= 400) throw new Error("BROWSER_PUBLIC_ACCESS_STOP")
        await delay(2000)
        if (await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) throw new Error("BROWSER_CHALLENGE_STOP")
        await inspectAccessGate(page, id, result, { submitArena: process.env.MAXROUTER_ACCESS_GATE_REVIEW === "arena" })
      } catch (error) { result.error = String(error.message).match(/^(?:BROWSER|ACCESS)_[A-Z_]+|net::[A-Z_]+/)?.[0] || "ACCESS_REVIEW_FAILED" }
      finally { await context.close() }
      report.sites.push(result)
      const notice = { ...result, controls: result.controls?.slice(0, 14) }
      while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.controls?.length) notice.controls.pop()
      while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.navigation?.actions?.length) notice.navigation.actions.pop()
      console.log(`::notice title=Access gate ${id} not chat acceptance::${JSON.stringify(notice).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
    }
  } finally { await browser.close() }
  await mkdir("test-results/access-gates", { recursive: true })
  await writeFile("test-results/access-gates/report.json", JSON.stringify(report, null, 2) + "\n")
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewAccessGates()
