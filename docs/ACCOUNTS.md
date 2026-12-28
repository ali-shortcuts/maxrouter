# MaxRouter — multiple accounts per site

Each site can hold several accounts. **One account is one isolated
browser profile on one site**: its own sign-in (or guest session), its
own discovered models, its own conversations and its own model-test
claims. Accounts never share cookies, tabs, catalogue results or
L0–L5 claims, and there is no automatic rotation, retry or failover
between accounts — a turn always goes to the account you selected, or
fails precisely.

> Status (carried into 0.8; first shipped in v0.3): accounts 2–5 are activatable end to end on the
> OpenCode 2.x, MCP/harness and DeepSeek Harness surfaces. The
> registry is wired into the MCP/harness surface
> (`src/browser/host-accounts.mjs`, `src/browser/harness.mjs`,
> `src/browser/mcp.mjs`): the MCP entry migrates the legacy
> connections map into the registry in place at startup, every
> site-scoped tool takes the optional `account` selector (omitted =
> the active account, resolved explicitly before routing),
> `maxrouter_sites`/`maxrouter_status` return the `accounts` list,
> model IDs on this surface are account-scoped `ui3-…` (an unscoped
> `ui2-…` ID is refused as a selection), and each turn/discovery
> runs on the selected account's isolated profile under a lease
> wired into the one-browser runtime gate, so an account switch,
> window eviction or idle close cannot close the window under live
> work. Account-bound host provider entries exist
> (`accountSitePlugins` in `index.mjs`): OpenCode 2.x setup
> registers the slot>=2 entries beside the legacy entries (slot 1
> keeps its shipped site-id route and `ui2-…` identities while it
> is enabled; once a registry exists, a disabled, removed or
> never-created slot 1 registers no legacy entry for that site, so
> its profile cannot be reached through the legacy route — a
> legacy-only install with no registry file is unchanged, and a
> corrupt registry still leaves the legacy entries registered while
> per-account entries fail closed), and
> DeepSeek Harness accepts per-account
> `maxrouter-<site>--<accountId>` provider routes over the shared
> multi-account harness. **Both authorize methods on a bound entry
> connect that named account**: Connect website (manual sign-in,
> including the website's own Google button where offered) and
> Paste own-site cookies run bound to the account's registered
> isolated profile — no fresh unregistered profile, no copying
> from another account, a cancelled/failed connect never deletes
> the registered profile, and the minted credential names the
> account so another account's credential never serves the entry.
> **Management is implemented** in the CLI (`maxrouter accounts
> list|add|rename|enable|disable|set-active|remove`,
> `maxrouter connect <site> --account <slot> [--google|--cookies]`)
> and MCP (`maxrouter_accounts` with
> list/add/rename/enable/disable/set-active/remove/connect;
> connect returns the exact CLI/host next step instead of launching
> an interactive sign-in or accepting a cookie through MCP).
> Adding an account on a legacy-only install migrates Account 1 in
> place first **when the legacy connection is in the harness
> connections map**; a sixth account is refused. Exact limitation
> (live Magpie retest, 2026-12-21): a legacy connection held only
> as a Magpie host credential is not visible to the CLI, so
> `accounts add` could not migrate it and the new account took
> slot 1 as not-connected while the legacy entry kept working with
> its models — connect the slot explicitly or migrate via the
> MCP/harness surface, which reads the connections map. Likewise,
> disabling a slot takes effect in plugin entries on host restart,
> but a host gateway may keep listing the disabled slot's cached
> models until restart (observed: 26 listed incl. the disabled
> slot's 10); that stale exposure is host cache, not a plugin
> registration, and a restart clears it. Changes made through
> the running MCP harness apply immediately; changes made by
> another process (CLI) appear on host restart/provider reload —
> there is no live cross-process registry reload. Magpie
> gets per-account entries through 32 predeclared slot exports
> (eight sites x slots 2–5, e.g. `GemmaAccount2Plugin`): export
> names are static, values are computed from the registry when the
> host calls them, an absent/disabled slot returns empty hooks so
> no fake provider or sign-in registers, and a present slot binds
> that account's profile, `ui3-…` identities and bound authorize.
> Still not wired, exactly: `needs-sign-in` state detection (a connected profile whose
> website session expired surfaces at discovery/dispatch), and
> per-account filtering of unattributed checkpoint aggregates.
> Nothing here changes any site's map or `liveChatVerified` flag:
> six sites still fail closed without a reviewed map, on every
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

Add the account from the CLI or MCP, give it a label, then connect
it with the same two methods as any site connection:

```sh
maxrouter accounts add gemma --label Work
maxrouter accounts list gemma
maxrouter connect gemma --account 2            # Connect website
maxrouter connect gemma --account 2 --google   # manual Google, only if offered
maxrouter connect gemma --account 2 --cookies  # own-site cookie JSON file
```

CLI output shows slot, label and state only — never an email,
cookie, profile path or any UUID; CLI accounts are selected by
slot, while hosts/MCP use the stable account ID. MCP equivalents:
`maxrouter_accounts` with `action: "add"` / `"list"` / `"connect"`
(connect returns the exact command/host step; it launches nothing
and accepts no cookie). After adding, restart your host (or reload
providers) so the new per-account entry appears; then either
connect from the CLI above or choose the account's own entry
(`MaxRouter · <Site> · <Label>`) in the host and use its two
methods:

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
| `needs-sign-in` | The website session expired or was signed out | Sign in again in this account's isolated browser window (cookie paste is fresh-profile-only and refuses with `BROWSER_ACCOUNT_PROFILE_NOT_FRESH` once a profile exists); other accounts are not affected |
| `disabled` | You disabled the account | Enable the account; its existing sign-in is kept, so no new login is needed |
| `unknown` | Offline view (doctor) that reads no connections | Check status in your host for the real state |

A disabled, not-connected or needs-sign-in account advertises no
models and no `tool_call`, even if a model earned L4 on that account
earlier or another account is fully ready. `tool_call` still follows
only a validated, unexpired L4+ claim (or explicit owner opt-in) for
the exact model identity **on that account**.

## Rename, disable, enable, remove

```sh
maxrouter accounts rename gemma 2 Personal
maxrouter accounts disable gemma 2
maxrouter accounts enable gemma 2
maxrouter accounts set-active gemma 2
maxrouter accounts remove gemma 2 --confirm --keep-profile
maxrouter accounts remove gemma 2 --confirm --delete-profile
```

The same actions exist over MCP (`maxrouter_accounts` actions
`rename`/`disable`/`enable`/`set-active`/`remove`, selecting by
stable account ID). Removal always requires explicit confirmation
plus an explicit keep/delete profile choice; a profile is deleted
only with `--delete-profile` / `profileDisposition: "delete"`.
The active account and an account with live work cannot be
removed (`ACCOUNT_IN_USE`). Once a removal begins, no new work can
start on that account (`ACCOUNT_REMOVED`), even from a host
snapshot taken before the removal; a removal cancelled while
queued or before it commits deletes nothing and reports
`ACCOUNT_OPERATION_ABORTED`, never success.

- **Rename** — changes only the label shown in your host, doctor and
  status. Nothing else moves.
- **Disable** — hides the account's models from hosts and stops
  discovery and chat for it. Disabling slot 1 also unregisters the
  legacy provider entry on host restart (the disabled account's
  profile is not reachable through the legacy route); enabling it
  again and restarting brings the entry back. The profile and sign-in stay on this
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
  account stop working. Removing slot 1 likewise unregisters the
  legacy provider entry on host restart; add a new slot 1 account
  (`maxrouter accounts add <site>`) and restart to get an entry for
  that site back.

## Host and MCP naming

Hosts show one provider entry per enabled account:

| Account | Provider route | Display name | MCP selector |
|---|---|---|---|
| Account 1 (slot 1, migrated) | `maxrouter-<site>` (legacy alias `multiverse-<site>`) | `MaxRouter · <Site> · <Label>` | omit `account` while it is active, else `account: "<accountId>"` |
| Later accounts | `maxrouter-<site>--<accountId>` | `MaxRouter · <Site> · <Label>` | `account: "<accountId>"`, or omit while it is active |

On Magpie the later-account entries come from the
predeclared slot exports (`<Site>Account<2-5>Plugin`); restart
Magpie after adding/enabling an account so it calls them again.
OpenCode 1.x registers none of these named exports (installed
1.19.6 checked; the 1.x shim is not shipped) — per-account provider
entries exist in Magpie and OpenCode 2.x (`./server`) only.

One enabled account per site is the **active** account: initially the
migrated Account 1. Making another account active changes only the
default selection; disabling the active account promotes the
lowest-slot enabled account (or none, if no enabled account remains),
and enabling an account never steals active status from another. A
site holds at most five accounts.

MCP tool names do not change per account. The same
`maxrouter_sites` / `maxrouter_models` / `maxrouter_chat` /
`maxrouter_status` / `maxrouter_model_test` /
`maxrouter_close_conversation` tools take an optional `account` argument, and
`maxrouter_accounts` manages the
accounts themselves holding the stable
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
