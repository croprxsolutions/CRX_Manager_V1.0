## 2026-12-06 — PR #3027: fix the four known gaps before shipping

**Decision (Mason, 2026-12-06):** After Luna's whole-branch round cap stopped review on PR #3027, Mason was asked whether to ship Field 2.2 with four known gaps as follow-ups and chose "Fix them first". The four: a late paper pass's price, proof payer after a billing split change, a phone retry after the 24-hour receipt expires, and the mixer job list.

**Decision (Mason, 2026-12-06):** Every active applicator sees every open batch job in the "jobs to mix for" list (field names and acres left only); spraying and saving passes stay limited to the assigned crew. Mason chose "Any active applicator (Recommended)".

**Decision (Mason, 2026-12-06):** CRX keeps a history of product catalog price changes. A pass is charged the catalog price in force on its spray day; a spray from before the history began uses the price when the history started. Mason chose "Spray-day price (Recommended)".

- These answers are the business rules behind the mechanisms Luna kept reopening; the next Luna round on this branch runs with `--after-new-approach` citing this entry.

**Decision (Mason, 2026-12-06):** A job sprayed over several days keeps one catalog price per product: the price in force on the job's first spray day (read from price history), as the Field 2.2 contract says; a product first loaded later is priced on the day it was first sprayed on the job, not the day it was loaded. Mason chose "One price: first spray day (Recommended)" after Astra round 4 and Luna found the per-job snapshot could not price each pass at its own day. This clarifies the earlier "Spray-day price" answer: it applies to the job's first spray day.

**Decision (Mason, 2026-12-06):** An applicator not assigned to a job sees in the mixer list what is needed to mix it: farm name, fields, acres left, recipe products and amounts with their source, the rig and its last load. Mason chose "What's needed to mix (Recommended)".

**Decision (Mason, 2026-12-06):** Once a tank is confirmed, product cannot be added to it on a batch job; the crew mixes a new tank (leftover carries in as before), and a correction of a typo still works. Mason chose "Block adds after mixing (Recommended)" after the mid-tank-add mechanism drew new HIGH findings for a third round (Taha MED 2, Astra r4 #1-#3), per the AGENTS.md stop rule.
