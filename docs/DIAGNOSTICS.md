# Diagnostics log (structural error sniffer)

When a layout, send or dispatch failure occurs, the plugin captures a
sanitized structural snapshot of the composer area — exactly what the
website UI looked like at the failure — and appends it to a local
diagnostics log. Send that one file instead of screenshots; the next
fix then reads evidence instead of guessing.

## Location

```text
~/.local/share/opencode-multiverse-auth/browser/diagnostics/<site>.jsonl
```

`<site>` is the provider id (`duckai`, `gemma`, ...). If
`MULTIVERSE_BROWSER_DIR` is set, the log lives under
`$MULTIVERSE_BROWSER_DIR/diagnostics/` instead. On Windows the default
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

A compact form also rides the host error banner, for example:

```text
BROWSER_LAYOUT_CHANGED: stage send-and-wait inner send composer=1
send=0 new-chat=1 model-trigger=1 viewport=1280x585 btns=Tools|Send
```

`btns=` lists the button labels actually found near the composer, so
a stale send selector names itself in the banner.

## Privacy bounds

Entries never contain page text, prompt text, composer contents,
placeholder text, URLs, chat IDs, profile IDs, cookies or tokens.
Control labels and test IDs pass a strict token allowlist (short UI
control names such as `Send` or `Tools`); anything else is recorded
as `null`. The log stays on this machine; nothing is uploaded. It is
safe to attach the file to a bug report as-is, but you may delete it
at any time — the plugin recreates it on the next failure.
