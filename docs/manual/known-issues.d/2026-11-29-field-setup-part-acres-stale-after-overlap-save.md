## 2026-11-29 — Field Setup shows pre-merge part acres until reload when drawn parts overlap

**Severity:** LOW. **Area:** Maps, Field Setup. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the #2703 Sol follow-up PR (found by its new save-and-reload walkthrough check).

When two parts of a field boundary overlap, `set_field_boundary` merges the overlap on save (by design since `20260623130000_set_field_boundary_rpc.sql`). Saving and billing use the merged boundary. The Field Setup screen keeps showing each part's acres from before the merge until the page reloads. In the walkthrough, part 1 showed 14.75 ac after Save and 14.77 ac after reload.

The saved and billed acres are right. Only the per-part labels on screen are briefly stale. To fix it, reload the parts from `field_polygons` after a successful boundary save.
