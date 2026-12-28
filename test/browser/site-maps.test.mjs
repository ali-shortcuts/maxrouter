import { test, expect } from "bun:test"
import { SITES, siteById, selectorMap, requireChatMapping, manualGoogleStatus, SITE_SURFACES, mappingReport } from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { sendChat, discoverUIModels, readTurnPairSnapshot, turnPairAlternationOk } from "../../src/browser/ui.mjs"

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
    busy: ".stop_generating:not(.stop_generating-hidden)", modelSelect: "#model", providerSelect: "#provider"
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
  expect(map.modelOptions).toBe('[role="menuitem"]')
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
  // Exact Stop labels only (adv-drivers): a prefix match reads a
  // "Stopwatch"-style control as a live generation forever.
  expect(map.busy).toContain('button[aria-label="Stop generating"]')
  expect(map.busy).not.toContain("^=")
  expect(map.done).toBeUndefined()
  expect(map.error).toBeUndefined()
  expect(() => requireChatMapping(map)).not.toThrow()
})

// ---- G4F new-structure evidence fixtures (probe 2026-12-19) ----
// Synthetic DOM only; no website traffic, no dispatch to G4F. The
// candidate map below is FIXTURE-ONLY: it proves the extraction and
// counting shape the 2026-12-19 structure would need, while the
// production map stays fail-closed (see the DECISION in sites.mjs).
// Recording the candidate in production selectors would make
// requireChatMapping pass and enable dispatch against a
// zero-enabled-model catalogue with a proven two-assistant provider
// fallback, so it remains comment/inventory evidence until enabled
// model values exist, a human-chosen-provider turn yields exactly
// one assistant message, and multi-turn alternation is proven.
const G4F_CANDIDATE = {
  turnMode: "turn-pair",
  turn: "section.chat-body > div.message",
  turnAnswer: ".message:has(> .assistant) .content_inner"
}

// Minimal fake DOM node with parent pointers and just enough selector
// semantics for the candidate form (tag/class/[attr]/:has(> .class)
// and the descendant combinator). It models the evidenced structure:
//   user:      div.message[data-index] > div.user
//              + div.content > div.content_inner
//   assistant: div.message (no data-index) > div.assistant
//              + div.provider[data-provider] + div.content_inner
function g4fEl(tag, className = "", children = [], attrs = {}) {
  const node = {
    nodeType: 1, tagName: tag.toUpperCase(), className, attrs, parentElement: null,
    childNodes: children.map((child) => typeof child === "string"
      ? { nodeType: 3, textContent: child } : child),
    getBoundingClientRect: () => ({ width: 200, height: 40 }),
    matches(selector) { return g4fMatchSimple(node, selector.trim()) },
    querySelectorAll(selector) {
      const found = []
      const walk = (current) => {
        for (const child of current.childNodes) {
          if (child.nodeType !== 1) continue
          if (g4fMatchSelector(child, selector, node)) found.push(child)
          walk(child)
        }
      }
      walk(node)
      return found
    },
    get textContent() {
      return node.childNodes.map((child) => child.nodeType === 3 ? child.textContent : child.textContent).join("")
    },
    get innerText() { return node.textContent }
  }
  for (const child of node.childNodes) if (child.nodeType === 1) child.parentElement = node
  return node
}
function g4fMatchSimple(node, simple) {
  const has = /:has\(>\s*\.([a-z_-]+)\)/.exec(simple)
  if (has && !node.childNodes.some((child) => child.nodeType === 1
    && child.className.split(/\s+/).includes(has[1]))) return false
  const rest = simple.replace(/:has\([^)]*\)/, "")
  const attr = /\[([a-z-]+)\]/.exec(rest)
  if (attr && !(attr[1] in node.attrs)) return false
  const tagAndClasses = rest.replace(/\[[^\]]*\]/, "")
  const [tag, ...classes] = tagAndClasses.split(".")
  if (tag && node.tagName !== tag.toUpperCase()) return false
  return classes.every((name) => node.className.split(/\s+/).includes(name))
}
function g4fMatchSelector(node, selector, scope) {
  const parts = selector.trim().split(/\s+(?![^()]*\))/)
  if (!g4fMatchSimple(node, parts.at(-1))) return false
  let ancestor = node.parentElement
  for (let index = parts.length - 2; index >= 0; index--) {
    while (ancestor && !g4fMatchSimple(ancestor, parts[index])) {
      if (ancestor === scope) return false
      ancestor = ancestor.parentElement
    }
    if (!ancestor) return false
    ancestor = ancestor.parentElement
  }
  return true
}
const g4fUserTurn = (prompt, index = 0) => g4fEl("div", "message", [
  g4fEl("div", "user"),
  g4fEl("div", "content", [g4fEl("div", "content_inner", [prompt])])
], { "data-index": String(index) })
const g4fAssistantTurn = (text, provider = "fixture-provider") => g4fEl("div", "message", [
  g4fEl("div", "assistant"),
  g4fEl("div", "provider", [provider], { "data-provider": provider }),
  g4fEl("div", "content_inner", [text])
])

