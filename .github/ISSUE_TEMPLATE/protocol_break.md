---
name: Protocol break
about: A lane stopped working after Infinall or arena.ai changed something
title: "protocol: "
labels: [protocol]
---

<!--
STOP. Do not paste a credential, a cookie, a JWT, a password, an email,
a session value, or a raw upstream response into this issue. Describe
the shape of what changed instead (for example: "the model-catalogue
reply now wraps the list in `data.models` instead of `data`").
-->

## Which lane

- [ ] Infinall
- [ ] Arena

## What changed

<!-- What the site now returns that it did not return before, in shape
terms. Which contract failed, if the test suite names one. -->

## When it started

<!-- The date you first saw it, and the plugin version. -->

## Doctor output

<!-- `node bin/maxrouter.mjs doctor`, run from your local checkout /
installed package directory — it never prints a credential, so it is
safe to paste. Rename pending: the GitHub repository is still
`ali-shortcuts/opencode-multiverse-auth` and the package is not
published to npm, so never fetch/run a `maxrouter` package by name
(for example via npx) — it would not be this project. -->

```
```

## Redacted error

<!-- The error message the plugin returned, after redaction. If the
message contains anything that looks like a credential, do not paste it
— write "redacted" and say which field it was. -->

```
```
