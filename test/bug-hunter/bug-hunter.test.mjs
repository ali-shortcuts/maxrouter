// Bug-hunter layer: adversarial invariant/property tests over every parser
// and validator on the host path. Deterministic (fixed seed), bounded and
// fast; runs inside `npm test`. Any regression fails loudly here first.
// No website traffic, no real cookies: synthetic markers only, and every
// rejection must prove it never echoes the marker back.
import { test, expect } from "bun:test"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById, SITES, selectorMap, mergeSelectorMaps } from "../../src/browser/sites.mjs"
import { transcriptOf } from "../../src/browser/ui.mjs"
import { messageKeys, conversationScope, validConversationKey, ConversationPool } from "../../src/browser/conversations.mjs"
import { safeFailure, responseFor, defineBrowserProvider } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

// mulberry32: tiny deterministic PRNG; same seed -> same battery everywhere.
function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const MARKER = "SECRET-MARKER-9f3c"
const pick = (rand, list) => list[Math.floor(rand() * list.length)]

test("bug-hunter: cookie parser never echoes input and always codes rejections", () => {
  const rand = rng(0xc001e)
  const fragments = ["session=", MARKER, ";", "=", "Domain=", "google.com", "arena.ai", "{", "}", "[", "]",
    "\"name\"", "\"value\"", "\"domain\"", "Expires=", "Max-Age=", "-1", "9999999999999", "Secure", "HttpOnly",
    "SameSite=None", "__Host-x=", "\n", " ", "a".repeat(9000), "partitioned", "true", "null", "0"]
  for (const site of SITES) {
    for (let i = 0; i < 300; i++) {
      const text = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => pick(rand, fragments)).join(pick(rand, ["", "; ", "\n"]))
      // Capture first, assert after: an assertion failure inside the try
      // would be caught as if it were a parser rejection, masking the
      // real bug and echoing the marker in the failure text. Boolean
      // assertions likewise keep row values out of failure output.
      let rows, error
      try { rows = parseSiteCookies(text, site) } catch (caught) { error = caught }
      if (error) {
        expect(error.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
        expect(error.message).not.toContain(MARKER)
        expect(typeof error.rule).toBe("string")
      } else {
        // Accepted rows must satisfy every invariant, whatever the input was.
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.length).toBeLessThanOrEqual(100)
        for (const row of rows) {
          expect(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(row.name)).toBe(true)
          expect(row.value.length).toBeGreaterThan(0)
          expect(/[\x00-\x20\x7f;]/.test(row.value)).toBe(false)
          const domain = (row.domain || new URL(row.url).hostname).replace(/^\./, "")
          expect(domain === "google.com" || domain.endsWith(".google.com")).toBe(false)
          if (row.expires !== undefined) expect(row.expires).toBeGreaterThan(Date.now() / 1000)
        }
      }
    }
  }
})

test("bug-hunter: mutated valid cookie JSON either validates fully or codes the rejection", () => {
  const rand = rng(0xbeef)
  const site = siteById("arena")
  const valid = JSON.stringify([{ name: "session", value: MARKER, domain: "arena.ai", path: "/", secure: true, sameSite: "Lax" }])
  for (let i = 0; i < 500; i++) {
    const chars = [...valid]
    const mutations = 1 + Math.floor(rand() * 3)
    for (let m = 0; m < mutations; m++) {
      const at = Math.floor(rand() * chars.length)
      chars[at] = pick(rand, [..."{}[]\",:0123456789truefalsn ._-"])
    }
    let rows, error
    try { rows = parseSiteCookies(chars.join(""), site) } catch (caught) { error = caught }
    if (error) {
      expect(error.message).toMatch(/^COOKIE_IMPORT_[A-Z_]+$/)
      expect(error.message).not.toContain(MARKER)
      expect(typeof error.rule).toBe("string")
    } else {
      for (const row of rows) expect((row.domain || new URL(row.url).hostname).replace(/^\./, "")).toBe("arena.ai")
    }
  }
})

