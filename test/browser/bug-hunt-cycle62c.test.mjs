// Bug hunt cycle 62c regression (sites/model-identity):
// H61-3 the selector-map duplicate/alias gate judged only exact
// identity-attribute values on a bare compound, so pattern
// operators ([aria-label^="Se"], [aria-label*="en"],
// [aria-label~="Send"]), case variants ([aria-label="send" i])
// and descendant/combinator spelling (main button[aria-label=
// "Send"], body #sendButton) aliased the Send/composer control
// as the discovery/picker control and the discovery click could
// send the draft. Identity constraints are now judged on the
// target compound by what they can match, case-folded.
// H61-4 capability-suffix stripping demanded the exact emitted
// bytes, so spacing/punctuation variants ("Auto  ·  tool marker
// proven (L4)", "Auto·tool-marker proven [L4].") hid the Arena
// router identity behind a fake L4 claim and minted as named
// tool-eligible. Suffix words must all appear in order; only
// separators and trailing punctuation may vary.
import { describe, expect, test } from "bun:test"
import { selectorMap, siteById } from "../../src/browser/sites.mjs"
import { arenaToolClaimEligible, classifyModelLabel,
  createModelIdentity, stripCapabilitySuffix }
  from "../../src/browser/model-identity.mjs"

const duck = siteById("duckai")
const g4f = siteById("g4f")
const t3 = siteById("t3-chat")
const picker = { modelOptions: '[role="menuitem"]',
  modelIdAttribute: "text" }
const refusal = (fn) => {
  try { fn() } catch (error) { return error }
  return null
}

describe("H61-3 pattern/case/descendant selector aliases refuse", () => {
  test("identity pattern operators cannot alias Send as trigger", () => {
    for (const modelTrigger of [
      'button[aria-label^="Se"]', 'button[aria-label$="nd"]',
      'button[aria-label*="en"]', 'button[aria-label~="Send"]',
      'button[aria-label="send" i]', 'button[aria-label="SEND"]',
      "button[aria-label]", 'main button[aria-label="Send"]',
      'main > button[aria-label^="Se"]',
      'button:has-text("Send")'
    ]) {
      const error = refusal(() =>
        selectorMap(duck, { modelTrigger, ...picker }))
      expect(error?.message).toContain("INVALID_SELECTORS")
      expect(error?.message).toContain("send")
      expect(error?.message).toContain("modelTrigger")
      expect(error?.innerStage).toBe("selector-map")
      expect(error?.nextStep).toContain("distinct reviewed")
    }
  })
  test("dash pattern and pattern-vs-pattern aliases refuse", () => {
    expect(() => selectorMap(duck, {
      send: 'button[aria-label="Send-message"]',
      modelTrigger: 'button[aria-label|="Send"]', ...picker }))
      .toThrow(/send and modelTrigger/)
    expect(() => selectorMap(duck, {
      send: 'button[aria-label^="Se"]',
      modelTrigger: 'button[aria-label$="nd"]', ...picker }))
      .toThrow(/send and modelTrigger/)
  })
  test("descendant/combinator spelling cannot alias composer/send", () => {
    for (const composer of ["body #sendButton", "div > #sendButton",
      "form ~ #sendButton", "body :is(#sendButton)",
      'body [id^="send"]', "main textarea#sendButton"])
      expect(() => selectorMap(g4f, { composer }))
        .toThrow(/composer and send/)
    expect(() => selectorMap(g4f, {
      send: ".send-btn", composer: "main .send-btn" }))
      .toThrow(/composer and send/)
    expect(() => selectorMap(g4f, {
      send: ".send-btn", composer: '[class~="send-btn"]' }))
      .toThrow(/composer and send/)
    expect(() => selectorMap(duck, {
      send: 'button[type="submit"]',
      modelTrigger: 'main > button[type="submit"]', ...picker }))
      .toThrow(/send and modelTrigger/)
  })
  test("distinct controls and reviewed maps still pass", () => {
    for (const id of ["duckai", "g4f", "t3-chat", "gemma"])
      expect(() => selectorMap(siteById(id))).not.toThrow()
    // Incompatible prefixes name different controls.
    expect(() => selectorMap(t3, {
      modelTrigger: 'button[aria-label^="Select model"]', ...picker }))
      .not.toThrow()
    expect(() => selectorMap(duck, {
      busy: 'button[aria-label^="Stop"]' })).not.toThrow()
    expect(() => selectorMap(duck, {
      assistant: "main .answer-body" })).not.toThrow()
    expect(() => selectorMap(g4f, {
      send: ".send-btn", composer: ".prompt-box" })).not.toThrow()
    // :not exclusion and ancestor scope are not the target.
    expect(() => selectorMap(g4f, {
      composer: "textarea:not(#sendButton)" })).not.toThrow()
    expect(() => selectorMap(g4f, {
      composer: "#sendButton textarea" })).not.toThrow()
  })
})

describe("H61-4 capability-suffix variants cannot hide the router", () => {
  const variants = [
    "Auto  \u00b7  tool marker proven (L4)",
    "Auto \u00b7 tool marker proven (L4).",
    "Auto\u00b7tool marker proven (L4)",
    "Auto \u00b7 tool-marker proven (L4)",
    "Auto: tool marker proven (L4)",
    "Auto (L4 tool proven )",
    "Auto (L4 tool proven).",
    "Auto \u00b7 tool marker proven [L4]",
    "Auto\t\u00b7\tuntested",
    "Auto ( untested )",
    "Auto \u2014 untested",
    "Kimi Max  \u00b7  untested",
    "Kimi Max \u00b7 untested!",
    "Auto.",
    "Kimi (Max)"
  ]
  test("spacing/punctuation variants classify as router", () => {
    for (const name of variants)
      expect(classifyModelLabel({ site: "arena", name }).kind)
        .toBe("router")
  })
  test("variants strip to the bare router label", () => {
    expect(stripCapabilitySuffix("Auto  \u00b7  tool marker proven (L4)"))
      .toBe("Auto")
    expect(stripCapabilitySuffix("Auto\u00b7tool-marker proven [L4]."))
      .toBe("Auto")
    expect(stripCapabilitySuffix("Kimi Max \u00b7 untested!"))
      .toBe("Kimi Max")
    expect(stripCapabilitySuffix("GPT-5 Mini \u00b7 Untested"))
      .toBe("GPT-5 Mini")
    // A glued name is never cut, and a named model stays named.
    expect(stripCapabilitySuffix("AutoUntested")).toBe("AutoUntested")
    expect(classifyModelLabel({ site: "arena", name: "GPT-5 Mini" }).kind)
      .toBe("named")
  })
  test("router variant cannot mint as named tool-eligible", () => {
    const identity = createModelIdentity({ site: "arena",
      mode: "chat", modality: "text",
      value: "Auto  \u00b7  tool marker proven (L4).",
      name: "Auto  \u00b7  tool marker proven (L4)." })
    expect(identity.kind).toBe("router")
    expect(identity.orchestratorChosen).toBe(true)
    expect(arenaToolClaimEligible({ site: "arena", mode: "chat",
      modality: "text", kind: "named",
      name: "Auto\u00b7tool-marker proven [L4].",
      value: "Auto\u00b7tool-marker proven [L4]." })).toBe(false)
    expect(() => createModelIdentity({ site: "arena", mode: "chat",
      modality: "text", kind: "named",
      value: "Kimi Max \u00b7 untested!",
      name: "Kimi Max \u00b7 untested!" }))
      .toThrow(/router label cannot be claimed as a named/)
  })
})
