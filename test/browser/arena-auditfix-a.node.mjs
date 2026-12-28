// Audit-fix lane A regressions for the Arena candidate driver:
// runtime deadline/challenge/dispatch contract, bounded evaluate,
// virtualized picker scroll-back, catalogue completeness honesty,
// click obstruction, and composer fail-closed. Fixture page only;
// no real Arena traffic.
import test from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { getEventListeners } from "node:events"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { arenaFixtureHtml } from "../fixtures/arena-signed-in-fixture.mjs"
import { createArenaCandidateDriver, arenaObservationBounds }
  from "../../src/browser/arena-driver.mjs"
import { createHostTurnDeadline }
  from "../../src/browser/turn-deadline.mjs"

async function launch(scenario = {}) {
  const browser = await chromium.launch()
  const context = await browser.newContext()
  await context.route("https://arena.ai/**", async (route) => {
    await route.fulfill({ contentType: "text/html",
      body: arenaFixtureHtml(scenario) })
  })
  const page = await context.newPage()
  await page.goto("https://arena.ai/text")
  return { browser, page }
}
const dispatches = (page) => page.evaluate(() => window.__arena.dispatches)

test("bounds: NaN/infinite/huge timeouts clamp to finite windows", async () => {
  assert.deepEqual(arenaObservationBounds(
    { timeoutMs: NaN, captchaWaitMs: Infinity }),
    { timeoutMs: 120_000, captchaWaitMs: 300_000 })
  assert.deepEqual(arenaObservationBounds(
    { timeoutMs: 10 ** 12, captchaWaitMs: -5 }),
    { timeoutMs: 600_000, captchaWaitMs: 0 })
  const { browser, page } = await launch()
  try {
    const driver = createArenaCandidateDriver()
    await driver.selectExact(page, "claude-fixture-1", "text")
    const text = await driver.sendTurn(page, {
      prompt: "Reply with exactly: OK", expectedAnswers: 0,
      section: "text", timeoutMs: NaN, captchaWaitMs: NaN })
    assert.equal(text, "OK")
    assert.equal(await dispatches(page), 1)
  } finally { await browser.close() }
})

test("challenge after submit pauses bounded, resumes; onDispatch/onChallenge fire",
  async () => {
    const { browser, page } = await launch()
    try {
      await page.evaluate(() => {
        document.getElementById("sendBtn")
          .addEventListener("click", () => {
            const box = document.getElementById("challengeBox")
            box.hidden = false
            setTimeout(() => { box.hidden = true }, 900)
          })
      })
      const driver = createArenaCandidateDriver()
      await driver.selectExact(page, "claude-fixture-1", "text")
      const events = []
      const text = await driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000, captchaPause: true,
        captchaWaitMs: 5_000,
        onDispatch: () => events.push("dispatch"),
        onChallenge: (active) => events.push(`challenge:${active}`) })
      assert.equal(text, "OK")
      assert.deepEqual(events,
        ["dispatch", "challenge:true", "challenge:false"])
      assert.equal(await dispatches(page), 1)
    } finally { await browser.close() }
  })

test("challenge pause expiry is bounded and precise, never resent",
  async () => {
    const { browser, page } = await launch()
    try {
      await page.evaluate(() => {
        document.getElementById("sendBtn")
          .addEventListener("click", () => {
            document.getElementById("challengeBox").hidden = false
          })
      })
      const driver = createArenaCandidateDriver()
      await driver.selectExact(page, "claude-fixture-1", "text")
      const events = []
      const started = Date.now()
      const error = await driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000, captchaPause: true,
        captchaWaitMs: 600,
        onChallenge: (active) => events.push(active) })
        .then(() => null, (e) => e)
      assert.match(error?.message ?? "", /BROWSER_CAPTCHA_REQUIRED/)
      assert.equal(error?.notDispatched, false)
      assert.ok(Date.now() - started < 6_000, "pause must be bounded")
      assert.deepEqual(events, [true])
      assert.equal(await dispatches(page), 1)
    } finally { await browser.close() }
  })

