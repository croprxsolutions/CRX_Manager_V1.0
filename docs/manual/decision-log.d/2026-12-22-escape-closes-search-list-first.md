## 2026-12-22 — Escape closes only the open search list first

**Decision (Mason, 2026-12-22, in the coordinator session):** "Yes to your picks", answering "Escape closes just the search list, not the whole window." (issue 4293).
**Why:** closing the whole dialog throws away what the person was doing when they only meant to dismiss the list.
**What this forbids/implies:** while a search list is open inside a dialog, Escape closes that list and the dialog stays; the next Escape closes the dialog. New search lists follow the same rule.
