// Single-browser extension policy (prototype, not yet wired into
// BrowserRuntime). The owner requirement is one browser process:
// MaxRouter opens its tab inside the Chrome/Edge window that is
// already open, never a second browser. The extension is the
// scoped form of that: it may create tabs only on the eight
// MaxRouter site origins, may attach the debugger only to tabs it
// created itself, and may forward only the CDP domains the UI
// driver needs. Cookie/storage/network-body domains are refused
// in code, not merely unused.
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
  const origin = SITE_ORIGINS[site]
  if (!origin || typeof value !== "string") return null
  try {
    const url = new URL(value)
    if (url.origin !== origin || url.username || url.password) return null
    return url.href
  } catch { return null }
}

const ALLOWED_CDP_PREFIXES = Object.freeze([
  "Accessibility.", "DOM.", "Emulation.", "Input.", "Page.", "Runtime."
])

export function allowedCdpMethod(method) {
  return typeof method === "string"
    && ALLOWED_CDP_PREFIXES.some((prefix) => method.startsWith(prefix))
}
