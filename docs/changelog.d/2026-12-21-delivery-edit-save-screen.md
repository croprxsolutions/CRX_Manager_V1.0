## 2026-12-21 — Editing a delivery changes only what you changed (screen half)

Screen half of #2921, #2922 and #2923. Needs database migration `20270429220200` first.

- Changing a date or a note no longer re-saves the products on the load, so tote numbers, line notes and brand picks are untouched. The product list is sent only when a product was added, removed or given another quantity.
- "Use farm address", and an emptied time, window or notes, now really empty the saved field. A changed window needs both times or neither.
- A form opened before someone else's change is refused, says so in plain words, and reloads.
- Edit does not open while the page is still loading a newer copy, a second click on Edit cannot overwrite what was typed, and Cancel after a tried save reloads the page. The form is locked while a save is running.
