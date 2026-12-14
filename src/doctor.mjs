import { access, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { SITES, selectorMap, requireChatMapping, manualGoogleStatus } from "./browser/sites.mjs"
import { readBrowserConfig } from "./browser/config.mjs"
import { validateOptions } from "./browser/runtime.mjs"
import { buildInfo } from "./core/version.mjs"

// Offline diagnostics: never reads a profile, sends credentials, or calls an API.
export async function runDoctor() {
  const checks = []
  let config
  try { config = readBrowserConfig(); checks.push({ id: "config", ok: true }) }
  catch (error) {
    // Same report shape as the success path, exactly when config is broken.
    // Surface the precise allowlisted code, never raw config content.
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0]) ? String(error.message).split(":")[0] : "BROWSER_CONFIG_INVALID"
    return { ok: false, version: buildInfo().version, transport: "browser-ui-only", sites: [],
      checks: [{ id: "config", ok: false, detail: `${code}: invalid browser.json; see docs/BROWSER-MAPPING.md` }] }
  }
  const nodeOk = Number(process.versions.node.split(".")[0]) >= 20
  checks.push({ id: "node", ok: nodeOk, ...(nodeOk ? {} : { detail: `Node ${process.versions.node} found; Node >= 20 is required` }) })
  const sites = []
  for (const site of SITES) {
    let mappingReady = false, optionsValid = false
    const options = Object.hasOwn(config.sites, site.id) ? config.sites[site.id] : {}
    try { validateOptions(options); optionsValid = true } catch {}
    if (optionsValid) try { requireChatMapping(selectorMap(site, options.selectors)); mappingReady = true } catch {}
    let executableFound = null
    if (optionsValid && options.executablePath) {
      try {
        // A directory passes X_OK but is not a browser executable.
        executableFound = (await stat(options.executablePath)).isFile()
        if (executableFound) await access(options.executablePath, constants.X_OK)
      } catch { executableFound = false }
    }
    sites.push({ id: site.id, url: site.url, authModes: ["browser-or-guest", "paste-own-site-cookies"], manualGoogleStatus: manualGoogleStatus(site.id), guestEligible: site.anonymous, maxConversations: optionsValid ? options.maxConversations ?? 8 : 8, conversationIdleMs: optionsValid ? options.conversationIdleMs ?? 1200000 : 1200000, optionsValid, mappingReady, executableFound, channel: optionsValid ? options.channel ?? null : null, liveChatVerified: false })
    checks.push({ id: site.id, ok: optionsValid && mappingReady && executableFound !== false,
      detail: !optionsValid ? "Invalid site options; check browser.json locally. No raw option value is shown."
        : executableFound === false ? "Configured browser executable was not found or is not an executable file."
        : mappingReady ? "Mapping present, not live-verified. Browser/site access must be checked locally."
        : "BROWSER_MAPPING_REQUIRED: follow docs/BROWSER-MAPPING.md" })
  }
  return { ok: checks.every((check) => check.ok), version: buildInfo().version, transport: "browser-ui-only", sites, checks }
}
export function formatReport(report) {
  return [`Browser-only doctor: ${report.ok ? "configuration ready (not a live test)" : "setup required"}`,
    ...report.checks.map((check) => `${check.ok ? "OK" : "FAIL"} ${check.id}${check.detail ? `: ${check.detail}` : ""}`)].join("\n")
}
