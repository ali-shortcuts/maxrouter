// Sprint 86 model-identity + catalogue completeness lane.
// Findings: H66-7 (already fixed by H76-5, regression proof),
// R9 (bare Arena scope was tool-eligible), H22-8 (forged catalogue
// scope assessed complete), R12 (placeholder name/value mismatch
// minted/listed silently), B31 (native-host decoder quadratic on
// small chunks).
import { describe, test, expect } from "bun:test"
import {
  arenaToolClaimEligible, assessCatalogueCompleteness,
  classifyCatalogueRow, createModelIdentity, stripCapabilitySuffix
} from "../../src/browser/model-identity.mjs"
import {
  NativeMessageDecoder, encodeNativeMessage
} from "../../src/browser/existing-browser.mjs"

const arena = { site: "arena", mode: "chat", modality: "text" }
const rows = [{ value: "a", name: "Alpha" }, { value: "b", name: "Beta" }]
const codes = (result) => result.reasons.map((reason) => reason.code)

describe("R9 arena tool eligibility needs positive named evidence", () => {
  test("bare scope with no kind/label evidence is ineligible", () => {
    expect(arenaToolClaimEligible({ ...arena })).toBe(false)
    expect(arenaToolClaimEligible({ ...arena, name: "" })).toBe(false)
    expect(arenaToolClaimEligible({ ...arena, name: "  ", value: "" }))
      .toBe(false)
    expect(arenaToolClaimEligible({ ...arena, kind: undefined }))
      .toBe(false)
  })
  test("placeholder, surface and malformed evidence fail closed", () => {
    for (const evidence of [
      { name: "Select a model" }, { name: "Loading" },
      { kind: "named", name: "Select a model" },
      { kind: "named", value: "Battle" },
      { kind: "named", name: "Side-by-Side" },
      { kind: "named", name: "Alpha", router: 1 },
      { kind: "named", name: "Alpha", orchestratorChosen: "false" },
      { kind: "named", name: 42 },
      { kind: "named", name: "Alpha", label: { text: "Auto" } }
    ]) expect(arenaToolClaimEligible({ ...arena, ...evidence }),
      JSON.stringify(evidence)).toBe(false)
  })
  test("kind claim alone and named labels stay eligible", () => {
    // Provider face strips name/value after deriving kind.
    expect(arenaToolClaimEligible({ ...arena, kind: "named" })).toBe(true)
    expect(arenaToolClaimEligible({ ...arena, name: "Alpha" })).toBe(true)
    expect(arenaToolClaimEligible({ ...arena, value: "opaque-1" }))
      .toBe(true)
    expect(arenaToolClaimEligible({ ...arena, kind: "named",
      name: "Alpha", router: false })).toBe(true)
    expect(arenaToolClaimEligible({ ...arena, kind: "named",
      name: "MaxRouter" })).toBe(false)
  })
})

describe("H22-8 forged catalogue scope never assesses complete", () => {
  test("forged input scope is invalid-input even when parsed repeats it", () => {
    for (const scope of [
      { site: "evil" }, { site: 123 }, { site: "arena", siteId: "duckai" },
      { site: "arena", mode: "battle", modality: "text" },
      { site: "arena", mode: "agent", modality: "auto" },
      { site: "arena", mode: "side by side", modality: "code" },
      { site: "duckai", mode: "code" },
      { site: "duckai", provider: "evil" },
      { site: "gemma", modality: "image" },
      { site: "deepseek", mode: "chat", modality: "text" },
      { mode: "chat" }, { modality: "text" }, { provider: "evil" }
    ]) {
      const result = assessCatalogueCompleteness({ ...scope,
        rawRows: rows,
        parsedRows: rows.map((row) => ({ ...row, ...scope })),
        secondReadRows: rows })
      expect(result.complete, JSON.stringify(scope)).toBe(false)
      expect(codes(result)).toContain("invalid-input")
    }
  })
  test("raw rows rendered in another or a forged section do not prove it", () => {
    const foreign = assessCatalogueCompleteness({ ...arena,
      rawRows: rows.map((row) => ({ ...row, site: "deepseek" })),
      parsedRows: rows, secondReadRows: rows })
    expect(foreign.complete).toBe(false)
    expect(codes(foreign)).toContain("invalid-input")
    const forged = assessCatalogueCompleteness({ site: "arena",
      rawRows: rows.map((row) => ({ ...row, mode: "battle" })),
      parsedRows: rows, secondReadRows: rows })
    expect(forged.complete).toBe(false)
    expect(codes(forged)).toContain("invalid-input")
  })
  test("real partial and full scopes stay complete", () => {
    for (const scope of [
      {}, { site: "arena" }, { ...arena },
      { site: "arena", mode: "side by side", modality: "text" },
      { site: "duckai" }, { site: "g4f", provider: "p" },
      { siteId: "arena", mode: "Chat", modality: "Text" }
    ]) {
      const result = assessCatalogueCompleteness({ ...scope,
        rawRows: rows, parsedRows: rows, secondReadRows: rows })
      expect(result.complete, JSON.stringify(scope)).toBe(true)
    }
    // Parsed rows repeating the real scope match it.
    const scoped = assessCatalogueCompleteness({ ...arena,
      rawRows: rows,
      parsedRows: rows.map((row) => ({ ...row, ...arena })),
      secondReadRows: rows })
    expect(scoped.complete).toBe(true)
  })
})

