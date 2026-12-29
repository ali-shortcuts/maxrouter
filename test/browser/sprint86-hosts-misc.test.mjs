// Sprint 86 hosts-misc lane regressions.
// H81-7: quarantine-rename lock reclaim could displace a fresh
// holder and leave two holders in the critical section. Reclaim and
// old-lock release now use a timestamped claim link; only the
// oldest live claim may unlink the lock name, and a remover that
// linked a fresh lock by mistake withdraws without touching it.
// Beyond-cap lowers in the same files: a dead owner's future-mtime
// lock bricked every later write (H81 hunter scratch), and an
// invalid/overflowing confirmation timeoutMs expired the helper
// after ~1 ms (H77 hunter scratch). The confirmation body-deadline
// socket behaviour from the same scratch was already correct and is
// pinned here. Fixture evidence only.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { acquireFileLock, releaseFileLock }
  from "../../src/browser/file-lock.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"

const makeError = (kind, innerStage, detail, nextStep) =>
  Object.assign(new Error(detail), { kind, innerStage, nextStep })
const DEAD_PID = 999999999
const OLD = 11 * 60_000
const ANCIENT = 61 * 60_000

async function withFile(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "maxrouter-s86-"))
  try { await run(join(root, "connections.json"), root) }
  finally { await fs.rm(root, { recursive: true, force: true }) }
}
async function plantLock(file, { pid = DEAD_PID, at, token = "stale-token" }, ageMs) {
  await fs.writeFile(`${file}.lock`, JSON.stringify({ pid, at, token }))
  const when = new Date(Date.now() - ageMs)
  await fs.utimes(`${file}.lock`, when, when)
}
const gate = () => {
  let open
  const promise = new Promise((resolve) => { open = resolve })
  return { promise, open }
}
const claimNames = async (root) =>
  (await fs.readdir(root)).filter((name) => name.endsWith(".stale-claim"))

describe("H81-7 claim-link lock reclaim never leaves two holders", () => {
  test("breaker paused before claiming cannot displace the fresh holder", async () => {
    await withFile(async (file, root) => {
      await plantLock(file, { at: Date.now() - OLD }, OLD)
      const paused = gate()
      const entered = gate()
      const slowIo = { ...fs, link: async (from, to) => {
        if (String(to).endsWith(".stale-claim")) {
          entered.open()
          await paused.promise
        }
        return fs.link(from, to)
      } }
      const breakerA = acquireFileLock(file, slowIo, makeError)
        .then((lock) => ({ lock }), (error) => ({ error }))
      await entered.promise
      // Breaker B reclaims the stale lock and becomes the holder
      // while A is paused between observing staleness and claiming.
      const holderB = await acquireFileLock(file, fs, makeError)
      paused.open()
      const outcomeA = await breakerA
      // A must fail busy; B remains sole holder, lock untouched.
      expect(outcomeA.error?.innerStage).toBe("registry-lock-held")
      const owner = JSON.parse(await fs.readFile(`${file}.lock`, "utf8"))
      expect(owner.token).toBe(holderB.token)
      expect(await claimNames(root)).toEqual([])
      expect(await releaseFileLock(file, fs, holderB)).toBe(false)
      expect(await fs.readdir(root)).toEqual([])
    })
  })

  test("two simultaneous breakers: oldest claim wins, other stays busy", async () => {
    await withFile(async (file, root) => {
      await plantLock(file, { at: Date.now() - OLD }, OLD)
      const paused = gate()
      const entered = gate()
      let gated = false
      const slowIo = { ...fs, readdir: async (dir) => {
        if (!gated) {
          gated = true
          entered.open()
          await paused.promise
        }
        return fs.readdir(dir)
      } }
      const breakerA = acquireFileLock(file, slowIo, makeError)
        .then((lock) => ({ lock }), (error) => ({ error }))
      await entered.promise
      // B claims while A's older claim is live: B must not remove
      // the lock or enter; it reports the exact blocked stage.
      const outcomeB = await acquireFileLock(file, fs, makeError)
        .then((lock) => ({ lock }), (error) => ({ error }))
      expect(outcomeB.error?.innerStage).toBe("registry-lock-held")
      expect(outcomeB.error?.message).toContain("already being reclaimed")
      paused.open()
      const outcomeA = await breakerA
      expect(outcomeA.lock?.token).toBeString()
      expect(await claimNames(root)).toEqual([])
      expect(await releaseFileLock(file, fs, outcomeA.lock)).toBe(false)
      expect(await fs.readdir(root)).toEqual([])
    })
  })

  test("live foreign claim blocks reclaim; expired claim is cleared", async () => {
    await withFile(async (file, root) => {
      await plantLock(file, { at: Date.now() - OLD }, OLD)
      const liveClaim =
        `${file}.lock.${Date.now()}.11111111-1111-4111-8111-111111111111.stale-claim`
      await fs.link(`${file}.lock`, liveClaim)
      const blocked = await acquireFileLock(file, fs, makeError)
        .catch((error) => error)
      expect(blocked.innerStage).toBe("registry-lock-held")
      expect(blocked.message).toContain("already being reclaimed")
      expect(blocked.nextStep).toContain("expires after 10 minutes")
      // Lock and live claim untouched.
      expect((await fs.readdir(root)).sort()).toHaveLength(2)
      await fs.unlink(liveClaim)
      const expiredClaim =
        `${file}.lock.${Date.now() - OLD}.22222222-2222-4222-8222-222222222222.stale-claim`
      await fs.link(`${file}.lock`, expiredClaim)
      const lock = await acquireFileLock(file, fs, makeError)
      expect(await claimNames(root)).toEqual([])
      expect(await releaseFileLock(file, fs, lock)).toBe(false)
      expect(await fs.readdir(root)).toEqual([])
    })
  })
})

