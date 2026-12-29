// Arena identity-drift recovery regressions (owner live evidence
// 2026-12-25): Arena connect + discovery succeeded and models listed
// in Magpie, then chat turns failed BROWSER_ARENA_IDENTITY_DRIFT
// (dispatched:false, errorStage:null) again and again -- after
// sign-in, after a captcha cleared, and through a Test-models batch
// -- while the tab itself was legitimate. The content script's
// select proof was a single immediate downward scan: it never
// reseeded a virtualized picker retained at the bottom, never
// re-proved an asynchronously settling selection, treated a
// swallowed select click as final drift, read a narrower
// selected-marker set than the reviewed Arena driver, and reported
// no inner stage, so one bug bundle could not name the exact cause.
//
// Fixture evidence only: a minimal DOM shim runs the real
// extension/content.js; no real site, sign-in, or live claim.
import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import {
  EXISTING_BROWSER_ERROR_STAGES, validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8")
const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
const popupJs = await readFile(
  new URL("../../extension/popup.js", import.meta.url), "utf8")

// ---- minimal DOM shim (only what content.js touches) ----
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.style = {}
    this.value = attrs.value ?? ""
    this.disabled = false
    this.readOnly = false
    this.isContentEditable = false
    this.hidden = false
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
    this.onclick = null
    this.listeners = new Map()
    this.ownText = text
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  hasAttribute(name) { return this.attrs.has(name) }
  removeAttribute(name) { this.attrs.delete(name) }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
    return this
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  get childNodes() {
    const nodes = []
    if (this.ownText)
      nodes.push({ nodeType: 3, textContent: this.ownText })
    return [...nodes, ...this.children]
  }
  get textContent() {
    return this.ownText
      + this.children.map((c) => c.textContent).join("")
  }
  set textContent(value) { this.ownText = String(value); this.children = [] }
  get innerText() { return this.textContent }
  contains(el) {
    for (let node = el; node; node = node.parentElement)
      if (node === this) return true
    return false
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement)
      if (matchesSelector(node, selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  cloneNode(deep) {
    const copy = new El(this.tagName, Object.fromEntries(this.attrs),
      this.ownText)
    copy.style = { ...this.style }
    copy.value = this.value
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  dispatchEvent(event) {
    event.target ??= this
    for (let node = this; node; node = node.parentElement)
      for (const fn of node.listeners?.get(event.type) ?? []) fn(event)
    if (event.bubbles && this.ownerDocument)
      for (const fn of this.ownerDocument.listeners.get(event.type) ?? [])
        fn(event)
    return true
  }
  click() { this.onclick?.() }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 }
  }
}
function matchesSimple(el, simple) {
  const tag = simple.match(/^[a-zA-Z][\w-]*/)?.[0]
  if (tag && el.tagName !== tag.toUpperCase()) return false
  for (const cls of simple.matchAll(/\.([\w-]+)/g))
    if (!(el.getAttribute("class") ?? "").split(/\s+/).includes(cls[1]))
      return false
  for (const attr of simple.matchAll(
    /\[([\w-]+)(?:([*^$]?=)'([^']*)')?\]/g)) {
    const value = el.getAttribute(attr[1])
    if (value === null) return false
    if (attr[2] === "=" && value !== attr[3]) return false
    if (attr[2] === "*=" && !value.includes(attr[3])) return false
  }
  return true
}
function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false
  return selector.split(",").some((part) => {
    // Descendant combinators: last simple part matches the element,
    // earlier parts match some ancestor (enough for this fixture).
    const parts = part.trim().split(/\s+/)
    if (!matchesSimple(el, parts.at(-1))) return false
    let node = el.parentElement
    for (let i = parts.length - 2; i >= 0; i--) {
      while (node && !matchesSimple(node, parts[i]))
        node = node.parentElement
      if (!node) return false
      node = node.parentElement
    }
    return true
  })
}

function loadArena(build) {
  const body = new El("body")
  const document = {
    body,
    title: "Arena",
    readyState: "complete",
    activeElement: body,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    },
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    getElementById: (id) =>
      body.querySelectorAll("*").find((el) => el.getAttribute("id") === id)
      ?? null
  }
  body.ownerDocument = document
  const state = build(body, document)
  for (const el of [body, ...body.querySelectorAll("*")])
    el.ownerDocument = document
  let listener = null
  const context = vm.createContext({
    document,
    location: { origin: "https://arena.ai", pathname: "/" },
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { listener = fn } },
      getManifest: () => ({ version: "0.8" })
    } },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: "visible", opacity: "", position: "static"
    }),
    Event: class { constructor(type, init = {}) {
      this.type = type; this.bubbles = init.bubbles === true } },
    KeyboardEvent: class { constructor(type, init = {}) {
      this.type = type; this.key = init.key; this.bubbles = true } },
    InputEvent: class { constructor(type, init = {}) {
      this.type = type; this.bubbles = true; this.data = init.data } },
    setTimeout, clearTimeout, console
  })
  context.globalThis = context
  vm.runInContext(contentJs, context)
  const op = (message) => new Promise((resolve) => {
    const keep = listener(message, {}, resolve)
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" })
  })
  return { op, state, document, body }
}
const chat = (page, label) => page.op({ type: "maxrouter-op",
  op: "chat-turn", siteId: "arena",
  model: { label, value: label }, prompt: "hi arena",
  timeoutMs: 20000 })
