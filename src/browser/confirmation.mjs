import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { MAX_COOKIE_BYTES } from "./cookies.mjs"
import { describeSessionObservation } from "./ui.mjs"
import { navigationFailureMessage } from "./navigation.mjs"
import { currentBugFlowKey, withBugFlow } from "./bug-monitor.mjs"

// Audit F3 bounds: the upload itself (<=192 KiB) must finish quickly
// even though validate/import handlers legitimately run long, and
// concurrent loopback sockets are capped (matching the native host)
// so a local process cannot exhaust the plugin's file descriptors.
export const CONFIRMATION_BODY_TIMEOUT_MS = 30_000
export const CONFIRMATION_MAX_CONNECTIONS = 16

// Browser sign-in receives an empty confirmation only. The explicitly chosen
// cookie-import flows accept bounded own-site text or a legacy file on loopback.
export async function confirmationPage({ label, timeoutMs = 1_800_000, bodyTimeoutMs = CONFIRMATION_BODY_TIMEOUT_MS, validate, importCookies, mappingRequired = false, guestOnly = false, manualGoogle = false, pasteCookies = false, cookieFirst = false, mappingObservation = null, accessNotice = null, candidateNotice = false, mappingDetail = null }) {
  const bodyDeadlineMs = Number.isFinite(bodyTimeoutMs) && bodyTimeoutMs > 0
    ? Math.min(bodyTimeoutMs, 2_147_483_647) : CONFIRMATION_BODY_TIMEOUT_MS
  // Same bound for the page expiry (beyond-cap H77 lower): an
  // invalid or overflowing timeoutMs (0, negative, NaN, Infinity,
  // >2^31-1) made setTimeout fire after ~1 ms, expiring the helper
  // before the user could sign in. Invalid values fall back to the
  // 30-minute default; huge finite values are capped, never wrapped.
  const expiryMs = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, 2_147_483_647) : 1_800_000
  if (manualGoogle && importCookies || pasteCookies && typeof importCookies !== "function") throw new Error("INVALID_BROWSER_AUTH_MODE")
  // Deferred helper callbacks fire from the HTTP handler, outside
  // the connect action's async context: re-enter its flowKey so
  // cookie-paste/connect-confirm particles link to that connect.
  const flowKey = currentBugFlowKey()
  if (flowKey) {
    const rawValidate = validate, rawImport = importCookies
    if (typeof rawValidate === "function")
      validate = (...args) => withBugFlow(flowKey, () => rawValidate(...args))
    if (typeof rawImport === "function")
      importCookies = (...args) => withBugFlow(flowKey, () => rawImport(...args))
  }
  const nonce = randomBytes(32).toString("hex")
  const route = `/${nonce}`
  // Escape every interpolated value, including the site label: it is an
  // internal label today, but the helper page must stay safe if a future
  // caller supplies a label derived from site/host data.
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char])
  const safeLabel = escapeHtml(label)
  // Fail-closed descriptor (G4F/AskAI/T3/Infinall): fixed local text
  // from sites.mjs naming site/why/next step/innerStage. When present
  // it is the terminal connect verdict; an access/challenge/login
  // observation rides as observedGateCode, never as the headline code.
  const detail = mappingDetail && typeof mappingDetail.message === "string"
    && typeof mappingDetail.innerStage === "string" ? mappingDetail : null
  const mappingError = (suffix = "", observedGateCode = null) => {
    if (!detail) return new Error("BROWSER_MAPPING_REQUIRED")
    return Object.assign(new Error(detail.message
      + (suffix ? ` ${suffix}` : "")), {
      code: "BROWSER_MAPPING_REQUIRED", innerStage: detail.innerStage,
      nextStep: detail.nextStep ?? null, unsupportedByDesign: true,
      dispatchAttempted: false, notDispatched: true,
      automaticRetry: false,
      ...(observedGateCode ? { observedGateCode } : {})
    })
  }
  const detailText = detail
    ? ` ${detail.message} Inner stage: ${detail.innerStage}.` : ""
  // H73-7: a success/cancel response whose client disconnected
  // (tab closed, socket reset) may never invoke the res.end
  // callback, which hung completion until the 30-minute helper
  // expiry even though validation had already succeeded. Settle
  // on whichever comes first: flush, socket close, or an
  // already-destroyed response. The page is best-effort; the
  // settlement is the outcome.
  const endThen = (res, body, done) => {
    let called = false
    const once = () => { if (!called) { called = true; done() } }
    if (res.destroyed || res.writableEnded) { once(); return }
    res.once?.("close", once)
    try { res.end(body, once) } catch { once() }
  }
  const recovery = (res, status, message, settleError = null, finished = false) => {
    // A late result after cancel/timeout settles nothing and writes
    // nothing: the setup is already finished and its connections
    // are closed.
    if (settled) return
    // Only fixed application messages are supplied; never reflect raw errors.
    const text = escapeHtml(message)
    // A disconnected client must not turn this write into a throw
    // escaping the request handler (an unhandled rejection): the
    // page is best-effort, settlement below is the real outcome.
    try {
      if (!res.headersSent && !res.writableEnded && !res.destroyed)
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
    } catch { /* client already gone; settlement still proceeds */ }
    // A terminal Observe/mapping report settles the host flow as
    // soon as the page flushes: the host must not sit in
    // "connecting" for the helper's 30-minute expiry when the
    // outcome (missing map / access stop / challenge) is already
    // known. The isolated profile is preserved by the caller and
    // reused by the next Connect; nothing is connected or sent.
    const body = `<!doctype html><meta charset="utf-8"><title>Connection not ready</title><h1>Connection not ready</h1><p role="status">${text}</p><p>No chat message was sent by this confirmation check.${settleError || finished ? " This attempt has finished; return to your host. The isolated profile is preserved and reused by the next Connect for this site." : " Returning to the connection page does not retry validation or start a new browser."}</p>${finished ? "" : `<a href="${route}">Back to connection</a>${settleError ? "" : `<form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form>`}`}`
    try {
      if (settleError) endThen(res, body, () => finish(settleError))
      else if (!res.writableEnded && !res.destroyed) res.end(body)
    } catch {
      // Write failed (client gone): a terminal report still settles
      // the host flow instead of hanging until helper expiry.
      if (settleError) finish(settleError)
    }
  }
  let settle, fail, settled = false, checking = null, imported = false, timer, origin
  // Cancel/timeout aborts in-flight import/validation handlers.
  // Handlers receive this signal and must check it before every
  // mutation; settled checks below also gate starting the import,
  // auto-validation, and any late settlement in this module.
  const aborter = new AbortController()
  const completion = new Promise((resolve, reject) => { settle = resolve; fail = reject })
  completion.catch(() => {})
  const close = () => {
    clearTimeout(timer)
    // finish() runs from timer/response callbacks: a close fault
    // there must never become an uncaught throw.
    try { server.close() } catch { /* already closed */ }
    try { server.closeAllConnections() } catch { /* already closed */ }
  }
  const finish = (error) => {
    if (settled) return
    settled = true
    if (error) aborter.abort(error)
    close()
    if (error) fail(error)
    else settle()
  }
  const handleRequest = async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader("X-Content-Type-Options", "nosniff")
    // The route itself is the nonce: it must never ride a Referer
    // header off this origin. "same-origin" (not "no-referrer",
    // which makes Chromium omit/null the Origin header on the
    // helper's own form POSTs and breaks cookie import/confirm).
    res.setHeader("Referrer-Policy", "same-origin")
    const isImport = req.url === `${route}/cookies` && typeof importCookies === "function"
    const isCancel = req.url === `${route}/cancel`
    if (req.headers.host !== new URL(origin).host || req.url !== route && !isImport && !isCancel || req.headers.origin && req.headers.origin !== origin) {
      res.writeHead(403).end("Forbidden"); return
    }
    if (req.method === "GET" && !isImport && !isCancel) {
      res.setHeader("Content-Type", "text/html; charset=utf-8")
      const mappingNotice = mappingRequired ? `<h2>Chat integration not configured</h2><p>BROWSER_MAPPING_REQUIRED: This is not a Google sign-in error. ${pasteCookies && cookieFirst ? "Cookie entry is step 1: a valid own-site paste starts the isolated browser so the page can be observed for mapping (sign-in state is not proven by observation)." : pasteCookies ? "No website browser has been started by this cookie-entry method." : mappingObservation === "browser" ? "The website browser is open for manual sign-in and inspection only: sign in yourself there, including Continue with Google only if the website offers it. The Observe button below only reports which generic controls are visible; it does not connect chat and sends nothing." : "The website browser is open for sign-in and inspection only."} This is not a successful plugin connection. A reviewed selector map is still required (docs/BROWSER-MAPPING.md). Repeated sign-in or cookie import will not fix the missing map.${escapeHtml(detailText)}</p>` : ""
      const candidateNoticeHtml = candidateNotice ? `<h2>Candidate driver — live proof pending</h2><p>This site uses a candidate structural driver: connection confirms only when every locator validates uniquely on the current signed-in page, and chat stays fail-closed with zero dispatch on any ambiguity, drift, Terms or challenge. liveChatVerified is false; live plugin proof is pending owner sign-in. No model is claimed before that validation.</p>` : ""
      const accessNoticeHtml = accessNotice ? `<h2>Website access stop</h2><p role="alert">${escapeHtml(accessNotice)}</p>` : ""
      const cookieForm = pasteCookies
        ? `<h2>Paste own site cookies</h2><p>Only your own selected-site cookie, up to 64 KiB — paste it as name=value, or as a JSON cookie export. Never paste Google cookies or another person's session. No website browser is started until a valid paste is accepted. Cookies stay in the isolated local browser, not host credentials or an HTTP client.${mappingRequired ? cookieFirst ? " Cookie entry is step 1 for this site: the paste is applied in an isolated profile so the page can be observed (sign-in not proven); it does not enable chat." : " Import is disabled because the chat map is missing; cookies cannot repair it." : ""}</p><form method="post" action="${route}/cookies" autocomplete="off"><label for="site-cookies">Site cookies</label><textarea id="site-cookies" name="cookies" rows="8" cols="60" autocomplete="off" spellcheck="false" required${mappingRequired && !cookieFirst ? " disabled" : ""}></textarea><button type="submit"${mappingRequired && !cookieFirst ? " disabled" : ""}>Apply cookies and open website</button></form>`
        : importCookies ? mappingRequired
        ? `<h2>Cookie import unavailable</h2><p>Cookie import is unavailable until the chat map is configured. No cookie file is needed or accepted in this setup-only state. Do not extract cookies or repeat Google sign-in to fix BROWSER_MAPPING_REQUIRED. Cancel this setup; a reviewed chat map must be implemented before either connection method can succeed.</p>`
        : `<h2>Import your own site-session cookies</h2><p>Choose a JSON cookie export for this site only. Never upload Google cookies or another person's session. The file is imported only into the local isolated browser, not saved in host credentials or sent to a remote API. Prefer browser sign-in if unsure.</p><form method="post" action="${route}/cookies" enctype="multipart/form-data"><input type="file" name="cookies" accept=".json,application/json" required><button>Import into local browser</button></form>` : ""
      if (pasteCookies) {
        res.end(`<!doctype html><meta charset="utf-8"><title>Site cookie entry</title><h1>${safeLabel}: site cookie entry</h1>${candidateNoticeHtml}${mappingRequired ? cookieFirst ? '<p role="status">BROWSER_MAPPING_REQUIRED: Chat integration is incomplete. Cookie entry is accepted as step 1: it applies the paste in an isolated profile so the page can be observed (sign-in state is not proven by observation). Confirming reports what the live page shows; it does not connect chat.</p>' : '<p role="status">BROWSER_MAPPING_REQUIRED: Chat integration is incomplete. Cookie entry and confirmation are disabled; cookies cannot repair a missing map. No website browser was opened.</p>' : ""}${cookieForm}<form method="post" action="${route}"><button type="submit"${mappingRequired && !cookieFirst ? " disabled" : ""}>Confirm session and discover models</button></form><form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form><p>${mappingRequired && cookieFirst ? "Confirmation observes the page (sign-in state not proven) without sending a chat and reports what is visible. Import alone does not prove a valid session.${escapeHtml(detailText)}" : "Confirmation reads usable chat/models without sending a chat. Import alone does not prove a valid session."} This local page expires after ${Math.max(1, Math.round(expiryMs / 60000))} minutes; no cookie value is echoed or saved in host credentials.</p>`)
        return
      }
      const googleNotice = manualGoogle ? `<h2>Manual Google sign-in</h2><p>Click the website's Google option yourself, only if the website offers it. Complete sign-in manually in the isolated website browser, not on this helper page. The plugin does not click Google, collect Google passwords, intercept tokens or import cookies for this method. If Google is not offered, cancel; no guest or cookie fallback is started. Confirmation checks usable chat and models, not Google identity. ${mappingRequired ? "The chat map is still missing; Google sign-in cannot repair it or enable confirmation." : "After manual sign-in, open the site's text chat and return here to confirm."}</p>` : ""
      const sessionNotice = `<p>The isolated website browser manages its own session cookies. No cookie extraction or re-import is needed for browser sign-in. This does not import your personal Chrome session, bypass website login, or supply a missing chat map.</p>`
      const access = pasteCookies ? "Paste your selected-site cookie in the empty field, as name=value or as a JSON export. The isolated website browser starts only after a valid import; Google is not opened or clicked by this method." : mappingRequired
        ? mappingObservation === "browser"
          ? `Sign in manually in the website browser if you choose, including Continue with Google only if offered; signing in cannot repair the missing map, it only lets the page be observed for mapping. ${guestOnly ? "Guest access does not require Google." : ""} Do not import cookies to repair this missing map.`
          : `Do not sign in or import cookies to repair this missing map. ${guestOnly ? "Guest access does not require Google, but cannot supply the missing chat map." : "Website login is separate from plugin mapping."}`
        : importCookies
          ? "Import your own site file below first. The separate fresh browser can remain blank until import; then check the website and complete any required consent manually. Import may still reach a website login gate; it does not guarantee a valid session."
          : manualGoogle ? "Complete Google sign-in manually inside the website only if offered. If unavailable, cancel this setup. Do not enter a password or cookie into this helper."
          : guestOnly ? "Guest access: no Google sign-in is required for this connection. Complete the website's language, welcome and consent screens yourself, then open its text chat." : "Sign in on the website if required. Use its Google option only if offered, or guest access where allowed. Complete the website's language, welcome and consent screens yourself, then open its text chat."
      res.end(`<!doctype html><meta charset="utf-8"><title>MaxRouter Confirm — ${safeLabel}</title><h1>MaxRouter Confirm — ${safeLabel}: ${mappingRequired ? "browser setup only" : candidateNotice ? "connect browser (candidate, live proof pending)" : "connect browser"}</h1>${mappingNotice}${candidateNoticeHtml}${accessNoticeHtml}${googleNotice}${pasteCookies ? "" : sessionNotice}<h2>${pasteCookies ? "Local cookie entry" : "One window, two tabs"}</h2><ol><li>This is the MaxRouter Confirm tab. It is not Google sign-in, does not accept passwords, and is not where security verification happens.</li><li>${pasteCookies ? "After a valid cookie import, switch to the website tab in this same window." : "Switch to the website tab in this same MaxRouter window for any security verification and sign-in — only there."} It uses an isolated profile, not your personal Chrome profile; an empty browser profile is expected. Your personal Chrome is not used.</li><li>Do not sign in to Chrome or enable Chrome sync. ${access}</li><li>${mappingRequired && mappingObservation === "browser" ? "Return to this Confirm tab and choose Observe page: it reports generic visible controls only and returns BROWSER_MAPPING_REQUIRED; it does not connect chat." : `Return to this Confirm tab to confirm the session and discover models${mappingRequired ? " after a verified chat map is available; confirmation is currently disabled" : ""}.`}</li></ol>${cookieForm}<form method="post" action="${route}"><button type="submit"${mappingRequired && mappingObservation !== "browser" ? ' disabled aria-disabled="true"' : ""}>${mappingRequired && mappingObservation === "browser" ? "Observe page and report (chat map missing)" : "Confirm session and discover models"}</button></form><form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form><p>Repeated Connect clicks reuse the same pending setup for this site. Cancel closes this setup's browser window; a preserved signed-in profile is kept for the next Connect, and your personal Chrome profile is unchanged. Confirmation reads the model picker but sends no chat message. A verified selector map is required. This page expires after ${Math.max(1, Math.round(expiryMs / 60000))} minutes.</p>`)
      return
    }
    if (req.method !== "POST" || req.headers.origin !== origin || !isImport && (Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"])) {
      res.writeHead(403).end("Forbidden"); return
    }
    if (isCancel) {
      // Cancellation must settle even while a long validation/import is
      // running; the late result is ignored because finish() is idempotent
      // and the settled flag blocks any second settlement.
      if (settled) { recovery(res, 409, "This connection setup has already finished. Return to your host and start a new Connect if you still want to connect; cancelling, confirming or importing again cannot reopen this setup.", null, true); return }
      res.setHeader("Content-Type", "text/plain; charset=utf-8")
      endThen(res, "Connection cancelled. Return to your host. Only this pending setup is being closed; your personal Chrome profile is unchanged.",
        () => finish(new Error("BROWSER_SIGN_IN_CANCELLED")))
      return
    }
    if (settled) { recovery(res, 409, "This connection setup has already finished. Return to your host and start a new Connect if you still want to connect; confirming or importing again cannot reopen this setup.", null, true); return }
    if (checking) {
      const running = checking === "import" ? "A cookie import" : "A confirmation check"
      const attempted = isImport ? "importing cookies" : "confirming"
      recovery(res, 409, `${running} is already in progress. Wait for it to finish before ${attempted}; nothing was started twice and no chat was sent.`)
      return
    }
    // Post-import auto-discovery (owner rule 2026-12-22): a valid
    // cookie import immediately runs the same signed-in detection
    // + model discovery in the background; no Confirm-tab click is
    // needed. The manual Confirm button remains only as a retry
    // after finishing a consent/language screen the site shows.
    const runConfirm = async (res) => {
        if (settled) return
        if (importCookies && !imported) { recovery(res, 409, "Import your site cookies first, or cancel this setup before choosing the browser/guest connection method."); return }
        const result = await validate(aborter.signal)
        if (settled) return
        // Candidate-driver access stop (403/429 recorded at
        // navigation): settle promptly with the precise code even
        // though no chat map is missing; nothing was dispatched and
        // the isolated profile is preserved for the next Connect.
        if (!mappingRequired && result && typeof result === "object"
          && (result.accessCode === "BROWSER_ACCESS_DENIED"
            || result.accessCode === "BROWSER_RATE_LIMITED")) {
          const accessCode = result.accessCode
          const status = accessCode === "BROWSER_ACCESS_DENIED" ? "HTTP 403" : "HTTP 429"
          recovery(res, 409, `${accessCode}: ${label} returned ${status} before sign-in, so Continue with Google was not reached. The isolated profile is preserved and reused by the next Connect; complete any ordinary website check yourself in the browser window, or stop. MaxRouter will not bypass, solve, reload or retry the access stop, and no cookie or guest fallback was started. No chat was sent. This stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}) with no credentials, cookies or page content.`, new Error(accessCode))
          return
        }
        if (mappingRequired) {
          // Map discovery (cookie-first paste, or browser setup
          // observation): validate() returned the live-page observation
          // (or threw). Chat still requires a reviewed map, so this
          // never finishes as a connection. Report only generic
          // controls; no chat was sent and no model was claimed. A
          // numeric result here would be a defect, refused the same way.
          const sessionKind = pasteCookies && cookieFirst ? "Cookie paste applied (sign-in state not proven)" : "Website session page observed"
          const accessCode = result && typeof result === "object"
            && typeof result.accessCode === "string"
            && /^[A-Z][A-Z0-9_]{2,63}$/.test(result.accessCode) ? result.accessCode : null
          if (accessCode === "BROWSER_ACCESS_DENIED" || accessCode === "BROWSER_RATE_LIMITED") {
            const status = accessCode === "BROWSER_ACCESS_DENIED" ? "HTTP 403" : "HTTP 429"
            recovery(res, 409, accessCode === "BROWSER_RATE_LIMITED"
              ? `${accessCode}: ${label} returned ${status} before sign-in, so Continue with Google was not reached. Wait until normal access is restored, then explicitly reconnect; do not rotate session, profile or account, do not re-paste cookies, and do not resend. The isolated profile is preserved and reused by the next Connect. MaxRouter will not bypass, solve, reload or retry the access stop, and no cookie or guest fallback was started. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent. This stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}) with no credentials, cookies or page content.${detailText}`
              : `${accessCode}: ${label} returned ${status} before sign-in, so Continue with Google was not reached. The isolated profile is preserved and reused by the next Connect; complete any ordinary website check yourself in the browser window before choosing Observe, or stop. MaxRouter will not bypass, solve, reload or retry the access stop, and no cookie or guest fallback was started. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent. This stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}) with no credentials, cookies or page content.${detailText}`,
              detail ? mappingError(`Observed access stop: ${accessCode} (HTTP ${status}); clearing it would not enable discovery or chat.`, accessCode)
                : new Error(accessCode))
            return
          }
          if (accessCode === "BROWSER_CAPTCHA_REQUIRED" || (result?.challenge === true && !result?.observed)) {
            recovery(res, 409, `BROWSER_CAPTCHA_REQUIRED: A CAPTCHA/bot check is showing in the isolated browser window. Complete it yourself there if you choose, then reconnect (the preserved profile is reused) and Observe again; it is never solved or bypassed automatically, and nothing was dispatched. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent.${detailText}`,
              detail ? mappingError("Observed gate: BROWSER_CAPTCHA_REQUIRED; clearing it would not enable discovery or chat.", "BROWSER_CAPTCHA_REQUIRED")
                : new Error("BROWSER_CAPTCHA_REQUIRED"))
            return
          }
          if (result && typeof result === "object" && result.observed) {
            recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. ${describeSessionObservation(result.observed)} No chat was sent. Restart only after the map is implemented.${detailText}`,
              mappingError(`${sessionKind}. ${describeSessionObservation(result.observed)}`))
            return
          }
          if (result && typeof result === "object") {
            // No on-site page could be observed (off-site redirect or
            // failed read): report that plainly instead of inventing
            // absent controls or a generic not-ready.
            recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. The page could not be observed on the site (it may have redirected to a login page), so no controls are reported. No chat was sent. Restart only after the map is implemented.${detailText}`,
              mappingError(`${sessionKind}. The page could not be observed on the site (it may have redirected to a login page), so no controls are reported.`))
            return
          }
          recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. No chat was sent.${detailText}`,
            mappingError(`${sessionKind}.`))
          return
        }
        // validate() returns the discovered model count (Gap G8).
        // State the number so the user can check it against the menu
        // they saw. Confirm succeeds ONLY on a positive count: zero
        // models, or no count at all, means the site was not truly
        // ready (still hydrating, welcome/consent unfinished, or an
        // empty catalogue), however validation produced it. That is
        // a retryable not-ready on this same helper, never a
        // connection with "Discovered 0/undefined models".
        if (!Number.isInteger(result) || result < 1) {
          recovery(res, 409, "Not ready. No usable models were discovered yet. Finish any welcome, language or consent screens in the website tab, wait until its chat and model picker are visible, then try confirmation again.")
          return
        }
        const modelCount = result
        // Finish only after the response flushes: finish() destroys
        // connections, which must not reset this success page.
        endThen(res, `Browser connected. Discovered ${modelCount} enabled model${modelCount === 1 ? "" : "s"}. Return to Magpie / OpenCode.`, () => finish())
    }
    checking = isImport ? "import" : "confirm"
    try {
      // A missing map is already known before looking at any uploaded file.
      // Reject both methods before parsing or mutating a browser session —
      // except the cookie-first paste flow, where a validated paste is
      // step 1 toward observing the map from the authenticated page.
      if (mappingRequired && !(pasteCookies && cookieFirst) && mappingObservation !== "browser") {
        recovery(res, 409, `BROWSER_MAPPING_REQUIRED: No cookie input can repair a missing chat map. Cookie import and confirmation are unavailable until the site's reviewed chat map is configured. No cookie import or session validation was performed. Restart only after the map is implemented.${detailText}`, isImport ? null : mappingError("No cookie import or session validation was performed."))
        return
      }
      if (isImport) {
        if (imported) { recovery(res, 409, "Already imported. Return to the connection page to confirm the existing session, or explicitly cancel this setup."); return }
        const limit = pasteCookies ? MAX_COOKIE_BYTES * 3 + 1024 : MAX_COOKIE_BYTES + 4096
        if (!(pasteCookies ? /^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers["content-type"] || "") : /^multipart\/form-data;\s*boundary=/i.test(req.headers["content-type"] || "")) || Number(req.headers["content-length"] || 0) > limit) {
          recovery(res, 413, pasteCookies ? "Use one small own-site cookie paste" : "Use one small JSON cookie file"); return
        }
        const chunks = []
        let bytes = 0
        // Body deadline (audit F3): checking was set before this
        // read, so a drip-fed upload must not wedge the helper
        // until expiry. The deadline bounds only the upload; the
        // import/validate handlers below may still run long.
        const iterator = req[Symbol.asyncIterator]()
        let bodyTimer
        const deadline = new Promise((resolve) => {
          bodyTimer = setTimeout(() => resolve("timeout"), bodyDeadlineMs)
          // Awaited bound: keep the timer ref'd. An unref'd bound lets the
          // event loop drain while this promise is still unsettled.
        })
        try {
          while (true) {
            const next = await Promise.race([iterator.next(), deadline])
            if (next === "timeout") {
              for (const chunk of chunks) chunk.fill(0)
              res.setHeader("Connection", "close")
              recovery(res, 408, "The cookie upload did not finish in time, so nothing was imported. Return to the connection page and apply the paste or file again; confirming or cancelling also still work.")
              return
            }
            if (settled) {
              for (const chunk of chunks) chunk.fill(0)
              return
            }
            if (next.done) break
            bytes += next.value.length
            if (bytes > limit) {
              for (const chunk of chunks) chunk.fill(0)
              next.value.fill(0)
              res.setHeader("Connection", "close")
              recovery(res, 413, "Cookie import too large"); return
            }
            chunks.push(next.value)
          }
        } finally { clearTimeout(bodyTimer) }
        const buffer = Buffer.concat(chunks)
        try {
          // Cancel/timeout during the upload: the import handler is
          // never called, so no session mutation can start late.
          if (settled) return
          if (pasteCookies) {
            const form = new URLSearchParams(buffer.toString("utf8"))
            const values = form.getAll("cookies")
            if ([...form.keys()].length !== 1 || values.length !== 1 || Buffer.byteLength(values[0]) > MAX_COOKIE_BYTES) throw new Error("COOKIE_IMPORT_INVALID")
            await importCookies(values[0], aborter.signal)
          } else {
            const form = await new Request(`${origin}${route}`, { method: "POST", headers: { "content-type": req.headers["content-type"] }, body: buffer }).formData()
            const files = form.getAll("cookies")
            if ([...form.keys()].length !== 1 || files.length !== 1 || typeof files[0]?.text !== "function" || files[0].size > MAX_COOKIE_BYTES) throw new Error("COOKIE_IMPORT_INVALID")
            await importCookies(await files[0].text(), aborter.signal)
          }
          if (!settled) imported = true
        } finally { buffer.fill(0); for (const chunk of chunks) chunk.fill(0) }
        if (settled) return
        checking = "confirm"
        // Auto-validate now: detect the signed-in surface and
        // discover/list models without a Confirm click. A precise
        // failure (login-required, challenge, mapping) is reported
        // by runConfirm/recovery; nothing is dispatched.
        await runConfirm(res)
      } else {
        await runConfirm(res)
      }
    } catch (error) {
      // Late handler failure after cancel/timeout: already settled,
      // nothing to report and nothing further may start.
      if (settled) return
      // Never echo a parser, browser error, filename, cookie or imported value.
      const access = error?.message === "COOKIE_IMPORT_RESTART_REQUIRED" ? navigationFailureMessage(error.browserAccessCode) : null
      // Row-level cookie detail only: row index + rule name, never a
      // cookie name, domain value, or value (Gap G6). Set by
      // parseSiteCookies() in cookies.mjs; absent for other errors.
      // Only the parser's fixed rule vocabulary may be named; an
      // arbitrary rule string from a lower layer is never reflected.
      // Complete parser rule vocabulary (cookies.mjs): a rule
      // missing here silently omitted the row detail the owner
      // needs to fix the paste (ambiguous-path, bad-domain,
      // curl-*, missing-domain, unmatched-quote were absent).
      const COOKIE_RULES = new Set(["ambiguous-expiry", "ambiguous-path",
        "bad-domain", "bad-expires-date", "bad-expiry-type",
        "bad-flag-type", "bad-max-age", "bad-name", "bad-path",
        "bad-samesite", "bad-value", "cookie-too-large",
        "curl-cookie-file", "curl-no-cookie", "duplicate-attribute",
        "duplicate-cookie", "empty-paste", "empty-value", "expired",
        "expiry-too-far", "google-domain", "json-object-map-metadata",
        "malformed-json", "malformed-netscape", "malformed-paste",
        "malformed-row", "malformed-segment", "missing-domain",
        "missing-name", "not-text", "partitioned-cookie",
        "paste-too-large", "prefix-rule", "too-many-cookies",
        "unknown-attribute", "unmatched-quote", "wrong-site",
        // Bulk paste whose known session row dropped: the rule
        // names the stage plus the inner reason (cookies.mjs).
        "session-row-ambiguous-expiry", "session-row-ambiguous-path",
        "session-row-bad-domain", "session-row-bad-expiry-type",
        "session-row-bad-flag-type", "session-row-bad-name",
        "session-row-bad-path", "session-row-bad-samesite",
        "session-row-bad-value", "session-row-cookie-too-large",
        "session-row-expired", "session-row-expiry-too-far",
        "session-row-malformed-row", "session-row-missing-domain",
        "session-row-partitioned-cookie", "session-row-prefix-rule"])
      const rowDetail = Number.isInteger(error?.rowIndex)
        && error.rowIndex >= 0 && error.rowIndex < 100
        && COOKIE_RULES.has(error?.rule)
        ? ` Cookie row ${error.rowIndex + 1}: ${error.rule}. No cookie name or value is shown.`
        : ""
      const codeHead = typeof error?.code === "string" ? error.code
        : String(error?.message || "").split(":", 1)[0]
      const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(codeHead) ? codeHead : null
      const failureMessage = isImport && checking === "import"
        ? pasteCookies
          ? `Not ready.${rowDetail} The cookie paste was not accepted and no session was imported. Correct the paste (only your own ${label} cookie, as name=value or a JSON export; never Google cookies or another person's session), then apply the corrected paste again. A successful import is validated and models are discovered automatically; no Confirm click is needed. No raw error or credential is shown.`
          : `Not ready.${rowDetail} The cookie file was not accepted and no session was imported. Choose a correct own-site JSON cookie file for ${label} (never Google cookies or another person's session), then import it again. A successful import is validated and models are discovered automatically; no Confirm click is needed. No raw error or credential is shown.`
        : code === "BROWSER_LOGIN_REQUIRED" || code === "BROWSER_SESSION_EXPIRED"
          ? importCookies
            ? `${code}: Not ready — the imported session is not signed in on the website tab, or it has expired. Finish any sign-in or consent the website itself asks for there, open a usable text chat, then confirm again. A second import cannot be applied to this setup; if the website will not accept this session, cancel and start a new connection. No raw error or credential is shown.`
            : `${code}: Not ready — sign in manually in the website tab${manualGoogle ? " (Continue with Google only if the website offers it)" : guestOnly ? " or finish the guest welcome/consent screens" : ""}, finish any consent or language screens, open a usable text chat, then return here and confirm again. No cookie extraction or re-import is needed for this browser sign-in. No raw error or credential is shown.`
          : code === "BROWSER_CAPTCHA_REQUIRED"
            ? `${code}: Not ready — a CAPTCHA/bot check is showing in the website tab. Complete it yourself there if you choose, then confirm again; it is never solved or bypassed automatically. No raw error or credential is shown.`
            : code === "BROWSER_ACCESS_DENIED" || code === "BROWSER_RATE_LIMITED"
              ? `${code}: Not ready — ${label} refused access (${code === "BROWSER_ACCESS_DENIED" ? "HTTP 403" : "HTTP 429"}) before confirmation could finish. The isolated profile is preserved and reused by the next Connect; complete any ordinary website check yourself in the website tab, or stop and reconnect explicitly only after normal access returns. MaxRouter will not bypass, solve, reload or retry the access stop. No raw error or credential is shown.`
              : code && code.includes("TERMS")
                ? `${code}: Not ready — the website is asking for a Terms/consent choice in the website tab. Accept or decline it yourself there, then confirm again only if you accepted. No raw error or credential is shown.`
                : importCookies
                  ? `Not ready${code ? ` (${code})` : ""}. Check the website tab: finish any consent, language or sign-in screen there and open a usable text chat with models visible, then confirm again. A second import cannot be applied to this setup. No raw error or credential is shown.`
                  : `Not ready${code ? ` (${code})` : ""}. Finish sign-in, consent and language screens in the website tab, open a usable text chat with models visible, then confirm again. No cookie extraction or re-import is needed for this browser sign-in. No raw error or credential is shown.`
      // Same predetermined-verdict rule as the inline path: with a
      // missing chat map, an unobservable landing (off-site
      // redirect / no usable document) reports the missing map
      // with the navigation code named, never a generic navigation
      // failure inviting a fresh-profile re-paste that cannot
      // repair the map. Proven access stops keep their headline.
      if (mappingRequired
        && error?.message === "COOKIE_IMPORT_RESTART_REQUIRED"
        && error.browserAccessCode === "BROWSER_NAVIGATION_FAILED") {
        recovery(res, 409,
          `BROWSER_MAPPING_REQUIRED: Cookie entry cannot repair the missing chat map, and chat is unavailable until a reviewed chat map is configured. The page could not be observed on the site (it may have redirected to a login page; BROWSER_NAVIGATION_FAILED), so no controls are reported. No chat was sent.${detailText}`,
          mappingError("Cookie entry cannot repair the missing chat map. The page could not be observed on the site (it may have redirected to a login page; BROWSER_NAVIGATION_FAILED), so no controls are reported.",
            "BROWSER_NAVIGATION_FAILED"))
        return
      }
      const message = error?.message === "COOKIE_IMPORT_RESTART_REQUIRED"
        ? error.browserAccessCode === "BROWSER_RATE_LIMITED"
          ? `${access ? access + " " : ""}Cookie import stopped at the rate limit for ${label}. Wait until normal access is restored, then explicitly reconnect; do not rotate session, profile or account, do not re-paste cookies, and do not resend to evade the limit. No second file can be applied to this setup. No raw error or credential is shown.`
          : `${access ? access + " " : ""}Cookie import could not finish safely. ${access ? "Cancel this setup. Only after normal website access is restored, explicitly start a new connection with a fresh profile" : "Cancel and start a new connection with a fresh profile"}; no second file can be applied to this profile. No raw error or credential is shown.`
        : failureMessage
      recovery(res, 409, message)
    } finally { checking = null }
  }
  // Containment: the async handler's inner try covers import and
  // validation, but rendering, early rejections and socket faults
  // sit outside it. Any throw there must fail this one request
  // closed, never escape as an unhandled rejection that can take
  // down the host process; request/response socket errors are
  // likewise swallowed (the client is simply gone).
  const server = createServer((req, res) => {
    req.on("error", () => {})
    res.on("error", () => {})
    handleRequest(req, res).catch(() => {
      try { res.destroy() } catch { /* already gone */ }
    })
  })
  server.on("clientError", (error, socket) => {
    try { socket.destroy() } catch { /* already gone */ }
  })
  server.headersTimeout = 5_000
  // Validation/import handlers legitimately run longer than 10 s
  // (catalogue waits); the helper's own expiry timer bounds setup,
  // and the per-request body deadline above bounds the upload.
  server.requestTimeout = 0
  server.maxHeadersCount = 32
  server.maxConnections = CONFIRMATION_MAX_CONNECTIONS
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  // A late server error after listen must not throw uncaught or
  // leave the host waiting for helper expiry: settle precisely.
  server.on("error", () => finish(new Error("BROWSER_SIGN_IN_FAILED")))
  origin = `http://127.0.0.1:${server.address().port}`
  timer = setTimeout(() => finish(new Error("BROWSER_SIGN_IN_TIMEOUT")), expiryMs)
  // Awaited bound: keep the timer ref'd. An unref'd bound lets the
  // event loop drain while this promise is still unsettled.
  return { url: `${origin}${route}`, completion, cancel: () => finish(new Error("BROWSER_SIGN_IN_CANCELLED")) }
}
