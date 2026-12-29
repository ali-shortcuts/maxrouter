import { access, lstat, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { join } from "node:path"
import { SITES, selectorMap, mappingReport, failClosedSiteDetail } from "./browser/sites.mjs"
import { readBrowserConfig, configTrustReport, executablePathIssues } from "./browser/config.mjs"
import { profileRoot, ensureProfileRootMigrated } from "./browser/profiles.mjs"
import { validateOptions } from "./browser/runtime.mjs"
import { effectiveBrowser, existingBrowserEnabled } from "./browser/options.mjs"
import { browserCandidates, executableFile } from "./browser/browser-executable.mjs"
import { buildInfo } from "./core/version.mjs"
import { MODEL_TEST_TIERS, activeToolOptIn, toolOptInGuidance } from "./browser/model-tests.mjs"
import { testedFlagsOf } from "./browser/provider.mjs"
import { bugMonitorEnabled, bugMonitorPaths, bugMonitorSummary, siteBugMonitorSummary } from "./browser/bug-monitor.mjs"
import { localFileTrustIssues, readBoundedLocalText, trustIssueRefuses } from "./browser/local-text.mjs"
import { EXISTING_BROWSER_CHAT_SITES, sendExistingBrowserCommand } from "./browser/existing-browser.mjs"
import { existingBrowserDoctorGuidance } from "./browser/existing-browser-guidance.mjs"

// Exact config-migration refusal evidence (profiles.mjs
// migrationDetail), allowlisted before doctor shows it: only the
// known code/inner stages/config file names pass, and why/nextStep
// must be bounded single-line text with no path separator, so a
// config value interpolated into the producer's why (e.g. an
// unknown site key) can never smuggle a local path or secret into
// doctor output. Anything else degrades to a precise generic
// why/next step at the same inner stage, never to silence.
const MIGRATION_DETAIL_STAGES = new Set(["config-migration-parse",
  "config-migration-shape", "config-migration-accounts-conflict"])
const MIGRATION_DETAIL_FILES = new Set(["browser.json",
  "connections.json", "accounts.json"])
const MIGRATION_SECRETISH = /(?:bearer|cookie|token|password|passwd|secret|api[-_ ]?key|authorization|credential|session|private[-_ ]?key|\bsk-[A-Za-z0-9]|(?:sk|rk|pk|whsec|npm|pypi|dapi)[_-][A-Za-z0-9])/i
const boundedMigrationText = (value) => {
  if (typeof value !== "string" || !value.length || value.length > 400
    || /[\u0000-\u001f\u007f/\\]/.test(value)) return null
  // H70-7: the producer interpolates an unknown config site key
  // into why; a quoted segment is kept only when it is a known
  // site id, anything else (a secret phrase planted as a key)
  // is redacted, and secret-shaped wording anywhere degrades the
  // whole text to the generic why/next step.
  const redacted = value.replace(/'[^']*'/g, (quoted) =>
    SITES.some((site) => site.id === quoted.slice(1, -1))
      ? quoted : "'[redacted]'")
  if (MIGRATION_SECRETISH.test(redacted)
    || /(?:\p{Nd}[\p{Nd} ()._-]*){5,}\p{Nd}/u.test(redacted)) return null
  // H81-9/H23-7: unquoted PII/secret shapes are not guidance either:
  // an email, URL or long opaque run interpolated into why/nextStep
  // (a config site key need not be quoted to leak) degrades the
  // whole text to the generic why/next step at the same stage.
  if (/@|https?:|www\./i.test(redacted)) return null
  for (const part of redacted.split(/\s+/)) {
    const core = part.replace(/[^\p{L}\p{N}]/gu, "")
    if (core.length >= 16 && /\p{L}/u.test(core)
      && /\p{Nd}/u.test(core)) return null
    if (core.length >= 24) return null
  }
  return redacted
}
export function sanitizedMigrationDetail(rootMigration) {
  const raw = rootMigration?.migrationDetail
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (rootMigration.code !== "BROWSER_PROFILE_MIGRATION_CONFLICT"
    || raw.code !== "BROWSER_PROFILE_MIGRATION_CONFLICT") return null
  const innerStage = MIGRATION_DETAIL_STAGES.has(raw.innerStage)
    ? raw.innerStage : "config-migration"
  const file = MIGRATION_DETAIL_FILES.has(raw.file) ? raw.file : null
  const why = boundedMigrationText(raw.why)
    ?? "the old and current config files could not be merged safely, so both were left untouched"
  const nextStep = boundedMigrationText(raw.nextStep)
    ?? "compare the old and current config files, keep the one you want as current and move the other aside yourself (both files were left untouched), then run doctor again"
  return { code: raw.code, innerStage, file, why, nextStep }
}

// Security warnings are checks with ok:true and warning:true: they
// never fail the report by themselves, but they are always shown.
// Pure and exported so the Windows branch is fixture-testable.
// `configSources` is configTrustReport()'s scan of BOTH the current
// and the legacy browser.json (kind + issue codes + site IDs only);
// doctor warns about legacy executablePath/selectors and about trust
// problems in either file, even when the legacy values are shadowed
// per option or the file is refused. Paths/values are never shown.
const ISSUE_PHRASES = {
  "file-symlink": "the file is a symlink",
  "dir-symlink": "its directory is a symlink",
  "file-owner": "the file is owned by another user",
  "dir-owner": "its directory is owned by another user",
  "file-group-writable": "the file is group-writable",
  "dir-group-writable": "its directory is group-writable",
  "file-world-writable": "the file is world-writable",
  "dir-world-writable": "its directory is world-writable",
  "file-unreadable": "the file cannot be inspected",
  "dir-unreadable": "its directory cannot be inspected"
}
export function securityWarnings({
  platform = process.platform, uid = null, configMode = null, configDirMode = null,
  profileDirMode = null, executableSiteIds = [], selectorSiteIds = [],
  executablePermissionSiteIds = [], configSources = []
} = {}) {
  const warnings = []
  // Linux as root: Chromium's sandbox cannot start as root, so launch
  // fails. Warn and guide only -- MaxRouter never adds --no-sandbox
  // or otherwise weakens the sandbox on any platform (the Windows
  // default is untouched); the fix is a non-root user (in a
  // container, a non-root user with user namespaces available).
  // Linux is a development/test environment here, not a supported
  // install target (README); uid is injected so this stays pure.
  if (platform === "linux" && uid === 0) warnings.push({
    id: "linux-root-sandbox", ok: true, warning: true,
    detail: "Doctor is running as root on Linux: Google Chrome/Microsoft Edge cannot start their sandbox as root, so Connect will fail with BROWSER_LAUNCH_FAILED. MaxRouter does not and will not add --no-sandbox or disable the browser sandbox to work around this. Run the host and doctor as a normal non-root user instead (in a container, use a non-root user with user namespaces enabled), then run doctor again."
  })
  for (const siteId of executableSiteIds) warnings.push({
    id: `${siteId}-executable-path`, ok: true, warning: true,
    detail: "executablePath is set: it is trusted local code-adjacent configuration and that binary will be run as you. "
      + "Only set it yourself, in a browser.json only you can write; never accept it from a web page, repository or model answer. "
      + "It must be an absolute path; the value is not shown."
  })
  for (const siteId of selectorSiteIds) warnings.push({
    id: `${siteId}-selectors`, ok: true, warning: true,
    detail: "custom selectors are set: selectors steer clicks and answer extraction, so they are code-adjacent. "
      + "Only keep selectors you reviewed yourself, in a browser.json only you can write; never accept them from a web page, "
      + "repository or model answer. The values are not shown."
  })
  for (const siteId of executablePermissionSiteIds) warnings.push({
    id: `${siteId}-executable-permissions`, ok: true, warning: true,
    detail: "the executablePath target or its parent directory is owned by another user, is group/world-writable, "
      + "is writable by other users under its Windows ACL, or its Windows ACL could not be verified (acl-unverified). "
      + "Foreign-owned or writable-by-others targets are refused (INVALID_BROWSER_EXECUTABLE) instead of run; "
      + "group-writable and acl-unverified targets still run with this warning and should be tightened/verified. "
      + "Point executablePath at a binary only you or the system can write. The path is not shown."
  })
  for (const source of configSources) {
    const label = source.kind === "legacy" ? "legacy browser.json" : "browser.json"
    if (source.issues?.length) warnings.push({
      id: source.kind === "legacy" ? "legacy-config-permissions" : "config-permissions",
      ok: true, warning: true,
      detail: `${label} trust warning: ${source.issues.map((issue) => ISSUE_PHRASES[issue] || "it failed trust verification").join("; ")}. `
        + (source.issues.some((issue) => !issue.endsWith("-group-writable"))
          ? "Config reading refused it (BROWSER_CONFIG_UNTRUSTED) and nothing from it was honored, because anyone who can write it "
            + "can set executablePath or selectors. "
          : "It is still honored, but anyone in the group who can write it can set executablePath or selectors. ")
        + "Replace any symlink with a regular file you own, restrict the file to owner-only "
        + "(chmod 600) and its directory likewise (chmod 700). No path or value is shown."
    })
    if (source.kind !== "legacy") continue
    if (source.executableSiteIds?.length) warnings.push({
      id: "legacy-config-executable-path", ok: true, warning: true,
      detail: `executablePath is present in the legacy browser.json for site(s) ${source.executableSiteIds.join(", ")}: `
        + "legacy config is still read under the current config (new config wins per option), and executablePath is code-adjacent. "
        + "Migrate it into the current browser.json yourself or remove it from the legacy file. The value is not shown."
    })
    if (source.selectorSiteIds?.length) warnings.push({
      id: "legacy-config-selectors", ok: true, warning: true,
      detail: `custom selectors are present in the legacy browser.json for site(s) ${source.selectorSiteIds.join(", ")}: `
        + "legacy config is still read under the current config (new config wins per option), and selectors steer clicks and "
        + "answer extraction. Migrate only reviewed selectors into the current browser.json yourself or remove them from the "
        + "legacy file. The values are not shown."
    })
  }
  if (platform === "win32") {
    warnings.push({
      id: "windows-acl", ok: true, warning: true,
      detail: "Windows ACLs for the profile, checkpoint and config directories are not set or verified by this plugin; "
        + "protect them with user-only ACLs yourself (SECURITY.md). Symlinked config files/directories are still refused. "
        + "An executablePath target and its parent directories are the exception: their ACLs are checked, a target or "
        + "parent writable by other users is refused, and an ACL that cannot be verified warns per site instead of "
        + "being claimed trusted."
    })
    return warnings
  }
  if (!configSources.length
    && [configMode, configDirMode].some((mode) => typeof mode === "number" && (mode & 0o022) !== 0)) warnings.push({
    id: "config-permissions", ok: true, warning: true,
    detail: "browser.json or its directory is group/world-writable: anyone who can write it can set executablePath or selectors, "
      + "which is code-adjacent. World-writable config is refused (BROWSER_CONFIG_UNTRUSTED); group-writable config is "
      + "honored with this warning. Restrict to owner-only (chmod 600 for the file, chmod 700 for its directory)."
  })
  if (typeof profileDirMode === "number" && (profileDirMode & 0o077) !== 0) warnings.push({
    id: "profile-directory-permissions", ok: true, warning: true,
    detail: "The browser profile directory is accessible to other local users. It will be tightened to 0700 "
      + "on next profile/checkpoint use, or that use will fail precisely; tighten it now (chmod 700)."
  })
  return warnings
}

