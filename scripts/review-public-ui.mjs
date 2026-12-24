// Opt-in, read-only public UI research in a clean CI browser. NOT acceptance.
// Never loads a user's profile or signs in. The independent guest-chat opt-in
// permits one non-sensitive G4F message, with no retries, selection or fallback.
// May open only the reviewed model-picker triggers below; no option is selected.
import { chromium } from "playwright-core"
import { markReviewFailure } from "./review-exit.mjs"
import { mkdir, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { SITES, isSitePage } from "../src/browser/sites.mjs"
import { assertReady, discoverModels, freshChat, sendChat } from "../src/browser/ui.mjs"

// Only used with fresh anonymous contexts, never a local account/profile.
export function publicControlMetadata(nodes) {
  const clean = (value) => typeof value === "string" ? value.replace(/\s+/g, " ").trim()
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|[a-f0-9]{8}-[a-f0-9-]{27,}|[a-f0-9]{32,}/gi, "[redacted]").slice(0, 160) : null
  const rows = nodes.slice(0, 2000).map((node) => {
    const attributes = {}
    for (const name of ["role", "aria-label", "aria-haspopup", "aria-expanded", "aria-disabled", "aria-checked", "type", "data-testid", "data-test", "data-model-id", "data-value", "name"]) {
      const value = clean(node.getAttribute(name))
      if (value) attributes[name] = value
    }
    if (["BUTTON", "OPTION"].includes(node.tagName) && node.getAttribute("value")) attributes.value = clean(node.getAttribute("value"))
    const id = node.id || ""
    if (/^[a-zA-Z_][a-zA-Z0-9_-]{0,70}$/.test(id) && !/[a-f0-9]{24,}|\d{8,}/i.test(id)) attributes.id = id
    const style = node.ownerDocument.defaultView.getComputedStyle(node)
    const tag = node.tagName.toLowerCase()
    return { tag, attributes, editable: !!node.isContentEditable,
      // No text from textareas, inputs, contenteditable, or page/chat containers.
      text: (["button", "a", "label", "option"].includes(tag) || ["option", "menuitem", "menuitemradio", "radio"].includes(node.getAttribute("role"))) && (node.textContent || "").length <= 200 ? clean(node.textContent) : null,
      visible: !!node.getClientRects().length && !["hidden", "collapse"].includes(style.visibility),
      disabled: node.matches(":disabled") || node.getAttribute("aria-disabled") === "true" }
  })
  const priority = (row) => (row.visible ? 0 : 100) + (row.tag === "textarea" || row.editable ? 0 : row.tag === "select" ? 1 : row.tag === "button" ? 2 : row.tag === "input" ? 3 : row.tag === "option" ? 5 : 4)
  return rows.sort((a, b) => priority(a) - priority(b)).slice(0, 240)
}

// These triggers were observed on clean live public pages in run 48335131492.
// They are research candidates, NOT complete production chat mappings.
export const REVIEW_PICKERS = Object.freeze({
  duckai: 'button[data-testid="model-picker-button"]',
  gemma: 'button[aria-haspopup="menu"]',
  arena: 'button[aria-label="Model"][aria-haspopup="dialog"]'
})

// Public routes verified on Arena's own site. These are page destinations,
// not API endpoints. Each is inspected in a fresh anonymous context; no
// prompt is filled, no option is selected and no Send action is attempted.
export const ARENA_SURFACES = Object.freeze([
  { id: "direct", path: "/direct" },
  { id: "text-direct", path: "/text/direct" },
  { id: "side-by-side", path: "/side-by-side" },
  { id: "agent", path: "/agent" },
  { id: "code", path: "/code" },
  { id: "image-direct", path: "/image/direct" },
  { id: "video", path: "/video" },
  { id: "search-direct", path: "/search/direct" }
])

// Only these surfaces returned HTTP 200 in the first public-only pass.
// Routes that returned HTTP 429 are deliberately excluded from the focused
// follow-up rather than being retried.
export const ARENA_PUBLIC_REVIEW_PATHS = Object.freeze([
  "/direct", "/text/direct", "/side-by-side", "/agent", "/code"
])

