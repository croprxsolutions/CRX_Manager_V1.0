# Save all prices: contract (2026-12-29)

**Asked by Mason (2026-12-29):** one "Save all prices" button on a closed tank job's Billing part, in place of one press for each product.

## Today
A sales rep must save each price that comes from the job screen before invoices can be made (`FIELD_BILLING_PRICE_NOT_SAVED`). Each has its own **Save price** button. One press calls `choose_field_job_billing` with the job's `state` as shown, then reads everything again. Every save moves `state`, so a second save needs the new one. Admins are never asked.

## What changes (screen only: no migration, no new permission, no new way to set a price)
1. With two or more prices to save, the list gets one button, **Save all prices**. With one it stays as it is. The single buttons stay.
2. It saves exactly the listed prices (`source: 'job'`, the cents on screen, no reason), one at a time and in the listed order, through the same database function with all its checks.
3. The list, its order and its cents are fixed when the button is pressed. Between two saves it reads the bill again, and takes only the new `state` from it. It goes on only if what is on screen is still the same bill: the job's status, the questions, every line (product, unit, amount, price, total), each payer with their fields and lines, the split in use on each field shown, every price, rate and split choice the office saved, the billing start date, the sets billed before, and what is left to save. The choices it saved itself must still be its own (`choice_id`): someone who saves the same price over it stops it too. "Below cost" marks may change: they are not part of the price, and Make invoices asks about them itself. Otherwise it stops.
   What it cannot see: a change that alters nothing on screen, such as a new version of a tank, or an amount decided again, with the same gallons. That is harmless here, because the price saved is still the one shown, and Make invoices checks the job again on its own.
4. It stops at the first refusal, changed bill, failed read or lost answer, and never goes on to the next product. What was saved stays saved: each one is the same as a single press.
5. Whatever happened, the job is read again at the end, so the list shows only what is left. A stop says how many are confirmed as saved (nothing, when none is), at which product it stopped, and why, and says so if that last read failed. The message is kept by the panel around Billing, so it outlives the reload.
6. A lost answer is never counted as saved: "its price may have been saved too". Either button sends the same request again with the same key while the job is unchanged; on a changed job an old state is refused.
7. One wait holds every button for the whole run, and the button says how far it is. Leaving the page, or another job or person in it, ends the run after the save under way.
8. On another rep's job the "This is Rep A's job" question is asked once, before the first save. That question comes with `claude/field-rep-job-warning`: the run is one `send`, which is where that branch asks it.

## Never
- Save a price that was not on screen when the button was pressed, or a product that joined the list later.
- Choose between two prices, save a $0 price that needs a reason, or make invoices.
- Tell a rep a cost. "Below cost" shows after the save, as it does today.

## Why not one database call for all
It would be all or nothing, but needs a new write function with its own proof, review and landing order. A half-finished run here leaves nothing wrong: each saved price stands alone and the rest are still asked for.

## Proof
Unit tests for each numbered point, a browser test on the test copy with a rep and several products, and the database rows after it.

## Astra on this plan (18 findings, all settled)
Used: the frozen list, the choice's own id, the billing sets, stopping when the page is left, payers' lines, one wait, one shared request for both buttons, a message that outlives the reload, and what the comparison leaves out (above). Refuted: the list needs no second check of its own for a customer's own product or a $0 price, because the database marks a price as not saved only when it is CRX's own, above $0 and from the job screen. A line whose total rounds to $0.00 is on the list only when its cost does not round to $0.00 too: the database decides that, and this screen follows it.

## Astra on the code (10 findings, all settled)
Fixed: the start date, the reasons behind a question and the names on screen are compared too; the first lost answer no longer says "No price was saved"; no read after the page was left; the browser test's order and start date; the line about $0.00 above. Settled in writing: an amount decided again with the same gallons (item 3); the other rep's question (item 8, tested where the two branches meet); a run that was left still ends its own wait and reload, as every other write of this panel does.

Second look (7 findings): two tests now make the case they name, and the billing contract no longer lists this as to do. Left as they are, because none can save a price that was not on screen: a start date that moves in the instant between the two halves of one read (a single press has the same instant, and a job before the start date is never billed), the name of whoever billed an earlier set, and the second half of a read already under way when the page is left.

## A single Save price whose answer was lost (2026-12-29)

Its warning goes once a later reading of the bill shows that very choice saved: the same product, the same figure, from the job screen, with no reason. Who saved it does not matter, because there is then nothing left to press. While the reading does not show it, the warning stays. Nothing is sent by this, and the retry key is kept as before. The one-click split choices keep their warning as they did.
