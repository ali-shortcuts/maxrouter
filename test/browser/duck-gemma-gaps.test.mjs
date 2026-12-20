// Duck/Gemma lane-2 gap: read-only discovery must fail closed when the
// composer-unchanged proof cannot be read (null snapshot), never fail open.
// Stub DOM only, no website traffic.
import { test, expect } from "bun:test"
import { discoverUIModels } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

function nativeSelectPage({ failSnapshotAt }) {
  const selectors = {
    composer: "#composer", send: "#send", modelSelect: "#models"
  }
  let composerEvaluates = 0
  const composerNode = {
    isContentEditable: false, value: "", innerText: "",
    getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 40, width: 200, height: 40 }),
    matches: () => false,
    getAttribute: () => null,
    parentElement: null,
    getRootNode: () => ({})
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async () => false,
    locator: (selector) => {
      if (selector === selectors.composer) return control({
        evaluate: async (fn, arg) => {
          composerEvaluates++
          // usableVisible proof first, then composer snapshots.
          if (composerEvaluates === failSnapshotAt) throw new Error("detached")
          return fn(composerNode, arg)
        }
      })
      if (selector === selectors.modelSelect) return control({
        locator: () => control({
          evaluateAll: async (fn) => fn([{
            value: "a", label: "Model A", textContent: "Model A",
            disabled: false, hidden: false, selected: true,
            closest: () => null
          }])
        })
      })
      return control()
    }
  }
  return { page, selectors }
}

test("discovery fails closed when the before-composer snapshot is unreadable", async () => {
  // Evaluate 1 = usableVisible, 2 = composerBefore snapshot.
  const { page, selectors } = nativeSelectPage({ failSnapshotAt: 2 })
  await expect(discoverUIModels(page, siteById("gemma"), selectors))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})

test("discovery fails closed when the after-composer snapshot is unreadable", async () => {
  // Evaluate 1 = usableVisible, 2 = before snapshot, 3 = after snapshot.
  const { page, selectors } = nativeSelectPage({ failSnapshotAt: 3 })
  await expect(discoverUIModels(page, siteById("gemma"), selectors))
    .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
})
