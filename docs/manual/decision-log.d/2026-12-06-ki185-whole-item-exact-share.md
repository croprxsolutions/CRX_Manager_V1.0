## 2026-12-06 — KI-185: whole-item products bill the exact share sprayed

**Decision (Mason, 2026-12-06: "whatever was actually used is what is billed no rounding up"; confirmed "Exact amount used (1.5)"):** when a field-application job is sprayed on fewer acres than planned, a line sold by the each or unit (Ea/Unit) bills, takes from stock and draws from the booking the exact acre share sprayed, with no rounding.
**Why:** the bill should match what was used; rounding up charges for product not used, and billing the plan charges for acres not sprayed.
**What this forbids/implies:** do not round sprayed whole-item quantities up or down, and do not bill those lines at the plan. A booking can be left at a part count (for example 8.5 of 10 jugs) that a whole-item Partial Order cannot fill in full; this is accepted and logged under KI-185 in `docs/manual/KNOWN_ISSUES.md`.
