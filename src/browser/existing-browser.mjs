import { createConnection } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { readFile } from "node:fs/promises"
import { randomUUID, timingSafeEqual } from "node:crypto"
import { createModelIdentity, legacyModelId } from "./model-identity.mjs"
import { validateOptions } from "./options.mjs"
import { currentBugFlowKey, newBugFlowKey, recordBugEvent, recordBugOperation, validBugFlowKey } from "./bug-monitor.mjs"

// Existing-browser mode is deliberately narrow: the extension may only
// open/focus/report one tab for these eight reviewed sites in the user's
// already-open Chrome/Edge, and (for the four chat-wired sites below)
// discover selectable models and dispatch one chat turn in that tab.
// It has no cookie, debugger, scripting or web-request permission,
// never extracts a session, and never clicks a human-verification
// control. The already signed-in tab session is used in place by the
// browser, so cookie paste/import is unnecessary and no cookie is
// extracted. Commands and responses are closed shapes: no arbitrary
// URL, page title, cookie or storage value can cross the bridge; the
// only page-derived text allowed back is the bounded model labels and
// the bounded answer text of a turn the host explicitly dispatched.
export const EXISTING_BROWSER_SITES = Object.freeze({
  duckai: Object.freeze({ label: "Duck.ai", origin: "https://duck.ai", url: "https://duck.ai/" }),
  g4f: Object.freeze({ label: "G4F Chat", origin: "https://g4f.dev", url: "https://g4f.dev/chat/" }),
  askai: Object.freeze({ label: "AskAI.free", origin: "https://askai.free", url: "https://askai.free/" }),
  "t3-chat": Object.freeze({ label: "T3 Chat", origin: "https://t3.chat", url: "https://t3.chat/" }),
  gemma: Object.freeze({ label: "Gemma AI", origin: "https://gemmaai.online", url: "https://gemmaai.online/chat" }),
  infinall: Object.freeze({ label: "Infinall", origin: "https://app.infinall.ai", url: "https://app.infinall.ai/" }),
  arena: Object.freeze({ label: "Arena", origin: "https://arena.ai", url: "https://arena.ai/" }),
  deepseek: Object.freeze({ label: "DeepSeek Chat", origin: "https://chat.deepseek.com", url: "https://chat.deepseek.com/" })
})
// Chat/model wiring exists only for these four sites initially. The
// other four keep open/state tab placement, but existing-browser
// connect/models/chat fail closed precisely instead of guessing a
// driver. Order matches the reviewed rollout list.
export const EXISTING_BROWSER_CHAT_SITES = Object.freeze(
  ["duckai", "gemma", "arena", "deepseek"])
export const EXISTING_BROWSER_HOST = "com.maxrouter.browser"
// Host credential profile sentinel: there is no isolated profile in
// this mode, so the credential access field carries this fixed UUID
// (a valid profile-id shape for hosts) and the refresh marker names
// the mode (`browser:<site>:existing-browser`), so an isolated-mode
// credential never serves existing-browser mode and vice versa.
export const EXISTING_BROWSER_PROFILE_ID =
  "00000000-0000-4000-8000-000000000001"
export const EXISTING_BROWSER_LIMITS = Object.freeze({
  modelLabelChars: 200,
  modelValueChars: 200,
  models: 500,
  promptChars: 120_000,
  textChars: 200_000,
  timeoutMsMin: 1_000,
  timeoutMsMax: 600_000,
  // One IPC line must fit a maximal prompt (JSON-escaped) or reply.
  ipcChars: 512 * 1024
})
const COMMANDS = new Set(
  ["ping", "open-site", "site-state", "discover-models", "chat-turn"])
const CHAT_COMMANDS = new Set(["discover-models", "chat-turn"])
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/
const ERROR_CODE = /^[A-Z][A-Z0-9_]{2,63}$/
const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const CONVERSATION_KEY = /^[A-Za-z0-9._:-]{1,256}$/

