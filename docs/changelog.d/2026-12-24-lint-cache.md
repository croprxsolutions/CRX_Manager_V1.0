## 2026-12-24 — `npm run lint` only relints what changed

`npm run lint` now runs `scripts/lint.mjs`: the same `eslint . --max-warnings=0`, plus ESLint's cache
(by file content) under `node_modules/.cache/lint/`. A repeat run on the same computer went from about
98 s to about 5 s. CI always lints from zero. A run with no cache to start from (CI, or the first one)
uses four lint threads, the change #4693 made on its own.

ESLint's own cache does not notice a change to `eslint-local-rules/` or to installed package versions,
so the cache file is named after a hash of those, the config, `package.json`, both lock files and the Node
version. Each run uses its own copy and renames it into place; a damaged cache means a full lint.
No rule in use reads a second file: the local rules look at one file at a time and the config turns on no
type-aware rule. A test fails if the config or a local rule starts loading something the hash misses.

Proof: output matched an uncached lint after a changed, new, renamed and deleted file, a stricter local
rule and a config change. Not verified: a CI run of this branch at the time of writing.
