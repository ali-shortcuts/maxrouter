import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { optionsForSite } from "../../src/browser/config.mjs"
import { SITES, selectorMap } from "../../src/browser/sites.mjs"

async function configured(options, check) {
  const previous = process.env.MULTIVERSE_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-picker-merge-"))
  process.env.MULTIVERSE_CONFIG_DIR = root
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites: Object.fromEntries(SITES.map(({ id }) => [id, options])) }))
    await check()
  } finally {
    if (previous === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    else process.env.MULTIVERSE_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}
const native = { modelSelect: "#reviewed-select" }
const custom = { modelTrigger: "#reviewed-trigger", modelOptions: "[role=option]", modelIdAttribute: "data-model-id" }

test("all eight sites can replace a saved native picker with a reviewed custom override", async () => {
  await configured({ channel: "msedge", selectors: { composer: "#reviewed-composer", ...native } }, async () => {
    for (const site of SITES) {
      const options = optionsForSite(site.id, { timeoutMs: 1000, selectors: custom })
      expect(options.channel).toBe("msedge")
      expect(options.timeoutMs).toBe(1000)
      expect(options.selectors).toEqual({ composer: "#reviewed-composer", ...custom })
      expect(selectorMap(site, options.selectors).modelSelect).toBeUndefined()
    }
  })
})

test("all eight sites can replace a saved custom picker with a reviewed native override", async () => {
  await configured({ selectors: { send: "#reviewed-send", ...custom } }, async () => {
    for (const site of SITES) {
      const selectors = optionsForSite(site.id, { selectors: native }).selectors
      expect(selectors).toEqual({ send: "#reviewed-send", ...native })
      const mapped = selectorMap(site, selectors)
      expect(mapped.modelSelect).toBe(native.modelSelect)
      expect(mapped.modelTrigger).toBeUndefined()
      expect(mapped.modelOptions).toBeUndefined()
      expect(mapped.modelIdAttribute).toBeUndefined()
    }
  })
})

test("same-type picker overrides retain reviewed fields but incomplete replacement still fails closed", async () => {
  await configured({ selectors: custom }, async () => {
    const selectors = optionsForSite("duckai", { selectors: { modelOptions: ".reviewed-choice" } }).selectors
    expect(selectors).toEqual({ ...custom, modelOptions: ".reviewed-choice" })
    expect(() => selectorMap(SITES[0], selectors)).not.toThrow()
  })
  await configured({ selectors: native }, async () => {
    const selectors = optionsForSite("g4f", { selectors: { modelTrigger: "#incomplete" } }).selectors
    expect(selectors.modelSelect).toBeUndefined()
    expect(() => selectorMap(SITES.find(({ id }) => id === "g4f"), selectors)).toThrow("INVALID_MODEL_PICKER")
  })
})

test("invalid saved selector fields cannot be hidden by a valid caller override", async () => {
  for (const selectors of [{ modelSelect: 42 }, { modelSelect: "" }, { modelIdAttribute: "onclick" }, { composer: false }, { unknown: "#private-invalid" }, { ...native, ...custom }]) {
    await configured({ selectors }, async () => {
      expect(() => optionsForSite("gemma", { selectors: { ...native, composer: "textarea" } })).toThrow()
    })
  }
})

test("explicit mixed or malformed caller selectors fail before merging", async () => {
  await configured({ selectors: custom }, async () => {
    for (const selectors of [{ ...native, ...custom }, { modelOptions: 0 }, { modelIdAttribute: "onclick" }, { unknown: "#private-invalid" }]) {
      expect(() => optionsForSite("gemma", { selectors })).toThrow()
    }
  })
})
