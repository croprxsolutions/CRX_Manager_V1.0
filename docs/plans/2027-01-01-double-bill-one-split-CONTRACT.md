# "Possible Double-Bill" counts one split once

Found by the click-through of the field work on 2026-12-30. One migration, `20270507130000_double_bill_counts_a_split_once.sql`, with its own undo. It changes no stored row, price, stock or who may do what. The flag stays a warning.

## Outcome

A job correctly billed to two farms is no longer flagged as billed twice.

- The invoices one split of a job makes, one for each farm, count as one bill. That covers Split Billing and a job transferred to one invoice for each farm. They share an `invoice_group_id`.
- Still flagged: two separate splits for one job, an invoice of its own beside a split, two invoices with no group. A tank-stock billing counts once, as before.
- A false flag already showing goes at the next check of that job, or of all jobs. One that somebody dismissed stays dismissed, as every dismissed flag does.
- Every other flag reads as before, word for word.

## Facts, checked in the code of `Dev` and of the three migrations this one follows

- Every function that makes a group draws a new id for each bill: Split Billing, the job transfer, the regular field invoice, a blend ticket, a delivery split, an order split, a tank-stock billing. Only saving the same draft again keeps its id. So two bills never share one.
- Two live invoices to the same farm inside one group would now count as one bill too. The review of this change found no code that makes that.
- `20270507080000` already counts one tank-stock billing once. Nothing counted the other splits.
- The check's body is private since `20270507090000`; only `refresh_watchdog_flags` calls it. Its name, arguments, answer, owner and grants stay, and so does the public function.

## Known gaps

- A split job whose blend ticket is also billed used to show a flag by accident, because of the split. It no longer does. The database refuses to create that both ways: a billed ticket stops the job's invoice (`BLEND_TICKET_ALREADY_BILLED`), and an invoiced job stops the ticket's (`JOB_ALREADY_INVOICED`).

## Delivery

After `20270507090000`. The migration refuses unless the check is exactly the body, owner, settings and grants that file left. The undo refuses unless they are exactly what this file wrote, and while any later migration is in the ledger.

## Proof cases

`node scripts/smoke/prove-double-bill-one-split-real-schema.mjs` (Docker, network off), before and after the apply, with real splits:

- When a job is split to two farms, as a draft, posted, or by the transfer, then it was flagged and is not.
- When a job has a split and an invoice of its own, two splits, or two loose invoices, then every one of them is flagged, before and after in the same words.
- When a job has one tank-stock billing of two invoices, then it is not flagged, as before.
- When another warning is on file (acres, rate, re-entry), then it reads the same.
- When an applicator, a driver or a signed-out caller runs the check, or anybody signed in calls the private body, then it is refused. A sales rep may run it.
- When thousands of billed jobs are on file, then the check takes about as long as before.
- When the undo runs, then the earlier body, owner, settings and grants are back and the old answers with them, and the migration applies again. It refuses after a later migration, or after a change to the body, mode, settings, owner or grants.
