## 2026-11-25 — Sales reps can see all rebate claims and create pending claims

**Decision (Mason, 2026-11-25):** Sales reps can see rebate amounts and claims for every customer and create pending claims. Admins manage rebate programs and handle claim approval and payment.
**Why:** Sales reps can cover each other's work and enter claims for admin review.
**What this implies:** Keep the salesperson's page access subject to the existing individual page deny list. The database creates pending claims and keeps claim transitions with admins.

Before opening the sales-rep page in any environment, verify both database changes have been applied in migration order. #2632 (`20270310130000_rebate_claim_create_transition_rpc_only.sql`) removes direct claim writes from browser roles so clients use the existing checked create and status functions. #2706 (`20270416010000_validate_rebate_claim_links.sql`) enforces billed-customer eligibility and the individual Rebates page restriction in the database. #2632 was verified in staging and is in both staging and main. The staging Database workflow verified #2706 before this screen change, and the screen checks for its database protection before loading for a sales rep.
