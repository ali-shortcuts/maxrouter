import { spawn } from "node:child_process"
import { lstat, readFile, unlink } from "node:fs/promises"
import { get as httpGet } from "node:http"
import { createServer } from "node:net"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { resolveBrowserExecutable } from "./browser-executable.mjs"

// Production browser launch (owner Windows report, v0.3): Arena's
// security verification never completed inside the Playwright-
// launched window. Playwright launches Chrome with
// a debugging pipe plus ~35 automation switches
// (--disable-extensions, --password-store=basic, --use-mock-keychain,
// --disable-sync, feature disables, ...), which is not how the
// owner's browser normally runs and is exactly what site security
// checks react to. The legitimate architecture is the ordinary one:
// start the installed Chrome/Edge as a normal visible process on
// MaxRouter's isolated profile directory (never the everyday
// profile), with only a loopback DevTools endpoint added, and let
// Playwright attach to that one window over CDP. No fingerprint or
// user-agent spoofing, no init scripts, no automation-flag hiding
// switches, no challenge solving: the human still completes every
// security verification and sign-in themselves in the visible
// window, and a site may still refuse — that refusal is reported,
// never routed around.
//
// CDP endpoint security: the DevTools protocol is unauthenticated,
// so the endpoint is bound to 127.0.0.1 only, on a fresh random
// high port per launch, never logged or recorded, and identity-
// checked (loopback websocket URL on the exact port, expected
// browser product, spawned child still alive, and a
// DevToolsActivePort file written by this launch inside the
// isolated profile naming exactly that port and browser id)
// before Playwright attaches. The profile file is the proof that
// binds the answering endpoint to the child/profile we spawned:
// a version reply alone can be forged by any local process that
// won the reserved-port race, so its absence is never tolerated. Residual risk, stated plainly: while the window is
// open, another local process — including one running as a
// different local user, since loopback TCP has no per-user
// boundary — could in principle discover that port by scanning
// and speak unauthenticated DevTools to the isolated window. The
// random port, loopback bind, identity check and idle close bound
// the exposure; they are not authentication (SECURITY.md).
// The endpoint dies with the browser process on close.

const LAUNCH_TIMEOUT_MS = 30_000
const CLOSE_GRACE_MS = 10_000
const TERMINATE_GRACE_MS = 5_000
// B6: every asynchronous CDP/launch step is bounded. A hung
// newBrowserCDPSession()/session.send() previously blocked close()
// forever (the kill fallback was never reached), and a hung
// connect/session/reserve/version/filesystem step blocked launch
// past its deadline. Synchronous calls (spawn, contexts(), kill)
// cannot be raced and remain a stated residual.
const CDP_SESSION_TIMEOUT_MS = 5_000

function cdpTimeoutError(innerStage, detail, nextStep) {
  return Object.assign(new Error(detail), { innerStage, nextStep })
}

// Race one asynchronous step against its bound. A late settlement
// is swallowed (never an unhandled rejection); onTimeout lets the
// caller clean up a value that arrives after the bound.
function withTimeout(promise, timeoutMs, makeError, onTimeout = null) {
  const tracked = Promise.resolve(promise)
  tracked.catch(() => {})
  let timer
  return Promise.race([
    tracked,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { onTimeout?.(tracked) } catch { /* cleanup best effort */ }
        reject(makeError())
      }, timeoutMs)
    })
  ]).finally(() => clearTimeout(timer))
}

