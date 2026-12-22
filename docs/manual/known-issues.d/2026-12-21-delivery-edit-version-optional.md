## 2026-12-21 — A tab still running the old Delivery screen is not protected from an out-of-date save

**Severity:** LOW. **Area:** Deliveries. **Status:** OPEN (planned follow-up of #2923).
**Owner:** Mason's agents, once the new Delivery screen has been live for one release.

`edit_delivery` accepts a save with no `p_expected_updated_at`, because the database change ships before the screen that sends it. A tab opened before the screen release keeps saving without it until it is reloaded. The follow-up is a small migration that refuses a save with no version. Since 20270429220200 such a save already keeps tote numbers and line notes. The same follow-up should refuse a delivery window with only one time: the screen already does, the database does not.
