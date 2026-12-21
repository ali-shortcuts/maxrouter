// Bounded local SDK compatibility input, never an upstream HTTP transport.
// Count actual UTF-8 bytes before JSON parsing, including Request streams.
// Agent hosts send system prompt + full tool schemas + history in
// one body; 512k refused real agent turns pre-dispatch.
export const MAX_BRIDGE_BODY_BYTES = 2_097_152
export async function readBridgeBody(request, body, signal) {
  signal?.throwIfAborted()
  if (body !== undefined && body !== null) {
    if (body instanceof Uint8Array) {
      if (body.byteLength > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
      return new TextDecoder().decode(body)
    }
    if (typeof body !== "string" || Buffer.byteLength(body) > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
    return body
  }
  if (!request?.body) return ""
  const reader = request.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const decoder = new TextDecoder()
  let bytes = 0, text = "", complete = false
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    signal?.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) { complete = true; return text + decoder.decode() }
      if (!(value instanceof Uint8Array)) throw new Error("INVALID_MESSAGES")
      bytes += value.byteLength
      if (bytes > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    signal?.removeEventListener("abort", cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
}
