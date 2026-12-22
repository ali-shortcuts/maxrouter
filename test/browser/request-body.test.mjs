import { test, expect } from "bun:test"
import { readBridgeBody, MAX_BRIDGE_BODY_BYTES as LIMIT } from "../../src/browser/request-body.mjs"
import { defineBrowserProvider } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
const url = "https://multiverse-browser.invalid/v1/chat/completions"
const requestFor = (stream) => new Request(url, { method: "POST", body: stream, duplex: "half" })

test("local bridge body limit counts UTF-8 bytes, not JavaScript characters", async () => {
  expect(await readBridgeBody(null, "x".repeat(LIMIT))).toHaveLength(LIMIT)
  await expect(readBridgeBody(null, "x".repeat(LIMIT + 1))).rejects.toThrow("INVALID_MESSAGES")
  const multibyte = "\u0622".repeat(LIMIT / 2 + 1)
  expect(multibyte.length).toBeLessThan(LIMIT)
  await expect(readBridgeBody(null, multibyte)).rejects.toThrow("INVALID_MESSAGES")
  expect(await readBridgeBody(null, new Uint8Array([123, 125]))).toBe("{}")
})

test("Request stream decoding preserves UTF-8 characters split across chunks", async () => {
  const text = JSON.stringify({ messages: [{ role: "user", content: "\u0633\u0644\u0627\u0645 🌍" }] })
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  const request = requestFor(new ReadableStream({ pull(controller) {
    if (offset < bytes.length) controller.enqueue(bytes.slice(offset, ++offset))
    else controller.close()
  } }))
  expect(await readBridgeBody(request)).toBe(text)
  expect(request.body.locked).toBe(false)
})

test("oversized Request stream is cancelled at the bound instead of reading the entire body", async () => {
  let cancelled = false, pulls = 0
  const request = requestFor(new ReadableStream({ pull(controller) {
    pulls++
    // Finite safety ceiling even if the reader's overflow guard regresses.
    if (pulls <= 16) controller.enqueue(new Uint8Array(524_288))
    else controller.close()
  }, cancel() { cancelled = true } }))
  await expect(readBridgeBody(request)).rejects.toThrow("INVALID_MESSAGES")
  expect(cancelled).toBe(true)
  expect(pulls).toBeLessThanOrEqual(6) // includes bounded stream prefetch
  expect(request.body.locked).toBe(false)
})

test("abort cancels a pending Request body read without a browser operation", async () => {
  const abort = new AbortController()
  let cancelled = false
  const request = requestFor(new ReadableStream({ cancel() { cancelled = true } }))
  const reading = readBridgeBody(request, undefined, abort.signal)
  abort.abort()
  await expect(reading).rejects.toHaveProperty("name", "AbortError")
  expect(cancelled).toBe(true)
  expect(request.body.locked).toBe(false)
})

test("oversized local SDK bodies return a safe 400 before chatTurn is called", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  let calls = 0
  BrowserRuntime.prototype.chatTurn = async () => { calls++; throw new Error("must-not-dispatch") }
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    const body = JSON.stringify({ model: "current", messages: [{ role: "user", content: "\u0622".repeat(1_100_000) }] })
    const first = await loader.fetch(url, { method: "POST", body })
    expect(first.status).toBe(400)
    expect((await first.json()).error.code).toBe("INVALID_MESSAGES")
    const second = await loader.fetch(new Request(url, { method: "POST", body }))
    expect(second.status).toBe(400)
    expect((await second.json()).error.code).toBe("INVALID_MESSAGES")
    expect(calls).toBe(0)
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks.dispose()
  }
})

test("provider errors carry precise next-step guidance per code", async () => {
  const original = BrowserRuntime.prototype.chatTurn
  BrowserRuntime.prototype.chatTurn = async () => { throw new Error("BROWSER_TURN_UNCERTAIN") }
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    const response = await loader.fetch(url, { method: "POST", body: JSON.stringify({ model: "current", messages: [{ role: "user", content: "hi" }] }) })
    const payload = await response.json()
    expect(payload.error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(payload.error.message).toContain("will not be replayed")
    expect(payload.error.message).toContain("no automatic retry was sent")
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks.dispose()
  }
})

test("launch/profile failures carry plain next-step guidance and leak no raw detail", async () => {
  const cases = [
    ["BROWSER_LAUNCH_FAILED", [
      "install Google Chrome", '"channel": "msedge"',
      "close any other MaxRouter browser window", "doctor"]],
    ["BROWSER_PROFILE_UNAVAILABLE", [
      "close any other MaxRouter browser window", "profile",
      "read and write"]]
  ]
  const original = BrowserRuntime.prototype.chatTurn
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    for (const [code, phrases] of cases) {
      BrowserRuntime.prototype.chatTurn = async () => {
        throw new Error(`${code}: /private/path secret`)
      }
      const response = await loader.fetch(url, { method: "POST", body: JSON.stringify({ model: "current", messages: [{ role: "user", content: "hi" }] }) })
      const payload = await response.json()
      expect(payload.error.code).toBe(code)
      for (const phrase of phrases)
        expect(payload.error.message.toLowerCase()).toContain(phrase.toLowerCase())
      expect(payload.error.message).not.toContain("/private/path")
      expect(payload.error.message).not.toContain("secret")
    }
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks.dispose()
  }
})
