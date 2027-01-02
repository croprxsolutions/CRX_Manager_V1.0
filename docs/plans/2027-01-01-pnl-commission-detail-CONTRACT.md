# P&L cents and the commission detail: behavior contract

Date: 2027-01-01. Base: `origin/Dev` at `72d6a4a5fd`. Two PRs into `Dev`: the database step (branch `codex/pnl-detail`),
then the screen (branch `codex/pnl-screen`).

## 1. Outcome and authority

On Reports > Financial > P&L an admin sees every dollar figure with its cents, and can open **Commissions** (from the
summary card or the table row) to see what makes it up for the same dates: commissions earned, return adjustments with
their sign, the net, and the entries behind them. Nothing is saved, paid, recalculated or changed.

**Settled decisions, not reopened**

- Commission counts in profit when its sale is invoiced, by the share billed (`DECISION_LOG` 2026-11-10, 2026-11-13).
- A return takes commission back, and a voided credit gives it back, on the day it happens (Mason, 2027-01-01;
  `20270508150000`, `commission_return_takebacks`).
- Cost and profit are admin-only (Mason, 2026-10-15).

**Facts, read at the base commit**

- `get_bottom_line_pnl(date, date)` is `SECURITY DEFINER`, runs `require_admin()` first, then
  `_get_bottom_line_pnl_cost_impl_20261019` (newest body `20270420180000`), whose Commissions line is
  `_report_commission_cents_20270203(start, end).earned_cents / 100.0`.
- `_report_commission_cents_20270203` (newest body `20270508150000`) adds, per commission row it counts, the billed part
  through the end less the billed part through the day before the start, and subtracts every take-back dated in the
  period, also those of rows it no longer counts. It returns one net figure only. Earned and adjustments are not
  separately available anywhere, and `commission_return_takebacks` alone does not explain the earned side. So the screen
  cannot do this without a new read function.
- The screen's P&L card and table use a formatter that rounds to whole dollars. The CSV already carries cents.

**Smallest change**

- One new read-only function, `public.get_pnl_commission_detail(p_start_date date, p_end_date date) RETURNS jsonb`. No
  existing function, table, trigger, policy or grant changes.
- Screen: `src/pages/Reports.tsx` (P&L part), a new `src/components/reports/PnlCommissionDetail.tsx`, a small parser
  `src/lib/pnlCommissionDetail.ts`, the types.

**Who may act.** Exactly who can read the P&L today: `require_admin()` first, before any read. `EXECUTE` for
`authenticated` and `service_role` only, as `get_bottom_line_pnl`; not `PUBLIC`, `anon` or `metabase_ro`. It is
`SECURITY DEFINER` with `search_path = public, pg_temp`, because the rounding helper it uses is closed to signed-in users.
Page Access is not checked, as the P&L itself does not. No write path exists, so there is no other way in, no lock, no
idempotency key and no undo.

**What the screen sends:** two dates, used only as a filter.

## 2. What the function returns

`{start_date, end_date, earned_cents, adjustment_cents, net_cents, pnl: [...], entries: [...]}`, whole cents, each entry
`{kind, id, date, rep, order_id, order_number, job_id, job_number, invoices: [{id, number}], amount_cents}`. `pnl` is what
`get_bottom_line_pnl` answers for the same dates in the same snapshot, row for row.

