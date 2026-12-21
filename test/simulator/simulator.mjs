// Deterministic synthetic simulator for MaxRouter browser/host contracts.
//
// Patterns adopted from open-source harnesses (see
// docs/OSS-HARNESS-RESEARCH.md): BrowserGym-style reset/step episodes and
// a task registry, Playwright-MCP-style accessibility snapshots (redacted
// here), Stagehand-style observe-before-act separation, browser-use-style
// replayable history (hash-only here), and Playwright route fulfilment
// for fault injection. Explicitly NOT adopted: stealth, CAPTCHA solving,
// proxy rotation, cookie/token forwarding, storageState/HAR replay of a
// real site, arbitrary evaluate, or autonomous self-healing selectors.
//
// This module is test-only: it is not in package.json "files", adds no
// production transport, and its results are simulator evidence. A
// simulator pass can never prove a live website, an installed host, an
// L0-L5 model claim, or liveChatVerified.
import { createHash } from "node:crypto"

const hash = (text) => createHash("sha256").update(String(text)).digest("hex")
const shortHash = (text) => hash(text).slice(0, 12)

export const SIMULATOR_SELECTORS = Object.freeze({
  composer: "#sim-prompt", send: "#sim-send", newChat: "#sim-new",
  assistant: ".sim-answer", busy: "#sim-busy", error: "#sim-error",
  modelSelect: "#sim-models"
})

const FAULTS = new Set(["none", "http-403", "http-429", "challenge",
  "login-gate", "stall", "ambiguous-answer", "duplicate-composer",
  "error-after-dispatch", "model-drift", "slow-stream"])
const OUTCOMES = new Set(["pass", "fail-closed", "inconclusive"])

// expectedDispatches is the safety core: gates that appear before Send
// must dispatch zero times; an uncertain dispatched turn dispatches
// exactly once and is never replayed by the simulator.
export const SIMULATOR_SCENARIOS = Object.freeze([
  { id: "happy", fault: "none", expectedOutcome: "pass", expectedDispatches: 1 },
  { id: "slow-stream", fault: "slow-stream", expectedOutcome: "pass", expectedDispatches: 1 },
  { id: "gate-403", fault: "http-403", expectedOutcome: "inconclusive", expectedDispatches: 0 },
  { id: "gate-429", fault: "http-429", expectedOutcome: "inconclusive", expectedDispatches: 0 },
  { id: "challenge", fault: "challenge", expectedOutcome: "inconclusive", expectedDispatches: 0 },
  { id: "login-gate", fault: "login-gate", expectedOutcome: "inconclusive", expectedDispatches: 0 },
  { id: "stall", fault: "stall", expectedOutcome: "fail-closed", expectedDispatches: 1 },
  { id: "ambiguous-answer", fault: "ambiguous-answer", expectedOutcome: "fail-closed", expectedDispatches: 1 },
  { id: "duplicate-composer", fault: "duplicate-composer", expectedOutcome: "fail-closed", expectedDispatches: 0 },
  { id: "error-after-dispatch", fault: "error-after-dispatch", expectedOutcome: "fail-closed", expectedDispatches: 1 },
  { id: "model-drift", fault: "model-drift", expectedOutcome: "fail-closed", expectedDispatches: 0 }
].map((s) => Object.freeze(s)))

const FORBIDDEN_KEYS = /stealth|captcha|cookie|token|storagestate|har|proxy|bypass|arena2api|fingerprint/i
const FORBIDDEN_VALUES = /solve (the )?captcha|stealth|cookie.?forward|token.?forward|storage ?state|residential proxy|arena2api|bypass (the )?(challenge|gate|quota)/i

export function validateScenario(scenario) {
  const problems = []
  if (!scenario || typeof scenario !== "object") return ["scenario must be an object"]
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(scenario.id ?? "")) problems.push("id must be a bounded slug")
  if (!FAULTS.has(scenario.fault)) problems.push(`unknown fault: ${scenario.fault}`)
  if (!OUTCOMES.has(scenario.expectedOutcome)) problems.push("unknown expectedOutcome")
  if (![0, 1].includes(scenario.expectedDispatches))
    problems.push("expectedDispatches must be 0 or 1 (never a replay)")
  for (const [key, value] of Object.entries(scenario)) {
    if (FORBIDDEN_KEYS.test(key)) problems.push(`forbidden field: ${key}`)
    if (typeof value === "string" && FORBIDDEN_VALUES.test(value))
      problems.push(`forbidden feature in ${key}`)
  }
  return problems
}

// mulberry32: tiny deterministic PRNG so a seed fully reproduces an
// episode order (BrowserGym reset(seed) analogue). Not for security.
export function seededOrder(items, seed = 1) {
  let state = (Number(seed) >>> 0) || 1
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const order = [...items]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

const ALLOWED_ACTIONS = new Set(["observe", "fill-composer", "click-send",
  "click-new-chat", "select-model", "wait"])

// One bounded episode. History records action types and hashes only, so
// a replay log can be shared without prompts, answers, or page text
// (browser-use save_history, minus its sensitive-snapshot warning).
export function createEpisode({ scenarioId, maxSteps = 12 } = {}) {
  if (!scenarioId) throw new Error("SIMULATOR_SCENARIO_REQUIRED")
  const history = []
  let steps = 0
  return {
    step(action) {
      if (!ALLOWED_ACTIONS.has(action?.type))
        throw new Error(`SIMULATOR_ACTION_FORBIDDEN: ${action?.type ?? "missing"}`)
      if (steps >= maxSteps) throw new Error("SIMULATOR_STEP_BUDGET: episode budget exhausted")
      steps += 1
      const { type, ...rest } = action
      history.push(Object.freeze({
        step: steps, type,
        payloadHash: Object.keys(rest).length ? shortHash(JSON.stringify(rest)) : null
      }))
      return { step: steps, done: steps >= maxSteps, remaining: maxSteps - steps }
    },
    history: () => [...history]
  }
}

// Playwright ariaSnapshot lines look like: - button "Send" [ref=e5]
// Keep role + state, hash the accessible name, drop the ref: structure
// is comparable across runs without leaking page/chat text.
export function redactAriaSnapshot(snapshot) {
  return String(snapshot ?? "").split("\n").map((line) => line
    .replace(/"([^"]*)"/g, (_m, name) => `"sha256:${shortHash(name)}"`)
    .replace(/\s*\[ref=[^\]]*\]/g, "")
    .trimEnd()).join("\n")
}

