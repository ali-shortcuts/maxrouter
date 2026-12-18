import { chromium } from "playwright-core"
import { setTimeout as delay } from "node:timers/promises"
import { siteById, selectorMap, requireChatMapping, manualGoogleStatus } from "./sites.mjs"
import { navigateSite, navigationFailureCode, navigationFailureMessage, recordedNavigationFailure } from "./navigation.mjs"
import { newProfileId, profilePath, validProfileId, removeProfile } from "./profiles.mjs"
import { assertReady, freshChat, waitForIdle, discoverModels, selectModel, sendChat, transcriptOf, assertAnswerHistory, observeAuthenticatedSession, describeSessionObservation, attachLayoutDiagnostics, attachSnifferDiagnostics, inspectTurnState, captchaError, hasVisibleChallenge } from "./ui.mjs"
import { confirmationPage } from "./confirmation.mjs"
import { createSiteCookieImporter, parseSiteCookies } from "./cookies.mjs"
import { ConversationPool, messageKeys, validConversationKey } from "./conversations.mjs"

import { validateOptions } from "./options.mjs"
import { appendDiagnosticsLog } from "./diagnostics.mjs"
export { validateOptions } from "./options.mjs"

export const MAX_PROFILE_QUEUE = 32
export const MAX_RUNTIME_QUEUE = 64
// Keyless fresh-start probes (host model tests) run on bounded parallel
// tabs in the same isolated context, matching the host's own probe
// parallelism (Magpie semaphore 4). Serializing them on the one
// connected tab meant slow generation burned queued probes' host
// timeouts before dispatch: filled-but-never-sent drafts and round-2
// zero dispatch (owner v0.1.5). Keyed/agent/continuation turns stay
// serial on their conversation tab, preserving memory continuity.
export const MAX_PARALLEL_PROBES = 4
// After the recorded anchor closes, a completed warm probe can appear
// busy for the short interval in which its originating operation clears
// diagnostics/drafts and releases its entry. Wait boundedly for that
// cleanup; never promote or reuse the page while it is busy.
const CONNECTED_PAGE_RECOVERY_WAIT_MS = 5_000
const CONNECTED_PAGE_RECOVERY_POLL_MS = 25
// Gentle dispatch (owner v0.1.6): four tabs dispatching in the same
// instant looks bot-like and Duck.ai answered with a CAPTCHA mid-burst.
// Probe SUBMIT instants are staggered at least this far apart, and a
// challenge seen on any probe tab pauses new dispatches site-wide
// until the human clears it. Timing balance: 6 models, host per-probe
// timeout ~60 s, slow generation ~20 s — dispatches at 0/2/4/6 s,
// completions ~20-26 s, last two dispatch ~22/24 s and finish
// ~44 s, inside the host bound. Capping tabs at 3 instead would push
// the last completion to the 60 s edge under slow generation, so the
// stagger (not a lower cap) carries the gentleness.
export const PROBE_STAGGER_MS = 2000
// Human CAPTCHA window: how long a probe pauses (pre-submit) or keeps
// observing (post-submit) while the owner solves the site's bot check
// in the open plugin browser. Five minutes covers noticing the
// window, solving, and generation landing; expiry fails precise
// BROWSER_CAPTCHA_REQUIRED. Never solved or bypassed automatically.
export const CAPTCHA_WAIT_MS = 300_000
// Gemma can expose its controls before the page's chat handlers are
// hydrated. Its reviewed guest flow needs an approximately 10 s settle
// after a fresh navigation; Playwright's action timeout is only a bound,
// not a delay. Keep this wait local to fresh Gemma model-test tabs.
export const GEMMA_HYDRATION_SETTLE_MS = 10_000

// The host oauth credential carries only a local browser-profile
// reference; it does not expire. An epoch expiry reads as expired in
// host oauth semantics: a host that caches the loader within a round
// but revalidates the stored credential between rounds/turns drops it
// as invalid (owner v0.1.9: round 1 reached 2 models, round 2 zero
// dispatch, dsh agent turn "API key is invalid" AUTH). Far-future
// expiry keeps the profile reference valid across rounds and turns;
// reconnecting replaces it explicitly.
export function credentialExpires() { return Date.now() + 10 * 365 * 24 * 3600 * 1000 }

// Fresh-start probe signal that ignores a host per-probe TIMEOUT abort
// (dispatch-after-timeout, owner v0.1.5) while still honouring a user
// cancel. Applied to the whole probe preparation, not only after
// fill: a timeout landing while the probe was queued for a lane slot
// or still navigating/selecting dropped it before dispatch, so later
// model-test rounds sent nothing to the site at all (owner v0.1.11
// rounds 4-5) while filled probes dispatched. One rule for every
// stage: timeout never drops a fresh-start probe; cancel always does.
export function timeoutIgnoringSignal(signal) {
  if (!signal) return signal
  const controller = new AbortController()
  const forward = () => { if (signal.reason?.name !== "TimeoutError") controller.abort(signal.reason) }
  if (signal.aborted) forward()
  else signal.addEventListener("abort", forward, { once: true })
  return controller.signal
}

export function profileOf(auth, siteId) {
  if (auth?.type !== "oauth" || auth.refresh !== `browser:${siteId}` || !validProfileId(auth.access)) return null
  return auth.access
}

// Browser UI is the only upstream transport. Explicit cookie import only seeds
// that isolated browser; it never creates an HTTP request client or exports tokens.
//
// Coordination state is shared per site across every BrowserRuntime
// instance in this process. A host may instantiate the plugin again per
// request or per model test; with per-instance queues those instances
// drove the one connected tab concurrently (picker open/dismiss races
// failed most probes instantly with BROWSER_CATALOGUE_UNAVAILABLE while
// one reached the website — owner report 2026-12-14). Shared queues,
// contexts, catalogues, connected pages and conversation pools make
// concurrent calls from any instance wait for the single connection
// establishment and then proceed sequentially on the one tab. The last
// instance to dispose closes the shared browsers.
const sharedBySite = new Map()
function sharedState(siteId) {
  if (!sharedBySite.has(siteId)) {
    sharedBySite.set(siteId, {
      contexts: new Map(), starting: new Map(), queues: new Map(), queueDepths: new Map(),
      cataloguePages: new Map(), catalogues: new Map(), pools: new Map(),
      connectedPages: new Map(), closedContexts: new Set(), probeLanes: new Map(), challengeGates: new Map(), reconcileChains: new Map(), refs: 0, reaper: null
    })
  }
  return sharedBySite.get(siteId)
}

