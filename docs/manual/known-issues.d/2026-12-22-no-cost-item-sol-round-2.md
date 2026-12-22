## 2026-12-22 — No-cost items: minor notes from the second Sol review of PR #4341

**Severity:** MED. **Area:** Products (no-cost items). **Status:** OPEN (same follow-up as blend tickets and Split Billing).
**Owner:** unassigned.

Sol passed the change and listed these. Reported from the code, not reproduced:

- **Totes (MED):** filling a no-cost tote from a paid bulk product moves paid stock into a product valued at $0. Refuse that fill.
- **Cost Basis section (MED):** on a marked product the page still lets an admin preview and approve a real cost before the
  database refuses it. Lock the section.
- **Lost reply, new reason (MED):** if the first mark saved but its reply was lost, a retry with a different reason reports
  success while the first reason stays. Show the saved reason.
- **Stalled request (MED):** the confirm box cannot be closed while a mark request hangs. Add a time limit.
- **Renamed while confirming (MED):** the mark does not check that the product still has the name and size shown. Send them along.
- **Retry after losing admin (MED):** an admin demoted while a retry waits can still get the first mark's saved reply. Nothing new is written.
- **Reverse script (MED):** it would overwrite a later version of a function it restores. Pin the bodies before replacing them.
- **LOW:** the screen counts some characters (emoji) twice toward the 500 limit; the rollback proof does not check that
  `no_cost_eligible` is gone.

From CodeRabbit on 2026-12-22, for the same follow-up (LOW, none reachable by staff except the last):

- `no-cost-item-reverse.sql` relies on `psql -1 -v ON_ERROR_STOP=1`; add `\set ON_ERROR_STOP on` so a refusal always stops the file.
- The same script does not check that the eight functions are still this migration's before restoring the old ones.
- The reason box counts an emoji as two characters, so a reason of 251 to 500 characters made mostly of emoji is refused on screen though the database would take it.
