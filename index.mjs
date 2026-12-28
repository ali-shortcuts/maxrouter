import { defineBrowserProvider, testedFlagsOf, capToolClaimFlags, hostModelCapabilities } from "./src/browser/provider.mjs"
import { SITES, siteById, selectorMap, requireSiteChatMapping, failClosedSiteDetail, failClosedSiteError } from "./src/browser/sites.mjs"
import { optionsForSite } from "./src/browser/config.mjs"
import { existingBrowserEnabled } from "./src/browser/options.mjs"
import { buildInfo, banner } from "./src/core/version.mjs"
import {
  classifyModelId, createModelIdentity, matchesLegacyModelId,
  classifyModelLabel, arenaToolClaimEligible, stripCapabilitySuffix,
  boundedDisplayText
} from "./src/browser/model-identity.mjs"
import { activeToolOptIn } from "./src/browser/model-tests.mjs"
import { hostProviderEntries, parseProviderRoute } from "./src/browser/host-accounts.mjs"
import {
  profileIdForAccount, listAccounts, AccountRegistryStore
} from "./src/browser/accounts.mjs"
import { createAccountModelIdentity, parseAccountModelId } from "./src/browser/account-routing.mjs"

// Closed allowlist (AGENTS.md): exactly these eight site providers.
const SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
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
// model is untested with tools off. Tools are advertised on exactly
// two bases: validated L4+ flags agreeing with tool_call, or a live
// owner tool opt-in (model-tests.mjs) for this exact scoped identity
// agreeing with tool_call — owner risk acceptance, never evidence,
// with tested flags untouched, and outranked by a recorded marker
// failure. Capability state rides in structured tested/toolOptIn/
// tool_call fields only: the display name is the exact site label,
// never a capability suffix or the internal ui2-/ui3- hash. A malformed,
// expired, revoked or identity-mismatched opt-in proves nothing. No
// suffix is applied at projection time; the catalogue name used for
// website selection is never mutated. Projected records carry the validated
// flags (never the raw evidence), the normalized identity scope, and
// no limit/status/enabled/attachment/modality claim beyond this
// bridge's text-only reality — invented limits are unknown (0 on the
// OpenCode face), never forwarded.
// Suffixes ever emitted by any host face (model-identity.mjs
// CAPABILITY_SUFFIXES, both suffix families), so re-projecting an
// already-labelled name strips instead of stacks, and a suffix from
// another face cannot hide a router label here.
// Website-controlled display names: control characters (newlines
// included) and bidi overrides can forge a second line or reorder
// text in a host picker, and an unbounded name can bury it. Collapse to one bounded line; a name that was only our own
// suffix text reads as unnamed, never as the forged claim.
const sanitizeDisplayName = (name) => {
  const cleaned = boundedDisplayText(name
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim(), 200).trim()
  return cleaned || "Unnamed model"
}
// Tools boolean from strict tested flags only. A recorded marker
// failure (failed:true, valid only below L4) outranks any opt-in.
// L0/L1 proof is not a tool/answer claim, matching tool_call rules.
// Display names stay the exact site label; tested/optIn fields carry
// capability state structurally.
function capabilityOf(entry, id, now = Date.now(), scope = null) {
  // Arena: only a named Chat+Text/Code identity may carry a tool
  // claim (see arenaToolClaimEligible); other sections/router labels
  // are capped below L4 and an opt-in there enables nothing.
  const toolEligible = !scope || scope.site !== "arena"
    || arenaToolClaimEligible(scope)
  const tested = capToolClaimFlags(testedFlagsOf(entry, now), toolEligible)
  const proven = entry.tool_call === true && tested.toolCallClaim === true
  // The opt-in record must re-validate here and name this exact
  // advertised identity; the provider having set tool_call is not
  // enough on its own, and neither is the record alone.
  const optIn = toolEligible && !proven && tested.failed !== true && entry.tool_call === true
    ? activeToolOptIn(entry.toolOptIn ? [entry.toolOptIn] : [], id, now)
    : null
  const tools = proven || optIn !== null
  return { tools, tested, optIn }
}

