# OSS browser-agent / test-harness research — adopt / reject

Date: 2026-12-20. Scope: legitimate open-source patterns that make
MaxRouter's live testing stronger. Nothing here authorizes bypassing a
site gate, solving a CAPTCHA, stealth/fingerprint spoofing, proxy
rotation, cookie/token forwarding, an Arena API replayer, or any
transport escape hatch. Project policy in `AGENTS.md` wins over every
pattern below.

## What already existed (do not rebuild)

- Real-Chromium synthetic fixtures (`test/browser/ui.node.mjs` and
  siblings): route-fulfilled pages, all other requests aborted,
  dispatch counting, fail-closed assertions.
- Installed-host contract acceptance with a scripted double in a
  throwaway copy (`scripts/opencode-acceptance.mjs`), offline DSH
  overlay checks with honest SKIP (`scripts/dsh-acceptance.mjs`), and
  the L0–L5 evidence-bound model-test protocol
  (`src/browser/model-tests.mjs`).

The gap was not another fixture page. It was a single deterministic
scenario registry + episode/report layer that (a) names the fault
matrix and its exact dispatch expectation, (b) separates simulator,
installed-host-double, live-site, and live-host evidence mechanically,
and (c) makes a simulator result structurally unable to claim live
proof. That is `test/simulator/simulator.mjs` (test-only, not shipped
in the package), driven through the real `sendChat`/`assertReady` by
`test/browser/simulator.node.mjs`.

## Adopted

| Source | Pattern adopted | Where |
|---|---|---|
| Playwright MCP (Microsoft, Apache-2.0) | Accessibility-tree snapshot as the structural observation, addressed by role/state instead of pixels | `redactAriaSnapshot()`: role/state kept, accessible names hashed, refs dropped, so snapshots are comparable without leaking page/chat text |
| BrowserGym / WebArena (ServiceNow, Apache-2.0) | Gym-style episode: registry of tasks, `reset(seed)` determinism, bounded `step()` budget, validation separate from the agent | `SIMULATOR_SCENARIOS`, `seededOrder()`, `createEpisode()` with an action allowlist |
| Stagehand (Browserbase, MIT) | Observe-before-act separation: look first, act second, keep deterministic code in charge | Episode actions split `observe` from `click-send`; selector drift is a recorded fault (`model-drift`, `duplicate-composer`), never auto-healed |
| browser-use (MIT) | Replayable run history and sensitive-data placeholders | Episode history is hash-only (action type + payload hash); no prompt, answer, snapshot, or secret is stored |
| Playwright Test (Microsoft, Apache-2.0) | `page.route` fulfil/abort fault injection; fresh context per test | Simulator node tests fulfil only the synthetic page (including HTTP 403/429 gates) and abort everything else |
| Skyvern (AGPL-3.0) | Planner/actor/validator separation as an idea | Scenario expectation (validator) is declared in the registry before the driver (actor) runs; dispatch count is asserted independently |
| OpenCode / DSH / Magpie host contracts (already in-tree) | Host double in a throwaway copy; SKIP is never PASS | `classifyEvidence("installed-host-double")` can prove host contract, never a live site; report counts SKIP separately |

## Rejected, with reasons

| Source / feature | Why rejected |
|---|---|
| Playwright MCP `browser_evaluate` / `browser_run_code_unsafe`, persistent shared profile | Arbitrary code execution and a login-carrying shared profile violate MaxRouter's isolated-profile, reviewed-selector policy. The simulator action allowlist rejects `evaluate` outright. |
| browser-use raw-CDP REPL agent, existing-profile/remote-CDP attach | Model-written code with no sandbox and attaching to the user's everyday browser are the opposite of the isolated visible-browser model. |
| Stagehand autonomous self-healing `act()` and server-side action cache | A layout change must fail closed and get a reviewed selector update; silently re-resolving a selector on a live chat site can click the wrong control or model. |
| Skyvern / Browserbase cloud: CAPTCHA solving, anti-bot/stealth, residential proxies, 2FA automation | Explicitly forbidden by project policy and by the owner. A challenge is inconclusive evidence and a human step, never a route around. |
| Playwright `storageState` reuse and HAR record/replay of a real site | Both persist/export cookies and traffic. Policy forbids committing or exporting storage state, HAR, traces, or account data. Synthetic route fulfilment gives the same determinism with no real session. |
| WebArena/BrowserGym self-hosted site clones as "live" evidence | A clone proves the harness, not Duck.ai/Gemma/Arena. That distinction is exactly what `provenance` + `liveProof: false` enforces. |
| Any arena2api-style API replayer, token/cookie forwarding, quota failover | Forbidden transport escape hatches; not researched as options. |

## Simulator vs live proof (the contract)

1. `simulator` / `fixture` evidence proves driver logic against a
   synthetic DOM: exactly-one dispatch, zero dispatch before a gate,
   precise fail-closed codes, no replay of an uncertain turn.
2. `installed-host-double` evidence proves a real Magpie/OpenCode/DSH
   host contract against a scripted double. It proves no website.
3. Only `live-site` / `live-host` evidence — the real visible browser,
   the real site, manual sign-in where offered, one deliberate
   dispatch, no retry — can support an L2+ claim or
   `liveChatVerified`, and only for the exact identity proven.
4. `buildSimulatorReport()` hard-codes `liveProof: false` and
   `liveChatVerified: false`; `assertSimulatorCannotClaimLive()`
   throws if a simulator report is edited to claim otherwise.
   `validateScenario()` rejects stealth/CAPTCHA/cookie/token/
   storageState/HAR/proxy fields and any expectation above one
   dispatch.

## Run it

```sh
bun test test/browser/simulator.test.mjs
node scripts/simulator-report.mjs --seed 42
MULTIVERSE_TEST_CHROMIUM=<chrome> node --test test/browser/simulator.node.mjs
# Root VMs only, additionally: MULTIVERSE_TEST_NO_SANDBOX=1
```

## Sources

- Playwright MCP: https://agentscamp.com/tools/playwright-mcp and
  https://www.simular.ai/articles/playwright-mcp
- browser-use: https://dalao.ai/p/browser-use and
  https://www.codeworlds.com/en/collections/browser-use
- Stagehand: https://www.browserbase.com/stagehand and
  https://agentscamp.com/tools/stagehand
- Playwright mocking/HAR/storageState:
  https://playwright.dev/python/docs/mock
- BrowserGym: https://aiwiki.ai/wiki/browsergym and
  https://www.evalbox.dev/articles/what-is-browsergym/
- Skyvern: https://topreviewed.ai/products/skyvern
- OpenCode plugin hooks: https://learnopencode.com/en/5-advanced/12b-plugins-advanced
