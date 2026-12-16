-- Written 2026-12-16. Apply status is tracked in docs/reference/migrations.d/.
-- Release v0.5.0 combined live-apply review, round 8 (rls-security-reviewer: four HIGH findings over 22 migrations).
--   H1 (duplicate check under REPEATABLE READ): allocate_payment and the Prepay Credits check writers take the customer's
--       receipt lock and then run the duplicate lookup, but a REPEATABLE READ or SERIALIZABLE transaction keeps the
--       snapshot it took before waiting for that lock, so two saves of the same check could both miss each other. The
--       lookup every receipt writer calls after the lock (_check_duplicate_receipt_20261213: allocate_payment, Prepay
--       Credits check create and edit) now refuses any transaction that is not READ COMMITTED
--       (RECEIPT_NEEDS_READ_COMMITTED, SQLSTATE 0A000) before anything is saved. The app (PostgREST) runs READ COMMITTED.
--   H2 (Record Anyway token side channel): the token was a deterministic HMAC over the full match set, so for a redacted
--       warning (sales reps) a changed token showed that a hidden earlier receipt changed. The token is now a random
--       32-hex nonce followed by HMAC(key, nonce || the same bound inputs): every warning carries a fresh token, and Record
--       Anyway recomputes the HMAC with the nonce it sends back, so a token still confirms only that exact warning (a
--       changed match set makes it stale). Still one opaque string; the screens pass it back unchanged.
--   H3 (forged billing activity): activity_insert let any signed-in user insert billing events such as payment_returned
--       or prepay_refunded_outside under their own name. One classifier, _activity_is_billing(event_type,
--       related_entity_type), now holds round 7's billing rule; _activity_row_hidden_from_caller uses it, and
--       activity_insert refuses a billing row unless it is one of the ten billing events the screens log after their own
--       RPC (write-off, write-off reversal, return credit, Prepay Credits check, prepay applied and batch applied,
--       commission payment created, posted, voided and batched) and the caller is an admin or Office user (every one of
--       those RPCs is admin or admin/Office only). The definer writers run as the table owner and are unaffected.
--   H4 (Start existence leak): Start said "Job not found" for a missing job and BATCH_JOB_START_FORBIDDEN to Billing
--       Office, which cannot read jobs. A missing job now gets the common "Not authorized to start this job", and Office
--       gets it for a batch job too, as Complete already does for Office. Admins and reps (who read jobs) keep the batch
--       message.
-- Not fixed here: M1 (invoice void vs payment lock order) is a known, documented issue.
-- Apply after 20270429130000 in one transaction.
-- Rollback: scripts/smoke/release-apply-review-fixes-8-reverse.sql.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE release_apply_review_fixes_8_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Two steps: in autocommit the temp table is already gone, and a query naming it would fail before the clear refusal.
  IF to_regclass('pg_temp.release_apply_review_fixes_8_tx') IS NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: run as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.release_apply_review_fixes_8_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: run as one transaction';
  END IF;
  IF to_regprocedure('public._activity_is_billing(text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: already applied';
  END IF;
  -- The three bodies replaced, plus the Start wrapper left as it is.
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '8b8bdbb533516a29701f842f92737a4e', false, '{postgres=X/postgres}'),
      ('public._start_job_replay_impl_20261015(uuid,uuid,text)', 'ed05015351598b428fc58cea215c53c1', true, '{postgres=X/postgres}'),
      ('public._activity_row_hidden_from_caller(text,text)', '819dbf02732897fc8799a023b254c8fe', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public.start_job(uuid,uuid,text)', '4200e7e704d3adcedb556802c436ffe0', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}')
    ) AS e(sig, body_md5, secdef, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl::text IS DISTINCT FROM e.acl;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: body, owner, search_path or grants wrong for: %', v_bad;
  END IF;
  -- H1: the lookup's callers are the three receipt writers reviewed (each takes the customer receipt lock first).
  SELECT string_agg(p.proname, ',' ORDER BY p.proname) INTO v_bad
    FROM pg_proc p WHERE p.prosrc ~ '_check_duplicate_receipt_20261213\(' AND p.proname <> '_check_duplicate_receipt_20261213';
  IF v_bad IS DISTINCT FROM '_create_prepay_check_splits_replay_impl_20261015,_edit_prepay_credit_replay_impl_20261015,allocate_payment' THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: duplicate lookup callers are not the three reviewed: %', v_bad;
  END IF;
  -- H3: activity_insert is the feed's only insert policy and is as 20270427170000 left it; the feed is owned by postgres
  -- without FORCE ROW LEVEL SECURITY, so the definer writers (owner postgres) are not bound by it.
  IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a' AND polpermissive
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) =
              '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text))')
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.activity_feed'::regclass AND relrowsecurity AND NOT relforcerowsecurity
                     AND pg_get_userbyid(relowner) = 'postgres') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy or row security is not the one reviewed';
  END IF;
  -- H4: Billing Office has no read on jobs (jobs_select: admin and sales reps only), and only start_job calls Start's body.
  IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.jobs'::regclass AND polcmd IN ('r', '*')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.jobs'::regclass AND polname = 'jobs_select' AND polcmd = 'r'
                     AND pg_get_expr(polqual, polrelid) = '(is_admin() OR is_sales_rep())') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: jobs read policy is not the one reviewed';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p
   WHERE p.prosrc ~ '_start_job_replay_impl_20261015\(' AND p.oid <> 'public.start_job(uuid,uuid,text)'::regprocedure;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: unexpected callers of the private Start body: %', v_bad;
  END IF;
