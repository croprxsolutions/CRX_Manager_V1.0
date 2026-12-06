## 2026-12-02 — New Order: Office and admin may put any active sales rep on a new sale

**Decision (Mason, 2026-12-02):** Office (and admin) may put any active sales rep on a new sale, not only the
customer's rep.
**Why:** this is how New Order works for Office (M8 Q5: the screen fills in the customer's rep). Until now only
#2836's PR body and changelog cited it.
**What this forbids/implies:** `_order_create_rep_check_20270412` (#2836) lets an admin or Office name any active
sales rep; a sales rep still names only themselves, and nobody else names a rep. Narrowing Office to the customer's rep
would need a new decision.