test("host deadline honored pre-dispatch and during observation",
  async () => {
    const { browser, page } = await launch({ partial: true })
    try {
      const driver = createArenaCandidateDriver()
      await driver.selectExact(page, "claude-fixture-1", "text")
      const expired = createHostTurnDeadline(
        { timeoutMs: 1, captchaWaitMs: 0 })
      await new Promise((resolve) => setTimeout(resolve, 20))
      const preError = await driver.sendTurn(page, {
        prompt: "hi", expectedAnswers: 0, section: "text",
        timeoutMs: 60_000, deadline: expired })
        .then(() => null, (e) => e)
      assert.match(preError?.message ?? "", /BROWSER_HOST_TURN_TIMEOUT/)
      assert.equal(preError?.notDispatched, true)
      assert.equal(await dispatches(page), 0)
      const started = Date.now()
      const deadline = createHostTurnDeadline(
        { timeoutMs: 2_500, captchaWaitMs: 0 })
      await assert.rejects(driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 60_000, deadline }),
        /BROWSER_TURN_UNCERTAIN/)
      assert.ok(Date.now() - started < 6_000,
        "deadline, not timeoutMs, bounds observation")
      assert.equal(await dispatches(page), 1)
    } finally { await browser.close() }
  })

test("stuck evaluate is bounded by deadline and by abort", async () => {
  const stuckPage = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    evaluate: () => new Promise(() => {}),
    keyboard: { press: async () => {} }
  }
  const driver = createArenaCandidateDriver()
  const started = Date.now()
  const error = await driver.sendTurn(stuckPage, {
    prompt: "hi", expectedAnswers: 0, section: "text",
    deadline: createHostTurnDeadline(
      { timeoutMs: 600, captchaWaitMs: 0 }) })
    .then(() => null, (e) => e)
  assert.match(error?.message ?? "", /BROWSER_UI_TIMEOUT/)
  assert.equal(error?.notDispatched, true)
  assert.ok(Date.now() - started < 3_000)
  const controller = new AbortController()
  const abortStarted = Date.now()
  const pending = driver.sendTurn(stuckPage, {
    prompt: "hi", expectedAnswers: 0, section: "text",
    timeoutMs: 60_000, signal: controller.signal })
    .then(() => null, (e) => e)
  setTimeout(() => controller.abort(new Error("user-cancel")), 200)
  const abortError = await pending
  assert.match(abortError?.message ?? "", /user-cancel/)
  assert.ok(Date.now() - abortStarted < 3_000)
})

