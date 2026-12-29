// Multi-account core (owner-approved): up to five account slots per
// site, for all eight sites, generic over the site allowlist.
//
// Design invariants:
// - Each account owns exactly one isolated browser profile directory,
//   <profileRoot>/<siteId>/<profileId>, derived by profiles.mjs. A
//   profileId may belong to at most one account across ALL sites, so
//   cookies can never be shared or copied between accounts by this
//   layer; it never reads, copies, moves or logs profile contents.
// - The registry stores label-only identity: a user-chosen label, an
//   enabled flag, slot, timestamps and the local profile reference.
//   No email address, username, cookie, token or website account data
//   is stored; email-shaped labels and unknown fields (including an
//   "email" field) are refused by strict parsing.
// - Migration is in place: an existing single profile (the legacy
//   connections map, site -> profileId) becomes account slot 1 with
//   the same profileId, hence the same directory. Nothing is copied.
// - Removal is explicit about the profile: callers must choose
//   profileDisposition "retain" (registry slot removed, profile
//   directory untouched and reported back as retainedProfile) or
//   "delete" (a deletionIntent the store executes only AFTER the
//   registry commit). The active account and any account with a held
//   lease (in use) cannot be removed; disable/switch and let work
//   finish first. Profiles are never deleted implicitly.
// - Exactly one enabled account per site is active, or none when no
//   account is enabled. Disabling the active account promotes the
//   lowest-slot enabled other; enabling while none is active
//   activates the enabled account.
// - Public account views omit profileId so UIs/logs cannot leak it;
//   internal callers use profileIdForAccount / includeProfileId.
// - Bounds: 5 accounts/site (40 total), 40-codepoint labels, 64 KiB
//   registry file, bounded leases. All mutations are pure functions
//   over a strictly validated, frozen registry; the store adds an
//   atomic, locked, owner-only file (accounts.json in the MaxRouter
//   config directory) and refuses corrupt/symlinked/untrusted files
//   without overwriting them.
//
// Wiring (other lanes): construct AccountRegistryStore, call
// initializeFromLegacy(readHarnessConnections()) once at startup,
// hold an AccountLeases lease for the whole turn/discovery on an
// account, and resolve the runtime profile via profileIdForAccount.
import * as fs from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { SITES, siteById } from "./sites.mjs"
import { newProfileId, profilePath, profileRoot, removeProfile, validProfileId } from "./profiles.mjs"
import { configDir } from "./config.mjs"
import { readBoundedLocalText, localFileTrustIssues, trustIssueRefuses, renameAtomic } from "./local-text.mjs"
import { acquireFileLock, releaseFileLock } from "./file-lock.mjs"
import { hasDuplicateJsonKeys } from "./options.mjs"

export const ACCOUNT_REGISTRY_VERSION = 1
export const MAX_ACCOUNTS_PER_SITE = 5
export const MAX_ACCOUNTS_TOTAL = MAX_ACCOUNTS_PER_SITE * SITES.length
export const MAX_ACCOUNT_LABEL_LENGTH = 40
export const MAX_ACCOUNT_LABEL_BYTES = 160
export const MAX_ACCOUNT_REGISTRY_BYTES = 65_536
export const MAX_ACCOUNT_LEASES_PER_ACCOUNT = 16
export const MAX_ACCOUNT_LEASES_TOTAL = 64
const MAX_TIMESTAMP = 4_102_444_800_000 // 2100-01-01
const ID_ATTEMPTS = 8
const ACCOUNT_FIELDS = ["id", "slot", "label", "enabled", "profileId", "origin", "createdAt", "updatedAt"]
const ORIGINS = new Set(["created", "migrated"])

export class AccountError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = "AccountError"
    this.code = code
  }
}
const fail = (code, detail) => { throw new AccountError(code, detail) }

/** Exact fail-closed refusal for work on a removing/removed account. */
export function accountRemovedError() {
  const error = new AccountError("ACCOUNT_REMOVED",
    "this account is being removed or was already removed; no work was started on it")
  error.innerStage = "account-removed"
  error.nextStep = "list the accounts and pick a current account; a removed account is never reused or resurrected"
  return error
}

/**
 * Precise cancellation for account operations (cycle 49 H48-1): an
 * abort that lands while the operation waits in a queue must refuse
 * before any destructive commit and report aborted exactly — never
 * success. Carries code/innerStage/nextStep for MCP/CLI surfacing.
 */
export function throwIfAccountOperationAborted(signal, innerStage) {
  if (!signal?.aborted) return
  const error = new AccountError("ACCOUNT_OPERATION_ABORTED",
    "the account operation was cancelled before the requested change committed; that change was not applied")
  error.name = "AbortError"
  error.innerStage = innerStage
  error.nextStep = "list the accounts to see the current state, then send a new deliberate request if you still want this change; the cancelled change was not applied"
  throw error
}

/**
 * Cycle 78 H77-6: compose the operation's abort signal INTO the
 * mutate guard. Previously the store methods checked the signal
 * once at entry and passed only the caller's guard into mutate,
 * so an abort landing after that last check (queued on the
 * registry, writing/fsyncing the temporary file) still committed
 * at the rename, and a cancelled removal went on to delete the
 * profile. The composed guard re-checks the signal at every
 * guard point inside the lock, including immediately before the
 * rename commit boundary; the abort error keeps the operation's
 * exact innerStage/nextStep.
 */
function composeAccountGuard(signal, guard, innerStage) {
  if (!signal && !guard) return null
  return (stage) => {
    throwIfAccountOperationAborted(signal, innerStage)
    guard?.(stage)
  }
}
const invalidRegistry = (detail) => fail("ACCOUNT_INVALID_REGISTRY", detail)
const plainObject = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
const exactKeys = (value, allowed) =>
  Object.keys(value).every((key) => allowed.includes(key))

function resolveNow(now) {
  const value = typeof now === "function" ? now() : now === undefined ? Date.now() : now
  if (!Number.isInteger(value) || value < 0 || value > MAX_TIMESTAMP)
    fail("ACCOUNT_INVALID", "timestamp out of bounds")
  return value
}

