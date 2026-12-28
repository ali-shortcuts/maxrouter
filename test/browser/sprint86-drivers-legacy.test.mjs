import { test, expect } from "bun:test"
import { createHostTurnDeadline } from "../../src/browser/turn-deadline.mjs"
import { readBridgeBody } from "../../src/browser/request-body.mjs"
import { readDispatchEvidence } from "../../src/browser/dispatch-evidence.mjs"

// B34: a foreign uncapped budget cannot mint an unbounded deadline.
test("B34 turn budget capped at validated maximum", () => {
  const d = createHostTurnDeadline({ turnTimeoutMs: 10 ** 15, now: () => 1000 })
  expect(d.activeBudgetMs).toBe(1_800_000)
  expect(d.remainingMs()).toBe(1_800_000)
  const d2 = createHostTurnDeadline({ timeoutMs: Number.NaN, now: () => 0 })
  expect(d2.activeBudgetMs).toBe(120_000)
})

// B34: a backwards clock never extends the deadline.
test("B34 backwards clock is monotonic-floored", () => {
  let t = 10_000
  const d = createHostTurnDeadline({ timeoutMs: 5000, now: () => t })
  t = 12_000
  expect(d.remainingMs()).toBe(3000)
  t = 0
  expect(d.remainingMs()).toBe(3000)
  t = 16_000
  expect(d.expired()).toBe(true)
})

// B31: many small streamed chunks decode exactly (split multibyte too).
test("B31 streamed body from many small chunks", async () => {
  const text = "x".repeat(5000) + "\u00e9".repeat(100)
  const bytes = new TextEncoder().encode(text)
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7)
        controller.enqueue(bytes.slice(i, i + 7))
      controller.close()
    }
  })
  const request = new Request("https://example.invalid/", {
    method: "POST", body: stream, duplex: "half"
  })
  expect(await readBridgeBody(request)).toBe(text)
})

// B12: dispatch-evidence walk is bounded and cycle-safe.
test("B12 dispatch evidence bounded on cyclic/deep bags", () => {
  const bag = { dispatched: false }
  bag.detail = bag
  bag.cause = bag
  let deep = { dispatched: true }
  for (let i = 0; i < 50; i++) deep = { detail: deep }
  const evidence = readDispatchEvidence([bag, deep])
  expect(evidence.provenNot).toBe(true)
  // Hard evidence beyond the depth bound is not read (bounded walk),
  // and the cyclic bag terminates instead of recursing forever.
  expect(evidence.hard).toBe(false)
})
