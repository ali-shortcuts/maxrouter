// Run from an installed package after a successful local `connect <site>`.
// A model label (including DeepSeek) is usable only when observed selectable.
import { BrowserHarness } from "maxrouter/harness"

const harness = new BrowserHarness()
try {
  const { models } = await harness.models({ site: "gemma" })
  if (!models.length) throw new Error("No actual selectable UI model")
  const messages = [{ role: "user", content: "Explain how to review a small code change safely." }]
  const first = await harness.chat({ site: "gemma", model: models[0].id, messages, agent: "reviewer", conversationId: "example-review-session" })
  console.log(first.text)
  // Keep the full exact host history, same model and same agent. Only the new
  // user turn is submitted by the runtime, using the original browser tab.
  messages.push({ role: "assistant", content: first.text }, { role: "user", content: "Summarize the first step." })
  const second = await harness.chat({ site: "gemma", model: models[0].id, messages, agent: "reviewer", conversationId: first.conversationId })
  console.log(second.text)
} finally { await harness.dispose() }
