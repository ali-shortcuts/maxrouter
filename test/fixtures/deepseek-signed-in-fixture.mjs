// Signed-in DeepSeek Chat structural fixture (2026-12-21 evidence,
// no dispatch to the real site). Mirrors: no model selector,
// DeepThink/Search styling-only toggles (Search blue/on by default),
// Message DeepSeek composer, New chat generic, unnamed
// attachment/send, typing dots, done action row with Read aloud +
// Usage cost, duplicated message text. The scripted replies also
// drive the agent-proof tool loop (read -> search -> edit ->
// run_tests -> final, plus one schema-invalid repair round) through
// the same MAXROUTER tool-call envelope a website model would emit;
// prompt tokens AP1..AP4 are the host-double tool results.
export const DEEPSEEK_SIGNED_IN_HTML = `<!doctype html><html><head><style>
  body{font-family:sans-serif;margin:0;display:flex}
  #sidebar{width:200px;border-right:1px solid #ddd;padding:12px}
  main{flex:1;padding:24px;position:relative;min-height:560px}
  #composer{position:absolute;left:60px;right:60px;bottom:40px;border:1px solid #ccc;border-radius:16px;padding:12px}
  textarea{width:100%;height:56px;border:0;outline:0;resize:none}
  .toggle{display:inline-block;cursor:pointer;border:1px solid rgb(209,213,219);
    color:rgb(55,65,81);border-radius:999px;padding:4px 12px;margin-right:8px}
  .toggle.on{color:rgb(37,99,235);background:rgba(37,99,235,.12);
    border-color:rgb(37,99,235)}
  .icon{width:36px;height:36px;border-radius:50%;border:0;background:rgb(147,197,253)}
  .row{display:flex;justify-content:space-between;align-items:center}
  .dots span{display:inline-block;width:8px;height:8px;border-radius:50%;
    background:#999;animation:pulse 1s infinite}
  @keyframes pulse{50%{opacity:.2}}
  .spin{animation:pulse 1s infinite}
</style></head><body>
  <div id="sidebar">
    <button aria-label="Search Ctrl K"></button>
    <div id="newchat" style="cursor:pointer" aria-label="New chat ⌘ J">New chat</div>
    <div>Today</div><a href="#">Old chat</a><button></button>
  </div>
  <main>
    <h1 id="heading">Hello, let's start chatting</h1>
    <div id="messages"></div>
    <div id="gate"></div>
    <div id="composer">
      <textarea placeholder="Message DeepSeek"></textarea>
      <div class="row">
        <div>
          <span class="toggle" id="deepthink">DeepThink</span>
          <span class="toggle on" id="search">Search</span>
        </div>
        <div>
          <button class="icon" id="attach"></button>
          <button class="icon" id="send"></button>
        </div>
      </div>
    </div>
    <p>AI-generated, for reference only.</p>
  </main>
<script>
  window.__dispatches = 0
  window.__prompts = []
  window.__repairStep = 0
  const messages = document.querySelector("#messages")
  const area = document.querySelector("textarea")
  for (const id of ["deepthink", "search"])
    document.querySelector("#" + id).addEventListener("click", (event) =>
      event.currentTarget.classList.toggle("on"))
  document.querySelector("#newchat").addEventListener("click", () => {
    messages.innerHTML = ""; area.value = ""
    document.querySelector("#heading").style.display = ""
  })
  const toolCall = (name, args) => "[[MAXROUTER_TOOL_CALL]]\\n"
    + JSON.stringify({ name, arguments: args })
    + "\\n[[/MAXROUTER_TOOL_CALL]]"
  function replyFor(prompt) {
    if (prompt.includes("REPAIR-RESULT"))
      return "Final: repair loop complete."
    if (prompt.includes("AP4"))
      return "Final: note.txt updated; tests passed."
    if (prompt.includes("AP3"))
      return toolCall("run_tests", { command: "grep -q DONE note.txt" })
    if (prompt.includes("AP2"))
      return toolCall("edit_file",
        { path: "note.txt", content: "hello DONE world\\n" })
    if (prompt.includes("AP1"))
      return toolCall("search_text", { query: "TODO" })
    if (prompt.includes("No tool was executed"))
      return toolCall("edit_file",
        { path: "note.txt", content: "hello DONE world\\n" });
    if (prompt.includes("AGENT-REPAIR")) {
      window.__repairStep += 1
      // First attempt is schema-invalid (missing required content):
      // the runtime must repair, never execute it.
      if (window.__repairStep === 1)
        return toolCall("edit_file", { path: "note.txt" })
      return toolCall("edit_file",
        { path: "note.txt", content: "hello DONE world\\n" })
    }
    if (prompt.includes("AGENT-PROOF"))
      return toolCall("read_file", { path: "note.txt" })
    if (prompt.includes("FOLLOWUP")) return "MAXROUTER-DEEPSEEK-FOLLOWUP"
    return "MAXROUTER-DEEPSEEK-OK"
  }
  document.querySelector("#send").addEventListener("click", () => {
    const prompt = area.value.trim()
    if (!prompt) return
    window.__dispatches++
    window.__prompts.push(prompt)
    window.__proofDispatch?.(prompt)
    area.value = ""
    document.querySelector("#heading").style.display = "none"
    const user = document.createElement("div")
    user.textContent = prompt
    const dots = document.createElement("div")
    dots.className = "dots"
    dots.innerHTML = "<span></span><span></span><span></span>"
    messages.append(user, dots)
    const send = document.querySelector("#send")
    send.classList.add("spin")
    setTimeout(() => {
      dots.remove(); send.classList.remove("spin")
      if (window.__gate) {
        document.querySelector("#gate").innerHTML =
          '<div role="alert">' + window.__gate + "</div>"
        return
      }
      const reply = replyFor(prompt)
      const turn = document.createElement("div")
      const body1 = document.createElement("div")
      body1.textContent = reply
      const body2 = document.createElement("div")
      body2.textContent = reply
      const actions = document.createElement("div")
      actions.innerHTML = "<button></button><button>Read aloud</button>"
        + "<button>Usage cost</button>"
      turn.append(body1, body2, actions)
      messages.append(turn)
    }, window.__delay ?? 250)
  })
</script></body></html>`

// Observed DeepSeek Chat sign-in page (public inspection
// 2026-12-21): /sign_in redirect target with phone/email + password
// fields, Log in, Log in with Google, Login with Apple, Forgot
// password, Sign up and a Terms/Privacy consent sentence; no guest
// composer or model UI.
export const DEEPSEEK_SIGN_IN_HTML = `<!doctype html><html><body>
  <label>Phone number / email address <input type="text"></label>
  <label>Password <input type="password"></label>
  <button aria-label=""></button>
  <button>Log in</button>
  <button>Log in with Google</button>
  <button>Login with Apple</button>
  <a href="#">Forgot password?</a>
  <a href="#">Sign up</a>
  <p>By continuing you agree to our <a href="#">Terms of Use</a>
     and <a href="#">Privacy Policy</a>.</p>
</body></html>`
