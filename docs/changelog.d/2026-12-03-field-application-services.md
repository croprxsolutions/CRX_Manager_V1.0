## 2026-12-03 - Field application services (database slice 2.3)

Each application service now says whether CRX bills the customer for it (every existing service stays "yes") and, for a custom applicator, which outside company does the work. Only admins change these, through the service save; a blank flag in a save keeps the saved value. For now a service cannot be saved as not billed: invoices still charge every service's fee until the parked fee change lifts this. Each rig gains a normal carrier rate (finished gallons per acre) that the job screen can prefill from.

When a job's service is set or changed, the job keeps its own copy of the service's flag and outside company, so a later change to the service never moves an old job; picking a service that has a linked rig fills the job's rig when it has none. Only the job's own rep or an admin can change an existing job's service. Existing jobs with a service were copied once as "billed" without an edit stamp.

Two office-only, read-only reports: season acres (work entries by season and service, with "billed by CRX" from the job's copy, totals by service and grower, each entry showing the products in the tank; note-only entries shown, entries the office removed in review left out) and the blend report (one row per load, product and source, with the work each load sprayed, so a load with no work stands out). No price or cost column in either.

Nothing here changes quotes, bookings, holds, commissions, invoices or chemical billing. Ships to staging first; not applied to production by this change.