const invalidCommand = () => new Error("EXISTING_BROWSER_COMMAND_INVALID")
const invalidResponse = () => new Error("EXISTING_BROWSER_RESPONSE_INVALID")
function exactKeys(value, allowed, required) {
  const keys = Object.keys(value)
  return keys.every((key) => allowed.includes(key))
    && required.every((key) => Object.hasOwn(value, key))
}
function validTimeoutMs(value) {
  return Number.isInteger(value)
    && value >= EXISTING_BROWSER_LIMITS.timeoutMsMin
    && value <= EXISTING_BROWSER_LIMITS.timeoutMsMax
}
// One selectable model as the extension reports / the host selects
// it: exactly {label, value}, both bounded non-empty strings with no
// control/bidi-override characters. No URL, title or cookie field
// can ride along.
export function validateExistingBrowserModel(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || !exactKeys(value, ["label", "value"], ["label", "value"])
    || typeof value.label !== "string" || typeof value.value !== "string"
    || !value.label.trim() || !value.value.trim()
    || value.label.length > EXISTING_BROWSER_LIMITS.modelLabelChars
    || value.value.length > EXISTING_BROWSER_LIMITS.modelValueChars
    || CONTROL.test(value.label) || CONTROL.test(value.value))
    throw invalidCommand()
  return Object.freeze({ label: value.label, value: value.value })
}

export function validateExistingBrowserCommand(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidCommand()
  if (!COMMANDS.has(value.type) || !REQUEST_ID.test(value.requestId || "")) throw invalidCommand()
  if (value.type === "ping") {
    if (!exactKeys(value, ["type", "requestId"], ["type", "requestId"])) throw invalidCommand()
    return Object.freeze({ type: "ping", requestId: value.requestId })
  }
  if (!EXISTING_BROWSER_SITES[value.siteId])
    throw new Error("EXISTING_BROWSER_SITE_INVALID")
  if (CHAT_COMMANDS.has(value.type)
    && !EXISTING_BROWSER_CHAT_SITES.includes(value.siteId))
    throw new Error("EXISTING_BROWSER_SITE_UNSUPPORTED: existing-browser "
      + "model discovery and chat are wired only for Duck.ai, Gemma AI, "
      + "Arena and DeepSeek Chat; this site fails closed and nothing was dispatched")
  if (value.timeoutMs !== undefined && !validTimeoutMs(value.timeoutMs))
    throw invalidCommand()
  const timeout = value.timeoutMs === undefined
    ? {} : { timeoutMs: value.timeoutMs }
  if (value.type === "open-site" || value.type === "site-state") {
    if (!exactKeys(value, ["type", "requestId", "siteId"], ["type", "requestId", "siteId"]))
      throw invalidCommand()
    return Object.freeze({ type: value.type, requestId: value.requestId, siteId: value.siteId })
  }
  if (value.type === "discover-models") {
    if (!exactKeys(value, ["type", "requestId", "siteId", "timeoutMs"],
      ["type", "requestId", "siteId"])) throw invalidCommand()
    return Object.freeze({ type: value.type, requestId: value.requestId,
      siteId: value.siteId, ...timeout })
  }
  // chat-turn: exactly one bounded prompt for one bounded model.
  if (!exactKeys(value, ["type", "requestId", "siteId", "model", "prompt", "timeoutMs"],
    ["type", "requestId", "siteId", "model", "prompt"])) throw invalidCommand()
  if (typeof value.prompt !== "string" || !value.prompt.trim()
    || value.prompt.length > EXISTING_BROWSER_LIMITS.promptChars
    || value.prompt.includes("\u0000")) throw invalidCommand()
  return Object.freeze({ type: value.type, requestId: value.requestId,
    siteId: value.siteId, model: validateExistingBrowserModel(value.model),
    prompt: value.prompt, ...timeout })
}

