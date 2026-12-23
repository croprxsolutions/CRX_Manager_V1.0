## 2026-12-22 - Season Reports: season acres and blend report screens

New page `/field-season-reports` (Spray Fields > Season Reports, admin and sales rep). Two tabs read the existing database functions `get_field_season_acres_report` and `get_field_blend_report`, which no screen called before:

- **Season acres:** acres by application service (CRX sprayer or outside applicator) and by grower, then every line with its tank products.
- **Blend report:** each product in each field load, with customer-supplied product marked, the fields it was sprayed on, and loads with no spraying logged.

Both have a season picker, Print and CSV download. One unreadable row fails the whole report instead of showing a short total. The page lists the reports' known limits in plain words; the database-side fixes stay in issue 3231. The page has no access switch of its own: it follows Job Schedule's, which is also what the database checks, so turning that off removes the menu link, the page and the data together.

No migration, and no change to the database functions. Checked in a local browser with invented data by `scripts/local-app/e2e/field-season-reports.spec.ts`. Not checked against real batch spray jobs: production has none yet.
