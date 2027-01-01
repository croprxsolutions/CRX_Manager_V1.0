## 2026-12-29 - The after-spraying notice can be sent from a job's invoice

Screens only: no Edge Function change, no new permission. They need `20270506210000_notice_farms_and_days.sql`; without it they send nothing. Mason, 2026-12-29: "Yes, add the button". Contract: `docs/plans/2026-12-29-notice-from-invoice-CONTRACT.md`.

- **Invoice made from a spray job:** a "Spraying notice" card shows who was already told and has **Send spraying notice**. It sends the job page's notice to every farm sprayed on the job, each with its own spray day, not only the one on the invoice, and does not email the invoice. A sales rep with Field Invoices on and Job Schedule off can use it.
- **Job page and invoice:** the window lists each farm with its day, and who has no email on file. The list and the earlier notices are read at the button, at Send and before each email. If something changed, nothing more goes out and the window shows the new list.
- **"Send Proof"** shows a farm only the fields it was set to pay for, with its own day. A farm with none left gets no proof and is named. When farms, days or fields changed since the first try, nothing more goes out and the proof is opened anew.
- Email addresses are blanked in the app's own error reports. The email service's own reports are an open follow-up.
- When the farm billed on the invoice is not on the list, the window says so. It does not stop the send.
- While it sends, the window stays open and blocks the page.
- An email that went out but could not be marked as sent is no longer called a failed email. One without a clear answer is not either. The shared notice names the farms.
- An earlier send, or one marked Failed that may have gone out, is always warned about.
- "Sent to {n} customers" counts customers, not sends.
- **"Send Proof" after an email that could not be recorded:** the next press records it first. If the list changed meanwhile, it stops there, so the earlier email shows as sent before anybody decides to send again.
- **Worker protection notice:** each farm with a field or a share on the job gets its own file, with only its own fields. It is not printed while a field's payers are not loaded.
- **Tank jobs** say that their weather is recorded with each pass, instead of an empty weather box. **Crew** read that the office can see which notices were sent, not that none were.

Which farms and days: `docs/plans/2026-12-29-notice-farms-and-days-CONTRACT.md`. Proof for this move to `Dev`: see the pull request. Not verified: staging or production. Older findings left open are on Mason's private findings list.
