## 2026-12-21 - Brand vs Generic uses only current EPA evidence

Database read rules only. **Not applied anywhere.** The page is still off for staff, and no stored row, permission or sale changes.

- A product whose registration EPA has cancelled, in our registry or in EPA's own lookup answer, no longer supports a price, cost, match or build. Other products and sizes keep their exact figures. A later active answer, or a registry correction, brings them back.
- Printed digits read from a label EPA has since replaced stop supporting close matches until an admin checks the current label. Exact matches stay.
- When a later EPA lookup finds no match, or a size's digits came from a replaced label, the row keeps its figures and asks for a label check.
- An admin can switch a family's generic status again after a saved copy's size has moved into that family.

Migration `20270429210200_cmp2_current_epa_evidence.sql`, contract `docs/plans/2026-12-21-cmp2-current-evidence-CONTRACT.md`, proof `scripts/smoke/prove-cmp2-current-epa-evidence-real-schema.mjs`.
