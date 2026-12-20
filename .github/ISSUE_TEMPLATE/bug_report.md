---
name: Bug report
about: Something that used to work stopped working, or never worked
title: "bug: "
labels: [bug]
---

<!--
STOP. Do not paste a credential, a cookie, a JWT, a password, an email,
a session value, or a raw upstream response into this issue. If you think
one is required to explain the bug, it is not — describe the shape
instead (for example: "the sign-in reply had no `success` field").
Anything pasted here is public and cannot be unpublished.
-->

## What happened

## What I expected

## Steps to reproduce

1.
2.

## Environment

- Plugin version: <!-- from your local checkout / installed package directory: `node bin/maxrouter.mjs doctor --json`, or the version in package.json. Rename pending: the GitHub repository is still `ali-shortcuts/opencode-multiverse-auth` and the package is not published to npm, so never fetch/run a `maxrouter` package by name (for example via npx) — it would not be this project. -->
- Host: <!-- magpie / OpenCode 1.x / OpenCode 2.x, and its version -->
- Node version: <!-- `node --version` -->
- OS: <!-- Windows 10 / Windows 11 -->

## Doctor output

<!-- Paste the output of `node bin/maxrouter.mjs doctor`, run from your
local checkout / installed package directory, here. It never prints a
credential, so it is safe to paste. (Local copy only while the rename /
npm publish is pending — see Plugin version above.) -->

```
```

## Self-test output

<!-- The output of the plugin's self-test action, if you ran it. -->

```
```
