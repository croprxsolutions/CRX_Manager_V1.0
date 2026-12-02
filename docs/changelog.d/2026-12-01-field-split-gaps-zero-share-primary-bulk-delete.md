## 2026-12-01 — Three small field-split gaps closed (FP-1 deferred Sol items 1, 2, 4)

New migration `20270413110000_field_split_refuses_zero_share_and_odd_primary.sql` (local candidate, not applied): the old-screen field save now refuses a payer share that rounds to 0% (before, it was accepted and the payer silently dropped from the billing copy) and an `is_primary` value that is not true/false (before, `"yes"` saved but picked a different main payer). Bulk Delete on Fields, when the database refuses because of who-pays history, now says none were deleted and to mark the field Inactive (or deselect it) instead of "remove those references first".

Item 3 (a split's author cannot be hard-deleted) stays by design: Mason, 2026-12-01 ("1 keep"), recorded in `docs/manual/decision-log.d/2026-12-01-fp1-split-author-restrict-kept.md`. Its known-issues file is deleted: items 1, 2 and 4 are fixed and item 3 is accepted.

Proof: `prove-field-split-versions-real-schema.mjs` now applies the migration and checks a tiny share and `"yes"` are refused and `"true"`/null still save; new `Fields.bulkDeleteMessage.test.tsx`. Not run: a live walkthrough.
