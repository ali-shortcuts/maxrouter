// Cycle 52 regressions H51-1 / H51-3 (existing-browser):
// H51-1 a foreign agent scope was served the owner's cached answer
// and a foreign closeConversation cleared the uncertain-turn
// quarantine, re-arming a duplicate resend.
// H51-3 a human-gate wait ending cleared:false (tab never reported
// ready) was ignored by chat resume, discovery resume and
// authorize, dispatching into an unproven tab.
// Fixture evidence only: no real site, sign-in, or live claim.
import { test, expect } from "bun:test"
import {
  EXISTING_BROWSER_PROFILE_ID, ExistingBrowserRuntime
} from "../../src/browser/existing-browser.mjs"

const profile = EXISTING_BROWSER_PROFILE_ID
const MODELS = [{ label: "Model 0", value: "model-0" }]
const body = (content = "hi") => ({ model: "model-0",
  messages: [{ role: "user", content }] })

function fixture({ captchaWaitMs = 1_000 } = {}) {
  const commands = []
  const state = { chatMode: "ok", discoverMode: "ok",
    tabState: "ready", openState: "ready" }
  const sender = async (command) => {
    commands.push(command.type)
    if (command.type === "discover-models") {
      if (state.discoverMode === "gate")
        return { requestId: command.requestId, ok: false,
          siteId: "duckai", error: "BROWSER_CAPTCHA_REQUIRED",
          errorStage: "gate-challenge", dispatched: false }
      return { requestId: command.requestId, ok: true,
        dispatched: false, models: MODELS }
    }
    if (command.type === "chat-turn") {
      if (state.chatMode === "gate")
        return { requestId: command.requestId, ok: false,
          siteId: "duckai", error: "BROWSER_CAPTCHA_REQUIRED",
          errorStage: "gate-challenge", dispatched: false }
      if (state.chatMode === "uncertain") {
        const error = new Error("BROWSER_TURN_UNCERTAIN: reply lost")
        error.dispatchAttempted = true
        throw error
      }
      return { requestId: command.requestId, ok: true,
        text: "owner answer", dispatched: true }
    }
    if (command.type === "open-site")
      return { requestId: command.requestId, ok: true,
        siteId: "duckai", state: state.openState, created: true,
        session: "browser-managed",
        guidance: state.openState === "ready" ? "none" : "none" }
    if (command.type === "site-state")
      return { requestId: command.requestId, ok: true,
        siteId: "duckai", state: state.tabState,
        session: "browser-managed", guidance: "none" }
    throw new Error(`unexpected ${command.type}`)
  }
  const rt = new ExistingBrowserRuntime("duckai",
    { captchaWaitMs }, sender)
  rt.bugMonitor = () => {}
  return { rt, commands, state,
    chats: () => commands.filter((t) => t === "chat-turn").length,
    discovers: () =>
      commands.filter((t) => t === "discover-models").length }
}

test("H51-1 foreign agent is never served the cached answer or thread", async () => {
  const { rt, chats } = fixture()
  const first = await rt.chatTurn(profile, body(), undefined,
    { key: "session-1", agent: "agent-a" })
  expect(first.text).toBe("owner answer")
  // Same conversation identity + history + model, foreign scope:
  // conflict, no cache leak, no dispatch.
  const foreign = await rt.chatTurn(profile, body(), undefined,
    { key: "session-1", agent: "agent-b" }).catch((e) => e)
  expect(foreign.message).toContain("BROWSER_CONVERSATION_CONFLICT")
  expect(foreign.innerStage).toBe("conflict-agent-mismatch")
  expect(foreign.notDispatched).toBe(true)
  expect(foreign.dispatchAttempted).toBe(false)
  expect(chats()).toBe(1)
  // Foreign continuation of the established thread also refuses.
  const cont = await rt.chatTurn(profile, { model: "model-0",
    messages: [{ role: "user", content: "hi" },
      { role: "assistant", content: "owner answer" },
      { role: "user", content: "more" }] }, undefined,
    { key: "session-1", agent: "agent-b" }).catch((e) => e)
  expect(cont.innerStage).toBe("conflict-agent-mismatch")
  expect(chats()).toBe(1)
  // The owner still gets the labelled cache, and a foreign close
  // neither tombstones nor clears the owner's conversation.
  expect(await rt.closeConversation(profile, "session-1", "agent-b"))
    .toBe(false)
  const retry = await rt.chatTurn(profile, body(), undefined,
    { key: "session-1", agent: "agent-a" })
  expect(retry.cached).toBe(true)
  expect(retry.text).toBe("owner answer")
  expect(chats()).toBe(1)
  expect(await rt.closeConversation(profile, "session-1", "agent-a"))
    .toBe(true)
  await rt.dispose()
})

