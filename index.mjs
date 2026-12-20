import { defineBrowserProvider, testedFlagsOf } from "./src/browser/provider.mjs"
import { SITES } from "./src/browser/sites.mjs"
import { buildInfo, banner } from "./src/core/version.mjs"
import {
  classifyModelId, createModelIdentity, matchesLegacyModelId
} from "./src/browser/model-identity.mjs"
import { activeToolOptIn, TOOL_OPT_IN_SUFFIX } from "./src/browser/model-tests.mjs"

// Closed allowlist (AGENTS.md): exactly these seven site providers.
const SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena"]
const record = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})

// ---- capability honesty + scoped identity projection -------------------
//
// One shared projection for both host faces: Magpie/V1 records are
// projected in the sitePlugin wrapper below, and the OpenCode 2.x
// adapter (opencode2.mjs modelsFrom) converts the same projected
// records to its host shape. Neither face may advertise a model the
// other would hide, or claim a capability the other would not.
//
// This projection is a strict boundary, not a weaker re-derivation of
// the provider's claims (WAVE7-11 M1): capability evidence is accepted
// only in the exact tested-flags shape and only through
// testedFlagsOf (src/browser/provider.mjs) — every tier flag and claim
// must agree with the level, and expiry must be live and within the
// claim TTL cap. The legacy {tier, marker, consecutiveMarkerFailures}
// shape, evidence/capabilityEvidence aliases, an absent/null/string/
// far-future expiry, and a raw tool_call:true all prove nothing: the
// model is "untested" with tools off. Tools are advertised on exactly
// two bases: validated L4+ flags agreeing with tool_call, or a live
// owner tool opt-in (model-tests.mjs) for this exact scoped identity
// agreeing with tool_call — owner risk acceptance, never evidence,
// labelled "tools untested (owner enabled)" with tested flags
// untouched, and outranked by a recorded marker failure. A malformed,
// expired, revoked or identity-mismatched opt-in proves nothing. The
// suffix is applied only here, at host-projection time; the catalogue name used for website
// selection is never mutated. Projected records carry the validated
// flags (never the raw evidence), the normalized identity scope, and
// no limit/status/enabled/attachment/modality claim beyond this
// bridge's text-only reality — invented limits are unknown (0 on the
// OpenCode face), never forwarded.
// Suffixes ever emitted, including retired ones (observed/retest),
// so re-projecting an already-labelled name strips instead of stacks.
const CAPABILITY_SUFFIXES = [
  " · tool marker failed — retest to re-enable",
  ` · continuation proven (L3)${TOOL_OPT_IN_SUFFIX}`,
  ` · answers proven (L2)${TOOL_OPT_IN_SUFFIX}`,
  TOOL_OPT_IN_SUFFIX,
  " · tool marker proven (L4)",
  " · tool marker observed (not L4-tested)",
  " · tool marker failed",
  " · continuation proven (L3)",
  " · answers proven (L2)",
  " · untested"
]
const stripCapabilitySuffix = (name) => {
  // Repeatedly: a website-controlled catalogue name can stack our own
  // suffix text ("… · tool marker proven (L4) · untested") to forge a
  // claim inside the projected name; only the suffix added here, from
  // validated evidence, may remain.
  let stripped = name
  for (;;) {
    const suffix = CAPABILITY_SUFFIXES.find((candidate) => stripped.endsWith(candidate))
    if (!suffix) return stripped
    stripped = stripped.slice(0, -suffix.length)
  }
}

// Capability label + tools boolean from strict tested flags only. A
// recorded marker failure (failed:true, valid only below L4) outranks
// the level label: a model that failed the marker is labelled failed,
// never proven. L0/L1 proof is not a tool/answer claim, so it still
// reads "untested" here, matching the provider's tool_call rule.
function capabilityOf(entry, id, now = Date.now()) {
  const tested = testedFlagsOf(entry, now)
  const proven = entry.tool_call === true && tested.toolCallClaim === true
  // The opt-in record must re-validate here and name this exact
  // advertised identity; the provider having set tool_call is not
  // enough on its own, and neither is the record alone.
  const optIn = !proven && tested.failed !== true && entry.tool_call === true
    ? activeToolOptIn(entry.toolOptIn ? [entry.toolOptIn] : [], id, now)
    : null
  const tools = proven || optIn !== null
  let suffix
  if (tested.failed === true) suffix = " · tool marker failed"
  else if (tested.level >= 4) suffix = " · tool marker proven (L4)"
  else if (optIn) suffix = `${tested.level === 3
    ? " · continuation proven (L3)"
    : tested.level === 2 ? " · answers proven (L2)" : ""}${TOOL_OPT_IN_SUFFIX}`
  else if (tested.level === 3) suffix = " · continuation proven (L3)"
  else if (tested.level === 2) suffix = " · answers proven (L2)"
  else suffix = " · untested"
  return { tools, suffix, tested, optIn }
}

