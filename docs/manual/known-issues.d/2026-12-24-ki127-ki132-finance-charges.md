## 2026-12-24 — KI-132 (finance charges) and KI-127 (APR labels) resolved in this change

**Severity:** LOW. **Area:** money/AR. **Status:** PARTIAL.
**Owner:** Taha. **Tracked:** KI-132, KI-127 (T2.2).

KI-132, finance-charge part: migration `20270505090000_finance_charge_day_interest.sql` (not applied yet; proof: `prove-finance-charge-day-interest-real-schema.mjs`) makes the
run and its preview take open credit memos and unused prepayment off the overdue balance, oldest due date first,
before any interest, and charge day-counted APR interest (15 grace days by default, interest from the first day late,
no day charged twice). The reminder part of KI-132 (`get_ar_reminder_candidates` does not subtract prepay or credit and
lacks the `deleted_at` filter) is not changed here and stays open in `KNOWN_ISSUES.md`.

KI-127 (the rate is annual) is the rule in the database and on the screens in this same change: the rate is always APR,
never divided by 12, and Customer Detail and the finance charge preview label it "% APR (per year)".

Known limit (accepted, ponytail): each invoice's balance on the run date counts for every day of the period; a part
payment inside the month is not split by date. (An invoice still inside its grace at one run keeps its own days: each
invoice counts from the last run that charged it, so a second invoice is not cut short by an earlier charge on the first.)

Fixed (T2.2 Sol r1): a grace change between runs no longer charges days twice or drops them, a charge on one
invoice no longer erases or shortens another invoice's days, and a clipped back-dated re-run no longer records days it
never charged. Each charge now records which invoices it charged and the exact days (`finance_charge_coverage`);
each invoice counts only from its own recorded days, and grace only decides whether it is charged today.

Known limit (accepted, LOW, old charges): a charge written before this change has no coverage rows, so its period end
counts as charged through for the customer's invoices due before it, even ones it did not charge. Under-charge only,
and it fades out once the invoices open before this change are settled.

Finance charges run as of today only. A back-dated run (say 2 Jan as of 31 Dec) is not offered because balances can't be rebuilt for a past date; days not charged yet are picked up by the next run.
(T2.2 Sol r3: the finance charge screen always uses today and says so; the public preview and run refuse any other date
with "Finance charges run as of today. Reload the page and preview again." The back-dated skip rule of Sol r1 and r2 and its
"money moved after this date" rows are gone with it. Proof: `prove-finance-charge-day-interest-real-schema.mjs`
cases 25 and 31-33.)

Fixed (T2.2 Sol r2): the days charged on an invoice are now every day from the day after its due date through the run
date that no standing charge covers. Voiding a charge gives its days back to the next run (they were lost before).

Fixed (T2.2 Sol r3): a generated finance charge invoice can no longer be moved to another customer (its notes list the
first customer's invoices, balances and days). Changing its Bill to is refused with "A finance charge can't be moved to
another customer. Void it (post it first if it is still unposted) and run finance charges again." (Sol r4: Invoice
Detail offers Void only on a posted invoice.) Other invoices can still be re-billed.

Fixed (T2.2 Sol r2): the day-coverage records are readable only by an active admin (a deactivated admin sees none),
the internal day-calculation helper is no longer callable by the service role, and a very large, very old balance no
longer overflows the interest sum.

Fixed (T2.2 Sol r4, re-review B2): a Generate reply for an earlier opening of the finance charge screen no longer
closes a reopened screen or changes its rows or selection; a late success still says what it charged and reloads
Aging. A malformed amounts map (a bad customer id, cents like "10.08", a negative, or a value that is not text or a
whole number) is refused with "Reload the page and preview finance charges again." before anything is claimed. (Proof: case 35.)
Follow-up (open, MED, pre-existing, PR follow-up): the finance charge screen keeps Cancel and the selection active during Generate.
Follow-up (open, MED, pre-existing, PR follow-up): the finance charge screen keeps one Generate key per opening of the screen (since Sol r4 re-review; each opening starts with a fresh key), so after a lost reply a changed selection in the same opening reuses the old key and gets a request-mismatch error instead of a fresh run.
Fixed (T2.2 Sol r3 polish): a run refused for a changed total no longer uses up invoice numbers (the total is checked
before any invoice is numbered); a sales rep or Billing Office user is told they lack the role before any date or total
message; and an exact repeat of a completed Generate request (same key, same request) returns the charges it
made even once its day has passed, instead of a refusal.
Fixed (T2.2 Sol r4): Generate compares each customer's previewed amount, not one total, so two changes that cancel
out (one customer down $5.00, another up $5.00) are refused too.
Follow-up (open, LOW, PR follow-up): the finance charge screen says "the $5.00 minimum" in fixed text (the plan's
wording), but the minimum is the `finance_charge_min_balance_cents` setting; if that setting changes, the text is wrong.
Fixed (T2.2 Sol r2 LOW 20): `smoke-gauntlet-money-workflows.sql` compares the preview row with `IS DISTINCT FROM`, so a
missing preview row now fails the chain.

