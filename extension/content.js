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
  // Selector-mapped sites (Duck/Gemma) have no done marker, so a
  // burst pause with Stop detached must hold far longer before a
  // partial may final — the isolated driver requires 2.5 s there.
  const GENERIC_STABLE_MS = 2500;

  // Closed stage enum: a layout/catalogue failure names WHICH
  // control broke, so one bug bundle is enough to fix the map
  // (owner evidence 2026-12-23: bare codes, no stage, no fix).
  const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "composer", "catalogue-validate", "send"]);
  // Closed-enum LOGIN_REQUIRED/quota sub-causes (never page text):
  // which exact gate was observed, for precise monitor guidance.
  const AUTH_STATES = new Set(["guest-quota", "quota-limit",
    "login-wall", "password-form", "sign-in-control", "sign-in-page",
    "session-expired", "off-origin-redirect"]);
  class OpError extends Error {
    constructor(code, dispatched = false, stage = null, evidence = null) {
      super(code);
      this.code = code;
      this.dispatched = dispatched === true;
      this.stage = ERROR_STAGES.has(stage) ? stage : null;
      this.authState = AUTH_STATES.has(evidence?.authState)
        ? evidence.authState : null;
      this.quotaGate = ["guest", "limit"].includes(evidence?.quotaGate)
        ? evidence.quotaGate : null;
      // Exact rejected field (closed bridge vocabulary), e.g. a
      // timeoutMs past the aligned bound is named, never clamped
      // silently to a different deadline than the host asked for.
      this.field = ["timeoutMs", "model", "prompt", "siteId"]
        .includes(evidence?.field) ? evidence.field : null;
    }
  }
  const fail = (code, dispatched = false, stage = null,
    evidence = null) => {
    throw new OpError(code, dispatched, stage, evidence);
  };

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
  // A guard pass computes the visible-control list ONCE and shares
  // it through every sub-check (snapshot). Re-scanning the whole
  // document per sub-check (and per answer ancestor) made the
  // 150 ms poll quadratic in conversation size (M9).
  const controls = (root = document, snapshot = null) =>
    snapshot && root === document ? snapshot
    : all("button, a, [role], textarea, input, select, [contenteditable]", root)
      .filter((el) => visible(el) && roleOf(el));
  const byRoleName = (roles, names, root = document, snapshot = null) =>
    controls(root, snapshot)
      .filter((el) => roles.includes(roleOf(el)) && names.includes(nameOf(el)));
  const unique = (list) => (list.length === 1 ? list[0] : null);

  // Never click a human-choice control, whatever a caller resolved.
  const FORBIDDEN_CLICK = /^(log in|sign in|sign up|continue with google|log in with google|login with apple|verify( you are human| your account)?|i am human|accept( all)?|i accept|accept (&|and) continue|agree|i agree|agree (&|and) continue|terms( of service)?)$/i;
  function clickEl(el, { allowName = false } = {}) {
    if (!el || disabledOf(el)) fail("BROWSER_LAYOUT_CHANGED", false, "click-target");
    if (!allowName && FORBIDDEN_CLICK.test(nameOf(el)))
      fail("BROWSER_LAYOUT_CHANGED", false, "click-forbidden");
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
  // Interstitial titles are exact shapes, never substrings: a user
  // conversation titled "Security verification help" is not a
  // challenge, and quoted challenge prose in an answer beside a
  // live composer is not one either (isolated ui.mjs rule:
  // structural detection, never page-text guessing).
  const INTERSTITIAL_TITLE = /^(just a moment|attention required|checking your browser|security verification)([.!\u2026]+)?(\s*[|\u00b7-]\s*cloudflare)?$/i;
  const isPickerDialog = (el) => nameOf(el) === "Mention a model"
    || byRoleName(["combobox", "textbox"], ["Search models"], el).length > 0;
  const pickerDialogsOf = (snapshot) => controls(document, snapshot)
    .filter((el) => ["dialog", "alertdialog"].includes(roleOf(el))
      && isPickerDialog(el));
  function challengePresent(adapter, snapshot = null) {
    if (INTERSTITIAL_TITLE.test(clean(document.title || ""))) return true;
    // A verification modal over the chat is structural: dialog
    // scope, never the model picker, never answer prose.
    if (controls(document, snapshot).some((el) =>
      ["dialog", "alertdialog"].includes(roleOf(el))
      && !isPickerDialog(el)
      && /verify (you are human|your identity)|security verification|checking your browser/i
        .test(clean(rawText(el)).slice(0, 600)))) return true;
    if (all("iframe[src*='hcaptcha'], iframe[title*='hCaptcha'], "
      + "iframe[src*='recaptcha'], iframe[title*='reCAPTCHA'], "
      + "iframe[src*='challenges.cloudflare.com'], iframe[src*='turnstile'], "
      + ".cf-turnstile")
      .some((frame) => {
        if (!visible(frame)) return false;
        // The permanent reCAPTCHA badge is not an interactive check.
        if ((frame.getAttribute("src") || "").includes("size=invisible")) return false;
        if (frame.closest?.(".grecaptcha-badge")) return false;
        if (!hasLayout()) return true;
        const rect = rectOf(frame);
        return rect.width >= 100 && rect.height >= 40;
      })) return true;
    // Body prose counts only with no live composer (the bare
    // interstitial shape); beside a composer it is quoted text.
    if (adapter && adapter.composerCandidates(snapshot).length) return false;
    return /just a moment|security verification|verify you are human|checking your browser/i
      .test(rawText(document.body).slice(0, 4000));
  }
  function termsPresent(siteId, snapshot = null) {
    return controls(document, snapshot).some((el) => {
      if (!["dialog", "alertdialog"].includes(roleOf(el))) return false;
      // Picker descriptions may mention terms; the picker is not a
      // Terms gate (arena-driver excludes its picker dialog too).
      if (isPickerDialog(el)) return false;
      if (!/\bterms\b/i.test(rawText(el))) return false;
      if (siteId === "arena") return true;
      return byRoleName(["button"],
        ["Agree", "I agree", "Accept", "Accept all", "I accept",
          "Accept & continue", "Accept and continue",
          "Agree & continue", "Agree and continue", "Continue"], el).length > 0;
    });
  }
  // Exact login sub-cause, or null. Visibility is already enforced
  // by visible()/controls(): a hidden login form never gates.
  function loginCause(adapter, snapshot = null) {
    const password = all("input[type='password']").some(visible);
    if (adapter.siteId === "arena") {
      // Reviewed Arena shape: any visible sign-in control means the
      // signed-in surface is not proven (arena-driver loginAbsent).
      if (password) return "password-form";
      const dialogs = pickerDialogsOf(snapshot);
      return byRoleName(["button", "link"],
        ["Sign in", "Log in", "Continue with Google", "Sign up"],
        document, snapshot)
        .some((el) => !dialogs.some((dialog) => dialog.contains(el)))
        ? "sign-in-control" : null;
    }
    if (password) return "password-form";
    if (adapter.siteId === "deepseek"
      && location.pathname === "/sign_in") return "sign-in-page";
    // A guest composer may coexist with an optional Log in control.
    const dialogs = pickerDialogsOf(snapshot);
    const loginControl = byRoleName(["button", "link"],
      ["Log in", "Sign in", "Continue with Google", "Log in with Google",
        "Login with Apple"], document, snapshot)
      .some((el) => !dialogs.some((dialog) => dialog.contains(el)));
    return loginControl && adapter.composerCandidates(snapshot).length === 0
      ? "login-wall" : null;
  }
  const loginPresent = (adapter, snapshot = null) =>
    loginCause(adapter, snapshot) !== null;
  // Gemma quota gate, mirroring ui.mjs hasGemmaQuotaGate: a short
  // visible banner container holding the exact guest-quota text (or
  // a quota/usage-limit-reached shape) plus its sign-in/upgrade
  // action, in the composer neighbourhood. A quoted phrase inside a
  // chat message (long container, no action, far from the composer)
  // never counts. Guest = login stop; limit = rate-limit stop.
  function gemmaQuotaGate(adapter, snapshot = null) {
    if (adapter.siteId !== "gemma") return null;
    const composers = adapter.composerCandidates(snapshot);
    if (!composers.length) return null;
    const labelsOf = (el) => [el.getAttribute?.("aria-label"),
      rawText(el), el.getAttribute?.("title")]
      .map((label) => clean(label).toLowerCase()).filter(Boolean);
    const guestText = "Guest quota exceeded. Please sign in to continue.";
    const guestShape = (text) => text.includes(guestText)
      || /guest quota\b[^.]{0,60}\bsign in to continue/i.test(text);
    const limitText = (text) =>
      /\b(quota|usage limit|daily limit|rate limit|message limit)\b[^.]{0,60}\b(exceeded|reached)\b/i.test(text)
      || /\b(exceeded|reached)\b[^.]{0,40}\b(quota|usage limit|daily limit|rate limit|message limit)\b/i.test(text);
    for (const kind of ["guest", "limit"]) {
      for (const button of controls(document, snapshot)) {
        if (!["button", "link"].includes(roleOf(button))) continue;
        const labels = labelsOf(button);
        const action = kind === "guest"
          ? labels.some((label) => /^continue with google\b/.test(label))
          : labels.some((label) =>
              /^(upgrade|sign in|log in|login|continue with google|subscribe|get more)\b/.test(label));
        if (!action || disabledOf(button)) continue;
        for (let node = button.parentElement, depth = 0;
          node && depth < 6; node = node.parentElement, depth++) {
          if (!visible(node)) continue;
          const text = clean(rawText(node));
          if (text.length > 220) continue;
          if (kind === "guest" ? !guestShape(text)
            : !limitText(text) || guestShape(text)) continue;
          if (node.closest?.("dialog, [role='dialog'], header, nav, aside")
            && kind === "limit") continue;
          if (!hasLayout()) return kind;
          const rect = rectOf(node);
          for (const composer of composers) {
            const cRect = rectOf(composer);
            const overlapX = Math.min(rect.right, cRect.right)
              - Math.max(rect.left, cRect.left);
            if (overlapX <= 0) continue;
            if (rect.bottom > cRect.bottom + 40
              || cRect.top - rect.bottom > (kind === "guest" ? 480 : 200))
              continue;
            return kind;
          }
        }
      }
    }
    return null;
  }
  // Like/Dislike/Copy counts per ancestor element, computed in one
  // pass over the trio buttons (each walks its own ancestor chain).
  // The old shape re-scanned every ancestor's whole subtree for
  // every Like button: quadratic in answer count, twice per poll.
  function trioCounts(snapshot = null) {
    const counts = new Map();
    const likes = [];
    for (const el of controls(document, snapshot)) {
      if (roleOf(el) !== "button") continue;
      const name = nameOf(el);
      if (!["Like", "Dislike", "Copy"].includes(name)) continue;
      if (name === "Like") likes.push(el);
      for (let node = el.parentElement;
        node && node !== document.body; node = node.parentElement) {
        let entry = counts.get(node);
        if (!entry) { entry = { Like: 0, Dislike: 0, Copy: 0 };
          counts.set(node, entry); }
        entry[name]++;
      }
    }
    return { counts, likes };
  }
  const isTrioScope = (entry) => entry && entry.Like === 1
    && entry.Dislike === 1 && entry.Copy >= 1;

  // Arena quota gate, mirroring arena-driver's scoped snapshot: an
  // alert/status/live/dialog surface (never the picker, never quoted
  // answer prose) carrying a quota/limit shape. Without this the
  // existing-browser Arena path dispatched into a limit banner or
  // misdiagnosed it as a layout change.
  function arenaQuotaGate(adapter, snapshot = null) {
    if (adapter.siteId !== "arena") return null;
    // Answer containers are the smallest Like+Dislike+Copy trio
    // scopes (arena-driver shape); quoted quota prose inside one
    // never counts, a banner beside the answers still does.
    const { counts, likes } = trioCounts(snapshot);
    const answerContainers = [];
    for (const like of likes) {
      let node = like.parentElement;
      while (node && node !== document.body) {
        const entry = counts.get(node);
        if (entry && entry.Like > 1) break;
        if (isTrioScope(entry)) { answerContainers.push(node); break; }
        node = node.parentElement;
      }
    }
    const inAnswer = (el) =>
      answerContainers.some((container) => container.contains(el));
    const pickerDialogs = pickerDialogsOf(snapshot);
    const inPicker = (el) =>
      pickerDialogs.some((dialog) => dialog.contains(el));
    const surfaces = all("[role='alert'], [role='status'], "
      + "[aria-live='polite'], [aria-live='assertive'], "
      + "[role='dialog'], [role='alertdialog']")
      .filter((el) => visible(el) && !isPickerDialog(el)
        && !inPicker(el) && !inAnswer(el));
    // Fixed/sticky short banner near the composer (arena-driver
    // shape): a plain-div quota bar with no live role still gates.
    const composer = unique(adapter.composerCandidates(snapshot));
    if (composer) {
      const cRect = rectOf(composer);
      for (const el of all("div, p, span")) {
        const position = styleOf(el)?.position;
        if (position !== "fixed" && position !== "sticky") continue;
        if (!visible(el)) continue;
        if (inAnswer(el) || inPicker(el)) continue;
        const text = clean(rawText(el));
        if (text.length < 8 || text.length > 300) continue;
        // Smallest element carrying the text wins; a direct child
        // with the same text is that smaller element (checking all
        // descendants was quadratic in page size).
        if ([...el.children].some((child) => clean(rawText(child)) === text))
          continue;
        if (hasLayout()) {
          const rect = rectOf(el);
          if (rect.right < cRect.left - 40 || rect.left > cRect.right + 40
            || rect.bottom < cRect.top - 180 || rect.top > cRect.bottom + 40)
            continue;
        }
        surfaces.push(el);
      }
    }
    for (const el of surfaces) {
      const text = clean(rawText(el));
      if (!text || text.length > 600) continue;
      if (/quota|usage limit|limit reached|out of (?:free )?(?:messages|credits)/i
        .test(text)) return "limit";
    }
    return null;
  }
  // DeepSeek quota/capacity gate, mirroring deepseek-driver's
  // scoped scan: alert/dialog/assertive surfaces plus a fixed/
  // sticky short banner near the composer. Without it the
  // existing-browser path dispatched into a daily-limit banner and
  // reported the refused turn as uncertain instead of rate-limited.
  function deepseekQuotaGate(adapter, snapshot = null) {
    if (adapter.siteId !== "deepseek") return null;
    const surfaces = all("[role='alert'], [role='dialog'], "
      + "[role='alertdialog'], [aria-live='assertive']")
      .filter((el) => visible(el) && !isPickerDialog(el));
    const composer = unique(adapter.composerCandidates(snapshot));
    if (composer) {
      const cRect = rectOf(composer);
      for (const el of all("div, p, span")) {
        const position = styleOf(el)?.position;
        if (position !== "fixed" && position !== "sticky") continue;
        if (!visible(el)) continue;
        const text = clean(rawText(el));
        if (text.length < 8 || text.length > 300) continue;
        if ([...el.children].some((child) => clean(rawText(child)) === text))
          continue;
        if (hasLayout()) {
          const rect = rectOf(el);
          if (rect.right < cRect.left - 40 || rect.left > cRect.right + 40
            || rect.bottom < cRect.top - 180 || rect.top > cRect.bottom + 40)
            continue;
        }
        surfaces.push(el);
      }
    }
    const gateText = surfaces.map((el) => clean(rawText(el)))
      .filter((text) => text && text.length <= 600).join("\n");
    if (/daily (?:usage )?limit|usage limit|quota|too many (?:requests|messages)|rate limit/i
      .test(gateText)) return "limit";
    if (/server (?:is )?busy|capacity|try again later/i.test(gateText))
      return "limit";
    if (/verify your account|verification code|session (?:has )?expired|please log in|sign in to continue/i
      .test(gateText)) return "login";
    return null;
  }
  // The one gate verdict shared by the op guard and the read-only
  // state probe, in the guard's exact precedence order. The probe
  // previously reported "ready" whenever a visible composer
  // existed, even beside a login wall, quota banner or challenge
  // the op guard would refuse on, so Connect proceeded on a false
  // ready and failed later with a flattened cause. Returns
  // { code, state, authState?, quotaGate? } or null when clear.
  function gateState(adapter, snapshot = null) {
    const snap = snapshot ?? controls();
    if (challengePresent(adapter, snap))
      return { code: "BROWSER_CAPTCHA_REQUIRED", state: "challenge" };
    if (termsPresent(adapter.siteId, snap))
      return { code: "BROWSER_TERMS_REQUIRED", state: "terms-required" };
    if (arenaQuotaGate(adapter, snap))
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit" };
    const deepseekQuota = deepseekQuotaGate(adapter, snap);
    if (deepseekQuota === "limit")
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit" };
    if (deepseekQuota === "login")
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: "session-expired" };
    const quota = gemmaQuotaGate(adapter, snap);
    if (quota === "guest")
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: "guest-quota", quotaGate: "guest" };
    if (quota === "limit")
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit" };
    const cause = loginCause(adapter, snap);
    if (cause)
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: cause };
    return null;
  }
  function guard(adapter, dispatched = false) {
    // One visible-control snapshot per guard pass, shared by every
    // sub-check; the DOM cannot change during this synchronous
    // pass, so sharing cannot stale a fail-closed decision.
    const gate = gateState(adapter, controls());
    if (gate) fail(gate.code, dispatched, null,
      { authState: gate.authState, quotaGate: gate.quotaGate });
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
  // Exact-draft identity, mirroring ui.mjs normalizeComposerDraft:
  // only editor artifacts (CRLF, trailing whitespace) normalize.
  // Collapsing all whitespace would prove a rewritten prompt equal
  // and dispatch altered text.
  const normalizeDraft = (text) => String(text ?? "")
    .replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  async function fillComposer(el, prompt, deadline, guardFn) {
    // One refill is allowed pre-dispatch if hydration wipes the draft;
    // a value that never proves equal to the prompt fails closed.
    // The composer is re-checked immediately before EVERY fill: a
    // draft the user typed while selection/fill-proof was waiting
    // is theirs and is never overwritten (M11 check-then-fill race).
    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = composerValue(el);
      if (clean(existing)
        && normalizeDraft(existing) !== normalizeDraft(prompt))
        fail("BROWSER_CHAT_NOT_EMPTY");
      setComposerValue(el, prompt);
      // Synchronous transformation (site rewrites the text in its
      // input handler): no user input can have intervened yet, so
      // remove our prompt at once instead of leaving it exposed in
      // the composer (draft autosave) on a pre-dispatch failure.
      const immediate = composerValue(el);
      if (clean(immediate)
        && normalizeDraft(immediate) !== normalizeDraft(prompt)) {
        try { setComposerValue(el, ""); } catch {}
        fail("BROWSER_LAYOUT_CHANGED", false, "composer-fill");
      }
      let proven = false;
      try {
        // Poll the proof: foreign text appearing while we wait is
        // a user draft (or an async site rewrite, indistinguishable
        // from one) and stops the fill precisely, never a refill
        // over it.
        const proofEnd = Math.min(deadline, Date.now() + 2000);
        for (;;) {
          guardFn?.();
          const value = composerValue(el);
          if (normalizeDraft(value) === normalizeDraft(prompt)) {
            proven = true; break;
          }
          if (clean(value)) fail("BROWSER_CHAT_NOT_EMPTY");
          if (Date.now() >= proofEnd) break;
          await sleep(Math.min(POLL_MS,
            Math.max(1, proofEnd - Date.now())));
        }
      } catch (error) {
        // Gate/layout stop while our proven prompt sits in the
        // composer: take it back out before refusing.
        if (normalizeDraft(composerValue(el)) === normalizeDraft(prompt)) {
          try { setComposerValue(el, ""); } catch {}
        }
        throw error;
      }
      if (proven) return;
      // Wiped (empty) is the only refillable state; foreign text
      // already refused above as BROWSER_CHAT_NOT_EMPTY.
    }
    // Never leave our own prompt behind on a fill failure.
    if (normalizeDraft(composerValue(el)) === normalizeDraft(prompt)) {
      try { setComposerValue(el, ""); } catch {}
    }
    fail("BROWSER_LAYOUT_CHANGED", false, "composer-fill");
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
    if (labels.some((value) =>
      /(^|[,;:\u2014\u2013-]\s*)upgrade(\s+(to|for|only|plan|required|needed|unlock|access|feature|features|model|models|tier|subscription|users?|members?)\b|\s*$|[,;:])/i.test(value)
      || /(^|[,;:—–-]\s*)locked\b/i.test(value)
      || /\b(paywall|members only|billing required|subscription required|sign in to|log in to)\b/i.test(value)))
      return true;
    // An exact badge line beside the name line (e.g. "Claude Pro" /
    // "UPGRADE" as plain text, no badge element) locks the row; a
    // lone badge word as the whole row is a model name, not a badge.
    const rowLines = linesOf(el);
    if (rowLines.length > 1 && rowLines.some((line) =>
      LOCKED_BADGES.has(clean(line).toLowerCase()
        .replace(/^[^a-z0-9]+/, "").replace(/[^a-z0-9]+$/, ""))))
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
  // Escape / a trigger click can also dismiss a human gate
  // (challenge, Terms, login) that appeared over the picker, so
  // closing is skipped entirely while the guard reports a gate:
  // the gate is the user's to handle, never ours to dismiss.
  async function closePicker(isOpen, trigger, deadline, guardFn = null) {
    // Re-check before every dismissal attempt, not only at entry:
    // a gate that appears in response to the first Escape (menu
    // stays open under it) must not be dismissed by the second
    // Escape or by the trigger click.
    const gateUp = () => {
      if (!guardFn) return false;
      try { guardFn(); return false; } catch { return true; }
    };
    for (let attempt = 0; attempt < 3 && isOpen(); attempt++) {
      if (gateUp()) return false;
      pressEscape();
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    if (isOpen() && !gateUp() && trigger && visible(trigger)
      && !disabledOf(trigger)) {
      try { clickEl(trigger); } catch {}
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    return !isOpen();
  }
  async function openPicker({ trigger, options, deadline, guardFn }) {
    if (options().length) {
      // Pre-existing menu items are never accepted as this picker's
      // catalogue: they may be a foreign menu (account/billing)
      // while the model trigger is collapsed or unlabelled (M10).
      // Close whatever is open, prove it gone, then open the model
      // picker ourselves so the rows read are the ones our click
      // produced. A gate up at this point stops us before Escape.
      guardFn?.();
      pressEscape();
      await waitFor(() => (options().length ? null : true),
        deadline, guardFn, 600);
      if (options().length) fail("BROWSER_LAYOUT_CHANGED", false, "picker-already-open");
    }
    if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "picker-trigger");
    clickEl(trigger);
    const opened = await waitFor(
      () => (options().length ? true : null), deadline, guardFn, 5000);
    if (!opened) fail("BROWSER_LAYOUT_CHANGED", false, "picker-open");
  }

  // Assistant texts for selector-mapped sites; nested matches collapse
  // to the outermost element so one answer is never counted twice.
  function selectorAnswers(selector) {
    const found = all(selector).filter(visible);
    const outer = found.filter((el) =>
      !found.some((other) => other !== el && other.contains(el)));
    return { texts: outer.map(blockText).filter(Boolean), ambiguous: false };
  }
  // Bounded scroll of the already-mapped picker's own scrollable
  // ancestor (the container holding the mapped option rows; no new
  // selector is invented). Returns false at the bottom / when the
  // picker does not scroll, so a virtualized catalogue is read to
  // its end instead of a partial window reported as complete.
  function pickerScroller(options) {
    let node = options()[0]?.parentElement;
    for (; node && node !== document.body; node = node.parentElement)
      if (node.scrollHeight > node.clientHeight + 4) return node;
    return null;
  }
  function scrollPickerOptions(options) {
    const scroller = pickerScroller(options);
    if (!scroller) return false;
    if (scroller.scrollTop + scroller.clientHeight
      >= scroller.scrollHeight - 4) return false;
    const before = scroller.scrollTop;
    scroller.scrollTop = Math.min(scroller.scrollHeight,
      before + scroller.clientHeight);
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return scroller.scrollTop !== before;
  }
  // When the trigger names its menu (aria-controls / aria-owns),
  // rows outside that container are a foreign menu, never models.
  const menuScoped = (triggerEl, els) => {
    const id = triggerEl?.getAttribute?.("aria-controls")
      || triggerEl?.getAttribute?.("aria-owns");
    const box = id ? document.getElementById(id) : null;
    return box ? els.filter((el) => box.contains(el)) : els;
  };

  // Shared Duck/Gemma picker flow. `rows()` returns selectable rows as
  // { el, label, value, locked }; discovery excludes locked rows and
  // selection matches value first, then the exact label.
  async function pickerDiscover({ trigger, triggerOf, options, rows, deadline, guardFn }) {
    const currentTrigger = () => (triggerOf ? triggerOf() : trigger);
    await openPicker({ trigger: currentTrigger(), options, deadline, guardFn });
    const scroller = pickerScroller(options);
    const restoreScrollTop = scroller ? scroller.scrollTop : null;
    try {
      const models = [];
      const seen = new Map();
      const seenRows = new Set();
      let expectedRows = 0;
      let reachedEnd = false;
      for (let step = 0; step < 60; step++) {
        guardFn();
        for (const row of rows()) {
          const setSize = Number(row.el.getAttribute?.("aria-setsize"));
          if (Number.isInteger(setSize) && setSize > expectedRows)
            expectedRows = setSize;
          if (row.value) seenRows.add(row.value);
          if (row.locked || !row.label || !row.value) continue;
          // Same value under two labels is two identities sharing one
          // key: ambiguous, never silently first-wins. Exact duplicate
          // rows (virtualized double-render) still collapse.
          if (seen.has(row.value)) {
            if (seen.get(row.value) !== row.label)
              fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-discover");
            continue;
          }
          seen.set(row.value, row.label);
          models.push({ label: row.label, value: row.value });
        }
        // Collect one past the bound so validateModels can refuse
        // an incomplete catalogue instead of silently truncating.
        if (models.length > MAX_MODELS) { reachedEnd = true; break; }
        if (!scrollPickerOptions(options)) { reachedEnd = true; break; }
        await sleep(120);
      }
      // A picker still scrollable past the step bound, or an
      // aria-setsize proving rows never rendered, is an incomplete
      // catalogue: refuse precisely instead of listing a partial
      // window as if it were the whole catalogue.
      if (!reachedEnd)
        fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-discover");
      if (expectedRows && seenRows.size < expectedRows
        && models.length <= MAX_MODELS)
        fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-discover");
      if (!models.length) fail("BROWSER_CATALOGUE_UNAVAILABLE", false, "picker-discover");
      return models;
    } finally {
      if (scroller && restoreScrollTop !== null) {
        try { scroller.scrollTop = restoreScrollTop; } catch {}
      }
      await closePicker(() => options().length > 0, currentTrigger(), deadline, guardFn);
    }
  }
  async function pickerSelect({ trigger, triggerOf, options, rows, model, deadline, guardFn }) {
    // The trigger element may be replaced by the site on selection,
    // so always re-resolve it when a resolver is available.
    const currentTrigger = () => (triggerOf ? triggerOf() : trigger);
    const triggerProves = () => {
      const current = currentTrigger();
      // Exact label as the whole trigger text or as one exact line
      // of it (a chevron/icon line beside the label); a substring
      // of a longer label never proves this model.
      return Boolean(current && model.label
        && (clean(rawText(current)) === model.label
          || linesOf(current).some((line) => clean(line) === model.label)));
    };
    if (triggerProves())
      return; // trigger label already proves this exact selection
    await openPicker({ trigger: currentTrigger(), options, deadline, guardFn });
    try {
      // Label and value must agree on the same row when both are
      // known: a reused testid under a different label (or the same
      // label under a different value) is a different model, and
      // selecting it would dispatch to an identity never chosen.
      // A virtualized picker renders a window: scroll the mapped
      // container (bounded) until the row renders or the end is
      // reached, never declaring it unavailable from one window.
      let matches = [];
      for (let step = 0; step < 60; step++) {
        guardFn();
        matches = rows().filter((row) => !row.locked
          && (!model.value || row.value === model.value)
          && (!model.label || row.label === model.label));
        if (matches.length) break;
        if (!scrollPickerOptions(options)) break;
        await sleep(120);
      }
      if (!matches.length) fail("BROWSER_MODEL_UNAVAILABLE");
      if (matches.length > 1) fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-select");
      const target = matches[0];
      const checkedProves = () => rows().some((row) => !row.locked
        && row.value === target.value && row.label === target.label
        && checkedOf(row.el));
      if (checkedOf(target.el)) return; // already the checked row
      clickEl(target.el, { allowName: true });
      // Menu-closed alone proves nothing: a swallowed click, a
      // foreign close, or an upgrade interstitial also closes the
      // menu. Selection is proven only by the target row becoming
      // checked or the trigger label becoming the exact model label.
      const settled = await waitFor(() => (checkedProves()
        || triggerProves() || !options().length) ? true : null,
        deadline, guardFn, 5000);
      if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "picker-select-settle");
      if (checkedProves() || triggerProves()) return;
      // The menu closed without proof; reopen once and verify the
      // checked row there (checked state is unreadable while closed).
      await openPicker({ trigger: currentTrigger(), options, deadline, guardFn });
      if (checkedProves() || triggerProves()) return;
      fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
    } finally {
      await closePicker(() => options().length > 0, currentTrigger(), deadline, guardFn);
    }
  }

  // ---- Duck.ai (guest composer; send label drifts Send/Ask) ----
  function duckAdapter() {
    const trigger = () =>
      unique(all("button[data-testid='model-picker-button']").filter(visible));
    const options = () => menuScoped(trigger(),
      all("button[role='menuitemradio']").filter(visible));
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: clean(el.getAttribute("data-testid")) || optionLabel(el),
      // Locked/UPGRADE rows are excluded from discovery and can
      // never be selected, even when the row itself is enabled.
      locked: rowLocked(el)
    }));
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
        { trigger: trigger(), triggerOf: trigger, options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), triggerOf: trigger, options, rows, model, deadline, guardFn })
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
    const options = () => {
      const els = all("[role='menuitem']").filter(visible);
      const naming = all("button[aria-haspopup='menu']").filter((el) =>
        visible(el) && (el.getAttribute("aria-controls")
          || el.getAttribute("aria-owns")));
      return naming.length ? menuScoped(trigger(), els) : els;
    };
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: optionLabel(el),
      locked: rowLocked(el)
    }));
    return {
      siteId: "gemma",
      composerCandidates,
      busy: () => all("button[aria-label='Stop'], "
          + "button[aria-label='Stop generating'], "
          + "button[aria-label='Stop response'], "
          + "button[aria-label='Stop generation']")
        .some((el) => visible(el) && !disabledOf(el)),
      answers: () =>
        selectorAnswers(".chat-markdown.bg-transparent.text-foreground"),
      sendCandidates: () => sendButtons().filter((el) => !disabledOf(el)),
      discover: (deadline, guardFn) => pickerDiscover(
        { trigger: trigger(), triggerOf: trigger, options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), triggerOf: trigger, options, rows, model, deadline, guardFn })
    };
  }

  // ---- Arena (structural: Mode / Modality / Model dialog) ----
  function arenaAdapter() {
    const pickerDialogs = (snapshot = null) => pickerDialogsOf(snapshot);
    const inPicker = (el, snapshot = null) =>
      pickerDialogs(snapshot).some((dialog) => dialog.contains(el));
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
    const composerCandidates = (snapshot = null) => {
      const dialogs = pickerDialogs(snapshot);
      const boxes = controls(document, snapshot).filter((el) =>
        roleOf(el) === "textbox"
        && !dialogs.some((dialog) => dialog.contains(el))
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
    const busy = () => {
      const stops = byRoleName(["button"], ["Stop"]);
      if (stops.some((el) => !disabledOf(el))) return true;
      // Generating... counts only as a status/live leaf or in a
      // short cluster with the Stop control (arena-driver shape);
      // an answer quoting it alone is not a busy turn. Direct text
      // only: subtree text of every div/span/p was quadratic.
      return all("div, span, p").some((el) => {
        const direct = [...el.childNodes]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.textContent).join("");
        if (!/^Generating(\.\.\.|…)?$/.test(clean(direct))) return false;
        if ([...el.children].some((child) => clean(rawText(child))))
          return false;
        if (!visible(el)) return false;
        for (let node = el, depth = 0; node && depth < 3;
          node = node.parentElement, depth++)
          if (roleOf(node) === "status"
            || ["polite", "assertive"].includes(
              node.getAttribute?.("aria-live"))) return true;
        let node = el;
        for (let depth = 0; depth < 5 && node?.parentElement; depth++) {
          node = node.parentElement;
          if (stops.some((stop) => node.contains(stop))
            && clean(rawText(node)).length <= 120) return true;
        }
        return false;
      });
    };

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
      const { counts, likes } = trioCounts();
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
          const entry = counts.get(node);
          if (entry && entry.Like > 1) break;
          if (isTrioScope(entry)) scopes.push(node);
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
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-trigger");
      const current = modeValue(trigger);
      if (current === "Chat") return;
      if (current !== "Agent") fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-value");
      clickEl(trigger);
      const option = await waitFor(() => {
        const matches = controls().filter((el) =>
          roleOf(el) === "option" && !inPicker(el)
          && (nameOf(el) === "Chat" || nameOf(el).startsWith("Chat ")));
        return matches.length === 1 ? matches[0] : null;
      }, deadline, guardFn, 5000);
      if (!option) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-option");
      clickEl(option, { allowName: true });
      const settled = await waitFor(() => {
        const next = unique(modeTriggers());
        return next && modeValue(next) === "Chat" ? true : null;
      }, deadline, guardFn, 5000);
      if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-settle");
    }
    async function ensureModalityText(deadline, guardFn) {
      const trigger = await waitFor(() => unique(modalityTriggers()),
        deadline, guardFn, 10000);
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-trigger");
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
        if (!option) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-option");
        clickEl(option, { allowName: true });
        const settled = await waitFor(() => {
          const next = unique(modalityTriggers());
          return next && nameOf(next) === "Modality: Text" ? true : null;
        }, deadline, guardFn, 5000);
        if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-settle");
      } catch (error) {
        // Cleanup Escape only when no human gate is up: Escape
        // must never dismiss the gate that stopped us.
        try { guardFn(); pressEscape(); } catch {}
        throw error;
      }
    }
    async function openPickerDialog(deadline, guardFn) {
      if (pickerDialogs().length === 1) return pickerDialogs()[0];
      if (pickerDialogs().length > 1) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-dialog");
      const trigger = unique(modelTriggers());
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-trigger");
      clickEl(trigger);
      const dialog = await waitFor(
        () => unique(pickerDialogs()), deadline, guardFn, 5000);
      if (!dialog) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-open");
      const search = byRoleName(["combobox", "textbox"],
        ["Search models"], dialog);
      if (search.length === 1
        && clean(search[0].value ?? rawText(search[0])))
        fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-picker-search"); // narrowed list proves nothing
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
    // An @mention chip is Side-by-Side composer state, never a
    // direct Chat+Text selection — even a single chip naming the
    // exact selected label (mention selection is not necessarily
    // the routed model). The isolated driver requires mentions
    // === 0 at validate, draft phase included; discovery/chat
    // here fail closed the same way, zero dispatch, and the chip
    // is never cleared for the user.
    function requireNoMentions() {
      if (mentions().length)
        fail("BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE");
    }
    // Battle/Battle Mode/Side-by-Side are surfaces, never picker
    // model labels: a drifted picker row naming one is excluded
    // from discovery and can never be selected/dispatched.
    const isSurfaceLabel = (label) =>
      ["battle", "battle mode", "side-by-side", "side by side"]
        .includes(clean(label).toLowerCase());
    async function prepare(deadline, guardFn) {
      await ensureModeChat(deadline, guardFn);
      await ensureModalityText(deadline, guardFn);
      requireNoMentions();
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
          let reachedEnd = false;
          for (let step = 0; step < 60; step++) {
            guardFn();
            const snapshot = pickerOptions(dialog)
              .filter((el) => !disabledOf(el) && !rowLocked(el))
              .map(optionName).filter((label) =>
                label && !isSurfaceLabel(label));
            const counts = new Map();
            for (const label of snapshot)
              counts.set(label, (counts.get(label) || 0) + 1);
            if ([...counts.values()].some((count) => count > 1))
              fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "arena-discover");
            for (const label of snapshot)
              if (!models.has(label))
                models.set(label, { label, value: label });
            if (models.size > MAX_MODELS) { reachedEnd = true; break; }
            if (!scrollPicker(dialog)) { reachedEnd = true; break; }
            await sleep(120);
          }
          // Still scrollable past the step bound: a partial window
          // is never reported as the complete catalogue (same
          // rule as the Duck/Gemma pickerDiscover).
          if (!reachedEnd)
            fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-discover");
          if (!models.size) fail("BROWSER_CATALOGUE_UNAVAILABLE", false, "arena-discover");
          return [...models.values()];
        } finally {
          await closePicker(() => pickerDialogs().length > 0,
            unique(modelTriggers()), deadline, guardFn);
        }
      },
      async select(model, deadline, guardFn) {
        await prepare(deadline, guardFn);
        const label = clean(model.label || model.value);
        if (!label || isSurfaceLabel(label))
          fail("BROWSER_MODEL_UNAVAILABLE");
        // Arena identity is the exact label (discovery value ===
        // label); a mismatched pair names two different models.
        if (model.label && model.value
          && clean(model.value) !== clean(model.label))
          fail("BROWSER_MODEL_UNAVAILABLE");
        requireNoMentions();
        const dialog = await openPickerDialog(deadline, guardFn);
        try {
          let clicked = false;
          for (let step = 0; step < 60 && !clicked; step++) {
            guardFn();
            const matches = pickerOptions(dialog).filter((el) =>
              optionName(el) === label);
            if (matches.length > 1) fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "arena-select");
            if (matches.length === 1) {
              if (disabledOf(matches[0]) || rowLocked(matches[0]))
                fail("BROWSER_ARENA_SECTION_LOCKED");
              if (!checkedOf(matches[0]))
                clickEl(matches[0], { allowName: true });
              else { guardFn(); pressEscape(); }
              const closed = await waitFor(
                () => (pickerDialogs().length ? null : true),
                deadline, guardFn, 5000);
              if (!closed) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-close");
              clicked = true;
              break;
            }
            if (!scrollPicker(dialog)) break;
            await sleep(120);
          }
          if (!clicked) fail("BROWSER_MODEL_UNAVAILABLE");
          // A click that merely closes the dialog proves nothing:
          // reopen and prove exactly the target row is checked, or
          // the turn would dispatch to whatever model stayed
          // selected. Drift fails closed with zero dispatch.
          const verifyDialog = await openPickerDialog(deadline, guardFn);
          const checkedLabels = new Set();
          let targetChecked = false;
          for (let step = 0; step < 60; step++) {
            guardFn();
            for (const el of pickerOptions(verifyDialog)) {
              if (!checkedOf(el)) continue;
              checkedLabels.add(optionName(el));
              if (optionName(el) === label) targetChecked = true;
            }
            if (!scrollPicker(verifyDialog)) break;
            await sleep(120);
          }
          if (!targetChecked || checkedLabels.size !== 1)
            fail("BROWSER_ARENA_IDENTITY_DRIFT");
        } finally {
          await closePicker(() => pickerDialogs().length > 0,
            unique(modelTriggers()), deadline, guardFn);
        }
      },
      // No-click surface proof, re-run after fill (mirrors the
      // isolated driver's draft-phase validate): a mention chip,
      // Mode or Modality flip during fill fails closed
      // pre-dispatch instead of sending a direct-chat turn into
      // Side-by-Side / Agent / another modality.
      verifySelection() {
        requireNoMentions();
        const trigger = unique(modeTriggers());
        if (!trigger || modeValue(trigger) !== "Chat")
          fail("BROWSER_LAYOUT_CHANGED", false, "arena-prepare");
        const modality = unique(modalityTriggers());
        if (!modality || nameOf(modality) !== "Modality: Text")
          fail("BROWSER_LAYOUT_CHANGED", false, "arena-prepare");
      },
      // Done needs a new Like/Dislike/Copy trio plus the follow-up
      // composer; anything else is still generating or ambiguous.
      turnCandidate(baseline, ctx) {
        const { texts, ambiguous } = answers(ctx.model);
        if (ambiguous) return { kind: "ambiguous" };
        if (texts.length > baseline.count + 1) return { kind: "ambiguous" };
        // Virtualized history may drop the oldest answer as the new
        // one lands: same count with a changed last text is the new
        // turn (identical text stays unproven and waits).
        const virtualized = texts.length === baseline.count
          && baseline.count > 0
          && texts[texts.length - 1] !== baseline.last;
        if (texts.length !== baseline.count + 1 && !virtualized)
          return { kind: "waiting" };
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
          // Structural dedupe only, mirroring the isolated driver:
          // exactly two identical container subtrees are the a11y
          // duplicated body. Text-level dedupe (consecutive lines,
          // doubled halves) corrupted legitimate repeated lines
          // ("Ha/Ha", "OKOK") and must never run here either.
          const containerTags = new Set(["DIV", "SECTION", "ARTICLE"]);
          const signature = (el) => el.tagName + "|"
            + all("*", el).map((c) => c.tagName).join(",")
            + "|" + clean(rawText(el));
          let bodyNode = clone;
          for (let depth = 0; depth < 6; depth++) {
            const kids = [...bodyNode.children]
              .filter((kid) => clean(rawText(kid)));
            if (kids.length === 2
                && kids.every((kid) => containerTags.has(kid.tagName))
                && signature(kids[0]) === signature(kids[1])) {
              kids[1].remove();
              break;
            }
            if (kids.length === 1 && containerTags.has(kids[0].tagName)) {
              bodyNode = kids[0];
              continue;
            }
            break;
          }
          const blockTags = new Set(["P", "DIV", "LI", "PRE", "BLOCKQUOTE",
            "H1", "H2", "H3", "H4", "H5", "H6", "TR", "SECTION", "ARTICLE",
            "UL", "OL", "TABLE"]);
          let raw = "";
          const walk = (current) => {
            if (current.nodeType === 3) { raw += current.textContent; return; }
            if (current.tagName === "BR") { raw += "\n"; return; }
            const block = blockTags.has(current.tagName);
            if (block) raw += "\n";
            for (const child of current.childNodes) walk(child);
            if (block) raw += "\n";
          };
          walk(clone);
          const text = raw.split("\n").map((line) => line.trim())
            .filter(Boolean)
            .filter((line) => !/^(Read aloud|Usage cost.*|Copy|Edit)$/.test(line))
            .join("\n").trim();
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
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-composer");
      if (deepThink.count !== 1 || search.count !== 1
        || deepThink.state === "ambiguous" || search.state === "ambiguous")
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-toggles");
      // Same surface proof as the isolated driver: exactly
      // attachment+send unnamed buttons and an unambiguous answer
      // action-row shape. Listing/selecting on a drifted shape
      // claimed four selectable modes the tab could not dispatch.
      if (unnamedButtons().length !== 2)
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-unnamed-buttons");
      if (answers().ambiguous) fail("BROWSER_AMBIGUOUS_RESPONSE");
      return { composer, deepThink, search };
    }
    return {
      siteId: "deepseek",
      composerCandidates,
      busy,
      answers,
      // Send is the rightmost of exactly two unnamed buttons near
      // the composer (attachment sits to its left), mirroring the
      // isolated driver. One unnamed button is not proven send
      // (it may be attachment alone) and three is drift: both
      // yield no candidate, never a click on a guessed control.
      // A tie for rightmost is likewise ambiguous.
      sendCandidates() {
        const allButtons = unnamedButtons();
        if (allButtons.length !== 2) return [];
        const buttons = allButtons.filter((el) => !disabledOf(el));
        if (buttons.length !== 2) return [];
        if (hasLayout()) {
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
      // No-click mode proof, re-run after fill: the toggle state
      // proven at select time may have flipped while filling
      // (site re-render or the user), and dispatching then would
      // send under a mode identity the page no longer proves.
      verifySelection(model) {
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value || model.label)
          && (!model.value || mode.value === model.value)
          && (!model.label || mode.label === model.label));
        if (!desired) fail("BROWSER_MODEL_UNAVAILABLE");
        const { deepThink, search } = requireSurface();
        if ((deepThink.state === "on") !== desired.deepThink
          || (search.state === "on") !== desired.search)
          fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-verify-selection");
      },
      async select(model, deadline, guardFn) {
        // Label and value must name the same toggle combination;
        // a mismatched pair must not silently pick array order.
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value || model.label)
          && (!model.value || mode.value === model.value)
          && (!model.label || mode.label === model.label));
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
          if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-toggle-settle");
          current = requireSurface()[key];
          if ((current.state === "on") !== want)
            fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-toggle-state");
        }
        const { deepThink, search } = requireSurface();
        if ((deepThink.state === "on") !== desired.deepThink
          || (search.state === "on") !== desired.search)
          fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-select-state");
      },
      // Done is exactly one new Read aloud + Usage cost pair.
      turnCandidate(baseline) {
        const { texts, ambiguous } = answers();
        if (ambiguous) return { kind: "ambiguous" };
        if (texts.length > baseline.count + 1) return { kind: "ambiguous" };
        const virtualized = texts.length === baseline.count
          && baseline.count > 0
          && texts[texts.length - 1] !== baseline.last;
        if (texts.length !== baseline.count + 1 && !virtualized)
          return { kind: "waiting" };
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
    if (!composer) fail("BROWSER_LAYOUT_CHANGED", false, "composer");
    return composer;
  }
  function validateModels(models) {
    if (!Array.isArray(models) || !models.length)
      fail("BROWSER_CATALOGUE_UNAVAILABLE", false, "catalogue-validate");
    // Never truncate identity: a catalogue over the bound is
    // incomplete, and a label/value over the bound would collide
    // with every other identity sharing its truncated prefix.
    if (models.length > MAX_MODELS)
      fail("BROWSER_CATALOGUE_INCOMPLETE", false, "catalogue-validate");
    const cleanModels = models.map((model) => ({
      label: clean(model?.label),
      value: clean(model?.value)
    })).filter((model) => model.label && model.value);
    if (cleanModels.some((model) => model.label.length > 200
      || model.value.length > 200))
      fail("BROWSER_CATALOGUE_INCOMPLETE", false, "catalogue-validate");
    if (!cleanModels.length) fail("BROWSER_CATALOGUE_UNAVAILABLE", false, "catalogue-validate");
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
    // changed last text at the same count is the new turn. An
    // unchanged last text at the same count is NEVER a new answer:
    // a refusal/418 shape also flickers busy and clears the composer
    // while the old answer stays put, and returning it would replay
    // the previous reply as this turn's. Identical text is proven
    // new only by a new answer element (count + 1 above); anything
    // else waits and ends uncertain, dispatched, never resent.
    if (baseline.count > 0 && texts.length === baseline.count
      && last !== baseline.last)
      return { kind: "candidate", text: last, key: `${texts.length}:${last}` };
    return { kind: "waiting" };
  }
  async function chatTurn(adapter, model, prompt, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const guardFn = () => guard(adapter, false);
    guardFn();
    const initialComposer = await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
    // Draft check before any selection click: toggling DeepSeek
    // modes (or opening a picker) for a turn that then refuses on
    // the user's own draft mutates their tab for nothing.
    if (clean(composerValue(initialComposer)))
      fail("BROWSER_CHAT_NOT_EMPTY");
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
    let send;
    try {
      await fillComposer(composer, prompt, deadline, guardFn);
      guardFn();
      // Re-verify the selected mode after fill (DeepSeek toggles):
      // a flip during fill fails closed here, pre-dispatch, and
      // the catch below removes only our own proven draft.
      adapter.verifySelection?.(model);
      send = await waitFor(() => {
        const candidates = adapter.sendCandidates();
        return candidates.length === 1 ? candidates[0] : null;
      }, deadline, guardFn, 5000);
      if (!send) fail("BROWSER_LAYOUT_CHANGED", false, "send");
      if (adapter.busy()) fail("BROWSER_CONVERSATION_BUSY");
      if (normalizeDraft(composerValue(composer)) !== normalizeDraft(prompt))
        fail("BROWSER_LAYOUT_CHANGED", false, "send");
    } catch (error) {
      // Pre-dispatch failure: remove only our own proven draft,
      // including when fill itself failed after setting it (the
      // prompt must not stay exposed to the site). A value that is
      // not exactly our prompt is the user's and stays untouched.
      if (normalizeDraft(composerValue(composer)) === normalizeDraft(prompt)) {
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
      guard(adapter, true);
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
        } else if (Date.now() - stableSince
            >= (adapter.turnCandidate ? STABLE_MS : GENERIC_STABLE_MS)) {
          // An over-bound answer fails precise (dispatched, never
          // resent); truncating it would present a partial answer
          // as the complete reply.
          if (candidate.text.length > MAX_TEXT_CHARS)
            fail("BROWSER_RESPONSE_TOO_LARGE", true);
          return { ok: true, text: candidate.text, dispatched: true };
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
      // One guard pass per poll: the loop head re-guards after the
      // sleep; a second pass here saw the identical DOM (no await
      // between) and doubled the poll cost (M9).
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
      // One aligned bound end to end: the host runtime allows
      // timeoutMs up to 600s, so the extension must not silently
      // clamp discovery to 120s / chat to 300s and then report a
      // timeout the host never asked for. A value past the bound
      // is refused precisely, naming the field. The background
      // forwards its remaining queue budget, which may legitimately
      // be under the host's 1000ms minimum, so only the upper
      // bound and non-positive/non-finite values refuse here.
      if (message.timeoutMs !== undefined
        && (!Number.isFinite(Number(message.timeoutMs))
          || Number(message.timeoutMs) <= 0
          || Number(message.timeoutMs) > 600000))
        fail("BROWSER_REQUEST_INVALID", false, null,
          { field: "timeoutMs" });
      if (message.op === "discover-models") {
        return await discoverModels(adapter,
          clampTimeout(message.timeoutMs, 30000, 600000));
      }
      if (message.op === "chat-turn") {
        const model = {
          label: clean(message.model?.label),
          value: clean(message.model?.value)
        };
        if (model.label.length > 200 || model.value.length > 200)
          fail("BROWSER_REQUEST_INVALID");
        const prompt = typeof message.prompt === "string"
          ? message.prompt : "";
        if ((!model.label && !model.value) || !clean(prompt)
          || prompt.length > MAX_PROMPT_CHARS)
          fail("BROWSER_REQUEST_INVALID");
        return await chatTurn(adapter, model, prompt,
          clampTimeout(message.timeoutMs, 180000, 600000));
      }
      fail("BROWSER_REQUEST_INVALID");
    } finally {
      opRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Only this extension's own background worker may drive ops or
    // probe state. A message from any other extension (or a web page
    // if externally_connectable is ever added) is ignored entirely:
    // no response, no dispatch. In a real extension runtime.id is
    // always set; the guard only skips when it is absent (fixture).
    const ownId = chrome.runtime.id;
    if (typeof ownId === "string" && ownId && sender?.id !== ownId)
      return false;
    if (message?.type === "maxrouter-op") {
      runOp(message).then(sendResponse, (error) => {
        sendResponse({
          ok: false,
          error: error instanceof OpError ? error.code
            : "BROWSER_LAYOUT_CHANGED",
          dispatched: error instanceof OpError
            ? error.dispatched : false,
          ...(error instanceof OpError && error.stage
            ? { errorStage: error.stage } : {}),
          ...(error instanceof OpError && error.authState
            ? { authState: error.authState } : {}),
          ...(error instanceof OpError && error.quotaGate
            ? { quotaGate: error.quotaGate } : {}),
          ...(error instanceof OpError && error.field
            ? { field: error.field } : {})
        });
      });
      return true; // async response
    }
    if (message?.type !== "maxrouter-state") return false;
    // Read-only state probe. It never clicks, types, reads cookies, or
    // solves a human-verification challenge; the user handles
    // verification manually in this same already-open browser tab.
    const extensionVersion =
      chrome.runtime.getManifest?.().version ?? "unknown";
    const siteId = SITE_BY_ORIGIN[location.origin];
    if (SUPPORTED.has(siteId)) {
      // Mapped site: the probe verdict is the op guard's verdict.
      // A visible composer beside a login wall, quota banner,
      // Terms dialog or challenge is that gate, never "ready".
      const adapter = ADAPTERS[siteId]();
      const snapshot = controls();
      const gate = gateState(adapter, snapshot);
      if (gate) {
        sendResponse({ state: gate.state,
          ...(gate.authState ? { authState: gate.authState } : {}),
          ...(gate.quotaGate ? { quotaGate: gate.quotaGate } : {}),
          extensionVersion });
        return false;
      }
      // Ready means the adapter's own unique, enabled composer is
      // present, the same shape requireComposer demands; a foreign
      // textarea or an ambiguous pair is unknown, not ready.
      const composers = adapter.composerCandidates(snapshot)
        .filter((el) => !disabledOf(el) && el.readOnly !== true);
      sendResponse({ state: composers.length === 1 ? "ready"
        : document.readyState === "complete" ? "unknown" : "loading",
        extensionVersion });
      return false;
    }
    // Unmapped site (fail-closed for ops): generic visible-control
    // probe only, for manual sign-in observation. Visibility
    // decides state: a hidden composer/login form (a collapsed
    // panel, a template, an off-screen modal) must never report
    // ready/login-required and block the gate wait.
    const title = document.title || "";
    const text = (document.body?.innerText || "").slice(0, 4000);
    const composer = all(
      "textarea, [contenteditable='true'], input[type='text']")
      .find((el) => visible(el)) ?? null;
    // Exact interstitial title shape, or bare-interstitial prose
    // with no composer: a conversation title or quoted answer
    // mentioning verification is not a challenge.
    const challenge = INTERSTITIAL_TITLE.test(clean(title))
      || (!composer
        && /just a moment|security verification|verify you are human|checking your browser/i.test(text));
    const password = all("input[type='password']").some(visible);
    const loginControl = all("a, button").some((el) => visible(el)
      && /^(log in|sign in|continue with google|log in with google)$/i.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
    // A guest composer can coexist with an optional Log in control, so
    // only a password form or login wall without a composer is
    // login-required. The browser keeps its own signed-in session; no
    // cookie is read/copied.
    const loginRequired = Boolean(password || (loginControl && !composer));
    sendResponse({ state: challenge ? "challenge" : loginRequired ? "login-required" : composer ? "ready" : document.readyState === "complete" ? "unknown" : "loading",
      ...(loginRequired
        ? { authState: password ? "password-form" : "login-wall" } : {}),
      extensionVersion });
    return false;
  });
})();
