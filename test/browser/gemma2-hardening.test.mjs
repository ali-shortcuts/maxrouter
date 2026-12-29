// Gemma lane-2 hardening (2026-12-20): slow/failing page.evaluate in
// the post-submit poll must neither invent a CAPTCHA human window nor
// outlive the cancel/observation bound, and a guest-quota login gate
// met by the final-confirmation turn of a read/edit/search/shell tool
// loop must resume that exact turn once after manual sign-in — never
// re-execute tools, never resend a dispatched turn. Synthetic only.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  sendChat, usableVisible, resolveSendControl, guestQuotaGateError
} from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { completionStableMs } from "../../src/browser/turn-deadline.mjs"

const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy" }
const site = siteById("gemma")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Page double whose challenge evaluate can hang or throw AFTER the
// single dispatch (a wedged main thread / destroyed context while the
// answer is landing). Every other read stays healthy.
function pollPage({ challengeAfterSend = "ok", busyForever = false } = {}) {
  const state = { composerValue: "", answers: [], sent: 0 }
  // Persistent composer element + evaluate argument, as Playwright
  // presents them; the identity stamp (H61-6, 7117517f) fails
  // closed on a fresh node per evaluate.
  const composerNode = {
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(next) { state.composerValue = next },
    get innerText() { return state.composerValue },
    set innerText(next) { state.composerValue = next }
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => locator,
      count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({ innerText: async () => state.answers[index] ?? "" }),
      evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (typeof arg === "string" && arg.includes("recaptcha")) {
        if (!state.sent) return false
        if (challengeAfterSend === "hang") return new Promise(() => {})
        if (challengeAfterSend === "throw") throw new Error("Execution context was destroyed")
        return false
      }
      if (arg && typeof arg === "object" && arg.gemmaGuestQuotaGate) return false
      if (arg && typeof arg === "object" && arg.token)
        return [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      return { width: 1280, height: 800 }
    },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.busy) return control({
        evaluateAll: async (fn) => fn(busyForever && state.sent
          ? [{ matches: () => false, getAttribute: () => null,
              parentElement: null, getRootNode: () => ({}) }] : [])
      })
      if (selector === SELECTORS.composer)
        return control({ fill: async (text) => { state.composerValue = text } })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send="))
        return control({
          click: async (options) => {
            if (options?.trial) return
            state.sent++
            state.composerValue = ""
            if (!busyForever) state.answers.push("OK")
          }
        })
      return control()
    }
  }
  return { page, state }
}

test("gemma2: hanging challenge evaluate after dispatch invents no CAPTCHA window; landed answer completes", async () => {
  const { page, state } = pollPage({ challengeAfterSend: "hang" })
  const started = Date.now()
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hi", timeoutMs: 15_000, captchaWaitMs: 30_000
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
  // No busy marker was ever seen and Gemma has no done selector, so
  // completion must first hold the intentional false-final silence
  // (completionStableMs, 8 s) — that is not a CAPTCHA window. The
  // bound proves the 30 s human window was never invented while
  // allowing prep plus the capped poll reads around the silence.
  expect(Date.now() - started)
    .toBeLessThan(Math.min(12_000,
      completionStableMs({ explicitDone: false, sawBusy: false }) + 4_000))
})

