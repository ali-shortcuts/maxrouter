#!/usr/bin/env node
// Chrome/Edge starts this process for the MaxRouter extension only
// (native-host manifest allowed_origins). It bridges length-prefixed
// native messages to a token-authenticated local IPC socket/pipe used by
// the MaxRouter CLI/provider. No network listener, cookie access, or
// page control beyond the extension's narrow open/focus/state and
// bounded discover-models/chat-turn commands.
//
// IPC authentication never carries the token: the client opens with
// a fresh nonce, this host proves token knowledge with an HMAC over
// it, and only then does the client send its command with its own
// nonce-bound HMAC (see existing-browser.mjs). A squatter on the
// socket/pipe therefore never receives a command or prompt, and the
// Windows pipe name itself is bound to the token by hash.
import { createServer } from "node:net"
import { readFileSync, rmSync } from "node:fs"
import {
  EXISTING_BROWSER_LIMITS, NativeMessageDecoder, encodeNativeMessage,
  existingBrowserCommandMac, existingBrowserIpcPath,
  existingBrowserIpcTimeoutMs, existingBrowserPaths,
  existingBrowserProof, existingBrowserMacMatches,
  listenExistingBrowserIpc,
  readExistingBrowserToken, validExistingBrowserNonce,
  validateExistingBrowserCommand, validateExistingBrowserResponse
} from "../src/browser/existing-browser.mjs"

const basePaths = existingBrowserPaths()
// This host's own package version (two-number display form), reported
// on ping so a stale tarball/clone copy beside a newer plugin copy
// surfaces as named version skew, not a generic bridge failure.
const hostVersion = (() => {
  try {
    const pkg = JSON.parse(readFileSync(
      new URL("../package.json", import.meta.url), "utf8"))
    const match = /^(\d+)\.(\d+)(?:\.\d+)?/.exec(String(pkg.version || ""))
    return match ? `${match[1]}.${match[2]}` : "unknown"
  } catch { return "unknown" }
})()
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
// Set once this host owns the IPC socket; only the owner removes it.
let ownedIpcPath = null
process.stdin.on("end", () => {
  if (ownedIpcPath) {
    try { rmSync(ownedIpcPath, { force: true }) } catch {}
  }
  process.exit(0)
})

let token
try { token = await readExistingBrowserToken(basePaths.tokenFile) }
catch { process.exit(1) }
const ipcPath = existingBrowserIpcPath(basePaths, token)
if (process.platform !== "win32") {
  // The socket must never be group/world accessible, not even in the
  // window between bind and chmod: create it under a private umask
  // inside a verified owner-only directory (listenExistingBrowserIpc).
  process.umask(0o077)
}
const MAX_CONNECTIONS = 16
let connections = 0
const server = createServer((socket) => {
  if (connections >= MAX_CONNECTIONS) { socket.destroy(); return }
  connections++
  socket.on("close", () => { connections-- })
  let text = ""
  let nonce = null
  let handled = false
  // A connection that never completes the handshake/command lines is
  // dropped; the bound clears once a command is accepted, because a
  // chat turn legitimately runs far longer than the handshake.
  socket.setTimeout(15_000, () => socket.destroy())
  socket.setEncoding("utf8")
  const refuse = (code) => {
    handled = true
    socket.end(`${JSON.stringify({ requestId: "invalid", ok: false, error: code })}\n`)
  }
  socket.on("data", async (chunk) => {
    if (handled) return
    text += chunk
    // Bounded to fit one maximal prompt/reply line, never unbounded.
    if (text.length > EXISTING_BROWSER_LIMITS.ipcChars) return socket.destroy()
    let newline
    while (!handled && (newline = text.indexOf("\n")) !== -1) {
      const line = text.slice(0, newline)
      text = text.slice(newline + 1)
      let request
      try { request = JSON.parse(line) }
      catch { return refuse("EXISTING_BROWSER_COMMAND_INVALID") }
      if (nonce === null) {
        if (request?.hello !== "maxrouter-existing-browser"
          || !validExistingBrowserNonce(request?.nonce)
          || Object.keys(request).length !== 2)
          return refuse("EXISTING_BROWSER_UNAUTHORIZED")
        nonce = request.nonce
        socket.write(`${JSON.stringify(
          { proof: existingBrowserProof(token, nonce) })}\n`)
        continue
      }
      handled = true
      socket.setTimeout(0)
      try {
        if (!existingBrowserMacMatches(request?.mac,
          existingBrowserCommandMac(token, nonce, request?.command)))
          throw new Error("EXISTING_BROWSER_UNAUTHORIZED")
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
        socket.end(`${JSON.stringify(command.type === "ping" && response.ok
          ? { ...response, hostVersion } : response)}\n`)
      } catch (error) {
        const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":", 1)[0]) ? String(error.message).split(":", 1)[0] : "EXISTING_BROWSER_FAILED"
        socket.end(`${JSON.stringify({ requestId: "invalid", ok: false, error: code })}\n`)
      }
    }
  })
})
// Claim the IPC endpoint without stealing it: a second browser or
// profile starting its own native host finds the first host's live
// socket, exits, and leaves it serving; only a stale socket left by
// a dead host is reclaimed.
let claimed
try { claimed = await listenExistingBrowserIpc(server, ipcPath) }
catch { process.exit(1) }
if (!claimed) process.exit(1)
if (process.platform !== "win32") ownedIpcPath = ipcPath
server.on("error", () => process.exit(1))
