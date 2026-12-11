# Phone completion must match the job shown (#3271)

## Goal

An online phone form opened on an earlier job version must refuse completion after an office edit. The office's edit, stock, application records and billing stay untouched. Current forms continue to complete online or through the existing offline queue.

## Rules

- Deliver the database first. `get_dispatched_list` returns the job timestamp alongside the acres the phone sees. Its existing visibility and grants control access. Whole-job cards use the timestamp in the existing job query. Preserve the full timestamp string. The screen refuses to submit a card with conflicting timestamps across paginated dispatch rows.
- On the existing `complete_job` request, the phone adds `expected_job_updated_at` only online. The server compares it after checking job access and status while holding the existing job lock, and before completion writes. A stale version produces `JOB_CHANGED_SINCE_LOADED`. A malformed timestamp fails before writes. Callers without the precondition continue to work during rollout.
- Keep the retry fingerprint over the same actor, job and applied business values. An exact replay returns its recorded result before comparing the job's version. The phone's offline request stays in its existing format, so the receipt can match the committed online attempt if its reply was lost. Offline staging and processing use the timestamp of the card the form shows.
- The screen freezes that card on open. A later read must not silently upgrade the stamp or change the acreage to which the form refers. A stale refusal tells the applicator to reload and check acres. Batch close, Page Access, and the existing stock and billing rules stay outside this change.

## Proof

- Before the change, local staging code at `8cecabe482` accepted the old 80 acres on the phone after an authorized office save of 40 acres. It completed the invented job, recorded 80 acres and reduced stock from 1,000 to 920 gallons. The fixture also assigns the applicator to the whole job, so the existing job authorization permits both the old dispatch card and the job after its field edit.
- On a real local schema, check stale and malformed versions, matching and missing versions, authorization, a completion waiting for an office save, and an offline receipt following an online completion whose reply was lost. Check that refusal leaves the job, application records, inventory and invoices untouched.
- In the screen half, verify the version actually sent, the specific stale result after a newer card read, that no fallback action is queued, and successful fresh and offline saves. Exercise both dispatched and whole-job cards and the snapshot choice after Start. Keep the browser regression with that PR.

The cold challenge asked for specific refusal and a working positive control, including a fresh card after an intervening read. Those checks belong to the local database proof and the screen regression.