describe("R12 placeholder name/value mismatch refuses", () => {
  test("minting refuses placeholder evidence in any label field or value", () => {
    for (const input of [
      { ...arena, value: "gpt-5", name: "Select a model" },
      { ...arena, value: "Select a model", name: "GPT-5" },
      { ...arena, value: "gpt-5", name: "GPT-5", label: "Loading" },
      { ...arena, value: "gpt-5", name: "GPT-5", fullName: "Unknown" },
      { site: "duckai", value: "loading", name: "Loading" }
    ]) expect(() => createModelIdentity(input),
      JSON.stringify(input)).toThrow(/INVALID_MODEL_IDENTITY.*placeholder/)
  })
  test("opaque value beside a real display name still mints", () => {
    const identity = createModelIdentity({ ...arena,
      value: "opaque-1", name: "Alpha" })
    expect(identity).toMatchObject({ value: "opaque-1", name: "Alpha",
      kind: "named" })
  })
  test("placeholder catalogue rows are invalid, never selectable/complete", () => {
    expect(classifyCatalogueRow(
      { value: "Select a model", name: "Select a model" })).toBe("invalid")
    expect(classifyCatalogueRow(
      { value: "a", name: "Loading..." })).toBe("invalid")
    // A disabled placeholder option stays ordinary disabled evidence.
    expect(classifyCatalogueRow(
      { value: "", name: "Pick a model", disabled: true })).toBe("disabled")
    const placeholder = [{ value: "Select a model", name: "Select a model" }]
    const result = assessCatalogueCompleteness({ site: "arena",
      rawRows: placeholder, parsedRows: placeholder,
      secondReadRows: placeholder })
    expect(result.complete).toBe(false)
    expect(codes(result)).toContain("skipped-invalid-rows")
  })
})

describe("H66-7 stacked capability suffixes strip in bounded time", () => {
  test("hostile stacked labels strip correctly without quadratic blowup", () => {
    const started = performance.now()
    expect(stripCapabilitySuffix("Model" + " · untested".repeat(5000)))
      .toBe("Model")
    expect(stripCapabilitySuffix(" · untested".repeat(5000))).toBe("")
    expect(stripCapabilitySuffix(
      "Auto" + " · tool marker proven (L4)".repeat(2000))).toBe("Auto")
    // Generous bound: the pre-H76-5 regex loop took tens of seconds
    // on this shape; the linear tail scan is well under a second.
    expect(performance.now() - started).toBeLessThan(5000)
  })
})

describe("B31 native-host decoder is linear on small chunks", () => {
  test("a large frame in 1-byte chunks decodes fast and exact", () => {
    const payload = encodeNativeMessage({ data: "x".repeat(200000) })
    const decoder = new NativeMessageDecoder()
    const started = performance.now()
    let messages = []
    for (let i = 0; i < payload.length; i++)
      messages = decoder.push(payload.subarray(i, i + 1))
    expect(messages).toEqual([{ data: "x".repeat(200000) }])
    // The quadratic concat took ~15 s here; chunk queueing is <1 s.
    expect(performance.now() - started).toBeLessThan(5000)
  })
  test("split headers, batched frames and error semantics are preserved", () => {
    const first = encodeNativeMessage({ type: "ping", requestId: "r1" })
    const second = encodeNativeMessage({ type: "pong", requestId: "r2" })
    const decoder = new NativeMessageDecoder()
    expect(decoder.push(first.subarray(0, 2))).toEqual([])
    expect(decoder.push(Buffer.concat(
      [first.subarray(2), second.subarray(0, 3)])))
      .toEqual([{ type: "ping", requestId: "r1" }])
    expect(decoder.push(second.subarray(3)))
      .toEqual([{ type: "pong", requestId: "r2" }])
    expect(decoder.push(Buffer.alloc(0))).toEqual([])
    const zero = Buffer.alloc(4)
    expect(() => new NativeMessageDecoder().push(zero))
      .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
    const junk = Buffer.from("not json", "utf8")
    const header = Buffer.alloc(4)
    header.writeUInt32LE(junk.length)
    const bad = new NativeMessageDecoder()
    expect(() => bad.push(Buffer.concat([header, junk])))
      .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
    // Malformed frame stays queued and re-refuses, never resyncs.
    expect(() => bad.push(Buffer.alloc(0)))
      .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
    const oversized = Buffer.alloc(4)
    oversized.writeUInt32LE(0xffffffff)
    expect(() => new NativeMessageDecoder().push(oversized))
      .toThrow(/EXISTING_BROWSER_MESSAGE_TOO_LARGE/)
  })
})
