## 2027-01-01 - Two passes that start in the same minute no longer block closing a job

New migration `20270506090000_one_order_for_passes.sql` (not applied anywhere live; goes after `20270505240000` and `20270506020000`).

- When two passes on one field had the same start time, a random id decided which was the latest, so a finished field could still say acres were left. Now the pass that finished later is the latest; with no finish time, or the same one, the pass saved later. The job page, closing a job, closing acres, the mixer's list and the notice before spraying all use this one order.
- The pass form's note about acres left goes by the order of that list while the pass keeps its times. For a new pass or changed times it compares start and finish, because the form does not know when a pass was first saved.

Contract: `docs/plans/2027-01-01-one-order-for-passes-CONTRACT.md`. Proof: `prove-one-order-for-passes-real-schema.mjs`.
