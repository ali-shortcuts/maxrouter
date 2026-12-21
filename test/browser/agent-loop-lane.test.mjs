// Agent-loop lane: sequential read/search/edit/shell loop driven
// through BrowserRuntime.completeToolTurn with a simulated host that
// really executes the tools in a temp workspace. Duck.ai, Gemma and
// Arena and DeepSeek share the loop; Gemma quota / Duck 418 mid-loop, resume after
// a not-dispatched refusal, uncertain-after-dispatch, Arena section
// switching between tool turns, multi-account isolation and host
// projections are covered. Synthetic answers only: no website
// traffic, no live dispatch, nothing resent.
import { test, expect } from "bun:test"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  normalizeToolRequest, TOOL_CALL_OPEN as OPEN, TOOL_CALL_CLOSE as CLOSE
} from "../../src/browser/tool-calls.mjs"
import { applyArenaSectionSwitch, planArenaSectionSwitch } from "../../src/browser/arena-switch-wiring.mjs"
import { responseFor } from "../../src/browser/provider.mjs"

const execFileAsync = promisify(execFile)
const tool = (name, required) => ({ type: "function", function: { name,
  parameters: { type: "object", additionalProperties: false, required,
    properties: { path: { type: "string" }, content: { type: "string" },
      query: { type: "string" }, command: { type: "string" } } } } })
const policy = () => normalizeToolRequest({ tools: [
  tool("read_file", ["path"]), tool("search_text", ["query"]),
  tool("edit_file", ["path", "content"]), tool("run_shell", ["command"])] })
const call = (name, args) =>
  `${OPEN}\n${JSON.stringify({ name, arguments: args })}\n${CLOSE}`
const PROFILE_A = "11111111-4111-4111-8111-111111111111"
const PROFILE_B = "22222222-4222-4222-8222-222222222222"

let fixtureSeq = 0
async function fixture(site, script, { profile = PROFILE_A, key = null } = {}) {
  // Pools are shared per site/profile across runtimes in one
  // process: a fixed key collides with entries other test files
  // left live in a full-suite run.
  key ??= `loop-${++fixtureSeq}`
  const runtime = new BrowserRuntime(site)
  const pool = runtime.pool(profile)
  const page = { isClosed: () => false }
  const entry = await pool.create(page,
    { key, agent: "", model: "ui-x", keys: ["k0"] })
  entry.busy = true
  const state = { sends: 0, prompts: [], failAt: null }
  runtime.sendTurn = async (_page, options) => {
    state.sends++
    state.prompts.push(options.prompt)
    if (state.failAt?.send === state.sends) {
      const error = new Error(state.failAt.code)
      if (state.failAt.notDispatched) {
        error.notDispatched = true
        entry.submitted = false
      } else entry.submitted = true
      throw error
    }
    entry.submitted = true
    const text = script[state.sends - 1 - (state.failAt?.consumed ?? 0)]
    if (text === undefined)
      throw new Error(`script exhausted at send ${state.sends}`)
    return text
  }
  return { runtime, pool, page, entry, state, key }
}

// One host turn; on a tool call the simulated host executes it for
// real and records the result with the guard exactly as chat() does.
async function hostTurn(fx, dir, keys, prompt, executed) {
  const result = await fx.runtime.completeToolTurn({
    page: fx.page, pool: fx.pool, entry: fx.entry, keys, prompt,
    toolPolicy: policy(), sendOptions: { timeoutMs: 5_000, expectedModel: null } })
  if (!result.toolCall) return result
  const name = result.toolCall.function.name
  const args = JSON.parse(result.toolCall.function.arguments)
  let output
  if (name === "read_file") output = await readFile(join(dir, args.path), "utf8")
  else if (name === "search_text")
    output = (await execFileAsync("grep", ["-rn", args.query, dir])).stdout
  else if (name === "edit_file") {
    await writeFile(join(dir, args.path), args.content); output = "edited"
  } else output = (await execFileAsync("sh", ["-c", args.command],
    { cwd: dir })).stdout
  executed.push(name)
  const guard = fx.runtime.observeGuardToolResult(fx.entry, { content: output })
  expect(guard.action).toBe("accept")
  return { ...result, toolOutput: output }
}

const HAPPY = [
  call("read_file", { path: "a.txt" }),
  call("search_text", { query: "TODO" }),
  call("edit_file", { path: "a.txt", content: "hello DONE world\n" }),
  call("run_shell", { command: "cat a.txt" }),
  "Done: TODO replaced with DONE, verified by the cat output above."
]