describe("beyond-cap H81 lower: future-mtime locks", () => {
  test("dead owner recorded over 60 minutes ago is reclaimed despite future mtime", async () => {
    await withFile(async (file, root) => {
      await plantLock(file, { at: Date.now() - ANCIENT }, -365 * 86_400_000)
      const lock = await acquireFileLock(file, fs, makeError)
      expect(lock.token).toBeString()
      expect(await releaseFileLock(file, fs, lock)).toBe(false)
      expect(await fs.readdir(root)).toEqual([])
    })
  })

  test("dead owner recorded only 11 minutes ago stays busy, exact future wording", async () => {
    await withFile(async (file) => {
      await plantLock(file, { at: Date.now() - OLD }, -365 * 86_400_000)
      const error = await acquireFileLock(file, fs, makeError)
        .catch((caught) => caught)
      expect(error.innerStage).toBe("registry-lock-held")
      expect(error.message).toContain("timestamp is in the future")
      expect(error.nextStep).toContain("60 minutes by its recorded time")
    })
  })

  test("corrupt future-mtime lock stays busy and untouched, exact next step", async () => {
    await withFile(async (file) => {
      await fs.writeFile(`${file}.lock`, "not json")
      const future = new Date(Date.now() + 365 * 86_400_000)
      await fs.utimes(`${file}.lock`, future, future)
      const error = await acquireFileLock(file, fs, makeError)
        .catch((caught) => caught)
      expect(error.innerStage).toBe("registry-lock-corrupt")
      expect(error.message).toContain("timestamp is in the future")
      expect(error.nextStep).toContain("remove the lock file manually")
      expect(await fs.readFile(`${file}.lock`, "utf8")).toBe("not json")
    })
  })
})

