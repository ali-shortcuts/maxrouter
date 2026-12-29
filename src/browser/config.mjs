import { dirname, isAbsolute, join } from "node:path"
import { lstatSync, realpathSync, statSync } from "node:fs"
import { readBoundedLocalText, inspectLocalFileTrust, localFileTrustIssues, absoluteEnvPath, maxrouterHome, windowsAclIssues, normalizeWindowsAclPath } from "./local-text.mjs"
import { validateOptions, hasDuplicateJsonKeys } from "./options.mjs"
import { SITES, siteById, mergeSelectorMaps } from "./sites.mjs"

// One-root layout (owner design 2026-12-23): EVERYTHING MaxRouter
// owns on disk lives under ~/.local/share/maxrouter/ (browser/,
// bug-monitor/, config/), so deleting that one folder plus removing
// the Chrome extension and the native-messaging registry entry
// uninstalls the project. The default config directory is therefore
// ~/.local/share/maxrouter/config. Reads merge the two previous
// locations (~/.config/opencode-multiverse-auth, then
// ~/.config/maxrouter; new wins per option) under it so existing
// settings survive, migration moves/merges the known config files
// into the root and deletes the old folders, and every write goes to
// the root config directory only. An explicitly set MAXROUTER_CONFIG_DIR
// is pinned and is the sole directory read or written.
// The one canonical home rule shared with profiles, bug-monitor,
// existing-browser setup and uninstall (USERPROFILE wins on win32,
// HOME on POSIX); see maxrouterHome in local-text.mjs.
const defaultHome = (env) => maxrouterHome(env)
const pinnedConfigDir = (env) => {
  const value = env.MAXROUTER_CONFIG_DIR
  return value
    ? absoluteEnvPath(value, "MAXROUTER_CONFIG_DIR")
    : null
}
export function configDir(env = process.env, home = defaultHome(env)) {
  return pinnedConfigDir(env)
    || join(absoluteEnvPath(home, "HOME/USERPROFILE"),
      ".local", "share", "maxrouter", "config")
}
/** Previous default config dir (pre one-root layout), read-only. */
export function previousConfigDir(env = process.env, home = defaultHome(env)) {
  return pinnedConfigDir(env)
    ? null
    : join(absoluteEnvPath(home, "HOME/USERPROFILE"), ".config", "maxrouter")
}
export function legacyConfigDir(env = process.env, home = defaultHome(env)) {
  return pinnedConfigDir(env)
    ? null
    : join(absoluteEnvPath(home, "HOME/USERPROFILE"), ".config", "opencode-multiverse-auth")
}
/** Write target for browser.json (new directory, or the pinned env dir). */
export function configFile(env = process.env, home = defaultHome(env)) {
  return join(configDir(env, home), "browser.json")
}
export function legacyConfigFile(env = process.env, home = defaultHome(env)) {
  const dir = legacyConfigDir(env, home)
  return dir ? join(dir, "browser.json") : null
}
/** Read candidates, lowest precedence first: legacy, previous, root. */
export function configFilesForRead(env = process.env, home = defaultHome(env)) {
  const legacy = legacyConfigFile(env, home)
  const previous = previousConfigDir(env, home)
  return legacy
    ? [legacy, join(previous, "browser.json"), configFile(env, home)]
    : [configFile(env, home)]
}
function parseBrowserConfig(text, validateSiteIds) {
  // Duplicate keys (H20-11): JSON.parse keeps the last value, so
  // a repeated "sites"/option key could smuggle a second
  // executablePath past inspection. Refuse, honour neither.
  if (hasDuplicateJsonKeys(text))
    throw new Error("BROWSER_CONFIG_INVALID_JSON: duplicate keys are refused; keep one value per key")
  let config
  try { config = JSON.parse(text) } catch { throw new Error("BROWSER_CONFIG_INVALID_JSON") }
  if (!config || typeof config !== "object" || Array.isArray(config) || Object.keys(config).some((key) => key !== "sites")) throw new Error("BROWSER_CONFIG_INVALID: only 'sites' is supported")
  if (!config.sites || typeof config.sites !== "object" || Array.isArray(config.sites)) throw new Error("BROWSER_CONFIG_INVALID_SITES")
  // Prototype keys are refused on every read path, including the
  // per-site load that tolerates unknown IDs: merging a "__proto__"
  // site entry with Object.assign would replace the merged object's
  // prototype and smuggle per-site options (executablePath) past
  // own-property lookups by any consumer of the exported config.
  if (Object.keys(config.sites).some((key) =>
    key === "__proto__" || key === "constructor" || key === "prototype"))
    throw new Error("BROWSER_CONFIG_INVALID_SITES")
  // Doctor validates every ID; per-site loading must not let one unknown
  // ID (e.g. a removed site) break every other provider.
  if (validateSiteIds) for (const id of Object.keys(config.sites)) siteById(id)
  return config
}
export function readBrowserConfig({ validateSiteIds = true } = {}) {
  const merged = { sites: {} }
  for (const file of configFilesForRead()) {
    // Both the current and the legacy browser.json are code-adjacent
    // (executablePath/selectors): each is refused with
    // BROWSER_CONFIG_UNTRUSTED when it or its directory is a symlink,
    // owned by another user, or world-writable (POSIX; group-
    // writable alone warns in doctor; on
    // Windows only symlink refusal applies to the config file and
    // its ACL is unverified -- executablePath gets the ACL probe).
    // An untrusted legacy file therefore fails the read even when a
    // valid current file exists; nothing from it is honored and no
    // path or value is echoed. See local-text.mjs for the exact rules.
    const text = readBoundedLocalText(file, 128_000, {
      unreadable: "BROWSER_CONFIG_UNREADABLE", tooLarge: "BROWSER_CONFIG_TOO_LARGE",
      untrusted: "BROWSER_CONFIG_UNTRUSTED"
    })
    if (text === null) continue
    // A broken file in either directory fails precisely; a valid new
    // file never silently hides a broken legacy one (or vice versa).
    // Layers merge per option, not wholesale per site: a current
    // entry carrying only timeoutMs must not drop a legacy
    // existingBrowser:false (the explicit isolated-profile opt-in)
    // or any other option the newer layer never set. A non-object
    // site value still replaces wholesale so downstream validation
    // refuses it exactly as before.
    for (const [site, options] of
      Object.entries(parseBrowserConfig(text, validateSiteIds).sites)) {
      const prior = Object.hasOwn(merged.sites, site)
        ? merged.sites[site] : null
      const plain = (value) => value !== null
        && typeof value === "object" && !Array.isArray(value)
      if (plain(prior) && plain(options)) {
        // Selectors merge per selector across layers too
        // (H20-17): a newer layer restating one selector must
        // not drop every selector only the older layer set.
        // mergeSelectorMaps keeps picker/turn coherence; an
        // invalid older map that the newer layer replaces
        // wholesale stays shadowed instead of breaking reads.
        let selectors = options.selectors
        if (plain(prior.selectors) && plain(options.selectors)) {
          try {
            selectors = mergeSelectorMaps(prior.selectors, options.selectors)
          } catch { selectors = options.selectors }
        }
        merged.sites[site] = { ...prior, ...options,
          ...(selectors === undefined ? {} : { selectors }) }
      } else merged.sites[site] = options
    }
  }
  return merged
}
/**
 * Doctor's per-file trust/presence scan of BOTH config files. Unlike
 * readBrowserConfig this never honors values: it reports only the
 * source kind ("legacy"/"current"), trust issue codes, and which
 * allowlisted sites carry executablePath/selectors, so doctor can
 * warn about the legacy file even when a value is shadowed
 * per option by the current file or refused as untrusted. Symlinked files are not
 * read at all. Paths and values are never returned.
 */
