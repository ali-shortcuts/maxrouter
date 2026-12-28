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
  existingBrowserIpcErrorReply,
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
// A reply that cannot cross the 1 MiB native cap must never be
// silently dropped (H73-8: an unbounded self-update package-invalid
// detail left the popup waiter hanging to its timeout with no code
// at all). Shrink to a bounded fallback that preserves the exact
// requestId, the coded error (SELF_UPDATE_* stays valid for the
// worker's update-state check) and the detail's why/where/inner
// stage/next step/problem count, with problem paths truncated and
// the truncation named, instead of losing the whole verdict.
function boundedNativeFallback(value) {
  const boundedText = (text, cap) => typeof text === "string"
    ? text.slice(0, cap) : undefined
  const detail = value?.detail && typeof value.detail === "object"
    && !Array.isArray(value.detail) ? value.detail : null
  const problems = Array.isArray(detail?.problems)
    ? detail.problems.slice(0, 20).map((problem) => ({
        ...(boundedText(problem?.kind, 64) !== undefined
          ? { kind: boundedText(problem.kind, 64) } : {}),
        ...(boundedText(problem?.path, 256) !== undefined
          ? { path: boundedText(problem.path, 256) } : {}),
        ...(boundedText(problem?.referencedBy, 256) !== undefined
          ? { referencedBy: boundedText(problem.referencedBy, 256) }
          : {})
      }))
    : undefined
  return {
    ...(boundedText(value?.type, 64) !== undefined
      ? { type: boundedText(value.type, 64) } : {}),
    requestId: boundedText(value?.requestId, 80) ?? "invalid",
    ok: false,
    error: /^[A-Z][A-Z0-9_]{2,63}$/.test(value?.error || "")
      ? value.error : "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
    errorStage: "reply-shape",
    ...(detail ? { detail: {
      ...(boundedText(detail.why, 512) !== undefined
        ? { why: boundedText(detail.why, 512) } : {}),
      ...(boundedText(detail.where, 512) !== undefined
        ? { where: boundedText(detail.where, 512) } : {}),
      ...(boundedText(detail.innerStage, 64) !== undefined
        ? { innerStage: boundedText(detail.innerStage, 64) } : {}),
      ...(boundedText(detail.nextStep, 512) !== undefined
        ? { nextStep: boundedText(detail.nextStep, 512) } : {}),
      ...(Number.isInteger(detail.problemCount)
          && detail.problemCount >= 0
        ? { problemCount: detail.problemCount } : {}),
      ...(problems ? { problems } : {}),
      detailTruncated: true
    } } : {})
  }
}
function sendNative(value) {
  try { process.stdout.write(encodeNativeMessage(value)) }
  catch {
    try {
      process.stdout.write(
        encodeNativeMessage(boundedNativeFallback(value)))
    } catch {}
  }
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
      error: "EXISTING_BROWSER_POPUP_BUSY",
      errorStage: "op-in-flight" })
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
      ok: false, error: rejection.error,
      errorStage: "request-shape",
      ...(rejection.field ? { field: rejection.field } : {}) })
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
      ok: false, error: code, errorStage: "unexpected-error" })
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
// Declared before the stdin-end handler below, not beside
// createServer further down: the token read between them is a
// top-level await, and stdin can end during it (extension closed
// during startup). A handler referencing a later `let server`
// would throw a TDZ ReferenceError — optional chaining does not
// save a temporal-dead-zone read — crashing the host with a stack
// instead of the clean exit-0 this handler exists for.
let server = null
// Self-update applies in flight. Exiting mid-apply (extension
// close, stdin end, decoder/server error) can leave half-old/
// half-new install files and a stale update.lock with no rollback
// run, so every exit path after the IPC claim waits for applies
// to settle first. The set is bounded by the extension's own
// one-update-at-a-time worker plus the on-disk update lock.
const inFlightSelfUpdates = new Set()
// Exit quiesce (H26-9): the settle window is closed, not open.
// The first exit request stops the IPC server accepting, gates
// commands on already-open connections (see the socket handler),
// and keeps the owned socket file until the actual exit so no
// second host can claim the bridge (and start work) while this
// one is still settling an apply. A later nonzero code is never
// masked by an earlier clean one (stdin end racing a server or
// decoder failure): the first nonzero code wins. Pending reply
// flushes get a bounded chance to land before exit, so a precise
// refusal notified at shutdown is not truncated by process.exit.
let exitRequested = false
let pendingExitCode = 0
const replyFlushes = new Set()
function exitWhenUpdateSettles(code) {
  if (code) pendingExitCode ||= code
  if (exitRequested) return
  exitRequested = true
  try { server?.close() } catch {}
  void (async () => {
    await Promise.allSettled([...inFlightSelfUpdates])
    await Promise.race([
      Promise.allSettled([...replyFlushes]),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, 1_000)
        timer.unref?.()
      })
    ])
    if (ownedIpcPath) {
      try { rmSync(ownedIpcPath, { force: true }) } catch {}
    }
    process.exit(pendingExitCode)
  })()
}
// Notify every pending IPC waiter precisely when the extension
// side is gone (stdin end, stdout EPIPE, decoder desync): a chat
// turn already forwarded keeps dispatch-unknown (null) at
// runtime-disposed, never a bare closed socket or a resend hint.
function notifyPendingWaiters(code) {
  for (const [requestId, waiter] of pending) {
    try {
      const payload = `${JSON.stringify(
        existingBrowserIpcErrorReply({ requestId,
          commandType: waiter.type, code, forwarded: true }))}\n`
      if (waiter.endReply) waiter.endReply(payload)
      else waiter.socket?.end(payload)
    } catch {}
  }
  pending.clear()
}
process.stdin.on("end", () => {
  notifyPendingWaiters("EXISTING_BROWSER_NOT_CONNECTED")
  exitWhenUpdateSettles(0)
})
// Extension closed its read end: stdout EPIPE is the same
// disconnect as stdin end, not an unhandled crash that skips the
// update settle and waiter notification above.
process.stdout.on("error", () => {
  notifyPendingWaiters("EXISTING_BROWSER_NOT_CONNECTED")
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
const MAX_CONNECTIONS = 16
let connections = 0
// A reply is complete once its bytes flush; the connection slot
// must free at that moment, not whenever the peer feels like
// closing. Sixteen clients that read their refusal/reply and
// then held the socket half-open previously consumed every slot
// forever (the handshake timer is cleared once a command is
// accepted, and a refusal never re-armed any bound), so the
// bridge silently destroyed every later client. End, release
// the slot on flush, then force-close; a bounded grace destroy
// covers a peer that also stops reading, so no reply path can
// hold a slot past the grace bound.
const REPLY_CLOSE_GRACE_MS = 5_000
function endReplySocket(socket, payload, releaseSlot = () => {}) {
  let markFlushed
  const flushed = new Promise((resolve) => { markFlushed = resolve })
  replyFlushes.add(flushed)
  let settled = false
  const settle = () => {
    if (settled) return
    settled = true
    replyFlushes.delete(flushed)
    markFlushed()
    releaseSlot()
  }
  // Flush releases the slot, but the socket is NOT destroyed at
  // that moment: destroy() right after end() can RST the
  // connection and discard the just-written envelope before the
  // peer reads it (busy refusals under flood arrived as bare
  // resets). FIN from end() plus the grace destroy below covers
  // a peer that holds the socket half-open or stops reading.
  const grace = setTimeout(() => {
    settle()
    try { socket.destroy() } catch {}
  }, REPLY_CLOSE_GRACE_MS)
  grace.unref?.()
  socket.once("close", () => { clearTimeout(grace); settle() })
  try {
    socket.end(payload, settle)
  } catch {
    clearTimeout(grace)
    settle()
    try { socket.destroy() } catch {}
  }
}
// Fixed next steps for the two refusals only this host can name:
// a full bridge (wait for a slot; nothing was sent) and a failed
// authentication envelope (re-run setup; nothing was sent). The
// closed errorStage enum carries the exact inner stage
// (queue-capacity / request-shape) to the client and monitor.
const BUSY_NEXT_STEP = "wait for a current bridge operation to "
  + "finish, then try again; nothing was sent"
const AUTH_NEXT_STEP = "re-run maxrouter existing-browser setup "
  + "and restart Chrome/Edge, then try again; nothing was sent"
// Busy refusals are themselves bounded (H73-10): the refusal path
// held no connection slot, so a local flood of connect attempts
// each queued a reply write ignoring backpressure, buffering
// without bound until the grace destroy. Past the cap the socket
// is destroyed with no write at all; the first refusals still get
// the precise busy envelope below.
const MAX_BUSY_REFUSALS = 64
let busyRefusals = 0
server = createServer((socket) => {
  if (connections >= MAX_CONNECTIONS || exitRequested) {
    if (busyRefusals >= MAX_BUSY_REFUSALS) {
      socket.destroy()
      return
    }
    busyRefusals++
    socket.once("close", () => { busyRefusals-- })
    // Precise busy envelope, never a silent destroy: the client
    // names queue-capacity and the wait next step instead of a
    // bare closed socket that reads as a dead bridge. The refusal
    // happens before any hello/command is read, so it carries the
    // proven dispatched:false stamp (H60-1) instead of reading as
    // dispatch-unknown and quarantining the identical retry.
    endReplySocket(socket, `${JSON.stringify({
      ...existingBrowserIpcErrorReply({
        code: "EXISTING_BROWSER_BUSY",
        error: { innerStage: "queue-capacity" },
        provenNotDispatched: true }),
      nextStep: BUSY_NEXT_STEP })}\n`)
    return
  }
  connections++
  let slotReleased = false
  const releaseSlot = () => {
    if (slotReleased) return
    slotReleased = true
    connections--
  }
  socket.on("close", releaseSlot)
  const endSocket = (payload) =>
    endReplySocket(socket, payload, releaseSlot)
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
    clearTimeout(handshakeTimer)
    // Precision envelope, not a bare code: the exact inner stage
    // (request-shape for a malformed/oversized line or a failed
    // authentication envelope) and, for auth, the exact next step
    // survive to the client; no command was validated or
    // forwarded here, so the envelope carries the proven
    // dispatched:false stamp (H60-1). endSocket frees the slot on
    // flush even if this unauthenticated peer then holds the
    // socket half-open.
    const unauthorized = code === "EXISTING_BROWSER_UNAUTHORIZED"
    endSocket(`${JSON.stringify({
      ...existingBrowserIpcErrorReply({ code,
        provenNotDispatched: true,
        ...(unauthorized
          ? { error: { innerStage: "request-shape" } } : {}) }),
      ...(unauthorized ? { nextStep: AUTH_NEXT_STEP } : {}) })}\n`)
  }
  socket.on("data", async (chunk) => {
    if (handled) return
    if (exitRequested) {
      // Quiesced settle window (H26-9): a connection opened before
      // shutdown must not forward a fresh command to a gone or
      // desynced extension. Precise proven-not-dispatched busy
      // refusal; nothing was validated or forwarded.
      handled = true
      clearTimeout(handshakeTimer)
      endSocket(`${JSON.stringify({
        ...existingBrowserIpcErrorReply({
          code: "EXISTING_BROWSER_BUSY",
          error: { innerStage: "queue-capacity" },
          provenNotDispatched: true }),
        nextStep: "restart Chrome/Edge so the extension reconnects "
          + "to a fresh native host, then try again; nothing was sent"
      })}\n`)
      return
    }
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
      let commandRequestId = null
      let forwarded = false
      try {
        if (!existingBrowserMacMatches(request?.mac,
          existingBrowserCommandMac(token, nonce, request?.command))) {
          // Exact auth stage in the closed enum: the command
          // envelope's authentication proof failed at
          // request-shape, before validation or forwarding.
          const authError = new Error("EXISTING_BROWSER_UNAUTHORIZED")
          authError.innerStage = "request-shape"
          throw authError
        }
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
        commandRequestId = command.requestId
        const inFlight = pending.get(command.requestId)
        if (inFlight) {
          // A duplicate of an in-flight CHAT must never claim
          // not-dispatched: the original was already forwarded
          // and may already be in the site tab, so a
          // dispatched:false / fix-the-request verdict invited a
          // resend that duplicates it (cycle 42 H41-2). It fails
          // dispatch-unknown at op-in-flight (wait for the
          // original / check the site tab, do not resend), the
          // same verdict the extension worker gives a mismatched
          // duplicate. A duplicate whose original (or itself)
          // dispatched no turn keeps the exact proven
          // not-dispatched request-shape refusal.
          const chatDuplicate = command.type === "chat-turn"
            && inFlight.type === "chat-turn"
          const duplicate = new Error(chatDuplicate
            ? "BROWSER_TURN_UNCERTAIN"
            : "EXISTING_BROWSER_COMMAND_INVALID")
          duplicate.field = "requestId"
          if (chatDuplicate) {
            duplicate.innerStage = "op-in-flight"
            duplicate.dispatched = null
          }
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
            type: command.type, socket, endReply: endSocket,
            resolve: (value) => {
              clearTimeout(timer); pendingRequestId = null; resolve(value)
            },
            reject: (error) => {
              clearTimeout(timer); pendingRequestId = null; reject(error)
            }
          })
          try {
            const frame = encodeNativeMessage(command)
            // Forwarding boundary: from here a chat failure's
            // dispatch state is unknown (null), never false.
            forwarded = true
            process.stdout.write(frame)
          }
          catch (error) {
            clearTimeout(timer); pending.delete(command.requestId); reject(error)
          }
        })
        endSocket(`${JSON.stringify(command.type === "ping" && response.ok
          ? { ...response, hostVersion } : response)}\n`)
      } catch (error) {
        const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":", 1)[0]) ? String(error.message).split(":", 1)[0] : "EXISTING_BROWSER_FAILED"
        // Bridge particle for authenticated failures the client
        // cannot name exactly (reply validation, timeout, malformed
        // command). Unauthorized is unauthenticated by definition
        // and is never recorded (squatter flood guard).
        // Preserve every precision field computed at the failure
        // site (inner stage, rejected field, auth/quota cause,
        // three-state dispatch stamp) through the IPC reply,
        // sanitized to closed enums; a validated command's
        // requestId is echoed so the client validates the reply
        // as that command's failure, not a generic refusal.
        const reply = existingBrowserIpcErrorReply({
          requestId: commandRequestId, commandType, code, error,
          forwarded })
        if (code !== "EXISTING_BROWSER_UNAUTHORIZED")
          recordBridgeFailure({ commandType, siteId: commandSiteId,
            code, field: reply.field ?? error?.field ?? null,
            innerStage: reply.errorStage ?? null,
            authState: reply.authState ?? null,
            quotaGate: reply.quotaGate ?? null,
            durationMs: Date.now() - startedAt,
            // Unknown dispatch stays unknown (cycle 42 H41-1):
            // reply.dispatched null (forwarded chat, reply lost/
            // invalid/timed out) or absent (tab/ping, which
            // dispatched no turn and carry no stamp) must never
            // be laundered into false here -- the monitor/popup
            // read false as proven "nothing dispatched", safe to
            // resend. Only a proven boolean stamp is recorded.
            dispatched: reply.dispatched ?? null })
        endSocket(`${JSON.stringify(
          code === "EXISTING_BROWSER_UNAUTHORIZED"
            ? { ...reply, nextStep: AUTH_NEXT_STEP } : reply)}\n`)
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
// Frame-at-a-time feeding (H26-6): decoder.push(chunk) threw on a
// malformed frame and discarded every valid message already decoded
// from the same chunk, so a legal reply sharing a chunk with a bad
// frame was lost and its waiter failed dispatch-unknown. Split the
// chunk on the length prefix here and feed one whole frame at a
// time: valid messages before the bad frame are delivered first,
// then the desync is handled. The splitter buffer is bounded by
// one maximal frame (the length check fires on the header alone).
let nativeBuffer = Buffer.alloc(0)
let nativeStreamDead = false
function pushNativeChunk(chunk) {
  nativeBuffer = Buffer.concat([nativeBuffer, Buffer.from(chunk)])
  const messages = []
  while (nativeBuffer.length >= 4) {
    const length = nativeBuffer.readUInt32LE(0)
    if (length === 0
        || length > EXISTING_BROWSER_LIMITS.nativeReplyBytes) {
      try { decoder.push(nativeBuffer.subarray(0, 4)) }
      catch (error) { return { messages, error } }
    }
    if (nativeBuffer.length < 4 + length) break
    const frame = nativeBuffer.subarray(0, 4 + length)
    nativeBuffer = nativeBuffer.subarray(4 + length)
    try { messages.push(...decoder.push(frame)) }
    catch (error) { return { messages, error } }
  }
  return { messages, error: null }
}
function processNativeMessage(message) {
  if (message?.type === "popup-status"
    || message?.type === "popup-export") {
    if (exitRequested) {
      sendNative({ type: "popup-result",
        requestId: typeof message.requestId === "string"
          ? message.requestId : "invalid",
        ok: false, error: "EXISTING_BROWSER_POPUP_BUSY",
        errorStage: "runtime-disposed" })
      return
    }
    void handlePopupRequest(message)
    return
  }
  if (message?.type === "self-update-check"
    || message?.type === "self-update-apply") {
    // One self-update at a time in this host: the worker
    // already serializes, so a second concurrent request is
    // a flood/bug and fails precisely instead of queueing
    // unbounded downloads behind the on-disk lock. A quiesced
    // host likewise starts no new update it would abandon.
    if (inFlightSelfUpdates.size > 0 || exitRequested) {
      sendNative({ requestId: typeof message.requestId === "string"
          ? message.requestId : "invalid",
        ok: false, error: "SELF_UPDATE_IN_PROGRESS" })
      return
    }
    const run = handleSelfUpdateRequest(message, {
      installRoot, stateDir: updateStateDir
    }).then((reply) => sendNative(reply))
    inFlightSelfUpdates.add(run)
    void run.finally(() => inFlightSelfUpdates.delete(run))
    return
  }
  const waiter = pending.get(message?.requestId)
  if (!waiter) return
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
process.stdin.on("data", (chunk) => {
  // A desynced stream is never trusted again: frames after the bad
  // one cannot be aligned, so nothing further is forwarded or
  // resolved while the exit settles.
  if (nativeStreamDead) return
  const { messages, error } = pushNativeChunk(chunk)
  for (const message of messages) processNativeMessage(message)
  if (!error) return
  nativeStreamDead = true
  // A frame past the bound (or malformed) desyncs the native
  // stream, so this host must exit -- but valid messages from the
  // same chunk were delivered above first, and remaining pending
  // IPC clients get the precise code, never a bare closed-socket
  // RESPONSE_INVALID for a legal-but-oversized answer.
  const code = /^[A-Z][A-Z0-9_]{2,63}$/
    .test(String(error?.message || "").split(":", 1)[0])
    ? String(error.message).split(":", 1)[0]
    : "EXISTING_BROWSER_RESPONSE_INVALID"
  notifyPendingWaiters(code)
  exitWhenUpdateSettles(1)
})
