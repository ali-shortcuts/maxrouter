import { test, expect } from "bun:test"
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendDiagnosticsLog, diagnosticsLogPath, DIAGNOSTICS_MAX_ENTRIES } from "../../src/browser/diagnostics.mjs"

const snapshot = (stage) => ({
  stage, code: "BROWSER_LAYOUT_CHANGED",
  viewport: { width: 1280, height: 585 },
  counts: { composer: 1, send: 0 },
  challenge: false,
  composer: { tag: "textarea", name: "user-prompt", placeholderPresent: true, editable: true },
  buttons: [{ role: "button", label: "Send", type: "button", testid: null, disabled: false, w: 36, h: 36, pos: "right" }]
})

test("diagnostics log rotates to the last 50 entries and whitelists fields", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-diagnostics-"))
  try {
    let path
    for (let i = 0; i < DIAGNOSTICS_MAX_ENTRIES + 5; i++)
      path = await appendDiagnosticsLog("duckai",
        { ...snapshot(`stage-${i}`), prompt: "SECRET-PROMPT", url: "https://example.invalid/chat", profile: "SECRET-PROFILE" },
        { root })
    expect(path).toBe(join(root, "diagnostics", "duckai.jsonl"))
    const text = await readFile(path, "utf8")
    const lines = text.trim().split("\n")
    expect(lines.length).toBe(DIAGNOSTICS_MAX_ENTRIES)
    expect(JSON.parse(lines[0]).stage).toBe("stage-5")
    expect(JSON.parse(lines.at(-1)).buttons[0].label).toBe("Send")
    expect(text).not.toContain("SECRET-PROMPT")
    expect(text).not.toContain("example.invalid")
    expect(text).not.toContain("SECRET-PROFILE")
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("diagnostics log path rejects unsafe site ids", () => {
  expect(() => diagnosticsLogPath("../escape")).toThrow("INVALID_DIAGNOSTICS_SITE")
  expect(() => diagnosticsLogPath("")).toThrow("INVALID_DIAGNOSTICS_SITE")
})

test("diagnostics log keeps sanitized runtime state counts, drops the rest", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-diagnostics-state-"))
  try {
    const path = await appendDiagnosticsLog("duckai", {
      stage: "probe-lane-wait", code: "BROWSER_CANCELLED", challenge: true,
      state: { laneActive: 4, laneWaiters: 2, gatePages: 1, entries: 8, warmPages: 4,
        uncertain: 1, guardSaturated: 1, pages: 5, queueDepth: 0, profile: "SECRET-PROFILE", laneActiveNote: "x" }
    }, { root })
    const entry = JSON.parse((await readFile(path, "utf8")).trim())
    expect(entry.stage).toBe("probe-lane-wait")
    expect(entry.state).toEqual({ laneActive: 4, laneWaiters: 2, gatePages: 1, entries: 8,
      warmPages: 4, uncertain: 1, guardSaturated: 1, pages: 5, queueDepth: 0 })
    expect(JSON.stringify(entry)).not.toContain("SECRET-PROFILE")
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("diagnostics append never chmods a pre-existing parent outside owned roots", async () => {
  if (process.platform === "win32") return
  const root = await mkdtemp(join(tmpdir(), "oma-diagnostics-parent-"))
  try {
    await chmod(root, 0o755)
    await appendDiagnosticsLog("duckai", snapshot("parent-check"), { root })
    expect((await stat(root)).mode & 0o777).toBe(0o755)
    expect((await stat(join(root, "diagnostics"))).mode & 0o777).toBe(0o700)
  } finally { await rm(root, { recursive: true, force: true }) }
})