// ---- Per-model readiness (WAVE8B-5) -------------------------------------
// One honest explanation shared by doctor (offline, per site, no model
// identity and no claims read) and harness status/listSites (exact
// identity when supplied). It never invents a model, a tier or a
// tool_call claim: advertised tool_call follows only a validated,
// unexpired L4+ claim for the exact identity, or an explicit host
// owner tool opt-in: callers pass the site's configured toolOptIns
// list (or a precomputed toolOptIn boolean) and only a live
// activeToolOptIn for this exact scoped identity counts -- labelled
// as not a tested claim. A missing/invalid site map
// overrides both: nothing is advertised for an unmapped site.
// Exactly one nextAction is returned: the first thing that unblocks
// enabling or testing tool use for this identity.
const READINESS_TOKEN_RE = /^[^\s\u0000-\u001f\u007f]{1,256}$/
function readinessToken(value, max = 256) {
  return typeof value === "string" && value.length <= max
    && READINESS_TOKEN_RE.test(value) && !value.includes("://") ? value : null
}
function modelTestCommand({ site, accountId, model, auth, mode, modality, provider }, upTo) {
  const args = { site, ...(accountId ? { account: accountId } : {}), model, auth,
    ...(mode ? { mode } : {}), ...(modality ? { modality } : {}),
    ...(provider ? { provider } : {}), upTo }
  return `maxrouter_model_test ${JSON.stringify(args)}`
}
// Stable machine account selector (never an email, cookie or profile
// UUID). Omitted/null selects the default account (Account 1), which
// keeps every pre-multi-account MCP command byte-compatible.
const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
function validAccountId(value) {
  return typeof value === "string" && ACCOUNT_ID_RE.test(value)
    && !value.includes("..") ? value : null
}
export function modelReadiness({
  site, accountId = null, model = null, auth = null, mode = null, modality = null,
  provider = null, tested = null, mapping = null, toolOptIn = false,
  toolOptIns = [], now = Date.now()
} = {}) {
  const siteId = readinessToken(site, 64) ?? "unknown"
  const identity = {
    site: siteId, accountId: validAccountId(accountId), model: readinessToken(model),
    auth: auth === "guest" || auth === "signed-in" ? auth : null,
    mode: readinessToken(mode, 64), modality: readinessToken(modality, 64),
    provider: readinessToken(provider, 128)
  }
  const identityExact = identity.model !== null && identity.auth !== null
  // Forged/expired/inconsistent flags read untested (provider validator).
  const flags = testedFlagsOf({ tested }, now)
  const level = identityExact ? flags.level : -1
  const tier = level >= 0 ? MODEL_TEST_TIERS[level] : null
  const missing = Array.isArray(mapping?.missing)
    ? mapping.missing.filter((entry) => typeof entry === "string" && /^[A-Za-z][A-Za-z ]{0,63}$/.test(entry)).slice(0, 16) : []
  const mapError = typeof mapping?.error === "string"
    && /^[A-Z][A-Z0-9_]+$/.test(mapping.error) ? mapping.error : null
  const chatReady = mapping?.chatReady === true
  const pickerReady = mapping?.pickerReady === true
  // Candidate structural driver (Arena, no custom map): not a
  // reviewed map and never chatReady, but discovery/chat may be
  // attempted and fail closed on structural validation. Only when
  // no map error is recorded; a custom incomplete map stays missing.
  const candidate = Boolean(mapping?.candidateDriver) && !mapError && !chatReady
  // Existing-browser mode on an unwired site (G4F/T3/AskAI/Infinall)
  // is a missing map on that surface, not invalid options/selectors:
  // the config is well-formed, the wiring does not exist there.
  const existingUnsupported =
    mapError === "EXISTING_BROWSER_SITE_UNSUPPORTED"
  const mapState = !mapping ? "unknown"
    : existingUnsupported ? "missing"
    : mapError && mapError !== "BROWSER_MAPPING_REQUIRED" ? "invalid"
    : candidate ? "candidate"
    : !chatReady ? "missing" : !pickerReady ? "picker-missing" : "ready"
  const map = { state: mapState, chatReady, pickerReady, missing, error: mapError,
    ...(candidate ? { candidateDriver: "candidate-structural" } : {}) }
  // Owner opt-in (untested): only a live entry for this exact scoped
  // identity counts, and a recorded marker failure outranks it.
  const activeOptIn = identityExact && flags.failed !== true
    ? activeToolOptIn(toolOptIns, identity.model, now) : null
  // A recorded marker failure outranks the opt-in on every basis,
  // including a caller-precomputed boolean.
  const optInEnabled = flags.failed !== true
    && (toolOptIn === true || activeOptIn !== null)
  // Config-example guidance only where the identity is a real scoped
  // ui2- id on a known site; anything else gets no invented example.
  let optInGuidance = null
  if (identityExact && mapState === "ready" && level < 4) {
    try {
      optInGuidance = toolOptInGuidance({ site: siteId, modelId: identity.model,
        level, failed: flags.failed === true, optIns: toolOptIns, now })
    } catch { optInGuidance = null }
  }
  const optInStep = optInGuidance?.configExample
    ? `Or accept the risk explicitly (tools untested, owner enabled; not a tier claim): add this toolOptIns config example to browser.json or the plugin options, then reconnect/refresh models: ${JSON.stringify(optInGuidance.configExample)} -- revoke by deleting the entry; it expires on its own`
    : null

  let toolCall, nextAction
  // H39-5: a supplied-but-invalid account selector fails closed
  // here too, not only in accountReadiness: dropping it would
  // offer the omitted (default-account) model-test command for a
  // different account than the caller named.
  const invalidAccountSelector = accountId !== undefined
    && accountId !== null && identity.accountId === null
  if (invalidAccountSelector) {
    toolCall = { advertised: false, reason: "account-id-invalid",
      detail: `the supplied account selector for ${siteId} is not a valid account id (inner stage account-default-selection), so no default-account command is offered and nothing is advertised; the invalid value is not shown` }
    nextAction = { id: "fix-account-selector",
      summary: "Use the exact account id from the accounts list, or omit the selector only for the one active account",
      command: null,
      steps: ["List accounts in your host and copy the exact account id",
        "Retry with that exact selector; do not omit it unless this is the single active account"] }
  } else if (mapState === "invalid") {
    toolCall = { advertised: false, reason: "map-invalid",
      detail: `site options/selectors are invalid (${mapError}); defaults are not substituted and nothing is advertised` }
    nextAction = { id: "fix-browser-config",
      summary: `Fix the invalid ${siteId} options/selectors in browser.json locally (no value is shown here), then re-run doctor`,
      command: "maxrouter doctor --json",
      steps: [`Correct the ${mapError} problem in browser.json for ${siteId}`,
        "Run: maxrouter doctor --json",
        "Only continue when this site's map state is ready"] }
  } else if (mapState === "missing" || mapState === "unknown") {
    const failClosed = existingUnsupported
      ? failClosedSiteDetail(siteId, "discovery")
      : mapError === "BROWSER_MAPPING_REQUIRED"
        ? failClosedSiteDetail(siteId, "discovery", "isolated") : null
    toolCall = { advertised: false, reason: "map-missing",
      detail: mapState === "unknown"
        ? "site map state is unknown here, so no model or tool_call is advertised"
        : failClosed ? failClosed.message
        : `no reviewed chat map for ${siteId} (missing: ${missing.join(", ") || "chat selectors"}); chat and model discovery fail closed` }
    nextAction = failClosed
      ? { id: "complete-reviewed-map",
          summary: `Next step: ${failClosed.nextStep}. Inner stage: ${failClosed.innerStage}. Zero models are advertised until then; signing in or switching browser mode alone will not enable ${siteId}`,
          command: `maxrouter inspect ${siteId}`,
          steps: [`Collect the reviewed evidence named in the next step for ${siteId} (manual sign-in/Observe only preserves the session for mapping)`,
            "Add only evidenced selectors/driver wiring in a reviewed change (docs/BROWSER-MAPPING.md)",
            "Run: maxrouter doctor --json and confirm this site's map state is ready"] }
      : { id: "complete-reviewed-map",
          summary: `Complete a reviewed selector map for ${siteId}; no model test can run before that`,
          command: `maxrouter inspect ${siteId}`,
          steps: [`Run: maxrouter inspect ${siteId} (signed-in/guest page observed manually; never bypass a challenge)`,
            "Review the observed composer/send/assistant/picker controls and add only evidenced selectors to browser.json (docs/BROWSER-MAPPING.md)",
            "Run: maxrouter doctor --json and confirm this site's map state is ready"] }
  } else if (mapState === "picker-missing") {
    toolCall = { advertised: false, reason: "picker-missing",
      detail: "chat map is present but no reviewed model picker is configured, so no selectable model can be discovered or advertised" }
    nextAction = { id: "configure-reviewed-picker",
      summary: `Configure a reviewed model picker for ${siteId} (modelSelect, or the complete modelTrigger/modelOptions/modelIdAttribute triple)`,
      command: `maxrouter inspect ${siteId}`,
      steps: [`Run: maxrouter inspect ${siteId} and review the model picker controls`,
        "Add the evidenced picker selectors to browser.json (docs/BROWSER-MAPPING.md)",
        "Run: maxrouter doctor --json and confirm pickerReady is true"] }
  } else if (mapState === "candidate" && identityExact) {
    // M34-8: a candidate structural driver is not a reviewed map;
    // neither an owner tool opt-in nor a tier claim read beside it
    // advertises tool_call until the map/driver is reviewed and
    // live-proven for this exact identity.
    toolCall = { advertised: false, reason: "candidate-driver-unreviewed",
      detail: "candidate structural driver only (not a reviewed map, liveChatVerified=false, live plugin proof pending owner sign-in), so no tool_call is advertised for this identity even with an owner opt-in or a recorded tier; opt-in is not a reviewed-map claim" }
    nextAction = { id: "complete-reviewed-map",
      summary: `Complete the reviewed map/driver proof for ${siteId} before enabling tools; do not rely on the candidate driver or an opt-in alone`,
      command: `maxrouter inspect ${siteId}`,
      steps: [`Run: maxrouter inspect ${siteId} signed in manually and review the observed controls`,
        "Add only evidenced selectors/driver wiring in a reviewed change (docs/BROWSER-MAPPING.md)",
        "Run: maxrouter doctor --json and confirm this site's map state is ready, then re-check this exact identity"] }
  } else if (!identityExact) {
    toolCall = { advertised: false, reason: "identity-required",
      detail: (mapState === "candidate"
        ? "candidate structural driver only (not a reviewed map, liveChatVerified=false, live plugin proof pending owner sign-in) and no exact model identity (model + guest/signed-in) was supplied"
        : "map is ready but no exact model identity (model + guest/signed-in) was supplied")
        + " and no claim is read here, so no tier or tool_call claim is made; a host may still hold an L4 claim this view cannot see" }
    nextAction = { id: "discover-exact-model",
      summary: `Discover the exact selectable model ID for ${siteId}, then check its readiness with that identity`,
      command: `maxrouter_models ${JSON.stringify({ site: siteId,
        ...(identity.accountId ? { account: identity.accountId } : {}) })}`,
      steps: [`Call maxrouter_models ${JSON.stringify({ site: siteId,
          ...(identity.accountId ? { account: identity.accountId } : {}) })} on the connected profile and pick an exact listed model ID (never invent one)`,
        `Call maxrouter_status with ${identity.accountId ? `account "${identity.accountId}", ` : ""}that model and auth ("guest" or "signed-in") to see its proven tier`,
        "Follow the next action that status returns for that exact identity"] }
  } else if (level >= 4) {
    toolCall = { advertised: true, reason: "l4-proven",
      detail: `L${level} proven for this exact identity (unexpired); tool_call is advertised for the sequential text-marker bridge, not native website tool calling` }
    nextAction = level >= 5
      ? { id: "retest-before-expiry",
          summary: "Nothing to enable: L5 Coding loop is proven; re-test before the claim expires to keep tool_call advertised",
          command: modelTestCommand(identity, 4),
          steps: [`Claim expires at ${new Date(flags.expiresAt).toISOString()}`,
            `Before then, re-run: ${modelTestCommand(identity, 4)} (explicit opt-in; sends nonce turns)`] }
      : { id: "optional-l5-host-probe",
          summary: "Nothing to enable: tool_call is already advertised at L4; L5 Coding loop additionally needs a host disposable-workspace coding-loop probe, which the built-in probe does not supply",
          command: modelTestCommand(identity, 5),
          steps: ["Supply a host modelTestProbeFactory with runCodingLoop (disposable workspace)",
            `Then run: ${modelTestCommand(identity, 5)} (explicit opt-in; sends turns and runs host tools in the disposable workspace)`] }
  } else if (optInEnabled) {
    toolCall = { advertised: true, reason: "opt-in-enabled",
      detail: `tool_call is advertised only because explicit owner opt-in is enabled${activeOptIn ? ` until ${new Date(activeOptIn.expiresAt).toISOString()}` : ""}; this model is ${level < 0 ? "untested" : `proven only to L${level}`} and opt-in is not a tested claim` }
    nextAction = { id: "run-model-test-l4",
      summary: "Prove the tool marker (explicit opt-in: sends fresh-nonce turns through the website UI, using site quota/history)",
      command: modelTestCommand(identity, 4),
      steps: [`Run: ${modelTestCommand(identity, 4)}`,
        "Tiers run in order L0..L4 with no skipping; blocked (challenge/login/rate limit) is inconclusive, never a pass"] }
  } else if (level < 0) {
    toolCall = { advertised: false, reason: "untested",
      detail: "no proven tier for this exact identity; discovery alone claims nothing and tool_call stays unadvertised until L4" }
    nextAction = { id: "run-model-test-l1",
      summary: "Run the dispatch-free model test first (L0 Listed + L1 Selectable; sends nothing)"
        + (optInStep ? "; or owner-enable tools untested via the toolOptIns config example in the steps" : ""),
      command: modelTestCommand(identity, 1),
      ...(optInGuidance?.configExample ? { configExample: optInGuidance.configExample } : {}),
      steps: [`Run: ${modelTestCommand(identity, 1)}`,
        "If L0/L1 pass, status will name the explicit opt-in L4 test as the next action",
        ...(optInStep ? [optInStep] : [])] }
  } else {
    toolCall = { advertised: false, reason: "below-l4",
      detail: `proven only to L${level} ${tier.label}; the L4 tool marker is unproven, so tool_call is not advertised` }
    nextAction = { id: "run-model-test-l4",
      summary: "Prove the tool marker (explicit opt-in: sends fresh-nonce turns through the website UI, using site quota/history)"
        + (optInStep ? "; or owner-enable tools untested via the toolOptIns config example in the steps" : ""),
      command: modelTestCommand(identity, 4),
      ...(optInGuidance?.configExample ? { configExample: optInGuidance.configExample } : {}),
      steps: [`Run: ${modelTestCommand(identity, 4)}`,
        "Tiers run in order with no skipping; blocked (challenge/login/rate limit) is inconclusive, never a pass",
        ...(optInStep ? [optInStep] : [])] }
  }
  return {
    site: siteId, model: identity.model, auth: identity.auth,
    ...(identity.mode ? { mode: identity.mode } : {}),
    ...(identity.modality ? { modality: identity.modality } : {}),
    ...(identity.provider ? { provider: identity.provider } : {}),
    identityExact,
    tier: { level, id: tier?.id ?? "untested", label: tier?.label ?? "Untested",
      display: tier ? `L${level} ${tier.label}` : "untested",
      expiresAt: level >= 0 ? flags.expiresAt : null },
    toolCall, map, nextAction
  }
}
/** One human line-block for a readiness object (doctor/status UX). */
export function formatReadiness(readiness) {
  const who = readiness.model
    ? `${readiness.site} ${readiness.model} (${readiness.auth ?? "auth unknown"})`
    : `${readiness.site} (no exact model identity)`
  return [
    `readiness ${who}: ${readiness.account ? `account ${readiness.account.label}; ` : ""}`
      + `tier ${readiness.tier.display}; map ${readiness.map.state}; `
      + `tool_call: ${readiness.toolCall.advertised ? "advertised" : "not advertised"} (${readiness.toolCall.reason}) — ${readiness.toolCall.detail}`,
    `  next: ${readiness.nextAction.summary}`,
    ...(readiness.nextAction.command ? [`  command: ${readiness.nextAction.command}`] : [])
  ].join("\n")
}

