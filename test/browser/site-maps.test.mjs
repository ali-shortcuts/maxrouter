import { test, expect } from "bun:test"
import { SITES, siteById, selectorMap, requireChatMapping } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

const duck = {
  composer: 'textarea[name="user-prompt"]', send: 'button[aria-label="Send"]',
  newChat: 'button:has-text("New Chat")', busy: 'button[aria-label="Stop generating"]',
  assistant: 'h3[data-response-heading="active"] ~ div div.space-y-4.whitespace-normal',
  error: 'p[role="alert"]',
  modelTrigger: 'button[data-testid="model-picker-button"]', modelOptions: 'button[role="menuitemradio"]', modelIdAttribute: "data-testid"
}
test("Duck.ai exposes reviewed controls/picker and assistant/error selectors", () => {
  const map = selectorMap(siteById("duckai"))
  expect(map).toEqual(duck)
  expect(map.done).toBeUndefined()
  expect(() => requireChatMapping(map)).not.toThrow()
})

test("AskAI has no live map: stale IDs removed, requireChatMapping names every missing key", () => {
  const map = selectorMap(siteById("askai"))
  expect(map).toEqual({})
  for (const key of ["composer", "send", "newChat", "assistant", "busy", "done", "error", "modelSelect", "modelTrigger", "modelOptions", "modelIdAttribute"]) expect(map[key]).toBeUndefined()
  expect(() => requireChatMapping(map)).toThrow("BROWSER_MAPPING_REQUIRED: configure composer, send, newChat, assistant, busy or done; see docs/BROWSER-MAPPING.md")
})

test("partial maps remain setup-only and are not counted as completed maps", () => {
  const ready = SITES.filter((site) => {
    try { requireChatMapping(selectorMap(site)); return true } catch { return false }
  })
  expect(ready.map(({ id }) => id)).toEqual(["duckai", "gemma"])
  for (const id of ["askai", "infinall", "arena", "g4f"]) {
    const runtime = new BrowserRuntime(id)
    try { expect(() => requireChatMapping(runtime.selectors)).toThrow("BROWSER_MAPPING_REQUIRED") }
    finally { void runtime.dispose() }
  }
  for (const id of ["askai", "infinall", "arena"]) expect(siteById(id).selectors).toEqual({})
  // G4F is partial too: controls/busy/modelSelect reviewed, assistant
  // removed as disproven 2026-12-10, so it stays setup-only.
  expect(siteById("g4f").selectors).toEqual({
    composer: "#userInput", send: "#sendButton", newChat: 'button[aria-label="Start a new conversation"]',
    busy: ".stop_generating:not(.stop_generating-hidden)", modelSelect: "#model"
  })
  expect(() => requireChatMapping(siteById("g4f").selectors)).toThrow("BROWSER_MAPPING_REQUIRED: configure assistant; see docs/BROWSER-MAPPING.md")
  // T3 Chat is partial, not empty: composer/send/newChat/busy reviewed
  // 2026-12-10, error pinned from one live hCaptcha-alert sighting
  // (corrected re-run, same day), assistant still missing, so it stays
  // setup-only too.
  expect(siteById("t3-chat").selectors).toEqual({
    composer: "textarea#chat-input", send: 'button[type="submit"][aria-label="Send message"]',
    newChat: 'a:has-text("New Chat")', busy: 'button:has-text("Cancel message")',
    error: 'div[role="alert"]'
  })
  expect(() => requireChatMapping(siteById("t3-chat").selectors)).toThrow("BROWSER_MAPPING_REQUIRED: configure assistant; see docs/BROWSER-MAPPING.md")
})

test("Duck.ai defaults permit reviewed selector overrides but reject invalid/mixed picker overrides", () => {
  // Fixture-only overrides, not proposed live selectors.
  const overridden = selectorMap(siteById("duckai"), { assistant: ".fixture-final-answer" })
  expect(() => requireChatMapping(overridden)).not.toThrow()
  expect(overridden.modelTrigger).toBe(duck.modelTrigger)
  for (const fields of [{ modelSelect: "#fixture", modelTrigger: "#fixture-trigger" }, { modelIdAttribute: "onclick" }, { assistant: "" }]) {
    expect(() => selectorMap(siteById("duckai"), fields)).toThrow()
  }
  expect(() => selectorMap(siteById("askai"), { modelTrigger: "#fixture-trigger" })).toThrow("INVALID_MODEL_PICKER")
})

test("Gemma keeps final-answer separation and the reviewed production picker", () => {
  const map = selectorMap(siteById("gemma"))
  expect(map.assistant).toBe(".chat-markdown.bg-transparent.text-foreground")
  expect(map.modelTrigger).toBe('button[aria-haspopup="menu"]')
  expect(map.modelOptions).toBe('[role="menuitem"]:not(:has-text("Upgrade"))')
  expect(map.modelIdAttribute).toBe("text")
  expect(() => requireChatMapping(map)).not.toThrow()
})

test("Gemma completes without a done or error selector: new element, Stop detach, text stability", () => {
  // Live 2026-12-10: no dedicated done element exists on gemmaai.online/chat
  // and no error element was observed. Completion is therefore defined by
  // all three together (see sendChat in src/browser/ui.mjs): a NEW
  // assistant element (count exactly expectedAnswers + 1), the busy
  // control detaching, plus stable final-answer text. A Test-shaped "hi"
  // probe false-completed at 2,389 ms on stale turn-2 text ("OK") with
  // the count stuck at 2, so stable last-assistant text alone is never
  // completion. Inventing a done/error selector here would be a fake.
  const map = selectorMap(siteById("gemma"))
  expect(map.busy).toBe('button[aria-label^="Stop"]')
  expect(map.done).toBeUndefined()
  expect(map.error).toBeUndefined()
  expect(() => requireChatMapping(map)).not.toThrow()
})
