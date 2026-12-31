## 2026-12-23 - The notice after spraying goes only to growers who had acres sprayed (#3269)

- When a job had two growers and one grower's fields were all recorded at 0 acres, that grower could still be sent "your field application is complete". Now only customers with more than 0 acres on the filed spray record are told. This covers the job page and the proof sent from a field invoice.
- A job ended unsprayed no longer offers a notice to its customers. When nobody had acres sprayed, nothing is logged or sent and the screen says so.
- A spray record from before fields were listed on it does not say who was sprayed. There everyone on the job is told, as before.
- When every field recorded at 0 acres is later taken off the job, the job's customer is still not told.
- The activity line no longer names the job's customer when that customer was left out.
- The notice sent from the job page states the date on the filed spray record. For an older job it could state the day the job was started instead. If that date cannot be read, nothing is sent.
- When the answer is that nobody had acres sprayed, a later try after the job is corrected picks the growers fresh, on the job page and the field invoice.
- The confirm box says that a customer whose fields were all recorded at 0 acres is left out. So do the re-send box and the proof on the field invoice. The re-send box says the notice goes to the customers the job bills now, not that the earlier ones get it again.
- While a spray record is being corrected, no notice is sent and the screen says to finish the correction first.
- Trying an unfinished send again after a correction says when none of the growers in the first try was sprayed. Sending once more then tells the ones who were.
- The Complete Job form refuses a job that has product amounts but no planned acres, before it is started, and says to enter the planned acres first. Without a plan the server would take and bill the full typed amount whatever was sprayed.

**Still open: the phone form is unchanged.** It still accepts a job with product amounts and no planned acres, and stock and the bill then use the full typed amount. That is older behavior and is waiting for Mason's decision.

Notices already sent are not changed. Retrying an unfinished send leaves out anyone who no longer qualifies. Migration `20270502220000_post_notice_only_sprayed_growers.sql`, not applied yet.

Proof: `node scripts/smoke/prove-post-notice-only-sprayed-growers-real-schema.mjs` on a local copy of the database with invented data. Before: with grower B at 0 acres, both A and B were told. After: only A. Nobody sprayed: refused, nothing logged.
Not verified: a real email (the send itself is unchanged).

Plan: `docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md`.