Fixed (T2.2 Sol r3, per customer since Sol r4): Generate bills exactly what the preview showed. The screen sends each
previewed amount for the customers it charges (as text, so no amount is rounded); if today's figure for any of them is different (a payment, prepay or rate changed in between), nothing is
created and the screen says "Balances changed since the preview. Preview again." and shows the new preview. A screen
left open across the release sends no amounts and is told "Reload the page and preview finance charges again." A second
run of the same preview after another run went first answers "already generated" only when every selected customer was
already charged this month; if another of them changed, it is refused as changed. After that refusal the screen keeps
the customers the admin deselected deselected. Past midnight, Generate does not send yesterday's preview: it previews
today with a fresh key and says "The date changed. Check the charges and generate again."
Fixed (T2.2 Sol r4 HIGH): a charged run now records every qualifying invoice it assessed, the ones credits or prepay
took to $0 included, so applying that prepay to a newer invoice later can't make the next run charge the older invoice
again for days already assessed (smoke case 16: January charges $6.79 for January's 31 days, not $16.88). Voiding the
charge frees those $0 days too. (Proof: `prove-finance-charge-day-interest-real-schema.mjs` cases 16, 35 and 36.)
Fixed (Mason, 25 Dec 2026, answers 10 and 11): unused prepay stops interest while it sits there. An invoice prepay fully
covered through a run that charged nothing is no longer billed for those days once the prepay is used elsewhere ($6.79,
not $16.88), and a skipped month's days are charged by the next run, each day once (smoke cases 40-49).
Two exceptions: prepay later used on an older invoice was covering that one from the day it was posted, and a check that
was returned never counted.
Known limit (accepted, LOW): the days are read from the prepay record. A mistyped prepay check deleted and entered again,
or an older prepay credit edited down, counts from the new entry (or at the new amount), so an invoice it covered before
that can be billed for those days if the prepay is then used elsewhere before the next run.
Known limit (accepted, LOW): an older invoice posted late whose balance the prepay did not fully pay still counts what is
left from its own due date, ahead of the newer invoices. An older invoice unposted and posted again counts from the new
posting day (under-charge only).
Known limit (open, business question): an open credit memo is still counted as of the run date only. A customer a credit
memo fully covered through a run that charged nothing, or through a skipped month, is billed for those days if the memo
is applied to another invoice before the next run.
Known limit (accepted, LOW): an invoice paid in full before the next run is not charged for the days it was late.
Known limit (accepted, display only): when prepay covered an invoice for part of the days, the preview's Charged on x Days
charged x rate does not reach the charge; the charge itself is right and the finance charge invoice lists each amount and its days.
Fixed (T2.2 Sol r4): a customer grace of up to 2,147,483,647 days no longer stops the preview or the run for everyone
(the grace is capped at 36,500 days in the calculation).
Known limit (accepted, LOW, Sol r4): a source invoice voided and reissued while its finance charge still stands: the
replacement invoice has no coverage, so the next run bills its days again. Void the finance charge too when reissuing.
Known limit (accepted, LOW, Sol r4): a retry of a finance charge request completed before this release gets a
request-mismatch message instead of the old receipt.
Known limit (accepted, LOW, display only, Sol r2 LOW 14): when an older invoice has no days left but absorbs credits or
prepay, the preview's Overdue and Credits + prepay columns do not add up to Charged on; the charge itself is right.
Fixed (T2.2 Sol r3 MED 9): a finance charge on many invoices lists at most 20 of them in its notes, then "...and N more
invoices", so the printed invoice is not cut off; the charge still covers every invoice (each one's days are in
`finance_charge_coverage`).
Known limit (accepted, LOW, Sol r3 MED 5): Editing a finance charge invoice's amount by hand doesn't change which days it covers (a partial waiver); `finance_charges.amount` keeps the generated figure.
Known limit (accepted, LOW, display only, Sol r3 MED 10): amounts above about $90 trillion would display rounded on
screen; stored cents are exact. The charge notes now spell out any amount (they showed `#` marks above $999,999,999.99).
Follow-up (open, LOW, Sol r3 LOW 15, PR follow-up): after the staging and live apply, re-key the
`scripts/db-invariant-sweeps/allowlist.json` `cost-exposure-review` entry for `generate_finance_charges`: its key hashes
the old four-argument signature and every helper the run reaches.
Business note (Sol r2, corrected Sol r4): voiding a finance charge frees its days, so the next run bills them again.
To waive interest, post the charge invoice and write it off (Write off on Invoice Detail) instead of voiding it.
Fixed (T2.2 Sol r4): the modal test "calls onClose when Cancel clicked" now clicks Cancel.
