## 2026-12-05 — PR #3027: who pays for an extra field

**Decision (Mason, 2026-12-05):** For an extra field sprayed on a Field 2.2 job, the field's normal billing split decides who pays, not shares set on the job. Mason, in the orchestrator chat (relayed from the orchestrator session): "1 field notmsl billing split"; confirmed in the Field 2.2 session by choosing "Field's normal split".

- Astra round 2 asked which rule wins when the extra-field picker (the field's split in force on the spray date) and the job's own per-field shares (`job_field_shares`) disagree. The extra payer is already picked from the field's split and stored on the pass; the customer proof and the legal record use that stored payer. No code change.
- `job_field_shares` keep deciding planned fields only.

**Decision (Mason, 2026-12-05):** Crew edits to their own passes keep no before-and-after history. Mason, in the orchestrator chat (relayed from the orchestrator session): "2 no it's not needed".

- Astra round 2 noted a crew member can change their own pass before close with no version history. Unchanged: an edit to a pass's field, date, acres, applicator, rig or load split clears the office's review, so the office sees it again.
