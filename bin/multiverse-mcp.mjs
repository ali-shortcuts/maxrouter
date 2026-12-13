#!/usr/bin/env node
// Protocol output only on stdout. No HTTP listener or upstream API transport.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createMcpServer } from "../src/browser/mcp.mjs"
import { BrowserHarness } from "../src/browser/harness.mjs"

if (process.argv.length > 2) {
  console.error("USAGE_ERROR: multiverse-mcp takes no arguments; it serves MCP over stdio.")
  process.exit(1)
}
let harness, server, closing
const close = () => (closing ??= (async () => {
  await server?.close().catch(() => {})
  await harness?.dispose().catch(() => {})
})())
try {
  harness = new BrowserHarness()
  server = createMcpServer(harness)
  const shutdown = () => { void close().finally(() => process.exit(0)) }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
  process.stdin.once("end", shutdown)
  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 1_048_576 }))
} catch {
  console.error("MCP_START_FAILED: check local browser configuration and connection references. No credential or raw error is shown.")
  await close()
  process.exitCode = 1
}
