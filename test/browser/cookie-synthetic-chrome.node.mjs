// Synthetic-Chrome cookie proof (2026-12-22): ONE Chromium, every
// accepted paste shape x every one of the eight sites, imported
// through the real createSiteCookieImporter and observed as the
// Cookie header Chromium actually sends to a route-intercepted
// fixture document. Synthetic values only; no website, no login,
// no secret, no second browser. This proves Chromium storage/send
// behaviour for the parser's output — never a live signed-in
// session, model discovery, or chat readiness.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { SITES, siteById } from "../../src/browser/sites.mjs"
import {
  COOKIE_PASTE_SHAPES, cookieMonitorCounts, createSiteCookieImporter,
  parseSiteCookies
} from "../../src/browser/cookies.mjs"
import {
  appendBugRecord, bugMonitorSummary
} from "../../src/browser/bug-monitor.mjs"

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MULTIVERSE_TEST_CHROMIUM
      ? { executablePath: process.env.MULTIVERSE_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"]
  })
})
after(async () => { await browser?.close() })

function shapesFor(site) {
  const host = new URL(site.url).hostname
  const exp = Math.floor(Date.now() / 1000) + 86400
  return {
    "name=value": ["syn_a=synthetic1", ["syn_a"]],
    "cookie-header": ["Cookie: syn_a=1; syn_b=2", ["syn_a", "syn_b"]],
    "set-cookie-header": [
      `Set-Cookie: syn_a=1; Domain=${host}; Path=/; Secure; HttpOnly; SameSite=Lax`,
      ["syn_a"]],
    "curl-cookie": [
      `curl 'https://${host}/' -b 'syn_a=1; syn_b=2'`, ["syn_a", "syn_b"]],
    "json-array": [JSON.stringify([{ name: "syn_a", value: "1",
      domain: host, path: "/", secure: true, httpOnly: true,
      sameSite: "Lax", expirationDate: exp }]), ["syn_a"]],
    "json-cookies-wrapper": [JSON.stringify(
      { cookies: [{ name: "syn_a", value: "1", domain: host }] }), ["syn_a"]],
    "json-single-object": [
      JSON.stringify({ name: "syn_a", value: "1" }), ["syn_a"]],
    "json-object-map": [
      JSON.stringify({ syn_a: "1", syn_b: "2" }), ["syn_a", "syn_b"]],
    "netscape": [`${host}\tFALSE\t/\tTRUE\t${exp}\tsyn_a\t1`, ["syn_a"]],
    "devtools-row": [`syn_a\tsynthetic1\t${host}\t/\tSession`, ["syn_a"]]
  }
}

// One context+page per site, reused across shapes: each import
// replaces the site's cookies, so the header observed for a shape
// also proves the previous shape's rows were cleared, never
// hybridized. Returns the cookie NAMES Chromium sent (never values).
async function siteFixture(site) {
  const context = await browser.newContext()
  const sent = []
  await context.route("**/*", async (route) => {
    const names = (route.request().headers().cookie || "")
      .split(";").map((part) => part.trim().split("=")[0]).filter(Boolean)
    sent.push(names)
    await route.fulfill({ contentType: "text/html",
      body: "<title>synthetic</title>ok" })
  })
  const page = await context.newPage()
  return { context, page,
    lastSent: () => sent[sent.length - 1] ?? [] }
}

test("synthetic Chrome: every paste shape imports and is sent for every site", async () => {
  assert.equal(COOKIE_PASTE_SHAPES.length, 10)
  for (const site of SITES) {
    const fixture = await siteFixture(site)
    try {
      const shapes = shapesFor(site)
      for (const shape of COOKIE_PASTE_SHAPES) {
        const [paste, expected] = shapes[shape]
        await createSiteCookieImporter(fixture.context, fixture.page, site)(paste)
        assert.deepEqual([...fixture.lastSent()].sort(), [...expected].sort(),
          `${site.id}/${shape}: Chromium sent exactly the imported rows`)
      }
      // Bare value: only Infinall's reviewed primary name maps it;
      // every other site refuses before any browser mutation, so
      // the previous shape's cookies stay exactly as they were.
      const beforeNames = [...fixture.lastSent()].sort()
      if (site.id === "infinall") {
        await createSiteCookieImporter(fixture.context, fixture.page, site)(
          "synthetic-bare-value-123")
        assert.deepEqual(fixture.lastSent(), ["refresh_token"])
      } else {
        await assert.rejects(
          createSiteCookieImporter(fixture.context, fixture.page, site)(
            "synthetic-bare-value-123"),
          /COOKIE_IMPORT_NAME_REQUIRED/)
        assert.deepEqual(
          (await fixture.context.cookies(site.url)).map((c) => c.name).sort(),
          beforeNames, `${site.id}/bare: refusal mutated nothing`)
      }
    } finally { await fixture.context.close() }
  }
})

