// Arena + DeepSeek agent-capability proof against real Chromium
// fixture pages mirroring the signed-in structure (2026-12-21
// evidence), driven through BrowserRuntime.chatTurn with a host
// double that really executes the tools in a temp workspace:
// discovery, exact model/mode select, chat + follow-up, the
// sequential read -> search -> edit -> run_tests -> final loop,
// tool schema/call/result delivery, one schema-invalid repair
// round (never executed), monitor particles, and fail-closed zero
// dispatch on quota/login gates.
//
// Honesty gate: this is fixture/host-double evidence only. Signed-in
// live proof on the owner's account stays pending for both sites;
// nothing here promotes a model, mode or L-tier, and no real
// arena.ai / chat.deepseek.com traffic leaves the route intercept.
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { chromium } from "playwright-core"
import { arenaFixtureHtml } from "../fixtures/arena-signed-in-fixture.mjs"
import { DEEPSEEK_SIGNED_IN_HTML, DEEPSEEK_SIGN_IN_HTML }
  from "../fixtures/deepseek-signed-in-fixture.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { readBugEvents } from "../../src/browser/bug-monitor.mjs"
import { observeDeepSeekSurface }
  from "../../src/browser/deepseek-driver.mjs"
import { ARENA_CANDIDATE_STATUS } from "../../src/browser/arena-driver.mjs"

const execFileAsync = promisify(execFile)

const TOOLS = [
  { type: "function", function: { name: "read_file", parameters: {
    type: "object", additionalProperties: false, required: ["path"],
    properties: { path: { type: "string" } } } } },
  { type: "function", function: { name: "search_text", parameters: {
    type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string" } } } } },
  { type: "function", function: { name: "edit_file", parameters: {
    type: "object", additionalProperties: false,
    required: ["path", "content"],
    properties: { path: { type: "string" },
      content: { type: "string" } } } } },
  { type: "function", function: { name: "run_tests", parameters: {
    type: "object", additionalProperties: false, required: ["command"],
    properties: { command: { type: "string" } } } } }
]

// Host double: executes the model's tool call for real in the temp
// workspace and returns the tool result the host would send back.
// AP1..AP4 / REPAIR-RESULT markers let the fixture model script
// its next step from the result it actually received.
async function executeTool(name, args, dir, tokens) {
  let output
  if (name === "read_file")
    output = await readFile(join(dir, args.path), "utf8")
  else if (name === "search_text")
    output = (await execFileAsync("grep", ["-rn", args.query, dir])).stdout
  else if (name === "edit_file") {
    await writeFile(join(dir, args.path), args.content)
    output = "edited"
  } else if (name === "run_tests") {
    assert.equal(args.command, "grep -q DONE note.txt",
      "host double only runs the allowlisted test command")
    output = (await execFileAsync("sh", ["-c", args.command],
      { cwd: dir })).stdout + "tests passed"
  } else assert.fail(`unexpected tool ${name}`)
  return `${tokens[name]} ${output}`
}

async function runAgentLoop(runtime, profile, modelId, dir, ask, tokens) {
  let messages = [{ role: "user", content: ask }]
  const executed = []
  const callIds = new Set()
  for (let turn = 0; turn < 8; turn++) {
    const result = await runtime.chatTurn(profile,
      { model: modelId, messages, tools: TOOLS })
    const call = result.toolCall ?? result.tool_calls?.[0] ?? null
    if (!call) return { final: result.text ?? result.content, executed }
    assert.ok(call.id, "tool call carries an id")
    assert.ok(!callIds.has(call.id), "tool call ids are distinct")
    callIds.add(call.id)
    const args = JSON.parse(call.function.arguments)
    const output = await executeTool(call.function.name, args, dir, tokens)
    executed.push({ name: call.function.name, args })
    messages = [...messages,
      { role: "assistant", content: null, tool_calls: [call] },
      { role: "tool", tool_call_id: call.id, content: output }]
  }
  assert.fail("agent loop did not reach a final answer in 8 turns")
}

async function launchFixture(url, html) {
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.MULTIVERSE_TEST_CHROMIUM
      || chromium.executablePath(),
    args: ["--disable-dev-shm-usage"] })
  const context = await browser.newContext(
    { viewport: { width: 1280, height: 800 } })
  // Dispatch evidence that survives tab close/replace: the fixture
  // send handlers call this hook with the exact dispatched prompt.
  const dispatchedPrompts = []
  await context.exposeFunction("__proofDispatch",
    (prompt) => dispatchedPrompts.push(String(prompt)))
  await context.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: html }))
  const page = await context.newPage()
  await page.goto(url.replace("/**", "/"))
  return { browser, context, page, dispatchedPrompts }
}

