## 2026-12-29 - A job stays with the farm that owned the field when it was started

New migration `20270507030000_field_owner_locks_at_start.sql` (not applied to staging or production). The job page goes in with it, in one step.

- **When a job starts, each field bills the farm that owns it that day,** also when another farm was picked by hand for the whole field. To have another farm pay, set that up in Field Setup; its split of that day comes first. A split between farms saved on the job (70/30) stays.
- **Once a job is started, that owner is locked.** The lock never moves and is never dropped. The bill, Split Billing, both spraying notices, the proof and the job page use it. Before, selling the field after the work began could move the job to the new owner.
- **Until the start** the job page and the notice before spraying show who the start will take. Picking a farm for the whole field on a planned job gets one line that says so; nothing is blocked.
- **Every way of starting counts:** the Start button, the first tank, the first crew pass and Job done. Cancelling a planned job is not a start.
- **A field added after the start,** in the office or by the crew, is locked when it is first added. Taken off and put back, it keeps its first owner. The crew can go on with a field it added after that field is sold.
- **An ordinary job made from a quote** gets who pays saved when it starts, so Create Invoice no longer refuses it for having no split.
- **A program linked to a farm that no longer pays for a field's products** is unlinked at the start, with a line in the link's history. That includes a farm that still pays for the application only.
- The proof of a job with no split saved went by the job's customer; it now goes by the farm that is billed. A completed tank job with nothing saved says what its bill goes by.
- **Jobs under way when it is applied** are locked to the owner of that day, unless they are invoiced. No job, split or bill changes at the apply; the notice before spraying of a planned job with another farm saved names the owner from then on.
- **On another rep's job** the Mixer Tablet's question says that a first tank starts the job and settles who pays. The two customer notice buttons on the job page now ask "This is Rep A's job. Go ahead anyway?" first, like every other change there.
- **After Complete Job started a job and then stopped,** the page reads the job again and shows who pays now. Weather typed in the form stays.
- **The WPS notice a crew member prints for a planned job** goes to the farm that owns the field and the farms in Field Setup, not to another farm picked by hand for the whole field. On a started job with no split saved or set up, the crew's page prints nothing and says to ask the office, which sees who pays (Mason, 2027-01-01).
- **A Field Setup split that adds up to 99.99%** is written on the job as a whole 100% when it starts; the main payer takes the rest.

Contract: `docs/plans/2026-12-29-field-owner-locks-at-start-CONTRACT.md`. Proof: `scripts/smoke/prove-field-owner-lock-real-schema.mjs`, on a disposable database, and unit tests for the job page. Not verified: staging or production.