// ---- Multi-account projection -------------------------------------------
// One account = one isolated browser profile on one site. The label is
// user-chosen display text only; the accountId is the stable machine
// selector. Neither an email address nor a cookie value (nor the
// profile UUID) is ever part of this projection: an email/cookie/URL-
// shaped label is refused and falls back to "Account N" instead of
// being echoed into doctor/status/host output. Account 1 is the
// migrated pre-multi-account connection: it keeps the legacy provider
// route and the omitted MCP `account` selector (see hostAccountNaming
// and docs/ACCOUNTS.md). Tested claims are per account: callers must
// pass only this account's flags; nothing is inherited across accounts.
const ACCOUNT_STATES = ["connected", "not-connected", "needs-sign-in", "disabled", "unknown"]
function accountIndex(value) {
  return Number.isInteger(value) && value >= 1 && value <= 99 ? value : 1
}
export function sanitizeAccountLabel(label, index = 1) {
  const fallback = `Account ${accountIndex(index)}`
  if (typeof label !== "string" || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label)) return fallback
  const cleaned = label.trim().replace(/\s+/g, " ")
  if (!cleaned || cleaned.length > 40
    || /[@=;<>\\/"'`\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(cleaned)
    || cleaned.includes("://")) return fallback
  return cleaned
}
function accountProjection(account = {}) {
  // Accept the registry shape (id/slot/isActive) and the projection
  // shape (accountId/index/active) interchangeably.
  const index = accountIndex(account?.index ?? account?.slot)
  const enabled = account?.enabled !== false
  const state = !enabled ? "disabled"
    : ACCOUNT_STATES.includes(account?.state) ? account.state : "unknown"
  const active = typeof account?.isActive === "boolean" ? account.isActive
    : typeof account?.active === "boolean" ? account.active : index === 1
  return {
    accountId: validAccountId(account?.accountId ?? account?.id),
    label: sanitizeAccountLabel(account?.label, index),
    index, slot: index, enabled, state, active,
    // The omitted MCP `account` selector means the active account
    // (the migrated Account 1 until another account is made active).
    isDefault: active
  }
}
/**
 * Per-account readiness: modelReadiness for this account only, with the
 * account label named and exactly one next step. A disabled,
 * not-connected or needs-sign-in account advertises no tool_call and
 * its next step is the account action, whatever tier/map state says.
 * `state: "unknown"` (offline doctor) delegates without inventing a
 * connection state.
 */
export function accountReadiness({ site, account = {},
  ambiguousDefaultCount = null, accountId: _sharedAccountId, ...rest } = {}) {
  // H43-9: a shared/top-level accountId never overrides this
  // account's own selector; the projected account is the only
  // identity a per-account readiness command may name.
  const rawProjected = accountProjection(account)
  // H70 beyond-cap: a supplied-but-invalid account selector must
  // never fall back to the omitted (default-account) selector in
  // readiness commands; fail closed naming the selector stage.
  const suppliedId = account?.accountId ?? account?.id
  if (suppliedId !== undefined && suppliedId !== null
    && rawProjected.accountId === null) {
    const base = modelReadiness({ site, ...rest, accountId: null })
    return { ...base, account: { ...rawProjected, isDefault: false },
      toolCall: { advertised: false, reason: "account-id-invalid",
        detail: `the supplied account selector for ${base.site} is not a valid account id (inner stage account-default-selection), so no default-account command is offered and nothing is advertised; the invalid value is not shown` },
      nextAction: { id: "fix-account-selector",
        summary: "Use the exact account id from the accounts list, or omit the selector only for the one active account",
        command: null,
        steps: ["List accounts in your host and copy the exact account id",
          "Retry with that exact selector; do not omit it unless this is the single active account"] } }
  }
  // Ambiguous default selection (cycle 57 H56-11): when the site
  // does not have exactly one active account, the omitted MCP
  // `account` selector does not name this account, so it is never
  // projected as the default and its readiness is keyed by the
  // exact accountId selector instead of the omitted one.
  const ambiguousDefault = Number.isInteger(ambiguousDefaultCount)
    && ambiguousDefaultCount >= 0 && ambiguousDefaultCount !== 1
  const projected = ambiguousDefault
    ? { ...rawProjected, isDefault: false, ambiguousDefault: true,
        activeAccountCount: ambiguousDefaultCount }
    : rawProjected
  const base = modelReadiness({ site, ...rest,
    accountId: projected.isDefault ? null : projected.accountId })
  const named = { ...base, account: projected }
  const siteId = base.site
  const label = projected.label
  if (projected.state === "disabled") return { ...named,
    toolCall: { advertised: false, reason: "account-disabled",
      detail: `account ${label} is disabled on ${siteId}; its models are hidden from hosts and nothing is dispatched or discovered for it` },
    nextAction: { id: "enable-account",
      summary: `${label}: enable this account to use its ${siteId} models again`,
      command: null,
      steps: [`In your host, open MaxRouter · ${siteId} · ${label} and choose Enable ${label}`,
        "Enabling keeps the existing sign-in; no new login or cookie entry is needed",
        "Then refresh models and follow the readiness next step for the exact model"] } }
  if (projected.state === "not-connected") return { ...named,
    toolCall: { advertised: false, reason: "account-not-connected",
      detail: `account ${label} has no connected ${siteId} profile yet, so no model or tool_call is advertised for it` },
    nextAction: { id: "connect-account",
      summary: `${label}: connect this account on ${siteId} before choosing a model`,
      command: null,
      steps: [`In your host, open MaxRouter · ${siteId} · ${label} and choose Connect website (guest where the site permits it, otherwise sign in yourself in the isolated browser window)`,
        "Or choose Paste own-site cookies and use the masked prompt for this site only; never paste a cookie into chat, config or an issue",
        "After connecting, refresh models and pick an exact listed model ID"] } }
  if (projected.state === "needs-sign-in") return { ...named,
    toolCall: { advertised: false, reason: "account-needs-sign-in",
      detail: `account ${label} is no longer signed in on ${siteId}; no model or tool_call is advertised until you sign in again` },
    nextAction: { id: "sign-in-account",
      summary: `${label}: sign in again on ${siteId} in this account's isolated browser window`,
      command: null,
      steps: [`In your host, open MaxRouter · ${siteId} · ${label} and choose Connect website`,
        "Complete the website's own sign-in yourself (including its Google button where offered); the plugin never asks for your password",
        "Or choose Paste own-site cookies and use the masked prompt for this site only",
        "After signing in, refresh models; other accounts are not affected"] } }
  if (ambiguousDefault) return { ...named,
    toolCall: { advertised: false,
      reason: "ambiguous-default-account",
      detail: `${ambiguousDefaultCount} accounts on ${siteId} are marked active/default (inner stage account-default-selection), so the omitted account selector does not prove ${label} is the account a host call would use; no model or tool_call is advertised for ${label} until exactly one account is active or every call names its exact selector` },
    nextAction: { id: "select-account-explicitly",
      summary: `${label}: make exactly one ${siteId} account active, or select this account explicitly on every call`,
      command: null,
      steps: [`Select this account explicitly with account: ${JSON.stringify(projected.accountId)} on MaxRouter model/status/chat calls for ${siteId}; do not omit the account selector while ${ambiguousDefaultCount} accounts are marked active`,
        `Or in your host, open MaxRouter · ${siteId} and make exactly one account active (the omitted selector then names that one account)`,
        "Then refresh models and follow the readiness next step for the exact model on that one account"] } }
  return { ...named,
    nextAction: { ...base.nextAction,
      summary: `${label}: ${base.nextAction.summary}` } }
}
/**
 * Project every account of one site, in index order. Each account may
 * carry its own model/auth/tested identity; the site map is shared.
 * Duplicate or missing accountIds/indexes fail closed
 * (BROWSER_ACCOUNT_INVALID) instead of merging two accounts. A site
 * without exactly one active account (H56-11) never projects two
 * defaults: the affected accounts fail closed above with the exact
 * selector next step instead of a false-green default readiness.
 */
export function accountsReadiness({ site, accounts = [], ...shared } = {}) {
  if (!Array.isArray(accounts)) throw new Error("BROWSER_ACCOUNT_INVALID")
  const seenIds = new Set(), seenIndexes = new Set()
  const entries = accounts.map((account) => {
    const { model, auth, mode, modality, provider, tested, toolOptIn, ...identity } = account ?? {}
    const projected = accountProjection(identity)
    if (!projected.accountId || seenIds.has(projected.accountId)
      || seenIndexes.has(projected.index))
      throw new Error("BROWSER_ACCOUNT_INVALID")
    seenIds.add(projected.accountId); seenIndexes.add(projected.index)
    return { projected, account, identity: { model, auth, mode, modality, provider, tested, toolOptIn } }
  })
  const activeCount = entries
    .filter((entry) => entry.projected.active).length
  const defaultBroken = entries.length > 1 && activeCount !== 1
  return entries.sort((a, b) => a.projected.index - b.projected.index)
    .map(({ projected, account, identity }) => accountReadiness({
      site, account, ...shared, ...identity,
      ambiguousDefaultCount: defaultBroken
        && (activeCount > 1 ? projected.active : projected.enabled)
        ? activeCount : null }))
}
/**
 * Host/MCP naming design (docs/ACCOUNTS.md): Account 1 keeps the
 * pre-multi-account route `maxrouter-<site>` (legacy alias
 * `multiverse-<site>`) and is selected in MCP by omitting `account`.
 * Later accounts get `maxrouter-<site>--<accountId>` routes and are
 * selected with `account: "<accountId>"` on the same MCP tools; there
 * are no per-account tool names. Renaming changes only the display
 * name, never the route or selector.
 */