// The verifiable scope a record carries, or null. The upstream
// provider label (G4F) is `providerValue` flat or `provider` inside
// `identity`; a flat `provider` field is the host provider, not scope.
function scopeOf(entry, providerID, baseName) {
  const raw = entry.identity ?? entry.scope ?? entry.modelIdentity
  if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) return null
  const scope = record(raw)
  const route = parseProviderRoute(providerID)
  // H77-15: scope fields are evidence from EVERY container, not
  // first-wins. A benign identity (Arena Chat/Text) beside a
  // contradicting scope/modelIdentity/entry (Agent/Code, another
  // site/account/value) previously minted the benign identity
  // and its tool claim; contradictory containers now fail
  // closed. Identical duplicates across containers stay valid.
  const scopeContainers = []
  for (const container of [entry.identity, entry.scope,
      entry.modelIdentity]) {
    if (container === undefined || container === null) continue
    if (typeof container !== "object" || Array.isArray(container))
      return null
    scopeContainers.push(container)
  }
  const agreed = (fields, entryFields = fields) => {
    const values = []
    for (const container of scopeContainers)
      for (const field of fields)
        if (container[field] !== undefined && container[field] !== null)
          values.push(container[field])
    for (const field of entryFields)
      if (entry[field] !== undefined && entry[field] !== null)
        values.push(entry[field])
    if (values.some((value) => typeof value !== "string")) return null
    const distinct = [...new Set(values.map((value) => value.trim()))]
    return distinct.length > 1 ? null
      : distinct.length ? values[0] : undefined
  }
  const siteEvidence = agreed(["site", "siteId"])
  if (siteEvidence === null) return null
  const site = siteEvidence ?? route?.siteId ?? providerID
  // Another site's identity under this provider is a mix-up, not a model.
  if (route && site !== route.siteId) return null
  if (SITE_IDS.includes(providerID) && site !== providerID) return null
  if (providerID === "deepseek-chat" && site !== "deepseek") return null
  const accountId = agreed(["accountId"])
  if (accountId === null) return null
  if (accountId !== undefined
    && (typeof accountId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(accountId)))
    return null
  // A generic (non-eight) host record makes no scoped-identity claim;
  // its unrelated fields are not scope evidence to validate against.
  if (!SITE_IDS.includes(site)) return undefined
  const value = agreed(["value", "uiValue"])
  if (value === null) return null
  const mode = agreed(["mode"])
  const modality = agreed(["modality"])
  // A flat entry.provider is the host provider, not scope; the
  // upstream label is provider/providerValue inside a container
  // or providerValue/upstreamProvider on the entry.
  const provider = agreed(["provider", "providerValue"],
    ["providerValue", "upstreamProvider"])
  if (mode === null || modality === null || provider === null)
    return null
  const hasScopeFields = [mode, modality, provider].some((v) => v !== undefined)
  if (value === undefined) return hasScopeFields ? null : undefined
  // Router evidence is merged from EVERY container the row carries
  // (identity, scope, modelIdentity and the entry itself), never
  // first-wins (H73-2): a benign identity label/flag/kind beside
  // router evidence in another container masked that evidence under
  // ?? precedence and minted a fabricated named L4 model. Any
  // router-indicating value wins; malformed evidence in any
  // container fails closed instead of being masked by a benign one.
  const containers = []
  for (const container of [entry.identity, entry.scope,
      entry.modelIdentity]) {
    if (container === undefined || container === null) continue
    if (typeof container !== "object" || Array.isArray(container))
      return null
    containers.push(container)
  }
  containers.push(entry)
  const evidence = (field) => containers
    .map((container) => container[field])
    .filter((candidate) => candidate !== undefined && candidate !== null)
  const labelEvidence = (field) => {
    const candidates = evidence(field)
    if (candidates.some((candidate) => typeof candidate !== "string"))
      return null
    return candidates.find((candidate) =>
      classifyModelLabel({ site, label: candidate }).kind === "router")
      ?? candidates[0]
  }
  const flagEvidence = (field) => {
    const candidates = evidence(field)
    if (candidates.some((candidate) => typeof candidate !== "boolean"))
      return null
    return candidates.length ? candidates.some(Boolean) : undefined
  }
  const label = labelEvidence("label")
  const fullName = labelEvidence("fullName")
  // A router name/value carried only in a side container is evidence
  // too: the display name and chosen value alone never outrank it.
  const sideName = labelEvidence("name")
  const sideValueRouter = [...evidence("value"), ...evidence("uiValue")]
    .some((candidate) => candidate !== value
      && typeof candidate === "string"
      && classifyModelLabel({ site, label: candidate }).kind === "router")
  const routerFlag = flagEvidence("router")
  const orchestratorFlag = flagEvidence("orchestratorChosen")
  const kinds = evidence("kind")
  if (label === null || fullName === null || sideName === null
      || routerFlag === null || orchestratorFlag === null
      || kinds.some((kind) => kind !== "router" && kind !== "named"))
    return null
  const router = routerFlag === true || sideValueRouter
    || (sideName !== undefined
      && classifyModelLabel({ site, label: sideName }).kind === "router")
    ? true : routerFlag
  try {
    const identity = createModelIdentity({
      site,
      mode,
      modality,
      provider,
      value,
      name: baseName || undefined,
      // The merged evidence above (H60-15, H73-2): a router
      // label/flag/kind in any container beside a named display
      // name must not be dropped here and mint a named
      // tool-eligible model. A named-kind claim beside router
      // evidence still throws in createModelIdentity and the row
      // fails closed via the catch below.
      label,
      fullName,
      router,
      orchestratorChosen: orchestratorFlag,
      kind: kinds.includes("router") ? "router"
        : kinds.includes("named") ? "named" : undefined
    })
    return accountId ? { ...identity, accountId } : identity
  } catch { return null }
}