function g4fMockPage({ onSend = () => {}, busyMs = 300 } = {}) {
  const state = { composerValue: "", turns: [], sent: 0, sentAt: 0 }
  // Persistent composer element for the H61-6 identity stamp.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    get innerText() { return state.composerValue } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => locator, waitFor: async () => {},
      count: async () => 1, isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const selectors = { ...siteById("g4f").selectors, ...G4F_CANDIDATE }
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === G4F_CANDIDATE.turn) return control({
        count: async () => state.turns.length,
        evaluateAll: async (fn, arg) => fn(state.turns, arg)
      })
      if (selector === selectors.busy) return control({
        evaluateAll: async (fn) => fn(
          state.sentAt && Date.now() - state.sentAt < busyMs
            ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }]
            : [])
      })
      if (selector === selectors.composer) return control({
        fill: async (text) => { state.composerValue = text }
      })
      if (selector === selectors.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++; state.sentAt = Date.now()
          const prompt = state.composerValue
          state.composerValue = ""
          onSend(state, prompt)
        }
      })
      return control()
    }
  }
  return { page, state, selectors }
}

test("g4f candidate stays comment-only: production map fail-closed, candidate would enable chat", () => {
  const g4f = siteById("g4f")
  // Production: no assistant/turn fields recorded, mapping refuses.
  expect(g4f.selectors.assistant).toBeUndefined()
  expect(g4f.selectors.turnMode).toBeUndefined()
  expect(g4f.selectors.turn).toBeUndefined()
  expect(g4f.selectors.turnAnswer).toBeUndefined()
  expect(() => requireChatMapping(selectorMap(g4f)))
    .toThrow("BROWSER_MAPPING_REQUIRED: configure assistant; see docs/BROWSER-MAPPING.md")
  const report = mappingReport(g4f, selectorMap(g4f))
  expect(report.chatReady).toBe(false)
  expect(report.missing).toContain("assistant")
  expect(SITE_SURFACES.g4f.modes[0].chatMapped).toBe(false)
  expect(SITE_SURFACES.g4f.controls.find((entry) => entry.name === "assistant").uniqueness).toBe("unmapped")
  // The fixture candidate WOULD pass requireChatMapping, which is
  // exactly why recording it in production now would enable dispatch
  // before the three evidence conditions hold. Fixture-only.
  expect(() => requireChatMapping(selectorMap(g4f, G4F_CANDIDATE))).not.toThrow()
})

test("g4f new structure extraction: user content_inner is not an answer, provider sibling excluded", async () => {
  const { page, state, selectors } = g4fMockPage()
  state.turns.push(g4fUserTurn("Reply with exactly: OK"), g4fAssistantTurn("OK"))
  const snapshot = await readTurnPairSnapshot(page, selectors)
  expect(snapshot).toHaveLength(2)
  // User turn carries div.content > div.content_inner too, but with
  // no .assistant child it yields no answer element.
  expect(snapshot[0].answers).toEqual([])
  expect(snapshot[0].text).toContain("Reply with exactly: OK")
  // Assistant answer is the content_inner text only; the
  // div.provider[data-provider] sibling never enters the answer.
  expect(snapshot[1].answers).toEqual(["OK"])
  expect(snapshot[1].answers[0]).not.toContain("fixture-provider")
  expect(turnPairAlternationOk(snapshot)).toBe(true)
})

