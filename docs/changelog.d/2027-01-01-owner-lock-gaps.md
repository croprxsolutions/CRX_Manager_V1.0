## 2027-01-01 - Five owner lock cases that could still bill the wrong farm are closed

New migration `20270510110000_owner_lock_gaps.sql` (not applied to staging or production). The job page goes in with it, in one step. It builds on the owner lock (`20270508180000`): a started job stays with the farm that owned the field at the start.

- **A new Field Setup split counts from midnight.** When the job page only filled in who pays, the save looks it up again. Before, a job saved in the first minutes of the day could store yesterday's 70/30 and bill it.
- **A tank job billed before the owner lock keeps its farm.** It gets its lock from its first bill. Before, a field sold since and a bill sent back and made again went to the new owner.
- **An old job page left open during the update** can no longer store an old owner on a started job without a word. It is told that the job changed, and reloads.
- **A split is a whole 100%.** One farm at 99.996% moved cents to another farm on the same job. An ordinary job's split at most 0.01% off is made whole when it is saved, when the job starts, and once now for jobs that are not invoiced.
- **An ordinary job from before the lock with no payer anywhere** could not be invoiced, and the job page could not be changed. The job page now says that no payer is saved and that the app does not know who pays. The office picks the farm, and can change that until the job is invoiced. A changed farm has to be saved before Transfer to Invoice. Who picked and when is in the activity feed.
- On a started ordinary job with nothing saved, the page adds: if another farm owned the field when the job started, pick that farm.

Contract: `docs/plans/2027-01-01-owner-lock-gaps-CONTRACT.md`. Proof: `scripts/smoke/prove-owner-lock-gaps-real-schema.mjs`, on a disposable database where each case first goes wrong without the migration, and unit tests for the job page. Not verified: staging or production.
