import { describe, expect, test } from "bun:test"
import { parseSiteCookies, createSiteCookieImporter } from "../../src/browser/cookies.mjs"
import { SITES } from "../../src/browser/sites.mjs"

const site = (id) => SITES.find((s) => s.id === id)

describe("cookie audit v0.4: wrapper forms never mint the wrong cookie", () => {
  test("attached curl forms parse the real cookie", () => {
    expect(parseSiteCookies("--cookie=session=synthetic", site("arena"))[0].name).toBe("session")
    expect(parseSiteCookies("-b'session=synthetic'", site("arena"))[0].name).toBe("session")
    expect(parseSiteCookies('-b "session=synthetic"', site("arena"))[0].name).toBe("session")
    expect(() => parseSiteCookies("'session=synthetic\"", site("arena"))).toThrow("COOKIE_IMPORT_INVALID")
  })
  test("Cookie header pairs keep attribute-named cookies; Set-Cookie rejects unknown attributes", () => {
    const rows = parseSiteCookies("Cookie: session=synthetic; path=synthetic2", site("arena"))
    expect(rows.map((r) => r.name)).toEqual(["session", "path"])
    expect(() => parseSiteCookies("Set-Cookie: session=synthetic; Foo=bar", site("arena")))
      .toThrow("COOKIE_IMPORT_INVALID")
  })
  test("multiple Set-Cookie lines import as separate cookies", () => {
    const rows = parseSiteCookies(
      "Set-Cookie: first=synthetic; Secure\nSet-Cookie: second=synthetic; Secure", site("arena"))
    expect(rows.map((r) => r.name)).toEqual(["first", "second"])
  })
  test("bare parent-domain JSON reaches the site host (Infinall/DeepSeek)", () => {
    expect(parseSiteCookies(JSON.stringify(
      [{ name: "s", value: "x", domain: "infinall.ai" }]), site("infinall"))[0].domain)
      .toBe(".infinall.ai")
    expect(parseSiteCookies(JSON.stringify(
      [{ name: "s", value: "x", domain: "deepseek.com" }]), site("deepseek"))[0].domain)
      .toBe(".deepseek.com")
  })
  test("Infinall padded three-segment value binds refresh_token", () => {
    expect(parseSiteCookies("aaa.bbb.ccc=", site("infinall"))[0].name).toBe("refresh_token")
  })
  test("bulk drops are counted for the monitor", () => {
    const rows = parseSiteCookies(JSON.stringify([
      { name: "s", value: "x", domain: "arena.ai" },
      { name: "g", value: "y", domain: ".google.com" },
      { name: "old", value: "z", domain: "arena.ai", expires: 1000 }
    ]), site("arena"))
    expect(rows).toHaveLength(1)
    expect(rows.droppedCount).toBe(2)
  })
  test("importer without clearCookies refuses instead of hybridizing", async () => {
    const importer = createSiteCookieImporter(
      { clearCookies: async () => {}, addCookies: async () => { throw new Error("must not add") } },
      { goto: async () => ({ status: () => 200 }) }, site("duckai"))
    await expect(importer("session=synthetic")).rejects.toThrow("COOKIE_IMPORT_RESTART_REQUIRED")
  })
  test("every site accepts its own domain and refuses Google", () => {
    for (const s of SITES) {
      const host = new URL(s.url).hostname
      expect(parseSiteCookies(JSON.stringify(
        [{ name: "s", value: "x", domain: host }]), s)).toHaveLength(1)
      expect(() => parseSiteCookies(JSON.stringify(
        [{ name: "s", value: "x", domain: ".google.com" }]), s))
        .toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
    }
  })
})