async function makeRuntime(site, context, page, root) {
  const runtime = new BrowserRuntime(site,
    { timeoutMs: 60_000, captchaWaitMs: 5_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.context = async () => context
  const profile = randomUUID()
  runtime.connectedPages.set(profile, page)
  runtime.cataloguePages.set(profile, page)
  return { runtime, profile }
}

// Monitor particles as actually stored: one canonical timeline,
// this site only, hash-only flow keys, no prompt/result text.
async function assertMonitorParticles(root, site) {
  const { events } = await readBugEvents({ root, site, limit: 300 })
  assert.ok(events.length >= 4,
    `${site}: expected discovery+chat particles, got ${events.length}`)
  assert.ok(events.every((event) => event.site === site))
  const seqs = events.map((event) => event.detail?.globalSeq)
    .filter((seq) => Number.isInteger(seq))
  assert.ok(seqs.length >= 4, `${site}: particles carry globalSeq`)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b),
    `${site}: particles are in timeline order`)
  assert.ok(events.some((event) => event.operation === "discovery"
    && event.outcome === "succeeded"),
    `${site}: discovery succeeded particle`)
  assert.ok(events.some((event) => event.operation === "chat"
    && event.outcome === "succeeded"),
    `${site}: chat succeeded particle`)
  assert.ok(events.some((event) =>
    /^[0-9a-f]{16}$/.test(event.detail?.flowKey ?? "")),
    `${site}: particles carry a hash-only flowKey`)
  assert.ok(events.some((event) => event.stage === "dispatch"),
    `${site}: dispatch particle recorded`)
  assert.ok(events.some((event) => event.stage === "completion"
    && event.outcome === "succeeded"
    && event.counts?.dispatchCount >= 1),
    `${site}: completion particle carries the dispatch count`)
  const serialized = JSON.stringify(events)
  for (const leaked of ["AGENT-PROOF", "AGENT-REPAIR", "AP1", "AP4",
    "hello TODO", "hello DONE", "note.txt"])
    assert.ok(!serialized.includes(leaked),
      `${site}: monitor must not store prompt/result text (${leaked})`)
  return events
}

async function withMonitorRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-agent-proof-"))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  try { return await fn(root) } finally {
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
}

const LOOP_TOKENS = { read_file: "AP1", search_text: "AP2",
  edit_file: "AP3", run_tests: "AP4" }
const REPAIR_TOKENS = { edit_file: "REPAIR-RESULT" }

