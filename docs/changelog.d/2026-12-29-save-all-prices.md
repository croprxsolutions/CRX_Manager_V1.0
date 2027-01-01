## 2026-12-29 - Save all prices on a field job

On a closed tank-stock job, a sales rep who has two or more prices from the job screen to save gets one **Save all prices** button above the list. The single **Save price** buttons stay. No migration.

It saves exactly the prices on screen, one after the other, through `choose_field_job_billing`, and reads the bill again between two saves. It stops at the first refusal, lost answer or failed read, or when the bill is no longer the one that was shown, and says how many were saved and where it stopped. Prices already saved stay saved.

Contract: `docs/plans/2026-12-29-save-all-prices-CONTRACT.md`.
