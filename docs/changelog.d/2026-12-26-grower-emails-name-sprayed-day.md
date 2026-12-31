## 2026-12-26 - Emails after spraying name the day the field was sprayed (#4681)

- "Your field was sprayed", sent from a field invoice, showed the day the job was planned. It now shows the day on the filed spray record.
- "Your field application is complete", sent from the job page, now does the same for a job sprayed from tanks. It showed the day the job was started or planned.
- A job sprayed on several days shows the last one, the day it was completed. Passes taken out and fields with 0 acres do not count.
- The proof from the invoice gives each grower the last day of their own fields. The preview, and the email from the job page, show the job's last day.
- If the day cannot be read, nothing is sent and the screen says so. With no filed record the day is the one shown before.
- What the proof counts from its date follows the day sprayed too.
- For an ordinary job the proof states the acres filed for each field and leaves out a field filed at 0. It showed the size of the field when no pass was logged (2026-12-31).

No database change: the screen sets the day and the acres after `get_job_proof_data` answers.

Proof: `node scripts/local-app/walkthrough.mjs test sprayed-day-emails.spec.ts` on a local copy with invented data. Every email request is caught in the browser. Not verified: a real email (the send itself is unchanged).
