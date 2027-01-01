## 2026-12-29 - The notice before spraying tells the farms with work still expected

New migration `20270507020000_before_spraying_notice_farms.sql` (not applied anywhere). The screens that show the list go in with it, in the same step: it is never applied without them, on the live system or in the practice app.

- **Tank-stock jobs:** the notice goes to the farms on the Field Setup split of each field that still has work expected, by the field-work screen's own count. Before, it could go to a farm that will not be billed, and it missed the farm of a field the crew added with acres left. A farm whose fields are all finished is not told.
- **Ordinary jobs:** nothing changes, except that a field with no split goes to its owner, as Split Billing bills it.
- With no acres left on any field nobody is told, and the refusal says why. A job with no fields still tells its customer.
- A repeated try gets its first answer, less any farm that no longer qualifies, and never a new farm. When none is left it is refused (`NO_RECIPIENTS_LEFT`).
- The activity line names the job's customer only when that farm was told.
- A new read, `preview_job_pre_notice`, gives that list before sending: farm names, the job's date, who has no email on file, and what to check first (a possible double entry, acres left on spots with no field linked, a farm that is only on the job's own split).

**On the job page** (needs that migration; without it the page sends nothing):

- The window names the farms that get the email and the job's saved date, and says what to check first: a date that has passed, a job marked done, no fields, a possible double entry, acres left on spots with no field linked, a farm that is only on the job's own split. These are warnings; none of them stops the notice.
- It names who was told before and is told again, who was told before and is not on the list, who has no email on file, and an earlier try marked Failed that may have gone out.
- The list and the earlier notices are read at the button and again at Send, and what the server saved is compared before the first email. If a farm was added or removed, a farm got its first email address or lost it, or the date changed, nothing is sent and the window shows the new list; the same when only a warning changed. While that runs, the form and Save, Cancel Job, Start Job and Complete Job are held. One address replaced by another is not noticed. A slow or failed check sends nothing, and a step that never answers lets the page go again; the next press finishes the same try.
- The email gives the job's saved date, not the one on the form.
- A farm name with a `$` in it is written as it is.
- An email that went out but could not be marked as sent is marked at the next press of the button, also when the list changed meanwhile.
- The list is read again before each further email; the rest waits when the farms or the date changed, or when the job can no longer be told.

**Left over from the notice after spraying:** an email that went out is recorded also when the list or the job cannot be read; "Send Proof" reads the notice list before the filed figures, and reads the notice log again after a lost answer. The worker protection notice is not printed for a farm whose name the page does not show, and a notice of several files marks the job printed only after the person says that all files arrived.

Contract: `docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md`. Proof: `scripts/smoke/prove-before-spraying-notice-farms-real-schema.mjs`, on a disposable database. The screens: `src/pages/JobDetail.preNotice.test.tsx`, on the real page with faked answers. The browser walk `scripts/local-app/e2e/prenotice-farms.spec.ts` passes on the local test copy. Not verified: staging or production.