test("bug-hunter: transcript validation invariants over random message shapes", () => {
  const rand = rng(0x7a11)
  const roles = ["system", "developer", "user", "assistant", "tool", "function", "", null, 7]
  const contents = ["hello", "", "  ", MARKER, [{ type: "text", text: "hi" }], [{ type: "image_url", image_url: {} }],
    null, 42, ["x"], [{ type: "text" }], "x".repeat(130_000)]
  for (let i = 0; i < 800; i++) {
    const messages = Array.from({ length: Math.floor(rand() * 5) }, () => ({
      role: pick(rand, roles), content: pick(rand, contents),
      ...(rand() < 0.1 ? { tool_calls: [{ id: "1" }] } : {})
    }))
    try {
      const prompt = transcriptOf(messages)
      expect(messages.at(-1).role).toBe("user")
      expect(prompt).toContain("USER:")
      const keys = messageKeys(messages)
      expect(keys).toHaveLength(messages.length)
      for (const key of keys) expect(key).toMatch(/^[a-f0-9]{64}$/)
    } catch (error) {
      expect(error.message.split(":")[0]).toMatch(/^(INVALID_MESSAGES|BROWSER_TEXT_ONLY|BROWSER_TRANSCRIPT_TOO_LARGE|BROWSER_USER_TURN_REQUIRED|BROWSER_TOOL_HISTORY_INVALID)$/)
      expect(error.message).not.toContain(MARKER)
    }
  }
})

test("bug-hunter: conversation scope and keys reject every malformed identity", () => {
  const rand = rng(0x5c09e)
  const values = [undefined, null, "", "ok-session", "conv-123", "a".repeat(257), "has space", "semi;colon",
    MARKER, 42, {}, [], "a".repeat(64), "f".repeat(64)]
  for (let i = 0; i < 500; i++) {
    const headers = new Headers()
    const a = pick(rand, values), b = pick(rand, values), agent = pick(rand, values)
    if (typeof a === "string") headers.set("x-multiverse-conversation-id", a)
    if (typeof agent === "string") headers.set("x-multiverse-agent-scope", agent)
    try {
      const scope = conversationScope(headers, { conversation_id: b })
      if (scope.key !== null) expect(validConversationKey(scope.key)).toBe(true)
      if (scope.agent) expect(scope.agent).toMatch(/^[a-f0-9]{64}$/)
    } catch (error) {
      expect(error.message).toBe("BROWSER_INVALID_CONVERSATION")
      expect(error.message).not.toContain(MARKER)
    }
  }
})

test("bug-hunter: error mapping is a closed code set and never leaks raw text", () => {
  const rand = rng(0xe2202)
  const shapes = [null, undefined, "boom", 42, {}, new Error(MARKER), new Error(`BROWSER_SITE_ERROR: ${MARKER}`),
    Object.assign(new Error("x"), { name: "AbortError" }), Object.assign(new Error("x"), { name: "TimeoutError" }),
    new Error("BROWSER_MADE_UP_CODE"), { message: MARKER }]
  for (let i = 0; i < 300; i++) {
    const code = safeFailure(pick(rand, shapes))
    expect(code).toMatch(/^[A-Z][A-Z0-9_]+$/)
    expect(code).not.toContain(MARKER)
  }
})

test("bug-hunter: options validation accepts only bounded known shapes", () => {
  const rand = rng(0x09a10)
  const values = [undefined, null, 0, -1, 1, 1000, 600_000, 10 ** 12, "chrome", "bogus", true, {}, [], MARKER, 1.5]
  const keys = ["channel", "timeoutMs", "maxConversations", "conversationIdleMs", "executablePath", "headless", "selectors", "apiKey", "baseURL"]
  for (let i = 0; i < 600; i++) {
    const options = {}
    for (let k = 0; k < 3; k++) options[pick(rand, keys)] = pick(rand, values)
    try { validateOptions(options) } catch (error) {
      expect(error.message.split(":")[0]).toMatch(/^[A-Z][A-Z0-9_]+$/)
      expect(error.message).not.toContain(MARKER)
    }
  }
})