END;
$preflight$;

-- H1 and H2. Body from 20270429110000; only the isolation refusal and the randomized token are new.
CREATE OR REPLACE FUNCTION public._check_duplicate_receipt_20261213(p_customer_id uuid, p_refs text[], p_total_cents bigint, p_token text, p_actor uuid, p_kind text, p_idempotency_key text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_check boolean := (p_request->>'payment_method') = 'check';
  v_whitespace constant text := E' \t\n\r\f\013';
  v_nums text[];
  v_count integer;
  v_all jsonb;
  v_token text;
  v_payload text;
  v_nonce text;
  v_detail jsonb;
  v_billing boolean;
  v_hit_nums text[];
  v_entered jsonb;
  v_sets jsonb;
BEGIN
  -- v0.5.0 apply review 8 (H1): every receipt writer calls this lookup after it takes the customer's receipt lock. Only
  -- READ COMMITTED gives the lookup a fresh snapshot after that wait; REPEATABLE READ and SERIALIZABLE keep the
  -- snapshot from before the lock and would miss a receipt saved meanwhile, so they are refused before anything is saved.
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'RECEIPT_NEEDS_READ_COMMITTED: a payment or Prepay Credits check can be saved only in a read committed transaction (this one is %), so the duplicate check sees every receipt saved before it.',
      current_setting('transaction_isolation') USING ERRCODE = '0A000';
  END IF;
  -- Every receipt names a known method, so the duplicate test below always has a match group (release v0.5.0 apply review H2).
  IF (p_request->>'payment_method') IS NULL
     OR (p_request->>'payment_method') NOT IN ('check', 'ach', 'cash', 'credit_card', 'wire', 'other') THEN
    RAISE EXCEPTION 'PAYMENT_METHOD_REQUIRED: choose how the payment was made (check, ACH, cash, credit card, wire or other).'
      USING ERRCODE = '22023';
  END IF;
  -- A check number goes only with a check (v0.5.0 apply review 4, H1): any other method matches on its reference alone,
  -- so a check number sent with it would be stored on the receipt without ever being matched. allocate_payment, the one
  -- caller with another method, passes [check number, reference] and calls this before it writes anything.
  IF NOT v_is_check AND NULLIF(btrim(p_refs[1], v_whitespace), '') IS NOT NULL THEN
    RAISE EXCEPTION 'PAYMENT_CHECK_NUMBER_NOT_CHECK: a check number can be entered only for a check payment. Choose Check as the method, or clear the check number.'
      USING ERRCODE = '22023';
  END IF;
  IF v_is_check THEN
    SELECT COALESCE(array_agg(DISTINCT x.n), '{}'::text[]) INTO v_nums
      FROM (SELECT public._normalize_check_ref_20261213(r) AS n FROM unnest(p_refs) AS r) x
     WHERE x.n <> '';
  ELSE
    -- allocate_payment passes [check number, reference]. Only the reference counts here, punctuation included.
    v_nums := ARRAY[lower(btrim(p_refs[2], v_whitespace))];
    IF NULLIF(v_nums[1], '') IS NULL THEN RETURN NULL; END IF;
  END IF;
  IF cardinality(v_nums) = 0 OR p_customer_id IS NULL OR p_total_cents IS NULL THEN
    RETURN NULL;
  END IF;

  -- Match within the same method group at the whole receipt total. Unknown methods match neither group.
  WITH aud AS (
    -- this customer's prepay check creation audit rows only (the writer stores entity_type 'prepay_credit' and the customer id),
    -- read once and through the (entity_type, entity_id) index
    SELECT fal.id, fal.new_values -> 'credit_ids' AS ids
      FROM public.financial_audit_log fal
     WHERE fal.operation_type = 'prepay_credit_created' AND fal.entity_type = 'prepay_credit' AND fal.entity_id = p_customer_id
  ), cand AS (
    -- (a) an active payment, including any part kept as prepay
    SELECT 1 AS ord, 'payment'::text AS kind, a.id AS rid, a.payment_date AS pdate,
           COALESCE(a.total_payment_cents, a.total_allocated_cents)::bigint AS total,
           CASE WHEN v_is_check THEN ARRAY[public._normalize_check_ref_20261213(a.check_number), public._normalize_check_ref_20261213(a.reference_number)]
                ELSE ARRAY[lower(btrim(a.reference_number, v_whitespace))] END AS nums,
           CASE WHEN v_is_check THEN COALESCE(NULLIF(a.check_number, ''), NULLIF(a.reference_number, ''))
                ELSE a.reference_number END AS shown
      FROM public.allocation_sets a
     WHERE a.customer_id = p_customer_id AND a.entity_type = 'payment' AND (a.payment_method = 'check') = v_is_check AND a.is_active AND a.payment_date IS NOT NULL
       AND COALESCE(a.total_payment_cents, a.total_allocated_cents) = p_total_cents
       AND NOT EXISTS (SELECT 1 FROM public.money_reversals mr WHERE mr.kind = 'returned_check' AND mr.allocation_set_id = a.id)
    UNION ALL
    -- (b) a standalone prepay check batch: the whole batch is summed BEFORE any number filtering, and it counts as
    -- returned when any bucket was (the return covers the whole batch)
    SELECT 2, 'prepay_check', COALESCE(b.audit_id, b.first_credit), (b.created_at AT TIME ZONE 'America/Chicago')::date, b.total, b.nums, b.shown
      FROM (SELECT pc.created_at, pc.source_reference, pc.audit_id,
                   (array_agg(pc.id ORDER BY pc.id))[1] AS first_credit,
                   sum(pc.original_amount_cents)::bigint AS total,
                   bool_or(EXISTS (SELECT 1 FROM public.money_reversals mr WHERE mr.kind = 'returned_check' AND mr.prepay_credit_id = pc.id)) AS returned,
                   array_remove(array_agg(DISTINCT public._normalize_check_ref_20261213(pc.reference_number))
                                || array_agg(DISTINCT public._normalize_check_ref_20261213(pc.source_reference)), '') AS nums,
                   string_agg(DISTINCT COALESCE(NULLIF(pc.reference_number, ''), pc.source_reference), ', ') AS shown
              FROM (SELECT p.*, (SELECT a.id FROM aud a WHERE a.ids ? p.id::text ORDER BY a.id LIMIT 1) AS audit_id
                      FROM public.prepay_credits p
                     WHERE v_is_check AND p.customer_id = p_customer_id AND p.source_type = 'check' AND p.allocation_set_id IS NULL AND p.original_amount_cents > 0) pc
             GROUP BY pc.created_at, pc.source_reference, pc.audit_id) b
     WHERE b.total = p_total_cents AND NOT b.returned
    UNION ALL
    -- (c) a live row of the old payments table (none live; Payment History still lists it)
    SELECT 3, 'legacy', p.id, p.payment_date, CASE WHEN p.amount BETWEEN -10000000000000 AND 10000000000000 THEN (p.amount * 100)::bigint END,
           CASE WHEN v_is_check THEN ARRAY[public._normalize_check_ref_20261213(p.reference_number)]
                ELSE ARRAY[lower(btrim(p.reference_number, v_whitespace))] END, NULLIF(p.reference_number, '')
      FROM public.payments p
     WHERE p.customer_id = p_customer_id AND (p.payment_method = 'check') = v_is_check AND p.deleted_at IS NULL AND p.payment_date IS NOT NULL
       AND CASE WHEN p.amount BETWEEN -10000000000000 AND 10000000000000 THEN (p.amount * 100)::bigint END = p_total_cents
  ), hit AS (
    SELECT c.*, (SELECT x FROM unnest(c.nums) AS x WHERE x = ANY (v_nums) ORDER BY x LIMIT 1) AS matched,
           -- every entered number this receipt matches, sorted (v0.5.0 apply review 4, H2)
           (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(c.nums) AS x WHERE x = ANY (v_nums)) AS matched_all
      FROM cand c WHERE c.nums && v_nums
  )
  SELECT count(*),
         jsonb_agg(jsonb_build_object('kind', h.kind, 'id', h.rid, 'payment_date', h.pdate, 'total_cents', h.total,
                                      'matched_number', h.matched, 'shown_number', h.shown,
                                      'shown_differs', v_is_check AND public._normalize_check_ref_20261213(h.shown) IS DISTINCT FROM h.matched)
                   ORDER BY h.pdate DESC NULLS LAST, h.ord, h.rid),
         (SELECT array_agg(DISTINCT x) FROM hit h2 CROSS JOIN LATERAL unnest(h2.nums) AS x WHERE x = ANY (v_nums)),
         jsonb_agg(to_jsonb(h.matched_all) ORDER BY h.pdate DESC NULLS LAST, h.ord, h.rid)
    INTO v_count, v_all, v_hit_nums, v_sets
    FROM hit h;

  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  -- Which receipts matched (their dates, numbers and how many) can show which one a returned check excluded, and only
  -- admin and Office may read returns. Everyone else gets the same refusal and the same Record Anyway token with one
  -- generic match, and their override's activity entry names no earlier receipt; the admin-only audit entry still lists
  -- every match (v0.5.0 apply review 3, H3).
  v_billing := EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p_actor AND pr.is_active AND pr.role IN ('admin', 'office'));
  -- Which of the caller's OWN entries matched, as typed (the second ref is the reference, the first the check number),
  -- so the warning names the right field; it says nothing about another receipt (v0.5.0 apply review 3 r2).
  SELECT jsonb_agg(jsonb_build_object('field', CASE WHEN r.i = 2 THEN 'reference' ELSE 'check_number' END, 'number', r.v) ORDER BY r.i)
    INTO v_entered
    FROM unnest(p_refs) WITH ORDINALITY AS r(v, i)
   WHERE CASE WHEN v_is_check THEN public._normalize_check_ref_20261213(r.v) = ANY (v_hit_nums) ELSE r.i = 2 END;

  -- SHA-256 over canonical JSONB preserves array order and covers even matches beyond the five shown.
  -- A caller without a retry key can still record an ordinary payment, but cannot confirm a duplicate.
  -- Keyed by a server-only secret, so only a warning from this database can carry a valid token (v0.5.0 apply review 2, H1).
  -- It also binds every receipt's full set of matching numbers, the warning's matched entries and whether it was
  -- redacted, so any change to the warning shown makes an earlier token stale (v0.5.0 apply review 4, H2).
  -- Randomized (v0.5.0 apply review 8, H2): token = 32 hex random nonce || HMAC(key, nonce || everything above). Every
  -- warning carries a fresh token, so two identical requests never return the same one and a redacted warning reveals
  -- nothing about the matches it hides; Record Anyway recomputes the HMAC with the nonce it sends back, so the token
  -- still confirms only that exact warning.
  v_payload := jsonb_build_array(
    p_actor, p_kind, p_idempotency_key, p_customer_id, p_total_cents, p_refs, p_request, v_all, v_sets, v_entered, v_billing)::text;
  IF NULLIF(btrim(p_idempotency_key), '') IS NOT NULL AND p_token ~ '^[0-9a-f]{96}$' THEN
    v_nonce := left(p_token, 32);
    v_token := v_nonce || encode(extensions.hmac(convert_to(v_nonce || v_payload, 'UTF8'),
      (SELECT k.key FROM crx_private.receipt_confirmation_key_20261215 k WHERE k.id), 'sha256'), 'hex');
  END IF;
  IF v_token IS NOT NULL AND p_token = v_token THEN
    RETURN jsonb_build_object(
      'matched_receipts', (SELECT jsonb_agg(jsonb_build_object('kind', e->'kind', 'id', e->'id', 'payment_date', e->'payment_date', 'total_cents', e->'total_cents'))
                             FROM jsonb_array_elements(v_all) AS e),
      'earlier_kind', CASE WHEN v_billing THEN v_all->0->>'kind' ELSE 'receipt' END,
      -- the number as typed in THIS request that matched (check number or reference, whichever it was)
      'request_number', CASE WHEN v_is_check THEN
        (SELECT r FROM unnest(p_refs) AS r WHERE public._normalize_check_ref_20261213(r) = v_all->0->>'matched_number' LIMIT 1)
        ELSE p_refs[2] END,
      'earlier_date', CASE WHEN v_billing THEN v_all->0->>'payment_date' END);
  END IF;

  v_nonce := encode(extensions.gen_random_bytes(16), 'hex');
  v_token := v_nonce || encode(extensions.hmac(convert_to(v_nonce || v_payload, 'UTF8'),
    (SELECT k.key FROM crx_private.receipt_confirmation_key_20261215 k WHERE k.id), 'sha256'), 'hex');
  IF v_billing THEN
    v_detail := jsonb_build_object(
      'kind', v_all->0->>'kind',
      'payment_date', v_all->0->>'payment_date',
      'effective_payment_date', p_request->'payment_date',
      'match_count', v_count,
      'matches', (SELECT jsonb_agg(t.e - 'id' ORDER BY t.i) FROM (SELECT e, i FROM jsonb_array_elements(v_all) WITH ORDINALITY AS q(e, i) ORDER BY i LIMIT 5) t),
      'entered', v_entered,
      'match_token', v_token);
  ELSE
    -- Redacted: no receipt and no count (either can show which receipt a return excluded), only what the screen can
    -- say truthfully: which of the caller's own entries matched, and the Record Anyway token (apply review 3 r2).
    v_detail := jsonb_build_object(
      'kind', 'receipt',
      'payment_date', NULL,
      'effective_payment_date', p_request->'payment_date',
      'redacted', true,
      'match_count', NULL,
      'matches', '[]'::jsonb,
      'entered', v_entered,
      'match_token', v_token);
  END IF;
  IF NOT v_is_check THEN
    RAISE EXCEPTION 'DUPLICATE_CHECK_RECEIPT: this customer already has a payment with the same reference number and amount. If this really is a second payment, reload the page and use Record Anyway.'
      USING ERRCODE = 'P0001', DETAIL = v_detail::text;
  END IF;
  RAISE EXCEPTION 'DUPLICATE_CHECK_RECEIPT: this customer already has a receipt with the same check number and amount. If this really is a second check, reload the page and use Record Anyway.'
    USING ERRCODE = 'P0001', DETAIL = v_detail::text;