test("virtualized picker: unmounted proven row is scrolled back to and clicked",
  async () => {
    const { browser, page } = await launch({ manyModels: true })
    try {
      await page.evaluate(() => {
        const list = document.getElementById("pickerList")
        const names = ["Max Router", "Anthropic claude-fixture-1",
          "minimax-fixture-2", "Google gemini-fixture-3",
          ...Array.from({ length: 60 },
            (_, i) => `vendor model-fixture-${i}`)]
        let spacer = null
        const renderWindow = () => {
          const start = Math.max(0,
            Math.floor(list.scrollTop / 26) - 1)
          if (!spacer || spacer.parentElement !== list) {
            list.innerHTML = ""
            spacer = document.createElement("div")
            spacer.style.height = `${names.length * 26}px`
            spacer.style.position = "relative"
            list.appendChild(spacer)
          }
          for (const row of [...spacer.children]) row.remove()
          for (let i = start; i < Math.min(names.length, start + 7); i++) {
            const row = document.createElement("div")
            row.setAttribute("role", "option")
            row.setAttribute("aria-selected", String(
              window.__arena.selected.Text === names[i]))
            row.textContent = names[i]
            row.style.position = "absolute"
            row.style.top = `${i * 26}px`
            row.style.height = "26px"
            row.addEventListener("click", () => {
              window.__arena.selected.Text = names[i]
              document.getElementById("picker").hidden = true
            })
            spacer.appendChild(row)
          }
        }
        list.style.position = "relative"
        list.addEventListener("scroll", renderWindow)
        document.getElementById("modelBtn")
          .addEventListener("click", renderWindow)
      })
      const driver = createArenaCandidateDriver()
      const catalogue = await driver.discoverCatalogue(page,
        { mode: "Chat", modality: "Text" })
      assert.equal(catalogue.catalogue.complete, true)
      assert.ok(catalogue.size >= 60)
      // Collection ended at the bottom; this early row is unmounted.
      const picked = await driver.selectExact(
        page, "vendor model-fixture-2", "text")
      assert.equal(picked.selected, true)
      assert.equal(await page.evaluate(
        () => window.__arena.selected.Text), "vendor model-fixture-2")
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  })

test("catalogue honesty: dropped identity, no-proof picker, empty row",
  async () => {
    // Identity-dropped row marks the catalogue incomplete.
    {
      const { browser, page } = await launch()
      try {
        await page.evaluate(() => {
          document.getElementById("modelBtn")
            .addEventListener("click", () => {
              const row = document.createElement("div")
              row.setAttribute("role", "option")
              row.textContent = `a-1${"x".repeat(300)}`
              document.getElementById("pickerList").appendChild(row)
            })
        })
        const driver = createArenaCandidateDriver()
        const catalogue = await driver.discoverCatalogue(page,
          { mode: "Chat", modality: "Text" })
        assert.equal(catalogue.catalogue.complete, false)
        assert.equal(catalogue.catalogue.status, "incomplete")
        assert.equal(catalogue.catalogue.counts.dropped, 1)
        assert.ok(catalogue.size >= 3)
      } finally { await browser.close() }
    }
    // No aria-setsize and no detectable scroller: never complete.
    {
      const { browser, page } = await launch()
      try {
        await page.evaluate(() => {
          const list = document.getElementById("pickerList")
          list.style.overflow = "visible"
          list.style.maxHeight = "none"
        })
        const driver = createArenaCandidateDriver(
          { resolvePage: async () => page })
        await page.evaluate(() =>
          document.getElementById("modelBtn").click())
        const window_ = await driver.scrollPicker()
        assert.equal(window_.complete, false)
        await page.keyboard.press("Escape")
        await assert.rejects(driver.discoverCatalogue(page,
          { mode: "Chat", modality: "Text" }),
          /BROWSER_CATALOGUE_INCOMPLETE/)
      } finally { await browser.close() }
    }
    // A row with no canonical identity is dropped evidence.
    {
      const { browser, page } = await launch()
      try {
        await page.evaluate(() => {
          document.getElementById("modelBtn")
            .addEventListener("click", () => {
              const row = document.createElement("div")
              row.setAttribute("role", "option")
              document.getElementById("pickerList").appendChild(row)
            })
        })
        const driver = createArenaCandidateDriver()
        await assert.rejects(driver.discoverCatalogue(page,
          { mode: "Chat", modality: "Text" }),
          /BROWSER_CATALOGUE_INCOMPLETE/)
      } finally { await browser.close() }
    }
  })

test("clickUnique fails closed on overlay, aria-hidden, inert and clip",
  async () => {
    const mutations = [
      () => {
        const btn = document.getElementById("modelBtn")
        const rect = btn.getBoundingClientRect()
        const overlay = document.createElement("div")
        overlay.style.cssText = `position:fixed;left:${rect.left - 4}px;`
          + `top:${rect.top - 4}px;width:${rect.width + 8}px;`
          + `height:${rect.height + 8}px;background:#fff;z-index:99`
        document.body.appendChild(overlay)
      },
      () => document.getElementById("modelBtn")
        .setAttribute("aria-hidden", "true"),
      () => { document.getElementById("modelBtn").inert = true },
      () => {
        const bar = document.getElementById("composerBar")
        bar.style.overflow = "clip"
        bar.style.height = "40px"
        const btn = document.getElementById("modelBtn")
        btn.style.position = "relative"
        btn.style.top = "200px"
      }
    ]
    for (const mutate of mutations) {
      const { browser, page } = await launch()
      try {
        await page.evaluate(mutate)
        const driver = createArenaCandidateDriver()
        const error = await driver.selectExact(
          page, "claude-fixture-1", "text").then(() => null, (e) => e)
        assert.match(error?.message ?? "",
          /BROWSER_CONTROL_OBSTRUCTED|BROWSER_MAPPING_REQUIRED/,
          String(mutate))
        assert.equal(await dispatches(page), 0)
        assert.equal(await page.evaluate(
          () => window.__arena.selected.Text), "Max Router")
      } finally { await browser.close() }
    }
  })

test("composer fallback fails closed when no Ask pattern matches",
  async () => {
    const { browser, page } = await launch()
    try {
      await page.evaluate(() => {
        document.getElementById("composer").placeholder = "Search the site"
      })
      const driver = createArenaCandidateDriver()
      const snap = await driver.snapshot(page)
      assert.equal(snap.composer.count, 0)
      const verdict = await driver.validate(page, { section: "text" })
      assert.equal(verdict.enabled, false)
      assert.ok(verdict.failures.includes("composer"))
      await assert.rejects(driver.sendTurn(page, {
        prompt: "hi", expectedAnswers: 0, section: "text",
        timeoutMs: 5_000 }))
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  })

test("delay helper removes its abort listener on settle", async () => {
  const { browser, page } = await launch()
  try {
    const driver = createArenaCandidateDriver()
    await driver.selectExact(page, "claude-fixture-1", "text")
    const controller = new AbortController()
    const text = await driver.sendTurn(page, {
      prompt: "Reply with exactly: OK", expectedAnswers: 0,
      section: "text", timeoutMs: 15_000, signal: controller.signal })
    assert.equal(text, "OK")
    assert.equal(
      getEventListeners(controller.signal, "abort").length, 0)
  } finally { await browser.close() }
})

test("challenge after submit without pause still notifies onChallenge",
  async () => {
    const { browser, page } = await launch()
    try {
      await page.evaluate(() => {
        document.getElementById("sendBtn")
          .addEventListener("click", () => {
            document.getElementById("challengeBox").hidden = false
          })
      })
      const driver = createArenaCandidateDriver()
      await driver.selectExact(page, "claude-fixture-1", "text")
      const events = []
      await assert.rejects(driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000, captchaPause: false,
        onChallenge: (active) => events.push(active) }),
        /BROWSER_CAPTCHA_REQUIRED/)
      assert.deepEqual(events, [true])
      assert.equal(await dispatches(page), 1)
    } finally { await browser.close() }
  })

