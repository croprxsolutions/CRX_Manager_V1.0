## 2026-12-25 — Six follow-ups around completing a spray job and telling the grower

**Severity:** MED. **Area:** Jobs, Complete Job, post-notice, stock and billing. **Status:** OPEN.
**Owner:** unassigned; item 3 waits for Mason. **Tracked:** #3269 (Sol round 8 on `fix/office-complete-sprayed-acres`).

1. **A notice already recorded is not checked again when its email goes out.** Who gets the notice is decided when it is recorded.
   When the spray record is corrected between that moment and the email, the email still follows the first list. The check belongs
   in the `send-email` function, and only Mason can have that deployed.
2. **Leaving the job page drops the key of a completion that got no answer.** Coming back and completing again sends a new request.
   The database never completes the job twice, but the person can get a refusal instead of the saved result. Reloading the job shows
   whether it was completed.
3. **The phone form accepts a job with product amounts and no planned acres.** Stock and the bill then use the full typed amount.
   Older behavior; whether to refuse it is Mason's decision. The office form and its request are already refused.
4. **The notice after spraying uses today's payers for a field without payers of its own on the job.** After a change of payer it goes
   to the new one, also for work done before the change. Older behavior (`20260701210000`).
5. **Completing a job and correcting a field's acreage at the same moment can block each other,** because they lock the job and the
   field in a different order. The database stops one of them, nothing is half saved, and trying again works. Older behavior.
6. **The sprayed-field proof sent from a field invoice shows the planned job date as the application date.** The notice from the job page
   uses the date on the spray record. Older behavior (`20270417120000`).
