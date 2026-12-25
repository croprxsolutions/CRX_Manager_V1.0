## 2026-12-23 — New tank: a planned product picked from the full product list is CRX stock

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

On a new tank, "Add a product" lists every product. A planned product picked there is saved as unplanned CRX stock, also when
the job planned it as the customer's own, and nothing says that it is on the tank already. The one-tap button for a planned
product that was removed avoids it. Older than #4649.

A correction has neither problem since `20270503110000_tank_correction_keeps_saved_rows` (not applied yet): it asks before a
product is added twice, and each row keeps its own line, supplier and warehouse. Fix here: give the new tank the correction's
question and its shorter list. Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`.

## 2026-12-25 — Mixer tablet: smaller gaps around tank corrections

**Severity:** LOW. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

- **Leaving the page after a correction got no reply** forgets its retry key, because the key lives in the open page. The tank
  is read again when it is opened, so a correction that was saved is seen; one still on its way is refused if another came first.
- **`add_to_field_load`** still matches rows by product and would count two rows that read the same wrongly. It refuses every
  batch tank today (`FIELD_LOAD_ADD_BLOCKED`). Fix it before that block is ever lifted.
- **A direct request** may name a planned product as the substitute for its own line. The tablet never sends that.
- **A leftover refused after a try that got no reply** cannot be settled by the tablet: after a correction the tank still shows
  the leftover recorded before it. The tablet says it is not known and to ask the office.
- **A product taken off and the same product put on from another source** in one correction carries no flag of its own for the
  office when the job's plan no longer has that product.
- **A saved row left out of a correction** counts as taken off. The database's answer does not name what was left out. Older.
- **A warehouse renamed since the tank was mixed** is filed under its new name at the next correction; stock is by its id. Older.
- **Amounts have no upper limit**, on a new tank or a correction. A slipped decimal is saved as typed. Older.
