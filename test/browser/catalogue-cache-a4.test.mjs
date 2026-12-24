// M14: existing-browser catalogue cache must expire (mirrors the
// isolated runtime CATALOGUE_TTL_MS), never serve stale models
// forever until restart.
import { describe, expect, test } from "bun:test"
import {
  EXISTING_BROWSER_PROFILE_ID, ExistingBrowserRuntime
} from "../../src/browser/existing-browser.mjs"

describe("existing-browser catalogue cache expiry (M14)", () => {
  test("fresh cache served, expired cache rediscovered", async () => {
    let discovers = 0
    const sender = async (command) => {
      if (command.type !== "discover-models")
        throw new Error("unexpected command " + command.type)
      discovers++
      return { requestId: command.requestId, ok: true,
        models: [{ label: discovers === 1 ? "Model Old" : "Model New",
          value: discovers === 1 ? "model-old" : "model-new" }],
        dispatched: false }
    }
    const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
    runtime.bugMonitor = () => {}
    const first = await runtime.models(EXISTING_BROWSER_PROFILE_ID)
    expect([...first.values()].map((row) => row.name)).toEqual(["Model Old"])
    const cached = await runtime.models(EXISTING_BROWSER_PROFILE_ID)
    expect([...cached.values()].map((row) => row.name)).toEqual(["Model Old"])
    expect(discovers).toBe(1)
    expect(runtime.cachedCatalogue(EXISTING_BROWSER_PROFILE_ID)).not.toBeNull()
    // Age the catalogue past the 10-minute TTL.
    runtime.catalogueAt = Date.now() - 11 * 60_000
    expect(runtime.cachedCatalogue(EXISTING_BROWSER_PROFILE_ID)).toBeNull()
    const refreshed = await runtime.models(EXISTING_BROWSER_PROFILE_ID)
    expect([...refreshed.values()].map((row) => row.name))
      .toEqual(["Model New"])
    expect(discovers).toBe(2)
    await runtime.dispose()
  })
})
