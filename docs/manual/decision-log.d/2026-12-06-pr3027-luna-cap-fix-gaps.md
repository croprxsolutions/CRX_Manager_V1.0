## 2026-12-06 — PR #3027: fix the four known gaps before shipping

**Decision (Mason, 2026-12-06):** After Luna's whole-branch round cap stopped review on PR #3027, Mason was asked whether to ship Field 2.2 with four known gaps as follow-ups and chose "Fix them first". The four: a late paper pass's price, proof payer after a billing split change, a phone retry after the 24-hour receipt expires, and the mixer job list.

**Decision (Mason, 2026-12-06):** Every active applicator sees every open batch job in the "jobs to mix for" list (field names and acres left only); spraying and saving passes stay limited to the assigned crew. Mason chose "Any active applicator (Recommended)".

**Decision (Mason, 2026-12-06):** CRX keeps a history of product catalog price changes. A pass is charged the catalog price in force on its spray day; a spray from before the history began uses the price when the history started. Mason chose "Spray-day price (Recommended)".

- These answers are the business rules behind the mechanisms Luna kept reopening; the next Luna round on this branch runs with `--after-new-approach` citing this entry.
