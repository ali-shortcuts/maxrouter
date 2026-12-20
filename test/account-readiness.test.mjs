import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  accountManagementCopy, accountReadiness, accountsReadiness,
  formatReadiness, formatReport, hostAccountNaming, runDoctor,
  sanitizeAccountLabel
} from "../src/doctor.mjs"

const readyMap = { chatReady: true, pickerReady: true, missing: [], error: null }
const flagsAt = (level, now = Date.now()) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: level < 0 ? null : now + 3_600_000
})
const work = { accountId: "acct-work-2", label: "Work", index: 2, enabled: true, state: "connected" }

test("account labels are display-only: email/cookie/URL-shaped labels never echo", () => {
  expect(sanitizeAccountLabel("  Work   laptop ", 2)).toBe("Work laptop")
  for (const bad of ["person@example.com", "session=abc123", "a;b", "https://x.test",
    "line\nbreak", "", "x".repeat(41), null, 42])
    expect(sanitizeAccountLabel(bad, 3)).toBe("Account 3")
  const r = accountReadiness({ site: "gemma", mapping: readyMap,
    account: { ...work, label: "person@example.com" } })
  expect(r.account.label).toBe("Account 2")
  expect(JSON.stringify(r)).not.toContain("person@example.com")
  expect(JSON.stringify(accountManagementCopy({ siteLabel: "Gemma AI",
    label: "session=abc123", index: 2 }))).not.toContain("abc123")
})

test("per-account readiness names the label and carries the exact next step", () => {
  const disabled = accountReadiness({ site: "gemma", mapping: readyMap,
    account: { ...work, enabled: false, state: "connected" },
    model: "ui-real", auth: "signed-in", tested: flagsAt(4) })
  expect(disabled.account).toMatchObject({ label: "Work", enabled: false, state: "disabled" })
  // Even an L4 claim advertises nothing while the account is disabled.
  expect(disabled.toolCall).toMatchObject({ advertised: false, reason: "account-disabled" })
  expect(disabled.nextAction.id).toBe("enable-account")
  expect(disabled.nextAction.summary).toContain("Work")
  expect(disabled.nextAction.steps.join(" ")).toContain("Enable")
  expect(formatReadiness(disabled)).toContain("account Work")

  const fresh = accountReadiness({ site: "arena", mapping: readyMap,
    account: { accountId: "acct-new-2", label: "Personal", index: 2,
      enabled: true, state: "not-connected" } })
  expect(fresh.toolCall).toMatchObject({ advertised: false, reason: "account-not-connected" })
  expect(fresh.nextAction.id).toBe("connect-account")
  expect(fresh.nextAction.summary).toContain("Personal")
  expect(fresh.nextAction.steps.join(" ")).toContain("Connect website")
  expect(fresh.nextAction.steps.join(" ")).toContain("Paste own-site cookies")

  const stale = accountReadiness({ site: "t3-chat", mapping: readyMap,
    account: { ...work, state: "needs-sign-in" } })
  expect(stale.toolCall).toMatchObject({ advertised: false, reason: "account-needs-sign-in" })
  expect(stale.nextAction.id).toBe("sign-in-account")
  expect(stale.nextAction.summary).toContain("Work")
  expect(JSON.stringify(stale)).not.toContain("@")
})

test("connected account delegates to model readiness; MCP commands select the account", () => {
  const r = accountReadiness({ site: "gemma", mapping: readyMap, account: work,
    model: "ui-real", auth: "signed-in", tested: flagsAt(-1) })
  expect(r.account).toMatchObject({ accountId: "acct-work-2", label: "Work", isDefault: false })
  expect(r.toolCall).toMatchObject({ advertised: false, reason: "untested" })
  expect(r.nextAction.id).toBe("run-model-test-l1")
  expect(r.nextAction.summary).toContain("Work")
  expect(r.nextAction.command).toContain('"account":"acct-work-2"')
  // Another account's L4 claim is never inherited: no tested flags, no claim.
  const other = accountReadiness({ site: "gemma", mapping: readyMap,
    account: { accountId: "acct-home-3", label: "Home", index: 3,
      enabled: true, state: "connected" },
    model: "ui-real", auth: "signed-in" })
  expect(other.tier.level).toBe(-1)
  expect(other.toolCall.advertised).toBe(false)
  // Default account commands stay byte-compatible (no account selector).
  const first = accountReadiness({ site: "gemma", mapping: readyMap,
    account: { accountId: "acct-first-1", label: "Account 1", index: 1,
      enabled: true, state: "connected" },
    model: "ui-real", auth: "guest", tested: flagsAt(-1) })
  expect(first.account.isDefault).toBe(true)
  expect(first.nextAction.command).not.toContain('"account"')
})

