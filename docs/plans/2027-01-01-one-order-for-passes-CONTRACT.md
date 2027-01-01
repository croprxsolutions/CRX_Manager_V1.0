# One order for passes that start in the same minute

One migration, `20270506090000_one_order_for_passes`, with its own undo, and one note on the job page. No stored row, price, stock or permission changes.

## Rules

A field's latest pass says whether acres are left. Passes go by start time, as before. The phone and the job page both save whole minutes, also for a time set with Now, so the saved times are the same when two start in the same minute. Then:

1. the one that finished later is the later one; a pass with no finish time counts from when it was first saved, and entering the finish corrects that;
2. then the one first saved later;
3. the id last, only so the answer never changes from one read to the next.

The same order holds everywhere a field's latest pass is asked for or passes are listed: the job page, closing a job, closing acres that will not be sprayed, the mixer's job list, the notice before spraying, and the list of an open job's passes in `get_field_spray_record`. For a finished job that function lists the filed records by date, as before. Filing the spray records keeps its own order: there it decides only which of two records gets the lower number.

The pass form's note about acres left goes by the order of the job page's list while the edited pass keeps its start and finish, so there it is the database's order. For a new pass, or one whose times were changed in the form, it compares start, then finish. The form does not know when a pass was first saved, so when a finish is missing or the same it goes by id, and takes a new pass as the last one. It is a note only, and stops nothing.

Everything else the six functions say stays, also the products added at the tank in the mixer's list (`20270507000000`).

## Proof

`node scripts/smoke/prove-one-order-for-passes-real-schema.mjs` (Docker, network off), on passes entered with the app's own functions:

- ten combinations of start, finish, first save and id, also a finished pass beside an unfinished one, saved after and before that finish. All six functions are asked in each, before the apply, after it, after the undo and after applying it again. The mixer's list is asked on a second job with the same two passes. Jobs whose order stays read word for word the same;
- who may ask;
- the apply and the undo refuse, and change nothing, when a function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger (that it locks the ledger while it runs is read in the file, not tried);
- the time of four of the six beside their earlier bodies, at most twice as long plus 20 ms: `get_mixable_jobs` with more than 200 open jobs, `get_field_job_work` and `_job_pre_notice_fields` on a job of 200 passes, and `get_field_spray_record` on a field of ten. `_field_job_close_checks` and `close_field_remaining_acres` are not timed.

The note: `src/components/jobs/fieldPassDraft.test.ts`.