test("synthetic Chrome: oversize cookie refuses before clearing the existing session", async () => {
  // Chromium stores at most 4096 bytes of name+value. The parser
  // previously accepted up to 8192 value bytes: the importer then
  // cleared the profile's own-site cookies, addCookies threw, and
  // the failure misreported COOKIE_IMPORT_RESTART_REQUIRED.
  const site = siteById("arena")
  const fixture = await siteFixture(site)
  try {
    await fixture.context.addCookies([
      { name: "syn_old", value: "old", domain: "arena.ai", path: "/",
        secure: true },
      { name: "syn_other", value: "x", domain: "duck.ai", path: "/",
        secure: true }])
    await assert.rejects(
      createSiteCookieImporter(fixture.context, fixture.page, site)(
        `syn_big=${"x".repeat(8000)}`),
      (error) => error.message === "COOKIE_IMPORT_INVALID"
        && error.rule === "cookie-too-large")
    assert.deepEqual(
      (await fixture.context.cookies("https://arena.ai/")).map((c) => c.name),
      ["syn_old"], "existing own-site session preserved")
    assert.deepEqual(
      (await fixture.context.cookies("https://duck.ai/")).map((c) => c.name),
      ["syn_other"], "other-site cookies untouched")
    // Boundary: name+value exactly 4096 imports and is sent.
    await createSiteCookieImporter(fixture.context, fixture.page, site)(
      `syn_big=${"x".repeat(4096 - "syn_big".length)}`)
    assert.deepEqual(fixture.lastSent(), ["syn_big"])
  } finally { await fixture.context.close() }
})

test("monitor truth: cookie counts, outcomes and summary match what happened", async () => {
  const arena = siteById("arena")
  const rows = parseSiteCookies(JSON.stringify([
    { name: "syn_a", value: "synthetic-monitor-value", domain: "arena.ai" },
    { name: "syn_exp", value: "x", domain: "arena.ai",
      expirationDate: 1000000000 },
    { name: "SID", value: "x", domain: ".google.com" },
    { name: "syn_wrong", value: "x", domain: "duck.ai" },
    { name: "syn_part", value: "x", domain: "arena.ai",
      partitionKey: { topLevelSite: "https://example.com" } },
    { name: "syn_big", value: "x".repeat(8000), domain: "arena.ai" },
    { name: "syn_nodom", value: "x" }
  ]), arena)
  assert.deepEqual(rows.map((row) => row.name), ["syn_a"])
  const counts = cookieMonitorCounts(rows)
  assert.deepEqual(counts, { cookieRows: 1, failures: 6,
    droppedExpired: 1, droppedGoogle: 1, droppedWrongSite: 1,
    droppedPartitioned: 1, droppedTooLarge: 1, droppedMissingDomain: 1 })

  const root = await mkdtemp(join(tmpdir(), "maxrouter-cookie-monitor-"))
  await appendBugRecord("arena", { step: "cookie-validate",
    authPath: "cookie-paste", outcome: "succeeded",
    code: "COOKIE_VALIDATE_OK", counts, dispatchCount: 0 }, { root })
  await appendBugRecord("arena", { step: "cookie-validate",
    authPath: "cookie-paste", outcome: "fail-closed",
    code: "COOKIE_IMPORT_INVALID", detailRule: "cookie-too-large",
    counts: { cookieRow: 1 }, dispatchCount: 0 }, { root })
  const summary = await bugMonitorSummary({ root })
  assert.equal(summary.totals.events, 2)
  assert.equal(summary.totals.failures, 1)
  assert.equal(summary.totals.successes, 1)
  assert.deepEqual(summary.byOutcome, { succeeded: 1, blocked: 1 })
  assert.equal(summary.byCause["cookie-rejected"], 1)
  assert.equal(summary.byNextAction["paste-own-site-cookie"], 1)
  // No cookie value anywhere in the monitor files.
  const walk = async (dir) => {
    const out = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...await walk(path))
      else out.push(path)
    }
    return out
  }
  for (const file of await walk(root))
    assert.ok(!(await readFile(file, "utf8"))
      .includes("synthetic-monitor-value"), `${file} leaks no value`)
})
