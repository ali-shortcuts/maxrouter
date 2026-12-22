# MaxRouter — Arena public UI catalogue snapshot — 2026-12-19

**Evidence source:** anonymous, read-only Chromium review in GitHub Actions run [50467212478](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/50467212478), focused job `155720019177`, artifact `arena-public-ui-f9fbe747e6a9e46bdeb6316408d37a58d240f734`.

**Scope:** Arena public UI only. No account login, prompt entry, model selection, message submission, file upload or app connection. Every inspected surface records `liveChatVerified=false`.

## Mode and Modality menus

| View | Visible Mode choices | Visible Modality choices |
|---|---|---|
| Direct | Chat; Agent | Image; Web Search; Code; Text; Auto |
| Text Direct | Chat; Agent | Image; Web Search; Code; Text; Auto |
| Side-by-Side | Chat; Agent | Image; Web Search; Code; Text; Auto |
| Code | Chat; Agent | Video; Image; Web Search; Code; Text; Auto |
| Agent | Chat; Agent | No separate Modality picker visible |

These are menu choices in the inspected view, not six additional model providers. A visible option does not prove that a particular signed-in account can use that modality or that its completion lifecycle is compatible with this bridge.

## Direct / Text Direct / Side-by-Side model labels

The anonymous public Model menu displayed the same 22 labels on Direct, Text Direct and Side-by-Side:

1. `MaxRouter`
2. `gemini-3.8-flash-high`
3. `gemini-4-hydrogen-high`
4. `kimi-k3.1-pro-max`
5. `mimo-v2.6-pro`
6. `mimo-v2.6-flash`
7. `gpt-6-luna-max`
8. `qwen3.8-27b`
9. `minimax-m3`
10. `Anthropicclaude-haiku-5.5-high`
11. `ergo-1.0`
12. `Tencenthy4-flash`
13. `Thinking Machinesinkling-medium`
14. `gpt-6.1-terra-low`
15. `grok-4.6-medium`
16. `deepseek-v4.1-flash-max`
17. `deepseek-v4.1-flash-high`
18. `Anthropicclaude-sonnet-5-5-high`
19. `kimi-k3`
20. `gpt-6.3-astra-medium`
21. `Metamuse-spark-1.3-xhigh`
22. `Metamuse-ember-max`

Side-by-Side displayed **one shared Model trigger** in this anonymous layout; this snapshot does not establish two independent model selectors or two concurrently configurable model slots.

## Code model labels

The Code view displayed 19 labels:

1. `MaxRouter`
2. `Anthropicclaude-sonnet-5-5-high`
3. `gemini-4-hydrogen-high`
4. `kimi-k3.1-pro-max`
5. `mimo-v2.6-flash`
6. `mimo-v2.6-pro`
7. `Metamuse-spark-1.3-xhigh`
8. `Metamuse-ember-max`
9. `Anthropicclaude-haiku-5.5-high`
10. `qwen3.8-27b`
11. `gemini-3.8-flash-high`
12. `gpt-6-luna-max`
13. `minimax-m3`
14. `ergo-1.0`
15. `Tencenthy4-flash`
16. `Thinking Machinesinkling-medium`
17. `deepseek-v4.1-flash-max`
18. `deepseek-v4.1-flash-high`
19. `gpt-6.3-astra-medium`

Code uses a dialog button whose visible text is `Model` but has no `aria-label`. Direct/Text/SxS use an accessible-name Model trigger. The read-only inspector handles both observed forms, and the Arena-only CI job passed.

## Focused per-surface follow-up — run 50480538915

The later Arena-only review opened the five allowed routes in separate anonymous contexts and recorded each surface independently. Every route returned HTTP 200 on the same origin. It entered no prompt, selected no model and attempted no Send action.

| Surface | Mode menu | Modality menu | Model picker | Interpretation |
|---|---|---|---|---|
| Direct | No visible trigger in this capture | No visible trigger | No visible trigger | All collected controls were hidden in this viewport/session; no model inventory can be claimed for Direct from this run. |
| Text Direct | Opened; Chat and Agent shown | Opened; Image, Web Search, Code, Text and Auto shown | Opened; 22 model choices | Read-only menu catalogue only. |
| Side-by-Side | Opened; Chat and Agent shown | Opened; Image, Web Search, Code, Text and Auto shown | Opened; 22 model choices, one shared trigger | This layout did not expose two independently configurable model pickers in this anonymous capture. |
| Agent | Opened; Chat and Agent shown | No separate trigger | No picker; visible Model button was disabled | No selectable individual model list was exposed. |
| Code | Opened; Chat and Agent shown | Opened; Video, Image, Web Search, Code, Text and Auto shown | Opened; 19 model choices | Read-only menu catalogue only. |

The Text Direct and Side-by-Side choices match the previously recorded 22-label menu. Code matches the previously recorded 19-label menu. The read-only artefact deliberately redacts raw `data-model-id` and `data-value` attributes; these visible labels are not backend IDs. This run does not prove that any listed model can generate a response, call tools, or be selected by an authenticated account.

For every surface, `promptEntered=false`, `modelSelected=false`, `sendAttempted=false` and `liveChatVerified=false`. The run's successful status is limited to anonymous menu inspection.

## Why the earlier snapshot is not merged into the latest list

The earlier focused review, run **50466698271**, captured 32 visible labels on Direct and Side-by-Side, while Text Direct showed 22. Its Direct and Side-by-Side menus included additional labels such as `gemini-4-carbon-high`, `gemini-4-neon-high`, `Anthropicclaude-opus-5.5-high`, `gpt-6.2-astra-max`, `grok-4.7-xhigh`, `mistral-large-4-high` and `MiniMax-M4`. These did not all appear in the later 22-label snapshot.

