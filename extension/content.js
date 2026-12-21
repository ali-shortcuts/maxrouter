// MaxRouter existing-browser content script.
//
// Bounded operations in the user's already-open tab only:
//   { type: "maxrouter-op", op: "discover-models" | "chat-turn",
//     siteId, model: { label, value }, prompt, timeoutMs }
//   -> { ok: true, models: [{ label, value }] }
//   -> { ok: true, text, dispatched: true }
//   -> { ok: false, error: "BROWSER_...", dispatched: boolean }
//
// It never reads cookies/storage, never clicks a verification, login or
// Terms control, and fails closed (zero dispatch) on a challenge, login
// wall, Terms dialog, busy generation or ambiguous layout. A chat turn
// is dispatched exactly once; if no proven reply arrives in time the
// result is BROWSER_TURN_UNCERTAIN with dispatched: true and the turn
// is never resent. Selectors/structural shapes mirror the reviewed
// drivers in src/browser (sites.mjs, arena-driver.mjs,
// deepseek-driver.mjs); a layout change fails closed.
(() => {
  "use strict";
  if (globalThis.__maxrouterExistingBrowserInstalled) return;
  globalThis.__maxrouterExistingBrowserInstalled = true;

  const SITE_BY_ORIGIN = {
    "https://duck.ai": "duckai",
    "https://g4f.dev": "g4f",
    "https://askai.free": "askai",
    "https://t3.chat": "t3-chat",
    "https://gemmaai.online": "gemma",
    "https://app.infinall.ai": "infinall",
    "https://arena.ai": "arena",
    "https://chat.deepseek.com": "deepseek"
  };
  const SUPPORTED = new Set(["duckai", "gemma", "arena", "deepseek"]);
  const MAX_PROMPT_CHARS = 120000;
  const MAX_TEXT_CHARS = 200000;
  const MAX_MODELS = 500;
  const POLL_MS = 150;
  const STABLE_MS = 700;

  class OpError extends Error {
    constructor(code, dispatched = false) {
      super(code);
      this.code = code;
      this.dispatched = dispatched === true;
    }
  }
  const fail = (code, dispatched = false) => { throw new OpError(code, dispatched); };

  // ---- small DOM helpers (fixture-friendly: no layout is required) ----
  const clean = (value) => String(value ?? "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim();
  const rawText = (el) => String(el?.innerText ?? el?.textContent ?? "");
  const linesOf = (el) => rawText(el).split(/\r?\n/)
    .map((line) => line.trim()).filter(Boolean);
  const blockText = (el) => rawText(el).replace(/\n{3,}/g, "\n\n").trim();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const styleOf = (el) => {
    try { return typeof getComputedStyle === "function" ? getComputedStyle(el) : null; }
    catch { return null; }
  };
  const rectOf = (el) => {
    try { return el.getBoundingClientRect(); }
    catch { return { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 }; }
  };
  // Real pages have layout, so a zero-size box is not visible there.
  // Layout-less fixtures (jsdom-style) report a zero-size body; there
  // visibility is judged from styles/attributes only.
  const hasLayout = () => {
    const body = document.body;
    return Boolean(body && rectOf(body).width > 0);
  };
  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden) return false;
      const style = styleOf(node);
      if (style) {
        if (style.display === "none" || style.visibility === "hidden"
          || style.visibility === "collapse") return false;
        if (style.opacity !== "" && Number(style.opacity) === 0) return false;
      }
    }
    if (hasLayout()) {
      const rect = rectOf(el);
      if (!(rect.width > 0 && rect.height > 0)) return false;
    }
    return true;
  }
  const disabledOf = (el) => el.disabled === true
    || el.getAttribute?.("aria-disabled") === "true"
    || Boolean(el.closest?.("[inert]"));
  const implicitRole = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (["button", "submit", "reset"].includes(type)) return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (["hidden", "file", "image"].includes(type)) return null;
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return null;
  };
  const roleOf = (el) =>
    (el.getAttribute?.("role") || implicitRole(el) || "").toLowerCase() || null;
  function nameOf(el) {
    const labelledby = el.getAttribute?.("aria-labelledby");
    if (labelledby) {
      const text = labelledby.split(/\s+/)
        .map((id) => rawText(document.getElementById(id))).join(" ");
      if (clean(text)) return clean(text);
    }
    for (const attr of ["aria-label", "placeholder", "title"]) {
      const value = el.getAttribute?.(attr);
      if (clean(value)) return clean(value);
    }
    return clean(rawText(el));
  }
  const all = (selector, root = document) => {
    try { return [...root.querySelectorAll(selector)]; } catch { return []; }
  };
  const controls = (root = document) =>
    all("button, a, [role], textarea, input, select, [contenteditable]", root)
      .filter((el) => visible(el) && roleOf(el));
  const byRoleName = (roles, names, root = document) => controls(root)
    .filter((el) => roles.includes(roleOf(el)) && names.includes(nameOf(el)));
  const unique = (list) => (list.length === 1 ? list[0] : null);

  // Never click a human-choice control, whatever a caller resolved.
  const FORBIDDEN_CLICK = /^(log in|sign in|sign up|continue with google|log in with google|login with apple|verify( you are human| your account)?|i am human|accept( all)?|agree|i agree|terms( of service)?)$/i;
  function clickEl(el, { allowName = false } = {}) {
    if (!el || disabledOf(el)) fail("BROWSER_LAYOUT_CHANGED");
    if (!allowName && FORBIDDEN_CLICK.test(nameOf(el)))
      fail("BROWSER_LAYOUT_CHANGED");
    try { el.scrollIntoView?.({ block: "center", inline: "nearest" }); } catch {}
    try { el.focus?.(); } catch {}
    el.click();
  }
  function pressEscape() {
    const target = document.activeElement || document.body;
    for (const type of ["keydown", "keyup"]) {
      try {
        target.dispatchEvent(new KeyboardEvent(type,
          { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      } catch {}
    }
  }

  // ---- deadline-bounded polling ----
  const clampTimeout = (value, fallback, max) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(Math.max(Math.round(n), 1000), max);
  };
  // Poll `check` until it returns a truthy value. `guardFn` runs first
  // on every sample and may throw a fail-closed error. Returns null on
  // timeout; the caller decides which error that means.
  async function waitFor(check, deadline, guardFn = null, capMs = null) {
    const end = capMs ? Math.min(deadline, Date.now() + capMs) : deadline;
    for (;;) {
      guardFn?.();
      const value = check();
      if (value) return value;
      if (Date.now() >= end) return null;
      await sleep(Math.min(POLL_MS, Math.max(1, end - Date.now())));
    }
  }

  // ---- fail-closed page guard: challenge / Terms / login ----
  function challengePresent() {
    const title = document.title || "";
    const text = rawText(document.body).slice(0, 4000);
    if (/just a moment|security verification|verify you are human|checking your browser/i
      .test(`${title}\n${text}`)) return true;
    return all("iframe[src*='hcaptcha'], iframe[title*='hCaptcha'], "
      + "iframe[src*='recaptcha'], iframe[title*='reCAPTCHA'], "
      + "iframe[src*='challenges.cloudflare.com'], iframe[src*='turnstile']")
      .some((frame) => {
        if (!visible(frame)) return false;
        // The permanent reCAPTCHA badge is not an interactive check.
        if ((frame.getAttribute("src") || "").includes("size=invisible")) return false;
        if (frame.closest?.(".grecaptcha-badge")) return false;
        if (!hasLayout()) return true;
        const rect = rectOf(frame);
        return rect.width >= 100 && rect.height >= 40;
      });
  }
  function termsPresent(siteId) {
    return controls().some((el) => {
      if (!["dialog", "alertdialog"].includes(roleOf(el))) return false;
      if (nameOf(el) === "Mention a model") return false;
      if (!/\bterms\b/i.test(rawText(el))) return false;
      if (siteId === "arena") return true;
      return byRoleName(["button"],
        ["Agree", "I agree", "Accept", "Accept all", "Continue"], el).length > 0;
    });
  }
  function loginPresent(adapter) {
    const password = all("input[type='password']").some(visible);
    if (adapter.siteId === "arena") {
      // Reviewed Arena shape: any visible sign-in control means the
      // signed-in surface is not proven (arena-driver loginAbsent).
      return password || byRoleName(["button", "link"],
        ["Sign in", "Log in", "Continue with Google", "Sign up"]).length > 0;
    }
    if (password) return true;
    if (adapter.siteId === "deepseek"
      && location.pathname === "/sign_in") return true;
    // A guest composer may coexist with an optional Log in control.
    const loginControl = byRoleName(["button", "link"],
      ["Log in", "Sign in", "Continue with Google", "Log in with Google",
        "Login with Apple"]).length > 0;
    return loginControl && adapter.composerCandidates().length === 0;
  }
  function guard(adapter, dispatched = false) {
    if (challengePresent()) fail("BROWSER_CAPTCHA_REQUIRED", dispatched);
    if (termsPresent(adapter.siteId)) fail("BROWSER_TERMS_REQUIRED", dispatched);
    if (loginPresent(adapter)) fail("BROWSER_LOGIN_REQUIRED", dispatched);
  }

  // ---- composer fill (never overwrites a user draft) ----
  const composerValue = (el) => el.isContentEditable
    ? rawText(el) : String(el.value ?? "");
  function setComposerValue(el, text) {
    el.focus?.();
    if (el.isContentEditable) {
      let inserted = false;
      try {
        document.execCommand?.("selectAll", false, null);
        inserted = document.execCommand?.("insertText", false, text) === true;
      } catch { inserted = false; }
      if (!inserted) el.textContent = text;
    } else {
      const proto = el.tagName === "TEXTAREA"
        ? globalThis.HTMLTextAreaElement?.prototype
        : globalThis.HTMLInputElement?.prototype;
      const setter = proto
        ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
      if (setter) setter.call(el, text); else el.value = text;
    }
    try {
      el.dispatchEvent(new InputEvent("input",
        { bubbles: true, inputType: "insertText", data: text }));
    } catch {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  async function fillComposer(el, prompt, deadline, guardFn) {
    // One refill is allowed pre-dispatch if hydration wipes the draft;
    // a value that never proves equal to the prompt fails closed.
    for (let attempt = 0; attempt < 2; attempt++) {
      setComposerValue(el, prompt);
      const proven = await waitFor(
        () => clean(composerValue(el)) === clean(prompt) ? true : null,
        deadline, guardFn, 2000);
      if (proven) return;
      if (clean(composerValue(el))) break; // transformed, not wiped
    }
    fail("BROWSER_LAYOUT_CHANGED");
  }

  // ---- picker option parsing (badge/locked rules from ui.mjs) ----
  const LOCKED_BADGES = new Set(["pro", "plus", "premium", "locked",
    "paywall", "subscribe", "subscription", "sign in", "log in",
    "upgrade", "members only", "paid plan", "billing required"]);
  function badgePhrase(text) {
    const stripped = clean(text).toLowerCase()
      .replace(/^[^a-z0-9]+/, "").replace(/[^a-z0-9]+$/, "");
    if (!stripped || stripped.length > 40) return null;
    if (LOCKED_BADGES.has(stripped)) return clean(text);
    const match = /^(upgrade|locked|pro|plus|premium|subscribe|subscription|sign in|log in|members only|paid plan|billing required|paywall)\b\s*(.*)$/
      .exec(stripped);
    if (!match) return null;
    return /^(to|for|only|plan|required|needed|unlock|access|feature|features|model|models|tier|subscription|users?|members?)\b/
      .test(match[2]) ? clean(text) : null;
  }
  function optionLabel(el) {
    const aria = el.getAttribute?.("aria-label");
    if (clean(aria)) return clean(aria);
    const lines = linesOf(el);
    while (lines.length > 1 && badgePhrase(lines[0])) lines.shift();
    return clean(lines[0] || "").replace(/\u{1F512}/gu, " ").trim();
  }
  function rowLocked(el) {
    if (disabledOf(el)) return true;
    if (rawText(el).includes("\u{1F512}")) return true;
    for (const attr of ["data-locked", "data-paywall",
      "data-requires-subscription", "aria-locked"]) {
      const value = el.getAttribute?.(attr);
      if (value !== null && value !== undefined
        && value !== "false" && value !== "") return true;
    }
    const labels = [el, ...all("*", el)].flatMap((node) =>
      [node.getAttribute?.("aria-label"), node.getAttribute?.("title")]
        .filter((value) => typeof value === "string"));
    if (labels.some((value) => /\bupgrade\b/i.test(value)
      || /(^|[,;:—–-]\s*)locked\b/i.test(value)
      || /\b(paywall|members only|billing required|subscription required|sign in to|log in to)\b/i.test(value)))
      return true;
    // A short badge leaf inside the row (e.g. an UPGRADE badge beside
    // the name) locks the row; description prose does not.
    return all("*", el).some((node) => {
      const text = clean(rawText(node));
      if (!text || text.length > 40) return false;
      if (all("*", node).some((child) =>
        clean(rawText(child)) && clean(rawText(child)) !== text)) return false;
      return badgePhrase(text) !== null;
    });
  }
  const checkedOf = (el) => el.getAttribute?.("aria-checked") === "true"
    || el.getAttribute?.("aria-selected") === "true";

  // Open a picker, read/select, and always try to leave it closed.
  async function closePicker(isOpen, trigger, deadline) {
    for (let attempt = 0; attempt < 3 && isOpen(); attempt++) {
      pressEscape();
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    if (isOpen() && trigger && visible(trigger) && !disabledOf(trigger)) {
      try { clickEl(trigger); } catch {}
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    return !isOpen();
  }
  async function openPicker({ trigger, options, deadline, guardFn }) {
    if (options().length
      && trigger?.getAttribute?.("aria-expanded") !== "false") return;
    if (options().length) {
      // Visible menu items while this trigger reports collapsed may be
      // a foreign menu; close them before opening the model picker.
      pressEscape();
      await waitFor(() => (options().length ? null : true),
        deadline, guardFn, 600);
      if (options().length) fail("BROWSER_LAYOUT_CHANGED");
    }
    if (!trigger) fail("BROWSER_LAYOUT_CHANGED");
    clickEl(trigger);
    const opened = await waitFor(
      () => (options().length ? true : null), deadline, guardFn, 5000);
    if (!opened) fail("BROWSER_LAYOUT_CHANGED");
  }

  // Assistant texts for selector-mapped sites; nested matches collapse
  // to the outermost element so one answer is never counted twice.
  function selectorAnswers(selector) {
    const found = all(selector).filter(visible);
    const outer = found.filter((el) =>
      !found.some((other) => other !== el && other.contains(el)));
    return { texts: outer.map(blockText).filter(Boolean), ambiguous: false };
  }
  // Shared Duck/Gemma picker flow. `rows()` returns selectable rows as
  // { el, label, value, locked }; discovery excludes locked rows and
  // selection matches value first, then the exact label.
  async function pickerDiscover({ trigger, options, rows, deadline, guardFn }) {
    await openPicker({ trigger, options, deadline, guardFn });
    try {
      const models = [];
      const seen = new Set();
      for (const row of rows()) {
        if (row.locked || !row.label || !row.value) continue;
        if (seen.has(row.value)) continue;
        seen.add(row.value);
        models.push({ label: row.label, value: row.value });
        if (models.length >= MAX_MODELS) break;
      }
      if (!models.length) fail("BROWSER_CATALOGUE_UNAVAILABLE");
      return models;
    } finally {
      await closePicker(() => options().length > 0, trigger, deadline);
    }
  }
  async function pickerSelect({ trigger, options, rows, model, deadline, guardFn }) {
    if (trigger && model.label && clean(rawText(trigger)) === model.label)
      return; // trigger label already proves this exact selection
    await openPicker({ trigger, options, deadline, guardFn });
    try {
      const selectable = rows().filter((row) => !row.locked);
      let matches = model.value
        ? selectable.filter((row) => row.value === model.value) : [];
      if (!matches.length && model.label)
        matches = selectable.filter((row) => row.label === model.label);
      if (!matches.length) fail("BROWSER_MODEL_UNAVAILABLE");
      if (matches.length > 1) fail("BROWSER_CATALOGUE_AMBIGUOUS");
      if (!checkedOf(matches[0].el)) {
        clickEl(matches[0].el, { allowName: true });
        const settled = await waitFor(() => (!options().length
          || rows().some((row) => row.value === matches[0].value
            && checkedOf(row.el))) ? true : null,
          deadline, guardFn, 5000);
        if (!settled) fail("BROWSER_LAYOUT_CHANGED");
      }
    } finally {
      await closePicker(() => options().length > 0, trigger, deadline);
    }
  }

  // ---- Duck.ai (guest composer; send label drifts Send/Ask) ----
  function duckAdapter() {
    const options = () => all("button[role='menuitemradio']").filter(visible);
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: clean(el.getAttribute("data-testid")) || optionLabel(el),
      locked: disabledOf(el)
    }));
    const trigger = () =>
      unique(all("button[data-testid='model-picker-button']").filter(visible));
    return {
      siteId: "duckai",
      composerCandidates: () =>
        all("textarea[name='user-prompt']").filter(visible),
      busy: () => all("button[aria-label='Stop generating']")
        .some((el) => visible(el) && !disabledOf(el)),
      answers: () => selectorAnswers(
        "h3[data-response-heading='active'] ~ div div.space-y-4.whitespace-normal"),
      sendCandidates: () => controls().filter((el) =>
        roleOf(el) === "button" && ["Send", "Ask"].includes(nameOf(el))
        && !disabledOf(el)),
      discover: (deadline, guardFn) => pickerDiscover(
        { trigger: trigger(), options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), options, rows, model, deadline, guardFn })
    };
  }

  // ---- Gemma AI (generic selectors bounded to the composer area) ----
  function gemmaAdapter() {
    const sendButtons = () =>
      all("button[aria-label='Send message']").filter(visible);
    const composerCandidates = () => {
      const boxes = all("textarea").filter((el) =>
        visible(el) && !disabledOf(el) && el.readOnly !== true);
      if (boxes.length <= 1) return boxes;
      const named = boxes.filter((el) =>
        /ask gemma/i.test(nameOf(el)));
      if (named.length === 1) return named;
      const send = unique(sendButtons());
      if (send && hasLayout()) {
        const sendRect = rectOf(send);
        const near = boxes.filter((el) => {
          const rect = rectOf(el);
          return Math.abs(rect.bottom - sendRect.bottom) <= 320
            && rect.left <= sendRect.right && rect.right >= sendRect.left - 320;
        });
        if (near.length === 1) return near;
      }
      return boxes; // ambiguous: caller fails closed
    };
    const trigger = () => {
      const candidates = all("button[aria-haspopup='menu']")
        .filter((el) => visible(el) && !disabledOf(el));
      if (candidates.length <= 1) return unique(candidates);
      const composer = unique(composerCandidates());
      if (composer) {
        // The model trigger shares a near ancestor with the composer;
        // a user/account menu elsewhere on the page does not.
        let node = composer.parentElement;
        for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
          const inside = candidates.filter((el) => node.contains(el));
          if (inside.length === 1) return inside[0];
          if (inside.length > 1 && depth >= 2) break;
        }
        if (hasLayout()) {
          const composerRect = rectOf(composer);
          const near = candidates.filter((el) => {
            const rect = rectOf(el);
            return Math.abs(rect.top - composerRect.top) <= 320
              || Math.abs(rect.bottom - composerRect.bottom) <= 320;
          });
          if (near.length === 1) return near[0];
        }
      }
      return null; // ambiguous trigger: fail closed
    };
    const options = () => all("[role='menuitem']").filter(visible);
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: optionLabel(el),
      locked: rowLocked(el)
    }));
    return {
      siteId: "gemma",
      composerCandidates,
      busy: () => all("button[aria-label^='Stop']")
        .some((el) => visible(el) && !disabledOf(el)),
      answers: () =>
        selectorAnswers(".chat-markdown.bg-transparent.text-foreground"),
      sendCandidates: () => sendButtons().filter((el) => !disabledOf(el)),
      discover: (deadline, guardFn) => pickerDiscover(
        { trigger: trigger(), options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), options, rows, model, deadline, guardFn })
    };
  }

  // ---- Arena (structural: Mode / Modality / Model dialog) ----
  function arenaAdapter() {
    const pickerDialogs = () => controls().filter((el) =>
      ["dialog", "alertdialog"].includes(roleOf(el))
      && (nameOf(el) === "Mention a model"
        || byRoleName(["combobox", "textbox"], ["Search models"], el).length > 0));
    const inPicker = (el) => pickerDialogs().some((dialog) => dialog.contains(el));
    const modeTriggers = () => controls().filter((el) =>
      roleOf(el) === "combobox" && !inPicker(el)
      && (nameOf(el) === "Mode"
        || (["Chat", "Agent"].includes(nameOf(el))
          && ["Chat", "Agent"].includes(clean(rawText(el) || el.value || "")))));
    const modeValue = (el) => {
      const text = clean(rawText(el));
      if (["Chat", "Agent"].includes(text)) return text;
      if (["Chat", "Agent"].includes(clean(el.value ?? "")))
        return clean(el.value);
      return ["Chat", "Agent"].includes(nameOf(el)) ? nameOf(el) : null;
    };
    const modalityTriggers = () => controls().filter((el) =>
      roleOf(el) === "button" && nameOf(el).startsWith("Modality: "));
    const modelTriggers = () => controls().filter((el) =>
      roleOf(el) === "button" && nameOf(el) === "Model" && !inPicker(el));
    const composerCandidates = () => {
      const boxes = controls().filter((el) =>
        roleOf(el) === "textbox" && !inPicker(el)
        && nameOf(el) !== "Search models"
        && (el.isContentEditable || el.tagName === "TEXTAREA"
          || el.tagName === "INPUT"));
      const ask = boxes.filter((el) =>
        nameOf(el).startsWith("Ask anything")
        || nameOf(el).startsWith("Ask followup"));
      return ask.length ? ask : boxes;
    };
    const mentions = () => controls().filter((el) =>
      ["button", "link"].includes(roleOf(el)) && !inPicker(el)
      && /^@\S/.test(nameOf(el))).map((el) => nameOf(el).slice(1));
    const busy = () => byRoleName(["button"], ["Stop"])
      .some((el) => !disabledOf(el))
      || all("div, span, p").some((el) => visible(el)
        && /^Generating(\.\.\.|…)?$/.test(clean(rawText(el)))
        && !all("*", el).some((child) =>
          clean(rawText(child)) === clean(rawText(el))));

    // Assistant scope: smallest ancestor of a Like button holding
    // exactly one Like+Dislike+Copy trio. A Like without such a scope
    // is ambiguous and fails closed. DOM order is newest-first.
    function extractLines(container) {
      const clone = container.cloneNode(true);
      for (const el of all("*", clone)) {
        const role = (el.getAttribute?.("role")
          || implicitRole(el) || "").toLowerCase();
        if (["button", "link"].includes(role)
          || el.getAttribute?.("aria-hidden") === "true") el.remove();
      }
      const blockTags = new Set(["P", "DIV", "LI", "PRE", "BLOCKQUOTE",
        "H1", "H2", "H3", "H4", "TR", "SECTION", "ARTICLE"]);
      let raw = "";
      const walk = (node) => {
        if (node.nodeType === 3) { raw += node.textContent; return; }
        const block = blockTags.has(node.tagName);
        if (block) raw += "\n";
        for (const child of node.childNodes) walk(child);
        if (block) raw += "\n";
      };
      walk(clone);
      return raw.split("\n").map((line) => line.trim()).filter(Boolean);
    }
    function answers(model) {
      const likes = byRoleName(["button"], ["Like"]);
      const found = [];
      const seenContainers = new Set();
      let ambiguous = false;
      for (const like of likes) {
        // Candidate scopes in climbing order. The smallest trio scope
        // may be only the action row, so keep climbing (while the
        // trio stays unique) until a scope carries answer text.
        const scopes = [];
        let node = like.parentElement;
        while (node && node !== document.body) {
          const names = controls(node)
            .filter((el) => roleOf(el) === "button").map(nameOf);
          const count = (name) => names.filter((n) => n === name).length;
          if (count("Like") > 1) break;
          if (count("Like") === 1 && count("Dislike") === 1
            && count("Copy") >= 1) scopes.push(node);
          node = node.parentElement;
        }
        if (!scopes.length) { ambiguous = true; continue; }
        let container = null;
        let lines = null;
        for (const scope of scopes) {
          const extracted = extractLines(scope);
          if (extracted.length) { container = scope; lines = extracted; break; }
        }
        if (!container) { ambiguous = true; continue; }
        if (seenContainers.has(container)) { ambiguous = true; continue; }
        seenContainers.add(container);
        // Strip a routed-model attribution line only when it exactly
        // names the selected model or is a single model-ID-shaped
        // token; anything else is answer text, never guessed away.
        const label = clean(model?.label || model?.value || "");
        if (lines.length > 1 && ((label
          && (lines[0] === label || lines[0].endsWith(` ${label}`)))
          || /^[A-Za-z][\w.-]*[-.][\w.-]*\d[\w.-]*$/.test(lines[0])))
          lines.shift();
        found.push(lines.join("\n").trim());
      }
      return { texts: found.reverse().filter(Boolean), ambiguous };
    }

    async function ensureModeChat(deadline, guardFn) {
      const trigger = await waitFor(() => unique(modeTriggers()),
        deadline, guardFn, 10000);
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED");
      const current = modeValue(trigger);
      if (current === "Chat") return;
      if (current !== "Agent") fail("BROWSER_LAYOUT_CHANGED");
      clickEl(trigger);
      const option = await waitFor(() => {
        const matches = controls().filter((el) =>
          roleOf(el) === "option" && !inPicker(el)
          && (nameOf(el) === "Chat" || nameOf(el).startsWith("Chat ")));
        return matches.length === 1 ? matches[0] : null;
      }, deadline, guardFn, 5000);
      if (!option) fail("BROWSER_LAYOUT_CHANGED");
      clickEl(option, { allowName: true });
      const settled = await waitFor(() => {
        const next = unique(modeTriggers());
        return next && modeValue(next) === "Chat" ? true : null;
      }, deadline, guardFn, 5000);
      if (!settled) fail("BROWSER_LAYOUT_CHANGED");
    }
    async function ensureModalityText(deadline, guardFn) {
      const trigger = await waitFor(() => unique(modalityTriggers()),
        deadline, guardFn, 10000);
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED");
      if (nameOf(trigger) === "Modality: Text") return;
      clickEl(trigger);
      try {
        const option = await waitFor(() => {
          const matches = controls().filter((el) =>
            roleOf(el) === "button" && !inPicker(el)
            && el !== trigger && !disabledOf(el)
            && (nameOf(el) === "Text"
              || (nameOf(el).startsWith("Text ")
                && !/[a-z0-9-]/.test(nameOf(el)[4] || ""))));
          return matches.length === 1 ? matches[0] : null;
        }, deadline, guardFn, 5000);
        if (!option) fail("BROWSER_LAYOUT_CHANGED");
        clickEl(option, { allowName: true });
        const settled = await waitFor(() => {
          const next = unique(modalityTriggers());
          return next && nameOf(next) === "Modality: Text" ? true : null;
        }, deadline, guardFn, 5000);
        if (!settled) fail("BROWSER_LAYOUT_CHANGED");
      } catch (error) {
        pressEscape();
        throw error;
      }
    }
    async function openPickerDialog(deadline, guardFn) {
      if (pickerDialogs().length === 1) return pickerDialogs()[0];
      if (pickerDialogs().length > 1) fail("BROWSER_LAYOUT_CHANGED");
      const trigger = unique(modelTriggers());
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED");
      clickEl(trigger);
      const dialog = await waitFor(
        () => unique(pickerDialogs()), deadline, guardFn, 5000);
      if (!dialog) fail("BROWSER_LAYOUT_CHANGED");
      const search = byRoleName(["combobox", "textbox"],
        ["Search models"], dialog);
      if (search.length === 1
        && clean(search[0].value ?? rawText(search[0])))
        fail("BROWSER_CATALOGUE_INCOMPLETE"); // narrowed list proves nothing
      return dialog;
    }
    const pickerOptions = (dialog) => all("*", dialog)
      .filter((el) => visible(el) && roleOf(el) === "option");
    const optionName = (el) => optionLabel(el);
    function scrollPicker(dialog) {
      const options = pickerOptions(dialog);
      let scroller = null;
      for (let node = options[0]?.parentElement;
        node && node !== document.body; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 4) {
          scroller = node; break;
        }
      }
      if (!scroller) return false;
      if (scroller.scrollTop + scroller.clientHeight
        >= scroller.scrollHeight - 4) return false;
      const before = scroller.scrollTop;
      scroller.scrollTop = Math.min(scroller.scrollHeight,
        before + scroller.clientHeight);
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      return scroller.scrollTop !== before;
    }
    async function prepare(deadline, guardFn) {
      await ensureModeChat(deadline, guardFn);
      await ensureModalityText(deadline, guardFn);
    }
    return {
      siteId: "arena",
      composerCandidates,
      busy,
      answers,
      sendCandidates: () => byRoleName(["button"], ["Send message"])
        .filter((el) => !disabledOf(el)),
      async discover(deadline, guardFn) {
        await prepare(deadline, guardFn);
        const dialog = await openPickerDialog(deadline, guardFn);
        try {
          const models = new Map();
          for (let step = 0; step < 60; step++) {
            guardFn();
            const snapshot = pickerOptions(dialog)
              .filter((el) => !disabledOf(el))
              .map(optionName).filter(Boolean);
            const counts = new Map();
            for (const label of snapshot)
              counts.set(label, (counts.get(label) || 0) + 1);
            if ([...counts.values()].some((count) => count > 1))
              fail("BROWSER_CATALOGUE_AMBIGUOUS");
            for (const label of snapshot)
              if (!models.has(label))
                models.set(label, { label, value: label });
            if (models.size >= MAX_MODELS) break;
            if (!scrollPicker(dialog)) break;
            await sleep(120);
          }
          if (!models.size) fail("BROWSER_CATALOGUE_UNAVAILABLE");
          return [...models.values()].slice(0, MAX_MODELS);
        } finally {
          await closePicker(() => pickerDialogs().length > 0,
            unique(modelTriggers()), deadline);
        }
      },
      async select(model, deadline, guardFn) {
        await prepare(deadline, guardFn);
        const label = clean(model.label || model.value);
        if (!label) fail("BROWSER_MODEL_UNAVAILABLE");
        const currentMentions = mentions();
        if (currentMentions.length === 1
          && currentMentions[0] === label) return;
        if (currentMentions.length)
          fail("BROWSER_LAYOUT_CHANGED"); // side-by-side/mention drift
        const dialog = await openPickerDialog(deadline, guardFn);
        try {
          for (let step = 0; step < 60; step++) {
            guardFn();
            const matches = pickerOptions(dialog).filter((el) =>
              !disabledOf(el) && optionName(el) === label);
            if (matches.length > 1) fail("BROWSER_CATALOGUE_AMBIGUOUS");
            if (matches.length === 1) {
              if (!checkedOf(matches[0]))
                clickEl(matches[0], { allowName: true });
              const closed = await waitFor(
                () => (pickerDialogs().length ? null : true),
                deadline, guardFn, 5000);
              if (!closed) fail("BROWSER_LAYOUT_CHANGED");
              return;
            }
            if (!scrollPicker(dialog)) break;
            await sleep(120);
          }
          fail("BROWSER_MODEL_UNAVAILABLE");
        } finally {
          await closePicker(() => pickerDialogs().length > 0,
            unique(modelTriggers()), deadline);
        }
      },
      // Done needs a new Like/Dislike/Copy trio plus the follow-up
      // composer; anything else is still generating or ambiguous.
      turnCandidate(baseline, ctx) {
        const { texts, ambiguous } = answers(ctx.model);
        if (ambiguous) return { kind: "ambiguous" };
        if (texts.length > baseline.count + 1) return { kind: "ambiguous" };
        if (texts.length !== baseline.count + 1) return { kind: "waiting" };
        const composer = unique(composerCandidates());
        if (!composer || !nameOf(composer).startsWith("Ask followup"))
          return { kind: "waiting" };
        const text = texts[texts.length - 1] || "";
        if (!text) return { kind: "waiting" };
        return { kind: "candidate", text, key: `${texts.length}:${text}` };
      }
    };
  }

  // ---- DeepSeek Chat (login-gated; DeepThink/Search toggles) ----
  const DEEPSEEK_MODES = [
    { label: "DeepSeek Chat (Search on)",
      value: "deepseek-chat:search-on+deepthink-off",
      search: true, deepThink: false },
    { label: "DeepSeek Chat (DeepThink + Search)",
      value: "deepseek-chat:search-on+deepthink-on",
      search: true, deepThink: true },
    { label: "DeepSeek Chat (DeepThink)",
      value: "deepseek-chat:search-off+deepthink-on",
      search: false, deepThink: true },
    { label: "DeepSeek Chat (Search off)",
      value: "deepseek-chat:search-off+deepthink-off",
      search: false, deepThink: false }
  ];
  function parseColor(value) {
    const match = String(value).match(/rgba?\(([^)]+)\)/i);
    if (!match) return null;
    const parts = match[1].split(/[,/\s]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n)))
      return null;
    return { r: parts[0], g: parts[1], b: parts[2],
      alpha: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1 };
  }
  // Styling-only toggle state: "on" is clearly blue with no saturated
  // non-blue contradiction, "off" is neutral only, else ambiguous.
  function toggleState(el) {
    const styles = [styleOf(el),
      ...all("*", el).slice(0, 8).map(styleOf)].filter(Boolean);
    if (!styles.length) return "ambiguous";
    const colors = styles.flatMap((style) =>
      ["color", "backgroundColor", "borderColor", "borderTopColor",
        "outlineColor", "boxShadow", "fill", "stroke"]
        .flatMap((key) => [...String(style[key] ?? "")
          .matchAll(/rgba?\([^)]+\)/gi)]
          .map((match) => parseColor(match[0])).filter(Boolean)))
      .filter((color) => color.alpha > 0.05);
    if (!colors.length) return "ambiguous";
    let blue = false, saturatedOther = false, neutral = false;
    for (const { r, g, b } of colors) {
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      if (b >= 110 && b - r >= 40 && b - g >= 18) blue = true;
      else if (spread >= 45) saturatedOther = true;
      else neutral = true;
    }
    if (blue && saturatedOther) return "ambiguous";
    if (blue) return "on";
    if (saturatedOther || !neutral) return "ambiguous";
    return "off";
  }
  function deepseekAdapter() {
    const composerCandidates = () => all("textarea").filter((el) =>
      visible(el) && el.getAttribute("placeholder") === "Message DeepSeek");
    const nearComposer = (rect, composerRect, padX = 90,
      padTop = 60, padBottom = 110) => !hasLayout() || (composerRect
      && rect.right >= composerRect.left - padX
      && rect.left <= composerRect.right + padX
      && rect.bottom >= composerRect.top - padTop
      && rect.top <= composerRect.bottom + padBottom);
    const clickable = (el) => el.tagName === "BUTTON"
      || el.getAttribute?.("role") === "button"
      || styleOf(el)?.cursor === "pointer";
    function toggle(label) {
      const composer = unique(composerCandidates());
      if (!composer) return { count: 0, el: null, state: "ambiguous" };
      const composerRect = rectOf(composer);
      const candidates = all("button, [role='button'], div, span")
        .filter((el) => visible(el) && clean(rawText(el)) === label
          && clickable(el)
          && nearComposer(rectOf(el), composerRect)
          && (!hasLayout()
            || rectOf(el).left + rectOf(el).width / 2
              < composerRect.left + composerRect.width / 2)
          && !all("*", el).some((child) =>
            clean(rawText(child)) === label && clickable(child)));
      if (candidates.length !== 1)
        return { count: candidates.length, el: null, state: "ambiguous" };
      return { count: 1, el: candidates[0], state: toggleState(candidates[0]) };
    }
    function unnamedButtons() {
      const composer = unique(composerCandidates());
      if (!composer) return [];
      const composerRect = rectOf(composer);
      return all("button").filter((el) => {
        if (!visible(el) || clean(rawText(el)) || nameOf(el)) return false;
        const rect = rectOf(el);
        if (!nearComposer(rect, composerRect)) return false;
        if (hasLayout()) {
          if (rect.left + rect.width / 2
            <= composerRect.left + composerRect.width / 2) return false;
          if (rect.width < 20 || rect.width > 72
            || rect.height < 20 || rect.height > 72) return false;
        }
        return true;
      }).sort((a, b) => {
        const ra = rectOf(a), rb = rectOf(b);
        return (ra.left + ra.width / 2) - (rb.left + rb.width / 2)
          || ra.right - rb.right;
      });
    }
    const animated = (el) => [el, ...all("*", el)]
      .some((node) => styleOf(node)?.animationName
        && styleOf(node).animationName !== "none");
    function busy() {
      const composer = unique(composerCandidates());
      if (!composer) return false;
      const composerRect = rectOf(composer);
      const send = unnamedButtons().at(-1);
      if (send && animated(send)) return true;
      return all("div, span, svg, button").some((el) => {
        if (!visible(el) || !animated(el)) return false;
        if (!hasLayout()) return false; // geometry proves the dots area
        const rect = rectOf(el);
        if (rect.width > 120 || rect.height > 48) return false;
        return rect.bottom <= composerRect.bottom + 30
          && rect.left >= composerRect.left - 140;
      });
    }
    // One answer per Read aloud + Usage cost pair; duplicated body
    // text (a11y double-render) collapses to a single copy.
    function answers() {
      const readAloud = all("button, [role='button']").filter((el) =>
        visible(el) && clean(rawText(el)) === "Read aloud");
      const usageCost = all("button, [role='button']").filter((el) =>
        visible(el) && /^Usage cost(\s|$)/.test(clean(rawText(el))));
      let ambiguous = readAloud.length !== usageCost.length;
      const texts = [];
      for (const marker of readAloud) {
        let node = marker.parentElement;
        let answer = null;
        for (let depth = 0; node && depth < 14;
          depth++, node = node.parentElement) {
          const markers = all("button, [role='button']", node).filter((el) =>
            visible(el) && clean(rawText(el)) === "Read aloud");
          const usages = all("button, [role='button']", node).filter((el) =>
            visible(el) && /^Usage cost(\s|$)/.test(clean(rawText(el))));
          if (markers.length !== 1 || usages.length !== 1) continue;
          const clone = node.cloneNode(true);
          for (const el of all("button, [role='button'], [aria-hidden='true']",
            clone)) el.remove();
          const lines = rawText(clone).split("\n")
            .map((line) => line.trim()).filter(Boolean)
            .filter((line) =>
              !/^(Read aloud|Usage cost.*|Copy|Edit)$/.test(line));
          let deduped = [];
          for (const line of lines)
            if (deduped.at(-1) !== line) deduped.push(line);
          if (deduped.length >= 2 && deduped.length % 2 === 0
            && deduped.slice(0, deduped.length / 2).join("\n")
              === deduped.slice(deduped.length / 2).join("\n"))
            deduped = deduped.slice(0, deduped.length / 2);
          let text = deduped.join("\n").trim();
          if (text.length >= 2 && text.length % 2 === 0
            && text.slice(0, text.length / 2) === text.slice(text.length / 2))
            text = text.slice(0, text.length / 2).trim();
          if (text) { answer = text; break; }
        }
        if (answer === null) ambiguous = true;
        else texts.push(answer);
      }
      return { texts, ambiguous };
    }
    function surface() {
      const composer = unique(composerCandidates());
      const deepThink = toggle("DeepThink");
      const search = toggle("Search");
      return { composer, deepThink, search };
    }
    function requireSurface() {
      const { composer, deepThink, search } = surface();
      if (!composer || disabledOf(composer) || composer.readOnly === true)
        fail("BROWSER_LAYOUT_CHANGED");
      if (deepThink.count !== 1 || search.count !== 1
        || deepThink.state === "ambiguous" || search.state === "ambiguous")
        fail("BROWSER_LAYOUT_CHANGED");
      return { composer, deepThink, search };
    }
    return {
      siteId: "deepseek",
      composerCandidates,
      busy,
      answers,
      // Send is the rightmost unnamed button near the composer
      // (attachment sits to its left); a tie for rightmost is
      // ambiguous and yields no candidate.
      sendCandidates() {
        const buttons = unnamedButtons().filter((el) => !disabledOf(el));
        if (!buttons.length) return [];
        if (hasLayout() && buttons.length > 1) {
          const last = rectOf(buttons.at(-1));
          const prev = rectOf(buttons.at(-2));
          if (Math.abs((last.left + last.width / 2)
            - (prev.left + prev.width / 2)) < 4) return [];
        }
        return [buttons.at(-1)];
      },
      async discover() {
        requireSurface();
        return DEEPSEEK_MODES.map(({ label, value }) => ({ label, value }));
      },
      async select(model, deadline, guardFn) {
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value && mode.value === model.value)
          || (model.label && mode.label === model.label));
        if (!desired) fail("BROWSER_MODEL_UNAVAILABLE");
        // Toggle only a mismatched control whose state is known,
        // verifying the styling state after each single click.
        for (const [key, label, want] of [
          ["deepThink", "DeepThink", desired.deepThink],
          ["search", "Search", desired.search]]) {
          let current = requireSurface()[key];
          if ((current.state === "on") === want) continue;
          clickEl(current.el, { allowName: true });
          const settled = await waitFor(() => {
            const next = toggle(label);
            return next.count === 1 && next.state !== "ambiguous"
              && (next.state === "on") === want ? true : null;
          }, deadline, guardFn, 3000);
          if (!settled) fail("BROWSER_LAYOUT_CHANGED");
          current = requireSurface()[key];
          if ((current.state === "on") !== want)
            fail("BROWSER_LAYOUT_CHANGED");
        }
        const { deepThink, search } = requireSurface();
        if ((deepThink.state === "on") !== desired.deepThink
          || (search.state === "on") !== desired.search)
          fail("BROWSER_LAYOUT_CHANGED");
      },
      // Done is exactly one new Read aloud + Usage cost pair.
      turnCandidate(baseline) {
        const { texts, ambiguous } = answers();
        if (ambiguous) return { kind: "ambiguous" };
        if (texts.length > baseline.count + 1) return { kind: "ambiguous" };
        if (texts.length !== baseline.count + 1) return { kind: "waiting" };
        const text = texts[texts.length - 1] || "";
        if (!text) return { kind: "waiting" };
        return { kind: "candidate", text, key: `${texts.length}:${text}` };
      }
    };
  }

  const ADAPTERS = {
    duckai: duckAdapter,
    gemma: gemmaAdapter,
    arena: arenaAdapter,
    deepseek: deepseekAdapter
  };

  // ---- bounded operations ----
  let opRunning = false;
  async function requireComposer(adapter, deadline, guardFn) {
    const composer = await waitFor(() => {
      const candidates = adapter.composerCandidates()
        .filter((el) => !disabledOf(el) && el.readOnly !== true);
      return candidates.length === 1 ? candidates[0] : null;
    }, deadline, guardFn, 15000);
    if (!composer) fail("BROWSER_LAYOUT_CHANGED");
    return composer;
  }
  function validateModels(models) {
    if (!Array.isArray(models) || !models.length)
      fail("BROWSER_CATALOGUE_UNAVAILABLE");
    const cleanModels = models.slice(0, MAX_MODELS).map((model) => ({
      label: clean(model?.label).slice(0, 200),
      value: clean(model?.value).slice(0, 200)
    })).filter((model) => model.label && model.value);
    if (!cleanModels.length) fail("BROWSER_CATALOGUE_UNAVAILABLE");
    return cleanModels;
  }
  async function discoverModels(adapter, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const guardFn = () => guard(adapter, false);
    guardFn();
    await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
    return { ok: true, models: validateModels(
      await adapter.discover(deadline, guardFn)) };
  }
  function genericCandidate(adapter, baseline, ctx) {
    const { texts, ambiguous } = adapter.answers(ctx.model);
    if (ambiguous) return { kind: "ambiguous" };
    if (texts.length > baseline.count + 1) return { kind: "ambiguous" };
    const last = texts[texts.length - 1] || "";
    if (!last) return { kind: "waiting" };
    if (texts.length === baseline.count + 1)
      return { kind: "candidate", text: last, key: `${texts.length}:${last}` };
    // Some surfaces keep a single assistant element across turns, so a
    // changed last text (or an identical reply after proven busy +
    // cleared composer) is the new turn.
    if (baseline.count > 0 && texts.length === baseline.count
      && (last !== baseline.last || (ctx.sawBusy && ctx.composerCleared)))
      return { kind: "candidate", text: last, key: `${texts.length}:${last}` };
    return { kind: "waiting" };
  }
  async function chatTurn(adapter, model, prompt, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const guardFn = () => guard(adapter, false);
    guardFn();
    await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
    await adapter.select(model, deadline, guardFn);
    guardFn();
    const composer = await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
    const before = adapter.answers(model);
    if (before.ambiguous) fail("BROWSER_AMBIGUOUS_RESPONSE");
    const baseline = {
      count: before.texts.length,
      last: before.texts[before.texts.length - 1] || ""
    };
    if (clean(composerValue(composer))) fail("BROWSER_CHAT_NOT_EMPTY");
    let filled = false;
    let send;
    try {
      await fillComposer(composer, prompt, deadline, guardFn);
      filled = true;
      guardFn();
      send = await waitFor(() => {
        const candidates = adapter.sendCandidates();
        return candidates.length === 1 ? candidates[0] : null;
      }, deadline, guardFn, 5000);
      if (!send) fail("BROWSER_LAYOUT_CHANGED");
      if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
      if (clean(composerValue(composer)) !== clean(prompt))
        fail("BROWSER_LAYOUT_CHANGED");
    } catch (error) {
      // Pre-dispatch failure: remove only our own proven draft.
      if (filled && clean(composerValue(composer)) === clean(prompt)) {
        try { setComposerValue(composer, ""); } catch {}
      }
      throw error;
    }
    // Dispatch exactly once. From here every failure is dispatched:
    // true and the turn is never resent.
    const ctx = { model, sawBusy: false, composerCleared: false };
    try { clickEl(send, { allowName: true }); }
    catch { fail("BROWSER_TURN_UNCERTAIN", true); }
    let stableKey = null;
    let stableSince = null;
    let ambiguousSince = null;
    for (;;) {
      const busy = adapter.busy();
      if (busy) ctx.sawBusy = true;
      const currentComposer = unique(adapter.composerCandidates());
      const composerEmpty = currentComposer
        ? !clean(composerValue(currentComposer)) : false;
      if (composerEmpty) ctx.composerCleared = true;
      const candidate = adapter.turnCandidate
        ? adapter.turnCandidate(baseline, ctx)
        : genericCandidate(adapter, baseline, ctx);
      if (candidate.kind === "candidate" && !busy && composerEmpty) {
        ambiguousSince = null;
        if (stableKey !== candidate.key) {
          stableKey = candidate.key;
          stableSince = Date.now();
        } else if (Date.now() - stableSince >= STABLE_MS) {
          return { ok: true,
            text: candidate.text.slice(0, MAX_TEXT_CHARS),
            dispatched: true };
        }
      } else if (candidate.kind === "ambiguous" && !busy) {
        stableKey = null;
        ambiguousSince ??= Date.now();
        if (Date.now() - ambiguousSince >= STABLE_MS)
          fail("BROWSER_AMBIGUOUS_RESPONSE", true);
      } else {
        stableKey = null;
        ambiguousSince = null;
      }
      if (Date.now() >= deadline) fail("BROWSER_TURN_UNCERTAIN", true);
      guard(adapter, true);
      await sleep(Math.min(POLL_MS,
        Math.max(1, deadline - Date.now())));
    }
  }
  async function runOp(message) {
    const siteId = message?.siteId;
    if (!SUPPORTED.has(siteId)) fail("BROWSER_MAPPING_REQUIRED");
    if (SITE_BY_ORIGIN[location.origin] !== siteId)
      fail("BROWSER_REQUEST_INVALID");
    if (opRunning) fail("BROWSER_CONVERSATION_BUSY");
    opRunning = true;
    try {
      const adapter = ADAPTERS[siteId]();
      if (message.op === "discover-models") {
        return await discoverModels(adapter,
          clampTimeout(message.timeoutMs, 30000, 120000));
      }
      if (message.op === "chat-turn") {
        const model = {
          label: clean(message.model?.label).slice(0, 200),
          value: clean(message.model?.value).slice(0, 200)
        };
        const prompt = typeof message.prompt === "string"
          ? message.prompt : "";
        if ((!model.label && !model.value) || !clean(prompt)
          || prompt.length > MAX_PROMPT_CHARS)
          fail("BROWSER_REQUEST_INVALID");
        return await chatTurn(adapter, model, prompt,
          clampTimeout(message.timeoutMs, 180000, 300000));
      }
      fail("BROWSER_REQUEST_INVALID");
    } finally {
      opRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "maxrouter-op") {
      runOp(message).then(sendResponse, (error) => {
        sendResponse({
          ok: false,
          error: error instanceof OpError ? error.code
            : "BROWSER_LAYOUT_CHANGED",
          dispatched: error instanceof OpError
            ? error.dispatched : false
        });
      });
      return true; // async response
    }
    if (message?.type !== "maxrouter-state") return false;
    // Read-only state probe. It never clicks, types, reads cookies, or
    // solves a human-verification challenge; the user handles
    // verification manually in this same already-open browser tab.
    const title = document.title || "";
    const text = (document.body?.innerText || "").slice(0, 4000);
    const challenge = /just a moment|security verification|verify you are human|checking your browser/i.test(`${title}\n${text}`);
    const composer = document.querySelector("textarea, [contenteditable='true'], input[type='text']");
    const password = document.querySelector("input[type='password']");
    const loginControl = [...document.querySelectorAll("a, button")].some((el) =>
      /^(log in|sign in|continue with google|log in with google)$/i.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
    // A guest composer can coexist with an optional Log in control, so
    // only a password form or login wall without a composer is
    // login-required. The browser keeps its own signed-in session; no
    // cookie is read/copied.
    const loginRequired = Boolean(password || (loginControl && !composer));
    sendResponse({ state: challenge ? "challenge" : loginRequired ? "login-required" : composer ? "ready" : document.readyState === "complete" ? "unknown" : "loading" });
    return false;
  });
})();
