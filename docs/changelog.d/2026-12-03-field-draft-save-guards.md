## 2026-12-03 - Field invoice and application service saves

- Field invoice and application service edits ask staff to reload when another save has changed the draft or service. This keeps the newer chemical rates or per-acre service rate in place.
- Field invoice saves name any chemical with a blank or zero rate and ask staff to enter a positive rate or remove the line. The save is refused in full.
- Apply both migrations before deploying the screens. Expect a brief “function not found” window for application service saves after the second migration while the API refreshes. The field invoice screen reads current location IDs when a pre-migration receipt omits them.
