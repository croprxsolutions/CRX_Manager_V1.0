## 2026-12-24 - Office screens for application services (#3230)

- **Service page:** an outside company can be picked or cleared. "CRX bills the customer" is shown locked on, with the reason: invoices still charge every service's fee.
- **Vehicle page:** a new "Normal carrier rate (gal/acre)". Picking that vehicle on a job fills an empty carrier rate with it.
- **Job page:** shows who bills the service and the outside company.
  - A failed look-up of the service's vehicle shows an error with Try again. It used to look the same as a service with no vehicle.
  - A vehicle or carrier rate the user clears is not refilled by a late reply. The database puts a newly picked service's vehicle on a job that has none, so the screen says that before the save and how to leave Vehicle empty.
  - A vehicle that stopped being active after the page opened is caught on save. Nothing is saved and the message names it.
  - On another rep's job the service is locked for a sales rep, with the reason. The database already refused that change.
  - A job whose service was retired no longer reads "No service fee".

Screens only: no migration. They need `20270419180000_field_application_services.sql` live first.

Proof: `scripts/local-app/e2e/application-service-screens.spec.ts` on the local test copy, as admin and as a sales rep on their own and another rep's job.
