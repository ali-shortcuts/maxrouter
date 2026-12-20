// Shared shape validation before configuration merging and browser setup.
// Selector-map fields (including opt-in turnMode/turn/turnAnswer/
// turnExclude/doneScope) are validated in sites.mjs selectorMap /
// validateTurnMode after merging, where cross-field rules live.
import { normalizeToolOptIns } from "./model-tests.mjs"

const ALLOWED_OPTIONS = new Set(["selectors", "channel", "executablePath", "timeoutMs", "maxConversations", "conversationIdleMs", "captchaWaitMs", "toolOptIns", "catalogueScope"])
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
  if (options.channel !== undefined && !["chrome", "msedge", "chromium"].includes(options.channel)) throw new Error("INVALID_BROWSER_CHANNEL")
  if (options.executablePath !== undefined && (typeof options.executablePath !== "string" || !options.executablePath)) throw new Error("INVALID_BROWSER_EXECUTABLE")
  for (const [key, min, max] of [["timeoutMs", 1000, 600_000], ["maxConversations", 1, 16], ["conversationIdleMs", 60_000, 86_400_000], ["captchaWaitMs", 1000, 900_000]]) {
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
