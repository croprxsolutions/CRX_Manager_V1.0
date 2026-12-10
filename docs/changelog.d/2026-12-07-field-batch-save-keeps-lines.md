## 2026-12-07 — Batch job save keeps its chemical lines (field lane A, database part)

Migration `20270419210200_field_batch_save_keeps_lines.sql` changes only the batch-path save helpers from `20270413210000` (not yet live):

- A chemical line sent with its own id keeps that id through an office save, so the mixer's next tank still finds it. Ids from other jobs, repeats and non-ids get new ids, as before.
- For a sales rep's batch save, a line's hidden cost comes from that same line, then from a line with the same supplier, then the catalogue — never from another supplier's line.
- A batch job's customer can still be changed after a tank is mixed (Mason, 2026-12-07); tank screens, invoices and spray records read the job's current customer.

The ordinary (at-completion) save and all grants are unchanged. Release: this migration and `20270413210000` must both be live before the lane A screen change reaches `main`.
