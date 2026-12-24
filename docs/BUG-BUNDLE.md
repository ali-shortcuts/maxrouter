# MaxRouter — one-command bug bundle

When something goes wrong, run one command and send one file:

```sh
node bin/maxrouter.mjs bugs bundle
# or, when maxrouter is on PATH:
maxrouter bugs bundle
```

No Node and no clone folder (Magpie-only install)? Ask the host or
agent to call the `maxrouter_bug_bundle` MCP tool instead: it writes
the same file into the one bug-monitor folder
(`~/.local/share/maxrouter/bug-monitor/`, Windows
`%USERPROFILE%\.local\share\maxrouter\bug-monitor\`; old
`browser/diagnostics/` and legacy diagnostics folders migrate there
first and are deleted) and returns the exact path to send. Doctor's
`profile-root` check also names the active root and that folder.

This writes `maxrouter-bug-bundle.json` next to the bug-monitor
files (see [DIAGNOSTICS.md](DIAGNOSTICS.md)) and prints the exact
path plus the next step in plain English: **send only this
one file**. Nothing is uploaded automatically.

Options:

```sh
maxrouter bugs bundle --json              # machine-readable result line
maxrouter bugs bundle --out <path>        # write the bundle to a chosen file
```

`--out` names a regular file you own in an existing folder (for
example on the Desktop, so it is easy to attach). A symlink,
hardlink or directory target is refused and never overwritten
through the link.

## Canonical monitor file names

One timeline, one folder for all sites
(`~/.local/share/maxrouter/bug-monitor/`):

| File | Contents |
| --- | --- |
| `maxrouter-bugs.jsonl` | Particle events for all eight sites, global order |
| `maxrouter-bugs-summary.json` | Derived summary of the same events |
| `maxrouter-bug-bundle.json` | The shareable bundle described here |
| `<site>.jsonl` | Structural sniffer log for one site (for example `duckai.jsonl`) |

For support, the bundle replaces sending the other files
separately: it already contains the summary, the retained events
and the per-site diagnostics.

## What the bundle contains

Schema `maxrouter-bug-bundle-v1`, allowlist-only:

- MaxRouter two-number version, source commit when running from a
  checkout (`null` for an installed package), runtime and platform.
- Bug-monitor summary (totals, tallies, integrity, latest per site)
  and every retained sanitized event, from the monitor's own
  export/read path.
- Per-site structural diagnostics entries, re-projected to
  counts/enums/booleans (button labels, test IDs and composer names
  are dropped; planted or corrupt lines are counted as dropped,
  never carried in).
- Site status for the eight sites: mapping readiness, auth modes,
  browser class/channel, and the per-site bug-monitor view.
- Doctor check results as `id`/`ok`/`warning` only.

## What it never contains

Prompt or reply text, cookies, tokens, passwords, profile or
conversation IDs, URLs, local file paths, account labels,
executable paths, selector maps, or raw error messages. Do not add
any of those to a bug report either: the bundle plus a short
description of what you clicked and what happened is enough.
