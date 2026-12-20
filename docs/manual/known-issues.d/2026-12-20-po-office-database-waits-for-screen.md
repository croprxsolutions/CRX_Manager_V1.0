## 2026-12-20: Office supplier PO database access is on staging without its Office screen — do not release it alone

**Severity:** HIGH for the next release (release blocker until the screen ships). **Area:** Supplier purchase orders, Office role, Page Access. **Status:** OPEN.
**Owner:** Mason (release pairing) with whoever cuts the next `release/next`. **Tracked:** #3608 (Office screen and Settings switch), #3878 (database phase), `20270429150000_office_supplier_po_actions.sql`.

#3878 puts the database half of Office supplier PO access on staging first, as Mason allowed on 2026-12-13 (`decision-log.d/2026-12-13-supplier-po-team-actions.md`). Once that migration is live, every active Office user can read supplier POs and submit or cancel eligible ones through the API, unless an admin denies them the Purchase Orders page. The Settings switch admins would use for that, and the Office screens, come with #3608.

Before cutting or merging any release that contains `20270429150000_office_supplier_po_actions.sql`: either the #3608 screen and Settings switch are in the same release, or the migration is taken out of it (revert #3878 on the release branch). Do not apply this migration live on its own. Close this entry when both halves ship together.

Also before release: repeat the signed-in API (PostgREST) check as an Office user on staging, including a PO read with embedded lines and the activity feed. Office read rules and PO activity hiding require Read Committed and have only been proven through direct SQL sessions; if API requests ran at another isolation level, Office would see no POs even with access on.
