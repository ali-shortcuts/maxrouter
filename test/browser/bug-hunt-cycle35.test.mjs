// Bug hunt cycle 35 regression (monitor / cli-errors /
// existing-browser / bug-bundle):
// M34-1 a stale retry.dispatched:false laundered hard dispatch
// evidence on the error (dispatchAttempted:true, dispatched:true,
// dispatchState dispatched/uncertain) into not-dispatched plus
// retry guidance in the bug monitor.
// M34-2 bare EXISTING_BROWSER_TIMEOUT / RESPONSE_INVALID CLI
// guidance claimed "nothing was resent", but the producer fired
// both after the chat command was on the wire, unstamped.
// M34-3 bundle --out overwrote any existing file containing the
// schema string in its first 4KB, bundle or not.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdtemp, readFile, rm, symlink, writeFile }
  from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sanitizeBugEvent, recordBugOperation }
  from "../../src/browser/bug-monitor.mjs"
import { formatCliError, nextStepForCode }
  from "../../src/browser/cli-errors.mjs"
import { sendExistingBrowserCommand }
  from "../../src/browser/existing-browser.mjs"
import { BUG_BUNDLE_SCHEMA, writeBugBundle }
  from "../../src/browser/bug-bundle.mjs"

const chatEvent = (stamps, retry = { dispatched: false }) =>
  sanitizeBugEvent({ site: "arena", operation: "chat",
    stage: "chat-turn", outcome: "failed",
    error: Object.assign(new Error("BROWSER_SITE_ERROR"), stamps),
    retry })