// The verifiable scope a record carries, or null. The upstream
// provider label (G4F) is `providerValue` flat or `provider` inside
// `identity`; a flat `provider` field is the host provider, not scope.
function scopeOf(entry, providerID, baseName) {
  const raw = entry.identity ?? entry.scope ?? entry.modelIdentity
  if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) return null
  const scope = record(raw)
  const site = scope.site ?? scope.siteId ?? entry.site ?? entry.siteId ?? providerID
  // Another site's identity under this provider is a mix-up, not a model.
  if (SITE_IDS.includes(providerID) && site !== providerID) return null
  // A generic (non-seven) host record makes no scoped-identity claim;
  // its unrelated fields are not scope evidence to validate against.
  if (!SITE_IDS.includes(site)) return undefined
  const value = scope.value ?? scope.uiValue ?? entry.value ?? entry.uiValue
  const hasScopeFields = [scope.mode, scope.modality, scope.provider, scope.providerValue,
    entry.mode, entry.modality, entry.providerValue].some((v) => v !== undefined)
  if (value === undefined) return hasScopeFields ? null : undefined
  try {
    return createModelIdentity({
      site,
      mode: scope.mode ?? entry.mode,
      modality: scope.modality ?? entry.modality,
      provider: scope.provider ?? scope.providerValue ?? entry.providerValue ?? entry.upstreamProvider,
      value,
      name: baseName || undefined,
      kind: scope.kind ?? entry.kind
    })
  } catch { return null }
}

// Resolve one record to its advertised id: { id, migrated } or null to
// fail closed. For the seven sites only scoped ui2- ids are listed; a
// legacy ui- id (as the record id, the list key, or `legacyId`)
// migrates once when the scope verifies against its hash. A scoped id
// carrying a scope must recompute exactly. Non-seven provider ids keep
// the generic host-double behaviour (no scoped-identity claim made).
function advertisedId(entry, key, providerID, baseName) {
  const rawId = typeof entry.id === "string" && entry.id ? entry.id : key
  const scope = scopeOf(entry, providerID, baseName)
  if (scope === null) return null
  const kind = classifyModelId(rawId)
  const legacyIds = [rawId, key, entry.legacyId].filter(
    (v, i, all) => typeof v === "string" && classifyModelId(v) === "legacy-v1" && all.indexOf(v) === i)
  if (kind === "scoped-v2") {
    // A scoped id on one of the seven sites must carry a scope that
    // recomputes to it; a bare ui2- hash is unverifiable and is never
    // advertised as-is. Generic host doubles make no scoped claim.
    if (SITE_IDS.includes(providerID) && !scope) return null
    if (scope && scope.id !== rawId) return null
    if (legacyIds.length && (!scope || !legacyIds.every((id) => matchesLegacyModelId(id, scope.value))))
      return null
    return { id: rawId, migrated: false, scope }
  }
  if (kind === "legacy-v1" || legacyIds.length) {
    // Migration is explicit and verifiable, never a guess: without the
    // exact scope/value the legacy hash cannot be checked, and the
    // same value under another mode/provider would be a different model.
    if (!scope || !legacyIds.every((id) => matchesLegacyModelId(id, scope.value))) return null
    return { id: scope.id, migrated: true, scope }
  }
  if (SITE_IDS.includes(providerID)) return null
  return { id: rawId, migrated: false, scope }
}

