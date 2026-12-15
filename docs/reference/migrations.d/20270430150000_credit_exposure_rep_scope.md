**LOCAL CANDIDATE — NOT APPLIED HERE.** `20270430150000_credit_exposure_rep_scope.sql`
(SQL sha256: `ef35f59250c7f8ae1ce5ba0fdb187c92d1652ccd4242f5ace9e57094ba4dd32f`).

Both credit read RPCs redact amounts for sales reps outside the customer's commission split,
using `customer_financing_rep_owns` and `is_billing_staff`. Admin, Office and on-split reps
retain their original responses and arithmetic.

- `customer_credit_exposure(uuid)` returns customer_id, null credit_limit_cents and exposure_cents,
  and boolean over for off-split reps. The new `(uuid,bigint)` overload accepts p_proposed_cents
  (NULL = zero); its redacted over includes the proposed order amount. Existing one-argument
  callers keep working. Full responses still return current exposure, so existing client arithmetic
  adds the proposed amount exactly once. Negative proposed cents are refused; numeric addition
  prevents bigint overflow. New Order allows redacted over=false and uses its existing overridable
  warning for over=true, showing “Over credit limit, talk to an admin”.
- `check_customer_credit_limit(uuid)` returns exceeded and farm_name with null credit_limit,
  outstanding_ar and available_credit for off-split reps, including no-limit customers.
  Its existing non-draft AR calculation stays unchanged. QuoteBuilder and shared warning callers
  show the same admin message and do not send fabricated zero amounts to the notification helper.

Body-only MD5s use the exact dollar-quoted function body, including boundary newlines,
with CR removed, matching PostgreSQL `md5(replace(prosrc, chr(13), ''))`:

| Function | Prior | Candidate |
|---|---|---|
| customer_credit_exposure(uuid) | 687c1b9655ce7b7c0cd91ae3a302ebc4 | 6bb1d234a158eb13a31360f5aeeb22a5 |
| check_customer_credit_limit(uuid) | f48899a65f5f9b53c28339dd1020403c | 9eadc9775bf03bd6a80c1262069e682b |
| customer_credit_exposure(uuid,bigint) | absent | b1101bc787021b1712a06ecdd6369d30 |

Both newest prior definitions are in `20270405130000_m8_office_role.sql`.
M8's own pins include metadata and therefore differ from these body-only hashes.
The candidate pins prior bodies and verifies existing signature, role, owner, settings and grants;
transaction-local snapshots check metadata preservation. The new overload revokes PUBLIC/anon
and grants only authenticated/service_role (plus the owner). Function comments document redaction.

Reverse: `scripts/smoke/reverse-20270430150000_credit_exposure_rep_scope.sql` pins the projected
body, removes that overload, then restores both original bodies with catalog and metadata checks.
Run candidate and reverse in one transaction each.

Database proof: Taha reported `CREDIT_EXPOSURE_REP_SCOPE_PROOF_PASS` for the earlier real-schema
prover. This revision extends that prover to cover both RPCs, projected crossings and exact-limit
checks, NULL/zero proposed amounts, off/on-split and Admin/Office results, no-limit responses,
and restoration of both bodies and amounts before reapply. **The extended prover has not run
here: Docker is unavailable.** SQL execution, catalog pins and reverse/reapply remain for Taha
to verify locally; the earlier pass is not evidence for the extended SQL.

Local red/green and validation results are reported in the task closeout. No commit, push,
network operation or database apply was performed.
