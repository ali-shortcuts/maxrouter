import { test, expect } from "bun:test"
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugRecord, bugMonitorPath, sanitizedBugRecord
} from "../../src/browser/bug-monitor.mjs"

// Bug hunt cycle 2, finding M3: the dedupe fingerprint omitted the
// exact-diagnosis fields (innerStage, authState, missingControls,
// bridge command/field), so distinct failures with the same code
// merged into one monitor entry and hid the exact why/where.
const base = {
  step: "chat-dispatch", outcome: "failed", code: "BROWSER_UI_TIMEOUT",
  authPath: "browser", dispatchCount: 0
}
const fingerprintOf = (record) =>
  sanitizedBugRecord("duckai", record).detail.fingerprint
async function tempRoot() {
  return realpath(await mkdtemp(join(tmpdir(), "bug-hunt-cycle2-monitor-")))
}
async function readEvents(root) {
  const text = await readFile(bugMonitorPath("duckai", { root }), "utf8")
  return text.trim() ? text.trim().split("\n").map((line) => JSON.parse(line)) : []
}

test("dedupe fingerprint separates inner stages, keeps true repeats identical", () => {
  const composer = { ...base, innerStage: "composer-fill" }
  const send = { ...base, innerStage: "send-click" }
  expect(fingerprintOf(composer)).toMatch(/^[0-9a-f]{64}$/)
  expect(fingerprintOf(composer)).not.toBe(fingerprintOf(send))
  expect(fingerprintOf(composer)).toBe(fingerprintOf({ ...composer }))
  // The errorStage alias names the same inner stage, so it dedupes
  // with the innerStage spelling instead of splitting one failure.
  expect(fingerprintOf({ ...base, errorStage: "composer-fill" }))
    .toBe(fingerprintOf(composer))
  expect(fingerprintOf(base)).not.toBe(fingerprintOf(composer))
})

test("same error at different inner stages stays two entries; identical repeat dedupes", async () => {
  const root = await tempRoot()
  try {
    const composer = { ...base, innerStage: "composer-fill" }
    const send = { ...base, innerStage: "send-click" }
    await appendBugRecord("duckai", composer, { root })
    const second = await appendBugRecord("duckai", send, { root })
    expect(second.event.detail.repeatCount ?? 1).toBe(1)
    let events = await readEvents(root)
    expect(events).toHaveLength(2)
    expect(events.map((event) => event.detail.innerStage).sort())
      .toEqual(["composer-fill", "send-click"])
    const repeat = await appendBugRecord("duckai", composer, { root })
    expect(repeat.event.detail.repeatCount).toBe(2)
    events = await readEvents(root)
    expect(events).toHaveLength(2)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("dedupe fingerprint separates missing controls and auth states", async () => {
  const composerMissing = { ...base, missingControls: ["composer"] }
  const sendMissing = { ...base, missingControls: ["send"] }
  expect(fingerprintOf(composerMissing)).not.toBe(fingerprintOf(sendMissing))
  // Control order is not identity: the same set dedupes.
  expect(fingerprintOf({ ...base, missingControls: ["send", "composer"] }))
    .toBe(fingerprintOf({ ...base, missingControls: ["composer", "send"] }))
  const loginWall = { ...base, authState: "login-wall" }
  const expired = { ...base, authState: "session-expired" }
  expect(fingerprintOf(loginWall)).not.toBe(fingerprintOf(expired))
  expect(fingerprintOf(loginWall)).not.toBe(fingerprintOf(base))
  const root = await tempRoot()
  try {
    await appendBugRecord("duckai", composerMissing, { root })
    await appendBugRecord("duckai", sendMissing, { root })
    await appendBugRecord("duckai", loginWall, { root })
    await appendBugRecord("duckai", expired, { root })
    const events = await readEvents(root)
    expect(events).toHaveLength(4)
    for (const event of events)
      expect(event.detail.repeatCount ?? 1).toBe(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("dedupe fingerprint separates bridge command and field", () => {
  const chatText = { ...base, bridgeCommand: "chat-turn", bridgeField: "text" }
  const chatModels = { ...base, bridgeCommand: "chat-turn", bridgeField: "models" }
  const discoverText = { ...base, bridgeCommand: "discover-models", bridgeField: "text" }
  expect(fingerprintOf(chatText)).not.toBe(fingerprintOf(chatModels))
  expect(fingerprintOf(chatText)).not.toBe(fingerprintOf(discoverText))
  expect(fingerprintOf(chatText)).toBe(fingerprintOf({ ...chatText }))
})

test("non-enum diagnosis values never enter the fingerprint or the entry", () => {
  const planted = {
    ...base, innerStage: "SECRET-STAGE-12345", authState: "SECRET-AUTH-12345",
    missingControls: ["SECRET-CONTROL-12345"],
    bridgeCommand: "SECRET-COMMAND-12345", bridgeField: "SECRET-FIELD-12345"
  }
  expect(fingerprintOf(planted)).toBe(fingerprintOf(base))
  expect(JSON.stringify(sanitizedBugRecord("duckai", planted)))
    .not.toContain("SECRET-")
})
