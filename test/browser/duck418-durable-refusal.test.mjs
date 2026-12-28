// Durable precise-refusal propagation: sendChat already proves a
// terminal Duck.ai HTTP 418 refusal (repeated chat-POST refusals, no
// success, no answer) and a post-submit Gemma quota refusal. The
// durable runtime must surface that precise code + httpStatus /
// diagnosis / quota metadata instead of masking it as
// BROWSER_TURN_UNCERTAIN (or a generic site error) during checkpoint
// reconciliation, must never resend the refused turn, and must record
// the metadata in the bug monitor (doctor's latest-by-site source).
// Synthetic pages only; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { guestQuotaGateError } from "../../src/browser/ui.mjs"
import { sanitizeBugEvent, classifyBugError } from "../../src/browser/bug-monitor.mjs"
import { sanitizedRefusalState, siteGuidance } from "../../src/browser/provider.mjs"

const AGENT = digest("parent-agent")

function refusal418() {
  const error = new Error(
    "BROWSER_SITE_ERROR: the website refused the submitted turn (chat request HTTP 418, 3 refusals, no answer landed); nothing was replayed")
  Object.defineProperties(error, {
    innerStage: { value: "generation-stall", configurable: true },
    httpStatus: { value: 418, configurable: true },
    diagnosis: { value: "site-http-refusal", configurable: true }
  })
  return error
}

function fakePage(state) {
  // One persistent composer element (identity stamp, H61-6) and one
  // checked picker row in its menu container (ownership, H79-7):
  // model selection proves Model X is already selected, then the
  // stubbed sendTurn refusal is the only failure under test.
  const composerNode = {
    isContentEditable: false,
    get value() { return state.composerValue }, set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue }, set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  }
  const menuContainer = {
    getAttribute: () => null, hasAttribute: () => false,
    matches: () => false, querySelectorAll: () => [], children: [],
    parentElement: null, getRootNode: () => ({}), contains: () => true
  }
  const optionNode = () => {
    const attrs = { "data-value": "model-x", "data-testid": "model-x",
      "aria-checked": "true", "aria-setsize": "1", "aria-posinset": "1" }
    return {
      innerText: "Model X", textContent: "Model X",
      getAttribute: (name) => attrs[name] ?? null,
      setAttribute: (name, value) => { attrs[name] = value },
      hasAttribute: (name) => name in attrs,
      matches: () => false,
      closest: (selector) => /menu|listbox|dialog/.test(selector)
        ? menuContainer : null,
      querySelectorAll: () => [],
      parentElement: menuContainer,
      getRootNode: () => ({}),
      dispatchEvent: () => true,
      getBoundingClientRect: () => ({ width: 200, height: 32, left: 0, top: 0, right: 200, bottom: 32 })
    }
  }
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector),
        innerText: async () => selector.includes("menuitem")
          ? "Model X" : state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length
        : selector.includes("site-error") ? state.errors : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        if (selector.includes("Start a new chat")) { state.answers = []; state.composerValue = "" }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async (name) => selector.includes("aria-haspopup")
        && name === "aria-expanded" ? "true"
        : selector.includes("menuitem")
          ? optionNode().getAttribute(name) : null,
      innerText: async () => selector.includes("aria-haspopup")
        || selector.includes("menuitem") ? "Model X" : "",
      evaluate: async (fn, arg) => fn(
        selector.includes("menuitem") ? optionNode() : composerNode, arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : selector.includes("menuitem") ? fn([optionNode()], arg)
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
    goto: async (url) => { state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    evaluate: async (_fn, arg) => {
      if (arg && typeof arg === "object" && arg.gemmaGuestQuotaGate === true)
        return state.quota ? "guest" : false
      // The dispatched user bubble stays visible in this thread:
      // prompt-echo binding (H62-3) ties a refusal banner/quota
      // gate to this turn instead of a foreign thread.
      if (arg && typeof arg === "object" && arg.maxrouterPromptEcho === true)
        return { exact: 1, body: 1 }
      if (typeof arg === "string" && arg.includes("recaptcha")) return false
      return null
    },
    locator
  }
  state.page = page
  return page
}

