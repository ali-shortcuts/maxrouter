import { test, expect } from "bun:test"
import { allowedCdpMethod, allowedSiteUrl }
  from "../../integrations/browser-extension/policy.js"

test("extension opens tabs only on allowlisted site origins", () => {
  expect(allowedSiteUrl("arena", "https://arena.ai/text"))
    .toBe("https://arena.ai/text")
  expect(allowedSiteUrl("arena", "https://evil.example/text")).toBeNull()
  expect(allowedSiteUrl("arena", "https://arena.ai@evil.example/")).toBeNull()
  expect(allowedSiteUrl("unknown", "https://arena.ai/")).toBeNull()
  expect(allowedSiteUrl("deepseek", "https://chat.deepseek.com/"))
    .toBe("https://chat.deepseek.com/")
})

test("extension forwards only UI-driver CDP domains", () => {
  for (const method of ["Page.navigate", "Runtime.evaluate",
    "DOM.querySelector", "Input.dispatchMouseEvent",
    "Accessibility.getFullAXTree", "Emulation.setFocusEmulationEnabled"])
    expect(allowedCdpMethod(method)).toBe(true)
  for (const method of ["Network.getCookies", "Storage.getCookies",
    "Fetch.enable", "Browser.close", "Target.createTarget",
    "Page.navigate.evil", ""])
    expect(allowedCdpMethod(method)).toBe(method === "Page.navigate.evil")
})
