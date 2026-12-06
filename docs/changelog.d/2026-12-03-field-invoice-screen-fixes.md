## 2026-12-03 - Field invoice display and save recovery

Reopened field invoices show the applied quantity and unit. Split invoices show the amount applied across the group's acres. After a partial save on a new invoice, the form stays open with its typed details and assigned invoice number. Save again retries the same invoice. The latest field lookup supplies the payer names and price-tier hint.

When a split draft save commits and its reply is lost, the open editor can recover that draft and save the correction to it. Posting still requires the corrected draft’s saved totals to load. If an unanswered create has aged past the receipt lifetime, staff are directed to check saved drafts before creating another.

Vitest covers the editor behavior with simulated server replies. Browser and database verification remain for handoff.
