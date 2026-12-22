import { test, expect, beforeAll, afterAll } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// These tests exercise the isolated-profile connection flow
// (manual Google / cookie paste / Confirm callback / saved
// profile). Existing-browser is the default Connect path, so the
// fixture sites opt into the isolated profile explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-connection-command-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({
    sites: {
      gemma: { existingBrowser: false },
      arena: { existingBrowser: false }
    }
  }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

const cli = fileURLToPath(new URL("../../bin/opencode-multiverse-auth.mjs", import.meta.url))
test("CLI help exposes the distinct manual Google connection flag", () => {
  const text = execFileSync(process.execPath, [cli, "help"], { encoding: "utf8" })
  expect(text).toContain("--google")
  expect(text).toContain("Path 1")
  expect(text).toContain("Continue with Google (manual)")
  expect(text).toContain("Path 2")
  expect(text).toContain("own-site cookies")
  expect(text).not.toContain("legacy")
  expect(text).not.toContain("cookie-paste commands")
}, 30_000) // spawns the CLI subprocess; slow disks/load exceed the 5s default

test("CLI logs the chosen connection path before the helper instructions", async () => {
  const { runConnection } = await commandModule()
  for (const [mode, path] of [["google", "Path: Path 1 — Continue with Google (manual)"], ["cookies", "Path: Path 2 — Paste own-site cookies"], ["browser", "Path: Browser / guest"]]) {
    const f = fixture()
    expect(await runConnection("gemma", mode, f.dependencies)).toBe(0)
    expect(f.output).toContain(path)
    expect(f.output.indexOf(path)).toBeLessThan(f.output.indexOf("Manual sign-in fixture"))
  }
})

async function commandModule() { return import("../../src/browser/connection-command.mjs") }
const profile = "11111111-1111-4111-8111-111111111111"
function fixture({ authorizeError, callbackError, callbackWait, saveError, disposeError } = {}) {
  const calls = [], output = [], errors = []
  const dependencies = {
    runtimeFactory: (site) => {
      calls.push(["runtime", site])
      return {
        authorize: async (mode) => {
          calls.push(["authorize", mode])
          if (authorizeError) throw new Error(authorizeError)
          return { instructions: "Manual sign-in fixture", url: "http://127.0.0.1:12345/fixture-only", callback: async () => {
            calls.push(["callback"])
            if (callbackError) throw new Error(callbackError)
            if (callbackWait) await callbackWait
            return { access: profile }
          } }
        },
        dispose: async () => { calls.push(["dispose"]); if (disposeError) throw new Error(disposeError) }
      }
    },
    saveConnection: async (...args) => { calls.push(["save", ...args]); if (saveError) throw new Error(saveError) },
    deleteProfile: async (...args) => { calls.push(["delete", ...args]) },
    log: (text) => output.push(text), reportError: (text) => errors.push(text)
  }
  return { calls, output, errors, dependencies }
}

test("CLI chooses a single explicit connection mode and refuses mixed or unknown flags", async () => {
  const { connectionMode } = await commandModule()
  expect(connectionMode([])).toBe("browser")
  expect(connectionMode(["--google"])).toBe("google")
  expect(connectionMode(["--cookies"])).toBe("cookies")
  for (const args of [["--google", "--cookies"], ["--cookies", "--google"], ["--google", "--google"], ["--api-key"], ["--google=token"], null]) expect(connectionMode(args)).toBeNull()
})

test("manual Google CLI saves only after confirmation and disposes without deleting the saved profile", async () => {
  const { runConnection } = await commandModule()
  const f = fixture()
  expect(await runConnection("gemma", "google", f.dependencies)).toBe(0)
  expect(f.calls).toEqual([["runtime", "gemma"], ["authorize", "google"], ["callback"], ["save", "gemma", profile], ["dispose"]])
  expect(f.errors).toEqual([])
  expect(f.output.at(-1)).toContain("Local harness connection saved")
})

