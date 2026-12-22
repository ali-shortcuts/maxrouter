// Enumeration during discovery (live finding 2026-12-21, HEAD
// 3951c24): the first gateway model list returned only the 10 Gemma
// models while the Duck.ai catalogue was still running, with no
// error — a host/user could read that partial list as "Duck has no
// models". Enumeration must wait for the in-flight discovery and
// serve its result (one discovery, shared precise failure), never
// queue a second full discovery behind it, and the partial state
// must be named precisely while discovery runs. Fixtures only; no
// browser, no website traffic.
import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"


// Isolated-profile behaviour is the subject here; existing-browser
// is the default Connect path, so fixture sites opt in explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-enumeration-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({ sites:
    Object.fromEntries(["duckai"]
      .map((id) => [id, { existingBrowser: false }])) }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

const rows = (site, count) => new Map(
  Array.from({ length: count }, (_, i) => {
    const identity = createModelIdentity({ site, value: `v-${i}`, name: `Model ${i}` })
    return [identity.id, { id: identity.id, name: `Model ${i}`, value: `v-${i}` }]
  }))
const gate = () => {
  let release
  const promise = new Promise((resolve) => { release = resolve })
  return { promise, release }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

test("concurrent enumeration waits for the in-flight Duck discovery: one discovery, precise partial state", async () => {
  const runtime = new BrowserRuntime("duckai")
  const profile = newProfileId()
  const freshInstance = new BrowserRuntime("duckai")
  const held = gate()
  try {
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      await held.promise
      return runtime.cacheCatalogue(profile, rows("duckai", 6))
    }
    freshInstance.readModels = runtime.readModels
    const first = runtime.models(profile)
    const second = runtime.models(profile)
    // A fresh plugin instance enumerating for the gateway shares
    // the same in-flight discovery (shared per-site state).
    const gateway = freshInstance.models(profile)
    await tick()
    // While discovery runs the state is precisely partial: absence
    // from a host list is not proof Duck offers no models.
    const partial = runtime.discoveryState(profile)
    expect(partial.state).toBe("discovering")
    expect(partial.partial).toBe(true)
    expect(partial.site).toBe("duckai")
    expect(partial.operation).toBe("models")
    expect(Number.isFinite(partial.startedAt)).toBe(true)
    expect(partial.automaticRetry).toBe(false)
    // Another profile is not labelled with this discovery.
    expect(runtime.discoveryState(newProfileId()).partial).toBe(false)
    held.release()
    const [a, b, c] = await Promise.all([first, second, gateway])
    expect(a.size).toBe(6)
    expect(b.size).toBe(6)
    expect(c.size).toBe(6)
    expect(discoveries).toBe(1)
    const settled = runtime.discoveryState(profile)
    expect(settled.state).toBe("idle")
    expect(settled.partial).toBe(false)
  } finally {
    held.release()
    await freshInstance.dispose()
    await runtime.dispose()
  }
})

test("concurrent enumeration shares the precise discovery failure; a later explicit call rediscovers", async () => {
  const runtime = new BrowserRuntime("duckai")
  const profile = newProfileId()
  const held = gate()
  try {
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      await held.promise
      throw new Error("BROWSER_CATALOGUE_EMPTY: the reviewed model picker is present but offers no selectable models right now")
    }
    const first = runtime.models(profile)
    const second = runtime.models(profile)
    await tick()
    expect(runtime.discoveryState(profile).state).toBe("discovering")
    const settled = Promise.allSettled([first, second])
    held.release()
    const [a, b] = await settled
    expect(a.status).toBe("rejected")
    expect(b.status).toBe("rejected")
    expect(String(a.reason?.message)).toContain("BROWSER_CATALOGUE_EMPTY")
    expect(String(b.reason?.message)).toContain("BROWSER_CATALOGUE_EMPTY")
    expect(discoveries).toBe(1)
    const failed = runtime.discoveryState(profile)
    expect(failed.state).toBe("failed")
    expect(failed.partial).toBe(false)
    expect(failed.code).toBe("BROWSER_CATALOGUE_EMPTY")
    expect(failed.automaticRetry).toBe(false)
    // The shared failure is not cached past the in-flight window:
    // a new explicit enumeration discovers again.
    runtime.readModels = async () => {
      discoveries++
      return runtime.cacheCatalogue(profile, rows("duckai", 6))
    }
    expect((await runtime.models(profile)).size).toBe(6)
    expect(discoveries).toBe(2)
  } finally { held.release(); await runtime.dispose() }
})

test("explicit refresh during in-flight enumeration waits, then rediscovers live", async () => {
  const runtime = new BrowserRuntime("duckai")
  const profile = newProfileId()
  const held = gate()
  try {
    let discoveries = 0
    runtime.readModels = async () => {
      discoveries++
      if (discoveries === 1) await held.promise
      return runtime.cacheCatalogue(profile, rows("duckai", discoveries === 1 ? 6 : 3))
    }
    const enumeration = runtime.models(profile)
    const refresh = runtime.models(profile, undefined, { forceRefresh: true })
    await tick()
    expect(runtime.discoveryState(profile).partial).toBe(true)
    held.release()
    expect((await enumeration).size).toBe(6)
    // Refresh is never served the in-flight/partial result as its
    // own rediscovery: it waits for it to settle, then discovers.
    expect((await refresh).size).toBe(3)
    expect(discoveries).toBe(2)
  } finally { held.release(); await runtime.dispose() }
})

test("harness list/status name the partial discovery state instead of silent absence", async () => {
  const profile = newProfileId()
  const runtime = new BrowserRuntime("duckai")
  const held = gate()
  runtime.readModels = async () => {
    await held.promise
    return runtime.cacheCatalogue(profile, rows("duckai", 6))
  }
  const harness = new BrowserHarness({
    connections: { duckai: profile },
    runtimeFactory: () => runtime
  })
  try {
    const listing = harness.models({ site: "duckai" })
    await tick()
    const site = harness.listSites().find((entry) => entry.id === "duckai")
    expect(site.discoveryState.state).toBe("discovering")
    expect(site.discoveryState.partial).toBe(true)
    expect(site.discoveryState.site).toBe("duckai")
    const status = await harness.status({ site: "duckai" })
    expect(status.discoveryState.state).toBe("discovering")
    expect(status.discoveryState.partial).toBe(true)
    // A site with no discovery running is precisely not partial.
    const gemma = harness.listSites().find((entry) => entry.id === "gemma")
    expect(gemma.discoveryState.partial).toBe(false)
    held.release()
    const listed = await listing
    expect(listed.models).toHaveLength(6)
    expect(harness.listSites().find((entry) => entry.id === "duckai")
      .discoveryState.partial).toBe(false)
  } finally {
    held.release()
    await harness.dispose()
  }
})
