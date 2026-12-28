import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { existingBrowserEnabled } from "../../src/browser/options.mjs"
import {
  ExistingBrowserRuntime, sendExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"
import { DuckAIPlugin, G4FPlugin } from "../../index.mjs"
import { runDoctor } from "../../src/doctor.mjs"

// Owner rule 2026-12-22: a tab in the already-open Chrome/Edge is
// the normal/default Connect path for every site; after manual
// sign-in in that tab, discovery happens in the background and
// models list in the host automatically. No Confirm tab, no
// second Chrome window. Only explicit existingBrowser: false
// opts into the isolated profile.
describe("existing-browser is the default path", () => {
  test("absent/true means existing tab; only explicit false is isolated", () => {
    expect(existingBrowserEnabled({})).toBe(true)
    expect(existingBrowserEnabled({ existingBrowser: true })).toBe(true)
    expect(existingBrowserEnabled({ existingBrowser: false })).toBe(false)
    expect(existingBrowserEnabled(undefined)).toBe(true)
  })

  test("default connect: login surface -> signed-in chat surface auto-discovers once, no Confirm step", async () => {
    const commands = []
    let statePolls = 0
    const sender = async (command) => {
      commands.push(command.type)
      if (command.type === "open-site")
        return { requestId: command.requestId, ok: true, siteId: "deepseek",
          state: "login-required", created: true,
          session: "browser-managed", guidance: "manual-sign-in" }
      if (command.type === "site-state") {
        statePolls++
        // Owner signs in manually (incl. Continue with Google);
        // the tab then reports the signed-in chat surface.
        return { requestId: command.requestId, ok: true,
          siteId: "deepseek",
          state: statePolls < 2 ? "login-required" : "ready",
          session: "browser-managed",
          guidance: statePolls < 2 ? "manual-sign-in" : "none" }
      }
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true, dispatched: false,
          models: [{ label: "DeepSeek Chat (Search on)",
            value: "deepseek-chat:search-on+deepthink-off" }] }
      throw new Error(`unexpected command ${command.type}`)
    }
    const runtime = new ExistingBrowserRuntime("deepseek",
      { captchaWaitMs: 10_000 }, sender)
    const flow = await runtime.authorize("browser")
    expect(flow.instructions).toContain("no Confirm tab")
    expect(flow.instructions).toContain("listed in the host automatically")
    // Exactly: open the tab, poll state in the background, discover
    // once. No confirm command exists in the protocol at all.
    expect(commands.filter((type) => type === "open-site")).toHaveLength(1)
    expect(commands.filter((type) => type === "discover-models")).toHaveLength(1)
    expect(commands).not.toContain("chat-turn")
    const credential = await flow.callback()
    const models = await runtime.models(credential.access)
    expect([...models.values()].map((row) => row.name))
      .toEqual(["DeepSeek Chat (Search on)"])
    await runtime.dispose()
  })

  test("challenge/login gate that never clears fails precisely within the bound, nothing dispatched", async () => {
    const sender = async (command) => {
      if (command.type === "open-site" || command.type === "site-state")
        return { requestId: command.requestId, ok: true, siteId: "arena",
          state: "challenge", session: "browser-managed",
          guidance: "manual-verification" }
      throw new Error(`unexpected command ${command.type}`)
    }
    const runtime = new ExistingBrowserRuntime("arena",
      { captchaWaitMs: 1_000 }, sender)
    const started = Date.now()
    await expect(runtime.authorize("browser"))
      .rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
    expect(Date.now() - started).toBeLessThan(10_000)
    await runtime.dispose()
  })

  test("bridge absent: precise setup guidance, no second window, no isolated fallback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-no-bridge-"))
    try {
      await expect(sendExistingBrowserCommand(
        { type: "ping", requestId: "request-1" },
        { paths: { tokenFile: join(dir, "missing.token"),
          ipcPath: join(dir, "missing.sock") } }))
        .rejects.toThrow(/EXISTING_BROWSER_NOT_SET_UP: [\s\S]*setup-windows\.ps1[\s\S]*Load unpacked/)
    } finally { await rm(dir, { recursive: true, force: true }) }
    // And through the provider default path: the sender is the only
    // route tried; authorize refuses with the bridge code instead
    // of launching an isolated profile.
    const commands = []
    const hooks = await DuckAIPlugin({}, {
      existingBrowserSender: async (command) => {
        commands.push(command.type)
        throw new Error("EXISTING_BROWSER_NOT_CONNECTED: bridge down")
      }
    })
    expect(hooks.auth.methods[0].label)
      .toBe("Connect website · existing browser tab")
    await expect(hooks.auth.methods[0].authorize())
      .rejects.toThrow("EXISTING_BROWSER_NOT_CONNECTED")
    expect(commands).toEqual(["open-site"])
    await hooks.dispose()
  })

  test("explicit existingBrowser: false keeps the isolated profile entry", async () => {
    const hooks = await DuckAIPlugin({}, { existingBrowser: false })
    expect(hooks.auth.methods[0].label).toContain("Guest (no registration)")
    expect(hooks.auth.methods[1].label).toContain("Paste own site cookies")
    expect(hooks.auth.methods[1].prompts).toHaveLength(1)
    await hooks.dispose()
  })

  test("unwired site opens its tab, allows manual sign-in, then fails closed with zero models", async () => {
    const commands = []
    let polls = 0
    const hooks = await G4FPlugin({}, {
      captchaWaitMs: 10_000,
      existingBrowserSender: async (command) => {
        commands.push(command.type)
        if (command.type === "open-site")
          return { requestId: command.requestId, ok: true, siteId: "g4f",
            state: "login-required", created: true,
            session: "browser-managed", guidance: "manual-sign-in" }
        if (command.type === "site-state") {
          polls++
          return { requestId: command.requestId, ok: true, siteId: "g4f",
            state: polls < 2 ? "login-required" : "ready",
            session: "browser-managed",
            guidance: polls < 2 ? "manual-sign-in" : "none" }
        }
        throw new Error(`unexpected command ${command.type}`)
      }
    })
    expect(hooks.auth.methods[0].label).toContain("chat map missing")
    await expect(hooks.auth.methods[0].authorize())
      .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
    // Tab opened in the same browser; no discovery/chat dispatch.
    expect(commands).toContain("open-site")
    expect(commands).not.toContain("discover-models")
    expect(commands).not.toContain("chat-turn")
    await hooks.dispose()
  })

  test("doctor says plainly whether the bridge is reachable", async () => {
    const old = process.env.MAXROUTER_CONFIG_DIR
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-doctor-bridge-"))
    process.env.MAXROUTER_CONFIG_DIR = dir
    try {
      const down = await runDoctor({
        existingBrowserProbe: async () => {
          throw new Error("EXISTING_BROWSER_NOT_SET_UP")
        }
      })
      expect(down.existingBrowserBridge.reachable).toBe(false)
      expect(down.existingBrowserBridge.code)
        .toBe("EXISTING_BROWSER_NOT_SET_UP")
      const downCheck = down.checks
        .find((check) => check.id === "existing-browser-bridge")
      expect(downCheck.ok).toBe(false)
      expect(downCheck.detail).toContain("Load unpacked")
      expect(downCheck.detail)
        .toContain("instead of opening a second Chrome window")
      expect(down.sites.every((site) => site.existingBrowser)).toBe(true)

      const up = await runDoctor({
        // Pairing is proven only by equal reported versions with
        // versionSkew false (M30-7, 02e79499); a bare ok:true is
        // reachable-but-unproven and warns instead.
        existingBrowserProbe: async () => ({ ok: true,
          extensionVersion: "0.8", hostVersion: "0.8",
          versionSkew: false })
      })
      expect(up.existingBrowserBridge.reachable).toBe(true)
      const upCheck = up.checks
        .find((check) => check.id === "existing-browser-bridge")
      expect(upCheck.ok).toBe(true)
      expect(upCheck.detail).toContain("no Confirm tab")
    } finally {
      if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR
      else process.env.MAXROUTER_CONFIG_DIR = old
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// Owner live defect 2026-12-23: CLI state arena was ready with
// contentExtensionVersion 0.6, but Magpie Connect Arena failed
// EXISTING_BROWSER_RESPONSE_INVALID. The real sender annotates
// open-site/site-state replies with clientVersion +
// contentVersionSkew; runtime revalidation must accept its own
// closed annotation shapes, not reject the live Arena reply.
describe("annotated tab-state replies survive runtime revalidation", () => {
  test("arena connect: annotated open-site then discover lists models", async () => {
    const sender = async (command) => {
      if (command.type === "open-site")
        return { requestId: command.requestId, ok: true, siteId: "arena",
          origin: "https://arena.ai", state: "ready", created: true,
          session: "browser-managed", guidance: "none",
          contentExtensionVersion: "0.6", clientVersion: "0.6",
          contentVersionSkew: false }
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true, dispatched: false,
          models: [{ label: "GPT-5.2", value: "GPT-5.2" }] }
      throw new Error(`unexpected command ${command.type}`)
    }
    const runtime = new ExistingBrowserRuntime("arena", {}, sender)
    const flow = await runtime.authorize("browser")
    const credential = await flow.callback()
    const models = await runtime.models(credential.access)
    expect([...models.values()].map((row) => row.name)).toEqual(["GPT-5.2"])
    await runtime.dispose()
  })
})