export function hostAccountNaming({ site, siteLabel, account = {} } = {}) {
  const projected = accountProjection(account)
  const siteId = readinessToken(site, 64)
  if (!siteId || (!projected.active && !projected.accountId)
    || (projected.index !== 1 && !projected.accountId))
    throw new Error("BROWSER_ACCOUNT_INVALID")
  const name = sanitizeAccountLabel(siteLabel, 1) === "Account 1" && siteLabel !== "Account 1"
    ? siteId : String(siteLabel).trim().replace(/\s+/g, " ").slice(0, 40)
  // The legacy route stays with slot 1 (the migrated connection);
  // the omitted MCP selector follows the active account instead.
  return projected.index === 1
    ? { providerRoute: `maxrouter-${siteId}`,
        // DeepSeek Chat postdates the rename: no legacy alias.
        legacyRoute: siteId === "deepseek" ? null : `multiverse-${siteId}`,
        displayName: `MaxRouter · ${name} · ${projected.label}`,
        mcpAccount: projected.active ? null : projected.accountId,
        isDefault: projected.active }
    : { providerRoute: `maxrouter-${siteId}--${projected.accountId}`, legacyRoute: null,
        displayName: `MaxRouter · ${name} · ${projected.label}`,
        mcpAccount: projected.active ? null : projected.accountId,
        isDefault: projected.active }
}
/** Add/remove/rename/enable/disable UX copy, label-sanitized. */
export function accountManagementCopy({ siteLabel = "this site", label, index = 1 } = {}) {
  const name = sanitizeAccountLabel(label, index)
  const site = String(siteLabel).trim().replace(/\s+/g, " ").slice(0, 40) || "this site"
  return {
    add: { title: `Add account on ${site}`,
      detail: "The new account gets its own isolated browser profile on this site; "
        + "existing accounts keep their sign-ins, models and conversations. "
        + "Name it with a short label you recognise (for example Work or Personal); "
        + "do not use an email address as the label. Connect it with Connect website "
        + "(guest where permitted, otherwise sign in yourself) or Paste own-site cookies "
        + "through the masked prompt." },
    remove: { title: `Remove ${name}?`, confirm: `Remove ${name}`,
      detail: `Removing ${name} disconnects it from ${site}. You choose explicitly whether its local `
        + "isolated browser profile (including its saved sign-in on this machine) is deleted or kept; "
        + "nothing is deleted without that choice. It does not delete your website account "
        + "or your website history, and it does not affect your other accounts. "
        + "The active account cannot be removed: make another account active first. "
        + "Conversations using this account will stop working." },
    rename: { title: `Rename ${name}`,
      detail: "Renaming changes only the label shown in your host, doctor and status. "
        + "The sign-in, models, conversations and account selector stay exactly as they are." },
    disable: { title: `Disable ${name}?`, confirm: `Disable ${name}`,
      detail: `Disabling ${name} hides its ${site} models from hosts and stops discovery and `
        + "chat for this account. It keeps its sign-in and profile on this machine, "
        + "so enabling it again needs no new login. Other accounts keep working." },
    enable: { title: `Enable ${name}`,
      detail: `Enabling ${name} shows its ${site} models again with its existing sign-in. `
        + "Refresh models afterwards; if the website session has expired, status will "
        + "name signing in again as the next step." }
  }
}

// Offline diagnostics: never reads profile contents, sends
// credentials, or calls an API. It stats the profile directory and
// scans both config files (current and legacy) only for trust issues
// and executablePath/selectors presence; values are never echoed.
async function modeOf(path, kind) {
  try {
    const stat = await lstat(path)
    if (kind === "directory" ? !stat.isDirectory() : !stat.isFile()) return null
    return stat.mode & 0o7777
  } catch { return null }
}
// Only the allowlisted code prefix of an error is ever surfaced;
// raw option/selector values from browser.json are never echoed.
function errorCode(error, fallback) {
  const code = String(error?.message || "").split(":")[0]
  return /^[A-Z][A-Z0-9_]+$/.test(code) ? code : fallback
}
// One mapping shape for every site, even when options or custom
// selectors are unusable: the site inventory/auth facts still come
// from mappingReport, but selector-derived readiness is forced
// not-ready with the named error. Site defaults are never
// substituted, so a broken override on a mapped site (Duck/Gemma)
// cannot inherit the default map's chatReady/pickerReady.
function unusableMapping(site, code, existingBrowser = false) {
  return { ...mappingReport(site, site.selectors),
    chatReady: false, pickerReady: false, missing: [code], error: code,
    existingBrowser,
    ...(existingBrowser ? { authModes: ["existing-browser"] } : {}) }
}
// ---- Browser presence (unconfigured installs) ---------------------------
// A site with neither channel nor executablePath launches Google
// Chrome by default (runtime channel fallback), so an Edge-only or
// browser-less machine used to pass doctor and fail only at Connect
// with BROWSER_LAUNCH_FAILED. Doctor probes Chrome/Edge presence for
// exactly those unconfigured sites and warns naming the browser found
// (or not found) with the plain next step. Presence only: candidate
// paths are never shown, and nothing is launched.
/** Presence booleans only; fixture-injectable like securityWarnings. */
export async function probeBrowserPresence({
  platform = process.platform, env = process.env, fileExists = null
} = {}) {
  const candidates = browserCandidates(platform, env ?? {})
  const check = typeof fileExists === "function"
    ? fileExists : (path) => executableFile(path, platform)
  const found = async (paths) => (await Promise.all(paths.map(async (path) => {
    try { return (await check(path)) === true } catch { return false }
  }))).some(Boolean)
  const [chrome, msedge] = await Promise.all([
    found(candidates.chrome), found(candidates.msedge)])
  return { chrome, msedge }
}
/**
 * One browser check for the unconfigured sites, or null when every
 * site configures a browser (channel/executablePath). Missing Chrome
 * is a warning (ok:true), never a silent pass: Edge-only machines get
 * the explicit msedge step, browser-less machines get the install
 * step. A null presence means the probe itself failed.
 */
export function browserPresenceCheck({
  chrome = null, msedge = null, unconfiguredSiteIds = []
} = {}) {
  const siteIds = [...new Set((Array.isArray(unconfiguredSiteIds)
    ? unconfiguredSiteIds : [])
    .filter((id) => typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id)))]
  if (!siteIds.length) return null
  const sites = siteIds.join(", ")
  if (chrome === true) return { id: "browser", ok: true,
    detail: `No browser is configured for site(s) ${sites}, so Google Chrome will be used by default, `
      + "and Google Chrome was found on this computer. To use Microsoft Edge instead, "
      + 'set "channel": "msedge" for the site in browser.json.' }
  if (chrome === false && msedge === true) return {
    id: "browser", ok: true,
    detail: `No browser is configured for site(s) ${sites} and Google Chrome was not found on this computer, `
      + "but Microsoft Edge was found, so the unconfigured Chrome default falls back to Microsoft Edge. "
      + 'To pin it explicitly, set "channel": "msedge" for the site in browser.json.' }
  if (chrome === false && msedge === false) return {
    id: "browser", ok: false,
    detail: `No browser is configured for site(s) ${sites}, and neither Google Chrome nor Microsoft Edge `
      + "was found on this computer. Connect will fail with BROWSER_LAUNCH_FAILED until you "
      + "install Google Chrome or Microsoft Edge (or, if one is installed somewhere unusual, "
      + 'set "channel": "msedge" or an absolute executablePath for the site in browser.json), '
      + "then run doctor again." }
  return { id: "browser", ok: true, warning: true,
    detail: `No browser is configured for site(s) ${sites}, and Google Chrome / Microsoft Edge presence `
      + "could not be checked on this computer. Install Google Chrome, or "
      + 'set "channel": "msedge" for the site in browser.json if you use Microsoft Edge, '
      + "then run doctor again." }
}
/**
 * Checks for sites that explicitly configure "channel": "chrome" or
 * "channel": "msedge" (and no executablePath, which would override
 * the channel). An explicit channel is never silently substituted:
 * if that browser is missing, Connect fails, so doctor names the
 * missing browser and the exact alternatives. Presence booleans
 * only; candidate paths are never shown and nothing is launched.
 */
