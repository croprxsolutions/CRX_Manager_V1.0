# Review Blend Ticket page access across the rest of the feature

The duplicate lookup follows Blend Ticket page access in #3420. Review the remaining Blend Ticket read paths for consistent Page Access enforcement as a separate change. Ticket changes and approval scope (#3419) are handled by `20270501150000_blend_ticket_owner`. Include stored ticket image files, creating a ticket, ticket OCR (turned off live) and the review columns in the same review, so each follows the owner rule in `can_change_blend_ticket`.
