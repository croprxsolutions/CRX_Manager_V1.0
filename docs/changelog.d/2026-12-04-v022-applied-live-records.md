## 2026-12-04 - v0.2.2 migration records marked APPLIED LIVE

The 37 migration records in `docs/reference/migrations.d/` for v0.2.2 (#3012) now open with
their APPLIED LIVE line: apply time (UTC and Central) and the live ledger version, from the
read-only ledger read on 2026-12-03 (first `20261203124355`, last `20261203142516`). The
`20270410100000_order_edit_keeps_booked_cost` record now says its prover has cases 1-12.
The known-issues entry for shared-field job invoice cents is removed: #2686's
`20270318110000_job_invoice_split_cents` is live (ledger `20261203125811`), closing the
Thursday audit's #2843 finding.
