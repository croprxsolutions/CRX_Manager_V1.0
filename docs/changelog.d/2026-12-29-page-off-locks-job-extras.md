## 2026-12-29 - Page Access also stops the saves behind five job items

New migration `20270506200000_page_off_locks_job_extras.sql` and a change to the `send-email` Edge Function (neither is live). When an admin switches a page off for a person, that person can no longer do that page's work here:

- **Lot numbers** on a spray record follow Record Book.
- **Job tags, loader worksheets and job attachments** follow Job Schedule. An applicator assigned to the job keeps adding files and deleting their own while the page is on.
- **The notice before spraying** follows Job Schedule. **The notice after spraying** works with Job Schedule or Field Invoices, because it is sent from both. Marking a notice sent, and its email, follow the same page.
- Active admins are never stopped. Nobody gains anything, and what people can see does not change.
- A person whose page was switched off while a screen was open now reads "You do not have access to this page. Ask an administrator if you need access" on the worksheet, attachment and notice screens too. A refused delete is not shown as done.

Go live in this order: the migration, then `send-email`. Contract: `docs/plans/2026-12-29-page-off-means-off-CONTRACT.md`. Proof: `scripts/smoke/prove-field-page-locks-real-schema.mjs`, on a disposable database. Not verified: the screens against a real server, staging or production; no live apply or deploy was made.
