## 2026-12-22 — A saved recipe stores its rate without the unit it was written in

**Severity:** MED. **Area:** Jobs, recipes. **Status:** OPEN.
**Owner:** unassigned.

`blend_recipe_items` has `rate_per_acre` but no rate unit. Since the job line change of 2026-12-22, a loaded recipe line leaves Rate Unit blank and the job cannot save until a person picks one, so a rate is never guessed. A person can still pick the wrong unit, and the screen cannot tell. The fix is a `rate_unit` column that `save_blend_recipe` writes and the job screen reads, with existing rows left blank so they keep asking. Do it after PRs 4491 and 4499, which change how records save. Production held no recipe items on 2026-12-22.
