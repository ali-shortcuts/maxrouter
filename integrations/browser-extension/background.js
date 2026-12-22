import { allowedCdpMethod, allowedSiteUrl } from "./policy.js"

// Prototype single-browser bridge. Commands arrive only over the
// native-messaging port (Chrome launches the registered local host
// for this extension ID; no web page can reach this listener).
// The extension attaches the debugger solely to tabs it created
// for an allowlisted MaxRouter site, so the owner's other tabs
// are never instrumented. Chrome shows its standard debugging
// banner on an attached tab; nothing here hides it.
const ownedTabs = new Map() // tabId -> site
const attachedTabs = new Set()

chrome.tabs.onRemoved.addListener((tabId) => {
  ownedTabs.delete(tabId)
  attachedTabs.delete(tabId)
})
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId) attachedTabs.delete(source.tabId)
})

async function handle(command) {
  if (!command || typeof command !== "object") throw new Error("bad command")
  if (command.type === "open-tab") {
    const url = allowedSiteUrl(command.site, command.url)
    if (!url) throw new Error("site/url not allowlisted")
    const tab = await chrome.tabs.create({ url, active: true })
    ownedTabs.set(tab.id, command.site)
    return { tabId: tab.id }
  }
  if (command.type === "cdp") {
    const { tabId, method, params } = command
    if (!ownedTabs.has(tabId)) throw new Error("tab not owned by MaxRouter")
    const site = ownedTabs.get(tabId)
    if (!allowedCdpMethod(method, params ?? {}, site))
      throw new Error("CDP method not allowlisted")
    // Ownership is origin-bound, not tab-bound forever: if the tab
    // has navigated away from its reviewed site origin (a link the
    // user clicked, a redirect), MaxRouter's claim on it ends and
    // no CDP command may run on the new page.
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    const onSite = allowedSiteUrl(site, tab?.url) !== null
    if (!onSite) {
      ownedTabs.delete(tabId)
      if (attachedTabs.has(tabId)) {
        attachedTabs.delete(tabId)
        await chrome.debugger.detach({ tabId }).catch(() => {})
      }
      throw new Error("tab left its MaxRouter site origin")
    }
    if (!attachedTabs.has(tabId)) {
      await chrome.debugger.attach({ tabId }, "1.3")
      attachedTabs.add(tabId)
    }
    return chrome.debugger.sendCommand({ tabId }, method, params ?? {})
  }
  if (command.type === "close-tab") {
    const { tabId } = command
    if (!ownedTabs.has(tabId)) throw new Error("tab not owned by MaxRouter")
    if (attachedTabs.has(tabId))
      await chrome.debugger.detach({ tabId }).catch(() => {})
    ownedTabs.delete(tabId)
    attachedTabs.delete(tabId)
    await chrome.tabs.remove(tabId)
    return { closed: true }
  }
  throw new Error("unknown command")
}

const port = chrome.runtime.connectNative("com.maxrouter.bridge")
port.onMessage.addListener((command) => {
  const id = typeof command?.id === "string" && command.id.length <= 80
    || Number.isInteger(command?.id) ? command.id : null
  handle(command).then(
    (result) => port.postMessage({ id, ok: true, result }),
    () => port.postMessage({ id, ok: false,
      error: "EXTENSION_COMMAND_REFUSED" }))
})
