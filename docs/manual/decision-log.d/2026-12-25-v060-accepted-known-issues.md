## 2026-12-25 — v0.6.0: release apply reviews report twenty-six known issues as tracked MEDs

**Decision (Mason, 2026-12-28, Slack DM):** "*Three rare findings (#4368, #4487, #4350):* OK to list them as known issues and fix them in the next release."

**Taha (2026-12-28, chat):** "yes to all". The question asked to accept these three known issues for v0.6.0 by number (#4368, #4487 and #4350), and also about sending messages.

**Correction for #4487 only (2026-12-28):** both answers above were given to a description that said none of the three could write a wrong acreage figure. That was wrong for #4487: the one waiting change can carry the ticket's acres, customer or field, and so reach a later spray record, order or invoice.

**Mason, on the corrected description (Slack DM, 2026-12-28):** "Yes I am ok with still releasing , thank you". The question: "Are you OK to release on Tuesday with this as a known issue, and fix it in the next release? Your review rules never let a finding that can change a money or acreage figure through, so this would be a one-time exception for this one finding, in v0.6.0 only."

**Taha, on the corrected description (chat, 2026-12-28):** "yes go ahead". The question: "Do you accept the blend ticket issue (#4487) for v0.6.0, knowing it could affect a later spray record, order or invoice, and should I send card #299 to Mason now?"

**Delete, found later (2026-12-28):** neither answer above was asked about this. A Delete from the Blend Tickets page that was already waiting when access was taken away can also still go through. The ticket then disappears from the list and could be missed for billing. It stays in the database and can be brought back, and a ticket already billed, filed or linked to an order can't be deleted this way. Both were asked again.

**Mason, on the Delete case (Slack DM, 2026-12-29):** "Yes, my OK still stands on #4487 with the delete case included. Thank you! Mason". The question: "Does your OK still stand with this included?"

**Taha, on the Delete case (chat, 2026-12-28):** "yes, send #302 to Mason now and continue without me". The question: "Do you still accept #4487 for v0.6.0 with the Delete case included, and should I send card #302 to Mason now?"

**Four more findings (2026-12-29):** the release apply reviews reported one HIGH each in four other v0.6.0 migrations: purchase order reading after a role change (#3878), a replaced label counted as current (#4314), a delivery retry after its receipt expires (#4301) and a license entered during a dispatch (#4327).

**Mason, on those four (Slack DM, 2026-12-29):** "yes, I accept all four as known issues, for v0.6.0 only, fixed in the next release." And: "For #4301 it's a one-time exception, because it can change delivery quantities." The final scope is narrower: the quantity case is in the single delivery edit, and `20270501090000` in the same release removes it, so with all 23 files in only the date of a group reschedule can be put back.

**Ticket photos, part of #4487 (2026-12-29):** a change to a stored ticket photo that was already waiting when someone lost admin access can also still replace or remove it. No screen or server function changes these photos, the rule before v0.6.0 had the same gap, and a stored photo cannot be restored from the database backup.

**Correction for #4314 (2026-12-29):** the answer above was given to a description that said it only affects matches in Brand vs Generic. It reaches further: a label review or a brand or generic choice saved there can rest on it, and on a product's chemistry it hides the hint to recheck the label and refuses a recheck with the same digits. No selling price, quote, order, invoice or stock figure uses it.

**Correction for #4350 (2026-12-29):** the first answers were not asked about this. If a kept label record were moved to another job or product, the over-the-label warning could be missing or wrong, because it would use the wrong maximum rate, and an office note saved then would keep that rate for good. The warning blocks neither closing nor billing, and no screen or function can move the record.

**Taha, on the four findings, the photos and the label maximum (chat, 2026-12-29):** "And yeah, you can say I accept all the 6 as noun issues and go ahead with all the recommended steps." The message was dictated; "noun" stands for "known". The question: "Do you accept all six as known issues for v0.6.0 only (#3878, #4314 as corrected, #4301, #4327, the ticket photos in #4487, and the label maximum in #4350), and may I send card #304 to Mason now?"

**Blend ticket retry, also #4487 (2026-12-29):** found in a practice run of the reviews, after the answers above, so nobody was asked about it before. If the same request is sent again just as its 24-hour receipt expires and is cleared, four blend ticket functions run it as a new save without the owner check. A sales rep who has lost the ticket since could put back its older field list, customers and planned acres, which a later invoice or spray record would use, set its billing mark again (no app screen calls that function), or approve or reject it again. This can write a wrong acreage or customer, so it needs its own one-time exception. The four are `save_blend_ticket_fields`, `update_blend_ticket_billing_status`, `batch_approve_blend_tickets` and `batch_reject_blend_tickets` (`20270501220000`). A repeated `save_blend_ticket` is refused as out of date.

**The same step elsewhere in v0.6.0 (2026-12-29, all 23 files read):** `create_quick_delivery` (`20270430160000`): a repeat at that moment makes a second order with its delivery, draft invoice and reserved stock (now item 20, see below). `submit_purchase_order` and `cancel_purchase_order` (`20270429170100`): the repeat is refused or changes nothing. `assign_job_applicator`, `dispatch_job_locations` and `undispatch_job_locations` (`20270430110100`): an older applicator or crew could be put back. `duplicate_quote` (its body is in `20270501100000`): a second copy of the quote, out of reach of the screens. `batch_reschedule_deliveries` (`20270429220200`): already accepted under #4301. Apart from that last one, none of these skips an access or safety check: the repeat does what every repeat does by design once its receipt has expired, and all of them are the same before v0.6.0. No other function in the 23 files has this step once all of them are in.

**Taha, on the blend ticket retry (chat, 2026-12-29):** "yes accept it, send #305 to Mason and continue without me". The question: "Do you accept the blend ticket retry in #4487 as a known issue for v0.6.0 only, and may I send card #305 to Mason now?"

**Mason, on the last four questions (Slack DM, 2026-12-29):** "yes to all four, for v0.6.0 only, fixed in the next release". They add that their agent put the four questions to them, and that their exact words to it were "Approve all four and send Taha the answer". One by one:

- **The corrected #4314:** "my OK still stands with the wider reach you described (label reviews, brand or generic choices, and the recheck hint)." The question: "Does your OK for v0.6.0 still stand?"
- **The ticket photos in #4487:** "yes, include it." The question: "Are you OK to include this in #4487, for v0.6.0 only, and fix it in the next release?"
- **The maximum label rate in #4350:** "my OK still stands with the label record case included, as a one-time exception." The question: "Because a maximum rate is a regulated figure, I'd list it as a one-time exception. Is your OK for v0.6.0 still good with this included?"
- **The blend ticket retry in #4487:** "yes, I accept it too, as a one-time exception, for the four functions you listed, including the older field list with its customers and planned acres, the billing mark, and approving or rejecting again." The question: "Because it can change planned acres and the billing mark, I'd list it as a one-time exception. Do you accept it too?"

**The label fill at the update, a separate case in #4350 (2026-12-29):** found in the reviews of the final list, after the answers above, so nobody was asked about it before. When `20270430090000` is applied, each kept label record that already exists gets its product's label values as they are that day, also when the product's EPA number has changed since the spraying. The over-the-label warning uses that maximum rate, so on such a job it could be wrong or missing, and an office note saved then would keep that rate. Only a job on the batch stock path can reach that warning, and a job's path never changes. Live had none on 2026-12-29 at 02:33:25 UTC (read-only: batch stock off, 0 batch jobs, 0 sprayed segments, 0 kept label records). The acceptance holds only while live has 0 batch jobs: the same count is read again right before this file is applied, and any batch job stops the update. The fix is due in the next release and before batch stock is turned on.

**Taha, on the label fill (chat, 2026-12-29):** "yes". The question: "May I run the two read-only queries (batch jobs and row security) on Mason's live database (rhyzpcqhnizqbxphqdkr) and, only if both results are right, record that you accept the file 7 issue for v0.6.0 only and send card #306 to Mason?" Both results were right. File 7 is `20270430090000`.

**Mason, on the label fill (Slack DM, 2026-12-29):** "Yes i accept it". The question: "It only holds while live has 0 batch jobs. Your agent would run the same count again right before file 7, and if it finds even one, the update stops there. Do you accept it too?"

**The whole over-the-label warning, and the kept label copies (#4350, 2026-12-29):** the next review accepted the label fill but found two more ways into the same weakness, so the whole path was read once. The answers above were not asked about this, and it is wider:

- **A. The warning on batch jobs.** It can use the wrong maximum rate, so it can be missing or wrong, and an office note can keep that rate. Known-issues entry item 9 lists every case found. Condition: batch stock stays off until the fix is live.
- **B. The stored copies.** From this release on, every sprayed or finished job keeps a copy of its label values, which can be from before or after the actual spraying and cannot be changed afterwards. Nothing in v0.6.0 shows or uses them, apart from the maximum rate in A. Condition: nothing starts using them until the timing is fixed and the copies already kept are dealt with.

The warning itself is in `20270502010000` (#4479). Its own review was already clean; it is named in the list for part A only, in case it has to run again. The question to Mason says so. Item 15 was added later the same day, after a repeat of its review.

**Taha, on A and B (chat, 2026-12-29):** "yes accept both, send #307 and #308 to Mason now". The question: "Do you accept parts A and B for v0.6.0 only, on those conditions and with file 19 named in the list, and may I send cards #307 and #308 to Mason now?" File 19 is `20270502010000`; #307 and #308 are numbers of messages to Mason, not pull requests.

**Mason, on A and B (Slack DM, 2026-12-29, sent through his Claude):** "yes, I accept both parts, A and B, for v0.6.0 only, as a one-time exception, on the two conditions you gave:

- Batch stock stays off until the fix is live.
- Nothing else starts using the saved label copies until the timing is fixed and the ones already saved are dealt with.

For the record, my exact words to my agent were: "yes accept both and send Taha the answer"."

The question, after a list of the cases in A and a description of B: "Do you accept both parts for v0.6.0 only, as a one-time exception?" It also said, about `20270502010000`: "Its review is already clean, but I'd name that file in the list too, for this one issue only, in case it has to run again."

**Three more in the blend ticket file, also #4487 (2026-12-29):** the release review of `20270501220000` reported one new HIGH and left one check open, after the answers above. The whole file was then read once for everything those points can reach, which made both wider and added a third. Known-issues entry item 10 has the full list:

- **A. Old access.** In a transaction that keeps an old picture of the data and is still open when someone's access is taken away, that person can keep changing tickets until it ends: approval, customer, acres, quantities, prices, billing mark, photos, and filing with its spray record and stock. A ticket filed meanwhile could still be changed. By reading the code, no app request can open such a transaction for a change.
- **B. Approval and billing mark.** Someone who may change a ticket can change its approval, reviewer, status and billing mark directly, without a reason and without an activity or audit line. A ticket could then be missed for billing, or be billed and filed without a real approval.
- **C. One request already past its check.** One filing (spray record and stock), price pick (price), or directly added, changed or removed product or field line (product, quantity, unit, rate, lot, acres) that is waiting when access is taken away still completes. For filing a batch job's ticket, access includes the Jobs page, here and in A. This small part can happen through the app's own screens.

None is new: the rule before v0.6.0 was wider. The file narrows them and closes none. Each can lead to a wrong billing, stock, quantity or acreage figure, so each needs its own one-time exception. Conditions: the fix is in the next release; live has 0 blend tickets, read again right before the file is applied, and any ticket stops the update; no blend tickets are used on live until the fix or until Mason decides otherwise; and this list is merged only after both Taha and Mason have said yes by name to everything in it, in their own words, with both answers quoted here.

The five functions that ask for access again after they write (approve, reject, save, save fields, billing mark) are not a gap of this kind: access taken away after the second check finds all changes already made, the same as a save that came just before. It is in the list as a plain fact.

**Adding a stored ticket photo (item 2, found 2026-12-29):** a practice review of `20270501220000` reported a new HIGH on `blend_ticket_images_insert`. Item 2 named only replacing and removing a photo. A photo that someone is adding while their admin access is taken away can still be stored. It can't replace a photo, it writes no money, stock, quantity or acreage figure, and no screen or server function adds photos to this store. The rule before v0.6.0 was wider.

**Correction to item 8 (2026-12-29):** the text both accepted said the active user, role and page are still checked on such a repeat. They are checked before the repeated save, not again after it.

The question to both named five parts: A, B and C as above, D for the photo addition and E for the correction to item 8.

**Taha, on A to E (Claude Code session, 2026-12-29 11:57 Dubai, answering "Do you accept A, B, C, D and E for v0.6.0 only, on the three conditions?"):** "Accept A to E"

**Mason's first message on file 18, `20270501220000` (Slack DM, 2026-12-29 05:28 UTC, sent through Mason's Claude):** "I accept skipping the file 18 findings and any others so we can get this release out faster."

What Mason had been told by then: A, and of B that `review_status` and `reviewed_by` can be changed directly. The answer covers those. Mason had not been told about C, about the Jobs page in A, or about the rest of B (review date, ticket status, billing mark, and what they can lead to), so that message is not counted for them; Mason was asked again.

**Mason, on A to E (Slack DM, 2026-12-29 12:52 UTC, sent through Mason's Claude, answering "Do you accept A, B, C, D and E as known issues for v0.6.0 only, on these three conditions, with A, B and C as one-time exceptions?"):** "Hi Taha, yes, I accept everything on file 18: A, B, C, D and E, for v0.6.0 only and on your three conditions, with A, B and C as one-time exceptions. Live still had 0 blend tickets just before 5 AM Central, and my agent will read that again right before file 18. It's ready to review file 18 as soon as you say the release PR has refreshed. Mason"

**Who entered a ticket, items 2 and 10 A (#4487, 2026-12-29):** the question on A to E did not name this. Someone who has just lost admin access could still change who entered a ticket, in one change that was already waiting, and in an old database transaction that is still open, until it ends. Live has the same gap. Both answers were first posted on [PR 4758](https://github.com/croprxsolutions/CRX_Manager_V1.0/pull/4758#issuecomment-8190076949).

**Taha, on who entered a ticket (Claude Code session, 2026-12-29, shortly before 14:43 UTC, answering "Do you accept both parts of the 'who entered the ticket' point", together with other questions):** "yes to all"

**Mason, on who entered a ticket (Slack DM, 2026-12-29 15:12 UTC, sent through Mason's Claude):** "yes, I accept that point too, about someone who just lost admin access changing who entered a ticket. It's for v0.6.0 only and on the same three conditions."

**Six more files (2026-12-29):** the clean reviews of 15 files were older than 24 hours by the time of the release, so Mason's agent ran them again on the same SQL. Six reported new HIGHs, one or two each: `20270429160000`, `20270430110000`, `20270430130000`, `20270430160000`, `20270502010000` and `20270502130000`. Items 11 to 16 of the known-issues entry describe them, in that order.

**Mason, on the six files (Slack DM, 2026-12-29 17:25 UTC, sent through Mason's Claude):** "I accept the findings on 1, 8, 12, 15, 19 and 20 for v0.6.0 only, with the fixes in the next release." The numbers are the files' places in the release: 1 is `20270429160000`, 8 is `20270430110000`, 12 is `20270430130000`, 15 is `20270430160000`, 19 is `20270502010000` and 20 is `20270502130000`. Mason's agent then sent the exact text of each finding.

**Conditions.** `20270502010000`: batch stock stays off until it is fixed. Mason (Slack DM, 2026-12-29 17:57 UTC, sent through Mason's Claude): "batch stock stays off until file 19 is fixed." `20270430130000`: live has 0 returns and 0 credit memos, read again right before the file is applied; any stops the update. In the same message, on the counts: "The fresh backup and quick counts are fine too."

**Taha, on the six files (Claude Code session, 2026-12-29, about 18:08 UTC, answering "Do you accept the findings on files 1, 8, 12, 15, 19 and 20 for v0.6.0 only, with batch stock kept off", together with a question about a message to Mason):** "yes accept them"

**Wider than the review text, asked by name.** The code was read once more for this list, and two points reach further than the findings Mason was sent. The first question did not name them, so both were asked again by name:

- **`20270430160000`:** the finding names someone who is made a driver. The same holds for someone who loses the role in another way or whose account is deactivated.
- **`20270502010000`:** the finding names rates and quantities that are too high. The products added fresh to the same tank can also come out too low, so the over-the-label warning can be missing as well as wrong, and the spray record can hold a figure that is too low. Both errors come along into a later tank that this mix is carried on into.

**Taha, on the two wider points (Claude Code session, 2026-12-29, about 18:22 UTC, answering "Do you accept the two wider points in files 15 and 19 for v0.6.0 only, with batch stock kept off", together with a question about a message to Mason):** "yes accept both"

**The question to Mason (Slack DM from Taha, 2026-12-29 18:23 UTC):** "File 15, quick deliveries: the finding says someone who is made a driver. The same goes for someone who is deactivated, or loses the role in another way, while their quick delivery is still waiting. That one delivery still goes through, and the next one is refused." and "File 19, spraying: the finding says amounts can come out too high. Products added fresh to the same tank can also come out too low, and both errors carry over into a later tank that gets this mix. So a label warning can be missing, or a spray record too low. This only affects batch jobs. … Do you accept both for v0.6.0 only, with the fixes in the next release? I found these by reading the code, not by testing."

**Mason, on the two wider points (Slack DM, 2026-12-29 18:28 UTC, sent through Mason's Claude):** "yes, I accept both the wider file 15 and file 19 findings, for v0.6.0 only, with the fixes in the next release. Batch stock stays off until file 19 is fixed."

**File 17 (`20270501100000`, 2026-12-29):** its clean review was out of date too, and the repeat reported one HIGH, before the second reviewer ran: a confirmed overage on a purchase order with only no-cost items can still record goods money to pay. Item 17 of the known-issues entry describes it.

**Mason, on the finding as reported (Slack DM, 2026-12-29 18:35 UTC, sent through Mason's Claude):** "Hi Taha, I accept the file 17 finding too, for v0.6.0 only, with the fix in the next release."

**Wider than the review text, by reading the code:** the same holds when a bill is edited, for an order that also has other products (without a question while its bills stay within 5 percent of what was received, or of the ordered total if that is lower or nothing has arrived yet), and for a bill without a purchase order.

**Condition.** No product is marked as a no-cost item until the fix is live. The database does not enforce that. Read-only on live, before and after the update, expected 0 (it also works before the file adds the column): `SELECT count(*) FROM public.products p WHERE (to_jsonb(p) ->> 'no_cost_item')::boolean IS TRUE;`

**Taha, on file 17 and its wider reach, on items 18 and 19 below, and on the extra case in `20270502010000` below (Claude Code session, 2026-12-29 22:49 UTC, answering "Do you accept the four points (three for file 17, one for file 19) for v0.6.0 only, with batch stock off and no product marked as no-cost until the fixes are live", together with a question about a message to Mason and one about a different change):** "yes to all"

**Mason, on the wider reach (Slack DM, 2026-12-29 23:18 UTC, sent through Mason's Claude, answering "Do you accept all of these, for v0.6.0 only and with the fixes in the next release? And will you hold off on marking no-cost items until then?", which also covered items 18 and 19 and the extra case in `20270502010000` below):** "Hi Taha, yes, I accept all of these for v0.6.0 only, with the fixes in the next release:" and "File 17, no-cost items: the vendor bill problem in all the places you listed (editing an existing bill, a purchase order that also has normal products, and a bill without a purchase order)." On the condition: "We won't mark any product as a no-cost item until the fix is in, and batch stock stays off."

**Sol on the condition (review of #4761 at `f9fb37208`, 2026-12-30):** one HIGH, word for word:

> **HIGH — `.claude/agents/migration-drift-reviewer.md:153` and `.claude/agents/rls-security-reviewer.md:155` — Item 17 can clear the release while the no-cost feature remains available.** The migration’s postflight verifies that no products are marked at install time. After deployment, Product Detail still lets any admin mark an eligible new product. An admin can mark water as no-cost, receive it on a PO with 100 dollars of other goods, and enter a vendor bill that includes a 4 dollar charge for the water. The 104 dollar bill is below the existing 105 percent warning threshold. Payables records the charge while the PO and product margins still carry zero cost for the water. The new exception relies on a hold that neither the product screen nor PostgreSQL enforces.

It is true in the code: after the update an admin still has "Mark as no-cost item" on a new product. The bill problem is the one above; what is new is that only the promise not to mark a product holds it back.

**Taha, on this finding (Claude Code session, 2026-12-29, about 23:37 UTC, answering "Do you accept the HIGH about the no-cost button for v0.6.0 only, with the promise as the only protection", together with a question about a message to Mason):** "yes accept it"

**Mason, on this finding (Slack DM, 2026-12-29 23:45 UTC, sent through Mason's Claude, answering "Do you accept this HIGH for v0.6.0 only, with your promise as the only protection, and will you tell your admins?"):** "Hi Taha, yes, I accept all three for v0.6.0 only, with the fixes in the next release:" and "The HIGH on #4761: our promise is the only protection for the no-cost button, and I'll tell everyone with an admin login not to use it until the fix is in." The other two of the three are the findings on `20270429160000` and `20270430160000` below.

**Two older points in the same file (2026-12-29):** item 18 was found by our own second read; item 19 was already named under item 8. No release review has reported them. They are asked and listed now because the second reviewer hasn't seen this file yet, and an addition later would mean one more list change during the release. Both were the same before v0.6.0; the file re-creates these functions with a changed $0-cost check, and this part is unchanged.

- **Item 18:** someone who loses the role or the account while their own quote conversion or booking draw waits for another row, such as a stock or product row, still gets that one through, with its order, commission and booked stock.
- **Item 19:** a repeated "duplicate quote" request, sent just as its 24-hour receipt is cleared, makes a second draft copy. The screens can't cause it.

**Taha, on items 18 and 19 (same question, 2026-12-29 22:49 UTC):** "yes to all"

**Mason, on items 18 and 19 (same message, 2026-12-29 23:18 UTC):** "File 17, the two older things: the one waiting request that still goes through after someone is made a driver or deactivated, and the second draft copy from a repeated duplicate quote."

**One more case in `20270502010000` (2026-12-29):** Sol's review of #4761 listed it as a MED that was there before that change. If the tank with the carryover that is too large also has a leftover, the actual use shown for the products added fresh to it can be too high, its 5 percent flag can be wrong or missing, and the office could pick that figure as the amount to bill. Item 15 now includes it. Batch jobs only, and none can be invoiced yet; batch stock stays off until it is fixed. *Corrected on 2026-12-30, after Sol's review of #4761: no app screen in v0.6.0 shows the actual use or its flag, or saves the amount to bill, the label warning or the label note; that takes a direct call to the database functions. What the screens can do is accept the tank mismatch and close the job, which files the wrong spray record. The reach is smaller than what was asked, not larger.*

**Taha, on this case (same question, 2026-12-29 22:49 UTC):** "yes to all"

**Mason, on this case (same message, 2026-12-29 23:18 UTC):** "File 19: the "actual used" case."

**Two more, from the practice run of the reviewers (2026-12-29):** Mason's agent ran the two apply reviewers on six files with the list of `07f509cb6`. Three files were clean with both reviewers, and `20270502010000` reported only the actual-use case above. The other two each reported something that was not on the list:

- **`20270429160000`, one HIGH (item 11, part C):** the reverse of part A. In a Repeatable Read transaction that was already open, the two newer comparison editors can save a choice over a change that another admin made with an older editor, and keep an outdated earlier choice in the history. Comparison only.
- **`20270430160000`, one BLOCKER (item 20):** the same quick delivery request, sent again just as its 24-hour receipt expires and a payment clears it, makes a second order with its delivery, commission, reserved stock and draft invoice. This step was already described above, under "The same step elsewhere in v0.6.0"; it was not on the list, because no review had reported it. It can write wrong stock and money, so it needs its own one-time exception. The file re-creates both functions with a changed role check; this step is unchanged.

The second reviewer has not read `20270429160000` and `20270502010000` in this run, because the first one stopped them. It could still report something new.

**Mason, on these two (same message, 2026-12-29 23:45 UTC, about a minute after Mason had sent the text of both findings):** "yes, I accept all three for v0.6.0 only, with the fixes in the next release:", "File 15: the repeated quick delivery right when its receipt expires." and "File 1: the comparison choice saved over a change made in the older screen."

**Taha, on these two and the three points below (Claude Code session, 2026-12-30, about 00:23 UTC, answering "Do you accept the file 1 and file 15 problems with these additions for v0.6.0 only", together with a question about messages to Mason):** "yes accept both"

**Three points that the review text doesn't name, by reading the code:**

- **Item 20:** the second delivery is a normal scheduled one. If someone completes it too, its stock leaves a second time.
- **Item 11, part D:** in the same old transaction, all four comparison editors, the two older ones too, can save a product that stopped qualifying meanwhile, for example because its generic mark was turned off. The comparison checks again each time it is read, so it shows the choice with its problem and doesn't calculate with it. The older editors did the same before this file.
- **Item 11, all parts:** the same holds in a Serializable transaction, not only in Repeatable Read, when the other admin's change was an ordinary one.

They are named so that a review doesn't take them for something new. Taha's answer is above.

**Mason, on these three points (Slack DM to Taha, 2026-12-30 01:41 UTC, sent through Mason's Claude, answering Taha's message of 00:23 UTC that asked for them by name under file 15 and file 1):** "Files 15 and 1: yes, I accept both additions for v0.6.0 only, with the fixes in the next release."

**A rule for new review findings (2026-12-30, v0.6.0 only).** Taha asked Mason (Slack DM, 2026-12-30 00:41 UTC): "*My suggestion, for v0.6.0 only:* if a review finds something new, I add it to the known-issues list without asking you first, when both of these are true:

- From the code, it's already the same in the live app today, or the app can't cause it.
- It doesn't let anyone see or change something they shouldn't, and normal use can't lead to wrong money or stock."

It also said: "I'd send you each one here the same day, and you can still say no before the updates go in. The fixes come in the next release. Anything else, I ask you first, as now. The reviews themselves stay as they are."

**Mason, on the rule (Slack DM, 2026-12-30 01:41 UTC, sent through Mason's Claude):** "New review findings: yes, for v0.6.0 only, you can add them to the list without asking me first when both of your conditions are true. Send me each one here the same day, and I can still say no before the updates go in. Anything else, please ask me first."

**The second practice run (2026-12-30, Mason's agent, five files with the list of `85bdd9061`):** `20270429160000` and `20270501220000` were clean with both reviewers. The review of `20270501100000` stopped part way, without a verdict or findings. It was repeated later that day on the same copy, with nothing changed, and was clean with both reviewers (Mason in the Slack DM, 2026-12-30 12:41 UTC, sent through Mason's Claude). It named items 17, 18 and 19. The second reviewer also left three MED notes on things it could not confirm from its packet: the row types of two tables missing in the shared TypeScript file, and no current live list to check the order against. The other two each had one new HIGH from the first reviewer, so the second one did not run on them and could still report something new:

- **`20270430160000` (item 20, now wider):** the review named a repeat whose receipt a payment clears before the first lookup; item 20 covered only the moment between the two lookups. By reading the code, it needs less than the earlier answers were asked about. Once the 24 hours are over, the function removes the expired receipt itself, so no payment and no exact moment is needed. With no receipt left, a repeat with changed details is not refused either. The result is the one already described: a second order with its delivery, commission, reserved stock and draft invoice, and the stock leaves twice if both deliveries are completed. It is the same on live today, but normal use of the screen can lead to it, so the rule above does not cover it, and both are asked by name.
- **`20270502010000` (item 21, new):** a pass can be removed after its correction has finished, in a transaction that keeps an old picture of the data. By reading the code, the same holds for eight more functions that need an open correction once the job is closed or invoiced. Two of them can't be reached in v0.6.0, because no batch job can be invoiced yet. One moves stock: most tank corrections fail by themselves then, but some go through. The app can't cause it: no app request can open such a transaction for a change, and no screen starts or finishes a correction. So normal use can't lead to a wrong figure either, and nobody gets access through the app that they shouldn't have. By our reading it meets both conditions of the rule above. It is still asked by name, because it can leave the spray record different from the job and one of the functions moves stock, so it needs its own one-time exception. That holds only while batch stock is off and live has 0 batch jobs.

**Taha, on item 20 as widened (Claude Code session, 2026-12-30, about 07:09 UTC, answering "Do you accept files 15 and 19 for v0.6.0", together with a question about messages to Mason; file 15 is `20270430160000`, file 19 is `20270502010000`):** "yes"

**Mason, on item 20 as widened and item 21 (Slack DM, 2026-12-30 13:48 UTC, sent through Mason's Claude, answering "I accept both for v0.6.0 only, with the fixes in the next release. Do you accept both too?"; file 15 and file 19 are the same two files):** "yes to both. I accept the file 15 problem (sending a quick delivery again after its 24-hour receipt has run out, or after a page reload, can make a second one) and the file 19 problem (a closed spray job changed just after its correction finishes) the way you described them, for v0.6.0 only, with the fixes in the next release."

**Taha, on item 21 (same question, about 07:09 UTC):** "yes"

**Mason, on item 21:** the same answer, quoted above.

**The page reload in item 20, asked by name:** Taha's message to Mason of 2026-12-30 07:09 UTC said: "That also matters after a reload: the page then starts a new request, so sending again makes a second delivery straight away, also on live today." Mason's answer above names it: "or after a page reload". It is the same on live today and needs its own fix, because the request then has a new key.

**Taha, on the page reload by name (Claude Code session, 2026-12-30, about 14:15 UTC, answering "Do you accept these cases for v0.6.0 only", together with a question about a message to Mason):** "yes accept them all". The question named the page reload, the class below, and the one change that was already waiting when someone's access is removed.

**A class for new findings (2026-12-30, v0.6.0 only).** **Mason (Slack DM, 2026-12-30 14:05 UTC, sent through Mason's Claude):** "For v0.6.0 only, I accept any new finding that needs rare split-second timing, a 24-hour receipt that has already run out, or a database mode the app doesn't use. You don't need to ask me about those first. Please add this to #4761 once, in whatever wording the reviews need, and fix them in the next release. I still want to stop for anything that exposes data, or that could get money or stock wrong in normal use."

**Taha, on the class, with the one waiting change (same question, about 14:15 UTC):** "yes accept them all"

**Mason, on the one waiting change (Slack DM, 2026-12-30 14:29 UTC, sent through Mason's Claude):** "yes, I accept that case too, for v0.6.0 only: if someone's access is taken away while one of their changes is already waiting, that one change still goes through. You can count it as timing. Seeing data they shouldn't still stops us, as you said."

**First finding counted under the class (final review of `20270430140000`, one HIGH, 2026-12-30):** a quote save that had to wait after its checks can still save once after the caller lost access, and an admin's waiting save can name a salesperson who stopped being eligible meanwhile. By reading the code, both need that overlap, so both count as timing. The same wait is in the quote save that is live today. Such a salesperson sees nothing more because of it, and gets no order and no commission from it.

How the reviewer lists apply it: only to the 23 files of v0.6.0, each by name and SHA-256, and the reviewer must name which of the three the finding needs and why it can't happen without it. "A database mode the app doesn't use" means Repeatable Read or Serializable. One change that was already waiting when someone's role, access or account was taken away counts as timing; reading data that someone shouldn't see never does. A finding also keeps its severity when it gives lasting access, when it can make the update itself fail or damage data, and when the reviewer isn't sure. The entries above keep their own conditions, such as the live counts.

**Item 22 (2026-12-30), a sent quote line without a unit (`20270502230000`):** in the final review the first reviewer was clean and the second had one HIGH. When both unit fields of a sent quote line are blank, the new price lookup takes the product's stock unit, so "Use $X" can be offered although the saved copy of the sent quote doesn't record which unit the price was for. It needs no rare timing, so the class doesn't cover it, and it can lead to a wrong price, so it needs its own one-time exception. It holds only while live has no such line, read right before the file goes in.

**Mason, on item 22 (Slack DM, 2026-12-30 15:36 UTC, sent through Mason's Claude; file 23 is `20270502230000`):** "I accept the file 23 finding too, for v0.6.0 only, with the fix in the next release. That's the one where a sent quote line with no unit is treated as the product's stock unit, so "Use quoted price" could be offered. My agent will count the sent quote lines with no unit on live right before file 23 goes in, and we stop if there are any. It was 0 this morning, and the quote screens and the import fill the unit in themselves. Could you add it to #4761 before I merge it?"

**Taha, on item 22 (Claude Code session, 2026-12-31, about 00:41 UTC, answering "Do you accept the file 13 and file 23 findings for v0.6.0 only, and shall I have the new #4761 pushed (with the js-yaml security update) and send message #341 to Mason by Slack DM once its checks are green?"):** "yes accept both, push #4761 and send #341 to Mason"

**Two routes the screens don't fill in, by reading the code.** First, a draft that was rolled over to a new season is emailed without a save first, and the copy takes over only one of the two unit fields. If the old line had its unit only in the other field, the emailed line has none. Its price is that day's price per stock unit, so the unit the lookup takes is the right one unless the product's stock unit is changed later. Second, an older sent version that has no unit can be restored and emailed again without a save first; the line then has that older version's price. The check right before the file therefore also reports lines with a unit only in that other field, and older sent versions without a unit that can be restored.

**The last ten reviews (2026-12-31, Mason's agent, first reviewer only so far):** four files each came back not clean, with six HIGHs in all. Of the other six, `20270429160000`, `20270430110000`, `20270430130000` and `20270502130000` were clean with both reviewers; `20270501220000` and `20270501100000` had one HIGH each (items 25 and 26).
- `20270430160000`, `20270430140000` and two in `20270502010000`: someone whose access was taken away can still start a new quick delivery, get a quote's cost figures back with a repeated save, or read office and lot trace data. All four need a transaction that keeps an old picture of the data (Repeatable Read or Serializable). In the repository only `get_load_out_snapshot` sets such a mode, for its own call, and it calls none of these functions. On live the default is Read Committed and no role changes it (read-only, by Mason's agent, reported 2026-12-31 02:21 UTC).
- `20270502010000`, the third one: item 23.
- `20270502230000`: item 24.

**What changes in the class:** a finding that needs a database mode the app doesn't use now counts as MED for v0.6.0 also when it is about reading data or about a new call after access was taken away. A finding that can happen in the app's own mode is not covered by this and still stops the release. One exception: a repeat of someone's own earlier request that was already waiting when their access was taken away, which still shows them what that request saved.

**Taha, on these six (Claude Code session, 2026-12-31 02:26 UTC, after a table of the six findings had been shown):** "yes accept them all, send the message to Mason now"

**The question to Mason (Slack DM from Taha, 2026-12-31 02:27 UTC):** the message named the six findings and the wider wording, and asked: "Do you accept these six, and that wording?"

**Mason, on the six and the wording** (Slack DM to Taha, 2026-12-31 02:50 UTC, which opens "yes to everything, for v0.6.0 only, with the fixes in the next release"): "*Files 13, 15 and the first two on file 19:* I accept them, and your wording: anything that needs a database mode these updates never run in is a known issue, reads and fresh calls included." On the third one in file 19 and on file 23: see below.

**Item 24, asked again by name,** because staff can cause it in normal use and it can put a wrong price on an order or invoice. **Taha** accepted it with the six above, and approved the separate question to Mason (same session, 02:44 UTC). **The question (Slack DM from Taha, 2026-12-31 02:44 UTC)** said that it can happen in normal use, so it is an exception to the stop rule and needs a clear yes on its own, and asked: "Do you accept file 23 on those terms, and point 2 for all 23 files, both for v0.6.0 only?" Point 2 is the wider one below. **Mason:** (same message): "*File 23:* a clear yes on its own, knowing it can happen in normal use. Until it's fixed, staff make a new quote instead of moving a sent quote to another customer."

**Wider than the review text, by reading the code:** the third finding in `20270502010000` isn't limited to the five actions the review named. The shared retry check returns a saved result after a wait without a new access check in other functions of the 23 files too, and a refusal because of changed details can carry the same person's saved result. **Taha** (Claude Code session, 2026-12-31 02:44 UTC, answering "Do you accept point 2 for all 23 files, and shall I send the message with that one-word fix to Mason by Slack DM and run the two read-only checks on Mason's live database now?"): "yes accept it, send it to Mason and run both checks" **Mason:** (same message): "*The third one on file 19:* I accept it once for all 23 files, on your terms. It has to be the person's own request with nothing new saved. If it could ever show another person's data, it still stops us."

**Items 25 and 26, asked by name.** Neither needs rare timing, an expired receipt or a database mode, so the class doesn't cover them. **Taha:** 2026-12-31 07:17 Dubai (03:17 UTC), asked "Do you accept the findings on files 17 and 18 for v0.6.0 only" as the first of four questions: "yes to all four, send it to Mason now". **Mason:** (same message): "*File 18:* I accept the new one, where a change made outside the normal save can link a blend ticket to another customer's job. There are 0 blend tickets on live, and nobody uses them until it's fixed." "*File 17:* I accept the new one, where a Stock Split error can show office staff that a product is marked no-cost. No product gets marked until the fix is in."

**Rule for staff until item 24 is fixed:** make a new quote instead of moving a sent quote to another customer. (Mason, same message.)

**Why:** an early run of the release's two apply reviewers on staging `f34cf913a` (2026-12-25) reported one HIGH in each of three v0.6.0 migrations. By reading the code, no app screen can cause #4368 or #4350, and for #4487 the only way in from a screen is Delete on the Blend Tickets page; changing acres, customer or field this way takes a request made outside the app's screens. #4368 and #4350 write no wrong money, stock, quantity or acreage figure (#4350 could attach label values and an EPA number to the wrong job or product, and only the database owner can do it). *Corrected on 2026-12-29: that is right for #4368 only. For #4350, a wrong maximum label rate can be kept in an office note; see the correction for #4350 above; the label fill at the update, the whole warning and the stored copies are separate cases, described above. And for #4487 this covers the waiting change only: the blend ticket retry above can start from the ticket page and the Blend Tickets list.* #4487 can, through one change that was already waiting when access was taken away; the next change is refused, a billed or filed ticket stays locked, and the migration is stricter than the rule it replaces. The files are already on staging, so they cannot be edited, and the apply gate accepts only a CLEAN report.

**What this implies:** the two apply reviewer charters list the twenty-six defects by object and file, for these fifteen migrations only; the reviewer must first confirm from its own packet that it has the exact file (by name and SHA-256), that the packet holds v0.6.0's whole set of 23 migrations and nothing newer, and that the file is not recorded as applied live. If any of that cannot be confirmed, the finding keeps its real severity, and a file moved into a hotfix or given a new number never qualifies. When all of that is confirmed, a matching finding is MED tagged KNOWN-ISSUE and tracked in `docs/manual/known-issues.d/2026-12-25-v060-accepted-release-review-findings.md`. This is the route v0.5.0 used (#4146). A new finding in any of the 23 files can also be MED under the class of 2026-12-30, widened on 2026-12-31, described above. Every other finding keeps its severity, and one that can write or keep a wrong money, stock, quantity or acreage figure is never covered, with seventeen one-time exceptions for v0.6.0 only: that one waiting change in #4487, the repeated blend ticket calls in #4487, the three further blend ticket gaps in #4487 (item 10, parts A, B and C, one each), the label values in #4350 (parts A and B of item 9), the repeated delivery edit in #4301, which `20270501090000` in the same release already fixes, the saved return's credit (item 13), the one waiting quick delivery (item 14), the spray figures, the actual use and the amount to bill from a carryover that is too large (item 15), the vendor bill for a no-cost product (item 17, only while no product is marked), the one waiting quote conversion or booking draw (item 18), the second quick delivery from a repeat whose receipt has expired or after a page reload (item 20), the changes to a closed job after its correction has finished (item 21, only while batch stock is off and live has no batch job), the quoted price offered for a sent line without a unit (item 22, only while live has no such line), and the price changed while a quote was with another customer (item 24, only while live has no such quote), and the stock taken again when a blend ticket saved with another customer's job is filed (item 25, only while live has no blend ticket). The list is emptied when v0.6.0 ships, and the open fixes go into the next release.

**Limits, stated openly:** the script that starts the reviewers does not tell them which release they are checking, so they confirm it from the files instead.
- Before v0.6.0 is live, a hotfix cut from `main` has none of the 23 files (checked 2026-12-28), so the exception cannot apply to it.
- After v0.6.0 is live, the apply gate refuses any of the fifteen files under its own number, because a newer migration is already applied (checked 2026-12-28 for `20270501220000`). A later release also has newer files, so the exception does not apply there either.
- The restamp carry in `scripts/write-apply-proofs-lib.mjs` can still copy a clean review to a renumbered, byte-identical file for 24 hours without asking the reviewers again. Tracked in the known-issues entry.
- So, until the list is emptied: no hotfix with any of these fifteen files, and no renumbering of them.
