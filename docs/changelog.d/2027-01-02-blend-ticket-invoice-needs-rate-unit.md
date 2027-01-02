## 2027-01-02 — Invoicing a blend ticket refuses a rate with no unit

- Creating an invoice from a blend ticket now stops when a product line has a rate and no rate unit. The message names the products and says to pick the unit, save the ticket and invoice again. Before, the invoice used the product's usual unit. Example: 2 pt an acre over 10 acres bills 2.5 gallons; guessed as 2 fl oz it billed 0.16.
- This catches older tickets that were saved before the ticket screens asked for the unit (PR 4888, PR 4896).
- An application record locks the ticket's lines, so for a ticket already filed the message gives the steps in order: Undo Filing, pick the unit and save, Create App Record, then the invoice. On another rep's ticket it says to ask an admin.
- The Create Invoice question now says when the ticket has no application record, and to file it first if it has been sprayed. It is a reminder and blocks nothing. It waits until every rate has its unit, so nobody is told to file an incomplete record.
- The Undo Filing question says the new record copies each product's EPA number and restricted-use setting as they are now.
- Tickets whose lines all have a unit bill as before. Nothing already saved or invoiced changes.