export function configTrustReport() {
  const candidates = []
  const legacy = legacyConfigFile()
  if (legacy) {
    candidates.push({ kind: "legacy", file: legacy })
    candidates.push({ kind: "legacy",
      file: join(previousConfigDir(), "browser.json") })
  }
  candidates.push({ kind: "current", file: configFile() })
  const sources = candidates.map(({ kind, file }) => {
    const inspection = inspectLocalFileTrust(file)
    const source = { kind, exists: inspection.exists, issues: inspection.issues,
      executableSiteIds: [], selectorSiteIds: [] }
    if (!inspection.exists || !inspection.file?.isFile
      || inspection.issues.some((issue) => issue.endsWith("-symlink"))) return source
    let sites = null
    try {
      const text = readBoundedLocalText(file, 128_000, {
        unreadable: "BROWSER_CONFIG_UNREADABLE", tooLarge: "BROWSER_CONFIG_TOO_LARGE",
        noFollow: true
      })
      const parsed = text === null ? null : JSON.parse(text)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)
        && parsed.sites && typeof parsed.sites === "object" && !Array.isArray(parsed.sites))
        sites = parsed.sites
    } catch { sites = null }
    if (!sites) return source
    for (const site of SITES) {
      const options = Object.hasOwn(sites, site.id) ? sites[site.id] : null
      if (!options || typeof options !== "object" || Array.isArray(options)) continue
      if (typeof options.executablePath === "string" && options.executablePath)
        source.executableSiteIds.push(site.id)
      if (options.selectors && typeof options.selectors === "object"
        && !Array.isArray(options.selectors) && Object.keys(options.selectors).length)
        source.selectorSiteIds.push(site.id)
    }
    return source
  })
  return { sources }
}
/**
 * Trust issues for an executablePath value, as fixed codes only:
 * "relative" (must be absolute, so the binary run never depends on
 * the process working directory), "owner" (target, symlink or a
 * parent owned by a user other than the current user/root/system),
 * "writable" (target or a parent world-writable on POSIX, or
 * writable by other users under its Windows ACL; refused),
 * "group-writable" (POSIX doctor warning only) or "acl-unverified"
 * (Windows only: the ACL probe could not verify the target/parents,
 * so trust is NOT claimed; doctor warns precisely and the binary
 * still runs, because refusing every executablePath when
 * PowerShell is unavailable would break the platform outright).
 * Both parents are always checked: the link's own parent (who can
 * retarget the link) and the resolved target's parent (who can swap
 * the real binary); on Windows that check is the ACL probe in
 * local-text.mjs, since chmod/mode bits do not describe ACLs -- a
 * chmod 0777 parent there grants nobody anything, and a default
 * mode proves nobody else cannot write. A missing absolute target
 * has no trust issue; not-found is reported separately by
 * doctor/runtime. The path itself is never echoed. `platform` and
 * `aclProbe` are injectable so the Windows branch is fixture-tested
 * on POSIX.
 */
