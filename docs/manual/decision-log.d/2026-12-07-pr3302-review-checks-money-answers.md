## 2026-12-07 — PR #3302: Field 2.5 review-checks money answers (Questions 1–8)

**Decision (Mason, 2026-12-07, Q1):** "yes but need to make sure we account for it abs doesnt get lost in system." Product in a tank with no acres logged against it is not billed, and it must never silently disappear: it stays on an office list until someone links the work, fixes the leftover, or writes it off with a reason (actor and reason recorded).

**Decision (Mason, 2026-12-07, Q2):** "office admin or reps can settle bills." Any active office user (admin, or sales rep without Jobs denied), on any job including another rep's, may lower a tank's billed amount, settle a shared tank by hand, or write off unaccounted tank product. Actor and reason are recorded; a resend never counts twice. Applicators and other roles may not.

**Decision (Mason, 2026-12-07, Q3):** "q3 i want to say B , but i alos wsnt the flexibility to just edit withoat invoice time and make it easy to just add kore product without jumping through alot of hoops." Nobody raises a bill by typing a bigger number; more product is a correction of what was in the tank, done in one easy step from the office review or at invoice time, and it moves the bill, the stock and the spray record together.

**Decision (Mason, 2026-12-07, Q4):** "q4 yes" (Recommended). Each customer's share of a tank is kept as an exact fraction, rounded once to the cent per job and product.

**Decision (Mason, 2026-12-07, Q5):** "5 A" (Recommended). A tank fixed after its job closed but before billing is final uses one click: reopen, fix, re-close through the normal close checks; if close would refuse, nothing saves and the screen says what is missing. The spray record gets a corrected copy beside the original. Asked after the after-close tank fix drew a BLOCKER or HIGH from Astra in rounds 3, 4 and 5, per the AGENTS.md stop rule.

**Decision (Mason, 2026-12-07, Q6):** "6 A" (Recommended). A job can close while its tank has product with no acres; the tank stays on the office "tank product with no acres" list, and the jobs on that tank cannot be invoiced until it is dealt with (link the work, fix the leftover, or write it off with a reason). The crew is never held up.

**Decision (Mason, 2026-12-07, Q7):** "7A" (Recommended). When a tank is fixed after a job's bill is final (posted, or finalized at $0), the fix still corrects the tank, the stock and the spray record through the normal close checks, but never changes the posted bill: it marks the bill "correction needed" with each customer's old and new cents, and the office fixes it through slice 3's credit / replacement-invoice steps. Asked after the after-final-billing branch drew a BLOCKER or HIGH from Astra in rounds 5, 6 and 7, per the AGENTS.md stop rule.

**Decision (Mason, 2026-12-07, Q8):** "i want it to fix anything and everything, give me handoff to fresh session to keep working on it" (option B, not the recommended A). After Astra round 9 found the one-click tank fix still drawing BLOCKER/HIGH findings (rounds 6–9), Mason chose to keep the fix covering every repair (amounts, wrong product, tank size, leftover, carries, missed transfers, carry plus tote, segment moves, measurements, after-final-bill marking) and continue review, rather than moving rare repairs to the slice 3 corrections screen. He was told first what narrowing would have given up.

**Decision (Mason, 2026-12-08, Q9):** "9: A" ("9A" in the launcher session) (the recommended option). Normal jobs price automatically; when a correction or a later-recorded event changes which event or day sets a line's price, or a shared physical input leaves a job's product classification ambiguous, the line shows "price date changed: office confirms" with the known candidate prices and the invoice waits for the office's audited confirmation (no prompt when every candidate has the same price and unit). One physical input keeps one job line; no per-job contributions are stored behind it. Chosen after Astra rounds 16–22 kept finding HIGH-severity gaps in fully automatic re-pricing (the three-round stop).

**Decision (Mason, 2026-12-08, Q10):** "10: A" (the recommended option). The mixer screen shows what each job's recipe calls for and what is already carried in, by owner, and computes no "add this much" figure; the mixer enters what was actually poured, as the tablet already does. Chosen after Astra rounds 17–22 each found the computed suggestion wrong in some case.

**Decision (Mason, 2026-12-08, review scope):** "yes, only fix normal-work findings from now on". From Astra round 24, findings that normal office, crew or billing work could hit are fixed; rare edge cases move by name to the contract's Follow-ups or proof lists, listed in its Review status table.

**Why:** these are the business rules behind `docs/plans/field-application/CONTRACT-review-checks.md` (slice 2.5); the answers were relayed from the field application orchestrator chat with Mason's exact words.

**What this forbids/implies:** the 2.5 build and the slice 3 billing engine follow these rules; no typed increase of billed product; no automatic billing of no-acre tank product; no close blocker for it (the invoice waits instead); a tank fix never unposts, credits or re-invoices a final bill (Q7).