export function browserLaunchArgs(profileDir, port) {
  return [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank"
  ]
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

// Identity check for the endpoint we are about to attach to: it
// must answer on the exact loopback port we chose, name a Chrome /
// Edge / Chromium product, and advertise a loopback websocket on
// that same port. Anything else is refused and the child we
// spawned is cleaned up by the caller.
export function validDevToolsVersion(version, port) {
  if (!version || typeof version !== "object") return false
  if (!/^(Chrome|Chromium|Edg|Microsoft Edge)\//.test(String(version.Browser || "")))
    return false
  try {
    const url = new URL(String(version.webSocketDebuggerUrl || ""))
    return url.protocol === "ws:" && url.hostname === "127.0.0.1"
      && Number(url.port) === port
      && url.pathname.startsWith("/devtools/browser/")
  } catch { return false }
}

// Chrome publishes "<port>\n/devtools/browser/<id>" in
// DevToolsActivePort inside the profile it actually opened. Exact
// agreement with the endpoint that answered binds that endpoint to
// the profile (and child) we spawned, not merely to some Chrome
// that won the reserved port in the release/bind race.
export function devToolsActivePortMatches(text, port, version) {
  if (typeof text !== "string") return false
  const lines = text.split(/\r?\n/).map((line) => line.trim())
    .filter(Boolean)
  if (lines.length !== 2 || lines[0] !== String(port)) return false
  try {
    return lines[1]
      === new URL(String(version?.webSocketDebuggerUrl || "")).pathname
  } catch { return false }
}

function devToolsVersion(port, timeoutMs = 2_000) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; clearTimeout(deadline); resolve(value) } }
    // Overall deadline, not socket inactivity: a trickling responder
    // on the reserved port must not hang launch past timeoutMs.
    const deadline = setTimeout(() => { request.destroy(); finish(null) }, timeoutMs)
    const request = httpGet(
      { host: "127.0.0.1", port, path: "/json/version", timeout: timeoutMs },
      (response) => {
        let body = ""
        response.setEncoding("utf8")
        response.on("data", (chunk) => {
          body += chunk
          if (body.length > 65_536) { request.destroy(); finish(null) }
        })
        response.on("end", () => {
          try { finish(JSON.parse(body)) } catch { finish(null) }
        })
      })
    request.on("timeout", () => { request.destroy(); finish(null) })
    request.on("error", () => finish(null))
  })
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return Promise.race([
    new Promise((resolve) => child.once("exit", () => resolve(true))),
    delay(timeoutMs).then(() => false)
  ])
}

async function stopChild(child, browser, cdpTimeoutMs = CDP_SESSION_TIMEOUT_MS) {
  if (child.exitCode !== null || child.signalCode !== null) return
  // Graceful first: Browser.close is Chrome's own shutdown path and
  // flushes the profile (cookies, clearance, sign-in) to disk. The
  // session creation and send are bounded (B6): a hung CDP session
  // must fall through to signals, never block close() forever.
  if (browser) {
    let closeAnswered = false
    try {
      await withTimeout(
        (async () => {
          const session = await browser.newBrowserCDPSession()
          await session.send("Browser.close")
        })(),
        cdpTimeoutMs,
        () => cdpTimeoutError("cdp-close-timeout",
          "browser CDP close did not answer in time; falling back to process signals",
          "retry the connection; if the browser window stays open, close it manually"))
      closeAnswered = true
    } catch { /* fall through to signals */ }
    // An answered Browser.close gets the full flush grace; a
    // failed/hung one gets only a short exit wait before signals,
    // so close() stays bounded well under the grace period.
    if (await waitForChildExit(child,
      closeAnswered ? CLOSE_GRACE_MS : Math.min(CLOSE_GRACE_MS, 500))) return
  }
  try { child.kill() } catch { /* already gone */ }
  if (await waitForChildExit(child, TERMINATE_GRACE_MS)) return
  try { child.kill("SIGKILL") } catch { /* already gone */ }
  await waitForChildExit(child, TERMINATE_GRACE_MS)
}

