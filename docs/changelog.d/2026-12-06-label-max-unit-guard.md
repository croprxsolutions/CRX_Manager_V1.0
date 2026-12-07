## 2026-12-06 - Product Setup refuses a label maximum unit the rate check cannot read

Part of #3211, follow-up to #2428 / PR #3187 (Mason, 2026-12-06, "Run review 7 + block bad units").

What changed: saving a product size's maximum label rate in a unit the rate check cannot read (litres, hectares, a typo, or no unit) is now refused by the database, and the screen says "Nothing was saved" and lists units to use. Sizes that already hold such a unit are left as they are and stay editable; a read-only query in the migration record lists them. Migration `20270419150000_label_max_unit_guard.sql` (not yet applied).

Proof: `scripts/smoke/prove-label-max-unit-guard-real-schema.mjs` in a disposable Docker database, and a new test in `src/lib/errorSanitizer.test.ts`.