/** Normalize + validate a user label. Label-only: no email-shaped text. */
export function normalizeAccountLabel(label) {
  if (typeof label !== "string") fail("ACCOUNT_LABEL_INVALID", "label must be text")
  // Control characters (newlines included) are refused, not silently
  // collapsed into spaces; a tab is the only tolerated separator.
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(label))
    fail("ACCOUNT_LABEL_INVALID", "label contains control characters")
  // Bidi overrides/isolates and zero-width space/BOM can make one
  // account label render as another; ZWNJ/ZWJ stay allowed (real
  // Persian/Arabic-script labels need them).
  if (/[\u200b\u202a-\u202e\u2066-\u2069\ufeff]/u.test(label))
    fail("ACCOUNT_LABEL_INVALID", "label contains invisible formatting characters")
  const normalized = label.normalize("NFC").trim().replace(/\s+/gu, " ")
  if (!normalized || [...normalized].length > MAX_ACCOUNT_LABEL_LENGTH
    || new TextEncoder().encode(normalized).length > MAX_ACCOUNT_LABEL_BYTES
    || /[@/\\;=<>"`\u0000-\u001f\u007f]/u.test(normalized)
    || normalized.includes("://"))
    fail("ACCOUNT_LABEL_INVALID",
      "use a short label (not an email address or credential), up to 40 characters")
  return normalized
}
// Duplicate-label identity folds what a person cannot tell apart
// in a picker: NFKC (fullwidth/ligature spellings), Cyrillic/Greek
// confusables, and ZWNJ/ZWJ-only differences. Two accounts whose
// labels render the same are an account-confusion hazard, so the
// second is refused exactly like an exact duplicate. The stored
// label itself is never rewritten.
const LABEL_CONFUSABLES = {
  "\u0410": "a", "\u0412": "b", "\u0421": "c", "\u0415": "e",
  "\u041d": "h", "\u041a": "k", "\u041c": "m", "\u041e": "o",
  "\u0420": "p", "\u0422": "t", "\u0425": "x", "\u0430": "a",
  "\u0441": "c", "\u0435": "e", "\u043e": "o", "\u0440": "p",
  "\u0445": "x", "\u0443": "y", "\u0456": "i", "\u0458": "j",
  "\u0455": "s", "\u04bb": "h",
  "\u0391": "a", "\u0392": "b", "\u0395": "e", "\u0396": "z",
  "\u0397": "h", "\u0399": "i", "\u039a": "k", "\u039c": "m",
  "\u039d": "n", "\u039f": "o", "\u03a1": "p", "\u03a4": "t",
  "\u03a7": "x", "\u03bf": "o", "\u03bd": "v", "\u03c1": "p",
  "\u03c4": "t", "\u03c7": "x", "\u03c5": "u"
}
const labelKey = (label) => [...label.normalize("NFKC")
  .replace(/[\u200c\u200d]/g, "")]
  .map((char) => LABEL_CONFUSABLES[char] ?? char).join("")
  .toLowerCase()

export function createAccountRegistry() {
  return parseAccountRegistry({ version: ACCOUNT_REGISTRY_VERSION, sites: {} })
}

function validateAccount(raw, siteId) {
  if (!plainObject(raw) || !exactKeys(raw, ACCOUNT_FIELDS)
    || Object.keys(raw).length !== ACCOUNT_FIELDS.length)
    invalidRegistry(`account on ${siteId} has unknown or missing fields`)
  if (!validProfileId(raw.id) || !validProfileId(raw.profileId))
    invalidRegistry(`account on ${siteId} has an invalid local identifier`)
  if (!Number.isInteger(raw.slot) || raw.slot < 1 || raw.slot > MAX_ACCOUNTS_PER_SITE)
    invalidRegistry(`account on ${siteId} has an invalid slot`)
  let label
  try { label = normalizeAccountLabel(raw.label) }
  catch { invalidRegistry(`account on ${siteId} has an invalid label`) }
  if (label !== raw.label) invalidRegistry(`account on ${siteId} label is not normalized`)
  if (typeof raw.enabled !== "boolean" || !ORIGINS.has(raw.origin))
    invalidRegistry(`account on ${siteId} has invalid state`)
  for (const field of ["createdAt", "updatedAt"])
    if (!Number.isInteger(raw[field]) || raw[field] < 0 || raw[field] > MAX_TIMESTAMP)
      invalidRegistry(`account on ${siteId} has an invalid timestamp`)
  if (raw.updatedAt < raw.createdAt)
    invalidRegistry(`account on ${siteId} timestamps are out of order`)
  return {
    id: raw.id, slot: raw.slot, label, enabled: raw.enabled,
    profileId: raw.profileId, origin: raw.origin,
    createdAt: raw.createdAt, updatedAt: raw.updatedAt
  }
}

/**
 * Strictly parse a registry object or JSON text into the canonical
 * frozen form (all eight sites present, accounts sorted by slot).
 * Unknown fields, duplicate ids/profiles/labels/slots, more than five
 * accounts per site and broken active-account invariants all fail
 * closed; nothing is repaired silently.
 */