test("gemma2: throwing challenge evaluate after dispatch is unknown, not a challenge; landed answer completes", async () => {
  const { page, state } = pollPage({ challengeAfterSend: "throw" })
  const started = Date.now()
  const text = await sendChat(page, site, SELECTORS, {
    prompt: "hi", timeoutMs: 15_000, captchaWaitMs: 30_000
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
  // No busy marker was ever seen and Gemma has no done selector, so
  // completion must first hold the intentional false-final silence
  // (completionStableMs, 8 s) — that is not a CAPTCHA window. The
  // bound proves the 30 s human window was never invented while
  // allowing prep plus the capped poll reads around the silence.
  expect(Date.now() - started)
    .toBeLessThan(Math.min(12_000,
      completionStableMs({ explicitDone: false, sawBusy: false }) + 4_000))
})

test("gemma2: cancel after dispatch bounds observation even when challenge evaluate hangs", async () => {
  const { page, state } = pollPage({ challengeAfterSend: "hang", busyForever: true })
  const controller = new AbortController()
  const started = Date.now()
  const pending = sendChat(page, site, SELECTORS, {
    prompt: "hi", signal: controller.signal, timeoutMs: 60_000,
    abortObserveMs: 400, captchaWaitMs: 30_000
  })
  for (let waited = 0; state.sent === 0 && waited < 5000; waited += 10) await sleep(10)
  expect(state.sent).toBe(1)
  controller.abort()
  const outcome = await Promise.race([
    pending.then(() => "resolved", (error) => String(error?.message ?? error)),
    sleep(8_000).then(() => "still-pending")
  ])
  expect(outcome).toContain("BROWSER_RESPONSE_TIMEOUT")
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(state.sent).toBe(1)
})

test("gemma2: usableVisible honours settle/abort when candidate evaluate hangs", async () => {
  const locator = {
    filter: () => locator, nth: () => locator,
    count: async () => 1,
    evaluate: () => new Promise(() => {})
  }
  const page = { locator: () => locator }
  const started = Date.now()
  await expect(usableVisible(page, "textarea", {
    stage: "composer", settleMs: 400, editable: true, nearSelector: "#s"
  })).rejects.toThrow("BROWSER_LAYOUT_CHANGED")
  expect(Date.now() - started).toBeLessThan(3_000)
})

test("gemma2: resolveSendControl honours settle when page evaluate hangs", async () => {
  const page = {
    evaluate: () => new Promise(() => {}),
    locator: () => ({ filter: () => ({ count: async () => 0 }) })
  }
  const started = Date.now()
  await expect(resolveSendControl(page, SELECTORS, { settleMs: 400 }))
    .rejects.toThrow("BROWSER_LAYOUT_CHANGED")
  expect(Date.now() - started).toBeLessThan(3_000)
})

// ---- Tool loop: read -> edit -> search -> shell -> final confirmation,
// quota gate before the final dispatch, manual sign-in, exact resume.
const TOOLS = ["read_file", "edit_file", "search_files", "run_shell"].map((name) => ({
  type: "function",
  function: { name, parameters: { type: "object", properties: {}, additionalProperties: true } }
}))
const marker = (name, args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name, arguments: args })}\n${TOOL_CALL_CLOSE}`

test("gemma2: quota gate at final confirmation resumes once after sign-in; tools run exactly once", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-gemma2-loop-"))
  const work = join(root, "note.txt")
  await writeFile(work, "helo agent\n")
  const profile = randomUUID()
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000, timeoutMs: 10_000 })
  runtime.checkpointStore = new CheckpointStore({ root })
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
    checkedValue: "model-x",
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  }) })
  const state = { url: runtime.site.url, answers: [], composerValue: "", closed: false }
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup") ? "Model X" : "",
      evaluate: async (fn, arg) => fn({
        isContentEditable: false, value: state.composerValue,
        innerText: state.composerValue, matches: () => false,
        getAttribute: () => null, closest: () => null,
        getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
      }, arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg) : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    state, url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {}, close: async () => { state.closed = true },
    goto: async (url) => { state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => context,
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : null,
    locator
  }
  const context = {
    pages: () => [page].filter((p) => !p.isClosed()),
    newPage: async () => page, close: async () => {}
  }
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, page)
  runtime.cacheCatalogue(profile, catalogue)

  // Scripted website model: each marker only after the previous tool
  // result evidence is really in the prompt it received.
  const steps = [
    () => marker("read_file", { path: "note.txt" }),
    (prompt) => {
      if (!prompt.includes("helo agent")) throw new Error("fixture: read result missing")
      return marker("edit_file", { path: "note.txt", old_text: "helo", new_text: "hello" })
    },
    (prompt) => {
      if (!prompt.includes("edited note.txt")) throw new Error("fixture: edit result missing")
      return marker("search_files", { query: "hello", path: "note.txt" })
    },
    (prompt) => {
      if (!prompt.includes("1 match")) throw new Error("fixture: search result missing")
      return marker("run_shell", { command: "check note.txt" })
    },
    (prompt) => {
      if (!prompt.includes("PASS hello")) throw new Error("fixture: shell result missing")
      return "Done: note.txt now says hello and the check passes."
    }
  ]
  let step = 0, quotaGateUp = true
  const dispatched = [], attempts = []
  runtime.sendTurn = async (_page, options) => {
    await options.beforeSubmit?.()
    attempts.push(options.prompt)
    // The guest-quota banner is up when the final-confirmation turn
    // (step 4) is first attempted: login-required, nothing dispatched.
    if (step === 4 && quotaGateUp) throw guestQuotaGateError("pre-submit")
    dispatched.push(options.prompt)
    options.onSubmit?.()
    state.composerValue = ""
    const text = steps[step++](options.prompt)
    state.answers.push(text)
    return text
  }
  const executions = []
  const execute = async (call) => {
    const args = JSON.parse(call.function.arguments)
    executions.push(call.function.name)
    if (call.function.name === "read_file") return readFile(work, "utf8")
    if (call.function.name === "edit_file") {
      const text = await readFile(work, "utf8")
      await writeFile(work, text.replace(args.old_text, args.new_text))
      return "edited note.txt"
    }
    if (call.function.name === "search_files") {
      const text = await readFile(work, "utf8")
      return `${text.split(args.query).length - 1} match in note.txt`
    }
    if (call.function.name === "run_shell") {
      const text = await readFile(work, "utf8")
      return text.includes("hello agent") ? "PASS hello" : "FAIL"
    }
    throw new Error(`unexpected tool ${call.function.name}`)
  }
  try {
    const scope = { key: "gemma2-loop", agent: digest("gemma2-host") }
    let messages = [{ role: "user", content: "Fix note.txt, verify it, then confirm." }]
    let final = null, quotaError = null
    for (let round = 0; round < 8 && !final; round++) {
      let result
      try {
        result = await runtime.chatTurn(profile, { model, messages, tools: TOOLS }, undefined, scope)
      } catch (error) {
        // Host surface: quota login gate, resumable, nothing dispatched
        // for the final confirmation. The human signs in manually in
        // the open window (simulated: banner clears, history intact),
        // then the host retries the identical tool-result turn once.
        quotaError = error
        expect(String(error?.message)).toContain("BROWSER_LOGIN_REQUIRED")
        expect(executions).toEqual(["read_file", "edit_file", "search_files", "run_shell"])
        quotaGateUp = false
        result = await runtime.chatTurn(profile, { model, messages, tools: TOOLS }, undefined, scope)
      }
      if (result.toolCall) {
        const output = await execute(result.toolCall)
        messages = [...messages,
          { role: "assistant", content: null, tool_calls: [result.toolCall] },
          { role: "tool", tool_call_id: result.toolCall.id,
            name: result.toolCall.function.name, content: output }]
      } else final = result
    }
    expect(quotaError).not.toBeNull()
    expect(final?.text).toContain("Done: note.txt now says hello")
    expect(executions).toEqual(["read_file", "edit_file", "search_files", "run_shell"])
    expect(await readFile(work, "utf8")).toBe("hello agent\n")
    // 5 dispatched website turns (initial + 4 tool results); the quota
    // attempt dispatched nothing and no dispatched prompt repeats.
    expect(dispatched).toHaveLength(5)
    expect(new Set(dispatched).size).toBe(5)
    expect(attempts).toHaveLength(6)
  } finally {
    await runtime.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})