export async function reviewArenaSurfaces(browser, site) {
  const base = new URL(site.url)
  const surfaces = []
  const surfacesToReview = process.env.MAXROUTER_ARENA_SURFACE_REVIEW === "yes"
    ? ARENA_SURFACES.filter((surface) => ARENA_PUBLIC_REVIEW_PATHS.includes(surface.path))
    : ARENA_SURFACES
  for (const surface of surfacesToReview) {
    const row = { id: surface.id, path: surface.path, liveChatVerified: false }
    const context = await browser.newContext({ acceptDownloads: false })
    try {
      const page = await context.newPage()
      const target = new URL(surface.path, base)
      if (target.origin !== base.origin || target.search || target.hash) {
        row.status = "unsafe-public-route-refused"
      } else {
        const response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 35_000 })
        row.httpStatus = response?.status() ?? null
        await delay(1800)
        row.sameOrigin = isSitePage(site, page.url())
        if (!row.sameOrigin) row.status = "redirected-origin-requires-review"
        else if (!Number.isInteger(row.httpStatus) || row.httpStatus >= 400) row.status = "http-access-denied-or-error"
        else {
          const challenge = await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))
          if (challenge) row.status = "possible-challenge-stop"
          else {
            row.status = "public-surface-controls-collected-not-chat-verified"
            row.controls = await page.locator('button, a, input, textarea, select, label, option, [contenteditable="true"], [role="menuitemradio"], [role="option"], [role="dialog"]').evaluateAll(publicControlMetadata)
            row.surfacePickers = await reviewArenaSurfaceMenus(page, site.id)
            row.modelPicker = row.surfacePickers?.model
            row.privacyNoticeVisible = await page.locator("body").evaluate((body) =>
              /your conversations and certain other personal information will be disclosed/i.test((body.innerText || "").slice(0, 8000)))
            row.promptEntered = false
            row.modelSelected = false
            row.sendAttempted = false
          }
        }
      }
    } catch (error) {
      row.status = "navigation-or-inspection-failed"
      row.error = String(error.message).match(/net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "TIMEOUT" : "BROWSER_REVIEW_FAILED")
    } finally {
      await context.close()
    }
    surfaces.push(row)
    console.log(`arena/${surface.id}: ${row.status || "not-reviewed"}; liveChatVerified=false`)
  }
  return surfaces
}

export const ARENA_SURFACE_PICKERS = Object.freeze({
  mode: 'button[role="combobox"][aria-label="Mode"]',
  modality: 'button[aria-label^="Modality:"][aria-haspopup="dialog"]',
  model: 'button[aria-label="Model"][aria-haspopup="dialog"], button[aria-haspopup="dialog"]:has-text("Model")'
})

async function inspectObservedPicker(page, selector, maxTriggers = 1) {
  const stageError = (error) => error?.name === "TimeoutError" ? "TIMEOUT"
    : String(error?.message || "").match(/net::[A-Z_]+/)?.[0] || "PICKER_INSPECTION_FAILED"
  try {
    const trigger = page.locator(selector).filter({ visible: true })
    const count = await trigger.count()
    if (count === 0) return { status: "missing-trigger", triggerCount: 0, pickers: [] }
    if (count > maxTriggers) return { status: "too-many-reviewed-triggers", triggerCount: count, pickers: [] }
    const pickers = []
    for (let index = 0; index < count; index++) {
      const item = trigger.nth(index)
      try {
        if (!await item.isEnabled()) {
          pickers.push({ index, status: "disabled-trigger", controls: [] })
          continue
        }
      } catch (error) {
        pickers.push({ index, status: "trigger-state-failed", error: stageError(error), controls: [] })
        continue
      }

      let opened = false
      let failure = null
      let controls = []
      try {
        await item.click({ timeout: 4000 })
        opened = true
        // Read the newly visible dialog/menu, not all page controls. If the
        // site exposes a nonstandard popup, still collect bounded visible
        // menu-like metadata without selecting any option.
        await delay(500)
        controls = await page.locator(
          '[role="menu"], [role="listbox"], [role="dialog"], [role="option"], [role="menuitemradio"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], input[type="radio"], [role="menu"] button, [role="dialog"] button'
        ).evaluateAll(publicControlMetadata, { timeout: 4000 })
      } catch (error) {
        failure = stageError(error)
        // A click may have opened the chooser even when a later DOM read
        // timed out. Keep any metadata already collected, never infer success.
      } finally {
        if (opened) await page.keyboard.press("Escape").catch(() => {})
      }
      pickers.push({
        index,
        status: failure ? "picker-inspection-failed" : "opened-read-only",
        ...(failure ? { error: failure } : {}),
        controls: controls.filter((row) => row.visible).slice(0, 40)
      })
    }
    return {
      status: pickers.every((picker) => picker.status === "opened-read-only" || picker.status === "disabled-trigger")
        ? "reviewed-read-only" : "partial-picker-review",
      triggerCount: count,
      pickers,
      controls: pickers.flatMap((picker) => picker.controls || [])
    }
  } catch (error) {
    return { status: "picker-trigger-inspection-failed", error: stageError(error), triggerCount: null, pickers: [] }
  }
}

