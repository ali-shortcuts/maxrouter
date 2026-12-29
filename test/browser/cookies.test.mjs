import { test, expect } from "bun:test"
import { parseSiteCookies, MAX_COOKIE_BYTES } from "../../src/browser/cookies.mjs"
import { SITES, siteById } from "../../src/browser/sites.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"

const cookie = { name: "session", value: "synthetic-only", domain: ".duck.ai", path: "/", httpOnly: true, secure: true, sameSite: "lax" }
const parse = (rows) => parseSiteCookies(JSON.stringify(rows), siteById("duckai"))
const plain = (text) => parseSiteCookies(text, siteById("duckai"))
test("cookie import accepts a plain name=value paste, no JSON needed", () => {
  expect(plain("session=synthetic-only")[0]).toEqual({ name: "session", value: "synthetic-only", url: "https://duck.ai/", secure: true, httpOnly: false, sameSite: "Lax" })
  expect(plain("session=synthetic-only; other=second")).toHaveLength(2)
  expect(plain("token=abc==")[0].value).toBe("abc==")
  expect(plain("session=synthetic-only\nsecond=two")).toHaveLength(2)
  expect(plain("session=synthetic-only; Domain=.duck.ai; Path=/; Secure; HttpOnly; SameSite=Strict")[0]).toEqual({ name: "session", value: "synthetic-only", domain: ".duck.ai", path: "/", secure: true, httpOnly: true, sameSite: "Strict" })
  expect(plain("session=synthetic-only; Max-Age=3600")[0].expires).toBeGreaterThan(Date.now() / 1000)
  expect(() => plain("synthetic-only")).toThrow("COOKIE_IMPORT_NAME_REQUIRED")
  expect(() => plain("session=")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=x; WeirdFlag")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=a; session=b")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=x; Domain=google.com")).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(() => plain("session=x; Domain=example.com")).toThrow("COOKIE_IMPORT_WRONG_SITE")
  expect(() => plain("session=x; Max-Age=0")).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => plain("session=x; Expires=Wed, 01 Jan 2020 00:00:00 GMT")).toThrow("COOKIE_IMPORT_EXPIRED")
})
test("cookie import accepts scoped JSON, normalizes browser fields, drops unrelated metadata", () => {
  expect(parse([cookie])[0]).toEqual({ ...cookie, sameSite: "Lax" })
  expect(parse({ cookies: [{ ...cookie, expirationDate: Date.now() / 1000 + 3600, storeId: "0" }] })[0].expires).toBeGreaterThan(Date.now() / 1000)
  expect(parse([{ ...cookie, session: true, expires: -1 }])[0].expires).toBeUndefined()
  expect(parseSiteCookies(JSON.stringify([{ ...cookie, domain: ".infinall.ai" }]), siteById("infinall"))).toHaveLength(1)
})

