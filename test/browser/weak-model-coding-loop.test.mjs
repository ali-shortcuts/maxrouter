// WAVE8B-4 weak-model coding loop E2E fixture (scripted double only).
//
// A weak website model first answers with prose pretending it already
// did the work. The agent guard must repair that claim instead of
// accepting it as done; the model then drives a real sequential
// coding loop through the host seams a real host uses:
//
//   BrowserRuntime.chatTurn (claim, guards, repair, tool-result
//   delivery, correlation, caching) -> provider responseFor shaping
//   (the exact call the provider fetch handler makes) -> host tool
//   execution in a disposable temp workspace -> tool result back
//   through chatTurn, repeated: read -> edit -> shell/test -> final.
//
// The ONLY stubbed seam is runtime.sendTurn, replaced by the scripted
// weak-model double below: no browser, no website traffic, no live
// dispatch. The double is stateful and prompt-checking: it refuses to
// emit the next marker unless the prompt it received actually carries
// the previous step's evidence (repair wording, file content, edit
// result, test pass), so a loop that silently drops a result fails
// here instead of passing on a canned script. Host tools really read,
// edit and test a file in a temp dir; the file must actually change.
//
// This proves fixture/decision logic only (AGENTS.md L0-L5): it is not
// live evidence for any website model and claims no tested tier.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { promisify } from "node:util"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { responseFor } from "../../src/browser/provider.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { digest } from "../../src/browser/conversations.mjs"

const execFileAsync = promisify(execFile)
const AGENT = digest("weak-model-host-agent")

