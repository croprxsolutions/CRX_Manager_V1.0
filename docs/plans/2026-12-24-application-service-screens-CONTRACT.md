# Behavior contract: office screens for application services (issue 3230)

Read at `3bf1e5662c`. Screens only: no migration, grant or permission change. Database: `20270419180000_field_application_services.sql`, not redefined by any later migration.

## Facts

- `admin_save_application_service` refuses `p_bills_customer = false` (`SERVICE_NOT_BILLED_NOT_YET`). It accepts any live vendor except the protected Customer row as the outside company.
- `_copy_job_application_service` runs on a job insert and when a job's service changes. It copies the billing flag and outside company, and **fills an empty Vehicle with the service's active vehicle**. A save that leaves the service alone never touches Vehicle.
- It refuses a service change by a signed-in non-admin who did not create the job (`APPLICATION_SERVICE_OWNER_ONLY`).
- `save_job` does not check that a sent vehicle is still active. `vehicles.default_carrier_gpa` has no database reader; only the job screen offers it.

## Decisions used

- Mason, 2026-12-06: a service cannot be saved as "not billed" until invoices skip its fee; only the job's own rep or an admin changes a job's service. Mason's field rule: prefer a note over a block.

## Rules

| # | Rule |
|---|---|
| 1 | "CRX bills the customer" shows the saved answer, is always locked, and says why. The screen never sends a value for it |
| 2 | Outside company can be picked or cleared. The Customer row is not offered. A list or setting that failed to load is named as a failure and is never saved back |
| 3 | The vehicle page has "Normal carrier rate (gal/acre)": blank, or 0.001 to 1,000,000. If it could not be read it is locked and left out of the save |
| 4 | On another rep's job a sales rep sees the service, locked, with the reason. Admins and the job's own rep are unchanged |
| 5 | Picking a service fills an empty Vehicle, or one the previous service filled; never one picked by hand. Going back to the saved service fills nothing, as in the database |
| 6 | A failed look-up of the service's vehicle shows an error with Try again. Saving stays allowed; the note says the vehicle may be added |
| 7 | A cleared Vehicle stays cleared on screen, whatever arrives late. When the database will fill it on this save, the screen names the vehicle first and says how to leave it empty |
| 8 | A carrier rate cleared after the service pick stays cleared when that service's vehicle arrives late |
| 9 | On save, a vehicle that is new to the job is checked again. If it is no longer active, nothing is saved, it is taken off the form, and a message names it. A vehicle already saved on the job is not checked |

Rule 9 is a screen check: a vehicle retired in the moment between the check and the save can still be saved. Nothing about money or stock depends on it.

## Switches

`APPLICATION_SERVICE_BILLING_DB_READY` and `VEHICLE_CARRIER_DEFAULT_DB_READY` waited for the columns above. They are on staging and every control behind them works with this change, so both go on.

## Proof

Component tests for each rule, with late replies, failed look-ups and a retired vehicle, and `scripts/local-app/e2e/application-service-screens.spec.ts` against the real schema as admin and as a sales rep on their own and another rep's job.

## Left out

Saving a "not billed" service (needs the fee change by its owner); the season acres and blend reports (another lane).