export async function reviewArenaSurfaceMenus(page, siteId) {
  if (siteId !== "arena") return { status: "not-reviewed" }
  // Keep each menu read independent: one slow Mode/Modality dialog must not
  // erase the other surfaces' model inventory.
  const mode = await inspectObservedPicker(page, ARENA_SURFACE_PICKERS.mode)
  const modality = await inspectObservedPicker(page, ARENA_SURFACE_PICKERS.modality)
  // Side-by-Side can present one model chooser per response column. Never inspect
  // a larger/unknown set of triggers by clicking them.
  const model = await inspectObservedPicker(page, ARENA_SURFACE_PICKERS.model, 2)
  return {
    status: [mode, modality, model].every((item) => ["reviewed-read-only", "missing-trigger", "too-many-reviewed-triggers"].includes(item.status))
      ? "reviewed-read-only" : "partial-picker-review",
    mode, modality, model
  }
}

export async function reviewModelPicker(page, siteId) {
  const selector = REVIEW_PICKERS[siteId]
  if (!selector) return { status: "not-reviewed" }
  const trigger = page.locator(selector).filter({ visible: true })
  if (await trigger.count() !== 1 || !await trigger.isEnabled()) return { status: "missing-or-ambiguous-trigger" }
  await trigger.click({ timeout: 5000 })
  try {
    await delay(700)
    const controls = await page.locator('[role="menu"], [role="listbox"], [role="dialog"], [role="option"], [role="menuitemradio"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], input[type="radio"], [role="menu"] button, [role="dialog"] button').evaluateAll(publicControlMetadata)
    return { status: "opened-no-selection-or-message", controls: controls.filter((row) => row.visible).slice(0, 30) }
  } finally { await page.keyboard.press("Escape") }
}
// Read navigation targets only from the public page. Never export query/hash,
// cross-origin auth URLs or conversation IDs, and never follow these links here.
export async function reviewPublicNavigation(page) {
  const links = await page.locator("a[href]").evaluateAll((nodes) => nodes.flatMap((node) => {
    const label = (node.innerText || node.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()
    if (!/^(?:Ask AI|AI Chat|Chat|Start chatting|Start chat|Try now|Get started|Log in|Login|Sign in|Continue with Google)$/i.test(label)) return []
    const url = new URL(node.href)
    if (url.origin !== location.origin || url.search || url.hash || !/^\/[a-zA-Z/-]{0,80}$/.test(url.pathname)) return []
    return [{ label, path: url.pathname }]
  }))
  const controls = await page.locator('button, [role="button"], [role="textbox"], textarea, [contenteditable="true"]').evaluateAll(publicControlMetadata)
  return { links: links.slice(0, 12), actions: controls.filter((row) => row.visible &&
    (row.editable || row.tag === "textarea" || /send|new chat|new conversation|google|model|ask ai|trial|log in|login/i.test(`${row.text || ""} ${row.attributes["aria-label"] || ""}`))).slice(0, 16) }
}
export async function reviewPublicUI() {
  if (process.env.CI !== "true" || process.env.MAXROUTER_PUBLIC_UI_REVIEW !== "yes") throw new Error("PUBLIC_UI_REVIEW_OPT_IN_REQUIRED")
  const arenaOnly = process.env.MAXROUTER_ARENA_SURFACE_REVIEW === "yes"
  const report = { format: "maxrouter-public-ui-review-v1", timestamp: new Date().toISOString(),
    scope: arenaOnly ? "Arena only: five previously HTTP-200 public views; no prompt/login/chat; read-only model/menu inspection; routes previously returning HTTP 429 are excluded" :
      process.env.MAXROUTER_GUEST_CHAT_REVIEW === "yes" ? "one G4F guest message separately opted in; other sites public UI only; no account/login; not seven-site acceptance" : "clean anonymous public pages only; no login/typing/chat; reviewed model-picker opening only; not acceptance", sites: [] }
  let browser
  try {
    // CI-only disposable browser, same sandbox setting as the fixture suite.
    // Ubuntu hosted runners may deny Chromium user namespaces. This is not a
    // production sign-in browser: no account/profile can be supplied here.
    browser = await chromium.launch({ headless: false, chromiumSandbox: false })
    const sitesToReview = arenaOnly ? SITES.filter((site) => site.id === "arena") : SITES
    for (const site of sitesToReview) {
      const row = { id: site.id, liveChatVerified: false }
      // The focused Arena-only job must not inspect the landing page first:
      // its public-navigation panel can time out before the five independently
      // reviewed surfaces are reached. Each surface helper owns a fresh
      // isolated context, records its own failure, and never sends or selects.
      if (arenaOnly && site.id === "arena") {
        try {
          row.arenaSurfaces = await reviewArenaSurfaces(browser, site)
          row.status = "arena-surface-review-finished-read-only"
          row.surfaceCount = row.arenaSurfaces.length
          row.surfaceControlCount = row.arenaSurfaces.reduce((total, surface) => total + (surface.controls?.length || 0), 0)
        } catch (error) {
          row.status = "arena-surface-review-failed"
          row.error = String(error.message).match(/net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "TIMEOUT" : "BROWSER_REVIEW_FAILED")
        }
        report.sites.push(row)
        console.log(`arena: ${row.status}; surfaces=${row.surfaceCount || 0}; liveChatVerified=false`)
        const notice = {
          ...row,
          arenaSurfaces: row.arenaSurfaces?.map((surface) => ({
            id: surface.id, path: surface.path, status: surface.status,
            httpStatus: surface.httpStatus, error: surface.error,
            promptEntered: surface.promptEntered, modelSelected: surface.modelSelected, sendAttempted: surface.sendAttempted,
            surfacePickers: surface.surfacePickers
              ? Object.fromEntries(Object.entries(surface.surfacePickers).map(([kind, result]) => [kind, {
                  status: result.status, triggerCount: result.triggerCount,
                  controls: result.controls?.slice(0, 8),
                  pickers: result.pickers?.map((picker) => ({ index: picker.index, status: picker.status, controls: picker.controls?.slice(0, 6) }))
                }]))
              : undefined
          }))
        }
        const message = JSON.stringify(notice).replace(/%/g, "%25").replace(/\\r/g, "%0D").replace(/\\n/g, "%0A")
        console.log(`::notice title=Arena surfaces (read-only, not acceptance)::${message}`)
        continue
      }
      if (site.id === "t3-chat") {
        row.status = "skipped-prior-429-no-retry"
        report.sites.push(row)
        console.log(`::notice title=Public UI ${site.id} (not acceptance)::${JSON.stringify(row)}`)
        continue
      }
      const context = await browser.newContext({ acceptDownloads: false })
      try {
        const page = await context.newPage()
        const response = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 35_000 })
        row.httpStatus = response?.status() ?? null
        await delay(2500)
        row.sameOrigin = isSitePage(site, page.url())
        if (!row.sameOrigin) row.status = "redirected-origin-requires-review"
        else if (row.httpStatus >= 400) row.status = "http-access-denied-or-error"
        else {
          const challenge = await page.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))
          if (challenge) row.status = "possible-challenge-stop"
          else {
            row.status = "public-dom-collected-not-chat-verified"
            row.controls = await page.locator('button, a, textarea, input, select, label, option, [contenteditable="true"], [role="menuitemradio"], [role="option"]').evaluateAll(publicControlMetadata)
            if (site.id === "arena") {
              row.surfacePickers = await reviewArenaSurfaceMenus(page, site.id)
              row.modelPicker = row.surfacePickers?.model
            } else {
              row.modelPicker = await reviewModelPicker(page, site.id)
            }
            if (["askai", "arena", "infinall"].includes(site.id)) row.publicNavigation = await reviewPublicNavigation(page)
            // Follow ONLY this observed public chat link, never a form/auth/trial.
            if (site.id === "askai" && row.publicNavigation.links.some((link) => link.path === "/ai-chat")) {
              const chatPage = await context.newPage()
              try {
                const chatResponse = await chatPage.goto(new URL("/ai-chat", site.url).href, { waitUntil: "domcontentloaded", timeout: 35000 })
                row.publicChatPage = { httpStatus: chatResponse?.status(), sameOrigin: isSitePage(site, chatPage.url()), liveChatVerified: false }
                await delay(2500)
                if (!row.publicChatPage.sameOrigin || row.publicChatPage.httpStatus >= 400) row.publicChatPage.status = "access-stop"
                else if (await chatPage.locator("body").evaluate((body) => /verify you are human|just a moment|checking your browser|security verification|captcha/i.test((body.innerText || "").slice(0, 8000)))) row.publicChatPage.status = "challenge-stop"
                else {
                  row.publicChatPage.status = "observed-public-link-no-message"
                  row.publicChatPage.navigation = await reviewPublicNavigation(chatPage)
                }
              } finally { await chatPage.close() }
            }
            // Read the existing mapped native select without changing selection.
            if (site.id === "g4f" && site.selectors.modelSelect) {
              try {
                await assertReady(page, site, site.selectors)
                const models = await discoverModels(page, site, site.selectors)
                row.currentMappedCatalogue = [...models.values()].map(({ id, name }) => ({ id, name }))
                if (process.env.MAXROUTER_GUEST_CHAT_REVIEW === "yes") {
                  row.guestChat = { submitted: false, completed: false }
                  try {
                    await freshChat(page, site, site.selectors)
                    const text = await sendChat(page, site, site.selectors, {
                      prompt: "Reply with the single word OK.", timeoutMs: 60000,
                      onSubmit: () => { row.guestChat.submitted = true }
                    })
                    row.guestChat.completed = true
                    row.guestChat.responseCharacters = text.length
                    row.guestChat.exactExpectedReply = text.trim().replace(/[.!]/g, "") === "OK"
                  } catch (error) {
                    row.guestChat.error = String(error.message).match(/^BROWSER_[A-Z_]+/)?.[0] || "GUEST_CHAT_NOT_VERIFIED"
                  }
                }
              } catch (error) {
                row.mappedReadiness = String(error.message).match(/^BROWSER_[A-Z_]+/)?.[0] || "MAPPED_UI_NOT_READY"
                if (process.env.MAXROUTER_GUEST_CHAT_REVIEW === "yes") row.guestChat = { submitted: false, completed: false, error: row.mappedReadiness }
              }
              row.nativePickerState = await page.locator("#model, #provider").evaluateAll((selects) => selects.map((select) => ({
                id: select.id, disabled: select.disabled, busy: select.getAttribute("aria-busy") === "true",
                optionCount: select.options.length,
                enabledValueCount: [...select.options].filter((option) => !option.disabled && !option.hidden && !option.closest("optgroup[disabled]") && option.value).length,
                selectedHasValue: !!select.value,
                duplicateValueCount: select.options.length - new Set([...select.options].map((option) => option.value)).size
              })))
            }
          }
        }
        if (site.id === "arena") row.arenaSurfaces = await reviewArenaSurfaces(browser, site)
      } catch (error) {
        row.status = "navigation-or-inspection-failed"
        row.error = String(error.message).match(/net::[A-Z_]+/)?.[0] || (error.name === "TimeoutError" ? "TIMEOUT" : "BROWSER_REVIEW_FAILED")
      } finally { await context.close() }
      report.sites.push(row)
      console.log(`${site.id}: ${row.status}${row.error ? ` (${row.error})` : ""}; liveChatVerified=false`)
      // Duplicate a bounded clean-public-page summary in check annotations so
      // evidence remains accessible when artifact-storage hosts are unavailable.
      const notice = { ...row, controls: row.controls?.slice(0, 90), currentMappedCatalogue: row.currentMappedCatalogue?.slice(0, 8), surfacePickers: row.surfacePickers ? Object.fromEntries(Object.entries(row.surfacePickers).map(([kind, result]) => [kind, { status: result.status, triggerCount: result.triggerCount, controls: result.controls?.slice(0, 5) }])) : undefined, modelPicker: row.modelPicker ? { ...row.modelPicker, controls: row.modelPicker.controls?.slice(0, 8) } : undefined, arenaSurfaces: row.arenaSurfaces?.map((surface) => ({ ...surface, controls: surface.controls?.slice(0, 6), surfacePickers: surface.surfacePickers ? Object.fromEntries(Object.entries(surface.surfacePickers).map(([kind, result]) => [kind, { status: result.status, triggerCount: result.triggerCount, controls: result.controls?.slice(0, 6), pickers: result.pickers?.map((picker) => ({ index: picker.index, status: picker.status, controls: picker.controls?.slice(0, 4) })) }])) : undefined, modelPicker: surface.modelPicker ? { ...surface.modelPicker, triggerCount: surface.modelPicker.triggerCount, controls: surface.modelPicker.controls?.slice(0, 6), pickers: surface.modelPicker.pickers?.map((picker) => ({ index: picker.index, status: picker.status, controls: picker.controls?.slice(0, 4) })) } : undefined })) }
      while (Buffer.byteLength(JSON.stringify(notice)) > 3300 && notice.controls?.length) notice.controls.pop()
      while (Buffer.byteLength(JSON.stringify(notice)) > 3300 && notice.publicChatPage?.navigation?.actions?.length) notice.publicChatPage.navigation.actions.pop()
      while (Buffer.byteLength(JSON.stringify(notice)) > 3300 && notice.arenaSurfaces?.length) {
        const last = notice.arenaSurfaces[notice.arenaSurfaces.length - 1]
        if (last.controls?.length) last.controls.pop()
        else if (last.modelPicker?.controls?.length) last.modelPicker.controls.pop()
        else if (last.modelPicker?.pickers?.some((picker) => picker.controls?.length)) last.modelPicker.pickers.find((picker) => picker.controls?.length).controls.pop()
        else notice.arenaSurfaces.pop()
      }
      notice.noticeTruncated = (notice.controls?.length ?? 0) < (row.controls?.length ?? 0)
      const message = JSON.stringify(notice).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")
      console.log(`::notice title=Public UI ${site.id} (not acceptance)::${message}`)
    }
  } catch (error) {
    const message = String(error.message)
    report.startupStatus = /No usable sandbox|Failed to move to new namespace|sandbox_host/i.test(message) ? "BROWSER_SANDBOX_UNAVAILABLE" : /XServer|DISPLAY|X server/i.test(message) ? "BROWSER_DISPLAY_UNAVAILABLE" : /Executable doesn't exist/i.test(message) ? "BROWSER_EXECUTABLE_MISSING" : "BROWSER_REVIEW_STARTUP_FAILED"
    console.log(`::notice title=Public UI startup::${report.startupStatus}`)
    process.exitCode = 1
  } finally { await browser?.close() }
  const directory = resolve("test-results/public-ui")
  await mkdir(directory, { recursive: true })
  await writeFile(resolve(directory, "report.json"), JSON.stringify(report, null, 2) + "\n")
  console.log("Review artifact only. A successful job does NOT mean any integration works.")
  markReviewFailure(report)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reviewPublicUI()
