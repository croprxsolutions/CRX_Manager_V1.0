# Credited returns take back commission — behavior contract

Date: 2027-01-01. Base: `origin/Dev` at `edaa6a4569` (started on `a190f3f39e`, now on `f31b61aeeb`). Covers KI-13 (return part) and KI-184 (issue #4531).

## Origin

The design and much of the SQL are Muhammad Taha Khan's, from the branch `taha/commission-credited-returns` at
`4304769aba` (last commit 2026-12-10, never opened as a PR, in none of `main`, `staging`, `Dev`). That branch is read
only here. This change carries the design onto current `Dev`, re-proves it, and closes the gaps listed in section 3.

## 1. Outcome and authority

When a return is credited, the sale's commission drops by the returned share of the sale, in the commission rows and in
the profit reports, in the month it happens. Voiding the credit puts it back.

**Settled decisions (not reopened here)**

- A return takes commission back in proportion; 10 ordered, 6 billed, 2 returned means commission on 4. (`DECISION_LOG`
  2026-08-09 recovered 2026-10-13; reaffirmed 2026-11-13 and 2026-12-03.)
- Commission counts in profit when its sale is invoiced, by the share billed (`DECISION_LOG` 2026-11-13).
- A closed month's figures never change; a correction lands in the open month (M7).
- A commission correction counts on the day it happens, not in the month of the credit it corrects (Mason, 2027-01-01,
  choosing between the two; also Taha's choice of 2026-12-08). A credit of December 30 voided on January 2 leaves December
  reduced and gives the commission back in January, even while December is open.
- Commission already paid on a returned sale comes off the next payout (`DECISION_LOG` 2026-10-15). Payouts are off
  until M16. **Not built here:** a paid or batched row keeps its amount.
- Commission is on profit after the standing discount, never on tax (M4, `20270308140000`).
- Different-margin lines are prorated by revenue, as M4 and the P&L already do.

**Who acts.** Nobody gets a new action. The change runs inside the existing return-credit, void and posting
transactions. No new function is callable by a signed-in user. The new table is readable by active admins, and by the
server role the reports can run as; nobody signed in can write it. A rep can read `returned_cents` on their own rows, as
they can already read the amount.

**Files:** one migration, its record and changelog note, a smoke chain, a prover, a rollback script, and the
`rpcContracts.test.ts` entries for the private functions. No screens, no reporting UI, no payout setting, no return or
invoice function.

**New objects, and why the existing path cannot do it**

- `commissions.returned_cents`: without the amount a return took, a void cannot restore a row a writer priced itself.
- `commission_return_takebacks` (append-only): the reports recompute from today's rows, so without dated entries any
  later change would rewrite what a return took back in a closed month.

**Every way a commission amount or a counted credit changes**

| Path | Rule |
|---|---|
| `issue_return_credit` (credit memo born posted, then lines) | new line trigger settles the sale the line reverses |
| `void_invoice` on the credit, or the credit leaving the posted set or losing its lines | new triggers settle the same sale, whatever the memo's header says |
| `post_invoice`, `post_invoice_group`, unpost, void | M4's own triggers, not changed |
| `cancel_order`, `fix_delivery`, `void_commission_payment`, `_insert_commissions_for_order` | write the amount before returns, then the settle takes returns off again |
| `update_order_items`, `void_order`, `cancel_delivery` | do not settle; refused once product is delivered or returned |
| Any other function writing a commission amount | the prover lists every writer in the migrated database and fails on one not accounted for |
| Field-job commission (`invoice_id` set) | out of scope, never touched |
| Office-typed credit memos naming no sale line | not a return; change nothing |
| Direct table writes | admins already can (row security); a written amount counts as the amount before returns, and the sale settles at once. No screen does this |

A source invoice cannot be unposted, voided or edited while a live credit names it (`guard_return_credit_*`), so the
basis of a credit cannot move under it.

## 2. State and failure

**Basis.** Commission is worked out on the booked sale, so the rows measure a return in units at their **booked** price.

- `booked` = the sale's `total_price`. `billed units` = units on its posted product lines, each at its part of its order
  line's own total (so a line total rounded to the cent adds up).
- `returned units` = for each posted credit line, the units it credits on the sale line it names, at the same price. The
  credit's own cents are never used, because they carry tax and discount.
- `take` = min(billed units, booked) − min(max(billed units − returned units, 0), booked).
- A line belongs to its order line's sale, else to its invoice's (M4's rule), so a credit on an older invoice that names no
  sale still counts. A line with no order line counts at its own price, on both sides.

So 10 ordered, 6 billed, 2 returned takes 2 of 10 off a row, whatever the invoice charged. The earlier branch valued a
return at the invoice price (Taha, 8 December) everywhere. That stays for the reports, which earn by invoiced cents. For
the rows it left commission behind on a sale billed below its booking after everything came back ($80.00 of $400.00 on
100 gal booked at $10 and billed at $8), and billing above the booking could absorb a return entirely, which KI-184 rules
out. Where the invoice charges the booked price, both give the same cents.

**Rules that always hold**

1. `commission_amount + returned_cents` is the row before returns. M4's arithmetic runs on those amounts, unchanged.
2. The pending rows of a sale together lose exactly `round(their total × take ÷ booked)` cents, split by largest
   remainder. The cents taken are rounded, never the cents left. No row goes below zero.
3. `order_profit` drops by the same rounding, so a 100% split adds up to it. A row whose writer priced it on some other
   base keeps that base, through the return and its void; only its amount moves. A row whose
   amount is within five cents of its share counts as being on the sale's base, so on a very small share a slightly
   different stored base can be replaced; its amount is right either way.
4. The profit reports give back what they earned on the returned units, at the price those were invoiced. Once a sale is
   billed in full at or above its booking, they earn exactly the pending rows, to the cent. They earn zero when everything
   billed came back. A sale billed below its booking earns its lower billed share in the reports, with or without a
   return, as today.
5. Take-back entries are never edited or deleted. Each change is a new entry, dated the day it happens (America/Chicago). Only
   a bill or credit dated later than that gets its entry on its own later day, and a credit on an invoice dated ahead counts
   on that invoice's day, never before it earned anything. No entry is ever written on an earlier day,
   so no past month changes, closed or open. An entry is the difference to the right total for its day, not a mirror of an
   older entry, so a void after a later repricing still lands on the right amount.
6. Nothing is ever written into a closed month. When today's own month is closed, or closes at that very moment, a credit or
   void that would change a take-back is refused and rolls back whole.
7. A sale that never had a return credit gets exactly M4's result.

**What can still move a closed month.** The billed side of the commission is worked out from today's booked total and
profit, as it has been since `20270206110000`. A later discount, or a Cancel Remaining on a mixed-margin sale, can change
it. That is not new and not fixed here (follow-up). The take-backs added here do not move. Voiding a sale's own invoice
also takes its billed commission out of the invoice's month, as today, while the take-back's correction counts on the day of
the void; the total over both months is right.

**Existing rows.** Every sale with a live credited return is settled once by the migration. Their take-backs are
dated the day it runs (a credit dated later: its own day). No past month moves. No writer before this one reduced commission for a return, so nothing is reduced twice. Credits
that name no sale line take nothing back; they cannot be valued. `returned_cents` defaults to 0, which means "no return
has reduced this row". Code already deployed never reads or writes it.

**Timing.** The settle takes the sale's row lock first, then reads. Two credits, a credit and a post, or a void and a
credit on one sale end as if run one after the other. A replay with the same key adds nothing: the settle writes only
differences. A post that meets a credit on the same order line is refused at once by the existing guard, as today.

**Undo and history.** Each take-back entry names whoever was signed in when it was written. The credit memo and its void
keep their existing actors and audit rows. A void restores rows from `returned_cents` and adds an opposite entry. A sale
or commission row with a take-back on record cannot be hard-deleted; cancel or void it.

**Paid or batched rows.** Kept as they are. The reports still take their share back, so until M16 recovers it they show
less commission cost than was paid. Voiding the payout makes the row pending and settles it.
The same holds the other way: a row a return had reduced, then paid, keeps the reduced amount when that credit is voided,
and the reports charge it in full again. M16 has to settle both directions. Pending amounts reflect
every posted credit at once, including one dated later; only the reports wait for the date.

**Units never billed.** A return of delivered units that were never billed has a $0 credit and no memo, so it takes
nothing back, as today (X9). Billing the rest of the sale does not correct that (follow-up).

**Direct admin edits.** An admin can add, write or move a commission row directly; no screen does. On a sale with a credited return
the sale settles at once, whichever column was written and after every row's own history entry, so the rows, the reports and
the commission history stay together. `returned_cents` itself is never written by hand, not even at the value it has.

**Accepted cents.** With three or more people on a sale, a further return can move one cent between them (largest
remainder), and a tie goes by row id. The sale's total is always exact. Each amount is
rounded to the cent once. On a row already paid or batched, a later change worth about a cent can stay unbooked in the reports
until the sale's return changes again; payouts are off until M16, which settles such rows.

**Accepted edge.** A product line billed without its order line, above its booked price, can absorb part of another line's
return on the rows. Today's screens always link the line; older data may not.

## 3. What this adds to the earlier branch

1. **One rounding, not two.** In the reproduction below the earlier SQL wrote a $16.62 row, a $16.63 base, and a P&L
   take-back of $2.37 against the row's $2.38. Rules 2 to 4 remove that.
2. **The rows measure a return at the booked price**, not the invoice price (section 2, Basis).
3. **Returns are a separate step after M4's arithmetic.** The earlier SQL mixed the two, so on a discounted sale with one
   row already paid, or a row with its own base, a return or its void could leave a stale amount or base.
4. **Smaller.** M4's three triggers and its line function are not touched. Only the settle and the report are replaced.
5. A change dated in a later month that is already closed is refused, instead of being skipped.
6. A writer inventory checked against the migrated database, and the refused paths called directly.
7. The simulation's own sale as a case, and the two reports read as a signed-in admin.
8. The apply stops unless the seven M4 and report functions it rests on are the ones it was proven against. `returned_cents`
   cannot go below zero or be typed in. The server role cannot run the helpers, and the reporting login cannot read the take-backs.
9. The rollback stops by name while a paid, batched, cancelled or hidden row, or one tied to an invoice by hand, still carries a return.

## 4. Delivery

Database only, one PR into `Dev`. The deployed app is compatible on both sides of it. Recovery is a tested rollback
script, shipped later as its own reviewed migration if needed; it stops by name if a closed month holds any take-back.
After that, a fix goes forward: a new migration settles again and the corrections land in the open month.

Apply at a quiet time: it takes the month locks a month close takes, then locks invoices, orders and commissions while it runs. Each wait for a lock is at most 5
seconds; past that it stops with nothing written.

## 5. Proof cases

Each runs as a real caller through the real functions, in a disposable database with synthetic names
(`scripts/smoke/smoke-commission-follows-returns.sql` and its prover). Return cases must first fail on today's `Dev`.

- **Reproduction.** When 20 gal at $7.91 (cost $6.96) is split 60/40, the 60% payer also pays $5.08 freight, and the 40%
  payer returns 2.5 of its 8 gal: the credit is $19.78, the pending $19.00 becomes $16.62 on a $16.62 base, and the P&L
  earns $16.62. A second sale with $166.40 pending does not move. Voiding the credit restores $19.00 in both places.
- Reproduction with two reps at 50/50: $8.31 each.
- 100 gal, $400 profit, 60/40, 60 billed, 20 returned: $192 / $128, P&L $160; the other 40 billed: P&L $320.
- Standing discount; billed in full below and above the booking; two lines repriced differently; line totals rounded to the
  cent; over-billing fully returned with other product kept; two partial returns; a return after payment; a row paid
  between two returns.
- Cancel Remaining after a return, including when it writes the same dollars.
- A row paid before the return keeps its amount, and the P&L takes the share back.
- A discounted sale with one row paid: the pending row gives up its share; the void restores it.
- Billed in a closed month, returned now: the closed month does not move. Credited last month, voided now with last month
  open: last month keeps its take-back and this month gives it back.
- Today's month closed, or closing at that moment: the change is refused and nothing moves.
- The apply while a month close is under way: no deadlock. A login with default grants gets none of the new objects.
- The real Fix Delivery, refused on a delivery whose line has a credited return (Fix Delivery does not
  refuse an unaffected delivery of the same sale; it settles the sale itself); rows an older fix replaced; a hard delete refused.
- Two credits at different prices in two months: each takes back its own.
- 300 random sales, the calendar moving through month changes and closes, compared with a second calculation after every
  step: no earlier day ever changes, and the total through today and each day ahead is right, and the report itself is within half a cent per person. It must fail when any of five
  planted mistakes is put in.
- An amount a hair under a half cent rounds down. A line ordered with more than four decimals is billed in full at four.
- An admin's direct edit of one row, two rows in one statement, the row's invoice link or its sale: rows, reports and history agree.
- A row an older writer priced on another base is reduced in proportion and keeps its base, both ways.
- Cents: three reps whose rows and reports agree to the cent; a 5-cent sale split three ways never goes
  negative; a 10-cent sale returned in parts to nothing leaves nothing.
- Part-billed and everything billed returned: the P&L earns zero.
- After a credited return, an order edit, an order void and a void of the credited invoice are refused.
- The Bottom Line P&L and Monthly Summary, run by a signed-in admin, each charge the returned share less.
- Concurrency: credit against post in both orders, two credits, void against credit, replays.
- Roles: a rep cannot read the take-backs or call a helper; an admin can read them.
- The covering chains for returns, discount, tax, Bill Split and billing behave as before.
- Apply refused outside one transaction and on a second run; rollback restores the old bodies byte for byte.

## Open business decisions

None. The dating question was Mason's and is answered in section 1. Recovery of commission already paid stays with M16.

## Challenge

`gpt-6.3-astra`, high, 2027-01-01, on the first version of this contract with the earlier SQL as a source: 92 findings.

- **Changed the design or the contract:** 1, 2, 3, 5, 7 to 12 (rounding, own-base rows, mixed paid and pending rows), 18,
  25, 34, 49, 50, 62 (triggers), 4, 20 to 24, 68, 73, 74, 85, 87 (wording that promised too much).
- **Became a proof case:** 54 to 56 (writers), 61, 65 to 67 (races and replays), 72, 75, 80 (reports as an admin), 33, 81,
  82, 84, 86, 89 to 91 (starting point, apply, closed months, rollback).
- **Disproved in code:** 13, 43, 44 (`chk_commission_amount` and the whole-cents check refuse negative or non-finite
  amounts); 30, 31, 58, 59 (`guard_return_credit_*` and `_refuse_posted_invoice_child_write` lock a credit and the line it
  reverses); 38 (`ORDER_INVOICE_LINE_INVALID`); 41 (return lots are capped at units billed); 42 (the unit helper matches
  spelling only, never a different unit); 45 (no earlier writer did this); 48 (job commissions carry no order id); 17 (a
  sale booked at $0 or less has no commission to take).
- **Existing behavior, not changed:** 6, 19, 32, 46, 47, 57, 60, 63, 64, 69, 70, 79, and 35 to 37, 39, 40 (a credit that
  names no counted sale line cannot be valued).
- **Settled by an earlier decision:** 16, 26 to 29 (M7 dating), 76, 77 (paid and batched rows are M16's).
- **Accepted, stated above:** 14, 15.
- **Declined:** 51 to 53 (the writer rules above), 71 (the screens print the stored amount), 78 (the credit memo and its
  void carry the actor and reason), 83 and 88 (no live data was read; the release apply counts first), 92 (the delete
  guard covers the two tables that hold the history).

Database reviews of the built change, 2027-01-01 (two Claude reviewers): a rollback that could not finish, a sale billed
below its booking, and a void in a later month were real and are fixed above. (The last was first fixed by dating each
correction in its credit's own month; reviews kept finding faults in that, and Mason settled it on 2027-01-01: the day it happens.) The rest were fixed, became proof cases, or
are follow-ups.
