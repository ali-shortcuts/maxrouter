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

test("extension forwards only exact UI-driver CDP methods", () => {
  for (const method of ["DOM.querySelector", "Input.dispatchMouseEvent",
    "Accessibility.getFullAXTree", "Emulation.setFocusEmulationEnabled"])
    expect(allowedCdpMethod(method)).toBe(true)
  // Script evaluation would read cookies/storage/same-origin data
  // directly, so Runtime.* is refused whole; navigation is bound
  // to the owned tab's own site origin.
  expect(allowedCdpMethod("Page.navigate",
    { url: "https://arena.ai/text" }, "arena")).toBe(true)
  expect(allowedCdpMethod("Page.navigate",
    { url: "https://evil.example/" }, "arena")).toBe(false)
  expect(allowedCdpMethod("Page.navigate")).toBe(false)
  for (const method of ["Runtime.evaluate", "Runtime.callFunctionOn",
    "Network.getCookies", "Storage.getCookies",
    "Fetch.enable", "Browser.close", "Target.createTarget",
    "Page.navigate.evil", ""])
    expect(allowedCdpMethod(method)).toBe(false)
})
