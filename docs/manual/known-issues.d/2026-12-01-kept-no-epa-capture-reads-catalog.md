## 2026-12-01 — A job invoice line left blank for "kept no EPA number" is still captured under the product's current registration

**Severity:** LOW. **Area:** field application job invoices, restricted-use record. **Status:** OPEN.
**Owner:** Mason (field billing work). **Tracked:** #2457 follow-up (`20270413120000_job_invoice_kept_no_epa_stays_blank`).

When a job was sprayed with a product that had no EPA number, its invoice line now stays blank (Mason, 2026-12-01). The
restricted-use capture of that blank line (`_capture_invoice_line_rup`) still reads the product's current registration, as
it does for every blank line, so the capture and a posted restricted-use record can carry the number and restricted-use
status the product got after the spray. This errs toward recording a restricted-use sale, not missing one. Left alone on
purpose: the decision covered what the invoice shows, and the capture is a compliance record. Needs Mason's rule on whether
the record should follow the spray (no number) too.