test("H51-1 foreign close never clears the uncertain quarantine", async () => {
  const { rt, chats, state } = fixture()
  state.chatMode = "uncertain"
  const uncertain = await rt.chatTurn(profile, body(), undefined,
    { key: "session-u", agent: "agent-a" }).catch((e) => e)
  expect(uncertain.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(chats()).toBe(1)
  state.chatMode = "ok"
  // Foreign close: no-op. The identical history under a new
  // session identity stays quarantined (no duplicate resend).
  expect(await rt.closeConversation(profile, "session-u", "agent-b"))
    .toBe(false)
  const retry = await rt.chatTurn(profile, body(), undefined,
    { key: "session-u2", agent: "agent-a" }).catch((e) => e)
  expect(retry.innerStage).toBe("quarantine-retry")
  expect(retry.dispatchAttempted).toBe(true)
  expect(chats()).toBe(1)
  // Foreign scope claiming the uncertain conversation conflicts.
  const foreign = await rt.chatTurn(profile, body("other"),
    undefined, { key: "session-u", agent: "agent-b" })
    .catch((e) => e)
  expect(foreign.innerStage).toBe("conflict-agent-mismatch")
  expect(chats()).toBe(1)
  // Only the owner's close ends the quarantine; a later deliberate
  // conversation may then ask the same question again. (The
  // quarantined session-u2 retry recorded its own entry, so the
  // deliberate conversation is a fresh identity.)
  await rt.closeConversation(profile, "session-u", "agent-a")
  const deliberate = await rt.chatTurn(profile, body(), undefined,
    { key: "session-u3", agent: "agent-a" })
  expect(deliberate.cached).toBe(false)
  expect(chats()).toBe(2)
  await rt.dispose()
})

test("H51-3 chat resume never redispatches into an unproven tab", async () => {
  const { rt, chats, state } = fixture()
  state.chatMode = "gate"
  state.tabState = "unknown"
  const error = await rt.chatTurn(profile, body(), undefined,
    { key: "session-g", agent: "agent-a" }).catch((e) => e)
  expect(error.message).toContain("BROWSER_UI_TIMEOUT")
  expect(error.message).toContain("last state unknown")
  expect(error.innerStage).toBe("tab-message")
  expect(error.notDispatched).toBe(true)
  expect(error.dispatchAttempted).toBe(false)
  expect(error.nextStep).toBe("check-site-tab-manually")
  // Exactly the one proven-not-dispatched gate stop; no resume send.
  expect(chats()).toBe(1)
  // Proven not-dispatched: not quarantined, a deliberate retry sends.
  state.chatMode = "ok"
  const retry = await rt.chatTurn(profile, body(), undefined,
    { key: "session-g", agent: "agent-a" })
  expect(retry.text).toBe("owner answer")
  expect(chats()).toBe(2)
  await rt.dispose()
})

test("H51-3 discovery resume never redisispatches into an unproven tab", async () => {
  const { rt, discovers, state } = fixture()
  state.discoverMode = "gate"
  state.tabState = "loading"
  const error = await rt.models(profile).catch((e) => e)
  expect(error.message).toContain("BROWSER_UI_TIMEOUT")
  expect(error.message).toContain("last state loading")
  expect(error.innerStage).toBe("tab-message")
  expect(error.notDispatched).toBe(true)
  expect(discovers()).toBe(1)
  // Discovery state keeps the exact where/next-step, not a bare code.
  expect(rt.lastDiscoveryError()).toMatchObject({
    code: "BROWSER_UI_TIMEOUT", innerStage: "tab-message",
    nextStep: "check-site-tab-manually" })
  await rt.dispose()
})

test("H51-3 authorize never discovers into an unproven tab", async () => {
  const { rt, commands, discovers, state } = fixture()
  state.openState = "unknown"
  state.tabState = "unknown"
  const error = await rt.authorize("browser").catch((e) => e)
  expect(error.message).toContain("BROWSER_UI_TIMEOUT")
  expect(error.innerStage).toBe("tab-message")
  expect(error.notDispatched).toBe(true)
  expect(commands).toContain("open-site")
  expect(discovers()).toBe(0)
  await rt.dispose()
})

test("H51-3 unwired site keeps its unsupported verdict, zero dispatch", async () => {
  const commands = []
  const sender = async (command) => {
    commands.push(command.type)
    if (command.type === "open-site" || command.type === "site-state")
      return { requestId: command.requestId, ok: true, siteId: "g4f",
        state: "unknown", session: "browser-managed",
        guidance: "none" }
    throw new Error(`unexpected ${command.type}`)
  }
  const rt = new ExistingBrowserRuntime("g4f",
    { captchaWaitMs: 1_000 }, sender)
  rt.bugMonitor = () => {}
  await expect(rt.authorize("browser"))
    .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
  expect(commands).not.toContain("discover-models")
  expect(commands).not.toContain("chat-turn")
  await rt.dispose()
})
