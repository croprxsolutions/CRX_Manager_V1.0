## 2026-12-22 — Cancel draft stays on split drafts that came from a job (#4430)

**Decision (Mason, 2026-12-22):** An admin can cancel a saved split draft that came from a job, after a warning that the job can't go on a split again; and cancelled split drafts leave the invoice lists. Only admins cancel. The cancel, its reason and the rule that a cancelled split can't be saved again are enforced in the database.
**Why:** The job can still be billed as a regular field invoice, and Delete on a single field invoice already takes it off the lists the same way.
**What this forbids/implies:** Keep the warning whenever the split has a job. Do not hide the button on those drafts, or list cancelled split drafts, without a new decision. Do not let a split be saved again while one of its invoices is cancelled, deleted, voided or posted.
