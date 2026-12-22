## 2026-12-22 - Blend Ticket detail waits for slow replies correctly (#3492, #3491, #3463)

- The ticket cannot be edited while an invoice is being created or a quoted price is being saved, so the refresh afterwards can no longer drop something typed in between. It unlocks when that finishes or is refused.
- Approve and Reject can be sent only once while the first reply is pending, so one review writes one activity entry. A failed review can be tried again.
- Save Changes is ready again as soon as the ticket has refreshed. The duplicate-ticket check runs on its own and still shows its warning.
- The Blend Tickets breadcrumb still works while a review or an invoice is waiting.

Screen only: no database, pricing or approval rule changed.
