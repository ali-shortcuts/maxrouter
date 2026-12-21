import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { MAX_COOKIE_BYTES } from "./cookies.mjs"
import { describeSessionObservation } from "./ui.mjs"
import { navigationFailureMessage } from "./navigation.mjs"

// Browser sign-in receives an empty confirmation only. The explicitly chosen
// cookie-import flows accept bounded own-site text or a legacy file on loopback.
export async function confirmationPage({ label, timeoutMs = 1_800_000, validate, importCookies, mappingRequired = false, guestOnly = false, manualGoogle = false, pasteCookies = false, cookieFirst = false, mappingObservation = null, accessNotice = null, candidateNotice = false }) {
  if (manualGoogle && importCookies || pasteCookies && typeof importCookies !== "function") throw new Error("INVALID_BROWSER_AUTH_MODE")
  const nonce = randomBytes(32).toString("hex")
  const route = `/${nonce}`
  // Escape every interpolated value, including the site label: it is an
  // internal label today, but the helper page must stay safe if a future
  // caller supplies a label derived from site/host data.
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char])
  const safeLabel = escapeHtml(label)
  const recovery = (res, status, message, settleError = null) => {
    // Only fixed application messages are supplied; never reflect raw errors.
    const text = escapeHtml(message)
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
    // A terminal Observe/mapping report settles the host flow as
    // soon as the page flushes: the host must not sit in
    // "connecting" for the helper's 30-minute expiry when the
    // outcome (missing map / access stop / challenge) is already
    // known. The isolated profile is preserved by the caller and
    // reused by the next Connect; nothing is connected or sent.
    const body = `<!doctype html><meta charset="utf-8"><title>Connection not ready</title><h1>Connection not ready</h1><p role="status">${text}</p><p>No chat message was sent by this confirmation check.${settleError ? " This attempt has finished; return to your host. The isolated profile is preserved and reused by the next Connect for this site." : " Returning to the connection page does not retry validation or start a new browser."}</p><a href="${route}">Back to connection</a>${settleError ? "" : `<form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form>`}`
    if (settleError) res.end(body, () => finish(settleError))
    else res.end(body)
  }
  let settle, fail, settled = false, checking = false, imported = false, timer, origin
  const completion = new Promise((resolve, reject) => { settle = resolve; fail = reject })
  completion.catch(() => {})
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections() }
  const finish = (error) => {
    if (settled) return
    settled = true
    close()
    if (error) fail(error)
    else settle()
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader("X-Content-Type-Options", "nosniff")
    const isImport = req.url === `${route}/cookies` && typeof importCookies === "function"
    const isCancel = req.url === `${route}/cancel`
    if (req.headers.host !== new URL(origin).host || req.url !== route && !isImport && !isCancel || req.headers.origin && req.headers.origin !== origin) {
      res.writeHead(403).end("Forbidden"); return
    }
    if (req.method === "GET" && !isImport && !isCancel) {
      res.setHeader("Content-Type", "text/html; charset=utf-8")
      const mappingNotice = mappingRequired ? `<h2>Chat integration not configured</h2><p>BROWSER_MAPPING_REQUIRED: This is not a Google sign-in error. ${pasteCookies && cookieFirst ? "Cookie entry is step 1: a valid own-site paste starts the isolated browser so the page can be observed for mapping (sign-in state is not proven by observation)." : pasteCookies ? "No website browser has been started by this cookie-entry method." : mappingObservation === "browser" ? "The website browser is open for manual sign-in and inspection only: sign in yourself there, including Continue with Google only if the website offers it. The Observe button below only reports which generic controls are visible; it does not connect chat and sends nothing." : "The website browser is open for sign-in and inspection only."} This is not a successful plugin connection. A reviewed selector map is still required (docs/BROWSER-MAPPING.md). Repeated sign-in or cookie import will not fix the missing map.</p>` : ""
      const candidateNoticeHtml = candidateNotice ? `<h2>Candidate driver — live proof pending</h2><p>This site uses a candidate structural driver: connection confirms only when every locator validates uniquely on the current signed-in page, and chat stays fail-closed with zero dispatch on any ambiguity, drift, Terms or challenge. liveChatVerified is false; live plugin proof is pending owner sign-in. No model is claimed before that validation.</p>` : ""
      const accessNoticeHtml = accessNotice ? `<h2>Website access stop</h2><p role="alert">${escapeHtml(accessNotice)}</p>` : ""
      const cookieForm = pasteCookies
        ? `<h2>Paste own site cookies</h2><p>Only your own selected-site cookie, up to 64 KiB — paste it as name=value, or as a JSON cookie export. Never paste Google cookies or another person's session. No website browser is started until a valid paste is accepted. Cookies stay in the isolated local browser, not host credentials or an HTTP client.${mappingRequired ? cookieFirst ? " Cookie entry is step 1 for this site: the paste is applied in an isolated profile so the page can be observed (sign-in not proven); it does not enable chat." : " Import is disabled because the chat map is missing; cookies cannot repair it." : ""}</p><form method="post" action="${route}/cookies" autocomplete="off"><label for="site-cookies">Site cookies</label><textarea id="site-cookies" name="cookies" rows="8" cols="60" autocomplete="off" spellcheck="false" required${mappingRequired && !cookieFirst ? " disabled" : ""}></textarea><button type="submit"${mappingRequired && !cookieFirst ? " disabled" : ""}>Apply cookies and open website</button></form>`
        : importCookies ? mappingRequired
        ? `<h2>Cookie import unavailable</h2><p>Cookie import is unavailable until the chat map is configured. No cookie file is needed or accepted in this setup-only state. Do not extract cookies or repeat Google sign-in to fix BROWSER_MAPPING_REQUIRED. Cancel this setup; a reviewed chat map must be implemented before either connection method can succeed.</p>`
        : `<h2>Import your own site-session cookies</h2><p>Choose a JSON cookie export for this site only. Never upload Google cookies or another person's session. The file is imported only into the local isolated browser, not saved in host credentials or sent to a remote API. Prefer browser sign-in if unsure.</p><form method="post" action="${route}/cookies" enctype="multipart/form-data"><input type="file" name="cookies" accept=".json,application/json" required><button>Import into local browser</button></form>` : ""
      if (pasteCookies) {
        res.end(`<!doctype html><meta charset="utf-8"><title>Site cookie entry</title><h1>${safeLabel}: site cookie entry</h1>${candidateNoticeHtml}${mappingRequired ? cookieFirst ? '<p role="status">BROWSER_MAPPING_REQUIRED: Chat integration is incomplete. Cookie entry is accepted as step 1: it applies the paste in an isolated profile so the page can be observed (sign-in state is not proven by observation). Confirming reports what the live page shows; it does not connect chat.</p>' : '<p role="status">BROWSER_MAPPING_REQUIRED: Chat integration is incomplete. Cookie entry and confirmation are disabled; cookies cannot repair a missing map. No website browser was opened.</p>' : ""}${cookieForm}<form method="post" action="${route}"><button type="submit"${mappingRequired && !cookieFirst ? " disabled" : ""}>Confirm session and discover models</button></form><form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form><p>${mappingRequired && cookieFirst ? "Confirmation observes the page (sign-in state not proven) without sending a chat and reports what is visible. Import alone does not prove a valid session." : "Confirmation reads usable chat/models without sending a chat. Import alone does not prove a valid session."} This local page expires after ${Math.max(1, Math.round(timeoutMs / 60000))} minutes; no cookie value is echoed or saved in host credentials.</p>`)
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
      res.end(`<!doctype html><meta charset="utf-8"><title>Browser connection</title><h1>${safeLabel}: ${mappingRequired ? "browser setup only" : candidateNotice ? "connect browser (candidate, live proof pending)" : "connect browser"}</h1>${mappingNotice}${candidateNoticeHtml}${accessNoticeHtml}${googleNotice}${pasteCookies ? "" : sessionNotice}<h2>${pasteCookies ? "Local cookie entry" : "Two windows, one connection"}</h2><ol><li>Keep this local helper page open. It is not Google sign-in and does not accept passwords.</li><li>${pasteCookies ? "After a valid cookie import, switch to the website browser." : "Switch to the separate website browser window opened by the plugin."} It uses an isolated profile, not your personal Chrome profile; an empty browser profile is expected.</li><li>Do not sign in to Chrome or enable Chrome sync. ${access}</li><li>${mappingRequired && mappingObservation === "browser" ? "Return here and choose Observe page: it reports generic visible controls only and returns BROWSER_MAPPING_REQUIRED; it does not connect chat." : `Return here to confirm the session and discover models${mappingRequired ? " after a verified chat map is available; confirmation is currently disabled" : ""}.`}</li></ol>${cookieForm}<form method="post" action="${route}"><button type="submit"${mappingRequired && mappingObservation !== "browser" ? ' disabled aria-disabled="true"' : ""}>${mappingRequired && mappingObservation === "browser" ? "Observe page and report (chat map missing)" : "Confirm session and discover models"}</button></form><form method="post" action="${route}/cancel"><button type="submit">Cancel connection</button></form><p>Repeated Connect clicks reuse the same pending setup in this plugin instance. Cancel closes only its temporary browser profile; it does not touch your personal Chrome profile. Confirmation reads the model picker but sends no chat message. A verified selector map is required. This page expires after ${Math.max(1, Math.round(timeoutMs / 60000))} minutes.</p>`)
      return
    }
    if (req.method !== "POST" || req.headers.origin !== origin || !isImport && (Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"])) {
      res.writeHead(403).end("Forbidden"); return
    }
    if (isCancel) {
      // Cancellation must settle even while a long validation/import is
      // running; the late result is ignored because finish() is idempotent
      // and the settled flag blocks any second settlement.
      if (settled) { recovery(res, 409, "This connection setup has already finished."); return }
      res.setHeader("Content-Type", "text/plain; charset=utf-8")
      res.end("Connection cancelled. Return to your host. Only this pending setup is being closed; your personal Chrome profile is unchanged.",
        () => finish(new Error("BROWSER_SIGN_IN_CANCELLED")))
      return
    }
    if (checking || settled) { recovery(res, 409, "Operation already in progress. Wait for it to finish before confirming again."); return }
    checking = true
    try {
      // A missing map is already known before looking at any uploaded file.
      // Reject both methods before parsing or mutating a browser session —
      // except the cookie-first paste flow, where a validated paste is
      // step 1 toward observing the map from the authenticated page.
      if (mappingRequired && !(pasteCookies && cookieFirst) && mappingObservation !== "browser") {
        recovery(res, 409, "BROWSER_MAPPING_REQUIRED: No cookie input can repair a missing chat map. Cookie import and confirmation are unavailable until the site's reviewed chat map is configured. No cookie import or session validation was performed. Restart only after the map is implemented.", isImport ? null : new Error("BROWSER_MAPPING_REQUIRED"))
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
        for await (const chunk of req) {
          bytes += chunk.length
          if (bytes > limit) { recovery(res, 413, "Cookie import too large"); return }
          chunks.push(chunk)
        }
        const buffer = Buffer.concat(chunks)
        try {
          if (pasteCookies) {
            const form = new URLSearchParams(buffer.toString("utf8"))
            const values = form.getAll("cookies")
            if ([...form.keys()].length !== 1 || values.length !== 1 || Buffer.byteLength(values[0]) > MAX_COOKIE_BYTES) throw new Error("COOKIE_IMPORT_INVALID")
            await importCookies(values[0])
          } else {
            const form = await new Request(`${origin}${route}`, { method: "POST", headers: { "content-type": req.headers["content-type"] }, body: buffer }).formData()
            const files = form.getAll("cookies")
            if ([...form.keys()].length !== 1 || files.length !== 1 || typeof files[0]?.text !== "function" || files[0].size > MAX_COOKIE_BYTES) throw new Error("COOKIE_IMPORT_INVALID")
            await importCookies(await files[0].text())
          }
          imported = true
        } finally { buffer.fill(0); for (const chunk of chunks) chunk.fill(0) }
        res.setHeader("Content-Type", "text/html; charset=utf-8")
        res.end(`<!doctype html><meta charset="utf-8"><p>Imported into the local browser. Check the website, finish any required consent, then confirm. Import alone does not verify login.</p><a href="${route}">Back to confirmation</a>`)
      } else {
        if (importCookies && !imported) { recovery(res, 409, "Import your site cookies first, or cancel this setup before choosing the browser/guest connection method."); return }
        const result = await validate()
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
              ? `${accessCode}: ${label} returned ${status} before sign-in, so Continue with Google was not reached. Wait until normal access is restored, then explicitly reconnect; do not rotate session, profile or account, do not re-paste cookies, and do not resend. The isolated profile is preserved and reused by the next Connect. MaxRouter will not bypass, solve, reload or retry the access stop, and no cookie or guest fallback was started. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent. This stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}) with no credentials, cookies or page content.`
              : `${accessCode}: ${label} returned ${status} before sign-in, so Continue with Google was not reached. The isolated profile is preserved and reused by the next Connect; complete any ordinary website check yourself in the browser window before choosing Observe, or stop. MaxRouter will not bypass, solve, reload or retry the access stop, and no cookie or guest fallback was started. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent. This stage was recorded in the local bug monitor (maxrouter-bugs.jsonl for ${label}) with no credentials, cookies or page content.`, new Error(accessCode))
            return
          }
          if (accessCode === "BROWSER_CAPTCHA_REQUIRED" || (result?.challenge === true && !result?.observed)) {
            recovery(res, 409, "BROWSER_CAPTCHA_REQUIRED: A CAPTCHA/bot check is showing in the isolated browser window. Complete it yourself there if you choose, then reconnect (the preserved profile is reused) and Observe again; it is never solved or bypassed automatically, and nothing was dispatched. BROWSER_MAPPING_REQUIRED also applies: chat is unavailable until a reviewed chat map is configured. No chat was sent.", new Error("BROWSER_CAPTCHA_REQUIRED"))
            return
          }
          if (result && typeof result === "object" && result.observed) {
            recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. ${describeSessionObservation(result.observed)} No chat was sent. Restart only after the map is implemented.`, new Error("BROWSER_MAPPING_REQUIRED"))
            return
          }
          if (result && typeof result === "object") {
            // No on-site page could be observed (off-site redirect or
            // failed read): report that plainly instead of inventing
            // absent controls or a generic not-ready.
            recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. The page could not be observed on the site (it may have redirected to a login page), so no controls are reported. No chat was sent. Restart only after the map is implemented.`, new Error("BROWSER_MAPPING_REQUIRED"))
            return
          }
          recovery(res, 409, `BROWSER_MAPPING_REQUIRED: ${sessionKind}, but chat is unavailable until a reviewed chat map is configured. No chat was sent.`, new Error("BROWSER_MAPPING_REQUIRED"))
          return
        }
        // validate() now returns the discovered model count (Gap G8).
        // State the number so the user can check it against the menu
        // they saw. A count of 0 cannot occur here: discoverModels()
        // throws on an empty catalogue.
        const modelCount = result
        // Finish only after the response flushes: finish() destroys
        // connections, which must not reset this success page.
        res.end(`Browser connected. Discovered ${modelCount} enabled model${modelCount === 1 ? "" : "s"}. Return to Magpie / OpenCode.`, () => finish())
      }
    } catch (error) {
      // Never echo a parser, browser error, filename, cookie or imported value.
      const access = error?.message === "COOKIE_IMPORT_RESTART_REQUIRED" ? navigationFailureMessage(error.browserAccessCode) : null
      // Row-level cookie detail only: row index + rule name, never a
      // cookie name, domain value, or value (Gap G6). Set by
      // parseSiteCookies() in cookies.mjs; absent for other errors.
      const rowDetail = typeof error?.rowIndex === "number" && typeof error?.rule === "string"
        ? ` Cookie row ${error.rowIndex + 1}: ${error.rule}. No cookie name or value is shown.`
        : ""
      const message = error?.message === "COOKIE_IMPORT_RESTART_REQUIRED"
        ? error.browserAccessCode === "BROWSER_RATE_LIMITED"
          ? `${access ? access + " " : ""}Cookie import stopped at the rate limit for ${label}. Wait until normal access is restored, then explicitly reconnect; do not rotate session, profile or account, do not re-paste cookies, and do not resend to evade the limit. No second file can be applied to this setup. No raw error or credential is shown.`
          : `${access ? access + " " : ""}Cookie import could not finish safely. ${access ? "Cancel this setup. Only after normal website access is restored, explicitly start a new connection with a fresh profile" : "Cancel and start a new connection with a fresh profile"}; no second file can be applied to this profile. No raw error or credential is shown.`
        : `Not ready.${rowDetail} Check the selected site's cookie file, session, consent and selector mapping locally, then try confirmation again. No raw error or credential is shown.`
      recovery(res, 409, message)
    } finally { checking = false }
  })
  server.headersTimeout = 5_000
  // Validation/import handlers legitimately run longer than 10 s
  // (catalogue waits); the helper's own five-minute timer bounds setup.
  server.requestTimeout = 0
  server.maxHeadersCount = 32
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  origin = `http://127.0.0.1:${server.address().port}`
  timer = setTimeout(() => finish(new Error("BROWSER_SIGN_IN_TIMEOUT")), timeoutMs)
  timer.unref?.()
  return { url: `${origin}${route}`, completion, cancel: () => finish(new Error("BROWSER_SIGN_IN_CANCELLED")) }
}