export function validateExistingBrowserResponse(value, requestId, commandType = null) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.requestId !== requestId
    || typeof value.ok !== "boolean") throw invalidResponse()
  const allowed = new Set(["requestId", "ok", "siteId", "tabId", "windowId", "origin", "state", "created", "error", "session", "guidance", "models", "text", "dispatched"])
  if (Object.keys(value).some((key) => !allowed.has(key))) throw invalidResponse()
  if (value.siteId !== undefined && !EXISTING_BROWSER_SITES[value.siteId]) throw invalidResponse()
  if (value.origin !== undefined && value.origin !== EXISTING_BROWSER_SITES[value.siteId]?.origin)
    throw invalidResponse()
  if (value.state !== undefined && !["ready", "challenge", "login-required", "loading", "unknown", "not-open"].includes(value.state))
    throw invalidResponse()
  if (value.session !== undefined && value.session !== "browser-managed") throw invalidResponse()
  if (value.guidance !== undefined && !["none", "manual-verification", "manual-sign-in", "open-tab"].includes(value.guidance))
    throw invalidResponse()
  if (value.error !== undefined && !ERROR_CODE.test(value.error))
    throw invalidResponse()
  if (value.ok && value.error !== undefined) throw invalidResponse()
  if (!value.ok && value.error === undefined) throw invalidResponse()
  for (const key of ["tabId", "windowId"])
    if (value[key] !== undefined
      && (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > 2 ** 31))
      throw invalidResponse()
  if (value.created !== undefined && typeof value.created !== "boolean")
    throw invalidResponse()
  if (value.dispatched !== undefined && typeof value.dispatched !== "boolean")
    throw invalidResponse()
  if (value.text !== undefined
    && (typeof value.text !== "string"
      || value.text.length > EXISTING_BROWSER_LIMITS.textChars))
    throw invalidResponse()
  let models
  if (value.models !== undefined) {
    if (!Array.isArray(value.models)
      || value.models.length > EXISTING_BROWSER_LIMITS.models)
      throw invalidResponse()
    try { models = Object.freeze(value.models.map(validateExistingBrowserModel)) }
    catch { throw invalidResponse() }
  }
  // Type-coherent payloads only: a discovery reply carries models and
  // no answer text; a chat reply carries answer text plus the exact
  // dispatch state and no model list; tab replies carry neither. A
  // failed turn may still report dispatched:true (the prompt may
  // already be in the tab; it is never resent automatically).
  if (commandType === "discover-models") {
    // dispatched:false is the extension's explicit "nothing sent"
    // on discovery replies; dispatched:true can never be discovery.
    if (value.text !== undefined || value.dispatched === true)
      throw invalidResponse()
    if (value.ok && models === undefined) throw invalidResponse()
  } else if (commandType === "chat-turn") {
    if (models !== undefined) throw invalidResponse()
    if (value.ok && (typeof value.text !== "string" || !value.text.trim()
      || value.dispatched !== true)) throw invalidResponse()
  } else if (commandType !== null && commandType !== undefined) {
    if (models !== undefined || value.text !== undefined
      || value.dispatched !== undefined) throw invalidResponse()
  }
  return Object.freeze({ ...value, ...(models ? { models } : {}) })
}

export function encodeNativeMessage(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8")
  if (body.length > 1024 * 1024) throw new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}

export class NativeMessageDecoder {
  #buffer = Buffer.alloc(0)
  push(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, Buffer.from(chunk)])
    const messages = []
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32LE(0)
      if (length > 1024 * 1024) throw new Error("EXISTING_BROWSER_MESSAGE_TOO_LARGE")
      if (this.#buffer.length < 4 + length) break
      messages.push(JSON.parse(this.#buffer.subarray(4, 4 + length).toString("utf8")))
      this.#buffer = this.#buffer.subarray(4 + length)
    }
    return messages
  }
}

export function existingBrowserPaths({ home = homedir(), platform = process.platform, env = process.env } = {}) {
  const configDir = env.MAXROUTER_CONFIG_DIR || join(home, ".config", "maxrouter")
  const dataDir = env.MAXROUTER_BROWSER_DIR || join(home, ".local", "share", "maxrouter", "browser")
  return Object.freeze({
    configDir, dataDir,
    tokenFile: join(configDir, "existing-browser.token"),
    ipcPath: platform === "win32"
      ? "\\\\.\\pipe\\maxrouter-existing-browser"
      : join(dataDir, "existing-browser.sock")
  })
}

