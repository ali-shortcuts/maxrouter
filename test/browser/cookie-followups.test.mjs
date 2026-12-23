import { describe, expect, test } from "bun:test"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"

// Lane R follow-ups to the PR #82 review residuals. Synthetic values
// only; assertions check names/rules/counts, never echo a value.
const ruleOf = (fn) => {
  try { fn() } catch (error) { return error.rule }
  return null
}

describe("cookie follow-ups: bare Infinall value word-shape cap", () => {
  test("long lowercase-alphanumeric and hex bare values import as refresh_token", () => {
    const lower = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6" // 32 chars
    const hex = "0123456789abcdef".repeat(4) // 64 chars
    for (const value of [lower, hex]) {
      const rows = parseSiteCookies(value, siteById("infinall"))
      expect(rows).toHaveLength(1)
      expect(rows[0].name).toBe("refresh_token")
      expect(rows[0].url).toBe("https://app.infinall.ai/")
      expect(rows[0].secure).toBe(true)
      expect(rows[0].httpOnly).toBe(true)
    }
  })
  test("short word-shaped tokens still refuse missing-name, fail closed", () => {
    for (const value of ["refresh_token", "abc123", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"]) {
      expect(ruleOf(() => parseSiteCookies(value, siteById("infinall"))))
        .toBe("missing-name")
    }
  })
  test("long bare value on another site still refuses missing-name (no guessed names)", () => {
    const hex = "0123456789abcdef".repeat(4)
    expect(ruleOf(() => parseSiteCookies(hex, siteById("arena"))))
      .toBe("missing-name")
  })
})

describe("cookie follow-ups: JSON object-map metadata denylist", () => {
  test("plain name->value object map imports own-site rows", () => {
    const rows = parseSiteCookies(
      JSON.stringify({ session: "synthetic", other: "synthetic2" }),
      siteById("arena"))
    expect(rows.map((r) => r.name).sort()).toEqual(["other", "session"])
    expect(rows.every((r) => r.url === "https://arena.ai/")).toBe(true)
  })
  test("metadata keys refuse precisely instead of importing as cookies", () => {
    for (const key of ["version", "Version", "schemaVersion", "schema_version",
      "format", "exportedAt", "exported_at", "exportedBy", "exporter",
      "generator", "source", "site", "url", "origin", "timestamp",
      "createdAt", "generated_at", "cookies"]) {
      const paste = JSON.stringify({ [key]: "1", session: "synthetic" })
      expect(ruleOf(() => parseSiteCookies(paste, siteById("arena"))))
        .toBe("json-object-map-metadata")
    }
  })
  test("metadata beside a {cookies:[...]} wrapper stays fine", () => {
    const rows = parseSiteCookies(JSON.stringify({
      version: "1", exportedAt: "synthetic",
      cookies: [{ name: "session", value: "synthetic", domain: "arena.ai" }]
    }), siteById("arena"))
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe("session")
  })
})

describe("cookie follow-ups: two-column TSV empty-value row", () => {
  test("empty-value row is dropped and counted, valid rows import", () => {
    const rows = parseSiteCookies(
      "session\tsynthetic\nempty\t\nother\tsynthetic2", siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session", "other"])
    expect(rows.droppedCount).toBe(1)
    expect(rows.droppedRules).toEqual(["bad-value"])
  })
  test("header row is skipped and a lone empty-value row refuses precisely", () => {
    const rows = parseSiteCookies(
      "Name\tValue\nsession\tsynthetic", siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session"])
    expect(ruleOf(() => parseSiteCookies("empty\t", siteById("arena"))))
      .toBe("bad-value")
  })
})

describe("cookie follow-ups: curl header fragment forms", () => {
  test("--header=Cookie: and spaced/quoted header fragments import", () => {
    for (const paste of [
      "--header=Cookie: session=synthetic; other=synthetic2",
      "--header 'Cookie: session=synthetic'",
      '--header "Cookie: session=synthetic"',
      "-H 'Cookie: session=synthetic'",
      "-H Cookie: session=synthetic"
    ]) {
      const rows = parseSiteCookies(paste, siteById("arena"))
      expect(rows[0].name).toBe("session")
      expect(rows[0].url).toBe("https://arena.ai/")
    }
  })
  test("whole curl --header=Cookie: token imports", () => {
    const rows = parseSiteCookies(
      "curl 'https://arena.ai/' --header=\"Cookie: session=synthetic\"",
      siteById("arena"))
    expect(rows[0].name).toBe("session")
  })
  test("whole curl attached -H and quoted --header= import, other headers ignored", () => {
    for (const paste of [
      "curl 'https://arena.ai/' -H 'Accept: text/html' -H'Cookie: session=synthetic'",
      "curl 'https://arena.ai/' --header='Accept: text/html' --header='Cookie: session=synthetic'",
      "curl 'https://arena.ai/' --header=Cookie:\\ session=synthetic"
    ]) {
      const rows = parseSiteCookies(paste, siteById("arena"))
      expect(rows).toHaveLength(1)
      expect(rows[0].name).toBe("session")
    }
  })
  test("trailing empty TSV columns are copy artefacts, row still imports", () => {
    const rows = parseSiteCookies(
      "session\tsynthetic\t\nother\tsynthetic2\t\t", siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session", "other"])
    expect(rows.every((r) => r.url === "https://arena.ai/")).toBe(true)
  })
  test("non-cookie header fragment refuses precisely, fail closed", () => {
    expect(ruleOf(() => parseSiteCookies(
      "--header=Accept: text/html", siteById("arena"))))
      .toBe("curl-no-cookie")
    expect(ruleOf(() => parseSiteCookies(
      "-H 'Accept: text/html'", siteById("arena"))))
      .toBe("curl-no-cookie")
  })
})

describe("cookie follow-ups: neighbouring shapes unchanged", () => {
  test("pure-digit long token refuses fail-closed", () => {
    expect(ruleOf(() => parseSiteCookies("1".repeat(40), siteById("infinall"))))
      .toBe("missing-name")
  })
  test("tab-indented plain paste and tab-indented JSON still parse as before", () => {
    expect(parseSiteCookies("session=synthetic\n\tother=synthetic2",
      siteById("arena")).map((r) => r.name)).toEqual(["session", "other"])
    const rows = parseSiteCookies('{\n\t"session": "synthetic"\n}',
      siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session"])
  })
})

describe("cookie follow-ups: remaining 6020c86 cases on main", () => {
  test("whole curl --header= / attached -H import, other headers ignored", () => {
    for (const paste of [
      "curl 'https://arena.ai/' --header='Cookie: session=synthetic' --header='Accept: text/html'",
      "curl 'https://arena.ai/' --header=Cookie:\\ session=synthetic",
      "curl 'https://arena.ai/' -H'Cookie: session=synthetic'"
    ]) {
      const rows = parseSiteCookies(paste, siteById("arena"))
      expect(rows.map((r) => r.name)).toEqual(["session"])
    }
    expect(ruleOf(() => parseSiteCookies(
      "curl 'https://arena.ai/' --header='Accept: text/html'",
      siteById("arena")))).toBe("curl-no-cookie")
  })
  test("trailing empty DevTools fields do not void the row", () => {
    const rows = parseSiteCookies(
      "session\tsynthetic\t\t\nother\tsynthetic2\tarena.ai\t/\tSession\t\t",
      siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session", "other"])
    expect(ruleOf(() => parseSiteCookies("empty\t\t", siteById("arena"))))
      .toBe("bad-value")
  })
  test("BOM before a tab-separated copy still parses", () => {
    const rows = parseSiteCookies("\uFEFFsession\tsynthetic",
      siteById("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session"])
    expect(ruleOf(() => parseSiteCookies("\uFEFFempty\t", siteById("arena"))))
      .toBe("bad-value")
  })
})
