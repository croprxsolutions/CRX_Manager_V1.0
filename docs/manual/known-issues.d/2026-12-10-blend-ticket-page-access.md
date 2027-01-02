# Review Blend Ticket page access across the rest of the feature

The duplicate lookup follows Blend Ticket page access in #3420. Review the remaining Blend Ticket read paths for consistent Page Access enforcement as a separate change. Ticket changes and approval scope (#3419) are handled by `20270501220000_blend_ticket_owner`. Changing stored ticket photos becomes admin-only there. Reading them, creating a ticket, ticket OCR (turned off live) and the review columns keep their existing rules there; decide in the same review whether any of them should follow `can_change_blend_ticket`.
