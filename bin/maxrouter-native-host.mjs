#!/usr/bin/env node
// Chrome/Edge starts this process for the MaxRouter extension only
// (native-host manifest allowed_origins). It bridges length-prefixed
// native messages to a token-authenticated local IPC socket/pipe used by
// the MaxRouter CLI/provider. No network listener, cookie access, or
// page control beyond the extension's narrow open/focus/state and
// bounded discover-models/chat-turn commands.
import { createServer } from "node:net"
import { chmod, mkdir, readFile, rm } from "node:fs/promises"
import { dirname } from "node:path"
import {
  EXISTING_BROWSER_LIMITS, NativeMessageDecoder, encodeNativeMessage,
  existingBrowserIpcTimeoutMs, existingBrowserPaths,
  tokenMatches, validateExistingBrowserCommand, validateExistingBrowserResponse
} from "../src/browser/existing-browser.mjs"

const paths = existingBrowserPaths()
const pending = new Map()
const decoder = new NativeMessageDecoder()
process.stdin.on("data", (chunk) => {
  let messages
  try { messages = decoder.push(chunk) } catch { process.exit(1) }
  for (const message of messages) {
    const waiter = pending.get(message?.requestId)
    if (!waiter) continue
    pending.delete(message.requestId)
    try { waiter.resolve(validateExistingBrowserResponse(message, message.requestId, waiter.type)) }
    catch (error) { waiter.reject(error) }
  }
})
process.stdin.on("end", () => process.exit(0))

let token = ""
try { token = (await readFile(paths.tokenFile, "utf8")).trim() } catch {}
if (token.length < 32) process.exit(1)
if (process.platform !== "win32") {
  await mkdir(dirname(paths.ipcPath), { recursive: true, mode: 0o700 })
  await rm(paths.ipcPath, { force: true })
}
const server = createServer((socket) => {
  let text = ""
  let handled = false
  socket.setEncoding("utf8")
  socket.on("data", async (chunk) => {
    if (handled) return
    text += chunk
    // Bounded to fit one maximal prompt/reply line, never unbounded.
    if (text.length > EXISTING_BROWSER_LIMITS.ipcChars) return socket.destroy()
    if (!text.includes("\n")) return
    handled = true
    try {
      const request = JSON.parse(text.split("\n")[0])
      if (!tokenMatches(request?.token, token)) throw new Error("EXISTING_BROWSER_UNAUTHORIZED")
      const command = validateExistingBrowserCommand(request.command)
      if (pending.has(command.requestId)) throw new Error("EXISTING_BROWSER_COMMAND_INVALID")
      const response = await new Promise((resolve, reject) => {
        // The command's own bounded timeoutMs plus the bridge
        // margin (capped); tab commands keep the 15s bound.
        const timer = setTimeout(() => { pending.delete(command.requestId); reject(new Error("EXISTING_BROWSER_TIMEOUT")) }, existingBrowserIpcTimeoutMs(command))
        pending.set(command.requestId, {
          type: command.type,
          resolve: (value) => { clearTimeout(timer); resolve(value) },
          reject: (error) => { clearTimeout(timer); reject(error) }
        })
        try { process.stdout.write(encodeNativeMessage(command)) }
        catch (error) {
          clearTimeout(timer); pending.delete(command.requestId); reject(error)
        }
      })
      socket.end(`${JSON.stringify(response)}\n`)
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":", 1)[0]) ? String(error.message).split(":", 1)[0] : "EXISTING_BROWSER_FAILED"
      socket.end(`${JSON.stringify({ requestId: "invalid", ok: false, error: code })}\n`)
    }
  })
})
server.listen(paths.ipcPath, async () => {
  if (process.platform !== "win32") await chmod(paths.ipcPath, 0o600).catch(() => {})
})
server.on("error", () => process.exit(1))
