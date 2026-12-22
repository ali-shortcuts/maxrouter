// Account isolation (lane L2): one account's discovery failure must
// never invalidate another account's fresh catalogue, be reported as
// another account's error, or be erased by another account's success.
// The site-global lastDiscoveryError crossed accounts: any account's
// error invalidated every profile's cached catalogue, any account's
// success cleared every account's recorded error, and the provider
// face reported the site-global error for whichever account asked.
// Fixtures only; no browser, no website traffic.
import { test, expect } from "bun:test"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"

const rows = (count = 2) => new Map(
  Array.from({ length: count }, (_, i) => {
    const identity = createModelIdentity(
      { site: "gemma", value: `v-${i}`, name: `Model ${i}` })
    return [identity.id, { id: identity.id, name: `Model ${i}`, value: `v-${i}` }]
  }))

// Deterministic catalogue clock: each step() moves time forward so
// error-after-cache ordering never depends on wall-clock resolution.
const clocked = (runtime) => {
  let now = 1_000_000
  runtime.catalogueClock = () => now
  return () => { now += 1_000 }
}

test("another account's discovery error does not invalidate this account's fresh catalogue", async () => {
  const runtime = new BrowserRuntime("gemma")
  const step = clocked(runtime)
  const accountA = newProfileId()
  const accountB = newProfileId()
  try {
    runtime.cacheCatalogue(accountA, rows(3))
    step()
    runtime.noteDiscoveryError("BROWSER_LOGIN_REQUIRED",
      { record: false, profile: accountB })
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      throw new Error("BROWSER_CATALOGUE_UNAVAILABLE")
    }
    // Account A still serves its fresh catalogue; no rediscovery.
    expect((await runtime.models(accountA)).size).toBe(3)
    expect(discoveries).toBe(0)
    // The error is account B's only.
    expect(runtime.lastDiscoveryError(accountA)).toBeNull()
    expect(runtime.lastDiscoveryError(accountB)?.code)
      .toBe("BROWSER_LOGIN_REQUIRED")
  } finally { await runtime.dispose() }
})

test("another account's success does not erase this account's recorded discovery error", async () => {
  const runtime = new BrowserRuntime("gemma")
  const step = clocked(runtime)
  const accountA = newProfileId()
  const accountB = newProfileId()
  try {
    runtime.noteDiscoveryError("BROWSER_LOGIN_REQUIRED",
      { record: false, profile: accountA })
    step()
    runtime.cacheCatalogue(accountB, rows(2))
    // Account A's error is still reported for A, never for B, and
    // the legacy site-level read still names the latest error.
    expect(runtime.lastDiscoveryError(accountA)?.code)
      .toBe("BROWSER_LOGIN_REQUIRED")
    expect(runtime.lastDiscoveryError(accountB)).toBeNull()
    expect(runtime.lastDiscoveryError()?.code)
      .toBe("BROWSER_LOGIN_REQUIRED")
    // Account B serves its own fresh catalogue without rediscovery.
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      throw new Error("BROWSER_CATALOGUE_UNAVAILABLE")
    }
    expect((await runtime.models(accountB)).size).toBe(2)
    expect(discoveries).toBe(0)
  } finally { await runtime.dispose() }
})

test("the same account's discovery error still invalidates its own cached catalogue", async () => {
  const runtime = new BrowserRuntime("gemma")
  const step = clocked(runtime)
  const accountA = newProfileId()
  try {
    runtime.cacheCatalogue(accountA, rows(3))
    step()
    runtime.noteDiscoveryError("BROWSER_LOGIN_REQUIRED",
      { record: false, profile: accountA })
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      throw new Error("BROWSER_LOGIN_REQUIRED")
    }
    // A later login/layout failure is never masked by the earlier
    // list for the same account: enumeration rediscovers live.
    await expect(runtime.models(accountA))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    expect(discoveries).toBe(1)
    expect(runtime.lastDiscoveryError(accountA)?.code)
      .toBe("BROWSER_LOGIN_REQUIRED")
  } finally { await runtime.dispose() }
})

test("dispose clears per-profile discovery errors with the shared state", async () => {
  const runtime = new BrowserRuntime("gemma")
  const accountA = newProfileId()
  runtime.noteDiscoveryError("BROWSER_LOGIN_REQUIRED",
    { record: false, profile: accountA })
  expect(runtime.lastDiscoveryError(accountA)?.code)
    .toBe("BROWSER_LOGIN_REQUIRED")
  await runtime.dispose()
  const fresh = new BrowserRuntime("gemma")
  try {
    expect(fresh.lastDiscoveryError(accountA)).toBeNull()
    expect(fresh.lastDiscoveryError()).toBeNull()
  } finally { await fresh.dispose() }
})