- **`earned`**: one entry per counted commission row and day on which its billed part grew: the billed part through that
  day less the billed part through the previous billing day, using the same rows, the same invoice lines, the same
  highest-cumulative rule (billing that falls and recovers below its old high earns nothing), the same amount before
  returns (`commission_amount * 100 + returned_cents`, in cents) and the same rounding
  helper (`_report_billed_part_cents_20270203`) as the P&L. The steps telescope, so they add up to the P&L's own figure
  with no rounding difference. A commission row tied to an invoice (a field job's) is one entry, on that
  invoice's date. `invoices` lists the recognized invoices of the sale with product lines that day; the amount is the
  sale's for that day, not split between them.
- **`return`**: one entry per take-back row dated in the period (so a return shared by two reps is two entries), on its
  recorded day and its recorded sale, with the sign turned round: commission taken back is negative, commission given back
  (a voided credit, or a correction) is positive. Every row counts, whether or not its commission row still does.
- Rows counted are the P&L's: not deleted, and a cancelled one only while no row, deleted or not, replaced it.
- A sale booked at zero or at an unusable total counts its whole commission on its first billing, as in the P&L.
- Names and numbers are looked up after the amounts are settled. A missing one is empty and never drops an entry. The rep
  is the one on the commission row today.
- `earned_cents` and `adjustment_cents` are the sums of those entries. `net_cents` is the Commissions line of
  that same `pnl`.
- **The tie is enforced.** If earned plus adjustments is not exactly that line, the function raises
  `PNL_COMMISSION_DETAIL_MISMATCH` and returns nothing. The adjustments are read straight from the ledger, so a later change
  to the P&L's rule that forgets this function shows an error instead of figures that do not add up. It guards the totals;
  that each entry is right is proven by a second calculation in the prover.
- Entries of zero cents are left out. Order: date, then order or job number, rep, kind, id.
- A missing date, or a start after the end: zeros and no entries, as the P&L gives.

**What an entry can name.** A take-back row stores its sale, its commission row and its day, not the credit memo (one row
can cover several credits, a void or a correction). So a return entry names the rep, the order and the date, and no
invoice. The screen does not guess one.

**Existing rows.** Periods before the credited-return change have no take-backs, so their detail is earned only. The
earned side of an old period is worked out from today's booked total, as the P&L has done since `20270206110000`; the
detail follows the P&L, it does not freeze anything.

## 3. Screen

- P&L cards and the Amount column always show two decimals, negatives with a minus. Percentages, CSV and the other
  reports do not change.
- The Commissions card is a real button with the words "View details"; the Commissions cell in the table is a button too.
  Both open the same dialog (`Modal`): Tab, Enter, Space and Escape work, and focus returns to what opened it.
- The dialog names its dates, shows Commissions earned, Return adjustments and Net commission, then the entries (a table;
  cards on a phone).
- **Dates.** The P&L remembers the dates its figures were loaded for. When the chosen dates differ (still loading, or
  failed), the old figures are not shown, exported or clickable. The dialog always asks for the dates of the P&L it was
  opened from.
- **Late answers.** An answer from an earlier request, or after closing, is ignored. An answer that is malformed, or
  whose dates, sums, entry days or P&L line do not match, is treated as a failed load.
- **One reading.** When the detail arrives, the P&L behind it is replaced by the P&L rows that came with it, so the two
  are always from the same moment. If a figure changed, the dialog says the P&L was updated.
- **Failure.** The dialog says the detail could not be loaded, with Try again, and shows no amounts. The P&L behind it
  stays.
- **Nothing in the period.** Zero totals and "No commission activity in these dates". Entries that cancel out to zero are
  still listed. A start after the end says so.
- **Words.** "Earned", "Taken back" and "Given back", and the date is the day it counts in the P&L. The database keeps no
  reason for an adjustment, so none is claimed.
- **Losing admin** while open: the dialog and the P&L go away, as the P&L tab already does.
- A zero or negative net shows with its sign; nothing is clamped.

## 4. Delivery

The database PR first. The deployed app never calls the new function, so it is compatible before and after. The screen PR
merges only after the function is in the `Dev` database. Until then opening the dialog would show its error state, and the
rest of the P&L would work. Recovery: a migration that drops the function
(`scripts/smoke/pnl-commission-detail-reverse.sql`), after the screen is reverted. No data is involved.

## 5. Proof cases

Against a real migrated database with invented rows, through the real order, delivery, invoice, return and void functions
unless noted. Expected amounts come from the business rule, and every entry is compared with a second calculation written
from this contract, not from the SQL.

1. $19.00 and $166.40 commissions billed in full: earned $185.40, adjustments $0.00, net $185.40.
2. A return takes $2.38 and another $12.00: earned $185.40, adjustments -$14.38, net $171.02. A third takes $17.36: net
   $153.66. Each is its own entry, and the P&L's Commissions line reads the same cents at each step.
3. One of those credits voided: a positive entry, the original still listed, net restored to the cent.
4. A sale billed in parts on two days, and split between two reps and two payers: one entry per rep and day, each naming
   that day's invoices; the parts add up to the whole.
5. Billed in an old month, returned in this one: the old month shows only what it earned; this month is negative, with
   no earned entry; both months together equal one range over both.
6. Earned and taken back in equal amounts: net $0.00 with the entries still listed. No activity: zeros, no entries.
7. A field job's commission, on its invoice's date, with the job number. A row replaced by Fix Delivery. A paid row.
8. Every day, week, month and random range over random sales (the existing random returns generator): the detail's net equals
   the P&L line, and two neighbouring ranges add up to the joined one.
9. Signed out, sales rep, driver, applicator, office, and a deactivated admin: refused, before any read. Exactly the P&L's grants.
10. A planted change to the P&L's rule makes the function refuse with `PNL_COMMISSION_DETAIL_MISMATCH`.
11. Nothing is written: table row counts and contents are the same after the calls, and it runs in a read-only
    transaction.
12. Screen: cents on every P&L figure; open from the card and from the table by mouse and keyboard; focus returns; change the
    dates while an answer is on its way; failure then Try again; figures changed in between; malformed answers; empty; phone width; a CSV
    identical to before; other reports unchanged.
13. In the browser on the local app with the migrated database: case 2's figures on the P&L, the dialog and after a reload.

14. Size: 4,000 sales with 8,000 commission rows answer inside the API's 8 second limit.

## Open business decisions

None.

## Challenge

`gpt-6.3-astra`, high, 2027-01-01: 40 findings (17 defect, 8 decision, 11 missing evidence, 4 suggestion).

- **Changed the design (2, 27, 28, 40):** the function also returns the P&L's own rows from the same snapshot and ties to that
  line, not to the helper under it. The "refresh both" step is gone.
- **Corrected the text (1, 3, 4, 5, 6, 7, 10, 13, 15, 16, 17, 18, 19, 20, 25, 32, 36):** the tie guards totals, not each entry;
  the units; which rows count; the highest-cumulative rule; one entry per ledger row; the recorded sale and day. An entry's
  `id` is text, unique with its kind. The backfill of `20270508150000` shows as adjustments on the day it ran.
- **Answered by evidence (8, 9, 11, 12, 21, 22, 23):** `commission_amount` has whole-cents, finite and not-negative checks; amounts are far below
  2^53 cents and the screen refuses an unsafe number; an invoice-tied row shows a job only when it has one; a take-back
  without its commission row keeps its amount with no name; the earned side goes by the invoice's own sale, as the P&L;
  `require_admin()` and the grants are exercised per role in case 9.
- **Not business choices (14, 24, 33):** today's rep name is the only one stored. The owner asked to keep the P&L's admin scope
  for this detail. A failed detail leaves the P&L as it was.
- **Screen and proof cases (26, 29, 30, 31, 34, 35, 37):** in sections 3 and 5.
- **Rollout (38, 39):** as section 4.
