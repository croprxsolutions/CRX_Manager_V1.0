## 2026-12-06 — Team Board callback outcomes ship for customer tasks only (#3181)

**Decisions (Mason, chat replies relayed through the parent session, 2026-12-06).**
1. "A: Stay with the farm": a callback's next follow-up is tied to the customer (farm) the call was filed under.
2. "C: Customer tasks only now": "Log callback outcome" ships for customer-linked Team Board to-dos only. Quote-linked to-dos keep today's flow: tick the checkbox and log the call on the customer page. Quote support is a planned follow-up.

**Why.** Sol rounds 1, 3, 4, 5 and 6 on #3181 each found a new way for a quote-started callback to drift between farms or quotes. One case is a quote moved to another farm. Another is the Stale-quotes list being unable to tell which quote a farm follow-up came from. Per the contract's same-mechanism rule, we stopped patching and asked. Limiting the feature to customer tasks removes the quote path entirely.

**Effect.** `record_team_callback_outcome` (migration `20270418150000`) refuses any task not linked to a customer with `CALLBACK_TASK_UNAVAILABLE`. The Team Board button shows only on customer-linked to-dos. The Sales Follow-ups dashboard is unchanged.
