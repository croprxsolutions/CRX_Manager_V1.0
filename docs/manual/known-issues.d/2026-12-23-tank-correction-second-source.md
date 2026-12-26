## 2026-12-23 — New tank: a planned product picked from the full product list is CRX stock

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

On a new tank, "Add a product" lists every product. A planned product picked there is saved as unplanned CRX stock, also when
the job planned it as the customer's own, and nothing says that it is on the tank already. The one-tap button for a planned
product that was removed avoids it. Older than #4649.

A correction has neither problem since `20270503110000_tank_correction_keeps_saved_rows` (not applied yet): it asks before a
product is added twice, and each row keeps its own line, supplier and warehouse. Fix here: give the new tank the correction's
question and its shorter list. Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`.

## 2026-12-25 — Mixer tablet: a new tank confirmed again can show what it held at first

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

When the same new-tank confirmation is sent twice, the second is answered with the first one's receipt. If the tank was corrected
in between, the tablet shows the older contents until the tank is opened again. Nothing is saved twice and no stock moves. Fix:
read the tank again after a repeated confirmation, as a correction does. Older than #4649.

## 2026-12-25 — Mixer tablet: asks for a corrected tank's leftover again after it was recorded

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

A corrected tank on an open job, opened again, says to record its leftover again, also when that was done after the correction
or the correction kept the recorded leftover.
The database's answer does not say which version of the tank the leftover belongs to. Recording it again is refused and changes
nothing; the tablet then says it was already recorded. Fix: have `get_field_load` show it. Older than #4649.

## 2026-12-25 — Mixer tablet: smaller gaps around tank corrections

**Severity:** LOW. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

- **Leaving the page after a correction got no reply** forgets its retry key and what was typed, because both live in the open page. The tank
  is read again when it is opened, so a correction that was saved is seen; one still on its way is refused if another came first.
- **`add_to_field_load`** still matches rows by product and would count two rows that read the same wrongly. It refuses every
  batch tank today (`FIELD_LOAD_ADD_BLOCKED`). Fix it before that block is ever lifted.
- **A direct request** may name a planned product as the substitute for its own line. The tablet never sends that.
- **A leftover refused after a try that got no reply** cannot be settled by the tablet: after a correction the tank still shows
  the leftover recorded before it. The tablet says it is not known and to ask the office.
- **A product taken off and the same product put on from another source** in one correction carries no flag of its own for the
  office when the job's plan no longer has that product.
- **A saved row left out of a correction** counts as taken off. The database's answer does not name what was left out. Older.
- **A renamed warehouse** has two stock names: tanks mixed before the rename keep the old one, also when corrected, and new draws
  use the new one. Inventory counts by name throughout the app. Older.
- **Amounts have no upper limit**, on a new tank or a correction. A slipped decimal is saved as typed. Older.
