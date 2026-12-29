import { test, expect } from "bun:test"
import { spawnSync } from "node:child_process"
import { optionsFor } from "../opencode2.mjs"
import { stripScopeHeaders, setScopeHeader } from "../src/browser/conversations.mjs"
import { chunkToolResult, verifyChunkManifest } from "../src/browser/tool-result-chunking.mjs"
import { browserChatRequest } from "../integrations/deepseek-harness/bridge.ts"
import { accountSlotPlugin } from "../index.mjs"
import { createAccountRegistry, mergeLegacyConnections, addAccount }
  from "../src/browser/accounts.mjs"
import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"

const dshBase = {
  provider: "maxrouter-gemma", model: "ui2-x", sessionId: "s1",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [{ name: "read", parameters: { type: "object" } }],
}

test("DSH bridge: string content, null toolChoice, required without tools", () => {
  const req = browserChatRequest({ ...dshBase, toolChoice: null,
    messages: [{ role: "user", content: "plain string" }] })
  expect(req.messages).toEqual([{ role: "user", content: "plain string" }])
  expect(() => browserChatRequest({ ...dshBase, tools: [], toolChoice: "required" }))
    .toThrow("BROWSER_TOOL_SCHEMA_INVALID")
  const none = browserChatRequest({ ...dshBase, toolChoice: "none" })
  expect(none.tools).toBeUndefined()
})

test("optionsFor: mixed flat + per-site config merges, never fails all sites", () => {
  const mixed = { existingBrowser: false, timeoutMs: 5000,
    duckai: { timeoutMs: 9000 }, gemma: {} }
  expect(optionsFor("duckai", mixed)).toEqual({ existingBrowser: false, timeoutMs: 9000 })
  expect(optionsFor("gemma", mixed)).toEqual({ existingBrowser: false, timeoutMs: 5000 })
  expect(optionsFor("arena", mixed)).toEqual({ existingBrowser: false, timeoutMs: 5000 })
  expect(optionsFor("duckai", { timeoutMs: 1 })).toEqual({ timeoutMs: 1 })
})

test("scope headers work on a Headers instance, not only plain objects", () => {
  const headers = new Headers({
    "x-maxrouter-conversation-id": "stale", "x-multiverse-agent-scope": "stale",
    "content-type": "application/json",
  })
  stripScopeHeaders(headers)
  expect(headers.get("x-maxrouter-conversation-id")).toBeNull()
  expect(headers.get("x-multiverse-agent-scope")).toBeNull()
  expect(headers.get("content-type")).toBe("application/json")
  setScopeHeader(headers, "x-maxrouter-conversation-id", "abc")
  expect(headers.get("x-maxrouter-conversation-id")).toBe("abc")
})

test("chunking errors carry .code and deliveryId binds tool name + failed", () => {
  const content = "x".repeat(200_000)
  const a = chunkToolResult(content, { toolName: "read", callId: "c1" })
  const b = chunkToolResult(content, { toolName: "edit", callId: "c1" })
  const c = chunkToolResult(content, { toolName: "read", callId: "c1", failed: true })
  expect(new Set([a.manifest.deliveryId, b.manifest.deliveryId, c.manifest.deliveryId]).size).toBe(3)
  expect(verifyChunkManifest(a.manifest)).toBe(true)
  expect(() => verifyChunkManifest({ ...a.manifest, toolName: "edit" })).toThrow()
  let error
  try { chunkToolResult(content, { toolName: "bad name!", callId: "c1" }) } catch (e) { error = e }
  expect(error.code).toBe("BROWSER_TOOL_RESULT_CHUNK_INVALID")
})

test("account slot: inner plugin failure surfaces, absent slot stays empty", async () => {
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { duckai: randomUUID() }, { now: 1_700_000_000_000 })
  registry = addAccount(registry, "duckai",
    { label: "Two", profileId: randomUUID(), now: 1_700_000_000_000 }).registry
  const plugin = accountSlotPlugin("duckai", 2)
  // Invalid option must surface precisely, not as not-registered {}.
  await expect(plugin({}, { accountRegistry: registry, nopeOption: true }))
    .rejects.toThrow()
  const absent = accountSlotPlugin("gemma", 2)
  expect(await absent({}, { accountRegistry: registry })).toEqual({})
})

test("CLI bugs: contradictory flags and unknown site are usage errors", () => {
  // fileURLToPath, not URL.pathname: on Windows pathname is
  // "/D:/a/..." and Node cannot find that module path.
  const cli = fileURLToPath(new URL("../bin/maxrouter.mjs", import.meta.url))
  // Unique per run: a fixed shared tmp path made parallel
  // checkouts contend on one bug-monitor lock/registry.
  const browserDir = mkdtempSync(join(tmpdir(), "maxrouter-host-shape-"))
  const run = (args) => spawnSync("node",
    [cli, ...args],
    { encoding: "utf8", timeout: 60_000, env: { ...process.env, MAXROUTER_BROWSER_DIR: browserDir } })
  for (const args of [
    ["bugs", "export", "timeline"], ["bugs", "--json", "--json"],
    ["bugs", "--limit", "5"], ["bugs", "--site", "nope"],
    ["bugs", "timeline", "--site", "duckai", "--site", "gemma"],
  ]) {
    const result = run(args)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("USAGE_ERROR")
  }
  // Five sequential Node CLI spawns, each importing the full
  // module graph: under parallel-lane/CI load one spawn alone
  // measured ~14s wall, so 30s total timed out with every exit
  // code correct. Assertions unchanged; budget is honest.
}, 120_000)
