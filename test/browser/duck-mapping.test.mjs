import { describe, test, expect } from "bun:test"
import { siteById, requireChatMapping, manualGoogleStatus } from "../../src/browser/sites.mjs"
import { VERIFIED_USER_MESSAGE } from "../../scripts/review-duckai-ui.mjs"

// Duck.ai assistant selector from live DOM evidence (owner DevTools,
// 2026-12-10, completed guest chat, one turn, model GPT-6 Luna; Elements
// find "Hello! What would you like to work on?", 1 of 1). The selector
// anchors on the stable per-turn heading attribute
// h3[data-response-heading="active"] plus stable Tailwind utilities
// (space-y-4, whitespace-normal). No build-hashed class is pinned.
// done stays undefined: no terminal marker was observed INSIDE the answer
// container, so completion is Stop detach plus 300 ms text stability.
// error is role-based p[role="alert"]. This test performs no live
// browser, network, or send action.
describe("duckai map is complete from live DOM evidence", () => {
  test("current map: reviewed controls, attribute-anchored assistant, role-based error, no done", () => {
    const duck = siteById("duckai")
    expect(duck.url).toBe("https://duck.ai/")
    expect(duck.anonymous).toBe(true)
    expect(duck.selectors.composer).toBe('textarea[name="user-prompt"]')
    expect(duck.selectors.send).toBe('button[aria-label="Send"]')
    expect(duck.selectors.newChat).toBe('button:has-text("New Chat")')
    expect(duck.selectors.busy).toBe('button[aria-label="Stop generating"]')
    expect(duck.selectors.assistant).toBe('h3[data-response-heading="active"] ~ div div.space-y-4.whitespace-normal')
    expect(duck.selectors.error).toBe('p[role="alert"]')
    expect(duck.selectors.done).toBeUndefined()
    expect(duck.selectors.modelTrigger).toBe('button[data-testid="model-picker-button"]')
    expect(duck.selectors.modelOptions).toBe('button[role="menuitemradio"]')
    expect(duck.selectors.modelIdAttribute).toBe("data-testid")
    expect(manualGoogleStatus("duckai")).toBe("not-offered")
  })
  test("requireChatMapping passes with the live assistant selector", () => {
    expect(() => requireChatMapping(siteById("duckai").selectors)).not.toThrow()
  })
  test("assistant selector pins no build-hashed class", () => {
    const assistant = siteById("duckai").selectors.assistant
    for (const hashed of ["lowRs8AJr4CRGAgaWAlx", "NqEKrz_7_m5WAEP0iQsi", "IBx5GIRzX4uCP2RiGcHQ", "Ev3dKFMTWJVQqppdyOo3", "P_VbgfSc1lfUKVx4fL38", "FiWIqx2iP14IVKqQ2gf8", "oAlVHwqPROPOzHV0Ivi2", "mdf7OSVQjJReJd0mRUCv", "euqpt1GULXCjy40V7MUd", "MQia3ACWPen6rnvdhnil"]) {
      expect(assistant).not.toContain(hashed)
    }
    expect(assistant).toContain('h3[data-response-heading="active"]')
  })
  test("radio picker trio is complete in form", () => {
    const selectors = siteById("duckai").selectors
    expect(selectors.modelTrigger).toBe('button[data-testid="model-picker-button"]')
    expect(selectors.modelOptions).toBe('button[role="menuitemradio"]')
    expect(selectors.modelIdAttribute).toBe("data-testid")
    expect(selectors.modelSelect).toBeUndefined()
  })
  test("user-message locator is verified live; it marks user turns only, not the assistant", () => {
    // Live DOM (Playwright, 2026-12-10): the user turn is
    // div[data-testid="user-message"][data-user-prompt="true"]. The hashed
    // class observed there is never pinned. This locator proves an empty
    // user history when its count is 0; it does not supply the done
    // selector and is not the assistant element.
    expect(VERIFIED_USER_MESSAGE).toBe('[data-testid="user-message"]')
    expect(siteById("duckai").selectors.assistant).not.toBe('[data-testid="user-message"]')
    expect(() => requireChatMapping(siteById("duckai").selectors)).not.toThrow()
  })
})
