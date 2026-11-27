## 2026-11-25 — Sales reps can see all rebate claims and create pending claims

**Decision (Mason, 2026-11-25):** Sales reps can see rebate amounts and claims for every customer and create pending claims. Admins manage rebate programs and handle claim approval and payment.
**Why:** Sales reps can cover each other's work and enter claims for admin review.
**What this implies:** Keep the salesperson's page access subject to the existing individual page deny list. The database creates pending claims and keeps claim transitions with admins.

The database restriction and guide update are in #2632. Apply them in the target environment before opening the sales-rep page there.