export class BrowserRuntime {
  constructor(siteId, options = {}) {
    validateOptions(options)
    this.site = siteById(siteId)
    this.selectors = selectorMap(this.site, options.selectors)
    this.options = Object.freeze({ ...options })
    const shared = this.shared = sharedState(siteId)
    shared.refs++
    this.contexts = shared.contexts
    this.starting = shared.starting
    this.queues = shared.queues
    this.queueDepths = shared.queueDepths
    this.pendingOperations = 0
    this.helpers = new Set()
    this.cataloguePages = shared.cataloguePages
    this.catalogues = shared.catalogues
    this.pools = shared.pools
    // These two sites keep the owner's connected tab for keyed/agent/
    // continuation turns; keyless fresh-start probes use bounded
    // parallel tabs in the same isolated window (owner request
    // 2026-12-15: a new tab in the same browser, not a new browser).
    // Never the user's everyday Chrome/profile. Not a saved option.
    this.reuseConnectedTab = ["gemma", "duckai"].includes(siteId)
    this.connectedPages = shared.connectedPages
    this.closedContexts = shared.closedContexts
    this.probeLanes = shared.probeLanes
    this.challengeGates = shared.challengeGates
    this.reconcileChains = shared.reconcileChains
    this.inflight = new Set()
    this.disposed = false
    if (!shared.reaper) {
      shared.reaper = setInterval(() => {
        for (const [profile, pool] of shared.pools) {
          const previous = shared.queues.get(profile) || Promise.resolve()
          const current = previous.catch(() => {}).then(() => pool.sweep())
          shared.queues.set(profile, current)
          current.then(() => { if (shared.queues.get(profile) === current) shared.queues.delete(profile) },
            () => { if (shared.queues.get(profile) === current) shared.queues.delete(profile) })
        }
      }, Math.min(options.conversationIdleMs || 1_200_000, 60_000))
      shared.reaper.unref?.()
    }
  }
  pool(profile) {
    if (!this.pools.has(profile)) this.pools.set(profile, new ConversationPool({ maximum: this.options.maxConversations || 8, idleMs: this.options.conversationIdleMs || 1_200_000, sharedPage: this.reuseConnectedTab }))
    return this.pools.get(profile)
  }
  async context(profile, { create = false } = {}) {
    if (this.contexts.has(profile)) return this.contexts.get(profile)
    if (this.disposed && !this.starting.has(profile)) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (!create && this.reuseConnectedTab && this.closedContexts.has(profile)) throw new Error("BROWSER_SESSION_TAB_CLOSED: reopen the connection explicitly; no browser was restarted")
    if (this.starting.has(profile)) return this.starting.get(profile)
    const opening = (async () => {
      let path
      try { path = await profilePath(this.site.id, profile, { create }) }
      catch { throw new Error("BROWSER_PROFILE_UNAVAILABLE: check local directory permissions; do not share profiles") }
      let context
      try {
        context = await chromium.launchPersistentContext(path, {
          headless: false, chromiumSandbox: true,
          ...(this.options.executablePath ? { executablePath: this.options.executablePath } : { channel: this.options.channel || "chrome" }),
          viewport: null, acceptDownloads: false
        })
      } catch {
        throw new Error("BROWSER_LAUNCH_FAILED: install local Chrome/Edge, check the graphical desktop, or close another process using this profile. Remote/headless Google login is not supported.")
      }
      if (this.shared.refs === 0) { await context.close(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      context.setDefaultTimeout(10_000)
      context.on("close", () => {
        if (this.reuseConnectedTab) this.closedContexts.add(profile)
        if (this.contexts.get(profile) === context) this.contexts.delete(profile)
        this.cataloguePages.delete(profile)
        this.catalogues.delete(profile)
      })
      this.contexts.set(profile, context)
      // An explicit reconnect launched a fresh context for this profile:
      // the stale closed marker must not brick it for the runtime's life.
      this.closedContexts.delete(profile)
      return context
    })().finally(() => this.starting.delete(profile))
    this.starting.set(profile, opening)
    return opening
  }
  async authorize(mode = "browser", inlineCookies) {
    if (!["browser", "cookies", "google", "cookie-paste"].includes(mode)) throw new Error("INVALID_BROWSER_AUTH_MODE")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (this.authorization) {
      if (this.authorization.mode !== mode) throw new Error(`BROWSER_SIGN_IN_IN_PROGRESS: a ${this.authorization.mode} connection is already pending; finish or cancel it before starting a ${mode} connection`)
      // A supplied paste is a credential for a specific account: never drop
      // it silently and complete with the pending flow's earlier session.
      // The paste is neither retained nor compared; cancel first, then paste.
      if (typeof inlineCookies === "string") throw new Error("BROWSER_SIGN_IN_IN_PROGRESS: a cookie-paste connection is already pending; finish or cancel it before pasting different cookies — the new paste was not applied")
      return this.authorization.opening
    }
    if (mode === "google" && manualGoogleStatus(this.site.id) !== "if-offered") {
      // Duck.ai and G4F offer no Continue with Google button at all: this is
      // the correct fail-closed outcome, not a missing feature. Name the site
      // and its two real methods so the caller never guesses a Google button.
      const reason = this.site.id === "duckai"
        ? "Duck.ai does not offer Continue with Google; use guest access or paste own site cookies instead"
        : this.site.id === "g4f"
          ? "G4F Chat does not offer Continue with Google; use guest access or paste own site cookies instead"
          : "Google sign-in is not available in the reviewed website UI"
      throw new Error(`BROWSER_GOOGLE_NOT_AVAILABLE: ${reason}. No fallback was started.`)
    }
    // Fail fast for the two auth paths when the chat map is missing.
    // The browser/guest path keeps its setup-only launch for inspection, and
    // the cookie-paste host path already opens no browser and no profile
    // until a valid paste is accepted; Google and cookie-file paths must
    // never create a profile and launch a browser for a connection that
    // cannot confirm (Gaps G2, G4). No profile is created on this throw.
    if (mode === "google" || mode === "cookies") {
      try { requireChatMapping(this.selectors) } catch {
        throw new Error("BROWSER_MAPPING_REQUIRED: this path cannot confirm a connection until a reviewed chat map is implemented; no browser was opened and no profile was created; see docs/BROWSER-MAPPING.md")
      }
    }
    // Inline cookie paste (owner rule): when the host passes the pasted
    // export with the call, the whole export is validated BEFORE any
    // browser launch or profile creation. Invalid text throws here with
    // no pending setup, no helper server and no browser. A host that
    // passes nothing keeps the loopback helper-page flow below.
    const inline = mode === "cookie-paste" && typeof inlineCookies === "string"
    if (inline) parseSiteCookies(inlineCookies, this.site)
    const opening = mode === "cookie-paste"
      ? inline ? this.#authorizeInlineCookiePaste(inlineCookies) : this.#authorizeCookiePaste()
      : this.#authorizeFresh(mode)
    const pending = this.authorization = { mode, opening }
    const release = () => { if (this.authorization === pending) this.authorization = null }
    // Retain the same flow until its callback settles, including startup and
    // failure cleanup. Repeated host clicks must not create more Chrome setups.
    opening.then((flow) => flow.callback().then(release, release), release).catch(release)
    return opening
  }
  async #authorizeCookiePaste() {
    let mappingRequired = false
    try { requireChatMapping(this.selectors) } catch { mappingRequired = true }
    const profile = newProfileId()
    let context, helper, attempted = false, finished = false
    const browserClosed = () => helper?.cancel()
    const cleanup = async () => {
      if (context) {
        context.off?.("close", browserClosed)
        await context.close().catch(() => {})
      }
      this.cataloguePages.delete(profile)
      this.catalogues.delete(profile)
      await removeProfile(this.site.id, profile).catch(() => {})
    }
    helper = await confirmationPage({
      label: this.site.label, mappingRequired, pasteCookies: true, cookieFirst: mappingRequired,
      importCookies: async (text) => {
        if (attempted) throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
        // Validate the entire bounded own-site export before starting Chrome.
        // Invalid text may be corrected; launch/mutation is a single attempt.
        parseSiteCookies(text, this.site)
        if (finished || this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
        attempted = true
        try {
          context = await this.context(profile, { create: true })
          if (finished || this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
          context.once?.("close", browserClosed)
          const page = context.pages()[0] || await context.newPage()
          await createSiteCookieImporter(context, page, this.site)(text)
          if (finished || this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        } catch (error) {
          if (error?.message === "COOKIE_IMPORT_RESTART_REQUIRED") throw error
          throw new Error("COOKIE_IMPORT_RESTART_REQUIRED")
        }
      },
      validate: async () => {
        if (!context || finished || this.disposed) throw new Error("BROWSER_NOT_READY")
        for (const page of context.pages()) {
          if (new URL(page.url()).origin !== new URL(this.site.url).origin) continue
          // Cookie-first (round 3): while the chat map is missing, a
          // validated paste has established the authenticated session.
          // Observe which generic controls the live page shows so the
          // map CAN be built; this never claims chat works and never
          // installs a selector. Chat still requires a reviewed map.
          if (mappingRequired) {
            try { return { observed: await observeAuthenticatedSession(page) } } catch {}
            continue
          }
          try {
            const models = await discoverModels(page, this.site, this.selectors)
            this.cataloguePages.set(profile, page)
            this.catalogues.set(profile, models)
            return models.size
          } catch {}
        }
        throw new Error("BROWSER_NOT_READY")
      }
    })
    this.helpers.add(helper)
    if (this.disposed) helper.cancel()
    const completed = helper.completion.then(() => {
      finished = true
      // Record which path actually confirmed (Gap G9). The host must
      // never record a guest confirmation as a Google login, or a
      // cookie confirmation as a Google login.
      return { type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: "cookie-paste" }
    }).catch(async (error) => {
      finished = true
      await cleanup()
      throw error
    }).finally(() => {
      context?.off?.("close", browserClosed)
      this.helpers.delete(helper)
    })
    completed.catch(() => {})
    return {
      url: helper.url, method: "auto",
      instructions: mappingRequired
        ? "Cookie entry is step 1 for this site: paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser on the authenticated site so the map can be observed. Confirming reports what the live page shows; it does not connect chat. Chat stays unavailable until a reviewed map exists. This method never clicks Google or falls back to browser login."
        : "Paste your own selected-site cookie into the empty local field (name=value, or the JSON export), never into host credentials or chat. No website browser or Google is opened by selecting this method. Only a valid own-site paste starts the isolated browser; cookies are applied before visiting the fixed website. This method never clicks Google or falls back to browser login. Confirm only after usable chat/models are visible.",
      callback: () => completed
    }
  }
  async #authorizeInlineCookiePaste(text) {
    // No helper server, no helper URL, no browser opened for entry: the
    // host already collected the paste (the method's password prompt) and
    // passed it here. The export was validated in authorize() before any
    // launch; this method applies it once into a fresh profile and runs
    // the same validate/observe logic as the helper path's validate().
    let mappingRequired = false
    try { requireChatMapping(this.selectors) } catch { mappingRequired = true }
    const profile = newProfileId()
    let context
    const cleanup = async () => {
      if (context) await context.close().catch(() => {})
      this.cataloguePages.delete(profile)
      this.catalogues.delete(profile)
      await removeProfile(this.site.id, profile).catch(() => {})
    }
    // A single shared promise: the pending-setup wrapper's immediate
    // callback call and the host's Finish call await the same one
    // attempt. One mutation only, one profile, no second import. The
    // work starts here, after validation in authorize(); the flow is
    // returned at once, so the host's authorize call is not held by it.
    const completed = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      try {
        context = await this.context(profile, { create: true })
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
        const page = context.pages()[0] || await context.newPage()
        await createSiteCookieImporter(context, page, this.site)(text)
        if (this.disposed) { await cleanup(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      } catch (error) {
        await cleanup()
        if (error?.message === "COOKIE_IMPORT_RESTART_REQUIRED") {
          const access = navigationFailureMessage(error.browserAccessCode)
          throw new Error(`${access ? `${access} ` : ""}Cookie import could not finish safely. Cancel and start a new connection with a fresh profile; no second import can be applied to this profile.`)
        }
        throw error
      }
      // Same validate/observe logic as the helper path's validate().
      for (const candidate of context.pages()) {
        if (new URL(candidate.url()).origin !== new URL(this.site.url).origin) continue
        if (mappingRequired) {
          try {
            const observed = await observeAuthenticatedSession(candidate)
            // Cookie-first: the session is established but chat still
            // requires a reviewed map. Report the observation directly
            // and never finish as a connection. There is no helper page
            // to keep the session open for inspection, so the fresh
            // profile is removed after the observation is captured.
            await cleanup()
            return { type: "failed", error: `BROWSER_MAPPING_REQUIRED: Cookie session established, but chat is unavailable until a reviewed chat map is configured. ${describeSessionObservation(observed)} No chat was sent.` }
          } catch {}
          continue
        }
        try {
          const models = await discoverModels(candidate, this.site, this.selectors)
          this.cataloguePages.set(profile, candidate)
          this.catalogues.set(profile, models)
          return { type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: "cookie-paste" }
        } catch {}
      }
      await cleanup()
      throw new Error("BROWSER_NOT_READY")
    })()
    completed.catch(() => {})
    return {
      // Empty URL: Magpie opens no browser for a sign-in with no page
      // (its openError is a no-op without a URL) and its waiting box
      // shows these instructions instead of a link line. The host's
      // Finish call invokes this callback and completes the sign-in.
      url: "", method: "auto",
      instructions: mappingRequired
        ? "Cookie entry is step 1 for this site: applying your pasted cookies in the plugin's isolated browser so the authenticated page can be observed. The chat map is still missing, so this reports what the live page shows and does not connect chat; no chat is sent. No helper page was opened and no browser link is needed."
        : "Applying your pasted cookies in the plugin's isolated browser and discovering models. No helper page was opened and no browser link is needed; this sign-in finishes on its own.",
      callback: () => completed
    }
  }
  async #authorizeFresh(mode) {
    // A missing chat map must not prevent the owner from opening the site.
    // It still blocks confirmation: browser access is not a working chat bridge.
    let mappingRequired = false
    try { requireChatMapping(this.selectors) } catch { mappingRequired = true }
    const profile = newProfileId()
    let context
    try { context = await this.context(profile, { create: true }) }
    catch (error) {
      // Only this new, never-connected profile may be removed on a launch
      // failure. A failed reopen of an existing account must keep its data.
      await removeProfile(this.site.id, profile).catch(() => {})
      throw error
    }
    try {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      const page = context.pages()[0] || await context.newPage()
      // Cookie mode imports before navigating the provider; no pre-import
      // anonymous session is silently combined with the supplied session.
      if (mode !== "cookies") await navigateSite(page, this.site)
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      const helper = await confirmationPage({
        label: this.site.label, mappingRequired, guestOnly: this.site.id === "duckai", manualGoogle: mode === "google",
        ...(mode === "cookies" ? { importCookies: createSiteCookieImporter(context, page, this.site) } : {}),
        validate: async () => {
          for (const candidate of context.pages()) {
            if (new URL(this.site.url).origin !== new URL(candidate.url()).origin) continue
            try {
              const models = await discoverModels(candidate, this.site, this.selectors)
              this.cataloguePages.set(profile, candidate)
              this.catalogues.set(profile, models)
              return models.size
            } catch {}
          }
          throw new Error("BROWSER_NOT_READY")
        }
      })
      if (this.disposed) { helper.cancel(); throw new Error("BROWSER_RUNTIME_CLOSED") }
      const browserClosed = () => helper.cancel()
      context.once?.("close", browserClosed)
      // Closing the last website window is cancellation, not a reusable
      // pending setup pointing at a dead context. Cover closure during helper
      // startup too, before the close listener could be attached.
      if (!context.pages().length) helper.cancel()
      this.helpers.add(helper)
      const completed = helper.completion.then(() => ({
        // Record which path actually confirmed (Gap G9).
        type: "success", access: profile, refresh: `browser:${this.site.id}`, expires: credentialExpires(), method: mode
      })).catch(async (error) => {
        await context.close().catch(() => {})
        this.cataloguePages.delete(profile)
        this.catalogues.delete(profile)
        await removeProfile(this.site.id, profile).catch(() => {})
        throw error
      }).finally(() => {
        context.off?.("close", browserClosed)
        this.helpers.delete(helper)
      })
      completed.catch(() => {})
      return {
        url: helper.url, method: "auto",
        instructions: (mode === "google" ? "Manual Google sign-in: open the website's Google option yourself, only if offered, and complete sign-in manually in the isolated website browser. The plugin never clicks Google, handles Google tokens or imports cookies for this method. If the website does not offer Google, cancel rather than using a different method silently. Confirmation checks usable chat/models, not Google identity. " : "") + (mappingRequired
          ? "Chat integration is not configured for this site. This is setup/inspection only, not a Google sign-in error. Confirmation and cookie import are unavailable until a reviewed chat map is implemented. Do not extract cookies, select a file or repeat sign-in to repair this missing map. Cancel this setup; see docs/BROWSER-MAPPING.md."
          : mode === "cookies"
            ? "Select your own site's JSON cookie file on the local helper page. The fresh website browser may stay blank until import. It is imported only into that separate browser, never into host credentials or an API client. Check the website, then confirm to discover models. Never provide Google cookies or share this file in chat."
            : mode === "google"
              ? "Keep the local helper open while you complete the website's manual Google sign-in. Open a usable text chat on the original website and return to confirm models. Cancel if Google is unavailable; no sign-in button is clicked automatically and no cookie file is requested."
            : (this.site.id === "duckai" ? "Guest access: no Google sign-in is required. " : "Sign in on the website where required; use its Google option only if offered, or guest access where allowed. ") + "The isolated website browser manages its own session cookies; no cookie extraction or re-import is needed. It is not your personal Chrome profile. Do not sign in to Chrome or enable browser sync. Keep the helper page open and finish website welcome/language/consent screens in the separate window before confirming. Repeated connection clicks reuse this pending setup; use Cancel connection on the helper to abandon it."),
        callback: () => completed
      }
    } catch (error) {
      await context.close().catch(() => {})
      await removeProfile(this.site.id, profile).catch(() => {})
      // Preserve only bounded application codes, never the raw page/browser
      // exception. Access denial/rate limiting is not a Google login failure.
      const access = navigationFailureCode(error)
      if (access) throw new Error(access)
      throw new Error("BROWSER_SIGN_IN_FAILED: check local browser and site access; see the mapping guide")
    }
  }
  async serial(profile, operation, signal) {
    if (!validProfileId(profile)) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    signal?.throwIfAborted()
    const depth = this.queueDepths.get(profile) || 0
    if (depth >= MAX_PROFILE_QUEUE || this.pendingOperations >= MAX_RUNTIME_QUEUE) throw new Error("BROWSER_SESSION_CAPACITY")
    this.queueDepths.set(profile, depth + 1)
    this.pendingOperations++
    const previous = this.queues.get(profile) || Promise.resolve()
    const current = previous.catch(() => {}).then(() => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      signal?.throwIfAborted()
      return operation()
    })
    this.queues.set(profile, current)
    this.inflight.add(current)
    current.then(() => this.inflight.delete(current), () => this.inflight.delete(current))
    const clear = () => {
      this.pendingOperations--
      const remaining = this.queueDepths.get(profile) - 1
      if (remaining) this.queueDepths.set(profile, remaining)
      else this.queueDepths.delete(profile)
      if (this.queues.get(profile) === current) this.queues.delete(profile)
    }
    current.then(clear, clear)
    if (!signal) return current
    let onAbort
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try { return await Promise.race([current, cancelled]) }
    finally { signal.removeEventListener("abort", onAbort) }
  }
  // Caller-visible cancellation race shared by both lanes: the host
  // stops waiting on abort, but the operation itself continues in the
  // background so a dispatched turn is observed and recorded truthfully
  // instead of poisoning later identical probes as uncertain.
  async raceAbort(current, signal) {
    this.inflight.add(current)
    current.then(() => this.inflight.delete(current), () => this.inflight.delete(current))
    if (!signal) return current
    let onAbort
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try { return await Promise.race([current, cancelled]) }
    finally { signal.removeEventListener("abort", onAbort) }
  }
  async parallelProbe(profile, operation, signal, opSignal = signal) {
    if (!validProfileId(profile)) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
    opSignal?.throwIfAborted()
    let lane = this.probeLanes.get(profile)
    if (!lane) { lane = { active: 0, waiters: [] }; this.probeLanes.set(profile, lane) }
    if (lane.active + lane.waiters.length >= MAX_PROFILE_QUEUE) throw new Error("BROWSER_SESSION_CAPACITY")
    if (lane.active >= MAX_PARALLEL_PROBES) {
      await new Promise((resolve, reject) => {
        const waiter = { resolve, reject }
        lane.waiters.push(waiter)
        signal?.addEventListener("abort", () => {
          // Host per-probe timeout must not drop a queued probe: it
          // stays queued, dispatches once when a slot frees, and its
          // completion is recorded (same rule as a filled probe).
          // Only a user cancel removes the waiter.
          if (signal.reason?.name === "TimeoutError" && opSignal !== signal) return
          const index = lane.waiters.indexOf(waiter)
          if (index >= 0) {
            lane.waiters.splice(index, 1)
            const error = signal.reason ?? new DOMException("Aborted", "AbortError")
            if (error instanceof Error && Object.isExtensible(error))
              Object.defineProperties(error, {
                browserStage: { value: "probe-lane-wait", configurable: true },
                ...(this.challengeGates.get(profile)?.pages.size
                  ? { challengeWaiting: { value: true, configurable: true } } : {})
              })
            reject(error)
          }
        }, { once: true })
      })
      // Slot was handed off by the releaser; active already counts us.
    } else lane.active++
    const current = (async () => {
      if (this.disposed) throw new Error("BROWSER_RUNTIME_CLOSED")
      opSignal?.throwIfAborted()
      return operation()
    })()
    const release = () => {
      const waiter = lane.waiters.shift()
      if (waiter) waiter.resolve()
      else lane.active--
      if (!lane.active && !lane.waiters.length) this.probeLanes.delete(profile)
    }
    current.then(release, release)
    return this.raceAbort(current, signal)
  }
  // Site-wide challenge gate + dispatch stagger for parallel probes.
  // A challenge is a site-level signal: while one probe tab waits for
  // the human, new probe dispatches pause instead of piling more
  // bot-like traffic onto the site. The gate chain also serializes
  // submit instants at least PROBE_STAGGER_MS apart. Waiting ignores
  // a host TIMEOUT abort (the probe still dispatches and records,
  // like dispatch-after-timeout); a user cancel stops pre-submit.
  challengeGate(profile) {
    let gate = this.challengeGates.get(profile)
    if (!gate) {
      gate = { pages: new Set(), since: null, lastDispatchAt: 0, chain: Promise.resolve() }
      this.challengeGates.set(profile, gate)
    }
    return gate
  }
  noteChallenge(profile, active, page) {
    const gate = this.challengeGate(profile)
    if (active) {
      if (!gate.pages.size) gate.since = Date.now()
      gate.pages.add(page)
    } else {
      gate.pages.delete(page)
      if (!gate.pages.size) gate.since = null
    }
  }
  async probeDispatchGate(profile, signal) {
    const gate = this.challengeGate(profile)
    const captchaWaitMs = this.options.captchaWaitMs || CAPTCHA_WAIT_MS
    const turn = gate.chain.then(async () => {
      // One shared human window from the challenge's first sighting,
      // not a fresh window per queued probe in the gate chain.
      const deadline = (gate.since ?? Date.now()) + captchaWaitMs
      // Re-validate challenged tabs instead of trusting the note
      // forever: if the owning probe already failed at its bound and
      // the human solves the challenge afterwards, nobody calls
      // noteChallenge(false) and a stale gate would leave every later
      // probe filled and waiting at beforeSubmit (owner v0.1.7).
      // A tab is pruned when closed, or when its challenge is gone on
      // two consecutive checks (one clear read can be a remount).
      const clearReads = new Map()
      let lastRecheck = 0
      let confirmedActive = true
      for (;;) {
        if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw signal.reason
        for (const challenged of gate.pages) if (challenged.isClosed()) gate.pages.delete(challenged)
        if (gate.pages.size && Date.now() - lastRecheck >= 500) {
          lastRecheck = Date.now()
          confirmedActive = false
          for (const challenged of [...gate.pages]) {
            if (await hasVisibleChallenge(challenged).catch(() => true)) {
              confirmedActive = true
              clearReads.delete(challenged)
            } else if ((clearReads.get(challenged) || 0) + 1 >= 2) { gate.pages.delete(challenged); clearReads.delete(challenged) }
            else clearReads.set(challenged, (clearReads.get(challenged) || 0) + 1)
          }
          if (!gate.pages.size) gate.since = null
        }
        const staggerWait = gate.lastDispatchAt + PROBE_STAGGER_MS - Date.now()
        if (!gate.pages.size && staggerWait <= 0) break
        // Deadline expiry fails precise only while a challenge is
        // confirmed present on the latest recheck. A stale note whose
        // challenge already cleared must prune and release, not throw
        // on the first waiter that arrives after the old deadline.
        if (gate.pages.size && confirmedActive && Date.now() >= deadline) throw captchaError()
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(10, staggerWait))))
      }
      gate.lastDispatchAt = Date.now()
    })
    // A failed gate turn (cancel/CAPTCHA bound) must not poison the chain.
    gate.chain = turn.catch(() => {})
    return turn
  }
  // Uncertain-turn reconciliation for keyless fresh-start probes.
  // Evidence from the originating tab decides, never a guess:
  // - answer landed (count grew, idle, stable text): record completion
  //   (clears the uncertain mark); serve it only to the same model.
  // - exact draft still in the composer, no answer, idle: dispatch
  //   provably never happened (challenge blocked pre-submit); clear
  //   the mark and let the probe dispatch fresh.
  // - anything else (tab gone, still generating past the bound,
  //   composer empty with no answer): no evidence either way, the
  //   uncertain refusal stands and nothing is replayed.
  // Returns { text, conversationId, cached: true } when the landed
  // answer serves this probe, null when the caller should proceed
  // with a fresh dispatch, and throws BROWSER_TURN_UNCERTAIN when the
  // refusal stands. Keyed/continuation semantics never reach here.
  async reconcileUncertain(profile, identity, prompt, signal) {
    // Serialize reconciliation per profile: identical probes share one
    // uncertain fingerprint, and concurrent reconcilers raced — the
    // winner recorded the landed answer while losers saw the entry
    // already completed, matched neither evidence branch, and died
    // TURN_UNCERTAIN at the bound (round-2 partial failure). Queued
    // reconcilers re-read the record after the winner clears it.
    const previous = this.reconcileChains.get(profile) || Promise.resolve()
    const current = previous.catch(() => {}).then(() => this.reconcileUncertainOnce(profile, identity, prompt, signal))
    this.reconcileChains.set(profile, current.catch(() => {}))
    return current
  }
  async reconcileUncertainOnce(profile, identity, prompt, signal) {
    const pool = this.pool(profile)
    const deadline = Date.now() + Math.min(this.options.timeoutMs || 120_000, 30_000)
    // No uncertain mark yet, but the identical probe is still
    // generating in the background (host timed out round 1, plugin
    // still observing — the slow default-model shape): wait bounded
    // for it to settle instead of refusing this round instantly.
    // A landed answer serves this exact probe (same transcript, same
    // model, recorded completion); a discarded entry means nothing
    // dispatched and the caller proceeds fresh; an uncertain mark
    // appearing meanwhile falls through to the evidence logic below;
    // still generating at the bound keeps the precise refusal and
    // nothing is replayed.
    if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) {
      const inFlight = pool.inFlightEntry(identity.keys, identity.agent, identity.model)
      if (inFlight) {
        while (inFlight.busy) {
          if (Date.now() >= deadline || signal?.aborted) throw new Error("BROWSER_TURN_UNCERTAIN")
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        if (!pool.entries.has(inFlight.id)) return null
        if (inFlight.answers > 0 && inFlight.answer
          && inFlight.request.length === identity.keys.length
          && inFlight.request.every((key, index) => key === identity.keys[index])) {
          return { text: inFlight.answer, conversationId: inFlight.id, cached: true }
        }
        if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) return null
      } else return null
    }
    const record = pool.uncertainRecord(identity.keys, identity.agent, identity.model)
    if (!record) return null
    const entry = record.entryId ? pool.entries.get(record.entryId) : null
    // Every refusal carries the sniffer snapshot from the originating
    // tab: an uncertain probe that silently never dispatches again
    // (owner Luna zero-dispatch, rounds 5-6 zero) must name its
    // ans/busy/err counts in the banner and diagnostics log.
    const uncertainError = async () => {
      const error = new Error("BROWSER_TURN_UNCERTAIN")
      if (entry && !entry.page.isClosed())
        await attachSnifferDiagnostics(error, entry.page, this.selectors,
          { stage: "reconcile-uncertain" }).catch(() => {})
      return error
    }
    if (!entry || entry.page.isClosed())
      throw await uncertainError()
    // The originating turn may still be under background observation
    // (host timed out, plugin still watching): wait bounded for it to
    // settle instead of refusing round 2 instantly. Its completion
    // clears the mark; expiry keeps the precise refusal.
    while (entry.busy) {
      if (Date.now() >= deadline || signal?.aborted) throw await uncertainError()
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (!pool.uncertainRecord(identity.keys, identity.agent, identity.model)) return null
      if (entry.page.isClosed()) throw await uncertainError()
    }
    // Evidence loop. Terminal evidence decides quickly; only a live
    // generation or an active challenge justifies waiting. A stable
    // terminal state with no deciding evidence fails fast precise
    // instead of holding the reconcile chain (and every later round)
    // for the full bound while the host timeout masks the cause —
    // that chain wedge is how rounds degrade to silent zero dispatch.
    let stableSince = null, stableKey = null
    for (;;) {
      const state = await inspectTurnState(entry.page, this.selectors)
      if (!state) throw await uncertainError()
      const landed = state.answers >= entry.answers + 1 && state.lastAnswer && !state.challenge
      if (landed && !state.busy) {
        // Require the landed text to hold across a second read so a
        // still-streaming partial is never recorded as the answer.
        // Count may exceed entry.answers + 1 when a thinking panel
        // also matches the assistant selector; the last answer is
        // still the landed turn's text.
        await new Promise((resolve) => setTimeout(resolve, 400))
        const confirm = await inspectTurnState(entry.page, this.selectors)
        if (confirm && confirm.answers === state.answers && !confirm.busy
          && confirm.lastAnswer === state.lastAnswer) {
          pool.complete(entry, record.keys, state.lastAnswer)
          entry.answers = state.answers
          pool.releaseWarm(entry.page)
          if (record.model === identity.model)
            return { text: state.lastAnswer, conversationId: entry.id, cached: true }
          return null
        }
      } else if (state.answers === entry.answers && !state.busy && !state.challenge
        && state.composerValue !== null
        && state.composerValue.replace(/\r\n?/g, "\n").replace(/\s+$/, "")
          === prompt.replace(/\r\n?/g, "\n").replace(/\s+$/, "")) {
        pool.clearUncertain(identity.keys, identity.agent, identity.model)
        // The entry never became a website conversation; drop it and
        // keep its tab warm for the fresh dispatch.
        pool.entries.delete(entry.id)
        pool.releaseWarm(entry.page)
        return null
      } else if (!state.busy && !state.challenge && state.errors > 0
        && state.answers === entry.answers) {
        // Site refused the submitted turn (rate-limit/error alert, no
        // answer): terminal evidence, not an uncertain success. Clear
        // the mark so an explicit retest can dispatch fresh instead
        // of poisoning every later round for this model.
        pool.clearUncertain(identity.keys, identity.agent, identity.model)
        pool.entries.delete(entry.id)
        pool.releaseWarm(entry.page)
        return null
      }
      if (Date.now() >= deadline || signal?.aborted) throw await uncertainError()
      const key = `${state.answers}|${state.busy}|${state.challenge}|${state.errors}|${state.lastAnswer}|${state.composerValue === null ? "null" : state.composerValue ? "filled" : "empty"}`
      if (key !== stableKey) { stableKey = key; stableSince = Date.now() }
      // Busy-stuck landed answer: text stable across reads spanning
      // 12 s with the composer cleared is completion evidence even if
      // the busy marker never detaches. Shorter windows return
      // still-streaming partials as answers (slow generation holds a
      // partial stable for its whole run), so the window must exceed
      // streaming chunk cadence; the 30 s reconcile deadline bounds it.
      if (landed && state.busy && Date.now() - stableSince >= 12_000
        && !(state.composerValue || "").trim()) {
        pool.complete(entry, record.keys, state.lastAnswer)
        entry.answers = state.answers
        pool.releaseWarm(entry.page)
        if (record.model === identity.model)
          return { text: state.lastAnswer, conversationId: entry.id, cached: true }
        return null
      }
      if (!state.busy && !state.challenge && Date.now() - stableSince >= 2000)
        throw await uncertainError()
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  async models(profile, signal) { return this.serial(profile, () => this.readModels(profile, signal), signal) }
  // Catalogue for a chat turn: reuse the last live discovery for this
  // profile instead of opening the model picker twice per probe
  // (readModels before New Chat, discoverModels after it, plus
  // selectModel and the send-time preserve check). That overhead is
  // what queued host model tests (4 concurrent, 20-60 s each) died on
  // before reaching the website. Identity is still verified exactly
  // by selectModel against the live picker before any submit; a
  // cached model that vanished fails there, invalidates the cache,
  // and the next turn rediscovers. A model absent from the cache
  // forces one fresh discovery, so newly offered models appear.
  async catalogueFor(profile, modelId, signal, { serialDiscovery = false } = {}) {
    const cached = this.catalogues.get(profile)
    if (cached?.has(modelId)) {
      if (this.reuseConnectedTab) await this.connectedPage(profile, signal)
      return cached
    }
    // Parallel probes must not race discovery on the connected tab;
    // a cache miss discovers through the serial lane exactly once.
    return serialDiscovery ? this.serial(profile, () => this.readModels(profile, signal), signal)
      : this.readModels(profile, signal)
  }
  async connectedPage(profile, signal) {
    let page = this.connectedPages.get(profile) || this.cataloguePages.get(profile)
    if (page?.isClosed()) {
      // Prefer a safe same-origin tab the user reopened. Otherwise promote
      // a completed/provably-undispatched warm probe from this same isolated
      // profile. A warm page can remain marked busy for the short interval
      // in which its operation finishes cleanup; wait boundedly for that
      // state to clear rather than failing a concurrent independent probe.
      // Busy, uncertain and navigation-failed pages are never promoted.
      const closedPage = page
      const context = this.contexts.get(profile) ?? page.context?.() ?? null
      const pool = this.pool(profile)
      const origin = new URL(this.site.url).origin
      const sameOrigin = (candidate) => {
        if (candidate.isClosed()) return false
        try { return new URL(candidate.url()).origin === origin } catch { return false }
      }
      const safeCandidate = (candidate) => sameOrigin(candidate)
        && !pool.pageHasUncertain(candidate) && !pool.pageHasBusyEntry(candidate)
        && !recordedNavigationFailure(candidate)
      const deadline = Date.now() + CONNECTED_PAGE_RECOVERY_WAIT_MS
      for (;;) {
        signal?.throwIfAborted()
        // Another request may already have promoted the warm page while we
        // were waiting. Reuse that established anchor, not a second tab.
        const established = this.connectedPages.get(profile) || this.cataloguePages.get(profile)
        if (established && established !== closedPage && safeCandidate(established)) {
          if (!pool.warmPages.has(established) || pool.promoteWarm(established)) {
            page = established
            break
          }
        }
        const pages = context?.pages() || []
        const managed = new Set([...pool.entries.values()].map((entry) => entry.page))
        for (const warm of pool.warmPages.keys()) managed.add(warm)
        const adopted = pages.find((candidate) => !managed.has(candidate) && safeCandidate(candidate))
        if (adopted) {
          pool.detachPage(closedPage)
          this.cataloguePages.set(profile, adopted)
          this.catalogues.delete(profile)
          page = adopted
          break
        }
        const warm = pages.find((candidate) => pool.warmPages.has(candidate) && safeCandidate(candidate))
        if (warm && pool.promoteWarm(warm)) {
          page = warm
          this.cataloguePages.set(profile, page)
          break
        }
        const busyWarmExists = pages.some((candidate) => pool.warmPages.has(candidate)
          && sameOrigin(candidate) && !pool.pageHasUncertain(candidate)
          && !recordedNavigationFailure(candidate) && pool.pageHasBusyEntry(candidate))
        if (!busyWarmExists || Date.now() >= deadline)
          throw new Error("BROWSER_SESSION_TAB_CLOSED: the connected website tab was closed; no safe existing tab was available; no new tab was opened")
        await delay(CONNECTED_PAGE_RECOVERY_POLL_MS, undefined, { signal })
      }
    }
    if (!page) {
      const context = await this.context(profile)
      const pages = context.pages().filter((candidate) => !candidate.isClosed())
      // Never navigate away a tab the user is using (e.g. a manual Google
      // sign-in): only reuse a tab already on the site origin or blank.
      page = pages.find((candidate) => new URL(candidate.url()).origin === new URL(this.site.url).origin)
        || pages.find((candidate) => candidate.url() === "about:blank")
      if (!page) throw new Error(pages.length
        ? "BROWSER_NOT_READY: finish signing in on the website tab, then retry; no tab was navigated away"
        : "BROWSER_SESSION_TAB_CLOSED: no existing website tab; no new tab was opened")
      this.connectedPages.set(profile, page)
      // Only initial profile reopening may need navigation on its existing
      // blank tab. Once selected, never reload it for a chat/model probe.
      if (new URL(page.url()).origin !== new URL(this.site.url).origin) await navigateSite(page, this.site)
    }
    this.connectedPages.set(profile, page)
    return page
  }
  async readModels(profile, signal) {
    signal?.throwIfAborted()
    let page
    // A recorded 403/429 on the connected tab is a retained stop: never
    // reload it as a model probe. The user reconnects explicitly.
    if (this.reuseConnectedTab) page = await this.connectedPage(profile, signal)
    else {
      const context = await this.context(profile)
      page = this.cataloguePages.get(profile)
      if (!page || page.isClosed()) {
        const managed = new Set([...this.pool(profile).entries.values()].map((entry) => entry.page))
        // Only reuse an unmanaged tab already on the site origin or blank;
        // never navigate away a manual sign-in or other user tab.
        page = context.pages().find((candidate) => !managed.has(candidate)
          && (new URL(candidate.url()).origin === new URL(this.site.url).origin || candidate.url() === "about:blank"))
          || await context.newPage()
        if (new URL(page.url()).origin !== new URL(this.site.url).origin) await navigateSite(page, this.site)
      } else if (recordedNavigationFailure(page)) {
        // Explicit user-initiated discovery after an earlier 403/429: one
        // fresh navigation of the plugin-owned catalogue page, so a
        // recovered site is usable again instead of failing forever on
        // the recorded code. This is not an automatic retry loop.
        await navigateSite(page, this.site)
      }
    }
    this.cataloguePages.set(profile, page)
    signal?.throwIfAborted()
    let models
    try {
      models = await discoverModels(page, this.site, this.selectors, { signal })
    } catch (error) {
      // Existing-conversation page is a valid starting state, not a
      // layout change: after an answer, Duck.ai's conversation page
      // has a Reply composer and no visible model picker, so strict
      // discovery there failed every later model test instantly with
      // BROWSER_LAYOUT_CHANGED and zero sends (owner screenshots
      // 2026-12-14). When the tab demonstrably holds a conversation
      // (assistant answers visible), go to a fresh chat first and
      // discover on the fresh page; layout-changed then only fires
      // when the fresh page itself does not match the map. An empty
      // page that does not match still fails closed unchanged.
      const answers = this.reuseConnectedTab && this.selectors.assistant
        ? await page.locator(this.selectors.assistant).filter({ visible: true }).count().catch(() => 0)
        : 0
      if (!String(error?.message || "").startsWith("BROWSER_LAYOUT_CHANGED") || !answers) throw error
      signal?.throwIfAborted()
      await waitForIdle(page, this.selectors.busy, { signal })
      signal?.throwIfAborted()
      this.pool(profile).detachPage(page)
      await freshChat(page, this.site, this.selectors, { signal })
      models = await discoverModels(page, this.site, this.selectors, { signal })
    }
    this.catalogues.set(profile, models)
    return models
  }
  async chat(profile, request, signal) { return (await this.chatTurn(profile, request, signal)).text }

  // Sniffer evidence sink: append the sanitized structural snapshot
  // to the bounded local diagnostics log (docs/DIAGNOSTICS.md).
  // Best-effort only; a log failure never replaces the real error.
  // Sanitized runtime state counts: the sniffer evidence for a wedge
  // that never reaches a page (lane queue behind a challenge gate,
  // pool/uncertain growth). Counts only, never identifiers.
  stateCounts(profile) {
    const pool = this.pools.get(profile)
    const lane = this.probeLanes.get(profile)
    const context = this.contexts.get(profile)
    return {
      laneActive: lane?.active || 0,
      laneWaiters: lane?.waiters.length || 0,
      gatePages: this.challengeGates.get(profile)?.pages.size || 0,
      entries: pool?.entries.size || 0,
      warmPages: pool?.warmPages.size || 0,
      uncertain: pool?.uncertain.size || 0,
      pages: context ? context.pages().filter((page) => !page.isClosed()).length : 0,
      queueDepth: this.queueDepths.get(profile) || 0
    }
  }
  attachStateDiagnostics(error, profile) {
    if (!(error instanceof Error) || !Object.isExtensible(error) || error.stateDetail) return error
    let state
    try { state = this.stateCounts(profile) } catch { return error }
    Object.defineProperties(error, {
      snifferState: { value: state, configurable: true },
      stateDetail: { value: `state=lane${state.laneActive}/${state.laneWaiters},gate${state.gatePages},entries${state.entries},warm${state.warmPages},uncertain${state.uncertain},pages${state.pages}`, configurable: true }
    })
    return error
  }
  async recordDiagnostics(error, profile) {
    if (!(error instanceof Error) || error.diagnosticsRecorded) return
    if (profile) this.attachStateDiagnostics(error, profile)
    const snapshot = error.snifferSnapshot
      ? { ...error.snifferSnapshot, state: error.snifferState }
      : error.snifferState ? {
          stage: error.browserStage || null,
          code: error.name === "TimeoutError" || error.name === "AbortError"
            ? "BROWSER_CANCELLED" : String(error.message || "").split(":", 1)[0] || null,
          challenge: !!error.challengeWaiting || (error.snifferState.gatePages > 0),
          state: error.snifferState
        } : null
    if (!snapshot) return
    Object.defineProperties(error, { diagnosticsRecorded: { value: true, configurable: true } })
    await appendDiagnosticsLog(this.site.id, snapshot).catch(() => {})
  }
  async chatTurn(profile, request, signal, scope = {}) {
    // If a host includes optional MCP/function schemas on a text-only
    // request, ignore them when tool selection is absent, automatic or none;
    // this compatibility behavior is fixture-tested, not evidence of the
    // request shape emitted by any particular installed agent. The website
    // stays text-only: a required native call or tool-role history (rejected
    // by transcriptOf below) fails closed before browser dispatch.
    const nativeToolChoice = [request.tool_choice, request.function_call]
      .some((choice) => choice !== undefined && choice !== null && choice !== "auto" && choice !== "none")
    if (nativeToolChoice) throw new Error("BROWSER_TEXT_ONLY: required native tool calls are not supported")
    // A single user turn needs no transcript wrapper: there are no
    // roles to preserve, and wrapping a host probe's "hi" in a
    // transcript instruction makes the default reasoning model think
    // about the wrapper instead of answering like the owner's manual
    // request (sidebar titles proved the wrapper was what reached
    // the site). Multi-message requests keep the exact transcript.
    // transcriptOf still validates shape/size first either way.
    const wrapped = transcriptOf(request.messages)
    const prompt = request.messages.length === 1 && request.messages[0].role === "user"
      ? (typeof request.messages[0].content === "string"
        ? request.messages[0].content
        : request.messages[0].content.map((part) => part.text).join("\n"))
      : wrapped
    const keys = messageKeys(request.messages)
    if (typeof request.model !== "string") throw new Error("BROWSER_MODEL_REQUIRED")
    if (request.n !== undefined && request.n !== 1) throw new Error("BROWSER_SINGLE_RESPONSE_ONLY")
    // Sampling/token parameters the website UI cannot honor (response_format,
    // temperature, top_p, max_tokens, max_completion_tokens, seed, stop)
    // are ACCEPTED AND IGNORED, never rejected: the site decides sampling
    // and reply length, and every standard AI SDK caller may send them.
    // Magpie's "Test models" always sends max_tokens: 16 on its Chat probe
    // (yetone/magpie internal/provider/test.go tinyBody); rejecting it made
    // every model fail the test with 400 BROWSER_UNSUPPORTED_PARAMETER
    // although discovery worked. Tool calling and multi-response (n) are
    // still rejected above because they change what is sent, not
    // only how the site samples it.
    const identity = { key: scope.key ?? request.conversation_id ?? null, agent: scope.agent ?? "", model: request.model, keys }
    // No assistant history = fresh start (host model-test probes,
    // including retests and rounds reusing one conversation key).
    // See ConversationPool.find: duplicate/closed initial-request
    // guards do not brick fresh starts, exact retries stay cached,
    // continuations keep every guard, and uncertain submissions are
    // still never replayed.
    identity.freshStart = !request.messages.some((message) => message.role === "assistant")
    if (identity.key !== null && !validConversationKey(identity.key) || identity.agent && !/^[a-f0-9]{64}$/.test(identity.agent)) throw new Error("BROWSER_INVALID_CONVERSATION")
    requireChatMapping(this.selectors)
    // Keyless fresh-start = host model-test probe shape. Those run on
    // bounded parallel tabs in the same isolated context; everything
    // with a conversation key, agent scope continuation, or assistant
    // history stays serial so memory continuity is exact.
    const parallel = this.reuseConnectedTab && identity.freshStart && !identity.key
    const opSignal = parallel ? timeoutIgnoringSignal(signal) : signal
    const holder = { stage: parallel ? "probe-lane-wait" : "queued", hostSignal: signal, page: null }
    const operation = async () => {
      const signal = opSignal
      const pool = this.pool(profile)
      await pool.sweep()
      let found
      try {
        found = pool.find(identity)
      } catch (error) {
        // Keyless fresh-start probe refused as uncertain: reconcile
        // against the originating tab's evidence (landed answer /
        // provably-undispatched draft) before refusing the round.
        // No evidence either way keeps the refusal; nothing replays.
        if (!parallel || !String(error?.message || "").startsWith("BROWSER_TURN_UNCERTAIN")) throw error
        let reconciled
        holder.stage = "reconcile-uncertain"
        try {
          reconciled = await this.reconcileUncertain(profile, identity, prompt, signal)
          if (reconciled) return reconciled
          found = pool.find(identity)
        } catch (reconcileError) {
          if (reconcileError instanceof Error && Object.isExtensible(reconcileError))
            Object.defineProperties(reconcileError, { browserStage: { value: "reconcile-uncertain", configurable: true } })
          throw reconcileError
        }
      }
      if (found?.stale) {
        // Host reused its conversation key for a fresh transcript (no
        // assistant history, not extending the old entry): retire the
        // superseded entry and start the new conversation it asked
        // for, instead of bricking every later round on that key.
        await pool.retire(found.stale)
        found = null
      }
      if (found?.cached) return { text: found.entry.answer, conversationId: found.entry.id, cached: true }
      if (!found && !identity.key && request.messages.some((message) => message.role === "assistant")) throw new Error("BROWSER_CONVERSATION_ID_REQUIRED")
      const context = this.reuseConnectedTab ? null : await this.context(profile)
      let entry = found?.entry
      let model, nextPrompt, available
      if (entry) { entry.submitted = false; entry.busy = true }
      let page = entry?.page
      if (!page) {
        if (pool.usedScopes.size >= 1024) throw new Error("BROWSER_SESSION_CAPACITY: conversation-scope limit reached for this runtime; restart the host/plugin to reset it")
        signal?.throwIfAborted()
        holder.stage = "catalogue"
        try {
          available = await this.catalogueFor(profile, request.model, signal, { serialDiscovery: parallel })
        } catch (error) {
          if (error instanceof Error && Object.isExtensible(error))
            Object.defineProperties(error, { browserStage: { value: "catalogue", configurable: true } })
          const diagPage = this.cataloguePages?.get?.(profile) || this.connectedPages?.get?.(profile)
          if (diagPage && !diagPage.isClosed?.())
            await attachLayoutDiagnostics(error, diagPage, this.selectors).catch(() => {})
          await this.recordDiagnostics(error, profile)
          throw error
        }
        if (!available.has(request.model)) throw new Error("BROWSER_MODEL_UNAVAILABLE")
        // Reserve pool capacity BEFORE opening a new tab; never transiently
        // grow unbounded when many distinct host sessions arrive.
        if (!this.reuseConnectedTab && pool.entries.size >= pool.maximum) await pool.retire([...pool.entries.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0])
        if (parallel) {
          // Retained stop first: a closed connected tab is never
          // replaced by a probe tab. Only then take this probe's tab:
          // a warm tab kept from earlier rounds in the same isolated
          // window when one is free (no new-Chrome churn between
          // rounds), otherwise a new tab in that window. A warm tab
          // the user closed is pruned by acquireWarm and replaced
          // in-window.
          const connected = await this.connectedPage(profile, signal)
          page = pool.acquireWarm() || await connected.context().newPage()
        } else page = this.reuseConnectedTab ? await this.connectedPage(profile, signal) : await context.newPage()
      }
      holder.page = page
      const abort = () => { if (!this.reuseConnectedTab) void page.close().catch(() => {}) }
      signal?.addEventListener("abort", abort, { once: true })
      let browserStage = holder.stage = "open-conversation", completedTurn = false
      try {
        signal?.throwIfAborted()
        if (!entry) {
          if (parallel) {
            // Own fresh tab: navigate to the site home (allowlisted,
            // 403/429 preserved) and prove readiness; no New Chat
            // click, no reload of the connected tab, no detach of a
            // serial conversation. sendChat still proves empty chat.
            browserStage = holder.stage = "new-chat"
            signal?.throwIfAborted()
            await navigateSite(page, this.site)
            if (this.site.id === "gemma") {
              browserStage = holder.stage = "gemma-hydration"
              await delay(GEMMA_HYDRATION_SETTLE_MS, undefined, { signal })
            }
          } else if (this.reuseConnectedTab) {
            // Await natural idle between sends: a queued probe must not
            // fail instantly because the previous turn is still
            // finishing on the website, and a live generation is never
            // cleared to run a probe. Bounded; still-busy fails precise.
            browserStage = holder.stage = "await-idle"
            await waitForIdle(page, this.selectors.busy, { signal })
            // A cancelled request must not clear the connected tab.
            signal?.throwIfAborted()
            pool.detachPage(page)
          } else await navigateSite(page, this.site)
          if (!parallel) {
            browserStage = holder.stage = "new-chat"
            signal?.throwIfAborted()
            await freshChat(page, this.site, this.selectors, { signal })
          }
          // The catalogue read before New Chat is reused: New Chat
          // resets the picker selection, not the offered models, and
          // selectModel verifies the exact option live before submit.
          model = available.get(request.model)
          if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
          model = { ...model, labelUnique: [...available.values()].filter((m) => m.name === model.name).length === 1 }
          browserStage = holder.stage = "select-model"
          signal?.throwIfAborted()
          try {
            await selectModel(page, this.selectors, model, { signal })
          } catch (error) {
            if (!String(error?.message || "").startsWith("BROWSER_MODEL_UNAVAILABLE")) throw error
            // Stale cache (model vanished or values changed): one fresh
            // discovery and selection retry, still before any submit.
            this.catalogues.delete(profile)
            browserStage = holder.stage = "conversation-catalogue"
            const models = await discoverModels(page, this.site, this.selectors, { signal })
            this.catalogues.set(profile, models)
            model = models.get(request.model)
            if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE: refresh the model list")
            model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
            browserStage = holder.stage = "select-model"
            signal?.throwIfAborted()
            await selectModel(page, this.selectors, model, { signal })
          }
          entry = await pool.create(page, identity, { ownPage: parallel })
          entry.busy = true
        } else {
          browserStage = holder.stage = "validate-continuation"
          await assertReady(page, this.site, this.selectors, { signal })
          await assertAnswerHistory(page, this.selectors, entry.answerHashes)
          const models = await this.catalogueFor(profile, entry.model, signal)
          model = models.get(entry.model)
          if (!model) throw new Error("BROWSER_MODEL_UNAVAILABLE")
          model = { ...model, labelUnique: [...models.values()].filter((m) => m.name === model.name).length === 1 }
          if (this.selectors.modelSelect && model.value !== null) await selectModel(page, this.selectors, model, { preserveCurrent: true, signal })
          if (this.selectors.modelTrigger && model.value !== null) {
            await selectModel(page, this.selectors, model,
              { preserveCurrent: true, allowAbsentTrigger: entry.answers > 0, signal })
            await assertAnswerHistory(page, this.selectors, entry.answerHashes)
          }
        }
        nextPrompt = found ? transcriptOf([request.messages.at(-1)]) : prompt
        browserStage = holder.stage = "send-and-wait"
        const text = await this.sendTurn(page, {
          prompt: nextPrompt, signal, timeoutMs: this.options.timeoutMs || 120_000,
          // Fresh-start probes: a host per-probe timeout landing after
          // fill still dispatches once and observes to completion
          // (bounded by the turn deadline), recording the turn instead
          // of leaving a filled draft. User cancels still stop.
          dispatchAfterTimeoutAbort: identity.freshStart && !identity.key,
          abortObserveMs: identity.freshStart && !identity.key ? (this.options.timeoutMs || 120_000) : 15_000,
          // CAPTCHA detect-pause-human-resume: probes pause pre-submit
          // and keep observing post-submit for the human window;
          // challenge sightings pause new dispatches site-wide.
          captchaPause: parallel,
          captchaWaitMs: this.options.captchaWaitMs || CAPTCHA_WAIT_MS,
          onChallenge: parallel ? (active) => this.noteChallenge(profile, active, page) : undefined,
          // Gentle dispatch at the submit instant itself: stagger
          // probe submits and pause while any probe tab waits on a
          // human-solved challenge.
          beforeSubmit: parallel ? async () => { holder.stage = "dispatch-gate"; try { await this.probeDispatchGate(profile, signal) } finally { holder.stage = "send-and-wait" } } : undefined,
          expectedAnswers: entry.answers, expectedAnswerHashes: [...entry.answerHashes], expectedModel: model, onSubmit: () => { entry.submitted = true }
        })
        // Record the confirmed answer before honouring a late abort:
        // discarding it would brick the exact retry as uncertain even
        // though the reply was actually received.
        pool.complete(entry, keys, text)
        completedTurn = true
        // Keep the probe tab warm in the window for the next round.
        if (parallel) pool.releaseWarm(page)
        signal?.throwIfAborted()
        return { text, conversationId: entry.id, cached: false }
      } catch (error) {
        // Provably never dispatched (send click + Enter both no-op with
        // the exact draft still in the composer): not an uncertain
        // turn. Un-mark submitted so the draft is cleared, the tab
        // stays warm, and the next probe is not poisoned.
        if (error?.notDispatched && entry) entry.submitted = false
        // Bounded structural diagnostics only; never export page content,
        // selectors, URLs, profile IDs, prompts or raw browser exception text.
        if (error instanceof Error && Object.isExtensible(error)) {
          Object.defineProperties(error, {
            browserStage: { value: browserStage, configurable: true },
            dispatchAttempted: { value: entry?.submitted === true, configurable: true }
          })
        }
        // Inner stage + visible-control counts + viewport, so the host
        // banner identifies the broken control instead of only the
        // outer runtime stage (owner v0.1.4 stage new-chat guesswork).
        if (page && !page.isClosed?.()) {
          await attachLayoutDiagnostics(error, page, this.selectors).catch(() => {})
          await attachSnifferDiagnostics(error, page, this.selectors, { stage: browserStage }).catch(() => {})
        }
        await this.recordDiagnostics(error, profile)
        if (entry && !completedTurn && !entry.submitted && page && !page.isClosed?.()) {
          // Clear only the exact draft we filled before releasing or
          // discarding a warm page; another queued probe must never reuse
          // a tab while this operation is still cleaning its composer.
          await page.locator(this.selectors.composer).filter({ visible: true }).first()
            .evaluate((node, prompt) => {
              const value = node.isContentEditable ? node.innerText : node.value
              if (value === prompt) {
                if (node.isContentEditable) node.innerText = ""
                else { node.value = ""; node.dispatchEvent(new Event("input", { bubbles: true })) }
              }
            }, nextPrompt).catch(() => {})
        }
        if (entry) {
          if (completedTurn) {
            // The answer was confirmed and recorded; a late host abort
            // must not reclassify this completed turn as uncertain or
            // retire the conversation it belongs to.
            if (parallel) pool.releaseWarm(page)
          } else if (entry.submitted) {
            if (parallel) {
              // Keep entry + tab for evidence-based reconciliation on
              // the next identical probe (landed answer after a human
              // CAPTCHA solve, or provably-undispatched draft).
              // Retiring/closing here is what poisoned round 2 with
              // TURN_UNCERTAIN and closed the owner's probe tab.
              pool.markUncertain(keys, { agent: identity.agent, entry, model: identity.model })
            } else {
              pool.markUncertain(keys, { agent: identity.agent })
              await pool.retire(entry)
            }
          } else if (entry.answers === 0) {
            // Unsubmitted probe tab stays warm for the next round,
            // unless it carries a recorded 403/429 retained stop.
            if (parallel && !recordedNavigationFailure(page)) pool.releaseWarm(page)
            await pool.discardUnsubmitted(entry)
          } else if (/^BROWSER_(CONVERSATION_CONFLICT|CHAT_NOT_EMPTY|AMBIGUOUS_RESPONSE)/.test(String(error?.message || ""))) {
            // Proven history mismatch: the tab no longer holds this
            // conversation, so retiring is correct.
            await pool.retire(entry)
          }
          // Otherwise (abort, transient overlay, model/layout hiccup
          // before any dispatch) the established conversation and its
          // DOM history are intact: keep entry and tab so the same
          // continuation can succeed on retry.
        } else if (parallel && page && !page.isClosed?.() && !recordedNavigationFailure(page)) {
          // Failed before entry creation (navigate/select): keep the
          // tab warm instead of closing/reopening between rounds.
          pool.releaseWarm(page)
        } else if (!this.reuseConnectedTab || parallel) await page?.close().catch(() => {})
        throw error
      } finally {
        signal?.removeEventListener("abort", abort)
        if (entry) entry.busy = false
      }
    }
    try {
      return await (parallel ? this.parallelProbe(profile, operation, signal, opSignal)
        : this.serial(profile, operation, signal))
    } catch (error) {
      // Precise banner: a host abort/timeout is BROWSER_CANCELLED with
      // its stage, never a misleading layout/UI-timeout code. The
      // stage holder names where the turn actually was when the host
      // stopped waiting (lane queue, gate wait, send-and-wait), a
      // waiting challenge is named as such, and the sniffer state
      // counts ride the banner + diagnostics log — a bare timeout
      // with no stage is what left owner rounds 4-5 unexplained.
      if (error instanceof Error && Object.isExtensible(error)) {
        Object.defineProperties(error, {
          ...(signal?.aborted ? { hostAborted: { value: true, configurable: true } } : {}),
          ...(!error.browserStage && holder.stage
            ? { browserStage: { value: holder.stage, configurable: true } } : {}),
          ...(this.challengeGates.get(profile)?.pages.size && !error.challengeWaiting
            ? { challengeWaiting: { value: true, configurable: true } } : {})
        })
        // Host timeout during send-and-wait is the one failure shape
        // with no snapshot: the operation keeps observing in the
        // background, so the caller error carried stage+state but
        // never ans/busy counts — slow generation, stuck busy marker
        // and extraction miss were indistinguishable (owner Luna
        // red X, no banner cause). Capture the sanitized structural
        // snapshot read-only from the probe tab at the timeout
        // instant; it rides the banner and the diagnostics log.
        if (signal?.aborted && holder.page && !holder.page.isClosed?.())
          await attachSnifferDiagnostics(error, holder.page, this.selectors,
            { stage: holder.stage, forceCode: "BROWSER_CANCELLED" }).catch(() => {})
        await this.recordDiagnostics(error, profile)
      }
      throw error
    }
  }
  async sendTurn(page, options) {
    return sendChat(page, this.site, this.selectors, options)
  }
  async closeConversation(profile, key, agent = "", signal) {
    return this.serial(profile, () => this.pool(profile).close(key, agent), signal)
  }
  async dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const helper of this.helpers) helper.cancel()
    // Another live instance for this site still owns the shared
    // browsers/queues: disposing this instance must not close the tab
    // its queued probes are waiting on.
    if (--this.shared.refs > 0) {
      await Promise.race([Promise.allSettled([...this.inflight]),
        new Promise((resolve) => setTimeout(resolve, 15_000).unref?.())])
      return
    }
    clearInterval(this.shared.reaper)
    this.shared.reaper = null
    // Let in-flight operations and a pending authorization's cleanup
    // settle before closing contexts, bounded so a long chat cannot hang
    // host shutdown forever.
    const settling = Promise.allSettled([
      ...this.inflight,
      ...(this.authorization ? [this.authorization.opening.then((flow) => flow.callback())] : [])
    ])
    await Promise.race([settling, new Promise((resolve) => setTimeout(resolve, 15_000).unref?.())])
    await Promise.allSettled([...this.starting.values()])
    await Promise.allSettled([...this.pools.values()].flatMap((pool) => [...pool.entries.values()].map((entry) => pool.retire(entry, { force: true }))))
    await Promise.allSettled([...this.contexts.values()].map((context) => context.close()))
    this.contexts.clear()
    this.catalogues.clear()
    this.cataloguePages.clear()
    this.pools.clear()
    this.challengeGates.clear()
    this.connectedPages.clear()
    this.closedContexts.clear()
  }
}
