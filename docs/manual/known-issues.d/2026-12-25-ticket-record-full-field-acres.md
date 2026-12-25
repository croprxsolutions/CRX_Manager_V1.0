## 2026-12-25 — A blend ticket with no field acres files each field's full size

**Severity:** MED. **Area:** Field, application records. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found while fixing #3807; the filing itself is older.

When a blend ticket covers several fields and nobody entered acres per field, the application record made from it stores each field's whole size as the acres sprayed (`create_application_record_from_blend_ticket`, newest body in `20270501220000`). A ticket for 80 acres on fields of 160 and 100 acres files 160 and 100.

Until #3807's migration, the By Field logbook and the Field Dashboard showed the ticket's total on the first field only. After it, each field shows the acres filed for it, so this ticket's fields would read 160 and 100. A ticket on one field still shows the ticket's total.

Likely fix: ask for acres per field before a ticket on several fields is filed, or file them as not known. Which one is Mason's choice.
