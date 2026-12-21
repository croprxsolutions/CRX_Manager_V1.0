# Record Payments · Missing confirmation after reopening (#4207)

## Outcome and decisions

On 2026-12-20 Mason chose a Payment History or office check, followed by explicit confirmation before continuing. Show farm, amount and date to the same signed-in employee. Mason delegated the storage failure choice. Refuse to submit if this browser cannot store the warning or coordinate tabs. No pending business decisions.

At ef3d2bcd18 and a5794d66e6 PaymentAllocation uses an in-memory key. In local Chrome a blank-number $25 prepay check got an unusable response (simulated successful write followed by null). Reloading and reentering sent two distinct keys at 390 and 1440 pixels. Live incidence unknown. Migration 20270429001200 verifies active admin, office or rep, binds actor and request, checks invoices and returns receipts. A blank number cannot match another by number. No change to the server or role access.

## Recovery

Limit to PaymentAllocation.tsx, a payment-specific usePaymentRecovery.ts hook, recovery UI, tests and a local walkthrough spec. Before sending allocate_payment record one local warning per login on this origin. Store customer ID, cents, intended payment day, attempt time and a random marker ID only. Look up farm name by ID via customers with the current user's access. If unavailable, refer to the office. Show no customer data to another login. No notes, numbers or reusable request. This is not automated reconciliation. retire_uncertain_request can write and absence after receipt expiry cannot establish failure. Existing durable intent helpers assume a different replay or retirement workflow.

Acquire an exclusive Web Lock without queuing before writing or clearing. No fallback without a lock. A busy tab cannot send another check or confirm. Hold across the RPC and any uncertain outcome until success or leaving the page. Owner lives in memory only. A retry while mounted must still own the exact marker, retain the key, preserve the original warning and respect the 24-hour receipt limit. Never clear an earlier unknown on a later rejection. Release only after any outstanding send finishes or the browser closes. A definite first refusal clears only the warning, retaining the key for Record Anyway. Only success resets the key. A retry after 24 hours requires manual checking. Do not automatically expire a warning. Unavailable storage means stop and explain.

On reopening a warning replaces entry. Show Payment History only if allowed. Reps check with the office. A missing row is not proof of failure. Require confirmation after checking the original payment. Under lock remove only the exact marker displayed, then show a fresh blank form. A competing attempt must never remove a replacement marker. No new payment or retry from this step. Other devices, cleared browser data, earlier open versions, other payment screens and Prepay Credits are outside this safeguard. Close old tabs on rollout. Rollback by reverting the UI and reconciling outstanding checks before further entry.

## Proof

- When a real local test payment saves but the reply is withheld, then reopening stops entry before another send. Confirm the single receipt in History. After acknowledgment a distinct intentional payment is possible. Verify duplicate refusal and Record Anyway keep the same key. Run on isolated Docker using an invented farm.
- When two tabs compete, then only one can send and the other cannot retire its active attempt. Check the real screen in local Chrome. When the reply is lost and the clerk retries in place, verify reuse of the same key.
- When a different login enters, access is denied, storage fails, a marker changes or the receipt window elapses, then no unrelated details or untracked send. Verify these branches in focused tests with simulated failures. Test both widths.
- Run compliance, Luna, Sol and Opus on the local branch before publishing the held draft. No merge or deploy.

## Review resolutions

- Every send, even from an already-open tab, checks for any unowned marker under lock before writing. Never queue a competing send. Closing the React view releases ownership after the request finishes. A remaining unknown in a mounted view keeps its lock for retry. Hard tab close releases browser locks automatically. Do not infer failure from an empty history list. Ask staff to verify final outcome with the office if the entry might still be in progress or the match is ambiguous.
- Show attempt time, intended date with a midnight caution and an extra warning when Record Anyway was used. Do not infer success from a single matching row. For a different login no prior payment data or block is shared. A generic reminder can refer staff to the office. Storage is local, not an access boundary against users of the device.
- Immediately before retry, require a matching marker and an age under 23 hours to leave a margin for the server receipt. A rejected or changed retry cannot silently retire the original. Before deployment close older tabs. Use the local walkthrough for database behavior, other tests for denied links, different users, storage failure, expired retries and stale tabs. Local red proof with 572 migrations saved $25, returned null to the page, then a second key saved another $25 after reload.

## Late-reply and stale-form checks

A reply received after leaving the payment screen cannot be considered seen. Keep the warning for an unseen success and suppress late receipt notifications. Once resolved, keep only a random marker ID per login as a version for open forms. No payment details remain in that version. Under lock reject forms loaded before another tab resolved the payment. If a retry changed day, show the possible earlier dates too. Check both elapsed and wall time before replay. Verify receipt ID, success and whole-cent totals before clearing. The browser proof compares the one original receipt in History by a unique synthetic note, checks active-tab ownership and confirms a stale tab remains blocked.