// Project a provider model list (record object or Map values array)
// to advertised records: scoped/migrated id, capability-honest name,
// strict tool_call, validated tested flags and normalized identity.
// Raw evidence aliases and invented limit/status/enabled claims are
// stripped, attachment/modalities are this bridge's text-only truth,
// and the catalogue entry itself is never mutated. Re-projecting a
// projected record is idempotent, so the Magpie records can feed the
// OpenCode face unchanged.
export function projectModelRecords(list, providerID, now = Date.now()) {
  const entries = Array.isArray(list)
    ? list.map((m) => [typeof m?.id === "string" ? m.id : "", m])
    : Object.entries(record(list))
  const byId = new Map()
  const order = []
  for (const [key, m] of entries) {
    const entry = record(m)
    const rawName = typeof entry.name === "string" && entry.name.trim() ? entry.name : key
    const baseName = stripCapabilitySuffix(String(rawName))
    const resolved = advertisedId(entry, key, providerID, baseName)
    if (!resolved) continue
    const { id, migrated, scope } = resolved
    const existing = byId.get(id)
    if (existing && (existing.scoped || migrated)) continue
    const { tools, suffix, tested, optIn } = capabilityOf(entry, id, now)
    const {
      evidence: _evidence, capabilityEvidence: _capabilityEvidence,
      toolOptIn: _toolOptIn,
      limit: _limit, status: _status, enabled: _enabled,
      identity: _identity, scope: _scope, modelIdentity: _modelIdentity,
      ...rest
    } = entry
    if (!existing) order.push(id)
    byId.set(id, {
      scoped: !migrated,
      record: {
        ...rest, id, name: `${baseName}${suffix}`, tool_call: tools,
        ...(optIn ? { toolOptIn: { ...optIn } } : {}),
        attachment: false,
        modalities: { input: ["text"], output: ["text"] },
        ...(scope ? { identity: {
          site: scope.site, mode: scope.mode, modality: scope.modality,
          provider: scope.provider, value: scope.value
        } } : {}),
        tested, modelTestFlags: tested
      }
    })
  }
  return order.map((id) => byId.get(id).record)
}

// Magpie/V1 face: the provider's model records pass through the same
// projection as OpenCode 2.x before any host sees them — scoped ui2-
// ids (legacy migrated once with verifiable scope, otherwise dropped),
// capability-honest name suffix, tool_call only on validated L4+
// flags or a live exact-identity owner opt-in (labelled untested).
// Records are re-keyed by advertised id.
const projectRecordsObject = (list, siteId) => Object.fromEntries(
  projectModelRecords(list, siteId).map((entry) => [entry.id, {
    id: entry.id,
    name: entry.name,
    tool_call: entry.tool_call === true,
    ...(entry.toolOptIn ? { toolOptIn: entry.toolOptIn } : {}),
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
    ...(entry.identity ? { identity: entry.identity } : {}),
    ...(entry.legacyId ? { legacyId: entry.legacyId } : {}),
    tested: entry.tested, modelTestFlags: entry.modelTestFlags
  }]))

// siteId lets the 2.x adapter narrow per-site plugin options before a
// provider runtime is created; V1/Magpie hosts ignore the property.
const sitePlugin = (siteId) => {
  const plugin = defineBrowserProvider(siteId)
  const wrapped = async (input, options) => {
    const hooks = await plugin(input, options)
    if (hooks?.provider && typeof hooks.provider.models === "function") {
      const models = hooks.provider.models.bind(hooks.provider)
      hooks.provider.models = async (...args) => projectRecordsObject(await models(...args), siteId)
    }
    if (hooks?.auth && typeof hooks.auth.action === "function") {
      const action = hooks.auth.action.bind(hooks.auth)
      hooks.auth.action = async (...args) => {
        const result = await action(...args)
        if (result?.ok && result.models && typeof result.models === "object")
          return { ...result, models: projectRecordsObject(result.models, siteId) }
        return result
      }
    }
    return hooks
  }
  return Object.assign(wrapped, { siteId })
}
export const InfinallAuthPlugin = sitePlugin("infinall")
export const ArenaAuthPlugin = sitePlugin("arena")
export const G4FPlugin = sitePlugin("g4f")
export const AskAIPlugin = sitePlugin("askai")
export const DuckAIPlugin = sitePlugin("duckai")
export const GemmaPlugin = sitePlugin("gemma")
export const T3ChatPlugin = sitePlugin("t3-chat")

// Browser-only surface. The pre-browser-bridge direct-HTTP/token stack
// (transport, session codecs, SSE protocol parsers, credential vaults)
// was removed in 6.1.0: it contradicted the mandatory browser-only
// policy in AGENTS.md and shipped as a working escape hatch.
export { SITES, defineBrowserProvider, buildInfo, banner }
