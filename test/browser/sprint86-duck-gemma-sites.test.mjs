import { describe, test, expect } from "bun:test"
import {
  assessCatalogueCompleteness, classifyCatalogueRow,
  createModelIdentity, isLockedMarkerText
} from "../../src/browser/model-identity.mjs"
import {
  CANDIDATE_EVIDENCE_KEYS, SITE_ENTRY_GATES, evaluateCandidateMapping
} from "../../src/browser/sites.mjs"

const rows = [{ value: "a", name: "A" }, { value: "b", name: "B" }]

describe("sprint86 duck/gemma/sites lane", () => {
  test("Y31 second read gaining a locked twin or duplicate is unstable", () => {
    const twin = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: rows,
      secondReadRows: [...rows, { value: "a", name: "A", locked: true }] })
    expect(twin.complete).toBe(false)
    expect(twin.reasons.map((r) => r.code)).toContain("unstable-reads")
    const dup = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: rows, secondReadRows: [...rows, rows[0]] })
    expect(dup.complete).toBe(false)
    const stable = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: rows, secondReadRows: rows })
    expect(stable.complete).toBe(true)
  })
  test("S11 unverifiable scope and forged fullName claims mismatch", () => {
    const scope = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: [{ value: "a", name: "A", provider: "forged" }, rows[1]],
      secondReadRows: rows })
    expect(scope.complete).toBe(false)
    expect(scope.reasons.map((r) => r.code))
      .toContain("parsed-row-identity-mismatch")
    const fullName = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: [{ value: "a", name: "A", fullName: "Forged" }, rows[1]],
      secondReadRows: rows })
    expect(fullName.complete).toBe(false)
    const site = assessCatalogueCompleteness({ rawRows: rows,
      parsedRows: [{ value: "a", name: "A", site: "arena" }, rows[1]],
      secondReadRows: rows })
    expect(site.complete).toBe(false)
  })
  test("Y20 badge work is bounded and oversized evidence locks", () => {
    expect(classifyCatalogueRow({ value: "a", name: "A",
      badges: Array(5000).fill("free") })).toBe("locked")
    expect(classifyCatalogueRow({ value: "a", name: "A",
      badges: ["x".repeat(5000)] })).toBe("locked")
    expect(isLockedMarkerText("hello",
      Array(100).fill("marker"))).toBe(true)
    expect(classifyCatalogueRow({ value: "a", name: "A",
      badges: ["Free"] })).toBe("selectable")
    expect(classifyCatalogueRow({ value: "a", name: "A",
      badges: ["Pro"] })).toBe("locked")
  })
  test("S18 Duck/Gemma identity scope is closed", () => {
    expect(() => createModelIdentity({ site: "duckai", mode: "code",
      value: "m" })).toThrow("INVALID_MODEL_IDENTITY")
    expect(() => createModelIdentity({ site: "gemma",
      provider: "evil", value: "m" })).toThrow("INVALID_MODEL_IDENTITY")
    expect(() => createModelIdentity({ site: "duckai",
      modality: "image", value: "m" })).toThrow("INVALID_MODEL_IDENTITY")
    expect(createModelIdentity({ site: "duckai", mode: "chat",
      value: "m" }).site).toBe("duckai")
    expect(createModelIdentity({ site: "gemma", value: "m" }).site)
      .toBe("gemma")
    expect(createModelIdentity({ site: "g4f", provider: "p",
      value: "m" }).provider).toBe("p")
  })
  test("H27-11 candidate picker locators and role/label coherence", () => {
    const bundle = (locators) => ({
      evidenceSource: "owner-machine-isolated-browser",
      evidence: Object.fromEntries(
        CANDIDATE_EVIDENCE_KEYS.askai.map((key) => [key, true])),
      gateDecision: "owner-approved-manual-entry",
      selectors: { composer: ".c", send: ".s", newChat: ".n",
        assistant: ".a", busy: ".b", error: ".e",
        modelTrigger: ".mt", modelOptions: ".mo",
        modelIdAttribute: "text" },
      locators,
      catalogue: { entries: 10, selectable: 10, duplicateExact: 0,
        duplicateConflicting: 0,
        duplicateHandling: "dedupe-exact-fail-conflicting",
        disabledSemanticsProven: true, checkedSemanticsProven: true },
      challenge: { kind: "signup-trial", state: "human-cleared",
        driverAction: "human-wait", dispatchedTurnResent: false },
      gates: Object.fromEntries(SITE_ENTRY_GATES.askai
        .map((gate) => [gate.id, "human-cleared"]))
    })
    const base = [
      { slot: "composer", role: "textbox", label: "Message",
        scope: "chat form", uniqueness: "usable-unique" },
      { slot: "send", role: "button", label: "Send",
        scope: "chat form", uniqueness: "usable-unique" },
      { slot: "newChat", role: "button", label: "New chat",
        scope: "chat navigation", uniqueness: "usable-unique" },
      { slot: "assistant", role: "group", label: "Assistant answer",
        scope: "thread surface", uniqueness: "counted" },
      { slot: "busy", role: "status", label: "Generating",
        scope: "thread surface", uniqueness: "counted" }
    ]
    const noPicker = evaluateCandidateMapping("askai", bundle(base))
    expect(noPicker.readyForReviewedMapChange).toBe(false)
    expect(noPicker.missing).toContain("locator-spec:modelTrigger")
    expect(noPicker.missing).toContain("locator-spec:modelOptions")
    const incoherent = evaluateCandidateMapping("askai", bundle([
      { ...base[0], role: "button", label: "Delete account" },
      ...base.slice(1),
      { slot: "modelTrigger", role: "button", label: "Select model",
        scope: "composer toolbar", uniqueness: "usable-unique" },
      { slot: "modelOptions", role: "option", label: "Model options",
        scope: "picker", uniqueness: "counted" }
    ]))
    expect(incoherent.readyForReviewedMapChange).toBe(false)
    expect(incoherent.rejected.join(" ")).toContain("composer:role")
    const coherent = evaluateCandidateMapping("askai", bundle([...base,
      { slot: "modelTrigger", role: "button", label: "Select model",
        scope: "composer toolbar", uniqueness: "usable-unique" },
      { slot: "modelOptions", role: "option", label: "Model options",
        scope: "picker", uniqueness: "counted" }
    ]))
    expect(coherent.missing).toEqual([])
    expect(coherent.rejected).toEqual([])
    expect(coherent.readyForReviewedMapChange).toBe(true)
  })
})