export function parseAccountRegistry(input) {
  let data = input
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).length > MAX_ACCOUNT_REGISTRY_BYTES)
      invalidRegistry("registry is too large")
    // Duplicate keys (H20-11) would let a second "sites" value
    // silently replace the first under JSON.parse last-wins.
    if (hasDuplicateJsonKeys(input))
      invalidRegistry("registry has duplicate keys")
    try { data = JSON.parse(input) } catch { invalidRegistry("registry is not valid JSON") }
  }
  if (!plainObject(data) || !exactKeys(data, ["version", "sites"])
    || data.version !== ACCOUNT_REGISTRY_VERSION || !plainObject(data.sites))
    invalidRegistry("unsupported registry shape or version")
  for (const siteId of Object.keys(data.sites))
    if (!SITES.some((site) => site.id === siteId))
      invalidRegistry("registry names an unknown site")
  const sites = {}
  const seenIds = new Set(), seenProfiles = new Set()
  let total = 0
  for (const site of SITES) {
    const raw = Object.hasOwn(data.sites, site.id) ? data.sites[site.id] : null
    if (raw === null) { sites[site.id] = { activeAccountId: null, accounts: [] }; continue }
    if (!plainObject(raw) || !exactKeys(raw, ["activeAccountId", "accounts"])
      || !Array.isArray(raw.accounts) || raw.accounts.length > MAX_ACCOUNTS_PER_SITE
      || !(raw.activeAccountId === null || validProfileId(raw.activeAccountId)))
      invalidRegistry(`site ${site.id} has an invalid account list`)
    const accounts = raw.accounts.map((entry) => validateAccount(entry, site.id))
      .sort((a, b) => a.slot - b.slot)
    const slots = new Set(), labels = new Set()
    for (const account of accounts) {
      // An account id equal to any profile id (its own or another
      // account's, on any site) makes the two identifier spaces
      // collide: a selector naming one could be read as the other.
      if (slots.has(account.slot) || labels.has(labelKey(account.label))
        || seenIds.has(account.id) || seenProfiles.has(account.profileId)
        || seenProfiles.has(account.id) || seenIds.has(account.profileId)
        || account.id === account.profileId)
        invalidRegistry("duplicate account slot, label, id or profile")
      slots.add(account.slot); labels.add(labelKey(account.label))
      seenIds.add(account.id); seenProfiles.add(account.profileId)
    }
    total += accounts.length
    const active = accounts.find((account) => account.id === raw.activeAccountId) || null
    const anyEnabled = accounts.some((account) => account.enabled)
    if ((raw.activeAccountId !== null && (!active || !active.enabled))
      || (raw.activeAccountId === null && anyEnabled))
      invalidRegistry(`site ${site.id} active account invariant is broken`)
    sites[site.id] = { activeAccountId: raw.activeAccountId, accounts }
  }
  if (total > MAX_ACCOUNTS_TOTAL) invalidRegistry("too many accounts")
  const registry = { version: ACCOUNT_REGISTRY_VERSION, sites }
  for (const site of SITES) {
    for (const account of sites[site.id].accounts) Object.freeze(account)
    Object.freeze(sites[site.id].accounts)
    Object.freeze(sites[site.id])
  }
  Object.freeze(sites)
  return Object.freeze(registry)
}

/** Deterministic bounded serialization (canonical site/slot order). */
export function serializeAccountRegistry(registry) {
  const text = JSON.stringify(parseAccountRegistry(registry), null, 2) + "\n"
  if (new TextEncoder().encode(text).length > MAX_ACCOUNT_REGISTRY_BYTES)
    invalidRegistry("registry is too large")
  return text
}

// Mutable deep copy of a validated registry, for pure mutations.
const draft = (registry) => JSON.parse(serializeAccountRegistry(registry))
const commit = (data) => parseAccountRegistry(data)

function publicView(siteId, site, account, { includeProfileId = false } = {}) {
  if (!account) return null
  const view = {
    id: account.id, siteId, slot: account.slot, label: account.label,
    enabled: account.enabled, isActive: site.activeAccountId === account.id,
    origin: account.origin, createdAt: account.createdAt, updatedAt: account.updatedAt
  }
  if (includeProfileId) view.profileId = account.profileId
  return Object.freeze(view)
}
function siteState(registry, siteId) {
  siteById(siteId)
  return parseAccountRegistry(registry).sites[siteId]
}
function findAccount(registry, siteId, accountId) {
  const site = siteState(registry, siteId)
  const account = site.accounts.find((entry) => entry.id === accountId) || null
  if (!account) fail("ACCOUNT_NOT_FOUND", "no such account on this site")
  return { site, account }
}

export function listAccounts(registry, siteId, options = {}) {
  const site = siteState(registry, siteId)
  return Object.freeze(site.accounts.map((account) => publicView(siteId, site, account, options)))
}
export function getAccount(registry, siteId, accountId, options = {}) {
  const { site, account } = findAccount(registry, siteId, accountId)
  return publicView(siteId, site, account, options)
}
export function activeAccount(registry, siteId, options = {}) {
  const site = siteState(registry, siteId)
  return publicView(siteId, site,
    site.accounts.find((account) => account.id === site.activeAccountId) || null, options)
}
export function enabledAccounts(registry, siteId, options = {}) {
  const site = siteState(registry, siteId)
  return Object.freeze(site.accounts.filter((account) => account.enabled)
    .map((account) => publicView(siteId, site, account, options)))
}
/** Internal: the isolated profile reference for runtime use. Never log it. */
export function profileIdForAccount(registry, siteId, accountId) {
  return findAccount(registry, siteId, accountId).account.profileId
}
/** Resolve an account id, slot number or {slot} for routing. */
export function resolveAccount(registry, siteId, selector, { requireEnabled = true, includeProfileId = false } = {}) {
  const site = siteState(registry, siteId)
  let account = null
  if (typeof selector === "string")
    account = site.accounts.find((entry) => entry.id === selector) || null
  else if (Number.isInteger(selector))
    account = site.accounts.find((entry) => entry.slot === selector) || null
  else if (plainObject(selector) && exactKeys(selector, ["slot"])
    && Number.isInteger(selector.slot))
    account = site.accounts.find((entry) => entry.slot === selector.slot) || null
  if (!account) fail("ACCOUNT_NOT_FOUND", "no such account on this site")
  if (requireEnabled && !account.enabled)
    fail("ACCOUNT_DISABLED", "this account is disabled; enable it before use")
  return publicView(siteId, site, account, { includeProfileId })
}