describe("beyond-cap H77/H81 lowers: confirmation bounds", () => {
  test("invalid or overflowing timeoutMs does not expire the helper at once", async () => {
    for (const timeoutMs of [0, -5, Number.NaN, 2_147_483_648, Infinity]) {
      const page = await confirmationPage(
        { label: "Arena", timeoutMs, validate: async () => 1 })
      const outcome = await Promise.race([
        page.completion.then(() => "resolved", (error) => error.message),
        new Promise((resolve) => setTimeout(() => resolve("pending"), 200))
      ])
      expect(outcome).toBe("pending")
      page.cancel()
      await page.completion.catch(() => {})
    }
  })

  test("body deadline answers 408 and destroys the held socket", async () => {
    const page = await confirmationPage({
      label: "X", timeoutMs: 8_000, bodyTimeoutMs: 300,
      pasteCookies: true, validate: async () => 1,
      importCookies: async () => {}
    })
    try {
      const url = new URL(page.url)
      const socket = net.connect(Number(url.port), "127.0.0.1")
      let data = ""
      socket.on("data", (chunk) => { data += chunk })
      await new Promise((resolve) => socket.once("connect", resolve))
      socket.write(`POST ${url.pathname}/cookies HTTP/1.1\r\n`
        + `Host: ${url.host}\r\nOrigin: ${url.origin}\r\n`
        + "Content-Type: application/x-www-form-urlencoded\r\n"
        + "Content-Length: 100\r\nConnection: keep-alive\r\n\r\ncookies=abc")
      await new Promise((resolve) => setTimeout(resolve, 900))
      expect(data).toContain("408")
      expect(socket.destroyed).toBe(true)
      socket.destroy()
    } finally {
      page.cancel()
      await page.completion.catch(() => {})
    }
  })
})

// B6/B7 delta hand-offs from the drivers-legacy lane.
import { EventEmitter } from "node:events"
import { launchIsolatedBrowser } from "../../src/browser/cdp-launch.mjs"
import { navigateSite, recordedNavigationFailure }
  from "../../src/browser/navigation.mjs"