export function executablePathIssues(value, {
  platform = process.platform, aclProbe = null
} = {}) {
  if (typeof value !== "string" || !value) return ["relative"]
  if (!isAbsolute(value)) return ["relative"]
  let link, target
  try { link = lstatSync(value); target = statSync(value) } catch {
    // Missing binary (H20-6): not-found is reported separately,
    // but a world-writable/foreign parent still matters — anyone
    // who can write there can plant the binary a later launch
    // would run. Check the parent before returning no issue.
    const issues = new Set()
    try {
      const parent = lstatSync(dirname(value))
      for (const issue of localFileTrustIssues({ platform, dir: parent })) {
        if (issue === "dir-owner") issues.add("owner")
        if (issue === "dir-world-writable") issues.add("writable")
        if (issue === "dir-group-writable") issues.add("group-writable")
      }
    } catch { /* missing parent too: not-found covers it */ }
    return [...issues]
  }
  if (!target.isFile()) return []
  const issues = new Set()
  // The symlink's own mode is meaningless; its owner can retarget it.
  for (const issue of localFileTrustIssues({ platform,
    file: { uid: link.uid, mode: 0o600, isSymbolicLink: false } }))
    if (issue === "file-owner") issues.add("owner")
  for (const issue of localFileTrustIssues({ platform,
    file: { uid: target.uid, mode: target.mode, isSymbolicLink: false } })) {
    if (issue === "file-owner") issues.add("owner")
    if (issue === "file-world-writable") issues.add("writable")
    if (issue === "file-group-writable") issues.add("group-writable")
  }
  // The parent directory decides who can replace the binary: a
  // world-writable (or foreign-owned) parent makes the file's own
  // mode meaningless, because the file can be swapped wholesale.
  // Both parents are checked: the link's own parent (who can
  // retarget the link) and the resolved target's parent (who can
  // swap the real binary). A symlink in a trusted directory
  // pointing into a writable one is caught by the second check;
  // realpath also resolves symlinked intermediate directories.
  const parents = new Set([dirname(value)])
  try { parents.add(dirname(realpathSync(value))) } catch { /* raced removal */ }
  for (const parentPath of parents) {
    try {
      const parent = lstatSync(parentPath)
      for (const issue of localFileTrustIssues({ platform, dir: parent })) {
        if (issue === "dir-owner") issues.add("owner")
        if (issue === "dir-world-writable") issues.add("writable")
        if (issue === "dir-group-writable") issues.add("group-writable")
      }
    } catch { /* missing parent: not-found is reported separately */ }
  }
  if (platform === "win32") {
    let resolved = value
    try { resolved = realpathSync(value) } catch { /* raced removal */ }
    // realpathSync returns \\?\ extended-length paths on Windows;
    // the ACL probe/icacls reject that prefix, so probe the plain form
    // or a clean ACL classifies acl-unverified (PR #108).
    const aclPaths = [...new Set([resolved, ...parents]
      .map(normalizeWindowsAclPath))]
    let acl = null
    try {
      acl = aclProbe ? aclProbe(aclPaths)
        : windowsAclIssues(aclPaths, { platform })
    } catch { acl = null }
    for (const aclPath of aclPaths) {
      const found = acl instanceof Map ? acl.get(aclPath) : acl?.[aclPath]
      // A probe that cannot account for a path has not verified it.
      for (const issue of Array.isArray(found) ? found : ["acl-unverified"]) {
        if (issue === "acl-writable-by-others") issues.add("writable")
        else if (issue === "acl-owner") issues.add("owner")
        else if (issue === "acl-unverified") issues.add("acl-unverified")
      }
    }
  }
  return [...issues]
}
function validateExecutablePath(value) {
  if (value === undefined) return
  const issues = executablePathIssues(value)
  if (issues.includes("relative"))
    throw new Error('INVALID_BROWSER_EXECUTABLE: executablePath must be an absolute path; relative paths are refused. For a standard Microsoft Edge install remove executablePath and set "channel": "msedge" instead ("chrome" for Google Chrome); executablePath overrides channel when both are set. The configured value is not shown')
  if (issues.some((issue) => issue !== "group-writable"
    && issue !== "acl-unverified"))
    throw new Error('INVALID_BROWSER_EXECUTABLE: executablePath target or its parent directory is owned by another user, world-writable, or writable by other users under its Windows ACL; refused. Point it at a trusted local browser binary, or remove it and set "channel": "msedge" for Microsoft Edge ("chrome" for Google Chrome). The configured value is not shown')
}
export function optionsForSite(siteId, overrides = {}) {
  siteById(siteId)
  const sites = readBrowserConfig({ validateSiteIds: false }).sites
  const saved = Object.hasOwn(sites, siteId) ? sites[siteId] : {}
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("BROWSER_CONFIG_INVALID_SITE")
  validateOptions(saved)
  validateOptions(overrides)
  // catalogueScope is Arena-only reviewed context: carrying it for
  // another site (saved or override) fails closed here, at config
  // load, instead of silently scoping that site or surfacing only
  // when its runtime happens to construct. For Arena it passes
  // through to the runtime/discovery identity scope; scope alone
  // never enables chat — the reviewed map gate still applies.
  if (siteId !== "arena"
    && (saved.catalogueScope !== undefined || overrides.catalogueScope !== undefined))
    throw new Error('INVALID_BROWSER_OPTIONS: catalogueScope is only valid for Arena and must be exactly {mode:"Chat", modality:"Text"|"Code"}')
  // toolOptIns merges by replacement, never union: an explicit
  // override list (including []) is the owner's whole decision for
  // the site, so a saved opt-in cannot survive being overridden away.
  const merged = { ...saved, ...overrides, selectors: mergeSelectorMaps(saved.selectors, overrides.selectors) }
  // Only the honored (merged) executablePath is trust-checked here;
  // a legacy value shadowed per option is warned about by doctor,
  // not executed.
  validateExecutablePath(merged.executablePath)
  return merged
}
