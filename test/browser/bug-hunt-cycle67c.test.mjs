import { test, expect } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { collectBugBundle } from "../../src/browser/bug-bundle.mjs"
import { appendBugEvent } from "../../src/browser/bug-monitor.mjs"
import {
  appendDiagnosticsLog, diagnosticsLogPath
} from "../../src/browser/diagnostics.mjs"

// Cycle 67 lane C: H66-3 (bundle diagnostics projection leaked
// secret-shaped tokens from planted/hand-edited lines) and H66-9
// (bundle snapshot tore evidence across monitor/diagnostics/doctor).
const SECRET = "sk" + "_live_PLANTEDSECRET123"
const SECRET_CODE = "SK" + "_LIVE_PLANTEDSECRET123"

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c67c-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("H66-3 planted secret-shaped diagnostics/doctor values never cross, exact diagnosis does", async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, "diagnostics"), { recursive: true })
    const at = new Date().toISOString()
    const planted = {
      at, site: "gemma", stage: "sk-live-plantedsecret123",
      code: SECRET_CODE,
      composer: { tag: SECRET, placeholderPresent: true, editable: true },
      buttons: [{ role: SECRET, type: SECRET, disabled: false,
        w: 10, h: 10, pos: SECRET }]
    }
    const legit = {
      at, site: "gemma", stage: "send-and-wait",
      code: "BROWSER_LAYOUT_CHANGED",
      composer: { tag: "textarea", placeholderPresent: true,
        editable: true },
      buttons: [{ role: "button", type: "submit", disabled: false,
        w: 40, h: 40, pos: "right" }]
    }
    await writeFile(diagnosticsLogPath("gemma", { root }),
      `${JSON.stringify(planted)}\n${JSON.stringify(legit)}\n`,
      { mode: 0o600 })
    // H86-7 (bc375903): doctor inner stages cross only from the
    // closed stage vocabulary, so the fixture names the real
    // bridge-auth stage a bridge check carries.
    const doctor = async () => ({
      ok: false,
      checks: [
        { id: "existing-browser-bridge", ok: false,
          code: "BROWSER_BRIDGE_DOWN", innerStage: "bridge-auth",
          why: "the bridge did not answer the ping",
          nextStep: "reopen Chrome, then run doctor again" },
        { id: SECRET, ok: false, code: SECRET_CODE,
          innerStage: "sk-live-plantedsecret123",
          why: `leak ${SECRET} here`,
          nextStep: `send token=${SECRET} now` }
      ],
      sites: [{ id: "gemma", mapping: {
        chatReady: false, pickerReady: false,
        missing: ["composer", SECRET], error: SECRET_CODE } }]
    })
    const bundle = await collectBugBundle({ root, doctor })
    const text = JSON.stringify(bundle)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain(SECRET_CODE)
    expect(text).not.toContain("PLANTEDSECRET")
    const entries = bundle.diagnostics.sites.gemma.entries
    expect(entries).toHaveLength(2)
    expect(entries[0].stage).toBeNull()
    expect(entries[0].code).toBeNull()
    expect(entries[0].composer.tag).toBeNull()
    expect(entries[0].buttons[0].role).toBeNull()
    expect(entries[0].buttons[0].type).toBeNull()
    expect(entries[0].buttons[0].pos).toBeNull()
    // Legitimate structural evidence and exact why/where/nextStep
    // survive the screening unchanged.
    expect(entries[1].stage).toBe("send-and-wait")
    expect(entries[1].code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(entries[1].composer.tag).toBe("textarea")
    expect(entries[1].buttons[0]).toEqual({
      role: "button", type: "submit", disabled: false,
      w: 40, h: 40, pos: "right" })
    expect(bundle.doctor.checks).toHaveLength(1)
    expect(bundle.doctor.checks[0]).toEqual({
      id: "existing-browser-bridge", ok: false, warning: false,
      code: "BROWSER_BRIDGE_DOWN", innerStage: "bridge-auth",
      why: "the bridge did not answer the ping",
      nextStep: "reopen Chrome, then run doctor again" })
    const gemma = bundle.siteStatus.find((site) => site.id === "gemma")
    expect(gemma.mapping.missing).toEqual(["composer"])
    expect(gemma.mapping.error).toBeNull()
  })
})

test("H66-9 doctor-appended evidence is one coherent snapshot", async () => {
  await withRoot(async (root) => {
    const doctor = async () => {
      await appendDiagnosticsLog("duckai",
        { stage: "send", code: "BROWSER_LAYOUT_CHANGED" }, { root })
      await appendBugEvent({
        site: "duckai", operation: "chat", stage: "chat-turn",
        outcome: "failed", error: new Error("BROWSER_TURN_UNCERTAIN"),
        retry: { dispatched: null }
      }, { root })
      return { ok: true, sites: [], checks: [] }
    }
    const bundle = await collectBugBundle({ root, doctor })
    expect(bundle.monitor.summary.totals.events).toBe(1)
    expect(bundle.monitor.events).toHaveLength(1)
    expect(bundle.diagnostics.sites.duckai.entries).toHaveLength(1)
    expect(bundle.monitor.summary.verdicts.duckai.state)
      .toBe("blocked-uncertain")
  })
})

test("H66-9 a snapshot that never stabilizes fails with the exact stage", async () => {
  await withRoot(async (root) => {
    // Sequential awaited writer: evidence changes continuously
    // without backlogging the append queue.
    let writing = true
    const writer = (async () => {
      while (writing) {
        await appendBugEvent({
          site: "duckai", operation: "chat", stage: "chat-turn",
          outcome: "failed", error: new Error("BROWSER_SITE_ERROR"),
          retry: { dispatched: true }, counts: { dispatchCount: 1 }
        }, { root }).catch(() => {})
      }
    })()
    try {
      await expect(collectBugBundle({
        root, doctor: async () => ({ ok: true, sites: [], checks: [] })
      })).rejects.toThrow(
        /BROWSER_BUG_BUNDLE_SNAPSHOT_UNSTABLE.*innerStage=bundle-snapshot-verify.*Next step:/s)
    } finally {
      writing = false
      await writer
    }
  })
}, 30000)
