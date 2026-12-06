## 2026-12-06 - Notifications: payment, return and commission notices open their list pages

- Closes #2735.

### What changed
- On the Notifications page, opening a payment, return or commission notice now goes to Record Payments, Returns or Commissions. It used to add the record's ID to the address (for example `/payments/<id>`), which the app does not serve, because those screens have only a list page.
- The notice-to-address map moved to `src/lib/notificationRoutes.ts`. Other notice types still open their record as before, and team notes still open on Team Board. Access rules are unchanged: each list page keeps its own roles.

### Proof
- New `src/pages/Notifications.links.test.tsx`: opening each of the three notices lands on its list page (fails on the old code, which went to `/<list>/rec-1`); an invoice notice still opens `/invoices/rec-1`; unknown types and missing IDs link nowhere.
- Type check and lint are clean.

### Not verified
- Not checked in the browser. Opening the exact payment, return or commission from a notice needs a detail page on those screens; that is left for their owners.