for (const site of SITES) {
  test(`${site.id} accepts only its own site's synthetic cookie`, () => {
    const host = new URL(site.url).hostname
    expect(parseSiteCookies("session=fixture-only", site)).toEqual([{
      name: "session", value: "fixture-only", url: `https://${host}/`, secure: true, httpOnly: false, sameSite: "Lax"
    }])
    const otherSite = SITES.find((candidate) => candidate.id !== site.id)
    expect(() => parseSiteCookies(JSON.stringify([{ name: "session", value: "fixture-only", domain: new URL(otherSite.url).hostname }]), site))
      .toThrow("COOKIE_IMPORT_WRONG_SITE")
    expect(() => parseSiteCookies(JSON.stringify([{ name: "session", value: "fixture-only", domain: "accounts.google.com" }]), site))
      .toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  })
}
for (const domain of ["duck.ai.evil.test", ".ai", "t3.chat"]) {
  test(`rejects unrelated cookie domain ${domain}`, () => { expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_WRONG_SITE") })
}
for (const domain of ["accounts.google.com", ".google.com", "google.com", "mail.google.com"]) {
  test(`rejects Google cookie domain ${domain} with its own code, not wrong-site`, () => {
    expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
    // A Google-looking name on the selected site is still the site's own cookie.
    expect(parse([{ ...cookie, name: "google-session" }])).toHaveLength(1)
  })
}
test("cookie import rejects expired, malformed, oversized and ambiguous data without values in errors", () => {
  const invalid = [[], [{ ...cookie, value: "line\nbreak" }], [{ ...cookie, name: "invalid;name" }], [{ ...cookie, expires: 1 }], [{ ...cookie, secure: "true" }], [{ ...cookie, sameSite: "whatever" }], [{ ...cookie, sameSite: "__proto__" }], [{ ...cookie, partitionKey: { topLevelSite: "https://duck.ai" } }], [{ ...cookie, path: "relative" }], { cookies: [cookie], origins: [{}] }, [{ ...cookie, value: "x".repeat(8193) }]]
  for (const input of invalid) {
    try { parse(input); throw new Error("expected failure") }
    catch (error) { expect(error.message).toStartWith("COOKIE_IMPORT_"); expect(error.message).not.toContain(cookie.value) }
  }
  expect(() => parseSiteCookies("x".repeat(MAX_COOKIE_BYTES + 1), siteById("duckai"))).toThrow("COOKIE_IMPORT_INVALID")
})
test("rejected rows carry their row index and rule without cookie names or values", () => {
  const thrown = (rows) => { try { parse(rows) } catch (error) { return error } throw new Error("expected failure") }
  // Bulk export: the unrelated row is dropped, never imported.
  expect(parse([cookie, { ...cookie, name: "other", domain: "example.com" }])).toHaveLength(1)
  const wrongSite = thrown([{ ...cookie, name: "other", domain: "example.com" }])
  expect(wrongSite.message).toBe("COOKIE_IMPORT_WRONG_SITE")
  expect(wrongSite.rowIndex).toBe(0)
  expect(wrongSite.rule).toBe("wrong-site")
  const expired = thrown([{ ...cookie, expires: 1 }])
  expect(expired.message).toBe("COOKIE_IMPORT_EXPIRED")
  expect(expired.rowIndex).toBe(0)
  expect(expired.rule).toBe("expired")
  const google = thrown([{ ...cookie, domain: "google.com" }])
  expect(google.message).toBe("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(google.rowIndex).toBe(0)
  expect(google.rule).toBe("google-domain")
})
test("__Host cookies cannot be broadened into domain cookies", () => {
  expect(() => parse([{ ...cookie, name: "__Host-session" }])).toThrow()
  expect(parse([{ ...cookie, name: "__Host-session", domain: "duck.ai" }])[0].secure).toBe(true)
})
async function upload(helper, text, origin = new URL(helper.url).origin) {
  const form = new FormData()
  form.set("cookies", new Blob([text], { type: "application/json" }), "site.json")
  return fetch(`${helper.url}/cookies`, { method: "POST", headers: { origin }, body: form })
}
test("cookie helper requires explicit mode, same origin, file import, validation and confirmation", async () => {
  let imported = 0, validated = 0
  const helper = await confirmationPage({ label: "Duck.ai", importCookies: async (text) => { parseSiteCookies(text, siteById("duckai")); imported++ }, validate: async () => { validated++; return 1 } })
  const origin = new URL(helper.url).origin
  try {
    expect(await (await fetch(helper.url)).text()).toContain('type="file"')
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(409)
    expect((await upload(helper, JSON.stringify([cookie]), "https://evil.test")).status).toBe(403)
    expect(imported).toBe(0)
    const bad = await upload(helper, JSON.stringify([{ ...cookie, domain: ".google.com" }]))
    expect(bad.status).toBe(409)
    expect(await bad.text()).not.toContain(cookie.value)
    expect((await upload(helper, JSON.stringify([cookie]))).status).toBe(200)
    expect(imported).toBe(1)
    // Import auto-validates in the background; no Confirm click.
    expect(validated).toBe(1)
    await helper.completion
  } finally { helper.cancel() }
})
test("ordinary browser flow exposes no cookie upload endpoint", async () => {
  const helper = await confirmationPage({ label: "Duck.ai", validate: async () => {} })
  try { expect((await upload(helper, JSON.stringify([cookie]))).status).toBe(403) }
  finally { helper.cancel() }
})
test("cookie import is size-bounded even for a valid multipart form", async () => {
  let imported = false
  const helper = await confirmationPage({ label: "Duck.ai", importCookies: async () => { imported = true }, validate: async () => {} })
  try {
    expect((await upload(helper, "x".repeat(MAX_COOKIE_BYTES + 5000))).status).toBe(413)
    expect(imported).toBe(false)
  } finally { helper.cancel() }
})

test("a rejected cookie file may be corrected before any browser mutation", async () => {
  const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
  const calls = []
  const importer = createSiteCookieImporter({ clearCookies: async () => {}, clearCookies: async () => {}, addCookies: async () => { calls.push("add") } }, { goto: async () => { calls.push("goto"); return { status: () => 200 } } }, siteById("duckai"))
  await expect(importer(JSON.stringify([{ ...cookie, domain: ".google.com" }]))).rejects.toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(calls).toEqual([])
  await importer(JSON.stringify([cookie]))
  expect(calls).toEqual(["add", "goto"])
  await expect(importer(JSON.stringify([cookie]))).rejects.toThrow("COOKIE_IMPORT_RESTART_REQUIRED")
  expect(calls).toEqual(["add", "goto"])
})

for (const failure of ["add", "goto"]) {
  test(`partial cookie import failure at ${failure} refuses any second import without leaking raw errors`, async () => {
    const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
    const calls = []
    const importer = createSiteCookieImporter({ clearCookies: async () => {}, clearCookies: async () => {}, addCookies: async () => { calls.push("add"); if (failure === "add") throw new Error("private-browser-error") } }, { goto: async () => { calls.push("goto"); throw new Error("private-browser-error") } }, siteById("duckai"))
    const helper = await confirmationPage({ label: "Duck.ai", importCookies: importer, validate: async () => { throw new Error("must-not-confirm") } })
    try {
      const first = await upload(helper, JSON.stringify([cookie]))
      expect(first.status).toBe(409)
      const message = await first.text()
      expect(message).toContain("fresh profile")
      expect(message).not.toContain("private-browser-error")
      expect(message).not.toContain(cookie.value)
      const before = [...calls]
      expect((await upload(helper, JSON.stringify([{ ...cookie, value: "different-cookie-file" }]))).status).toBe(409)
      expect(calls).toEqual(before)
      expect(calls).toEqual(failure === "add" ? ["add"] : ["add", "goto"])
      expect((await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })).status).toBe(409)
    } finally { helper.cancel() }
  })
}

test("unmapped cookie setup does not solicit a file or apply an upload before the map exists", async () => {
  let imported = 0, validated = 0
  const helper = await confirmationPage({ label: "Duck.ai", mappingRequired: true, guestOnly: true,
    importCookies: async () => { imported++ }, validate: async () => { validated++ } })
  const origin = new URL(helper.url).origin
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain("Cookie import is unavailable until the chat map is configured")
    expect(html).not.toContain('type="file"')
    expect(html).not.toContain('action="' + new URL(helper.url).pathname + '/cookies"')
    expect((await upload(helper, JSON.stringify([cookie]), "https://evil.test")).status).toBe(403)
    const response = await upload(helper, JSON.stringify([cookie]))
    expect(response.status).toBe(409)
    const denied = await response.text()
    expect(denied).toContain("BROWSER_MAPPING_REQUIRED")
    expect(denied).toContain("Back to connection")
    expect(denied).not.toContain(cookie.value)
    expect(imported).toBe(0)
    // Direct confirmation of a known missing map settles promptly
    // with the precise code instead of sitting in "connecting".
    expect((await fetch(helper.url, { method: "POST", headers: { origin } })).status).toBe(409)
    expect(validated).toBe(0)
    await expect(helper.completion).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  } finally { helper.cancel() }
})