test("stuck evaluate bound settles in a bare child process (no loop drain)",
  async () => {
    // Regression for CI files-3/3: the evaluate-bound and deadline
    // timers were unref'd, so with no browser handle holding the
    // event loop the process drained with the turn still pending
    // and node:test cancelled this and every later test in the
    // file. A bare child process has no test-runner keepalive to
    // mask it: it must print the bound verdict and exit 0.
    const driverUrl = new URL(
      "../../src/browser/arena-driver.mjs", import.meta.url).href
    const deadlineUrl = new URL(
      "../../src/browser/turn-deadline.mjs", import.meta.url).href
    const script = `
      import { createArenaCandidateDriver } from ${JSON.stringify(driverUrl)}
      import { createHostTurnDeadline } from ${JSON.stringify(deadlineUrl)}
      const stuckPage = { isClosed: () => false,
        url: () => "https://arena.ai/text",
        evaluate: () => new Promise(() => {}),
        keyboard: { press: async () => {} } }
      const driver = createArenaCandidateDriver()
      const error = await driver.sendTurn(stuckPage, {
        prompt: "hi", expectedAnswers: 0, section: "text",
        deadline: createHostTurnDeadline(
          { timeoutMs: 600, captchaWaitMs: 0 }) })
        .then(() => null, (e) => e)
      console.log("settled:" + (error?.message ?? "none").split(":")[0])
    `
    const { stdout } = await promisify(execFile)(process.execPath,
      ["--input-type=module", "-e", script], { timeout: 20_000 })
    assert.match(stdout, /settled:BROWSER_UI_TIMEOUT/)
  })