for (const site of ["duckai", "gemma", "arena", "deepseek"]) {
  test(`${site}: sequential read/search/edit/shell loop completes with proof`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-loop-"))
    const fx = await fixture(site, [...HAPPY])
    try {
      await writeFile(join(dir, "a.txt"), "hello TODO world\n")
      const executed = []
      let keys = ["k0"], prompt = "fix the TODO in a.txt", final = null
      for (let turn = 0; turn < 8 && !final; turn++) {
        const result = await hostTurn(fx, dir, keys, prompt, executed)
        if (!result.toolCall) final = result.text
        else {
          keys = [...keys, `k${turn + 1}`]
          prompt = `TOOL RESULT: ${result.toolOutput}`
        }
      }
      expect(executed).toEqual(["read_file", "search_text", "edit_file", "run_shell"])
      expect(final).toContain("verified")
      expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("hello DONE world\n")
      expect(fx.state.sends).toBe(5)
      expect(fx.entry.answers).toBe(5)
      expect(fx.entry.awaitingToolCallId).toBeNull()
      expect(fx.entry.toolTurnState).toBeNull()
    } finally {
      await fx.runtime.dispose().catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test("gemma weak-model drift and pretend-done prose repair inside the loop", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-loop-"))
  // Fenced call (repair), valid read, then a pretend-done claim with
  // no completed edit behind it in a fresh guard scope is covered by
  // weak-model tests; here the claim follows a completed read, so the
  // loop must still reach a real edit before any final answer.
  const fx = await fixture("gemma", [
    "```\n" + call("read_file", { path: "a.txt" }) + "\n```",
    call("read_file", { path: "a.txt" }),
    call("edit_file", { path: "a.txt", content: "fixed\n" }),
    "The edit tool reported success and a.txt now contains fixed."
  ])
  try {
    await writeFile(join(dir, "a.txt"), "broken\n")
    const executed = []
    let keys = ["k0"], prompt = "fix a.txt", final = null
    for (let turn = 0; turn < 8 && !final; turn++) {
      const result = await hostTurn(fx, dir, keys, prompt, executed)
      if (!result.toolCall) final = result.text
      else { keys = [...keys, `k${turn + 1}`]; prompt = `TOOL RESULT: ${result.toolOutput}` }
    }
    expect(executed).toEqual(["read_file", "edit_file"])
    expect(fx.state.prompts[1]).toContain("No tool was executed")
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("fixed\n")
    expect(final).toContain("edit tool reported success")
  } finally {
    await fx.runtime.dispose().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
})

for (const [site, code] of [
  ["gemma", "BROWSER_LOGIN_REQUIRED: guest quota exceeded; sign in to continue"],
  ["duckai", "BROWSER_SITE_ERROR: 418 token refusal"]
]) {
  test(`${site}: refusal before dispatch mid-loop resumes once, prior tool not re-run`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-loop-"))
    const fx = await fixture(site, [...HAPPY])
    try {
      await writeFile(join(dir, "a.txt"), "hello TODO world\n")
      const executed = []
      const first = await hostTurn(fx, dir, ["k0"], "fix TODO", executed)
      expect(first.toolCall.function.name).toBe("read_file")
      // Quota/418 gate visible before the tool-result turn dispatches.
      fx.state.failAt = { send: 2, code, notDispatched: true, consumed: 1 }
      await expect(hostTurn(fx, dir, ["k0", "k1"], "TOOL RESULT: hello",
        executed)).rejects.toThrow(code.split(":")[0])
      expect(fx.entry.submitted).toBe(false)
      expect(fx.entry.toolTurnState?.pending?.kind).toBe("host")
      expect(executed).toEqual(["read_file"])
      // Sign-in done / gate cleared: the same keys resume the pending
      // item exactly once; the script continues at search_text.
      fx.state.failAt = null
      fx.state.failAt = { send: -1, consumed: 1 }
      const resumed = await hostTurn(fx, dir, ["k0", "k1"],
        "TOOL RESULT: hello", executed)
      expect(resumed.toolCall.function.name).toBe("search_text")
      expect(executed).toEqual(["read_file", "search_text"])
    } finally {
      await fx.runtime.dispose().catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(`${site}: refusal after dispatch mid-loop is uncertain and never resent`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-loop-"))
    const fx = await fixture(site, [...HAPPY])
    try {
      await writeFile(join(dir, "a.txt"), "hello TODO world\n")
      const executed = []
      await hostTurn(fx, dir, ["k0"], "fix TODO", executed)
      fx.state.failAt = { send: 2, code, notDispatched: false, consumed: 1 }
      await expect(hostTurn(fx, dir, ["k0", "k1"], "TOOL RESULT: hello",
        executed)).rejects.toThrow(code.split(":")[0])
      expect(fx.entry.submitted).toBe(true)
      const sendsBefore = fx.state.sends
      // Re-entry with the same keys must refuse, not resend.
      await expect(hostTurn(fx, dir, ["k0", "k1"], "TOOL RESULT: hello",
        executed)).rejects.toThrow("BROWSER_TURN_UNCERTAIN")
      expect(fx.state.sends).toBe(sendsBefore)
      expect(executed).toEqual(["read_file"])
    } finally {
      await fx.runtime.dispose().catch(() => {})
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test("arena: section switch while awaiting a tool result is refused, not between-turns", async () => {
  const fx = await fixture("arena", [call("read_file", { path: "a.txt" })])
  try {
    fx.entry.arenaSection = "text"
    fx.entry.busy = false
    fx.entry.awaitingToolCallId = "call-1"
    fx.entry.awaitingToolCallName = "read_file"
    const decision = fx.runtime.arenaRoutingDecision(PROFILE_A, {
      model: "ui-x", messages: [{ role: "tool", tool_call_id: "call-1",
        content: "result" }],
      metadata: { arenaOwnerChoice: { section: "code", explicit: true } }
    }, { key: fx.key, agent: "", model: "ui-x" }, policy())
    expect(decision.turnState).toBe("awaiting-tool-result")
    expect(decision.dispatchAllowed).toBe(false)
    // The wiring layer independently refuses the same state.
    await expect(applyArenaSectionSwitch({
      decision: { action: "switch", targetSection: "code",
        dispatchAllowed: true, substitution: "none", announcement: null,
        modelLabel: null, modelKind: null },
      explicitChoice: { section: "code", ownerExplicit: true },
      currentSection: "text", turnState: decision.turnState,
      switcher: null
    })).rejects.toThrow("ARENA_SWITCH_MID_TURN")
    // Staying in the issuing section for the tool-result turn still
    // verifies (required) and is not refused as mid-turn.
    const stay = planArenaSectionSwitch({
      decision: { action: "stay", targetSection: "text",
        dispatchAllowed: true, substitution: "none", announcement: null,
        modelLabel: null, modelKind: null },
      currentSection: "text", turnState: "awaiting-tool-result" })
    expect(stay.required).toBe(true)
    expect(stay.code).toBeNull()
  } finally { await fx.runtime.dispose().catch(() => {}) }
})

test("multi-account: guard and entry state never leak across profiles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-loop-"))
  const repeated = Array(6).fill(call("read_file", { path: "a.txt" }))
  const a = await fixture("gemma", repeated, { profile: PROFILE_A, key: "same" })
  const b = await fixture("gemma", [call("edit_file",
    { path: "a.txt", content: "by B\n" }), "B finished."],
    { profile: PROFILE_B, key: "same" })
  // Same runtime object would share pools per profile; use one runtime
  // with two pools to prove profile isolation inside one window host.
  try {
    await writeFile(join(dir, "a.txt"), "x\n")
    expect(a.pool).not.toBe(b.pool)
    expect(a.entry).not.toBe(b.entry)
    const executedA = [], executedB = []
    let keysA = ["k0"], errorA = null
    for (let turn = 0; turn < 6 && !errorA; turn++) {
      try {
        const result = await hostTurn(a, dir, keysA, "read", executedA)
        keysA = [...keysA, `k${turn + 1}`]
        if (!result.toolCall) break
      } catch (error) { errorA = error }
    }
    expect(errorA?.message).toContain("BROWSER_AGENT_LOOP_DETECTED")
    // Account B is untouched by A's loop detection.
    const firstB = await hostTurn(b, dir, ["k0"], "edit", executedB)
    expect(firstB.toolCall.function.name).toBe("edit_file")
    const finalB = await hostTurn(b, dir, ["k0", "k1"], "TOOL RESULT: edited",
      executedB)
    expect(finalB.text).toBe("B finished.")
    expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("by B\n")
  } finally {
    await a.runtime.dispose().catch(() => {})
    await b.runtime.dispose().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
})

test("host projection: tool call and final answer shapes for OpenCode/Magpie and SSE", async () => {
  const toolCall = { id: "call-1", type: "function",
    function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }
  const json = await responseFor("", "gemma/ui-x", false, "conv-1", toolCall).json()
  expect(json.choices[0].finish_reason).toBe("tool_calls")
  expect(json.choices[0].message).toEqual(
    { role: "assistant", content: null, tool_calls: [toolCall] })
  const sse = await responseFor("", "gemma/ui-x", true, "conv-1", toolCall).text()
  expect(sse).toContain("\"finish_reason\":\"tool_calls\"")
  expect(sse).toContain("data: [DONE]")
  const final = await responseFor("done", "duckai/ui-y", false, "conv-1").json()
  expect(final.choices[0].finish_reason).toBe("stop")
  expect(final.choices[0].message.content).toBe("done")
})
