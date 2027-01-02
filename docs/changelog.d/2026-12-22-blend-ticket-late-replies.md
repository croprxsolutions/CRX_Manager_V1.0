## 2026-12-22 - Blend Ticket detail waits for slow replies correctly (#3492, #3491, #3463)

- The ticket cannot be edited while an invoice is being created or a quoted price is being picked and saved, so the refresh afterwards can no longer drop something typed in between. It unlocks when that finishes or is refused.
- Approve and Reject can be sent only once while the first reply is pending, so one review writes one activity entry. A failed review can be tried again.
- Save Changes is ready again as soon as the ticket has refreshed. The duplicate-ticket check runs on its own and still shows its warning.
- The other half of #3463, an image warning from one ticket showing on the next, was already fixed on staging (#3424, #3498). It now has its own test.
- The Blend Tickets breadcrumb and the Cancel button still work while a review or an invoice is waiting, and keyboard focus returns to the button used when the ticket unlocks.

Screen only: no database, pricing or approval rule changed.
