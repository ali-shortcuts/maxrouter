#!/usr/bin/env node
// Protocol output only on stdout. No HTTP listener or upstream API transport.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { BrowserHarness, readHarnessConnections } from "../src/browser/harness.mjs"
import { loadAccountRegistry } from "../src/browser/host-accounts.mjs"

if (process.argv.length > 2) {
  console.error("USAGE_ERROR: maxrouter-mcp takes no arguments; it serves MCP over stdio.")
  process.exit(1)
}
let harness, server, closing
const close = () => (closing ??= (async () => {
  await server?.close().catch(() => {})
  await harness?.dispose().catch(() => {})
})())
try {
  // Multi-account wiring: the legacy connections map migrates into
  // the durable account registry in place (Account 1, same isolated
  // profile), and every MCP call resolves its account explicitly
  // (omitted `account` = the active account). A corrupt registry
  // refuses startup precisely instead of guessing accounts; it is
  // never overwritten. Registry changes made while this process
  // runs are picked up on restart.
  const connections = readHarnessConnections()
  const { registry, leases } = await loadAccountRegistry({ connections })
  harness = new BrowserHarness({
    connections, accountRegistry: registry, accountLeases: leases
  })
  server = createMcpServer(harness)
  const shutdown = () => { void close().finally(() => process.exit(0)) }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
  process.stdin.once("end", shutdown)
  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 1_048_576 }))
} catch {
  console.error("MCP_START_FAILED: check local browser configuration, connection references and the account registry. No credential or raw error is shown.")
  await close()
  process.exitCode = 1
}
