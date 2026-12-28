import { describe, expect, test } from "bun:test"
import {
  createSiteCookieImporter, parseSiteCookies
} from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { cookiePastePromptError } from "../../src/browser/provider.mjs"
import {
  applyTierResult, combinedClaimFlags, createClaim
} from "../../src/browser/model-tests.mjs"

// Cycle 48 fixer A (cycle 47 hunter H47-1, H47-3):
// H47-1 a bulk paste whose known session row dropped (expired
// Infinall refresh_token, one Arena arena-auth-prod* chunk) beside
// valid supporting rows imported the supporting rows only: the
// importer cleared the preserved profile session first, so a dead
// export destroyed a live signed-in session.
// H47-3 combinedClaimFlags took the first claim per auth state, so
// duplicate claims made the flags order-dependent: an L4 marker
// failure (or a lower proven level, or a corrupt matching claim)
// was hidden whenever a cleaner duplicate came first.

const ruleOf = (fn) => {
  try { fn() } catch (error) { return error }
  return null
}

describe("H47-1: dropped session row never destroys a preserved session", () => {
  test("expired Infinall refresh_token beside a valid row refuses precisely", () => {
    const error = ruleOf(() => parseSiteCookies(JSON.stringify([
      { name: "refresh_token", value: "synthetic-old",
        domain: "app.infinall.ai", expires: 1000 },
      { name: "support", value: "synthetic", domain: "app.infinall.ai" }
    ]), siteById("infinall")))
    expect(error?.message).toBe("COOKIE_IMPORT_EXPIRED")
    expect(error?.rule).toBe("session-row-expired")
    expect(error?.rowIndex).toBe(0)
  })

  test("one dropped Arena session chunk beside kept rows refuses precisely", () => {
    const error = ruleOf(() => parseSiteCookies(JSON.stringify([
      { name: "arena-auth-prod.0", value: "synthetic0", domain: "arena.ai" },
      { name: "arena-auth-prod.1", value: "synthetic1",
        domain: "arena.ai", expires: 1000 },
      { name: "arena_device_id", value: "synthetic2", domain: "arena.ai" }
    ]), siteById("arena")))
    expect(error?.message).toBe("COOKIE_IMPORT_EXPIRED")
    expect(error?.rule).toBe("session-row-expired")
    expect(error?.rowIndex).toBe(1)
  })

  test("invalid (empty-value) session row in a bulk paste refuses", () => {
    const error = ruleOf(() => parseSiteCookies(JSON.stringify([
      { name: "refresh_token", value: "", domain: "app.infinall.ai" },
      { name: "support", value: "synthetic", domain: "app.infinall.ai" }
    ]), siteById("infinall")))
    expect(error?.message).toBe("COOKIE_IMPORT_INVALID")
    expect(error?.rule).toBe("session-row-bad-value")
    expect(error?.rowIndex).toBe(0)
  })

  test("importer never clears or adds when the session row dropped", async () => {
    let cleared = 0
    let added = 0
    const importer = createSiteCookieImporter({
      clearCookies: async () => { cleared++ },
      addCookies: async () => { added++ }
    }, { goto: async () => ({ status: () => 200 }) },
    siteById("infinall"))
    await expect(importer(JSON.stringify([
      { name: "refresh_token", value: "synthetic-old",
        domain: "app.infinall.ai", expires: 1000 },
      { name: "support", value: "synthetic", domain: "app.infinall.ai" }
    ]))).rejects.toThrow("COOKIE_IMPORT_EXPIRED")
    expect(cleared).toBe(0)
    expect(added).toBe(0)
  })

  test("prompt error names the dropped session row and the untouched profile", () => {
    const message = cookiePastePromptError(JSON.stringify([
      { name: "refresh_token", value: "synthetic-old",
        domain: "app.infinall.ai", expires: 1000 },
      { name: "support", value: "synthetic", domain: "app.infinall.ai" }
    ]), siteById("infinall"))
    expect(message).toContain("session row")
    expect(message).toContain("left untouched")
    expect(message).not.toContain("synthetic-old")
  })

  test("a valid session row beside dropped non-session rows still imports", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "refresh_token", value: "synthetic-live",
        domain: "app.infinall.ai" },
      { name: "old", value: "synthetic", domain: "app.infinall.ai",
        expires: 1000 },
      { name: "g", value: "synthetic", domain: ".google.com" }
    ]), siteById("infinall"))
    expect(rows.map((row) => row.name)).toEqual(["refresh_token"])
    expect(rows.droppedCount).toBe(2)
  })

  test("expired duplicate beside a valid same-name session row imports", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "refresh_token", value: "synthetic-old",
        domain: "app.infinall.ai", expires: 1000 },
      { name: "refresh_token", value: "synthetic-live",
        domain: "app.infinall.ai" }
    ]), siteById("infinall"))
    expect(rows.map((row) => row.name)).toEqual(["refresh_token"])
    expect(rows[0].value).toBe("synthetic-live")
  })

  test("foreign-domain row sharing the session name still just drops", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "refresh_token", value: "synthetic-foreign",
        domain: "unrelated.test" },
      { name: "support", value: "synthetic", domain: "app.infinall.ai" }
    ]), siteById("infinall"))
    expect(rows.map((row) => row.name)).toEqual(["support"])
    expect(rows.droppedCount).toBe(1)
  })
})