// Wrap the CDP default context so close() means what the runtime
// has always meant by it: the browser window/process closes and
// the profile is flushed. A bare connectOverCDP context.close()
// only detaches Playwright and leaves Chrome running with the
// DevTools port open (verified live), which would leak the
// endpoint and lock the profile against the next launch.
function wrapContext(context, browser, child, cdpTimeoutMs) {
  let closing = null
  return new Proxy(context, {
    get(target, property) {
      if (property === "close") {
        return () => {
          closing ??= (async () => {
            await stopChild(child, browser, cdpTimeoutMs)
          })()
          return closing
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    }
  })
}

/**
 * Launch installed Chrome/Edge (or bundled Chromium when channel
 * is "chromium") as a normal visible process on the isolated
 * profile and attach Playwright over loopback CDP. Returns the
 * default browser context, wrapped so close() shuts the browser
 * down. Throws BROWSER_EXECUTABLE_MISSING when the requested
 * browser is not installed; other failures carry only bounded,
 * path-free detail for launchFailureDetail classification.
 */
export async function launchIsolatedBrowser({
  profileDir, channel = "chrome", executablePath = null,
  platform = process.platform, env = process.env,
  spawnImpl = spawn, connectImpl = null, fileExists = null,
  reservePortImpl = reserveLoopbackPort,
  versionImpl = devToolsVersion,
  activePortProofTimeoutMs = 2_000,
  timeoutMs = LAUNCH_TIMEOUT_MS,
  cdpTimeoutMs = CDP_SESSION_TIMEOUT_MS
} = {}) {
  if (!profileDir) throw new Error("BROWSER_LAUNCH_FAILED: no isolated profile")
  // A NaN/non-finite timeout makes every deadline comparison false
  // and the launch loop spin or exit instantly; fall back bounded.
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = LAUNCH_TIMEOUT_MS
  timeoutMs = Math.min(Math.floor(timeoutMs), 600_000)
  if (!Number.isFinite(activePortProofTimeoutMs)
    || activePortProofTimeoutMs < 0)
    activePortProofTimeoutMs = 2_000
  activePortProofTimeoutMs = Math.min(
    Math.floor(activePortProofTimeoutMs), 30_000)
  if (!Number.isFinite(cdpTimeoutMs) || cdpTimeoutMs <= 0)
    cdpTimeoutMs = CDP_SESSION_TIMEOUT_MS
  cdpTimeoutMs = Math.min(Math.floor(cdpTimeoutMs), 60_000)
  const fsTimeoutMs = Math.min(timeoutMs, CDP_SESSION_TIMEOUT_MS)
  const boundedFs = (operation, innerStage) => withTimeout(
    operation, fsTimeoutMs,
    () => cdpTimeoutError(innerStage,
      "BROWSER_PROFILE_UNAVAILABLE: the isolated profile filesystem did not answer in time; nothing was launched",
      "check the profile directory is on a responsive local disk, then reconnect"))
  // Chrome publishes the DevTools port by writing DevToolsActivePort
  // inside the profile; a planted symlink there would redirect that
  // write. The profile directory is owner-only, but refuse the
  // launch rather than follow it (defense in depth).
  const activePortPath = join(profileDir, "DevToolsActivePort")
  try {
    const stat = await boundedFs(lstat(activePortPath), "cdp-profile-proof-timeout")
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error("BROWSER_PROFILE_UNAVAILABLE: profile directory contains an unsafe DevToolsActivePort entry; move the profile aside and reconnect")
    // Remove the stale file from a previous launch so any
    // DevToolsActivePort seen after spawn was written by this
    // launch and can be exact-matched against the endpoint.
    await boundedFs(unlink(activePortPath), "cdp-profile-proof-timeout")
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  const executable = await withTimeout(resolveBrowserExecutable({
    channel, executablePath, platform, env, fileExists,
    bundledExecutablePath: channel === "chromium" && !executablePath
      ? chromium.executablePath() : null
  }), timeoutMs,
  () => cdpTimeoutError("cdp-executable-resolve-timeout",
    "browser executable discovery did not answer in time; nothing was launched",
    "check the installed Chrome/Edge and local disk, then reconnect"))
  if (!executable)
    throw new Error(`BROWSER_EXECUTABLE_MISSING: Executable doesn't exist for channel ${channel}`)
  const connect = connectImpl
    ?? ((endpoint) => chromium.connectOverCDP(endpoint, { timeout: timeoutMs }))

  let lastError = null
  // A reserved port can be taken between release and Chrome's bind;
  // retrying the launch (before any navigation or dispatch) with a
  // fresh port is safe and bounded. A profile already open in
  // another process makes the new child exit without an endpoint:
  // that is classified, not retried into a second window.
  for (let attempt = 0; attempt < 3; attempt++) {
    // Each attempt needs its own proof: a DevToolsActivePort left
    // by a stopped earlier attempt names that attempt's port/id
    // and would read as a mismatch (or worse, a stale exact match
    // if a port were reused) for this one.
    try {
      const stat = await boundedFs(lstat(activePortPath), "cdp-profile-proof-timeout")
      if (stat.isSymbolicLink() || !stat.isFile())
        throw new Error("BROWSER_PROFILE_UNAVAILABLE: profile directory contains an unsafe DevToolsActivePort entry; move the profile aside and reconnect")
      await boundedFs(unlink(activePortPath), "cdp-profile-proof-timeout")
    } catch (error) {
      if (error?.code !== "ENOENT") throw error
    }
    const port = await withTimeout(Promise.resolve().then(() => reservePortImpl()), timeoutMs,
      () => cdpTimeoutError("cdp-reserve-port-timeout",
        "reserving a loopback DevTools port did not answer in time; nothing was launched",
        "retry the connection; check local firewall or security software if it persists"))
    const child = spawnImpl(executable, browserLaunchArgs(profileDir, port), {
      stdio: ["ignore", "pipe", "pipe"], env, windowsHide: false
    })
    let stderrTail = ""
    child.stdout?.on("data", () => {})
    child.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-4_096)
    })
    let spawnError = null
    child.once("error", (error) => { spawnError = error })
    const deadline = Date.now() + timeoutMs
    let version = null
    while (Date.now() < deadline) {
      if (spawnError) break
      if (child.exitCode !== null || child.signalCode !== null) break
      // Bound each probe by the launch deadline itself: a hung
      // version step must not outlive it (the default probe has
      // its own 2 s bound; injected/custom steps may not).
      version = await withTimeout(Promise.resolve().then(() => versionImpl(port)),
        Math.max(1, deadline - Date.now()),
        () => cdpTimeoutError("cdp-version-timeout",
          "browser DevTools version probe did not answer in time",
          "retry the connection")).catch(() => null)
      if (version && validDevToolsVersion(version, port)) break
      version = null
      await delay(Math.min(100, Math.max(0, deadline - Date.now())))
    }
    if (!version) {
      const exited = child.exitCode !== null || child.signalCode !== null
      await stopChild(child, null, cdpTimeoutMs)
      if (spawnError?.code === "ENOENT")
        throw new Error(`BROWSER_EXECUTABLE_MISSING: Executable doesn't exist for channel ${channel}`)
      lastError = new Error(exited
        ? "browser process exited before its DevTools endpoint answered; the profile may already be open in another browser process (ProcessSingleton)"
        : "browser DevTools endpoint did not answer on loopback")
      if (stderrTail) lastError.cause = stderrTail
      // Only a bind race is worth a fresh port; a locked profile or
      // a dead browser will not heal by relaunching.
      if (exited) throw lastError
      continue
    }
    // Bind the answering endpoint to the spawned child before
    // attaching. Child-alive plus a well-shaped version reply is
    // NOT proof: a local process that won the release/bind race
    // on the reserved port can forge that reply while our child
    // stays alive without a DevTools endpoint. The proof is the
    // DevToolsActivePort file this launch wrote inside the
    // owner-only isolated profile (the stale file was removed
    // before spawn), exact-matching this port and browser id; a
    // process that merely holds the port cannot write it there.
    // Absent, incomplete, mismatched or symlink-swapped proof is
    // never attached to: stop the child and retry on a fresh
    // random port, which heals a bind race, then fail with the
    // exact reason. A dead child is not retried (profile already
    // open elsewhere must not spawn a second window).
    {
      const proofDeadline = Date.now() + activePortProofTimeoutMs
      let proof = "absent"
      for (;;) {
        if (child.exitCode !== null || child.signalCode !== null
          || spawnError) { proof = "child-gone"; break }
        let text = null
        try {
          const proofBoundMs = Math.max(1, proofDeadline - Date.now())
          const stat = await withTimeout(lstat(activePortPath), proofBoundMs,
            () => cdpTimeoutError("cdp-profile-proof-timeout",
              "profile proof check did not answer in time", "retry"))
          if (stat.isSymbolicLink() || !stat.isFile())
            proof = "unsafe"
          else text = await withTimeout(readFile(activePortPath, "utf8"),
            Math.max(1, proofDeadline - Date.now()),
            () => cdpTimeoutError("cdp-profile-proof-timeout",
              "profile proof read did not answer in time", "retry"))
        } catch { text = null }
        if (proof === "unsafe") break
        if (text !== null
          && devToolsActivePortMatches(text, port, version)) {
          proof = "exact"; break
        }
        if (text !== null) {
          // A complete two-line file naming another port/id is a
          // mismatch, not a partial write still in flight.
          const lines = text.split(/\r?\n/)
            .map((line) => line.trim()).filter(Boolean)
          if (lines.length >= 2) { proof = "mismatch"; break }
          proof = "incomplete"
        }
        if (Date.now() >= proofDeadline) break
        await delay(50)
      }
      if (proof !== "exact") {
        await stopChild(child, null, cdpTimeoutMs)
        const why = proof === "child-gone"
          ? "the spawned browser process exited while another process answered on its DevTools port"
          : proof === "mismatch"
          ? "the DevToolsActivePort profile proof names a different port or browser id than the endpoint that answered"
          : proof === "unsafe"
          ? "the DevToolsActivePort profile proof is a symlink or non-file entry"
          : "no DevToolsActivePort profile proof appeared for this launch, so the process answering on the DevTools port is unproven";
        lastError = new Error(
          "browser DevTools endpoint identity did not match the "
          + `spawned browser process: ${why}; refusing to attach `
          + "to an unproven endpoint. Close any other browser "
          + "using this profile, then reconnect")
        if (proof === "child-gone" || proof === "unsafe")
          throw lastError
        continue
      }
    }
    let browser
    try {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error("browser process exited before attach")
      // Bounded attach (B6): the default connectOverCDP carries
      // timeoutMs, but the bound is enforced here for every
      // connect step. A browser arriving after the bound is
      // stopped, never leaked with its DevTools port open.
      browser = await withTimeout(
        Promise.resolve().then(() => connect(`http://127.0.0.1:${port}`)),
        timeoutMs,
        () => cdpTimeoutError("cdp-attach-timeout",
          "browser DevTools attach did not answer in time; the spawned browser was stopped and nothing was dispatched",
          "close any other browser using this profile, then reconnect"),
        (late) => {
          late.then((lateBrowser) =>
            stopChild(child, lateBrowser, cdpTimeoutMs)).catch(() => {})
        })
      const contexts = browser.contexts()
      if (contexts.length !== 1)
        throw new Error("browser did not expose exactly one default context")
      // Downloads stay refused, as with acceptDownloads: false.
      // Session creation and send are bounded (B6).
      await withTimeout(
        (async () => {
          const session = await browser.newBrowserCDPSession()
          await session.send("Browser.setDownloadBehavior", { behavior: "deny" })
        })(),
        cdpTimeoutMs,
        () => cdpTimeoutError("cdp-session-timeout",
          "browser CDP session setup did not answer in time; the spawned browser was stopped and nothing was dispatched",
          "close any other browser using this profile, then reconnect"))
      return wrapContext(contexts[0], browser, child, cdpTimeoutMs)
    } catch (error) {
      await stopChild(child, browser ?? null, cdpTimeoutMs)
      throw error
    }
  }
  throw lastError ?? new Error("browser DevTools endpoint did not answer on loopback")
}