describe("M34-1 hard dispatch evidence beats stale retry.dispatched:false", () => {
  test("dispatched stamps merge to dispatched + unsafe + do-not-resend", () => {
    for (const stamps of [{ dispatchAttempted: true },
      { dispatched: true }, { notDispatched: false },
      { dispatchState: "dispatched" },
      { dispatchedState: "dispatched" },
      // Contradictory proven-false beside hard evidence: severe wins.
      { dispatched: true, notDispatched: true },
      { dispatchState: "dispatched", dispatchAttempted: false }]) {
      const event = chatEvent(stamps)
      expect(event.retry.dispatched, JSON.stringify(stamps)).toBe(true)
      expect(event.retry.safety).toBe("unsafe")
      expect(event.detail.dispatchedState).toBe("dispatched")
      expect(event.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    }
  })

  test("uncertain stamps merge to unknown, never not-dispatched or retry guidance", () => {
    for (const stamps of [{ dispatchState: "uncertain" },
      { dispatchState: "unknown" },
      { dispatchState: "dispatch-pending" },
      { dispatched: null }, { dispatchAttempted: null }]) {
      const event = chatEvent(stamps)
      expect(event.retry.dispatched, JSON.stringify(stamps)).toBeNull()
      expect(event.retry.safety).not.toBe("safe")
      expect(event.retry.safety).not.toBe("manual")
      expect(event.detail.dispatchedState).toBe("unknown")
      expect(event.detail.nextAction)
        .toBe("do-not-resend-check-site-tab")
    }
  })

  test("proven not-dispatched still earns retry guidance exactly", () => {
    for (const stamps of [{ dispatched: false },
      { dispatchAttempted: false }, { notDispatched: true },
      { dispatchState: "not-dispatched" }]) {
      // Cycle 60 H59-1 supersedes the old attempted+notDispatched
      // reading: that pair is contradictory and merges to unknown
      // with do-not-resend guidance (bug-hunt-cycle60-monitor).
      const event = chatEvent(stamps)
      expect(event.retry.dispatched, JSON.stringify(stamps)).toBe(false)
      expect(event.detail.dispatchedState).toBe("not-dispatched")
      expect(event.detail.nextAction).toBe("wait-then-retry-manually")
    }
    // No stamps at all: the caller's retry claim stands as before.
    expect(chatEvent({}).retry.dispatched).toBe(false)
    expect(chatEvent({}, { dispatched: true }).retry.dispatched)
      .toBe(true)
  })

  test("recordBugOperation terminal merge keeps hard evidence over stale base", async () => {
    const events = []
    const record = async (event) => {
      events.push(sanitizeBugEvent(event))
    }
    const failure = Object.assign(new Error("BROWSER_SITE_ERROR"),
      { dispatched: true })
    await expect(recordBugOperation(record,
      { site: "arena", operation: "chat", stage: "chat-turn",
        retry: { dispatched: false } },
      async () => { throw failure })).rejects.toBe(failure)
    expect(events.at(-1).retry.dispatched).toBe(true)
    expect(events.at(-1).retry.safety).toBe("unsafe")
    expect(events.at(-1).detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
  })
})

describe("M34-2 CLI guidance is dispatch-aware for bridge timeout/invalid", () => {
  const generic = "command did not finish."
  const format = (code, stamps = {}) => formatCliError(
    Object.assign(new Error(code), stamps),
    { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })

  test("bare/unstamped: unknown dispatch, check tab, never nothing-was-sent", () => {
    for (const [code, stage] of [
      ["EXISTING_BROWSER_TIMEOUT", "op-deadline"],
      ["EXISTING_BROWSER_RESPONSE_INVALID", "reply-shape"]]) {
      const text = format(code)
      expect(text).toStartWith(`${code}:`)
      expect(text).toContain(stage)
      expect(text).toContain("dispatch state is unknown")
      expect(text).toContain("check the site tab")
      expect(text).toContain("do not resend blindly")
      expect(text).not.toContain("nothing was resent")
      expect(text).not.toContain("nothing was sent")
      expect(nextStepForCode(code)).toContain("do not resend blindly")
    }
  })

  test("proven not-dispatched stamp keeps the try-again wording", () => {
    for (const stamps of [{ dispatched: false },
      { dispatchAttempted: false }, { notDispatched: true },
      { dispatchState: "not-dispatched" }]) {
      expect(format("EXISTING_BROWSER_TIMEOUT", stamps))
        .toContain("then try again; nothing was resent")
      expect(format("EXISTING_BROWSER_RESPONSE_INVALID", stamps))
        .toContain("then try again; nothing was resent")
    }
  })

  test("stamped dispatched/uncertain keeps do-not-resend", () => {
    for (const stamps of [{ dispatched: true },
      { dispatchAttempted: true }, { dispatched: null },
      { dispatchState: "uncertain" }]) {
      const text = format("EXISTING_BROWSER_TIMEOUT",
        { ...stamps, innerStage: "op-deadline" })
      expect(text).toContain("do not resend this turn")
      expect(text).toContain("Inner stage: op-deadline.")
      expect(text).not.toContain("nothing was resent")
    }
  })

  test("precise detail claiming nothing was sent is stripped when unstamped", () => {
    const text = formatCliError(new Error(
      "EXISTING_BROWSER_TIMEOUT: the bridge timed out; nothing was resent"),
      { fallbackCode: "EXISTING_BROWSER_STATE_UNKNOWN", generic })
    expect(text).not.toContain("nothing was resent")
    expect(text).toContain("do not resend blindly")
  })
})

// Real IPC bridge double: behaviour decides what follows the proof.
async function withBridge(behaviour, run) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-bh35-"))
  const token = "d".repeat(64)
  await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
    { mode: 0o600 })
  const server = createServer((socket) => {
    socket.on("error", () => {})
    socket.setEncoding("utf8")
    let text = ""
    socket.on("data", (chunk) => {
      text += chunk
      const lines = text.split("\n").filter(Boolean)
      if (lines.length === 1) {
        if (behaviour === "garbage-before-proof") {
          socket.write("not json\n")
          return
        }
        if (behaviour === "hang-before-proof") return
        const hello = JSON.parse(lines[0])
        socket.write(`${JSON.stringify({ proof:
          createHmac("sha256", token)
            .update(`server:${hello.nonce}`).digest("hex") })}\n`)
      } else if (lines.length === 2) {
        if (behaviour === "garbage-after-command")
          socket.write("not json\n")
        else if (behaviour === "invalid-reply-after-command")
          socket.write(`${JSON.stringify({
            requestId: "request-bh35", ok: true,
            siteId: "duckai" })}\n`)
        else if (behaviour === "close-after-command") socket.end()
        // hang-after-command: never reply; client timer fires.
      }
    })
  })
  const ipcPath = join(dir, "bridge.sock")
  await new Promise((resolve) => server.listen(ipcPath, resolve))
  try {
    await run({ tokenFile: join(dir, "existing-browser.token"),
      ipcPath })
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}
const chatCommand = { type: "chat-turn", requestId: "request-bh35",
  siteId: "duckai", model: { label: "Model X", value: "model-x" },
  prompt: "hello" }
const pingCommand = { type: "ping", requestId: "request-bh35" }

describe("M34-2 producer stamps dispatch truth on the wire boundary", () => {
  test("chat timeout after the command is dispatch-uncertain, exact stage", async () => {
    await withBridge("hang-after-command", async (paths) => {
      const error = await sendExistingBrowserCommand(chatCommand,
        { paths, timeoutMs: 1_000 }).catch((caught) => caught)
      expect(error.message).toBe("EXISTING_BROWSER_TIMEOUT")
      expect(error.innerStage).toBe("op-deadline")
      expect(error.dispatched).toBeNull()
      expect(error.dispatchAttempted).toBe(true)
      expect(error.dispatchState).toBe("uncertain")
      expect(error.notDispatched).toBeUndefined()
      expect(error.automaticRetry).toBe(false)
    })
  }, 10_000)

  test("chat malformed/invalid/lost reply after the command is uncertain", async () => {
    for (const behaviour of ["garbage-after-command",
      "invalid-reply-after-command", "close-after-command"]) {
      await withBridge(behaviour, async (paths) => {
        const error = await sendExistingBrowserCommand(chatCommand,
          { paths }).catch((caught) => caught)
        expect(error.message, behaviour)
          .toStartWith("EXISTING_BROWSER_RESPONSE_INVALID")
        expect(error.innerStage).toBe("reply-shape")
        expect(error.dispatched).toBeNull()
        expect(error.dispatchAttempted).toBe(true)
        expect(error.dispatchState).toBe("uncertain")
        expect(error.automaticRetry).toBe(false)
      })
    }
  })

  test("pre-wire and non-chat failures are proven not-dispatched", async () => {
    await withBridge("garbage-before-proof", async (paths) => {
      const error = await sendExistingBrowserCommand(chatCommand,
        { paths }).catch((caught) => caught)
      expect(error.message).toBe("EXISTING_BROWSER_RESPONSE_INVALID")
      expect(error.innerStage).toBe("reply-shape")
      expect(error.dispatched).toBe(false)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.notDispatched).toBe(true)
      expect(error.dispatchState).toBe("not-dispatched")
    })
    await withBridge("hang-before-proof", async (paths) => {
      const error = await sendExistingBrowserCommand(chatCommand,
        { paths, timeoutMs: 1_000 }).catch((caught) => caught)
      expect(error.message).toBe("EXISTING_BROWSER_TIMEOUT")
      expect(error.innerStage).toBe("op-deadline")
      expect(error.dispatched).toBe(false)
      expect(error.notDispatched).toBe(true)
    })
    await withBridge("garbage-after-command", async (paths) => {
      const error = await sendExistingBrowserCommand(pingCommand,
        { paths }).catch((caught) => caught)
      expect(error.message).toBe("EXISTING_BROWSER_RESPONSE_INVALID")
      expect(error.dispatched).toBe(false)
      expect(error.notDispatched).toBe(true)
    })
  }, 10_000)
})

