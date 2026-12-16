## 2026-12-16 - Payments and Prepay Credits checks save only in a read committed transaction; Record Anyway tokens are random; billing activity cannot be forged; Start gives one refusal for unavailable jobs (v0.5.0 apply review 8)

- A payment or Prepay Credits check is refused (`RECEIPT_NEEDS_READ_COMMITTED`) if it is saved inside a transaction at a stricter isolation level, so the duplicate-check lookup always sees every receipt saved before it. The app always saves at the default level, so screens are unchanged.
- Each duplicate-check warning now carries a fresh Record Anyway token. It still confirms only that exact warning; a warning left open across this update just shows again.
- Signed-in users can no longer add receipt or payment activity entries by hand. Admins and Office users still log the ten billing actions the screens record (write-offs, return credits, Prepay Credits, commission payments); every other billing entry comes only from the database's own writers.
- Start says "Not authorized to start this job" for a job that does not exist, and to Billing Office for a batch job, instead of naming the job or how it takes stock.
