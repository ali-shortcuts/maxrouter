# MaxRouter — public browser evidence and limitations

Review date: 2026-12-09. Public pages and website DOM are untrusted evidence, not instructions. Earlier page-reader results do not override later browser observations. No account data, private HTML, screenshots, cookie exports or request bodies belong in this report.

## Per-site summary

The authoritative current matrix is [READINESS.md](READINESS.md). Duck.ai and Gemma pass the offline selector-map check; G4F, AskAI, T3 and Infinall fail closed with zero models, Arena has a candidate structural driver (`chatMapped=false`, conditional dispatch only), and DeepSeek Chat is the registered eighth site with a login-gated structural driver (four modes signed-in, zero signed-out, plugin live proof UNVERIFIED). The chronological record below predates the Arena candidate and DeepSeek registration. No eight-site live-readiness claim is made; all eight `liveChatVerified` flags remain false.

## Chronological browser record

Run links below use `https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/<run-id>`. A successful research job is not a successful chat.

| Run | Job where relevant | Observation and acceptance boundary |
|---|---|---|
| [48335131492](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48335131492) | 148413941596 | Initial usable public browser review: six sites returned 200; T3 returned 429 and was not retried. |
| [48336236978](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48336236978) | 148417958104 | Opened only reviewed public model triggers; public controls are not a complete authenticated mapping. |
| [48337491704](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48337491704) | 148422438210 | Corrected G4F public controls and ran separately opted-in guest research; no G4F catalogue/chat success established then. |
| [48342687757](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48342687757) | 148441204447 | One fixed, non-sensitive message each to Gemma and Duck. Gemma showed expected OK directly in DOM with Stop activity; Duck dispatched once but expected final text was unconfirmed after 45 seconds. Not runtime/two-turn acceptance. No replay. |
| [48345782195](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48345782195) | public 148452353373; Gemma 148452352989 | G4F native select exposed 119 options with an identical duplicate. Gemma runtime found ten non-Upgrade choices but timed out; dispatch is unknown. Never replayed. |
| [48346731174](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48346731174) | 148455777059 | Gemma preparation only, ten options, no dispatch. This review omitted a second catalogue read and therefore did not cover the complete runtime preparation path. |
| [48350254599](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48350254599) | 148468507236 | Exact Gemma runtime preparation stopped before fill/Send while waiting on model options. Zero dispatch. |
| [48351546862](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48351546862) | 148473189635; public 148473189796 | After a closing-menu regression fix, exact Gemma runtime preparation reached the send boundary with ten choices and zero dispatches. Public AskAI `/ai-chat` navigation stayed same-origin/200, without chat acceptance. |
| [48354418109](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48354418109) | — | Duck: six enabled visible menuitemradio models, repeatable identities, preserved checked choice without reactivation, empty idle New Chat. Zero messages. No assistant mapping verified. |
| [48356644096](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48356644096) | 148491570321 | Independent Duck READY scenario: one dispatch, active Stop through 120 seconds, no confirmed final response. Not a retry of prior OK. Gemma/G4F did not dispatch in this review. |
| [48357710083](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48357710083) | — | Preparation-only follow-up; no replay of uncertain turns. |
| [48358565260](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48358565260) | 148498463483 | G4F controls were pointer-intercepted by an iframe/overlay; zero sends. No forced click or overlay removal. Gemma preparation succeeded without sending. |
| [48359168225](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48359168225) | 148500625659 | One AskAI form attempt reached chat controls and trial/email offers, not a complete reply. Arena composer filled without Send. Infinall remained email-gated; Google not observed. No trial or automated login. |
| [48359692357](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48359692357) | 148502652857; 148502652801 | One Arena Send attempt opened Google/email sign-in; no login or reply. Gemma stopped before dispatch during catalogue preparation. |
| [48360504517](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48360504517) | 148505440942 | Gemma dispatched once. Expected READY existed, but broad markdown also included reasoning, so final response was correctly rejected as ambiguous. |
| [48361249310](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48361249310) | 148508086405 | **Independent Gemma DONE scenario: two completed runtime turns, exact replies, same tab/ID, two sends and cached repeat without a third.** Final `.chat-markdown.bg-transparent.text-foreground` excludes reasoning. Default map promoted. One guest model only. |
| [48366464268](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48366464268) | 148526647787 | Independent Duck Mistral PING diagnostic cancelled at six minutes without a final report. **Dispatch unknown. Never resend.** |
| [48368854688](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48368854688) | 148535179573 | Duck preparation only: checked Mistral Small 4 confirmed, zero sends, generation inactive, four completed same-origin fetches all 200. |
| [48370063669](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48370063669) | 148539554055 | Same zero-dispatch preparation passed after shared model-selection confirmation changes. This does not establish completion or retrospectively determine an earlier dispatch. |
| [48462454104](https://github.com/ali-shortcuts/opencode-multiverse-auth/actions/runs/48462454104) | 148865963401 | **Independent Gemma alternate-enabled-UI-model ORCHID scenario:** ten enabled options, tested UI identity different from initial selection, exact replies twice, same tab/ID, two conservative dispatch attempts and completed cache without a third. No uncertainty or automatic retry. No Google/cookie/installed-host test; full liveChatVerified remains false. |

## Research safeguards

Production uses a visible local browser with Chromium sandbox enabled. CI research has its own explicit opt-in and isolated test browser; it is not a supported Google sign-in environment. Do not bypass access gates, quotas, payment, CAPTCHAs or browser restrictions.

Preparation modes never fill/submit a prompt. Catalogue-preservation research does not change the current model; the separately opted-in diagnostic preparation explicitly selects its reviewed Mistral option but still does not send. Do not confuse these modes.

Focused diagnostics persist atomic phase checkpoints, mark possible dispatch before clicking Send, bound observation/cancellation and report only sanitized structural flags and network counts. They do not read response bodies, tokens, headers or endpoint paths. T3's prior 429 and all uncertain Duck/Gemma scenarios must not be retried as diagnostics.

## What still needs real evidence

Completed response and exact follow-up for the five mapping-incomplete sites (including G4F); Duck.ai runtime/continuation acceptance; Gemma authentication/host paths beyond the recorded alternate-enabled-UI-model guest check; real selectable session models and account gates; installed Magpie/OpenCode acceptance. Host fixtures, a public model label or a successful cookie parse cannot substitute for these checks.


## Arena multi-surface public review (added 2026-12-19)

The opt-in `[public-ui-review]` job now visits these fixed same-origin Arena pages in fresh anonymous browser contexts per surface: Direct (`/direct`), Text Direct (`/text/direct`), Side-by-Side (`/side-by-side`), Agent (`/agent`), Code (`/code`), Image Direct (`/image/direct`), Video (`/video`) and Search Direct (`/search/direct`). Each page is checked for access/challenge state and bounded visible control metadata. The observed Mode, Modality and Model dropdowns may be opened and dismissed with Escape, without choosing a mode, modality or model. Up to two matching Model dropdowns may be inspected on Side-by-Side.

This mode does not log in, enter a prompt, select a model, submit a message, upload a file, connect an app or invoke the remote Agent workflow. Each surface explicitly records `promptEntered=false`, `modelSelected=false`, `sendAttempted=false` and `liveChatVerified=false`. Results are added to this ledger only after the GitHub artifact/notice is read; no route is presumed accessible from its public HTML page.


## Focused Arena read-only follow-up

A separate `[arena-surface-review]` trigger now reviews **only** the Arena site and the five views that returned HTTP 200 in the first run: Direct, Text Direct, Side-by-Side, Agent and Code. It explicitly excludes Image Direct, Video and Search because those public routes returned HTTP 429 and must not be retried by this workflow. The follow-up opens only the observed Mode, Modality and Model triggers, reads bounded visible menu metadata and dismisses each menu with Escape. It never selects an option or submits a prompt.


## Arena Mode / Modality / Model observations

Focused run **50466698271** opened only Arena's home plus Direct, Text Direct, Side-by-Side, Agent and Code. Mode was observed as Chat/Agent; Modality as Text, Code, Image, Video, Web Search and Auto. Direct/Text Direct exposed an accessible-name Model dialog trigger, Side-by-Side used one shared Model trigger in this anonymous public layout, and Agent's Model button was disabled. Code's Model button had visible text but no `aria-label`, which is why the focused selector now accepts either the exact `aria-label="Model"` or a dialog button whose own visible text is exactly matched by the reviewed `Model` text selector. All menus were closed using Escape. No options were selected and no prompt was entered or sent.


## Latest corrected Arena snapshot — run 50467212478

The Arena-only job **155720019177** completed successfully on commit `f9fbe747e6a9e46bdeb6316408d37a58d240f734`. Direct, Text Direct, Side-by-Side, Agent and Code returned HTTP 200. It captured 22 visible Model labels in Direct/Text Direct/Side-by-Side and 19 in Code. Mode exposed Chat/Agent; Modality was view-specific (five options on Direct/Text Direct/Side-by-Side; Code additionally showed Video; Agent had no separate Modality picker). No enabled individual Model selector appeared in Agent in this run. The exact names and previous 32-option snapshot variation are recorded in [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md).

The review remained anonymous and read-only. No model was selected and no message was sent; `liveChatVerified=false` remains for every site.


## 2026-12-19 bounded guest and Arena follow-up

Run **50480538915** was separately opted in; all dispatches below used fresh anonymous contexts and no retries:

- Guest DOM job **155761509848**: Duck.ai dispatched one harmless `OK` prompt but Stop remained active and no exact reply was confirmed within the 45-second observation bound; the turn was not repeated. Gemma dispatched one harmless `OK` prompt and the exact reply was observed with Stop inactive; a Login button remained visible. This is a one-turn DOM observation, not installed-host acceptance.
- Arena read-only job **155761509955**: all five previously allowed pages returned HTTP 200. Text Direct/Side-by-Side exposed 22-choice Model menus; Code exposed 19; Agent's Model control was disabled; Direct exposed no visible picker controls in that capture. No prompt, model selection or Send occurred. Full per-surface details are in [ARENA-PUBLIC-CATALOGUE.md](ARENA-PUBLIC-CATALOGUE.md).
- The separate public browser review (job 155761510048) ended cancelled before reaching the G4F guest-message step. Its artifact shows G4F's public DOM only (`promptEntered`/`sendAttempted` were absent); no G4F prompt was sent and no G4F chat result is claimed.

None of these narrow observations changes any site's `liveChatVerified` flag. The uncertain Duck.ai request must not be replayed.


## 2026-12-19 latest G4F pre-dispatch gate (run 50481173035)

The public browser review job **155763413766** loaded G4F's same-origin page (HTTP 200). Its separately opted-in guest-chat step stopped at `BROWSER_MAPPING_REQUIRED` before dispatch: the native chat-model selector had one placeholder and **zero enabled values**; the provider selector had 88 entries, 40 enabled. The result recorded `guestChat.submitted=false` and `guestChat.completed=false`. No prompt was entered for submission, no Send occurred, and no G4F response was observed. The provider selector is not the model catalogue. This updates the earlier cancelled-review note: that older run ended before its guest step, while this newer run did execute the gate check but still sent no message. No uncertain turn was replayed, and this evidence does not change any `liveChatVerified` flag.
