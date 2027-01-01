# Behavior contract: office screens for application services (issue 3230)

Read at `3bf1e5662c`. Screens only: no migration, grant or permission change. Database: `20270419180000_field_application_services.sql`, not redefined by any later migration.

## Facts

- `admin_save_application_service` refuses `p_bills_customer = false` (`SERVICE_NOT_BILLED_NOT_YET`). It accepts any live vendor except the protected Customer row as the outside company.
- `_copy_job_application_service` runs on a job insert and when a job's service changes. It copies the billing flag and outside company, and **fills an empty Vehicle with the service's active vehicle**. A save that leaves the service alone never touches Vehicle.
- It refuses a service change by a signed-in non-admin who did not create the job (`APPLICATION_SERVICE_OWNER_ONLY`).
- `save_job` does not check that a sent vehicle is still active. `admin_save_application_service` returns the first service for a create retried under the same key, even when the form changed. `vehicles.default_carrier_gpa` has no database reader; only the job screen offers it.

## Decisions used

- Mason, 2026-12-06: a service cannot be saved as "not billed" until invoices skip its fee; only the job's own rep or an admin changes a job's service. Mason's field rule: prefer a note over a block.

## Rules

| # | Rule |
|---|---|
| 1 | "CRX bills the customer" shows the saved answer, is always locked, and says why. The screen never sends a value for it. An answer that could not be read shows as a failure, not a ticked box |
| 2 | Outside company can be picked or cleared. The Customer row is not offered. A list, setting or company name that failed to load is named as a failure and is never saved back |
| 3 | The vehicle page has "Normal carrier rate (gal/acre)": blank, or a plain number from 0.001 to 1,000,000, so `1e2` is refused as on a job. It is sent only when the user changed it, so a newer rate from another tab survives. A half-typed number is refused. If it could not be read it is locked and left out of the save |
| 4 | On another rep's job a sales rep sees the service, locked, with the reason. Admins and the job's own rep are unchanged |
| 5 | Picking a service fills an empty Vehicle; never one picked by hand. A vehicle the previous service filled leaves at once, with its rate. The fresh look-up decides which vehicle, not the list read when the page opened. Going back to the saved service fills nothing, as in the database |
| 6 | An answer about the service's vehicle counts only for the request made for this choice. A failed look-up of the service's vehicle shows an error with Try again. Saving stays allowed; the note says the vehicle may be added. |
| 7 | A cleared Vehicle stays cleared on screen while the service is unchanged, whatever arrives late and whichever customer is picked. When the database will fill it on this save, the screen names the vehicle first and says how to leave it empty |
| 8 | A carrier rate cleared after the service pick stays cleared when that service's vehicle arrives late |
| 9 | A vehicle is checked when it is chosen, by the reads that already run then. One that is not active is not filled in from a service, and leaves again if its rate read finds it inactive; picked by hand it gets a warning. Neither stops a save. A vehicle already saved on the job gets no warning |
| 10 | When a chosen vehicle's normal rate could not be read and the job has no rate, the screen says so, on new and saved jobs |
| 11 | A new service retried after a lost reply is opened with a warning to check it and re-enter later changes, unless the form is the only one sent so far. Visiting another service in between does not lose the warning |
| 12 | After a save with no answer, what is stored is not known. The next save sends the outside company, or the vehicle's normal rate, if the unanswered one changed it |
| 13 | No look-up holds Save. While one runs, a note says what a save now would miss: the normal carrier rate. An answer that arrives during a save waits until the save ends |
| 14 | The outside company's name is read by its own line on the screen, after the job is open, so it can never stop or delay a save |
| 15 | Each vehicle, and a new one, opens on its own form. Nothing carries over |

A job saved within the moment a look-up takes can be stored without the vehicle's normal carrier rate. The rate box is then blank, and can be filled and saved again. A vehicle retired between the choice and the save can still be saved. Nothing about money or stock depends on it, and a check inside the save could stop a retry from finding its own receipt, or start a save after the form was left.

## Switches

`APPLICATION_SERVICE_BILLING_DB_READY` and `VEHICLE_CARRIER_DEFAULT_DB_READY` waited for the columns above. They are on `Dev` and staging, and every control behind them works with this change, so both go on.

## Proof

Component tests for each rule, with late replies, failed look-ups and a retired vehicle, and `scripts/local-app/e2e/application-service-screens.spec.ts` against the real schema as admin and as a sales rep on their own and another rep's job.

## Left out

Saving a "not billed" service (needs the fee change by its owner); the season acres and blend reports (another lane).
