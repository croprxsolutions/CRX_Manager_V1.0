## 2026-12-22 - Season Reports: season acres and blend report screens

New page `/field-season-reports` (Spray Fields > Season Reports, admin and sales rep). Two tabs read the existing database functions `get_field_season_acres_report` and `get_field_blend_report`, which no screen called before:

- **Season acres:** acres by application service (CRX sprayer or outside applicator) and by grower, then every line with its tank products. A product that CRX and the grower both supplied shows how much of it was the grower's.
- **Blend report:** each product in each field load, with customer-supplied product marked, the fields it was sprayed on, and loads with no spraying logged.

Both have a season picker, Print and CSV download. One unreadable row fails the whole report instead of showing a short total. Two gaps in the season acres function are covered on the page (`src/lib/fieldSeasonAcresChecks.ts`): finished jobs whose acres came from Complete Job with no crew entry are listed field by field, with their acres, as not counted, and a field the crew added shows "Crew-added field: check who pays" in place of a grower, so its acres count for the service but in no grower's total (Mason, 2026-12-23). The other known limits are stated in plain words on screen, in print and in the CSV; the database-side fixes stay in issue 3231. The page has no access switch of its own: it follows Job Schedule's, which is also what the database checks, so turning that off removes the menu link, the page and the data together.

No migration, and no change to the database functions. Checked in a local browser with invented data by `scripts/local-app/e2e/field-season-reports.spec.ts`. Not checked against real batch spray jobs: production has none yet.
