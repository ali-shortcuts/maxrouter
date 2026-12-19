# Arena public UI catalogue snapshot — 2026-12-19

**Evidence source:** anonymous, read-only Chromium review in GitHub Actions run [50467212478](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/50467212478), focused job `155720019177`, artifact `arena-public-ui-f9fbe747e6a9e46bdeb6316408d37a58d240f734`.

**Scope:** Arena public UI only. No account login, prompt entry, model selection, message submission, file upload or app connection. Every inspected surface records `liveChatVerified=false`.

## Mode and Modality menus

| Menu | Visible choices |
|---|---|
| Mode | Chat; Agent |
| Modality | Text; Code; Image; Video; Web Search; Auto |

The Modality choices describe Arena work modes/capabilities; they are **not** six additional model providers.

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

## Agent Mode boundary

The public Agent view exposed Mode `Agent`, but its Model button was disabled and no individual model list was available. The selected orchestrator is not revealed in the public picker. Do not map Agent Mode to one of the 22 Direct labels or pretend its hidden orchestrator is a selectable model.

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

The seven-site browser integration remains fail-closed. Arena is still **not chat-ready** until a permitted authenticated map, one completed non-sensitive turn, same-tab follow-up/cache and installed-host acceptance are separately verified.
