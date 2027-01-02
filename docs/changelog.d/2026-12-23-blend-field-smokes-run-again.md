## 2026-12-23 - Ten blend ticket and field billing smoke chains reach their check again

They stopped early because later migrations changed what they set up or call: quotes must be sent before they price a ticket, a job's quote prices only its own field, no order is made from a blend ticket, and per-acre grower-share pricing is retired. The second half of the fuel surcharge chain had never run; it does now. Each was seen to fail when its real rule was broken in a throwaway database. Tests only: no app or database change. Part of #4500.

Two old chains are deleted (Mason, 2026-12-23): `smoke-blend-ticket-fractional-cents.sql`, which tested orders made from blend tickets (switched off by 20261107050000), and `smoke-blend-ticket-pricing-guards.sql`, replaced by `smoke-blend-invoice-approval-binding.sql`. Their proof scripts stay and read the old files from git.
