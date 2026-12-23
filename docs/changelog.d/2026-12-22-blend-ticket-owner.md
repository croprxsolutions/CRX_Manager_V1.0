## 2026-12-22 - Blend tickets are changed by their own rep or an admin (#3419)

- Database (`20270501200000_blend_ticket_owner.sql`): saving, approving, rejecting, filing, picking a quoted price, setting the billing status and deleting a blend ticket follow one owner rule and need the Blend Tickets page. Every rep can still read every ticket.
- Once a ticket exists, only an admin can add, replace or delete its stored photos. Uploading photos for a new ticket is unchanged.
- Blend Ticket page: another rep's ticket opens view-only with a note naming the owner. Save, Save Fields, Approve, Reject and Create App Record are off, and the quoted-price picker says why instead of opening.
- Blend Tickets list: bulk Approve and Reject count only the tickets the rep may change. Delete is off while another rep's ticket is selected, and a line says why.
- Refusals read "This blend ticket belongs to another sales rep, so nothing was changed. Only they or an admin can change it".
- The rule and why: `docs/manual/decision-log.d/2026-12-22-blend-ticket-owner.md`.
