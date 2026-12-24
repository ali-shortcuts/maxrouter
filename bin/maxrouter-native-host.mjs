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
//
// Extension popup: the extension cannot read local files, so this
// host also answers bounded extension-initiated popup-status /
// popup-export native messages with the sanitized bug-monitor
// summary/export (extension-popup.mjs, allowlist only). Bridge-level
// failures only this host can name exactly (reply refused by
// validation, IPC timeout, malformed authenticated command) are
// recorded as bug-monitor particles naming the exact stage and
// rejected field; unauthenticated handshake refusals are not
// recorded, so a local squatter cannot flood the monitor.
// Startup failures are never a silent exit 1: token refusal,
// IPC claim lost and listen failure each get a precise coded
// stderr line, a distinct exit code, and (except claim-lost,
// which must not overwrite the serving host's record) a coded
// native-host-status.json in the config directory that the
// client reads to name the exact failure. No token value, path
// or secret is ever written to stderr or the status file.
import { createServer } from "node:net"
import { readFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { handleSelfUpdateRequest } from "../src/browser/self-update.mjs"
import {
  EXISTING_BROWSER_LIMITS, NativeMessageDecoder, encodeNativeMessage,
  existingBrowserCommandMac, existingBrowserIpcPath,
  existingBrowserIpcTimeoutMs, existingBrowserPaths,
  existingBrowserProof, existingBrowserMacMatches,
  listenExistingBrowserIpc, nativeHostFailure, writeNativeHostStatus,
  readExistingBrowserToken, validExistingBrowserNonce,
  validateExistingBrowserCommand, validateExistingBrowserResponse
} from "../src/browser/existing-browser.mjs"
import {
  bridgeBugParticle, bridgeResponseField, collectPopupExport,
  collectPopupStatus, popupRequestRejection, validatePopupRequest
} from "../src/browser/extension-popup.mjs"
import { recordBugEvent } from "../src/browser/bug-monitor.mjs"
import { ensureProfileRootMigrated } from "../src/browser/profiles.mjs"

// One-root migration first: the token/manifest may still live in a
// previous config folder; move them under ~/.local/share/maxrouter/
// before resolving paths. Failure leaves legacy paths authoritative
// for profiles; setup can be re-run to rewrite token/manifest.
await ensureProfileRootMigrated().catch(() => null)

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
// Last authenticated client's reported version (two-number shape
// only), for the popup. Unknown until a client reports one on its
// command; never guessed from this host's own package version.
let lastClientVersion = "unknown"
let lastClientSeenAt = null
let lastExtensionVersion = "unknown"
// Fire-and-forget: recording observes the bridge, never stalls or
// breaks it.
function recordBridgeFailure(fields) {
  try {
    void Promise.resolve(recordBugEvent(bridgeBugParticle({
      extensionVersion: lastExtensionVersion, hostVersion,
      clientVersion: lastClientVersion, ...fields })))
      .catch(() => {})
  } catch {}
}
function sendNative(value) {
  try { process.stdout.write(encodeNativeMessage(value)) } catch {}
}
// Bounded popup concurrency: each request reads the monitor
// files, so an extension-side flood must not queue unbounded
// file reads in this host. Excess requests fail precisely.
let popupInFlight = 0
const MAX_POPUP_IN_FLIGHT = 4
async function handlePopupRequest(message) {
  if (popupInFlight >= MAX_POPUP_IN_FLIGHT) {
    const requestId = typeof message?.requestId === "string"
      ? message.requestId : "invalid"
    sendNative({ type: "popup-result", requestId, ok: false,
      error: "EXISTING_BROWSER_POPUP_BUSY" })
    return
  }
  popupInFlight++
  try { await handlePopupRequestBounded(message) }
  finally { popupInFlight-- }
}
async function handlePopupRequestBounded(message) {
  let request
  try { request = validatePopupRequest(message) }
  catch {
    // Always answer: a silent drop left the popup waiter to time
    // out with a generic failure instead of the precise refusal.
    const rejection = popupRequestRejection(message)
    recordBridgeFailure({ commandType: rejection.commandType,
      code: rejection.error, field: rejection.field,
      dispatched: false })
    sendNative({ type: "popup-result", requestId: rejection.requestId,
      ok: false, error: rejection.error })
    return
  }
  try {
    const payload = request.type === "popup-status"
      ? await collectPopupStatus({ hostVersion,
          clientVersion: lastClientVersion,
          clientSeenAt: lastClientSeenAt })
      : await collectPopupExport({ hostVersion,
          clientVersion: lastClientVersion })
    sendNative({ type: "popup-result", requestId: request.requestId,
      ok: true, payload })
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]{2,63}$/
      .test(String(error?.message || "").split(":", 1)[0])
      ? String(error.message).split(":", 1)[0]
      : "EXISTING_BROWSER_POPUP_FAILED"
    recordBridgeFailure({ commandType: request.type, code,
      dispatched: false })
    sendNative({ type: "popup-result", requestId: request.requestId,
      ok: false, error: code })
  }
}
const decoder = new NativeMessageDecoder()
// Self-update requests come from the extension popup (via the
// background worker), not from the CLI IPC: this host owns them
// because it knows the exact install folder it was started from
// (the package root above bin/) and can check/download/verify/
// replace those files. The request shape is closed
// ({type, requestId} only — see self-update.mjs), so no URL,
// version or path from the extension can influence the pinned
// GitHub release download. Update state/backups live under the
// owner-only config directory, never in the install folder.
const installRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const updateStateDir = join(basePaths.configDir, "updates")
// Set once this host owns the IPC socket; only the owner removes it.
let ownedIpcPath = null
// Self-update applies in flight. Exiting mid-apply (extension
// close, stdin end, decoder/server error) can leave half-old/
// half-new install files and a stale update.lock with no rollback
// run, so every exit path after the IPC claim waits for applies
// to settle first. The set is bounded by the extension's own
// one-update-at-a-time worker plus the on-disk update lock.
const inFlightSelfUpdates = new Set()
let exitRequested = false
function exitWhenUpdateSettles(code) {
  if (exitRequested) return
  exitRequested = true
  if (!inFlightSelfUpdates.size) process.exit(code)
  void Promise.allSettled([...inFlightSelfUpdates])
    .then(() => process.exit(code))
}
process.stdin.on("end", () => {
  // Stop accepting new IPC commands while a self-update apply
  // settles; existing connections keep their own bounds.
  try { server?.close() } catch {}
  if (ownedIpcPath) {
    try { rmSync(ownedIpcPath, { force: true }) } catch {}
  }
  exitWhenUpdateSettles(0)
})

