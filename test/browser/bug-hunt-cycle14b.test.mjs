// Bug hunt cycle 14 lane B:
// G13: a scopeless catalogue id "__proto__" was assigned into a
// plain records object, so it became the records prototype instead
// of an own key: the row vanished from keys/JSON and its fields
// (name, tool_call, ...) were inherited by every other lookup.
// "constructor"/"prototype" lookups likewise resolved through
// Object.prototype when the row was absent. Records are now a
// null-prototype map, so such ids are ordinary keys.
// G15: the near-marker regex let adjacent zero-width quantifiers
// partition one long zero-width run, so "[" plus 50k zero-width
// characters took seconds of backtracking on untrusted answer
// text. The deterministic hand scanner matches the same spans in
// linear time; detection semantics for normal drift are unchanged.
import { describe, expect, test } from "bun:test"
import { modelRecords } from "../../src/browser/provider.mjs"
import {
  classifySiteToolResponse, detectDriftedMarkerEnvelope
} from "../../src/browser/tool-calls.mjs"

const row = (id, name) => ({ id, name })
const rowsOf = (...rows) =>
  new Map(rows.map((entry, index) => [`k${index}`, entry]))

describe("cycle14b G13 prototype-shaped model ids", () => {
  test("__proto__/constructor/prototype are ordinary own keys", () => {
    const records = modelRecords(rowsOf(
      row("__proto__", "Proto Model"),
      row("constructor", "Ctor Model"),
      row("prototype", "Prototype Model"),
      row("normal-model", "Normal Model")), "duckai")
    expect(Object.getPrototypeOf(records)).toBeNull()
    expect(Object.keys(records).sort()).toEqual(
      ["__proto__", "constructor", "normal-model", "prototype"])
    expect(Object.hasOwn(records, "__proto__")).toBe(true)
    expect(records["__proto__"].name).toBe("Proto Model")
    expect(records["__proto__"].id).toBe("__proto__")
    expect(records.constructor.name).toBe("Ctor Model")
    expect(records.prototype.name).toBe("Prototype Model")
    expect(records["normal-model"].name).toBe("Normal Model")
    // No record fields leak through a polluted prototype.
    expect(records.name).toBeUndefined()
    expect(records.tool_call).toBeUndefined()
    // The row survives JSON serialization as a real key.
    const roundTripped = JSON.parse(JSON.stringify(records))
    expect(Object.hasOwn(roundTripped, "__proto__")).toBe(true)
    expect(roundTripped["__proto__"].name).toBe("Proto Model")
    expect({}.name).toBeUndefined()
  })

  test("absent prototype-shaped ids do not resolve via Object.prototype", () => {
    const records = modelRecords(
      rowsOf(row("normal-model", "Normal Model")), "duckai")
    expect(records["__proto__"]).toBeUndefined()
    expect(records.constructor).toBeUndefined()
    expect(records.prototype).toBeUndefined()
    expect(records.toString).toBeUndefined()
  })

  test("conflicting __proto__ duplicates drop the id, exact ones dedupe", () => {
    const conflict = modelRecords(rowsOf(
      row("__proto__", "Proto Model"),
      row("__proto__", "Other Model"),
      row("normal-model", "Normal Model")), "duckai")
    expect(Object.hasOwn(conflict, "__proto__")).toBe(false)
    expect(Object.keys(conflict)).toEqual(["normal-model"])
    expect(conflict.name).toBeUndefined()
    const exact = modelRecords(rowsOf(
      row("__proto__", "Proto Model"),
      row("__proto__", "Proto Model")), "duckai")
    expect(Object.keys(exact)).toEqual(["__proto__"])
    expect(exact["__proto__"].name).toBe("Proto Model")
  })
})

describe("cycle14b G15 near-marker zero-width scan", () => {
  const policy = { enabled: true, tools: [] }
  const body = '{"name":"run_shell","arguments":{"command":"ls"}}'

  test("normal near-marker drift detection is unchanged", () => {
    const cases = [
      [`[[MAX\u200bROUTER_TOOL_CALL]]\n${body}\n[[/MAXROUTER_TOOL_CALL]]`,
        "zero-width-inside-marker"],
      [`[[\u200bMAXROUTER_TOOL_CALL]]\n${body}\n[[/MAXROUTER_TOOL_CALL\u200b]]`,
        "zero-width-inside-marker"],
      [`[[maxrouter_tool_call]]\n${body}\n[[/maxrouter_tool_call]]`,
        "lowercase-marker"],
      [`\uFF3B\uFF3BMAXROUTER_TOOL_CALL\uFF3D\uFF3D\n${body}\n`
        + `\uFF3B/\uFF3DMAXROUTER_TOOL_CALL\uFF3D\uFF3D`,
        "fullwidth-brackets"],
      [`\u3010MAXROUTER_TOOL_CALL\u3011\n${body}\n`
        + `\u3010/MAXROUTER_TOOL_CALL\u3011`,
        "smart-brackets"],
      [`[[MAXROUTER\uFF3FTOOL\uFF3FCALL]]\n${body}\n`
        + `[[/MAXROUTER\uFF3FTOOL\uFF3FCALL]]`,
        "fullwidth-underscore"],
      [`[[\uFF2D\uFF21\uFF38\uFF32\uFF2F\uFF35\uFF34\uFF25\uFF32_TOOL_CALL]]\n`
        + `${body}\n[[/MAXROUTER_TOOL_CALL]]`,
        "fullwidth-letters"],
      // A long zero-width run inside a real near-marker is still
      // detected (no input bound truncates the marker).
      [`[[M${"\u200b".repeat(5000)}AXROUTER_TOOL_CALL]]\n${body}\n`
        + `[[/MAXROUTER_TOOL_CALL]]`,
        "zero-width-inside-marker"]
    ]
    for (const [text, kind] of cases) {
      const classified = classifySiteToolResponse(text, policy)
      expect(classified.kind).toBe("repair")
      expect(classified.reason).toBe("marker-drift")
      expect(classified.driftKinds).toContain(kind)
    }
    // Discussed/quoted near-markers stay plain text.
    expect(detectDriftedMarkerEnvelope(
      "The marker [[maxrouter_tool_call]] is lowercase here.")).toBeNull()
    expect(classifySiteToolResponse("plain answer", policy).kind).toBe("text")
  })

  test("50k zero-width runs classify in linear time, not seconds", () => {
    const zw = "\u200b".repeat(50_000)
    const shapes = [
      `[${zw}x ${body}`,
      `[[${zw}x ${body}`,
      `[[MAXROUTER_TOOL_CAL${zw}x ${body}`,
      `${"[".repeat(5_000)}${zw}x`,
      `[[M${zw}AXROUTER_TOOL_CALL]] ${body} [[/MAXROUTER_TOOL_CALL]]`
    ]
    for (const text of shapes) {
      const started = performance.now()
      detectDriftedMarkerEnvelope(text)
      classifySiteToolResponse(text, policy)
      // The regex took ~8.7s on the first shape alone; the scanner
      // is single-digit milliseconds. The bound is generous for
      // slow CI while still catching any backtracking return.
      expect(performance.now() - started).toBeLessThan(1_000)
    }
    // The valid long-run marker is still drift, never executed.
    const valid = shapes.at(-1)
    expect(detectDriftedMarkerEnvelope(valid)?.kinds)
      .toContain("zero-width-inside-marker")
    expect(classifySiteToolResponse(valid, policy).kind).toBe("repair")
  })
})