function allAccounts(registry) {
  return SITES.flatMap((site) => registry.sites[site.id].accounts)
}
function freshIds(registry, { accountId, profileId, accountIdFactory, profileIdFactory }) {
  const ids = new Set(allAccounts(registry).map((account) => account.id))
  const profiles = new Set(allAccounts(registry).map((account) => account.profileId))
  const explicitAccount = accountId !== undefined
  const explicitProfile = profileId !== undefined
  for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
    const id = explicitAccount ? accountId
      : accountIdFactory ? accountIdFactory() : randomUUID()
    const profile = explicitProfile ? profileId
      : profileIdFactory ? profileIdFactory() : newProfileId()
    if (!validProfileId(id) || !validProfileId(profile)) {
      if (explicitAccount || explicitProfile || attempt === ID_ATTEMPTS - 1)
        fail("ACCOUNT_INVALID", "account/profile identifier is invalid")
      continue
    }
    // Cross-collision (P9): an account id equal to any profile
    // id (or vice versa, or its own profile) collapses the two
    // identifier spaces; generated values retry, explicit ones
    // refuse precisely instead of failing registry validation.
    if (ids.has(id) || profiles.has(id) || id === profile) {
      if (explicitAccount || attempt === ID_ATTEMPTS - 1)
        fail("ACCOUNT_ID_IN_USE", "account id already exists")
      continue
    }
    if (profiles.has(profile) || ids.has(profile)) {
      if (explicitProfile || attempt === ID_ATTEMPTS - 1)
        fail("ACCOUNT_PROFILE_IN_USE",
          "that browser profile already belongs to an account; profiles are never shared")
      continue
    }
    return { id, profileId: profile }
  }
  fail("ACCOUNT_INVALID", "could not allocate a unique account identifier")
}
function defaultLabel(site, slot) {
  const taken = new Set(site.accounts.map((account) => labelKey(account.label)))
  for (let suffix = 1; suffix <= MAX_ACCOUNTS_PER_SITE + 1; suffix++) {
    const label = suffix === 1 ? `Account ${slot}` : `Account ${slot} (${suffix})`
    if (!taken.has(labelKey(label))) return label
  }
  fail("ACCOUNT_LABEL_IN_USE", "no default label available")
}

/**
 * Add an account slot with a fresh isolated profile reference. The
 * profile directory itself is created lazily by
 * ensureAccountProfilePath / the runtime, exactly like a first
 * single-profile connection. Returns {registry, account} with a
 * public (profile-free) account view.
 */
export function addAccount(registry, siteId, options = {}) {
  siteById(siteId)
  const current = parseAccountRegistry(registry)
  const site = current.sites[siteId]
  if (site.accounts.length >= MAX_ACCOUNTS_PER_SITE)
    fail("ACCOUNT_LIMIT_REACHED",
      `at most ${MAX_ACCOUNTS_PER_SITE} accounts per site; remove one first`)
  const enabled = options.enabled === undefined ? true : options.enabled
  if (typeof enabled !== "boolean") fail("ACCOUNT_INVALID", "enabled must be boolean")
  const usedSlots = new Set(site.accounts.map((account) => account.slot))
  const slot = [1, 2, 3, 4, 5].find((candidate) => !usedSlots.has(candidate))
  const label = options.label === undefined
    ? defaultLabel(site, slot) : normalizeAccountLabel(options.label)
  if (site.accounts.some((account) => labelKey(account.label) === labelKey(label)))
    fail("ACCOUNT_LABEL_IN_USE", "another account on this site already uses that label")
  const { id, profileId } = freshIds(current, options)
  const now = resolveNow(options.now)
  const data = draft(current)
  data.sites[siteId].accounts.push({
    id, slot, label, enabled, profileId, origin: "created",
    createdAt: now, updatedAt: now
  })
  if (enabled && data.sites[siteId].activeAccountId === null)
    data.sites[siteId].activeAccountId = id
  const next = commit(data)
  return Object.freeze({ registry: next, account: getAccount(next, siteId, id) })
}

export function renameAccount(registry, siteId, accountId, label, options = {}) {
  const { account } = findAccount(registry, siteId, accountId)
  const normalized = normalizeAccountLabel(label)
  const site = siteState(registry, siteId)
  if (site.accounts.some((entry) => entry.id !== accountId
    && labelKey(entry.label) === labelKey(normalized)))
    fail("ACCOUNT_LABEL_IN_USE", "another account on this site already uses that label")
  const data = draft(registry)
  const target = data.sites[siteId].accounts.find((entry) => entry.id === accountId)
  target.label = normalized
  target.updatedAt = Math.max(account.updatedAt, resolveNow(options.now))
  const next = commit(data)
  return Object.freeze({ registry: next, account: getAccount(next, siteId, accountId) })
}

export function setAccountEnabled(registry, siteId, accountId, enabled, options = {}) {
  const { account } = findAccount(registry, siteId, accountId)
  if (typeof enabled !== "boolean") fail("ACCOUNT_INVALID", "enabled must be boolean")
  const data = draft(registry)
  const site = data.sites[siteId]
  const target = site.accounts.find((entry) => entry.id === accountId)
  target.enabled = enabled
  target.updatedAt = Math.max(account.updatedAt, resolveNow(options.now))
  if (!enabled && site.activeAccountId === accountId) {
    const promoted = site.accounts
      .filter((entry) => entry.enabled).sort((a, b) => a.slot - b.slot)[0]
    site.activeAccountId = promoted ? promoted.id : null
  }
  if (enabled && site.activeAccountId === null) site.activeAccountId = accountId
  const next = commit(data)
  return Object.freeze({ registry: next, account: getAccount(next, siteId, accountId) })
}

export function setActiveAccount(registry, siteId, accountId, options = {}) {
  const { account } = findAccount(registry, siteId, accountId)
  if (!account.enabled)
    fail("ACCOUNT_DISABLED", "a disabled account cannot become active; enable it first")
  const data = draft(registry)
  data.sites[siteId].activeAccountId = accountId
  const target = data.sites[siteId].accounts.find((entry) => entry.id === accountId)
  target.updatedAt = Math.max(account.updatedAt, resolveNow(options.now))
  const next = commit(data)
  return Object.freeze({ registry: next, account: getAccount(next, siteId, accountId) })
}

function accountInUse(inUse, siteId, account) {
  if (inUse === undefined || inUse === null || inUse === false) return false
  if (inUse === true) return true
  if (typeof inUse === "function") return Boolean(inUse(account))
  if (inUse instanceof Set || Array.isArray(inUse)) {
    const set = inUse instanceof Set ? inUse : new Set(inUse)
    return set.has(account.id) || set.has(`${siteId}:${account.id}`)
  }
  if (typeof inUse.isInUse === "function")
    return Boolean(inUse.isInUse(siteId, account.id))
  fail("ACCOUNT_INVALID", "inUse must be a boolean, id set, predicate or leases")
}

