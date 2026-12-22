// Signed-in Arena structural fixture (2026-12-21 evidence, no
// dispatch to the real site). Mirrors: Mode combobox (hydration may
// name it Chat), Modality dialog plain buttons with no selected
// state, Model trigger, Mention a model dialog, search bug (exact
// "Max Router" finds nothing, "Max" finds it), vendor prefixes,
// filters with pressed/disabled conversation-type suffix, composer
// placeholders, Send message only with a draft, Generating...+Stop,
// responsive New Chat/New chat, newest-first DOM messages with
// model-name prefix, Like/Dislike/Copy per assistant, Retry latest
// only, Copy also per user, @ mention dialog, Battle Mode separate.
export function arenaFixtureHtml(scenario = {}) {
  const config = JSON.stringify({
    hydration: false, narrow: false, duplicateModelTrigger: false,
    duplicateComposer: false, bothNewChat: false, termsFirst: false,
    challenge: false, quota: false, quotaAfterDispatch: false, partial: false, error: false,
    mentionActive: false, prefilledSearch: false,
    conversationLocked: false, login: false, manyModels: false,
    ...scenario
  })
  return `<!doctype html><html><head><title>Arena</title><style>
body{font-family:sans-serif} button{margin:2px}
[hidden]{display:none!important}
#messages{display:flex;flex-direction:column-reverse}
.msg{border:1px solid #999;padding:6px;margin:4px}
#pickerList{max-height:120px;overflow-y:auto}
[role=option]{display:block;padding:4px;cursor:pointer}
</style></head><body>
<aside>
  <button id="newChatWide">New Chat</button>
  <a id="newChatNarrow" href="/text" hidden>New chat</a>
  <div>Battle Mode</div>
</aside>
<main>
  <div id="loginBox" hidden><button>Log in</button></div>
  <div id="challengeBox" hidden>
    <iframe src="https://challenges.cloudflare.com/turnstile" title="challenge"></iframe>
    <div>Verify you are human</div>
  </div>
  <div id="quotaBox" hidden role="alert">Daily limit reached. Upgrade to continue.</div>
  <div id="errorBox" hidden role="alert">Something went wrong. Please try again.</div>
  <div id="messages"></div>
  <div id="generating" hidden><span>Generating...</span><button id="stopBtn">Stop</button></div>
  <div id="composerBar">
    <div id="modeCombo" role="combobox" aria-label="Mode" aria-haspopup="listbox" tabindex="0">Chat</div>
    <div id="modeList" role="listbox" aria-label="Mode" hidden>
      <div role="option" aria-selected="true" data-mode="Chat">Chat <span>Chat with one model</span></div>
      <div role="option" aria-selected="false" data-mode="Agent">Agent <span>Agent uses tools and browsing</span></div>
    </div>
    <button id="modalityBtn" aria-haspopup="dialog">Modality: Text</button>
    <div id="modalityDialog" role="dialog" aria-label="Modality" hidden></div>
    <button id="modelBtn" aria-haspopup="dialog">Model</button>
    <span id="routedLabel"></span>
    <span id="mentionChips"></span>
    <textarea id="composer" placeholder="Ask anything\u2026" rows="3" cols="50"></textarea>
    <button id="sendBtn" aria-label="Send message" hidden>Send</button>
  </div>
  <div id="picker" role="dialog" aria-label="Mention a model" hidden>
    <input id="pickerSearch" role="combobox" aria-label="Search models">
    <div id="pickerFilters"></div>
    <div id="pickerHeading">Top Text Models</div>
    <div id="pickerList" role="listbox" aria-label="Suggestions"></div>
    <div id="noModels" hidden>No models found</div>
  </div>
  <div id="terms" role="dialog" aria-label="Terms" hidden>
    <p>By continuing you agree to the Terms of Service and Privacy Policy.</p>
    <button id="termsAccept">Accept</button><button id="termsDecline">Decline</button>
  </div>
</main>
<script>
const CFG = ${config};
window.__arena = { dispatches: 0, prompts: [], termsAccepted: false,
  repairStep: 0,
  modality: "Text", mode: "Chat", selected: { Text: "Max Router", Code: "Max Router", Search: "Max Router", Image: "Max Router" },
  filter: "Text", answers: 0 };
const MODELS = {
  Text: ["Max Router", "Anthropic claude-fixture-1", "minimax-fixture-2", "Google gemini-fixture-3"],
  Code: ["Max Router", "OpenAI gpt-fixture-code-1", "claude-fixture-1"],
  Search: ["Max Router", "perplexity-fixture-1"],
  Image: ["Max Router", "flux-fixture-1"]
};
if (CFG.manyModels) for (let i = 0; i < 60; i++) MODELS.Text.push("vendor model-fixture-" + i);
const $ = (id) => document.getElementById(id);
if (CFG.hydration) $("modeCombo").setAttribute("aria-label", "Chat");
if (CFG.narrow) { $("newChatWide").hidden = true; $("newChatNarrow").hidden = false; }
if (CFG.bothNewChat) $("newChatNarrow").hidden = false;
if (CFG.duplicateModelTrigger) {
  const b = document.createElement("button");
  b.textContent = "Model"; b.setAttribute("aria-haspopup", "dialog");
  $("composerBar").appendChild(b);
}
if (CFG.duplicateComposer) {
  const t = document.createElement("textarea");
  t.placeholder = "Ask anything\u2026"; $("composerBar").appendChild(t);
}
if (CFG.challenge) $("challengeBox").hidden = false;
if (CFG.quota) $("quotaBox").hidden = false;
if (CFG.login) $("loginBox").hidden = false;
if (CFG.conversationLocked) {
  // Existing Text conversation: filters for other types disabled.
  setTimeout(() => { addUser("earlier"); addAssistant("Earlier answer."); }, 0);
}
if (CFG.mentionActive) $("mentionChips").innerHTML = "<button>@claude-fixture-1</button>";
if (CFG.prefilledSearch) $("pickerSearch").value = "claude";

function closeAll() {
  $("modeList").hidden = true; $("modalityDialog").hidden = true;
  $("picker").hidden = true;
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAll(); });
$("modeCombo").addEventListener("click", () => { $("modeList").hidden = !$("modeList").hidden; });
$("modeList").addEventListener("click", (e) => {
  const opt = e.target.closest("[data-mode]"); if (!opt) return;
  window.__arena.mode = opt.dataset.mode;
  $("modeCombo").textContent = opt.dataset.mode;
  for (const o of $("modeList").children)
    o.setAttribute("aria-selected", String(o === opt));
  closeAll();
});
const MODALITIES = [["Video","Create videos"],["Image","Create images"],
  ["Web Search","Search the web"],["Code","Write and run code"],
  ["Text","Chat with text models"],["Auto","Arena picks the modality"]];
for (const [name, desc] of MODALITIES) {
  const b = document.createElement("button");
  b.innerHTML = name + " <span>" + desc + "</span>";
  b.title = name + " - " + desc;
  b.addEventListener("click", () => {
    window.__arena.modality = name;
    $("modalityBtn").textContent = "Modality: " + name;
    closeAll();
  });
  $("modalityDialog").appendChild(b);
}
$("modalityBtn").addEventListener("click", () => {
  $("modalityDialog").hidden = !$("modalityDialog").hidden;
});
function renderFilters() {
  const box = $("pickerFilters"); box.innerHTML = "";
  for (const name of ["Text", "Code", "Image", "Search"]) {
    const b = document.createElement("button");
    const locked = CFG.conversationLocked && name !== window.__arena.filter;
    b.textContent = name + (locked ? " (This conversation keeps its model type.)" : "");
    b.setAttribute("aria-pressed", String(name === window.__arena.filter));
    b.disabled = locked;
    b.addEventListener("click", () => {
      window.__arena.filter = name;
      $("pickerHeading").textContent = "Top " + name + " Models";
      renderFilters(); renderRows();
    });
    box.appendChild(b);
  }
}
function visibleRows() {
  const q = $("pickerSearch").value.trim();
  const rows = MODELS[window.__arena.filter] ?? [];
  if (!q) return rows;
  if (q === "Max Router") return []; // recorded search bug
  return rows.filter((r) => r.toLowerCase().includes(q.toLowerCase()));
}
function renderRows() {
  const list = $("pickerList"); list.innerHTML = "";
  const rows = visibleRows();
  $("noModels").hidden = rows.length > 0;
  for (const name of rows) {
    const d = document.createElement("div");
    d.setAttribute("role", "option");
    d.setAttribute("aria-selected",
      String(window.__arena.selected[window.__arena.filter] === name));
    d.textContent = name;
    d.addEventListener("click", () => {
      window.__arena.selected[window.__arena.filter] = name;
      closeAll();
    });
    list.appendChild(d);
  }
}
$("modelBtn").addEventListener("click", () => {
  window.__arena.filter = window.__arena.modality === "Code" ? "Code"
    : window.__arena.modality === "Web Search" ? "Search"
    : window.__arena.modality === "Image" ? "Image" : "Text";
  $("pickerHeading").textContent = "Top " + window.__arena.filter + " Models";
  renderFilters(); renderRows();
  $("picker").hidden = !$("picker").hidden;
});
$("pickerSearch").addEventListener("input", renderRows);
const composer = $("composer");
composer.addEventListener("input", () => {
  $("sendBtn").hidden = !composer.value.trim();
  if (composer.value.startsWith("@")) {
    renderFilters(); renderRows(); $("picker").hidden = false;
  }
});
function addUser(text) {
  const d = document.createElement("div"); d.className = "msg user";
  const p = document.createElement("p"); p.textContent = text;
  const copy = document.createElement("button"); copy.textContent = "Copy";
  d.append(p, copy); $("messages").prepend(d);
}
function addAssistant(text) {
  for (const b of document.querySelectorAll(".retryBtn")) b.remove();
  const d = document.createElement("div"); d.className = "msg assistant";
  const label = document.createElement("div");
  const selected = window.__arena.selected[window.__arena.filter] ?? "Max Router";
  label.textContent = selected === "Max Router" ? "claude-fixture-1" : selected;
  $("routedLabel").textContent = label.textContent;
  const p = document.createElement("p"); p.textContent = text;
  d.append(label, p);
  for (const name of ["Like", "Dislike", "Copy"]) {
    const b = document.createElement("button"); b.textContent = name;
    d.appendChild(b);
  }
  const retry = document.createElement("button");
  retry.textContent = "Retry"; retry.className = "retryBtn";
  d.appendChild(retry);
  $("messages").prepend(d);
  window.__arena.answers += 1;
  composer.placeholder = "Ask followup\u2026";
}
function toolCall(name, args) {
  return "[[MAXROUTER_TOOL_CALL]]\\n"
    + JSON.stringify({ name, arguments: args })
    + "\\n[[/MAXROUTER_TOOL_CALL]]";
}
function replyFor(prompt) {
  // Agent-proof loop: AP1..AP4 are the host-double tool results for
  // read -> search -> edit -> run_tests; highest token wins because
  // a tool-result prompt may also carry earlier results.
  if (prompt.includes("REPAIR-RESULT"))
    return "Final: repair loop complete.";
  if (prompt.includes("AP4"))
    return "Final: note.txt updated; tests passed.";
  if (prompt.includes("AP3"))
    return toolCall("run_tests", { command: "grep -q DONE note.txt" });
  if (prompt.includes("AP2"))
    return toolCall("edit_file",
      { path: "note.txt", content: "hello DONE world\\n" });
  if (prompt.includes("AP1"))
    return toolCall("search_text", { query: "TODO" });
  if (prompt.includes("No tool was executed"))
    return toolCall("edit_file",
      { path: "note.txt", content: "hello DONE world\\n" });
  if (prompt.includes("AGENT-REPAIR")) {
    window.__arena.repairStep += 1;
    // First attempt is schema-invalid (missing required content):
    // the runtime must repair, never execute it.
    if (window.__arena.repairStep === 1)
      return toolCall("edit_file", { path: "note.txt" });
    return toolCall("edit_file",
      { path: "note.txt", content: "hello DONE world\\n" });
  }
  if (prompt.includes("AGENT-PROOF"))
    return toolCall("read_file", { path: "note.txt" });
  if (prompt.includes("edited ok")) return "Final: note.txt updated.";
  if (prompt.includes("hello fixture"))
    return "[[MAXROUTER_TOOL_CALL]]\\n" + JSON.stringify({ name: "edit_file",
      arguments: { path: "note.txt", text: "hello edited" } }) + "\\n[[/MAXROUTER_TOOL_CALL]]";
  if (prompt.includes("read note.txt then edit"))
    return "[[MAXROUTER_TOOL_CALL]]\\n" + JSON.stringify({ name: "read_file",
      arguments: { path: "note.txt" } }) + "\\n[[/MAXROUTER_TOOL_CALL]]";
  if (prompt.includes("Reply with exactly: OK")) return "OK";
  if (prompt.includes("second question")) return "Second answer.";
  return "Fixture answer.";
}
$("sendBtn").addEventListener("click", () => {
  const prompt = composer.value;
  if (!prompt.trim()) return;
  if (CFG.termsFirst && !window.__arena.termsAccepted) {
    $("terms").hidden = false; return; // draft retained, no dispatch
  }
  window.__arena.dispatches += 1;
  window.__arena.prompts.push(prompt);
  // Optional test hook (exposeFunction) so dispatch evidence
  // survives the runtime closing/replacing conversation tabs.
  window.__proofDispatch?.(prompt);
  addUser(prompt);
  composer.value = ""; $("sendBtn").hidden = true;
  if (CFG.error) { $("errorBox").hidden = false; return; }
  $("generating").hidden = false;
  if (CFG.quotaAfterDispatch) { $("quotaBox").hidden = false; return; }
  if (CFG.partial) return; // streams forever, never completes
  setTimeout(() => {
    $("generating").hidden = true;
    addAssistant(replyFor(prompt));
  }, 350);
});
$("stopBtn").addEventListener("click", () => { $("generating").hidden = true; });
$("termsAccept").addEventListener("click", () => {
  window.__arena.termsAccepted = true; $("terms").hidden = true;
});
$("termsDecline").addEventListener("click", () => { $("terms").hidden = true; });
function fresh() {
  $("messages").innerHTML = ""; window.__arena.answers = 0;
  composer.value = ""; composer.placeholder = "Ask anything\u2026";
  $("sendBtn").hidden = true; $("routedLabel").textContent = "";
}
$("newChatWide").addEventListener("click", fresh);
$("newChatNarrow").addEventListener("click", (e) => { e.preventDefault(); fresh(); });
</script></body></html>`
}
