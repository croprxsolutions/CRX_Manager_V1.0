## 2026-12-09 — Program owner notice: review leftovers not changed (Sol advisory, #2819 follow-up)

**Severity:** LOW (one MED waits on Taha). **Area:** `set_job_payer_program_link` owner notice (`20270420220000`). **Status:** OPEN. **Owner:** Taha. **Tracked:** none yet.

- MED (Taha to decide): the notice names the job number and field to the program quote's creator even when that person's Jobs page is turned off in Page Access. The owner rule (quote creator, notify only them) is Taha's 2026-12-09 decision; page access hides screens, and reps read any customer. If Taha wants it, send a shorter message (or none) when the owner's `denied_pages` holds `jobs`.
- MED: the apply locks the existing function but cannot lock a new overload another session creates in the same instant; the postflight recounts overloads, so only a commit between the recount and this commit slips through. Live applies run one at a time. Same as the Office Prep card file.
- LOW (pre-existing, body unchanged): the function compares the previous selection before the ownership check, so a rep who cannot edit a job can tell from the error (`PAYER_PROGRAM_LINK_CHANGED` vs `PAYER_PROGRAM_NOT_OWNER`) whether a field has a saved plan.
- LOW: the history row and the notice each count the plan's section number in their own statement; a concurrent reorder of an unlocked sibling section between them could make them differ by one.
- LOW: a profile or plan name made only of tabs or other non-space blanks shows blank in the message (`btrim` trims spaces only, as the Job Detail picker label does).
