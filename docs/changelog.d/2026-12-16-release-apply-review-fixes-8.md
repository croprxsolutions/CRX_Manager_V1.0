## 2026-12-16 - Payments and Prepay Credits checks save only in a read committed transaction; Record Anyway tokens are random and warnings no longer depend on returned checks; billing activity is written only by the database; job refusals no longer reveal which jobs exist (v0.5.0 apply review 8 to 15)

- A payment or Prepay Credits check is refused (`RECEIPT_NEEDS_READ_COMMITTED`) if it is saved inside a transaction at a stricter isolation level, so the duplicate-check lookup always sees every receipt saved before it. The app always saves at the default level, so screens are unchanged.
- Each duplicate-check warning now carries a fresh Record Anyway token. It still confirms only that exact warning; a warning left open across this update just shows again.
- A sales rep now gets the duplicate-check warning for a receipt that matches one whose check was returned (admin and Office still do not), so the warning never depends on returns a rep cannot see.
- Billing activity entries are written only by the database. The four the screens used to add (write-off, return credit, Prepay Credits check, applying prepay to an invoice) are now written when the operation saves, with the same wording, and one per prepay application; an early-pay discount adds none. Signed-in users can no longer insert write-offs directly (no screen did).
- Start, Complete and offline job sync give users who cannot open jobs the same refusal for a job that does not exist as for one they may not use, instead of naming the job or how it takes stock.
- Editing a Prepay Credits check's number into another check's is always refused, even if the editor's access changes during the save.
- Applicators get the same "Not authorized" answer as Office for a batch job on Start, and offline sync no longer tells a user who lost a job whether it changed.
- A Prepay Credits check saved without a check number saves again (it was refused once the database wrote its activity entry); the entry reads "Prepay check (no number)".
- A payment or Prepay Credits save is refused (`RECEIPT_NOT_AUTHORIZED`) if the user was deactivated or lost the role while the save waited for another save of the same customer.
- Offline job sync gives applicators, Office and sales reps who do not own the job the same "not authorized" answer for a missing job, a batch job or a job they cannot complete.
- An offline job completion that was already saved under the same request (its reply was lost) now syncs as done instead of going to Office review.
- Completing a job that is not in progress tells Billing Office and applicators only "Not authorized to complete this job", not the job's status (admins and sales reps still see it).
- An offline job completion also syncs as done when the same work was completed online first under the same request, whatever order the phone listed the fields in or how it wrote the numbers.
- Offline delivery sync gives drivers, applicators and other non-admins the same "not authorized" answer for a missing delivery as for one that is not theirs, and a driver who was taken off a delivery no longer learns whether it changed.
- Voiding a payment, deleting a prepay credit, correcting a product label and saving a Brand vs Generic choice are refused, or finish first, when the admin loses access while the save is waiting for another one.
- The billed customers of a job: someone who cannot open jobs gets the same "not authorized" answer for a job that does not exist.
- A return closed at $0 with nothing to credit now shows "Return ... closed at $0: no credit issued" in the activity feed instead of "Credit issued".
- Retrying a job completion with the field acres sent as empty (null) under the same request as a completion that used planned acres is now refused instead of returning the earlier result, online and in offline sync.
