## 2026-12-06 — Team Board callback follow-ups stay with the farm (#3181)

**Decision (Mason, chat reply "A: Stay with the farm", 2026-12-06).** When a callback outcome on a quote-linked Team Board task schedules a next follow-up, that new task is linked to the customer (farm) the call was filed under, not to the quote. The original quote task keeps its quote link.

**Why.** Sol rounds 1, 3 and 4 on #3181 each found a way for a call to drift to another farm through the quote's customer. Tying the follow-up to the farm removes that path: if a draft quote is later moved to another customer, the next call still lands in the first farm's history. The cost is that the follow-up no longer opens the quote directly.

**Effect.** `record_team_callback_outcome` (migration `20270418150000`) creates the follow-up with `linked_entity_type = 'customer'`, and keeps the assignee when they are an active admin, or an active sales rep with Customers access. A Quotes-page restriction no longer drops the assignee, since the new task is not a quote task.
