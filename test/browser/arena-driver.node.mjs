// Arena candidate structural driver against a real Chromium page
// mirroring the signed-in structure (2026-12-21 evidence). No real
// Arena traffic: arena.ai is route-intercepted with the fixture.
// Live plugin proof on the owner's signed-in account stays pending;
// this proves decision logic + plugin->site->reply->follow-up and
// the tool read/edit/final loop against the mirrored structure.
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { arenaFixtureHtml } from "../fixtures/arena-signed-in-fixture.mjs"
import { createArenaCandidateDriver, ARENA_CANDIDATE_MAP,
  ARENA_CANDIDATE_STATUS } from "../../src/browser/arena-driver.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { randomUUID } from "node:crypto"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"

async function launch(scenario = {}) {
  const browser = await chromium.launch()
  const context = await browser.newContext()
  await context.route("https://arena.ai/**", async (route) => {
    await route.fulfill({ contentType: "text/html",
      body: arenaFixtureHtml(scenario) })
  })
  const page = await context.newPage()
  await page.goto("https://arena.ai/text")
  return { browser, context, page }
}
const dispatches = (page) => page.evaluate(() => window.__arena.dispatches)

test("candidate map is structural only, status honest", () => {
  assert.equal(ARENA_CANDIDATE_STATUS.liveChatVerified, false)
  assert.equal(ARENA_CANDIDATE_STATUS.livePluginProof,
    "pending-owner-sign-in")
  const serialized = JSON.stringify(ARENA_CANDIDATE_MAP)
  assert.ok(!/querySelector|css|#[a-zA-Z]|\.[a-zA-Z][\w-]*\s*\{/.test(serialized),
    "no CSS selectors in candidate map")
})

test("discovery: text+code scopes, vendor prefixes, search bug avoided",
  async () => {
    const { browser, page } = await launch()
    try {
      const driver = createArenaCandidateDriver()
      driver.bindProfile("fixture-profile")
      const text = await driver.discoverCatalogue(page,
        { mode: "Chat", modality: "Text" })
      const names = [...text.values()].map((row) => row.name)
      assert.ok(names.includes("Max Router"))
      assert.ok(names.includes("claude-fixture-1"),
        "vendor prefix stripped to canonical id")
      assert.ok(names.includes("minimax-fixture-2"))
      assert.equal(text.catalogue.complete, true)
      assert.equal(text.catalogue.liveChatVerified, false)
      const code = await driver.discoverCatalogue(page,
        { mode: "Chat", modality: "Code" })
      assert.ok([...code.values()].some(
        (row) => row.name === "gpt-fixture-code-1"))
      // Modality restored to Text after code discovery by caller;
      // driver leaves page in discovered section.
      const snap = await driver.snapshot(page)
      assert.equal(snap.modality.current, "Code")
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  })

test("exact select incl. Max Router via unfiltered list; send + follow-up",
  async () => {
    const { browser, page } = await launch()
    try {
      const driver = createArenaCandidateDriver()
      driver.bindProfile("fixture-profile")
      driver.bindContext({ profile: "fixture-profile", section: "text",
        modelLabel: "claude-fixture-1", freshStart: true })
      await driver.selectExact(page, "claude-fixture-1", "text")
      const first = await driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000 })
      assert.equal(first, "OK")
      assert.equal(await dispatches(page), 1)
      const second = await driver.sendTurn(page, {
        prompt: "second question", expectedAnswers: 1,
        section: "text", timeoutMs: 15_000 })
      assert.equal(second, "Second answer.")
      // Max Router exact select must not search the exact phrase.
      await driver.freshChat(page, "text")
      await driver.selectExact(page, "Max Router", "text")
      const snap = await driver.snapshot(page)
      assert.equal(snap.answers.length, 0)
    } finally { await browser.close() }
  })

test("hydration naming + narrow New chat link still validate", async () => {
  const { browser, page } = await launch({ hydration: true, narrow: true })
  try {
    const driver = createArenaCandidateDriver()
    const verdict = await driver.validate(page, { section: "text" })
    assert.equal(verdict.enabled, true, verdict.failures.join(","))
    assert.equal(verdict.liveChatVerified, false)
  } finally { await browser.close() }
})

