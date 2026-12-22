## 2026-12-22 — "Update to current label" only on scheduled jobs (#2952)

**Decision (Mason, 2026-12-22):** The Job Detail notice that offers to copy a corrected product label's REI/PHI onto a job's lines ("Update to current label") shows only on scheduled jobs. In-progress, completed and invoiced jobs never get the offer.
**Why:** An in-progress job may already be sprayed, and a sprayed job keeps the label it was sprayed under (Mason, 2026-12-20). Keeping the offer correct while a spray is being recorded failed three review rounds in a row.
**What this forbids/implies:** The office can still type REI/PHI on a line by hand. The editor's max-rate check on a sprayed job uses the stricter of the kept max and today's catalog max, so a check is never looser than before.
