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
    if (!allowedCdpMethod(method)) throw new Error("CDP method not allowlisted")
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
  handle(command).then(
    (result) => port.postMessage({ id: command?.id ?? null, ok: true, result }),
    (error) => port.postMessage({ id: command?.id ?? null, ok: false,
      error: String(error?.message || error) }))
})
