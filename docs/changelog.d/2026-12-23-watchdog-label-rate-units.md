## 2026-12-23 - Watchdog flags a rate over the label maximum in a different unit

**Database only.** Migration `20270502190000_watchdog_label_rate_units.sql` (local candidate, not applied) changes one of Watchdog's checks, "Over-Label Rate", to give the same answer as the job and field invoice screens:

- A rate and a label maximum in different units of one kind are converted first: dry ounces against pounds, or fluid ounces against pints, quarts or gallons. Before, Watchdog skipped the maximum whenever the units differed. A bare "oz" is fluid on a liquid product and weight on a dry one. Weight is never compared with volume, and a rate that is not per acre is never converted.
- Lines of the same product on one job are added together. When only the total is over, each line is flagged and the message gives the total.
- A bare "oz" on a dry product is no longer compared with a maximum written in fluid ounces; it was matched by its text before. No live product has such a maximum.
- A label maximum of zero counts as none on file, as on the screens. No live product has one.
- A line under its label maximum no longer carries the "3x suggested rate" flag it had only because the units differed.

It stays a warning: nothing is refused, and a flagged job's invoice can still be posted on its own. As before, a job with an open flag stays out of Office Cockpit's "Post all clean" until someone dismisses the flag. The flag covers past jobs too; live had no jobs on 2026-12-23, so no new flag would appear.

The sweep `refresh_watchdog_flags` also accepts an optional retry key, `p_idempotency_key`, as every other writer does. The screens are unchanged.

Fixes and removes the known issue `2026-12-22-watchdog-label-rate-units.md`.

Proof: `scripts/smoke/prove-watchdog-label-rate-units-local.mjs` on a local database (old answers first, then new), including a comparison with the screen's own code over a grid of units. Smoke chain: `smoke-watchdog-label-rate-units.sql`.
