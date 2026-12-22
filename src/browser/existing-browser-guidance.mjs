// Plain Persian/English guidance for existing-browser mode (owner
// exception to the English-only rule, 2026-12-22: the owner reads
// Persian, and setup/doctor/ping are exactly where he got stuck).
// Everything else in the project stays English; see AGENTS.md.
//
// Pure text only: no I/O, no launching, no reading of cookies,
// tokens, passwords or page content. Every function names the ONE
// next step, keeps the one already-open browser (site as a tab,
// never a second browser), and never echoes an unvalidated value:
// site IDs are allowlisted by shape, paths/commands come from the
// setup code itself, and error codes are matched against a closed
// set. Human verification, sign-in and Terms stay manual in the tab.

const browserName = (browser) =>
  browser === "edge" ? "Microsoft Edge" : "Google Chrome"
const safeSiteId = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
    ? value : null
const safeText = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 600
    && !/[\u0000-\u001f\u007f]/.test(value) ? value : null

/**
 * After `existing-browser setup` succeeds. On Windows the registry
 * file and a FULL browser restart are the two steps owners miss:
 * closing one window while the browser keeps running in the
 * background does not register the native host. The ping command is
 * the full-path form because `maxrouter` need not be on PATH.
 */
export function existingBrowserSetupGuidance({
  browser = "chrome", platform = process.platform,
  registryFile = null, pingCommand = null
} = {}) {
  const name = browserName(browser)
  const reg = platform === "win32" ? safeText(registryFile) : null
  const ping = safeText(pingCommand)
    ?? "maxrouter existing-browser ping"
  const faSteps = [
    ...(reg ? [`روی این فایل دو بار کلیک کنید و Yes را بزنید: ${reg}`] : []),
    `${name} را کامل ببندید (همه پنجره‌ها) و دوباره باز کنید؛ بعد همان یک مرورگر را باز نگه دارید. مرورگر دوم باز نکنید.`,
    platform === "win32"
      ? `در PowerShell این دستور را اجرا کنید: ${ping}`
      : `در ترمینال این دستور را اجرا کنید: ${ping}`,
    "پوشه MaxRouter را جابه‌جا یا حذف نکنید؛ اگر جابه‌جا شد، setup را دوباره اجرا کنید."
  ]
  const enSteps = [
    ...(reg ? [`Double-click this file once and confirm Yes: ${reg}`] : []),
    `Fully close ${name} (all windows) and reopen it, then keep that one browser open. Do not open a second browser.`,
    platform === "win32"
      ? `In PowerShell, run: ${ping}`
      : `In a terminal, run: ${ping}`,
    "Do not move or delete the MaxRouter folder; if it moves, run setup again."
  ]
  const faDigits = ["۱", "۲", "۳", "۴"]
  const fa = ["راهنمای ساده (قدم بعدی):",
    ...faSteps.map((step, i) => `${faDigits[i]}. ${step}`),
    "ورود به سایت و «Verify you are human» همیشه با دست خودتان در همان تب است؛ هیچ کوکی یا رمزی خوانده نمی‌شود."]
  const en = ["Plain guide (next steps):",
    ...enSteps.map((step, i) => `${i + 1}. ${step}`),
    "Sign-in and \"Verify you are human\" are always yours to do in that tab; no cookie or password is read."]
  return [...fa, ...en].join("\n")
}

/**
 * One plain summary after the JSON of ping/open/state, so the owner
 * does not have to decode raw JSON to learn the next step. Handles
 * the version-skew field when a newer bridge reports it.
 */