export function browserChannelChecks({
  chrome = null, msedge = null, chromeSiteIds = [], msedgeSiteIds = []
} = {}) {
  const clean = (ids) => [...new Set((Array.isArray(ids) ? ids : [])
    .filter((id) => typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id)))]
  const checks = []
  const edgeSites = clean(msedgeSiteIds)
  if (edgeSites.length) {
    const sites = edgeSites.join(", ")
    if (msedge === true) checks.push({ id: "browser-msedge", ok: true,
      detail: `Site(s) ${sites} explicitly use "channel": "msedge", and Microsoft Edge was found on this computer. No executablePath is needed for a standard Edge install; if you set one it overrides the channel.` })
    else if (msedge === false) checks.push({ id: "browser-msedge", ok: false,
      detail: `Site(s) ${sites} explicitly use "channel": "msedge", but Microsoft Edge was not found on this computer, and an explicit channel is never silently substituted, so Connect will fail with BROWSER_LAUNCH_FAILED. Install Microsoft Edge, or change the site to "channel": "chrome" if you use Google Chrome, or set an absolute executablePath to your Edge binary (executablePath overrides channel), then run doctor again.` })
    else checks.push({ id: "browser-msedge", ok: true, warning: true,
      detail: `Site(s) ${sites} explicitly use "channel": "msedge", but Microsoft Edge presence could not be checked on this computer. Confirm Microsoft Edge is installed (a standard install needs no executablePath), or set "channel": "chrome" for Google Chrome, then run doctor again.` })
  }
  const chromeSites = clean(chromeSiteIds)
  if (chromeSites.length) {
    const sites = chromeSites.join(", ")
    if (chrome === true) checks.push({ id: "browser-chrome", ok: true,
      detail: `Site(s) ${sites} explicitly use "channel": "chrome", and Google Chrome was found on this computer.` })
    else if (chrome === false) checks.push({ id: "browser-chrome", ok: false,
      detail: `Site(s) ${sites} explicitly use "channel": "chrome", but Google Chrome was not found on this computer, and an explicit channel is never silently substituted, so Connect will fail with BROWSER_LAUNCH_FAILED. Install Google Chrome, or change the site to "channel": "msedge" if you use Microsoft Edge, or set an absolute executablePath to your Chrome binary (executablePath overrides channel), then run doctor again.` })
    else checks.push({ id: "browser-chrome", ok: true, warning: true,
      detail: `Site(s) ${sites} explicitly use "channel": "chrome", but Google Chrome presence could not be checked on this computer. Confirm Google Chrome is installed, or set "channel": "msedge" for Microsoft Edge, then run doctor again.` })
  }
  return checks
}
async function bugMonitorReport() {
  try { return await bugMonitorSummary() }
  catch (error) {
    return { schemaVersion: 1, version: buildInfo().version, paths: null,
      error: errorCode(error, "BROWSER_BUG_MONITOR_UNSAFE"),
      totals: { events: 0, failures: 0, successes: 0 },
      bySite: {}, byOperation: {}, byOutcome: {}, byStage: {}, byErrorCode: {},
      byErrorClass: {}, bySection: {}, byToolLoopStage: {}, byDiagnosis: {},
      byRetrySafety: {}, byGuardReason: {}, byRoute: {}, byPhase: {}, byGate: {},
      integrity: { droppedLines: 0, oversized: false }, latestBySite: {},
      latest: [], latestFailures: [] }
  }
}
// Bug-monitor health: folder writable, last-event age,
// summary-file vs timeline consistency, timeline integrity,
// self-test state. Read-only: doctor never creates the folder or
// writes a particle; the synthetic self-test is the explicit
// `bugs self-test` command. The summary file is read through the
// bounded, symlink-refusing local-text helper (never an unbounded
// readFile that follows a planted symlink), and "healthy" must
// reflect corruption exactly: dropped/oversized timeline lines,
// duplicate/missing/out-of-order global sequence, started-without-
// terminal particles, and a missing/stale/oversized/untrusted/
// invalid summary file each make the check warn with the named
// reason instead of reading as healthy.
const BUG_SUMMARY_MAX_BYTES = 1_048_576
export async function bugMonitorHealthCheck(summary, now = Date.now(), { root } = {}) {
  const paths = bugMonitorPaths(root ? { root } : {})
  const dir = paths.events.slice(0, paths.events.length
    - "maxrouter-bugs.jsonl".length - 1)
  let folderState = "unknown"
  try {
    const dirStat = await lstat(dir)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()
      || localFileTrustIssues({ dir: dirStat }).some(trustIssueRefuses))
      folderState = "unsafe"
    else {
      await access(dir, constants.W_OK)
      folderState = "writable"
    }
  } catch (error) {
    folderState = error?.code === "ENOENT" ? "absent"
      : error?.code === "EACCES" || error?.code === "EPERM"
        ? "not-writable" : "unknown"
  }
  let consistent = false
  let summaryState = "unreadable"
  try {
    const text = readBoundedLocalText(paths.summary,
      BUG_SUMMARY_MAX_BYTES, {
        unreadable: "BUG_SUMMARY_UNREADABLE",
        tooLarge: "BUG_SUMMARY_OVERSIZED",
        untrusted: "BUG_SUMMARY_UNTRUSTED"
      })
    if (text === null) {
      // No summary file: consistent only when there is also no
      // timeline evidence it should summarize. A missing summary
      // beside recorded events (or a timeline file at all) is
      // corruption, named as such.
      const timelineExists = await lstat(paths.events)
        .then(() => true, () => false)
      consistent = !timelineExists
        && (summary?.totals?.events ?? 0) === 0
        && (summary?.selfTest?.count ?? 0) === 0
      summaryState = consistent ? "absent-empty" : "missing"
    } else {
      let fileSummary = null
      try { fileSummary = JSON.parse(text) } catch { /* invalid below */ }
      if (!fileSummary || typeof fileSummary !== "object"
        || Array.isArray(fileSummary)) {
        summaryState = "invalid"
      } else {
        // Stale means the file no longer describes the retained
        // timeline: totals alone can coincide after rotation or a
        // planted rewrite, so sequence range, first/last event,
        // integrity counters, self-test count, every tally,
        // per-site detail, latest rows and verdicts must all agree
        // with the derived summary (H81-13/M34-9: a tampered
        // verdict/tally beside matching totals is stale, never
        // consistent). Quarantine counters are excluded: they
        // record a past compaction of evidence that is no longer
        // in the timeline, so the derived summary legitimately
        // reads them as zero (H81-12). generatedAt must parse but
        // is not compared with lastAt: a future-dated retained
        // event would otherwise make every exact compaction
        // summary stale forever.
        const integrity = summary?.integrity ?? {}
        const fileIntegrity = fileSummary.integrity ?? {}
        const generatedAt = Date.parse(fileSummary.generatedAt ?? "")
        const canonical = (value, depth = 0) => {
          if (depth > 12) return '"<deep>"'
          if (value === null || typeof value !== "object")
            return JSON.stringify(value ?? null)
          if (Array.isArray(value))
            return `[${value.map((entry) =>
              canonical(entry, depth + 1)).join(",")}]`
          return `{${Object.keys(value).sort().map((key) =>
            `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`)
            .join(",")}}`
        }
        const sameField = (key) =>
          canonical(fileSummary[key] ?? null)
            === canonical(summary?.[key] ?? null)
        consistent = fileSummary.totals?.events === summary?.totals?.events
          && fileSummary.totals?.failures === summary?.totals?.failures
          && fileSummary.totals?.successes === summary?.totals?.successes
          && (fileSummary.totals?.evictedBeforeWindow ?? 0)
            === (summary?.totals?.evictedBeforeWindow ?? 0)
          && (fileSummary.seqRange?.first ?? null)
            === (summary?.seqRange?.first ?? null)
          && (fileSummary.seqRange?.last ?? null)
            === (summary?.seqRange?.last ?? null)
          && (fileSummary.firstAt ?? null) === (summary?.firstAt ?? null)
          && (fileSummary.lastAt ?? null) === (summary?.lastAt ?? null)
          && (fileSummary.selfTest?.count ?? 0)
            === (summary?.selfTest?.count ?? 0)
          && (fileSummary.selfTest?.lastAt ?? null)
            === (summary?.selfTest?.lastAt ?? null)
          && ["droppedLines", "deepNestedLines", "duplicateGlobalSeq",
            "missingGlobalSeq", "outOfOrderGlobalSeq",
            "startedWithoutTerminal", "evictedBeforeWindow"]
            .every((key) => (fileIntegrity[key] ?? 0)
              === (integrity[key] ?? 0))
          && (fileIntegrity.oversized === true)
            === (integrity.oversized === true)
          && ["bySite", "byOperation", "byOutcome", "byStage",
            "byErrorCode", "byErrorClass", "bySection", "byRoute",
            "byRouteTemplate", "byPhase", "byToolLoopStage",
            "byDiagnosis", "byRetrySafety", "byGuardReason", "byGate",
            "byCause", "byInnerStage", "byNextAction", "bySiteDetail",
            "latestBySite", "latest", "latestFailures", "verdicts",
            "unknownSite"].every(sameField)
          && !Number.isNaN(generatedAt)
        summaryState = consistent ? "consistent" : "stale"
      }
    }
  } catch (error) {
    consistent = false
    summaryState = error?.message === "BUG_SUMMARY_OVERSIZED" ? "oversized"
      : error?.message === "BUG_SUMMARY_UNTRUSTED" ? "untrusted"
      : "unreadable"
  }
  const integrity = summary?.integrity ?? {}
  const integrityIssues = [
    ...(integrity.droppedLines > 0
      ? [`droppedLines=${integrity.droppedLines}`] : []),
    ...(integrity.oversized === true ? ["oversized=true"] : []),
    ...(integrity.duplicateGlobalSeq > 0
      ? [`duplicateGlobalSeq=${integrity.duplicateGlobalSeq}`] : []),
    ...(integrity.missingGlobalSeq > 0
      ? [`missingGlobalSeq=${integrity.missingGlobalSeq}`] : []),
    ...(integrity.outOfOrderGlobalSeq > 0
      ? [`outOfOrderGlobalSeq=${integrity.outOfOrderGlobalSeq}`] : []),
    ...(integrity.startedWithoutTerminal > 0
      ? [`startedWithoutTerminal=${integrity.startedWithoutTerminal}`] : [])
  ]
  const lastAt = summary?.lastAt ?? null
  const lastEventAgeMs = lastAt && !Number.isNaN(Date.parse(lastAt))
    ? Math.max(0, now - Date.parse(lastAt)) : null
  const recordingEnabled = bugMonitorEnabled()
  const healthy = folderState === "writable" && consistent === true
    && recordingEnabled && !summary?.error
    && integrityIssues.length === 0
  // H23-4: corruption is a failed check, not a warning beside a
  // green report: an unsafe/not-writable folder, a summary error,
  // a missing/stale/invalid/oversized/untrusted/unreadable summary
  // file or timeline integrity issues fail doctor. Recording off
  // and a fresh absent-empty folder stay warnings only.
  const severe = folderState === "unsafe"
    || folderState === "not-writable"
    || Boolean(summary?.error)
    || integrityIssues.length > 0
    || ["missing", "stale", "invalid", "oversized", "untrusted",
      "unreadable"].includes(summaryState)
  return {
    id: "bug-monitor-health", ok: !severe,
    warning: !healthy,
    detail: `bug-monitor folder=${folderState} recording=${recordingEnabled ? "on" : "off"}`
      + ` lastEventAgeMs=${lastEventAgeMs ?? "none"}`
      + ` summaryConsistent=${consistent}`
      + ` summaryState=${summaryState}`
      + ` integrityIssues=${integrityIssues.length
        ? integrityIssues.join(",") : "none"}`
      + ` selfTests=${summary?.selfTest?.count ?? 0}`
      + ` lastSelfTestAt=${summary?.selfTest?.lastAt ?? "never"}`
      + (healthy ? "; run maxrouter bugs report for per-site verdicts."
        : "; next step: run maxrouter bugs self-test, then maxrouter bugs report.")
  }
}
// U9 (doctor root): while root migration is blocked, bug evidence
// can still live in the legacy diagnostics folder beside the
// active root. If doctor's summary read a different folder, name
// that instead of presenting the other folder's verdicts as the
// whole timeline. Paths are compared, never echoed.
export async function bugMonitorRootCheck(rootMigration, summary) {
  const root = rootMigration?.root
  const eventsPath = summary?.paths?.events
  if (!root || typeof root !== "string" || !eventsPath) return null
  if (!rootMigration.code
    && rootMigration.bugMonitorState !== "legacy-pending-migration")
    return null
  const legacyTimeline = join(root, "diagnostics", "maxrouter-bugs.jsonl")
  if (eventsPath === legacyTimeline) return null
  const legacyExists = await lstat(legacyTimeline)
    .then((stat) => stat.isFile(), () => false)
  if (!legacyExists) return null
  return { id: "bug-monitor-root", ok: true, warning: true,
    detail: "bug-monitor evidence also exists in the legacy diagnostics folder beside the still-active root (inner stage profile-root-migration), but the summary above read the current bug-monitor folder, so legacy events are not included in those verdicts. Next step: close the isolated MaxRouter browser windows and Magpie, run doctor again to finish migration, then run maxrouter bugs report. No path is shown." }
}
// M30-11: exact why/where/next step per bridge failure code. A
// timeout, unauthorized, occupied or cancelled bridge is not
// "setup still missing"; only not-connected/not-set-up earns the
// one-time setup path.
export function bridgeFailureGuidance(code, siteIds = []) {
  const sites = siteIds.length ? siteIds.join(", ") : "existing-browser sites"
  const setup = "One-time setup still missing: load the MaxRouter extension folder unpacked in your already-open Chrome/Edge (chrome://extensions, Developer mode, Load unpacked), run the existing-browser setup (extension ID is pinned; --extension-id may be omitted), confirm the registry file once (Windows), restart the browser once, keep it open, then re-run doctor. Exact steps: docs/EXISTING-BROWSER.md."
  switch (code) {
    case "EXISTING_BROWSER_NOT_CONNECTED":
    case "EXISTING_BROWSER_NOT_SET_UP":
      return `extension bridge not reachable at inner stage bridge-connect, so Connect for ${sites} will fail precisely instead of opening a second Chrome window. ${setup}`
    case "EXISTING_BROWSER_TIMEOUT":
      return `the extension bridge did not answer the doctor ping in time at inner stage op-deadline, so reachability for ${sites} is unproven; this is not proof setup is missing. Next step: check the already-open Chrome/Edge is responsive with the MaxRouter extension enabled, close any hung tab, then run doctor again; nothing was sent.`
    case "EXISTING_BROWSER_UNAUTHORIZED":
    case "EXISTING_BROWSER_IPC_UNTRUSTED":
      return `the local bridge refused the connection as unauthorized/untrusted at inner stage bridge-auth, so Connect for ${sites} will fail there. Next step: re-run maxrouter existing-browser setup for the browser that holds the extension, restart that browser once, keep it open, then run doctor again; nothing was sent.`
    case "EXISTING_BROWSER_IPC_OCCUPIED":
      return `another MaxRouter native host already owns the local bridge at inner stage bridge-listen, so this doctor ping could not prove Connect for ${sites}. Next step: close the other browser/profile using the bridge, keep the one Chrome/Edge with the extension open, then run doctor again; nothing was sent.`
    case "BROWSER_CANCELLED":
    case "BROWSER_OPERATION_CANCELLED":
      return `the doctor bridge ping was cancelled at inner stage bridge-connect before reachability for ${sites} was proven; no setup conclusion can be drawn from a cancelled probe. Next step: run doctor again and let the ping finish; nothing was sent.`
    case "EXISTING_BROWSER_RESPONSE_INVALID":
      return `the extension bridge reply failed shape validation at inner stage reply-shape, so reachability for ${sites} is unproven. Next step: reload the MaxRouter extension in chrome://extensions (or edge://extensions), restart the browser once, keep it open, then run doctor again; nothing was sent.`
    case "EXISTING_BROWSER_EXTENSION_ID_MISMATCH":
    case "EXISTING_BROWSER_EXTENSION_ID_INVALID":
      return `the loaded extension is an old or wrong copy at inner stage bridge-identity, so Connect for ${sites} must not use it. Next step: remove it in chrome://extensions (or edge://extensions), Load unpacked this package's extension folder, confirm the pinned identity, run setup again, restart the browser once, then run doctor again; nothing was sent.`
    case "EXISTING_BROWSER_TAB_FAILED":
      return `the bridge answered but could not open/focus a tab at inner stage tab-open, so Connect for ${sites} will fail there. Next step: open a regular (non-incognito) window in the already-open Chrome/Edge, check it can open a new tab, then run doctor again; nothing was sent.`
    default:
      return `the extension bridge probe failed at inner stage bridge-connect, so reachability for ${sites} is unproven and the exact cause is the code above, not an assumed missing setup. Next step: keep the already-open Chrome/Edge with the MaxRouter extension enabled open, run maxrouter existing-browser ping, then run doctor again; nothing was sent.`
  }
}
export async function runDoctor({
  browserProbe = null, existingBrowserProbe = null,
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : null
} = {}) {
  const checks = []
  // A relative/control-char env directory is refused before any file
  // is named: report it as the config check (code only, value never
  // echoed) instead of crashing doctor or probing the cwd.
  let trust, profileDirMode = null
  // Owner revision 2026-12-23: doctor is an entry point for the
  // one-time legacy -> maxrouter root migration, and always reports
  // which root is active. A blocked migration (running isolated
  // browser, another migrator, unsafe legacy root) is a warning
  // check with the precise code; the legacy root stays in use.
  // A migration that THROWS is different: doctor could not confirm
  // the active root at all, so it is a failed check below and the
  // report can never be ok:true with the failure swallowed.
  let rootMigration = null, rootMigrationError = null
  try {
    trust = configTrustReport()
    profileDirMode = await modeOf(profileRoot(), "directory")
  } catch (error) {
    const code = errorCode(error, "INVALID_BROWSER_ENV_PATH")
    return { ok: false, version: buildInfo().version, transport: "browser-ui-only",
      bugMonitor: await bugMonitorReport(),
      sites: [], checks: [{ id: "config", ok: false,
        detail: `${code}: a MaxRouter environment directory (config, browser profile or home) is not an absolute path, so nothing was read or honored. Set it to an absolute path locally; the value is not shown.` }] }
  }
  let config
  try { config = readBrowserConfig(); checks.push({ id: "config", ok: true }) }
  catch (error) {
    // Same report shape as the success path, exactly when config is broken.
    // Surface the precise allowlisted code, never raw config content.
    // Executable/selectors presence in either file still warns, even
    // though nothing from a refused/broken config was honored.
    const code = errorCode(error, "BROWSER_CONFIG_INVALID")
    const untrustedKinds = trust.sources
      .filter((source) => source.issues.some((issue) => !issue.endsWith("-group-writable")))
      .map((source) => source.kind)
    const detail = code === "BROWSER_CONFIG_UNTRUSTED"
      ? `${code}: ${untrustedKinds.length ? untrustedKinds.join(" and ") : "current or legacy"} browser.json `
        + "is a symlink, owned by another user, or world-writable (or its directory is), so it was refused and "
        + "not honored. Fix ownership/permissions locally; see the config-permissions warnings. No path or value is shown."
      : `${code}: invalid browser.json; see docs/BROWSER-MAPPING.md`
    const union = (key) => [...new Set(trust.sources.flatMap((source) => source[key]))]
    return { ok: false, version: buildInfo().version, transport: "browser-ui-only", sites: [],
      bugMonitor: await bugMonitorReport(),
      checks: [{ id: "config", ok: false, detail },
        ...securityWarnings({ platform, uid, profileDirMode, configSources: trust.sources,
          executableSiteIds: union("executableSiteIds"),
          selectorSiteIds: union("selectorSiteIds") })] }
  }
  // Migrate only after the trust scan and config read above, so a
  // broken/untrusted old config is reported exactly as found instead
  // of being silently moved first; a clean config then migrates and
  // the bug summary below reads the new bug-monitor folder.
  try { rootMigration = await ensureProfileRootMigrated() } catch (error) {
    // Keep only an allowlisted migration code (or the raw errno as a
    // bounded suffix); raw error text can carry local paths and is
    // never echoed. Anything else is the precise migration failure.
    const raw = errorCode(error, "")
    const known = ["BROWSER_PROFILE_MIGRATION_FAILED",
      "UNSAFE_BROWSER_PROFILE_DIRECTORY", "INVALID_BROWSER_ENV_PATH"]
    rootMigrationError = { code: known.includes(raw)
        ? raw : "BROWSER_PROFILE_MIGRATION_FAILED",
      errno: raw && !known.includes(raw) && /^[A-Z][A-Z0-9_]{1,31}$/.test(raw)
        ? raw : null }
  }
  profileDirMode = await modeOf(profileRoot(), "directory").catch(() => profileDirMode)
  const bugSummary = await bugMonitorReport()
  checks.push(await bugMonitorHealthCheck(bugSummary))
  const bugRootCheck = await bugMonitorRootCheck(rootMigration, bugSummary)
    .catch(() => null)
  if (bugRootCheck) checks.push(bugRootCheck)
  const nodeOk = Number(process.versions.node.split(".")[0]) >= 20
  checks.push({ id: "node", ok: nodeOk, ...(nodeOk ? {} : { detail: `Node ${process.versions.node} found; Node >= 20 is required` }) })
  if (rootMigrationError) {
    checks.push({ id: "profile-root", ok: false,
      detail: `${rootMigrationError.code}${rootMigrationError.errno ? ` (${rootMigrationError.errno})` : ""} at inner stage profile-root-migration: the one-time legacy -> maxrouter profile/diagnostics root migration failed before doctor could confirm which root is active, so configuration is not ready and nothing is reported as migrated. Next step: close the isolated MaxRouter browser windows and Magpie, check that ~/.local/share/maxrouter can exist as a directory you own (a file or symlink in its place blocks migration; move it aside yourself, doctor deletes nothing), then run doctor again; if it still fails, run maxrouter bugs bundle and send that file. No path or raw error text is shown.` })
  } else if (rootMigration) {
    // State and root kind only: doctor output never echoes local
    // paths (the MCP maxrouter_bug_bundle tool and `bugs bundle`
    // return the exact bundle path to the owner locally).
    const blocked = rootMigration.code !== null && rootMigration.code !== undefined
    // A refused config migration carries exact evidence: surface
    // why/where (innerStage)/next step instead of the generic
    // blocked-root text, which would also wrongly claim the legacy
    // root is still active when only the config merge refused.
    const migrationDetail = blocked
      ? sanitizedMigrationDetail(rootMigration) : null
    // H74-7: a blocked migration is not a green check with one
    // generic why. Transient blocks (browser running, another
    // migrator) warn with their exact next step; unsafe/failed/
    // conflict blocks fail, and no branch claims the legacy root
    // is active when only a config/bug-file step refused.
    const transientBlock = ["BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING",
      "BROWSER_PROFILE_MIGRATION_IN_PROGRESS"].includes(rootMigration.code)
    const bugFolderText = rootMigration.rootKind === "pinned"
      || platform === "win32"
      ? "the one bug-monitor folder beside the active root (run maxrouter bugs for its exact path)"
      : "the one folder ~/.local/share/maxrouter/bug-monitor/"
    const blockedDetail = migrationDetail
      ? `${migrationDetail.code} at inner stage ${migrationDetail.innerStage}${migrationDetail.file ? ` (file ${migrationDetail.file})` : ""}: ${migrationDetail.why}. Next step: ${migrationDetail.nextStep}. No path or file content is shown.`
      : rootMigration.code === "BROWSER_PROFILE_MIGRATION_BROWSER_RUNNING"
      ? `${rootMigration.code} at inner stage profile-root-migration: an isolated MaxRouter browser is running under the legacy root, so migration did not run and the legacy root stays active; nothing was moved or deleted. Next step: close the isolated MaxRouter browser windows and Magpie, then run doctor again.`
      : rootMigration.code === "BROWSER_PROFILE_MIGRATION_IN_PROGRESS"
      ? `${rootMigration.code} at inner stage profile-root-migration: another MaxRouter process is migrating the profile root, so this doctor run changed nothing. Next step: wait for that process to finish, then run doctor again.`
      : rootMigration.code === "UNSAFE_BROWSER_PROFILE_DIRECTORY"
      ? `${rootMigration.code} at inner stage profile-root-migration: a legacy/current profile, diagnostics or config directory or file is a symlink, not owned by this user, or otherwise unsafe, so migration refused and the affected files were left untouched. Next step: replace any symlink with a real directory/file you own (doctor deletes nothing), then run doctor again; if it persists, run maxrouter bugs bundle and send that file.`
      : blocked
      ? `${rootMigration.code} at inner stage profile-root-migration: the one-time migration step failed, so the active root is not confirmed migrated and affected files were left as found. Next step: close the isolated MaxRouter browser windows and Magpie, then run doctor again; if it persists, run maxrouter bugs bundle and send that file.`
      : null
    checks.push({ id: "profile-root",
      ok: !blocked || transientBlock,
      ...((blocked && transientBlock)
        || rootMigration.state === "both-exist" ? { warning: true } : {}),
      ...(migrationDetail ? { innerStage: migrationDetail.innerStage,
        nextStep: migrationDetail.nextStep, migrationDetail } : {}),
      detail: blockedDetail ?? (rootMigration.state === "both-exist"
          ? `Active profile root is the new maxrouter root; all bug-monitor output lives in ${bugFolderText} (maxrouter-bug-bundle.json inside it). A legacy opencode-multiverse-auth profile root also exists and is no longer used (left untouched; its old diagnostics folder was migrated out and deleted).`
          : `Active profile root is ${rootMigration.rootKind === "pinned" ? "the pinned root" : "the new maxrouter root"}${rootMigration.migratedNow ? " (migrated from the legacy opencode-multiverse-auth root just now)" : ""}; all bug-monitor output for all sites lives in ${bugFolderText} (timeline, summary, bundle, per-site logs; old diagnostics folders migrated there and deleted). No Node needed for the bundle: ask the host/agent to call the maxrouter_bug_bundle tool for the exact path.`) })
  }
  const sites = []
  const executableSiteIds = []
  const selectorSiteIds = []
  const executablePermissionSiteIds = []
  const unconfiguredSiteIds = []
  const chromeSiteIds = []
  const msedgeSiteIds = []
  const chromiumSiteIds = []
  for (const site of SITES) {
    let optionsValid = false, optionsError = null, mapping
    const options = Object.hasOwn(config.sites, site.id) ? config.sites[site.id] : {}
    // Presence warnings fire even when the options are otherwise
    // invalid (e.g. a relative executablePath): the value is present
    // in code-adjacent config either way, and is never echoed.
    const hasExecutable = Boolean(options && typeof options === "object"
      && typeof options.executablePath === "string" && options.executablePath)
    const hasSelectors = Boolean(options && typeof options === "object"
      && options.selectors && typeof options.selectors === "object"
      && !Array.isArray(options.selectors) && Object.keys(options.selectors).length)
    if (hasExecutable) executableSiteIds.push(site.id)
    if (hasSelectors) selectorSiteIds.push(site.id)
    const executableIssues = hasExecutable ? executablePathIssues(options.executablePath) : []
    // H81-8/M34-5/H43-4: channel/executablePath/selectors are
    // isolated-browser facts. On the default existing-browser path
    // a stale invalid value there must not fail doctor or flip the
    // site to isolated: it is a named warning, and the site stays
    // existing-browser. Every other option error stays a failure.
    const staleIsolated = []
    const intendedExisting = Boolean(options
      && typeof options === "object" && !Array.isArray(options)
      && options.existingBrowser !== false
      && (options.existingBrowser === undefined
        || options.existingBrowser === true))
    try {
      validateOptions(options)
      // A relative executablePath depends on the working directory
      // and is refused at use (optionsForSite); name it here too.
      if (executableIssues.includes("relative")) throw new Error("INVALID_BROWSER_EXECUTABLE")
      optionsValid = true
    } catch (error) {
      const code = errorCode(error, "INVALID_BROWSER_OPTIONS")
      if (intendedExisting && ["INVALID_BROWSER_CHANNEL",
        "INVALID_BROWSER_EXECUTABLE", "INVALID_SELECTORS"].includes(code)) {
        const { channel: _c, executablePath: _e, selectors: _s,
          ...restOptions } = options
        try {
          validateOptions(restOptions)
          optionsValid = true
          staleIsolated.push(code)
        } catch (restError) {
          optionsError = errorCode(restError, "INVALID_BROWSER_OPTIONS")
        }
      } else optionsError = code
    }
    if (executableIssues.some((issue) => issue !== "relative"))
      executablePermissionSiteIds.push(site.id)
    // Unconfigured = valid options with no browser choice at all;
    // an invalid channel/executablePath already fails by name above.
    const existingBrowser = optionsValid && existingBrowserEnabled(options)
    if (optionsValid && !existingBrowser && !hasExecutable && !options.channel)
      unconfiguredSiteIds.push(site.id)
    // Explicit channel (no executablePath overriding it): presence of
    // exactly that browser is checked; it is never substituted.
    // Channel presence is an isolated-browser fact: on the
    // default existing-browser path a stale channel value must
    // not false-FAIL doctor (H70 beyond-cap).
    if (optionsValid && !existingBrowser && !hasExecutable && options.channel === "chrome")
      chromeSiteIds.push(site.id)
    if (optionsValid && !existingBrowser && !hasExecutable && options.channel === "msedge")
      msedgeSiteIds.push(site.id)
    if (optionsValid && !existingBrowser && !hasExecutable && options.channel === "chromium")
      chromiumSiteIds.push(site.id)
    if (!optionsValid) mapping = unusableMapping(site, optionsError)
    else if (existingBrowser) {
      // Existing-browser mode needs no isolated selector map, channel
      // or executable: the reviewed extension driver is the map for
      // the four chat sites, and the other four fail closed.
      let report
      try {
        report = mappingReport(site, selectorMap(site, options.selectors))
      } catch (error) {
        // A stale/broken isolated selector map is diagnosed by
        // name as a warning on the existing-browser path (the
        // extension driver is the map there), never a failure and
        // never a crash; defaults describe the site inventory.
        staleIsolated.push(errorCode(error, "INVALID_SELECTORS"))
        report = mappingReport(site, site.selectors)
      }
      if (report) mapping = EXISTING_BROWSER_CHAT_SITES.includes(site.id)
        ? { ...report, chatReady: true, pickerReady: true, missing: [],
            error: null, existingBrowser: true,
            authModes: ["existing-browser"] }
        : { ...report, chatReady: false, pickerReady: false,
            missing: ["EXISTING_BROWSER_SITE_UNSUPPORTED"],
            error: "EXISTING_BROWSER_SITE_UNSUPPORTED",
            unsupportedByDesign: true,
            innerStage: failClosedSiteDetail(site.id, "discovery")?.innerStage ?? null,
            why: failClosedSiteDetail(site.id, "discovery")?.why ?? null,
            nextStep: failClosedSiteDetail(site.id, "discovery")?.nextStep ?? null,
            existingBrowser: true, authModes: ["existing-browser"] }
      checks.push({ id: `${site.id}-existing-browser`, ok: true,
        warning: true,
        detail: EXISTING_BROWSER_CHAT_SITES.includes(site.id)
          ? `${site.id} uses the default existing-browser mode: a tab in your already-open Chrome/Edge via the MaxRouter extension, no second Chrome window, no isolated profile, no cookie paste and no Confirm tab; after manual sign-in, models are discovered in the background and listed automatically. Live proof in your signed-in browser is still required; doctor cannot prove it offline.`
          // failClosedSiteDetail's message already ends with its
          // exact "Inner stage: ..." clause; appending it again
          // printed the stage twice in doctor warnings.
          : `${site.id} opens as a tab in your already-open browser by default for manual sign-in/watch. ${failClosedSiteDetail(site.id, "connect")?.message ?? "Discovery/chat fail closed with zero models."}` })
    }
    else try {
      const report = mappingReport(site, selectorMap(site, options.selectors))
      // mapping.error is always present (null when chat-ready) so
      // every site's mapping has identical keys. A lone named code
      // in missing (mappingReport's invalid-map fallback) keeps
      // its own name instead of being relabelled mapping-required.
      const candidateArena = site.id === "arena" && !hasSelectors
      const error = report.chatReady || candidateArena ? null
        : report.missing.length === 1 && /^[A-Z][A-Z0-9_]+$/.test(report.missing[0])
          ? report.missing[0] : "BROWSER_MAPPING_REQUIRED"
      mapping = { ...report, error, existingBrowser: false }
    } catch (error) { mapping = unusableMapping(site, errorCode(error, "INVALID_SELECTORS")) }
    // mappingReady is exactly mapping.chatReady: one source of truth.
    const mappingReady = mapping.chatReady
    let executableFound = null
    if (hasExecutable && !existingBrowser) {
      // A relative path is refused, never probed against the cwd.
      if (executableIssues.includes("relative")) executableFound = false
      else try {
        // A directory passes X_OK but is not a browser executable.
        // X_OK is POSIX-only: Windows has no execute bit (the
        // .exe shape and the ACL trust check above decide), and
        // access(X_OK) there does not prove executability -- the
        // same platform gate executableFile/requireSetupFile use.
        executableFound = (await stat(options.executablePath)).isFile()
        if (executableFound && platform !== "win32")
          await access(options.executablePath, constants.X_OK)
      } catch { executableFound = false }
    }
    // authModes/guestEligible/manualGoogleStatus are read from the
    // mapping report, never from site.anonymous: an anonymous
    // landing page (AskAI) is not an observed guest chat.
    // Doctor is offline and reads no connections, so it names only the
    // migrated default account (Account 1) with state "unknown"; the
    // host/status projection lists every account with its real state.
    // Bug monitor summary for EVERY site: basename/count/exact last
    // stage+code+diagnosis+retry only — never the path, event
    // contents, or any credential. Offline, from the one summary.
    const bugMonitor = siteBugMonitorSummary(bugSummary, site.id)
    // Effective browser class/channel per site (closed enums only;
    // the executable path is never shown). Bundled Chromium and a
    // channel silently overridden by executablePath warn: pages can
    // load while Duck.ai refuses chat POSTs with HTTP 418.
    const browser = optionsValid ? effectiveBrowser(options) : null
    if (!existingBrowser && browser?.bundledChromium) checks.push({
      id: `${site.id}-browser-class`, ok: true, warning: true,
      detail: `${site.id} uses bundled Chromium (effective channel: ${browser.effectiveChannel ?? "custom executable"}), not Google Chrome/Microsoft Edge: sites such as Duck.ai may load and list models yet refuse chat requests (HTTP 418). Install Google Chrome or set "channel": "chrome" (or "msedge" for Edge) for ${site.id} in browser.json, then reconnect. The executable path is not shown.` })
    if (!existingBrowser && browser?.channelOverridden) checks.push({
      id: `${site.id}-browser-override`, ok: true, warning: true,
      detail: `${site.id}: executablePath overrides the configured channel "${browser.configuredChannel}", so that channel is not used; the effective browser class is ${browser.browserClass}. Remove executablePath to use the channel, or remove the channel to keep the custom executable. The path is not shown.` })
    if (site.id === "deepseek" && mappingReady) checks.push({
      id: "deepseek-login-gated", ok: true, warning: true,
      detail: "deepseek: structural driver ready (DeepThink/Search toggle modes; no model selector), but login-gated with no guest chat and plugin live proof pending owner manual sign-in in the isolated profile. Terms bar robot/automatic capture-copying and account sharing, free chat has an unpublished daily quota (never unlimited), data is stored/processed in China: explicit opt-in at owner account risk. Signed-out listing fails closed with zero modes." })
    sites.push({ id: site.id, url: site.url, bugMonitor, browser, existingBrowser, readiness: accountReadiness({ site: site.id, account: { label: "Account 1", index: 1, enabled: true, state: "unknown" }, mapping, toolOptIns: optionsValid && !existingBrowser ? options.toolOptIns ?? [] : [] }), authModes: [...mapping.authModes], manualGoogleStatus: mapping.manualGoogleStatus, manualGoogleEvidence: mapping.manualGoogleEvidence, guestEligible: mapping.guestEligible, maxConversations: optionsValid ? options.maxConversations ?? 8 : 8, conversationIdleMs: optionsValid ? options.conversationIdleMs ?? 1200000 : 1200000, optionsValid, mappingReady, mapping, executableFound, channel: optionsValid ? options.channel ?? null : null, liveChatVerified: false })
    // Every failure is named in detail; no priority order may hide
    // a mapping failure behind an executable/picker failure.
    // pickerReady blocks ok separately from mappingReady: without
    // a reviewed picker, model discovery fails closed with
    // BROWSER_CATALOGUE_UNAVAILABLE, so a chat-ready map alone is
    // not configuration-ready. Picker state is only named when it
    // was actually determined (valid options and selectors); a
    // broken selector map already names its own error.
    const failures = []
    const warnings = []
    if (staleIsolated.length) warnings.push(
      `${[...new Set(staleIsolated)].join(", ")}: stale isolated-browser `
      + `config (channel/executablePath/selectors) for ${site.id} is invalid `
      + "but irrelevant on the default existing-browser path, so it does "
      + "not fail doctor and no isolated browser is launched for it. "
      + "Next step: remove or fix that isolated config in browser.json "
      + "before ever setting existingBrowser:false for this site; "
      + "no raw value is shown.")
    if (!optionsValid) failures.push(optionsError === "INVALID_BROWSER_CHANNEL"
      ? 'INVALID_BROWSER_CHANNEL: channel must be exactly "chrome" (Google Chrome), "msedge" (Microsoft Edge, not "edge") or "chromium" (bundled Chromium); or remove channel and set an absolute executablePath instead (executablePath overrides channel). Check browser.json locally; no raw option value is shown.'
      : optionsError === "INVALID_BROWSER_EXECUTABLE"
        ? 'INVALID_BROWSER_EXECUTABLE: executablePath must be a non-empty absolute path to a trusted local browser binary (it overrides channel); for a standard Microsoft Edge install remove executablePath and set "channel": "msedge" instead ("chrome" for Google Chrome). Check browser.json locally; no raw option value is shown.'
        : `${optionsError}: Invalid site options; check browser.json locally. No raw option value is shown.`)
    else if (mapping.error === "BROWSER_MAPPING_REQUIRED")
      failures.push(failClosedSiteDetail(site.id, "discovery", "isolated")
        ? `${failClosedSiteDetail(site.id, "discovery", "isolated").message} Missing controls: ${mapping.missing.join(", ")}.`
        : `BROWSER_MAPPING_REQUIRED: configure ${mapping.missing.join(", ")}; follow docs/BROWSER-MAPPING.md`)
    else if (mapping.error === "EXISTING_BROWSER_SITE_UNSUPPORTED")
      // By-design fail-closed, not a broken install: a warning, so
      // a correctly set-up machine can reach a green doctor. The
      // runtime still refuses discovery/chat for this site.
      warnings.push(failClosedSiteDetail(site.id, "discovery")?.message
        ?? "EXISTING_BROWSER_SITE_UNSUPPORTED: discovery/chat fail closed with zero models.")
    else if (mapping.error)
      failures.push(`${mapping.error}: custom selectors are invalid; fix browser.json locally. Site defaults are not substituted.`)
    if (optionsValid && !mapping.pickerReady
      && (!mapping.error || mapping.error === "BROWSER_MAPPING_REQUIRED"))
      failures.push(site.id === "arena" && !hasSelectors
        ? "ARENA_CANDIDATE_STRUCTURAL: no CSS selector map is pinned (chatReady/pickerReady stay false, liveChatVerified=false); the candidate driver lists/dispatches only when every role/accessible-name locator validates uniquely on the current signed-in page, otherwise it fails closed with zero dispatch. Do not configure guessed selectors; live plugin proof is pending owner sign-in in the isolated browser."
        : "BROWSER_CATALOGUE_UNAVAILABLE: model picker is not ready (pickerReady is false); configure a reviewed model picker (modelSelect or the complete modelTrigger/modelOptions/modelIdAttribute triple).")
    if (!existingBrowser && executableIssues.some((issue) => issue === "owner" || issue === "writable"))
      failures.push("INVALID_BROWSER_EXECUTABLE: executablePath target or its parent directory is owned by another user, world-writable, or writable by other users under its Windows ACL; it will be refused instead of run. The path is not shown.")
    // Warning-level trust issues (group-writable, acl-unverified)
    // still run, but the site check must carry warning:true with
    // them named -- an ok site check beside a permissions warning
    // reads as verified-clean, which acl-unverified explicitly is
    // not. State and warning never disagree.
    else if (!existingBrowser && executableIssues.some((issue) =>
      issue === "group-writable" || issue === "acl-unverified"))
      warnings.push(`executablePath trust warning (${executableIssues
        .filter((issue) => issue === "group-writable"
          || issue === "acl-unverified").join(", ")}): the target still runs, but its trust is not verified clean; see the ${site.id}-executable-permissions warning. The path is not shown.`)
    if (!existingBrowser && executableFound === false && !executableIssues.includes("relative"))
      failures.push('INVALID_BROWSER_EXECUTABLE: the configured executablePath was not found or is not an executable file, and no browser was substituted. Fix the absolute path locally (the value is not shown), or remove executablePath and set "channel": "msedge" for Microsoft Edge ("chrome" for Google Chrome) so the standard install is used; executablePath overrides channel when both are set.')
    checks.push({ id: site.id, ok: failures.length === 0,
      ...(failures.length === 0 && warnings.length ? { warning: true } : {}),
      detail: failures.length ? [...failures, ...warnings].join(" | ")
        : warnings.length ? warnings.join(" | ")
        : "Mapping and model picker present, not live-verified. Browser/site access must be checked locally." })
  }
  if (chromiumSiteIds.length) checks.push({
    id: "browser-chromium", ok: true, warning: true,
    detail: `Site(s) ${chromiumSiteIds.join(", ")} explicitly use "channel": "chromium" (bundled Chromium): its presence is not probed by doctor and sites such as Duck.ai may refuse chat requests (HTTP 418) on it. Install Google Chrome and set "channel": "chrome" (or "msedge" for Edge) for a supported browser, then run doctor again.` })
  if (unconfiguredSiteIds.length || chromeSiteIds.length || msedgeSiteIds.length) {
    // A failed probe warns as unknown; it never crashes doctor or
    // silently claims a browser is present.
    let presence = { chrome: null, msedge: null }
    try {
      const probed = typeof browserProbe === "function"
        ? await browserProbe() : await probeBrowserPresence()
      presence = {
        chrome: probed?.chrome === true ? true : probed?.chrome === false ? false : null,
        msedge: probed?.msedge === true ? true : probed?.msedge === false ? false : null
      }
    } catch { /* keep unknown presence */ }
    const browserCheck = browserPresenceCheck({ ...presence, unconfiguredSiteIds })
    if (browserCheck) checks.push(browserCheck)
    checks.push(...browserChannelChecks({ ...presence, chromeSiteIds, msedgeSiteIds }))
  }
  checks.push(...securityWarnings({ platform, uid, profileDirMode, executableSiteIds, selectorSiteIds,
    executablePermissionSiteIds, configSources: trust.sources }))
  // Default-path bridge reachability, said plainly: Connect opens a
  // tab in the already-open browser only when the extension bridge
  // answers; otherwise it fails with setup guidance and never
  // launches a second Chrome window. The probe is the same
  // token-authenticated ping the CLI uses (no site tab is opened).
  // A missing bridge is a setup-required failure only when at
  // least one site uses the default existing-browser path.
  const existingSiteIds = sites.filter((site) => site.existingBrowser)
    .map((site) => site.id)
  let existingBrowserBridge = { reachable: null, code: null,
    siteIds: existingSiteIds }
  if (existingSiteIds.length) {
    try {
      const probe = typeof existingBrowserProbe === "function"
        ? existingBrowserProbe
        : () => sendExistingBrowserCommand(
          { type: "ping", requestId: "doctor-ping-1" },
          { timeoutMs: 3_000 })
      const ping = await probe()
      // Fail closed on a malformed/unexpected ping reply (cycle 16
      // U1): only a plain object with a boolean ok, a matching
      // requestId when present, coherent error/version fields may
      // pass as reachable. Garbage (null, a string, {}, ok:"yes",
      // versionSkew without ok, ok:true carrying an error) is a
      // named reply-shape failure, never reachable.
      const pingPlain = ping && typeof ping === "object"
        && !Array.isArray(ping)
      const versionShape = (v) => v === undefined
        || /^(?:\d+\.\d+|unknown)$/.test(v || "")
      const pingMalformed = !pingPlain || typeof ping.ok !== "boolean"
        || (ping.requestId !== undefined
          && ping.requestId !== "doctor-ping-1")
        || (ping.versionSkew !== undefined
          && typeof ping.versionSkew !== "boolean")
        || (ping.identityMismatch !== undefined
          && typeof ping.identityMismatch !== "boolean")
        || (ping.extensionId !== undefined
          && !/^[a-p]{32}$/.test(ping.extensionId || ""))
        || (ping.expectedExtensionId !== undefined
          && !/^[a-p]{32}$/.test(ping.expectedExtensionId || ""))
        || !versionShape(ping.extensionVersion)
        || !versionShape(ping.hostVersion)
        || !versionShape(ping.clientVersion)
        || (ping.ok === true && (ping.error !== undefined
          || ping.errorStage !== undefined || ping.field !== undefined))
        || (ping.ok === false
          && !/^[A-Z][A-Z0-9_]{2,63}$/.test(ping.error || ""))
        || (ping.errorStage !== undefined
          && !/^[a-z][a-z0-9-]{0,63}$/.test(ping.errorStage || ""))
      if (pingMalformed) {
        const code = "EXISTING_BROWSER_RESPONSE_INVALID"
        existingBrowserBridge = { reachable: false, code,
          innerStage: "reply-shape", siteIds: existingSiteIds }
        checks.push({ id: "existing-browser-bridge", ok: false,
          detail: `${code} at inner stage reply-shape: the extension bridge answered the doctor ping with a malformed or unexpected reply, so reachability is unproven and Connect for ${existingSiteIds.join(", ")} must not be treated as ready. Next step: reload the MaxRouter extension in chrome://extensions (or edge://extensions), restart the browser once, keep it open, then run doctor again; nothing was sent.` })
      } else if (ping.ok === false) {
        const code = ping.error
        const stage = ping.errorStage || null
        existingBrowserBridge = { reachable: false, code,
          ...(stage ? { innerStage: stage } : {}),
          siteIds: existingSiteIds }
        checks.push({ id: "existing-browser-bridge", ok: false,
          detail: `${code}${stage ? ` at inner stage ${stage}` : ""}: ${bridgeFailureGuidance(code, existingSiteIds)}` })
      } else {
        // M30-7: the versionSkew boolean alone proves nothing.
        // Pairing is proven only when extension and host versions
        // are both reported, equal, not "unknown", the skew flag
        // agrees, and any identity/client fields present agree;
        // anything less is reachable-but-unproven (warning), and
        // a contradiction is named skew even when the boolean
        // claims otherwise.
        const ver = (v) => /^(?:\d+\.\d+)$/.test(v || "") ? v : "unknown"
        const extensionVersion = ver(ping.extensionVersion)
        const hostVersion = ver(ping.hostVersion)
        const clientVersion = ping.clientVersion === undefined
          ? null : ver(ping.clientVersion)
        const identityMismatch = ping.identityMismatch === true
          || (ping.extensionId && ping.expectedExtensionId
            && ping.extensionId !== ping.expectedExtensionId)
        const versionsDiffer = extensionVersion !== "unknown"
          && hostVersion !== "unknown"
          && extensionVersion !== hostVersion
        const clientDiffers = clientVersion !== null
          && (clientVersion === "unknown"
            || (extensionVersion !== "unknown"
              && clientVersion !== extensionVersion)
            || (hostVersion !== "unknown"
              && clientVersion !== hostVersion))
        const skew = ping.versionSkew === true || identityMismatch
          || versionsDiffer || clientDiffers
        const pairingProven = !skew && ping.versionSkew === false
          && extensionVersion !== "unknown"
          && hostVersion !== "unknown"
          && extensionVersion === hostVersion
        if (skew) {
          existingBrowserBridge = { reachable: true, code: null,
            versionPairing: "skew", siteIds: existingSiteIds }
          checks.push({ id: "existing-browser-bridge", ok: true, warning: true,
            detail: `Extension bridge reachable but version/identity skew detected at inner stage bridge-identity (extension ${extensionVersion} vs host ${hostVersion}${clientVersion ? ` vs client ${clientVersion}` : ""}${identityMismatch ? ", extension identity mismatch" : ""}${ping.versionSkew === false && (versionsDiffer || identityMismatch || clientDiffers) ? ", despite versionSkew=false" : ""}): replace the loaded extension folder with this package's extension folder in chrome://extensions (or edge://extensions), reload it, restart the browser once, then run doctor again.` })
        } else if (!pairingProven) {
          existingBrowserBridge = { reachable: true, code: null,
            versionPairing: "unproven", siteIds: existingSiteIds }
          checks.push({ id: "existing-browser-bridge", ok: true, warning: true,
            detail: `Extension bridge reachable, but version/identity pairing is unproven at inner stage bridge-identity (extension ${extensionVersion}, host ${hostVersion}, versionSkew ${ping.versionSkew === undefined ? "not reported" : String(ping.versionSkew)}): an old extension/host copy may not report its version. Next step: reload the MaxRouter extension from this package's extension folder in chrome://extensions (or edge://extensions), restart the browser once, then run doctor again.` })
        } else {
          existingBrowserBridge = { reachable: true, code: null,
            versionPairing: "proven", siteIds: existingSiteIds }
          checks.push({ id: "existing-browser-bridge", ok: true,
            detail: `Extension bridge reachable (extension/host version ${extensionVersion} paired): Connect opens ${existingSiteIds.join(", ")} as a tab in your already-open Chrome/Edge; sign in manually there (including Continue with Google) and models are discovered in the background and listed automatically, with no Confirm tab and no second Chrome window.` })
        }
      }
    } catch (error) {
      const code = errorCode(error, "EXISTING_BROWSER_NOT_CONNECTED")
      existingBrowserBridge = { reachable: false, code,
        siteIds: existingSiteIds }
      checks.push({ id: "existing-browser-bridge", ok: false,
        detail: `${code}: ${bridgeFailureGuidance(code, existingSiteIds)}` })
    }
  }
  const reportMigrationDetail = rootMigration
    ? sanitizedMigrationDetail(rootMigration) : null
  return { ok: checks.every((check) => check.ok), version: buildInfo().version, transport: "browser-ui-only", sites, checks,
    existingBrowserBridge,
    profileRoot: rootMigration ? { state: rootMigration.state,
      rootKind: rootMigration.rootKind,
      legacyExists: rootMigration.legacyExists === true,
      migratedNow: rootMigration.migratedNow === true,
      code: rootMigration.code ?? null,
      ...(reportMigrationDetail
        ? { migrationDetail: reportMigrationDetail,
          innerStage: reportMigrationDetail.innerStage,
          nextStep: reportMigrationDetail.nextStep }
        : {}) }
      : rootMigrationError ? { state: "migration-failed", rootKind: null,
        legacyExists: null, migratedNow: false,
        code: rootMigrationError.code } : null,
    bugMonitor: bugSummary }
}
export function formatReport(report) {
  const bug = report.bugMonitor
  const bugLine = bug ? [bug.paths
    ? `${bug.totals?.failures || bug.integrity?.droppedLines || bug.integrity?.oversized || bug.integrity?.startedWithoutTerminal || bug.integrity?.duplicateGlobalSeq || bug.integrity?.missingGlobalSeq || bug.integrity?.outOfOrderGlobalSeq ? "WARN" : "OK"} bug-monitor: ${bug.paths.events} events=${bug.totals?.events ?? 0} failures=${bug.totals?.failures ?? 0}${bug.integrity?.droppedLines ? ` droppedLines=${bug.integrity.droppedLines}` : ""}${bug.integrity?.oversized ? " oversized=true" : ""}${bug.integrity?.startedWithoutTerminal ? ` startedWithoutTerminal=${bug.integrity.startedWithoutTerminal}` : ""}${bug.integrity?.duplicateGlobalSeq ? ` duplicateGlobalSeq=${bug.integrity.duplicateGlobalSeq}` : ""}${bug.integrity?.missingGlobalSeq ? ` missingGlobalSeq=${bug.integrity.missingGlobalSeq}` : ""}${bug.integrity?.outOfOrderGlobalSeq ? ` outOfOrderGlobalSeq=${bug.integrity.outOfOrderGlobalSeq}` : ""} summary=${bug.paths.summary} export: maxrouter bugs export`
    : `WARN bug-monitor: ${bug.error || "BROWSER_BUG_MONITOR_UNSAFE"} (file was not read)`] : []
  const bugSiteLines = (report.sites ?? [])
    .filter((site) => site.bugMonitor?.lastCode)
    .map((site) => { const b = site.bugMonitor
      return `WARN bug-monitor ${site.id}: last=${b.lastStep} code=${b.lastCode}`
        + `${b.lastDiagnosis ? ` diagnosis=${b.lastDiagnosis}` : ""}`
        + `${b.lastHttpStatus ? ` http=${b.lastHttpStatus}` : ""}`
        + `${b.lastRoute ? ` route=${b.lastRoute}` : ""}`
        + `${b.lastTermsGate ? " termsGate=true" : ""}`
        + `${b.lastGate ? ` gate=${b.lastGate}` : ""}`
        + `${b.lastGateSignal ? ` signal=${b.lastGateSignal}` : ""}`
        + ` retry=${b.lastRetrySafety ?? "unknown"}` })
  // Plain Persian/English first step for existing-browser sites,
  // directly under the headline: it must not be buried under the
  // per-site readiness blocks below.
  const verdictLines = Object.values(bug?.verdicts ?? {})
    .filter((verdict) => verdict && verdict.state !== "unknown-no-evidence")
    .map((verdict) => `${verdict.state === "working" ? "OK" : "WARN"} verdict ${verdict.site}: ${verdict.state}`
      + ` next=${verdict.nextStep} streak=${verdict.failureStreak}`
      + `${verdict.lastFailure ? ` rootCause=${verdict.lastFailure.rootCause ?? verdict.lastFailure.cause} stage=${verdict.lastFailure.stage} innerStage=${verdict.lastFailure.innerStage ?? "-"}` : ""}`
      + `${verdict.openOperation ? ` openOperation=${verdict.openOperation.operation}/${verdict.openOperation.stage} since=${verdict.openOperation.timestamp} startedWithoutTerminal=${verdict.openOperation.startedWithoutTerminal}` : ""}`
      + `${verdict.brokeAt ? ` workedBefore=true brokeAt=${verdict.brokeAt}` : ""}`)
  const ebGuidance = existingBrowserDoctorGuidance(
    (report.sites ?? []).filter((site) => site.existingBrowser)
      .map((site) => site.id))
  // One precise ordered setup path on a clean machine, directly
  // under the headline — never buried under per-site blocks.
  const setupPath = report.existingBrowserBridge?.reachable === false
    && /NOT_CONNECTED|NOT_INSTALLED|SET_?UP|UNREACHABLE/.test(
      report.existingBrowserBridge?.code ?? "")
    ? ["Setup path (in order):",
      "1) Open your one Chrome/Edge and load the extension: chrome://extensions (Edge: edge://extensions), Developer mode on, Load unpacked, choose the extension folder from this MaxRouter package.",
      "2) Run the one-time setup: maxrouter existing-browser setup --browser chrome (use --browser edge for Edge; the extension ID is pinned and may be omitted).",
      "3) On Windows, double-click the generated .reg file once and confirm Yes.",
      "4) Fully close that browser, reopen it once, and keep it open.",
      "5) Verify: maxrouter existing-browser ping, then maxrouter doctor again.",
      "6) In Magpie/OpenCode, Connect a site: its tab opens in that same browser, sign in manually there (including Continue with Google), and models are discovered and listed automatically."]
    : []
  return [`MaxRouter doctor: ${report.ok ? "configuration ready (not a live test)" : "setup required"}`,
    ...setupPath,
    ...(ebGuidance ? [ebGuidance] : []),
    ...report.checks.map((check) => `${!check.ok ? "FAIL" : check.warning ? "WARN" : "OK"} ${check.id}${check.detail ? `: ${check.detail}` : ""}`),
    ...bugLine,
    ...verdictLines,
    ...bugSiteLines,
    ...(report.sites ?? []).filter((site) => site.readiness)
      .map((site) => formatReadiness(site.readiness))].join("\n")
}
