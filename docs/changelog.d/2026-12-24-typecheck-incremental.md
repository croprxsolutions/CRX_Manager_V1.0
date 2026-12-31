## 2026-12-24 — `npm run typecheck` only rechecks what changed

`npm run typecheck` now runs `scripts/typecheck.mjs`: the same `tsc --noEmit -p tsconfig.app.json`, plus
TypeScript's incremental record under `node_modules/.cache/typecheck/`. A repeat run on the same
computer went from about 80–100 s to about 8 s; a first run is unchanged. CI always checks from zero.
Each run uses its own copy of the record and renames it into place, so two type checks at once or an
interrupted one cannot leave a half-written record. Pre-push calls the same command.

TypeScript's incremental mode can miss errors caused by a new `declare module` block (reproduced here),
so the record is dropped whenever a declaration file, a `declare` block, the config or a package changes.

Proof: results matched a from-zero check after a signature change, a deleted file, a new module
augmentation, new global declarations, a config change and an edited library type file.
Not verified: a timed `git push`.
