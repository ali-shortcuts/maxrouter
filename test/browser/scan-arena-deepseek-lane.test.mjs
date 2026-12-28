// Scan lane B (Arena + DeepSeek) cycle regressions: monitor
// ground truth for Arena/DeepSeek stops and model labels. Fixture
// evidence only; no live signed-in claim.
import { describe, expect, test } from "bun:test"
import {
  classifyBugError, classifyBugCode, sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"
import { createModelIdentity }
  from "../../src/browser/model-identity.mjs"

const event = (site, code, model) => sanitizeBugEvent({
  site, operation: "chat", outcome: "failed",
  error: { code, notDispatched: true }, ...(model ? { model } : {}) })

describe("scan B monitor exactness", () => {
  test("model-unavailable / identity-drift are not runtime/unknown", () => {
    expect(classifyBugError({ code: "BROWSER_MODEL_UNAVAILABLE" }))
      .toMatchObject({ class: "model-unavailable", retrySafety: "manual" })
    expect(classifyBugError({ code: "BROWSER_MODEL_IDENTITY_DRIFT" }))
      .toMatchObject({ class: "identity", retrySafety: "manual" })
    expect(classifyBugError({ code: "BROWSER_ARENA_IDENTITY_DRIFT" }))
      .toMatchObject({ class: "identity", retrySafety: "manual" })
    // The two monitor classifiers agree on these codes.
    for (const code of ["BROWSER_MODEL_UNAVAILABLE",
      "BROWSER_MODEL_IDENTITY_DRIFT", "BROWSER_ARENA_IDENTITY_DRIFT"])
      expect(classifyBugError({ code }).class)
        .toBe(classifyBugCode(code).errorClass)
    const drift = event("deepseek", "BROWSER_MODEL_IDENTITY_DRIFT")
    expect(drift.detail.cause).toBe("identity-drift")
    expect(drift.detail.nextAction).toBe("reselect-model-manually")
    expect(drift.retry.safety).toBe("manual")
  })

  test("Arena owner-choice stops name the manual choice, not tool-guard", () => {
    for (const code of ["ARENA_MODEL_LOCKED",
      "ARENA_LABEL_NOT_IN_SECTION", "ARENA_COMPARISON_NO_NAMED_MODEL",
      "ARENA_ORCHESTRATOR_NO_NAMED_MODEL",
      "ARENA_SIDE_BY_SIDE_MENTIONS_REQUIRED",
      "ARENA_SIDE_BY_SIDE_MENTION_DUPLICATE",
      "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
      "ARENA_SECTION_NOT_AGENT_CANDIDATE",
      "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION"]) {
      const ev = event("arena", code)
      expect(ev.detail.cause, code).toBe("owner-choice-required")
      expect(ev.detail.nextAction, code)
        .toBe("choose-section-or-model-manually")
      expect(ev.retry.safety, code).toBe("manual")
    }
    for (const code of ["ARENA_SWITCH_MID_TOOL_TURN",
      "ARENA_SWITCH_MID_TURN", "ARENA_SWITCH_PENDING_TOOL_CALL"]) {
      const ev = event("arena", code)
      expect(ev.error.class, code).toBe("arena-section")
      expect(ev.detail.cause, code).toBe("conversation-busy")
      expect(ev.detail.nextAction, code)
        .toBe("wait-for-current-operation")
      expect(ev.retry.safety, code).toBe("manual")
    }
  })

  test("DeepSeek monitor never records an invented model/provider/mode", () => {
    const invented = event("deepseek", "BROWSER_MODEL_UNAVAILABLE",
      { label: "DeepSeek V3", provider: "deepseek-api", mode: "Thinking",
        modality: "Text", section: "text" })
    expect(invented.model.label).toBeNull()
    expect(invented.model.key).toBeNull()
    expect(invented.model.provider).toBeNull()
    expect(invented.model.mode).toBeNull()
    expect(invented.model.modality).toBeNull()
    expect(invented.model.section).toBeNull()
    for (const label of ["DeepSeek Chat (Search on)",
      "DeepSeek Chat (DeepThink + Search)", "DeepSeek Chat (DeepThink)",
      "DeepSeek Chat (Search off)"]) {
      const ev = event("deepseek", "BROWSER_MODEL_UNAVAILABLE",
        { label, provider: "deepseek-chat", mode: "Chat" })
      expect(ev.model.label).toBe(label)
      expect(ev.model.provider).toBe("deepseek-chat")
      expect(ev.model.mode).toBe("Chat")
    }
  })

  test("Arena monitor never records Battle/Side-by-Side as a model", () => {
    for (const label of ["Battle", "Battle Mode", "Side-by-Side",
      "Side by Side"]) {
      const ev = event("arena", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
        { label, mode: "Battle", section: "battle" })
      expect(ev.model.label, label).toBeNull()
      expect(ev.model.mode, label).toBeNull()
      expect(ev.model.section, label).toBeNull()
    }
    // Exact router label stays verbatim; the surface stays a surface.
    const sbs = event("arena", "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
      { label: "Max Router", mode: "Side-by-Side", section: "side-by-side" })
    expect(sbs.model.label).toBe("Max Router")
    expect(sbs.model.mode).toBe("Side-by-Side")
    expect(sbs.model.section).toBe("side-by-side")
  })

  test("Arena identity never mints a surface label as a model", () => {
    for (const value of ["Battle", "Battle Mode", "Side-by-Side",
      "Side by Side", "battle"]) {
      expect(() => createModelIdentity({ site: "arena", mode: "Chat",
        modality: "Text", value, name: value }), value)
        .toThrow(/INVALID_MODEL_IDENTITY/)
      expect(() => createModelIdentity({ site: "arena",
        mode: "Side-by-Side", modality: "Text", provider: "slot-a",
        value, name: value }), value).toThrow(/INVALID_MODEL_IDENTITY/)
    }
    // Exact router label still mints as orchestrator-chosen.
    expect(createModelIdentity({ site: "arena", mode: "Chat",
      modality: "Text", value: "Max Router", name: "Max Router" }))
      .toMatchObject({ kind: "router", orchestratorChosen: true })
  })
})