// Keyed (durable) turn on the given site; sendTurn is the only stubbed
// seam and throws the precise sendChat refusal after onSubmit, exactly
// as the real dispatch path does. Claim, checkpoint, reconciliation,
// bug recording and error tagging are real.
async function fixture(site) {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "maxrouter-duck418-"))
  const runtime = new BrowserRuntime(site, { captchaWaitMs: 5_000, timeoutMs: 10_000 })
  // Complete chat map including the reviewed picker triple: a
  // picker-less map is never chat-ready (cycle 28, 7a28241c), so
  // the durable-refusal path is only reachable with it present.
  runtime.selectors = {
    composer: "textarea", send: "button[aria-label=\"Send\"]",
    newChat: "button[aria-label=\"Start a new chat\"]",
    assistant: ".chat-markdown.bg-transparent.text-foreground",
    busy: "button[aria-label^=\"Stop\"]", error: ".site-error",
    modelTrigger: "button[aria-haspopup=\"menu\"]",
    modelOptions: "[role=\"menuitemradio\"]",
    modelIdAttribute: "data-value"
  }
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.stallSleep = async () => {}
  const bugEvents = []
  runtime.bugMonitor = async (event) => { bugEvents.push(sanitizeBugEvent(event)) }
  const model = createModelIdentity({ site, value: "model-x", name: "Model X" }).id
  const row = {
    id: model, name: "Model X", fullName: "Model X", value: "model-x",
    kind: "named", orchestratorChosen: false, selected: true,
    scope: { site, mode: null, modality: null, provider: null }
  }
  const catalogue = new Map([[model, row]])
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: "model-x", scope: { site, mode: null, modality: null, provider: null }
  }) })
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const p = fakePage({ url: runtime.site.url, answers: [], composerValue: "",
        errors: 0, quota: false, closed: false, context })
      pages.push(p); return p
    },
    close: async () => {}
  }
  const anchor = fakePage({ url: runtime.site.url, answers: [], composerValue: "",
    errors: 0, quota: false, closed: false, context })
  pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue)
  const sends = []
  let script = async () => "answer"
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.()
    sends.push({ page, prompt: options.prompt })
    options.onSubmit?.()
    page.state.composerValue = ""
    const text = await script(sends.length, options, page)
    if (typeof text === "string") page.state.answers.push(text)
    return text
  }
  const turn = (messages) => runtime.chatTurn(profile, { model, messages },
    undefined, { key: "session-1", agent: AGENT })
  const probe = (messages) => runtime.chatTurn(profile, { model, messages })
  const entries = () => [...runtime.pool(profile).entries.values()]
  const checkpointPhase = async () => {
    const all = await runtime.checkpointStore.list(site).catch(() => [])
    return all.at(-1)?.phase ?? null
  }
  return { runtime, profile, model, pages, sends, turn, probe, entries, bugEvents,
    checkpointPhase, scriptSend: (fn) => { script = fn } }
}

