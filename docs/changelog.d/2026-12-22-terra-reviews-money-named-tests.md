## 2026-12-22 - Terra may review a test whose name has a money word

- `scripts/luna-review.mjs`: `--terra` no longer refuses a test or spec only because its name has a money word (such as `BulkPOImport.test.tsx`). It now relies on the same Sol-list check as the merge gate, which has skipped such tests since 2026-11-07. Money code itself, tests under a Sol-list path, `.sql` files and Taha's lanes are still refused.
- `scripts/luna-review.test.mjs`: covers the test-only case, a test changed together with its money code, and a test under a listed folder.
- `ship.md` and the `codex-review` skill (and its generated `.agents` copy) describe the new rule.
- Why, and what it replaces: `docs/manual/decision-log.d/2026-12-22-test-only-changes-get-terra.md`.
