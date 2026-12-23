import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  bridgeBugParticle, bridgeResponseField, collectPopupExport,
  collectPopupStatus, projectPopupExport, projectPopupStatus,
  validatePopupRequest
} from "../../src/browser/extension-popup.mjs"
import { appendBugEvent, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

const SECRET = "sk-live-secret-value"
const event = (overrides = {}) => ({
  timestamp: "2026-12-23T00:00:00.000Z", site: "arena",
  operation: "discovery", stage: "bridge-discover-models",
  outcome: "failed", durationMs: 12,
  error: { class: "unknown", code: "EXISTING_BROWSER_RESPONSE_INVALID",
    name: "Error" },
  model: { id: null, key: null, label: SECRET, auth: null, mode: null,
    modality: null, provider: SECRET, section: null },
  page: { fingerprint: null, counts: {}, challenge: null },
  retry: { safety: "manual", dispatched: false, automaticRetry: false,
    attempt: null },
  counts: {},
  detail: { globalSeq: 7, flowKey: "0123456789abcdef",
    cause: "unknown", nextAction: "check-site-tab-manually",
    bridgeField: "clientVersion", bridgeCommand: "discover-models",
    cookie: SECRET },
  cookie: SECRET, prompt: SECRET,
  ...overrides
})
const summary = {
  totals: { events: 3, failures: 1, successes: 2, evictedBeforeWindow: 0 },
  lastAt: "2026-12-23T00:00:00.000Z",
  byOutcome: { succeeded: 2, failed: 1 },
  byErrorCode: { EXISTING_BROWSER_RESPONSE_INVALID: 1 },
  bySite: { arena: 3 },
  paths: { events: `/home/someone/${SECRET}` },
  latest: [event()], latestFailures: [event()]
}

describe("extension popup native-host protocol", () => {
  test("popup requests are a closed two-command shape", () => {
    expect(validatePopupRequest(
      { type: "popup-status", requestId: "popup-12345678" }))
      .toEqual({ type: "popup-status", requestId: "popup-12345678" })
    expect(validatePopupRequest(
      { type: "popup-export", requestId: "popup-abcdef12" }).type)
      .toBe("popup-export")
    for (const bad of [
      { type: "popup-status", requestId: "popup-12345678", url: "x" },
      { type: "popup-status", requestId: "request-1" },
      { type: "eval", requestId: "popup-12345678" },
      { type: "popup-status" },
      null, [], "popup-status"
    ]) expect(() => validatePopupRequest(bad)).toThrow(
      "EXISTING_BROWSER_POPUP_REQUEST_INVALID")
  })

  test("status projection is allowlist-only and names stage + field", () => {
    const status = projectPopupStatus({
      summary, events: [event()], hostVersion: "0.6",
      clientVersion: "unknown", clientSeenAt: null,
      recordingEnabled: true })
    expect(status.schema).toBe("maxrouter-extension-popup-v1")
    expect(status.hostVersion).toBe("0.6")
    expect(status.clientVersion).toBe("unknown")
    expect(status.monitor.totals)
      .toEqual({ events: 3, failures: 1, successes: 2 })
    expect(status.monitor.lastError).toMatchObject({
      site: "arena", operation: "discovery",
      stage: "bridge-discover-models",
      errorCode: "EXISTING_BROWSER_RESPONSE_INVALID",
      bridgeField: "clientVersion", bridgeCommand: "discover-models",
      dispatched: false })
    expect(status.monitor.recent).toHaveLength(1)
    const text = JSON.stringify(status)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain("/home/someone")
    expect(text).not.toContain("flowKey")
    expect(text).not.toContain("cookie")
    expect(text).not.toContain("prompt")
  })

  test("export projection is bounded and allowlist-only", () => {
    const events = Array.from({ length: 150 }, (_, index) =>
      event({ detail: { ...event().detail, globalSeq: index + 1 } }))
    const bundle = projectPopupExport({
      summary, events, hostVersion: "0.6", clientVersion: "0.6",
      extensionVersion: "0.6", generatedAt: "2026-12-23T01:00:00.000Z" })
    expect(bundle.schema).toBe("maxrouter-popup-bug-export-v1")
    expect(bundle.events).toHaveLength(100)
    expect(bundle.events.at(-1).globalSeq).toBe(150)
    expect(JSON.stringify(bundle)).not.toContain(SECRET)
    expect(bundle.privacy).toContain("Allowlist only")
  })

  test("bridge field derivation names the exact rejected field", () => {
    expect(bridgeResponseField(
      { requestId: "r", ok: true, clientVersion: "0.6" }, "site-state"))
      .toBe("clientVersion")
    expect(bridgeResponseField(
      { requestId: "r", ok: true, contentVersionSkew: true }, "open-site"))
      .toBe("contentVersionSkew")
    expect(bridgeResponseField(
      { requestId: "r", ok: true, cookie: SECRET }, "ping"))
      .toBe("unknown-field")
    expect(bridgeResponseField(
      { requestId: "r", ok: true, error: "BROWSER_X_Y" }, "ping"))
      .toBe("error")
    expect(bridgeResponseField({ ok: true }, "ping")).toBe("requestId")
    expect(bridgeResponseField(null, "ping")).toBeNull()
  })

  test("bridge particle is a closed monitor event naming stage/field", () => {
    const particle = bridgeBugParticle({
      commandType: "discover-models", siteId: "arena",
      code: "EXISTING_BROWSER_RESPONSE_INVALID",
      field: "clientVersion", durationMs: 42, dispatched: false })
    const stored = sanitizeBugEvent(particle)
    expect(stored.site).toBe("arena")
    expect(stored.operation).toBe("discovery")
    expect(stored.stage).toBe("bridge-discover-models")
    expect(stored.outcome).toBe("failed")
    expect(stored.error.code).toBe("EXISTING_BROWSER_RESPONSE_INVALID")
    expect(stored.detail.bridgeField).toBe("clientVersion")
    expect(stored.detail.bridgeCommand).toBe("discover-models")
    expect(stored.detail.gate).toBe("existing-browser")
    // A field outside the closed vocabulary never lands in the record.
    const hostile = sanitizeBugEvent(bridgeBugParticle({
      commandType: "chat-turn", siteId: "duckai",
      code: "EXISTING_BROWSER_TIMEOUT", field: SECRET,
      dispatched: null }))
    expect(hostile.detail.bridgeField).toBeUndefined()
    expect(JSON.stringify(hostile)).not.toContain(SECRET)
  })

  test("collect reads the real monitor files under a temp root", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-popup-"))
    try {
      await appendBugEvent(bridgeBugParticle({
        commandType: "chat-turn", siteId: "duckai",
        code: "EXISTING_BROWSER_RESPONSE_INVALID",
        field: "dispatched", durationMs: 5, dispatched: true }),
        { root })
      const status = await collectPopupStatus(
        { root, hostVersion: "0.6" })
      expect(status.monitor.totals.events).toBe(1)
      expect(status.monitor.lastError).toMatchObject({
        site: "duckai", stage: "bridge-chat-turn",
        bridgeField: "dispatched", dispatched: true })
      const bundle = await collectPopupExport(
        { root, hostVersion: "0.6", extensionVersion: "0.6" })
      expect(bundle.events).toHaveLength(1)
      expect(bundle.events[0].bridgeField).toBe("dispatched")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("extension popup surface", () => {
  test("manifest gains a popup and no new permission", async () => {
    const manifest = JSON.parse(await readFile(
      new URL("../../extension/manifest.json", import.meta.url), "utf8"))
    expect(manifest.action.default_popup).toBe("popup.html")
    expect(manifest.permissions).toEqual(["nativeMessaging", "tabs"])
    expect(manifest.host_permissions).toHaveLength(8)
  })

  test("popup/background use no forbidden API and no innerHTML", async () => {
    for (const name of ["popup.js", "background.js", "popup.html"]) {
      const text = await readFile(
        new URL(`../../extension/${name}`, import.meta.url), "utf8")
      expect(text).not.toMatch(
        /chrome\.(cookies|debugger|scripting|webRequest|storage)/)
      expect(text).not.toContain("innerHTML")
      expect(text).not.toMatch(/[\u0600-\u06ff]/u)
    }
  })
})