const discover = (page) => page.op({ type: "maxrouter-op",
  op: "discover-models", siteId: "arena", timeoutMs: 20000 })

// Shared Arena surface: Chat mode, Text modality, Model picker,
// composer whose send appends a Like/Dislike/Copy answer trio.
function surface(rows, onRowClick, extra = null) {
  return (body, document) => {
    const state = { dispatches: 0, selected: null, clicks: 0 }
    const picker = new El("div",
      { id: "picker", role: "dialog", "aria-label": "Mention a model" })
    picker.style.display = "none"
    picker.append(new El("input",
      { role: "combobox", "aria-label": "Search models" }))
    const modelButton = new El("button", { "aria-label": "Model" }, "Model")
    modelButton.onclick = () => {
      picker.style.display = "block"
      state.onOpen?.()
    }
    const answers = new El("div", { id: "answers" })
    const composer = new El("textarea", { "aria-label": "Ask anything" })
    const sendSlot = new El("div")
    body.append(
      new El("button", { role: "combobox", "aria-label": "Mode" }, "Chat"),
      new El("button", { "aria-label": "Modality: Text" }, "Modality"),
      modelButton, picker, answers, composer, sendSlot)
    state.picker = picker
    state.composer = composer
    state.wireRows = () => {
      for (const row of picker.querySelectorAll("[role='option']"))
        row.onclick = () => { state.clicks++; onRowClick(state, row) }
    }
    if (rows) picker.append(...rows)
    state.wireRows()
    extra?.(state, picker)
    composer.addEventListener("input", () => {
      let send = sendSlot.children[0]
      if (composer.value && !send) {
        send = new El("button", { "aria-label": "Send message" }, "Send")
        sendSlot.append(send)
        send.ownerDocument = document
        send.onclick = () => {
          state.dispatches++
          const prompt = composer.value
          composer.value = ""
          send.remove()
          setTimeout(() => {
            const wrap = new El("div")
            wrap.append(
              new El("div", {}, state.selected ?? "model"),
              new El("p", {}, `Ans: ${prompt}`),
              new El("div").append(
                new El("button", { "aria-label": "Like" }, "Like"),
                new El("button", { "aria-label": "Dislike" }, "Dislike"),
                new El("button", { "aria-label": "Copy" }, "Copy")))
            answers.append(wrap)
            for (const el of wrap.querySelectorAll("*"))
              el.ownerDocument = document
            composer.setAttribute("aria-label", "Ask followup")
          }, 50)
        }
      }
      if (!composer.value && send) send.remove()
    })
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") picker.style.display = "none"
    })
    return state
  }
}
const option = (label, attrs = {}) =>
  new El("div", { role: "option", ...attrs }, label)
const takeClick = (state, row) => {
  for (const el of state.picker.querySelectorAll("[role='option']"))
    el.setAttribute("aria-selected", "false")
  row.setAttribute("aria-selected", "true")
  state.picker.style.display = "none"
  state.selected = row.textContent.trim()
}
const simpleRows = () => [
  option("model-alpha-1", { "aria-selected": "true" }),
  option("model-beta-2", { "aria-selected": "false" })
]

