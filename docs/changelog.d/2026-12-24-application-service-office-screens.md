## 2026-12-24 - Office screens for application services (#3230)

- **Service page:** an outside company can be picked or cleared. "CRX bills the customer" is shown locked on, with the reason: invoices still charge every service's fee.
- **Vehicle page:** a new "Normal carrier rate (gal/acre)". Picking that vehicle on a job fills an empty carrier rate with it. Opening another vehicle, or a new one, no longer starts from the last one's form.
- **Job page:** shows who bills the service and the outside company.
  - A failed look-up of the service's vehicle shows an error with Try again. It used to look the same as a service with no vehicle.
  - A vehicle or carrier rate the user clears is not refilled by a late reply. The database puts a newly picked service's vehicle on a job that has none, so the screen says that before the save and how to leave Vehicle empty.
  - Save never waits for these look-ups. While one runs, a note says that saving now leaves out the vehicle's normal carrier rate.
  - A vehicle that stopped being active after the page opened is not filled in from its service, and gets a warning when picked by hand.
  - A vehicle's normal carrier rate that could not be read is now reported on saved jobs too.
  - On another rep's job the service is locked for a sales rep, with the reason. The database already refused that change.
  - A slow or failed read of the outside company's name no longer delays or stops a save.
  - A job whose service was retired shows that service's name instead of "No service fee".
- **New service:** when a save got no answer and the form changed before the retry, the page opens the service and asks for the later changes again. It used to say they were saved.
- **After a save that got no answer:** putting the outside company, or a vehicle's normal rate, back to its first value now saves that value. It could leave the unanswered one stored.

Screens only: no migration. They need `20270419180000_field_application_services.sql` live first.

Proof: `scripts/local-app/e2e/application-service-screens.spec.ts` on the local test copy, as admin and as a sales rep on their own and another rep's job.