test("accountsReadiness projects every account in index order and rejects duplicates", () => {
  const list = accountsReadiness({ site: "gemma", mapping: readyMap, accounts: [
    work,
    { accountId: "acct-first-1", label: "Account 1", index: 1, enabled: true, state: "connected" }
  ] })
  expect(list.map((entry) => entry.account.label)).toEqual(["Account 1", "Work"])
  expect(list[0].nextAction.id).toBe("discover-exact-model")
  expect(list[0].nextAction.command).not.toContain('"account"')
  expect(list[1].nextAction.command).toContain('"account":"acct-work-2"')
  expect(() => accountsReadiness({ site: "gemma", mapping: readyMap,
    accounts: [work, { ...work, index: 3 }] })).toThrow("BROWSER_ACCOUNT_INVALID")
  expect(() => accountsReadiness({ site: "gemma", mapping: readyMap,
    accounts: [{ label: "No id", index: 2, enabled: true, state: "connected" }] }))
    .toThrow("BROWSER_ACCOUNT_INVALID")
})

test("host/MCP naming: Account 1 keeps legacy routes, later accounts are suffixed", () => {
  expect(hostAccountNaming({ site: "gemma", siteLabel: "Gemma AI",
    account: { accountId: "acct-first-1", label: "Account 1", index: 1 } }))
    .toEqual({ providerRoute: "maxrouter-gemma", legacyRoute: "multiverse-gemma",
      displayName: "MaxRouter · Gemma AI · Account 1", mcpAccount: null, isDefault: true })
  expect(hostAccountNaming({ site: "gemma", siteLabel: "Gemma AI", account: work }))
    .toEqual({ providerRoute: "maxrouter-gemma--acct-work-2", legacyRoute: null,
      displayName: "MaxRouter · Gemma AI · Work", mcpAccount: "acct-work-2", isDefault: false })
  expect(() => hostAccountNaming({ site: "gemma", siteLabel: "Gemma AI",
    account: { label: "Work", index: 2 } })).toThrow("BROWSER_ACCOUNT_INVALID")
})

test("registry shape (id/slot/isActive) projects; omitted MCP account means active", () => {
  const list = accountsReadiness({ site: "gemma", mapping: readyMap, accounts: [
    { id: "acct-first-1", slot: 1, label: "Account 1", enabled: true,
      isActive: false, state: "connected" },
    { id: "acct-work-2", slot: 2, label: "Work", enabled: true,
      isActive: true, state: "connected" }
  ] })
  expect(list[0].account).toMatchObject({ accountId: "acct-first-1", index: 1, active: false })
  // Account 1 is not active here, so its commands must select it explicitly.
  expect(list[0].nextAction.command).toContain('"account":"acct-first-1"')
  expect(list[1].account).toMatchObject({ index: 2, active: true, isDefault: true })
  expect(list[1].nextAction.command).not.toContain('"account"')
  // The legacy route stays with slot 1 even when another account is active.
  expect(hostAccountNaming({ site: "gemma", siteLabel: "Gemma AI",
    account: { id: "acct-first-1", slot: 1, label: "Account 1", isActive: false } }))
    .toMatchObject({ providerRoute: "maxrouter-gemma", mcpAccount: "acct-first-1" })
})

test("management copy covers add/remove/rename/enable/disable without secrets", () => {
  const copy = accountManagementCopy({ siteLabel: "Gemma AI", label: "Work", index: 2 })
  expect(copy.add.title).toContain("Add account")
  expect(copy.add.detail).toContain("isolated browser profile")
  expect(copy.remove.confirm).toContain("Remove Work")
  expect(copy.remove.detail).toContain("does not delete your website account")
  expect(copy.rename.detail).toContain("only the label")
  expect(copy.disable.detail).toContain("keeps its sign-in")
  expect(copy.enable.title).toContain("Enable Work")
  expect(JSON.stringify(copy)).not.toContain("@")
})

test("doctor names the migrated default account without inventing connection state", async () => {
  const previous = process.env.MULTIVERSE_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "maxrouter-account-doctor-"))
  process.env.MULTIVERSE_CONFIG_DIR = root
  try {
    const report = await runDoctor()
    for (const site of report.sites) {
      expect(site.readiness.account).toMatchObject({
        label: "Account 1", index: 1, isDefault: true, state: "unknown" })
    }
    expect(formatReport(report)).toContain("account Account 1")
  } finally {
    if (previous === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    else process.env.MULTIVERSE_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})
