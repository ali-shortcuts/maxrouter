import { test, expect } from "bun:test"
import { SITES, siteById, manualGoogleStatus, manualGoogleEvidence, mappingReport, selectorMap, requireChatMapping, requireSiteChatMapping, siteChatMapped } from "../../src/browser/sites.mjs"
import { KNOWN_SITE_IDS, createModelIdentity } from "../../src/browser/model-identity.mjs"
import { createAccountRegistry, addAccount, listAccounts } from "../../src/browser/accounts.mjs"
import * as plugins from "../../opencode.mjs"

test("DeepSeek Chat is the eighth reviewed site, login-gated with a structural driver and no CSS map", () => {
  expect(SITES).toHaveLength(8)
  expect(SITES.map((site) => site.id)).toContain("deepseek")
  expect(KNOWN_SITE_IDS).toContain("deepseek")
  const site = siteById("deepseek")
  expect(site).toMatchObject({ label: "DeepSeek Chat", url: "https://chat.deepseek.com/", anonymous: false })
  expect(site.selectors).toEqual({})
  expect(site.driver).toBe("deepseek-structural")
  // Generic CSS dispatch can never fire; the site-aware gate passes
  // only with the untouched empty map the structural driver owns.
  expect(() => requireChatMapping(selectorMap(site))).toThrow("BROWSER_MAPPING_REQUIRED")
  expect(siteChatMapped(site, selectorMap(site))).toBe(true)
  expect(() => requireSiteChatMapping(site, selectorMap(site))).not.toThrow()
  expect(siteChatMapped(site, { composer: "textarea" })).toBe(false)
  expect(manualGoogleStatus("deepseek")).toBe("if-offered")
  expect(manualGoogleEvidence("deepseek")).toMatchObject({
    status: "if-offered",
    observed: ["sign-in page with Log in with Google and Login with Apple",
      "signed-in cloud chat surface with website reply and follow-up proven"],
    unobserved: ["plugin isolated-profile Google outcome",
      "plugin isolated-profile listing/chat/agent live proof"]
  })
  const report = mappingReport(site, selectorMap(site))
  expect(report).toMatchObject({ site: "deepseek", chatReady: true, pickerReady: true,
    driver: "deepseek-structural", guestEligible: false, liveChatVerified: false })
  expect(report.auth.guestChat).toBe("login-gated-mapped")
  expect(report.auth.cookieEntry).toBe("available")
  expect(report.modes).toHaveLength(4)
  expect(report.modes[0]).toMatchObject({ name: "Chat (Search on)", availability: "selectable", chatMapped: true })
  expect(report.enablingEvidence.join(" ")).toContain("owner manual sign-in")
})

test("DeepSeek identity and accounts use the generic isolated account machinery", () => {
  expect(createModelIdentity({ site: "deepseek", mode: "chat",
    value: "deepseek-chat:search-on+deepthink-off" }))
    .toMatchObject({ site: "deepseek", kind: "router", orchestratorChosen: true })
  expect(() => createModelIdentity({ site: "deepseek", mode: "chat",
    value: "visible-label" })).toThrow("INVALID_MODEL_IDENTITY")
  expect(() => createModelIdentity({ site: "deepseek", mode: "chat",
    modality: "text", value: "deepseek-chat:search-on+deepthink-off" }))
    .toThrow("INVALID_MODEL_IDENTITY")
  let registry = createAccountRegistry()
  for (let i = 0; i < 5; i++) registry = addAccount(registry, "deepseek").registry
  expect(listAccounts(registry, "deepseek")).toHaveLength(5)
  expect(() => addAccount(registry, "deepseek")).toThrow()
})

test("Magpie/OpenCode 1.x exposes DeepSeek as an eighth named provider with no default export", () => {
  expect(typeof plugins.DeepSeekChatPlugin).toBe("function")
  expect(plugins.DeepSeekChatPlugin.siteId).toBe("deepseek")
  expect(plugins.default).toBeUndefined()
  // Eight legacy providers plus 32 predeclared account slots (8x4).
  expect(Object.keys(plugins)).toHaveLength(40)
  expect(Object.keys(plugins).filter((k) => !k.includes("Account")))
    .toHaveLength(8)
  for (const slot of [2, 3, 4, 5])
    expect(typeof plugins[`DeepSeekAccount${slot}Plugin`]).toBe("function")
})

import { classifyDeepSeekLoginWall, describeSessionObservation, observeAuthenticatedSession } from "../../src/browser/ui.mjs"
import { siteGuidance, defineBrowserProvider } from "../../src/browser/provider.mjs"

