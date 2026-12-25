## 2026-12-25 — Select Locations window on field invoices: five smaller problems left open

**Severity:** MED (items 1 and 4), LOW (the rest). **Area:** field application invoice, Select Locations window. **Status:** OPEN.
**Owner:** unassigned.

Found while fixing Change Locations so it keeps typed acres (`docs/changelog.d/2026-12-25-change-locations-keeps-applied-acres.md`). All five were there before that fix.

1. **"Select all" with a search or filter on drops the fields that are hidden.** The checkbox at the top replaces the whole selection with the fields showing, so fields already on the invoice leave it when the window is confirmed. It should add or remove only the fields showing.
2. **A turned-off field taken off by mistake cannot be put back from the window.** The window lists a turned-off field only while it is on the invoice. Leaving without saving and reopening the invoice brings it back.
3. **If the customer-share lookup fails after a location change, the Customers tab keeps showing the shares from before**, with only an error message. Preview and Save work the shares out again on the server, so the bill is right.
4. **The keyboard can reach Save behind the open window.** Someone tabbing past the window can start a Save, confirm a new selection while it runs, and lose that selection when the saved invoice reloads. The window should keep the keyboard inside it. Found by review, not reproduced.
5. **The search and filters stay set after the window is closed**, so an earlier filter can hide fields the next time it opens.