// One coded line on stderr (visible in manual runs and browser
// native-host logs), the status record for the client, and the
// failure's distinct exit code. Guidance is fixed text from
// existing-browser.mjs; the underlying error message (which can
// carry paths) is never echoed.
async function exitNativeHostFailure(stage, error, { record = true } = {}) {
  const failure = nativeHostFailure(stage, error)
  try {
    process.stderr.write(`maxrouter-native-host: ${failure.code} `
      + `stage=${failure.stage}`
      + `${failure.errno ? ` errno=${failure.errno}` : ""}: `
      + `${failure.guidance}\n`)
  } catch {}
  await writeNativeHostStatus(basePaths.configDir,
    { state: "failed", failure, hostVersion, record })
  process.exit(failure.exitCode)
}
let token
try { token = await readExistingBrowserToken(basePaths.tokenFile) }
catch (error) { await exitNativeHostFailure("token", error) }
const ipcPath = existingBrowserIpcPath(basePaths, token)
if (process.platform !== "win32") {
  // The socket must never be group/world accessible, not even in the
  // window between bind and chmod: create it under a private umask
  // inside a verified owner-only directory (listenExistingBrowserIpc).
  process.umask(0o077)
}
let server = null
const MAX_CONNECTIONS = 16
let connections = 0
server = createServer((socket) => {
  if (connections >= MAX_CONNECTIONS) { socket.destroy(); return }
  connections++
  socket.on("close", () => { connections-- })
  let text = ""
  let nonce = null
  let handled = false
  let pendingRequestId = null
  // Absolute handshake deadline, not an idle timeout: a
  // slow-loris client dribbling one byte every few seconds
  // previously held one of the bounded connection slots
  // forever. The bound clears once a command is accepted,
  // because a chat turn legitimately runs far longer.
  const handshakeTimer = setTimeout(() => socket.destroy(), 15_000)
  handshakeTimer.unref?.()
  // Client went away mid-command: drop its pending waiter now
  // instead of holding the requestId until the command timeout
  // (up to ~10 minutes). The extension op itself is unaffected;
  // its late reply finds no waiter and is ignored, exactly as
  // after a timeout. Idempotent: both events below may fire.
  const dropPendingWaiter = () => {
    clearTimeout(handshakeTimer)
    if (pendingRequestId !== null) {
      const waiter = pending.get(pendingRequestId)
      if (waiter) {
        pending.delete(pendingRequestId)
        waiter.reject(new Error("EXISTING_BROWSER_CLIENT_GONE"))
      }
      pendingRequestId = null
    }
  }
  socket.on("close", dropPendingWaiter)
  // A client that vanishes mid-command does not always surface
  // as a clean close first: on a Windows named pipe (and on a
  // Unix socket closed with unread data) the disconnect can
  // arrive as an ECONNRESET/EPIPE 'error' event. With no error
  // listener that event is thrown and kills this host, taking
  // every other pending waiter with it; handle it as the same
  // deterministic disconnect cleanup, then destroy so 'close'
  // still releases the connection slot.
  socket.on("error", () => {
    dropPendingWaiter()
    socket.destroy()
  })
  socket.setEncoding("utf8")
  const refuse = (code) => {
    handled = true
    socket.end(`${JSON.stringify({ requestId: "invalid", ok: false, error: code })}\n`)
  }
  socket.on("data", async (chunk) => {
    if (handled) return
    text += chunk
    // Bounded to fit one maximal prompt/reply line, never unbounded.
    if (text.length > EXISTING_BROWSER_LIMITS.ipcChars) return refuse("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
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
      clearTimeout(handshakeTimer)
      const startedAt = Date.now()
      let commandType = "ping"
      let commandSiteId = null
      try {
        if (!existingBrowserMacMatches(request?.mac,
          existingBrowserCommandMac(token, nonce, request?.command)))
          throw new Error("EXISTING_BROWSER_UNAUTHORIZED")
        // Authenticated client identity for the popup: a client may
        // report its two-number version on the command. The MAC
        // above covers the command exactly as sent; the annotation
        // is recorded here and stripped before validation/forward,
        // whose closed shapes have no clientVersion entry.
        const rawCommand = request.command
        let wireCommand = rawCommand
        if (rawCommand && typeof rawCommand === "object"
          && !Array.isArray(rawCommand)
          && Object.hasOwn(rawCommand, "clientVersion")) {
          if (/^\d+\.\d+$/.test(rawCommand.clientVersion || ""))
            lastClientVersion = rawCommand.clientVersion
          const { clientVersion: _annotation, ...rest } = rawCommand
          wireCommand = rest
        }
        lastClientSeenAt = new Date().toISOString()
        if (typeof wireCommand?.type === "string")
          commandType = wireCommand.type
        if (typeof wireCommand?.siteId === "string")
          commandSiteId = wireCommand.siteId
        const command = validateExistingBrowserCommand(wireCommand)
        commandType = command.type
        commandSiteId = command.siteId ?? null
        if (pending.has(command.requestId)) {
          const duplicate = new Error("EXISTING_BROWSER_COMMAND_INVALID")
          duplicate.field = "requestId"
          throw duplicate
        }
        const response = await new Promise((resolve, reject) => {
          // The command's own bounded timeoutMs plus the bridge
          // margin (capped); tab commands keep the 15s bound.
          const timer = setTimeout(() => {
            pending.delete(command.requestId)
            pendingRequestId = null
            reject(new Error("EXISTING_BROWSER_TIMEOUT"))
          }, existingBrowserIpcTimeoutMs(command))
          pendingRequestId = command.requestId
          pending.set(command.requestId, {
            type: command.type, socket,
            resolve: (value) => {
              clearTimeout(timer); pendingRequestId = null; resolve(value)
            },
            reject: (error) => {
              clearTimeout(timer); pendingRequestId = null; reject(error)
            }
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
        // Bridge particle for authenticated failures the client
        // cannot name exactly (reply validation, timeout, malformed
        // command). Unauthorized is unauthenticated by definition
        // and is never recorded (squatter flood guard).
        if (code !== "EXISTING_BROWSER_UNAUTHORIZED")
          recordBridgeFailure({ commandType, siteId: commandSiteId,
            code, field: error?.field ?? null,
            durationMs: Date.now() - startedAt,
            dispatched: commandType === "chat-turn"
              && code !== "EXISTING_BROWSER_COMMAND_INVALID"
              && code !== "EXISTING_BROWSER_SITE_INVALID"
              && code !== "EXISTING_BROWSER_SITE_UNSUPPORTED"
              ? null : false })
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
catch (error) { await exitNativeHostFailure("ipc-listen", error) }
if (!claimed) {
  // Another live host owns the bridge and keeps serving: exit
  // distinctly, but never overwrite its serving status record.
  await exitNativeHostFailure("ipc-claim", null, { record: false })
}
if (process.platform !== "win32") ownedIpcPath = ipcPath
await writeNativeHostStatus(basePaths.configDir,
  { state: "serving", hostVersion })
server.on("error", (error) => {
  const failure = nativeHostFailure("ipc-serve", error)
  try {
    process.stderr.write(`maxrouter-native-host: ${failure.code} `
      + `stage=${failure.stage}`
      + `${failure.errno ? ` errno=${failure.errno}` : ""}: `
      + `${failure.guidance}\n`)
  } catch {}
  void writeNativeHostStatus(basePaths.configDir,
    { state: "failed", failure, hostVersion })
    .finally(() => exitWhenUpdateSettles(failure.exitCode))
})
// Stdin handling starts only now, after this host owns the IPC
// endpoint. Native messages sent before the claim stay buffered
// in the pipe (they are small and bounded); a second host that
// loses the claim above exits before reading any of them, so it
// can never start a self-update apply it would abandon.
process.stdin.on("data", (chunk) => {
  let messages
  try { messages = decoder.push(chunk) }
  catch (error) {
    // A frame past the bound (or malformed) desyncs the native
    // stream, so this host must exit — but pending IPC clients get
    // the precise code first, never a bare closed-socket
    // RESPONSE_INVALID for a legal-but-oversized answer.
    const code = /^[A-Z][A-Z0-9_]{2,63}$/
      .test(String(error?.message || "").split(":", 1)[0])
      ? String(error.message).split(":", 1)[0]
      : "EXISTING_BROWSER_RESPONSE_INVALID"
    for (const [requestId, waiter] of pending) {
      try {
        waiter.socket?.end(`${JSON.stringify(
          { requestId, ok: false, error: code })}\n`)
      } catch {}
    }
    pending.clear()
    exitWhenUpdateSettles(1); return
  }
  for (const message of messages) {
    if (message?.type === "popup-status"
      || message?.type === "popup-export") {
      void handlePopupRequest(message)
      continue
    }
    if (message?.type === "self-update-check"
      || message?.type === "self-update-apply") {
      // One self-update at a time in this host: the worker
      // already serializes, so a second concurrent request is
      // a flood/bug and fails precisely instead of queueing
      // unbounded downloads behind the on-disk lock.
      if (inFlightSelfUpdates.size > 0) {
        sendNative({ requestId: typeof message.requestId === "string"
            ? message.requestId : "invalid",
          ok: false, error: "SELF_UPDATE_IN_PROGRESS" })
        continue
      }
      const run = handleSelfUpdateRequest(message, {
        installRoot, stateDir: updateStateDir
      }).then((reply) => {
        try { process.stdout.write(encodeNativeMessage(reply)) }
        catch {}
      })
      inFlightSelfUpdates.add(run)
      void run.finally(() => inFlightSelfUpdates.delete(run))
      continue
    }
    const waiter = pending.get(message?.requestId)
    if (!waiter) continue
    pending.delete(message.requestId)
    try {
      const validated = validateExistingBrowserResponse(
        message, message.requestId, waiter.type)
      if (/^\d+\.\d+$/.test(validated.extensionVersion || ""))
        lastExtensionVersion = validated.extensionVersion
      waiter.resolve(validated)
    } catch (error) {
      // Name the exact rejected field on the error so the IPC
      // handler records it in the monitor particle.
      try {
        error.field = bridgeResponseField(message, waiter.type)
        error.validationField = error.field
      } catch {}
      waiter.reject(error)
    }
  }
})

