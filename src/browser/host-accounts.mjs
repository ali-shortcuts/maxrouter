// Host/MCP wiring for the multi-account registry (lane B1).
//
// accounts.mjs owns the registry (slots, labels, isolated profiles,
// active account, leases); account-routing.mjs owns ui3 identity;
// doctor.mjs owns the readiness/naming projection. This module is
// the binding layer host surfaces consume:
//
// - resolveHostAccount: an omitted MCP `account` selector is
//   resolved to the site's active account EXPLICITLY, before any
//   routing decision; an explicit selector must be the stable
//   account ID (never a label, slot, email or profile UUID).
//   Unknown/disabled/no-active accounts fail with precise
//   BROWSER_ACCOUNT_* codes; selection is never guessed and never
//   falls over to another account.
// - hostProviderEntries: one provider entry per ENABLED account
//   (docs/ACCOUNTS.md naming via doctor.hostAccountNaming). Slot 1
//   keeps the legacy route; later accounts are suffixed with the
//   account ID. Entries carry no profileId.
// - parseProviderRoute / resolveProviderRoute: the inverse, for
//   host projection: a route names its site and (for per-account
//   routes) its account; the slot-1 route names slot 1 exactly and
//   resolves to slot 1 or fails, never to the active account.
// - accountModelIdentity: mint the ui3 identity for one observed
//   catalogue row on one account, or null when the row carries no
//   verifiable scope (fail closed: such a row is dropped, never
//   advertised under an unscoped id on an account surface).
// - accountsProjection: the `accounts` list for sites/status —
//   account ID, label, slot, enabled/active, state, route and that
//   account's readiness; never an email, cookie or profile UUID.
// - loadAccountRegistry: startup migration bridge — the legacy
//   connections map merges into the durable registry in place
//   (Account 1, same profile), returning the registry snapshot and
//   the leases hosts hold for the whole turn/discovery.
//
// Bound authorize (provider.mjs/runtime.mjs) connects a named
// account on its registered profile; account management lives in
// account-management.mjs (CLI + MCP maxrouter_accounts). Not wired
// here: live registry reload in a running host for changes made by
// another process (restart/reload picks them up), and per-account
// entries in the static Magpie/V1 face.
import { SITES, siteById } from "./sites.mjs"
import {
  parseAccountRegistry, listAccounts, activeAccount, AccountLeases,
  AccountRegistryStore
} from "./accounts.mjs"
import { createAccountModelIdentity, parseAccountModelId } from "./account-routing.mjs"
import { classifyModelId } from "./model-identity.mjs"
import { accountReadiness, hostAccountNaming, sanitizeAccountLabel } from "../doctor.mjs"

const fail = (code, detail) => new Error(detail ? `${code}: ${detail}` : code)
const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * Resolve an MCP/host account selector for one site to exactly one
 * account view (no profileId). `selector` omitted/null selects the
 * active account and says so (`selection: "active"`); a string must
 * be the stable account ID. Disabled accounts refuse unless
 * requireEnabled is false (status/readiness views).
 */
export function resolveHostAccount(registry, siteId, selector, { requireEnabled = true } = {}) {
  siteById(siteId)
  const parsed = parseAccountRegistry(registry)
  if (selector === undefined || selector === null) {
    const active = activeAccount(parsed, siteId)
    if (!active)
      throw fail("BROWSER_ACCOUNT_NOT_CONNECTED",
        `no enabled account is connected on ${siteId}; connect an account first, then retry`)
    return Object.freeze({ ...active, selection: "active" })
  }
  if (typeof selector !== "string" || !ACCOUNT_ID_RE.test(selector)
    || selector.includes(".."))
    throw fail("BROWSER_ACCOUNT_INVALID",
      "account must be the stable account ID from the accounts list, never a label, email or profile reference")
  const account = listAccounts(parsed, siteId)
    .find((entry) => entry.id === selector) || null
  if (!account)
    throw fail("BROWSER_ACCOUNT_NOT_FOUND",
      `no such account on ${siteId}; pick an account ID from the accounts list`)
  if (requireEnabled && !account.enabled)
    throw fail("BROWSER_ACCOUNT_DISABLED",
      `account ${account.label} is disabled on ${siteId}; enable it before use, or select another account explicitly`)
  return Object.freeze({ ...account, selection: "explicit" })
}

/**
 * One host provider entry per enabled account, in site then slot
 * order. Disabled accounts advertise no entry (their models are
 * hidden from hosts). No profileId ever leaves this projection.
 */
