## 2026-12-04 — EPA label values: accepted follow-ups for #2952

**Severity:** MED (shared label-value clearing and its other writers remain for part 2). **Area:**
EPA and product labels. **Status:** PARTIAL. **Owner:** Mason. **Tracked:** #2952, part 2.

#2952 part 1 adds the Label Data Quality stale-save guard. The following limits from the contract
remain accepted or deferred:

- Parent correction and Setup Workbook previews do not list the label values that the future EPA
  change rule will clear.
- The server cannot prove that a newly entered value came from the product label; label verification
  remains a staff action.
- The max-rate coverage metric counts every non-null max rate, including values that may be old.
- Reprinted chemical reports can fall back to the product's current REI/PHI when the job line has no
  copy. After a correction, that can show blank or later-label values.
- EPA corrections made before the future clearing rule keep their existing label values. A read-only
  review of historical corrections remains follow-up work; there is no automatic backfill.
- Product history records committed changes but cannot reconstruct old raw spellings and may lack an
  actor for maintenance writes. Browser activity logging remains best-effort.
- A rollback that re-emits the previous trigger body cannot restore cleared values. The affected rows
  can be identified in `product_change_history` for the release window and must be re-entered from
  their labels.
- Label Data Quality never lists a product whose stored EPA is only whitespace (pre-existing): the
  registered read drops it after trimming and the missing-EPA read matches only NULL or ''.
- The database EPA normalisation and the page's comparison key may differ on non-ASCII spaces (for
  example a non-breaking space); the page now offers a spelling cleanup for any stored text that differs.
- The local proof for part 1 mirrors the page's update request instead of calling the page code, so a
  later drift between them is caught only by the page's unit tests.
- A Product Detail note explaining that REI, PHI and max rate clear after an EPA change remains a
  follow-up after #2953 merges.

## Part 2 decision pending with Mason

The database trigger change remains out of scope here. The contract recommends that Label Review
refuse a draft when its label EPA differs from the product's current EPA, and refuse a draft that
changes EPA and supplies label values in the same commit. Staff would save the EPA first, then create
a fresh draft from that label. The Setup Workbook would refuse an upload row that changes EPA and
label values together. Once that workflow decision is settled, part 2 can clear label values
unconditionally on a real EPA change without reporting cleared values as saved.
