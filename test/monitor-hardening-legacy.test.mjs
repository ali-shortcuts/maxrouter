import { test, expect } from "bun:test"
import { classifyBugError, sanitizeBugEvent, BUG_CAUSES, BUG_NEXT_ACTIONS } from "../src/browser/bug-monitor.mjs"
import { appendDiagnosticsLog } from "../src/browser/diagnostics.mjs"
import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const ev = (code, extra = {}) => sanitizeBugEvent({
  site: "duckai", operation: "discovery", stage: "discovery",
  outcome: "failed", error: { code }, ...extra })

test("monitor: underscore secret prefixes never retained in labels or codes", () => {
  for (const secret of ["sk_live_abc123", "whsec_abc123", "rk_live_abc", "npm_abc123"]) {
    const event = ev("BROWSER_OPERATION_FAILED", { detail: { label: secret } })
    expect(JSON.stringify(event)).not.toContain(secret)
    expect(classifyBugError({ code: `BROWSER_${secret.toUpperCase()}` }).code)
      .not.toContain("LIVE")
  }
})

test("monitor: precise existing-browser sub-causes", () => {
  const cases = {
    EXISTING_BROWSER_NOT_SET_UP: ["extension-not-set-up", "run-existing-browser-setup"],
    EXISTING_BROWSER_UNAUTHORIZED: ["bridge-token-refused", "rerun-setup-and-restart-browser"],
    EXISTING_BROWSER_IPC_OCCUPIED: ["bridge-ipc-occupied", "close-other-native-host"],
    EXISTING_BROWSER_TAB_FAILED: ["site-tab-open-failed", "reopen-site-tab"],
    EXISTING_BROWSER_NOT_CONNECTED: ["extension-not-connected", "open-browser-with-extension"],
    BROWSER_RESPONSE_TOO_LARGE: ["answer-too-large", "do-not-resend-check-site-tab"],
    BROWSER_BUG_MONITOR_LOCK_TIMEOUT: ["monitor-lock-contended", "wait-for-current-operation"],
    BROWSER_CATALOGUE_UNAVAILABLE: ["catalogue-empty", "check-sign-in-and-refresh-models"],
  }
  for (const [code, [cause, next]] of Object.entries(cases)) {
    const event = ev(code)
    expect(event.detail.cause).toBe(cause)
    expect(event.detail.nextAction).toBe(next)
    expect(BUG_CAUSES).toContain(cause)
    expect(BUG_NEXT_ACTIONS).toContain(next)
  }
})

test("monitor: proxy connect failure is network, not not-connected", () => {
  const event = ev("BROWSER_NETWORK_PROXY_CONNECT_FAILED")
  expect(event.detail.cause).toBe("network")
})

test("monitor: planted seq/repeatCount are not trusted", () => {
  const event = ev("BROWSER_OPERATION_FAILED",
    { detail: { globalSeq: 100000000, repeatCount: 9999 } })
  expect(event.detail.globalSeq ?? null).toBeNull()
  expect(event.detail.repeatCount ?? 1).toBe(1)
  expect(ev("BROWSER_OPERATION_FAILED", { detail: { globalSeq: 0 } })
    .detail.globalSeq ?? null).toBeNull()
})

test("monitor: non-prefixed account codes keep identity", () => {
  expect(classifyBugError({ code: "ACCOUNT_DISABLED" }).code).toBe("ACCOUNT_DISABLED")
  expect(ev("ACCOUNT_DISABLED").detail.cause).toBe("account-disabled")
})

test("diagnostics: disabled monitor writes nothing; secrets dropped; limit 1", async () => {
  const root = mkdtempSync(join(tmpdir(), "mr-diag-"))
  const prev = process.env.MAXROUTER_BUG_MONITOR
  process.env.MAXROUTER_BUG_MONITOR = "off"
  try {
    expect(await appendDiagnosticsLog("duckai",
      { stage: "discovery", code: "BROWSER_LAYOUT_CHANGED" }, { root })).toBeNull()
    expect(existsSync(join(root, "diagnostics", "duckai.jsonl"))).toBe(false)
  } finally {
    if (prev === undefined) delete process.env.MAXROUTER_BUG_MONITOR
    else process.env.MAXROUTER_BUG_MONITOR = prev
  }
  const snap = { stage: "discovery", code: "BROWSER_LAYOUT_CHANGED",
    composer: { tag: "sk_live_abc123", name: "whsec_abc123" },
    buttons: [{ role: "npm_abc123", label: "Send", type: "submit", pos: "rk_live_abc" }] }
  await appendDiagnosticsLog("duckai", snap, { root, maxEntries: 1 })
  await appendDiagnosticsLog("duckai", snap, { root, maxEntries: 1 })
  const text = readFileSync(join(root, "diagnostics", "duckai.jsonl"), "utf8")
  expect(text.trim().split("\n")).toHaveLength(1)
  for (const secret of ["sk_live", "whsec_", "npm_", "rk_live"])
    expect(text).not.toContain(secret)
})

test("extension update failures name precise cause and popup text", async () => {
  const { readFileSync } = await import("node:fs")
  const updateJs = readFileSync(new URL("../extension/update.js", import.meta.url), "utf8")
  for (const code of ["SELF_UPDATE_DOWNLOAD_REFUSED", "SELF_UPDATE_APPLY_TIMEOUT",
    "SELF_UPDATE_RATE_LIMITED", "SELF_UPDATE_DIGEST_MISMATCH",
    "SELF_UPDATE_ROLLBACK_FAILED"])
    expect(updateJs).toContain(code)
  const bg = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8")
  expect(bg).toContain("SELF_UPDATE_APPLY_TIMEOUT")
  expect(bg).toContain("setTitle")
  expect(ev("SELF_UPDATE_CHECK_FAILED").detail.cause).toBe("update-failed")
  expect(ev("SELF_UPDATE_INSTALL_INVALID").detail.nextAction)
    .toBe("rerun-setup-and-restart-browser")
})
