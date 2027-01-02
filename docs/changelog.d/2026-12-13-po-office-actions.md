## 2026-12-13 - Allow Office supplier PO actions

Active Office staff with Purchase Orders Page Access can view PO headers and lines without dedicated dollar cost fields, submit eligible drafts, and cancel eligible orders. Submit and cancel require Read Committed isolation for Office; admin and sales-rep behavior remains unchanged. Office does not see active bill counts. Existing receipt, active bill, status, actor and replay checks continue to control cancellation and submission. Mason confirmed Office can read PO notes and reasons, including amounts typed there, while dedicated cost fields remain hidden. Keep the database permission phase and the Office screen/Settings switch together for customer release; staging may validate the database phase first.

Supplier PO activity in the activity feed follows the same switch: Office staff whose Purchase Orders access is off no longer see PO activity there (2026-12-19).

Signed-in users can no longer write supplier PO status lines (submitted, cancelled, status changed) into the activity feed directly; only the PO actions themselves write them (2026-12-20).
