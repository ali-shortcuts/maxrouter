// Bounded local SDK compatibility input, never an upstream HTTP transport.
// Count actual UTF-8 bytes before JSON parsing, including Request streams.
// Agent hosts send system prompt + full tool schemas + history in
// one body; 512k refused real agent turns pre-dispatch.
export const MAX_BRIDGE_BODY_BYTES = 2_097_152
export async function readBridgeBody(request, body, signal) {
  signal?.throwIfAborted()
  // K28-3: an explicit init.body:null clears the original
  // Request body (fetch init semantics) instead of resurrecting
  // and dispatching it. Only an absent body (undefined) inherits
  // the Request stream; explicit null is an empty body, which
  // the caller refuses as INVALID_MESSAGES before any dispatch.
  if (body === null) return ""
  if (body !== undefined) {
    if (body instanceof Uint8Array) {
      if (body.byteLength > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
      // Fatal decoding: invalid UTF-8 must refuse, never become
      // replacement characters inside a prompt the host never sent
      // (two different byte bodies would share one altered text).
      try { return new TextDecoder("utf-8", { fatal: true }).decode(body) }
      catch { throw new Error("INVALID_MESSAGES") }
    }
    // A lone surrogate re-encodes as U+FFFD downstream (hashing,
    // byte counts, composer fill), so distinct prompts would
    // collapse to one identity. Refuse instead of altering.
    if (typeof body !== "string" || !body.isWellFormed()
      || Buffer.byteLength(body) > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
    return body
  }
  if (!request?.body) return ""
  const reader = request.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const decoder = new TextDecoder("utf-8", { fatal: true })
  // B31: collect decoded chunks and join once; repeated string
  // concatenation over many small chunks is quadratic copying.
  let bytes = 0, complete = false
  const parts = []
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    signal?.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) {
        complete = true
        try { parts.push(decoder.decode()); return parts.join("") }
        catch { throw new Error("INVALID_MESSAGES") }
      }
      if (!(value instanceof Uint8Array)) throw new Error("INVALID_MESSAGES")
      bytes += value.byteLength
      if (bytes > MAX_BRIDGE_BODY_BYTES) throw new Error("INVALID_MESSAGES")
      try { parts.push(decoder.decode(value, { stream: true })) }
      catch { throw new Error("INVALID_MESSAGES") }
    }
  } finally {
    signal?.removeEventListener("abort", cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
}
