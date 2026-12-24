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
// browser product, spawned child still alive) before Playwright
// attaches. Residual risk, stated plainly: while the window is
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
    const request = httpGet(
      { host: "127.0.0.1", port, path: "/json/version", timeout: timeoutMs },
      (response) => {
        let body = ""
        response.setEncoding("utf8")
        response.on("data", (chunk) => { if (body.length < 65_536) body += chunk })
        response.on("end", () => {
          try { resolve(JSON.parse(body)) } catch { resolve(null) }
        })
      })
    request.on("timeout", () => { request.destroy(); resolve(null) })
    request.on("error", () => resolve(null))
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

async function stopChild(child, browser) {
  if (child.exitCode !== null || child.signalCode !== null) return
  // Graceful first: Browser.close is Chrome's own shutdown path and
  // flushes the profile (cookies, clearance, sign-in) to disk.
  if (browser) {
    try {
      const session = await browser.newBrowserCDPSession()
      await session.send("Browser.close")
    } catch { /* fall through to signals */ }
    if (await waitForChildExit(child, CLOSE_GRACE_MS)) return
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
function wrapContext(context, browser, child) {
  let closing = null
  return new Proxy(context, {
    get(target, property) {
      if (property === "close") {
        return () => {
          closing ??= (async () => { await stopChild(child, browser) })()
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
  timeoutMs = LAUNCH_TIMEOUT_MS
} = {}) {
  if (!profileDir) throw new Error("BROWSER_LAUNCH_FAILED: no isolated profile")
  // A NaN/non-finite timeout makes every deadline comparison false
  // and the launch loop spin or exit instantly; fall back bounded.
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = LAUNCH_TIMEOUT_MS
  timeoutMs = Math.min(Math.floor(timeoutMs), 600_000)
  // Chrome publishes the DevTools port by writing DevToolsActivePort
  // inside the profile; a planted symlink there would redirect that
  // write. The profile directory is owner-only, but refuse the
  // launch rather than follow it (defense in depth).
  const activePortPath = join(profileDir, "DevToolsActivePort")
  try {
    const stat = await lstat(activePortPath)
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error("BROWSER_PROFILE_UNAVAILABLE: profile directory contains an unsafe DevToolsActivePort entry; move the profile aside and reconnect")
    // Remove the stale file from a previous launch so any
    // DevToolsActivePort seen after spawn was written by this
    // launch and can be exact-matched against the endpoint.
    await unlink(activePortPath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  const executable = await resolveBrowserExecutable({
    channel, executablePath, platform, env, fileExists,
    bundledExecutablePath: channel === "chromium" && !executablePath
      ? chromium.executablePath() : null
  })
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
    const port = await reservePortImpl()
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
      version = await versionImpl(port)
      if (version && validDevToolsVersion(version, port)) break
      version = null
      await delay(100)
    }
    if (!version) {
      const exited = child.exitCode !== null || child.signalCode !== null
      await stopChild(child, null)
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
    // attaching: the child must still be alive (a dead child with
    // an answering port means another process won the bind race),
    // and a DevToolsActivePort written by this launch must name
    // exactly this port and browser id. Absence after a short
    // grace is tolerated (some builds publish late/never) only
    // with the child alive and the version identity already exact.
    {
      let activePortText = null
      for (let i = 0; i < 10; i++) {
        activePortText = await readFile(activePortPath, "utf8")
          .catch(() => null)
        if (activePortText) break
        await delay(50)
      }
      const childAlive = child.exitCode === null
        && child.signalCode === null && !spawnError
      if (!childAlive || (activePortText
        && !devToolsActivePortMatches(activePortText, port, version))) {
        await stopChild(child, null)
        throw new Error("browser DevTools endpoint identity did not match the spawned browser process; refusing to attach")
      }
    }
    let browser
    try {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error("browser process exited before attach")
      browser = await connect(`http://127.0.0.1:${port}`)
      const contexts = browser.contexts()
      if (contexts.length !== 1)
        throw new Error("browser did not expose exactly one default context")
      // Downloads stay refused, as with acceptDownloads: false.
      const session = await browser.newBrowserCDPSession()
      await session.send("Browser.setDownloadBehavior", { behavior: "deny" })
      return wrapContext(contexts[0], browser, child)
    } catch (error) {
      await stopChild(child, browser ?? null)
      throw error
    }
  }
  throw lastError ?? new Error("browser DevTools endpoint did not answer on loopback")
}