describe("arena identity drift recovery", () => {
  // Explicit 30s: the settle/re-prove polling legitimately runs
  // several seconds and exceeds Bun's 5s default under load.
  test("async selection settle is re-proven, not drift", async () => {
    // Site closes the picker at once, flips aria-selected ~700ms
    // later (slow roundtrip after sign-in/captcha). One immediate
    // verify pass reads the stale previous selection as drift.
    const page = loadArena(surface(simpleRows(), (state, row) => {
      state.picker.style.display = "none"
      setTimeout(() => takeClick(state, row), 700)
    }))
    page.state.selected = "model-alpha-1"
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(true)
    expect(page.state.dispatches).toBe(1)
    expect(page.state.selected).toBe("model-beta-2")
  }, 30000)

  // Explicit 30s: same settle/re-prove polling budget as above.
  test("swallowed first select click is reseeded once, pre-dispatch", async () => {
    const page = loadArena(surface(simpleRows(), (state, row) => {
      state.picker.style.display = "none"
      if (state.clicks >= 2) takeClick(state, row)
    }))
    page.state.selected = "model-alpha-1"
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(true)
    expect(page.state.dispatches).toBe(1)
    expect(page.state.selected).toBe("model-beta-2")
  }, 30000)

  test("select that never takes fails drift with exact stage, zero dispatch", async () => {
    const page = loadArena(surface(simpleRows(), (state) => {
      state.picker.style.display = "none"
    }))
    page.state.selected = "model-alpha-1"
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(res.errorStage).toBe("arena-identity-stale")
    expect(res.dispatched).toBe(false)
    expect(page.state.dispatches).toBe(0)
  })

  test("no checked row at all names arena-identity-none", async () => {
    const page = loadArena(surface([
      option("model-alpha-1", { "aria-selected": "false" }),
      option("model-beta-2", { "aria-selected": "false" })
    ], (state) => { state.picker.style.display = "none" }))
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_ARENA_IDENTITY_DRIFT")
    expect(res.errorStage).toBe("arena-identity-none")
    expect(page.state.dispatches).toBe(0)
  })

  test("aria-pressed selected marker proves identity (driver parity)", async () => {
    const page = loadArena(surface([
      option("model-alpha-1", { "aria-pressed": "true" }),
      option("model-beta-2", { "aria-pressed": "false" })
    ], (state, row) => {
      for (const el of state.picker.querySelectorAll("[role='option']"))
        el.setAttribute("aria-pressed", "false")
      row.setAttribute("aria-pressed", "true")
      state.picker.style.display = "none"
      state.selected = row.textContent.trim()
    }))
    page.state.selected = "model-alpha-1"
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(true)
    expect(page.state.dispatches).toBe(1)
  })

  test("virtualized picker retained at bottom reseeds to top", async () => {
    // Only a window of rows is mounted; the dialog keeps its
    // scroll position across close/open and discovery leaves it at
    // the bottom. Scanning only downward from there never renders
    // a top model or its checked row.
    const labels = Array.from({ length: 30 },
      (_, i) => `model-${String(i).padStart(2, "0")}-x`)
    const page = loadArena(surface(null, (state, row) => {
      state.selected = row.textContent.trim()
      state.picker.style.display = "none"
      state.render()
    }, (state, picker) => {
      state.selected = labels[0]
      const scroller = new El("div", { id: "scroller" })
      scroller.clientHeight = 90
      scroller.scrollHeight = labels.length * 30
      const spacer = new El("div")
      scroller.append(spacer)
      picker.append(scroller)
      state.render = () => {
        const start = Math.max(0,
          Math.floor(scroller.scrollTop / 30) - 1)
        spacer.children = []
        spacer.append(...labels.slice(start, start + 6).map((label) =>
          option(label,
            { "aria-selected": String(label === state.selected) })))
        for (const el of spacer.querySelectorAll("*"))
          el.ownerDocument = picker.ownerDocument
        state.wireRows()
      }
      scroller.addEventListener("scroll", () => state.render())
      state.onOpen = () => state.render()
      state.render()
    }))
    const first = await discover(page)
    expect(first.ok).toBe(true)
    expect(first.models.length).toBe(30)
    // Second discovery must still see the whole catalogue, not the
    // retained bottom window reported as complete.
    const second = await discover(page)
    expect(second.ok).toBe(true)
    expect(second.models.length).toBe(30)
    const top = await chat(page, "model-01-x")
    expect(top.ok).toBe(true)
    expect(page.state.selected).toBe("model-01-x")
    // Model switch down the list in the same batch shape.
    const bottom = await chat(page, "model-28-x")
    expect(bottom.ok).toBe(true)
    expect(page.state.selected).toBe("model-28-x")
    expect(page.state.dispatches).toBe(2)
  }, 30000)

  test("model switch batch proves each identity before dispatch", async () => {
    const page = loadArena(surface(simpleRows(), takeClick))
    page.state.selected = "model-alpha-1"
    expect((await chat(page, "model-beta-2")).ok).toBe(true)
    expect((await chat(page, "model-alpha-1")).ok).toBe(true)
    expect(page.state.dispatches).toBe(2)
  }, 30000)
})

