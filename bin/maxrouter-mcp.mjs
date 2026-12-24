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
// Signal/stdin handlers are registered BEFORE harness creation, not
// after: registry loading/migration can take time, and a SIGINT,
// SIGTERM, or stdin close during startup must still dispose whatever
// exists and exit cleanly instead of dying mid-migration with the
// default disposition.
const shutdown = () => { void close().finally(() => process.exit(0)) }
process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
process.stdin.once("end", shutdown)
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
    if (String(error?.message ?? "").includes("exceeded maximum size")) {
      console.error("MCP_MESSAGE_TOO_LARGE: one MCP message exceeded the 8 MiB transport limit and the server closed. Shorten the resent history/tool schemas or start a new conversation; nothing was dispatched for that message.")
      void close().finally(() => process.exit(1))
    } else {
      console.error("MCP_TRANSPORT_ERROR: the stdio transport reported an error; no credential or raw error is shown.")
    }
  }
  await server.connect(transport)
} catch (error) {
  // Surface the precise coded cause (code only): a corrupt registry,
  // untrusted config and a transport failure need different fixes,
  // and the raw message can carry local paths or secrets.
  const code = mcpStartupFailureCode(error)
  console.error(`MCP_START_FAILED: ${code === "MCP_START_FAILED" ? "" : `${code}: `}check local browser configuration, connection references and the account registry. No credential or raw error is shown.`)
  await close()
  process.exitCode = 1
}
