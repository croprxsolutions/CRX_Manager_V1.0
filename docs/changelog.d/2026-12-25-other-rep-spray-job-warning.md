## 2026-12-25 — "This is Rep A's job": a warning before a rep changes another rep's spray job

Screens only: no migration, no new permission, and no change to what the database refuses. Mason's decision: `docs/manual/decision-log.d/2026-12-25-other-rep-spray-job-warning.md`.

- **Job page:** a strip says "This is Rep A's job. You can still change it." and, while the job can be started or completed there, who can do that. Save Changes and Cancel Job ask "This is Rep A's job. Go ahead anyway?" first. After "Go ahead", Save sends what is on screen and Cancel Job still asks its own question. "Go back" sends nothing and keeps what was typed.
- **Field work review, on an open or a closed batch job:** the same question comes before the first change saved there: Correct job, Finish correction, the amount to bill, Confirm no charge, Close job, and every other change the panel sends. It shares the job page's answer, so the page asks once in all. "Go back" sends nothing and leaves the form open as typed. The strip shows at every job status.
- **Applied Info on an ordinary job:** the same question comes before an entry is added, changed or removed, once per visit with the rest of the page.
- **Billing, on a closed tank-stock job:** the same question comes before the first change: Make invoices, Send back, and the price, service rate and split choices. "Try again" after a lost answer never asks, and sends the same request. Make invoices still waits for the tank check first.
- **Mixer tablet:** a strip on the tank names every other rep with a job on it. Confirm load, Correct load, Save correction and Save leftover ask first, in one message for the whole tank. "Tap Confirm load again" after a lost reply never asks again, and sends the same request.
- **Job Schedule:** Mass Edit and Delete each show one line, for example "3 of these 7 jobs belong to other reps (Rep A, Rep C)."
- Asked once per job while the page is open. Only sales reps see it. Nothing is shown when the job is the rep's own, an office-made one, or its owner is blank, inactive or could not be read. A slow or failed read never holds up a save.

Code: `otherRepJobs` in `src/lib/myRecords.ts`, `src/lib/jobOwners.ts`, `src/hooks/useOtherRepWarning.ts`, `src/components/jobs/useAskedFieldWork.ts`, `src/components/jobs/OtherRepNotice.tsx`.

Proof: unit tests for the owner rule, the read, the warning, the job page, the work review, billing and the mixer. Local browser proof `other-rep-job-warning.spec.ts`: signed in as one rep on another's jobs, against the local database, with every save read back.

Not covered: Assign to several jobs at once on the Job Schedule does not say whose jobs they are. Accepting a tank mismatch, tags, notices, dispatch and invoices do not ask; the job page strip is still in view there. The other rep is not told about a change.
