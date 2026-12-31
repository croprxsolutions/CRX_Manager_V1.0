## 2026-12-23 - Season Reports: season acres, counted in the database

Migration `20270504180000_field_season_acres_counts_settled_work` (local candidate, not applied) and the Season acres tab on `/field-season-reports` (issue 3231; Mason gave the go on 2026-12-23).

**Season acres.** The totals now hold settled work only: finished jobs with no open correction. Acres the office finished a job with that no counted crew entry shows are counted field by field, never on top of the crew's own acres. When a job was finished with fewer acres on a field than the crew logged, the acres it was finished with count and the crew's entries are listed with that reason (Mason, 2026-12-31). Passes on open jobs, jobs being corrected and possible repeats are listed as "Not in the totals" with the reason, and so are filed blend ticket acres its job does not show. When a record names no field, the page says its acres may already be counted and does not guess. A field the crew added follows its own split on the spray day; when its split that day is not known it reads "check who pays" and is in no grower's total. The shares of a split field add up to the pass exactly. The page shows the database's answer as it comes, on screen, in print and in the CSV, and corrects nothing itself.

The product column is headed "Product on the spray record (whole pass)", because it shows the amounts filed on the spray record. They can differ from the tank amounts on the job page; a note under the report says when.

**Blend report.** The same product under two spellings of a unit ("Gal", "gal") is one line; products and companies show their current names; a load whose only products were corrected to zero stays listed at 0, unless product was carried into its tank.

Same function names, arguments and access as before. The database change goes in before the page: the new page refuses the old function's answer instead of showing its totals.

Proof: `node scripts/smoke/prove-field-season-acres-report-real-schema.mjs` (Docker, fails before and passes after), `scripts/local-app/e2e/field-season-reports.spec.ts` in a local browser with invented data. Not checked against real batch spray jobs: production has none yet.
