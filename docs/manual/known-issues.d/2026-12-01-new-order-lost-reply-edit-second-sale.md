## 2026-12-01 — New Order: editing the form after a lost create reply can create a second sale

**Severity:** MED. **Area:** New Order (create_direct_order / create_rush_order retry keys). **Status:** ACCEPTED.
**Owner:** Taha. **Tracked:** #2826.

If a Create Order reply is lost (slow or dropped connection) but the sale was saved, and the person then changes any
field on the form (a line, the notes, the PO, or the Sales rep) before pressing Create Order again, the retry is sent
as a new request, so a second sale can be created. This was already true for every New Order field on staging; the
order rep screens add the Sales rep as one more field. Found by Sol (round 2 on the order rep screens). Accepted by
Taha, 1 Dec; the full fix (keep one retry key after an unconfirmed create, so the database refuses a changed retry
and New Order opens the sale already created) is scheduled Mon 7 – Wed 9 Dec.