export function tokenMatches(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string" || actual.length < 32 || actual.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

// IPC wait for one command: the command's own bounded timeoutMs plus
// a fixed bridge margin, capped; commands without timeoutMs keep the
// original 15s tab-operation bound.
export function existingBrowserIpcTimeoutMs(command) {
  return validTimeoutMs(command?.timeoutMs)
    ? Math.min(command.timeoutMs + 5_000,
      EXISTING_BROWSER_LIMITS.timeoutMsMax + 5_000)
    : 15_000
}

export async function sendExistingBrowserCommand(command, { paths = existingBrowserPaths(), timeoutMs = undefined } = {}) {
  const checked = validateExistingBrowserCommand(command)
  const waitMs = timeoutMs === undefined
    ? existingBrowserIpcTimeoutMs(checked)
    : Number.isInteger(timeoutMs) && timeoutMs >= 1_000
      && timeoutMs <= EXISTING_BROWSER_LIMITS.timeoutMsMax + 5_000
      ? timeoutMs : null
  if (waitMs === null) throw invalidCommand()
  let token
  try { token = (await readFile(paths.tokenFile, "utf8")).trim() }
  catch { throw new Error("EXISTING_BROWSER_NOT_SET_UP: run maxrouter existing-browser setup first") }
  return await new Promise((resolve, reject) => {
    const socket = createConnection(paths.ipcPath)
    let text = ""
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("EXISTING_BROWSER_TIMEOUT")) }, waitMs)
    socket.setEncoding("utf8")
    socket.on("connect", () => socket.write(`${JSON.stringify({ token, command: checked })}\n`))
    socket.on("data", (chunk) => { text += chunk; if (text.length > EXISTING_BROWSER_LIMITS.ipcChars) socket.destroy(new Error("EXISTING_BROWSER_RESPONSE_INVALID")) })
    socket.on("error", (error) => { clearTimeout(timer); reject(error?.code === "ENOENT" || error?.code === "ECONNREFUSED"
      ? new Error("EXISTING_BROWSER_NOT_CONNECTED: open Chrome/Edge with the MaxRouter extension enabled, then try again") : error) })
    socket.on("end", () => {
      clearTimeout(timer)
      try {
        const response = JSON.parse(text)
        // The native host's own refusal reply cannot echo a request
        // ID it never validated; surface its precise code instead of
        // masking it as a malformed response.
        if (response?.ok === false && response?.requestId === "invalid"
          && ERROR_CODE.test(response?.error || ""))
          return reject(new Error(response.error))
        resolve(validateExistingBrowserResponse(response, checked.requestId, checked.type))
      } catch (error) { reject(error) }
    })
  })
}

