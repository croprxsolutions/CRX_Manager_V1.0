## 2026-12-24 — the code-health check runs its two scans together and reuses unchanged files

- `scripts/check-code-health.mjs` now runs Knip (unused files and exports) beside the ESLint size pass instead of after it.
- Size and native-control measurements of unchanged files are reused from a local cache in `node_modules/.cache/code-health/`
  (`scripts/check-code-health-measure.mjs`). The cache is keyed on each file's content, the check's own scripts,
  `eslint.config.js`, `package-lock.json`, the installed tool versions and the Node version. A damaged or missing cache
  means a full measure. The verdict is never cached, and Knip is never cached.
- CI, `--update`, `--init` and `--no-cache` measure every file from scratch.
- Rules, limits, baseline handling and messages are unchanged.
- `scripts/check-code-health-measure.test.mjs` covers cache invalidation and fallback; it runs with `npm run check:code-health`.