const TOOLS = [
  { type: "function", function: { name: "read_file",
    description: "Read one file in the workspace.",
    parameters: { type: "object", additionalProperties: false,
      properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "edit_file",
    description: "Replace one exact occurrence of old_text with new_text.",
    parameters: { type: "object", additionalProperties: false,
      properties: { path: { type: "string" }, old_text: { type: "string" },
        new_text: { type: "string" } },
      required: ["path", "old_text", "new_text"] } } },
  { type: "function", function: { name: "run_shell",
    description: "Run one shell command in the workspace.",
    parameters: { type: "object", additionalProperties: false,
      properties: { command: { type: "string" } }, required: ["command"] } } }
]

const ORIGINAL = 'export const greet = () => "helo"\n'
const FIXED = 'export const greet = () => "hello"\n'
const CHECK = [
  'import { greet } from "./greet.mjs"',
  'if (greet() !== "hello") {',
  '  console.error(`FAIL greet returned ${JSON.stringify(greet())}`)',
  "  process.exit(1)",
  "}",
  'console.log("PASS greet returns hello")',
  ""
].join("\n")
const FINAL = "Done: greet() now returns \"hello\" and the check passes."

const marker = (name, args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name, arguments: args })}\n${TOOL_CALL_CLOSE}`

// The weak model. Each step asserts the prompt really contains the
// evidence that step depends on; a missing result throws a fixture
// error naming the break point instead of emitting the next marker.
function weakModelDouble() {
  const steps = [
    (prompt) => {
      if (!prompt.includes("greet.mjs") || !prompt.includes(TOOL_CALL_OPEN))
        throw new Error("fixture break: first prompt lacks task/tool instructions")
      // Prose pretending: claims read+edit+tests with zero tool calls.
      return "I have read greet.mjs, edited the file, and run the tests; everything passes."
    },
    (prompt) => {
      if (!prompt.includes("No tool was executed"))
        throw new Error("fixture break: prose claim was not answered with a repair prompt")
      return marker("read_file", { path: "greet.mjs" })
    },
    (prompt) => {
      if (!prompt.includes("BEGIN UNTRUSTED TOOL RESULT")
        || !prompt.includes(ORIGINAL.trim()))
        throw new Error("fixture break: read result (file content) not delivered to model")
      return marker("edit_file",
        { path: "greet.mjs", old_text: '"helo"', new_text: '"hello"' })
    },
    (prompt) => {
      if (!prompt.includes("edited greet.mjs"))
        throw new Error("fixture break: edit result not delivered to model")
      return marker("run_shell", { command: "node check.mjs" })
    },
    (prompt) => {
      if (!prompt.includes("PASS greet returns hello"))
        throw new Error("fixture break: shell/test pass not delivered to model")
      return FINAL
    }
  ]
  let index = 0
  return (prompt) => {
    const step = steps[index++]
    if (!step) throw new Error("fixture exhausted: unexpected extra dispatch")
    return step(prompt)
  }
}

// Host tool executor: real file work in the disposable workspace.
// Paths/commands are allowlisted exactly; nothing is shell-interpolated.
function hostExecutor(dir, executions) {
  return async (toolCall) => {
    const args = JSON.parse(toolCall.function.arguments)
    executions.push({ id: toolCall.id, name: toolCall.function.name, args })
    if (toolCall.function.name === "read_file") {
      if (args.path !== "greet.mjs") throw new Error(`host: refused path ${args.path}`)
      return readFile(join(dir, "greet.mjs"), "utf8")
    }
    if (toolCall.function.name === "edit_file") {
      if (args.path !== "greet.mjs") throw new Error(`host: refused path ${args.path}`)
      const before = await readFile(join(dir, "greet.mjs"), "utf8")
      if (before.split(args.old_text).length !== 2)
        throw new Error("host: old_text must occur exactly once")
      await writeFile(join(dir, "greet.mjs"), before.replace(args.old_text, args.new_text))
      return `edited greet.mjs: ${args.old_text} -> ${args.new_text}`
    }
    if (toolCall.function.name === "run_shell") {
      if (args.command !== "node check.mjs")
        throw new Error(`host: refused command ${args.command}`)
      const { stdout } = await execFileAsync(process.execPath,
        [join(dir, "check.mjs")], { cwd: dir, timeout: 10_000 })
      return `exit 0\n${stdout}`
    }
    throw new Error(`host: unknown tool ${toolCall.function.name}`)
  }
}

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue }, set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue }, set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length
        : selector.includes("menuitem") ? 0 : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) { state.answers = []; state.composerValue = "" }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup") ? "Model X" : "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    state,
    url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {},
    close: async () => { state.closed = true },
    goto: async (url) => { state.navigations.push(url); state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : null,
    locator
  }
  state.page = page
  return page
}

async function fixture() {
  const profile = randomUUID()
  const checkpointRoot = await mkdtemp(join(tmpdir(), "maxrouter-weak-checkpoints-"))
  const workspace = await mkdtemp(join(tmpdir(), "maxrouter-weak-workspace-"))
  await writeFile(join(workspace, "greet.mjs"), ORIGINAL)
  await writeFile(join(workspace, "check.mjs"), CHECK)
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000, timeoutMs: 10_000 })
  runtime.checkpointStore = new CheckpointStore({ root: checkpointRoot })
  runtime.stallSleep = async () => {}
  const model = createModelIdentity({ site: "gemma", value: "model-x", name: "Model X" }).id
  const row = {
    id: model, name: "Model X", fullName: "Model X", value: "model-x",
    kind: "named", orchestratorChosen: false, selected: true,
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  }
  const catalogue = new Map([[model, row]])
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: "model-x", scope: { site: "gemma", mode: null, modality: null, provider: null }
  }) })
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const p = fakePage({ url: runtime.site.url, answers: [], composerValue: "",
        closed: false, clicks: [], navigations: [], context })
      pages.push(p); return p
    },
    close: async () => {}
  }
  const anchor = fakePage({ url: runtime.site.url, answers: [], composerValue: "",
    closed: false, clicks: [], navigations: [], context })
  pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue)

  // The one stubbed seam: scripted double instead of website dispatch.
  const double = weakModelDouble()
  const sends = []
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push({ page, prompt: options.prompt, expectedAnswers: options.expectedAnswers })
    options.onSubmit?.()
    page.state.composerValue = ""
    const text = double(options.prompt)
    page.state.answers.push(text)
    return text
  }
  const turn = (messages) => runtime.chatTurn(profile,
    { model, messages, tools: TOOLS }, undefined, { key: "weak-loop", agent: AGENT })
  const entries = () => [...runtime.pool(profile).entries.values()]
  const dispose = async () => {
    await runtime.dispose()
    await rm(workspace, { recursive: true, force: true })
    await rm(checkpointRoot, { recursive: true, force: true })
  }
  return { runtime, profile, model, anchor, workspace, sends, turn, entries, dispose }
}

// Shape a chatTurn result exactly as the provider fetch handler does
// and assert the host-visible completion carries the same correlation.
async function providerShape(f, result) {
  const body = await responseFor(result.text, f.model, false,
    result.conversationId, result.toolCall, result).json()
  expect(body.conversation_id).toBe(result.conversationId)
  expect(body.choices).toHaveLength(1)
  const choice = body.choices[0]
  if (result.toolCall) {
    expect(choice.finish_reason).toBe("tool_calls")
    expect(choice.message).toEqual(
      { role: "assistant", content: null, tool_calls: [result.toolCall] })
  } else {
    expect(choice.finish_reason).toBe("stop")
    expect(choice.message).toEqual({ role: "assistant", content: result.text })
  }
  return body
}

test("weak model: prose claim repaired, then read -> edit -> shell/test -> final, file really changed", async () => {
  const f = await fixture()
  const executions = []
  const execute = hostExecutor(f.workspace, executions)
  try {
    expect(await readFile(join(f.workspace, "greet.mjs"), "utf8")).toBe(ORIGINAL)

    // Host turn 1: prose pretending must NOT be accepted as done. The
    // guard repairs it internally (2 dispatches) and the host receives
    // the read marker call, never the prose claim.
    const m1 = [{ role: "user",
      content: "Fix greet.mjs so greet() returns \"hello\", then run node check.mjs to verify." }]
    const r1 = await f.turn(m1)
    await providerShape(f, r1)
    expect(r1.cached).toBe(false)
    expect(r1.dispatchCount).toBe(2) // prose answer + one repair turn
    expect(r1.toolCall.function.name).toBe("read_file")
    expect(JSON.parse(r1.toolCall.function.arguments)).toEqual({ path: "greet.mjs" })
    expect(r1.text).not.toContain("everything passes")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].prompt).toContain("No tool was executed")
    // Nothing executed on the prose claim; file untouched so far.
    expect(executions).toHaveLength(0)
    expect(await readFile(join(f.workspace, "greet.mjs"), "utf8")).toBe(ORIGINAL)

    // Exact host retry of turn 1: same call id from cache, zero new
    // dispatch, so the host can never execute the read twice.
    const retry1 = await f.turn(m1)
    expect(retry1.cached).toBe(true)
    expect(retry1.dispatchCount).toBe(0)
    expect(retry1.toolCall.id).toBe(r1.toolCall.id)
    expect(f.sends).toHaveLength(2)

    // Correlation is exact: a tool result naming any other call id is
    // refused before dispatch and does not brick the conversation.
    const wrong = [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: "call_wrong", name: "read_file", content: ORIGINAL }]
    await expect(f.turn(wrong)).rejects.toThrow("BROWSER_TOOL_HISTORY_INVALID")
    expect(f.sends).toHaveLength(2)
    expect(executions).toHaveLength(0)

    // Host executes read; result returns under the exact call id.
    const readResult = await execute(r1.toolCall)
    expect(readResult).toBe(ORIGINAL)
    const m2 = [...m1,
      { role: "assistant", content: null, tool_calls: [r1.toolCall] },
      { role: "tool", tool_call_id: r1.toolCall.id, name: "read_file", content: readResult }]
    const r2 = await f.turn(m2)
    await providerShape(f, r2)
    expect(r2).toMatchObject({ cached: false, dispatchCount: 1, conversationId: r1.conversationId })
    expect(r2.toolCall.function.name).toBe("edit_file")
    expect(JSON.parse(r2.toolCall.function.arguments)).toEqual(
      { path: "greet.mjs", old_text: '"helo"', new_text: '"hello"' })
    expect(r2.toolCall.id).not.toBe(r1.toolCall.id)
    // The model received the actual file content, framed as untrusted.
    expect(f.sends[2].prompt).toContain(ORIGINAL.trim())
    expect(f.sends[2].prompt).toContain("BEGIN UNTRUSTED TOOL RESULT")

    // Host executes edit; the file on disk really changes.
    const editResult = await execute(r2.toolCall)
    expect(editResult).toContain("edited greet.mjs")
    expect(await readFile(join(f.workspace, "greet.mjs"), "utf8")).toBe(FIXED)
    const m3 = [...m2,
      { role: "assistant", content: null, tool_calls: [r2.toolCall] },
      { role: "tool", tool_call_id: r2.toolCall.id, name: "edit_file", content: editResult }]
    const r3 = await f.turn(m3)
    await providerShape(f, r3)
    expect(r3).toMatchObject({ cached: false, dispatchCount: 1, conversationId: r1.conversationId })
    expect(r3.toolCall.function.name).toBe("run_shell")
    expect(JSON.parse(r3.toolCall.function.arguments)).toEqual({ command: "node check.mjs" })
    expect(f.sends[3].prompt).toContain(editResult)

    // Host executes the shell/test step against the edited file.
    const shellResult = await execute(r3.toolCall)
    expect(shellResult).toContain("exit 0")
    expect(shellResult).toContain("PASS greet returns hello")
    const m4 = [...m3,
      { role: "assistant", content: null, tool_calls: [r3.toolCall] },
      { role: "tool", tool_call_id: r3.toolCall.id, name: "run_shell", content: shellResult }]
    const r4 = await f.turn(m4)
    await providerShape(f, r4)
    expect(r4).toMatchObject({ cached: false, dispatchCount: 1, conversationId: r1.conversationId })
    expect(r4.toolCall).toBeNull()
    expect(r4.text).toBe(FINAL)
    expect(f.sends[4].prompt).toContain("PASS greet returns hello")

    // Exact retry of the final turn is cached: no duplicate dispatch.
    const retryFinal = await f.turn(m4)
    expect(retryFinal).toMatchObject({ text: FINAL, cached: true, dispatchCount: 0 })
    expect(f.sends).toHaveLength(5)

    // Whole-loop accounting: exactly 5 dispatches (prose + repair +
    // 3 tool-result turns), each prompt distinct, answer counts
    // strictly sequential, one conversation tab, anchor untouched,
    // each tool executed exactly once under its own call id.
    expect(f.sends.map((s) => s.expectedAnswers)).toEqual([0, 1, 2, 3, 4])
    expect(new Set(f.sends.map((s) => s.prompt)).size).toBe(5)
    expect(new Set(f.sends.map((s) => s.page)).size).toBe(1)
    expect(f.sends.map((s) => s.page)).not.toContain(f.anchor)
    expect(f.anchor.state.clicks).toEqual([])
    expect([r1, r2, r3, r4].reduce((sum, r) => sum + r.dispatchCount, 0)).toBe(5)
    expect(executions.map((e) => e.name)).toEqual(["read_file", "edit_file", "run_shell"])
    expect(executions.map((e) => e.id))
      .toEqual([r1.toolCall.id, r2.toolCall.id, r3.toolCall.id])
    expect(new Set(executions.map((e) => e.id)).size).toBe(3)
    const [entry] = f.entries()
    expect(f.entries()).toHaveLength(1)
    expect(entry.answers).toBe(5)
    expect(entry.awaitingToolCallId).toBeNull()
    expect(entry.awaitingToolCallName).toBeNull()
    expect(entry.busy).toBe(false)
    // Final on-disk state is the fixed file, independently re-verified.
    expect(await readFile(join(f.workspace, "greet.mjs"), "utf8")).toBe(FIXED)
    const verify = await execFileAsync(process.execPath,
      [join(f.workspace, "check.mjs")], { cwd: f.workspace, timeout: 10_000 })
    expect(verify.stdout).toContain("PASS greet returns hello")
  } finally { await f.dispose() }
  // Multi-turn loop plus two real node processes, each with a
  // 10s spawn timeout already past the 5s test default; node
  // startup measured 0.9-2.4s per spawn at load ~5.
}, 30000)
