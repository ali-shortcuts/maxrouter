import { homedir } from "node:os"
import { join } from "node:path"
import { readBoundedLocalText } from "./local-text.mjs"
import { validateOptions } from "./options.mjs"
import { siteById, mergeSelectorMaps } from "./sites.mjs"

export function configFile() {
  return join(process.env.MULTIVERSE_CONFIG_DIR || join(homedir(), ".config", "opencode-multiverse-auth"), "browser.json")
}
export function readBrowserConfig({ validateSiteIds = true } = {}) {
  const text = readBoundedLocalText(configFile(), 128_000, { unreadable: "BROWSER_CONFIG_UNREADABLE", tooLarge: "BROWSER_CONFIG_TOO_LARGE" })
  if (text === null) return { sites: {} }
  let config
  try { config = JSON.parse(text) } catch { throw new Error("BROWSER_CONFIG_INVALID_JSON") }
  if (!config || typeof config !== "object" || Array.isArray(config) || Object.keys(config).some((key) => key !== "sites")) throw new Error("BROWSER_CONFIG_INVALID: only 'sites' is supported")
  if (!config.sites || typeof config.sites !== "object" || Array.isArray(config.sites)) throw new Error("BROWSER_CONFIG_INVALID_SITES")
  // Doctor validates every ID; per-site loading must not let one unknown
  // ID (e.g. a removed site) break every other provider.
  if (validateSiteIds) for (const id of Object.keys(config.sites)) siteById(id)
  return config
}
export function optionsForSite(siteId, overrides = {}) {
  siteById(siteId)
  const sites = readBrowserConfig({ validateSiteIds: false }).sites
  const saved = Object.hasOwn(sites, siteId) ? sites[siteId] : {}
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("BROWSER_CONFIG_INVALID_SITE")
  validateOptions(saved)
  validateOptions(overrides)
  return { ...saved, ...overrides, selectors: mergeSelectorMaps(saved.selectors, overrides.selectors) }
}
