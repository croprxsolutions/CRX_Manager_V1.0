## 2026-12-22 — A rep can cancel an unposted invoice through a quick delivery when its order stays open

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270501120000`).

Mason decided on 2026-12-22 that a sales rep is blocked from cancelling a quick delivery that closes its order when an invoice on it was posted and then unposted. When the order stays open (another live delivery on it), the cancel still sets such an invoice to cancelled for a rep, as it always did, with its money kept. That path was left unchanged on purpose. Taha and Mason to decide whether to block reps there too.