// Synthetic segments only: never put a real exported token in this fixture.
const pastedToken = "fixtureHeader.fixturePayload.fixtureSignature"
test("Infinall accepts the observed refresh_token value-only paste without decoding its contents", () => {
  const rows = parseSiteCookies(`  ${pastedToken}\n`, siteById("infinall"))
  expect(rows).toEqual([{ name: "refresh_token", value: pastedToken, url: "https://app.infinall.ai/", secure: true, httpOnly: true, sameSite: "Lax" }])
})
test("value-only Infinall shortcut does not guess cookie names for another website", () => {
  for (const id of ["arena", "askai", "t3-chat", "duckai", "gemma", "g4f"]) {
    expect(() => parseSiteCookies(pastedToken, siteById(id))).toThrow("COOKIE_IMPORT_NAME_REQUIRED")
    expect(parseSiteCookies(`session=${pastedToken}`, siteById(id))[0].name).toBe("session")
  }
})
test("Infinall shortcut keeps explicit names, scopes, limits and malformed-text rejection", () => {
  const site = siteById("infinall")
  expect(parseSiteCookies(`another=${pastedToken}`, site)[0].name).toBe("another")
  expect(parseSiteCookies("broken-json", site)[0].name).toBe("refresh_token")
  expect(parseSiteCookies('"' + pastedToken + '"', site)[0].name).toBe("refresh_token")
  expect(() => parseSiteCookies(`Bearer ${pastedToken}`, site)).toThrow("COOKIE_IMPORT_NAME_REQUIRED")
  for (const text of [`${pastedToken}; Secure`, `${pastedToken}\n${pastedToken}`, "x".repeat(8193) + ".b.c"]) {
    expect(() => parseSiteCookies(text, site)).toThrow("COOKIE_IMPORT_INVALID")
  }
  expect(() => parseSiteCookies(`refresh_token=${pastedToken}; Domain=accounts.google.com`, site)).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(() => parseSiteCookies(`refresh_token=${pastedToken}; Domain=unrelated.test`, site)).toThrow("COOKIE_IMPORT_WRONG_SITE")
})

