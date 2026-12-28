#!/usr/bin/env node
// Protocol output only on stdout. No HTTP listener or upstream API transport.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createMcpServer, mcpStartupFailureCode } from "../src/browser/mcp.mjs"
import { createAccountBrowserHarness } from "../src/browser/harness.mjs"

if (process.argv.length > 2) {
  console.error("USAGE_ERROR: maxrouter-mcp takes no arguments; it serves MCP over stdio.")
  process.exit(1)
}
let harness, server, closing
const close = () => (closing ??= (async () => {
  await server?.close().catch(() => {})
  await harness?.dispose().catch(() => {})
})())
// Startup completion gate: shutdown during harness creation must
// wait for startup to settle before closing/exiting. Closing
// immediately saw harness/server still undefined, resolved at once,
// and exited 0 in the middle of the registry migration inside
// createAccountBrowserHarness — the exact mid-migration death the
// early handlers exist to prevent, now dressed as a clean exit.
let markStartupSettled
const startupSettled = new Promise((resolve) => {
  markStartupSettled = resolve
})
// Signal/stdin handlers are registered BEFORE harness creation, not
// after: registry loading/migration can take time, and a SIGINT,
// SIGTERM, or stdin close during startup must still dispose whatever
// exists and exit cleanly instead of dying mid-migration with the
// default disposition. The wait is bounded by startup itself; a
// second signal keeps the default disposition (force quit). A
// startup failure keeps its exit code 1 instead of shutdown's 0.
const shutdown = () => {
  void (async () => { await startupSettled; await close() })()
    .finally(() => process.exit(process.exitCode ?? 0))
}
process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
process.stdin.once("end", shutdown)
// Transport death is shutdown, never a hang or a crash (H73-11):
// a stdout EPIPE (host closed its read end) previously surfaced as
// an unhandled stream error that killed the process with harness
// dispose skipped, and a stdin error had no handler at all. Both
// take the same bounded close path; the exit code stays whatever
// startup/shutdown already decided (EPIPE on a clean host exit is
// not a server failure).
process.stdout.on("error", shutdown)
process.stdin.on("error", shutdown)
try {
  // Multi-account wiring: the legacy connections map migrates into
  // the durable account registry in place (Account 1, same isolated
  // profile), and every MCP call resolves its account explicitly
  // (omitted `account` = the active account). A corrupt registry
  // refuses startup precisely instead of guessing accounts; it is
  // never overwritten. Registry changes made while this process
  // runs are picked up on restart.
  harness = await createAccountBrowserHarness()
  server = createMcpServer(harness)
  // Transport buffer cap, assessed against legitimate payloads: a
  // maxrouter_chat call resends the full host history (schema allows
  // 200 messages) plus up to 128 tool schemas (262144-byte schema
  // budget) around a prompt seed capped at 120000 characters, so a
  // legitimate single JSON-RPC line can exceed 1 MiB — the old cap
  // killed the transport (and the server) on such a turn. 8 MiB
  // covers that envelope with headroom, stays below the SDK's 10 MiB
  // default, and still bounds a runaway/hostile local client. An
  // over-cap line is reported precisely on stderr (stdout stays
  // protocol-only) and the server exits instead of hanging.
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 8_388_608 })
  transport.onerror = (error) => {
    // Every transport error closes and exits (H73-11): logging and
    // carrying on left a server whose stdio channel was dead --
    // the host waited forever and the harness was never disposed.
    if (String(error?.message ?? "").includes("exceeded maximum size")) {
      console.error("MCP_MESSAGE_TOO_LARGE: one MCP message exceeded the 8 MiB transport limit and the server closed. Shorten the resent history/tool schemas or start a new conversation; nothing was dispatched for that message.")
    } else {
      console.error("MCP_TRANSPORT_ERROR: the stdio transport reported an error and the server closed; no credential or raw error is shown. Restart the MCP host connection; a turn in flight may already have reached the site tab, so check that tab before resending.")
    }
    process.exitCode = 1
    shutdown()
  }
  await server.connect(transport)
  markStartupSettled()
} catch (error) {
  // Surface the precise coded cause (code only): a corrupt registry,
  // untrusted config and a transport failure need different fixes,
  // and the raw message can carry local paths or secrets.
  const code = mcpStartupFailureCode(error)
  console.error(`MCP_START_FAILED: ${code === "MCP_START_FAILED" ? "" : `${code}: `}check local browser configuration, connection references and the account registry. No credential or raw error is shown.`)
  // Set the failure code and release any waiting shutdown BEFORE
  // awaiting close, so a shutdown queued during startup exits 1
  // (this failure), never a clean-looking 0.
  process.exitCode = 1
  markStartupSettled()
  await close()
}
