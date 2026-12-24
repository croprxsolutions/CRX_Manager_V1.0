## 2026-12-24 - Quote price lookup for the line note (T1.4 option 2, database part)

- `20270502230000_quote_price_lookup.sql` (not applied when written) adds one read-only lookup, `get_quote_price_for_line`, for the amber "Quoted $X on Q-…" note on New Order, order edit and the chemical-sale invoice. It answers the price the customer was sent on a quote, in whole cents: the line's own quote line when the line came from one (even after the quote is accepted), otherwise the newest open quote (sent or revised, not expired) for that customer and product. A lower price, or a raise the grower agreed to, saved on the sent quote since counts only in the unit it was sent in; any other unsent change does not count. A quote moved to another customer answers nothing until it is sent to that customer. Same unit only (units the stock-unit rule treats as the same, like Unit and Ea, count as the same).
- Admin and sales reps only; Office cannot read quotes, so it gets no note. Nothing is recorded and nothing blocks a save.
- Not in this change: the price-mismatch log, reasons and report (they need Mason's rules for invoiced lines and split-bill payers; kept for after the release).
- Known limit: a quote version marked sent counts even if its email then failed.
- Proof: `scripts/smoke/prove-quote-price-lookup-real-schema.mjs`. Undo: `scripts/smoke/quote-price-lookup-reverse.sql`.
