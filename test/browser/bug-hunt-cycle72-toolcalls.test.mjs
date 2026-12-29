// Cycle 72 lane C (tool-calls): H71-3 repair-template typed
// placeholders (1/true/[]/{}/null, numeric enum heads) copied
// verbatim must never dispatch as invented arguments; the template
// carries recognizable typed sentinels ("<id:integer>") that
// classify refuses into the repair loop. H71-11 classify must
// preserve the model's original arguments serialization (key
// order, literal spellings) instead of a JSON.stringify rewrite
// that reorders integer-like keys into a different call identity.
import { test, expect } from "bun:test"
import {
  normalizeToolRequest, classifySiteToolResponse, toolCallRepairPrompt,
  TOOL_CALL_OPEN, TOOL_CALL_CLOSE
} from "../../src/browser/tool-calls.mjs"

const env = (body) => `${TOOL_CALL_OPEN}\n${body}\n${TOOL_CALL_CLOSE}`
const tool = (name, properties, required, extra = {}) => ({
  type: "function",
  function: {
    name,
    parameters: {
      type: "object", properties, required,
      additionalProperties: false, ...extra
    }
  }
})

function deletePolicy() {
  return normalizeToolRequest({
    tools: [tool("delete_record", {
      id: { type: "integer" },
      confirm: { type: "boolean" },
      tags: { type: "array" },
      opts: { type: "object" },
      ratio: { type: "number" },
      note: { type: ["string", "null"] },
      level: { enum: [1, 2] }
    }, ["id", "confirm", "tags", "opts", "ratio", "note", "level"])]
  })
}

test("H71-3: repair template carries typed sentinels, verbatim copy repair-loops", () => {
  const p = deletePolicy()
  const bad = classifySiteToolResponse(
    env('{"name":"delete_record","arguments":{}}'), p)
  expect(bad.kind).toBe("repair")
  const prompt = toolCallRepairPrompt(bad, p, 1)
  const template = prompt.split("\n").find((line) => line.includes('"name"'))
  expect(template).toBe(
    '{"name":"delete_record","arguments":{"id":"<id:integer>",'
    + '"confirm":"<confirm:boolean>","tags":"<tags:array>",'
    + '"opts":"<opts:object>","ratio":"<ratio:number>",'
    + '"note":"<note>","level":"<level>"}}')
  // Copying the template unchanged dispatches nothing: every field
  // is named as an unfilled placeholder, with no duplicate
  // wrong-type issue for the sentinel strings.
  const copied = classifySiteToolResponse(env(template), p)
  expect(copied.kind).toBe("repair")
  expect(copied.reason).toBe("arguments-invalid")
  expect(copied.code).toBe("BROWSER_TOOL_ARGUMENTS_INVALID")
  expect(copied.issues).toEqual([
    "placeholder:id", "placeholder:confirm", "placeholder:tags",
    "placeholder:opts", "placeholder:ratio", "placeholder:note",
    "placeholder:level"
  ])
  const repair2 = toolCallRepairPrompt(copied, p, 2)
  expect(repair2).toContain("No tool was executed")
  expect(repair2).toContain(
    'field "id" still contains its placeholder instead of a real value')
  expect(repair2).toContain("never send a placeholder itself")
})

test("H71-3: genuine typed values equal to the old placeholders still dispatch", () => {
  const p = deletePolicy()
  const real = classifySiteToolResponse(env(
    '{"name":"delete_record","arguments":{"id":1,"confirm":true,'
    + '"tags":[],"opts":{},"ratio":1,"note":null,"level":1}}'), p)
  expect(real.kind).toBe("tool-call")
  expect(JSON.parse(real.toolCall.function.arguments)).toEqual({
    id: 1, confirm: true, tags: [], opts: {}, ratio: 1, note: null, level: 1
  })
})

test("H71-3: placeholder refusal holds under a rich schema; other-field sentinel is data", () => {
  const rich = normalizeToolRequest({
    tools: [{
      type: "function",
      function: {
        name: "write_file",
        parameters: {
          type: "object",
          anyOf: [{ required: ["path"] }],
          properties: {
            path: { type: "string" }, content: { type: "string" }
          },
          required: ["path", "content"]
        }
      }
    }]
  })
  const copied = classifySiteToolResponse(env(
    '{"name":"write_file","arguments":{"path":"<path>","content":"x"}}'),
    rich)
  expect(copied.kind).toBe("repair")
  expect(copied.code).toBe("BROWSER_TOOL_ARGUMENTS_INVALID")
  expect(copied.issues).toEqual(["placeholder:path"])
  // A typed sentinel naming another field is ordinary string data.
  const genuine = classifySiteToolResponse(env(
    '{"name":"write_file","arguments":{"path":"a.txt",'
    + '"content":"<path:integer>"}}'), rich)
  expect(genuine.kind).toBe("tool-call")
})

test("H71-11: integer-like keys keep the model's order, nested and top-level", () => {
  const p = normalizeToolRequest({
    tools: [tool("apply_map", { map: { type: "object" } }, ["map"])]
  })
  const nested = classifySiteToolResponse(env(
    '{"name":"apply_map","arguments":{"map":'
    + '{"2":"b","10":"c","1":"a","x":1}}}'), p)
  expect(nested.kind).toBe("tool-call")
  expect(nested.toolCall.function.arguments).toBe(
    '{"map":{"2":"b","10":"c","1":"a","x":1}}')

  const keyed = normalizeToolRequest({
    tools: [tool("apply_keys",
      { 2: { type: "string" }, 10: { type: "string" },
        1: { type: "string" } },
      ["2", "10", "1"])]
  })
  const top = classifySiteToolResponse(env(
    '{"name":"apply_keys","arguments":{"2":"b","10":"c","1":"a"}}'), keyed)
  expect(top.kind).toBe("tool-call")
  expect(top.toolCall.function.arguments).toBe('{"2":"b","10":"c","1":"a"}')
})

test("H71-11: original serialization survives minification and double-encoding", () => {
  const p = normalizeToolRequest({
    tools: [tool("apply_map", { map: { type: "object" } }, ["map"])]
  })
  // Pretty-printed envelope, arguments before name, number literal
  // spellings and string contents (spaces, escapes) untouched.
  const pretty = classifySiteToolResponse(env(
    '{\n  "arguments" : { "map" : { "2" : 1.50, "1" : 1e3,'
    + ' "s" : "a b \\u0041" } },\n  "name" : "apply_map"\n}'), p)
  expect(pretty.kind).toBe("tool-call")
  expect(pretty.toolCall.function.arguments).toBe(
    '{"map":{"2":1.50,"1":1e3,"s":"a b \\u0041"}}')
  expect(JSON.parse(pretty.toolCall.function.arguments)).toEqual({
    map: { 2: 1.5, 1: 1000, s: "a b A" }
  })

  const encoded = classifySiteToolResponse(env(JSON.stringify({
    name: "apply_map",
    arguments: '{ "map": {"2":"b","10":"c","1":"a"} }'
  })), p)
  expect(encoded.kind).toBe("tool-call")
  expect(encoded.toolCall.function.arguments).toBe(
    '{"map":{"2":"b","10":"c","1":"a"}}')

  // Omitted arguments still dispatch as the empty object.
  const bare = normalizeToolRequest({
    tools: [tool("ping", {}, [])]
  })
  const omitted = classifySiteToolResponse(env('{"name":"ping"}'), bare)
  expect(omitted.kind).toBe("tool-call")
  expect(omitted.toolCall.function.arguments).toBe("{}")
})