// Resolve one record to its advertised id: { id, migrated } or null to
// fail closed. For the eight sites only scoped ui2- ids are listed; a
// legacy ui- id (as the record id, the list key, or `legacyId`)
// migrates once when the scope verifies against its hash. A scoped id
// carrying a scope must recompute exactly. Non-eight provider ids keep
// the generic host-double behaviour (no scoped-identity claim made).
function advertisedId(entry, key, providerID, baseName, expectedAccountId = null) {
  const rawId = typeof entry.id === "string" && entry.id ? entry.id : key
  const scope = scopeOf(entry, providerID, baseName)
  if (scope === null) return null
  const kind = classifyModelId(rawId)
  const route = parseProviderRoute(providerID)
  // Both slot-1 spellings (maxrouter-<site>, multiverse-<site>) are
  // account routes naming slot 1 exactly, like per-account routes:
  // never the active account. A slot-1 route carries no account
  // suffix, so without the wrapper's expected slot-1 account ID the
  // binding is unproven and every account-scoped row fails closed
  // below instead of resolving to whichever account is active.
  const accountRoute = route !== null
    && (route.accountId !== null || route.slot === 1)
  const legacyIds = [rawId, key, entry.legacyId].filter(
    (v, i, all) => typeof v === "string" && classifyModelId(v) === "legacy-v1" && all.indexOf(v) === i)
  if (parseAccountModelId(rawId)) {
    // Account-scoped ui3: only on its own account route, only with a
    // scope + accountId that recompute to it exactly. The slot-1
    // route carries no account suffix, so the wrapper's expected
    // slot-1 account is required and checked exactly; a ui3 record
    // under the legacy site provider or another account's route is
    // dropped.
    if (!accountRoute || !scope?.accountId) return null
    if (route.accountId && route.accountId !== scope.accountId) return null
    // Slot-1 route: the expected account must be present and exact.
    // Missing/disabled slot 1 (no expected ID supplied) is an exact
    // failure, never an active-account fallback.
    if (route.slot === 1 && expectedAccountId !== scope.accountId) return null
    if (expectedAccountId && expectedAccountId !== scope.accountId) return null
    if (entry.baseModelId !== undefined && entry.baseModelId !== scope.id) return null
    if (legacyIds.length && !legacyIds.every((id) => matchesLegacyModelId(id, scope.value)))
      return null
    try {
      const identity = createAccountModelIdentity({
        accountSlot: scope.accountId, site: scope.site, mode: scope.mode,
        modality: scope.modality, provider: scope.provider,
        value: scope.value, name: baseName || undefined, kind: scope.kind
      })
      if (identity.id !== rawId || identity.baseModelId !== scope.id) return null
    } catch { return null }
    return { id: rawId, migrated: false, scope }
  }
  // On an account route an unscoped ui2/legacy id is never a
  // selection (migration/diagnostic data only).
  if (accountRoute) return null
  if (kind === "scoped-v2") {
    // A scoped id on one of the eight sites must carry a scope that
    // recomputes to it; a bare ui2- hash is unverifiable and is never
    // advertised as-is. Generic host doubles make no scoped claim.
    if ((SITE_IDS.includes(providerID) || providerID === "deepseek-chat") && !scope) return null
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
  if (SITE_IDS.includes(providerID) || providerID === "deepseek-chat") return null
  return { id: rawId, migrated: false, scope }
}

// Project a provider model list (record object or Map values array)
// to advertised records: scoped/migrated id, exact site-label name,
// strict tool_call, validated tested flags and normalized identity.
// Raw evidence aliases and invented limit/status/enabled claims are
// stripped, attachment/modalities are this bridge's text-only truth,
// and the catalogue entry itself is never mutated. Re-projecting a
// projected record is idempotent, so the Magpie records can feed the
// OpenCode face unchanged.
export function projectModelRecords(list, providerID, now = Date.now(), expectedAccountId = null) {
  // A per-account route names its account in the route itself, so
  // that account is expected even when the caller supplies no
  // separate expectation (advertisedId already refuses a ui3 whose
  // scope account differs from the route). Without this, Q8's
  // foreign-account guard also stripped the route's own accountId
  // and baseModelId from a verified ui3 record.
  const routeAccountId = parseProviderRoute(providerID)?.accountId ?? null
  const effectiveExpectedAccountId = expectedAccountId ?? routeAccountId
  const entries = Array.isArray(list)
    ? list.map((m) => [typeof m?.id === "string" ? m.id : "", m])
    : Object.entries(record(list))
  const byId = new Map()
  const order = []
  const ambiguous = new Set()
  for (const [key, m] of entries) {
    const entry = record(m)
    // Exact site label only: a missing name or a raw internal
    // ui-/ui2-/ui3- hash as the name is not a displayable model row
    // (stale host picks render those as hash-only "Other" rows).
    // Never fall back to the list key/id as the name.
    if (typeof entry.name !== "string" || !entry.name.trim()) continue
    // One separator only, then trim() removes any earlier ones: a
    // \s+ quantifier is polynomial on a website-controlled name
    // full of spaces (CodeQL js/polynomial-redos).
    const rawName = stripCapabilitySuffix(entry.name.trim()
      .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim())
      .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim()
    if (!rawName || /^ui[23]?-[0-9a-f]{32}$/i.test(rawName)) continue
    const baseName = stripCapabilitySuffix(rawName)
    // Scope verification reads the name only for router-label
    // detection, and it must read the FULL label (H60-15): the
    // 200-char bounded display name truncates a trailing Router/Auto
    // tail away, classifying an Arena router as a named model and
    // opening the tool gate its label forbids. Classification
    // (model-identity.mjs) sanitizes/bounds internally and the
    // identity hash never includes the name, so an overlong or
    // control-bearing label still cannot drop a verifiable row; only
    // the advertised display name is bounded.
    const displayBase = sanitizeDisplayName(
      stripCapabilitySuffix(sanitizeDisplayName(baseName)))
    if (displayBase === "Unnamed model"
        || /^ui[23]?-[0-9a-f]{32}$/i.test(displayBase)) continue
    const resolved = advertisedId(entry, key, providerID,
      baseName, expectedAccountId)
    if (!resolved) continue
    const { id, migrated, scope } = resolved
    if (ambiguous.has(id)) continue
    const existing = byId.get(id)
    // A migrated legacy row and its scoped form are one model: the
    // scoped entry's evidence wins in either order. Two scoped (or
    // two migrated) rows for one id that disagree on name, tools or
    // tested flags are an ambiguous catalogue, not a first-wins
    // race a forged L4 row could win: the id fails closed whole.
    if (existing && existing.scoped && migrated) continue
    const { tools, tested, optIn } = capabilityOf(entry, id, now, scope)
    const displayName = displayBase
    const signature = JSON.stringify([displayName, tools, tested,
      optIn?.modelId ?? null, optIn?.expiresAt ?? null,
      scope?.site ?? null, scope?.mode ?? null, scope?.modality ?? null,
      scope?.provider ?? null, scope?.value ?? null,
      scope?.accountId ?? null, scope?.kind ?? null])
    if (existing && existing.scoped === !migrated
        && existing.signature !== signature) {
      byId.delete(id)
      ambiguous.add(id)
      continue
    }
    if (existing && existing.scoped === !migrated) continue
    // Allowlist, never a spread: a row's capabilities/cost/context/
    // api/options/provider claims are website/host-double inventions
    // this bridge cannot vouch for (capabilities below is derived
    // from validated evidence, never the row's claim). baseModelId
    // rides only on a
    // verified ui3 record (its ui2 base), legacyId only when it
    // hash-verifies against the scope value, and kind/
    // orchestratorChosen derive from the verified scope.
    const legacyId = scope && typeof entry.legacyId === "string"
      && matchesLegacyModelId(entry.legacyId, scope.value)
      ? entry.legacyId : null
    if (!existing) order.push(id)
    byId.set(id, {
      scoped: !migrated,
      signature,
      record: {
        id, name: displayName, tool_call: tools,
        // Explicit capabilities.toolcall/tools mirroring the same
        // validated boolean, for hosts that read them. Magpie
        // 0.1.6914's host summary drops toolcall, so its gateway
        // still defaults tool_call:true (host limitation, not a
        // MaxRouter claim). A row's own capabilities claim is
        // never forwarded; this is derived here from validated
        // L4+/opt-in evidence only.
        capabilities: hostModelCapabilities(tools),
        ...(optIn ? { toolOptIn: { ...optIn } } : {}),
        // Q8: a ui2 row naming another account must not project that
        // foreign accountId (or a ui3-style baseModelId) onto the
        // legacy route; only the expected account's own id rides.
        ...(scope?.accountId && scope.accountId === effectiveExpectedAccountId
          ? { baseModelId: scope.id } : {}),
        ...(legacyId ? { legacyId } : {}),
        ...(scope ? { kind: scope.kind,
          orchestratorChosen: scope.kind === "router" } : {}),
        attachment: false,
        modalities: { input: ["text"], output: ["text"] },
        ...(scope ? { identity: {
          site: scope.site, mode: scope.mode, modality: scope.modality,
          provider: scope.provider, value: scope.value,
          ...(scope.accountId && scope.accountId === effectiveExpectedAccountId
            ? { accountId: scope.accountId } : {})
        } } : {}),
        tested, modelTestFlags: tested
      }
    })
  }
  return order.filter((id) => byId.has(id)).map((id) => byId.get(id).record)
}

// Magpie/V1 face: the provider's model records pass through the same
// projection as OpenCode 2.x before any host sees them — scoped ui2-
// ids (legacy migrated once with verifiable scope, otherwise dropped),
// exact site-label name (hash stays in the id field only), tool_call
// only on validated L4+ flags or a live exact-identity owner opt-in.
// Records are re-keyed by advertised id.
const projectRecordsObject = (list, providerID, accountId = null) => Object.fromEntries(
  projectModelRecords(list, providerID, Date.now(), accountId).map((entry) => [entry.id, {
    id: entry.id,
    name: entry.name,
    tool_call: entry.tool_call === true,
    capabilities: hostModelCapabilities(entry.tool_call === true),
    ...(entry.toolOptIn ? { toolOptIn: entry.toolOptIn } : {}),
    ...(entry.baseModelId ? { baseModelId: entry.baseModelId } : {}),
    attachment: false,
    modalities: { input: ["text"], output: ["text"] },
    ...(entry.identity ? { identity: entry.identity } : {}),
    ...(entry.legacyId ? { legacyId: entry.legacyId } : {}),
    ...(entry.kind ? { kind: entry.kind,
      orchestratorChosen: entry.orchestratorChosen === true } : {}),
    tested: entry.tested, modelTestFlags: entry.modelTestFlags
  }]))

// siteId lets the 2.x adapter narrow per-site plugin options before a
// provider runtime is created; V1/Magpie hosts ignore the property.
const sitePlugin = (siteId, binding = null) => {
  const plugin = defineBrowserProvider(siteId, binding)
  const providerID = binding
    ? (binding.slot === 1 ? `maxrouter-${siteId}` : `maxrouter-${siteId}--${binding.accountId}`)
    : siteId === "deepseek" ? "deepseek-chat" : siteId
  const wrapped = async (input, options) => {
    // V7: validate options BEFORE building hooks/runtime, so an
    // invalid-options throw cannot leak a live runtime nobody owns.
    const { existingBrowserSender: _senderEarly, ...earlyOptions } = options ?? {}
    optionsForSite(siteId, earlyOptions)
    const hooks = await plugin(input, options)
    try {
    // No selectable models on any host while the chat map is
    // missing (custom selector maps that complete it pass): the
    // Magpie/V1 face refuses precisely instead of projecting a
    // catalogue-only picker list.
    let mappingRequired = false
    const { existingBrowserSender: _sender, ...siteOptions } = options ?? {}
    const resolvedSiteOptions = optionsForSite(siteId, siteOptions)
    const configuredSelectors = resolvedSiteOptions.selectors
    const existingBrowser = !binding && existingBrowserEnabled(resolvedSiteOptions)
    // Arena candidate structural driver is the production default
    // with no custom selector map: listing/refresh must reach the
    // runtime's validated discovery (signed-out still fails precise
    // BROWSER_LOGIN_REQUIRED there), matching harness/MCP/DSH.
    if (!existingBrowser
      && !(siteId === "arena" && Object.keys(configuredSelectors ?? {}).length === 0)) {
      try {
        requireSiteChatMapping(siteById(siteId), selectorMap(siteById(siteId),
          configuredSelectors))
      } catch { mappingRequired = true }
    }
    if (mappingRequired && hooks?.provider
      && typeof hooks.provider.models === "function")
      hooks.provider.models = async () => {
        throw failClosedSiteError(siteId, "discovery", "isolated")
          ?? new Error("BROWSER_MAPPING_REQUIRED")
      }
    if (hooks?.provider && typeof hooks.provider.models === "function") {
      const models = hooks.provider.models.bind(hooks.provider)
      hooks.provider.models = async (...args) =>
        projectRecordsObject(await models(...args), providerID, binding?.accountId ?? null)
    }
    if (hooks?.auth && typeof hooks.auth.action === "function") {
      const action = hooks.auth.action.bind(hooks.auth)
      hooks.auth.action = async (...args) => {
        const result = await action(...args)
        if (mappingRequired && result && typeof result === "object"
          && result.models && typeof result.models === "object") {
          const detail = failClosedSiteDetail(siteId, "discovery", "isolated")
          return { ...result, ok: false, message: "BROWSER_MAPPING_REQUIRED",
            models: {},
            ...(detail ? { innerStage: detail.innerStage,
              nextStep: detail.nextStep, detail: detail.message } : {}) }
        }
        if (result?.ok && result.models && typeof result.models === "object")
          return { ...result, models: projectRecordsObject(result.models, providerID, binding?.accountId ?? null) }
        return result
      }
    }
    return hooks
    } catch (error) {
      // A post-build failure must not leak the runtime either.
      try { await hooks?.dispose?.() } catch {}
      throw error
    }
  }
  return Object.assign(wrapped, {
    siteId,
    ...(binding ? {
      accountId: binding.accountId, providerRoute: providerID, slot: binding.slot
    } : {})
  })
}
// One host plugin per ENABLED account in the registry
// (docs/ACCOUNTS.md): slot 1 keeps the maxrouter-<site> route,
// later accounts are suffixed with the account ID, and each entry
// is bound to that account's isolated profile and ui3 identities.
// OpenCode 2.x setup registers the slot>=2 entries beside the legacy
// site entries whose slot 1 is enabled (slot 1 keeps its shipped
// site-id route and ui2 identities there, so existing selections keep
// working; a disabled/absent slot 1 registers no legacy entry); DSH
// takes per-account routes from its provider config. Magpie/V1
// gets the same entries through predeclared slot exports below.
export function accountSitePlugins(registry) {
  return hostProviderEntries(registry).map((entry) => sitePlugin(entry.siteId, {
    accountId: entry.accountId, label: entry.label, slot: entry.slot,
    active: entry.active,
    profileId: profileIdForAccount(registry, entry.siteId, entry.accountId)
  }))
}
// Magpie/OpenCode 1.x per-account entries: ESM export NAMES are
// static, but their VALUES are computed when the host calls them.
// Eight sites x slots 2-5 are predeclared; each call reads the
// durable account registry and, when that slot holds an enabled
// account, returns exactly that account's bound plugin (isolated
// profile, ui3 identities, bound authorize). An absent or disabled
// slot returns empty hooks {} — the V1 contract treats every hook
// as optional, so the host registers no provider, no sign-in
// method and no fake entry for it. A corrupt/unreadable registry
// likewise registers no slot entry (precise code on stderr) and
// never breaks the legacy eight. Registry changes apply on host
// restart/reload, when the host calls the exports again. Slot 1
// keeps the legacy eight exports/routes below, gated by
// legacySitePlugin: once a registry exists, a disabled or removed
// (absent) slot 1 registers no legacy entry either.
export function accountSlotPlugin(siteId, slot) {
  siteById(siteId)
  if (!Number.isInteger(slot) || slot < 2 || slot > 5)
    throw new Error("BROWSER_ACCOUNT_INVALID: account slot export must be slot 2-5")
  const wrapped = async (input, options = {}) => {
    const { accountRegistry, accountRegistryStore, ...rest } = options ?? {}
    let registry
    try {
      registry = accountRegistry !== undefined ? accountRegistry
        : await (accountRegistryStore ?? new AccountRegistryStore()).loadIfExists()
      if (registry === null) return {}
      const account = listAccounts(registry, siteId)
        .find((entry) => entry.slot === slot) ?? null
      if (!account || !account.enabled) return {}
      // Only registry-read failures degrade to not-registered below;
      // an inner plugin failure (bad options, profile refusal) is
      // precise and must surface, never masquerade as an absent slot.
      return await sitePlugin(siteId, {
        accountId: account.id, label: account.label, slot: account.slot,
        active: account.isActive,
        profileId: profileIdForAccount(registry, siteId, account.id)
      })(input, rest).catch((error) => {
        // V12: a primitive/frozen thrown value must not be masked by
        // Object.assign throwing over it; wrap preserving message.
        try { throw Object.assign(error, { innerPluginFailure: true }) }
        catch (assignError) {
          if (assignError?.innerPluginFailure) throw assignError
          const wrappedError = new Error(
            typeof error?.message === "string" ? error.message : String(error),
            { cause: error })
          wrappedError.innerPluginFailure = true
          throw wrappedError
        }
      })
    } catch (error) {
      if (error?.innerPluginFailure) throw error
      const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(String(error?.message || ""))?.[0]
        ?? "ACCOUNT_REGISTRY_UNAVAILABLE"
      console.error(`maxrouter: ${siteId} account slot ${slot} not registered (${code}); legacy providers remain; fix the account registry and restart the host`)
      return {}
    }
  }
  return Object.assign(wrapped, { siteId, slot })
}
// Legacy slot-1 entry, account-gated. On a legacy-only install (no
// account registry file) it registers exactly as before. Once a
// registry exists, slot 1 is the account this entry serves: if slot 1
// is disabled, removed, or was never created for this site, the entry
// registers nothing (empty hooks) instead of keeping the disabled or
// removed account's profile reachable through the legacy route with a
// stale host credential. Add/enable slot 1 (`maxrouter accounts add
// <site>`) and restart the host to get the entry back. A corrupt or
// unreadable registry keeps the documented legacy-preserving
// behavior: per-account entries fail closed, the legacy eight still
// register, and the precise code is logged. Existing-browser mode is
// exempt: it uses the already-open browser's own session, never the
// slot-1 isolated profile, and per-account entries already fail
// closed in that mode.
export function legacySitePlugin(siteId) {
  siteById(siteId)
  const inner = sitePlugin(siteId)
  const wrapped = async (input, options = {}) => {
    const { accountRegistry, accountRegistryStore, ...rest } = options ?? {}
    let existingBrowser = false
    try {
      const { existingBrowserSender: _sender, ...siteOptions } = rest
      existingBrowser = existingBrowserEnabled(
        optionsForSite(siteId, siteOptions))
    } catch { /* invalid options/config: the inner plugin refuses precisely */ }
    if (!existingBrowser) {
      let registry
      try {
        registry = accountRegistry !== undefined ? accountRegistry
          : await (accountRegistryStore ?? new AccountRegistryStore())
            .loadIfExists()
      } catch (error) {
        const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(String(error?.message || ""))?.[0]
          ?? "ACCOUNT_REGISTRY_UNAVAILABLE"
        console.error(`maxrouter: ${siteId} account registry unreadable (${code}); per-account entries not registered, legacy provider remains; fix the account registry and restart the host`)
        registry = null
      }
      if (registry !== null) {
        let slot1 = null
        try {
          slot1 = listAccounts(registry, siteId)
            .find((entry) => entry.slot === 1) ?? null
        } catch (error) {
          const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(String(error?.message || ""))?.[0]
            ?? "ACCOUNT_REGISTRY_UNAVAILABLE"
          console.error(`maxrouter: ${siteId} account registry unreadable (${code}); per-account entries not registered, legacy provider remains; fix the account registry and restart the host`)
          return inner(input, rest)
        }
        if (!slot1 || !slot1.enabled) {
          console.error(`maxrouter: ${siteId} legacy provider not registered: account slot 1 is ${slot1 ? "disabled" : "absent"} in the account registry; enable or add slot 1 (maxrouter accounts add ${siteId}) and restart the host`)
          return {}
        }
      }
    }
    return inner(input, rest)
  }
  return Object.assign(wrapped, { siteId })
}
export const DuckAIAccount2Plugin = accountSlotPlugin("duckai", 2)
export const DuckAIAccount3Plugin = accountSlotPlugin("duckai", 3)
export const DuckAIAccount4Plugin = accountSlotPlugin("duckai", 4)
export const DuckAIAccount5Plugin = accountSlotPlugin("duckai", 5)
export const G4FAccount2Plugin = accountSlotPlugin("g4f", 2)
export const G4FAccount3Plugin = accountSlotPlugin("g4f", 3)
export const G4FAccount4Plugin = accountSlotPlugin("g4f", 4)
export const G4FAccount5Plugin = accountSlotPlugin("g4f", 5)
export const AskAIAccount2Plugin = accountSlotPlugin("askai", 2)
export const AskAIAccount3Plugin = accountSlotPlugin("askai", 3)
export const AskAIAccount4Plugin = accountSlotPlugin("askai", 4)
export const AskAIAccount5Plugin = accountSlotPlugin("askai", 5)
export const T3ChatAccount2Plugin = accountSlotPlugin("t3-chat", 2)
export const T3ChatAccount3Plugin = accountSlotPlugin("t3-chat", 3)
export const T3ChatAccount4Plugin = accountSlotPlugin("t3-chat", 4)
export const T3ChatAccount5Plugin = accountSlotPlugin("t3-chat", 5)
export const GemmaAccount2Plugin = accountSlotPlugin("gemma", 2)
export const GemmaAccount3Plugin = accountSlotPlugin("gemma", 3)
export const GemmaAccount4Plugin = accountSlotPlugin("gemma", 4)
export const GemmaAccount5Plugin = accountSlotPlugin("gemma", 5)
export const InfinallAccount2Plugin = accountSlotPlugin("infinall", 2)
export const InfinallAccount3Plugin = accountSlotPlugin("infinall", 3)
export const InfinallAccount4Plugin = accountSlotPlugin("infinall", 4)
export const InfinallAccount5Plugin = accountSlotPlugin("infinall", 5)
export const ArenaAccount2Plugin = accountSlotPlugin("arena", 2)
export const ArenaAccount3Plugin = accountSlotPlugin("arena", 3)
export const ArenaAccount4Plugin = accountSlotPlugin("arena", 4)
export const ArenaAccount5Plugin = accountSlotPlugin("arena", 5)
export const DeepSeekAccount2Plugin = accountSlotPlugin("deepseek", 2)
export const DeepSeekAccount3Plugin = accountSlotPlugin("deepseek", 3)
export const DeepSeekAccount4Plugin = accountSlotPlugin("deepseek", 4)
export const DeepSeekAccount5Plugin = accountSlotPlugin("deepseek", 5)
export const InfinallAuthPlugin = legacySitePlugin("infinall")
export const ArenaAuthPlugin = legacySitePlugin("arena")
export const G4FPlugin = legacySitePlugin("g4f")
export const AskAIPlugin = legacySitePlugin("askai")
export const DuckAIPlugin = legacySitePlugin("duckai")
export const GemmaPlugin = legacySitePlugin("gemma")
export const T3ChatPlugin = legacySitePlugin("t3-chat")
export const DeepSeekChatPlugin = legacySitePlugin("deepseek")

// Browser-only surface. The pre-browser-bridge direct-HTTP/token stack
// (transport, session codecs, SSE protocol parsers, credential vaults)
// was removed in 6.1.0: it contradicted the mandatory browser-only
// policy in AGENTS.md and shipped as a working escape hatch.
export { SITES, defineBrowserProvider, buildInfo, banner }
