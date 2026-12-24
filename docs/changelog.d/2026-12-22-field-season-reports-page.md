## 2026-12-22 - Season Reports: blend report screen

New page `/field-season-reports` (Spray Fields > Season Reports, admin and sales rep). It reads the existing database function `get_field_blend_report`, which no screen called before, and lists each product in each field load, with customer-supplied product marked, the fields it was sprayed on, and loads with no spraying logged.

It has a season picker, a date range, Print and CSV download. One unreadable row fails the whole report instead of showing a short list. The known limits are stated in plain words on screen, in print and in the CSV; the database-side fixes stay in issue 3231. The page has no access switch of its own: it follows Job Schedule's, which is also what the database checks, so turning that off removes the menu link, the page and the data together.

The season acres report was built with it and is held back (Mason, 2026-12-23) until `get_field_season_acres_report` itself counts finished, reviewed work only.

No migration, and no change to the database functions. Checked in a local browser with invented data by `scripts/local-app/e2e/field-season-reports.spec.ts`. Not checked against real batch spray jobs: production has none yet.
