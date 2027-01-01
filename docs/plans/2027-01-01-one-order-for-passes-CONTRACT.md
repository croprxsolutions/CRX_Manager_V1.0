# One order for passes that start in the same minute

One migration, `20270506090000_one_order_for_passes`, with its own undo, and one note on the job page. No stored row, price, stock or permission changes.

## Rules

A field's latest pass says whether acres are left. Passes go by start time, as before. When two start in the same minute:

1. the one that finished later is the later one; a pass with no finish time counts from when it was first saved;
2. then the one first saved later;
3. the id last, only so the answer never changes from one read to the next.

The same order holds everywhere a field's latest pass is asked for or passes are listed: the job page, closing a job, closing acres that will not be sprayed, the mixer's job list, the notice before spraying, and the spray record's list. Filing the spray records keeps its own order: there it decides only which of two records gets the lower number.

The pass form's note about acres left compares start, then finish, then id. It does not know when a pass was first saved. It is a note only, and stops nothing.

Everything else the six functions say stays, also the products added at the tank in the mixer's list (`20270505240000`).

## Proof

`node scripts/smoke/prove-one-order-for-passes-real-schema.mjs` (Docker, network off), on passes entered with the app's own functions:

- seven combinations of finish time, saving order and id, asked of all six functions before the apply, after it, after the undo and after applying it again; jobs that were right before read word for word the same;
- who may ask;
- the apply and the undo refuse, and change nothing, when a function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger;
- the time of the reads with 208 open jobs and a job of 200 passes, beside the earlier bodies.

The note: `src/components/jobs/fieldPassDraft.test.ts`.