describe("M34-3 bundle --out only replaces empty or genuine bundle files", () => {
  const fakeDoctor = async () => ({ ok: true, checks: [], sites: [] })
  async function withRoot(fn) {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-bh35-"))
    try { return await fn(root) }
    finally { await rm(root, { recursive: true, force: true }) }
  }

  test("schema string alone, partial shape and truncated bundle are refused untouched", async () => {
    await withRoot(async (root) => {
      const cases = [
        `{"schema": "${BUG_BUNDLE_SCHEMA}", "note": "owner document"}`,
        `{"schema": "${BUG_BUNDLE_SCHEMA}"}`,
        // Genuine head, truncated tail: full parse must fail.
        `{"schema": "${BUG_BUNDLE_SCHEMA}", "generatedAt": `
          + `"2026-12-26T00:00:00.000Z", "monitor": {"events": [`,
        `owner notes quoting "schema": "${BUG_BUNDLE_SCHEMA}" here`
      ]
      for (const [index, content] of cases.entries()) {
        const target = join(root, `victim-${index}.json`)
        await writeFile(target, content)
        const error = await writeBugBundle(
          { root, doctor: fakeDoctor, out: target })
          .catch((caught) => caught)
        expect(error.message, `case ${index}`)
          .toStartWith("BROWSER_BUG_MONITOR_TARGET_REFUSED:")
        expect(error.message).toContain(
          "innerStage=bundle-out-existing-file-check")
        expect(error.message).toContain("Next step:")
        expect(await readFile(target, "utf8")).toBe(content)
      }
    })
  })

  test("empty file and genuine previous bundle may be replaced; symlink refused", async () => {
    await withRoot(async (root) => {
      const empty = join(root, "empty.json")
      await writeFile(empty, "")
      const first = await writeBugBundle(
        { root, doctor: fakeDoctor, out: empty })
      expect(JSON.parse(await readFile(empty, "utf8")).schema)
        .toBe(BUG_BUNDLE_SCHEMA)
      expect(first.path).toBe(empty)
      // The genuine bundle just written may be replaced again.
      const second = await writeBugBundle(
        { root, doctor: fakeDoctor, out: empty })
      expect(second.bundle.schema).toBe(BUG_BUNDLE_SCHEMA)
      // A symlink naming even a genuine bundle is refused and its
      // target is never followed or touched.
      const before = await readFile(empty, "utf8")
      const link = join(root, "link.json")
      await symlink(empty, link)
      await expect(writeBugBundle(
        { root, doctor: fakeDoctor, out: link }))
        .rejects.toThrow(/BROWSER_BUG_MONITOR_UNSAFE/)
      expect(await readFile(empty, "utf8")).toBe(before)
    })
  })
})
