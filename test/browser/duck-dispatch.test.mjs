import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"

const rowFor = (value, name) => {
  const id = createModelIdentity({ site: "duckai", value, name }).id
  return [id, { id, name, fullName: name, value, kind: "named",
    selected: true, scope: { site: "duckai", mode: null, modality: null, provider: null } }]
}
const catalogueOf = (...rows) => {
  const catalogue = new Map(rows)
  Object.defineProperty(catalogue, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: rows[0][1].value,
    scope: { site: "duckai", mode: null, modality: null, provider: null } }) })
  return catalogue
}

test("Duck chat refreshes a stale catalogue instead of refusing a listed model before dispatch", async () => {
  const profile = randomUUID()
  const runtime = new BrowserRuntime("duckai", { timeoutMs: 10_000, captchaWaitMs: 5_000 })
  const [model, row] = rowFor("gpt-6-luna", "GPT-6 Luna")
  // Gateway listed this model from an earlier discovery, but the
  // in-process cache now holds a different (stale) catalogue scope.
  runtime.cacheCatalogue(profile, catalogueOf(rowFor("other-model", "Other Model")))
  let discoveries = 0
  runtime.readModels = async () => {
    discoveries++
    return runtime.cacheCatalogue(profile, catalogueOf([model, row]))
  }
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => {
      const page = { url: () => "https://duck.ai/", isClosed: () => false,
        bringToFront: async () => {}, close: async () => {},
        goto: async () => ({ status: () => 200 }), context: () => context,
        evaluate: async (_fn, arg) => typeof arg === "string" && /recaptcha|hcaptcha|turnstile/.test(arg) ? false : null,
        locator: (selector) => { const loc = { count: async () => selector.includes("user-prompt") ? 1 : 0,
          filter: () => loc, first: () => loc, nth: () => loc,
          isEditable: async () => true, isEnabled: async () => true,
          isVisible: async () => true, innerText: async () => "",
          inputValue: async () => "", getAttribute: async () => null,
          evaluate: async (_fn, arg) => typeof arg === "string" && /recaptcha|hcaptcha|turnstile/.test(arg) ? false : null, evaluateAll: async () => [] }; return loc } }
      pages.push(page); return page
    },
    close: async () => {}
  }
  runtime.contexts.set(profile, context)
  runtime.selectOnPage = async () => {}
  runtime.turnPreflight = async () => ({ ok: true })
  const sends = []
  runtime.sendTurn = async (page, options) => {
    await options.beforeSubmit?.(); sends.push(options.prompt); options.onSubmit?.()
    return "MAXROUTER-DUCK-OK"
  }
  try {
    const result = await runtime.chatTurn(profile, { model,
      messages: [{ role: "user", content: "Reply with exactly MAXROUTER-DUCK-OK" }] })
    expect(result.text).toBe("MAXROUTER-DUCK-OK")
    expect(discoveries).toBe(1)
    expect(sends).toHaveLength(1)
  } finally { await runtime.dispose() }
}, 25_000)

test("Magpie gateway provider/model form dispatches the bare ui2 identity", async () => {
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const { newProfileId } = await import("../../src/browser/profiles.mjs")
  const original = BrowserRuntime.prototype.chatTurn
  let seenModel = null
  BrowserRuntime.prototype.chatTurn = async (_profile, body) => {
    seenModel = body.model
    return { text: "ok", conversationId: null, toolCall: null }
  }
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    const [model] = rowFor("gpt-6-luna", "GPT-6 Luna")
    const response = await loader.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: JSON.stringify({ model: `duckai/${model}`,
        messages: [{ role: "user", content: "hi" }] }) })
    expect(response.status).toBe(200)
    expect(seenModel).toBe(model)
    expect((await response.json()).model).toBe(`duckai/${model}`)
  } finally {
    BrowserRuntime.prototype.chatTurn = original
    await hooks.dispose()
  }
})
