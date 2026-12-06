## 2026-12-06 — Field 2.2: the tank check measures 5% on gallons used, and must not refuse crew work

**Decision (Mason, 2026-12-06 13:49 CST, in the merge captain's chat, posted on PR #3145):** "Yes, gallons used". Asked by Taha on #3145 whether the 5% calibration allowance is measured on the full tank or on the gallons used (tank minus leftover). Example: a 300-gallon tank with 200 gallons left used 100, so the allowance covers spray records up to 105 gallons.

**Decision (Mason, 2026-12-06, in the #3145 worker session):** "we need to not refuse any work, this is so applicator can log whats happening but if it refuses the applicator will just type a number in to continue work if it is blocked, this might need to get spun and revisted how and what this is for", then "or offer 10% just incase etc".

- Together: the tank check keeps the gallons-used base but should not block an applicator's save. Whether a mismatch becomes an office warning and what margin triggers it (5% or 10%) is being settled with Mason in the tank-check redesign session, not in #3145.
- PR #3145 therefore drops its tank-check change; the current 20270417120000 rule stays until the redesign lands.

**Decision (Mason, 2026-12-06, in the #3145 worker session):** "Yes, that's fine". Asked by Taha on #3145 whether the crew phone may show the one-time "The office just closed acres on this field. Refresh and save again." when the office closes a field's remaining acres during a crew save. The no-refusal rule is about tank numbers; this one-time refresh-and-save (no data changed, the retry passes) is accepted.
