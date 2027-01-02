## 2027-01-02 — Blend tickets: a switched-off service still bills, and a recipe's rate unit is asked for

- Creating an invoice from a blend ticket now charges the per-acre fee of the ticket's application service, even when the service was switched off first. Before, the fee was left out without a message. Jobs already worked this way.
- The ticket page shows such a service by name with "(switched off)" instead of "Saved service unavailable". It is not offered on other tickets.
- Picking a recipe on a new manual blend ticket no longer fills in a guessed rate unit. The unit stays blank, and the ticket cannot be saved while a line has a rate and no rate unit. Lines typed by hand follow the same rule (issue 4784, part 1). Example: 2 pt/ac over 10 acres bills 2.5 gallons; guessed as 2 fl oz it billed 0.16.
- On a new manual blend ticket, picking or changing the product on a line clears its rate unit, so it is picked again.
- Invoices already made and tickets already saved do not change.