test("DeepSeek login wall is structural, closed, and never an authenticated session", async () => {
  const wall = { pathname: "/sign_in", passwordField: true, logInControl: true,
    googleControl: true, appleControl: true, chatTextarea: false }
  expect(classifyDeepSeekLoginWall(wall)).toBe(true)
  expect(classifyDeepSeekLoginWall({ ...wall, chatTextarea: true })).toBe(false)
  expect(classifyDeepSeekLoginWall({ ...wall, pathname: "/" })).toBe(false)
  expect(classifyDeepSeekLoginWall({ ...wall, passwordField: false })).toBe(false)
  expect(classifyDeepSeekLoginWall({ ...wall, googleControl: false, appleControl: false })).toBe(false)
  expect(classifyDeepSeekLoginWall({})).toBe(false)
  const text = describeSessionObservation(
    { composer: false, send: false, newChat: false, picker: false, loginWall: true })
  expect(text).toContain("sign-in page (login wall)")
  expect(text).toContain("nothing was dispatched")
  // Observe: a login wall page never counts as composer/send/picker,
  // and the gate contract (gate: null) is preserved.
  const page = { evaluate: async () => wall }
  const observed = await observeAuthenticatedSession(page, { id: "deepseek" })
  expect(observed).toMatchObject({ composer: false, send: false,
    newChat: false, picker: false, loginWall: true, gate: null })
})

test("DeepSeek mapping guidance names manual sign-in, Terms risk, quota and China data storage", () => {
  const text = siteGuidance("BROWSER_MAPPING_REQUIRED", "deepseek")
  expect(text).toContain("Log in with Google")
  expect(text).toContain("no guest chat")
  expect(text).toContain("never unlimited")
  expect(text).toContain("China")
})

import { providerName, providerRoute, siteForProvider } from "../../integrations/deepseek-harness/bridge.ts"
import { parseProviderRoute } from "../../src/browser/host-accounts.mjs"
import { hostAccountNaming } from "../../src/doctor.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"

test("DeepSeek DSH route is maxrouter-deepseek only, with per-account routes and no invented legacy alias", () => {
  expect(siteForProvider("maxrouter-deepseek")).toBe("deepseek")
  expect(providerName("maxrouter-deepseek")).toBe("MaxRouter · DeepSeek Chat")
  expect(() => providerRoute("multiverse-deepseek")).toThrow("BROWSER_PROVIDER_UNSUPPORTED")
  const account = "123e4567-e89b-42d3-a456-426614174000"
  expect(providerRoute(`maxrouter-deepseek--${account}`))
    .toEqual({ site: "deepseek", accountId: account, legacy: false })
  expect(parseProviderRoute("multiverse-deepseek")).toBeNull()
  expect(parseProviderRoute("maxrouter-deepseek"))
    .toMatchObject({ siteId: "deepseek", accountId: null, legacy: false })
  expect(hostAccountNaming({ site: "deepseek", siteLabel: "DeepSeek Chat",
    account: { slot: 1, active: true } }))
    .toMatchObject({ providerRoute: "maxrouter-deepseek", legacyRoute: null })
})

test("DeepSeek cookie paste accepts chat.deepseek.com and parent deepseek.com cookies", () => {
  const site = siteById("deepseek")
  expect(parseSiteCookies("session=abc123", site)).toHaveLength(1)
  expect(parseSiteCookies(
    JSON.stringify([{ name: "session", value: "abc123", domain: ".deepseek.com" }]), site)).toHaveLength(1)
  expect(parseSiteCookies(
    JSON.stringify([{ name: "session", value: "abc123", domain: "deepseek.com" }]), site))
    .toHaveLength(1)
  expect(() => parseSiteCookies(
    JSON.stringify([{ name: "session", value: "abc123", domain: "example.com" }]), site))
    .toThrow("COOKIE_IMPORT_WRONG_SITE")
  expect(() => parseSiteCookies(
    JSON.stringify([{ name: "session", value: "abc123", domain: ".google.com" }]), site))
    .toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
})

test("DeepSeek host provider id avoids the built-in DeepSeek API vendor collision", async () => {
  const hooks = await defineBrowserProvider("deepseek")({})
  try {
    expect(hooks.auth.provider).toBe("deepseek-chat")
    expect(hooks.provider.id).toBe("deepseek-chat")
    const config = {}
    await hooks.config(config)
    expect(Object.keys(config.provider)).toEqual(["deepseek-chat"])
    expect(config.provider["deepseek-chat"].models).toEqual({})
    await expect(hooks.provider.models({}, {})).rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  } finally { await hooks.dispose() }
})