async function proveAgentLoop({ runtime, profile, modelId,
  dispatchedPrompts, expectedDispatches }) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-agent-ws-"))
  try {
    await writeFile(join(dir, "note.txt"), "hello TODO world\n")
    const loop = await runAgentLoop(runtime, profile, modelId, dir,
      "AGENT-PROOF: read note.txt, search for TODO, edit it to DONE, "
      + "then run the tests", LOOP_TOKENS)
    assert.deepEqual(loop.executed.map((step) => step.name),
      ["read_file", "search_text", "edit_file", "run_tests"])
    assert.deepEqual(loop.executed[0].args, { path: "note.txt" })
    assert.deepEqual(loop.executed[1].args, { query: "TODO" })
    assert.deepEqual(loop.executed[2].args,
      { path: "note.txt", content: "hello DONE world\n" })
    assert.match(loop.final, /note\.txt updated; tests passed/)
    assert.equal(await readFile(join(dir, "note.txt"), "utf8"),
      "hello DONE world\n")

    // Tool schema reached the site verbatim on the first tool turn,
    // and each tool result was delivered on its own later turn.
    const prompts = [...dispatchedPrompts]
    const schemaPrompt = prompts.find((prompt) =>
      prompt.includes("AGENT-PROOF"))
    assert.ok(schemaPrompt, "agent ask was dispatched")
    for (const tool of TOOLS) {
      assert.ok(schemaPrompt.includes(tool.function.name),
        `schema prompt names ${tool.function.name}`)
      for (const field of tool.function.parameters.required)
        assert.ok(schemaPrompt.includes(field),
          `schema prompt names required field ${field}`)
    }
    assert.ok(schemaPrompt.includes("MAXROUTER_TOOL_CALL"),
      "schema prompt carries the tool-call envelope instructions")
    for (const token of ["AP1", "AP2", "AP3", "AP4"])
      assert.ok(prompts.some((prompt) => prompt.includes(token)),
        `tool result ${token} was delivered to the site`)

    // Failure/repair: the first edit call is schema-invalid
    // (missing content). It must never execute; the runtime sends
    // one repair turn naming the problem, the corrected call runs
    // exactly once, and the loop still reaches a final answer.
    await writeFile(join(dir, "note.txt"), "hello TODO world\n")
    const repair = await runAgentLoop(runtime, profile, modelId, dir,
      "AGENT-REPAIR: edit note.txt to DONE", REPAIR_TOKENS)
    assert.deepEqual(repair.executed.map((step) => step.name),
      ["edit_file"], "invalid call never executed; corrected call once")
    assert.match(repair.final, /repair loop complete/)
    assert.equal(await readFile(join(dir, "note.txt"), "utf8"),
      "hello DONE world\n")
    assert.ok(dispatchedPrompts.some((prompt) =>
      prompt.includes("No tool was executed")
      && prompt.includes("content")),
      "repair turn states nothing executed and names the missing field")
    assert.equal(dispatchedPrompts.length, expectedDispatches,
      "exactly one dispatch per turn; nothing resent")
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

test("arena: discovery, exact select, chat, agent loop, repair, monitor",
  async () => {
    assert.equal(ARENA_CANDIDATE_STATUS.liveChatVerified, false,
      "fixture proof must not claim live verification")
    const { browser, context, page, dispatchedPrompts } =
      await launchFixture("https://arena.ai/**", arenaFixtureHtml())
    try {
      await withMonitorRoot(async (root) => {
        const { runtime, profile } =
          await makeRuntime("arena", context, page, root)
        try {
          const models = await runtime.models(profile)
          const row = [...models.values()].find(
            (model) => model.name === "claude-fixture-1"
              && model.scope?.modality === "Text")
          assert.ok(row, "text claude-fixture-1 discovered")
          assert.equal(await page.evaluate(
            () => window.__arena.dispatches), 0,
            "discovery dispatched nothing")
          const chat = await runtime.chatTurn(profile, {
            model: row.id,
            messages: [{ role: "user", content: "Reply with exactly: OK" }]
          })
          assert.equal(chat.text ?? chat.content, "OK")
          assert.equal(await page.evaluate(
            () => window.__arena.selected.Text),
            "Anthropic claude-fixture-1",
            "exact picker row selected on the page (vendor label)")
          await proveAgentLoop({ runtime, profile, modelId: row.id,
            dispatchedPrompts,
            // 1 chat + 5 loop turns + 3 repair turns.
            expectedDispatches: 9 })
          await runtime.flushBugRecords()
          await assertMonitorParticles(root, "arena")
        } finally { await runtime.dispose().catch(() => {}) }
      })
    } finally { await browser.close() }
  })

test("deepseek: discovery, exact mode, chat, agent loop, repair, monitor",
  async () => {
    const { browser, context, page, dispatchedPrompts } =
      await launchFixture(
        "https://chat.deepseek.com/**", DEEPSEEK_SIGNED_IN_HTML)
    try {
      await withMonitorRoot(async (root) => {
        const { runtime, profile } =
          await makeRuntime("deepseek", context, page, root)
        try {
          const models = await runtime.models(profile)
          assert.equal(models.size, 4, "four toggle modes discovered")
          const rows = [...models.values()]
          assert.ok(rows.every((row) => row.backendModelKnown === false),
            "toggle modes never claim a backend model")
          const searchOn = rows.find((row) =>
            row.value === "deepseek-chat:search-on+deepthink-off")
          const deepThink = rows.find((row) =>
            row.value === "deepseek-chat:search-off+deepthink-on")
          assert.ok(searchOn && deepThink)
          assert.equal(await page.evaluate(() => window.__dispatches), 0,
            "discovery dispatched nothing")
          const ask = [{ role: "user",
            content: "Reply with exactly MAXROUTER-DEEPSEEK-OK" }]
          const chat = await runtime.chatTurn(profile,
            { model: searchOn.id, messages: ask })
          assert.equal(chat.text ?? chat.content, "MAXROUTER-DEEPSEEK-OK")
          const followUp = await runtime.chatTurn(profile, {
            model: searchOn.id,
            messages: [...ask,
              { role: "assistant", content: "MAXROUTER-DEEPSEEK-OK" },
              { role: "user",
                content: "Reply with exactly MAXROUTER-DEEPSEEK-FOLLOWUP" }]
          })
          assert.equal(followUp.text ?? followUp.content,
            "MAXROUTER-DEEPSEEK-FOLLOWUP")
          let scan = await observeDeepSeekSurface(page)
          assert.equal(scan.searchState, "on")
          assert.equal(scan.deepThinkState, "off")
          await proveAgentLoop({ runtime, profile, modelId: searchOn.id,
            dispatchedPrompts,
            // 2 chat + 5 loop turns + 3 repair turns.
            expectedDispatches: 10 })
          // Exact mode switch through the runtime: the DeepThink
          // mode flips both toggles and only those.
          const switched = await runtime.chatTurn(profile, {
            model: deepThink.id,
            messages: [{ role: "user",
              content: "Reply with exactly MAXROUTER-DEEPSEEK-OK" }]
          })
          assert.equal(switched.text ?? switched.content,
            "MAXROUTER-DEEPSEEK-OK")
          // The switched conversation may live on its own tab;
          // exactly that tab must show DeepThink on / Search off.
          const scans = []
          for (const candidate of context.pages()) {
            if (candidate.isClosed()) continue
            scans.push(await observeDeepSeekSurface(candidate)
              .catch(() => null))
          }
          assert.ok(scans.some((entry) => entry
            && entry.deepThinkState === "on"
            && entry.searchState === "off"),
            "a tab shows the exact DeepThink mode after the switch")
          assert.equal(dispatchedPrompts.length, 11,
            "mode switch dispatched exactly once")
          await runtime.flushBugRecords()
          await assertMonitorParticles(root, "deepseek")
        } finally { await runtime.dispose().catch(() => {}) }
      })
    } finally { await browser.close() }
  })

test("arena quota/login gates: runtime fails closed, zero dispatch",
  async () => {
    for (const scenario of [{ quota: true }, { login: true },
      { challenge: true }]) {
      const { browser, context, page } = await launchFixture(
        "https://arena.ai/**", arenaFixtureHtml(scenario))
      try {
        await withMonitorRoot(async (root) => {
          const { runtime, profile } =
            await makeRuntime("arena", context, page, root)
          try {
            await assert.rejects(runtime.models(profile),
              undefined, JSON.stringify(scenario))
            assert.equal(await page.evaluate(
              () => window.__arena.dispatches), 0,
              `zero dispatch on ${JSON.stringify(scenario)}`)
          } finally { await runtime.dispose().catch(() => {}) }
        })
      } finally { await browser.close() }
    }
  })

test("deepseek login wall: runtime fails closed, zero dispatch, gate particle",
  async () => {
    const { browser, context, page } = await launchFixture(
      "https://chat.deepseek.com/**", DEEPSEEK_SIGN_IN_HTML)
    try {
      // The sign-in fixture is the /sign_in surface.
      await page.goto("https://chat.deepseek.com/sign_in")
      await withMonitorRoot(async (root) => {
        const { runtime, profile } =
          await makeRuntime("deepseek", context, page, root)
        try {
          const error = await runtime.models(profile)
            .then(() => null, (caught) => caught)
          assert.match(error?.message ?? "", /BROWSER_LOGIN_REQUIRED/)
          await runtime.flushBugRecords()
          const { events } = await readBugEvents(
            { root, site: "deepseek", limit: 300 })
          assert.ok(events.length >= 1, "login stop is recorded")
          assert.ok(events.every((event) =>
            event.counts?.dispatchCount === undefined
            || event.counts.dispatchCount === 0),
            "no particle claims a dispatch on the login wall")
        } finally { await runtime.dispose().catch(() => {}) }
      })
    } finally { await browser.close() }
  })