test("g4f candidate completes exactly-one-assistant turn and returns content_inner only", async () => {
  const { page, state, selectors } = g4fMockPage({
    onSend: (s, prompt) => s.turns.push(g4fUserTurn(prompt), g4fAssistantTurn("OK"))
  })
  // No busy/done marker in this fixture shape: completion requires
  // the intentional 8s false-final silence, inside timeoutMs.
  const text = await sendChat(page, siteById("g4f"), selectors, {
    prompt: "Reply with exactly: OK", timeoutMs: 15_000
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
}, 20_000)

test("g4f two-assistant provider fallback is refused ambiguous; error text never returned", async () => {
  // 2026-12-19 shape: one dispatch, default provider error, then a
  // kilo fallback assistant message with its own provider error.
  // Strict turn counting (exactly +2 turns) refuses the surplus;
  // neither error text is returned and nothing is re-dispatched.
  const { page, state, selectors } = g4fMockPage({
    onSend: (s, prompt) => s.turns.push(
      g4fUserTurn(prompt),
      g4fAssistantTurn("Provider error: default unavailable", "default-fixture"),
      g4fAssistantTurn("Provider error: kilo unavailable", "kilo-fixture"))
  })
  await expect(sendChat(page, siteById("g4f"), selectors, {
    prompt: "Reply with exactly: OK", timeoutMs: 10_000
  })).rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(state.sent).toBe(1)
  expect(state.turns).toHaveLength(3)
})

test("g4f production map refuses before dispatch, so provider error text can never be an answer", async () => {
  const { page, state } = g4fMockPage({
    onSend: (s, prompt) => s.turns.push(
      g4fUserTurn(prompt), g4fAssistantTurn("Provider error: default unavailable"))
  })
  await expect(sendChat(page, siteById("g4f"), selectorMap(siteById("g4f")), {
    prompt: "Reply with exactly: OK", timeoutMs: 10_000
  })).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  expect(state.sent).toBe(0)
  expect(state.turns).toHaveLength(0)
})

test("g4f zero-enabled-model catalogue fails closed; provider choices are never models", async () => {
  // 2026-12-19: #model holds 1 placeholder / 0 enabled values
  // ("Models 0") while the provider select showed 88/40 enabled.
  // Discovery must fail closed on the model select alone and never
  // read the provider select as a model catalogue.
  const g4f = siteById("g4f")
  const queried = []
  const options = [
    { disabled: false, hidden: false, value: "", label: "Models 0", textContent: "Models 0", closest: () => null },
    { disabled: true, hidden: false, value: "locked-fixture", label: "Locked", textContent: "Locked", closest: () => null },
    { disabled: false, hidden: true, value: "hidden-fixture", label: "Hidden", textContent: "Hidden", closest: () => null }
  ]
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      locator: (selector) => {
        queried.push(selector)
        return control({ evaluateAll: async (fn) => fn(options) })
      },
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://g4f.dev/chat/",
    locator: (selector) => { queried.push(selector); return control() }
  }
  // Compress the bounded 30 s catalogue-observation window; the
  // production bound is unchanged, the fixture only proves the
  // zero-enabled outcome without waiting it out.
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => (fakeNow += 31_000)
  try {
    await expect(discoverUIModels(page, g4f, g4f.selectors))
      .rejects.toThrow("BROWSER_CATALOGUE_EMPTY")
  } finally { Date.now = realNow }
  expect(queried).toContain("#model")
  // Provider select is read for the selected scope value only;
  // EMPTY proves its options were never listed as models.
  expect(queried).toContain("#provider")
})

test("infinall GSI observation does not upgrade manual Google status or the empty map", () => {
  // 2026-12-19: email gate + Google GSI iframe + "Continue with
  // Google" text x2, but no visibly rendered button. Neither
  // "if-offered" nor "not-offered" is evidence-backed.
  expect(manualGoogleStatus("infinall")).toBe("not-observed")
  expect(siteById("infinall").selectors).toEqual({})
  expect(() => requireChatMapping(selectorMap(siteById("infinall"))))
    .toThrow("BROWSER_MAPPING_REQUIRED")
  expect(SITE_SURFACES.infinall.modes[0].chatMapped).toBe(false)
  expect(SITE_SURFACES.infinall.modes[0].reason).toContain("no visibly rendered Google button")
})

test("duck Send/Ask drift 2026-12-19 does not re-pin the production send selector", () => {
  // After typing the control was named "Ask" and
  // button[aria-label="Send"] matched n=0; the label drifts, the
  // ui.mjs candidate tiers cover both, and the map stays as reviewed.
  const map = selectorMap(siteById("duckai"))
  expect(map.send).toBe('button[aria-label="Send"]')
  expect(() => requireChatMapping(map)).not.toThrow()
  expect(SITE_SURFACES.duckai.modes[0].reason).toContain("Ask after typing, Send n=0, 2026-12-19")
})

// ---- WAVE2-10 per-site surface inventory hardening (evidence-limited) ----
// Inventory completeness is data, not capability: "unknown"/"unmapped"
// never enables chat, and no selector is guessed from these fixtures.
const CANONICAL_CONTROLS = ["composer", "send", "newChat", "assistant", "busy", "done", "error"]
const TURN_STATE_NAMES = ["empty", "typing", "generating", "done", "error", "challenge", "login"]

test("controls inventory is complete and consistent with the production selector map", () => {
  for (const site of SITES) {
    const surface = SITE_SURFACES[site.id]
    const byName = new Map(surface.controls.map((entry) => [entry.name, entry]))
    expect(byName.size).toBe(surface.controls.length)
    for (const name of CANONICAL_CONTROLS) expect(byName.has(name)).toBe(true)
    // Picker mechanism is inventoried too: native select XOR trigger+options.
    if (site.selectors.modelSelect) expect(byName.has("modelSelect")).toBe(true)
    else {
      expect(byName.has("modelTrigger")).toBe(true)
      expect(byName.has("modelOptions")).toBe(true)
    }
    // Uniqueness must agree with the map: a present selector is never
    // "unmapped", and an absent selector is never claimed mapped.
    for (const entry of surface.controls) {
      // DeepSeek's reviewed map is structural, not CSS: controls are
      // mapped by the driver while selectors stay empty so generic
      // CSS dispatch can never fire.
      if (site.driver === "deepseek-structural") {
        expect(site.selectors).toEqual({})
        if (entry.name !== "error") expect(entry.uniqueness).not.toBe("unmapped")
      } else if (site.selectors[entry.name]) expect(entry.uniqueness).not.toBe("unmapped")
      else expect(entry.uniqueness).toBe("unmapped")
    }
  }
})

test("state evidence marks unobserved states unknown instead of claiming every state", () => {
  for (const site of SITES) {
    const evidence = SITE_SURFACES[site.id].stateEvidence
    expect(Object.keys(evidence).sort()).toEqual([...TURN_STATE_NAMES].sort())
    for (const value of Object.values(evidence)) expect(["observed", "unknown"]).toContain(value)
  }
  // Login-gated / challenge-blocked sites never observed a chat lifecycle.
  expect(SITE_SURFACES.askai.stateEvidence).toMatchObject({ login: "observed", generating: "unknown", done: "unknown" })
  expect(SITE_SURFACES.infinall.stateEvidence).toMatchObject({ login: "observed", generating: "unknown", done: "unknown" })
  expect(SITE_SURFACES.arena.stateEvidence).toMatchObject({ challenge: "observed", generating: "observed", done: "observed", error: "unknown" })
  expect(SITE_SURFACES["t3-chat"].stateEvidence).toMatchObject({ challenge: "observed", error: "observed", done: "unknown" })
  expect(SITE_SURFACES.g4f.stateEvidence.error).toBe("observed")
  // Mapped guest sites: completion observed, challenge never observed.
  expect(SITE_SURFACES.duckai.stateEvidence).toMatchObject({ done: "observed", error: "observed", challenge: "unknown" })
  expect(SITE_SURFACES.gemma.stateEvidence).toMatchObject({ done: "observed", error: "unknown", challenge: "unknown" })
})

test("picker facts are evidence-based where the probe observed them, unknown elsewhere", () => {
  expect(SITE_SURFACES.duckai.picker.virtualized).toContain("10/10")
  expect(SITE_SURFACES.duckai.picker.checkedState).toContain("aria-checked")
  expect(SITE_SURFACES.gemma.picker.virtualized).toContain("23/23")
  expect(SITE_SURFACES.gemma.picker.upgradeBadge).toContain("13/23")
  expect(SITE_SURFACES.g4f.picker.search).toContain("#picker_search")
  expect(SITE_SURFACES.g4f.picker.mechanism).toContain("native-select")
  // Observed-but-unmapped triggers must not read as a reviewed picker.
  expect(SITE_SURFACES["t3-chat"].picker.mechanism).toContain("unmapped")
  expect(SITE_SURFACES["t3-chat"].picker.mechanism).toContain("trigger observed")
  expect(SITE_SURFACES.arena.picker.mechanism)
    .toContain("candidate structural picker")
  expect(SITE_SURFACES.arena.picker.mechanism)
    .toContain("no CSS selectors are pinned")
  expect(SITE_SURFACES.askai.picker.mechanism).toContain("unmapped")
  expect(SITE_SURFACES.infinall.picker.mechanism).toContain("unmapped")
  for (const id of ["askai", "infinall", "t3-chat"]) {
    expect(SITE_SURFACES[id].picker.checkedState).toBe("unknown")
    expect(SITE_SURFACES[id].picker.virtualized).toBe("unknown")
  }
  // Arena candidate picker: signed-in role=option evidence, still
  // no pinned CSS selectors and live plugin proof pending.
  expect(SITE_SURFACES.arena.picker.checkedState).toContain("role=option")
  expect(SITE_SURFACES.arena.picker.virtualized).toBe("unknown")
})

test("non-chat modes/modalities/tools are inventoried as unmapped, never as chat routes", () => {
  const names = (id) => SITE_SURFACES[id].modes.map((mode) => mode.name)
  expect(names("duckai")).toEqual(expect.arrayContaining(["Chat", "New Voice Chat", "New Image", "Reasoning", "Tools"]))
  expect(names("gemma")).toEqual(expect.arrayContaining(["Chat", "Compare", "Code", "Slides"]))
  expect(names("g4f")).toEqual(expect.arrayContaining(["Chat", "Private conversation", "Live Feed"]))
  expect(names("askai")).toEqual(expect.arrayContaining(["Chat", "AI Image", "AI Video"]))
  for (const site of SITES) {
    for (const mode of SITE_SURFACES[site.id].modes) {
      // DeepSeek chat modes are the four toggle combinations.
      if (mode.name !== "Chat" && !mode.name.startsWith("Chat ("))
        expect(mode.chatMapped).toBe(false)
      expect(mode.reason.length).toBeGreaterThan(0)
    }
  }
})

test("arena honest candidates are Chat + Text/Code only; Side-by-Side has one shared picker", () => {
  const arena = SITE_SURFACES.arena
  const candidates = arena.modes.filter((mode) => mode.agentCandidate).map((mode) => mode.name)
  expect(candidates.sort()).toEqual(["Chat", "Code", "Text"])
  const sideBySide = arena.modes.find((mode) => mode.name === "Side-by-Side")
  expect(sideBySide).toBeDefined()
  expect(sideBySide.chatMapped).toBe(false)
  expect(sideBySide.agentCandidate).toBe(false)
  expect(sideBySide.reason).toContain("one shared Model trigger")
  expect(sideBySide.reason).toContain("22")
  for (const name of ["Agent", "Auto"]) {
    const mode = arena.modes.find((entry) => entry.name === name)
    expect(mode.availability).toBe("orchestrator-chosen")
    expect(mode.agentCandidate).toBe(false)
  }
  expect(arena.modes.every((mode) => !mode.chatMapped)).toBe(true)
})

test("arena MaxRouter is a scoped picker router label, not a mode or this plugin", () => {
  const arena = SITE_SURFACES.arena
  expect(arena.modes.map((mode) => mode.name)).not.toContain("MaxRouter")
  expect(arena.modes.map((mode) => mode.name)).not.toContain("Max")
  const router = arena.picker.routerLabels.find((entry) => entry.label === "Max Router")
  expect(router).toBeDefined()
  expect(router.scope).toContain("Arena Text Models")
  expect(router.scope).toContain("not a mode")
  expect(router.selectable).toContain("selected observed signed-in")
})

test("incomplete sites carry exact enabling-evidence checklists; mapped sites need none", () => {
  const checklist = (id) => SITE_SURFACES[id].enablingEvidence.join("\n")
  for (const id of ["g4f", "t3-chat", "askai", "infinall", "arena"])
    expect(SITE_SURFACES[id].enablingEvidence.length).toBeGreaterThanOrEqual(3)
  expect(checklist("g4f")).toContain("enabled model values")
  expect(checklist("g4f")).toContain("exactly one assistant")
  expect(checklist("g4f")).toContain("multi-turn")
  expect(checklist("t3-chat")).toContain("picker option")
  expect(checklist("t3-chat")).toContain("completed reply")
  expect(checklist("t3-chat")).toContain("hCaptcha")
  expect(checklist("askai")).toContain("manual sign-in")
  expect(checklist("askai")).toContain("authenticated")
  expect(checklist("infinall")).toContain("manual sign-in")
  expect(checklist("infinall")).toContain("visibly rendered")
  expect(checklist("arena")).toContain("signed-in")
  expect(checklist("arena")).toContain("Side-by-Side")
  expect(checklist("arena")).toContain("Max Router")
  expect(SITE_SURFACES.duckai.enablingEvidence).toEqual([])
  expect(SITE_SURFACES.gemma.enablingEvidence).toEqual([])
})

test("duck/gemma driver edge shapes are recorded as inventory data", () => {
  const duckEdges = SITE_SURFACES.duckai.driverEdges.join("\n")
  expect(SITE_SURFACES.duckai.driverEdges.length).toBeGreaterThanOrEqual(5)
  expect(duckEdges).toContain("hidden/disabled when idle")
  expect(duckEdges).toContain("not a completion marker")
  expect(duckEdges).toContain("Try for free")
  expect(duckEdges).toContain("multi-turn heading")
  const gemmaEdges = SITE_SURFACES.gemma.driverEdges.join("\n")
  expect(SITE_SURFACES.gemma.driverEdges.length).toBeGreaterThanOrEqual(5)
  expect(gemmaEdges).toContain("disabled when empty")
  expect(gemmaEdges).toContain("UPGRADE")
  expect(gemmaEdges).toContain("trigger label")
  expect(gemmaEdges).toContain("suggestion chips")
})

test("guest/auth semantics distinguish anonymous landing from an observed guest chat", () => {
  // AskAI's landing is anonymous but no guest chat exists; doctor's
  // guestEligible must not be read off `anonymous` alone.
  expect(siteById("askai").anonymous).toBe(true)
  expect(SITE_SURFACES.askai.auth.guestChat).toBe("no-guest-chat-observed")
  expect(SITE_SURFACES.duckai.auth.guestChat).toBe("mapped")
  expect(SITE_SURFACES.gemma.auth.guestChat).toBe("mapped")
  expect(SITE_SURFACES.g4f.auth.guestChat).toBe("observed-unmapped")
  expect(SITE_SURFACES["t3-chat"].auth.guestChat).toBe("observed-unmapped")
  expect(SITE_SURFACES.infinall.auth.guestChat).toBe("login-gated-unobserved")
  expect(SITE_SURFACES.arena.auth.guestChat).toBe("signed-in-candidate-structural")
  for (const site of SITES) {
    expect(SITE_SURFACES[site.id].auth.manualGoogle).toBe(manualGoogleStatus(site.id))
    expect(SITE_SURFACES[site.id].auth.authModes).toEqual(["browser-or-guest", "paste-own-site-cookies"])
  }
  const reportFor = (id) => mappingReport(siteById(id), selectorMap(siteById(id)))
  expect(reportFor("askai").guestEligible).toBe(false)
  expect(reportFor("infinall").guestEligible).toBe(false)
  expect(reportFor("arena").guestEligible).toBe(false)
  expect(reportFor("duckai").guestEligible).toBe(true)
  expect(reportFor("gemma").guestEligible).toBe(true)
  // Guest-observed is not chat-ready: g4f/t3 stay fail-closed.
  expect(reportFor("g4f").guestEligible).toBe(true)
  expect(reportFor("g4f").chatReady).toBe(false)
  expect(reportFor("t3-chat").chatReady).toBe(false)
  // Report passes the hardened inventory through for the doctor.
  const arenaReport = reportFor("arena")
  expect(arenaReport.stateEvidence.challenge).toBe("observed")
  expect(arenaReport.enablingEvidence.length).toBeGreaterThanOrEqual(3)
  expect(arenaReport.auth.guestChat).toBe("signed-in-candidate-structural")
  expect(reportFor("duckai").driverEdges.length).toBeGreaterThanOrEqual(5)
})
