import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  BUG_NEXT_ACTIONS, classifyBugCode, recordBugOperation,
  sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"

// Coverage audit (owner directive 2026-12-23): every error code the
// codebase can raise must classify to a named class, cause and next
// action in the bug monitor. "unknown" is reserved for codes this
// build has never seen, never for a known code.
//
// Audit table (operation -> particle coverage):
//   connect/open/state   runtime + CLI particles, bridge particles
//                        for host-level validation/timeout failures
//   discover/select      discovery operation started+terminal,
//                        model-select stage particles
//   chat/follow-up       chat operation started+terminal, turn
//                        timeline particles, uncertain quarantine
//   tool-loop            tool-loop operation + guard particles
//   accounts/cookies     account/cookie stage particles in runtime
//   setup/update         existing-browser-setup particle; self-update
//                        lane owns its update particles
//   native host          bridge-<command> particles (this lane)
//   extension bg/content last-error for popup; content op failures
//                        return closed codes recorded by runtime
//   Magpie loader/auth/  provider hook particles; inside the Magpie
//   provider hooks       host itself is not coverable from here
//   agent turns          chat/tool-loop particles above
const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const CODE_PREFIX = /^(BROWSER|EXISTING|ARENA|INVALID|MODEL|COOKIE|ONE)_/
// Literals that are not failure codes: success markers and the
// monitor's own success codes ride succeeded particles.
const NOT_FAILURES = new Set([
  "COOKIE_IMPORT_OK", "COOKIE_VALIDATE_OK", "MODEL_CAPABILITIES_OK"
])

function sourceFiles(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory()
      ? sourceFiles(join(dir, entry.name))
      : /\.(mjs|js)$/.test(entry.name) ? [join(dir, entry.name)] : [])
}

function knownCodes() {
  const codes = new Set()
  const files = [...sourceFiles("src"), ...sourceFiles("bin"),
    ...sourceFiles("extension"),
    "index.mjs", "opencode.mjs", "opencode2.mjs"]
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8")
    for (const match of text.matchAll(/"([A-Z][A-Z0-9_]{2,63})"/g)) {
      const code = match[1]
      // Trailing-underscore literals are dynamic prefixes, not codes.
      if (!CODE_PREFIX.test(code) || code.endsWith("_")) continue
      if (NOT_FAILURES.has(code)) continue
      codes.add(code)
    }
  }
  return [...codes].sort()
}

describe("bug monitor coverage audit", () => {
  test("every known error code names class, cause and next action", () => {
    const codes = knownCodes()
    expect(codes.length).toBeGreaterThan(300)
    const unnamed = []
    for (const code of codes) {
      const event = sanitizeBugEvent({
        site: "arena", operation: "chat", stage: "chat-turn",
        outcome: "failed", error: new Error(code),
        retry: { dispatched: false } })
      const detailClass = classifyBugCode(code).errorClass
      if (["unknown", "runtime"].includes(event.error.class)
        || ["unknown", "runtime"].includes(detailClass)
        || event.detail.cause === "unknown"
        || !BUG_NEXT_ACTIONS.includes(event.detail.nextAction))
        unnamed.push(`${code}: class=${event.error.class}`
          + ` detailClass=${detailClass} cause=${event.detail.cause}`
          + ` next=${event.detail.nextAction}`)
    }
    expect(unnamed).toEqual([])
  })

  test("response-invalid names the exact validation field", () => {
    const error = new Error("EXISTING_BROWSER_RESPONSE_INVALID")
    error.validationField = "clientVersion"
    const event = sanitizeBugEvent({
      site: "arena", operation: "discovery",
      stage: "bridge-discover-models", outcome: "failed", error,
      retry: { dispatched: false },
      detail: { gate: "existing-browser",
        bridgeCommand: "discover-models",
        extensionVersion: "0.6", hostVersion: "0.6",
        clientVersion: "0.6" } })
    expect(event.error.class).toBe("response-invalid")
    expect(event.error.validationField).toBe("clientVersion")
    expect(event.detail.bridgeField).toBe("clientVersion")
    expect(event.detail.cause).toBe("response-invalid")
    expect(event.detail.extensionVersion).toBe("0.6")
    expect(event.detail.hostVersion).toBe("0.6")
    expect(event.detail.clientVersion).toBe("0.6")
    expect(event.host.kind).toBeDefined()
    expect(event.version).toMatch(/^\d+\.\d+$/)
  })

  test("each operation emits started plus exactly one terminal", async () => {
    for (const operation of ["connect", "discovery", "chat",
      "tool-loop", "runtime"]) {
      const seen = []
      const record = async (event) => { seen.push(event) }
      await recordBugOperation(record,
        { site: "duckai", operation, stage: "audit-stage",
          retry: { dispatched: false } },
        async () => "ok")
      expect(seen.map((event) => event.outcome))
        .toEqual(["started", "succeeded"])
      expect(seen[0].detail.flowKey).toBe(seen[1].detail.flowKey)

      const failed = []
      await expect(recordBugOperation(
        async (event) => { failed.push(event) },
        { site: "duckai", operation, stage: "audit-stage",
          retry: { dispatched: false } },
        async () => { throw new Error("BROWSER_LOGIN_REQUIRED") }))
        .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
      expect(failed.map((event) => event.outcome))
        .toEqual(["started", "blocked"])
    }
  })
})