const EVIDENCE = Object.freeze({
  "simulator": { provenance: "simulator", canProveLive: false, canProveHost: false },
  "fixture": { provenance: "fixture", canProveLive: false, canProveHost: false },
  "installed-host-double": { provenance: "installed-host-double", canProveLive: false, canProveHost: true },
  "live-site": { provenance: "live-site", canProveLive: true, canProveHost: false },
  "live-host": { provenance: "live-host", canProveLive: true, canProveHost: true }
})
export function classifyEvidence(kind) {
  const evidence = EVIDENCE[kind]
  if (!evidence) throw new Error(`SIMULATOR_EVIDENCE_UNKNOWN: ${kind}`)
  return { ...evidence }
}

export function assertSimulatorCannotClaimLive(report) {
  if (report?.provenance !== "simulator") return report
  if (report.liveProof === true || report.liveChatVerified === true ||
      Number(report.level ?? 0) > 0 || report.canProveLive === true)
    throw new Error("SIMULATOR_LIVE_CLAIM_FORBIDDEN: simulator evidence cannot prove a live site, host, or L-tier")
  return report
}

// Deterministic (no timestamps): same seed + same results => same report
// hash. SKIP is counted separately and never upgraded to PASS, matching
// the OpenCode/DSH acceptance scripts.
export function buildSimulatorReport(results, { seed = 1 } = {}) {
  const counts = { pass: 0, failClosed: 0, inconclusive: 0, skip: 0, fail: 0 }
  const rows = results.map((result) => {
    const key = { pass: "pass", "fail-closed": "failClosed",
      inconclusive: "inconclusive", skip: "skip" }[result.outcome] ?? "fail"
    counts[key] += 1
    return { scenarioId: result.scenarioId, outcome: result.outcome,
      dispatches: result.dispatches ?? 0,
      resultHash: shortHash(`${result.scenarioId}:${result.outcome}:${result.dispatches ?? 0}`) }
  })
  const report = { provenance: "simulator", liveProof: false,
    liveChatVerified: false, seed, counts, results: rows }
  report.reportHash = shortHash(JSON.stringify(report))
  return assertSimulatorCannotClaimLive(report)
}

// Self-contained synthetic chat page: no network, storage, or cookie
// hooks. Faults are DOM states the real driver must refuse precisely,
// never routes around a real site's gate.
export function simulatorHtml(scenario) {
  const fault = typeof scenario === "string" ? scenario : scenario?.fault
  if (!FAULTS.has(fault)) throw new Error(`SIMULATOR_FAULT_UNKNOWN: ${fault}`)
  const duplicate = fault === "duplicate-composer"
    ? '<textarea id="sim-prompt" aria-label="Prompt copy"></textarea>' : ""
  const challenge = fault === "challenge"
    ? '<iframe title="reCAPTCHA challenge" width="320" height="120"></iframe>' : ""
  const login = fault === "login-gate"
    ? '<div role="dialog"><button>Continue with Google</button></div>' : ""
  const disabled = fault === "login-gate" ? " disabled" : ""
  return `<!doctype html><html><head><title>Simulator</title></head><body>
<select id="sim-models" aria-label="Model"><option value="a" selected>Model A</option><option value="b">Model B</option></select>
<button id="sim-new">New Chat</button>
<div id="answers"></div>
<div id="sim-busy" hidden>Stop generating</div>
<div id="sim-error" role="alert" hidden>Simulator site error</div>
${challenge}${login}
<textarea id="sim-prompt" aria-label="Prompt"${disabled}></textarea>${duplicate}
<button id="sim-send" aria-label="Send">Send</button>
<script>
const fault = ${JSON.stringify(fault)};
const prompt = document.getElementById('sim-prompt');
const busy = document.getElementById('sim-busy');
document.getElementById('sim-new').onclick = () => {
  document.getElementById('answers').replaceChildren(); prompt.value = '';
};
if (fault === 'model-drift') prompt.addEventListener('input', () => {
  document.getElementById('sim-models').value = 'b';
});
document.getElementById('sim-send').onclick = () => {
  window.recordSubmit?.({ promptHash: String(prompt.value.length) });
  prompt.value = '';
  if (fault === 'error-after-dispatch') {
    document.getElementById('sim-error').hidden = false; return;
  }
  busy.hidden = false;
  if (fault === 'stall') return;
  const delay = fault === 'slow-stream' ? 900 : 150;
  setTimeout(() => {
    const count = fault === 'ambiguous-answer' ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const answer = document.createElement('div');
      answer.className = 'sim-answer'; answer.textContent = 'Simulator answer';
      document.getElementById('answers').append(answer);
    }
    busy.hidden = true;
  }, delay);
};
</script></body></html>`
}
