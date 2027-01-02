**LOCAL CANDIDATE — NOT APPLIED.** `20270510100000_rep_undoes_own_invoices_only.sql` (canonical LF SQL sha256: `7cf4042f9f64691203d173dfa5bf396f09a368303318f61f6a7e74635a7ac232`). A sales rep unposts and sends back only invoices under their own name, and a quote's season and creation date are written by the quote functions only. No row, table, policy, signature or function grant changes.

**Functions** (bodies only)

- `_unpost_invoice_replay_impl_20261015(uuid, uuid, text)` (from `20270225210000`), behind `unpost_invoice` and, one member at a time in one transaction, `unpost_invoice_group`.
- `_transfer_invoice_to_job_replay_impl_20261015(uuid, uuid, text)` (from `20270507023000`), behind `transfer_invoice_to_job`.
- Both: after the invoice is locked they lock the caller's profile row `FOR SHARE`, read the role again and refuse a sales rep's call with `INVOICE_SCOPE_DENIED` unless the rep is the invoice's salesperson, or it has none and they created it: the rule of `post_invoice` and `post_invoice_group`. In a set every invoice must pass, or none is unposted. Admins are not limited. A retry of a request that already succeeded returns its saved result, as posting does.

**Grants:** INSERT and UPDATE of `quotes.season` and `quotes.created_at` are taken from `anon` and `authenticated`, as `expires_at` (`20261101100000`) and `salesman_id` (`20270426170000`) were. Reading stays. The quote functions write them with owner rights; no screen writes them directly.

Body pins (md5 of prosrc without CR): unpost `a9d2d95b50a1624076ad0dd09a12c764` to `fad5be2b026d4e10dcc16f30a89e3bd5`; send back `5416f0c4177b5ecd4ff06a499af745fb` to `b61ec596f59c1da58399d491766e98f5`. The preflight also refuses if an app role holds a table-wide write grant on `quotes`.

Contract: `docs/plans/2027-01-01-rep-undoes-own-invoices-CONTRACT.md`. Proof: `node scripts/smoke/prove-rep-undoes-own-invoices-real-schema.mjs` (Docker, network off). After an apply: `npm run smoke:live -- --spec rep_undoes_own_invoices`; re-read and re-pin the `transfer_invoice_to_job` and `unpost_invoice_group` entries of `scripts/db-invariant-sweeps/allowlist.json`, which hash these functions (neither returns a cost). Rollback: `scripts/smoke/rep-undoes-own-invoices-reverse.sql` (one transaction).
