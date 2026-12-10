## 2026-12-10 - Rebate claim save with no answer is kept when the form closes

On the Rebates page, if "Create Claim" got no clear answer from the server (for example a lost connection), the form now remembers that the claim may have saved. Closing and reopening New Claim brings back the same form and the same retry key, with a notice saying the claim may already exist; the claims list reloads so staff can look for it, and pressing Create Claim again cannot save it twice. "Start a new claim" in the notice discards the old form and key. A clear server refusal still behaves as before. The matching known-issues entry (`2026-12-03-rebates-claim-retry`) is deleted: this fixes it.

Proof: new test in `src/pages/Rebates.productIdentity.test.tsx` (lost reply, cancel, reopen: notice shown, amount kept, second RPC carries the same idempotency key); the test's `runCriticalAction` stand-in now swallows errors like the real one.
