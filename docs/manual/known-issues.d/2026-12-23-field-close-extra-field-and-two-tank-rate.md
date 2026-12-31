## 2026-12-23 — Field job close: a check that never fires, and one spray rate per pass

**Severity:** LOW (both). **Area:** Field application, batch jobs (`field_batch_stock_enabled` is off). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found 2026-12-05 on `claude/field22-taha-meds` (never merged); rechecked on staging 2026-12-23.

- **The "every named extra field needs an active pass" check can never fail.** In `_field_job_close_checks` (`20270502010000_field_25_lite_usage_and_corrections.sql`), the check starts from an active pass on an extra field and then looks for any active pass on that field, so the row it starts from always satisfies it. An extra field whose passes were all removed is not checked at all. Before changing it, decide what it should catch (for example, an extra field left with zero sprayed acres), or drop it.
- **A pass has one gallons-per-acre rate, even when it sprays two tanks.** The rate is stored on the pass (`job_applied_records.carrier_rate_gpa`), not on each tank's share (`job_applied_record_segments`). If two tanks were sprayed at different rates, both are filed at the same one. The way around it is one pass per tank, which is how the applicator phone already works. Correcting the rate means saving the whole pass again, and only an admin, the job's creator, whoever entered the pass or its named applicator may do that; other office staff cannot.

The branch's other two findings no longer apply since #4479: a planned field whose only pass has zero acres now blocks close (`FIELD_JOB_CLOSE_MISSING_FIELD`), and so does a sprayed tank with no product (`FIELD_JOB_CLOSE_PRODUCTS_EMPTY`).
