## 2026-12-21 - Purchase order page: cost corrections account for every line, and saves no longer lose later typing

- Correct Unit Cost saves nothing while any line's cost is empty or unfinished. It names the line, keeps the typing, and after a save says how many lines the server saved (#4177).
- Edit PO, Correct Unit Cost and Cancel PO lock while saving, and the page unlocks once the saved order shows (#4178, #4206).
- Edit PO shows only the latest product search for the line being changed (#4179) and clears an unfinished unit cost on leaving the box (#4182).
- Closing Cancel PO clears its reason (#4166). Moving to another order closes this order's dialogs.

Screen only. Contract: `docs/plans/2026-12-21-po-editor-and-cost-correction-CONTRACT.md`.
