import { isAbsolute } from "node:path"

// Shared shape validation before configuration merging and browser setup.
// Selector-map fields (including opt-in turnMode/turn/turnAnswer/
// turnExclude/doneScope) are validated in sites.mjs selectorMap /
// validateTurnMode after merging, where cross-field rules live.
import { normalizeToolOptIns } from "./model-tests.mjs"

const ALLOWED_OPTIONS = new Set(["selectors", "channel", "executablePath", "timeoutMs", "turnTimeoutMs", "maxConversations", "conversationIdleMs", "captchaWaitMs", "toolOptIns", "catalogueScope", "existingBrowser"])
// Effective browser class for doctor/bug-monitor/418 guidance.
// Facts only, closed enums: the executablePath itself is never
// returned or echoed (it carries the owner's home/username).
// Launch precedence (runtime): executablePath overrides channel;
// no choice defaults to Google Chrome with an Edge fallback only
// when Chrome is missing. A bundled Chromium (Playwright cache /
// headless shell / channel "chromium") is not Google Chrome: sites
// such as Duck.ai may refuse its chat POSTs (HTTP 418) even though
// pages and model discovery load, so the class must be visible.
export const BROWSER_CLASSES = Object.freeze(
  ["chrome", "msedge", "bundled-chromium", "custom-executable"])
export function effectiveBrowser(options = {}) {
  const source = options && typeof options === "object" ? options : {}
  const configuredChannel = ["chrome", "msedge", "chromium"]
    .includes(source.channel) ? source.channel : null
  const executablePath = typeof source.executablePath === "string"
    && source.executablePath ? source.executablePath : null
  if (executablePath) {
    const segments = executablePath.toLowerCase().split(/[\\/]+/)
    const base = segments.at(-1) || ""
    const bundledChromium = segments.some((segment) =>
      segment === "ms-playwright" || segment.startsWith("chromium-")
      || segment === "headless_shell" || segment === "chrome-headless-shell")
      || /^chromium(\.exe)?$/.test(base) || /^headless_shell(\.exe)?$/.test(base)
    // A wrapper executable for the configured channel (the standard
    // Edge/Chrome binary or its microsoft-edge/google-chrome wrapper
    // script) is that browser class, not an unknown custom binary:
    // channel "msedge" + an msedge/microsoft-edge executable reports
    // msedge in doctor/bug-monitor/418 guidance. The channel is
    // still overridden for launch (effectiveChannel stays null) and
    // a bundled-Chromium path always wins over the channel claim.
    const wrapperClass = bundledChromium ? null
      : configuredChannel === "msedge"
        && (/^(msedge|microsoft-edge|microsoft edge|edge)([._-].*)?$/.test(base)
          || segments.includes("microsoft edge")
          || (segments.includes("microsoft") && segments.includes("edge")))
        ? "msedge"
      : configuredChannel === "chrome"
        && /^(google-chrome|google chrome|chrome)([._-].*)?$/.test(base)
        ? "chrome" : null
    return Object.freeze({
      browserClass: bundledChromium ? "bundled-chromium"
        : wrapperClass ?? "custom-executable",
      effectiveChannel: null, configuredChannel,
      channelOverridden: configuredChannel !== null,
      bundledChromium, fallbackChannel: null })
  }
  if (configuredChannel === "chromium") return Object.freeze({
    browserClass: "bundled-chromium", effectiveChannel: "chromium",
    configuredChannel, channelOverridden: false,
    bundledChromium: true, fallbackChannel: null })
  if (configuredChannel) return Object.freeze({
    browserClass: configuredChannel, effectiveChannel: configuredChannel,
    configuredChannel, channelOverridden: false,
    bundledChromium: false, fallbackChannel: null })
  return Object.freeze({
    browserClass: "chrome", effectiveChannel: "chrome",
    configuredChannel: null, channelOverridden: false,
    bundledChromium: false, fallbackChannel: "msedge" })
}
// Owner rule (2026-12-22): a tab in the already-open Chrome/Edge is
// the NORMAL/default Connect path for every site. existingBrowser
// absent or true means existing-browser mode; only an explicit
// false opts into the isolated profile (which opens a second
// Chrome window/profile and a Confirm tab). Account-slot entries
// are the one structural exception: they are explicit isolated
// account profiles by construction, handled by their callers.
export function existingBrowserEnabled(options) {
  return !options || typeof options !== "object"
    || options.existingBrowser !== false
}
/**
 * True when JSON text repeats a key inside any one object
 * (H20-11). JSON.parse silently keeps the last value, so a
 * duplicated "sites"/"executablePath"/cookie "value" key would
 * smuggle the second value past a reader that inspected the
 * first. Callers refuse such text fail-closed instead of
 * honouring either value. String contents (including escaped
 * quotes and key-shaped text inside values) are never mistaken
 * for keys; malformed JSON returns false here and the caller's
 * JSON.parse reports it precisely.
 */
