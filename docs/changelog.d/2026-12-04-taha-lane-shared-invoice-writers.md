## 2026-12-04 - Taha's lane: migrations that re-emit the shared invoice writers count (agent tooling)

The staging merge gates now treat a migration that creates, replaces, alters, drops or grants on one of the shared
invoice-writing functions with a field word in its name (`transfer_job_to_invoice`, `create_invoice_from_blend_ticket`,
`save_field_app_invoice`, `save_field_app_split_invoice`, `preview_field_app_invoice_split`, and their `_impl`,
`_replay_impl` and dated versions) as Taha's lane, even when the file is named for field billing (Mason, 2026-12-04;
`TAHA_INVOICE_WRITERS` in `.claude/hooks/taha-lane-lib.mjs`). The same override paths apply (Taha's Approve, or
Mason's `taha override` code). The other functions that insert invoice lines already counted. A comment that only
mentions a writer, or a function that calls one, does not count.

At commit time, `.husky/pre-commit` now runs `scripts/check-taha-lane-staged.mjs`: a warning only, naming the
staged migration and the writer and saying "Taha's lane until 2026-12-15: ask the orchestrator or Mason before
building". It never blocks a commit. No app or database change.
