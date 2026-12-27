# Contributing

```bash
npm ci
npm test               # 155 tests, no network, no keys
npm run check:network  # sponsor conformance of the published network
npm run lint           # syntax + hygiene checks (no dependencies)
```

- Plain static site, vanilla ES modules, no build step for `site/`. Do not edit `site/runtime/`
  (byte-locked to the sponsor commit in `site/runtime.lock`; a test fails on drift).
- Card format changes need a new vector in `docs/SPEC.md` and `packages/paper-peer/test/`.
- Never use `innerHTML`: the CSP requires Trusted Types. Only read actions such as `verify_card` may be open to every site; writes must be per-site.
- No invented numbers: a figure in the README must come from a file in `evidence/`.
- Commit messages set the release version: `feat:` minor, `fix:` or `perf:` patch, anything else no release.
