## 2026-12-15 - Billing Office can start only at-completion jobs, not batch jobs (v0.5.0 apply review)

- Billing Office can still press Start on a job that takes its stock at completion.
- On a batch job, Start from Office is now refused with a clear message: a batch job starts with its first confirmed load or saved work pass, so its start time always comes from real field work.
- Admins, the job's own rep and applicators start jobs exactly as before.