/**
 * Remove a slot. Refuses the active account and in-use accounts, and
 * requires an explicit profileDisposition: "retain" leaves the
 * profile directory untouched (returned as retainedProfile for the
 * caller to surface/record); "delete" returns a deletionIntent that
 * the store executes after the registry commit. This pure function
 * itself never touches the filesystem.
 */
export function removeAccount(registry, siteId, accountId, options = {}) {
  const { site, account } = findAccount(registry, siteId, accountId)
  if (options.profileDisposition !== "retain" && options.profileDisposition !== "delete")
    fail("ACCOUNT_PROFILE_DISPOSITION_REQUIRED",
      "choose explicitly whether the isolated profile is retained or deleted")
  if (site.activeAccountId === accountId)
    fail("ACCOUNT_ACTIVE",
      "the active account cannot be removed; switch active account or disable it first")
  if (accountInUse(options.inUse, siteId, account))
    fail("ACCOUNT_IN_USE", "this account is in use; let its work finish first")
  const data = draft(registry)
  data.sites[siteId].accounts =
    data.sites[siteId].accounts.filter((entry) => entry.id !== accountId)
  const next = commit(data)
  const profile = Object.freeze({ siteId, profileId: account.profileId })
  return Object.freeze({
    registry: next,
    removed: publicView(siteId, site, account),
    profileDisposition: options.profileDisposition,
    deletionIntent: options.profileDisposition === "delete" ? profile : null,
    retainedProfile: options.profileDisposition === "retain" ? profile : null
  })
}

/**
 * Merge a legacy single-profile connections map ({siteId: profileId})
 * into a registry. Each existing profile becomes the next free slot
 * (slot 1 on an empty site) with its profileId unchanged — the same
 * directory, in place, no copying. Already-registered profiles are
 * skipped (idempotent); a profile registered under another site, a
 * duplicate inside the map, or a full site fails the whole merge
 * atomically. Returns {registry, migrated: [siteId...]}.
 */
export function mergeLegacyConnections(registry, connections, options = {}) {
  if (!plainObject(connections)) invalidRegistry("legacy connections must be an object")
  const current = parseAccountRegistry(registry)
  const entries = []
  for (const [siteId, profileId] of Object.entries(connections)) {
    siteById(siteId) // UNKNOWN_SITE for anything outside the eight
    if (!validProfileId(profileId)) invalidRegistry("legacy profile reference is invalid")
    entries.push({ siteId, profileId })
  }
  entries.sort((a, b) =>
    SITES.findIndex((s) => s.id === a.siteId) - SITES.findIndex((s) => s.id === b.siteId))
  const ownerByProfile = new Map()
  for (const site of SITES)
    for (const account of current.sites[site.id].accounts)
      ownerByProfile.set(account.profileId, site.id)
  const planned = []
  const plannedProfiles = new Set()
  for (const entry of entries) {
    const owner = ownerByProfile.get(entry.profileId)
    if (owner === entry.siteId) continue // already migrated
    if (owner !== undefined || plannedProfiles.has(entry.profileId))
      fail("ACCOUNT_PROFILE_IN_USE",
        "that browser profile already belongs to an account; profiles are never shared")
    plannedProfiles.add(entry.profileId)
    planned.push(entry)
  }
  for (const entry of planned)
    if (current.sites[entry.siteId].accounts.length >= MAX_ACCOUNTS_PER_SITE)
      fail("ACCOUNT_LIMIT_REACHED",
        `at most ${MAX_ACCOUNTS_PER_SITE} accounts per site; remove one first`)
  if (!planned.length)
    return Object.freeze({ registry: current, migrated: Object.freeze([]) })
  const now = resolveNow(options.now)
  const data = draft(current)
  let working = current
  for (const entry of planned) {
    const site = data.sites[entry.siteId]
    const usedSlots = new Set(site.accounts.map((account) => account.slot))
    const slot = [1, 2, 3, 4, 5].find((candidate) => !usedSlots.has(candidate))
    const { id } = freshIds(working, {
      accountIdFactory: options.accountIdFactory,
      profileId: entry.profileId
    })
    const account = {
      id, slot, label: defaultLabel(site, slot), enabled: true,
      profileId: entry.profileId, origin: "migrated",
      createdAt: now, updatedAt: now
    }
    site.accounts.push(account)
    if (site.activeAccountId === null) site.activeAccountId = id
    working = commit(data)
  }
  return Object.freeze({
    registry: working,
    migrated: Object.freeze(planned.map((entry) => entry.siteId))
  })
}
export function migrateLegacyConnections(connections, options = {}) {
  return mergeLegacyConnections(createAccountRegistry(), connections, options)
}

/** Pure profile-directory derivation: <root>/<siteId>/<profileId>. */
export function accountProfileDir(root, siteId, account) {
  siteById(siteId)
  if (typeof root !== "string" || !root || !plainObject(account)
    || !validProfileId(account.profileId))
    invalidRegistry("account profile reference is invalid")
  return join(resolve(root), siteId, account.profileId)
}
/**
 * Verified private profile path for an account (0700, symlink and
 * owner checks from profiles.mjs). Creates the directory lazily;
 * existing contents (the signed-in session) are preserved as-is.
 */
export async function ensureAccountProfilePath(siteId, account, { root = profileRoot(), create = true } = {}) {
  siteById(siteId)
  if (!plainObject(account) || !validProfileId(account.profileId))
    invalidRegistry("account profile reference is invalid")
  return profilePath(siteId, account.profileId, { root, create })
}

/**
 * In-process in-use leases. Hold one for the whole discovery/turn on
 * an account; removal consults isInUse. Bounded per account and in
 * total so a leaked acquire loop cannot grow memory without limit.
 */
