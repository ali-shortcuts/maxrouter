// Account management actions shared by the CLI (`maxrouter
// accounts …`, `maxrouter connect <site> --account …`) and the MCP
// `maxrouter_accounts` tool. One service, one set of guards:
//
// - Every action first merges the legacy connections map into the
//   durable registry in place (Account 1 keeps its profile), so
//   adding an account works on a legacy-only install and the new
//   account takes the next slot. At most five accounts per site;
//   the sixth is refused by the registry (ACCOUNT_LIMIT_REACHED).
// - Selectors are the stable account ID or the slot number (1-5).
//   Labels, emails and profile references are never selectors.
// - Public views carry accountId/label/slot/enabled/active/state
//   and the provider route — never a profileId, profile path,
//   email or cookie. The CLI additionally hides the account ID.
// - Removal requires an explicit confirmation AND an explicit
//   profile disposition; a profile is deleted only on "delete".
//   The active account and an in-use account (held lease) refuse.
//   Removing the migrated account also forgets the legacy
//   connection pointer so it cannot resurrect on the next merge,
//   and removing any account clears a preserved mapping-profile
//   marker naming its profile so an unbound Connect cannot
//   resurrect a retained removed profile.
// - Connect never launches anything here: it resolves the exact
//   bound target for the CLI/host authorize flow, or returns the
//   exact next step for interactive surfaces (MCP). No silent
//   failover, no account creation on a website, no cookie handling.
import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { SITES, siteById, failClosedSiteDetail } from "./sites.mjs"
import {
  AccountRegistryStore, listAccounts, profileIdForAccount,
  throwIfAccountOperationAborted
} from "./accounts.mjs"
import { hostAccountNaming, sanitizeAccountLabel } from "../doctor.mjs"
import {
  profilePath, profileRoot, validProfileId, clearPreservedMappingProfileIf
} from "./profiles.mjs"
import { CheckpointStore, profileHashOf } from "./checkpoint.mjs"
import { optionsForSite } from "./config.mjs"

const fail = (code, detail) => {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  error.code = code
  return error
}
export const ACCOUNT_CONNECT_METHODS = Object.freeze(
  ["browser", "google", "cookies", "cookie-paste"])

/** Exact CLI command to connect one account (slot selector). */
export function accountConnectCommand(siteId, slot, method = "browser") {
  siteById(siteId)
  if (!Number.isInteger(slot) || slot < 1 || slot > 5)
    throw fail("BROWSER_ACCOUNT_INVALID", "account slot must be 1-5")
  if (!ACCOUNT_CONNECT_METHODS.includes(method))
    throw fail("BROWSER_ACCOUNT_INVALID", "unknown connect method")
  const flag = method === "google" ? " --google"
    : method === "cookies" || method === "cookie-paste" ? " --cookies" : ""
  return `maxrouter connect ${siteId} --account ${slot}${flag}`
}

