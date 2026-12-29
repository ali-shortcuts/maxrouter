import { test, expect } from "bun:test"
import { parseSiteCookies } from "../src/browser/cookies.mjs"
import {
  classifySiteToolResponse, normalizeToolRequest,
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE, LEGACY_TOOL_CALL_CLOSE
} from "../src/browser/tool-calls.mjs"
import {
  classifyModelLabel, classifyCatalogueRow, createModelIdentity,
  validateModelIdentity, isLockedMarkerText
} from "../src/browser/model-identity.mjs"
import {
  sanitizeBugEvent, classifyBugCode, safeBugModelLabel
} from "../src/browser/bug-monitor.mjs"
import { conversationScope } from "../src/browser/conversations.mjs"
import { browserChatRequest } from "../integrations/deepseek-harness/bridge.ts"

// Independent second-pass fuzz/mutation lane: deterministic seeded
// mutation of valid seeds across cookie, marker/tool, model-identity,
// monitor and request-shape surfaces. Invariants only (fail closed,
// coded errors, no canary leak, exact-envelope execution); the seed
// is fixed so a failure reproduces byte-for-byte.
let seed = 0x5eed
function rnd() {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
  return ((t ^ t >>> 14) >>> 0) / 4294967296
}
const ri = (n) => Math.floor(rnd() * n)
const pick = (a) => a[ri(a.length)]
const CANARY = "CANARYSECRET9f8e7d6c"
const CHARS = "abcXYZ019-_=;.:/@#%+ \t\n\"'\\[]{}(),<>|~\u0000\u001f\u007f\u200b\ufeff\u202e\u00a0é"
function mutate(s) {
  const a = [...s]
  for (let k = 0, ops = 1 + ri(3); k < ops && a.length; k++) {
    const op = ri(5), i = ri(a.length)
    if (op === 0) a.splice(i, 1)
    else if (op === 1) a.splice(i, 0, CHARS[ri(CHARS.length)])
    else if (op === 2) a[i] = CHARS[ri(CHARS.length)]
    else if (op === 3) a.splice(i, 0, a[i])
    else a.length = ri(a.length + 1)
  }
  return a.join("")
}

