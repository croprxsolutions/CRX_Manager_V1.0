## 2027-01-02 — New manual blend ticket: a slow or unanswered save no longer leads to a second ticket

- When the reply to Create Ticket is lost and the ticket is not in the list yet, the form now keeps that ticket and offers Retry Same Ticket. Before, it started over with a new ticket number, so a first save that was only slow made a duplicate. The form still opens up again when the database clearly refuses the ticket.
- An unsettled ticket is kept until it is settled. Before, it was dropped after two hours and could be entered again. A very long note no longer loses it either. It is still limited to the browser tab it was saved from.
- A save that answers after its form was closed no longer closes the form that is open now. A pop-up says whether that ticket was saved, and the list refreshes by itself.
- When the product list fails to load while a ticket waits to be resent, the form keeps saying to press Retry Same Ticket. Before, it said to close the window.
- No database change. Contract: `docs/plans/2027-01-02-blend-ticket-fee-and-rate-unit-CONTRACT.md` › Unsettled saves.
