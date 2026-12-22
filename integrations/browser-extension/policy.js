// Single-browser extension policy (prototype, not yet wired into
// BrowserRuntime). The owner requirement is one browser process:
// MaxRouter opens its tab inside the Chrome/Edge window that is
// already open, never a second browser. The extension is the
// scoped form of that: it may create tabs only on the eight
// MaxRouter site origins, may attach the debugger only to tabs it
// created itself, and may forward only the exact CDP methods the UI
// driver needs. Cookie/storage/network-body domains are refused
// in code, not merely unused — and so is Runtime.evaluate /
// callFunctionOn: arbitrary page script could read document.cookie,
// local storage and same-origin responses directly, which would
// make the domain refusal meaningless. Page.navigate is allowed
// only to the owned tab's own site origin.
export const SITE_ORIGINS = Object.freeze({
  duckai: "https://duck.ai",
  g4f: "https://g4f.dev",
  askai: "https://askai.free",
  "t3-chat": "https://t3.chat",
  gemma: "https://gemmaai.online",
  infinall: "https://app.infinall.ai",
  arena: "https://arena.ai",
  deepseek: "https://chat.deepseek.com"
})

export function allowedSiteUrl(site, value) {
  // Own-property lookup only: "constructor"/"__proto__" must not
  // resolve through Object.prototype as a reviewed site.
  const origin = typeof site === "string"
    && Object.hasOwn(SITE_ORIGINS, site) ? SITE_ORIGINS[site] : null
  if (!origin || typeof value !== "string") return null
  try {
    const url = new URL(value)
    if (url.origin !== origin || url.username || url.password) return null
    return url.href
  } catch { return null }
}

// Exact method allowlist, never a domain prefix: a prefix would
// admit every current and future method in the domain, including
// script evaluation and attribute mutation.
const ALLOWED_CDP_METHODS = Object.freeze(new Set([
  "Accessibility.getFullAXTree",
  "DOM.getDocument",
  "DOM.querySelector",
  "DOM.querySelectorAll",
  "DOM.describeNode",
  "DOM.focus",
  "DOM.scrollIntoViewIfNeeded",
  "Emulation.setFocusEmulationEnabled",
  "Input.dispatchMouseEvent",
  "Input.dispatchKeyEvent",
  "Input.insertText",
  "Page.bringToFront",
  "Page.navigate",
  "Page.reload"
]))

export function allowedCdpMethod(method, params = {}, site = null) {
  if (typeof method !== "string" || !ALLOWED_CDP_METHODS.has(method))
    return false
  if (!params || typeof params !== "object" || Array.isArray(params))
    return false
  // Navigation stays on the owned tab's own reviewed origin; a
  // navigate to any other URL (or with no site context to check
  // against) is refused.
  if (method === "Page.navigate")
    return allowedSiteUrl(site, params.url) !== null
  return true
}
