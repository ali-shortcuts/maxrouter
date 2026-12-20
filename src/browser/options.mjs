// Shared shape validation before configuration merging and browser setup.
// Selector-map fields (including opt-in turnMode/turn/turnAnswer/
// turnExclude/doneScope) are validated in sites.mjs selectorMap /
// validateTurnMode after merging, where cross-field rules live.
import { normalizeToolOptIns } from "./model-tests.mjs"

const ALLOWED_OPTIONS = new Set(["selectors", "channel", "executablePath", "timeoutMs", "maxConversations", "conversationIdleMs", "captchaWaitMs", "toolOptIns"])
export function validateOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("INVALID_BROWSER_OPTIONS")
  if (options.selectors !== undefined && (!options.selectors || typeof options.selectors !== "object" || Array.isArray(options.selectors))) throw new Error("INVALID_SELECTORS")
  for (const key of Object.keys(options)) if (!ALLOWED_OPTIONS.has(key)) throw new Error(`BROWSER_ONLY_POLICY: unsupported option ${key}`)
  if (options.channel !== undefined && !["chrome", "msedge", "chromium"].includes(options.channel)) throw new Error("INVALID_BROWSER_CHANNEL")
  if (options.executablePath !== undefined && (typeof options.executablePath !== "string" || !options.executablePath)) throw new Error("INVALID_BROWSER_EXECUTABLE")
  for (const [key, min, max] of [["timeoutMs", 1000, 600_000], ["maxConversations", 1, 16], ["conversationIdleMs", 60_000, 86_400_000], ["captchaWaitMs", 1000, 900_000]]) {
    if (options[key] !== undefined && (!Number.isInteger(options[key]) || options[key] < min || options[key] > max)) throw new Error("INVALID_BROWSER_OPTIONS")
  }
  // Owner tool opt-ins (model-tests.mjs): exact scoped identity, exact
  // acknowledgement, bounded expiry. Malformed config fails closed
  // here with a precise code and no echoed value; an expired but
  // well-formed entry passes and simply stops offering tools.
  if (options.toolOptIns !== undefined) {
    try { normalizeToolOptIns(options.toolOptIns) }
    catch { throw new Error("BROWSER_TOOL_OPT_IN_INVALID: toolOptIns entries must name an exact ui2- model identity, acknowledge 'enable tools (untested)', and carry a bounded issuedAt/expiresAt window") }
  }
}
