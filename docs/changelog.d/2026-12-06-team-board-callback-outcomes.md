## 2026-12-06 - Team Board callback outcomes

From a customer- or quote-linked to-do on Team Board, staff choose how the call went, add an optional note and an optional next follow-up date. One save writes the call to the customer's Interaction History, completes the task and, with a date, creates a new task for the same customer or quote. New migration `20270418150000_record_team_callback_outcome` (function `record_team_callback_outcome`, column `customer_interactions.callback_note_id`). Ported from the parked 2026-11-27 build onto current staging.
