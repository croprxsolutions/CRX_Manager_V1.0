-- Reverse of 20270429140000_release_apply_review_fixes_8: restores the duplicate lookup body from 20270429110000 (any
-- transaction isolation; a deterministic Record Anyway token), Start's body from 20270429110000 ("Job not found" and
-- BATCH_JOB_START_FORBIDDEN for Office), the activity-feed helper body from 20270429130000 (billing rule inline) and the
-- activity_insert policy from 20270427170000, then drops _activity_is_billing.
-- It also removes the migration's ledger row, so the next deploy applies 20270429140000 again instead of skipping it.
-- A Record Anyway warning opened while the new body was live carries a 96-character token the old body never accepts:
-- that screen shows a fresh warning, nothing is saved.
-- Run in one transaction (psql -1) as postgres, only while the preflight matches; it refuses to run in autocommit.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE release_apply_review_fixes_8_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Two steps: in autocommit the temp table is already gone, and a query naming it would fail before the clear refusal.
  IF to_regclass('pg_temp.release_apply_review_fixes_8_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT: run as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.release_apply_review_fixes_8_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT: run as one transaction';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '45d6f5a27638827b0f548ca665e230e2'),
        ('public._start_job_replay_impl_20261015(uuid,uuid,text)', '7e5ee84cbf002a3c828a41199aba94be'),
        ('public._activity_row_hidden_from_caller(text,text)', 'de72a6298da182991934d9ecbd76c385'),
        ('public._activity_is_billing(text,text)', '4c7b750c10d9ff67a4576986af48578d')) AS e(sig, body_md5)
        JOIN pg_proc p ON p.oid = to_regprocedure(e.sig) AND md5(replace(p.prosrc, chr(13), '')) = e.body_md5) <> 4 THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT: 20270429140000 is not in place as applied';
  END IF;
  -- Nothing but the activity_insert policy and the feed helper may use the classifier being dropped.
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.prosrc ~ '_activity_is_billing\(' AND p.proname NOT IN ('_activity_row_hidden_from_caller'))
     OR EXISTS (SELECT 1 FROM pg_policy pl WHERE pg_get_expr(pl.polwithcheck, pl.polrelid) ~ '_activity_is_billing'
                  AND NOT (pl.polrelid = 'public.activity_feed'::regclass AND pl.polname = 'activity_insert'))
     OR EXISTS (SELECT 1 FROM pg_policy pl WHERE pg_get_expr(pl.polqual, pl.polrelid) ~ '_activity_is_billing') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT: something else now uses _activity_is_billing';
  END IF;
END;
$preflight$;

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
  v_detail jsonb;
  v_billing boolean;
  v_hit_nums text[];
  v_entered jsonb;
  v_sets jsonb;
BEGIN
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
  v_token := encode(extensions.hmac(convert_to(jsonb_build_array(
    p_actor, p_kind, p_idempotency_key, p_customer_id, p_total_cents, p_refs, p_request, v_all, v_sets, v_entered, v_billing)::text, 'UTF8'),
    (SELECT k.key FROM crx_private.receipt_confirmation_key_20261215 k WHERE k.id), 'sha256'), 'hex');
  IF NULLIF(btrim(p_idempotency_key), '') IS NOT NULL AND p_token IS NOT NULL AND p_token = v_token THEN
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
$function$
;
REVOKE ALL ON FUNCTION public._check_duplicate_receipt_20261213(uuid, text[], bigint, text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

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
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found: %', p_job_id;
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
$function$
;
REVOKE ALL ON FUNCTION public._start_job_replay_impl_20261015(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._activity_row_hidden_from_caller(p_event_type text, p_related_entity_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- v0.5.0 apply review 7, Rule A (Mason, 16 Dec): receipt and payment activity is for admins and Office only.
  SELECT ((COALESCE(p_event_type, '') || ' ' || COALESCE(p_related_entity_type, ''))
            ~* '(payment|prepay|receipt|refund|write_?off|allocat|duplicate_check|returned_check|money_reversal|credit_memo)'
          OR COALESCE(p_event_type, '') IN ('invoice_voided', 'return_credited'))
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'office'))
  OR (COALESCE(p_event_type, '') LIKE 'rebate\_%' OR COALESCE(p_related_entity_type, '') LIKE 'rebate\_%')
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid()) AND p.role <> 'admin'
         AND (p.role <> 'sales_rep' OR 'rebates' = ANY(p.denied_pages)));
$function$
;
REVOKE ALL ON FUNCTION public._activity_row_hidden_from_caller(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._activity_row_hidden_from_caller(text, text) TO authenticated, service_role;

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway');

DROP FUNCTION public._activity_is_billing(text, text);

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270429140000';

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '8b8bdbb533516a29701f842f92737a4e'),
        ('public._start_job_replay_impl_20261015(uuid,uuid,text)', 'ed05015351598b428fc58cea215c53c1'),
        ('public._activity_row_hidden_from_caller(text,text)', '819dbf02732897fc8799a023b254c8fe')) AS e(sig, body_md5)
        JOIN pg_proc p ON p.oid = to_regprocedure(e.sig) AND md5(replace(p.prosrc, chr(13), '')) = e.body_md5) <> 3
     OR to_regprocedure('public._activity_is_billing(text,text)') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND pg_get_expr(polwithcheck, polrelid) =
              '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text))') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_REVERSE_POSTFLIGHT: the earlier state was not restored';
  END IF;
END;
$postflight$;