export function existingBrowserResultGuidance(command, result) {
  const state = typeof result?.state === "string" ? result.state : "unknown"
  const siteId = safeSiteId(result?.siteId)
  const site = siteId ?? "the site"
  let fa, en
  if (result?.versionSkew === true) {
    fa = "افزونه و برنامه از دو نسخه متفاوت‌اند. هر دو باید از یک پوشه MaxRouter باشند: افزونه را از پوشه extension همان نسخه دوباره Load unpacked کنید، setup را دوباره اجرا کنید و مرورگر را یک بار کامل ببندید و باز کنید."
    en = "The extension and the program are different versions. Both must come from the same folder: Load unpacked the extension folder of this copy again, re-run setup, then fully close and reopen the browser once."
  } else if (command === "ping" && result?.ok === true) {
    fa = "وصل است. همان یک مرورگر را باز نگه دارید و در Magpie سایت را Connect کنید؛ سایت به صورت تب در همان مرورگر باز می‌شود."
    en = "Connected. Keep that one browser open and Connect the site in Magpie; the site opens as a tab in the same browser."
  } else if (state === "challenge" || result?.guidance === "manual-verification") {
    fa = `در تب ${site} بررسی «Verify you are human» را خودتان کامل کنید. MaxRouter هرگز روی آن کلیک نمی‌کند؛ بعد دوباره Connect کنید.`
    en = `Complete "Verify you are human" yourself in the ${site} tab. MaxRouter never clicks it; then Connect again.`
  } else if (state === "login-required" || result?.guidance === "manual-sign-in") {
    fa = `در تب ${site} خودتان وارد شوید (دکمه Google خود سایت هم با دست خودتان). هیچ کوکی لازم نیست و خوانده نمی‌شود؛ بعد دوباره Connect کنید.`
    en = `Sign in yourself in the ${site} tab (the site's own Google button too, by hand). No cookie is needed or read; then Connect again.`
  } else if (state === "not-open" || result?.guidance === "open-tab") {
    fa = siteId
      ? `تب ${site} هنوز باز نیست. اجرا کنید: maxrouter existing-browser open ${siteId}`
      : "تب سایت هنوز باز نیست؛ اول آن را با existing-browser open باز کنید."
    en = siteId
      ? `The ${site} tab is not open yet. Run: maxrouter existing-browser open ${siteId}`
      : "The site tab is not open yet; open it first with existing-browser open."
  } else if (state === "ready") {
    fa = `تب ${site} آماده است. همان یک مرورگر را باز نگه دارید و در Magpie ادامه دهید.`
    en = `The ${site} tab is ready. Keep that one browser open and continue in Magpie.`
  } else {
    fa = `حالت تب ${site} هنوز روشن نیست. چند ثانیه صبر کنید، تب را در همان مرورگر نگاه کنید و دوباره state بگیرید؛ چیزی دوباره فرستاده نشد.`
    en = `The ${site} tab state is not clear yet. Wait a few seconds, look at the tab in the same browser, and run state again; nothing was resent.`
  }
  return `راهنمای ساده: ${fa}\nPlain guide: ${en}`
}

/**
 * Doctor's first-step summary: the existing-browser next step must
 * not be buried under eight readiness blocks.
 */
export function existingBrowserDoctorGuidance(siteIds) {
  const sites = [...new Set((Array.isArray(siteIds) ? siteIds : [])
    .map(safeSiteId).filter(Boolean))]
  if (!sites.length) return ""
  return [
    `راهنمای ساده: سایت‌های ${sites.join(", ")} در همان یک مرورگر باز شما (تب، نه مرورگر دوم) کار می‌کنند. اگر وصل نشد: افزونه در همان مرورگر فعال باشد، setup یک بار اجرا شده باشد، در Windows فایل .reg با Yes تأیید شده باشد، مرورگر یک بار کامل بسته و باز شده باشد، بعد اجرا کنید: maxrouter existing-browser ping`,
    `Plain guide: site(s) ${sites.join(", ")} run as a tab in your one already-open browser (never a second browser). If Connect fails: extension enabled in that same browser, setup run once, on Windows the .reg file confirmed with Yes, browser fully closed and reopened once, then run: maxrouter existing-browser ping`
  ].join("\n")
}

const FAILURE_CODES = new Set([
  "EXISTING_BROWSER_NOT_SET_UP", "EXISTING_BROWSER_NOT_CONNECTED",
  "EXISTING_BROWSER_UNAUTHORIZED", "EXISTING_BROWSER_TIMEOUT"
])
/** Checklist appended to the exact bridge-failure errors. */
export function existingBrowserFailureGuidance(code) {
  if (!FAILURE_CODES.has(code)) return ""
  return [
    "راهنمای ساده: فقط یک مرورگر (همان Chrome یا Edge که افزونه MaxRouter در آن است) را باز نگه دارید و این‌ها را به ترتیب بررسی کنید: ۱) افزونه فعال است؛ ۲) setup برای همان مرورگر اجرا شده؛ ۳) در Windows فایل .reg با Yes تأیید شده؛ ۴) مرورگر بعد از setup یک بار کامل بسته و باز شده. مرورگر دوم باز نکنید و هیچ کوکی یا رمزی نفرستید.",
    "Plain guide: keep only one browser open (the Chrome or Edge that holds the MaxRouter extension) and check in order: 1) extension enabled; 2) setup run for that same browser; 3) on Windows the .reg file confirmed with Yes; 4) browser fully closed and reopened once after setup. Do not open a second browser, and never send a cookie or password."
  ].join("\n")
}