export class AccountLeases {
  #counts = new Map()
  #total = 0
  // Removal tombstones (cycle 49 H47-2): once a removal begins, no
  // new lease may start on that account — a caller resolving from a
  // stale registry snapshot while the slot/profile is being deleted
  // must fail closed instead of running work on a removed account.
  // "removing" rolls back if the removal is refused; "removed" is
  // permanent for this process (account IDs are never reused).
  // Bounded: oldest committed tombstones evict past the cap; by then
  // no live snapshot can still name that long-removed account.
  #removed = new Map()
  #key(siteId, accountId) {
    siteById(siteId)
    if (!validProfileId(accountId)) fail("ACCOUNT_INVALID", "account id is invalid")
    return `${siteId}\0${accountId}`
  }
  /**
   * Begin removing an account: refuses ACCOUNT_IN_USE while work
   * holds a lease, ACCOUNT_REMOVED if a removal already began or
   * committed. On success new leases refuse ACCOUNT_REMOVED until
   * rollback() (removal refused; account usable again) or commit()
   * (removal committed; tombstone stays). Both are idempotent.
   */
  beginRemoval(siteId, accountId) {
    const key = this.#key(siteId, accountId)
    if (this.#removed.has(key)) throw accountRemovedError()
    if ((this.#counts.get(key) || 0) > 0)
      fail("ACCOUNT_IN_USE", "this account is in use; let its work finish first")
    this.#removed.set(key, "removing")
    let settled = false
    return Object.freeze({
      commit: () => {
        if (settled) return
        settled = true
        this.#removed.set(key, "removed")
        while (this.#removed.size > 8192) {
          const oldest = [...this.#removed.entries()]
            .find(([, state]) => state === "removed")
          if (!oldest) break
          this.#removed.delete(oldest[0])
        }
      },
      rollback: () => {
        if (settled) return
        settled = true
        if (this.#removed.get(key) === "removing")
          this.#removed.delete(key)
      }
    })
  }
  acquire(siteId, accountId) {
    const key = this.#key(siteId, accountId)
    if (this.#removed.has(key)) throw accountRemovedError()
    const count = this.#counts.get(key) || 0
    if (count >= MAX_ACCOUNT_LEASES_PER_ACCOUNT || this.#total >= MAX_ACCOUNT_LEASES_TOTAL)
      fail("ACCOUNT_LEASE_LIMIT", "too much concurrent work on this account")
    this.#counts.set(key, count + 1)
    this.#total++
    let released = false
    return Object.freeze({
      siteId, accountId,
      release: () => {
        if (released) return
        released = true
        const remaining = (this.#counts.get(key) || 1) - 1
        if (remaining > 0) this.#counts.set(key, remaining)
        else this.#counts.delete(key)
        this.#total--
      }
    })
  }
  count(siteId, accountId) { return this.#counts.get(this.#key(siteId, accountId)) || 0 }
  isInUse(siteId, accountId) { return this.count(siteId, accountId) > 0 }
  isRemoved(siteId, accountId) {
    return this.#removed.has(this.#key(siteId, accountId))
  }
  snapshot() {
    return Object.freeze([...this.#counts.entries()]
      .map(([key, count]) => {
        const [siteId, accountId] = key.split("\0")
        return Object.freeze({ siteId, accountId, count })
      })
      .sort((a, b) => a.siteId.localeCompare(b.siteId) || a.accountId.localeCompare(b.accountId)))
  }
}

export function accountRegistryFile(env = process.env) {
  return join(configDir(env), "accounts.json")
}

// Same-process mutations queue per registry file instead of
// failing BUSY against each other (parallel flows adding accounts
// for different sites lost all but one write). Cross-process
// contention still fails closed as BUSY; callers retry explicitly.
// A mutator re-entering the same registry fails precisely instead
// of deadlocking on its own queue slot.
const registryQueues = new Map()
const registryContext = new AsyncLocalStorage()
function serializedRegistry(file, operation) {
  const key = resolve(file)
  if (registryContext.getStore()?.has(key))
    return Promise.reject(new AccountError("ACCOUNT_REGISTRY_BUSY",
      "a registry mutation cannot re-enter the same registry; retry"))
  const entry = registryQueues.get(key) ?? { tail: Promise.resolve(), depth: 0 }
  if (entry.depth >= 64)
    return Promise.reject(new AccountError("ACCOUNT_REGISTRY_BUSY",
      "too many registry mutations are already queued; retry"))
  entry.depth++
  const run = entry.tail.catch(() => {}).then(() => {
    const held = new Set(registryContext.getStore() ?? [])
    held.add(key)
    return registryContext.run(held, operation)
  })
  entry.tail = run
  registryQueues.set(key, entry)
  const drained = () => {
    entry.depth--
    if (entry.depth === 0 && registryQueues.get(key) === entry)
      registryQueues.delete(key)
  }
  run.then(drained, drained)
  return run
}
// Exact lock errors (cycle 74 H73-4): code plus innerStage/nextStep
// naming why the registry lock blocked the write and what to do.
// The shared acquisition in file-lock.mjs never creates an
// empty/corrupt lock and reclaims a stranded one only past the
// hard-stale bound; live/younger locks stay fail-closed.
function registryLockError(kind, innerStage, detail, nextStep) {
  const error = new AccountError(kind === "busy"
    ? "ACCOUNT_REGISTRY_BUSY" : "ACCOUNT_REGISTRY_UNAVAILABLE", detail)
  error.innerStage = innerStage
  error.nextStep = nextStep
  return error
}
const acquireRegistryLock = (file) =>
  acquireFileLock(file, fs, registryLockError)
/**
 * Durable registry store: atomic locked writes (0600 file), bounded
 * trust-checked reads, corrupt files refused and never overwritten.
 * A committed write is never reported as failed merely because lock
 * cleanup failed (cleanupPending is reported instead), mirroring
 * connection-store.mjs.
 */
export class AccountRegistryStore {
  constructor({ file = accountRegistryFile(), now, accountIdFactory,
    profileIdFactory, leases = null, removeProfile: removeProfileFn = null,
    profileRoot: root = undefined } = {}) {
    if (typeof file !== "string" || !file) fail("ACCOUNT_INVALID", "registry file is required")
    this.file = file
    this.now = now
    this.accountIdFactory = accountIdFactory
    this.profileIdFactory = profileIdFactory
    this.leases = leases
    this.profileRoot = root
    this.removeProfileFn = removeProfileFn || (async (siteId, profileId) => {
      if (root === undefined) return removeProfile(siteId, profileId)
      // Custom root: same verified-path discipline, then remove only
      // that account's own directory. A missing profile is removed.
      let target
      try { target = await profilePath(siteId, profileId, { root, create: false }) }
      catch (error) { if (error?.code === "ENOENT") return; throw error }
      await fs.rm(target, { recursive: true, force: true })
    })
  }
  #read() {
    let text
    try {
      text = readBoundedLocalText(this.file, MAX_ACCOUNT_REGISTRY_BYTES, {
        unreadable: "ACCOUNT_REGISTRY_UNREADABLE",
        tooLarge: "ACCOUNT_INVALID_REGISTRY",
        untrusted: "ACCOUNT_REGISTRY_UNTRUSTED"
      })
    } catch (error) {
      const code = String(error?.message || "").split(":")[0]
      if (/^ACCOUNT_[A-Z_]+$/.test(code)) fail(code, "account registry could not be read safely")
      throw error
    }
    return text === null ? null : parseAccountRegistry(text)
  }
  async load() { return this.#read() ?? createAccountRegistry() }
  /**
   * The registry when a registry file exists, or null on a
   * legacy-only install (no file yet). Callers that must tell
   * "no registry" apart from "registry exists but this site has no
   * slot 1" use this; load() alone cannot, because it returns an
   * empty registry for a missing file. A corrupt/untrusted file
   * still refuses with its precise code.
   */
  async loadIfExists() { return this.#read() }
  /**
   * Locked read-modify-write. `update(registry)` returns either a new
   * registry or {registry, ...result}; unchanged registries are not
   * rewritten (persisted:false). Result gains {registry, persisted,
   * cleanupPending}.
   */
  // `guard(stage)` (H51-6) is the caller's liveness check
  // (cancelled/disposed): it runs inside the registry lock before
  // the update is computed and again before the durable write, so
  // an operation cancelled or a harness disposed while queued on
  // the lock or loading refuses before any commit, never executes
  // and reports success. The rename below is the commit point.
  async mutate(update, guard = null, beforeCommit = null) {
    return serializedRegistry(this.file,
      () => this.#mutateLocked(update, guard, beforeCommit))
  }
  async #mutateLocked(update, guard = null, beforeCommit = null) {
    const dir = dirname(this.file)
    // Symlinked immediate parent (P8): creating the leaf through
    // it would write the registry wherever the link points, and
    // the leaf check below would pass on the target. Refuse
    // before creating anything. Deeper ancestors are the owner's
    // layout (a symlinked home stays legitimate).
    const parentStat = await fs.lstat(dirname(dir)).catch(() => null)
    if (parentStat?.isSymbolicLink())
      fail("ACCOUNT_REGISTRY_UNTRUSTED", "account registry parent directory is a symlink; nothing was written")
    try { await fs.mkdir(dir, { recursive: true, mode: 0o700 }) }
    catch { fail("ACCOUNT_REGISTRY_UNAVAILABLE", "check local directory permissions and disk space") }
    const dirStat = await fs.lstat(dir).catch(() => null)
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()
      || localFileTrustIssues({ dir: dirStat }).some(trustIssueRefuses))
      fail("ACCOUNT_REGISTRY_UNTRUSTED", "account registry directory is a symlink, owned by another user, or world-writable; nothing was written")
    const lock = await acquireRegistryLock(this.file)
    const temporary = `${this.file}.${randomUUID()}.tmp`
    let result, persisted = false, cleanupPending = false, committed = false
    try {
      guard?.("account-registry-precommit")
      const current = this.#read() ?? createAccountRegistry()
      // Cross-process revalidation inside the lock (P6): the
      // caller's durable-work guard ran before queueing; re-run
      // it against the locked current registry so work that
      // appeared while this mutation waited still refuses it.
      if (beforeCommit) await beforeCommit(current)
      guard?.("account-registry-precommit")
      const outcome = await update(current)
      const next = parseAccountRegistry(outcome?.registry ?? outcome)
      result = outcome && typeof outcome === "object" && "registry" in outcome
        ? { ...outcome } : {}
      if (serializeAccountRegistry(next) !== serializeAccountRegistry(current)) {
        guard?.("account-registry-precommit")
        await fs.writeFile(temporary, serializeAccountRegistry(next),
          { flag: "wx", mode: 0o600 })
        try {
          const handle = await fs.open(temporary, "r")
          try { await handle.sync?.() } finally { await handle.close() }
        } catch {}
        // H77-6 commit boundary: re-check the guard (abort signal
        // composed in by the store methods) immediately before the
        // rename, the commit point. An abort that landed while the
        // temporary file was written/fsynced refuses here, the
        // temporary file is unlinked in finally, and the registry
        // on disk is byte-identical: a cancelled operation mutates
        // nothing.
        guard?.("account-registry-precommit")
        await renameAtomic(temporary, this.file, { renameImpl: fs.rename })
        committed = true
        persisted = true
        try {
          const handle = await fs.open(dir, "r")
          try { await handle.sync?.() } finally { await handle.close() }
        } catch {}
      }
      result.registry = next
    } catch (error) {
      if (error instanceof AccountError
        || /^ACCOUNT_[A-Z_]+$/.test(error?.code ?? "")
        || error?.message?.startsWith("UNKNOWN_SITE"))
        throw error
      if (committed) throw error // unreachable in practice; never mask a commit
      fail("ACCOUNT_REGISTRY_UNAVAILABLE", "check local directory permissions and disk space")
    } finally {
      try { await fs.unlink(temporary) }
      catch (error) { if (error.code !== "ENOENT") cleanupPending = true }
      if (await releaseFileLock(this.file, fs, lock)) cleanupPending = true
    }
    return Object.freeze({ ...result, persisted, cleanupPending })
  }
  #options(extra = {}) {
    return {
      now: this.now, accountIdFactory: this.accountIdFactory,
      profileIdFactory: this.profileIdFactory, ...extra
    }
  }
  async initializeFromLegacy(connections, guard = null) {
    guard?.("account-legacy-merge-precommit")
    return this.mutate((registry) =>
      mergeLegacyConnections(registry, connections, this.#options()), guard)
  }
  async add(siteId, options = {}) {
    const { signal, guard, profileRoot: rootOverride, ...rest } = options
    throwIfAccountOperationAborted(signal, "account-add-precommit")
    guard?.("account-add-precommit")
    // Explicit identifier reuse must never resurrect a removed
    // account's retained session (H20-9): a caller-supplied
    // profileId whose directory already exists on disk, or an
    // accountId this process already removed, refuses exactly.
    // Generated identifiers are fresh UUIDs and skip this check;
    // legacy migration (initializeFromLegacy) is the one path
    // that legitimately adopts an existing profile in place.
    if (rest.accountId !== undefined && this.leases
      && typeof this.leases.isRemoved === "function"
      && validProfileId(rest.accountId)
      && this.leases.isRemoved(siteId, rest.accountId))
      throw accountRemovedError()
    if (rest.profileId !== undefined && validProfileId(rest.profileId)) {
      const root = rootOverride ?? this.profileRoot ?? profileRoot()
      const existing = await fs.lstat(
        join(resolve(root), siteId, rest.profileId)).catch(() => null)
      if (existing)
        fail("ACCOUNT_PROFILE_IN_USE",
          "that browser profile already exists on this machine; a retained or removed account profile is never reused by a new account")
    }
    return this.mutate((registry) =>
      addAccount(registry, siteId, this.#options(rest)),
      composeAccountGuard(signal, guard, "account-add-precommit"))
  }
  async rename(siteId, accountId, label, options = {}) {
    throwIfAccountOperationAborted(options.signal, "account-rename-precommit")
    options.guard?.("account-rename-precommit")
    return this.mutate((registry) =>
      renameAccount(registry, siteId, accountId, label, this.#options()),
      composeAccountGuard(options.signal, options.guard,
        "account-rename-precommit"))
  }
  async setEnabled(siteId, accountId, enabled, options = {}) {
    throwIfAccountOperationAborted(options.signal,
      "account-set-enabled-precommit")
    options.guard?.("account-set-enabled-precommit")
    return this.mutate((registry) =>
      setAccountEnabled(registry, siteId, accountId, enabled, this.#options()),
      composeAccountGuard(options.signal, options.guard,
        "account-set-enabled-precommit"),
      options.beforeCommit ?? null)
  }
  async setActive(siteId, accountId, options = {}) {
    throwIfAccountOperationAborted(options.signal,
      "account-set-active-precommit")
    options.guard?.("account-set-active-precommit")
    return this.mutate((registry) =>
      setActiveAccount(registry, siteId, accountId, this.#options()),
      composeAccountGuard(options.signal, options.guard,
        "account-set-active-precommit"),
      options.beforeCommit ?? null)
  }
  /**
   * Remove a slot durably. Explicit "delete" runs the profile deleter
   * only after the registry commit; its failure is reported as
   * profileDeletionFailed with the retainedProfile reference (the
   * slot stays removed, the directory stays for manual cleanup),
   * never as a misleading failed removal and never with raw detail.
   */
  async remove(siteId, accountId, options = {}) {
    const inUse = options.inUse === undefined ? this.leases : options.inUse
    // H48-1: an abort landing before the destructive commit (while
    // queued here or in the registry queue) cancels the removal;
    // it must never delete and never report success.
    throwIfAccountOperationAborted(options.signal, "account-remove-precommit")
    options.guard?.("account-remove-precommit")
    // H47-2: tombstone first, so no lease/work can start on this
    // account from a stale snapshot while removal commits and the
    // profile deletes. A refused removal rolls the tombstone back.
    const removal = inUse && typeof inUse.beginRemoval === "function"
      ? inUse.beginRemoval(siteId, accountId) : null
    let result
    try {
      result = await this.mutate((registry) => {
        throwIfAccountOperationAborted(options.signal,
          "account-remove-precommit")
        return removeAccount(registry, siteId, accountId,
          { ...options, inUse })
      }, composeAccountGuard(options.signal, options.guard,
        "account-remove-precommit"), options.beforeCommit ?? null)
    } catch (error) {
      removal?.rollback()
      throw error
    }
    removal?.commit()
    if (!result.deletionIntent)
      return Object.freeze({ ...result, profileDeleted: false, profileDeletionFailed: false })
    // H77-6: re-check abort/liveness immediately before the
    // destructive profile deletion, a second commit boundary
    // after the registry rename. A cancellation landing after
    // the slot removal committed must not go on to delete the
    // profile: the slot stays removed (that commit is not
    // disguised), the profile is retained exactly, and the
    // result names the stage and next step instead of claiming
    // the profile was deleted.
    try {
      throwIfAccountOperationAborted(options.signal,
        "account-remove-profile-precommit")
      options.guard?.("account-remove-profile-precommit")
    } catch (error) {
      return Object.freeze({
        ...result, deletionIntent: null,
        retainedProfile: result.deletionIntent,
        profileDeleted: false, profileDeletionFailed: true,
        profileDeletionAborted: true,
        innerStage: typeof error?.innerStage === "string"
          ? error.innerStage : "account-remove-profile-precommit",
        nextStep: "the account slot was removed but the operation was cancelled before its isolated profile was deleted, so the profile was retained untouched; close any browser using it and remove the profile manually, or send a new deliberate request. It is never reused by a new account"
      })
    }
    try {
      await (options.removeProfileFn ?? this.removeProfileFn)(
        siteId, result.deletionIntent.profileId)
      return Object.freeze({
        ...result, deletionIntent: null, retainedProfile: null,
        profileDeleted: true, profileDeletionFailed: false
      })
    } catch {
      return Object.freeze({
        ...result, deletionIntent: null,
        retainedProfile: result.deletionIntent,
        profileDeleted: false, profileDeletionFailed: true
      })
    }
  }
}
