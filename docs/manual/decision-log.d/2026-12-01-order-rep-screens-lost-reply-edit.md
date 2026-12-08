## 2026-12-01 — Order rep screens: a lost create reply then an edit is accepted for now

**Decision (Taha, 2026-12-01):** "order rep: (a), schedule (c) Mon–Wed". Sol round 2 HIGH 2 on the order rep screens
(a lost create reply, then an edit, then a retry can create a second sale) is accepted by Taha, 1 Dec, because it
already applies to every New Order field on staging; the full fix (c) is scheduled Mon 7 – Wed 9 Dec.
**Why:** the gap is not new with the Sales rep field, and the right fix covers the whole form, not one field.
**What this forbids/implies:** the order rep screens ship without a rep-only lock; fix (c) keeps one retry key after an
unconfirmed create, the database refuses a changed retry, and New Order opens the sale already created. Tracked in
#2826 and `docs/manual/known-issues.d/2026-12-01-new-order-lost-reply-edit-second-sale.md`.