test("fuzz cookies: coded errors only, accepted rows own-site Secure, no canary in errors", () => {
  const sites = [
    { id: "duckai", url: "https://duck.ai/", anonymous: true },
    { id: "infinall", url: "https://app.infinall.ai/", anonymous: false,
      cookieDomains: ["app.infinall.ai", "infinall.ai"] },
    { id: "deepseek", url: "https://chat.deepseek.com/", anonymous: false,
      cookieDomains: ["chat.deepseek.com", "deepseek.com"] }
  ]
  const now = 1800000000
  const seeds = [
    `session=${CANARY}`, `a=1; b=2`,
    `sess=${CANARY}; Domain=.duck.ai; Path=/; Secure; HttpOnly; SameSite=Lax`,
    `Set-Cookie: sess=${CANARY}; Domain=duck.ai; Max-Age=3600; Secure`,
    JSON.stringify([{ name: "sess", value: CANARY, domain: ".duck.ai",
      path: "/", secure: true, expires: now + 86400 }]),
    `.duck.ai\tTRUE\t/\tTRUE\t${now + 86400}\tsess\t${CANARY}`,
    `__Host-sess=${CANARY}; Path=/; Secure`, "aaa.bbb.ccc"
  ]
  let ok = 0, err = 0
  for (let i = 0; i < 2000; i++) {
    const site = pick(sites)
    const input = rnd() < 0.1 ? pick(seeds) : mutate(pick(seeds))
    const host = new URL(site.url).hostname
    const labels = host.split(".")
    const parent = labels.length > 2 ? labels.slice(1).join(".") : null
    try {
      const rows = parseSiteCookies(input, site, now)
      ok++
      expect(rows.length).toBeLessThanOrEqual(100)
      expect(JSON.stringify(parseSiteCookies(input, site, now)))
        .toBe(JSON.stringify(rows))
      for (const row of rows) {
        expect(row.secure).toBe(true)
        expect(row.value).not.toMatch(/[\x00-\x20\x7f;]/)
        expect(["Strict", "Lax", "None"]).toContain(row.sameSite)
        const domain = row.url ? new URL(row.url).hostname
          : row.domain.replace(/^\./, "")
        expect(domain === "google.com" || domain.endsWith(".google.com"))
          .toBe(false)
        expect(domain === host || domain.endsWith(`.${host}`)
          || domain === parent
          || (site.cookieDomains || []).includes(domain)).toBe(true)
        if (row.expires !== undefined) {
          expect(row.expires).toBeGreaterThan(now)
          expect(row.expires).toBeLessThanOrEqual(now + 10 * 365 * 86400 + 2)
        }
      }
    } catch (error) {
      err++
      expect(error.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
      expect(typeof error.rule).toBe("string")
      expect(error.message + error.rule).not.toContain(CANARY)
    }
  }
  expect(ok).toBeGreaterThan(100)
  expect(err).toBeGreaterThan(100)
})

test("fuzz tool marker: execution only from one exact envelope, policy flips fail closed", () => {
  const policy = normalizeToolRequest({ tools: [{ type: "function",
    function: { name: "read", parameters: { type: "object",
      properties: { path: { type: "string" } }, required: ["path"],
      additionalProperties: false } } }] })
  const body = JSON.stringify({ name: "read", arguments: { path: "a.txt" } })
  const seeds = [
    `${TOOL_CALL_OPEN}${body}${TOOL_CALL_CLOSE}`,
    `${TOOL_CALL_OPEN}${body}${LEGACY_TOOL_CALL_CLOSE}`,
    "hello", "```\n" + TOOL_CALL_OPEN + body + TOOL_CALL_CLOSE + "\n```",
    `${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"a","path":"b"}}${TOOL_CALL_CLOSE}`,
    `${TOOL_CALL_OPEN}[${body},${body}]${TOOL_CALL_CLOSE}`
  ]
  let calls = 0
  for (let i = 0; i < 2000; i++) {
    const input = rnd() < 0.15 ? pick(seeds) : mutate(pick(seeds))
    const classified = classifySiteToolResponse(input, policy)
    expect(["text", "tool-call", "repair"]).toContain(classified.kind)
    if (classified.kind === "tool-call") {
      calls++
      const trimmed = input.trim()
      expect(trimmed.startsWith(TOOL_CALL_OPEN)
        && trimmed.endsWith(TOOL_CALL_CLOSE)).toBe(true)
      expect(classified.toolCall.function.name).toBe("read")
      const args = JSON.parse(classified.toolCall.function.arguments)
      expect(typeof args.path).toBe("string")
      expect(args.path).not.toBe("<path>")
    }
    // Guard flips: required never returns prose, disabled never calls,
    // a forced other tool never passes this call.
    expect(classifySiteToolResponse(input,
      { ...policy, required: true }).kind).not.toBe("text")
    expect(classifySiteToolResponse(input,
      { enabled: false, tools: [], required: false, forcedName: null }).kind)
      .not.toBe("tool-call")
    const forced = classifySiteToolResponse(input,
      { ...policy, required: true, forcedName: "write" })
    if (forced.kind === "tool-call")
      expect(forced.toolCall.function.name).toBe("write")
  }
  expect(calls).toBeGreaterThan(10)
  // Mutation survivor pinned: a call array is multiple-calls with its
  // precise code, not a generic malformed envelope.
  const parallel = classifySiteToolResponse(
    `${TOOL_CALL_OPEN}[${body},${body}]${TOOL_CALL_CLOSE}`, policy)
  expect(parallel).toMatchObject({ kind: "repair",
    reason: "multiple-calls", code: "BROWSER_TOOL_CALL_MULTIPLE" })
  const listed = classifySiteToolResponse(
    `${TOOL_CALL_OPEN}{"tool_calls":[${body},${body}]}${TOOL_CALL_CLOSE}`,
    policy)
  expect(listed.reason).toBe("multiple-calls")
})

test("router/locked labels: folded spellings cannot evade classification", () => {
  // Zero-width, fullwidth, snake_case and version-digit spellings
  // render as the router/Auto/-max labels they are.
  for (const label of ["max_router", "Max_Router", "x_router",
    "Rout\u200ber", "ＭａｘＲｏｕｔｅｒ", "MaxRouter2", "FooRouter2",
    "router2"])
    expect(classifyModelLabel({ site: "duckai", name: label }).kind)
      .toBe("router")
  for (const label of ["Auto\u200b", "Ａｕｔｏ", "kimi\u200b-max",
    "auto\ufe0f"])
    expect(classifyModelLabel({ site: "arena", name: label }).kind)
      .toBe("router")
  // Named models stay named (no separator/token disguise present).
  for (const label of ["GPT-5", "Search Pro", "Routerless", "AutoGPT",
    "maximus"])
    expect(classifyModelLabel({ site: "arena", name: label }).kind)
      .toBe("named")
  // A folded router label cannot be minted as a named backend.
  expect(() => createModelIdentity({ site: "arena", mode: "chat",
    modality: "text", value: "v1", name: "Rout\u200ber", kind: "named" }))
    .toThrow("INVALID_MODEL_IDENTITY")
  for (const badge of ["Ｐｒｏ", "pr\u200bo", "Ｕｐｇｒａｄｅ",
    "sign\u200bin", "members\u200bonly"]) {
    expect(isLockedMarkerText(badge)).toBe(true)
    expect(classifyCatalogueRow({ value: "v", name: "M", badge }))
      .not.toBe("selectable")
  }
  expect(classifyCatalogueRow({ value: "v", name: "Search Pro" }))
    .toBe("selectable")
})

test("fuzz model identity: minted identities validate, scope tampering does not", () => {
  let minted = 0
  for (let i = 0; i < 2000; i++) {
    const input = {
      site: pick(["duckai", "arena", "g4f", "deepseek", "gemma"]),
      mode: pick([undefined, "chat", "side-by-side", "battle", "agent"]),
      modality: pick([undefined, "text", "code", "web search", "auto"]),
      provider: pick([undefined, "prov", ""]),
      value: pick(["model-x", "deepseek-chat:search-on+deepthink-off",
        mutate("model-x")]),
      name: pick(["GPT-5", "Auto", "Max Router", mutate("Model X")]),
      kind: pick([undefined, "named", "router"])
    }
    try {
      const identity = createModelIdentity(input)
      minted++
      expect(identity.id).toMatch(/^ui2-[0-9a-f]{32}$/)
      expect(validateModelIdentity(identity)).toBe(true)
      if (identity.kind === "named")
        expect(classifyModelLabel({ site: identity.site,
          name: identity.name, value: identity.value }).kind).toBe("named")
      for (const tampered of [
        { ...identity, site: identity.site === "gemma" ? "duckai" : "gemma" },
        { ...identity, value: identity.value + "x" },
        { ...identity, id: `ui2-${"0".repeat(32)}` }
      ]) expect(validateModelIdentity(tampered)).toBe(false)
    } catch (error) {
      expect(error.message).toMatch(/^INVALID_MODEL_IDENTITY/)
    }
  }
  expect(minted).toBeGreaterThan(100)
})

test("monitor taxonomy: code and error classifiers agree on exact families", () => {
  // Detail-only particles derive cause from classifyBugCode; it must
  // name the same family classifyBugError names, or an uncertain/tool
  // stop reads as unknown/send-the-file.
  const cases = [
    ["BROWSER_TURN_UNCERTAIN", "uncertain"],
    ["BROWSER_AMBIGUOUS_RESPONSE", "uncertain"],
    ["ARENA_SWITCH_UNCERTAIN_TURN", "uncertain"],
    ["MODEL_TEST_SELECTION_UNPROVEN", "uncertain"],
    ["BROWSER_TOOL_CALL_INVALID", "tool"],
    ["BROWSER_TOOL_RESULT_SPILL_REQUIRED", "tool"],
    ["ARENA_SWITCH_PENDING_TOOL_CALL", "tool"],
    ["BROWSER_CONVERSATION_BUSY", "conversation-state"],
    // fabb6f58 (cycle 19 Z4): session capacity is transient with
    // exact session-capacity/restart guidance in both classifiers,
    // never the generic timeout family.
    ["BROWSER_SESSION_CAPACITY", "transient"],
    ["BROWSER_UNSUPPORTED_PARAMETER", "invalid-request"],
    ["EXISTING_BROWSER_SITE_UNSUPPORTED", "discovery"],
    ["INVALID_BROWSER_EXECUTABLE", "launch"],
    ["INVALID_BROWSER_CHANNEL", "launch"]
  ]
  for (const [code, errorClass] of cases)
    expect(classifyBugCode(code).errorClass).toBe(errorClass)
  const uncertain = sanitizeBugEvent({ site: "duckai",
    operation: "chat", stage: "chat-dispatch", outcome: "failed",
    detail: { code: "BROWSER_TURN_UNCERTAIN" } })
  expect(uncertain.detail.cause).toBe("uncertain-dispatch")
  expect(uncertain.detail.nextAction)
    .toBe("do-not-resend-check-site-tab")
  // A letter spliced into a card/phone digit run does not rescue it
  // as a label/button; short model numerals stay labels.
  for (const label of ["4111 1111Z1111 1111", "4111-1111-1111-1111a",
    "41111111Z11111111", "1234567a"])
    expect(safeBugModelLabel(label)).toBeNull()
  for (const label of ["Llama 3.1 405B", "GPT-5", "Claude 3.5 Sonnet"])
    expect(safeBugModelLabel(label)).toBe(label)
})

test("fuzz monitor: canary never lands, retry safety stays coherent", () => {
  const secrets = [CANARY, `Bearer ${CANARY}`, `sk-${CANARY}`,
    `https://evil.example/${CANARY}`, "4111 1111 1111 1111",
    `eyJ${CANARY}.eyJ${CANARY}.sig`, `/home/ali/${CANARY}`]
  for (let i = 0; i < 2000; i++) {
    const secret = pick(secrets)
    const event = sanitizeBugEvent({
      site: pick(["duckai", "arena", "bogus"]),
      operation: pick(["chat", "connect", "bogus"]),
      outcome: pick(["succeeded", "started", "failed", "blocked",
        "uncertain"]),
      stage: pick(["chat-dispatch", mutate(secret)]),
      model: { label: secret, provider: secret, mode: secret },
      error: rnd() < 0.7 ? { code: pick(["BROWSER_TURN_UNCERTAIN",
        "BROWSER_RATE_LIMITED", "BROWSER_TOOL_CALL_INVALID",
        `BROWSER_${CANARY}`]), message: secret, name: CANARY,
        dispatchAttempted: pick([true, false]),
        notDispatched: pick([true, false]) } : undefined,
      retry: { safety: pick(["safe", "manual", "unsafe", "unknown"]),
        dispatched: pick([true, false, undefined]) },
      detail: { buttons: [secret, "Send"], detailRule: mutate(secret),
        guard: { reason: "marker-drift", driftKinds: [secret] } }
    })
    const text = JSON.stringify(event)
    expect(text).not.toContain(CANARY)
    expect(text).not.toContain("4111 1111")
    expect(event.retry.automaticRetry).toBe(false)
    if (event.outcome === "uncertain")
      expect(event.retry.safety).toBe("unsafe")
    if (event.retry.dispatched === true
      && !["succeeded", "started"].includes(event.outcome))
      expect(event.retry.safety).toBe("unsafe")
    if (event.retry.safety === "safe")
      expect(event.retry.dispatched).toBe(false)
  }
})

test("request shapes: DSH mutated shapes fail coded, scope aliases must agree", () => {
  const base = { provider: "maxrouter-duckai",
    model: `ui2-${"a".repeat(32)}`,
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }
  for (const options of [
    { ...base, tools: 42 }, { ...base, tools: "read" },
    { ...base, tools: [null] }, { ...base, tools: [{ name: 42 }] },
    { ...base, messages: null }, { ...base, messages: "hi" },
    { ...base, messages: [null] },
    { ...base, messages: [{ role: "user", content: [null] }] },
    { ...base, messages: [{ role: "user",
      content: [{ type: "text", text: 42 }] }] },
    { ...base, system: 42 }, null, 42, []
  ]) {
    let message = null
    try { browserChatRequest(options) } catch (error) {
      message = error.message
    }
    expect(message).toMatch(/^[A-Z][A-Z0-9_]+$/)
  }
  expect(browserChatRequest(base).messages)
    .toEqual([{ role: "user", content: "hi" }])
  // toolChoice "none" offers no schemas and needs no session for them.
  const none = browserChatRequest({ ...base, toolChoice: "none",
    tools: [{ name: "read", parameters: { type: "object" } }] })
  expect(none.toolChoice).toBe("none")
  expect(none.tools).toBeUndefined()
  // Conversation scope: disagreeing spellings never merge silently.
  for (let i = 0; i < 1000; i++) {
    const values = [undefined, null, "", "abc", "a b", "x".repeat(300),
      "a".repeat(64), 42, "conv-1"]
    const headers = new Map()
    const set = (key, value) => {
      if (value !== undefined) headers.set(key, value)
    }
    set("x-maxrouter-conversation-id", pick(values))
    set("x-multiverse-conversation-id", pick(values))
    set("x-maxrouter-agent-scope", pick(values))
    set("x-multiverse-agent-scope", pick(values))
    const body = { conversation_id: pick(values) }
    try {
      const scope = conversationScope(
        { get: (key) => headers.get(key) ?? null }, body)
      const supplied = [...headers.entries()]
        .filter(([key]) => key === "x-maxrouter-conversation-id")
        .map(([, value]) => value)
        .concat(body.conversation_id)
        .filter((value) => value !== undefined && value !== null)
      expect(new Set(supplied).size).toBeLessThanOrEqual(1)
      if (scope.agent) expect(scope.agent).toMatch(/^[a-f0-9]{64}$/)
    } catch (error) {
      expect(error.message).toBe("BROWSER_INVALID_CONVERSATION")
    }
  }
})