for (const code of ["BROWSER_GOOGLE_NOT_AVAILABLE", "BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED", "BROWSER_LAUNCH_FAILED"]) {
  test(`manual Google CLI preserves ${code} without a fallback, save or raw diagnostic`, async () => {
    const { runConnection } = await commandModule()
    const f = fixture({ authorizeError: `${code}: private-account-url-cookie`, disposeError: "another-private-browser-error" })
    expect(await runConnection("arena", "google", f.dependencies)).toBe(1)
    expect(f.calls).toEqual([["runtime", "arena"], ["authorize", "google"], ["dispose"]])
    expect(f.errors).toHaveLength(1)
    expect(f.errors[0]).toStartWith(`${code}:`)
    expect(f.errors[0]).not.toContain("private-account-url-cookie")
    expect(f.errors[0]).not.toContain("another-private-browser-error")
    expect(f.output).toEqual([])
  })
}

test("cancelled manual sign-in never saves or deletes an unconfirmed profile", async () => {
  const { runConnection } = await commandModule()
  const f = fixture({ callbackError: "BROWSER_SIGN_IN_CANCELLED: private-detail" })
  expect(await runConnection("gemma", "google", f.dependencies)).toBe(1)
  expect(f.calls).toEqual([["runtime", "gemma"], ["authorize", "google"], ["callback"], ["dispose"]])
  expect(f.errors[0]).toStartWith("BROWSER_SIGN_IN_CANCELLED:")
  expect(f.errors[0]).not.toContain("private-detail")
  expect(f.output.join(" ")).not.toContain("connection saved")
})

test("failed connection save removes only its newly confirmed profile and never retries", async () => {
  const { runConnection } = await commandModule()
  const f = fixture({ saveError: "BROWSER_CONNECTIONS_BUSY: private-lock-path" })
  expect(await runConnection("gemma", "google", f.dependencies)).toBe(1)
  expect(f.calls).toEqual([["runtime", "gemma"], ["authorize", "google"], ["callback"], ["save", "gemma", profile], ["dispose"], ["delete", "gemma", profile]])
  expect(f.errors[0]).toStartWith("BROWSER_CONNECTIONS_BUSY:")
  expect(f.errors[0]).not.toContain("private-lock-path")
})

test("cleanup failure after saving is reported safely without deleting an accepted profile", async () => {
  const { runConnection } = await commandModule()
  const f = fixture({ disposeError: "private-profile-path-and-error" })
  expect(await runConnection("gemma", "google", f.dependencies)).toBe(1)
  expect(f.calls.some(([action]) => action === "delete")).toBe(false)
  expect(f.errors[0]).toContain("Connection reference was saved, but cleanup did not finish")
  expect(f.errors[0]).not.toContain("private-profile-path-and-error")
})

test("invalid direct connection mode cannot create a browser or silently select guest", async () => {
  const { runConnection } = await commandModule()
  const f = fixture()
  expect(await runConnection("gemma", "automatic-google", f.dependencies)).toBe(1)
  expect(f.calls).toEqual([])
  // The bounded precise code is surfaced, not collapsed to a generic failure.
  expect(f.errors[0]).toStartWith("INVALID_BROWSER_AUTH_MODE:")
})


test("CLI never saves a connection while manual sign-in/confirmation is still pending", async () => {
  const { runConnection } = await commandModule()
  let resume
  const callbackWait = new Promise((resolve) => { resume = resolve })
  const f = fixture({ callbackWait })
  const running = runConnection("gemma", "google", f.dependencies)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(f.calls).toEqual([["runtime", "gemma"], ["authorize", "google"], ["callback"]])
  expect(f.output.join(" ")).not.toContain("connection saved")
  resume()
  expect(await running).toBe(0)
  expect(f.calls.filter(([action]) => action === "save")).toHaveLength(1)
})

test("a committed registry update with pending cleanup never deletes the referenced profile", async () => {
  const { runConnection } = await commandModule()
  const f = fixture()
  f.dependencies.saveConnection = async (...args) => { f.calls.push(["save", ...args]); return { cleanupPending: true } }
  expect(await runConnection("gemma", "google", f.dependencies)).toBe(1)
  expect(f.calls.some(([action]) => action === "delete")).toBe(false)
  expect(f.errors[0]).toStartWith("BROWSER_CONNECTIONS_CLEANUP_PENDING:")
  expect(f.errors[0]).toContain("Connection reference was saved")
})
