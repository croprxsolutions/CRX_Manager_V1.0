## 2027-01-02 — Invoicing a blend ticket refuses a rate with no unit

- Creating an invoice from a blend ticket now stops when a product line has a rate and no rate unit. The message names the products and says to pick the unit, save the ticket and invoice again. Before, the invoice used the product's usual unit. Example: 2 pt an acre over 10 acres bills 2.5 gallons; guessed as 2 fl oz it billed 0.16.
- This catches older tickets that were saved before the ticket screens asked for the unit (PR 4888, PR 4896).
- On a ticket that already has an application record, the message adds that an admin presses Undo Filing first, because the record locks the ticket's lines.
- Tickets whose lines all have a unit bill as before. Nothing already saved or invoiced changes.