describe("H47-3: combined claim flags are order-independent", () => {
  const NOW = 1_800_000_000_000
  const KEY = { site: "duckai", model: "model-a", mode: "Chat",
    modality: "Text" }
  const claim = (auth, upto, failL4 = false) => {
    let out = createClaim({ ...KEY, auth }, { now: NOW })
    for (let level = 0; level <= upto; level++)
      out = applyTierResult(out,
        { level, status: "pass", evidence: {} }, { now: NOW })
    if (failL4)
      out = applyTierResult(out, { level: 4, status: "fail",
        code: "MODEL_TEST_MARKER_FAILED" }, { now: NOW })
    return out
  }
  const permutations = (items) => items.length <= 1 ? [items]
    : items.flatMap((item, index) => permutations(
      [...items.slice(0, index), ...items.slice(index + 1)])
      .map((rest) => [item, ...rest]))

  test("an L4 marker failure is never hidden by a cleaner duplicate", () => {
    const claims = [claim("guest", 3), claim("guest", 3, true),
      claim("signed-in", 3)]
    for (const order of permutations(claims)) {
      const flags = combinedClaimFlags(order, KEY, { now: NOW })
      expect(flags.level).toBe(3)
      expect(flags.failed).toBe(true)
      expect(flags.toolCallClaim).toBe(false)
    }
  })

  test("duplicate levels resolve to the lowest proven level in any order", () => {
    const claims = [claim("guest", 3), claim("guest", 0),
      claim("signed-in", 3)]
    for (const order of permutations(claims))
      expect(combinedClaimFlags(order, KEY, { now: NOW }).level).toBe(0)
  })

  test("a corrupt claim for the exact identity fails closed in any order", () => {
    const corrupt = { ...claim("guest", 3, true),
      markerFailure: { at: "soon" } }
    const claims = [claim("guest", 3), corrupt, claim("signed-in", 3)]
    for (const order of permutations(claims)) {
      const flags = combinedClaimFlags(order, KEY, { now: NOW })
      expect(flags.level).toBe(-1)
      expect(flags.failed).toBe(true)
      expect(flags.toolCallClaim).toBe(false)
    }
  })

  test("both auth states at L4 with no failure still claim the marker", () => {
    const claims = [claim("guest", 4), claim("signed-in", 4),
      claim("guest", 4)]
    for (const order of permutations(claims)) {
      const flags = combinedClaimFlags(order, KEY, { now: NOW })
      expect(flags.level).toBe(4)
      expect(flags.toolMarker).toBe(true)
      expect(flags.failed).toBeUndefined()
    }
  })

  test("a single-auth claim still never surfaces, failure still blocks", () => {
    expect(combinedClaimFlags([claim("guest", 4)], KEY, { now: NOW }).level)
      .toBe(-1)
    const failed = combinedClaimFlags([claim("guest", 3, true)], KEY,
      { now: NOW })
    expect(failed.level).toBe(-1)
    expect(failed.failed).toBe(true)
  })
})
