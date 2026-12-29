// Dispatch-bound rate-limit refusal regression: a persistent idle
// error alert that sendChat proved appeared after the single submit
// beside the stamped, cleared composer (siteRefusalBound) binds the
// refusal to that exact probe even with no prompt echo, user bubble
// or prior history on the page. Reconciliation resolves the turn
// site-refused and clears the uncertain guard so a later deliberate
// round dispatches fresh; without that captured proof the same
// banner stays unbound and the guard stands (H62-3). Fixtures only;
// no website traffic, nothing dispatched to a real site.
import { test, expect } from "bun:test"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

const page = () => ({ isClosed: () => false, close: async () => {} })

async function probeFixture(state, { boundRefusal = false } = {}) {
  const runtime = new BrowserRuntime("duckai", {})
  const profile = randomUUID()
  const pool = runtime.pool(profile)
  const messages = [{ role: "user", content: "hi" }]
  const keys = messageKeys(messages)
  const entry = await pool.create(page(),
    { key: null, agent: "", model: "model-x", keys })
  entry.submitted = true
  if (boundRefusal)
    entry.boundSiteRefusal = Object.freeze({ keys: [...keys] })
  pool.markUncertain(keys, { agent: "", entry, model: "model-x" })
  runtime.inspectOnPage = async () => state
  const identity = { keys, agent: "", model: "model-x" }
  return { runtime, profile, pool, entry, keys, identity,
    reconcile: () => runtime.reconcileUncertain(
      profile, identity, "hi", null, null, null) }
}

const refusedState = { answers: 0, lastAnswer: null, busy: false,
  errors: 1, done: null, challenge: false, composerValue: "",
  promptEcho: { exact: 0, body: 0 } }

test("dispatch-bound alert refusal clears the guard for a fresh "
  + "deliberate round; the same banner unbound does not", async () => {
  const bound = await probeFixture(refusedState, { boundRefusal: true })
  try {
    expect(await bound.reconcile()).toBeNull()
    expect(bound.pool.uncertain.size).toBe(0)
    expect(bound.pool.entries.has(bound.entry.id)).toBe(false)
  } finally { await bound.runtime.dispose().catch(() => {}) }

  const unbound = await probeFixture(refusedState)
  try {
    const error = await unbound.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("reconcile-unbound-refusal")
    expect(unbound.pool.uncertain.size).toBe(1)
    expect(unbound.pool.entries.has(unbound.entry.id)).toBe(true)
  } finally { await unbound.runtime.dispose().catch(() => {}) }
}, 25_000)

test("dispatch-bound refusal proof never binds a different "
  + "transcript or a landed answer", async () => {
  const other = await probeFixture(refusedState, { boundRefusal: true })
  try {
    other.entry.boundSiteRefusal = Object.freeze({
      keys: messageKeys([{ role: "user", content: "other" }]) })
    const error = await other.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(other.pool.uncertain.size).toBe(1)
  } finally { await other.runtime.dispose().catch(() => {}) }

  const landed = await probeFixture(
    { answers: 1, lastAnswer: "FOREIGN", busy: false, errors: 0,
      done: true, challenge: false, composerValue: "",
      promptEcho: { exact: 0, body: 0 } },
    { boundRefusal: true })
  try {
    const error = await landed.reconcile().catch((e) => e)
    expect(error.message).toContain("BROWSER_TURN_UNCERTAIN")
    expect(landed.pool.uncertain.size).toBe(1)
  } finally { await landed.runtime.dispose().catch(() => {}) }
}, 25_000)
