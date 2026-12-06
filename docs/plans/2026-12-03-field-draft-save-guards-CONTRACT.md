# Field billing save contract

Source is staging at `c60be5ae9` and issues #2906, #2907, #2908, and #2914. Existing editor access continues to apply for field invoices and application services.

- A field invoice draft save from the updated editor must match the location rows read for that invoice or its group. The database compares them while holding the same locks it uses for the rebuild. Every rebuild replaces those rows, so a save from any group member changes the version. The form checks that the invoice header still matches after loading the locations to catch a rebuild during the read. A stale save asks staff to reload and leaves the newer draft intact.
- A chemical line must have a positive rate. A blank or zero rate asks staff to enter a rate or explicitly remove the chemical. The entire draft save is refused, including when other lines are valid. Existing application fees and the carrier-water input follow their existing rules.
- An application service edit from the updated form must match the server timestamp the form read. The database checks it under the service row lock. A stale save asks the admin to reload. Creation requires its existing idempotency key and continues to use one receipt per key.
- A retry of a completed request returns the saved receipt before checking freshness. The invoice editor can follow a recovered receipt with changed values using the location rows that receipt actually saved. A service retry with changed values and an obsolete timestamp stops for a reload. The UI never adopts a newer version it has not loaded or saved.
- Apply the database candidates before deploying the form updates. The existing app can still save without supplying a version during rollout. The updated app sends a version on edits. The blank-rate refusal also covers existing clients and returns an actionable message.
- Prove both stale-save cases and both invalid-rate cases against the real schema with rolled-back data. Include a split invoice, replay after another write, a valid retry, and the service creation path. Screen tests cover the version sent and the error shown.

## Open billing decision

For #2908, decide whether retiring a service should keep its fee billable on jobs that already reference it or require staff to bill those jobs before retiring it. Recommend keeping the fee for existing jobs and hiding the service from new work. PR #2842 also changes the job-transfer writer.