Do not merge both runs into one current catalogue. The counts and labels changed between snapshots, so the menu is dynamic and likely session/rollout-dependent. The latest report is the most recent recorded snapshot, not a guarantee of current or owner-account availability.

## Agent Mode boundary

The public Agent view exposed the Mode `Agent`, but the latest targeted review found no matching enabled individual Model trigger; an earlier public snapshot displayed a disabled Model button. No individual model list was available. The selected orchestrator is not revealed in the public picker. Do not map Agent Mode to one of the 22 Direct labels or pretend its hidden orchestrator is a selectable model.

Agent Mode is a separate remote workflow with its own workspace and agent controls. It is not the same as a local OpenCode/DSH agent using local project tools.

## Access and safety findings

The initial eight-route anonymous review found:

| Public route | Result |
|---|---|
| Direct | HTTP 200 |
| Text Direct | HTTP 200 |
| Side-by-Side | HTTP 200 |
| Agent | HTTP 200 |
| Code | HTTP 200 |
| Image Direct | HTTP 429 — not retried |
| Video | HTTP 429 — not retried |
| Search Direct | HTTP 429 — not retried |

The focused follow-up revisited only the five routes that had returned HTTP 200. The three HTTP 429 page routes were excluded; their modality names were visible from the Modality menu. No rate-limit, CAPTCHA, login, payment or entitlement gate was bypassed.

## What this snapshot does and does not prove

It proves only that these labels and controls were visible in an anonymous public UI snapshot on **2026-12-19**. It does not prove:
- the underlying backend model identity or a stable API model ID;
- that the account can use any particular model;
- pricing, quota, context length or provider entitlement;
- tool/function calling, image/video generation, web search or reasoning support for any listed model;
- a completed answer, final-answer selector, stop/error lifecycle or same-tab continuation;
- authenticated readiness or installed OpenCode/DSH/Magpie acceptance.

Current state (supersedes this 2026-12-19 snapshot's framing): eight sites are registered. Arena now has a candidate structural driver for Chat+Text/Code that dispatches only when every role/accessible-name locator validates uniquely on the current signed-in page and otherwise fails closed with zero dispatch (`chatMapped=false`, `liveChatVerified=false`); DeepSeek Chat is the registered eighth site (login-gated structural driver, zero modes signed-out). Four sites fail closed with zero models (G4F, AskAI.free, T3 Chat, Infinall). Arena live plugin proof remains UNVERIFIED pending owner manual sign-in, one completed non-sensitive turn, same-tab follow-up/cache and installed-host acceptance. See READINESS.md.


## Owner-local authenticated menu inspection

The anonymous CI snapshot may differ from an owner's account, plan, rollout or current menu. To collect a fresh, account-specific **menu-only** snapshot without exposing credentials, run `npm run inspect:arena` from the repository checkout on a local graphical desktop.

1. A temporary isolated Arena browser opens. If needed, sign in manually inside that browser using Arena's normal visible flow; never type a password or cookie into the terminal.
2. Use `view text`, `view code` or `view side` to navigate to a fixed first-party capture surface (the runbook scope; Image/Video/Search previously returned HTTP 429 and are excluded, and Home/Direct/Agent are not capture surfaces). Each surface may be navigated to once per session; a repeat view command is refused without navigating. If the site returns 429, a challenge or an access error, stop and do not retry or bypass it.
3. Open the desired Mode, Modality or Model menu yourself in the browser, then press Enter in the terminal. The inspector emits only visible menu labels and simple option states.
4. Quit with `q`. The temporary browser profile is deleted on exit; it is not a persistent connection and does not replace the production browser setup.
5. After capturing more than one surface, enter `summary` to print the latest-per-surface model inventory. The output includes each surface's Mode/Modality choices, every observed model picker (including separate pickers if a layout exposes more than one), visible labels, disabled/selected flags, and a deduplicated label index with source surfaces. Enter `clear` to discard the in-memory captures and begin a new comparison.

The inventory uses the latest capture for each surface and menu kind. Truncated model captures are scroll windows and are unioned per picker until their declared total is covered; a newer complete model capture replaces the union, and older complete captures are retained only in capture history. This prevents a model label that disappeared in a later complete snapshot from being presented as currently visible, while a virtualized menu is never called complete from one window. It still records visible UI labels only, not backend model IDs, account entitlements, capabilities, or guaranteed availability.

The focused CI refresh (`[arena-surface-review]`) now opens the five previously HTTP-200 routes directly in fresh anonymous contexts, without first inspecting the landing page: Direct, Text Direct, Side-by-Side, Agent and Code. Each surface is recorded independently; the previously rate-limited Image, Video and Search routes remain excluded until a separately authorized review shows they can be accessed normally. A successful review job still means menu inspection only, never chat acceptance.

The inspector does not click or select menus, send messages, upload files, capture screenshots, read conversation text, inspect cookies/storage/network payloads, or export model IDs/opaque attributes. Review its JSON before sharing it. This is a catalogue/structure diagnostic only, not a verified Arena chat map or generation acceptance. The Agent surface may show Agent Mode without exposing a model picker; that remains a distinct remote workflow and is not converted into a made-up individual model.

For the complete owner capture procedure and evidence bar (Chat + Text, Chat + Code, Side-by-Side; L0–L5; `MaxRouter` label proof; stop rules; evidence to send and never send), see [ARENA-RUNBOOK.md](ARENA-RUNBOOK.md). That runbook also records why arena2api-style token harvesting, cookie forwarding and direct internal-API use are rejected under the browser-UI-only policy. `liveChatVerified` remains `false`.
