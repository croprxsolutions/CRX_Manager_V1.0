## 2026-12-22 — Sales reps can receive an approved return into stock, like admins

**Decision (Mason, 2026-12-22, in session):** "Sales reps too", answering "Who should be able to receive an approved return into stock?" (#4359). It replaces an admins-only answer given earlier the same day, which was never shipped.
**Why:** the server already accepted sales reps while the Returns screen offered the step to admins only; the two should follow one rule.
**What this forbids/implies:** the Returns screen offers "Receive & Restock" to admins and sales reps, and `receive_return` accepts those two roles and refuses every other. The screen still offers approve, reject, cancel and issue credit to admins only; this decision does not change them.
