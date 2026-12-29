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
  // Fail-closed by design (tab state only): discovery/chat refuse
  // before any DOM read, so a login wall or layout shape on these
  // sites can never mask the unsupported verdict.
  const UNSUPPORTED = new Set(["g4f", "askai", "t3-chat", "infinall"]);
  const MAX_PROMPT_CHARS = 120000;
  const MAX_TEXT_CHARS = 200000;
  const MAX_MODELS = 500;
  const POLL_MS = 150;
  const STABLE_MS = 700;
  // Selector-mapped sites (Duck/Gemma) have no done marker, so a
  // burst pause with Stop detached must hold far longer before a
  // partial may final — the isolated driver requires 2.5 s there.
  const GENERIC_STABLE_MS = 2500;
  // Arena's Like/Dislike/Copy trio + follow-up composer is not
  // a done proof either (H76-3): the trio can render early
  // while the answer is still streaming, with no Stop/
  // Generating marker sampled, and a 700 ms stability window
  // then delivered the paused partial as the complete answer
  // (growth resumed seconds later). The trio candidate must
  // therefore hold silent far beyond a burst pause -- longer
  // than the generic no-marker window, since the early trio
  // actively masquerades as done -- and any resumed growth
  // resets the window, so the full text is what finally
  // serves. A pause longer than this window can still
  // false-final; no finite silence proves completion, and the
  // deadline verdict stays uncertain/dispatched, never a
  // partial served as complete on a shorter guess.
  const ARENA_STABLE_MS = 4000;

  // Closed stage enum: a layout/catalogue failure names WHICH
  // control broke, so one bug bundle is enough to fix the map
  // (owner evidence 2026-12-23: bare codes, no stage, no fix).
  const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"]);  // Closed-enum LOGIN_REQUIRED/quota sub-causes (never page text):  // which exact gate was observed, for precise monitor guidance.
  const AUTH_STATES = new Set(["guest-quota", "quota-limit",
    "login-wall", "password-form", "sign-in-control", "sign-in-page",
    "session-expired", "verification-required", "off-origin-redirect"]);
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
      this.field = ["timeoutMs", "model", "prompt", "siteId",
        "freshConversation"]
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
  // Parent across an open shadow boundary (H76-2): a shadow
  // child's parentElement is null, so ancestor walks that stop
  // there read a chip inside a hidden host as visible and
  // never reach the host at all. The host is the parent for
  // visibility/scope walks; light-DOM walks are unchanged
  // (getRootNode there is the document, which has no host).
  const parentOf = (el) => {
    if (el?.parentElement) return el.parentElement;
    try { return el?.getRootNode?.()?.host ?? null; }
    catch { return null; }
  };
  function visible(el, styleCache = null) {
    // .filter(visible) passes the index as arg 2: only a Map
    // is a style cache, anything else is ignored.
    if (!(styleCache instanceof Map)) styleCache = null;
    if (!el || el.nodeType !== 1) return false;
    for (let node = el; node && node.nodeType === 1; node = parentOf(node)) {
      if (node.hidden) return false;
      // A closed native <dialog> (and everything in it) is not
      // rendered, whatever its styles say (H68-3); an open one
      // is a real surface the gate scans must see.
      if (node.tagName === "DIALOG" && node.open !== true
        && !node.hasAttribute?.("open")) return false;
      // An aria-hidden subtree is removed from the accessibility
      // tree a human/AT user operates (H63-3): a parked duplicate
      // composer/Send/trigger there is never a candidate, gate or
      // attachment signal, however it is painted.
      if (node.getAttribute?.("aria-hidden") === "true") return false;
      // Per-pass style cache (H12): every control re-walked its
      // ancestors with a fresh getComputedStyle each, quadratic
      // in page size per poll. One synchronous pass shares the
      // computed style per element; the DOM cannot change
      // mid-pass, so the verdict is identical.
      let style;
      if (styleCache?.has(node)) style = styleCache.get(node);
      else {
        style = styleOf(node);
        styleCache?.set(node, style);
      }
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
  // Fieldset-disabled form controls (H68-1): a button/input/
  // select/textarea inside fieldset[disabled] is disabled by
  // native semantics even though its own disabled property and
  // attribute read enabled -- clicking it delivers nothing, so
  // reading it as an enabled Send falsely dispatched the turn.
  // The one native exception is honoured: descendants of the
  // fieldset's first <legend> element child stay enabled (per
  // fieldset; a second disabled fieldset can still disable).
  const fieldsetDisabledOf = (el) => {
    if (!["BUTTON", "INPUT", "SELECT", "TEXTAREA", "FIELDSET",
      "OPTGROUP", "OPTION"].includes(el?.tagName)) return false;
    for (let node = el.parentElement; node && node.nodeType === 1;
      node = node.parentElement) {
      if (node.tagName !== "FIELDSET"
        || !node.hasAttribute?.("disabled")) continue;
      const legend = [...(node.children ?? [])]
        .find((child) => child.tagName === "LEGEND");
      if (legend && legend.contains(el)) continue;
      return true;
    }
    return false;
  };
  const disabledOf = (el) => el.disabled === true
    || el.getAttribute?.("aria-disabled") === "true"
    || fieldsetDisabledOf(el)
    || Boolean(el.closest?.("[inert]"));
  const implicitRole = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    // Native <dialog> carries the implicit dialog role (H68-3):
    // without it the element joined no gate scan at all.
    if (tag === "dialog") return "dialog";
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
    const ariaLabel = el.getAttribute?.("aria-label");
    if (clean(ariaLabel)) return clean(ariaLabel);
    // Visible text outranks placeholder/title (Y10): a
    // destructive control labelled by its text but titled
    // "Send" read as Send and could be clicked as dispatch.
    const text = clean(rawText(el));
    if (text) return text;
    for (const attr of ["placeholder", "title"]) {
      const value = el.getAttribute?.(attr);
      if (clean(value)) return clean(value);
    }
    return "";
  }
  const all = (selector, root = document) => {
    try { return [...root.querySelectorAll(selector)]; } catch { return []; }
  };
  // Open-shadow deep traversal (H76-2): querySelectorAll never
  // pierces a shadow root, so a staged attachment chip rendered
  // inside one was invisible to the composer-attachment guard
  // and rode along with our prompt. deepElements walks light
  // children and open shadow children alike (iterative, cycle-
  // safe); a closed shadow root exposes no shadowRoot and stays
  // unreadable by construction. rawTextDeep is the matching
  // text read (textContent excludes shadow text). Document
  // order is preserved (children pushed reversed onto the
  // stack): order-sensitive readers -- Arena trio likes in
  // newest-first DOM, control lists -- assume the same order
  // querySelectorAll returns, and reverse-sibling traversal
  // inverted the Arena history proof.
  const deepElements = (root) => {
    const found = [];
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      if (!el || el.nodeType !== 1 || seen.has(el)) continue;
      seen.add(el);
      found.push(el);
      let shadow = [];
      try { shadow = [...(el.shadowRoot?.children ?? [])]; }
      catch { shadow = []; }
      const children = [...shadow, ...(el.children ?? [])];
      for (let i = children.length - 1; i >= 0; i--)
        stack.push(children[i]);
    }
    return found;
  };
  const rawTextDeep = (el) =>
    deepElements(el).map((node) =>
      [...(node.childNodes ?? [])]
        .filter((child) => child.nodeType === 3)
        .map((child) => child.textContent).join(""))
      .join(" ");
  const inShadow = (el) => {
    for (let node = el; node; node = parentOf(node))
      if (!node.parentElement && parentOf(node)) return true;
    return false;
  };
  const shadowHostOf = (el) => {
    try { return el?.getRootNode?.()?.host ?? null; }
    catch { return null; }
  };
  // A guard pass computes the visible-control list ONCE and shares
  // it through every sub-check (snapshot). Re-scanning the whole
  // document per sub-check (and per answer ancestor) made the
  // 150 ms poll quadratic in conversation size (M9).
  // Open-shadow deep element list (H83-4): querySelectorAll
  // never pierces a shadow root, so a login/Terms/challenge
  // gate, a Stop/busy control or a rival draft rendered inside
  // one was invisible to every guard and the turn dispatched
  // past it. Gate/busy/draft scans therefore traverse open
  // shadow roots (deepElements); a closed shadow root exposes
  // nothing and stays a named residual. Composer/send/picker
  // locators remain light-DOM reviewed shapes: those surfaces
  // inside a shadow root fail closed as layout, never open.
  const deepAll = (root = document) => {
    const start = root === document
      ? (document.body ?? document.documentElement) : root;
    if (!start) return [];
    const found = deepElements(start);
    return root === document ? found
      : found.filter((el) => el !== root);
  };
  const controls = (root = document, snapshot = null) => {
    if (snapshot && root === document) return snapshot;
    const styleCache = new Map();
    return deepAll(root)
      .filter((el) => (["BUTTON", "A", "DIALOG", "TEXTAREA",
        "INPUT", "SELECT"].includes(el.tagName)
        || el.hasAttribute?.("role")
        || el.hasAttribute?.("contenteditable"))
        && visible(el, styleCache) && roleOf(el));
  };
  const byRoleName = (roles, names, root = document, snapshot = null) =>
    controls(root, snapshot)
      .filter((el) => roles.includes(roleOf(el)) && names.includes(nameOf(el)));
  const unique = (list) => (list.length === 1 ? list[0] : null);

  // Send scoping (cycle 80 H79-5): a send-named control anywhere
  // on the page was a candidate, so while the real composer
  // Send was disabled a foreign enabled "Send" -- a same-origin
  // feedback/newsletter form submit, a sidebar/dialog control --
  // was the sole candidate and got clicked, submitting a foreign
  // form instead of the prompt. A candidate is now proven only
  // in the composer neighbourhood: never owned by a form that
  // does not contain the composer, never inside page chrome or
  // a dialog/menu away from the composer, sharing a bounded
  // ancestor with the composer (or the body-level sibling shape
  // layout-less fixtures use), near the composer when the page
  // has layout, and never farther from the composer than a
  // disabled send twin that is the real control not yet
  // enabled. No proven candidate fails not-dispatched at the
  // adapter send stage (monitor: layout/send, check the site
  // tab manually, our draft removed) -- never a foreign click.
  const SEND_CHROME_TAGS = new Set(["NAV", "ASIDE", "HEADER",
    "FOOTER"]);
  const SEND_CHROME_ROLES = new Set(["navigation",
    "complementary", "banner", "contentinfo", "dialog",
    "alertdialog", "menu", "listbox"]);
  const ancestorChain = (el) => {
    const chain = [];
    for (let node = el; node && node.nodeType === 1;
      node = parentOf(node)) chain.push(node);
    return chain;
  };
  function sendScopedToComposer(el, composer) {
    if (!el || !composer) return false;
    let form = null;
    try {
      if (el.form && el.form.nodeType === 1) form = el.form;
    } catch {}
    if (!form) {
      const owner = el.getAttribute?.("form");
      if (owner) {
        const owned = document.getElementById?.(owner);
        if (owned?.tagName !== "FORM") return false;
        form = owned;
      }
    }
    if (!form) {
      try { form = el.closest?.("form") ?? null; } catch {}
    }
    if (form && !form.contains?.(composer)) return false;
    for (let node = parentOf(el); node && node.nodeType === 1;
      node = parentOf(node)) {
      if (node.contains?.(composer)) break;
      if (SEND_CHROME_TAGS.has(node.tagName)
        || node.tagName === "DIALOG") return false;
      const role = (node.getAttribute?.("role") || "")
        .toLowerCase();
      if (SEND_CHROME_ROLES.has(role)) return false;
    }
    let shared = false;
    let sharedDepth = null;
    for (let node = parentOf(composer), depth = 0;
      node && depth < 6; node = parentOf(node), depth++) {
      if (["BODY", "MAIN", "HTML"].includes(node.tagName)) break;
      if (node.contains?.(el)) {
        shared = true;
        sharedDepth = depth;
        break;
      }
    }
    if (!shared) {
      // Body-level composer (layout-less fixture shape): the
      // send toolbar is a shallow body sibling subtree.
      const parent = parentOf(composer);
      if (!parent || !["BODY", "MAIN"].includes(parent.tagName))
        return false;
      const chain = ancestorChain(el);
      const at = chain.findIndex((node) =>
        ["BODY", "MAIN"].includes(node.tagName));
      if (at === -1 || at > 3) return false;
    }
    // Layout proximity only bounds wider-neighbourhood
    // candidates: a send inside the composer's own form /
    // parent container is DOM-proven even when painted
    // offscreen or below the fold -- clickEl's obstruction
    // proof then names click-obstructed precisely, or the
    // scroll-into-view serves it (H63-3), instead of this
    // scope silently dropping it into a send layout fault.
    if (hasLayout()
      && !(sharedDepth !== null && sharedDepth <= 1)) {
      const rect = rectOf(el);
      const anchor = rectOf(composer);
      const gapX = Math.max(0, Math.max(rect.left, anchor.left)
        - Math.min(rect.right, anchor.right));
      const gapY = Math.max(0, Math.max(rect.top, anchor.top)
        - Math.min(rect.bottom, anchor.bottom));
      if (gapX >= 700 || gapY > 320) return false;
    }
    return true;
  }
  // named: every visible send-named control, disabled included;
  // returns the enabled, composer-scoped candidates. A disabled
  // scoped twin strictly closer to the composer than an enabled
  // candidate proves the enabled one is not the composer's own
  // control (the real Send simply has not enabled yet).
  function scopedSendCandidates(named, composerCandidates) {
    const composer = unique(composerCandidates()
      .filter((el) => el.isConnected !== false));
    // No unique composer: scoping cannot be proven, but the
    // click is still gated by the synchronous pre-click proof
    // (unique live composer + unique send), which fails at the
    // exact composer stage before any click. Returning the
    // enabled named controls here keeps that stage precise
    // instead of masking a rival-composer fault as a send
    // layout fault; nothing is clicked on this list alone.
    if (!composer)
      return named.filter((el) => !disabledOf(el));
    const distance = (el) => {
      const chain = ancestorChain(el);
      const composerChain = ancestorChain(composer);
      for (let i = 0; i < composerChain.length; i++) {
        const at = chain.indexOf(composerChain[i]);
        if (at !== -1) return i + at;
      }
      return Number.POSITIVE_INFINITY;
    };
    const scoped = named.filter((el) =>
      sendScopedToComposer(el, composer));
    // Disabled state is read once per control (S7 race): reading
    // it separately for the disabled-twin scan and the enabled
    // filter let a Send that disabled between the two reads
    // vanish from the candidate list entirely, so the send wait
    // polled to the deadline and misreported a pre-click
    // click-target race as a UI timeout. One snapshot per control
    // keeps the resolve consistent; the synchronous pre-click
    // proof re-reads disabled and names click-target exactly.
    const disabled = new Map(scoped.map((el) =>
      [el, disabledOf(el)]));
    const disabledDistances = scoped
      .filter((el) => disabled.get(el)).map(distance);
    const nearestDisabled = disabledDistances.length
      ? Math.min(...disabledDistances) : null;
    return scoped.filter((el) => !disabled.get(el)
      && (nearestDisabled === null
        || distance(el) <= nearestDisabled));
  }

  // Answer-text extraction (H58-9), shared by every adapter:
  // hidden/screen-reader-only subtrees never enter the answer,
  // link text is kept (only action controls are removed, so a
  // plain-text "Copy"/"Edit" line that is answer content
  // survives while the Copy/Edit buttons do not), table cells
  // are separated instead of glued, and PRE indentation is
  // preserved verbatim. Hidden state is read on the ORIGINAL
  // tree (computed style) and applied to the aligned clone;
  // the page itself is never mutated.
  function extractAnswerText(root, prune = null) {
    if (!root) return "";
    // A surface without cloneable DOM proves no structure:
    // fall back to its raw text rather than throwing into
    // the answer wait (which would stamp a served turn
    // uncertain).
    if (typeof root.cloneNode !== "function")
      return rawText(root).replace(/\n{3,}/g, "\n\n").trim();
    const clone = root.cloneNode(true);
    const hiddenOf = (el) => {
      const tag = el.tagName;
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME",
        "SVG", "INPUT", "SELECT", "TEXTAREA"].includes(tag))
        return true;
      if (el.hidden || el.getAttribute?.("aria-hidden") === "true"
        || el.hasAttribute?.("inert")) return true;
      const cls = String(el.getAttribute?.("class") ?? "");
      if (/(^|\s)(sr-only|visually-hidden|screen-reader-only)(\s|$)/
        .test(cls)) return true;
      const style = styleOf(el);
      if (style && (style.display === "none"
        || style.visibility === "hidden"
        || style.visibility === "collapse"
        || (style.opacity !== "" && Number(style.opacity) === 0)))
        return true;
      // Action controls (Like/Copy/Edit/Read aloud row, code
      // copy button) are chrome, never answer text. Links are
      // content and stay.
      const role = (el.getAttribute?.("role")
        || implicitRole(el) || "").toLowerCase();
      return role === "button";
    };
    const originals = [root, ...all("*", root)];
    const clones = [clone, ...all("*", clone)];
    if (originals.length === clones.length) {
      for (let i = clones.length - 1; i > 0; i--)
        if (hiddenOf(originals[i])) clones[i].remove();
    } else {
      for (const el of all("*", clone).reverse())
        if (hiddenOf(el)) el.remove();
    }
    // Adapter-specific structural pruning of the clone (e.g.
    // DeepSeek's duplicated-body collapse) after hidden/action
    // removal, before the walk.
    prune?.(clone);
    const blockTags = new Set(["P", "DIV", "LI", "BLOCKQUOTE",
      "H1", "H2", "H3", "H4", "H5", "H6", "TR", "SECTION",
      "ARTICLE", "UL", "OL", "TABLE", "THEAD", "TBODY", "TFOOT",
      "FIGURE", "FIGCAPTION", "HR"]);
    let raw = "";
    let preDepth = 0;
    // Paragraph-like blocks separate with a blank line; row/
    // item/div blocks with a single newline (table rows and
    // list items are lines, not paragraphs).
    const newline = (blank = false) => {
      if (preDepth) { raw += "\n\u0001"; return; }
      if (blank) {
        if (raw && !raw.endsWith("\n\n"))
          raw += raw.endsWith("\n") ? "\n" : "\n\n";
      } else if (!raw.endsWith("\n")) raw += "\n";
    };
    const walk = (node) => {
      if (node.nodeType === 3) {
        const text = String(node.textContent ?? "");
        raw += preDepth
          ? text.replace(/\r\n?/g, "\n").split("\n").join("\n\u0001")
          : text;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (tag === "BR") { newline(); return; }
      if (tag === "PRE") {
        newline(true);
        preDepth++;
        if (!raw.endsWith("\u0001")) raw += "\u0001";
        for (const child of node.childNodes ?? node.children ?? []) walk(child);
        preDepth--;
        raw += "\n";
        return;
      }
      if (tag === "TD" || tag === "TH") {
        for (const child of node.childNodes ?? node.children ?? []) walk(child);
        raw += " | ";
        return;
      }
      const block = blockTags.has(tag);
      const blank = ["P", "BLOCKQUOTE", "H1", "H2", "H3", "H4",
        "H5", "H6", "TABLE", "UL", "OL", "FIGURE", "HR"]
        .includes(tag);
      if (block) newline(blank);
      for (const child of node.childNodes ?? node.children ?? []) walk(child);
      if (block) newline(blank);
    };
    walk(clone);
    const lines = [];
    for (const line of raw.split("\n")) {
      const kept = line.startsWith("\u0001")
        ? line.slice(1).replace(/\s+$/, "")
        : line.replace(/\u0001/g, "").trim().replace(/\s\|$/, "");
      if (!kept.trim()) {
        if (lines.length && lines[lines.length - 1] !== "")
          lines.push("");
        continue;
      }
      lines.push(kept);
    }
    while (lines.length && lines[lines.length - 1] === "")
      lines.pop();
    return lines.join("\n").trim();
  }

  // Foreign composer attachment (H58-4): a file/image the user
  // staged in the composer is invisible to the draft-text
  // check, so a turn would send it to the model with our
  // prompt, and a fresh-thread click would destroy it. Seen
  // here, it is refused (composer-attachment: remove/send it
  // manually, then retry) and never clicked, cleared or sent
  // by us. Scope is the composer neighbourhood only -- the
  // composer element, its container, and a staged file input
  // sharing that neighbourhood -- never answer history,
  // sidebar files or the attach affordance itself.
  // A staged filename may contain spaces ("my quarterly report
  // final.pdf", "my report (2).pdf (1.2 MB)"): requiring one
  // spaceless token made exactly those chips invisible to this
  // guard (H63-5), so the attachment could be sent unseen or
  // destroyed by a fresh-thread click. The stem is bounded
  // space-separated words ending in a known extension (plus an
  // optional size suffix); prose that merely mentions a filename
  // mid-sentence does not end in the extension and stays clear.
  // A suggestion leaf that is exactly "<words>.<ext>" inside the
  // composer neighbourhood now refuses fail-closed instead --
  // the user removes/sends it manually and retries; nothing is
  // clicked, cleared or sent by us either way.
  // The chip may also render as a sibling of the composer form,
  // outside the first form/marked ancestor (H65-7): stopping the
  // container climb at the form made exactly that chip invisible
  // and the file rode along with our prompt. A composer-marked
  // ancestor above the form is therefore the neighbourhood, and
  // direct siblings of the container (and of its parent) are
  // scanned for strong attachment signals. An answer-history
  // sibling (Like+Dislike trio) is history, never a staged chip,
  // and a filename leaf counts in sibling scope only when the
  // sibling's whole text is that filename (a chip/tray, not
  // answer prose mentioning a file).
  // The chip may also render inside an open shadow root
  // (H76-2) -- in the container, in a sibling tray, or in a
  // tray host directly under BODY beside the form -- where
  // querySelectorAll never sees it; every scope above therefore
  // traverses open shadow roots (deepElements) and the body
  // level counts shadow-contained signals only, so light-DOM
  // answer history there stays out of scope. A closed shadow
  // root exposes nothing to read and remains a residual.
  // Extension list covers the common staged-file shapes a
  // composer accepts (H83-6): the old short list missed
  // heic/7z/mov/py/epub/xlsm/m4a/webm/rar and kin, so exactly
  // those chips were invisible and rode along with our prompt.
  const ATTACH_FILENAME =
    /^[^\s/\\][^/\\]{0,118}?\.(pdf|docx?|xlsx?|xlsm|pptx?|txt|md|csv|tsv|png|jpe?g|gif|webp|svg|avif|heic|heif|tiff?|bmp|ico|zip|7z|rar|tar|gz|bz2|xz|mp3|m4a|flac|ogg|opus|mp4|mov|webm|mkv|avi|m4v|wav|json|xml|ya?ml|toml|html?|rtf|odt|ods|odp|epub|mobi|azw3|py|js|ts|java|c|cpp|h|rs|go|sh|css|log|tex|psd|ai|sketch|fig|iso|dmg)(\s*\(\d+(\.\d+)?\s*(kb|mb|gb|bytes?)\)|\s+\d+(\.\d+)?\s*(kb|mb|gb|bytes?))?$/i;
  function composerAttachmentPresent(composer) {
    if (!composer) return false;
    let container = composer.parentElement;
    let formContainer = null;
    for (let node = composer.parentElement, depth = 0;
      node && depth < 4; node = node.parentElement, depth++) {
      if (["BODY", "MAIN", "HTML"].includes(node.tagName)) break;
      const mark = [node.getAttribute?.("class"),
        node.getAttribute?.("id"),
        node.getAttribute?.("data-testid")]
        .filter(Boolean).join(" ");
      // A composer-marked ancestor above the form is the whole
      // neighbourhood (H65-7): the chip tray commonly sits
      // beside the form inside it, so the marked ancestor wins
      // over the nearer form instead of stopping the climb.
      if (/(composer|prompt|chat-input|input-area)/i.test(mark)) {
        container = node;
        formContainer = null;
        break;
      }
      if (node.tagName === "FORM" && !formContainer)
        formContainer = node;
    }
    if (formContainer) container = formContainer;
    if (container
      && ["BODY", "MAIN", "HTML"].includes(container.tagName))
      container = null;
    const inScope = (el) => el === composer
      || composer.contains?.(el)
      || (container && container.contains(el));
    // A staged file selection on the composer's own upload
    // input, even before/without a rendered chip.
    for (const input of all("input[type='file']")) {
      if (!input.files?.length) continue;
      if (inScope(input)) return true;
      let node = input.parentElement;
      for (let depth = 0; node && depth < 5;
        node = node.parentElement, depth++)
        if (node.contains?.(composer)) return true;
    }
    const attachmentSignal = (el, filenameLeaf = true,
      strongScope = false) => {
      if (el === composer) return false;
      // A staged file selection on an upload input inside the
      // scanned scope (including inside an open shadow root,
      // H76-2), even before/without a rendered chip. Upload
      // inputs are routinely hidden, so this leg precedes the
      // visibility gate the rendered-chip signals require.
      if (el.tagName === "INPUT"
        && (el.getAttribute?.("type") || "").toLowerCase() === "file"
        && el.files?.length) return true;
      const name = nameOf(el);
      const mark = [el.getAttribute?.("class"),
        el.getAttribute?.("id"),
        el.getAttribute?.("data-testid")]
        .filter(Boolean).join(" ");
      const chipMark =
        /(attachment|attached|file|upload|image)[-_](chip|preview|item|thumbnail|card)|chip[-_](attachment|file|image)/i
          .test(mark);
      // Hidden tray (H83-6): a staged chip in a display-none
      // tray still sends with the prompt, so a STRONG signal
      // (attachment id, chip mark carrying a filename, or a
      // remove-attachment control naming its file) counts even
      // when hidden. A bare hidden template with no filename
      // proves nothing and stays clear.
      if (!visible(el)) {
        const text = clean(rawTextDeep(el));
        return Boolean(
          (el.hasAttribute?.("data-attachment-id")
            || el.hasAttribute?.("data-file-id"))
          && (ATTACH_FILENAME.test(text) || text.length > 0)
          || (chipMark && ATTACH_FILENAME.test(text))
          || (["button", "link"].includes(roleOf(el))
            && /^(remove|delete|clear|dismiss)\s+.+\.[a-z0-9]{2,5}$/i
              .test(name)));
      }
      // Remove-attachment chip control (H83-6: Delete/Clear/
      // Dismiss wording and a bare Remove inside the composer
      // neighbourhood are the same chip control).
      if (["button", "link"].includes(roleOf(el))
        && (/^(remove|delete|clear|dismiss)\b/i.test(name)
          && /(attachment|file|image|upload)/i.test(name)
          || /^(remove|delete|clear|dismiss)\s+.+\.[a-z0-9]{2,5}$/i
            .test(name)
          || /^(remove|delete|dismiss)$/i.test(name)
            && (chipMark || strongScope)))
        return true;
      if (chipMark
        && !["button", "link"].includes(roleOf(el)))
        return true;
      if (el.hasAttribute?.("data-attachment-id")
        || el.hasAttribute?.("data-file-id")) return true;
      if (el.tagName === "IMG") {
        const src = String(el.getAttribute?.("src") ?? "");
        const alt = clean(el.getAttribute?.("alt"));
        if (/^(blob:|data:image\/)/i.test(src)
          || ATTACH_FILENAME.test(alt)
          || /^(attached|uploaded)\b/i.test(alt)) return true;
      }
      // Filename chip leaf (not a suggestion/download link).
      return filenameLeaf
        && !["button", "link"].includes(roleOf(el))
        && ![...el.children].some((child) =>
          clean(rawText(child)))
        && ATTACH_FILENAME.test(clean(rawText(el)));
    };
    const roots = container ? [container] : [composer];
    for (const root of roots)
      for (const el of deepElements(root))
        if (attachmentSignal(el, true, true)) return true;
    // Sibling scope (H65-7): a chip tray rendered beside the
    // container (or beside its parent wrapper) is still the
    // composer's staged attachment. Bounded: direct siblings
    // only, signals within two levels of the sibling, answer
    // history (Like+Dislike trio) skipped, and a filename leaf
    // counts only when the sibling's whole text is the filename.
    if (container) {
      const levels = [container, container.parentElement]
        .filter((node) => node?.parentElement
          && !["BODY", "MAIN", "HTML"]
            .includes(node.parentElement.tagName));
      for (const node of levels) {
        for (const sibling of node.parentElement.children ?? []) {
          // Hidden sibling tray counts only on a strong signal
          // inside attachmentSignal (H83-6), never a bare leaf.
          if (sibling === node || sibling.contains?.(composer))
            continue;
          const subtree = deepElements(sibling);
          // A chip tray is small; a huge sibling is history or
          // page chrome, never the composer's attachment tray.
          if (subtree.length > 300) continue;
          const buttonNames = subtree
            .filter((el) => roleOf(el) === "button").map(nameOf);
          if (buttonNames.includes("Like")
            && buttonNames.includes("Dislike")) continue;
          const filenameOnly =
            ATTACH_FILENAME.test(clean(rawTextDeep(sibling)));
          for (const el of subtree) {
            let depth = 0;
            for (let up = el; up && up !== sibling;
              up = parentOf(up)) depth++;
            if (depth > 2) continue;
            const host = shadowHostOf(el);
            if (attachmentSignal(el, filenameOnly
              || (host && ATTACH_FILENAME
                .test(clean(rawTextDeep(host)))))) return true;
          }
        }
      }
    }
    // Shadow tray beside the container at body level (H76-2):
    // the tray host can sit directly under BODY beside the
    // composer form, where the light-DOM sibling scope above
    // deliberately does not reach (answer history lives there
    // too, and a filename leaf in history must still serve).
    // Only signals inside an open shadow root count at this
    // level -- a shadow chip/remove control/filename beside
    // the composer is a staged attachment the guard previously
    // could not see at all, so the file rode along silently;
    // it now refuses proven not-dispatched at
    // composer-attachment (monitor: remove/send the attachment
    // manually in the site tab, then retry), never clicked,
    // cleared or sent by us. Bounded like the sibling scope:
    // direct siblings, small subtree, shallow depth, answer
    // history (Like+Dislike) skipped.
    const anchor = container ?? composer;
    const anchorParent = anchor?.parentElement;
    if (anchorParent
      && ["BODY", "MAIN"].includes(anchorParent.tagName)) {
      for (const sibling of anchorParent.children ?? []) {
        if (sibling === anchor || sibling.contains?.(composer))
          continue;
        const subtree = deepElements(sibling);
        if (subtree.length > 300) continue;
        if (!subtree.some((el) => inShadow(el))) continue;
        const buttonNames = subtree
          .filter((el) => roleOf(el) === "button").map(nameOf);
        if (buttonNames.includes("Like")
          && buttonNames.includes("Dislike")) continue;
        for (const el of subtree) {
          if (!inShadow(el)) continue;
          let depth = 0;
          for (let up = el; up && up !== sibling;
            up = parentOf(up)) depth++;
          if (depth > 4) continue;
          const host = shadowHostOf(el);
          const filenameOnly = ATTACH_FILENAME
            .test(clean(rawTextDeep(sibling)))
            || (host && ATTACH_FILENAME
              .test(clean(rawTextDeep(host))));
          if (attachmentSignal(el, filenameOnly)) return true;
        }
      }
    }
    return false;
  }
  const requireNoAttachment = (composer) => {
    if (composerAttachmentPresent(composer))
      fail("BROWSER_CHAT_NOT_EMPTY", false, "composer-attachment");
  };

  // Rival editable draft (H69-3): Arena already joins a rival
  // textbox holding a draft to its candidate set (H65-6), but
  // the Duck/Gemma/DeepSeek composer locators are narrow
  // (reviewed name/placeholder), so a rival editable holding
  // the user's unsent text was invisible to every draft check
  // and a fresh/new-chat click destroyed it. Before any
  // fresh-thread mutation, ANY other visible editable holding
  // user text -- textarea, text-like input, or contenteditable,
  // whatever its name -- refuses proven not-dispatched at
  // fresh-chat-draft (monitor: composer-draft-present, clear
  // the draft manually, then retry) with zero clicks. An empty
  // rival editable (a search box) proves nothing and serves.
  // Disabled/read-only editables are not user drafts in
  // progress, and the chosen composer plus its own editable
  // ancestors/descendants are the composer, never rivals.
  function rivalEditableDraftPresent(composer, exceptText = null) {
    const editableValue = (el) => el.isContentEditable
      || !["TEXTAREA", "INPUT"].includes(el.tagName)
      ? rawText(el) : String(el.value ?? "");
    // Open-shadow rival editables count too (H83-4): a draft
    // in a shadow composer beside the light-DOM composer was
    // invisible and a fresh/select click could destroy it.
    for (const el of deepAll().filter((node) =>
      ["TEXTAREA", "INPUT"].includes(node.tagName)
      || node.hasAttribute?.("contenteditable"))) {
      if (!visible(el) || disabledOf(el) || el.readOnly === true
        || el.getAttribute?.("aria-readonly") === "true") continue;
      if (composer && (el === composer
        || el.contains?.(composer) || composer.contains?.(el)))
        continue;
      if (el.tagName === "INPUT") {
        const type = (el.getAttribute("type") || "text")
          .toLowerCase();
        if (["hidden", "file", "checkbox", "radio", "button",
          "submit", "reset", "image", "range", "color"]
          .includes(type)) continue;
      } else if (el.tagName !== "TEXTAREA"
        && el.isContentEditable !== true
        && !["", "true", "plaintext-only"].includes(
          String(el.getAttribute?.("contenteditable") ?? "")
            .toLowerCase())) continue;
      const value = editableValue(el);
      // Our own staged prompt carried into a remounted
      // composer is not a rival user draft; composer identity
      // proof judges that shape at its exact stage.
      if (exceptText !== null
        && normalizeDraft(value) === normalizeDraft(exceptText))
        continue;
      if (clean(value)) return true;
    }
    return false;
  }
  const requireNoRivalDraft = (composer, exceptText = null) => {
    if (rivalEditableDraftPresent(composer, exceptText))
      fail("BROWSER_CHAT_NOT_EMPTY", false, "fresh-chat-draft");
  };

  // New-chat link validation (H58-8): a "New chat" link is
  // clicked in the user's tab, so its destination must be
  // proven same-origin, same-tab and non-download before it
  // is a candidate at all. A foreign/javascript:/data: href,
  // a target=_blank (new tab/window) or a download attribute
  // is never clicked; the candidate set then fails closed at
  // new-chat (open a new chat manually, then retry). A
  // href-less button/div control keeps its reviewed shape.
  function newChatLinkSafe(el) {
    if (!el) return false;
    if (el.hasAttribute?.("download")) return false;
    const target = clean(el.getAttribute?.("target")).toLowerCase();
    if (target && target !== "_self") return false;
    const href = el.getAttribute?.("href");
    if (href === null || href === undefined) return true;
    try {
      const url = new URL(String(href), String(location.href ?? ""));
      if (url.origin !== new URL(String(location.href ?? "")).origin
        || !["http:", "https:"].includes(url.protocol))
        return false;
      // A history item titled "New Chat" links INTO an
      // existing conversation (H27-2): a thread-shaped path
      // (/c/<id>, /chat/<id>, ...) is never a new-chat
      // destination, whatever its label says.
      const segments = url.pathname.split("/").filter(Boolean);
      for (let i = 0; i + 1 < segments.length; i++)
        if (["c", "chat", "s", "conversation", "thread"]
            .includes(segments[i].toLowerCase())
          && /^[A-Za-z0-9_-]{6,128}$/.test(segments[i + 1])
          && !["new", "settings", "login", "home"]
            .includes(segments[i + 1].toLowerCase()))
          return false;
      return true;
    } catch { return false; }
  }

  // Never click a human-choice control, whatever a caller resolved.
  const FORBIDDEN_CLICK = /^(log in|sign in|sign up|create account|continue with (google|apple|facebook|microsoft|github)|log in with (google|apple|facebook|microsoft|github)|login with apple|verify( you are human| your account| identity)?|i am human|accept( all| cookies)?|i accept|accept (&|and) continue|agree|i agree|agree (&|and) continue|terms( of service)?|allow( all)?|subscribe|upgrade( now| plan)?|delete( account| chat| conversation)?|remove account|sign out|log out)$/i;
  // Account-menu actions (H58-2): a foreign account/profile menu
  // read as a model catalogue must never be catalogued, selected
  // or clicked -- not even via the allowName row-click path,
  // which exists for model rows whose label merely resembles a
  // gate word. Sign-out/settings/profile/billing/delete-account
  // are human-choice account actions, never models.
  // Chat-action rows are the same foreign-menu class (H83-7):
  // a conversation menu (Rename/Delete/Archive/Share chat)
  // read as a model catalogue could catalogue and click a
  // destructive row as if it were a model.
  const ACCOUNT_ACTION = /^(sign out|log out|logout|settings|profile|account|my account|account settings|billing|subscription|manage subscription|upgrade( to .+| plan| now)?|delete account|(rename|delete|archive|share|pin|unpin|export|duplicate|move) (chat|conversation)|clear (chat )?history|delete all chats|archive all chats|new folder|preferences|help|about)$/i;
  const isAccountAction = (label) =>
    ACCOUNT_ACTION.test(clean(label));
  // Attach-menu actions (H63-12): the Gemma composer Attach
  // trigger sits in the composer neighbourhood exactly like the
  // model trigger, so a sole Attach menu was opened and its
  // Upload/Add rows catalogued (and selectable) as models.
  // Attach/upload rows are foreign-menu actions, never models,
  // and an attach-named trigger is never a model trigger.
  const ATTACH_ACTION = /^(attach( file| files| image| photo| document)?|upload( file| files| image| photo| document| from .+)?|add (a )?(file|files|photo|photos|image|images|attachment|document)|insert (file|image|photo|document)|take (a )?(photo|picture)|choose (a )?(file|photo|image)|browse( files)?|from (google )?drive|camera|photo library|files?)$/i;
  const isAttachAction = (label) =>
    ATTACH_ACTION.test(clean(label));
  const isForeignAction = (label) =>
    isAccountAction(label) || isAttachAction(label);
  // A menu is proven foreign (account/profile, not models) by
  // one decisive account row, or two account-action rows
  // together; a lone footer row beside real models proves
  // nothing either way and is simply never selectable (locked
  // by the row filter at each adapter / click-forbidden here).
  const isForeignMenu = (labels) => {
    const account = labels.filter(isForeignAction);
    return (labels.length > 0 && account.length === labels.length)
      || account.length >= 2 || account.some((label) =>
      /^(sign out|log out|logout|delete account|billing|manage subscription|account settings|my account|(rename|delete|archive|share) (chat|conversation)|clear (chat )?history|delete all chats)$/i
        .test(clean(label)) || isAttachAction(label));
  };
  // Hit proof (H63-3, mirroring the reviewed Arena/DeepSeek
  // driver clickUnique/hitProof): a programmatic click/fill must
  // never fire through a covering overlay, an aria-hidden/inert
  // subtree, pointer-events:none, or a clipped/off-viewport box
  // a human could not operate -- the site handler would run on
  // a control the user cannot see, beside whatever modal the
  // user is actually looking at. Returns the exact obstruction
  // reason, or null when the element is proven topmost at its
  // centre. Layout-less fixtures (zero-size body) have no
  // geometry to prove and keep the style/attribute verdicts.
  // The caller scrolls into view first, so a legitimate
  // below-fold control is proven after scrolling, not refused
  // for merely starting offscreen.
  function hitObstruction(el) {
    for (let node = el; node && node.nodeType === 1;
      node = node.parentElement) {
      if (node.getAttribute?.("aria-hidden") === "true")
        return "aria-hidden";
      if (node.inert === true || node.hasAttribute?.("inert"))
        return "inert";
    }
    if (styleOf(el)?.pointerEvents === "none")
      return "pointer-events-none";
    if (!hasLayout()) return null;
    const rect = rectOf(el);
    if (!(rect.width > 0 && rect.height > 0)) return "clipped";
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const viewWidth = Number(globalThis.innerWidth);
    const viewHeight = Number(globalThis.innerHeight);
    if (Number.isFinite(viewWidth) && viewWidth > 0
      && Number.isFinite(viewHeight) && viewHeight > 0
      && (centerX < 0 || centerY < 0
        || centerX > viewWidth || centerY > viewHeight))
      return "outside-viewport";
    for (let node = el.parentElement; node && node.nodeType === 1;
      node = node.parentElement) {
      const style = styleOf(node);
      if (!style) continue;
      if (["hidden", "clip", "auto", "scroll"].includes(style.overflow)
        || ["hidden", "clip", "auto", "scroll"].includes(style.overflowX)
        || ["hidden", "clip", "auto", "scroll"].includes(style.overflowY)) {
        const box = rectOf(node);
        if (box.width > 0 && box.height > 0
          && (centerX < box.left - 1 || centerX > box.right + 1
            || centerY < box.top - 1 || centerY > box.bottom + 1))
          return "clipped";
      }
    }
    if (typeof document.elementFromPoint === "function") {
      let top = null;
      try { top = document.elementFromPoint(centerX, centerY); }
      catch { top = null; }
      if (!top || (top !== el && !el.contains?.(top)))
        return "covered";
    }
    return null;
  }
  // Open native modal dialogs (H68-3): showModal() makes the
  // rest of the page inert, so a programmatic click/fill outside
  // the dialog would act on a surface the user cannot operate,
  // past whatever human choice the dialog is asking. :modal is
  // the exact native proof; a non-modal open dialog inerts
  // nothing and is judged by the gate-content scans instead.
  const openModalDialogs = () => deepAll().filter((el) =>
    el.tagName === "DIALOG" &&
    visible(el) && (() => {
      try { return el.matches?.(":modal") === true; }
      catch { return false; }
    })());
  // A dialog surface the adapters themselves operate: the Arena
  // model picker, or a menu/listbox catalogue rendered as a
  // native dialog. Gate content inside one still gates first
  // (challenge/Terms/login run before the modal verdict).
  const menuLikeDialog = (el) => isPickerDialog(el)
    || all("*", el).some((node) =>
      ["menu", "listbox", "menuitem", "menuitemradio",
        "menuitemcheckbox", "option"].includes(roleOf(node)));
  // Native activation semantics (H68-1, H83-2, H83-3): what
  // the browser itself would do on click, beyond any site
  // handler. A submit/reset control (a <button> with no/invalid
  // type inside a form is a submit control by default) submits
  // or resets the user's draft; a link (the element or an
  // ancestor) navigates; a label -- the element OR an ancestor
  // (H83-2) -- forwards the click to its labelled control as a
  // second click, unless the click path is native interactive
  // content, which the browser does not forward. Only the two
  // intended native actions may fire: the proven Send
  // submitting its own same-origin chat form by exact POST
  // (intent "send"; a GET/default/invalid method would put the
  // named composer value in the navigation query string, and a
  // foreign/javascript: formaction or a new-tab formtarget
  // would leak/navigate -- all refused), and the validated
  // same-origin New chat link (intent "new-chat", re-proven by
  // newChatLinkSafe). A form method="dialog" close is allowed
  // only inside a picker/menu dialog the adapters operate.
  // Popover/invoker activation (H85-6): a button/input carrying
  // popovertarget(+action) toggles/shows/hides a popover on
  // click, and commandfor/command invokes its target (show-modal,
  // close, popover commands, custom commands) -- native actions
  // beyond any site handler that the proof below did not model,
  // so a Send-shaped popover invoker was clicked and the turn
  // reported dispatched/uncertain instead of refused
  // not-dispatched. Presence is judged, never the target's
  // existence: the shape alone is layout drift. The invoker may
  // be an ancestor button of the clicked node.
  // Enumerated attributes (type/formmethod/method/formtarget/
  // target) match exactly, ASCII case-insensitive and NEVER
  // trimmed (H83-3): type=" button " is an invalid button type
  // and therefore a submit control, type=" submit " on an
  // <input> is a text input, method=" post " is not POST, and
  // formtarget=" _self " is a named browsing context, not
  // _self. Everything else returns the exact native action
  // that would have fired, and the click is refused
  // not-dispatched at click-native-action (monitor: layout
  // changed, check the site tab manually, then retry).
  function nativeActionOf(el, intent) {
    const enumerated = (node, name) => {
      const value = node.getAttribute?.(name);
      return value === null || value === undefined
        ? null : String(value).toLowerCase();
    };
    for (let node = el; node && node.nodeType === 1;
      node = parentOf(node)) {
      if (["BUTTON", "INPUT"].includes(node.tagName)) {
        if (node.hasAttribute?.("popovertarget")
          || node.hasAttribute?.("popovertargetaction"))
          return "popover";
        if (node.hasAttribute?.("commandfor")
          || node.hasAttribute?.("command"))
          return "invoker-command";
      }
    }
    for (let node = el; node && node.nodeType === 1;
      node = node.parentElement) {
      if (!["A", "AREA"].includes(node.tagName)
        || !node.hasAttribute?.("href")) continue;
      if (intent === "new-chat" && node === el
        && newChatLinkSafe(el)) break;
      return "navigate";
    }
    const labelable = (node) => Boolean(node && node.nodeType === 1
      && (["BUTTON", "METER", "OUTPUT", "PROGRESS", "SELECT",
        "TEXTAREA"].includes(node.tagName)
        || (node.tagName === "INPUT"
          && enumerated(node, "type") !== "hidden")));
    const interactive = (node) =>
      ["BUTTON", "SELECT", "TEXTAREA", "DETAILS", "EMBED",
        "IFRAME", "LABEL"].includes(node.tagName)
      || (["A", "AREA"].includes(node.tagName)
        && node.hasAttribute?.("href"))
      || (node.tagName === "IMG" && node.hasAttribute?.("usemap"))
      || (node.tagName === "INPUT"
        && enumerated(node, "type") !== "hidden")
      || (["AUDIO", "VIDEO"].includes(node.tagName)
        && node.hasAttribute?.("controls"));
    for (let node = el; node && node.nodeType === 1;
      node = parentOf(node)) {
      if (node.tagName !== "LABEL") continue;
      let labelled = null;
      if (node.hasAttribute?.("for")) {
        const target = document.getElementById?.(
          node.getAttribute("for"));
        labelled = labelable(target) ? target : null;
      } else {
        labelled = all(
          "button, input, meter, output, progress, select, textarea",
          node).find((candidate) => {
            if (!labelable(candidate)) return false;
            // A control inside a nested label belongs to that
            // label, not to this one.
            for (let up = candidate.parentElement;
              up && up !== node; up = up.parentElement)
              if (up.tagName === "LABEL") return false;
            return true;
          }) ?? null;
      }
      if (!labelled || labelled === el) continue;
      let interactivePath = false;
      for (let up = el; up && up !== node; up = parentOf(up))
        if (interactive(up)) { interactivePath = true; break; }
      if (!interactivePath) return "label-forward";
    }
    const formOf = () => {
      if (el.form && el.form.nodeType === 1) return el.form;
      const owner = el.getAttribute?.("form");
      if (owner) {
        const form = document.getElementById?.(owner);
        return form?.tagName === "FORM" ? form : null;
      }
      return el.closest?.("form") ?? null;
    };
    let action = null;
    if (el.tagName === "BUTTON") {
      const type = enumerated(el, "type");
      action = ["submit", "reset", "button"].includes(type)
        ? type : "submit";
    } else if (el.tagName === "INPUT") {
      const type = enumerated(el, "type");
      if (["submit", "image"].includes(type)) action = "submit";
      else if (type === "reset") action = "reset";
    }
    if (!action || action === "button") return null;
    const form = formOf();
    if (!form) return null; // no form owner: nothing native fires
    if (action === "reset") return "reset";
    // Presence-based override: a present formmethod (even an
    // invalid/whitespace one) is the submitter's method state,
    // never silently the form's; only exact POST may dispatch
    // a Send, so GET/default/invalid can never leak the prompt
    // in a query string (H83-3).
    const method = enumerated(el, "formmethod")
      ?? enumerated(form, "method");
    if (method === "dialog") {
      const dialog = el.closest?.("dialog");
      return dialog && menuLikeDialog(dialog) ? null : "dialog-close";
    }
    if (intent !== "send") return "submit";
    if (method !== "post") return "submit-get";
    const target = enumerated(el, "formtarget")
      ?? enumerated(form, "target");
    if (target && target !== "_self") return "submit-new-tab";
    const destination = el.getAttribute?.("formaction")
      ?? form.getAttribute?.("action");
    if (destination !== null && destination !== undefined
      && clean(destination)) {
      try {
        const url = new URL(String(destination),
          String(location.href ?? ""));
        if (!["http:", "https:"].includes(url.protocol)
          || url.origin !== new URL(String(location.href ?? "")).origin)
          return "submit-foreign";
      } catch { return "submit-foreign"; }
    }
    return null;
  }
  function clickEl(el, { allowName = false, intent = "control" } = {}) {
    // Pre-click validation failures are proven not-dispatched and
    // carry their exact stage (click-target / click-forbidden /
    // click-native-action / gate-dialog): no click was
    // delivered, so a caller must never reclassify them as an
    // uncertain dispatch (generic twin of the DeepSeek A9 /
    // Arena A14 fixes). Only a throw from el.click() itself is
    // ambiguous -- the site handler may already have run -- and
    // propagates raw for the caller to judge.
    let forbidden = false;
    let nativeAction = null;
    try {
      if (!el || disabledOf(el) || typeof el.click !== "function")
        fail("BROWSER_LAYOUT_CHANGED", false, "click-target");
      forbidden = isAccountAction(nameOf(el))
        || (!allowName && FORBIDDEN_CLICK.test(nameOf(el)));
      nativeAction = nativeActionOf(el, intent);
    } catch (error) {
      if (error instanceof OpError) throw error;
      fail("BROWSER_LAYOUT_CHANGED", false, "click-target");
    }
    if (forbidden)
      fail("BROWSER_LAYOUT_CHANGED", false, "click-forbidden");
    // Native submit/reset/navigation (H68-1): proven
    // not-dispatched at click-native-action; the user's draft
    // and tab are untouched, monitor next step is check the
    // site tab manually (the control shape changed).
    if (nativeAction)
      fail("BROWSER_LAYOUT_CHANGED", false, "click-native-action");
    // A modal dialog not containing the target inerts it
    // (H68-3): proven not-dispatched at gate-dialog; monitor
    // next step is resolve the dialog in the site tab manually,
    // then retry -- never a click past a human choice.
    if (openModalDialogs().some((dialog) => !dialog.contains(el)))
      fail("BROWSER_CONTROL_OBSTRUCTED", false, "gate-dialog");
    try { el.scrollIntoView?.({ block: "center", inline: "nearest" }); } catch {}
    // Covered/aria-hidden/offscreen target (H63-3): proven
    // not-dispatched, exact stage click-obstructed; monitor
    // next step is resolve the overlay in the site tab, then
    // retry -- never a forced click through it.
    let obstruction = null;
    try { obstruction = hitObstruction(el); }
    catch { obstruction = "covered"; }
    if (obstruction)
      fail("BROWSER_CONTROL_OBSTRUCTED", false, "click-obstructed");
    try { el.focus?.(); } catch {}
    try {
      el.click();
    } catch (error) {
      // Raw non-send click throw (Y15): the stage was lost and
      // the verdict flattened to unexpected-error. A picker/
      // toggle/new-chat click is pre-dispatch for the chat
      // turn, so it fails proven not-dispatched at
      // click-target (monitor: layout changed, check the tab
      // manually -- the click may have mutated selection).
      // Send intent keeps the raw throw: the handler may
      // already have submitted and the caller stamps uncertain.
      if (intent === "send") throw error;
      fail("BROWSER_LAYOUT_CHANGED", false, "click-target");
    }
    // H85-7: never leave keyboard focus parked on the clicked
    // control. While the answer wait runs (minutes), a focused
    // Send/Stop/picker control captures the user's Space/Enter
    // keystrokes in this tab and can re-activate it. Blur only
    // our own target; focus the site itself moved elsewhere
    // (e.g. back to the composer) is left alone here and judged
    // by the composer release below.
    try {
      if (document.activeElement === el) el.blur?.();
    } catch {}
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
  // The caller's budget is a HARD deadline (cycle 20 H2): the
  // background forwards its remaining queue budget, which may be
  // far under the host's 1000 ms minimum, and raising it to a
  // 1000 ms floor let this script click Send after the host had
  // already timed out and could retry -- a duplicate send. A
  // supplied budget is therefore never raised (only capped at
  // the aligned maximum); an absent/invalid one keeps the
  // caller's fallback. Expiry before any mutating step fails
  // proven not-dispatched: BROWSER_UI_TIMEOUT at the existing
  // closed-enum op-deadline stage, field timeoutMs (the same
  // verdict the background reports for an op that outlives its
  // budget; monitor next step: check the site tab, then try
  // again -- nothing was resent).
  const clampTimeout = (value, fallback, max) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(Math.max(Math.floor(n), 1), max);
  };
  const deadlineExpired = (deadline) => Date.now() >= deadline;
  function requireBeforeDeadline(deadline) {
    if (deadlineExpired(deadline))
      fail("BROWSER_UI_TIMEOUT", false, "op-deadline",
        { field: "timeoutMs" });
  }
  // Poll `check` until it returns a truthy value. `guardFn` runs first
  // on every sample and may throw a fail-closed error. Returns null on
  // timeout; the caller decides which error that means. Expiry is
  // checked BEFORE the first sample (and before every later one):
  // a sample taken after the deadline could resolve a send/picker
  // target the caller then clicks past its budget.
  async function waitFor(check, deadline, guardFn = null, capMs = null) {
    const end = capMs ? Math.min(deadline, Date.now() + capMs) : deadline;
    for (;;) {
      if (Date.now() >= end) return null;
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
    || byRoleName(["combobox", "textbox", "searchbox"],
      ["Search models"], el).length > 0;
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
    // The Turnstile widget renders as a .cf-turnstile div
    // before (or without) its iframe; that div leg is the same
    // structural challenge as the iframe leg (visible, and at
    // interactive size when layout exists), never page prose.
    if (deepAll().filter((el) => (el.tagName === "IFRAME"
      && /hcaptcha|recaptcha|challenges\.cloudflare\.com|turnstile/i
        .test(`${el.getAttribute?.("src") ?? ""} ${el.getAttribute?.("title") ?? ""} ${el.getAttribute?.("class") ?? ""}`))
      || (el.getAttribute?.("class") ?? "").split(/\s+/)
        .includes("cf-turnstile"))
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
    const password = controls(document, snapshot).some((el) =>
      el.tagName === "INPUT"
      && (el.getAttribute?.("type") || "").toLowerCase()
        === "password");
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
    if (adapter.siteId === "deepseek") {
      // DeepSeek has no guest composer (reviewed evidence): a
      // visible sign-in control means the signed-in surface is
      // not proven, even beside a composer-shaped textarea, the
      // same rule Arena uses. Treating it as an optional guest
      // Log in listed modes and dispatched into the login wall.
      if (location.pathname === "/sign_in") return "sign-in-page";
      const dialogs = pickerDialogsOf(snapshot);
      return byRoleName(["button", "link"],
        ["Log in", "Sign in", "Sign up", "Continue with Google",
          "Log in with Google", "Login with Apple"],
        document, snapshot)
        .some((el) => !dialogs.some((dialog) => dialog.contains(el)))
        ? "sign-in-control" : null;
    }
    // A guest composer may coexist with an optional Log in
    // control in page chrome, but a login DIALOG beside that
    // composer is a gate, not an option (D35-8): dispatching
    // past it sent the turn into the login wall and reported
    // it uncertain. A visible non-picker dialog carrying a
    // sign-in control or a short sign-in-to-continue shape
    // gates at gate-login/login-wall (monitor: sign in
    // manually in the site tab, then retry), zero dispatch.
    const dialogs = pickerDialogsOf(snapshot);
    const loginDialog = controls(document, snapshot).some((el) =>
      ["dialog", "alertdialog"].includes(roleOf(el))
      && !isPickerDialog(el)
      && clean(rawTextDeep(el)).length <= 600
      && (byRoleName(["button", "link"],
          ["Log in", "Sign in", "Continue with Google",
            "Log in with Google", "Login with Apple", "Sign up"],
          el).length > 0
        || /\b(sign in|log in) to continue\b/i
          .test(clean(rawTextDeep(el)))));
    if (loginDialog) return "login-wall";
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
    // Unknown-shape quota surface (D35-6 content twin): a
    // short alert/status/dialog surface carrying the quota
    // shape but no recognised action button read as "no
    // quota" and the turn dispatched into the limit. An
    // alert-role surface is structural, never quoted answer
    // prose, so it gates guest/limit at gate-quota exactly.
    for (const el of controls(document, snapshot)) {
      const role = roleOf(el);
      if (!["alert", "status", "dialog", "alertdialog"]
        .includes(role) || isPickerDialog(el))
        continue;
      const text = clean(rawTextDeep(el));
      if (!text || text.length > 300) continue;
      if (guestShape(text)) return "guest";
      if (limitText(text)) return "limit";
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
      + "dialog, [role='dialog'], [role='alertdialog']")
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
    const surfaces = all("[role='alert'], dialog, [role='dialog'], "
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
    // Kinds mirror deepseek-driver errorKind one for one: quota
    // and capacity are different owner waits, a verification-code
    // gate is not a session expiry, and a site-error banner is a
    // precise stop instead of a full-deadline uncertain turn.
    if (/daily (?:usage )?limit|usage limit|quota|too many (?:requests|messages)|rate limit/i
      .test(gateText)) return "quota";
    if (/server (?:is )?busy|capacity|try again later/i.test(gateText))
      return "capacity";
    if (/verify your account|verification code/i.test(gateText))
      return "verification";
    if (/session (?:has )?expired|please log in|sign in to continue/i
      .test(gateText)) return "login";
    if (/failed to send|something went wrong|network error/i
      .test(gateText)) return "site-error";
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
      return { code: "BROWSER_CAPTCHA_REQUIRED", state: "challenge",
        stage: "gate-challenge" };
    if (termsPresent(adapter.siteId, snap))
      return { code: "BROWSER_TERMS_REQUIRED", state: "terms-required",
        stage: "gate-terms" };
    if (arenaQuotaGate(adapter, snap))
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit", stage: "gate-quota" };
    const deepseekGate = deepseekQuotaGate(adapter, snap);
    if (deepseekGate === "quota" || deepseekGate === "capacity")
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit",
        stage: deepseekGate === "quota"
          ? "deepseek-quota-banner" : "deepseek-capacity-banner" };
    if (deepseekGate === "verification")
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: "verification-required",
        stage: "deepseek-verification-banner" };
    if (deepseekGate === "login")
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: "session-expired",
        stage: "deepseek-login-banner" };
    if (deepseekGate === "site-error")
      return { code: "BROWSER_SITE_ERROR", state: "site-error",
        stage: "deepseek-site-error-banner" };
    const quota = gemmaQuotaGate(adapter, snap);
    if (quota === "guest")
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: "guest-quota", quotaGate: "guest", stage: "gate-quota" };
    if (quota === "limit")
      return { code: "BROWSER_RATE_LIMITED", state: "rate-limited",
        authState: "quota-limit", quotaGate: "limit", stage: "gate-quota" };
    const cause = loginCause(adapter, snap);
    if (cause)
      return { code: "BROWSER_LOGIN_REQUIRED", state: "login-required",
        authState: cause, stage: "gate-login" };
    // Blocking native modal dialog (H68-3), after every named
    // gate so a Terms/challenge/login/quota modal keeps its
    // exact verdict above: an open showModal() dialog inerts
    // the whole chat surface, so operating past it would act
    // on a page the user cannot use, past a human choice.
    // Exempt only the surfaces the adapters themselves operate
    // (model picker / menu catalogue dialog) and a modal that
    // contains the composer itself (the chat lives inside it).
    // An unrelated non-modal dialog inerts nothing and never
    // reaches here; its gate content is judged by the scans
    // above. Monitor: BROWSER_CONTROL_OBSTRUCTED at gate-dialog,
    // resolve the dialog in the site tab manually, then retry.
    let composers = [];
    try { composers = adapter.composerCandidates(snap); }
    catch { composers = []; }
    if (controls(document, snap).filter((el) =>
        el.tagName === "DIALOG" && (() => {
          try { return el.matches?.(":modal") === true; }
          catch { return false; }
        })()).some((dialog) =>
      !menuLikeDialog(dialog)
      && !composers.some((composer) => dialog.contains(composer))))
      return { code: "BROWSER_CONTROL_OBSTRUCTED", state: "unknown",
        stage: "gate-dialog" };
    return null;
  }
  function guard(adapter, dispatched = false) {
    // One visible-control snapshot per guard pass, shared by every
    // sub-check; the DOM cannot change during this synchronous
    // pass, so sharing cannot stale a fail-closed decision.
    const gate = gateState(adapter, controls());
    if (gate) fail(gate.code, dispatched, gate.stage ?? null,
      { authState: gate.authState, quotaGate: gate.quotaGate });
  }

  // ---- composer fill (never overwrites a user draft) ----
  const composerValue = (el) => el.isContentEditable
    ? rawText(el) : String(el.value ?? "");
  function setComposerValue(el, text) {
    if (el.isContentEditable) {
      // Focus/selection identity proof (H69-6): execCommand
      // selectAll/insertText act on whatever editor currently
      // holds focus/selection, not on el. Without proof, a
      // focus redirect (site focus trap, re-render) or a
      // selection parked in a rival editor made the fill
      // overwrite that rival's content while the intended
      // composer stayed empty. execCommand now runs only when
      // focus is proven inside el and the selection anchor is
      // proven inside el (re-anchored there first when the
      // selection API allows); focus/selection proven elsewhere
      // refuses not-dispatched at composer-identity (monitor:
      // layout-changed, check the site tab manually, then
      // retry), rival content untouched. When focus simply
      // does not land (active element stays body/null, so no
      // rival is proven either), the write goes directly to
      // el.textContent -- identity-proven by construction and
      // unable to touch any rival.
      try { el.focus?.(); } catch {}
      const inside = (node) => Boolean(node)
        && (node === el || el.contains?.(node));
      const active = document.activeElement;
      if (active && active !== document.body
        && active.tagName !== "HTML" && !inside(active))
        fail("BROWSER_LAYOUT_CHANGED", false, "composer-identity");
      let selection = null;
      try {
        selection = document.getSelection?.()
          ?? globalThis.getSelection?.() ?? null;
      } catch { selection = null; }
      const anchorOf = () => {
        const node = selection?.anchorNode;
        if (!node) return null;
        return node.nodeType === 1 ? node : node.parentElement;
      };
      if (selection && anchorOf() && !inside(anchorOf())) {
        // Re-anchor the selection inside the proven composer
        // before refusing: a stale selection in answer text
        // beside a correctly focused composer is not a rival
        // draft, but a selection that cannot be moved inside
        // el must never be execCommand's target.
        try {
          const range = document.createRange?.();
          if (range && typeof selection.removeAllRanges === "function"
            && typeof selection.addRange === "function") {
            range.selectNodeContents(el);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        } catch {}
        if (anchorOf() && !inside(anchorOf()))
          fail("BROWSER_LAYOUT_CHANGED", false, "composer-identity");
      }
      let inserted = false;
      if (inside(active)) {
        try {
          document.execCommand?.("selectAll", false, null);
          inserted = document.execCommand?.("insertText", false, text) === true;
        } catch { inserted = false; }
      }
      if (!inserted) el.textContent = text;
    } else {
      // H85-7: a textarea/input fill needs no keyboard focus --
      // the prototype setter plus input/change events are the
      // write. Focusing it parked the user's keystrokes in the
      // site composer for the whole turn.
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
    // H85-7: release any focus the fill took (contentEditable
    // execCommand proof above) so the staged prompt's composer
    // never captures the user's keystrokes while selection,
    // send-wait and the answer wait run. Only focus inside this
    // composer is released; a rival editor's focus is untouched.
    try {
      const active = document.activeElement;
      if (active && (active === el || el.contains?.(active)))
        active.blur?.();
    } catch {}
  }
  // Exact-draft identity, mirroring ui.mjs normalizeComposerDraft:
  // only editor artifacts (CRLF, trailing whitespace) normalize.
  // Collapsing all whitespace would prove a rewritten prompt equal
  // and dispatch altered text.
  const normalizeDraft = (text) => String(text ?? "")
    .replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  async function fillComposer(el, prompt, deadline, guardFn,
    draftStage = null, fillWindow = null) {
    // Fill-window dispatch truth (cycle 55 H54-5): filling is
    // a mutation the site (auto-send on input/change) or the
    // user (manual send in the shared tab) can dispatch before
    // our own click. fillWindow carries that truth to the
    // caller: proven (the exact prompt was observed in the
    // composer), selfCleared (we removed our own draft, so an
    // empty composer afterwards is our doing, not a dispatch),
    // and probe() -- corroborated dispatch evidence (busy,
    // answer history moved, prompt echo newly visible) while
    // the prompt is no longer in the filled element. A refill
    // over corroborated evidence would duplicate a turn that
    // may already be sent, so it fails uncertain/dispatched
    // at composer-fill instead (monitor: do not resend,
    // inspect the tab). An uncorroborated wipe stays the
    // proven hydration refill below.
    // One refill is allowed pre-dispatch if hydration wipes the draft;
    // a value that never proves equal to the prompt fails closed.
    // The composer is re-checked immediately before EVERY fill: a
    // draft the user typed while selection/fill-proof was waiting
    // is theirs and is never overwritten (M11 check-then-fill race).
    // A detached composer proves nothing (cycle 18 Y3): a re-render
    // can replace the element while selection/fill waits, and the
    // orphaned node keeps holding our prompt while the live
    // composer is empty or carries someone else's draft. Only an
    // explicit isConnected === false refuses; fixtures without the
    // property keep the value proof.
    for (let attempt = 0; attempt < 2; attempt++) {
      // Never refill over a fill that may already have
      // dispatched (H54-5): corroborated evidence since the
      // last attempt means the wiped composer was a send, not
      // hydration, and refilling would duplicate the turn.
      if (attempt > 0 && fillWindow?.probe?.())
        fail("BROWSER_TURN_UNCERTAIN", true, "composer-fill");
      // Typing is a mutation: never start (or refill) a fill the
      // caller's deadline has already expired.
      requireBeforeDeadline(deadline);
      if (el.isConnected === false)
        fail("BROWSER_LAYOUT_CHANGED", false, "composer-fill");
      const existing = composerValue(el);
      if (clean(existing)
        && normalizeDraft(existing) !== normalizeDraft(prompt))
        fail("BROWSER_CHAT_NOT_EMPTY", false, draftStage ?? "composer-draft");
      // Never fill a covered/aria-hidden/offscreen composer
      // (H63-3): the prompt would sit in a draft the user cannot
      // see, beside whatever overlay they are looking at, and a
      // later send proof could dispatch it unseen. Proven
      // not-dispatched at composer-obstructed (resolve the
      // overlay in the site tab, then retry). Removing our own
      // draft on failure paths below is never gated by this.
      // A modal dialog not containing the composer inerts it
      // (H68-3): filling would park the prompt in a draft the
      // user cannot see or operate, past the dialog's human
      // choice. Proven not-dispatched at gate-dialog (resolve
      // the dialog in the site tab, then retry).
      if (openModalDialogs().some((dialog) => !dialog.contains(el)))
        fail("BROWSER_CONTROL_OBSTRUCTED", false, "gate-dialog");
      try { el.scrollIntoView?.({ block: "center", inline: "nearest" }); }
      catch {}
      let obstruction = null;
      try { obstruction = hitObstruction(el); }
      catch { obstruction = "covered"; }
      if (obstruction)
        fail("BROWSER_CONTROL_OBSTRUCTED", false, "composer-obstructed");
      setComposerValue(el, prompt);
      // The prompt is now staged in the page (H76-1): a site
      // remount can carry it into a fresh live composer from
      // here on, so pre-dispatch cleanup must clear/prove it
      // absent there too, not only in this element. Set only
      // after the write returns, so a refusal before any write
      // (composer-identity) never claims a staged prompt.
      if (fillWindow) fillWindow.staged = true;
      // Synchronous transformation (site rewrites the text in its
      // input handler): no user input can have intervened yet, so
      // remove our prompt at once instead of leaving it exposed in
      // the composer (draft autosave) on a pre-dispatch failure.
      const immediate = composerValue(el);
      if (clean(immediate)
        && normalizeDraft(immediate) !== normalizeDraft(prompt)) {
        // Corroborated dispatch evidence beside the foreign
        // text (H83-1) is a send plus a new draft, not a
        // rewrite: uncertain/dispatched, foreign text kept.
        if (fillWindow?.probe?.())
          fail("BROWSER_TURN_UNCERTAIN", true, "composer-fill");
        if (fillWindow) fillWindow.selfCleared = true;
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
          // Hard deadline before the proof sample: a proof read
          // after expiry would carry the turn to a late send.
          // The catch below removes our own draft first.
          requireBeforeDeadline(deadline);
          guardFn?.();
          if (el.isConnected === false)
            fail("BROWSER_LAYOUT_CHANGED", false, "composer-fill");
          const value = composerValue(el);
          if (normalizeDraft(value) === normalizeDraft(prompt)) {
            proven = true;
            if (fillWindow) fillWindow.proven = true;
            break;
          }
          // Corroborated dispatch evidence stands (H54-5,
          // H83-1): the fill was dispatched by the site/user
          // before proof could land, whether the composer now
          // reads empty or already holds the next foreign
          // draft. Uncertain/dispatched at composer-fill,
          // never a refill or a not-dispatched verdict the
          // host could resend into a duplicate. Only with no
          // corroboration is foreign text a plain user draft.
          if (fillWindow?.probe?.())
            fail("BROWSER_TURN_UNCERTAIN", true, "composer-fill");
          if (clean(value))
            fail("BROWSER_CHAT_NOT_EMPTY", false, draftStage ?? "composer-draft");
          if (Date.now() >= proofEnd) break;
          await sleep(Math.min(POLL_MS,
            Math.max(1, proofEnd - Date.now())));
        }
      } catch (error) {
        // Gate/layout stop while our proven prompt sits in the
        // composer: take it back out before refusing. The
        // removal is ours (selfCleared), so the caller must
        // not read the empty composer afterwards as a possible
        // dispatch (H54-5).
        if (normalizeDraft(composerValue(el)) === normalizeDraft(prompt)) {
          if (fillWindow) fillWindow.selfCleared = true;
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
      if (fillWindow) fillWindow.selfCleared = true;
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
      // Boolean lock attributes lock by presence (H27-12):
      // data-locked="" is locked, only explicit "false" clears.
      if (value !== null && value !== undefined
        && value !== "false") return true;
    }
    const labels = [el, ...all("*", el)].flatMap((node) =>
      [node.getAttribute?.("aria-label"), node.getAttribute?.("title")]
        .filter((value) => typeof value === "string"));
    if (labels.some((value) => badgePhrase(value) !== null
      || /(^|[,;:\u2014\u2013-]\s*)upgrade(\s+(to|for|only|plan|required|needed|unlock|access|feature|features|model|models|tier|subscription|users?|members?)\b|\s*$|[,;:])/i.test(value)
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
  // Selected-marker parity with the reviewed Arena driver
  // (pressedOf): aria-checked / aria-selected / aria-pressed, or a
  // truthy aria-current. A narrower set here read a legitimately
  // selected Arena row as unproven identity (owner live evidence
  // 2026-12-25: repeated BROWSER_ARENA_IDENTITY_DRIFT, zero
  // dispatch, on a signed-in tab whose models had just listed).
  const checkedOf = (el) => el.getAttribute?.("aria-checked") === "true"
    || el.getAttribute?.("aria-selected") === "true"
    || el.getAttribute?.("aria-pressed") === "true"
    || ["true", "page", "step", "location", "date", "time"]
      .includes((el.getAttribute?.("aria-current") || "")
        .toLowerCase());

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
      // Cleanup is still a mutation: past the hard deadline the
      // picker is left as-is (the next op closes a pre-existing
      // menu itself) instead of Escape/clicking late.
      if (deadlineExpired(deadline)) return false;
      pressEscape();
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    if (isOpen() && !gateUp() && !deadlineExpired(deadline)
      && trigger && visible(trigger)
      && !disabledOf(trigger)) {
      try { clickEl(trigger); } catch {}
      await waitFor(() => (isOpen() ? null : true), deadline, null, 600);
    }
    return !isOpen();
  }
  // Open the model picker against a LIVE trigger resolver, never a
  // stale snapshot: after sign-in the site may render the trigger
  // late, replace it, swallow the first click, or render the menu
  // seconds after expanding (owner evidence 2026-12-25: Gemma
  // discovery failed BROWSER_LAYOUT_CHANGED/picker-open twice right
  // after login). Bounds: wait at most 10 s for the trigger to
  // resolve, then at most 3 clicks inside a 15 s open window. A
  // trigger reporting aria-expanded="true" is never clicked (that
  // would toggle its menu shut); its options are awaited instead.
  // A re-click happens only when the re-resolved trigger is not
  // expanded, so a slow-but-opening menu is never toggled closed.
  // Failure stages name the exact state: picker-trigger (never
  // resolved), picker-trigger-ambiguous (several candidates, none
  // provably the model trigger), picker-open-expanded (expanded
  // but no menu items rendered), picker-open-unexpanded (clicks
  // never expanded it).
  async function openPicker({ trigger, triggerOf, triggerAmbiguousOf,
    options, deadline, guardFn }) {
    const resolveTrigger = () => (triggerOf ? triggerOf() : trigger);
    const expandedOf = (el) =>
      el?.getAttribute?.("aria-expanded") === "true";
    const triggerStage = () => (triggerAmbiguousOf?.()
      ? "picker-trigger-ambiguous" : "picker-trigger");
    if (options().length) {
      // Pre-existing menu items are never accepted as this picker's
      // catalogue: they may be a foreign menu (account/billing)
      // while the model trigger is collapsed or unlabelled (M10).
      // Close whatever is open, prove it gone, then open the model
      // picker ourselves so the rows read are the ones our click
      // produced. A gate up at this point stops us before Escape.
      guardFn?.();
      requireBeforeDeadline(deadline);
      pressEscape();
      await waitFor(() => (options().length ? null : true),
        deadline, guardFn, 600);
      if (options().length) fail("BROWSER_LAYOUT_CHANGED", false, "picker-already-open");
    }
    let current = resolveTrigger();
    if (!current)
      current = await waitFor(() => resolveTrigger(),
        deadline, guardFn, 10000);
    if (!current) fail("BROWSER_LAYOUT_CHANGED", false, triggerStage());
    const openDeadline = Math.min(deadline, Date.now() + 15000);
    const awaitOptions = (until) => waitFor(
      () => (options().length ? true : null), until, guardFn);
    if (expandedOf(current)) {
      // Already expanded with no items yet: clicking would toggle
      // it shut, so only wait for its menu to render.
      requireBeforeDeadline(deadline);
      if (!await awaitOptions(openDeadline))
        fail("BROWSER_LAYOUT_CHANGED", false, "picker-open-expanded");
      return;
    }
    for (let clicks = 0; clicks < 3; clicks++) {
      current = resolveTrigger();
      if (!current) fail("BROWSER_LAYOUT_CHANGED", false, triggerStage());
      if (expandedOf(current)) {
        if (await awaitOptions(openDeadline)) return;
        fail("BROWSER_LAYOUT_CHANGED", false, "picker-open-expanded");
      }
      requireBeforeDeadline(deadline);
      clickEl(current);
      requireBeforeDeadline(deadline);
      // One click gets up to 5 s to render; a menu slower than
      // that is still awaited below while expanded, never
      // re-clicked shut.
      if (await awaitOptions(Math.min(openDeadline, Date.now() + 5000)))
        return;
      const after = resolveTrigger();
      if (expandedOf(after)) {
        if (await awaitOptions(openDeadline)) return;
        fail("BROWSER_LAYOUT_CHANGED", false, "picker-open-expanded");
      }
      if (Date.now() >= openDeadline) break;
      // Not expanded and no items: the click was swallowed (or the
      // trigger was replaced); loop re-resolves and re-clicks.
    }
    fail("BROWSER_LAYOUT_CHANGED", false, "picker-open-unexpanded");
  }

  // Assistant texts for selector-mapped sites; nested matches collapse
  // to the outermost element so one answer is never counted twice.
  function selectorAnswers(selector) {
    const found = all(selector).filter(visible);
    // Outermost-only in O(n x depth) (H12): the pairwise
    // contains() filter was quadratic in answer count on every
    // 150 ms poll.
    const foundSet = new Set(found);
    const outer = found.filter((el) => {
      for (let node = parentOf(el); node; node = parentOf(node))
        if (foundSet.has(node)) return false;
      return true;
    });
    // Elements stay aligned with texts (same filter) so the
    // prompt-echo proof can exclude the candidate answer's own
    // subtree (H45-2); texts/ambiguous semantics are unchanged.
    const entries = outer.map((el) =>
      ({ el, text: extractAnswerText(el) }))
      .filter((entry) => entry.text);
    return { texts: entries.map((entry) => entry.text),
      elements: entries.map((entry) => entry.el), ambiguous: false };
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
  // rows outside that container are a foreign menu, never
  // models (D31-11 content twin). A named container that does
  // not exist proves NO ownership: the old fallback returned
  // every row on the page, so a foreign menu was catalogued
  // as this picker's models. Named-but-missing is empty
  // (fail closed at picker-open), never unscoped.
  const menuScoped = (triggerEl, els) => {
    const ids = [triggerEl?.getAttribute?.("aria-controls"),
      triggerEl?.getAttribute?.("aria-owns")]
      .filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
    if (!ids.length) return els;
    const boxes = ids.map((id) => document.getElementById(id))
      .filter(Boolean);
    if (!boxes.length) return [];
    return els.filter((el) =>
      boxes.some((box) => box.contains(el)));
  };
  // Picker scroll settle (H83-8): a fixed 120 ms sleep after a
  // full-page scroll read the stale window when the
  // virtualized render lagged (proven at 250 ms), skipped
  // windows, and still reported the partial catalogue
  // complete. After every scroll/reseed the window signature
  // must CHANGE and then hold stable across samples, bounded
  // by the deadline; only a signature unchanged for the whole
  // bound is accepted as the all-rows-rendered shape (render
  // lag past the bound remains a named residual, and
  // aria-setsize still vetoes a short catalogue).
  const pickerSignature = (rowsFn) => {
    try {
      return rowsFn().map((row) =>
        `${row.label}|${row.value}|${checkedOf(row.el) ? 1 : 0}`)
        .join("\n");
    } catch { return ""; }
  };
  async function waitPickerSettle(before, rowsFn, deadline,
    guardFn) {
    const end = Math.min(deadline, Date.now() + 700);
    let last = pickerSignature(rowsFn);
    let stable = 0;
    for (;;) {
      if (last !== before && ++stable >= 2) return;
      if (Date.now() >= end) return;
      requireBeforeDeadline(deadline);
      guardFn?.();
      await sleep(Math.min(60, Math.max(1, end - Date.now())));
      const now = pickerSignature(rowsFn);
      if (now !== last) { last = now; stable = 0; }
    }
  }
  // Reseed a retained scroll position to the top before any
  // scan (H42-11): discovery/selection starting at a retained
  // bottom window and scrolling only downward never rendered
  // the rows above, listing a partial catalogue as complete
  // or declaring a top model unavailable.
  async function reseedPickerOptions(options, rowsFn, deadline,
    guardFn) {
    const scroller = pickerScroller(options);
    if (!scroller || scroller.scrollTop <= 4) return;
    const before = pickerSignature(rowsFn);
    requireBeforeDeadline(deadline);
    guardFn?.();
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    await waitPickerSettle(before, rowsFn, deadline, guardFn);
  }

  // Shared Duck/Gemma picker flow. `rows()` returns selectable rows as
  // { el, label, value, locked }; discovery excludes locked rows and
  // selection matches value first, then the exact label.
  // Picker scope proof (H68-7/H38-9): Duck/Gemma rows read
  // page-wide when the trigger names no menu container, and no
  // search/filter state was proved, so a prefilled picker search
  // (or a second foreign menu rendered beside ours) narrowed or
  // polluted the catalogue while it was reported complete. Every
  // rendered window must prove: rows live in at most one
  // role=menu/listbox container, and no search/filter input in
  // the rows' container neighbourhood holds a narrowing value.
  function provePickerWindowScope(options, stage) {
    const els = options();
    const containers = new Set();
    for (const el of els) {
      for (let node = parentOf(el); node && node.nodeType === 1;
        node = parentOf(node)) {
        const role = (node.getAttribute?.("role") || "")
          .toLowerCase();
        if (role === "menu" || role === "listbox") {
          containers.add(node); break;
        }
      }
    }
    if (containers.size > 1)
      fail("BROWSER_LAYOUT_CHANGED", false, stage);
    const searchInputs = controls().filter((el) => {
      const type = clean(el.getAttribute?.("type")).toLowerCase();
      const role = roleOf(el);
      const label = [el.getAttribute?.("aria-label"),
        el.getAttribute?.("placeholder"), nameOf(el)]
        .filter(Boolean).join(" ");
      return (type === "search" || role === "searchbox"
        || /\b(search|filter)\b[^.]{0,24}\b(models?|options?)\b/i
          .test(label)
        || /^(search|filter)( models?| options?)?$/i.test(clean(label)))
        && clean(el.value ?? rawText(el));
    });
    for (const input of searchInputs) {
      // Scoped to the picker only when input and a row share a
      // bounded container that is not the whole page body: an
      // unrelated page search box proves nothing about the menu.
      for (let node = parentOf(input), depth = 0;
        node && depth < 6 && node.tagName !== "BODY"
          && node.tagName !== "HTML";
        node = parentOf(node), depth++) {
        if (els.some((el) => node.contains?.(el)))
          fail("BROWSER_CATALOGUE_INCOMPLETE", false, stage);
      }
    }
  }
  async function pickerDiscover({ trigger, triggerOf, triggerAmbiguousOf, options, rows, deadline, guardFn }) {
    const currentTrigger = () => (triggerOf ? triggerOf() : trigger);
    await openPicker({ trigger: currentTrigger(), triggerOf: currentTrigger, triggerAmbiguousOf, options, deadline, guardFn });
    const scroller = pickerScroller(options);
    const restoreScrollTop = scroller ? scroller.scrollTop : null;
    try {
      await reseedPickerOptions(options, rows, deadline, guardFn);
      const models = [];
      const seen = new Map();
      const seenLabels = new Map();
      const seenRows = new Set();
      let expectedRows = 0;
      let reachedEnd = false;
      for (let step = 0; step < 60; step++) {
        requireBeforeDeadline(deadline);
        guardFn();
        provePickerWindowScope(options, "picker-discover");
        const currentRows = rows();
        // No rendered rows is a menu that closed (or never
        // rendered) mid-collection, never the proven end: with
        // no options there is no scroller, so the scroll check
        // below read "reached the end" and listed the partial
        // window collected so far as the complete catalogue.
        // Fail incomplete at picker-discover instead (monitor:
        // catalogue-incomplete, reopen/refresh models, nothing
        // dispatched); an open picker whose rows are all locked
        // still renders rows and reaches the unavailable verdict.
        if (!currentRows.length)
          fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-discover");
        // A foreign account/profile menu is never a catalogue
        // (H58-2): refuse precisely instead of listing
        // Settings/Sign out as models.
        if (isForeignMenu(currentRows.map((row) => row.label)))
          fail("BROWSER_LAYOUT_CHANGED", false, "picker-discover");
        // H85-5: exact duplicates WITHIN one rendered window are
        // two distinct rows sharing label+value (selection would
        // refuse them ambiguous), never one identity to collapse.
        // The same row re-seen across scroll windows (virtualized
        // overlap) still collapses via `seen` below.
        const windowRows = new Set();
        for (const row of currentRows) {
          const setSize = Number(row.el.getAttribute?.("aria-setsize"));
          if (Number.isInteger(setSize) && setSize > expectedRows)
            expectedRows = setSize;
          if (row.value) seenRows.add(row.value);
          if (row.locked || !row.label || !row.value
            || isForeignAction(row.label)) continue;
          const windowKey = `${row.value}\u0000${row.label}`;
          if (windowRows.has(windowKey))
            fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-discover");
          windowRows.add(windowKey);
          // Same value under two labels is two identities sharing one
          // key: ambiguous, never silently first-wins. An exact row
          // re-seen in a LATER scroll window is virtualized overlap
          // of the same row and collapses; two exact rows in one
          // window already refused above (H85-5).
          if (seen.has(row.value)) {
            if (seen.get(row.value) !== row.label)
              fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-discover");
            continue;
          }
          // H79-9: same label under a distinct value is a second
          // identity the label cannot tell apart from the first;
          // listing both under one name (or collapsing to one)
          // lets a later label-keyed step serve the wrong model.
          // Fail closed ambiguous at picker-discover (monitor:
          // catalogue-ambiguous, check the tab, refresh models;
          // nothing dispatched), in one window or across windows.
          if (seenLabels.has(row.label)
            && seenLabels.get(row.label) !== row.value)
            fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-discover");
          seen.set(row.value, row.label);
          seenLabels.set(row.label, row.value);
          models.push({ label: row.label, value: row.value });
        }
        // Collect one past the bound so validateModels can refuse
        // an incomplete catalogue instead of silently truncating.
        if (models.length > MAX_MODELS) { reachedEnd = true; break; }
        requireBeforeDeadline(deadline);
        const beforeScroll = pickerSignature(rows);
        if (!scrollPickerOptions(options)) { reachedEnd = true; break; }
        await waitPickerSettle(beforeScroll, rows, deadline,
          guardFn);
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
      if (scroller && restoreScrollTop !== null
        && !deadlineExpired(deadline)) {
        try { scroller.scrollTop = restoreScrollTop; } catch {}
      }
      await closePicker(() => options().length > 0, currentTrigger(), deadline, guardFn);
    }
  }
  async function pickerSelect({ trigger, triggerOf, triggerAmbiguousOf, options, rows, model, deadline, guardFn }) {
    // The trigger element may be replaced by the site on selection,
    // so always re-resolve it when a resolver is available.
    const currentTrigger = () => (triggerOf ? triggerOf() : trigger);
    const triggerShows = (label) => {
      const current = currentTrigger();
      // Exact label as the whole trigger text or as one exact line
      // of it (a chevron/icon line beside the label); a substring
      // of a longer label never proves this model.
      return Boolean(current && label
        && (clean(rawText(current)) === label
          || linesOf(current).some((line) => clean(line) === label)));
    };
    // No trigger-label shortcut (D31-1/A7): the trigger shows
    // only a label, never the value or the row count. Even
    // when label === value (Gemma), a duplicate-label twin may
    // be the checked row and shortcutting here dispatched to
    // that unproven model. The picker is always opened and
    // the checked row must prove label AND value across the
    // whole catalogue scan below.
    await openPicker({ trigger: currentTrigger(), triggerOf: currentTrigger, triggerAmbiguousOf, options, deadline, guardFn });
    try {
      // Full reseeded scan (D31-2/D31-7/H42-11): twin and
      // checked-conflict proof from only the rendered window
      // let a twin/conflict below the fold pass, and a
      // retained bottom scroll position hid every row above.
      // Scan top to proven bottom collecting the target, any
      // same-label twin and any checked row; a duplicate
      // target in one window, or in non-overlapping windows,
      // is ambiguous, never first-wins. An incomplete scan
      // proves neither presence nor absence.
      await reseedPickerOptions(options, rows, deadline, guardFn);
      const isTarget = (row) => !row.locked
        && !isForeignAction(row.label)
        && (!model.value || row.value === model.value)
        && (!model.label || row.label === model.label);
      let target = null;
      let targetScrollTop = null;
      let targetWindow = -1;
      let hadLabelTwin = false;
      let checkedElsewhere = false;
      let targetChecked = false;
      let reachedEnd = false;
      for (let step = 0; step < 60; step++) {
        requireBeforeDeadline(deadline);
        guardFn();
        if (!options().length)
          fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-select");
        provePickerWindowScope(options, "picker-select");
        const currentRows = rows();
        if (isForeignMenu(currentRows.map((row) => row.label)))
          fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
        const matches = currentRows.filter(isTarget);
        if (matches.length > 1)
          fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-select");
        if (matches.length === 1) {
          if (target && matches[0].el !== target.el
            && step > targetWindow + 1)
            fail("BROWSER_CATALOGUE_AMBIGUOUS", false,
              "picker-select");
          if (!target) {
            target = matches[0];
            targetScrollTop =
              pickerScroller(options)?.scrollTop ?? null;
          }
          targetWindow = step;
          if (checkedOf(matches[0].el)) targetChecked = true;
        }
        for (const row of currentRows) {
          if (model.label && row.label === model.label
            && model.value && row.value !== model.value)
            hadLabelTwin = true;
          if (checkedOf(row.el) && !isTarget(row))
            checkedElsewhere = true;
        }
        requireBeforeDeadline(deadline);
        const beforeScroll = pickerSignature(rows);
        if (!scrollPickerOptions(options)) {
          reachedEnd = true;
          break;
        }
        await waitPickerSettle(beforeScroll, rows, deadline,
          guardFn);
      }
      if (!reachedEnd)
        fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-select");
      if (!target) fail("BROWSER_MODEL_UNAVAILABLE", false,
          "model-not-in-picker");
      // A same-label twin anywhere in the catalogue means
      // trigger text proves nothing about which value is
      // selected; only the checked row (label AND value)
      // proves this model. Captured across the full scan:
      // once the menu closes the twin is unreadable.
      const labelTwinPresent = () => hadLabelTwin || rows().some((row) =>
        row.label === target.label && row.value !== target.value);
      const checkedProves = () => rows().some((row) => !row.locked
        && row.value === target.value && row.label === target.label
        && checkedOf(row.el));
      const checkedConflict = () => rows().some((row) =>
        checkedOf(row.el)
        && (row.value !== target.value || row.label !== target.label));
      const selectionProves = () => !checkedConflict()
        && (checkedProves()
          || (!labelTwinPresent() && triggerShows(target.label)));
      if (targetChecked) {
        if (checkedElsewhere)
          fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "picker-select");
        return; // already the checked row, label and value proven
      }
      // Scroll back to the target window: the full scan left
      // the picker at the bottom and the target element may
      // be unmounted there. Re-resolve the unique target in
      // its own window before clicking, never a detached row.
      const scroller = pickerScroller(options);
      if (scroller && targetScrollTop !== null
        && Math.abs(scroller.scrollTop - targetScrollTop) > 4) {
        const beforeScroll = pickerSignature(rows);
        requireBeforeDeadline(deadline);
        guardFn();
        scroller.scrollTop = targetScrollTop;
        scroller.dispatchEvent(new Event("scroll",
          { bubbles: true }));
        await waitPickerSettle(beforeScroll, rows, deadline,
          guardFn);
        const rematches = rows().filter(isTarget);
        if (rematches.length !== 1)
          fail("BROWSER_CATALOGUE_INCOMPLETE", false,
            "picker-select");
        target = rematches[0];
        if (checkedOf(target.el)) {
          if (checkedConflict())
            fail("BROWSER_CATALOGUE_AMBIGUOUS", false,
              "picker-select");
          return;
        }
      }
      requireBeforeDeadline(deadline);
      clickEl(target.el, { allowName: true });
      // Menu-closed alone proves nothing: a swallowed click, a
      // foreign close, or an upgrade interstitial also closes the
      // menu. Selection is proven only by the target row becoming
      // checked, or (no label twin in the catalogue) the
      // trigger label becoming the exact target label.
      const settled = await waitFor(() => (selectionProves()
        || !options().length) ? true : null,
        deadline, guardFn, 5000);
      if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "picker-select-settle");
      if (selectionProves()) return;
      // The menu closed without proof; reopen once and verify the
      // checked row there (checked state is unreadable while closed).
      await openPicker({ trigger: currentTrigger(), triggerOf: currentTrigger, triggerAmbiguousOf, options, deadline, guardFn });
      if (selectionProves()) return;
      fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
    } finally {
      await closePicker(() => options().length > 0, currentTrigger(), deadline, guardFn);
    }
  }

  // Dispatch re-proof for the Duck/Gemma picker (cycle 49
  // H42-7): selection proven at select time can drift during
  // fill or the send wait (site re-render, late async settle
  // reverting the checked row, the user switching models), and
  // dispatching then sends the turn to a model nobody proved.
  // Reopen the picker and re-prove the exact row with the same
  // predicate pickerSelect settled on: the target row checked
  // with no checked conflict, or (no same-label twin rendered)
  // the trigger showing the exact label. Bounded scroll scan
  // like selection; a menu closing mid-scan is incomplete,
  // never proof. Drift fails closed not-dispatched at
  // picker-select before any send click.
  async function pickerVerify({ trigger, triggerOf, triggerAmbiguousOf, options, rows, model, deadline, guardFn }) {
    const currentTrigger = () => (triggerOf ? triggerOf() : trigger);
    const triggerShows = (label) => {
      const current = currentTrigger();
      return Boolean(current && label
        && (clean(rawText(current)) === label
          || linesOf(current).some((line) => clean(line) === label)));
    };
    await openPicker({ trigger: currentTrigger(), triggerOf: currentTrigger, triggerAmbiguousOf, options, deadline, guardFn });
    const scroller = pickerScroller(options);
    const restoreScrollTop = scroller ? scroller.scrollTop : null;
    try {
      // Two complete reseeded scans must agree (H68-5): checked
      // state latched across scroll windows in ONE scan passed a
      // twin flip -- target checked in an early window, selection
      // flipping to an already-passed row before the scan ended,
      // so no window ever showed the conflict. A second full
      // scan re-reads every window after the first, so a flip
      // that settled during the first scan is a checked conflict
      // (or a missing target check) in the second. The picker
      // keeps its scroll position across close/open: reseed to
      // the top so rows above a retained bottom window are
      // re-proved too, never read as absent.
      const scanOnce = async () => {
        await reseedPickerOptions(options, rows, deadline, guardFn);
        let targetChecked = false;
        let reachedEnd = false;
        let checkedConflict = false;
        let labelTwin = false;
        for (let step = 0; step < 60; step++) {
          requireBeforeDeadline(deadline);
          guardFn();
          if (!options().length)
            fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-select");
          provePickerWindowScope(options, "picker-select");
          if (isForeignMenu(rows().map((row) => row.label)))
            fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
          let windowCheckedTargets = 0;
          for (const row of rows()) {
            const isTarget = !row.locked && !isForeignAction(row.label)
              && (!model.value || row.value === model.value)
              && (!model.label || row.label === model.label);
            if (isTarget && checkedOf(row.el)) {
              targetChecked = true;
              // Two checked duplicate target rows in one window
              // are an ambiguous identity (D31-1), not proof.
              if (++windowCheckedTargets > 1)
                checkedConflict = true;
            }
            if (checkedOf(row.el) && !isTarget) checkedConflict = true;
            if (model.label && row.label === model.label
              && model.value && row.value !== model.value)
              labelTwin = true;
          }
          // No early pass: a checked conflict below the rendered
          // window must still fail the proof, so scan to the end.
          if (targetChecked && checkedConflict) {
            reachedEnd = true;
            break;
          }
          requireBeforeDeadline(deadline);
          const beforeScroll = pickerSignature(rows);
          if (!scrollPickerOptions(options)) {
            reachedEnd = true;
            break;
          }
          await waitPickerSettle(beforeScroll, rows, deadline,
            guardFn);
        }
        if (!reachedEnd)
          fail("BROWSER_CATALOGUE_INCOMPLETE", false, "picker-select");
        if (checkedConflict
          || (!targetChecked && (labelTwin || !triggerShows(model.label))))
          fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
      };
      await scanOnce();
      await scanOnce();
    } finally {
      if (scroller && restoreScrollTop !== null
        && !deadlineExpired(deadline)) {
        try { scroller.scrollTop = restoreScrollTop; } catch {}
      }
      await closePicker(() => options().length > 0, currentTrigger(), deadline, guardFn);
    }
  }
  // Synchronous last-instant picker proof, run in the no-await
  // stretch before the send click (H42-7): the trigger still
  // shows the exact selected label, or -- when pickerVerify
  // just proved the checked row for this exact label/value --
  // the trigger text is unchanged since that proof (a site
  // whose trigger label lags the checked row is not drift;
  // any trigger change since the proof is). A picker left
  // rendered still checks exactly the target row, so a stale
  // checked row elsewhere rejects either way. A value-only
  // model exposes no label to read here; its checked-row
  // proof is the async pickerVerify immediately before this
  // stretch.
  function pickerProveSync({ triggerOf, options, rows, model,
    verified = null }) {
    const current = triggerOf();
    if (!current)
      fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
    const triggerText = clean(rawText(current));
    const triggerShowsLabel = triggerText === model.label
      || linesOf(current).some((line) => clean(line) === model.label);
    const verifiedUnchanged = verified
      && verified.label === model.label
      && verified.value === model.value
      && triggerText === verified.triggerText;
    if (model.label && !triggerShowsLabel && !verifiedUnchanged)
      fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
    if (options().length) {
      const rendered = rows();
      if (isForeignMenu(rendered.map((row) => row.label)))
        fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
      const conflict = rendered.some((row) => checkedOf(row.el)
        && (row.locked
          || (model.value && row.value !== model.value)
          || (model.label && row.label !== model.label)));
      const targetChecked = rendered.some((row) => !row.locked
        && (!model.value || row.value === model.value)
        && (!model.label || row.label === model.label)
        && checkedOf(row.el));
      if (conflict || !targetChecked)
        fail("BROWSER_LAYOUT_CHANGED", false, "picker-select");
    }
  }

  // ---- Duck.ai (guest composer; send label drifts Send/Ask) ----
  function duckAdapter() {
    const trigger = () =>
      unique(all("button[data-testid='model-picker-button']").filter(visible));
    const triggerAmbiguous = () =>
      all("button[data-testid='model-picker-button']")
        .filter(visible).length > 1;
    const options = () => {
      // No proven model trigger: no menu on the page is ours
      // to read or dismiss (Y14, Gemma parity).
      const current = trigger();
      if (!current) return [];
      return menuScoped(current,
        all("button[role='menuitemradio']").filter(visible));
    };
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: clean(el.getAttribute("data-testid")) || optionLabel(el),
      // Locked/UPGRADE rows are excluded from discovery and can
      // never be selected, even when the row itself is enabled.
      locked: rowLocked(el)
    }));
    const composerCandidates = () =>
      all("textarea[name='user-prompt']").filter(visible);
    // pickerVerify proof record for pickerProveSync: the exact
    // label/value whose checked row was just proven, with the
    // trigger text at that moment (see pickerProveSync).
    let verifiedSelection = null;
    return {
      siteId: "duckai",
      // Terminal dispatch/refusal bound (D35-11): no busy,
      // composer-clear or candidate evidence after the click
      // is an uncertain dispatch at generation-stall, never a
      // hang to the full chat deadline.
      dispatchEvidenceMs: 15000,
      silenceEvidenceMs: 45000,
      stages: { dispatchEvidence: "generation-stall" },
      composerCandidates,
      // Shadow-deep busy (H83-4): a Stop control inside an
      // open shadow root is still a live generation.
      busy: () => controls().some((el) =>
        roleOf(el) === "button"
        && nameOf(el) === "Stop generating" && !disabledOf(el)),
      answers: () => selectorAnswers(
        "h3[data-response-heading='active'] ~ div div.space-y-4.whitespace-normal"),
      // Composer-scoped (H79-5): a foreign enabled Send/Ask
      // (feedback form, chrome, dialog) is never a candidate
      // while the real composer control is disabled.
      sendCandidates: () => scopedSendCandidates(
        controls().filter((el) => roleOf(el) === "button"
          && ["Send", "Ask"].includes(nameOf(el))),
        composerCandidates),
      // Reviewed isolated map: button "New Chat" (wide sidebar),
      // link "New chat" (narrow/conversation layout). Exact names
      // only; the caller requires exactly one candidate.
      newChatCandidates: () =>
        byRoleName(["button", "link"], ["New Chat", "New chat"])
          .filter((el) => !disabledOf(el) && newChatLinkSafe(el)),
      discover: (deadline, guardFn) => pickerDiscover(
        { trigger: trigger(), triggerOf: trigger,
          triggerAmbiguousOf: triggerAmbiguous, options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), triggerOf: trigger,
          triggerAmbiguousOf: triggerAmbiguous, options, rows, model, deadline, guardFn }),
      verifySelection: async (model, deadline, guardFn) => {
        verifiedSelection = null;
        await pickerVerify(
          { trigger: trigger(), triggerOf: trigger,
            triggerAmbiguousOf: triggerAmbiguous, options, rows, model, deadline, guardFn });
        const current = trigger();
        verifiedSelection = { label: model.label, value: model.value,
          triggerText: current ? clean(rawText(current)) : "" };
      },
      proveSelectionSync: (model) => pickerProveSync(
        { triggerOf: trigger, options, rows, model,
          verified: verifiedSelection })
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
    // Generic trigger identity (H58-2, ui.mjs parity): a bare
    // button[aria-haspopup='menu'] names every menu trigger
    // on the page, so a SOLE candidate is not proof it is the
    // model picker -- when the model trigger is absent the
    // account/profile menu is the sole candidate, and opening
    // it catalogued Settings/Sign out as models and could
    // click them. A candidate is proven only when it is not
    // account-named, not in page chrome away from the
    // composer, and (with layout) in the composer/send
    // neighbourhood; the opened menu is additionally refused
    // as a foreign catalogue by the picker flow.
    const accountTrigger = (el) => {
      const name = nameOf(el);
      const labelled = [el.getAttribute?.("aria-label"),
        el.getAttribute?.("title")].filter(Boolean).join(" ");
      return isForeignAction(name)
        || /\b(attach|attachment|upload)\b/i.test(name)
        || /\b(attach|attachment|upload)\b/i.test(labelled)
        || /^(account|profile|settings|user menu|my account|avatar|menu|sign in|log in|sign up)$/i
          .test(name)
        || /\S+@\S+/.test(name)
        || /\b(account|profile|settings)\b/i.test(labelled);
    };
    const chromeOf = (el) => {
      for (let node = el; node && node.nodeType === 1;
        node = node.parentElement) {
        if (["HEADER", "NAV", "ASIDE", "FOOTER"].includes(node.tagName))
          return node;
        if (["banner", "navigation", "complementary"]
          .includes((node.getAttribute?.("role") || "").toLowerCase()))
          return node;
      }
      return null;
    };
    const triggerCandidates = () =>
      all("button[aria-haspopup='menu']")
        .filter((el) => visible(el) && !disabledOf(el)
          && !accountTrigger(el));
    const trigger = () => {
      const candidates = triggerCandidates();
      if (!candidates.length) return null;
      const composer = unique(composerCandidates());
      if (!composer) return null;
      const provenNear = (el) => {
        const chrome = chromeOf(el);
        if (chrome && !chrome.contains(composer)) return false;
        if (!hasLayout()) return true;
        const rect = rectOf(el);
        return [composer, ...sendButtons()].some((anchor) => {
          const a = rectOf(anchor);
          const gapX = Math.max(0,
            Math.max(rect.left, a.left) - Math.min(rect.right, a.right));
          const gapY = Math.max(0,
            Math.max(rect.top, a.top) - Math.min(rect.bottom, a.bottom));
          return gapX < 700 && gapY <= 320;
        });
      };
      const pool = candidates.filter(provenNear);
      if (pool.length <= 1) return unique(pool);
      // The model trigger shares a near ancestor with the composer;
      // a user/account menu elsewhere on the page does not.
      let node = composer.parentElement;
      for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
        const inside = pool.filter((el) => node.contains(el));
        if (inside.length === 1) return inside[0];
        if (inside.length > 1 && depth >= 2) break;
      }
      if (hasLayout()) {
        const composerRect = rectOf(composer);
        const near = pool.filter((el) => {
          const rect = rectOf(el);
          return Math.abs(rect.top - composerRect.top) <= 320
            || Math.abs(rect.bottom - composerRect.bottom) <= 320;
        });
        if (near.length === 1) return near[0];
      }
      return null; // ambiguous trigger: fail closed
    };
    // Several menu triggers and none provably the model trigger:
    // named picker-trigger-ambiguous, never clicked blindly.
    const triggerAmbiguous = () =>
      triggerCandidates().length > 1 && !trigger();
    const options = () => {
      // No proven model trigger: no menu on the page is ours
      // to read or dismiss (a foreign account menu stays
      // untouched and the verdict is picker-trigger).
      const current = trigger();
      if (!current) return [];
      return menuScoped(current,
        all("[role='menuitem']").filter(visible));
    };
    const rows = () => options().map((el) => ({
      el,
      label: optionLabel(el),
      value: optionLabel(el),
      locked: rowLocked(el)
    }));
    // pickerVerify proof record for pickerProveSync: the exact
    // label/value whose checked row was just proven, with the
    // trigger text at that moment (see pickerProveSync).
    let verifiedSelection = null;
    return {
      siteId: "gemma",
      dispatchEvidenceMs: 15000,
      silenceEvidenceMs: 45000,
      stages: { dispatchEvidence: "generation-stall" },
      composerCandidates,
      busy: () => controls().some((el) =>
        roleOf(el) === "button" && !disabledOf(el)
        && ["Stop", "Stop generating", "Stop response",
          "Stop generation"].includes(nameOf(el))),
      answers: () =>
        selectorAnswers(".chat-markdown.bg-transparent.text-foreground"),
      sendCandidates: () => scopedSendCandidates(
        sendButtons(), composerCandidates),
      // Reviewed isolated map: sidebar aria-label control is
      // primary; the "New Chat" header button (optional shortcut
      // suffix) is the second reviewed form, used only when the
      // sidebar control is absent (both may render together).
      newChatCandidates: () => {
        const sidebar = byRoleName(["button"],
          ["Start a new chat from the sidebar"])
          .filter((el) => !disabledOf(el) && newChatLinkSafe(el));
        if (sidebar.length) return sidebar;
        return controls().filter((el) =>
          ["button", "link"].includes(roleOf(el))
          && /^New Chat(?:\s*(?:\u2318\u21e7U|\u2303\u21e7U|Ctrl\+Shift\+U|\u2318\+Shift\+U))?$/
            .test(nameOf(el))
          && !disabledOf(el) && newChatLinkSafe(el));
      },
      discover: (deadline, guardFn) => pickerDiscover(
        { trigger: trigger(), triggerOf: trigger,
          triggerAmbiguousOf: triggerAmbiguous, options, rows, deadline, guardFn }),
      select: (model, deadline, guardFn) => pickerSelect(
        { trigger: trigger(), triggerOf: trigger,
          triggerAmbiguousOf: triggerAmbiguous, options, rows, model, deadline, guardFn }),
      verifySelection: async (model, deadline, guardFn) => {
        verifiedSelection = null;
        await pickerVerify(
          { trigger: trigger(), triggerOf: trigger,
            triggerAmbiguousOf: triggerAmbiguous, options, rows, model, deadline, guardFn });
        const current = trigger();
        verifiedSelection = { label: model.label, value: model.value,
          triggerText: current ? clean(rawText(current)) : "" };
      },
      proveSelectionSync: (model) => pickerProveSync(
        { triggerOf: trigger, options, rows, model,
          verified: verifiedSelection })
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
      // Reviewed composer name is exact, with only the rotating
      // ellipsis suffix (H65-6): a decoy textbox named "Ask
      // anything about this file" merely starts with the reviewed
      // words, and prefix matching let it win over the real
      // composer -- the draft/attachment checks then read the
      // empty decoy while the site Send dispatched the user's
      // real draft. A rival editable textbox holding a draft or
      // a staged attachment is likewise never invisible beside a
      // reviewed-name box: it joins the candidate set, so the
      // composer is ambiguous and fails closed (composer stage,
      // not-dispatched, every draft untouched) instead of the
      // checks reading only the decoy. An empty rival (a search
      // box) proves nothing and does not block the composer.
      const ask = boxes.filter((el) =>
        /^Ask (anything|followup)([.…]+)?$/.test(nameOf(el)));
      if (!ask.length) return boxes;
      const rivals = boxes.filter((el) => !ask.includes(el)
        && !disabledOf(el) && el.readOnly !== true
        && (clean(composerValue(el))
          || composerAttachmentPresent(el)));
      return [...ask, ...rivals];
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
      return deepAll().filter((el) =>
        ["DIV", "SPAN", "P"].includes(el.tagName)).some((el) => {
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
      // Shared extraction (H58-9): hidden text excluded, link
      // text kept, table cells separated, PRE indent kept;
      // blank lines collapse for the attribution-line logic.
      return extractAnswerText(container).split("\n")
        .filter((line) => line.trim());
    }
    function answers(model) {
      const { counts, likes } = trioCounts();
      const found = [];
      const foundElements = [];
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
        foundElements.push(container);
      }
      // Elements aligned with texts for the prompt-echo
      // candidate-subtree exclusion (H45-2).
      const entries = found.map((text, i) =>
        ({ text, el: foundElements[i] })).reverse()
        .filter((entry) => entry.text);
      return { texts: entries.map((entry) => entry.text),
        elements: entries.map((entry) => entry.el), ambiguous };
    }

    // H79-8: discovery (and selection) switched Mode/Modality
    // beside a user draft with only the @mention guard, so a
    // surface reset could destroy the draft (and any staged
    // attachment) with no restore, or mutate the user's surface
    // for a catalogue read. Before prepare and before every
    // Mode/Modality/picker click on the pre-fill path, the
    // composer must prove empty: a draft refuses proven
    // not-dispatched at composer-draft and an attachment at
    // composer-attachment (monitor: composer-draft-present,
    // send or clear it manually in the Arena tab, then retry),
    // with zero clicks and Mode/Modality/draft untouched. The
    // post-fill verifySelection path never calls this: our own
    // staged prompt is the draft there.
    function requireEmptyComposer() {
      const candidates = composerCandidates()
        .filter((el) => !disabledOf(el) && el.readOnly !== true
          && el.isConnected !== false);
      if (candidates.some((el) => clean(composerValue(el))))
        fail("BROWSER_CHAT_NOT_EMPTY", false, "composer-draft");
      for (const el of candidates) requireNoAttachment(el);
      if (candidates.length !== 1)
        fail("BROWSER_LAYOUT_CHANGED", false, "composer");
    }
    async function ensureMode(wanted, deadline, guardFn) {
      const trigger = await waitFor(() => unique(modeTriggers()),
        deadline, guardFn, 10000);
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-trigger");
      const current = modeValue(trigger);
      if (current === wanted) return;
      if (!["Chat", "Agent"].includes(current))
        fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-value");
      requireBeforeDeadline(deadline);
      requireNoMentions("arena-mention-chip-precheck");
      requireEmptyComposer();
      clickEl(trigger);
      const option = await waitFor(() => {
        const matches = controls().filter((el) =>
          roleOf(el) === "option" && !inPicker(el)
          && (nameOf(el) === wanted
            || nameOf(el).startsWith(`${wanted} `)));
        return matches.length === 1 ? matches[0] : null;
      }, deadline, guardFn, 5000);
      if (!option) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-option");
      requireBeforeDeadline(deadline);
      requireNoMentions("arena-mention-chip-precheck");
      requireEmptyComposer();
      clickEl(option, { allowName: true });
      const settled = await waitFor(() => {
        const next = unique(modeTriggers());
        return next && modeValue(next) === wanted ? true : null;
      }, deadline, guardFn, 5000);
      if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "arena-mode-settle");
    }
    const ensureModeChat = (deadline, guardFn) =>
      ensureMode("Chat", deadline, guardFn);
    async function ensureModality(wanted, deadline, guardFn) {
      const trigger = await waitFor(() => unique(modalityTriggers()),
        deadline, guardFn, 10000);
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-trigger");
      if (nameOf(trigger) === `Modality: ${wanted}`) return;
      requireBeforeDeadline(deadline);
      requireNoMentions("arena-mention-chip-precheck");
      requireEmptyComposer();
      clickEl(trigger);
      try {
        const option = await waitFor(() => {
          const matches = controls().filter((el) =>
            roleOf(el) === "button" && !inPicker(el)
            && el !== trigger && !disabledOf(el)
            && (nameOf(el) === wanted
              || (nameOf(el).startsWith(`${wanted} `)
                && !/[a-z0-9-]/.test(
                  nameOf(el)[wanted.length] || ""))));
          return matches.length === 1 ? matches[0] : null;
        }, deadline, guardFn, 5000);
        if (!option) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-option");
        requireBeforeDeadline(deadline);
        requireNoMentions("arena-mention-chip-precheck");
        requireEmptyComposer();
        clickEl(option, { allowName: true });
        const settled = await waitFor(() => {
          const next = unique(modalityTriggers());
          return next && nameOf(next) === `Modality: ${wanted}`
            ? true : null;
        }, deadline, guardFn, 5000);
        if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "arena-modality-settle");
      } catch (error) {
        // Cleanup Escape only when no human gate is up: Escape
        // must never dismiss the gate that stopped us, nor an
        // @mention chip that appeared mid-switch (H72-1).
        try {
          if (!deadlineExpired(deadline) && !mentions().length) {
            guardFn(); pressEscape();
          }
        } catch {}
        throw error;
      }
    }
    const ensureModalityText = (deadline, guardFn) =>
      ensureModality("Text", deadline, guardFn);
    // Picker scope proof, run on EVERY open (already-open dialog
    // included: a leftover from the user's own browsing is the
    // common case, and returning that dialog unchecked read a
    // narrowed list as the catalogue / a filtered-out target as
    // missing). Mirrors the isolated driver's #collectPicker: the
    // search must be empty (a narrowed list proves nothing, and a
    // duplicate search box cannot hide the prefilled one), and
    // when the reviewed Text/Code/Image/Search filter buttons are
    // present the pressed filter must be exactly Text -- the
    // modality prepare() proved -- corrected by clicking the
    // unique enabled Text filter and re-proving the settle, or
    // failing closed naming the picker scope. No filter buttons
    // at all means no filter state can narrow the list.
    const pickerFilters = (dialog) =>
      ["Text", "Code", "Image", "Search"].map((name) => {
        const matches = controls(dialog).filter((el) =>
          ["button", "tab", "radio"].includes(roleOf(el))
          && nameOf(el) !== "Search models"
          && (nameOf(el) === name
            || nameOf(el).startsWith(`${name} (`)
            || nameOf(el).startsWith(`${name} `)));
        return { name, matches,
          pressed: matches.some((el) => checkedOf(el)) };
      });
    async function provePickerScope(dialog, deadline, guardFn,
      requireEmpty = false) {
      const search = byRoleName(["combobox", "textbox", "searchbox"],
        ["Search models"], dialog);
      if (search.length > 1
        || (search.length === 1
          && clean(search[0].value ?? rawText(search[0]))))
        fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-picker-search");
      const pressedNames = () => pickerFilters(dialog)
        .filter((filter) => filter.pressed).map((filter) => filter.name);
      if (!pickerFilters(dialog).some((filter) => filter.matches.length))
        return;
      if (pressedNames().join() === "Text") return;
      const text = pickerFilters(dialog)
        .find((filter) => filter.name === "Text");
      if (!text || text.matches.length !== 1
        || disabledOf(text.matches[0]))
        fail("BROWSER_CATALOGUE_INCOMPLETE", false,
          "arena-identity-picker-scope");
      guardFn();
      requireBeforeDeadline(deadline);
      requireNoMentions("arena-mention-chip-precheck");
      if (requireEmpty) requireEmptyComposer();
      clickEl(text.matches[0], { allowName: true });
      const settled = await waitFor(
        () => (pressedNames().join() === "Text" ? true : null),
        deadline, guardFn, 5000);
      if (!settled)
        fail("BROWSER_CATALOGUE_INCOMPLETE", false,
          "arena-identity-picker-scope");
    }
    async function openPickerDialog(deadline, guardFn,
      requireEmpty = false) {
      if (pickerDialogs().length > 1) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-dialog");
      if (pickerDialogs().length === 1) {
        const dialog = pickerDialogs()[0];
        await provePickerScope(dialog, deadline, guardFn, requireEmpty);
        return dialog;
      }
      const trigger = unique(modelTriggers());
      if (!trigger) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-trigger");
      requireBeforeDeadline(deadline);
      requireNoMentions("arena-mention-chip-precheck");
      if (requireEmpty) requireEmptyComposer();
      clickEl(trigger);
      const dialog = await waitFor(
        () => unique(pickerDialogs()), deadline, guardFn, 5000);
      if (!dialog) fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-open");
      await provePickerScope(dialog, deadline, guardFn, requireEmpty);
      return dialog;
    }
    const pickerOptions = (dialog) => all("*", dialog)
      .filter((el) => visible(el) && roleOf(el) === "option");
    const optionName = (el) => optionLabel(el);
    function pickerScroller(dialog) {
      const options = pickerOptions(dialog);
      for (let node = options[0]?.parentElement;
        node && node !== document.body; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 4) return node;
      }
      return null;
    }
    function scrollPicker(dialog) {
      const scroller = pickerScroller(dialog);
      if (!scroller) return false;
      if (scroller.scrollTop + scroller.clientHeight
        >= scroller.scrollHeight - 4) return false;
      const before = scroller.scrollTop;
      scroller.scrollTop = Math.min(scroller.scrollHeight,
        before + scroller.clientHeight);
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      return scroller.scrollTop !== before;
    }
    // The picker is virtualized and keeps its scroll position
    // across close/open: discovery (or a prior select/verify, or a
    // captcha/layout stop mid-scan) leaves it at the bottom, and a
    // scan that only moves downward from there never renders the
    // rows above -- a top model reads as unavailable, its checked
    // row as identity drift, and a second discovery reports the
    // retained bottom window as the complete catalogue (owner live
    // evidence 2026-12-25). Every scan reseeds to the top first,
    // like the isolated driver's scrollPicker toTop.
    const arenaRows = (dialog) => () =>
      pickerOptions(dialog).map((el) => ({
        el, label: optionName(el), value: optionName(el) }));
    async function reseedPicker(dialog, deadline, guardFn) {
      const scroller = pickerScroller(dialog);
      if (!scroller || scroller.scrollTop <= 4) return;
      const rowsFn = arenaRows(dialog);
      const before = pickerSignature(rowsFn);
      requireBeforeDeadline(deadline);
      guardFn();
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      // Settle, never a fixed 120 ms (H83-8 Arena twin).
      await waitPickerSettle(before, rowsFn, deadline, guardFn);
    }
    // One reseeded top-to-bottom scan; visit(options) may return
    // true to stop early. Returns true only when the scan reached
    // the proven bottom (or stopped early on the caller's proof),
    // false when the step bound ran out while still scrollable:
    // an incomplete scan proves neither presence nor absence.
    async function scanPicker(dialog, deadline, guardFn, visit) {
      await reseedPicker(dialog, deadline, guardFn);
      for (let step = 0; step < 60; step++) {
        // Identity/discovery scans mutate scroll state: expiry
        // stops the scan precisely (op-deadline) instead of
        // reading or scrolling past the caller's budget.
        requireBeforeDeadline(deadline);
        guardFn();
        const options = pickerOptions(dialog);
        // Dialog closed (or never rendered rows) mid-scan: no
        // options means no scroller, so the scroll check below
        // read "reached the end" over a partial scan. An empty
        // window is an incomplete scan, never a proven bottom;
        // callers already map false to their incomplete verdict.
        if (!options.length) return false;
        if (visit(options)) return true;
        requireBeforeDeadline(deadline);
        const rowsFn = arenaRows(dialog);
        const beforeScroll = pickerSignature(rowsFn);
        if (!scrollPicker(dialog)) return true;
        await waitPickerSettle(beforeScroll, rowsFn, deadline,
          guardFn);
      }
      return false;
    }
    // An @mention chip is Side-by-Side composer state, never a
    // direct Chat+Text selection — even a single chip naming the
    // exact selected label (mention selection is not necessarily
    // the routed model). The isolated driver requires mentions
    // === 0 at validate, draft phase included; discovery/chat
    // here fail closed the same way, zero dispatch, and the chip
    // is never cleared for the user. The guard runs BEFORE any
    // mutating click (H72-1): Mode Agent->Chat, Modality, picker
    // filter/trigger, model-row and New Chat clicks can reset
    // the composer surface and destroy the chip, the user's
    // draft and their Side-by-Side state with no restore, so a
    // chip found only after those clicks either refused over an
    // already-mutated tab or vanished and let the turn dispatch.
    // A pre-click refusal is proven not-dispatched at
    // arena-mention-chip-precheck (monitor: owner-choice-required,
    // choose the section/model or clear the @mention manually in
    // the Arena tab, then retry) with zero clicks; a chip that
    // appears during fill still refuses at arena-mention-chip.
    function requireNoMentions(stage = "arena-mention-chip") {
      if (mentions().length)
        fail("BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE", false, stage);
    }
    // Picker-close guard (H72-1): closePicker's Escape/trigger
    // click is itself a mutation, so while a chip is present it
    // must leave the picker exactly as found instead of risking
    // dismissing the user's Side-by-Side state as "cleanup".
    const closeGuard = (guardFn) => () => {
      guardFn();
      requireNoMentions("arena-mention-chip-precheck");
    };
    // Battle/Battle Mode/Side-by-Side are surfaces, never picker
    // model labels: a drifted picker row naming one is excluded
    // from discovery and can never be selected/dispatched.
    const isSurfaceLabel = (label) =>
      ["battle", "battle mode", "side-by-side", "side by side"]
        .includes(clean(label).toLowerCase());
    async function prepare(deadline, guardFn) {
      requireNoMentions("arena-mention-chip-precheck");
      requireEmptyComposer();
      await ensureModeChat(deadline, guardFn);
      await ensureModalityText(deadline, guardFn);
      requireNoMentions();
    }
    // Identity proof: reopen the picker and prove exactly the
    // target row is checked, or the turn would dispatch to
    // whatever model stayed selected. Selection settles
    // asynchronously on the live site (the dialog closes before
    // aria-selected flips, slower after sign-in/captcha), so one
    // immediate pass reads the stale previous selection as drift
    // forever. Re-prove in bounded passes within the deadline;
    // every pass reseeds the virtualized list and re-runs the
    // guard, so a captcha/login gate that appears mid-proof stops
    // us pre-dispatch and is never clicked through. The verdict
    // names the exact shape: stale (another row checked), none,
    // multiple, missing (target row never rendered in a complete
    // scan) or incomplete (scan could not reach the bottom).
    async function proveIdentity(label, deadline, guardFn) {
      let verdict = { ok: false, stage: "arena-identity-none",
        targetSeen: false };
      // Two consecutive agreeing passes (H68-5 Arena twin):
      // checked state latched across scroll windows in one scan
      // passed a twin flip to an already-passed row. The second
      // complete scan re-reads every window, so a settled flip
      // is a conflict/missing check there, never proof.
      let consecutiveOk = 0;
      for (let pass = 0; pass < 6; pass++) {
        if (pass > 0) {
          guardFn();
          if (!consecutiveOk) await sleep(Math.min(300,
            Math.max(1, deadline - Date.now())));
        }
        const dialog = await openPickerDialog(deadline, guardFn);
        try {
          const checkedLabels = new Set();
          // Distinct checked labels, not checked sightings: the
          // same checked row re-seen in an overlapping scroll
          // window is one selection, while two checked rows in
          // ONE window (even same-label twins) are multiple.
          let windowDuplicate = false;
          let targetSeen = false;
          let targetChecked = false;
          const reachedEnd = await scanPicker(dialog, deadline, guardFn,
            (options) => {
              const windowChecked = new Map();
              for (const el of options) {
                const name = optionName(el);
                if (name === label) {
                  targetSeen = true;
                  if (checkedOf(el)) targetChecked = true;
                }
                if (checkedOf(el)) {
                  checkedLabels.add(name);
                  windowChecked.set(name,
                    (windowChecked.get(name) ?? 0) + 1);
                  if (windowChecked.get(name) > 1)
                    windowDuplicate = true;
                }
              }
              return false;
            });
          if (targetChecked && checkedLabels.size === 1
            && !windowDuplicate) {
            verdict = { ok: true, targetSeen };
            if (++consecutiveOk >= 2) return verdict;
          } else consecutiveOk = 0;
          if (!verdict.ok || consecutiveOk === 0) verdict = { ok: false, targetSeen,
            stage: !reachedEnd ? "arena-identity-incomplete"
              : checkedLabels.size > 1 || windowDuplicate
                ? "arena-identity-multiple"
              : !targetSeen ? "arena-identity-missing"
              : checkedLabels.size === 1 ? "arena-identity-stale"
              : "arena-identity-none" };
        } finally {
          await closePicker(() => pickerDialogs().length > 0,
            unique(modelTriggers()), deadline, closeGuard(guardFn));
        }
        if (Date.now() >= deadline) break;
      }
      return verdict;
    }
    return {
      siteId: "arena",
      // Pre-mutation composer-state proof (H72-1), run by the
      // shared op flow before the composer wait, any fresh/new-
      // chat click and any selection click, and re-proved in
      // ensureFreshThread in the same stretch as that click.
      preflight: () =>
        requireNoMentions("arena-mention-chip-precheck"),
      composerCandidates,
      busy,
      answers,
      sendCandidates: () => scopedSendCandidates(
        byRoleName(["button"], ["Send message"]),
        composerCandidates),
      // Reviewed Arena structural shape (arena-driver): button
      // "New Chat" or link "New chat", exactly one in total.
      newChatCandidates: () => controls().filter((el) =>
        ((roleOf(el) === "button" && nameOf(el) === "New Chat")
          || (roleOf(el) === "link" && nameOf(el) === "New chat"))
        && !disabledOf(el) && newChatLinkSafe(el)),
      async discover(deadline, guardFn) {
        // Discovery is a catalogue READ (H25-6): prepare flips
        // Mode Agent->Chat and Modality ->Text, and the old flow
        // left the user's tab on the flipped surface with no
        // restore. Capture the proven surface first and restore
        // it after the read (success or failure); a restore that
        // cannot prove itself fails the discovery precisely at
        // the mode/modality settle stage instead of reporting a
        // clean catalogue over a mutated tab. Selection/chat
        // keep Chat/Text: that is the dispatch surface itself.
        const modeTrigger0 = unique(modeTriggers());
        const modalityTrigger0 = unique(modalityTriggers());
        const originalMode = modeTrigger0
          ? modeValue(modeTrigger0) : null;
        const originalModality = modalityTrigger0
          && nameOf(modalityTrigger0).startsWith("Modality: ")
          ? nameOf(modalityTrigger0).slice("Modality: ".length)
          : null;
        let result = null;
        let failure = null;
        try {
          await prepare(deadline, guardFn);
          requireEmptyComposer();
          const dialog = await openPickerDialog(deadline, guardFn, true);
          try {
            const models = new Map();
            const reachedEnd = await scanPicker(dialog, deadline, guardFn,
              (options) => {
                const snapshot = options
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
                return models.size > MAX_MODELS;
              });
            // Still scrollable past the step bound: a partial window
            // is never reported as the complete catalogue (same
            // rule as the Duck/Gemma pickerDiscover).
            if (!reachedEnd)
              fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-discover");
            if (!models.size) fail("BROWSER_CATALOGUE_UNAVAILABLE", false, "arena-discover");
            requireNoMentions();
            result = [...models.values()];
          } finally {
            await closePicker(() => pickerDialogs().length > 0,
              unique(modelTriggers()), deadline, closeGuard(guardFn));
          }
        } catch (error) { failure = error; }
        // Restore only a surface prepare actually flipped, only
        // inside the deadline, and never over a draft/mention
        // that appeared meanwhile (ensure* re-prove both before
        // every click). Modality first, then Mode: the reverse
        // of prepare, so each click reads the surface shape it
        // was captured from.
        const restore = async () => {
          if (originalModality && originalModality !== "Text")
            await ensureModality(originalModality, deadline, guardFn);
          if (originalMode && originalMode !== "Chat")
            await ensureMode(originalMode, deadline, guardFn);
        };
        if (failure) {
          try { await restore(); } catch { /* original verdict stands */ }
          throw failure;
        }
        await restore();
        return result;
      },
      async select(model, deadline, guardFn) {
        await prepare(deadline, guardFn);
        const label = clean(model.label || model.value);
        if (!label || isSurfaceLabel(label))
          fail("BROWSER_MODEL_UNAVAILABLE", false,
          "arena-model-not-in-picker");
        // Arena identity is the exact label (discovery value ===
        // label); a mismatched pair names two different models.
        if (model.label && model.value
          && clean(model.value) !== clean(model.label))
          fail("BROWSER_MODEL_UNAVAILABLE", false,
            "arena-model-not-in-picker");
        requireNoMentions("arena-mention-chip-precheck");
        // Initial selection plus exactly one reseed: a select
        // click the site swallowed (dialog closed, selection
        // unchanged) is recovered by clicking the proven target
        // row once more, still pre-dispatch. A selection that
        // never takes, a vanished row, or multiple checked rows
        // fail closed as identity drift with the exact stage;
        // nothing is ever dispatched into an unproven model, and
        // an uncertain dispatched turn is never resent here --
        // this recovery runs only before any dispatch.
        for (let attempt = 0; attempt < 2; attempt++) {
          const dialog = await openPickerDialog(deadline, guardFn, true);
          try {
            let target = null;
            let targetWindow = -1;
            let scanWindow = -1;
            let targetScrollTop = null;
            // Full scan (D31-2 Arena twin): stopping at the
            // first target window let a duplicate target row
            // below the fold pass as a unique identity.
            const reachedEnd = await scanPicker(dialog, deadline, guardFn,
              (options) => {
                scanWindow++;
                const matches = options.filter((el) =>
                  optionName(el) === label);
                if (matches.length > 1)
                  fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "arena-select");
                if (matches.length === 1) {
                  if (target && matches[0] !== target
                    && scanWindow > targetWindow + 1)
                    fail("BROWSER_CATALOGUE_AMBIGUOUS", false,
                      "arena-select");
                  if (!target) {
                    target = matches[0];
                    targetScrollTop =
                      pickerScroller(dialog)?.scrollTop ?? null;
                  }
                  targetWindow = scanWindow;
                }
                return false;
              });
            if (!target) {
              if (!reachedEnd)
                fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-select");
              fail("BROWSER_MODEL_UNAVAILABLE", false,
                "arena-model-not-in-picker");
            }
            if (!reachedEnd)
              fail("BROWSER_CATALOGUE_INCOMPLETE", false, "arena-select");
            // Scroll back to the target window before clicking:
            // the full scan left the picker at the bottom and
            // the target row may be unmounted there.
            const scroller = pickerScroller(dialog);
            if (scroller && targetScrollTop !== null
              && Math.abs(scroller.scrollTop - targetScrollTop) > 4) {
              const rowsFn = arenaRows(dialog);
              const beforeScroll = pickerSignature(rowsFn);
              requireBeforeDeadline(deadline);
              guardFn();
              scroller.scrollTop = targetScrollTop;
              scroller.dispatchEvent(new Event("scroll",
                { bubbles: true }));
              await waitPickerSettle(beforeScroll, rowsFn,
                deadline, guardFn);
              const rematches = pickerOptions(dialog).filter((el) =>
                optionName(el) === label);
              if (rematches.length !== 1)
                fail("BROWSER_CATALOGUE_INCOMPLETE", false,
                  "arena-select");
              target = rematches[0];
            }
            if (disabledOf(target) || rowLocked(target))
              fail("BROWSER_ARENA_SECTION_LOCKED", false, "arena-model-locked");
            if (!checkedOf(target)) {
              requireBeforeDeadline(deadline);
              requireNoMentions("arena-mention-chip-precheck");
              clickEl(target, { allowName: true });
            } else {
              requireBeforeDeadline(deadline);
              guardFn(); pressEscape();
            }
            const closed = await waitFor(
              () => (pickerDialogs().length ? null : true),
              deadline, guardFn, 5000);
            if (!closed)
              fail("BROWSER_LAYOUT_CHANGED", false, "arena-picker-close");
          } finally {
            await closePicker(() => pickerDialogs().length > 0,
              unique(modelTriggers()), deadline, closeGuard(guardFn));
          }
          const verdict = await proveIdentity(label, deadline, guardFn);
          if (verdict.ok) { requireNoMentions(); return; }
          const reseedable = verdict.targetSeen
            && ["arena-identity-stale", "arena-identity-none"]
              .includes(verdict.stage);
          if (attempt === 0 && reseedable) continue;
          if (verdict.stage === "arena-identity-incomplete")
            fail("BROWSER_CATALOGUE_INCOMPLETE", false, verdict.stage);
          fail("BROWSER_ARENA_IDENTITY_DRIFT", false, verdict.stage);
        }
      },
      // Surface + model proof, re-run after fill (mirrors the
      // isolated driver's draft-phase validate): a mention chip,
      // Mode or Modality flip during fill fails closed
      // pre-dispatch instead of sending a direct-chat turn into
      // Side-by-Side / Agent / another modality. The selected
      // model is re-proved the same way: selection proven at
      // select time can drift during fill (site re-render, a
      // late async settle reverting the checked row), and
      // dispatching then would send the turn to a model nobody
      // proved. Drift fails closed not-dispatched with the exact
      // identity stage, before any send click.
      async verifySelection(model, deadline, guardFn) {
        requireNoMentions();
        const trigger = unique(modeTriggers());
        if (!trigger || modeValue(trigger) !== "Chat")
          fail("BROWSER_LAYOUT_CHANGED", false, "arena-prepare");
        const modality = unique(modalityTriggers());
        if (!modality || nameOf(modality) !== "Modality: Text")
          fail("BROWSER_LAYOUT_CHANGED", false, "arena-prepare");
        const label = clean(model?.label || model?.value);
        if (!label || isSurfaceLabel(label)
          || (model?.label && model?.value
            && clean(model.value) !== clean(model.label)))
          fail("BROWSER_MODEL_UNAVAILABLE", false,
            "arena-model-not-in-picker");
        const verdict = await proveIdentity(label, deadline, guardFn);
        if (verdict.ok) return;
        if (verdict.stage === "arena-identity-incomplete")
          fail("BROWSER_CATALOGUE_INCOMPLETE", false, verdict.stage);
        fail("BROWSER_ARENA_IDENTITY_DRIFT", false, verdict.stage);
      },
      // Synchronous last-instant surface proof (H42-7): Mode,
      // Modality and mention state re-read in the no-await
      // stretch before the click; the selected-model identity
      // itself is only readable inside the picker, so its
      // proof is verifySelection immediately before this
      // stretch. Drift fails not-dispatched at arena-prepare.
      proveSelectionSync() {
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
      // The trio can render early mid-stream (H76-3), so this
      // candidate must additionally hold silent for
      // ARENA_STABLE_MS in the wait loop before it may serve.
      stableMs: ARENA_STABLE_MS,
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
  // Toggle state: explicit ARIA/checked state is authoritative
  // (H68-9) -- aria-pressed / aria-checked on the toggle or a
  // descendant control, or a checked checkbox/switch -- because
  // styling alone read an aria-pressed=true toggle with neutral
  // colours as "off" and the select flow clicked it, flipping
  // the user's toggle off. Conflicting explicit states (or a
  // "mixed" value) are ambiguous and fail closed, never a click
  // on a guess. Only with no explicit state does styling decide:
  // "on" is clearly blue with no saturated non-blue
  // contradiction, "off" is neutral only, else ambiguous.
  function toggleState(el) {
    const explicit = [];
    for (const node of [el, ...all("*", el).slice(0, 8)]) {
      for (const attr of ["aria-pressed", "aria-checked"]) {
        const value = node.getAttribute?.(attr);
        if (value === "true") explicit.push(true);
        else if (value === "false") explicit.push(false);
        else if (value === "mixed") explicit.push(null);
      }
      if (node.tagName === "INPUT"
        && ["checkbox", "radio"].includes(
          clean(node.getAttribute?.("type")).toLowerCase())
        && typeof node.checked === "boolean")
        explicit.push(node.checked);
    }
    if (explicit.length) {
      if (explicit.some((value) => value === null)
        || explicit.some((value) => value !== explicit[0]))
        return "ambiguous";
      return explicit[0] ? "on" : "off";
    }
    const own = styleOf(el);
    if (!own) return "ambiguous";
    const childStyles = all("*", el).slice(0, 8).map(styleOf)
      .filter(Boolean);
    // Geometry-aware colour proof (R11): a blue outline/border
    // colour with style none/hidden or zero width, and a blue
    // box-shadow with zero geometry, paint nothing -- reading
    // the colour alone classified an OFF toggle as on, so the
    // select flow clicked it and flipped the user's toggle.
    // Invisible geometry contributes no colour evidence at
    // all (neither blue nor neutral). Absent style/width
    // properties (layout-less fixture shape) keep the colour:
    // a real computed style always carries them.
    const painted = (styleValue, widthValue) => {
      const style = clean(styleValue).toLowerCase();
      if (style === "none" || style === "hidden") return false;
      if (widthValue !== undefined && widthValue !== null
          && clean(widthValue) !== ""
          && !(Number.parseFloat(widthValue) > 0)) return false;
      return true;
    };
    const borderPainted = ["Top", "Right", "Bottom", "Left"]
      .some((side) => painted(
        own[`border${side}Style`] ?? own.borderStyle,
        own[`border${side}Width`] ?? own.borderWidth));
    const shadowPainted = (() => {
      const shadow = clean(own.boxShadow).toLowerCase();
      if (!shadow || shadow === "none") return false;
      // Colour components ride in rgb()/rgba(): strip them so
      // only geometry lengths decide.
      const geometry = shadow.replace(/rgba?\([^)]*\)/g, "");
      const geoLengths = [...geometry
        .matchAll(/-?\d+(?:\.\d+)?(?:px|em|rem)?/g)]
        .map((match) => Number.parseFloat(match[0]));
      return geoLengths.some((value) => value !== 0);
    })();
    const values = [own.color, own.backgroundColor,
      ...(borderPainted ? [own.borderColor] : []),
      ...(painted(own.borderTopStyle ?? own.borderStyle,
        own.borderTopWidth ?? own.borderWidth)
        ? [own.borderTopColor] : []),
      ...(painted(own.outlineStyle, own.outlineWidth)
        ? [own.outlineColor] : []),
      ...(shadowPainted ? [own.boxShadow] : []),
      own.fill, own.stroke]
      .concat(childStyles.flatMap((style) => [style.fill, style.stroke]));
    const colors = values.flatMap((value) =>
      [...String(value ?? "").matchAll(/rgba?\([^)]+\)/gi)]
        .map((match) => parseColor(match[0])).filter(Boolean))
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
    // Composer icon row (attachment + send, evidenced bottom-
    // right). The old proof demanded exactly two unnamed
    // <button> elements and failed every live attempt
    // (deepseek-unnamed-buttons, no success ever): the row may
    // render as role=button generics like the toggles/New chat,
    // the attachment may be named, send may carry the evidenced
    // "Message is empty" tooltip as its title while the composer
    // is empty, a third row icon may sit left of the pair, and
    // unnamed answer-action icons above the composer are not
    // composer icons. Send is therefore proven, never guessed:
    // a unique evidenced send name, or the unique unnamed
    // rightmost icon row-aligned with another row icon. Every
    // other shape fails with its exact sub-stage.
    const SEND_NAMES = new Set(["Send", "Send message",
      "Message is empty"]);
    function iconCandidates() {
      const composer = unique(composerCandidates());
      if (!composer) return [];
      const composerRect = rectOf(composer);
      const pool = all("button, [role='button']").filter((el) => {
        if (!visible(el) || clean(rawText(el))) return false;
        const rect = rectOf(el);
        if (!nearComposer(rect, composerRect)) return false;
        if (hasLayout()) {
          const centerX = rect.left + rect.width / 2;
          const centerY = rect.top + rect.height / 2;
          if (centerX <= composerRect.left + composerRect.width / 2)
            return false;
          if (rect.width < 20 || rect.width > 72
            || rect.height < 20 || rect.height > 72) return false;
          // Row band: inline with or below the composer text
          // area. Answer-action/scroll icons above it never count.
          if (centerY < composerRect.top - 4
            || centerY > composerRect.bottom + 80) return false;
        }
        return true;
      });
      // A wrapper and its inner control are one icon: keep the
      // innermost candidate only.
      return pool.filter((el) => !pool.some((other) =>
        other !== el && el.contains(other)))
        .sort((a, b) => {
          const ra = rectOf(a), rb = rectOf(b);
          return (ra.left + ra.width / 2) - (rb.left + rb.width / 2)
            || ra.right - rb.right;
        });
    }
    // Stop/voice identity of an icon whose accessible name is
    // empty (H85-3): busy was animation-only, so a generation
    // whose dots/spinner do not animate (reduced motion, paused
    // or transition-only rendering) read idle and the unnamed
    // rightmost Stop -- or an unnamed voice/mic icon that never
    // swapped to Send after fill -- was proven Send by position
    // alone and clicked, stopping the user's generation or
    // opening voice input instead of dispatching. Identity is
    // read from the control's own class/id/data/title tokens,
    // a descendant SVG <title>, or a lone square <rect> glyph
    // (the Stop square); a send arrow/mic path is never a lone
    // square. No identity token, no inference: the evidenced
    // unnamed pair still proves Send exactly as before.
    const iconIdentity = (el) => {
      const tokensOf = (value) => String(value ?? "")
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()
        .split(/[^a-z0-9]+/).filter(Boolean).join("-");
      const labelled = [el, ...all("*", el)].flatMap((node) => [
        node.getAttribute?.("class"), node.getAttribute?.("id"),
        node.getAttribute?.("data-testid"),
        node.getAttribute?.("data-test"),
        node.getAttribute?.("data-icon"),
        node.getAttribute?.("title"),
        node.getAttribute?.("aria-label"),
        node.tagName === "TITLE" ? rawText(node) : null
      ]).map(tokensOf).filter(Boolean);
      const stop = /(^|-)stop(-(generating|generation|response|icon|button|btn))?(-|$)/
      const voice = /(^|-)(voice|mic|microphone|dictate|dictation)(-input|-icon|-button|-btn)?(-|$)/
      if (labelled.some((value) => stop.test(value))) return "stop";
      if (labelled.some((value) => voice.test(value))) return "voice";
      const shapes = all("*", el).filter((node) =>
        ["RECT", "PATH", "CIRCLE", "POLYGON", "LINE", "POLYLINE"]
          .includes(node.tagName));
      if (shapes.length === 1 && shapes[0].tagName === "RECT") {
        const width = Number(shapes[0].getAttribute?.("width"));
        const height = Number(shapes[0].getAttribute?.("height"));
        if (!(width > 0) || !(height > 0)
          || Math.abs(width - height) <= Math.max(width, height) / 4)
          return "stop";
      }
      return null;
    };
    function sendProof() {
      const pool = iconCandidates();
      // A rightmost Stop/voice icon is never Send, however it is
      // named (H85-3): exact sub-stage, never a guessed click.
      const rightmostIdentity = pool.length
        ? iconIdentity(pool.at(-1)) : null;
      if (rightmostIdentity)
        return { send: null,
          reason: `deepseek-send-${rightmostIdentity}`,
          count: pool.length };
      const named = pool.filter((el) => SEND_NAMES.has(nameOf(el)));
      if (named.length === 1) {
        // A named Send is proof only as the evidenced
        // bottom-right row icon (H58-7): a foreign named Send
        // (feedback/other-form control) sitting left of the
        // real unnamed send won the proof by name alone and
        // was clicked instead of dispatching the turn. Named
        // but not rightmost, tied for rightmost, or off the
        // icon row is unproven, never clicked.
        if (named[0] !== pool.at(-1))
          return { send: null, reason: "deepseek-send-named-foreign",
            count: pool.length };
        if (pool.length > 1 && hasLayout()) {
          const center = (el) => rectOf(el).left + rectOf(el).width / 2;
          const centerY = (el) => rectOf(el).top + rectOf(el).height / 2;
          if (Math.abs(center(named[0]) - center(pool.at(-2))) < 4)
            return { send: null, reason: "deepseek-send-tie",
              count: pool.length };
          if (!pool.slice(0, -1).some((el) =>
            Math.abs(centerY(el) - centerY(named[0])) <= 24))
            return { send: null, reason: "deepseek-send-row",
              count: pool.length };
        }
        return { send: named[0], kind: "named", count: pool.length };
      }
      if (named.length > 1)
        return { send: null, reason: "deepseek-send-tie",
          count: pool.length };
      if (pool.length === 0)
        return { send: null, reason: "deepseek-send-none", count: 0 };
      if (pool.length === 1)
        return { send: null, reason: "deepseek-send-single", count: 1 };
      const rightmost = pool.at(-1);
      const prev = pool.at(-2);
      if (hasLayout()) {
        const center = (el) => rectOf(el).left + rectOf(el).width / 2;
        if (Math.abs(center(rightmost) - center(prev)) < 4)
          return { send: null, reason: "deepseek-send-tie",
            count: pool.length };
      }
      // A rightmost icon with an unknown name may be voice/other;
      // send is not proven and is never clicked by position alone.
      if (nameOf(rightmost))
        return { send: null, reason: "deepseek-send-named-unknown",
          count: pool.length };
      if (hasLayout()) {
        const centerY = (el) => rectOf(el).top + rectOf(el).height / 2;
        if (!pool.slice(0, -1).some((el) =>
          Math.abs(centerY(el) - centerY(rightmost)) <= 24))
          return { send: null, reason: "deepseek-send-row",
            count: pool.length };
      }
      return { send: rightmost,
        kind: pool.length === 2 ? "pair" : "row", count: pool.length };
    }
    const animated = (el) => [el, ...all("*", el)]
      .some((node) => {
        const style = styleOf(node);
        if (!style?.animationName || style.animationName === "none")
          return false;
        // A paused / zero-duration animation is a parked glyph,
        // not a live generation (H85-3).
        if (style.animationPlayState === "paused") return false;
        const duration = String(style.animationDuration ?? "");
        if (duration && duration.split(",")
          .every((part) => parseFloat(part) === 0)) return false;
        return true;
      });
    function busy() {
      const composer = unique(composerCandidates());
      if (!composer) return false;
      const composerRect = rectOf(composer);
      // Non-animation generation proof (H85-3): a named Stop
      // control, a Stop-identity icon in the composer row, an
      // aria-busy composer surface, a progressbar beside the
      // composer, or a Generating/Thinking status leaf. Any one
      // is busy even when nothing on the page animates; an
      // answer merely quoting the words is none of these shapes.
      if (byRoleName(["button"],
        ["Stop", "Stop generating", "Stop response",
          "Stop generation"])
        .some((el) => !disabledOf(el))) return true;
      const pool = iconCandidates();
      if (pool.some((el) => iconIdentity(el) === "stop"
        && !disabledOf(el))) return true;
      for (let node = composer; node && node.nodeType === 1;
        node = parentOf(node))
        if (node.getAttribute?.("aria-busy") === "true") return true;
      if (all("[role='progressbar']").some((el) => visible(el)
        && (!hasLayout()
          || nearComposer(rectOf(el), composerRect, 200, 240, 120))))
        return true;
      if (all("div, span, p").some((el) => {
        const direct = [...(el.childNodes ?? [])]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.textContent).join("");
        if (!/^(Generating|Thinking)(\.\.\.|…)$/.test(clean(direct)))
          return false;
        if ([...(el.children ?? [])]
          .some((child) => clean(rawText(child)))) return false;
        if (!visible(el)) return false;
        for (let node = el, depth = 0; node && depth < 3;
          node = parentOf(node), depth++)
          if (roleOf(node) === "status"
            || ["polite", "assertive"].includes(
              node.getAttribute?.("aria-live"))
            || node.getAttribute?.("aria-busy") === "true")
            return true;
        return false;
      })) return true;
      const send = sendProof().send ?? pool.at(-1);
      if (send && animated(send)) return true;
      if (controls().some((el) => roleOf(el) === "button"
        && !disabledOf(el)
        && ["Stop", "Stop generating"].includes(nameOf(el))))
        return true;
      return deepAll().filter((el) =>
        ["DIV", "SPAN", "SVG", "BUTTON"].includes(el.tagName))
        .some((el) => {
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
      const elements = [];
      // Marker counts per ancestor in one pass (H12): re-scanning
      // every ancestor subtree for every marker was quadratic in
      // answer count on every poll.
      const markerCounts = new Map();
      const bump = (el, key) => {
        for (let node = el.parentElement; node;
          node = node.parentElement) {
          let entry = markerCounts.get(node);
          if (!entry) { entry = { read: 0, usage: 0 };
            markerCounts.set(node, entry); }
          entry[key]++;
        }
      };
      for (const el of readAloud) bump(el, "read");
      for (const el of usageCost) bump(el, "usage");
      for (const marker of readAloud) {
        let node = marker.parentElement;
        let answer = null;
        let answerElement = null;
        for (let depth = 0; node && depth < 14;
          depth++, node = node.parentElement) {
          const entry = markerCounts.get(node);
          if (!entry || entry.read !== 1 || entry.usage !== 1) continue;
          // Shared extraction (H58-9). No duplicate-body
          // collapse (H68-10): exactly two identical visible
          // container subtrees are also a legitimate repeated
          // answer body (repeated verse/section), and collapsing
          // them truncated the served answer. A hidden/screen-
          // reader duplicate copy is already removed by the
          // shared extraction's hidden-subtree proof; two
          // VISIBLE copies are what the user sees and are
          // served faithfully. Plain-text Copy/Edit lines are
          // answer content and survive; only the action buttons
          // are removed.
          const text = extractAnswerText(node);
          if (text) { answer = text; answerElement = node; break; }
        }
        if (answer === null) ambiguous = true;
        else { texts.push(answer); elements.push(answerElement); }
      }
      // Elements aligned with texts for the prompt-echo
      // candidate-subtree exclusion (H45-2).
      return { texts, elements, ambiguous };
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
      if (deepThink.count !== 1)
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-deepthink-toggle");
      if (search.count !== 1)
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-search-toggle");
      if (deepThink.state === "ambiguous")
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-deepthink-state");
      if (search.state === "ambiguous")
        fail("BROWSER_LAYOUT_CHANGED", false, "deepseek-search-state");
      // Proven send shape (see sendProof) and an unambiguous
      // answer action-row shape. Listing/selecting on a drifted
      // shape claimed four selectable modes the tab could not
      // dispatch; the exact sub-stage names which proof failed.
      const proof = sendProof();
      if (!proof.send) fail("BROWSER_LAYOUT_CHANGED", false, proof.reason);
      if (answers().ambiguous)
        fail("BROWSER_AMBIGUOUS_RESPONSE", false, "deepseek-answers");
      return { composer, deepThink, search, send: proof.send };
    }
    // Bounded surface wait (Arena picker-wait parity): toggles,
    // icon row and answer rows may hydrate after the composer.
    // A single-shot proof failed discovery on a surface that
    // became exact moments later; gate errors still stop at
    // once, and the last exact sub-stage is the timeout verdict.
    async function waitSurface(deadline, guardFn, capMs = 5000) {
      const end = Math.min(deadline, Date.now() + capMs);
      let lastError = null;
      for (;;) {
        // The surface wait is exhausted: the last exact sub-stage
        // is the verdict, even when the cap and the op deadline
        // coincide (a 5 s op against the 5 s cap must report the
        // ambiguous/layout shape it observed, not a bare
        // BROWSER_UI_TIMEOUT from the deadline check below).
        if (lastError && Date.now() >= end) throw lastError;
        // Expiry of the real op deadline (not the surface cap)
        // is op-deadline before the sample, never a layout
        // verdict read past the caller's budget.
        requireBeforeDeadline(deadline);
        guardFn?.();
        try { return requireSurface(); }
        catch (error) {
          if (!(error instanceof OpError)
            || !["BROWSER_LAYOUT_CHANGED",
              "BROWSER_AMBIGUOUS_RESPONSE"].includes(error.code)
            || Date.now() >= end) throw error;
          lastError = error;
          await sleep(Math.min(POLL_MS,
            Math.max(1, end - Date.now())));
        }
      }
    }
    return {
      siteId: "deepseek",
      composerCandidates,
      busy,
      answers,
      // Exact inner stages for the shared op flow, so a generic
      // code never reaches the monitor without its DeepSeek cause.
      stages: { composer: "deepseek-composer", busy: "deepseek-busy",
        draft: "deepseek-composer-draft", answers: "deepseek-answers",
        send: "deepseek-send", sendClick: "deepseek-send-click",
        dispatchEvidence: "deepseek-dispatch-evidence",
        answerWait: "deepseek-answer-wait",
        answerTooLarge: "deepseek-answer-too-large" },
      // Isolated-driver parity: no composer-clear, busy or new
      // answer evidence within 5s of the click is an uncertain
      // dispatch, not a full-deadline wait.
      dispatchEvidenceMs: 5000,
      // Reviewed signed-in shape: "New chat" control (button,
      // link, or clickable div/span), innermost exact-text form,
      // sidebar preferred when several render (deepseek-driver).
      newChatCandidates: () => {
        const candidates = all(
          "button, a, [role='button'], div, span")
          .filter((el) => visible(el) && !disabledOf(el)
            && newChatLinkSafe(el)
            && (clean(rawText(el)) === "New chat"
              || /^New chat(?:\s|$)/.test(nameOf(el)))
            && ![...el.querySelectorAll("*")].some((child) =>
              clean(rawText(child)) === "New chat"));
        if (candidates.length > 1 && hasLayout()) {
          const sidebar = candidates.filter((el) =>
            rectOf(el).left < 340);
          if (sidebar.length) return sidebar;
        }
        return candidates;
      },
      // Send is the rightmost of exactly two unnamed buttons near
      // the composer (attachment sits to its left), mirroring the
      // isolated driver. One unnamed button is not proven send
      // (it may be attachment alone) and three is drift: both
      // yield no candidate, never a click on a guessed control.
      // A tie for rightmost is likewise ambiguous.
      sendCandidates() {
        // Dispatch candidates only (H85-3): while a generation
        // is busy by any proof above, the proven-shaped icon may
        // be its Stop control, so no candidate is offered to the
        // click path at all; the synchronous busy re-proof then
        // names deepseek-busy, never a click on Stop/voice.
        if (busy()) return [];
        const proof = sendProof();
        return proof.send && !disabledOf(proof.send)
          ? [proof.send] : [];
      },
      async discover(deadline, guardFn) {
        await waitSurface(deadline, guardFn);
        return DEEPSEEK_MODES.map(({ label, value }) => ({ label, value }));
      },
      // No-click mode proof, re-run after fill: the toggle state
      // proven at select time may have flipped while filling
      // (site re-render or the user), and dispatching then would
      // send under a mode identity the page no longer proves.
      async verifySelection(model, deadline, guardFn) {
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value || model.label)
          && (!model.value || mode.value === model.value)
          && (!model.label || mode.label === model.label));
        if (!desired)
          fail("BROWSER_MODEL_UNAVAILABLE", false, "deepseek-model");
        // Bounded re-proof: a re-render transient may flip the
        // styling read for a sample; a persistent flip still
        // fails closed pre-dispatch with the exact stage.
        const end = Math.min(deadline ?? Date.now() + 3000,
          Date.now() + 3000);
        for (;;) {
          // The 3 s re-proof cap expiring is a selection
          // verdict, never op-deadline: only the caller's real
          // deadline may stamp that (monitor precision).
          if (Date.now() >= end) {
            requireBeforeDeadline(deadline);
            fail("BROWSER_LAYOUT_CHANGED", false,
              "deepseek-verify-selection");
          }
          const { deepThink, search } =
            await waitSurface(deadline, guardFn, Math.max(1, end - Date.now()));
          if ((deepThink.state === "on") === desired.deepThink
            && (search.state === "on") === desired.search) return;
          if (Date.now() >= end)
            fail("BROWSER_LAYOUT_CHANGED", false,
              "deepseek-verify-selection");
          await sleep(Math.min(POLL_MS,
            Math.max(1, end - Date.now())));
        }
      },
      // Synchronous last-instant toggle proof (H42-7): both
      // toggles re-read in the no-await stretch before the
      // click must still prove the exact desired combination;
      // a flip or an ambiguous styling read fails closed
      // not-dispatched at deepseek-verify-selection.
      proveSelectionSync(model) {
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value || model.label)
          && (!model.value || mode.value === model.value)
          && (!model.label || mode.label === model.label));
        if (!desired)
          fail("BROWSER_MODEL_UNAVAILABLE", false, "deepseek-model");
        const deepThink = toggle("DeepThink");
        const search = toggle("Search");
        if (deepThink.count !== 1 || search.count !== 1
          || (deepThink.state === "on") !== desired.deepThink
          || deepThink.state === "ambiguous"
          || (search.state === "on") !== desired.search
          || search.state === "ambiguous")
          fail("BROWSER_LAYOUT_CHANGED", false,
            "deepseek-verify-selection");
      },
      async select(model, deadline, guardFn) {
        // Label and value must name the same toggle combination;
        // a mismatched pair must not silently pick array order.
        const desired = DEEPSEEK_MODES.find((mode) =>
          (model.value || model.label)
          && (!model.value || mode.value === model.value)
          && (!model.label || mode.label === model.label));
        if (!desired)
          fail("BROWSER_MODEL_UNAVAILABLE", false, "deepseek-model");
        // Toggle only a mismatched control whose state is known,
        // verifying the styling state after each single click.
        for (const [key, label, want] of [
          ["deepThink", "DeepThink", desired.deepThink],
          ["search", "Search", desired.search]]) {
          let current = (await waitSurface(deadline, guardFn))[key];
          if ((current.state === "on") === want) continue;
          requireBeforeDeadline(deadline);
          clickEl(current.el, { allowName: true });
          const settled = await waitFor(() => {
            const next = toggle(label);
            return next.count === 1 && next.state !== "ambiguous"
              && (next.state === "on") === want ? true : null;
          }, deadline, guardFn, 5000);
          if (!settled) fail("BROWSER_LAYOUT_CHANGED", false,
            key === "deepThink" ? "deepseek-deepthink-settle"
              : "deepseek-search-settle");
          current = (await waitSurface(deadline, guardFn, 2000))[key];
          if ((current.state === "on") !== want)
            fail("BROWSER_LAYOUT_CHANGED", false,
              key === "deepThink" ? "deepseek-deepthink-state"
                : "deepseek-search-state");
        }
        const { deepThink, search } =
          await waitSurface(deadline, guardFn, 2000);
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
  // The one operation in flight in this tab, named by kind: a
  // duplicate delivery is judged against WHAT is running (cycle
  // 43 H42-1, runOp below), never against a bare boolean.
  let opInFlight = null;
  async function requireComposer(adapter, deadline, guardFn) {
    const composer = await waitFor(() => {
      const candidates = adapter.composerCandidates()
        .filter((el) => !disabledOf(el) && el.readOnly !== true
          && el.isConnected !== false);
      return candidates.length === 1 ? candidates[0] : null;
    }, deadline, guardFn, 15000);
    if (!composer) fail("BROWSER_LAYOUT_CHANGED", false,
      adapter.stages?.composer ?? "composer");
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
    // H79-9 final identity gate for every adapter: a label naming
    // two values (or a value naming two labels) is ambiguous and
    // must never reach the host catalogue as one collapsed
    // identity or two indistinguishable rows. Exact duplicates
    // refuse too (H85-5): adapters collapse virtualized window
    // overlap themselves, so two identical rows reaching this
    // gate are two picker rows a selection click cannot tell
    // apart, possibly routed differently behind one label.
    const byLabel = new Map();
    const byValue = new Map();
    const uniqueModels = [];
    for (const model of cleanModels) {
      if (byLabel.has(model.label) || byValue.has(model.value))
        fail("BROWSER_CATALOGUE_AMBIGUOUS", false, "catalogue-validate");
      byLabel.set(model.label, model.value);
      byValue.set(model.value, model.label);
      uniqueModels.push(model);
    }
    return uniqueModels;
  }
  async function discoverModels(adapter, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const guardFn = () => {
      guard(adapter, false);
      if (adapter.busy())
        fail("BROWSER_CONVERSATION_BUSY", false,
          adapter.stages?.busy ?? "conversation-busy");
    };
    guardFn();
    adapter.preflight?.();
    await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy())
      fail("BROWSER_CONVERSATION_BUSY", false, adapter.stages?.busy ?? "conversation-busy");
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
  // Thread continuity (cycle 34 E33-2): the baseline answer count
  // alone never proved the SAME thread at the send click or at
  // completion -- a thread switch during fill/selection (user
  // click, SPA navigation) could send into, or serve the answer
  // of, a foreign conversation with a coincidentally matching
  // count. The baseline therefore also captures, in memory only
  // (never stored or reported), the URL conversation identity
  // where the site exposes one and a hash of every baseline
  // answer. Continuity is re-proved synchronously immediately
  // before the send click (drift: BROWSER_CONVERSATION_CONFLICT
  // at conflict-thread-unproven, proven not-dispatched, our draft
  // removed) and again at completion before any answer is served
  // (drift: same code/stage, dispatched -- the turn may already
  // be in some thread, so it is never resent and a foreign
  // thread's answer is never returned as this turn's).
  const THREAD_ID_MARKERS = new Set(["c", "chat", "s",
    "conversation", "thread"]);
  const THREAD_ID_RESERVED = new Set(["new", "settings", "login",
    "sign-in", "sign_in", "home", "search", "discover"]);
  function threadIdentity() {
    try {
      const url = new URL(String(location.href ?? ""));
      const fromSegments = (segments) => {
        for (let i = 0; i + 1 < segments.length; i++) {
          if (!THREAD_ID_MARKERS.has(segments[i].toLowerCase()))
            continue;
          const id = segments[i + 1];
          if (/^[A-Za-z0-9_-]{6,128}$/.test(id)
            && !THREAD_ID_RESERVED.has(id.toLowerCase()))
            return `${segments[i].toLowerCase()}/${id}`;
        }
        return null;
      };
      const fromPath = fromSegments(
        url.pathname.split("/").filter(Boolean));
      if (fromPath) return fromPath;
      for (const key of ["conversationId", "conversation_id",
        "chatId", "chat_id", "threadId", "thread_id"]) {
        const value = url.searchParams.get(key);
        if (value && /^[A-Za-z0-9_-]{6,128}$/.test(value)
          && !THREAD_ID_RESERVED.has(value.toLowerCase()))
          return `${key}=${value}`;
      }
      return fromSegments(
        url.hash.replace(/^#\/?/, "").split("/").filter(Boolean));
    } catch { return null; }
  }
  // FNV-1a over one answer text: history proof without retaining
  // a second copy of every baseline answer.
  function answerHash(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }
  const threadDrift = (dispatched) =>
    fail("BROWSER_CONVERSATION_CONFLICT", dispatched,
      "conflict-thread-unproven");
  // Prompt echo (cycle 43 H42-2): on a vacuous baseline the
  // dispatch evidence must be bound to THIS turn, and the one
  // page proof that names this turn is our own prompt newly
  // visible as the user message in the thread. The baseline
  // scan runs before fill (composer still empty, prompt not yet
  // on the page by our hand); at serving, an echo counts only
  // if it was absent at baseline, so a prompt already quoted in
  // the old history proves nothing. Two shapes: a leaf element
  // whose exact cleaned text is the prompt (the user bubble,
  // never a control and never inside the composer), or -- for a
  // prompt long enough not to collide by substring -- visible
  // conversation-surface occurrences beyond the baseline count
  // plus any inside the candidate answer itself, so an answer
  // merely quoting the prompt cannot self-prove. Cycle 46
  // H45-2: the exact leg counted such a leaf inside the
  // candidate answer too, so a foreign answer quoting the
  // prompt as its own leaf (plus other text) self-proved and
  // was served. Exact leaves inside the candidate element (or
  // its descendants) therefore never count, and the body leg
  // discounts every occurrence inside that element -- not only
  // those surviving answer-text extraction (attribution/
  // control/aria-hidden stripping) -- so no text inside the
  // candidate can satisfy either leg. Cycle 52 H51-2: both legs
  // also counted text outside the viewed conversation: the
  // history sidebar (where our own sent thread's title appears
  // while a FOREIGN thread is viewed, so its answer was served
  // on sidebar evidence), navigation/header/footer chrome, and
  // hidden/aria-hidden leaves, and the body leg read raw body
  // text including all of those subtrees. Echo evidence is now
  // only a VISIBLE leaf in the conversation surface: never
  // inside nav/aside/header/footer, a navigation/complementary/
  // banner/contentinfo role, a sidebar/history-labelled
  // container, an aria-hidden/inert subtree, or a hidden/
  // display-none/visibility/opacity-0 subtree (visible()), and
  // the body leg counts occurrences in that same surface (leaf
  // texts joined in document order, so a multi-leaf user
  // bubble still reconstructs the prompt), never raw body
  // text. Only an echo outside the candidate, newly visible
  // against baseline in the conversation itself, proves this
  // turn. Memory-only, never reported.
  const ECHO_CHROME_TAGS = new Set(["NAV", "ASIDE", "HEADER",
    "FOOTER"]);
  const ECHO_CHROME_ROLES = new Set(["navigation",
    "complementary", "banner", "contentinfo"]);
  const ECHO_CHROME_LABEL =
    /(?:^|[-_\s])(?:sidebar|side-bar|history|navigation|navbar|nav)(?:$|[-_\s])/i;
  function echoSurfaceLeaf(el) {
    for (let node = el; node && node.nodeType === 1;
      node = node.parentElement) {
      if (ECHO_CHROME_TAGS.has(node.tagName)) return false;
      if (node.getAttribute?.("aria-hidden") === "true")
        return false;
      if (node.hasAttribute?.("inert")) return false;
      const role = (node.getAttribute?.("role") || "")
        .toLowerCase();
      if (ECHO_CHROME_ROLES.has(role)) return false;
      // A draft/textbox leaf is editable input, never the sent
      // user bubble (cycle 55): prompt text sitting in another
      // composer-shaped box (contenteditable or textbox/
      // searchbox role) is an unsent draft, and counting it as
      // echo served a foreign answer on draft evidence.
      if (role === "textbox" || role === "searchbox") return false;
      if (node.isContentEditable) return false;
      const editable = node.getAttribute?.("contenteditable");
      if (editable !== null && editable !== undefined
        && ["", "true", "plaintext-only"]
          .includes(String(editable).toLowerCase())) return false;
      // Sidebar/history chrome is often a plain div: its own
      // class/id/aria-label naming it sidebar/history/nav is
      // the only mark. The leaf itself is exempt (a user bubble
      // class may mention history); ancestors only.
      if (node !== el) {
        const label = [node.getAttribute?.("class"),
          node.getAttribute?.("id"),
          node.getAttribute?.("aria-label"),
          node.getAttribute?.("data-testid")]
          .filter(Boolean).join(" ");
        if (label && ECHO_CHROME_LABEL.test(label)) return false;
      }
    }
    return visible(el);
  }
  function promptEchoScan(prompt, composer, excludeElement = null) {
    const needle = clean(prompt);
    if (!needle) return { exact: 0, body: 0, exactElements: [] };
    let exact = 0;
    // Exact-leaf element identity (cycle 55 H54-1), memory-only:
    // the temporal echo latch binds the bubble element(s) it
    // observed, so a later thread switch that replaces/removes
    // that bubble invalidates the evidence instead of serving
    // the foreign thread's answer on a stale latch.
    const exactElements = [];
    const surfaceTexts = [];
    let surfaceChars = 0;
    let truncated = false;
    const elements = all("*");
    if (elements.length <= 5000) {
      for (const el of elements) {
        if (el === composer || el.contains?.(composer)
          || composer?.contains?.(el)) continue;
        if (excludeElement?.contains?.(el)) continue;
        if (["BUTTON", "A", "TEXTAREA", "INPUT", "SELECT"]
          .includes(el.tagName)) continue;
        if (el.children?.length) continue;
        const text = rawText(el);
        if (!clean(text)) continue;
        if (!echoSurfaceLeaf(el)) continue;
        if (text.length <= needle.length * 2 + 64
          && clean(text) === needle) {
          exact++;
          exactElements.push(el);
        }
        // Body-leg surface: bounded leaf texts only, so the
        // haystack itself cannot grow without limit on a huge
        // page; past the bound the leg fails closed (below)
        // instead of counting a partial surface as proof.
        if (text.length <= needle.length * 2 + 64) {
          surfaceChars += text.length + 1;
          if (surfaceChars > 2000000) truncated = true;
          else surfaceTexts.push(text);
        }
      }
    } else truncated = true;
    let body = 0;
    if (needle.length >= 12 && !truncated) {
      const haystack = clean(surfaceTexts.join(" "));
      for (let at = haystack.indexOf(needle); at !== -1;
        at = haystack.indexOf(needle, at + needle.length)) body++;
    }
    return { exact, body, truncated, exactElements };
  }
  function promptEchoPresent(prompt, composer, baselineEcho,
    candidateText, candidateElement = null) {
    if (!baselineEcho) return false;
    const needle = clean(prompt);
    if (!needle) return false;
    const now = promptEchoScan(prompt, composer, candidateElement);
    const occurrences = (haystack) => {
      let count = 0;
      for (let at = haystack.indexOf(needle); at !== -1;
        at = haystack.indexOf(needle, at + needle.length)) count++;
      return count;
    };
    // With a proven candidate element the scan already excluded
    // its whole subtree from the surface, so nothing it carries
    // is in the count. Without one, everything the extracted
    // candidate text carries is discounted from the body leg.
    const inCandidate = candidateElement
      ? 0 : occurrences(clean(candidateText));
    // Exact leg: visible conversation-surface leaves outside
    // the candidate element (the scan excluded its subtree)
    // beyond the baseline count. Without a proven candidate
    // element an exact leaf cannot be proven outside the answer
    // (extraction may strip it from the candidate text), so the
    // exact leg fails closed and only the discounted body leg
    // below may still prove the echo. A truncated scan at
    // either end counted nothing, so its exact count proves
    // nothing either (cycle 55): a baseline too large to scan
    // may already have carried the echo leaf.
    if (candidateElement && !now.truncated
      && !baselineEcho.truncated && now.exact > baselineEcho.exact)
      return true;
    if (needle.length < 12) return false;
    // A truncated surface (oversized page/haystack) at either
    // scan proves nothing by count: fail closed.
    if (now.truncated || baselineEcho.truncated) return false;
    return now.body > baselineEcho.body + inCandidate;
  }
  // Pre-click proof: same URL thread identity (where the baseline
  // had one, or where a fresh/existing thread gaining one proves
  // navigation away), and the exact baseline history still
  // visible. An id appearing on an empty non-fresh baseline is a
  // draft-thread assignment, accepted and then bound for the
  // completion proof. Returns the proven thread identity.
  function proveThreadBeforeClick(adapter, model, baseline,
    freshConversation) {
    const nowId = threadIdentity();
    if (baseline.threadId && nowId !== baseline.threadId)
      threadDrift(false);
    if (!baseline.threadId && nowId
      && (freshConversation || baseline.count > 0))
      threadDrift(false);
    const now = adapter.answers(model);
    if (now.ambiguous || now.texts.length !== baseline.count
      || now.texts.some((text, i) =>
        answerHash(text) !== baseline.hashes[i]))
      threadDrift(false);
    return baseline.threadId ?? nowId;
  }
  // History-proof strength (cycle 86 H85-1): a verified segment
  // is weak when it holds fewer than two DISTINCT answer hashes
  // or under 32 distinct-answer characters in total. One shared
  // hash -- a common short answer such as "OK" that a foreign
  // thread also carries -- verified as the whole history leg
  // (single-answer baseline 1 -> 2, or two-answer baseline in
  // the virtualized 2 -> 2 shape verifying only its last hash)
  // and the foreign answer was served with no prompt echo and
  // no dispatch-bound evidence. Repeated identical answers
  // count once: five copies of one canned reply are one shared
  // hash, not five. A weak segment is treated exactly like the
  // vacuous zero-hash proof (cycle 36 D35-1): the caller must
  // demand dispatch-bound evidence or prompt echo before
  // serving, unless thread identity was proven before the
  // click. Lengths only, memory-only, never reported.
  function historySegmentWeak(hashes, lengths) {
    const distinct = new Map();
    hashes.forEach((hash, i) => {
      if (!distinct.has(hash)) distinct.set(hash, lengths?.[i] ?? 0);
    });
    let chars = 0;
    for (const length of distinct.values()) chars += length;
    return distinct.size < 2 || chars < 32;
  }
  // Completion proof: same proven URL identity (a first send may
  // create the thread id, so an unproven baseline accepts its
  // appearance), and the baseline history is still the exact
  // prefix of the visible answers (offset by one for the
  // virtualized drop-oldest shape the candidate logic accepts).
  // Returns how many baseline hashes were actually verified and
  // whether that verified segment is weak (H85-1 above): an
  // empty baseline (0 -> 1) and a single-answer baseline in the
  // virtualized shape (1 -> 1, offset one) verify ZERO hashes,
  // so the history leg alone is vacuous there (cycle 36 D35-1)
  // and the caller must demand the dispatch evidence below
  // before serving -- otherwise a static foreign/pre-existing
  // answer in a thread switched to after the click is served as
  // this turn's reply.
  function proveThreadAtCompletion(adapter, model, baseline,
    provenThreadId) {
    const nowId = threadIdentity();
    if (provenThreadId && nowId !== provenThreadId)
      threadDrift(true);
    const now = adapter.answers(model);
    if (now.ambiguous) threadDrift(true);
    const offset = now.texts.length === baseline.count + 1 ? 0
      : now.texts.length === baseline.count && baseline.count > 0
        ? 1 : null;
    if (offset === null) threadDrift(true);
    for (let i = offset; i < baseline.count; i++)
      if (answerHash(now.texts[i - offset]) !== baseline.hashes[i])
        threadDrift(true);
    return { verified: baseline.count - offset,
      weak: historySegmentWeak(baseline.hashes.slice(offset),
        baseline.lengths?.slice(offset)) };
  }
  // Fresh-thread rollover: the host ordered a new conversation
  // (fresh session / model-test probe), so the previous thread in
  // this one tab must not receive the turn. No answers is NOT
  // proof of a fresh thread: a user-only thread, an answer shape
  // the selector no longer matches, or answers scrolled out of
  // the visible window all read as zero answers in the old
  // thread. Answers DISAPPEARING is not proof either (cycle 18
  // Y2): a re-render/virtualization unmount, a collapsed thread,
  // or a selector drift clears the answer read in the SAME thread
  // with the same composer and URL. Fresh is proven only by
  // clicking exactly one reviewed New Chat control and observing
  // a positive transition -- the composer element replaced, the
  // page URL changed (compared in memory only, never stored or
  // reported), or the reviewed Arena composer kind flipping
  // "Ask followup" -> "Ask anything" (isolated-driver parity) --
  // into an empty shape (no answers, unique connected composer,
  // not busy, no carried draft) that holds stable across samples
  // before model selection. A site whose New Chat only clears
  // answers in place now fails closed not-dispatched (new-chat /
  // new-chat-settle: open a new chat in the tab, then retry)
  // instead of mixing histories on disappearance evidence.
  async function ensureFreshThread(adapter, model, deadline, guardFn) {
    const before = adapter.answers(model);
    if (before.ambiguous) fail("BROWSER_AMBIGUOUS_RESPONSE", false, "answer-shape");
    // A current/selected history item titled "New Chat" is
    // the open conversation, never the new-chat control
    // (H27-2): aria-current/aria-selected candidates are out.
    const candidates = (adapter.newChatCandidates
      ? adapter.newChatCandidates() : [])
      .filter((el) => !checkedOf(el));
    if (candidates.length !== 1)
      fail("BROWSER_LAYOUT_CHANGED", false, "new-chat");
    const beforeComposer = unique(adapter.composerCandidates()
      .filter((el) => !disabledOf(el) && el.readOnly !== true
        && el.isConnected !== false));
    const beforeComposerName = beforeComposer
      ? nameOf(beforeComposer) : "";
    const beforeHref = String(location.href ?? "");
    const beforeThreadId = threadIdentity();
    // Re-prove the link destination in the same stretch as
    // the click (H58-8): a candidate mutated to a foreign/
    // new-tab/download href after resolution is never clicked.
    if (!newChatLinkSafe(candidates[0]))
      fail("BROWSER_LAYOUT_CHANGED", false, "new-chat");
    // Rival draft re-proved in the same stretch as the click
    // (H69-3): a draft in any other editable, typed while the
    // candidate resolved or invisible to the narrow composer
    // locator, is destroyed by this click, so it refuses
    // not-dispatched at fresh-chat-draft with zero clicks.
    requireNoRivalDraft(beforeComposer);
    // Foreign composer state (Arena @mention chip, H72-1)
    // re-proved in the same stretch: a chip that appeared while
    // the candidate resolved is destroyed by this click, so it
    // refuses not-dispatched at arena-mention-chip-precheck
    // with zero clicks, chip/draft/surface untouched.
    adapter.preflight?.();
    requireBeforeDeadline(deadline);
    clickEl(candidates[0], { intent: "new-chat" });
    let stableComposer = null;
    let stableSince = null;
    const settled = await waitFor(() => {
      const reset = () => {
        stableComposer = null; stableSince = null; return null;
      };
      const now = adapter.answers(model);
      if (now.ambiguous || now.texts.length) return reset();
      const composers = adapter.composerCandidates()
        .filter((el) => !disabledOf(el) && el.readOnly !== true
          && el.isConnected !== false);
      if (composers.length !== 1 || adapter.busy()) return reset();
      // Strong transition: URL changed, thread identity
      // cleared/changed, or the Arena composer kind flipped.
      // Composer remount alone is weak (D31-5): a same-thread
      // re-render remounts the composer while answers are
      // virtualized out, and accepting it at 300 ms sent the
      // fresh turn into the old thread. A proven thread
      // identity that is UNCHANGED vetoes remount-only proof
      // outright; with no identity either side, remount-only
      // must hold the empty shape far longer (a transient
      // unmount remounting the old thread never settles).
      // Residual, named: a no-identity site whose same-thread
      // remount holds empty past the long window is
      // indistinguishable from a genuine fresh remount.
      const nowThreadId = threadIdentity();
      // H63-4: a URL/composer-kind change beside the SAME proven
      // thread identity is the old thread re-rendering (query/
      // hash churn, placeholder flip), never a fresh thread --
      // a user-only existing thread read as fresh on that leg.
      // The URL leg needs a pathname change, not query/hash
      // churn on the same conversation path.
      const sameThread = beforeThreadId
        && nowThreadId === beforeThreadId;
      let pathnameChanged = false;
      try {
        pathnameChanged = new URL(String(location.href ?? ""))
          .pathname !== new URL(beforeHref).pathname;
      } catch { pathnameChanged = false; }
      const strongTransition = !sameThread && (
        pathnameChanged
        || (beforeThreadId && nowThreadId !== beforeThreadId)
        || (beforeComposerName.startsWith("Ask followup")
          && nameOf(composers[0]).startsWith("Ask anything")));
      const remountOnly = !strongTransition
        && beforeComposer && composers[0] !== beforeComposer
        && !(beforeThreadId && nowThreadId === beforeThreadId);
      if (!strongTransition && !remountOnly) return reset();
      if (stableComposer !== composers[0]) {
        stableComposer = composers[0];
        stableSince = Date.now();
        return null;
      }
      return Date.now() - stableSince
        >= (strongTransition ? 300 : 1500) ? composers[0] : null;
    }, deadline, guardFn, 15000);
    if (!settled) fail("BROWSER_LAYOUT_CHANGED", false, "new-chat-settle");
    // An attachment carried into (or staged during) the fresh
    // thread is the user's: refuse, never send or destroy it.
    requireNoAttachment(settled);
    if (clean(composerValue(settled)))
      fail("BROWSER_CHAT_NOT_EMPTY", false, "composer-draft");
  }
  async function chatTurn(adapter, model, prompt, timeoutMs,
    freshConversation = false, dispatchState = null) {
    const deadline = Date.now() + timeoutMs;
    // Pre-dispatch guard re-proves busy on every poll, not
    // only at entry (H42-12/D35-10 content twins): selection,
    // fresh-thread and fill clicks never mutate the surface
    // beside a live generation that started after entry.
    const guardFn = () => {
      guard(adapter, false);
      if (adapter.busy())
        fail("BROWSER_CONVERSATION_BUSY", false,
          adapter.stages?.busy ?? "conversation-busy");
    };
    guardFn();
    adapter.preflight?.();
    const initialComposer = await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy())
      fail("BROWSER_CONVERSATION_BUSY", false, adapter.stages?.busy ?? "conversation-busy");
    // Draft check before any selection click: toggling DeepSeek
    // modes (or opening a picker) for a turn that then refuses on
    // the user's own draft mutates their tab for nothing. The
    // same holds for a New Chat click discarding that draft.
    if (clean(composerValue(initialComposer)))
      fail("BROWSER_CHAT_NOT_EMPTY", false,
        adapter.stages?.draft ?? "composer-draft");
    // Foreign attachment staged beside an empty draft (H58-4):
    // refused before any selection/new-chat click can send or
    // destroy it; the user removes/sends it manually first.
    requireNoAttachment(initialComposer);
    // Rival draft in any other editable (H83-5): selection
    // clicks can reset the surface and destroy it, fresh or
    // not. Refuse proven not-dispatched at fresh-chat-draft
    // (monitor: clear/send the draft manually, then retry).
    requireNoRivalDraft(initialComposer);
    // Baseline BEFORE selection (H38-2): the answer/thread
    // baseline used to be captured only after the picker, so a
    // thread switch during selection (user click, SPA
    // navigation) became the baseline and the turn dispatched
    // into the foreign thread with every later proof agreeing.
    // Capture thread identity + answer hashes now (non-fresh:
    // a fresh rollover is an ordered transition) and re-prove
    // them after selection; drift fails not-dispatched at
    // conflict-thread-unproven before any fill.
    let preSelect = null;
    if (!freshConversation) {
      const preAnswers = adapter.answers(model);
      if (preAnswers.ambiguous)
        fail("BROWSER_AMBIGUOUS_RESPONSE", false,
          adapter.stages?.answers ?? "answer-shape");
      preSelect = { threadId: threadIdentity(),
        hashes: preAnswers.texts.map(answerHash) };
    }
    if (freshConversation)
      await ensureFreshThread(adapter, model, deadline, guardFn);
    await adapter.select(model, deadline, guardFn);
    if (preSelect) {
      const nowId = threadIdentity();
      if (preSelect.threadId && nowId !== preSelect.threadId)
        threadDrift(false);
      const postAnswers = adapter.answers(model);
      if (postAnswers.ambiguous
        || postAnswers.texts.length !== preSelect.hashes.length
        || postAnswers.texts.some((text, i) =>
          answerHash(text) !== preSelect.hashes[i]))
        threadDrift(false);
    }
    guardFn();
    const composer = await requireComposer(adapter, deadline, guardFn);
    if (adapter.busy())
      fail("BROWSER_CONVERSATION_BUSY", false,
        adapter.stages?.busy ?? "conversation-busy");
    const before = adapter.answers(model);
    if (before.ambiguous)
      fail("BROWSER_AMBIGUOUS_RESPONSE", false,
        adapter.stages?.answers ?? "answer-shape");
    // Fresh-thread proof re-checked after selection: an answer
    // that (re)appeared means the thread was not proven empty, so
    // dispatching would mix into the previous conversation.
    if (freshConversation && before.texts.length)
      fail("BROWSER_LAYOUT_CHANGED", false, "new-chat-settle");
    const baseline = {
      count: before.texts.length,
      last: before.texts[before.texts.length - 1] || "",
      // Thread identity + per-answer history hashes, re-proved
      // before the click and at completion (E33-2 above).
      threadId: threadIdentity(),
      hashes: before.texts.map(answerHash),
      lengths: before.texts.map((text) => text.length)
    };
    let provenThreadId = baseline.threadId;
    // Baseline prompt-echo scan before fill, only where the
    // completion proof can be vacuous or weak (H42-2, H85-1):
    // either verified segment -- the whole baseline (count+1
    // shape) or the baseline minus its oldest answer
    // (virtualized same-count shape) -- may be weak, and then
    // prompt echo is one of the legs that can still prove this
    // turn. An echo already on the page now can never prove
    // this turn later. A baseline strong in both shapes needs
    // no scan and pays none.
    const baselineEcho = historySegmentWeak(baseline.hashes,
        baseline.lengths)
      || historySegmentWeak(baseline.hashes.slice(1),
        baseline.lengths.slice(1))
      ? promptEchoScan(prompt, composer) : null;
    if (clean(composerValue(composer)))
      fail("BROWSER_CHAT_NOT_EMPTY", false, adapter.stages?.draft ?? "composer-draft");
    requireNoAttachment(composer);
    requireNoRivalDraft(composer);
    // Fill/verify-window dispatch truth (cycle 55 H54-5): from
    // the fill until our send click, the filled prompt can be
    // dispatched without us -- the site auto-sending on the
    // input/change events, or the user pressing Send/Enter in
    // the shared tab during the send wait or selection
    // re-proof. Errors in that window were stamped
    // not-dispatched (draft mismatch, busy, layout, gate,
    // deadline), which reads as "nothing sent" and invites a
    // host resend duplicating a turn already in the thread.
    // The probe is corroborated evidence only: the exact
    // prompt is gone from the element we filled AND busy,
    // moved answer history, or a newly visible prompt echo
    // stands. Foreign composer text never vetoes that evidence
    // (H83-1): after a manual/site send the user may already
    // have typed their next draft, and reading that draft as
    // "edited, therefore unsent" laundered the verdict to
    // dispatched:false beside a turn already in the thread.
    // The exact draft still in the filled element (connected
    // or orphaned by a thread switch) is proven
    // not-dispatched and keeps its exact verdict, as does a
    // draft carried intact into a remounted composer with no
    // corroboration. In the catch below, a prompt proven in
    // the composer and then gone -- empty OR replaced by
    // foreign text -- with no corroboration sampled yet and
    // not cleared by us is likewise dispatch-unknown: manual
    // send plus a new draft (or a late busy marker) and a
    // plain edit/hydration wipe are indistinguishable, and
    // only one of them is safe to resend. The foreign text
    // itself is the user's and is never cleared by cleanup.
    let lastProbeEchoAt = 0;
    let lastProbeEcho = false;
    const dispatchProbe = () => {
      try {
        if (normalizeDraft(composerValue(composer))
            === normalizeDraft(prompt)) return false;
        // No foreign-text veto (H83-1): corroboration below is
        // judged whatever draft now sits in the composer.
        if (adapter.busy()) return true;
        const sample = adapter.answers(model);
        if (sample.ambiguous
          || sample.texts.length !== baseline.count
          || sample.texts.some((text, i) =>
            answerHash(text) !== baseline.hashes[i])) return true;
        if (baselineEcho && !baselineEcho.truncated
          && Date.now() - lastProbeEchoAt >= 400) {
          lastProbeEchoAt = Date.now();
          const echo = promptEchoScan(prompt, composer);
          lastProbeEcho = !echo.truncated
            && (echo.exact > baselineEcho.exact
              || (clean(prompt).length >= 12
                && echo.body > baselineEcho.body));
        }
        return lastProbeEcho;
      } catch { return false; }
    };
    const fillWindow = { proven: false, selfCleared: false,
      staged: false, probe: dispatchProbe };
    const mayHaveDispatched = () => {
      if (dispatchProbe()) return true;
      if (!fillWindow.proven || fillWindow.selfCleared)
        return false;
      // Exact draft still held in the filled element is proven
      // not-dispatched; empty or foreign replacement is not
      // (H83-1).
      if (normalizeDraft(composerValue(composer))
          === normalizeDraft(prompt)) return false;
      // Draft carried intact into a remounted composer is
      // still our unsent prompt, not a dispatch.
      try {
        if (adapter.composerCandidates().some((el) =>
          el !== composer && el.isConnected !== false
          && normalizeDraft(composerValue(el))
            === normalizeDraft(prompt))) return false;
      } catch {}
      return true;
    };
    // Convert a fill/verify-window failure to the uncertain
    // verdict when the turn may already be dispatched,
    // preserving the exact stage/auth evidence the failure
    // named (monitor: BROWSER_TURN_UNCERTAIN dispatched,
    // do-not-resend, inspect the tab at that inner stage).
    const uncertainIfDispatched = (error) => {
      if (error instanceof OpError && error.dispatched)
        return error;
      if (!mayHaveDispatched()) return error;
      if (dispatchState) dispatchState.dispatched = true;
      return new OpError("BROWSER_TURN_UNCERTAIN", true,
        error instanceof OpError && error.stage
          ? error.stage : "unexpected-error",
        error instanceof OpError
          ? { authState: error.authState,
              quotaGate: error.quotaGate }
          : null);
    };
    // Pre-dispatch cleanup truth (H76-1): the filled element is
    // not necessarily where our prompt sits when a failure
    // lands -- a site remount during selection re-proof can
    // carry the exact prompt into a fresh LIVE composer while
    // the filled element is orphaned. Clearing only the filled
    // element left the prompt staged in the live composer
    // under a dispatched:false stamp, so a host retry (or the
    // user pressing Send) could duplicate-send it and the
    // not-sent stamp lied. Cleanup therefore clears our exact
    // prompt from the filled element AND every current live
    // composer candidate, re-scanning because clearing itself
    // can trigger another remount that carries it again, and
    // proves it absent before any not-dispatched verdict may
    // stand. Only a prompt we actually staged is cleared from
    // live candidates (a refusal before any write leaves a
    // user's identical draft untouched); a value that is not
    // exactly our prompt is the user's and stays. When absence
    // cannot be proven, the verdict is upgraded to
    // BROWSER_TURN_UNCERTAIN dispatched at the failure's exact
    // stage (monitor: uncertain, do-not-resend, inspect the
    // tab and clear the staged prompt manually at that inner
    // stage) -- never a resendable not-sent beside a live
    // staged prompt.
    const clearOwnDraftEverywhere = () => {
      if (!fillWindow.staged) {
        if (normalizeDraft(composerValue(composer))
            === normalizeDraft(prompt)) {
          try { setComposerValue(composer, ""); } catch {}
          return normalizeDraft(composerValue(composer))
            !== normalizeDraft(prompt);
        }
        return true;
      }
      for (let pass = 0; pass < 3; pass++) {
        let targets;
        try {
          targets = new Set([composer,
            ...adapter.composerCandidates()]);
        } catch { return false; }
        let unreadable = false;
        const staged = [...targets].filter((el) => {
          try {
            return normalizeDraft(composerValue(el))
              === normalizeDraft(prompt);
          } catch { unreadable = true; return false; }
        });
        if (unreadable) return false;
        if (!staged.length) return true;
        for (const el of staged) {
          try { setComposerValue(el, ""); } catch {}
        }
      }
      try {
        return ![composer, ...adapter.composerCandidates()]
          .some((el) => {
            try {
              return normalizeDraft(composerValue(el))
                === normalizeDraft(prompt);
            } catch { return true; }
          });
      } catch { return false; }
    };
    const judgeWithCleanup = (error) => {
      const judged = uncertainIfDispatched(error);
      let absent = false;
      try { absent = clearOwnDraftEverywhere(); }
      catch { absent = false; }
      if (absent) return judged;
      if (judged instanceof OpError && judged.dispatched)
        return judged;
      if (dispatchState) dispatchState.dispatched = true;
      return new OpError("BROWSER_TURN_UNCERTAIN", true,
        judged instanceof OpError && judged.stage
          ? judged.stage
          : adapter.stages?.composer ?? "composer",
        judged instanceof OpError
          ? { authState: judged.authState,
              quotaGate: judged.quotaGate }
          : null);
    };
    let send;
    try {
      await fillComposer(composer, prompt, deadline, guardFn,
        adapter.stages?.draft, fillWindow);
      guardFn();
      // No fixed send-wait cap (H25-11): the old 5 s cap failed
      // a slow-rendering Send as a layout change inside a live
      // budget. The wait runs to the caller's hard deadline;
      // expiry there is op-deadline (requireBeforeDeadline),
      // never a layout verdict, and a Send rendering late
      // inside the budget still dispatches after the full
      // re-proof below.
      send = await waitFor(() => {
        const candidates = adapter.sendCandidates();
        return candidates.length === 1 ? candidates[0] : null;
      }, deadline, guardFn);
      if (!send) {
        requireBeforeDeadline(deadline);
        fail("BROWSER_LAYOUT_CHANGED", false,
          adapter.stages?.send ?? "send");
      }
      // Re-prove the exact selection at dispatch (cycle 49
      // H42-7), AFTER the send wait: verifying before that
      // wait left a TOCTOU window in which the page model,
      // mode/modality or toggles could drift (site re-render,
      // late async settle, the user switching) and the click
      // still dispatched to the drifted identity. Every
      // adapter now re-proves here -- Duck/Gemma picker row,
      // Arena surface + selected model identity, DeepSeek
      // toggles -- bounded by the same deadline, failing
      // closed not-dispatched with its exact stage; the catch
      // below removes only our own proven draft.
      requireBeforeDeadline(deadline);
      await adapter.verifySelection?.(model, deadline, guardFn);
      // Synchronous last-instant re-proof, no await between
      // here and the click: gate/login/account wall, busy,
      // exact draft, live composer/send, exact selection
      // surface and thread continuity are all re-read in one
      // stretch, so nothing proven above can drift between
      // proof and dispatch.
      guardFn();
      if (adapter.busy())
        fail("BROWSER_CONVERSATION_BUSY", false, adapter.stages?.busy ?? "conversation-busy");
      if (normalizeDraft(composerValue(composer)) !== normalizeDraft(prompt))
        fail("BROWSER_LAYOUT_CHANGED", false,
          adapter.stages?.send ?? "send");
      // Attachment staged during fill/verify (H58-4) would ride
      // along with our prompt: refuse in the no-await stretch,
      // removing only our own draft in the catch.
      requireNoAttachment(composer);
      requireNoRivalDraft(composer, prompt);
      adapter.proveSelectionSync?.(model);
      // Dispatch proof must name the LIVE composer (cycle 18 Y3):
      // fill/verify/send waits are async, and a re-render can
      // detach or replace the filled element meanwhile. The
      // orphaned node still reads as our exact prompt, but the
      // send control belongs to the current UI -- clicking it
      // could dispatch a different draft, or nothing, under a
      // proof that was never about the live thread. Re-verify
      // synchronously, with no await between this check and the
      // click below: the filled composer is still connected and
      // still the unique current composer, and the send control
      // is still connected. Exact stage: composer (the stale
      // element), not send; not-dispatched, our draft is removed
      // from the stale node by the catch and never resent.
      const currentComposers = adapter.composerCandidates()
        .filter((el) => !disabledOf(el) && el.readOnly !== true
          && el.isConnected !== false);
      const currentSends = adapter.sendCandidates();
      // Exact stage per shape: a Send disabled in the race
      // is click-target, a replaced composer is composer, a
      // replaced/ambiguous Send is the send stage.
      if (send.isConnected !== false && disabledOf(send))
        fail("BROWSER_LAYOUT_CHANGED", false, "click-target");
      if (composer.isConnected === false
        || currentComposers.length !== 1
        || currentComposers[0] !== composer)
        fail("BROWSER_LAYOUT_CHANGED", false,
          adapter.stages?.composer ?? "composer");
      if (send.isConnected === false
        || currentSends.length !== 1
        || currentSends[0] !== send)
        fail("BROWSER_LAYOUT_CHANGED", false,
          adapter.stages?.send ?? "send");
      // Thread continuity re-proved in the same synchronous
      // stretch (no await between this proof and the click):
      // the visible thread is still the baseline thread, so the
      // click cannot land in a conversation switched to during
      // selection/fill. Drift fails not-dispatched and the catch
      // below removes only our own proven draft.
      provenThreadId = proveThreadBeforeClick(adapter, model,
        baseline, freshConversation);
    } catch (error) {
      // Judge dispatch truth BEFORE touching the draft
      // (H54-5): a failure after the prompt may already have
      // been dispatched in the fill/verify window is
      // uncertain/dispatched with its exact stage, never the
      // not-dispatched stamp it arrived with. Cleanup then
      // removes our exact prompt from the filled element and
      // any remounted live composer and proves it absent
      // (H76-1); unproven absence upgrades the verdict to
      // uncertain/do-not-resend at the same exact stage.
      throw judgeWithCleanup(error);
    }
    // Dispatch exactly once. A pre-click validation failure from
    // clickEl (click-target / click-forbidden) delivered no click:
    // it stays not-dispatched with its exact stage, and our own
    // proven draft is removed like any pre-dispatch failure. Only
    // a throw from the click itself -- the site handler may
    // already have submitted -- is uncertain/dispatched, and the
    // turn is never resent.
    const ctx = { model, sawBusy: false, composerCleared: false };
    const dispatchedAt = Date.now();
    try {
      // Hard deadline re-checked immediately before the
      // dispatching click, with no await between this check
      // and the click: a budget that expired during
      // selection/fill/verify/send-wait fails proven
      // not-dispatched (op-deadline, draft removed by the
      // catch below) instead of dispatching into a host that
      // already timed out and may retry (duplicate send).
      requireBeforeDeadline(deadline);
      clickEl(send, { allowName: true, intent: "send" });
    }
    catch (error) {
      if (error instanceof OpError && !error.dispatched) {
        // A pre-click validation/deadline failure is proven
        // not-dispatched only while the draft truth says so
        // (H54-5): if the prompt already left the composer in
        // the fill/verify window, this failure is
        // uncertain/dispatched at its exact stage instead.
        // Cleanup proves our exact prompt absent from the
        // filled and any remounted live composer first
        // (H76-1); unproven absence is uncertain/do-not-resend
        // at the same exact stage, never a resendable not-sent
        // beside a live staged prompt.
        throw judgeWithCleanup(error);
      }
      fail("BROWSER_TURN_UNCERTAIN", true,
        adapter.stages?.sendClick ?? "send-click");
    }
    // The click was delivered: from here the turn may already be
    // submitted, so no later failure -- raw or stamped
    // not-dispatched -- may ever be reported as not sent. The
    // per-op tracker lets the message handler enforce that even
    // if an error escapes the wait loop below unconverted; it is
    // set only now, never before the click, so a proven
    // pre-click failure (click-target / click-forbidden) keeps
    // its exact not-dispatched verdict.
    if (dispatchState) dispatchState.dispatched = true;
    let stableKey = null;
    let stableSince = null;
    let ambiguousSince = null;
    let lastBusyAt = dispatchedAt;
    // Vacuous-history dispatch evidence (cycle 36 D35-1, bound
    // cycle 43 H42-2): when the completion proof can verify
    // zero baseline hashes (empty baseline, or single-answer
    // virtualized shape) and no thread identity was proven
    // before the click, the candidate is served only on proof
    // bound to THIS turn in the baseline thread: busy while
    // the visible history was still exactly the baseline
    // (composer-clear alone earns nothing, cycle 80 H79-1:
    // a switch reusing the composer element makes its empty
    // state true in the foreign thread too), busy beside a
    // streaming count+1
    // answer on the exact baseline prefix, or the candidate
    // text growing by prefix extension (streaming) -- each
    // observed on the exact composer element that held our
    // prompt, still the unique current composer at serving
    // with no unbound thread identity beside it -- or our own
    // prompt echo newly visible in the thread (the user
    // bubble), which also carries a genuine first-send remount
    // where the composer element is replaced. Unbound shapes
    // prove nothing: a foreign thread switched to after the
    // click has its own empty composer, its own busy/streaming
    // answer and its own thread id, and each of those earned
    // the old evidence and served the foreign answer as ours.
    // Without bound proof the turn fails dispatched
    // BROWSER_CONVERSATION_CONFLICT / conflict-thread-unproven
    // (monitor: do not resend, inspect the tab), never served.
    // An identity proven before the click is real continuity
    // proof on its own and needs no such evidence; an identity
    // first bound during this wait only catches later switches,
    // it never substitutes for evidence.
    const identityProvenBeforeClick = provenThreadId !== null;
    let dispatchEvidence = false;
    // Time-boxed composer-clear evidence (cycle 80 H79-1):
    // clear against exact baseline history binds only a
    // candidate first seen within two polls of the clear
    // sample. A candidate landing after a quiet gap (no busy,
    // no echo, no streaming) is unbound: a thread switch in
    // that gap reusing the composer element makes the empty
    // composer equally true in the foreign thread, and its
    // wholesale answer was served on the stale clear leg.
    // Residual, named honestly: a switch plus foreign answer
    // inside the two-poll window is indistinguishable from a
    // genuine fast answer on clear evidence alone; busy /
    // streaming / echo corroboration has no such window.
    let clearEvidenceAt = null;
    let candidateFirstSeenAt = null;
    let lastCandidateText = null;
    // Temporal echo evidence (cycle 53 H52-2, ui parity): the
    // prompt echo observed newly visible while the visible
    // history is still exactly the baseline is a transition
    // bound to this dispatch (our user bubble landed, the
    // answer has not), and carries a genuine composer remount.
    // An echo first seen beside the already-landed candidate is
    // static: a foreign thread switched to after the click
    // carries its own bubble for the same prompt beside its own
    // answer, and echo-alone served that answer. Static echo
    // therefore needs the exact-composer identity leg at
    // serving, never stands alone.
    // Cycle 55 H54-1: the temporal latch itself was unbound --
    // it survived a thread switch after the bubble landed, so
    // the foreign thread's answer was served on evidence from
    // the dispatched thread. The latch now binds the identity
    // it was observed under, in memory only: the URL thread
    // identity at latch (or first created beside the same
    // composer/bubble), the composer element at latch, and
    // the exact bubble element(s) that newly appeared. A
    // switch after latch -- thread identity drift, the bound
    // bubble element gone from the conversation surface, or
    // (body-leg latch with no bubble element and no thread
    // identity) the composer element replaced -- invalidates
    // the evidence permanently; serving then needs other
    // dispatch-bound proof or fails dispatched
    // BROWSER_CONVERSATION_CONFLICT / conflict-thread-unproven
    // (monitor: do not resend, inspect the tab), never the
    // foreign answer. A genuine remount that keeps the bound
    // bubble (or the bound thread identity) still serves.
    let echoBoundEvidence = false;
    let echoBinding = null;
    let echoInvalidated = false;
    let lastEchoSampleAt = 0;
    const invalidateEcho = () => {
      echoBoundEvidence = false;
      echoBinding = null;
      echoInvalidated = true;
    };
    const echoBindingDrift = (nowId, currentComposer) => {
      if (!echoBinding) return false;
      if (echoBinding.threadId)
        return nowId !== echoBinding.threadId;
      if (echoBinding.elements.length) return false;
      return currentComposer !== null
        && currentComposer !== echoBinding.composer;
    };
    const echoElementsPresent = () => {
      if (!echoBinding?.elements.length) return true;
      const echo = promptEchoScan(prompt, composer);
      if (echo.truncated) return false;
      return echoBinding.elements.some((el) =>
        echo.exactElements.includes(el));
    };
    // Post-dispatch wait: the send click is already delivered,
    // so ANY failure here -- a raw DOM/adapter throw, or an
    // OpError stamped not-dispatched by a helper that does not
    // know the click landed -- is an uncertain dispatch, never
    // a resendable not-sent. Reporting it dispatched:false
    // would let the host resend a turn the site may already
    // have received (duplicate send). Proven dispatched
    // verdicts (gate, ambiguous, too-large, deadline) keep
    // their exact code/stage; anything else becomes
    // BROWSER_TURN_UNCERTAIN (monitor: uncertain, retry
    // unsafe, inspect the tab, do not resend) preserving the
    // helper's exact stage/auth evidence when it named one,
    // else the closed-enum unexpected-error stage.
    try {
      for (;;) {
        guard(adapter, true);
        const busy = adapter.busy();
        if (busy) { ctx.sawBusy = true; lastBusyAt = Date.now(); }
        const currentComposer = unique(adapter.composerCandidates());
        const composerEmpty = currentComposer
          ? !clean(composerValue(currentComposer)) : false;
        if (composerEmpty) ctx.composerCleared = true;
        // Continuity + dispatch-evidence sample (D35-1/H42-2):
        // a proven identity drifting mid-wait fails at once,
        // dispatched, instead of only at serving; an identity
        // appearing while history is still exactly baseline is
        // bound so a later switch is caught; busy observed
        // against exact baseline history (or busy beside a
        // streaming prefix-exact count+1) is dispatch evidence;
        // composer-clear alone is not (H79-1).
        // Every leg is bound to the exact composer element that
        // held our prompt: a foreign thread's fresh empty
        // composer, busy state or thread id beside a replaced
        // composer earns and binds nothing.
        const sameComposer = currentComposer === composer;
        {
          const nowId = threadIdentity();
          if (provenThreadId && nowId !== provenThreadId)
            threadDrift(true);
          // Echo-latch continuity (H54-1): a thread switch
          // after the latch invalidates the evidence; a thread
          // identity first created beside the bound composer
          // or bound bubble is bound so a later switch is
          // caught; a composer remount under the bound thread
          // identity rebinds the composer. Bound-bubble
          // presence is re-sampled on the echo throttle.
          if (echoBoundEvidence && echoBinding) {
            if (echoBindingDrift(nowId, currentComposer))
              invalidateEcho();
            else if (!echoBinding.threadId && nowId
              && (currentComposer === echoBinding.composer
                || echoBinding.elements.length))
              echoBinding.threadId = nowId;
            else if (echoBinding.threadId
              && nowId === echoBinding.threadId && currentComposer)
              echoBinding.composer = currentComposer;
            if (echoBoundEvidence && echoBinding?.elements.length
              && Date.now() - lastEchoSampleAt >= 400) {
              lastEchoSampleAt = Date.now();
              if (!echoElementsPresent()) invalidateEcho();
            }
          }
          const sample = adapter.answers(model);
          if (!sample.ambiguous) {
            const prefixExact = sample.texts.length >= baseline.count
              && baseline.hashes.every((hash, i) =>
                answerHash(sample.texts[i]) === hash);
            const historyBaseline = prefixExact
              && sample.texts.length === baseline.count;
            // Temporal echo sample (H52-2), throttled: bubble
            // newly visible against the pre-fill baseline while
            // no candidate has landed yet. The latch binds the
            // identity observed with the transition (H54-1):
            // thread identity, composer element and the newly
            // appeared bubble element(s); a truncated scan at
            // either end proves no exact-leg increase. A latch
            // with no anchor at all (no composer, no thread
            // identity, no bubble element) is not taken yet --
            // the next sample may anchor it.
            if (historyBaseline && baselineEcho && !echoBoundEvidence
              && !echoInvalidated
              && Date.now() - lastEchoSampleAt >= 400) {
              lastEchoSampleAt = Date.now();
              const echo = promptEchoScan(prompt, composer);
              const exactLeg = !echo.truncated
                && !baselineEcho.truncated
                && echo.exact > baselineEcho.exact;
              const bodyLeg = clean(prompt).length >= 12
                && !echo.truncated && !baselineEcho.truncated
                && echo.body > baselineEcho.body;
              if (exactLeg || bodyLeg) {
                const elements = exactLeg
                  ? echo.exactElements.filter((el) =>
                    !(baselineEcho.exactElements ?? []).includes(el))
                  : [];
                if (currentComposer || nowId || elements.length) {
                  echoBinding = { threadId: nowId,
                    composer: currentComposer, elements };
                  echoBoundEvidence = true;
                }
              }
            }
            if (sameComposer) {
              if (!provenThreadId && nowId && historyBaseline)
                provenThreadId = nowId;
              // Composer-clear is time-boxed evidence only
              // (cycle 80 H79-1, see clearEvidenceAt above):
              // sampled here against exact baseline history,
              // it binds only a candidate first seen within
              // two polls; after a quiet gap it proves
              // nothing. Busy against the exact baseline (or
              // beside the streaming prefix-exact count+1
              // below), streaming prefix growth and prompt
              // echo are the corroborating legs; a genuine
              // turn showing none of them on a vacuous proof
              // fails dispatched conflict-thread-unproven
              // (monitor: do not resend, inspect the tab)
              // instead of serving an unbound candidate.
              if (composerEmpty && historyBaseline
                && clearEvidenceAt === null)
                clearEvidenceAt = Date.now();
              if (busy && historyBaseline)
                dispatchEvidence = true;
              if (busy && prefixExact
                && sample.texts.length === baseline.count + 1)
                dispatchEvidence = true;
            }
          }
        }
        const candidate = adapter.turnCandidate
          ? adapter.turnCandidate(baseline, ctx)
          : genericCandidate(adapter, baseline, ctx);
        if (candidate.kind === "candidate"
          && candidateFirstSeenAt === null)
          candidateFirstSeenAt = Date.now();
        // Completion composer proof (H38-7/Y25): an empty unique
        // composer was required, so the user typing their next
        // draft during generation poisoned a landed answer into
        // a deadline-uncertain turn. A composer holding text
        // that is NOT our exact prompt is that next draft (our
        // prompt provably left it); the candidate may stabilize
        // and serve under the same history/identity proof below.
        // Our exact prompt still sitting there proves no
        // dispatch clearance and keeps waiting.
        const composerReady = composerEmpty
          || (currentComposer
            && clean(composerValue(currentComposer))
            && normalizeDraft(composerValue(currentComposer))
              !== normalizeDraft(prompt));
        if (candidate.kind === "candidate" && !busy && composerReady) {
          ambiguousSince = null;
          // Streaming growth is dispatch evidence (D35-1) only
          // bound to our composer element (H42-2): the candidate
          // extending its own previous text by prefix beside
          // the exact composer that held our prompt is a
          // generation landing in this thread; the same growth
          // beside a replaced composer is a foreign thread
          // streaming its own answer. A wholesale text swap
          // earns nothing either way.
          if (sameComposer && lastCandidateText
            && candidate.text.length > lastCandidateText.length
            && candidate.text.startsWith(lastCandidateText))
            dispatchEvidence = true;
          lastCandidateText = candidate.text;
          if (stableKey !== candidate.key) {
            stableKey = candidate.key;
            stableSince = Date.now();
          } else if (Date.now() - stableSince
              >= (adapter.stableMs
                ?? (adapter.turnCandidate
                  ? STABLE_MS : GENERIC_STABLE_MS))) {
            // An over-bound answer fails precise (dispatched, never
            // resent); truncating it would present a partial answer
            // as the complete reply.
            if (candidate.text.length > MAX_TEXT_CHARS)
              fail("BROWSER_RESPONSE_TOO_LARGE", true,
                adapter.stages?.answerTooLarge ?? "answer-size");
            // Completion thread proof (E33-2): the stable
            // candidate is served only if the visible thread is
            // still the proven baseline thread with its exact
            // history prefix; a foreign thread's answer fails
            // dispatched/conflict-thread-unproven, never resent.
            // A vacuous or weak proof (zero hashes verified,
            // D35-1, or one shared/short-history hash, H85-1) with
            // no pre-click identity additionally demands proof
            // bound to this turn (H42-2): the dispatch evidence
            // sampled above with our exact composer element
            // still current and no unbound thread identity
            // beside it, or our own prompt echo newly visible.
            // Evidence earned before a switch to a foreign
            // thread (composer replaced, no echo) therefore
            // serves nothing, and neither does a foreign answer
            // beside its own thread id; both fail the same
            // dispatched conflict stamp, never resent.
            const historyProof = proveThreadAtCompletion(
              adapter, model, baseline, provenThreadId);
            if (historyProof.weak && !identityProvenBeforeClick) {
              const nowId = threadIdentity();
              // Time-boxed clear leg (H79-1): candidate first
              // seen within two polls of the clear sample.
              const clearBound = clearEvidenceAt !== null
                && candidateFirstSeenAt !== null
                && candidateFirstSeenAt - clearEvidenceAt
                  <= 2 * POLL_MS;
              const boundEvidence = (dispatchEvidence || clearBound)
                && sameComposer
                && (!nowId || nowId === provenThreadId);
              // Candidate element for the echo exclusion (H45-2),
              // accepted only when the fresh answer read still
              // aligns element-for-text with the stable candidate;
              // a misaligned read earns no element: the exact
              // echo leg then fails closed and only the body leg
              // discounted by the candidate text may prove it.
              let candidateElement = null;
              if (!boundEvidence) {
                const read = adapter.answers(model);
                if (!read.ambiguous
                  && read.elements?.length === read.texts.length
                  && read.texts[read.texts.length - 1]
                    === candidate.text)
                  candidateElement =
                    read.elements[read.elements.length - 1] ?? null;
              }
              // H52-2: static echo alone never serves; temporal
              // echo (bubble landed before the answer) does, and
              // static echo beside the exact composer element
              // with no unbound thread identity is identity-bound.
              // H54-1: temporal echo counts only while its
              // latch binding still holds at serving -- same
              // bound thread identity, bound bubble element
              // still in the surface, no unbound composer
              // replacement on a body-leg latch. A switch after
              // latch therefore fails the conflict stamp below
              // instead of serving the foreign answer.
              const temporalEcho = !boundEvidence
                && echoBoundEvidence
                && !echoBindingDrift(nowId, currentComposer)
                && echoElementsPresent();
              const echoBound = temporalEcho
                || (sameComposer
                  && (!nowId || nowId === provenThreadId)
                  && promptEchoPresent(prompt, composer,
                    baselineEcho, candidate.text, candidateElement));
              if (!boundEvidence && !echoBound)
                threadDrift(true);
            }
            return { ok: true, text: candidate.text, dispatched: true };
          }
        } else if (candidate.kind === "ambiguous" && !busy) {
          stableKey = null;
          ambiguousSince ??= Date.now();
          if (Date.now() - ambiguousSince >= STABLE_MS)
            fail("BROWSER_AMBIGUOUS_RESPONSE", true,
              adapter.stages?.answers ?? "answer-shape");
        } else {
          stableKey = null;
          ambiguousSince = null;
        }
        // Dispatch-evidence bound (adapter opt-in, DeepSeek): the
        // click produced no composer-clear, busy or answer shape
        // inside the window, so the turn is uncertain now, with
        // its exact stage, instead of at the full chat deadline.
        if (adapter.dispatchEvidenceMs
          && candidate.kind === "waiting"
          && !ctx.sawBusy && !ctx.composerCleared
          && Date.now() - dispatchedAt >= adapter.dispatchEvidenceMs)
          fail("BROWSER_TURN_UNCERTAIN", true,
            adapter.stages?.dispatchEvidence);
        // Terminal silence (D35-11): busy ended (or never
        // started), composer cleared, and no candidate ever
        // landed inside the silence bound -- a refusal shape
        // with no recognised banner. Uncertain/dispatched at
        // generation-stall (monitor: do not resend, inspect
        // the tab), never a hang to the full deadline.
        if (adapter.silenceEvidenceMs
          && candidate.kind === "waiting" && !busy
          && Date.now() - Math.max(dispatchedAt, lastBusyAt)
            >= adapter.silenceEvidenceMs)
          fail("BROWSER_TURN_UNCERTAIN", true,
            adapter.stages?.dispatchEvidence ?? "generation-stall");
        if (Date.now() >= deadline)
          fail("BROWSER_TURN_UNCERTAIN", true, adapter.stages?.answerWait ?? "turn-deadline");
        // One guard pass per poll: the loop head re-guards after the
        // sleep; a second pass here saw the identical DOM (no await
        // between) and doubled the poll cost (M9).
        await sleep(Math.min(POLL_MS,
          Math.max(1, deadline - Date.now())));
      }
    } catch (error) {
      if (error instanceof OpError && error.dispatched)
        throw error;
      fail("BROWSER_TURN_UNCERTAIN", true,
        error instanceof OpError && error.stage
          ? error.stage : "unexpected-error",
        error instanceof OpError
          ? { authState: error.authState,
              quotaGate: error.quotaGate }
          : null);
    }
  }
  async function runOp(message, dispatchState = null) {
    const siteId = message?.siteId;
    if (UNSUPPORTED.has(siteId)
      && ["discover-models", "chat-turn"].includes(message?.op))
      fail("EXISTING_BROWSER_SITE_UNSUPPORTED", false,
        `${siteId}-unsupported-${message.op === "chat-turn" ? "chat" : "discovery"}`);
    if (!SUPPORTED.has(siteId))
      fail("BROWSER_REQUEST_INVALID", false, "request-shape");
    if (SITE_BY_ORIGIN[location.origin] !== siteId)
      fail("BROWSER_REQUEST_INVALID", false, "origin-mismatch",
        { field: "siteId" });
    if (opInFlight) {
      // Duplicate delivery while an operation is in flight
      // (cycle 43 H42-1): a chat-turn arriving while a chat
      // turn is already running in this tab may be a redelivery
      // of that very turn, which may already be sent -- a
      // dispatched:false busy refusal read as "nothing sent"
      // and invited the host to resend, duplicating the turn.
      // It fails uncertain/dispatched at the existing
      // op-in-flight stage instead (monitor/host: do not
      // resend, wait for the original or inspect the tab),
      // matching the background/native-host duplicate verdict.
      // Every other pairing is a proven refusal of THIS
      // request, which dispatched nothing: discovery during a
      // chat, or any op during discovery, keeps the exact
      // not-dispatched busy stamp the host may retry after.
      if (message?.op === "chat-turn"
        && opInFlight.op === "chat-turn")
        fail("BROWSER_TURN_UNCERTAIN", true, "op-in-flight");
      fail("BROWSER_CONVERSATION_BUSY", false, "op-in-flight");
    }
    const running = { op: message?.op ?? null };
    opInFlight = running;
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
          fail("BROWSER_REQUEST_INVALID", false, "request-shape",
            { field: "model" });
        const prompt = typeof message.prompt === "string"
          ? message.prompt : "";
        if ((!model.label && !model.value) || !clean(prompt)
          || prompt.length > MAX_PROMPT_CHARS
          || (message.freshConversation !== undefined
            && typeof message.freshConversation !== "boolean"))
          fail("BROWSER_REQUEST_INVALID", false, "request-shape",
            { field: !model.label && !model.value ? "model"
              : !clean(prompt) || prompt.length > MAX_PROMPT_CHARS
                ? "prompt" : "freshConversation" });
        return await chatTurn(adapter, model, prompt,
          clampTimeout(message.timeoutMs, 180000, 600000),
          message.freshConversation === true, dispatchState);
      }
      fail("BROWSER_REQUEST_INVALID", false, "request-shape");
    } finally {
      if (opInFlight === running) opInFlight = null;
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
      // Per-op dispatch tracker: chatTurn flips it only after
      // the send click is delivered. The rejection reply below
      // must never stamp a post-dispatch failure
      // dispatched:false -- the host reads that as "nothing
      // sent" and may resend a turn the site already received.
      const dispatchState = { dispatched: false };
      runOp(message, dispatchState).then(sendResponse, (error) => {
        if (dispatchState.dispatched
            && !(error instanceof OpError && error.dispatched)) {
          // Defense in depth behind chatTurn's own conversion:
          // a raw throw (or a not-dispatched stamp) escaping
          // after the click is an uncertain dispatch with the
          // exact stage when one was named, else the
          // closed-enum unexpected-error stage; the monitor
          // reads BROWSER_TURN_UNCERTAIN as do-not-resend.
          sendResponse({
            ok: false,
            error: "BROWSER_TURN_UNCERTAIN",
            dispatched: true,
            errorStage: error instanceof OpError && error.stage
              ? error.stage : "unexpected-error",
            ...(error instanceof OpError && error.authState
              ? { authState: error.authState } : {}),
            ...(error instanceof OpError && error.quotaGate
              ? { quotaGate: error.quotaGate } : {})
          });
          return;
        }
        // Not dispatched is proven here: discovery, request
        // validation, or a chat turn that failed before the
        // send click was delivered.
        sendResponse({
          ok: false,
          error: error instanceof OpError ? error.code
            : "BROWSER_LAYOUT_CHANGED",
          dispatched: error instanceof OpError
            ? error.dispatched : false,
          ...(error instanceof OpError && error.stage
            ? { errorStage: error.stage }
            : error instanceof OpError ? {}
            : { errorStage: "unexpected-error" }),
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
    const password = controls(document, snapshot).some((el) =>
      el.tagName === "INPUT"
      && (el.getAttribute?.("type") || "").toLowerCase()
        === "password");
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