END;
$function$;
REVOKE ALL ON FUNCTION public._check_duplicate_receipt_20261213(uuid, text[], bigint, text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- H3. Round 7's billing rule (20270429130000), unchanged, as the one classifier the read and insert rules share.
-- idempotency-body-check: exempt -- read filter, not a callable RPC.
-- ponytail: billing is a name pattern plus two named events (round 7's ceiling and smoke scan carry over).
CREATE OR REPLACE FUNCTION public._activity_is_billing(p_event_type text, p_related_entity_type text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- v0.5.0 apply review 8 (H3): receipt and payment activity (round 7, Rule A).
  SELECT (COALESCE(p_event_type, '') || ' ' || COALESCE(p_related_entity_type, ''))
           ~* '(payment|prepay|receipt|refund|write_?off|allocat|duplicate_check|returned_check|money_reversal|credit_memo)'
         OR COALESCE(p_event_type, '') IN ('invoice_voided', 'return_credited');
$function$;
REVOKE ALL ON FUNCTION public._activity_is_billing(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._activity_is_billing(text, text) TO authenticated, service_role;

-- H3. Body from 20270429130000; the billing test now calls the shared classifier, the rest is unchanged.
-- idempotency-body-check: exempt -- read filter, not a callable RPC.
CREATE OR REPLACE FUNCTION public._activity_row_hidden_from_caller(p_event_type text, p_related_entity_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- v0.5.0 apply review 7, Rule A (Mason, 16 Dec): receipt and payment activity is for admins and Office only.
  -- v0.5.0 apply review 8 (H3): the billing test is _activity_is_billing, shared with the activity_insert policy.
  SELECT public._activity_is_billing(p_event_type, p_related_entity_type)
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'office'))
  OR (COALESCE(p_event_type, '') LIKE 'rebate\_%' OR COALESCE(p_related_entity_type, '') LIKE 'rebate\_%')
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid()) AND p.role <> 'admin'
         AND (p.role <> 'sales_rep' OR 'rebates' = ANY(p.denied_pages)));
$function$;
REVOKE ALL ON FUNCTION public._activity_row_hidden_from_caller(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._activity_row_hidden_from_caller(text, text) TO authenticated, service_role;

-- H3. A signed-in user may insert a billing entry only for the ten events the screens log after their own admin or
-- admin/Office RPC, and only as an admin or Office user; every other billing event is written by definer functions only.
ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND (NOT public._activity_is_billing(event_type, related_entity_type)
                   OR (event_type IN ('apply_write_off', 'write_off_reversed', 'return_credited', 'prepay_check_created',
                                      'prepay_applied', 'prepay_batch_applied', 'commission_payment_created',
                                      'commission_payment_posted', 'commission_payment_voided',
                                      'commission_payment_batch_created')
                       AND (public.is_admin() OR public.is_office()))));

-- H4. Body from 20270429110000; only the missing-job refusal and Office's batch refusal are new.
CREATE OR REPLACE FUNCTION public._start_job_replay_impl_20261015(p_job_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor     uuid := auth.uid();
  v_existing  jsonb;
  v_job       record;
  v_now       timestamptz := now();
  v_result    jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing
      FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'start_job';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_job FROM jobs WHERE id = p_job_id FOR UPDATE;
  -- v0.5.0 apply review 8 (H4): a missing job gets the same refusal as a job the caller may not start, so Start does
  -- not say which job ids exist.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not authorized to start this job';
  END IF;

  IF NOT (
    public._job_staff_can_start_or_complete(p_job_id, v_job.status = 'scheduled')
    OR public._is_job_applicator(p_job_id)  -- KI-73 part C: access ends when the job ends
    OR (is_applicator() AND public._is_dispatched_to_me(p_job_id))
  ) THEN
    RAISE EXCEPTION 'Not authorized to start this job';
  END IF;
  -- Release v0.5.0 apply review 4 (H3, Taha's decision): Start moves only at-completion jobs, for every caller. A batch
  -- job moves to in progress from field work (20270417120000): its first confirmed load, a saved work pass or Job done.
  IF v_job.stock_path IS DISTINCT FROM 'at_completion' THEN
    -- v0.5.0 apply review 8 (H4): Billing Office cannot read jobs (jobs_select: admin and sales reps), so it gets the
    -- common refusal, as Complete gives it, instead of learning that the job exists and takes stock in batches.
    IF public.is_office() THEN RAISE EXCEPTION 'Not authorized to start this job'; END IF;
    RAISE EXCEPTION 'BATCH_JOB_START_FORBIDDEN: only jobs that take stock at completion use Start. A batch job starts from field work: its first confirmed load, a saved work pass or Job done.';
  END IF;

  IF v_job.status = 'in_progress' THEN
    v_result := jsonb_build_object(
      'job_id', p_job_id,
      'status', 'in_progress',
      'started_at', (SELECT actual_start_time FROM job_applied_info WHERE job_id = p_job_id),
      'already_started', true
    );
    IF p_idempotency_key IS NOT NULL THEN
      INSERT INTO idempotency_keys (idempotency_key, operation, result)
      VALUES (p_idempotency_key, 'start_job', v_result)
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    RETURN v_result;
  END IF;

  IF v_job.status != 'scheduled' THEN
    IF public.is_office() THEN RAISE EXCEPTION 'Not authorized to start this job'; END IF;
    RAISE EXCEPTION 'Cannot start job — current status is %, expected scheduled', v_job.status;
  END IF;

  UPDATE jobs SET status = 'in_progress' WHERE id = p_job_id;

  INSERT INTO job_applied_info (job_id, actual_start_time)
  VALUES (p_job_id, v_now)
  ON CONFLICT (job_id) DO UPDATE SET
    actual_start_time = COALESCE(job_applied_info.actual_start_time, EXCLUDED.actual_start_time);

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'job_started',
    'Job ' || v_job.job_number || ' started',
    p_performed_by, 'job', p_job_id, v_job.customer_id
  );

  v_result := jsonb_build_object(
    'job_id', p_job_id,
    'status', 'in_progress',
    'started_at', v_now,
    'already_started', false
  );

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'start_job', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._start_job_replay_impl_20261015(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '45d6f5a27638827b0f548ca665e230e2', false, '{postgres=X/postgres}'),
      ('public._start_job_replay_impl_20261015(uuid,uuid,text)', '7e5ee84cbf002a3c828a41199aba94be', true, '{postgres=X/postgres}'),
      ('public._activity_row_hidden_from_caller(text,text)', 'de72a6298da182991934d9ecbd76c385', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._activity_is_billing(text,text)', '4c7b750c10d9ff67a4576986af48578d', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}')
    ) AS e(sig, body_md5, secdef, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl::text IS DISTINCT FROM e.acl;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_POSTFLIGHT: body, owner, search_path or grants wrong for: %', v_bad;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) =
              '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND ((NOT _activity_is_billing(event_type, related_entity_type)) OR ((event_type = ANY (ARRAY[''apply_write_off''::text, ''write_off_reversed''::text, ''return_credited''::text, ''prepay_check_created''::text, ''prepay_applied''::text, ''prepay_batch_applied''::text, ''commission_payment_created''::text, ''commission_payment_posted''::text, ''commission_payment_voided''::text, ''commission_payment_batch_created''::text])) AND (is_admin() OR is_office()))))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_POSTFLIGHT: activity_insert is not the one applied';
  END IF;
END;
$postflight$;