export function nativeHostManifest({ extensionId, hostPath }) {
  if (!/^[a-p]{32}$/.test(extensionId || "")) throw new Error("EXISTING_BROWSER_EXTENSION_ID_INVALID")
  if (typeof hostPath !== "string" || !hostPath) throw new Error("EXISTING_BROWSER_HOST_PATH_INVALID")
  return Object.freeze({
    name: EXISTING_BROWSER_HOST,
    description: "MaxRouter existing-browser bridge",
    path: hostPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`]
  })
}

// ---- Existing-browser runtime (Magpie provider route) ----
//
// Compatible-enough stand-in for BrowserRuntime on the provider
// surface: authorize/models/chatTurn plus mappingRequired,
// arenaCandidate, lastDiscoveryError/noteDiscoveryError,
// cachedCatalogue, pool, closeConversation, dispose and
// reuseConnectedTab. There is one tab in the user's own browser, so
// follow-ups naturally continue that tab's conversation and only
// the new user turn is sent. No cookie is ever read, pasted or
// stored; sign-in and human verification stay manual in that tab.
const IDENTITY_SCOPE = Object.freeze({
  duckai: Object.freeze({ mode: "chat", modality: null, provider: null }),
  gemma: Object.freeze({ mode: "chat", modality: null, provider: null }),
  arena: Object.freeze({ mode: "Chat", modality: "Text", provider: null }),
  // DeepSeek has no model selector: the model value itself is the
  // reviewed DeepThink/Search toggle combination (model-identity
  // rejects any fifth value), mode chat, no modality/provider.
  deepseek: Object.freeze({ mode: "chat", modality: null, provider: null })
})
const codedError = (code, detail = null, extra = {}) => {
  const error = new Error(detail ? `${code}: ${detail}` : code)
  Object.defineProperties(error, Object.fromEntries(
    Object.entries(extra).map(([key, value]) =>
      [key, { value, configurable: true }])))
  return error
}
const clampTimeout = (value, fallback) => {
  const raw = Number.isInteger(value) ? value : fallback
  return Math.min(Math.max(raw, EXISTING_BROWSER_LIMITS.timeoutMsMin),
    EXISTING_BROWSER_LIMITS.timeoutMsMax)
}

export class ExistingBrowserRuntime {
  // sender is a fixture seam for tests (provider plugin options,
  // never config: validateOptions rejects the key, and the provider
  // strips it before config validation). Production always uses
  // sendExistingBrowserCommand over the token-authenticated IPC.
  constructor(siteId, options = {}, sender = undefined) {
    if (!EXISTING_BROWSER_SITES[siteId])
      throw new Error("EXISTING_BROWSER_SITE_INVALID")
    const raw = options && typeof options === "object" && !Array.isArray(options)
      ? options : {}
    const { existingBrowserSender, ...rest } = raw
    validateOptions(rest)
    const injected = sender ?? existingBrowserSender
    if (injected !== undefined && typeof injected !== "function")
      throw new Error("INVALID_BROWSER_OPTIONS: existingBrowserSender must be a function")
    this.siteId = siteId
    this.site = Object.freeze({ id: siteId, ...EXISTING_BROWSER_SITES[siteId] })
    this.options = Object.freeze({ ...rest })
    this.sender = injected ?? sendExistingBrowserCommand
    this.profileId = EXISTING_BROWSER_PROFILE_ID
    this.reuseConnectedTab = true
    this.arenaCandidate = false
    this.disposed = false
    this.catalogue = null
    this.discoveryError = null
    this.poolEntries = new Map()
    this.closedConversations = new Set()
    this.conversationId = `conv-${randomUUID()}`
    this.chain = Promise.resolve()
    // Bug-monitor seam, same shape as BrowserRuntime: null uses the
    // bounded canonical JSONL recorder; tests may inject a sink.
    // Recording never receives prompt/answer/cookie content and
    // never stalls or replaces the chat outcome.
    this.bugMonitor = null
    this.pendingBugRecords = new Set()
  }
  get supported() { return EXISTING_BROWSER_CHAT_SITES.includes(this.siteId) }
  mappingRequired() { return false }
  lastDiscoveryError() {
    return this.discoveryError ? { ...this.discoveryError } : null
  }
  noteDiscoveryError(error) {
    const raw = typeof error === "string" ? error.split(":", 1)[0]
      : String(error?.message || "").split(":", 1)[0]
    const code = ERROR_CODE.test(raw) ? raw : "BROWSER_OPERATION_FAILED"
    this.discoveryError = {
      code, site: this.siteId, operation: "models",
      at: Date.now(), automaticRetry: false
    }
    return this.lastDiscoveryError()
  }
  cachedCatalogue(profile) {
    if (profile !== undefined && profile !== this.profileId) return null
    return this.catalogue ? new Map(this.catalogue) : null
  }
  pool(_profile) { return { entries: this.poolEntries } }
  async closeConversation(profile, conversationId, _agent = "") {
    this.#assertProfile(profile)
    // Local bookkeeping only: the user's own tab is never closed.
    const existed = this.poolEntries.delete(conversationId)
    if (typeof conversationId === "string" && conversationId) {
      this.closedConversations.add(conversationId)
      while (this.closedConversations.size > 1024)
        this.closedConversations.delete(this.closedConversations.values().next().value)
      if (conversationId === this.conversationId)
        this.conversationId = `conv-${randomUUID()}`
    }
    return existed
  }
  async dispose() {
    this.disposed = true
    this.catalogue = null
    this.poolEntries.clear()
    await this.flushBugRecords()
  }
  // Initiate recording synchronously (append order is call order)
  // without awaiting the locked file work, exactly like
  // BrowserRuntime.bugRecord: diagnostics observe the turn, they
  // must never stall it. Pending records flush boundedly on dispose.
  bugRecord(event) {
    const enriched = { ...event, site: event.site ?? this.siteId,
      detail: { ...(event.detail || {}),
        flowKey: validBugFlowKey(event.detail?.flowKey)
          ?? currentBugFlowKey() ?? newBugFlowKey() } }
    let recording
    try {
      recording = typeof this.bugMonitor === "function"
        ? this.bugMonitor(enriched) : recordBugEvent(enriched)
    } catch { return }
    const pending = Promise.resolve(recording).catch(() => {})
    this.pendingBugRecords.add(pending)
    pending.then(() => this.pendingBugRecords.delete(pending))
  }
  async flushBugRecords() {
    if (!this.pendingBugRecords.size) return
    await Promise.race([Promise.allSettled([...this.pendingBugRecords]),
      new Promise((resolve) => setTimeout(resolve, 1_000).unref?.())])
  }
  #assertUsable() {
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (!this.supported)
      throw new Error("EXISTING_BROWSER_SITE_UNSUPPORTED: existing-browser "
        + "model discovery and chat are wired only for Duck.ai, Gemma AI, "
        + "Arena and DeepSeek Chat; this site fails closed and nothing was dispatched")
  }
  #assertProfile(profile) {
    if (profile !== this.profileId) throw new Error("BROWSER_LOGIN_REQUIRED")
  }
  // One tab: serialize authorize/discovery/chat so a discovery can
  // never disturb a turn in flight (or the reverse).
  #enqueue(operation) {
    const run = this.chain.then(operation, operation)
    this.chain = run.then(() => {}, () => {})
    return run
  }
  async #send(command) {
    const checked = validateExistingBrowserCommand(command)
    const response = await this.sender(checked,
      { timeoutMs: existingBrowserIpcTimeoutMs(checked) })
    // The real sender already validated on the wire; validate again
    // here so an injected sender cannot smuggle fields either. A
    // missing requestId echo is filled from the command (correlation
    // on the wire is the sender/native host's job); a mismatched one
    // is refused.
    const validated = validateExistingBrowserResponse(
      response && typeof response === "object" && !Array.isArray(response)
        && response.requestId === undefined
        ? { ...response, requestId: checked.requestId } : response,
      checked.requestId, checked.type)
    if (validated.siteId !== undefined && validated.siteId !== this.siteId)
      throw invalidResponse()
    if (!validated.ok) {
      const code = validated.error
      const detail = code === "BROWSER_LOGIN_REQUIRED"
        ? `sign in manually in the ${this.site.label} tab in your already-open browser, then reconnect; no cookie paste is used in existing-browser mode`
        : code === "BROWSER_CAPTCHA_REQUIRED"
          ? `complete the website check yourself in the ${this.site.label} tab in your already-open browser, then try again; it is never solved automatically`
          : validated.dispatched
            ? "the turn may already have been sent in the website tab; inspect it before sending anything else. It will not be replayed"
            : null
      // Exact dispatch truth from the extension reply: an explicit
      // dispatched:false proves nothing was sent (provider surfaces
      // dispatch_attempted:false, monitor records not-dispatched);
      // an absent flag stays unknown, never guessed either way.
      throw codedError(code, detail,
        validated.dispatched === true
          ? { dispatchAttempted: true, automaticRetry: false }
          : validated.dispatched === false
            ? { dispatchAttempted: false, notDispatched: true,
                automaticRetry: false }
            : {})
    }
    return validated
  }
  #discoverTimeoutMs() { return clampTimeout(this.options.timeoutMs, 30_000) }
  #chatTimeoutMs() {
    return clampTimeout(this.options.turnTimeoutMs ?? this.options.timeoutMs, 120_000)
  }
  // Started+terminal particles under one flowKey, like the
  // isolated runtime; nested inside connect/chat they share that
  // action's flow instead of minting a competing key.
  #bugOperation(base, operation, options = {}) {
    return recordBugOperation(
      async (event) => this.bugRecord(event), base, operation, options)
  }
  async #discover() {
    return this.#bugOperation({ operation: "discovery", stage: "catalogue",
      retry: { dispatched: false } }, () => this.#discoverInner(),
      { resultStage: () => "catalogue-complete",
        resultCounts: (rows) => ({ models: rows?.size ?? 0 }) })
  }
  async #discoverInner() {
    let rows
    try {
      const response = await this.#send({
        type: "discover-models", requestId: randomUUID(),
        siteId: this.siteId, timeoutMs: this.#discoverTimeoutMs()
      })
      rows = new Map()
      const scope = IDENTITY_SCOPE[this.siteId]
      for (const model of response.models) {
        let identity
        try {
          identity = createModelIdentity({ site: this.siteId, ...scope,
            value: model.value, name: model.label })
        } catch { continue }
        const row = Object.freeze({
          id: identity.id,
          name: model.label.trim(),
          value: model.value,
          identity: Object.freeze({
            site: identity.site, mode: identity.mode,
            modality: identity.modality, provider: identity.provider,
            value: identity.value
          }),
          kind: identity.kind
        })
        const existing = rows.get(row.id)
        if (existing && (existing.name !== row.name || existing.value !== row.value))
          throw codedError("BROWSER_CATALOGUE_AMBIGUOUS",
            "the website picker showed duplicate model identities; check the tab, then refresh models")
        rows.set(row.id, row)
      }
      if (!response.models.length)
        throw codedError("BROWSER_CATALOGUE_EMPTY",
          `no selectable models were readable in the ${this.site.label} tab; check it is signed in on the chat page, then refresh models`)
      if (!rows.size)
        throw codedError("BROWSER_CATALOGUE_UNAVAILABLE",
          `no readable model identity in the ${this.site.label} tab; check it is signed in on the chat page, then refresh models`)
    } catch (error) {
      this.noteDiscoveryError(error)
      throw error
    }
    this.catalogue = rows
    this.discoveryError = null
    return new Map(rows)
  }
  async authorize(mode = "browser", _inlineCookies = undefined, bound = null) {
    let discovered = 0
    return this.#bugOperation({ operation: "connect",
      stage: ["browser", "cookies", "google", "cookie-paste"].includes(mode)
        ? `connect-${mode}` : "connect-invalid",
      retry: { dispatched: false } },
    async () => {
    this.#assertUsable()
    if (bound)
      throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser "
        + "mode uses your already-open browser tab and its own session; "
        + "per-account entries belong to the isolated-profile mode")
    if (mode === "cookie-paste" || mode === "cookies")
      throw new Error("EXISTING_BROWSER_COOKIE_PASTE_NOT_USED: existing-browser "
        + "mode never pastes or imports cookies; sign in manually in the "
        + "website tab in your already-open browser instead")
    if (mode !== "browser") throw new Error("INVALID_BROWSER_AUTH_MODE")
    return this.#enqueue(async () => {
      this.#assertUsable()
      const opened = await this.#send({
        type: "open-site", requestId: randomUUID(), siteId: this.siteId
      })
      if (opened.state === "not-open")
        throw new Error("EXISTING_BROWSER_TAB_FAILED: the website tab could "
          + "not be opened in your already-open browser")
      const models = await this.#discover()
      discovered = models.size
      const credential = {
        type: "success",
        access: this.profileId,
        refresh: `browser:${this.siteId}:existing-browser`,
        expires: Date.now() + 10 * 365 * 24 * 3600 * 1000,
        method: "existing-browser"
      }
      // Host flow shape ({url, instructions, method:"auto", callback})
      // carrying the credential fields, so both the host's callback
      // contract and a direct credential read work. The callback
      // resolves the clean credential only.
      return {
        ...credential,
        method: "auto",
        url: this.site.url,
        instructions: `${this.site.label} is open as a tab in your `
          + "already-open Chrome/Edge and "
          + `${models.size} model${models.size === 1 ? "" : "s"} `
          + "were discovered there. Sign-in and any website check stay "
          + "manual in that tab; no cookie paste is used and no cookie "
          + "is read or stored.",
        callback: async () => ({ ...credential })
      }
    })
    }, { resultCounts: () => ({ models: discovered }) })
  }
  async models(profile, signal = undefined, options = {}) {
    try {
      this.#assertUsable()
      this.#assertProfile(profile)
      signal?.throwIfAborted()
    } catch (error) {
      this.bugRecord({ operation: "discovery", stage: "catalogue",
        outcome: "failed", durationMs: 0, error,
        retry: { dispatched: false } })
      throw error
    }
    if (this.catalogue && !options?.forceRefresh)
      return new Map(this.catalogue)
    return this.#enqueue(async () => {
      this.#assertUsable()
      signal?.throwIfAborted()
      if (this.catalogue && !options?.forceRefresh)
        return new Map(this.catalogue)
      return this.#discover()
    })
  }
  #findModel(rows, modelId) {
    if (!rows) return null
    const direct = rows.get(modelId)
    if (direct) return direct
    const byValue = [...rows.values()].filter((row) =>
      row.value === modelId
      || (() => { try { return legacyModelId(row.value) === modelId } catch { return false } })())
    if (byValue.length === 1) return byValue[0]
    const byName = [...rows.values()].filter((row) => row.name === modelId)
    return byName.length === 1 ? byName[0] : null
  }
  async chatTurn(profile, body, signal = undefined, scope = {}) {
    // Canonical bug-monitor particles for this chat, like the
    // isolated runtime: a started event plus exactly one terminal
    // event under one flowKey, with the exact model identity and
    // dispatch truth. The extension owns the in-tab steps, so no
    // composer/dispatch/busy particles are invented here.
    let phase = "validate"
    let resolvedModel = null
    const presentedModel = {
      id: typeof body?.model === "string" ? body.model : null }
    return recordBugOperation(async (event) => {
      const terminalError = event.outcome !== "started" && event.error
      this.bugRecord({
        ...event, site: this.siteId,
        ...(terminalError && phase !== "chat-send"
            && event.retry?.dispatched == null
          ? { retry: { ...event.retry, dispatched: false },
              counts: { ...event.counts, dispatchCount: 0 } }
          : {})
      })
    }, { operation: "chat", stage: "chat-turn", model: presentedModel,
      counts: { messageCount: Array.isArray(body?.messages)
        ? body.messages.length : 0 },
      retry: { dispatched: null } },
    async () => {
    this.#assertUsable()
    this.#assertProfile(profile)
    if (!body || typeof body !== "object" || Array.isArray(body)
      || !Array.isArray(body.messages) || !body.messages.length)
      throw new Error("INVALID_MESSAGES")
    if (typeof body.model !== "string" || !body.model)
      throw new Error("BROWSER_MODEL_REQUIRED")
    const last = body.messages.at(-1)
    if (last?.role !== "user")
      throw new Error("BROWSER_USER_TURN_REQUIRED: the final message must be a user turn")
    let prompt
    if (typeof last.content === "string") prompt = last.content
    else if (Array.isArray(last.content)) {
      const parts = []
      for (const part of last.content) {
        if (part && typeof part === "object"
          && (part.type === "image" || part.type === "image_url"
            || part.type === "file" || part.type === "input_image"))
          throw new Error("BROWSER_TEXT_ONLY")
        if (part && typeof part === "object" && typeof part.text === "string")
          parts.push(part.text)
      }
      prompt = parts.join("\n")
    } else throw new Error("INVALID_MESSAGES")
    if (!prompt.trim())
      throw new Error("BROWSER_USER_TURN_REQUIRED: the final user turn is empty")
    if (prompt.length > EXISTING_BROWSER_LIMITS.promptChars)
      throw new Error("BROWSER_TRANSCRIPT_TOO_LARGE: the user turn exceeds "
        + `${EXISTING_BROWSER_LIMITS.promptChars} characters; shorten it and retry. Nothing was dispatched`)
    const conversationId = scope?.conversationId ?? scope?.key
      ?? body.conversation_id ?? this.conversationId
    if (typeof conversationId !== "string" || !CONVERSATION_KEY.test(conversationId))
      throw new Error("BROWSER_INVALID_CONVERSATION")
    if (this.closedConversations.has(conversationId)
      && conversationId !== this.conversationId)
      throw new Error("BROWSER_CONVERSATION_CLOSED")
    return this.#enqueue(async () => {
      this.#assertUsable()
      signal?.throwIfAborted()
      phase = "discover"
      let row = this.#findModel(this.catalogue, body.model)
      if (!row) row = this.#findModel(await this.#discover(), body.model)
      if (!row) throw new Error("BROWSER_MODEL_UNAVAILABLE")
      const identityScope = IDENTITY_SCOPE[this.siteId]
      resolvedModel = { id: row.id, label: row.name,
        mode: identityScope.mode, modality: identityScope.modality,
        provider: identityScope.provider,
        section: this.siteId === "arena" ? "text" : null }
      signal?.throwIfAborted()
      phase = "chat-send"
      const response = await this.#send({
        type: "chat-turn", requestId: randomUUID(), siteId: this.siteId,
        model: { label: row.name, value: row.value },
        prompt, timeoutMs: this.#chatTimeoutMs()
      })
      const text = response.text.trim()
      if (!text) throw codedError("BROWSER_SITE_ERROR",
        "the website tab returned an empty answer; inspect it before sending again",
        { dispatchAttempted: true, automaticRetry: false })
      this.poolEntries.set(conversationId, {
        id: conversationId, model: body.model,
        lastUsed: Date.now(),
        agent: typeof scope?.agent === "string" ? scope.agent : ""
      })
      return { text, conversationId, toolCall: null }
    })
    }, { resultStage: () => "chat-complete",
      resultCounts: () => ({ dispatchCount: 1 }),
      resultModel: () => resolvedModel ?? presentedModel })
  }
}
