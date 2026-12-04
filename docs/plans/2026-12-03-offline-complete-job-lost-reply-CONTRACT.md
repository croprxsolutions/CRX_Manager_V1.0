# Behavior contract: a queued job completion that already committed is recognised as done (#3008)

Read at `283f5e1de` (staging). Field app = Mason's lane.

## 1. Outcome and authority

**Result.** Field Mode sends `complete_job(p_job_id, p_applied_info, p_performed_by, p_idempotency_key)` online. If signal drops before the reply (#2926, PR #3009), the phone queues the SAME `rpcParams` object (same key, same `p_applied_info`) with `snapshotAt` = the job's pre-completion `updated_at` (`src/pages/FieldView.tsx` `handleComplete`/`saveOffline`). If the online call actually committed, the queued copy later reaches `stage_offline_action`, which sees `jobs.updated_at` changed (by that completion) and files `needs_review / TARGET_STATE_CONFLICT` before anything checks the key. The phone shows "needs attention" and the office gets a review row for work that succeeded. Wanted: the queued copy is recorded as **succeeded**, returning the original completion result.

**Smallest change.** One new migration re-emitting `public.stage_offline_action` (newest body: `20270227110000_delivery_driver_checks_need_a_driver.sql`), with md5 preflight of that body and md5/security/search_path/grant postflight (house pattern). New step, `complete_job` branch only, evaluated BEFORE the review branches (`TARGET_NOT_FOUND`, `NOT_AUTHORIZED`, `LEGACY_OUTCOME_UNKNOWN`, `TARGET_STATE_CONFLICT`, `PAYLOAD_INVALID`):

- Compute `v_fp := _replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', p_entity_id, 'applied_info', p_payload))` — byte-for-byte the fingerprint `complete_job` binds (`20270413210000_field_loads_and_stock.sql` `complete_job`). `p_payload` is the raw `p_applied_info` the phone also sent online (`buildOfflineReceiptPayload('complete_job', params)` returns `params.p_applied_info`).
- Look up `idempotency_keys` row with `idempotency_key = p_idempotency_key AND operation = 'complete_job' AND request_actor_id = v_actor AND request_fingerprint = v_fp AND expires_at >= now()` (same liveness rule as `check_idempotency_intent`, which deletes expired rows).
- Accept only if its `result` passes the same shape check `process_offline_action` applies to a fresh `complete_job` result: object, `success = true`, `job_id = p_entity_id`, non-blank `record_number`.
- If found: insert the receipt as `status = 'succeeded'`, `result = <that result>`, `succeeded_at = now()`, no failure code (satisfies `offline_action_receipts_state_shape_check`). Otherwise the existing logic runs unchanged.

No new table, lock, flag, status or failure code. No client change: `executeDurableOfflineAction` already returns a staged `succeeded` receipt as permanent success and drops the queue item.

**Who may act.** Only the authenticated actor whose own bound `complete_job` receipt matches key + fingerprint (fingerprint contains actor and job). `auth.uid()` is derived server-side; `p_entity_id`, key and payload are locators checked by the fingerprint. The receipt result is the caller's own completion reply, which `complete_job` would already return to that same caller on replay. Authorization is skipped for this path only because the action provably already ran under authorization checks for this actor; KI-73 ("access ends with the job") would otherwise send every successful completion to `NOT_AUTHORIZED` review.

## 2. State and failure

- **Rules that always hold.** No completion runs from this path (read-only lookup + receipt insert). A queued copy whose key/actor/fingerprint does not match a live bound receipt behaves exactly as today. A job the office edited after a NON-committed attempt still has no receipt → `TARGET_STATE_CONFLICT` review as today.
- **Existing rows.** Receipts already in `needs_review` stay; office resolves as today (`already_completed`). Exact stage replays (same `client_action_id`) keep returning the stored row; identity check unchanged (canonical payload still stored as `request_payload`). Deployed app is compatible: same signature and return shape.
- **Timing.**
  - Lost reply, sync later: succeeded (the fix).
  - Queued copy staged while the online call is still in flight: superseded by the key lock below (stage waits, then returns `succeeded` on commit or today's path on rollback). Only a stage that takes the key lock BEFORE the online call (R1/R2) records `received`; `process_offline_action` then calls `complete_job` with the CANONICAL payload, whose fingerprint differs → existing reuse handling → review. Pre-existing, unchanged, rare (queueing only happens after the online call failed). Noted, not fixed here.
  - Stage retried after success: same row returned.
  - Key expired (`expires_at` passed): falls back to today's review path (safe direction).
- **Undo/history.** None; receipt records actor and `succeeded_at` as for any success.

## 3. Delivery

Database-only PR (migration + `docs/reference/migrations.d` + `docs/changelog.d`); no screen change depends on it. Sol list → Luna until clean, then one Sol, before PR.

## 4. Proof cases (local migrated database, test data, as the real `authenticated` caller)

1. When an applicator completes a job online with key K and payload P, then stages a queued copy (same K, P, pre-completion snapshot), then the receipt is `succeeded` with the original `record_number`, and the job is completed exactly once (one application record).
2. When the queued copy carries P' ≠ P (different applied info) with key K, then it is NOT treated as done (review as today).
3. When a different user stages a copy with K and P, then not treated as done.
4. When no completion committed but the office edited the job (updated_at changed), then `TARGET_STATE_CONFLICT` review as today.
5. When the same stage call is repeated, then the same succeeded row is returned (no `OFFLINE_ACTION_ID_REUSE`).
6. When the matching receipt is expired, then review as today.
7. Postflight: function body md5, SECURITY DEFINER, search_path and grants (`authenticated`, `service_role`, owner) as reviewed.

## Settled after the cold challenge (Astra gpt-6.2-astra high, 41 findings, 2026-12-03)

Contract changes (these override the sections above):

- **Serialize with the online writer (F8, F40).** Before the lookup, take the same per-key lock `check_idempotency_intent` takes: `pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0))`. A still-running online `complete_job` holds it until commit, so stage waits and then sees its receipt. Lock order: stage takes key lock → insert-guard lock; online takes key lock → job row → advisory locks; no cycle (stage takes no job lock). Plain read, never `check_idempotency_intent` (it deletes and raises).
- **Result shape tightened (F23).** Accept only `jsonb_typeof(result)='object'`, `result->'success' = 'true'::jsonb`, `result->>'job_id' = p_entity_id::text`, `jsonb_typeof(result->'record_number') = 'string'` and `btrim(result->>'record_number', E' \t\r\n') <> ''`. Anything else falls through to today's path.
- **Marker for audit/repair (F34, F38).** Lookup-acknowledged rows are inserted with `attempt_count = 0`, `last_attempt_at = NULL`, `succeeded_at = now()`. `process_offline_action` always increments `attempt_count` before it runs work, so `status='succeeded' AND attempt_count = 0` uniquely identifies these rows. Repair path if one is ever wrong: compare with `application_records` for the job; no work is reposted by this path, so repair is an office review, never a reversal.
- **Recovery window (F10).** `idempotency_keys.expires_at` defaults to 24 hours. A queued copy that first reaches staging after that falls back to today's office review. Stated, not changed.
- **Cause corrected (F7, F17).** Today a lost-reply copy lands in `NOT_AUTHORIZED` (applicator whose access ended with the job, KI-73), `LEGACY_OUTCOME_UNKNOWN` (no snapshot) or `TARGET_STATE_CONFLICT`. All three are covered because the lookup runs before the review ladder. Residual race: if the phone stages BEFORE the server's online call reaches its key lock (server slower than queue + reconnect), stage records `received`, and `process_offline_action` later files `TARGET_STATE_CONFLICT` (its own snapshot check, before `complete_job`). Safe direction (office review, no duplicate); not fixed here.

Disproved / not changed, with evidence:

- **F1/F2 (same action ID, raw differs, canonical same, returns success).** Not new: stage's exact-replay identity is canonical (`request_payload IS DISTINCT FROM v_canonical`) for every receipt today, including ones `process_offline_action` marked succeeded. Two requests with identical canonical business values are the same completion. Unchanged rule.
- **F19/F21 (who can forge the proof).** `idempotency_keys` has RLS with only `USING (false) WITH CHECK (false)` (`20260228320000_medium_priority_fixes.sql:412`); writes come only from SECURITY DEFINER bodies. `complete_job` is in the commit-time binding guard (`require_bound_replay_receipt_20261015`, batch 3a `20261019200000` line 287, kept by `20270413210000`), so its receipt cannot commit unbound. Proof case 8 asserts direct insert/update as `authenticated` is refused.
- **F26 (two key locations).** `prepareQueuedAction` sets `idempotencyKey = action.idempotencyKey ?? action.params.p_idempotency_key` (`src/lib/offlineQueue.ts:156`), and FieldView's queued params are the online `rpcParams`.
- **F18/F22 (who may read the historical result).** The result is the caller's own completion reply (`success`, `job_id`, `record_number`, plus `application_record_id`, `field_count` and `short_stock_count`), the same object `process_offline_action` stores for every offline success; actor and fingerprint must match `auth.uid()`; inactive profiles are refused before the lookup.
- **F4, F5, F11, F12, F15, F16, F25, F28–F33, F41.** Pre-existing behavior of the offline queue, stage validation, caps and process error mapping, unchanged by this fix (a miss takes exactly today's path). Not in #3008's scope; F41 (route online completions through stage) declined: changes Field Mode's online path and inherits staging caps.
- **F20, F35, F36, F37, F39** become proof cases below.

Extra proof cases:

8. Direct `INSERT`/`UPDATE` on `idempotency_keys` as `authenticated` is refused (RLS).
9. Lost reply where the applicator's access ended with the job (KI-73) → succeeded, not `NOT_AUTHORIZED`; and with no snapshot → succeeded, not `LEGACY_OUTCOME_UNKNOWN`.
10. Stored receipt result equals the online reply byte-for-byte (F20); after stage twice and `process_offline_action` on the succeeded receipt: one application record, job status, and stock/load rows unchanged from right after the online commit (F35).
11. Negative cases assert exact outcome: status, failure_code, one receipt row, owner, and no business change (F36): different payload, different user, different job on same key, expired key.
12. Two sessions: online `complete_job` holds the key lock uncommitted; stage blocks, then returns succeeded after commit (F8). Online rollback → stage falls to today's path.
13. A normal offline job completion and a `complete_delivery` stage/process still pass after the re-emit (F37); `attempt_count = 0` only on lookup-acknowledged rows.

### Targeted re-check (Astra, 7 findings) — settled

- **R1/R2 (stage-first race outcomes).** Corrected: when stage records `received` before the online call takes its key lock, the outcome is today's, unchanged by this fix: the processor may complete it (succeeded), hit the pre-existing job-lock/key-lock deadlock (Postgres aborts one; the phone retries), or file `TARGET_STATE_CONFLICT`. Not office-review-only. Pre-existing; out of scope.
- **R3 (visibility after the wait).** PostgREST runs each RPC in its own READ COMMITTED transaction; each PL/pgSQL statement takes a fresh snapshot, so the lookup after `pg_advisory_xact_lock` sees the committed row. Proof case 12 runs two real sessions.
- **R4.** "No cycle" holds for the supported shape (one RPC per transaction via PostgREST).
- **R5.** `resolve_offline_action` keeps `status = 'needs_review'` (`20260714172135` line 312), so the marker is `status = 'succeeded' AND attempt_count = 0`.
- **R6.** Record number must contain at least one letter or digit: `(result->>'record_number') ~ '[[:alnum:]]'` (replaces the `btrim` test).
- **R7.** Key liveness is judged as of the transaction start (`now()`), same as `check_idempotency_intent`.

## Open business decisions

None. (Already-stuck review rows are left for the office; the live app is not in real use yet.)

## Luna round 1 (gpt-6-luna xhigh, head 2eace70fa): 0 BLOCKER/HIGH, 1 MED deferred

- **MED (stage retry cannot upgrade an existing `received` receipt).** This is the stage-first race in R1/R2: stage locks the key before the online call, stores `received`, and an exact stage replay returns the stored row. Pre-existing and the safe direction (office review, no duplicate). Upgrading stored receipts changes exact-replay semantics, so it is out of #3008's scope. Deferred: #3045.

## Sol round 1 (gpt-6.2-sol high, head a947ade8d): clean verdict, 3 MED + 4 LOW settled

- **MED deadlock between two tabs (fixed).** A stage replay of an action that already has a receipt now skips the key lock and lookup; it returns the stored row as before. The lock is taken only when no receipt for this `client_action_id` exists yet, so a replay can never wait on the key while `process_offline_action` holds the receipt row. Proof: a replay returns while another session holds the key lock.
- **MED guards under plain `psql -f` (refuted).** Live applies go through the repo's apply path, which runs each migration as one transaction and stops at the first error (`ship.md` Step 8); the prover runs both scripts with `ON_ERROR_STOP=1` and proves autocommit refusal, preflight refusal and the reverse. Same guard shape as every re-emit migration.
- **MED exponent numbers (deferred, #3046).** Stage's decimal rule predates this fix and rejects formats `complete_job` accepts. Rare, safe direction; needs one shared number rule, out of scope.
- **LOW proof baseline (fixed).** Business state is now captured right after the online commit, before any stage call.
- **LOW concurrency proof timing (fixed).** The race proof now asserts the stage transaction began before the writer ended, so its success can only come from waiting on the key lock.
- **LOW timing text and LOW result fields (fixed above).**

## Luna round 2 (gpt-6-luna xhigh, head c344bc8f3): 0 BLOCKER/HIGH

- **MED stage-first race still reaches review** — same as Luna round 1 (R1/R2), deferred: #3045.
- **LOW exponent numbers** — same as Sol round 1, deferred: #3046.
