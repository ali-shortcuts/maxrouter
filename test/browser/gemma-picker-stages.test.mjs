// Picker error-stage parity: the closed stage enum is mirrored in
// six places (content script, background, popup, host validator,
// popup bridge, bug monitor). A stage one side emits but another
// rejects would be silently dropped from the bug bundle, so every
// mirror must carry the identical set, including the precise
// picker-open stages added for the 2026-12-25 Gemma login failure.
import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import { EXISTING_BROWSER_ERROR_STAGES }
  from "../../src/browser/existing-browser.mjs"

const MIRRORS = [
  "extension/content.js",
  "extension/background.js",
  "extension/popup.js",
  "src/browser/existing-browser.mjs",
  "src/browser/extension-popup.mjs",
  "src/browser/bug-monitor.mjs"
]

async function stagesOf(path) {
  const source = await readFile(new URL("../../" + path, import.meta.url), "utf8")
  const line = source.split("\n")
    .find((entry) => (entry.includes("STAGES = new Set([")
        || entry.includes("BUG_INNER_STAGES = Object.freeze(["))
      && entry.includes('"picker-already-open"'))
  expect(line, path).toBeTruthy()
  return new Set([...line.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]))
}

test("picker error stages identical across all six mirrors", async () => {
  const sets = []
  for (const path of MIRRORS) sets.push([path, await stagesOf(path)])
  const [firstPath, first] = sets[0]
  for (const stage of ["picker-open-unexpanded", "picker-open-expanded",
    "picker-trigger-ambiguous", "picker-trigger", "picker-select"])
    expect(first.has(stage), `${firstPath} missing ${stage}`).toBe(true)
  // The bug monitor additionally accepts isolated-driver stages
  // (model-picker, new-chat), so it must be a superset, never a
  // subset that would drop a stage the extension emitted.
  for (const [path, set] of sets.slice(1, -1))
    expect([...set].sort(), path).toEqual([...first].sort())
  const [monitorPath, monitor] = sets[sets.length - 1]
  for (const stage of first)
    expect(monitor.has(stage), `${monitorPath} missing ${stage}`)
      .toBe(true)
  expect([...EXISTING_BROWSER_ERROR_STAGES].sort())
    .toEqual([...first].sort())
})