export class AccountManagement {
  constructor({
    store = new AccountRegistryStore(),
    connections = () => ({}),
    forgetConnection = null,
    connectedFor = null,
    profileRoot: root = undefined,
    checkpointStore = null
  } = {}) {
    if (!store || typeof store.load !== "function"
      || typeof store.initializeFromLegacy !== "function")
      throw fail("BROWSER_ACCOUNT_INVALID", "account management needs the durable registry store")
    if (typeof connections !== "function")
      throw fail("BROWSER_ACCOUNT_INVALID", "connections must be a function")
    this.store = store
    this.connections = connections
    this.forgetConnection = forgetConnection
    this.connectedFor = connectedFor
    this.profileRoot = root
    this.checkpointStore = checkpointStore
      ?? new CheckpointStore({ root: root ?? profileRoot() })
    // Explicit profile deletion must use the same root the
    // connected-state check reads, with the verified-path
    // discipline (symlink/owner refusal) before any removal.
    // H20-7: never mutate the caller's store to do it — a store
    // shared with another surface would silently inherit this
    // root/deleter. The deleter is passed per removal instead.
    this.removeProfileFn = root === undefined ? null
      : async (siteId, profileId) => {
        let target
        try { target = await profilePath(siteId, profileId, { root, create: false }) }
        catch (error) { if (error?.code === "ENOENT") return; throw error }
        await rm(target, { recursive: true, force: true })
      }
  }
  // Merge legacy in place, then return the current registry. A
  // corrupt registry refuses here and is never overwritten. The
  // merge itself writes, so the caller's liveness guard (H51-6:
  // cancelled/disposed) is checked before it and inside its
  // commit: a dead operation must not even migrate the registry.
  async #registry(options = {}) {
    throwIfAccountOperationAborted(options.signal,
      "account-legacy-merge-precommit")
    options.guard?.("account-legacy-merge-precommit")
    const { registry } = await this.store.initializeFromLegacy(
      this.connections(), options.guard ?? null)
    return registry
  }
  // Cross-process durable-work guard: leases are process-local, so
  // CLI/MCP/another host must also refuse to disable, switch away
  // from, or remove an account whose profile carries awaiting,
  // paused or reconciliation-required checkpoint work. Corrupt
  // checkpoint evidence is site-wide busy (its profile is unknown).
  async #assertNoDurableWork(siteId, profileId, action) {
    let entries
    try { entries = await this.checkpointStore.list(siteId) }
    catch {
      throw fail("ACCOUNT_IN_USE",
        `durable work for ${siteId} could not be verified; ${action} was refused and nothing changed`)
    }
    const superseded = new Set(entries
      .filter((entry) => !entry.corrupt && entry.parentCheckpointId)
      .map((entry) => entry.parentCheckpointId))
    const hash = profileHashOf(siteId, profileId)
    const blocking = entries.some((entry) => {
      if (entry.corrupt) return true
      if (superseded.has(entry.checkpointId) || entry.profileHash !== hash)
        return false
      if (entry.expired && !entry.requiresReconciliation) return false
      return entry.requiresReconciliation || entry.hasPendingToolCall
        || ["preflight", "dispatch-pending", "dispatched-uncertain",
          "awaiting-tool-result", "paused-challenge", "paused-login",
          "paused-terms"].includes(entry.phase)
    })
    if (blocking)
      throw fail("ACCOUNT_IN_USE",
        `this account has live, paused or uncertain work on ${siteId}; reconcile or finish it on this account first — ${action} was refused and nothing was moved to another account`)
  }
  #state(siteId, account, profileId) {
    if (!account.enabled) return "disabled"
    if (this.connectedFor)
      return this.connectedFor(siteId, account) ? "connected" : "not-connected"
    if (this.connections()[siteId] === profileId) return "connected"
    try {
      // A profile directory alone proves nothing about sign-in
      // (P11): it is created before sign-in and survives a
      // failed one. Report "unknown", never "connected".
      return existsSync(join(this.profileRoot ?? profileRoot(), siteId, profileId))
        ? "unknown" : "not-connected"
    } catch { return "not-connected" }
  }
  #view(registry, siteId, account) {
    const site = siteById(siteId)
    const naming = hostAccountNaming({ site: siteId, siteLabel: site.label, account })
    return {
      accountId: account.id,
      label: sanitizeAccountLabel(account.label, account.slot),
      slot: account.slot,
      enabled: account.enabled,
      active: account.isActive,
      state: this.#state(siteId, account,
        profileIdForAccount(registry, siteId, account.id)),
      providerRoute: naming.providerRoute,
      displayName: naming.displayName
    }
  }
  #views(registry, siteId) {
    return listAccounts(registry, siteId)
      .map((account) => this.#view(registry, siteId, account))
  }
  // Resolve a selector (stable account ID or slot) to one account
  // view + internal profile reference. Never guesses.
  #resolve(registry, siteId, selector) {
    siteById(siteId)
    const accounts = listAccounts(registry, siteId)
    let account = null
    if (Number.isInteger(selector) || (typeof selector === "string" && /^[1-5]$/.test(selector)))
      account = accounts.find((entry) => entry.slot === Number(selector)) ?? null
    else if (typeof selector === "string" && validProfileId(selector))
      account = accounts.find((entry) => entry.id === selector) ?? null
    else
      throw fail("BROWSER_ACCOUNT_INVALID",
        "account must be the stable account ID or slot number, never a label, email or profile reference")
    if (!account)
      throw fail("ACCOUNT_NOT_FOUND", `no such account on ${siteId}; list accounts first`)
    return {
      account,
      view: this.#view(registry, siteId, account),
      profileId: profileIdForAccount(registry, siteId, account.id)
    }
  }
  async list(siteId = null, options = {}) {
    const registry = await this.#registry(options)
    const sites = siteId === null || siteId === undefined
      ? SITES.map((site) => site.id) : [siteById(siteId).id]
    return {
      registry,
      sites: sites.map((id) => ({
        siteId: id, siteLabel: siteById(id).label,
        accounts: this.#views(registry, id)
      }))
    }
  }
  async add(siteId, { label = undefined, enabled = undefined,
    signal = undefined, guard = undefined } = {}) {
    siteById(siteId)
    throwIfAccountOperationAborted(signal, "account-add-precommit")
    guard?.("account-add-precommit")
    await this.#registry({ signal, guard }) // legacy Account 1 first
    // Re-check after the merge wait: cancelled/disposed during it
    // refuses before the add commits (H51-6).
    throwIfAccountOperationAborted(signal, "account-add-precommit")
    guard?.("account-add-precommit")
    const result = await this.store.add(siteId, {
      ...(label === undefined ? {} : { label }),
      ...(enabled === undefined ? {} : { enabled }),
      ...(this.profileRoot === undefined
        ? {} : { profileRoot: this.profileRoot }),
      signal, guard
    })
    const view = this.#view(result.registry, siteId,
      listAccounts(result.registry, siteId)
        .find((entry) => entry.id === result.account.id))
    return {
      registry: result.registry, account: view,
      nextStep: view.enabled
        ? `Connect this account: ${accountConnectCommand(siteId, view.slot)} (Connect website), or use Paste own site cookies on its host entry (${view.displayName}).`
        : `Enable this account, then connect it: ${accountConnectCommand(siteId, view.slot)}.`
    }
  }
  async #mutate(siteId, selector, operation, durableGuard = null,
    options = {}) {
    throwIfAccountOperationAborted(options.signal,
      "account-mutation-precommit")
    options.guard?.("account-mutation-precommit")
    const registry = await this.#registry(options)
    const resolved = this.#resolve(registry, siteId, selector)
    const { account } = resolved
    if (durableGuard) await durableGuard(registry, resolved)
    // P6: the same guard re-runs inside the registry lock
    // (beforeCommit) against the locked registry, so durable
    // work appearing while this mutation queued cross-process
    // still refuses it instead of being stranded by the commit.
    const beforeCommit = durableGuard ? async (locked) => {
      const current = this.#resolve(locked, siteId, account.id)
      await durableGuard(locked, current)
    } : null
    // Re-check after every await above (merge, durable-work scan):
    // cancelled/disposed during them refuses before the mutation
    // commits, with no partial change (H51-6).
    throwIfAccountOperationAborted(options.signal,
      "account-mutation-precommit")
    options.guard?.("account-mutation-precommit")
    const result = await operation(account.id, beforeCommit)
    const view = this.#view(result.registry, siteId,
      listAccounts(result.registry, siteId)
        .find((entry) => entry.id === account.id))
    return { registry: result.registry, account: view }
  }
  async rename(siteId, selector, label, options = {}) {
    return this.#mutate(siteId, selector,
      (id) => this.store.rename(siteId, id, label, options),
      null, options)
  }
  async setEnabled(siteId, selector, enabled, options = {}) {
    if (typeof enabled !== "boolean")
      throw fail("BROWSER_ACCOUNT_INVALID", "enabled must be boolean")
    return this.#mutate(siteId, selector,
      (id, beforeCommit) => this.store.setEnabled(siteId, id, enabled,
        { ...options, beforeCommit }),
      enabled ? null : async (_registry, resolved) =>
        this.#assertNoDurableWork(siteId, resolved.profileId, "disabling it"),
      options)
  }
  async setActive(siteId, selector, options = {}) {
    return this.#mutate(siteId, selector,
      (id, beforeCommit) => this.store.setActive(siteId, id,
        { ...options, beforeCommit }),
      async (registry, resolved) => {
        const current = listAccounts(registry, siteId)
          .find((entry) => entry.isActive)
        if (!current || current.id === resolved.account.id) return
        await this.#assertNoDurableWork(siteId,
          profileIdForAccount(registry, siteId, current.id),
          "switching the active account away from it")
      }, options)
  }
  async remove(siteId, selector, { confirm = undefined, profileDisposition = undefined, signal = undefined, guard = undefined } = {}) {
    throwIfAccountOperationAborted(signal, "account-remove-precommit")
    guard?.("account-remove-precommit")
    if (confirm !== true)
      throw fail("ACCOUNT_CONFIRM_REQUIRED",
        "removing an account needs explicit confirmation; nothing was removed")
    if (profileDisposition !== "retain" && profileDisposition !== "delete")
      throw fail("ACCOUNT_PROFILE_DISPOSITION_REQUIRED",
        "choose explicitly whether the isolated profile is retained or deleted; nothing was removed")
    const registry = await this.#registry({ signal, guard })
    const { account, view, profileId } = this.#resolve(registry, siteId, selector)
    await this.#assertNoDurableWork(siteId, profileId, "removing it")
    throwIfAccountOperationAborted(signal, "account-remove-precommit")
    guard?.("account-remove-precommit")
    // The migrated account's legacy pointer must not resurrect it
    // on the next legacy merge, so it is forgotten BEFORE the
    // registry removal commits (H81-16): forgetting afterwards
    // meant a forget failure (unwritable connections file) threw
    // with the slot already removed and the pointer still in
    // place, and the next legacy merge silently resurrected the
    // removed account (and the mapping-marker clear below never
    // ran). A forget failure now refuses the removal with
    // nothing removed. The active-account refusal is checked
    // first so a removal that cannot commit never loses the
    // pointer; if the registry removal still fails after a
    // successful forget (in-use lease, registry I/O), the
    // account stays in the registry — the pointer is only the
    // legacy migration source, so nothing resurrects or
    // duplicates, and the account remains fully usable.
    // Other accounts have no pointer.
    if (account.isActive)
      throw fail("ACCOUNT_ACTIVE",
        "the active account cannot be removed; switch active account or disable it first")
    let connectionForgotten = false
    if (this.forgetConnection && this.connections()[siteId] === profileId) {
      try {
        await this.forgetConnection(siteId, profileId)
      } catch (error) {
        if (error && typeof error === "object") {
          error.innerStage ??= "account-remove-forget-connection"
          error.nextStep ??= `the account was not removed because its legacy connection pointer could not be forgotten; fix the connections storage, then remove the account again — nothing was removed and nothing was moved to another account`
        }
        throw error
      }
      connectionForgotten = true
    }
    throwIfAccountOperationAborted(signal, "account-remove-precommit")
    guard?.("account-remove-precommit")
    const result = await this.store.remove(siteId, account.id,
      { profileDisposition, signal, guard,
        ...(this.removeProfileFn
          ? { removeProfileFn: this.removeProfileFn } : {}),
        // P6 revalidation inside the registry lock.
        beforeCommit: async (locked) => {
          const current = this.#resolve(locked, siteId, account.id)
          await this.#assertNoDurableWork(
            siteId, current.profileId, "removing it")
        } })
    // The preserved mapping-profile marker must not resurrect a
    // removed account either: an unbound Connect reuses the marked
    // profile, so a retained removed profile would silently come
    // back as the next session. Clear it only when it names this
    // exact profile; another account's marker is never touched. A
    // clear failure is reported exactly (the account is already
    // removed) with the manual forget step, never hidden.
    let mappingMarkerCleared = false
    let mappingMarkerClearFailed = false
    let mappingMarkerClearCode = null
    try {
      mappingMarkerCleared = await clearPreservedMappingProfileIf(
        siteId, profileId, { root: this.profileRoot })
    } catch (error) {
      mappingMarkerClearFailed = true
      mappingMarkerClearCode = typeof error?.code === "string"
        && /^[A-Z][A-Z0-9_]{2,80}$/.test(error.code)
        ? error.code : "MAPPING_PROFILE_MARKER_CLEAR_FAILED"
    }
    return {
      registry: result.registry,
      removed: view,
      profileDisposition,
      profileDeleted: result.profileDeleted === true,
      profileDeletionFailed: result.profileDeletionFailed === true,
      profileRetained: profileDisposition === "retain"
        || result.profileDeletionFailed === true,
      connectionForgotten,
      mappingMarkerCleared,
      mappingMarkerClearFailed,
      ...(mappingMarkerClearCode
        ? { mappingMarkerClearCode } : {}),
      nextStep: mappingMarkerClearFailed
        ? `The account was removed, but its preserved mapping-profile marker could not be cleared (${mappingMarkerClearCode}); run maxrouter forget ${siteId} --mapping-profile --confirm before the next Connect on ${siteId}, or the removed account's retained profile could be reused. Nothing was moved to another account.`
        : result.profileDeletionFailed
          ? "The account slot was removed but its isolated profile could not be deleted; close any browser using it and remove the profile manually. It is never reused by a new account."
          : profileDisposition === "retain"
            ? "The account was removed and its isolated profile was kept on this machine; it is never silently reused by a new account."
            : "The account and its local isolated profile were removed. This does not delete the website account or website history."
    }
  }
  /**
   * Resolve the exact bound connect target for one enabled account:
   * {accountId, profileId} for the runtime authorize flow. Internal
   * only — profileId never leaves through a public view.
   */
  async connectTarget(siteId, selector, options = {}) {
    siteById(siteId)
    // Existing-browser mode has no per-account isolated profile to
    // connect; never hand back an isolated connect command for it.
    if (optionsForSite(siteId).existingBrowser === true) {
      const detail = failClosedSiteDetail(siteId, "connect")
      throw fail("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED",
        "existing-browser mode uses your already-open browser tab and its own session; set existingBrowser to false for this site to connect an account profile"
        + (detail ? `. Note: ${detail.message} Inner stage: ${detail.innerStage}.` : ""))
    }
    const registry = await this.#registry(options)
    const { account, view, profileId } = this.#resolve(registry, siteId, selector)
    if (!account.enabled)
      throw fail("ACCOUNT_DISABLED",
        `account ${view.label} is disabled on ${siteId}; enable it before connecting`)
    return {
      registry, account: view,
      bound: Object.freeze({ accountId: account.id, profileId })
    }
  }
  /**
   * Revalidate a bound connect target after a long authorize
   * flow (H20-8): the account may have been disabled, removed or
   * rebound to another profile while sign-in ran. Callers must
   * run this before saving/using the connection; a stale bound
   * target refuses exactly instead of resurrecting the account.
   */
  async revalidateBound(siteId, bound, options = {}) {
    siteById(siteId)
    if (!bound || typeof bound.accountId !== "string"
      || typeof bound.profileId !== "string")
      throw fail("BROWSER_ACCOUNT_INVALID",
        "bound connect target is missing at innerStage bound-revalidate; start Connect again for the selected account")
    const registry = await this.#registry(options)
    let resolved
    try { resolved = this.#resolve(registry, siteId, bound.accountId) }
    catch {
      throw fail("ACCOUNT_REMOVED",
        `the selected account no longer exists on ${siteId} at innerStage bound-revalidate; nothing was saved and no other account was substituted — list accounts and connect a current account`)
    }
    if (!resolved.account.enabled)
      throw fail("ACCOUNT_DISABLED",
        `account ${resolved.view.label} was disabled on ${siteId} during Connect at innerStage bound-revalidate; nothing was saved — enable it and connect again`)
    if (resolved.profileId !== bound.profileId)
      throw fail("BROWSER_ACCOUNT_INVALID",
        `the selected account's profile changed on ${siteId} during Connect at innerStage bound-revalidate; nothing was saved and no other account was substituted — connect the account again`)
    return { registry, account: resolved.view, bound }
  }
  /**
   * Interactive connect is unsafe from MCP (browser window, manual
   * sign-in, masked cookie prompt), so return the exact next step
   * instead of launching anything or accepting a cookie here.
   */
  async connectNextStep(siteId, selector, method = "browser", options = {}) {
    if (!ACCOUNT_CONNECT_METHODS.includes(method))
      throw fail("BROWSER_ACCOUNT_INVALID",
        "method must be browser, google, cookies or cookie-paste")
    const { registry, account } = await this.connectTarget(
      siteId, selector, options)
    const cliCommand = accountConnectCommand(siteId, account.slot, method)
    const hostNextStep = method === "cookie-paste"
      ? `In your host, open the "${account.displayName}" entry and choose "Paste own site cookies · ${account.label}", then paste that account's own-site cookie into the masked prompt. Never paste a cookie into chat or MCP arguments. CLI alternative (own-site cookie JSON file): ${cliCommand}.`
      : method === "google"
        ? `Run ${cliCommand} in an interactive terminal on your graphical desktop, then click Continue with Google yourself in the isolated browser only if the website offers it; if it does not, stop — no fallback is started. Or choose "Connect website · ${account.label}" on the "${account.displayName}" host entry and sign in manually there.`
        : method === "cookies"
          ? `Run ${cliCommand} in an interactive terminal on your graphical desktop and select that account's own-site cookie JSON file on the local helper page. Never paste a cookie into chat or MCP arguments.`
          : `Run ${cliCommand} in an interactive terminal on your graphical desktop and finish sign-in (or guest access) in the isolated browser window for "${account.label}", then confirm on the MaxRouter Confirm tab in the same window. Or choose "Connect website · ${account.label}" on the "${account.displayName}" host entry.`
    return {
      registry, account, method, interactive: true,
      cliCommand, hostNextStep, nextStep: hostNextStep
    }
  }
}
