## 2026-12-25 - Completing a job sprayed today saves the real time (#3269)

- On the job page's Complete Job form, choosing today as the date sprayed used to save midday, so a job completed at 9 am had a start time later than its completion. Now the server saves the real time (Mason, 2026-12-25). An earlier day is still saved as midday of that day, and the day the job was started keeps its real start.
- A job started on an earlier day and sprayed today is filed under today.
- The day in the confirm box is the day that is filed, also when the page stayed open past midnight. Sending the same request again after midnight returns the first answer.
- When a computer's clock is ahead and offers a day still to come, nothing is completed and the message says what today is and to check the computer's date. A date before 2020 is refused by the server too, as the form already did.
- Clear entries after a half-typed date fills the suggested date in again. Before, Complete stayed blocked.
- Weather readings someone types while "Use current weather" is looking them up are kept and never treated as fetched. The readings the lookup filled belong to the day they were looked up: any other date empties those boxes, also when the page stayed open overnight. A reply that lands after the form was closed or for another job is ignored (#3966), and the button waits until the place of the first field on the form is known. If that field is replaced while the form is open, the readings the lookup filled are taken out.
- A job with product amounts and no planned acres is now refused by the server too when the office form sends it. Nothing is completed and the message says to enter the planned acres.
- The office form's request must hold the acres of every field, or the server refuses it. Before, a field left out was filed at its planned acres. A job with 1,000 or more fields, products or log entries cannot be read whole by the form, so the form refuses it and says to split the fields into smaller jobs.
- Clear entries always puts back the first date the open form suggested, also after a refused try or when someone else started the job meanwhile.
- Clear entries shows as soon as there is something to clear. Closing the form with part of the date blank goes back to the last whole date chosen.
- The harvest warning looks for the harvest in the seasons of the planned day and the day sprayed, and never shows the harvest of an earlier lookup. On a job sprayed over several days it counts from the last pass logged with acres (2026-12-31).
- Weather that comes back on another day than it was asked for is not filled in, and the form says to look it up again.
- An entry in the log that holds only weather no longer suggests the date sprayed.
- Acres stored with many decimals, such as a third of a field, are filled in exactly. Before, the last digit could round up, and the server could then refuse it as more than the field has.

The phone form, saved offline work and pages opened before the update do what they did. Logged passes keep their own days and times.

Migration `20270504140000_complete_job_takes_the_day_sprayed.sql`, not applied yet. **It must be live before the page:** an older server ignores the day the new page sends and files the job under the day it was started.

Proof: `node scripts/smoke/prove-complete-job-takes-the-day-sprayed-real-schema.mjs` on a local copy of the database with invented data.

Plan: `docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md`.