export function hostProviderEntries(registry) {
  const parsed = parseAccountRegistry(registry)
  const entries = []
  for (const site of SITES) {
    for (const account of listAccounts(parsed, site.id)) {
      if (!account.enabled) continue
      const naming = hostAccountNaming({ site: site.id, siteLabel: site.label, account })
      entries.push(Object.freeze({
        siteId: site.id, accountId: account.id,
        label: sanitizeAccountLabel(account.label, account.slot),
        slot: account.slot, active: account.isActive, ...naming
      }))
    }
  }
  return Object.freeze(entries)
}

/**
 * Parse a host provider route back to its site/account. Accepts the
 * bare site ID (pre-multi-account provider id, unscoped: slot null),
 * the slot-1 routes `maxrouter-<site>` / `multiverse-<site>` (slot
 * exactly 1 — never the active account, even when another account
 * is active), and per-account routes
 * `maxrouter-<site>--<accountId>`. Anything else is null (generic
 * host provider, no account claim). A slot-1 route carries no
 * account suffix, so `slot: 1` is the only thing separating it from
 * an omitted selector; consumers must resolve it through
 * resolveProviderRoute, never by feeding accountId null into the
 * omitted-selector (active account) path.
 */
export function parseProviderRoute(route) {
  if (typeof route !== "string" || !route) return null
  // Longest site id first so t3-chat wins over any prefix ambiguity.
  const sites = [...SITES].sort((a, b) => b.id.length - a.id.length)
  for (const site of sites) {
    if (route === site.id)
      return Object.freeze({ siteId: site.id, accountId: null, slot: null, legacy: false })
    if (site.id === "deepseek" && route === "deepseek-chat")
      return Object.freeze({ siteId: site.id, accountId: null, slot: null, legacy: false })
    if (route === `maxrouter-${site.id}`)
      return Object.freeze({ siteId: site.id, accountId: null, slot: 1, legacy: false })
    // DeepSeek Chat postdates the rename: no invented legacy alias.
    if (site.id !== "deepseek" && route === `multiverse-${site.id}`)
      return Object.freeze({ siteId: site.id, accountId: null, slot: 1, legacy: true })
    const prefix = `maxrouter-${site.id}--`
    if (route.startsWith(prefix)) {
      const accountId = route.slice(prefix.length)
      // Registry account IDs are UUIDs; a label-shaped suffix is
      // never a route (labels are display text only).
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(accountId))
        return Object.freeze({ siteId: site.id, accountId, slot: null, legacy: false })
      return null
    }
  }
  return null
}

/**
 * Resolve a host provider route to exactly one account view (no
 * profileId). A per-account route resolves that account ID; a
 * slot-1 route (`maxrouter-<site>` / `multiverse-<site>`) resolves
 * slot 1 exactly and fails precisely when slot 1 is missing or
 * disabled — it never falls back to the active account. Only the
 * bare pre-multi-account site ID is unscoped and resolves the
 * active account, saying so (`selection: "active"`). An
 * unrecognised route fails with the exact why/where/next step.
 */
export function resolveProviderRoute(registry, route, { requireEnabled = true } = {}) {
  const parsed = parseProviderRoute(route)
  if (!parsed)
    throw fail("BROWSER_ACCOUNT_INVALID",
      "provider route is not a MaxRouter site, slot-1 or per-account route at innerStage route-parse; pick a provider entry from the accounts list instead of guessing a route")
  if (parsed.accountId)
    return resolveHostAccount(registry, parsed.siteId, parsed.accountId,
      { requireEnabled })
  if (parsed.slot === 1) {
    const account = listAccounts(parseAccountRegistry(registry), parsed.siteId)
      .find((entry) => entry.slot === 1) || null
    if (!account)
      throw fail("BROWSER_ACCOUNT_NOT_FOUND",
        `slot-1 route for ${parsed.siteId} names slot 1 exactly, but no slot 1 account exists on ${parsed.siteId} at innerStage route-slot-1 (it may have been removed); it never falls back to the active account — re-add and connect slot 1, or pick another account entry explicitly`)
    if (requireEnabled && !account.enabled)
      throw fail("BROWSER_ACCOUNT_DISABLED",
        `slot-1 route for ${parsed.siteId} names slot 1 exactly, but account ${account.label} is disabled on ${parsed.siteId} at innerStage route-slot-1; enable slot 1 before use, or pick another account entry explicitly — it never falls back to the active account`)
    return Object.freeze({ ...account, selection: "slot-1" })
  }
  return resolveHostAccount(registry, parsed.siteId, null, { requireEnabled })
}