test("duplicates, challenge, quota, login, mention fail closed, zero dispatch",
  async () => {
    for (const scenario of [{ duplicateModelTrigger: true },
      { duplicateComposer: true }, { bothNewChat: true },
      { challenge: true }, { quota: true }, { login: true },
      { mentionActive: true }]) {
      const { browser, page } = await launch(scenario)
      try {
        const driver = createArenaCandidateDriver()
        driver.bindContext({ section: "text",
          modelLabel: "claude-fixture-1", freshStart: true })
        await assert.rejects(driver.sendTurn(page, {
          prompt: "Reply with exactly: OK", expectedAnswers: 0,
          section: "text", timeoutMs: 5000 }))
        assert.equal(await dispatches(page), 0, JSON.stringify(scenario))
      } finally { await browser.close() }
    }
  })

test("Terms on first send: human choice, draft retained, no auto-accept",
  async () => {
    const { browser, page } = await launch({ termsFirst: true })
    try {
      const driver = createArenaCandidateDriver()
      driver.bindContext({ section: "text",
        modelLabel: "claude-fixture-1", freshStart: true })
      await driver.selectExact(page, "claude-fixture-1", "text")
      await assert.rejects(driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 5000 }),
        /ARENA_TERMS_HUMAN_CHOICE_REQUIRED/)
      assert.equal(await dispatches(page), 0)
      // Human accepts in the visible UI; deliberate resend works.
      await page.evaluate(() =>
        document.getElementById("termsAccept").click())
      const snap = await driver.snapshot(page)
      assert.equal(snap.composer.value, "Reply with exactly: OK")
      const result = await driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000,
        expectedDrafts: ["Reply with exactly: OK"] })
      assert.equal(result, "OK")
      assert.equal(await dispatches(page), 1)
    } finally { await browser.close() }
  })

