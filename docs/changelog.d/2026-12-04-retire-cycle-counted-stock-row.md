## 2026-12-04 - Retire stock rows without losing cycle count history

Fixes #2954. Admins can retire eligible stock rows from completed or cancelled counts and still see the product, quantities and variance in count history. Open counts must be finished or cancelled first. Reversing a completed count stops if an adjustment would need to be undone on a retired row.

Migration `20270417085000_retire_cycle_counted_stock_row.sql`, not applied live. Proof: `node scripts/smoke/prove-retire-cycle-counted-stock-row-real-schema.mjs` (disposable Docker database) reproduced the foreign-key refusal before and passed every after case. Not verified: the live apply itself (its preflight re-checks the function pins and the zero unlinked-variance lines at apply time).
