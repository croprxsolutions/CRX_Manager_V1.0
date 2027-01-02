# Invoicing a blend ticket refuses a rate with no unit — behavior contract

Read at `origin/Dev` 51d28ff81b (2027-01-02).

## Outcome and authority

- **Rule (Mason, 2027-01-02, "Yes, add it").** Creating an invoice from a blend ticket stops when a product line has a rate and no rate unit. Before, it billed in the product's usual unit, which is a guess: 2 pints an acre billed as 2 fluid ounces.
- **Message:** names the products and says what to do: open the ticket, pick the rate unit, save, invoice again. Same style as the two blend ticket screens (PR 4888, PR 4896).
- **Smallest change:** one check added to `create_invoice_from_blend_ticket`, beside the one that refuses a line with no rate. The rest of the body, and its arguments, settings and grants, stay the same. The ticket page words the refusal.
- **Who may act:** unchanged.

## Facts

- Reproduced on a local database with every `Dev` migration: 10 acres at 2 an acre, $40.00/Gal, usual unit fl oz. With no unit the ticket bills 0.1563 Gal, $6.25. With pt it bills 2.5 Gal, $100.00.
- The function bills rate × acres. It never reads the typed quantity or its unit, so a line with a typed quantity and no rate unit is the same guess and is refused too. The page's "quantity does not match" warning is not a safeguard for it.
- A line with no rate is already refused before this check (`BLEND_TICKET_ZERO_RATE`). A line with no product is refused after it (`BLEND_TICKET_PRODUCT_UNMATCHED`), as now, and this check skips it. So every line that is billed has a rate, a product and a unit.
- Seed and each products are refused too when the unit is blank. Both ticket screens already ask for it there.
- The application fee is not a ticket line. It has its own rate per acre and no rate unit, so it is not touched.
- **Every route from a ticket to an invoice:** this function is the only live one that bills ticket lines, and only the ticket page calls it. The order route (`create_order_from_blend_ticket`, `link_blend_ticket_to_order`) refuses everything since `20261107050000`. A job's own invoice reads the job's lines, not the ticket's.
- "No unit" is what `normalize_rate_unit` already reads as no unit: empty, only spaces or characters that cannot be seen, or only "/ac".

## State and failure

- **Nothing stored changes.** Old tickets open as before. Invoices already made keep their amounts.
- **Order of checks:** this one runs right after the missing-rate check. Every check before it (who may act, retry, approved, billed already, job already invoiced) and after it (unit cannot convert, no product, price, below cost) keeps its place. It runs before any invoice number is drawn.
- **Retry:** the retry rules do not change. A repeat of a call that already made an invoice still returns that invoice, also for a ticket that had no unit then. A refusal stores nothing, so the same key works once the unit is saved.
- **A ticket with an application record** is locked, so its unit cannot be picked until an admin presses Undo Filing. The ticket is then corrected, filed again and invoiced. The message gives the steps in that order. This is the existing way to correct a filed ticket, and its record was made from the same line without a unit. Nothing is undone by this change itself: an admin decides.
- **Billing before filing again is not blocked.** Filing and billing are separate steps in this app, and a ticket with no application record has always been billable, also after Undo Filing. A ticket can rightly have none of its own, when its job's record already covers the spraying, so a block would stop valid bills. Filing still works after the invoice, and stock is counted once (D10). So nothing is lost for good if the order is mixed up; the risk is that nobody files. The Create Invoice question therefore says when the ticket has no application record, and to file it first if it has been sprayed. It stays quiet while a rate has no unit, because the record would be filed incomplete; the refusal gives the steps then.
- **Filing again** copies each product's EPA number and restricted-use setting as they are that day, as filing always has. The Undo Filing question now says so.
- **A ticket this rep may bill but not change** (no salesperson named, entered by another rep): the message says to ask an admin to pick the unit, who always can.
- **Some lines with a unit and one without:** the whole invoice is refused, as with a missing rate or price.
- **Delivery order:** the app first, then the database change. An older app would show the database's own words, which leave out the steps for a ticket already filed. Only the database change protects an invoice: until it is applied the guess is still billed.
- **Undo:** putting the old function back brings the guess back. The undo script refuses any function body but this one, so it cannot overwrite a later change.

## Proof cases

Database (`scripts/smoke/prove-blend-ticket-invoice-needs-rate-unit-real-schema.mjs`, disposable local database):

- D1. Old body: a ticket with no unit bills $6.25 (reproduced). New body: refused with the product named, and no invoice, line, audit row, activity or retry key is written. Empty, spaces, a tab, an unseen character and "/ac" alone are all refused, and no invoice number is drawn.
- D2. The unit is then saved on the ticket page's own save, and the same ticket bills 2.5 Gal and $100.00.
- D3. Tickets whose lines all have a unit bill exactly as before: one farm, a field shared by two farms, with a service fee, and a typed quantity that does not match.
- D4. One line with a unit and two without: refused, and both are named. A line whose product name is blank is called "(unnamed product)".
- D5. A line with no rate still gets its own refusal, and a ticket with no product lines bills its fee as before.
- D6. A filed ticket is refused and its lines are locked. After Undo Filing the unit is saved, the ticket is filed again and it bills $100.00. Stock ends where one correct filing puts it.
- D7. A retry of an invoice made before the update returns that invoice and makes no second one.
- D8. A rep gets the same refusal on their own ticket, saves the unit and bills it. A driver is still refused for the role.
- D9. Apply, undo, apply again: arguments, settings and grants stay the same.
- D10. A filed ticket is undone, its unit saved and it is billed before it is filed again. Billing takes no stock. Filing then still works: one record, and stock ends where one filing puts it.

Screen (unit tests and the practice app):

- S1. The page shows the message with the product named, and on another rep's ticket says to ask an admin. Every version adds the steps for a ticket already filed, in order, because the ticket may have been filed after the page was opened.
- S3. The Create Invoice question reminds about the application record only when the ticket has none and every rate has its unit, and never blocks.
- S2. In the practice app an older ticket is refused, the unit is picked and saved, and the invoice comes to 2.50 Gal and $100.00.

## Out of scope

- A unit left over from another product. It is a real unit, so the app cannot tell it is wrong. It stays on the findings list.
- The application record and the printed ticket, which may still be made with no rate unit.
- Any other unit or price check. The ticket page's quantity note still compares an older line in the usual unit, and does not say early that the invoice will be refused.
- Invoices already billed on a guessed unit. The unit that was meant cannot be worked out from the data.

## Open business decisions

None.

## Cold challenge

Astra (gpt-6.3-astra, high), 2027-01-02: 39 points. It confirmed that the check addresses the $6.25 and $100.00 error.

- **Taken:** the order of checks was written wrong (an unmatched line is refused later, not earlier). The filed-ticket proof now files the ticket again and checks stock. Retry, delivery order and undo are stated exactly.
- **Answered from the code:** the migration differs from the newest function body by this check alone, and the undo script puts that body back; both are pinned by md5. The two places that still fall back to the usual unit can no longer be reached without a unit, because the function locks the ticket and its lines before it checks them. The ticket page does not fill in a blank unit when an older ticket is saved (PR 4896).
- **Not taken:** Undo Filing stays as it is. It is the existing way to correct a filed ticket, for admins only.
