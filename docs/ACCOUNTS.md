# MaxRouter — multiple accounts per site

Each site can hold several accounts. **One account is one isolated
browser profile on one site**: its own sign-in (or guest session), its
own discovered models, its own conversations and its own model-test
claims. Accounts never share cookies, tabs, catalogue results or
L0–L5 claims, and there is no automatic rotation, retry or failover
between accounts — a turn always goes to the account you selected, or
fails precisely.

> Status: the doctor/status readiness projection, host/MCP naming and
> the management copy in this guide are implemented
> (`src/doctor.mjs`: `accountReadiness`, `accountsReadiness`,
> `hostAccountNaming`, `accountManagementCopy`). The registry is now
> wired into the MCP/harness surface (`src/browser/host-accounts.mjs`,
> `src/browser/harness.mjs`, `src/browser/mcp.mjs`): the MCP entry
> migrates the legacy connections map into the registry in place at
> startup, every site-scoped tool takes the optional `account`
> selector (omitted = the active account, resolved explicitly before
> routing), `maxrouter_sites`/`maxrouter_status` return the
> `accounts` list, model IDs on this surface are account-scoped
> `ui3-…` (an unscoped `ui2-…` ID is refused as a selection), and
> each turn/discovery runs on the selected account's isolated
"> profile under a lease, and that lease is wired into the
> one-browser runtime gate (a bounded profile work lease held from
> account resolution until the call ends), so an account switch,
> window eviction or idle close cannot close the window under
> live work — including pre-queue catalogue/account resolution.
> Account-bound host provider entries also
> exist (`accountSitePlugins` in `index.mjs`: one entry per enabled
> account, bound to that account's profile and `ui3-…` identities).
> Still integration work, exactly: connecting a named account
> through a host authorize flow (a bound entry's authorize refuses
> with `BROWSER_ACCOUNT_CONNECT_UNSUPPORTED` instead of creating an
> unregistered profile), the add/rename/disable/enable/remove
> management actions in hosts, registering the per-account entries
> in the production OpenCode/Magpie faces (they still register the
> seven legacy site entries), per-account DeepSeek Harness routes,
> live registry reload in a running host (restart picks up registry
> changes), `needs-sign-in` state detection (a connected profile
> whose website session expired surfaces at discovery/dispatch),
> per-account filtering of unattributed checkpoint aggregates. Until a host
> shows the account actions below, that host still uses Account 1
> only. Nothing here changes any site's map or `liveChatVerified`
> flag: five sites still fail closed without a reviewed map, on every
> account. Owner tool opt-ins may name a `ui3-…` identity exactly
> (a legacy `ui2-…` opt-in never carries across accounts, and a
> `ui3-…` opt-in enables only that account's entry).

## Labels, not identities

Every account has a short **label** you choose (for example `Work` or
`Personal`, at most 40 characters) and a stable machine **account
ID** assigned by MaxRouter. The label is display text only:

- Doctor, status and host model lists name the label so you can tell
  accounts apart.
- The account ID — never the label, never an email address, never a
  cookie value, never the browser profile UUID — is what hosts and
  MCP use to select an account.
- Do not use an email address as a label. An email-, cookie- or
  URL-shaped label is refused and shown as `Account N` instead of
  being echoed into doctor/status output.
- Labels should be unique per site so lists stay unambiguous.
  Renaming changes only the label; the sign-in, models, conversations
  and account selector stay exactly as they are.

## Migration: your existing connection becomes Account 1

If you already connected a site before multi-account support, that
connection becomes **Account 1** in place:

- Same isolated browser profile, same sign-in — no re-login, no cookie
  re-entry, nothing copied or moved.
- Same host provider route (`maxrouter-<site>`, legacy alias
  `multiverse-<site>`) and the same MCP behaviour (omit the `account`
  argument), so existing host configuration and conversations keep
  working unchanged. Model IDs on the MCP surface become
  account-scoped `ui3-…` IDs: refresh models once and select the
  listed `ui3-…` ID; the old `ui2-…` ID is migration/diagnostic data
  only and is refused as a selection.
- You may rename Account 1 to a label you recognise; its route and
  default status do not change.

Offline `doctor` reads no connections, so it names only the migrated
default account (`account Account 1`, state `unknown`) and never
invents a connection state. Host/status views list every account with
its real state.

## Adding an account

Choose **Add account** on the site, give it a label, then connect it
with the same two methods as any site connection:

1. **Connect website** — a new isolated browser profile opens. Guest
   where the site permits it; otherwise sign in yourself on the
   website (including its Google button where offered). The plugin
   never asks for or automates your password.
2. **Paste own-site cookies** — the masked prompt (or nonce-protected
   local helper) accepts cookies for that one site only, applied to
   the new account's fresh profile. Never paste a cookie into chat,
   config, an issue or a commit.

The new account starts empty: no models are advertised for it until
its own profile discovers them, and no model-test tier is inherited
from another account. For a site without a reviewed chat map, adding
an account is step 1 only (session first, chat map pending) exactly
as for Account 1.

## Per-account readiness and the exact next step

Status and doctor report readiness **per account**: the account
label, its state, the exact model's proven tier (or `untested`),
whether `tool_call` is advertised and why, the site map state, and
exactly one next step. Account state outranks tier and map state:

| Account state | Meaning | Exact next step |
|---|---|---|
| `connected` | Profile connected (guest or signed-in) | The model/map next step for that account (discover the exact model, run the named model test, or complete the reviewed map) |
| `not-connected` | Label exists, no profile connected yet | Connect this account: **Connect website**, or **Paste own-site cookies** through the masked prompt |
| `needs-sign-in` | The website session expired or was signed out | Sign in again in this account's isolated browser window, or paste own-site cookies through the masked prompt; other accounts are not affected |
| `disabled` | You disabled the account | Enable the account; its existing sign-in is kept, so no new login is needed |
| `unknown` | Offline view (doctor) that reads no connections | Check status in your host for the real state |

A disabled, not-connected or needs-sign-in account advertises no
models and no `tool_call`, even if a model earned L4 on that account
earlier or another account is fully ready. `tool_call` still follows
only a validated, unexpired L4+ claim (or explicit owner opt-in) for
the exact model identity **on that account**.

## Rename, disable, enable, remove

- **Rename** — changes only the label shown in your host, doctor and
  status. Nothing else moves.
- **Disable** — hides the account's models from hosts and stops
  discovery and chat for it. The profile and sign-in stay on this
  machine, so **Enable** needs no new login (if the website session
  has since expired, status names signing in again as the next
  step). Other accounts keep working.
- **Remove** — disconnects the account. You choose explicitly
  whether its local isolated browser profile (including its saved
  sign-in on this machine) is deleted or kept; nothing is deleted
  without that choice, and a kept profile is never silently reused
  by a new account. Removal does **not** delete your website account
  or your website history, and it does not affect your other
  accounts. The **active** account (below) cannot be removed: make
  another account active first. Conversations using the removed
  account stop working.

## Host and MCP naming

Hosts show one provider entry per enabled account:

| Account | Provider route | Display name | MCP selector |
|---|---|---|---|
| Account 1 (slot 1, migrated) | `maxrouter-<site>` (legacy alias `multiverse-<site>`) | `MaxRouter · <Site> · <Label>` | omit `account` while it is active, else `account: "<accountId>"` |
| Later accounts | `maxrouter-<site>--<accountId>` | `MaxRouter · <Site> · <Label>` | `account: "<accountId>"`, or omit while it is active |

One enabled account per site is the **active** account: initially the
migrated Account 1. Making another account active changes only the
default selection; disabling the active account promotes the
lowest-slot enabled account (or none, if no enabled account remains),
and enabling an account never steals active status from another. A
site holds at most five accounts.

MCP tool names do not change per account. The same
`maxrouter_sites` / `maxrouter_models` / `maxrouter_chat` /
`maxrouter_status` / `maxrouter_model_test` /
`maxrouter_close_conversation` tools (and their `multiverse_*`
aliases) take an optional `account` argument holding the stable
account ID; omitting it selects the active account (Account 1 until
you change it), so existing MCP calls are unchanged. Internally the
omitted selector is resolved to that account explicitly before any
routing decision — selection is never guessed. `maxrouter_sites` and
`maxrouter_status` return an `accounts` list — account ID, label,
slot, enabled/active flags, state and that account's readiness — and
never an email address, cookie value or profile UUID. Model identity
is account-scoped (`ui3-…`): the same model row on two accounts is
two separate identities with separate claims and conversations, and
an unscoped legacy `ui2-…` ID is migration/diagnostic data only,
never a selection.

Conversation identity includes the account: a conversation ID from
one account is never continued, cached or replayed on another, and an
uncertain turn stays uncertain on its own account instead of being
resent through a different one.

## Privacy rules that do not change

- Cookies and tokens stay inside each account's isolated local
  browser profile; they are never stored in host config or logs,
  never exported and never sent off your machine.
- Doctor/status/host output contains labels and account IDs only —
  no email addresses, cookie values, profile UUIDs or paths.
- Never bypass a CAPTCHA, quota or sign-in requirement by switching
  accounts; MaxRouter never rotates accounts automatically.