test("partial generation times out uncertain, never resent", async () => {
  const { browser, page } = await launch({ partial: true })
  try {
    const driver = createArenaCandidateDriver()
    driver.bindContext({ section: "text",
      modelLabel: "claude-fixture-1", freshStart: true })
    await driver.selectExact(page, "claude-fixture-1", "text")
    await assert.rejects(driver.sendTurn(page, {
      prompt: "Reply with exactly: OK", expectedAnswers: 0,
      section: "text", timeoutMs: 3000 }), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(await dispatches(page), 1)
  } finally { await browser.close() }
})

test("wrong model / wrong section / locked filter / prefilled search fail",
  async () => {
    const { browser, page } = await launch()
    try {
      const driver = createArenaCandidateDriver()
      await assert.rejects(
        driver.selectExact(page, "no-such-model-9", "text"),
        /BROWSER_MODEL_UNAVAILABLE/)
      await assert.rejects(driver.sendTurn(page, {
        prompt: "hi", expectedAnswers: 0, section: "search",
        timeoutMs: 5000 }))
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
    const locked = await launch({ conversationLocked: true })
    try {
      const driver = createArenaCandidateDriver()
      await assert.rejects(driver.discoverCatalogue(locked.page,
        { mode: "Chat", modality: "Code" }),
        /BROWSER_CATALOGUE_INCOMPLETE/)
    } finally { await locked.browser.close() }
    const prefilled = await launch({ prefilledSearch: true })
    try {
      const driver = createArenaCandidateDriver()
      await assert.rejects(driver.discoverCatalogue(prefilled.page,
        { mode: "Chat", modality: "Text" }),
        /BROWSER_CATALOGUE_INCOMPLETE/)
    } finally { await prefilled.browser.close() }
  })

test("virtualized picker scrolls to completeness", async () => {
  const { browser, page } = await launch({ manyModels: true })
  try {
    const driver = createArenaCandidateDriver()
    const text = await driver.discoverCatalogue(page,
      { mode: "Chat", modality: "Text" })
    assert.ok(text.size >= 60)
    assert.equal(text.catalogue.complete, true)
  } finally { await browser.close() }
})

test("runtime: models, chat, follow-up, tool read/edit/final", async () => {
  const { browser, context, page } = await launch()
  try {
    const root = await mkdtemp(join(tmpdir(), "arena-candidate-"))
    const bugs = []
    const runtime = new BrowserRuntime("arena",
      { timeoutMs: 20_000, captchaWaitMs: 5_000 })
    assert.equal(runtime.arenaCandidate, true)
    assert.equal(runtime.mappingRequired(), false)
    runtime.checkpointStore = new CheckpointStore({ root })
    runtime.bugRecord = async (entry) => bugs.push(entry)
    runtime.context = async () => context
    const profile = randomUUID()
    runtime.connectedPages.set(profile, page)
    runtime.cataloguePages.set(profile, page)
    const models = await runtime.models(profile)
    const row = [...models.values()].find(
      (m) => m.name === "claude-fixture-1"
        && m.scope?.modality === "Text")
    assert.ok(row, "text claude row discovered")
    const first = await runtime.chatTurn(profile, {
      model: row.id,
      messages: [{ role: "user", content: "Reply with exactly: OK" }]
    })
    assert.equal(first.text ?? first.content, "OK")
    const tools = [
      { type: "function", function: { name: "read_file", parameters: {
        type: "object", properties: { path: { type: "string" } },
        required: ["path"] } } },
      { type: "function", function: { name: "edit_file", parameters: {
        type: "object",
        properties: { path: { type: "string" },
          text: { type: "string" } },
        required: ["path", "text"] } } }
    ]
    const ask = [{ role: "user",
      content: "read note.txt then edit it" }]
    const call1 = await runtime.chatTurn(profile,
      { model: row.id, messages: ask, tools })
    const toolCall1 = call1.toolCall ?? call1.tool_calls?.[0]
    assert.ok(toolCall1, JSON.stringify(call1).slice(0, 400))
    assert.equal(toolCall1.function.name, "read_file")
    const afterRead = [...ask,
      { role: "assistant", content: null, tool_calls: [toolCall1] },
      { role: "tool", tool_call_id: toolCall1.id,
        content: "hello fixture" }]
    const call2 = await runtime.chatTurn(profile,
      { model: row.id, messages: afterRead, tools })
    const toolCall2 = call2.toolCall ?? call2.tool_calls?.[0]
    assert.ok(toolCall2, JSON.stringify(call2).slice(0, 400))
    assert.equal(toolCall2.function.name, "edit_file")
    const afterEdit = [...afterRead,
      { role: "assistant", content: null, tool_calls: [toolCall2] },
      { role: "tool", tool_call_id: toolCall2.id, content: "edited ok" }]
    const final = await runtime.chatTurn(profile,
      { model: row.id, messages: afterEdit, tools })
    assert.match(final.text ?? final.content ?? "",
      /note\.txt updated/)
    const bugText = JSON.stringify(bugs)
    assert.ok(bugText.includes("arena-validate"), bugText.slice(0, 500))
    assert.ok(bugText.includes("\"stage\":\"dispatch\""), bugText.slice(0, 500))
  } finally { await browser.close() }
})

test("quota after dispatch beside parked Stop fails precise, never resent", async () => {
  const { browser, page } = await launch({ quotaAfterDispatch: true })
  try {
    const driver = createArenaCandidateDriver()
    driver.bindContext({ section: "text",
      modelLabel: "claude-fixture-1", freshStart: true })
    await driver.selectExact(page, "claude-fixture-1", "text")
    const started = Date.now()
    const error = await driver.sendTurn(page, {
      prompt: "Reply with exactly: OK", expectedAnswers: 0,
      section: "text", timeoutMs: 8000 }).then(() => null, (e) => e)
    assert.match(error?.message ?? "", /BROWSER_SITE_ERROR/)
    assert.equal(error?.quotaGate, "limit")
    assert.equal(error?.notDispatched, false)
    assert.ok(Date.now() - started < 6000, "quota must not burn the bound")
    assert.equal(await dispatches(page), 1)
  } finally { await browser.close() }
})

test("adversarial: prefix labels, duplicate rows, quota observe/stop codes", async () => {
  // Single-word prefix/vendor labels must never select a different model.
  for (const label of ["Max", "Anthropic", "Router"]) {
    const { browser, page } = await launch()
    try {
      const driver = createArenaCandidateDriver()
      await assert.rejects(driver.selectExact(page, label, "text"),
        /BROWSER_MODEL_UNAVAILABLE/)
      assert.equal(await page.evaluate(
        () => window.__arena.selected.Text), "Max Router")
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  }
  // Duplicate exact rows in one picker window: catalogue ambiguous,
  // never advertised as selectable.
  {
    const { browser, page } = await launch()
    try {
      await page.evaluate(() => {
        const list = document.getElementById("pickerList")
        new MutationObserver(() => {
          const rows = [...list.querySelectorAll("[role=option]")]
          if (rows.length && !list.dataset.dup) {
            list.dataset.dup = "1"
            list.appendChild(rows[1].cloneNode(true))
          }
        }).observe(list, { childList: true })
      })
      const driver = createArenaCandidateDriver()
      await assert.rejects(driver.discoverCatalogue(page,
        { mode: "Chat", modality: "Text" }),
        /BROWSER_CATALOGUE_AMBIGUOUS/)
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  }
  // Quota surface: observe reports the rate-limit stop and select
  // fails with the exact quota code, not a mapping failure.
  {
    const { browser, page } = await launch({ quota: true })
    try {
      const driver = createArenaCandidateDriver(
        { resolvePage: async () => page })
      driver.bindProfile("fixture-profile")
      const obs = await driver.observe()
      assert.equal(obs.rateLimited, true)
      assert.equal(obs.picker, null)
      const error = await driver.selectExact(page, "claude-fixture-1", "text")
        .then(() => null, (e) => e)
      assert.match(error?.message ?? "", /BROWSER_SITE_ERROR/)
      assert.equal(error?.quotaGate, "limit")
      assert.equal(error?.notDispatched, true)
      assert.equal(await dispatches(page), 0)
    } finally { await browser.close() }
  }
})

test("challenge probe failure is unknown and stops, never no-challenge (hunter High 9)",
  async () => {
    // The structural snapshot read succeeds; the challenge probe then
    // throws outside its bounded read. Unknown must read as challenge
    // present so every dispatch gate stops, not as proven absent.
    let accesses = 0
    const page = {
      isClosed: () => false,
      url: () => "https://arena.ai/text",
      get evaluate() {
        accesses++
        if (accesses > 1) throw new Error("probe wedged")
        return async () => ({})
      }
    }
    const driver = createArenaCandidateDriver()
    const snap = await driver.snapshot(page)
    assert.equal(snap.challenge, true)
  })

test("continuation requires a present matching routed label (hunter High 12)",
  async () => {
    const { browser, page } = await launch()
    try {
      const driver = createArenaCandidateDriver()
      driver.bindContext({ section: "text",
        modelLabel: "claude-fixture-1", freshStart: true })
      await driver.selectExact(page, "claude-fixture-1", "text")
      assert.equal(await driver.sendTurn(page, {
        prompt: "Reply with exactly: OK", expectedAnswers: 0,
        section: "text", timeoutMs: 15_000,
        expectedModel: { name: "claude-fixture-1" } }), "OK")
      // Present matching routed attribution: continuation proceeds.
      assert.equal(await driver.sendTurn(page, {
        prompt: "second question", expectedAnswers: 1,
        section: "text", timeoutMs: 15_000,
        expectedModel: { name: "claude-fixture-1" } }), "Second answer.")
      assert.equal(await dispatches(page), 2)
      // Strip the routed attribution labels: model identity is now
      // unproven, so the continuation must fail closed, zero dispatch.
      await page.evaluate(() => {
        for (const msg of document.querySelectorAll(".msg.assistant"))
          msg.firstElementChild?.remove()
      })
      await assert.rejects(driver.sendTurn(page, {
        prompt: "third question", expectedAnswers: 2,
        section: "text", timeoutMs: 5000,
        expectedModel: { name: "claude-fixture-1" } }),
        /BROWSER_ARENA_IDENTITY_DRIFT/)
      assert.equal(await dispatches(page), 2)
    } finally { await browser.close() }
  })
