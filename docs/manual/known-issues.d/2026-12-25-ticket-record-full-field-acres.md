## 2026-12-25 — A blend ticket files a field's full size when no acres were entered for it

**Severity:** MED. **Area:** Field, application records. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found while fixing #3807; the filing itself is older.

When nobody entered acres for a field on a blend ticket, the application record made from it stores that field's whole size as the acres sprayed (`create_application_record_from_blend_ticket`, newest body in `20270501220000`, and its at-completion body in `20270410150000`). A ticket for 80 acres on fields of 160 and 100 acres, with no acres per field, files 160 and 100.

Since #3807's migration, the By Field logbook and the Field Dashboard leave the acres of such a field blank when the ticket covers several fields, and a ticket on one field shows the ticket's total. The stored record still holds the full size, so anything else that reads a record's field acres gets it.

Likely fix: ask for acres per field before a ticket on several fields is filed, or file them as not known. Which one is Mason's choice.
