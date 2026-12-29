// Bug hunt cycle 43 fixer B regression (H42-5/H42-6):
// H42-5 the G4F provider <select> could be aliased as the model
// picker through prefix/suffix/substring id operators
// (select[id^="prov"] and friends): selectorReferencesId judged
// only exact id spellings, so discovery would read provider
// options as models. Pattern operators are now judged by what
// they can match, in both directions and for every picker field.
// H42-6 a router identity could mint/revalidate as a named
// tool-eligible model when the router evidence sat in a field
// the mint/validate path dropped (label/fullName beside a named
// name, a non-boolean router flag, or extra evidence fields on a
// stored record). All label/flag evidence is now read together;
// malformed evidence fails closed with INVALID_MODEL_IDENTITY.
// Fixture evidence only; no live site is claimed.
import { describe, expect, test } from "bun:test"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import {
  arenaToolClaimEligible, classifyModelLabel, createModelIdentity,
  validateModelIdentity
} from "../../src/browser/model-identity.mjs"

describe("H42-5 provider select cannot alias as the model picker", () => {
  const g4f = siteById("g4f")
  test("prefix/suffix/substring id patterns matching #provider refuse", () => {
    for (const modelSelect of [
      'select[id^="prov"]', "select[id$='vider']",
      'select[id*="rovid"]', '[id*="provider"]',
      'select[id^="PROV" i]', 'select[id$="VIDER" i]',
      ':is(select[id*="rovid"])', 'select[*|id^="prov"]'
    ]) expect(() => selectorMap(g4f, { modelSelect }), modelSelect)
      .toThrow("INVALID_SELECTORS: the provider control can never "
        + "be the model picker")
  })
  test("the same patterns matching #model refuse as provider scope", () => {
    for (const providerSelect of [
      'select[id^="mod"]', 'select[id$="odel"]',
      'select[id*="ode"]', 'select[id*="o"]'
    ]) expect(() => selectorMap(g4f, { providerSelect }), providerSelect)
      .toThrow("INVALID_SELECTORS")
  })
  test("a custom picker trigger aliasing the provider refuses", () => {
    expect(() => selectorMap(g4f, {
      modelTrigger: 'select[id^="prov"]', modelOptions: ".option",
      modelIdAttribute: "text"
    })).toThrow("INVALID_SELECTORS")
    expect(() => selectorMap(g4f, {
      providerSelect: "#account-provider",
      modelSelect: 'select[id*="account"]'
    })).toThrow("INVALID_SELECTORS")
  })
  test("legit exact and pattern model/provider selectors still pass", () => {
    for (const modelSelect of [
      "#model", 'select[id="model"]', 'select[id^="mod"]',
      'select[id$="odel"]', 'select[id*="ode"]', 'select[id^="m"]'
    ]) expect(selectorMap(g4f, { modelSelect }).modelSelect)
      .toBe(modelSelect)
    for (const providerSelect of [
      "#provider", 'select[id^="prov"]', 'select[id$="vider"]'
    ]) expect(selectorMap(g4f, { providerSelect }).providerSelect)
      .toBe(providerSelect)
    expect(selectorMap(g4f).modelSelect).toBe("#model")
    expect(selectorMap(g4f).providerSelect).toBe("#provider")
  })
})

describe("H42-6 router evidence never mints as a named model", () => {
  const arena = { site: "arena", mode: "Chat", modality: "Text" }
  test("router label in label/fullName beside a named name refuses named", () => {
    for (const evidence of [
      { label: "MaxRouter" }, { fullName: "MaxRouter" },
      { label: "Auto" }, { fullName: "Model Max" }
    ]) {
      expect(() => createModelIdentity({
        ...arena, value: "opaque-1", name: "Alpha", kind: "named",
        ...evidence
      })).toThrow(/INVALID_MODEL_IDENTITY.*router label/)
      const minted = createModelIdentity({
        ...arena, value: "opaque-1", name: "Alpha", ...evidence
      })
      expect(minted.kind).toBe("router")
      expect(minted.orchestratorChosen).toBe(true)
      expect(arenaToolClaimEligible(minted)).toBe(false)
      expect(validateModelIdentity(minted)).toBe(true)
    }
  })
  test("non-boolean router flags fail closed at mint", () => {
    for (const evidence of [
      { router: "true" }, { router: 1 },
      { orchestratorChosen: "true" }, { orchestratorChosen: 1 },
      { label: 42 }, { fullName: { text: "MaxRouter" } }
    ]) expect(() => createModelIdentity({
      ...arena, value: "opaque-1", name: "Alpha", kind: "named",
      ...evidence
    })).toThrow(/INVALID_MODEL_IDENTITY/)
    // Classification alone still flags the string spelling router.
    expect(classifyModelLabel({ name: "Alpha", router: "true" }).kind)
      .toBe("router")
    expect(classifyModelLabel({ name: "Alpha", fullName: "MaxRouter" }).kind)
      .toBe("router")
  })
  test("a stored record carrying router evidence never revalidates named", () => {
    const named = createModelIdentity({
      ...arena, value: "opaque-9", name: "Alpha", kind: "named"
    })
    expect(validateModelIdentity(named)).toBe(true)
    expect(arenaToolClaimEligible(named)).toBe(true)
    for (const evidence of [
      { router: true }, { router: "true" },
      { orchestratorChosen: true }, { label: "MaxRouter" },
      { fullName: "MaxRouter" }, { label: "Auto" }
    ]) {
      const record = { ...named, ...evidence }
      expect(validateModelIdentity(record), JSON.stringify(evidence))
        .toBe(false)
      expect(arenaToolClaimEligible(record), JSON.stringify(evidence))
        .toBe(false)
    }
  })
  test("legit named and router identities are unaffected", () => {
    const named = createModelIdentity({
      ...arena, value: "opaque-1", name: "Alpha", label: "Alpha",
      fullName: "Alpha", router: false, orchestratorChosen: false,
      kind: "named"
    })
    expect(named).toMatchObject({ kind: "named", orchestratorChosen: false })
    expect(validateModelIdentity(named)).toBe(true)
    expect(validateModelIdentity({ ...named, label: "Alpha", router: false }))
      .toBe(true)
    expect(arenaToolClaimEligible(named)).toBe(true)
    const router = createModelIdentity({
      ...arena, value: "MaxRouter", name: "MaxRouter"
    })
    expect(router).toMatchObject({ kind: "router", orchestratorChosen: true })
    expect(validateModelIdentity(router)).toBe(true)
    expect(validateModelIdentity({
      ...router, kind: "named", orchestratorChosen: false
    })).toBe(false)
    expect(arenaToolClaimEligible(router)).toBe(false)
  })
})