/**
 * Mint the account-scoped ui3 identity for one observed catalogue
 * row, or null when the row has no verifiable scope or its ui2 id
 * does not recompute from that scope. The ui2 base rides along as
 * baseModelId (migration/diagnostic only, never a selection).
 */
export function accountModelIdentity(accountId, row, siteId) {
  if (!row || typeof row !== "object") return null
  const scope = row.identity ?? row.scope ?? null
  const value = scope?.value ?? row.value
  if (value === undefined) return null
  // A catalogue row scoped to another site must never mint an
  // identity under this site's account.
  if (scope?.site !== undefined && scope.site !== siteId) return null
  try {
    const identity = createAccountModelIdentity({
      accountSlot: accountId,
      site: scope?.site ?? siteId,
      mode: scope?.mode, modality: scope?.modality, provider: scope?.provider,
      value, name: row.fullName ?? row.name, kind: row.kind
    })
    if (typeof row.id === "string" && classifyModelId(row.id) === "scoped-v2"
      && row.id !== identity.baseModelId) return null
    // A presented ui3 id must recompute for THIS account
    // (H20-13): another account's ui3 row is never re-minted
    // under this account as if it belonged here.
    if (typeof row.id === "string" && parseAccountModelId(row.id)
      && row.id !== identity.id) return null
    return identity
  } catch { return null }
}

/** True when a presented model id is an account-scoped ui3 id. */
export const isAccountModelId = (id) => parseAccountModelId(id) !== null

// Defense in depth: only the bounded discovery-error shape
// ({code, site, operation, at, automaticRetry}) may surface in a
// projection, whatever a caller hands in — never a raw upstream
// message, URL, cookie or token.
function boundedDiscoveryError(raw, siteId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (typeof raw.code !== "string"
    || !/^[A-Z][A-Z0-9_]{2,80}$/.test(raw.code)) return null
  return { code: raw.code, site: siteId, operation: "models",
    at: Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : null,
    automaticRetry: false }
}

/**
 * The `accounts` list for one site (maxrouter_sites / status):
 * every registered account in slot order with its state and its
 * own readiness. `stateFor(accountView)` supplies the connection
 * state ("connected" / "not-connected" / "needs-sign-in" /
 * "unknown"); disabled always wins. Readiness claims are per
 * account: callers pass only shared map facts here, never another
 * account's tested flags.
 */
export function accountsProjection(registry, siteId, {
  stateFor = () => "unknown", mapping = null, toolOptIns = [],
  now = Date.now(), lastDiscoveryErrorFor = null
} = {}) {
  const site = siteById(siteId)
  const parsed = parseAccountRegistry(registry)
  return listAccounts(parsed, siteId).map((account) => {
    const state = !account.enabled ? "disabled" : stateFor(account)
    const naming = hostAccountNaming({ site: siteId, siteLabel: site.label, account })
    return {
      accountId: account.id,
      label: sanitizeAccountLabel(account.label, account.slot),
      slot: account.slot,
      enabled: account.enabled, active: account.isActive, state,
      providerRoute: naming.providerRoute, legacyRoute: naming.legacyRoute,
      displayName: naming.displayName, mcpAccount: naming.mcpAccount,
      readiness: accountReadiness({
        site: siteId, account: { ...account, state }, mapping, toolOptIns, now
      }),
      ...(lastDiscoveryErrorFor
        ? { lastDiscoveryError: boundedDiscoveryError(
            lastDiscoveryErrorFor(account), siteId) } : {})
    }
  })
}

/**
 * Startup bridge: merge the legacy connections map into the durable
 * account registry (in place; Account 1 keeps its profile) and
 * return the snapshot hosts route with, plus the in-process leases
 * to hold for each turn/discovery. A corrupt registry file refuses
 * (ACCOUNT_INVALID_REGISTRY) and is never overwritten; hosts must
 * not fall back to guessing accounts from a broken registry.
 */
export async function loadAccountRegistry({ connections = {}, store = new AccountRegistryStore() } = {}) {
  // One leases object (P13): if the store already carries one,
  // hosts must hold THAT one — returning a second object meant
  // removal consulted leases nobody held.
  const leases = store?.leases ?? new AccountLeases()
  if (store && typeof store === "object" && "leases" in store && !store.leases)
    store.leases = leases
  const { registry } = await store.initializeFromLegacy(connections)
  return Object.freeze({ registry, leases, store })
}
