## 2026-12-01 - Crew prints and Job Detail no longer pair a job with chemicals from a different save

- Applicator Job Detail, the field sheet, the loader worksheet and the chemical report read a job and its chemicals in two requests. If an office user saved the job between them, the sheet could show the old acres with the new chemical amounts.
- Now the job's `updated_at` is checked before and after the two requests; if it moved, the pair is read again (up to three times), and after that the screen or print stops with "This job changed while it was loading" instead of showing a mixed sheet. Office users are unchanged.
- No database change. Helper: `src/lib/crewJobSnapshot.ts`. Known limit: a writer that changed chemicals without touching the job row would go unseen; the only writer today is `save_job`.
- Closes and deletes the known issue `2026-11-26-crew-print-two-read-snapshot`.