import { siteById } from "../../src/browser/sites.mjs"

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.kills = []
  child.kill = (signal) => {
    child.kills.push(signal ?? "SIGTERM")
    child.exitCode = 0
    queueMicrotask(() => child.emit("exit", 0, null))
    return true
  }
  return child
}
const versionFor = (port) => ({
  Browser: "Chrome/159.0.0.0",
  webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test-id`
})
async function launchWith(overrides) {
  const root = await fs.mkdtemp(join(tmpdir(), "maxrouter-s86-cdp-"))
  const children = []
  const child = fakeChild()
  children.push(child)
  const options = {
    profileDir: root, channel: "chrome", platform: "linux", env: {},
    timeoutMs: 400, cdpTimeoutMs: 150,
    fileExists: async () => true,
    reservePortImpl: async () => 49152,
    spawnImpl: () => {
      if (children.length === 1 && children[0].exitCode === null)
        return children[0]
      const next = fakeChild()
      children.push(next)
      return next
    },
    versionImpl: async (port) => {
      await fs.writeFile(join(root, "DevToolsActivePort"),
        `${port}\n/devtools/browser/test-id\n`)
      return versionFor(port)
    },
    connectImpl: async () => ({
      contexts: () => [{ pages: () => [] }],
      newBrowserCDPSession: async () => ({ send: async () => {} })
    }),
    ...overrides
  }
  try {
    return { result: await launchIsolatedBrowser(options), child, children, root }
  } catch (error) { return { error, child, children, root } }
}

describe("B6 CDP launch/close/session/send are bounded", () => {
  test("hung connect fails at the bound with exact stage, child stopped", async () => {
    const { error, child, root } = await launchWith({
      connectImpl: () => new Promise(() => {})
    })
    try {
      expect(error.innerStage).toBe("cdp-attach-timeout")
      expect(error.message).toContain("nothing was dispatched")
      expect(child.exitCode).toBe(0)
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })

  test("hung session send during launch fails bounded, child stopped", async () => {
    const { error, child, root } = await launchWith({
      connectImpl: async () => ({
        contexts: () => [{ pages: () => [] }],
        newBrowserCDPSession: async () => ({
          send: () => new Promise(() => {})
        })
      })
    })
    try {
      expect(error.innerStage).toBe("cdp-session-timeout")
      expect(child.exitCode).toBe(0)
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })

  test("hung Browser.close session falls through to signals on close()", async () => {
    let sends = 0
    const { result: context, child, root } = await launchWith({
      connectImpl: async () => ({
        contexts: () => [{ pages: () => [] }],
        newBrowserCDPSession: async () => ({
          send: (method) => {
            sends++
            return method === "Browser.close"
              ? new Promise(() => {}) : Promise.resolve()
          }
        })
      })
    })
    try {
      await context.close()
      expect(sends).toBe(2)
      expect(child.kills).toEqual(["SIGTERM"])
      expect(child.exitCode).toBe(0)
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })

  test("hung reserve-port and version steps fail at the launch bound", async () => {
    const reserve = await launchWith({
      reservePortImpl: () => new Promise(() => {})
    })
    try {
      expect(reserve.error.innerStage).toBe("cdp-reserve-port-timeout")
    } finally { await fs.rm(reserve.root, { recursive: true, force: true }) }
    const version = await launchWith({
      versionImpl: () => new Promise(() => {})
    })
    try {
      expect(version.error.message).toContain("did not answer")
      expect(version.children.length).toBe(3)
      for (const spawned of version.children)
        expect(spawned.exitCode).toBe(0)
    } finally { await fs.rm(version.root, { recursive: true, force: true }) }
  })
})

describe("B7 foreign-origin main-frame errors never deny the site", () => {
  const arena = () => siteById("arena")
  function pageWith({ gotoResult, url = null }) {
    const mainFrame = {}
    const page = {
      mainFrame: () => mainFrame,
      on: (event, fn) => { page.listener = fn },
      off: () => {},
      goto: () => gotoResult,
      ...(url ? { url: () => url } : {})
    }
    return { page, mainFrame }
  }
  const responseEvent = (mainFrame, status, url) => ({
    status: () => status,
    frame: () => mainFrame,
    request: () => ({ isNavigationRequest: () => true }),
    ...(url !== undefined ? { url: () => url } : {})
  })

  test("foreign 403 hop does not win against a final on-origin 200", async () => {
    const site = arena()
    const { page, mainFrame } = pageWith({
      gotoResult: new Promise((resolve) => setTimeout(
        () => resolve({ status: () => 200, url: () => site.url }), 30))
    })
    const pending = navigateSite(page, site)
    page.listener(responseEvent(mainFrame, 403, "https://foreign.example/login"))
    expect((await pending).status()).toBe(200)
    expect(recordedNavigationFailure(page)).toBeNull()
  })

  test("on-origin 403 still fails fast as access denied", async () => {
    const site = arena()
    const { page, mainFrame } = pageWith({
      gotoResult: new Promise(() => {})
    })
    const pending = navigateSite(page, site)
    page.listener(responseEvent(mainFrame, 403, site.url))
    await expect(pending).rejects.toThrow("BROWSER_ACCESS_DENIED")
    expect(recordedNavigationFailure(page)).toBe("BROWSER_ACCESS_DENIED")
  })

  test("final foreign 403 is origin-mismatch and preserves a recorded code", async () => {
    const site = arena()
    let status = 429
    let finalUrl = site.url
    const page = {
      goto: async () => ({ status: () => status, url: () => finalUrl })
    }
    await expect(navigateSite(page, site)).rejects.toThrow("BROWSER_RATE_LIMITED")
    status = 403
    finalUrl = "https://foreign.example/login"
    const error = await navigateSite(page, site).catch((caught) => caught)
    expect(error.message).toBe("BROWSER_NAVIGATION_FAILED")
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.nextStep).toContain("nothing was dispatched")
    // The earlier hard code was not overwritten by the foreign 403.
    expect(recordedNavigationFailure(page)).toBe("BROWSER_RATE_LIMITED")
  })
})
