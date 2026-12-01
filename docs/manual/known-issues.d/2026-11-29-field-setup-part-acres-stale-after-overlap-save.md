## 2026-11-29 — Field Setup shows pre-merge acres until reload when drawn parts overlap

**Severity:** LOW. **Area:** Maps, Field Setup. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the #2703 Sol follow-up PR (found by its new save-and-reload walkthrough check).

When two parts of a field boundary overlap, `set_field_boundary` merges the overlap on save. Field Setup sends the parts as separate polygons (`boundaryRpcGeometry`) for this: sent as one MultiPolygon, PostGIS cut the overlap out instead, so a part inside another became a hole and the field underbilled (#2761 Sol round 4). Saving and billing use the merged boundary. The Field Setup screen keeps showing acres from before the merge until the page reloads: each part's label, and the "This field bills N ac" summary, which still adds up the unmerged parts. A 40 ac part overlapping a saved 60 ac part by 10 ac saves 90 ac but shows "bills 100 ac" until reload. In the walkthrough, part 1 showed 14.75 ac after Save and 14.77 ac after reload. Adopting a USDA boundary over an existing part (now also offered without a Mapbox key) is one way to reach this.

The saved acres, and the acres billing reads, are right. Only the Field Setup screen is stale until reload. To fix it, reload the parts from `field_polygons` after a successful boundary save.
