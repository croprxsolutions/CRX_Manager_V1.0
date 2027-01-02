## 2027-01-02 — Invoicing a blend ticket refuses a rate with no unit

- Creating an invoice from a blend ticket now stops when a product line has a rate and no rate unit. The message names the products and says to pick the unit, save the ticket and invoice again. Before, the invoice used the product's usual unit. Example: 2 pt an acre over 10 acres bills 2.5 gallons; guessed as 2 fl oz it billed 0.16.
- This catches older tickets that were saved before the ticket screens asked for the unit (PR 4888, PR 4896).
- The message adds that on a ticket already filed an admin presses Undo Filing first, because the application record locks the ticket's lines, and that it must be filed again before it is invoiced. On another rep's ticket it says who can pick the unit.
- Tickets whose lines all have a unit bill as before. Nothing already saved or invoiced changes.