export function hasDuplicateJsonKeys(text) {
  if (typeof text !== "string") return false
  const stack = []
  let i = 0
  const skipWs = () => { while (i < text.length && /\s/.test(text[i])) i++ }
  const readString = () => {
    // text[i] is the opening quote; returns the decoded string.
    let out = ""
    i++
    while (i < text.length) {
      const ch = text[i++]
      if (ch === '"') return out
      if (ch === "\\") {
        const esc = text[i++]
        if (esc === "u") {
          out += String.fromCharCode(
            parseInt(text.slice(i, i + 4), 16) || 0)
          i += 4
        } else out += esc ?? ""
      } else out += ch
    }
    return out
  }
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      const value = readString()
      skipWs()
      const top = stack.at(-1)
      if (text[i] === ":" && top?.kind === "object") {
        if (top.keys.has(value)) return true
        top.keys.add(value)
      }
    } else if (ch === "{") { stack.push({ kind: "object", keys: new Set() }); i++ }
    else if (ch === "[") { stack.push({ kind: "array" }); i++ }
    else if (ch === "}" || ch === "]") { stack.pop(); i++ }
    else i++
  }
  return false
}
export function validateOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("INVALID_BROWSER_OPTIONS")
  if (options.selectors !== undefined && (!options.selectors || typeof options.selectors !== "object" || Array.isArray(options.selectors))) throw new Error("INVALID_SELECTORS")
  // Name the unsupported key only when it is a plain identifier: an
  // arbitrary config key is untrusted text and echoing it verbatim
  // would carry secrets or log-injection newlines into host logs.
  for (const key of Object.keys(options)) if (!ALLOWED_OPTIONS.has(key))
    throw new Error(/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)
      ? `BROWSER_ONLY_POLICY: unsupported option ${key}`
      : "BROWSER_ONLY_POLICY: unsupported option (name not shown)")
  // Guidance names the exact accepted spellings (Edge is "msedge",
  // never "edge") and the channel/executablePath precedence; the
  // configured value itself is never echoed.
  if (options.channel !== undefined && !["chrome", "msedge", "chromium"].includes(options.channel))
    throw new Error('INVALID_BROWSER_CHANNEL: channel must be exactly "chrome" (Google Chrome), "msedge" (Microsoft Edge, not "edge") or "chromium" (bundled Chromium); or remove channel and set an absolute executablePath instead (executablePath overrides channel). The configured value is not shown')
  // Existing-browser mode is the default per site (owner rule
  // 2026-12-22): absent/true routes connect/models/chat through
  // the extension tab in the already-open Chrome/Edge (no cookie
  // paste, no Confirm tab); only explicit false opts into the
  // isolated-profile mode (second Chrome window). A truthy string or
  // number from config never enables it silently. Site support
  // (Duck.ai/Gemma/Arena/DeepSeek initially) is enforced by the
  // existing-browser runtime/provider, which know the site. No
  // function-valued option is ever accepted here: a test sender
  // injected through plugin options is stripped by the provider
  // before this validation, and the same key in saved config is an
  // unsupported option.
  if (options.existingBrowser !== undefined && typeof options.existingBrowser !== "boolean")
    throw new Error('INVALID_BROWSER_OPTIONS: existingBrowser must be exactly true or false (absent or true uses a tab in your already-open Chrome/Edge with no cookie paste and no Confirm tab; false explicitly opts into the isolated browser profile, a second Chrome window). The configured value is not shown')
  // Absolute only, at every layer: config loading trust-checks the
  // merged value, but a direct runtime/host construction must not
  // run a cwd-relative binary either. Control characters can never
  // be a real path and would inject into logs/spawn errors.
  if (options.executablePath !== undefined && (typeof options.executablePath !== "string" || !options.executablePath
    || !isAbsolute(options.executablePath)
    || /[\u0000-\u001f\u007f]/.test(options.executablePath)))
    throw new Error('INVALID_BROWSER_EXECUTABLE: executablePath must be a non-empty absolute path to a trusted local browser binary (it overrides channel); for a standard Microsoft Edge install remove executablePath and set "channel": "msedge" instead ("chrome" for Google Chrome). The configured value is not shown')
  for (const [key, min, max] of [["timeoutMs", 1000, 600_000], ["turnTimeoutMs", 1000, 1_800_000], ["maxConversations", 1, 16], ["conversationIdleMs", 60_000, 86_400_000], ["captchaWaitMs", 1000, 900_000]]) {
    if (options[key] !== undefined && (!Number.isInteger(options[key]) || options[key] < min || options[key] > max)) throw new Error("INVALID_BROWSER_OPTIONS")
  }
  // Explicit Arena catalogue scope: model identity is scoped by mode
  // and modality, and that scope is reviewed caller context, never
  // guessed from page text. Only the exact Chat/Text and Chat/Code
  // shapes are accepted; anything else (extra/missing keys, another
  // mode or modality, a non-object) fails closed. Site applicability
  // (Arena only) is enforced by the runtime constructor, which knows
  // the site; this shared validator only fixes the shape.
  if (options.catalogueScope !== undefined) {
    const scope = options.catalogueScope
    const keys = scope && typeof scope === "object" && !Array.isArray(scope)
      ? Object.keys(scope).sort() : []
    if (keys.length !== 2 || keys[0] !== "modality" || keys[1] !== "mode"
      || scope.mode !== "Chat" || !["Text", "Code"].includes(scope.modality))
      throw new Error('INVALID_BROWSER_OPTIONS: catalogueScope must be exactly {mode:"Chat", modality:"Text"|"Code"}')
  }
  // Owner tool opt-ins (model-tests.mjs): exact scoped identity, exact
  // acknowledgement, bounded expiry. Malformed config fails closed
  // here with a precise code and no echoed value; an expired but
  // well-formed entry passes and simply stops offering tools.
  if (options.toolOptIns !== undefined) {
    try { normalizeToolOptIns(options.toolOptIns) }
    catch { throw new Error("BROWSER_TOOL_OPT_IN_INVALID: toolOptIns entries must name an exact ui2-/ui3- model identity, acknowledge 'enable tools (untested)', and carry a bounded issuedAt/expiresAt window") }
  }
}
