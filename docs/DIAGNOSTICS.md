# MaxRouter — diagnostics log (structural error sniffer)

When a layout, send or dispatch failure occurs, the plugin captures a
sanitized structural snapshot of the composer area — exactly what the
website UI looked like at the failure — and appends it to a local
diagnostics log. Send that one file instead of screenshots; the next
fix then reads evidence instead of guessing.

Failures that never reach a page are recorded too: a model-test probe
queued behind a waiting CAPTCHA/bot challenge, a full probe lane, an
uncertain turn, a rate limit, or a host timeout during any of those.
Those entries carry the runtime stage (for example `probe-lane-wait`
or `send-and-wait`), whether a challenge was waiting for the human,
and sanitized state counts (below) instead of a bare timeout.

## Location

```text
~/.local/share/maxrouter/browser/diagnostics/<site>.jsonl
```

`<site>` is the provider id (`duckai`, `gemma`, ...). If
`MAXROUTER_BROWSER_DIR` is set, the log lives under
`$MAXROUTER_BROWSER_DIR/diagnostics/` instead. On Windows the default
root is under your user profile's `.local/share` directory, following
the same rule as the browser profiles.

The file keeps the **last 50 entries** (one JSON object per line,
oldest rotated out). It is created on the first qualifying failure;
no log file means no such failure has been recorded yet.

## What an entry contains

- Timestamp, site id, runtime stage, error code.
- Viewport size and visible-control counts per mapped selector
  (composer, send, new chat, model trigger, assistant, busy, error).
- Whether an interactive CAPTCHA/bot challenge was present.
- Composer structure: tag, `name` attribute, whether a placeholder
  exists, whether it was editable.
- Buttons near the composer (nearest first, at most 16): role,
  `aria-label`, `type`, `data-testid`, disabled state, pixel size,
  and position bucket relative to the composer
  (`left`/`right`/`center`/`above`/`below`).
- Runtime state counts: active/waiting probe-lane slots, challenge
  gate pages, conversation entries, warm probe tabs, uncertain
  turns, open tabs, serial queue depth. Numbers only.

A compact form also rides the host error banner, for example:

```text
BROWSER_LAYOUT_CHANGED: stage send-and-wait inner send composer=1
send=0 new-chat=1 model-trigger=1 viewport=1280x585 btns=Tools|Send
```

`btns=` lists the button labels actually found near the composer, so
a stale send selector names itself in the banner. A host timeout
during generation also captures a snapshot at the timeout instant,
with answer/busy/error counts in the banner, for example
`ans=0 busy=1 err=0` (still generating — the model is slow, not an
extraction miss) versus `ans=1 busy=1` (answer landed, completion
marker stuck) versus `ans=0 busy=0` (nothing rendered). A queued/gated
failure instead rides the banner as, for example:

```text
BROWSER_CAPTCHA_REQUIRED: stage probe-lane-wait challenge-waiting
state=lane4/2,gate1,entries8,warm4,uncertain1,pages5
```

That reads as: four probe slots busy, two probes queued, one tab
waiting on a human-solved challenge — solve it in the open plugin
browser window and the queued probes dispatch; nothing is solved or
bypassed automatically.

## Privacy bounds

Entries never contain page text, prompt text, composer contents,
placeholder text, URLs, chat IDs, profile IDs, cookies or tokens.
Control labels and test IDs pass a strict token allowlist (short UI
control names such as `Send` or `Tools`); anything else is recorded
as `null`. Every field is re-sanitized when the entry is written, the
log and its directories must not be symlinks (a planted link is
refused, never followed or overwritten), and older lines are kept
only when they are already in exact sanitized form. The log stays on
this machine; nothing is uploaded. It is safe to attach the file to
a bug report as-is, but you may delete it at any time — the plugin
recreates it on the next failure.