test("bug-hunter: selector-map merge never invents a picker or drops fail-closed fields", () => {
  const rand = rng(0x5e1ec)
  const fields = ["composer", "send", "newChat", "assistant", "busy", "error", "done",
    "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute", "bogus"]
  for (const site of SITES) {
    for (let i = 0; i < 100; i++) {
      const custom = {}
      for (const field of fields) if (rand() < 0.3) custom[field] = pick(rand, ["#x", "", null, 7, MARKER])
      try {
        const merged = mergeSelectorMaps({}, custom)
        const map = selectorMap(site, merged)
        // A picker is native XOR custom-complete, never a fabricated mix.
        if (map.modelSelect) expect(map.modelTrigger).toBeUndefined()
      } catch (error) {
        expect(error.message.split(":")[0]).toMatch(/^[A-Z][A-Z0-9_]+$/)
      }
    }
  }
})

test("bug-hunter: pool invariants hold under random create/complete/retire sequences", async () => {
  const rand = rng(0x9001)
  const page = () => ({ isClosed: () => false, close: async () => {} })
  const pool = new ConversationPool({ maximum: 4, sharedPage: true })
  const shared = page()
  for (let i = 0; i < 400; i++) {
    const key = rand() < 0.5 ? null : `host-${Math.floor(rand() * 8)}`
    try {
      const entry = await pool.create(shared, { key, agent: "", model: "m" })
      if (rand() < 0.7) pool.complete(entry, messageKeys([{ role: "user", content: `q${i}` }]), "a")
      if (rand() < 0.4) await pool.retire(entry)
    } catch (error) {
      expect(error.message.split(":")[0]).toMatch(/^BROWSER_[A-Z_]+$/)
    }
    expect(pool.entries.size).toBeLessThanOrEqual(4)
    expect(pool.closedRequests.size).toBeLessThanOrEqual(1024)
    expect(pool.uncertain.size).toBeLessThanOrEqual(1024)
  }
})

test("bug-hunter: response shaping contract, streaming and non-streaming", async () => {
  const plain = await responseFor("answer", "model-x", false, "conv-1").json()
  expect(plain.object).toBe("chat.completion")
  expect(plain.choices[0].message).toEqual({ role: "assistant", content: "answer" })
  expect(plain.choices[0].finish_reason).toBe("stop")
  expect(plain.usage).toBeUndefined() // never invent token usage
  expect(plain.conversation_id).toBe("conv-1")
  const streamed = await responseFor("answer", "model-x", true, "conv-1").text()
  const lines = streamed.trim().split("\n\n")
  expect(lines.at(-1)).toBe("data: [DONE]")
  const first = JSON.parse(lines[0].slice(6))
  expect(first.choices[0].delta.content).toBe("answer")
  expect(JSON.parse(lines[1].slice(6)).choices[0].finish_reason).toBe("stop")

  const toolCall = {
    id: "call_read_file_1",
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) }
  }
  const toolPlain = await responseFor("", "model-x", false, "conv-1", toolCall).json()
  expect(toolPlain.choices[0].message).toEqual({ role: "assistant", content: null, tool_calls: [toolCall] })
  expect(toolPlain.choices[0].finish_reason).toBe("tool_calls")
  const toolStream = await responseFor("", "model-x", true, "conv-1", toolCall).text()
  const toolLines = toolStream.trim().split("\n\n")
  const toolDelta = JSON.parse(toolLines[0].slice(6))
  expect(toolDelta.choices[0].delta.tool_calls).toEqual([{ index: 0, ...toolCall }])
  expect(JSON.parse(toolLines[1].slice(6)).choices[0].finish_reason).toBe("tool_calls")
  expect(toolLines.at(-1)).toBe("data: [DONE]")
})
