## 2026-12-31 — A sales rep applies prepay only to their own invoices

**Decision (Mason, in chat, 2026-12-31: "Yes, own only").** Asked whether a sales rep may apply prepay only to invoices under their own name, he said yes. Admin and Office are unchanged.
**Why.** Applying prepay changes what an invoice owes, so it follows the rule he set for credit memos on 2026-12-21.
**What this forbids/implies:** for prepay, this replaces the line "payments and prepay credits keep today's rules" of `2026-12-21-reps-apply-credits-own-invoices.md` and the 2026-10-13 line that left prepay application open to reps. "Own" means the same: the rep is the invoice's salesperson, or it has none and they created it. The prepay itself belongs to the customer, so any of the customer's prepay may be used on a rep's own invoice. Built in `20270504170000_prepay_apply_own_invoices_only`; contract `docs/plans/2026-12-31-prepay-own-invoices-CONTRACT.md`.