describe("arena identity stage plumbing", () => {
  const stages = ["arena-identity-stale", "arena-identity-none",
    "arena-identity-multiple", "arena-identity-missing",
    "arena-identity-incomplete", "arena-identity-attribution",
    "arena-identity-account", "arena-identity-section",
    "arena-identity-label", "arena-identity-mentions",
    "arena-identity-picker-scope", "arena-identity-trigger"]
  test("every bridge allowlist carries the identity stages", () => {
    for (const stage of stages) {
      expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
      expect(contentJs).toContain(`"${stage}"`)
      expect(backgroundJs).toContain(`"${stage}"`)
      expect(popupJs).toContain(`"${stage}"`)
      const validated = validateExistingBrowserResponse({
        requestId: "r1", ok: false,
        error: "BROWSER_ARENA_IDENTITY_DRIFT",
        dispatched: false, errorStage: stage
      }, "r1", "chat-turn")
      expect(validated.errorStage).toBe(stage)
    }
  })
  test("monitor event keeps the precise innerStage", () => {
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("BROWSER_ARENA_IDENTITY_DRIFT"),
        { code: "BROWSER_ARENA_IDENTITY_DRIFT",
          innerStage: "arena-identity-stale",
          dispatchAttempted: false, notDispatched: true })
    })
    expect(event.detail.innerStage).toBe("arena-identity-stale")
    expect(event.detail.causeChain.innerStage)
      .toBe("arena-identity-stale")
    for (const stage of stages) {
      const each = sanitizeBugEvent({
        site: "arena", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(
          new Error("BROWSER_ARENA_IDENTITY_DRIFT"),
          { code: "BROWSER_ARENA_IDENTITY_DRIFT", innerStage: stage,
            dispatchAttempted: false, notDispatched: true })
      })
      expect(each.detail.innerStage).toBe(stage)
    }
  })
})

describe("arena picker leftover search/filter scope", () => {
  const searchBox = (picker) => picker.querySelectorAll("input")[0]
  const addFilters = (picker, pressed, onTextClick = null) => {
    const buttons = {}
    for (const name of ["Text", "Code", "Image", "Search"]) {
      const button = new El("button",
        { "aria-pressed": String(name === pressed) }, name)
      buttons[name] = button
      picker.append(button)
    }
    if (onTextClick) buttons.Text.onclick = () => onTextClick(buttons)
    return buttons
  }
  const pressOnly = (buttons, name) => {
    for (const [key, button] of Object.entries(buttons))
      button.setAttribute("aria-pressed", String(key === name))
  }

  test("already-open picker with prefilled search proves no catalogue", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => {
        searchBox(picker).value = "beta"
        picker.style.display = "block"
      }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("arena-picker-search")
    expect(res.dispatched).toBe(false)
  })

  test("freshly opened picker with prefilled search still fails closed", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => { searchBox(picker).value = "beta" }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("arena-picker-search")
  })

  test("duplicate search boxes cannot hide a prefilled query", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => {
        const second = new El("input",
          { role: "combobox", "aria-label": "Search models" })
        second.value = "beta"
        picker.append(second)
      }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("arena-picker-search")
  })

  test("pressed Code filter is corrected to Text before discovery", async () => {
    const page = loadArena(surface(
      [option("code-model-1", { "aria-selected": "true" })],
      takeClick, (state, picker) => {
        state.filterClicks = 0
        addFilters(picker, "Code", (buttons) => {
          state.filterClicks++
          pressOnly(buttons, "Text")
          for (const row of picker.querySelectorAll("[role='option']"))
            row.remove()
          picker.append(
            option("model-alpha-1", { "aria-selected": "true" }),
            option("model-beta-2", { "aria-selected": "false" }))
          for (const el of picker.querySelectorAll("*"))
            el.ownerDocument = picker.ownerDocument
          state.wireRows()
        })
      }))
    const res = await discover(page)
    expect(res.ok).toBe(true)
    expect(res.models.map((m) => m.label))
      .toEqual(["model-alpha-1", "model-beta-2"])
    expect(page.state.filterClicks).toBe(1)
  })

  test("pressed Text filter is left alone", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => {
        state.filterClicks = 0
        addFilters(picker, "Text", () => { state.filterClicks++ })
      }))
    const res = await discover(page)
    expect(res.ok).toBe(true)
    expect(res.models.length).toBe(2)
    expect(page.state.filterClicks).toBe(0)
  })

  test("pressed Code filter with Text disabled fails picker-scope", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => {
        const buttons = addFilters(picker, "Code")
        buttons.Text.disabled = true
      }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("arena-identity-picker-scope")
    expect(res.dispatched).toBe(false)
  })

  test("filter click that never settles on Text fails picker-scope", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => { addFilters(picker, "Code", () => {}) }))
    const res = await discover(page)
    expect(res.ok).toBe(false)
    expect(res.error).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(res.errorStage).toBe("arena-identity-picker-scope")
  }, 30000)

  test("chat corrects pressed Code filter once, then dispatches once", async () => {
    const page = loadArena(surface(simpleRows(), takeClick,
      (state, picker) => {
        state.filterClicks = 0
        addFilters(picker, "Code", (buttons) => {
          state.filterClicks++
          pressOnly(buttons, "Text")
        })
      }))
    page.state.selected = "model-alpha-1"
    const res = await chat(page, "model-beta-2")
    expect(res.ok).toBe(true)
    expect(page.state.dispatches).toBe(1)
    expect(page.state.selected).toBe("model-beta-2")
    expect(page.state.filterClicks).toBe(1)
  }, 30000)
})
