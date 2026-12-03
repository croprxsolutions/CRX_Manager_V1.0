# Field load 2.1 — costing path on keyed retries

## Outcome

For a `save_job` request, costing uses the stock path that `save_job` resolved for that request. A first new-job save resolves it from the release switch; an existing-job save resolves it from `jobs.stock_path`; a new-job keyed retry resolves it from the original receipt's job row. The private costing helper receives that path directly and treats NULL as not batch. It does not read the switch or resolve the job path again.

The existing source rules remain: Customer lines on batch jobs have zero cost and price; CRX and non-Customer vendor lines use ordinary CRX costing and pricing. The helper's new signature replaces the old overload. Its grants, generated type, migration reference, and postflight checks track the new signature and pin the helper and `save_job` bodies. The preflight still pins the old deployed helper body because that is the expected before-state.

No role, receipt, stock, billing, or other cost rule changes. The save remains in its existing transaction. A changed product cost between a save and its retry can still cause the existing fingerprint refusal; this fix covers a switch flip only.

## Proof

- On the disposable network-disabled PostgreSQL database, an active sales rep creates a batch job with a Customer line and a priced outside-vendor line. After the switch is turned off, the same payload and key replay the same job; there is one receipt and one job, `_job_edit_version` is unchanged, Customer stays 0/0 cents, and the outside-vendor line stays 3,000/5,000 cents. Restore the switch to on in `finally`.
- Reverse direction: a sales rep creates an `at_completion` job with the switch off, then retries after it is turned on. The original job and line remain unchanged; restore the switch to on.
- Postflight proves there is exactly one `_cost_step2_job_chemicals` signature, the old overload is absent, the new helper is private, and the body hashes match the reviewed helper and `save_job` definitions.
- Before implementation, the real-role disposable database reproduced `IDEMPOTENCY_INTENT_MISMATCH` with the switch off; there was one job and its saved Customer/outside-vendor lines remained 0 and 3,000/5,000 cents.
- Run the full field-load proof, `npm run typecheck`, `npm run check-doc-drift`, and `git diff --check`. No remote database, Taha-owned function, `.env`, commit, or push is in scope.

## Open business decisions

None. This enforces the existing source rules in `docs/plans/field-application/CONTRACT-batch-stock.md`.
