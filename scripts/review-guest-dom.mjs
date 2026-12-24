// Explicitly opted-in research: one harmless guest turn on each observed UI.
// No login, model switching, retries, API replay, profile import or raw replies.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { siteById, isSitePage } from "../src/browser/sites.mjs"
import { uniqueVisible, resolveSendControl } from "../src/browser/ui.mjs"
import { publicControlMetadata } from "./review-public-ui.mjs"

// Observed controls from runs 48336236978 and 48337491704; no invented defaults.
export const GUEST_CONTROLS = Object.freeze({
  // Live evidence 2026-12-16: empty composer has no send button;
  // typing reveals an enabled arrow named "Send" (not "Ask").
  duckai: { composer: 'textarea[name="user-prompt"]', send: 'button[aria-label="Send"]' },
  gemma: { composer: 'textarea', send: 'button[aria-label="Send message"]' }
})
export const GUEST_PROMPT = "Reply with the single word OK."
export const CANDIDATE_SELECTOR = 'main article, main p, main .prose, main [data-message-author-role], main [data-role], main [data-testid]'

// Runs only on empty guest contexts. No textContent/innerText is returned.
export function summarizeGuestDOM(nodes) {
  const describe = (node) => {
    const attrs = {}
    for (const key of ["data-testid", "data-role", "data-message-author-role", "data-slot", "role"]) {
      const value = node.getAttribute(key)
      if (value && /^[a-zA-Z][a-zA-Z0-9_/-]{0,70}$/.test(value) && !/[a-f0-9]{24,}/i.test(value)) attrs[key] = value
    }
    return { tag: node.tagName.toLowerCase(), attributes: attrs,
      classes: [...node.classList].filter((name) => /^[a-z][a-z0-9:_/-]{0,60}$/.test(name)).slice(0, 10) }
  }
  return nodes.slice(0, 500).map((node) => {
    const text = (node.innerText || "").trim()
    const ancestors = []
    for (let parent = node.parentElement; parent && ancestors.length < 4; parent = parent.parentElement) ancestors.push(describe(parent))
    return { ...describe(node), textLength: text.length,
      exactExpectedReply: text.replace(/[.!]/g, "") === "OK",
      visible: !!node.getClientRects().length, ancestors }
  }).filter((row) => row.visible && row.textLength > 0)
}

export async function inspectOneGuestTurn(page, siteId) {
  const controls = GUEST_CONTROLS[siteId]
  if (!controls) throw new Error("GUEST_SITE_NOT_REVIEWED")
  const site = siteById(siteId)
  if (!isSitePage(site, page.url())) throw new Error("GUEST_ORIGIN_NOT_REVIEWED")
  const baseline = await page.locator(CANDIDATE_SELECTOR).evaluateAll(summarizeGuestDOM)
  const baselineExact = baseline.filter((row) => row.exactExpectedReply).length
  const result = { id: siteId, liveChatVerified: false, dispatchAttempted: false, exactReplyObserved: false, sawEnabledStop: false }
  const input = await uniqueVisible(page, controls.composer)
  if (!await input.isEditable() || await input.inputValue()) throw new Error("GUEST_COMPOSER_NOT_EMPTY_AND_EDITABLE")
  await input.fill(GUEST_PROMPT, { timeout: 5000 })
  // Send may exist only after typing (Duck.ai empty composer has no
  // send button); resolve through the candidate set after fill.
  const send = await resolveSendControl(page, controls)
  if (!await send.isEnabled()) { result.status = "send-disabled-no-dispatch"; return result }
  if (!isSitePage(site, page.url())) throw new Error("GUEST_ORIGIN_NOT_REVIEWED")
  // Set BEFORE click: any dispatch exception is uncertain; never retry it.
  result.dispatchAttempted = true
  try {
    await send.click({ timeout: 5000 })
    const deadline = Date.now() + 45000
    while (Date.now() < deadline) {
      if (!isSitePage(site, page.url())) { result.status = "redirect-after-dispatch-no-retry"; return result }
      const buttons = await page.locator("button").evaluateAll(publicControlMetadata)
      const activeStop = buttons.some((row) => row.visible && !row.disabled && /^stop(?: generating| generation| response)?$/i.test(row.attributes["aria-label"] || row.text || ""))
      result.sawEnabledStop ||= activeStop
      const candidates = await page.locator(CANDIDATE_SELECTOR).evaluateAll(summarizeGuestDOM)
      result.exactReplyObserved ||= candidates.filter((row) => row.exactExpectedReply).length > baselineExact
      result.candidates = candidates.filter((row) => row.exactExpectedReply || row.attributes["data-message-author-role"] || row.attributes["data-role"] || /assistant|message|response/i.test(row.attributes["data-testid"] || "")).slice(0, 24)
      result.postSendControls = buttons.filter((row) => row.visible && (/stop|copy|retry|regenerate|sign|log|send|ask/i.test(row.attributes["aria-label"] || row.text || ""))).slice(0, 12)
      if (result.exactReplyObserved && !activeStop) {
        result.status = "expected-text-observed-not-full-acceptance"
        return result
      }
      await delay(500)
    }
    result.status = "no-confirmed-expected-reply-no-retry"
  } catch (error) {
    result.status = "uncertain-dispatch-or-inspection-no-retry"
    result.error = String(error.message).match(/^BROWSER_[A-Z_]+/)?.[0] || "GUEST_REVIEW_FAILED"
  }
  return result
}

export async function reviewGuestDOM() {
  if (process.env.CI !== "true" || process.env.MAXROUTER_GUEST_DOM_REVIEW !== "yes") throw new Error("GUEST_DOM_REVIEW_OPT_IN_REQUIRED")
  const report = { format: "maxrouter-guest-dom-v1", timestamp: new Date().toISOString(), scope: "one message per reviewed guest site; no retry; no accounts; not seven-site acceptance", sites: [] }
  const browser = await chromium.launch({ headless: false, chromiumSandbox: false })
  try {
    for (const id of Object.keys(GUEST_CONTROLS)) {
      const context = await browser.newContext({ acceptDownloads: false })
      let result = { id, liveChatVerified: false, dispatchAttempted: false }
      try {
        const page = await context.newPage()
        const response = await page.goto(siteById(id).url, { waitUntil: "domcontentloaded", timeout: 35000 })
        result.httpStatus = response?.status()
        if (!result.httpStatus || result.httpStatus >= 400) result.status = "http-denied-or-error-stop"
        else {
          await delay(2000)
          const challenge = await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))
          if (challenge) result.status = "possible-challenge-stop"
          else result = { ...result, ...await inspectOneGuestTurn(page, id) }
        }
      } catch (error) {
        result.status = "not-ready-stop"
        result.error = String(error.message).match(/^(?:BROWSER|GUEST)_[A-Z_]+|net::[A-Z_]+/)?.[0] || "GUEST_REVIEW_FAILED"
      } finally { await context.close() }
      report.sites.push(result)
      const notice = { ...result, candidates: result.candidates?.slice(0, 3), postSendControls: result.postSendControls?.slice(0, 4) }
      while (Buffer.byteLength(JSON.stringify(notice)) > 3400 && notice.candidates?.length) notice.candidates.pop()
      console.log(`::notice title=Guest DOM ${id} (not full acceptance)::${JSON.stringify(notice).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`)
    }
  } finally { await browser.close() }
  await mkdir("test-results/guest-dom", { recursive: true })
  await writeFile("test-results/guest-dom/report.json", JSON.stringify(report, null, 2) + "\n")
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewGuestDOM()
