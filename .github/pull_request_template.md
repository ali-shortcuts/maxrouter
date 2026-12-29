## What this changes

## Why

## Verification

- [ ] `npm run test:unit` is green (UTC and a non-UTC timezone); browser fixtures: `npm run test:browser` or the CI browser shards
- [ ] `npm run typecheck` is green
- [ ] the package job proves the tarball loads (CI does this)

## Protocol

- [ ] No protocol shape changed, **or** the matching fixture in
      `test/fixtures/` and the contract test were updated
- [ ] "Last verified" was **not** updated from a fixture (only a
      maintainer run against the live service updates it)

## Security

- [ ] No credential, cookie, JWT, password, email, prompt, tool
      argument or session value is logged or returned by this change
- [ ] A canary test covers any error path this change touches
- [ ] Per-account isolation is unchanged (or a test proves the change)