test("durable duck 418, no error banner: precise refusal, not TURN_UNCERTAIN, never resent", async () => {
  const f = await fixture("duckai")
  try {
    f.scriptSend(async () => { throw refusal418() })
    const messages = [{ role: "user", content: "hello duck" }]
    const error = await f.turn(messages).then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_SITE_ERROR")
    expect(error?.message).toContain("418")
    expect(error?.message).not.toContain("BROWSER_TURN_UNCERTAIN")
    expect(error?.httpStatus).toBe(418)
    expect(error?.diagnosis).toBe("site-http-refusal")
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
    // Submitted state stays truthful/quarantined: identical retry
    // dispatches nothing.
    expect(f.entries()[0]?.submitted).toBe(true)
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const retry = await f.turn(messages).then(() => null, (caught) => caught)
    expect(retry?.message).toContain("BROWSER_SITE_ERROR")
    expect(retry?.httpStatus).toBe(418)
    expect(retry?.diagnosis).toBe("site-http-refusal")
    expect(retry?.dispatchAttempted).toBe(true)
    expect(retry?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
    // Bug monitor (doctor latest-by-site) carries the metadata on a
    // terminal chat event, dispatched truthfully, no auto retry.
    const terminal = f.bugEvents.filter((event) =>
      event.error?.code === "BROWSER_SITE_ERROR"
      && event.detail?.httpStatus === 418
      && event.detail?.diagnosis === "site-http-refusal")
    expect(terminal.length).toBeGreaterThan(0)
    expect(terminal.at(-1).retry).toMatchObject(
      { dispatched: true, automaticRetry: false, safety: "unsafe" })
    expect(terminal.at(-1).error.class).toBe("site-refused")
  } finally { await f.runtime.dispose() }
})

test("durable duck 418 with error banner (site-refused reconcile): metadata preserved", async () => {
  const f = await fixture("duckai")
  try {
    f.scriptSend(async (_n, _options, page) => {
      page.state.errors = 1
      throw refusal418()
    })
    const error = await f.turn([{ role: "user", content: "hello duck" }])
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_SITE_ERROR")
    expect(error?.message).toContain("418")
    expect(error?.httpStatus).toBe(418)
    expect(error?.diagnosis).toBe("site-http-refusal")
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
    expect(await f.checkpointPhase()).toBe("failed-resumable")
    const terminal = f.bugEvents.filter((event) =>
      event.detail?.httpStatus === 418
      && event.detail?.diagnosis === "site-http-refusal"
      && event.retry?.dispatched === true)
    expect(terminal.length).toBeGreaterThan(0)
  } finally { await f.runtime.dispose() }
})

test("durable duck 418 with draft restored in composer: never auto-resent", async () => {
  const f = await fixture("duckai")
  try {
    f.scriptSend(async (_n, options, page) => {
      page.state.composerValue = options.prompt
      throw refusal418()
    })
    const error = await f.turn([{ role: "user", content: "hello duck" }])
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_SITE_ERROR")
    expect(error?.httpStatus).toBe(418)
    expect(error?.diagnosis).toBe("site-http-refusal")
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})

test("durable gemma quota post-submit: quota metadata preserved through site-refused reconcile", async () => {
  const f = await fixture("gemma")
  try {
    f.scriptSend(async (_n, _options, page) => {
      page.state.quota = true
      throw guestQuotaGateError("post-submit", { dispatched: true, kind: "guest" })
    })
    const error = await f.turn([{ role: "user", content: "hello gemma" }])
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_SITE_ERROR")
    expect(error?.message).toContain("guest quota")
    expect(error?.quotaGate).toBe("guest")
    expect(error?.guestQuotaGate).toBe(true)
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
    expect(await f.checkpointPhase()).toBe("failed-resumable")
    const terminal = f.bugEvents.filter((event) =>
      event.detail?.quotaGate === "guest" && event.retry?.dispatched === true)
    expect(terminal.length).toBeGreaterThan(0)
    expect(terminal.at(-1).error.class).toBe("quota-login")
  } finally { await f.runtime.dispose() }
})

test("parallel duck 418 probe: precise refusal, identical retry never fresh-dispatches", async () => {
  const f = await fixture("duckai")
  try {
    f.scriptSend(async (_n, _options, page) => {
      page.state.errors = 1
      throw refusal418()
    })
    const messages = [{ role: "user", content: "probe duck" }]
    const error = await f.probe(messages).then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_SITE_ERROR")
    expect(error?.httpStatus).toBe(418)
    expect(error?.diagnosis).toBe("site-http-refusal")
    expect(error?.dispatchAttempted).toBe(true)
    expect(error?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
    f.scriptSend(async () => "MUST NOT DISPATCH")
    const retry = await f.probe(messages).then(() => null, (caught) => caught)
    expect(retry?.message).toContain("BROWSER_SITE_ERROR")
    expect(retry?.httpStatus).toBe(418)
    expect(retry?.dispatchAttempted).toBe(true)
    expect(retry?.automaticRetry).toBe(false)
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})

test("bug monitor: error-carried 418/quota metadata is recorded without caller detail", () => {
  const event = sanitizeBugEvent({ site: "duckai", operation: "chat",
    outcome: "blocked", error: refusal418(),
    retry: { dispatched: true } })
  expect(event.error).toMatchObject({ code: "BROWSER_SITE_ERROR", class: "site-refused" })
  expect(event.detail.httpStatus).toBe(418)
  expect(event.detail.diagnosis).toBe("site-http-refusal")
  expect(event.retry).toMatchObject(
    { dispatched: true, automaticRetry: false, safety: "unsafe" })
  expect(classifyBugError(refusal418()).class).toBe("site-refused")
  const quota = sanitizeBugEvent({ site: "gemma", operation: "chat",
    outcome: "blocked",
    error: guestQuotaGateError("post-submit", { dispatched: true, kind: "limit" }),
    retry: { dispatched: true } })
  expect(quota.detail.quotaGate).toBe("limit")
  expect(quota.error.class).toBe("rate-limit")
  // Forged metadata never rides in.
  const forged = sanitizeBugEvent({ site: "duckai", operation: "chat",
    outcome: "failed",
    error: Object.assign(new Error("BROWSER_SITE_ERROR"),
      { httpStatus: 9999, diagnosis: "secret-diagnosis" }) })
  expect(forged.detail.httpStatus).toBeUndefined()
  expect(forged.detail.diagnosis).toBeUndefined()
  expect(JSON.stringify(forged)).not.toContain("secret")
})

test("host refusal state: closed metadata only, guidance fires, forged dropped", () => {
  const error = refusal418()
  Object.defineProperties(error, {
    dispatchAttempted: { value: true, configurable: true },
    automaticRetry: { value: false, configurable: true }
  })
  expect(sanitizedRefusalState(error)).toEqual({
    httpStatus: 418, diagnosis: "site-http-refusal",
    dispatchAttempted: true, automaticRetry: false })
  expect(siteGuidance("BROWSER_SITE_ERROR", "duckai", error)).toContain("418")
  const quota = guestQuotaGateError("post-submit", { dispatched: true, kind: "guest" })
  quota.dispatchAttempted = true
  expect(sanitizedRefusalState(quota)).toEqual({
    quotaGate: "guest", dispatchAttempted: true, automaticRetry: false })
  expect(sanitizedRefusalState(Object.assign(
    new Error("BROWSER_SITE_ERROR"), { httpStatus: 9999, diagnosis: "secret" })))
    .toBeNull()
  expect(sanitizedRefusalState(
    guestQuotaGateError("pre-submit", { kind: "guest" }))).toBeNull()
})

test("profile race: background durable refresh from another store never blocks this profile switch", async () => {
  // Regression: refreshDurableActivity coalesced any in-flight
  // refresh regardless of store, so a background refresh (kicked by
  // oneBrowserWindows) against a previous runtime's checkpoint
  // root answered the next profile's gate decision with that
  // store's uncertain work — ONE_BROWSER_SWITCH_BLOCKED for a
  // profile whose own store was empty (node24 CI flake). The gate
  // must chain a fresh refresh against the acquiring runtime's
  // store; same-store uncertain work must still block.
  const fakeContext = () => {
    const state = { closed: false }
    return { state, pages: () => [],
      newPage: async () => { throw new Error("no page") },
      close: async () => { state.closed = true } }
  }
  const scenario = async (sameStore) => {
    const rootA = await mkdtemp(join(tmpdir(), "maxrouter-duck418-race-a-"))
    const rootB = await mkdtemp(join(tmpdir(), "maxrouter-duck418-race-b-"))
    const storeA = new CheckpointStore({ root: rootA })
    const storeB = sameStore ? storeA : new CheckpointStore({ root: rootB })
    const profile1 = randomUUID(), profile2 = randomUUID()
    await storeA.create({ siteId: "duckai", profileId: profile1,
      modelId: "model-x", phase: "dispatched-uncertain", messageKeys: [] })
    const r1 = new BrowserRuntime("duckai", {})
    r1.checkpointStore = storeA
    const ctx1 = fakeContext()
    r1.contexts.set(profile1, ctx1)
    const r2 = new BrowserRuntime("duckai", {})
    r2.checkpointStore = storeB
    const ctx2 = fakeContext()
    r2.contexts.set(profile2, ctx2)
    try {
      r1.oneBrowserWindows() // kicks the background refresh vs storeA
      const outcome = await r2.context(profile2).then(
        (got) => ({ got, ctx2 }), (error) => ({ error, ctx2 }))
      return { ...outcome, ctx1Closed: ctx1.state.closed }
    } finally { await r2.dispose(); await r1.dispose() }
  }
  const other = await scenario(false)
  expect(other.error).toBeUndefined()
  expect(other.got).toBe(other.ctx2)
  expect(other.ctx1Closed).toBe(true)
  const same = await scenario(true)
  expect(same.got).toBeUndefined()
  expect(same.error?.message).toContain("ONE_BROWSER_SWITCH_BLOCKED")
  expect(same.ctx1Closed).toBe(false)
})
