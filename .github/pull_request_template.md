## What and why

<!-- What does this PR change, and why does Partwise need it? Link the issue if there is one. Small PRs land faster. -->

## How you tested it

<!-- The commands you ran and the last line each one printed. Swap the example below for yours. -->

```sh
node tests/hygiene/doc-claims.mjs
node tests/land/held-part.mjs
```

## Checklist

- [ ] The tests for every area I touched pass.
- [ ] `node tests/hygiene/doc-claims.mjs` passes, if I changed a doc.
- [ ] No tokens, keys, email addresses, real paths or hostnames anywhere: code, tests, fixtures, logs or screenshots.
- [ ] Fixtures and tests use made-up names only.
- [ ] No new remote call. The notify hook a user sets up stays the only way out.
- [ ] The guard still fails closed: an error or a timeout still means no.
- [ ] A line in `CHANGELOG.md`, under the unreleased version.