test("cookie import honors hostOnly scope instead of widening to subdomains", () => {
  const rows = parse([{ ...cookie, domain: "duck.ai", hostOnly: true }])
  expect(rows[0].domain).toBeUndefined()
  expect(rows[0].url).toBe("https://duck.ai/")
  expect(rows[0].name).toBe("session")
  // Domain cookies keep their explicit domain scope.
  expect(parse([{ ...cookie, hostOnly: false }])[0].domain).toBe(".duck.ai")
  expect(() => parse([{ ...cookie, hostOnly: "yes" }])).toThrow("COOKIE_IMPORT_INVALID")
})
test("cookie import normalizes domain case and trailing dot, rejects duplicate plain attributes", () => {
  expect(parse([{ ...cookie, domain: ".DUCK.AI" }])[0].domain).toBe(".duck.ai")
  expect(plain("session=x; Domain=DUCK.AI.")[0].domain).toBe(".duck.ai")
  expect(() => plain("session=x; Domain=accounts.GOOGLE.com")).toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(() => plain("session=x; Domain=duck.ai; Domain=duck.ai")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=x; Secure; Secure")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=x; Path=/; Path=/chat")).toThrow("COOKIE_IMPORT_INVALID")
})

test("every cookie rejection carries a precise rule for the owner's paste test", () => {
  const arena = siteById("arena")
  const ruleOf = (text, site = arena) => {
    try { parseSiteCookies(text, site) } catch (error) { return `${error.message}:${error.rule}:${error.rowIndex ?? "-"}` }
    return "accepted"
  }
  expect(ruleOf("bare-value")).toBe("COOKIE_IMPORT_NAME_REQUIRED:missing-name:-")
  expect(ruleOf("=value")).toContain("missing-name")
  expect(ruleOf("session=")).toContain("empty-value")
  expect(ruleOf("session=x; Domain=example.com")).toBe("COOKIE_IMPORT_WRONG_SITE:wrong-site:0")
  expect(ruleOf("session=x; Domain=accounts.google.com")).toBe("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED:google-domain:0")
  expect(ruleOf(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", expires: 1 }]))).toBe("COOKIE_IMPORT_EXPIRED:expired:0")
  expect(ruleOf(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", sameSite: "bogus" }]))).toContain("bad-samesite")
  expect(ruleOf(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", partitioned: true }]))).toContain("partitioned-cookie")
  expect(ruleOf("s=x; s=y")).toBe("COOKIE_IMPORT_INVALID:duplicate-cookie:1")
  expect(ruleOf("")).toContain("empty-paste")
  // Millisecond expiry exports are normalized to seconds, not rejected.
  const ms = Date.now() + 3600_000
  expect(parseSiteCookies(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", expirationDate: ms }]), arena)[0].expires)
    .toBeCloseTo(ms / 1000, 0)
})

test("host-only scope is never widened; attribute ambiguity never mints cookies", () => {
  const arena = siteById("arena")
  expect(parseSiteCookies("session=x", arena)[0].url).toBe("https://arena.ai/")
  expect(parseSiteCookies(JSON.stringify([{ name: "s", value: "x", domain: ".arena.ai" }]), arena)[0].domain).toBe(".arena.ai")
  expect(parseSiteCookies(JSON.stringify([
    { name: "s", value: "x", domain: "arena.ai" }, { name: "s", value: "y", domain: "arena.ai" }
  ]), arena)).toEqual([expect.objectContaining({ value: "y" })])
  // Host-only and domain rows for one name/domain/path are one
  // identity, never two live scopes: the later bulk row wins.
  expect(parseSiteCookies(JSON.stringify([
    { name: "s", value: "x", domain: "arena.ai", hostOnly: true },
    { name: "s", value: "y", domain: ".arena.ai", hostOnly: false }
  ]), arena)).toEqual([expect.objectContaining({ value: "y", domain: ".arena.ai" })])
  expect(() => parseSiteCookies("session=x; Secure=true", arena)).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => parseSiteCookies("session=x; Priority=High", arena)).toThrow("COOKIE_IMPORT_INVALID")
  // RFC 6265: Max-Age wins over Expires when a server sends both.
  expect(parseSiteCookies("session=x; Expires=Wed, 01 Jan 2030 00:00:00 GMT; Max-Age=60", arena)[0].expires)
    .toBeLessThan(Date.now() / 1000 + 120)
  expect(() => parseSiteCookies(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", expires: 1e20 }]), arena)).toThrow("COOKIE_IMPORT_INVALID")
  expect(parseSiteCookies(JSON.stringify([{ name: "s", value: "x", domain: "arena.ai", expires: "2030-01-01" }]), arena)[0].expires).toBeGreaterThan(Date.now() / 1000)
})

test("an attribute before any cookie never mints a cookie named after it", () => {
  expect(() => plain("Domain=.duck.ai; session=x")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("Secure=1; session=x")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("Path=/; session=x")).toThrow("COOKIE_IMPORT_INVALID")
})

test("real-world paste formats users actually copy are accepted", () => {
  const arena = siteById("arena")
  const parseArena = (text) => parseSiteCookies(text, arena)
  // Netscape cookies.txt (curl / yt-dlp / Cookie-Editor Netscape export)
  const netscape = "# Netscape HTTP Cookie File\n#HttpOnly_.arena.ai\tTRUE\t/\tTRUE\t1893456000\tsession\tfixture-only\n.arena.ai\tTRUE\t/\tFALSE\t0\ttheme\tdark\n"
  const fromNetscape = parseArena(netscape)
  expect(fromNetscape).toHaveLength(2)
  expect(fromNetscape[0]).toMatchObject({ name: "session", value: "fixture-only", domain: ".arena.ai", httpOnly: true, secure: true })
  expect(fromNetscape[1].expires).toBeUndefined()
  // DevTools / curl header copies
  expect(parseArena("Cookie: session=fixture-only; theme=dark")).toHaveLength(2)
  expect(parseArena("Set-Cookie: session=fixture-only; Path=/; Secure; HttpOnly")[0])
    .toMatchObject({ name: "session", secure: true, httpOnly: true })
  expect(parseArena("-b 'session=fixture-only'")[0].value).toBe("fixture-only")
  expect(parseArena('session="fixture-only"')[0].value).toBe("fixture-only")
  // Single-object JSON and wrappers with extra metadata keys
  expect(parseArena(JSON.stringify({ name: "session", value: "fixture-only", domain: ".arena.ai" }))).toHaveLength(1)
  expect(parseArena(JSON.stringify({ cookies: [{ name: "session", value: "fixture-only", domain: ".arena.ai" }], exportedAt: "x" }))).toHaveLength(1)
})

test("bulk exports: unusable rows are dropped, usable session rows import", () => {
  const arena = siteById("arena")
  const rows = [
    { name: "session", value: "fixture-only", domain: ".arena.ai", expirationDate: 1893456000 },
    { name: "old", value: "x", domain: ".arena.ai", expirationDate: 1000000000 },
    { name: "empty", value: "", domain: ".arena.ai" },
    { name: "part", value: "x", domain: ".arena.ai", partitionKey: { topLevelSite: "https://arena.ai" } },
    { name: "api", value: "x", domain: "api.arena.ai" },
    { name: "g", value: "x", domain: ".google.com" },
    { name: "session", value: "fixture-newer", domain: ".arena.ai", expirationDate: 1893456000 }
  ]
  const parsed = parseSiteCookies(JSON.stringify(rows), arena)
  // api.arena.ai is an own-site subdomain, so it imports too; the
  // expired/empty/partitioned/Google rows are dropped, never imported.
  expect(parsed).toHaveLength(2)
  expect(parsed.find((row) => row.name === "session").value).toBe("fixture-newer")
  // Nothing usable keeps the precise error instead of importing zero cookies.
  expect(() => parseSiteCookies(JSON.stringify([{ name: "g", value: "x", domain: ".google.com" }]), arena))
    .toThrow("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  expect(() => parseSiteCookies(JSON.stringify([{ name: "old", value: "x", domain: ".arena.ai", expirationDate: 1000000000 }]), arena))
    .toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parseSiteCookies(JSON.stringify([{ name: "s", value: "x", domain: "example.com" }]), arena))
    .toThrow("COOKIE_IMPORT_WRONG_SITE")
})

test("deepseek parent-domain session cookies are own-site", () => {
  const parsed = parseSiteCookies(
    JSON.stringify([{ name: "session", value: "fixture-only", domain: ".deepseek.com" }]),
    siteById("deepseek"))
  expect(parsed).toHaveLength(1)
  expect(parsed[0].domain).toBe(".deepseek.com")
})

test("mixed browser export: expired and third-party rows skipped, own-site rows imported", () => {
  const rows = parse([
    cookie,
    { name: "analytics", value: "x", domain: ".duck.ai", expires: 1 },
    { name: "tracker", value: "y", domain: "analytics.example.com" },
    { name: "second", value: "z", domain: "duck.ai" },
    cookie
  ])
  expect(rows.map((row) => row.name)).toEqual(["session", "second"])
  // A Google row in a bulk export is dropped, never imported; a
  // Google-only paste still rejects with its own code (above).
  expect(parse([cookie, { name: "g", value: "x", domain: ".google.com" }]))
    .toHaveLength(1)
  // No own-site row at all still fails precisely.
  expect(() => parse([{ name: "t", value: "y", domain: "example.com" },
    { name: "u", value: "z", domain: "example.org" }])).toThrow("COOKIE_IMPORT_WRONG_SITE")
})
test("parent-domain and subdomain cookies are own-site (DeepSeek .deepseek.com)", () => {
  const deepseek = siteById("deepseek")
  expect(parseSiteCookies(JSON.stringify([
    { name: "session", value: "fixture-only", domain: ".deepseek.com" }]), deepseek)).toHaveLength(1)
  expect(parseSiteCookies(JSON.stringify([
    { name: "session", value: "fixture-only", domain: "auth.arena.ai" }]), siteById("arena"))).toHaveLength(1)
  expect(() => parseSiteCookies(JSON.stringify([
    { name: "session", value: "fixture-only", domain: "deepseek.com.evil.test" }]), deepseek))
    .toThrow("COOKIE_IMPORT_WRONG_SITE")
})
test("netscape cookies.txt and quoted values paste as copied", () => {
  const netscape = "# Netscape HTTP Cookie File\n#HttpOnly_.duck.ai\tTRUE\t/\tTRUE\t1893456000\tsession\tsynthetic-only\n.duck.ai\tTRUE\t/\tFALSE\t0\tsecond\ttwo"
  const rows = plain(netscape)
  expect(rows.map((row) => row.name)).toEqual(["session", "second"])
  expect(rows[0].httpOnly).toBe(true)
  expect(plain('session="synthetic-only"')[0].value).toBe("synthetic-only")
})

test("Domain= without a dot and Netscape TRUE are domain cookies; Netscape FALSE is host-only", () => {
  // Set-Cookie Domain attribute (leading dot optional/ignored) scopes to
  // subdomains; Playwright needs the leading dot to express that.
  expect(plain("session=x; Domain=duck.ai")[0]).toEqual({
    name: "session", value: "x", domain: ".duck.ai", path: "/", secure: true, httpOnly: false, sameSite: "Lax" })
  expect(plain("session=x; Domain=DUCK.AI.")[0].domain).toBe(".duck.ai")
  // The attribute belongs only to its own cookie; the next stays host-only.
  const pair = plain("session=x; Domain=duck.ai; other=y")
  expect(pair[0].domain).toBe(".duck.ai")
  expect(pair[1].url).toBe("https://duck.ai/")
  // JSON hostOnly:false without a dot is likewise a domain cookie.
  expect(parse([{ ...cookie, domain: "duck.ai", hostOnly: false }])[0].domain).toBe(".duck.ai")
  const netscape = (domain, includeSubdomains, path = "/") =>
    plain(`${domain}\t${includeSubdomains}\t${path}\tTRUE\t1893456000\tsession\tx`)[0]
  expect(netscape("duck.ai", "TRUE").domain).toBe(".duck.ai")
  expect(netscape(".duck.ai", "TRUE").domain).toBe(".duck.ai")
  expect(netscape(".duck.ai", "FALSE").url).toBe("https://duck.ai/")
  expect(netscape("duck.ai", "false").url).toBe("https://duck.ai/")
  // A malformed include-subdomains/secure/expiry field is not guessed at.
  expect(() => plain("duck.ai\tYES\t/\tTRUE\t1893456000\tsession\tx")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("duck.ai\tTRUE\t/\tYES\t1893456000\tsession\tx")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("duck.ai\tTRUE\t/\tTRUE\tjunk\tsession\tx")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("duck.ai\tTRUE\t/\tTRUE\t-5\tsession\tx")).toThrow("COOKIE_IMPORT_INVALID")
})

test("host-only non-root path stays exact instead of widening to /", () => {
  // Playwright truncates a url-form cookie path to its directory
  // (/chat -> /), so a host-only path cookie must use bare domain+path.
  expect(parse([{ ...cookie, domain: "duck.ai", hostOnly: true, path: "/chat" }])[0])
    .toMatchObject({ domain: "duck.ai", path: "/chat" })
  expect(parse([{ ...cookie, domain: "duck.ai", hostOnly: true, path: "/chat" }])[0].url).toBeUndefined()
  expect(plain("session=x; Path=/chat")[0]).toMatchObject({ domain: "duck.ai", path: "/chat" })
  expect(plain("session=x; Path=/chat/")[0]).toMatchObject({ domain: "duck.ai", path: "/chat/" })
  expect(plain("session=x; Domain=duck.ai; Path=/chat")[0]).toMatchObject({ domain: ".duck.ai", path: "/chat" })
  expect(plain("session=x")[0].url).toBe("https://duck.ai/")
})

test("cookie paths containing ? # or backslash are rejected, never reinterpreted", () => {
  for (const path of ["/chat?next=/", "/chat#frag", "/chat\\evil", "/\\evil"]) {
    expect(() => parse([{ ...cookie, path }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => plain(`session=x; Path=${path}`)).toThrow("COOKIE_IMPORT_INVALID")
  }
  // Percent-encoding is a literal path character and stays allowed.
  expect(plain("session=x; Path=/chat%3Fx")[0].path).toBe("/chat%3Fx")
  // Bulk: the bad-path row is dropped, the usable row still imports.
  expect(parse([cookie, { ...cookie, name: "bad", path: "/chat?x=1" }])).toHaveLength(1)
})

test("malformed domain labels are rejected instead of passing as own-site", () => {
  for (const domain of ["..duck.ai", ".duck..ai", "x..duck.ai", "-x.duck.ai", "x-.duck.ai",
    "_x.duck.ai", "x_y.duck.ai", `${"a".repeat(64)}.duck.ai`, "duck.ai:443", "*.duck.ai",
    "duck.ai..", "duck .ai", "duck.ai/path", "@duck.ai"]) {
    expect(() => parse([{ ...cookie, domain }])).toThrow("COOKIE_IMPORT_INVALID")
  }
  expect(() => plain("session=x; Domain=..duck.ai")).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => plain("session=x; Domain=-duck.ai")).toThrow("COOKIE_IMPORT_INVALID")
  // Bulk: malformed row dropped, usable row imports; valid labels still pass.
  expect(parse([cookie, { ...cookie, name: "bad", domain: "..duck.ai" }])).toHaveLength(1)
  expect(parse([{ ...cookie, domain: "api-1.duck.ai" }])).toHaveLength(1)
  expect(parse([{ ...cookie, domain: ".duck.ai." }])[0].domain).toBe(".duck.ai")
  // A well-formed unrelated domain keeps its precise wrong-site code.
  expect(() => parse([{ ...cookie, domain: "example.com" }])).toThrow("COOKIE_IMPORT_WRONG_SITE")
})

test("__Secure-/__Host- prefix rules are case-insensitive", () => {
  for (const name of ["__secure-session", "__SECURE-session", "__SeCuRe-session"]) {
    // secure:false is forced to Secure on import (own https site),
    // so the prefix rule is satisfied, never planted insecure.
    expect(parse([{ ...cookie, name, domain: "duck.ai", secure: false }])[0].secure).toBe(true)
    expect(parse([{ ...cookie, name, domain: "duck.ai", secure: true }])).toHaveLength(1)
  }
  for (const name of ["__host-session", "__HOST-session", "__HoSt-session"]) {
    // Domain cookie, non-root path, and insecure variants all refuse.
    expect(() => parse([{ ...cookie, name }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, name, domain: "duck.ai", hostOnly: false }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(() => parse([{ ...cookie, name, domain: "duck.ai", path: "/chat" }])).toThrow("COOKIE_IMPORT_INVALID")
    expect(parse([{ ...cookie, name, domain: "duck.ai", secure: false }])[0].secure).toBe(true)
    expect(parse([{ ...cookie, name, domain: "duck.ai" }])).toHaveLength(1)
    // A plain Domain= attribute (even without dot, even same host) is a
    // domain cookie, so __Host- with it refuses in any casing.
    expect(() => plain(`${name}=x; Domain=duck.ai; Secure`)).toThrow("COOKIE_IMPORT_INVALID")
    expect(plain(`${name}=x; Path=/; Secure`)[0].url).toBe("https://duck.ai/")
  }
})

test("an expired expiry is never resurrected by a session flag or a second expiry field", () => {
  const past = 1000000000, future = 1893456000
  expect(() => parse([{ ...cookie, session: true, expires: past }])).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parse([{ ...cookie, session: true, expirationDate: past }])).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parse([{ ...cookie, session: true, expires: 0 }])).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parse([{ ...cookie, expires: -1, expirationDate: past }])).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parse([{ ...cookie, expires: future, expirationDate: past }])).toThrow("COOKIE_IMPORT_EXPIRED")
  expect(() => parse([{ ...cookie, expires: past, expirationDate: future }])).toThrow("COOKIE_IMPORT_EXPIRED")
  // Contradictory session+future-expiry and malformed expiry refuse coded,
  // instead of silently picking one interpretation.
  expect(() => parse([{ ...cookie, session: true, expires: future }])).toThrow("COOKIE_IMPORT_INVALID")
  expect(() => parse([{ ...cookie, session: true, expires: "junk" }])).toThrow("COOKIE_IMPORT_INVALID")
  // The genuine session forms keep working.
  expect(parse([{ ...cookie, session: true, expires: -1 }])[0].expires).toBeUndefined()
  expect(parse([{ ...cookie, session: true }])[0].expires).toBeUndefined()
  expect(parse([{ ...cookie, expires: future, expirationDate: future }])[0].expires).toBe(future)
  // Bulk: the expired-session row is dropped, never imported as a session.
  const rows = parse([cookie, { ...cookie, name: "old", session: true, expires: past }])
  expect(rows.map((row) => row.name)).toEqual(["session"])
})

test("bulk invalid SameSite is dropped, never downgraded to Lax", () => {
  for (const sameSite of ["bogus", "Strict-ish", "", null, true, 42]) {
    const rows = parse([cookie, { ...cookie, name: "bad", sameSite }])
    expect(rows.map((row) => row.name)).toEqual(["session"])
    expect(() => parse([{ ...cookie, sameSite }])).toThrow("COOKIE_IMPORT_INVALID")
  }
  // Known exporter spellings still normalize exactly.
  expect(parse([{ ...cookie, sameSite: "no_restriction" }])[0].sameSite).toBe("None")
  expect(parse([{ ...cookie, sameSite: "unspecified" }])[0].sameSite).toBe("Lax")
  expect(parse([{ ...cookie, sameSite: "STRICT" }])[0].sameSite).toBe("Strict")
})

test("importer clears own-scope cookie domains by pattern without reading values", async () => {
  const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
  const existing = [
    { name: "session", value: "old", domain: "duck.ai", path: "/" },
    { name: "session", value: "old", domain: ".duck.ai", path: "/" },
    { name: "api", value: "old", domain: "api.duck.ai", path: "/chat" },
    { name: "deep", value: "old", domain: ".api.duck.ai", path: "/" },
    { name: "session", value: "old", domain: "duck.ai", path: "/" }, // duplicate triple
    { name: "g", value: "keep", domain: ".google.com", path: "/" },
    { name: "other", value: "keep", domain: "example.com", path: "/" },
    { name: "lookalike", value: "keep", domain: "duck.ai.evil.test", path: "/" },
    { name: "notduck", value: "keep", domain: ".notduck.ai", path: "/" }
  ]
  const cleared = [], calls = []
  const importer = createSiteCookieImporter({
    clearCookies: async (filter) => { calls.push("clear")
      for (const entry of existing) if (filter.domain.test(entry.domain)) cleared.push(entry.domain) },
    addCookies: async () => { calls.push("add") }
  }, { goto: async () => { calls.push("goto"); return { status: () => 200 } } }, siteById("duckai"))
  await importer("session=fixture-only")
  expect(cleared).toEqual(["duck.ai", ".duck.ai", "api.duck.ai", ".api.duck.ai", "duck.ai"])
  expect(calls.at(-2)).toBe("add"); expect(calls.at(-1)).toBe("goto")
})

test("importer clears parent-domain cookies exactly but keeps sibling subdomains", async () => {
  const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
  const existing = [
    { name: "session", value: "old", domain: ".deepseek.com", path: "/" },
    { name: "session", value: "old", domain: "deepseek.com", path: "/" },
    { name: "session", value: "old", domain: "chat.deepseek.com", path: "/" },
    { name: "session", value: "old", domain: ".chat.deepseek.com", path: "/api" },
    { name: "sibling", value: "keep", domain: "auth.deepseek.com", path: "/" },
    { name: "sibling", value: "keep", domain: ".auth.deepseek.com", path: "/" },
    { name: "g", value: "keep", domain: "accounts.google.com", path: "/" }
  ]
  const cleared = []
  const importer = createSiteCookieImporter({
    clearCookies: async (filter) => {
      for (const entry of existing) if (filter.domain.test(entry.domain)) cleared.push(entry.domain) },
    addCookies: async () => {}
  }, { goto: async () => ({ status: () => 200 }) }, siteById("deepseek"))
  await importer("session=fixture-only")
  expect(new Set(cleared)).toEqual(new Set(
    [".deepseek.com", "deepseek.com", "chat.deepseek.com", ".chat.deepseek.com"]))
})

test("importer clear failure refuses before adding", async () => {
  const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
  let added = 0
  for (const context of [
    { clearCookies: async () => { throw new Error("private") }, addCookies: async () => { added++ } }
  ]) {
    const importer = createSiteCookieImporter(context,
      { goto: async () => ({ status: () => 200 }) }, siteById("duckai"))
    await expect(importer("session=fixture-only")).rejects.toThrow("COOKIE_IMPORT_RESTART_REQUIRED")
  }
  expect(added).toBe(0)
})

test("secure:false is forced to Secure for the site's own cookies", () => {
  expect(parse([{ ...cookie, secure: false }])[0].secure).toBe(true)
  expect(parse([{ ...cookie, sameSite: "none", secure: false }])[0])
    .toMatchObject({ secure: true, sameSite: "None" })
  // Netscape FALSE and plain no-Secure forms force on too.
  const netscape = ".duck.ai\tTRUE\t/\tFALSE\t1893456000\tsession\tfixture-only"
  expect(parseSiteCookies(netscape, siteById("duckai"))[0].secure).toBe(true)
  expect(plain("session=fixture-only; Path=/")[0].secure).toBe(true)
})

test("importer refuses a recorded access stop before any cookie mutation (hunter High 10)", async () => {
  const { createSiteCookieImporter } = await import("../../src/browser/cookies.mjs")
  const { navigateSite } = await import("../../src/browser/navigation.mjs")
  const calls = []
  const page = { goto: async () => { calls.push("goto"); return { status: () => 403 } } }
  // Record the access stop on this exact page first.
  await expect(navigateSite(page, siteById("duckai")))
    .rejects.toThrow("BROWSER_ACCESS_DENIED")
  calls.length = 0
  const importer = createSiteCookieImporter({
    clearCookies: async () => { calls.push("clear") },
    addCookies: async () => { calls.push("add") }
  }, page, siteById("duckai"))
  const error = await importer("session=fixture-only")
    .then(() => null, (e) => e)
  expect(error?.message).toBe("COOKIE_IMPORT_RESTART_REQUIRED")
  expect(error?.browserAccessCode).toBe("BROWSER_ACCESS_DENIED")
  // The existing session must survive untouched: no clear, no add,
  // no navigation around the access stop.
  expect(calls).toEqual([])
})
