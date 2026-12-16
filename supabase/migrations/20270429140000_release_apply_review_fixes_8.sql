-- Written 2026-12-16. Apply status is tracked in docs/reference/migrations.d/.
-- Release v0.5.0 combined live-apply review, rounds 8 to 13 (rls-security-reviewer). Round 8 found four HIGHs, rounds 9
-- to 13 more in the same classes; this one file closes each class across the release.
--   Receipts, isolation (r8 H1): allocate_payment and the Prepay Credits check writers take the customer's receipt lock
--       and then run the duplicate lookup, but a REPEATABLE READ or SERIALIZABLE transaction keeps the snapshot it took
--       before waiting for that lock. The lookup every receipt writer calls after the lock
--       (_check_duplicate_receipt_20261213: allocate_payment, Prepay Credits check create and edit) now refuses any
--       transaction that is not READ COMMITTED (RECEIPT_NEEDS_READ_COMMITTED, SQLSTATE 0A000) before anything is saved.
--   Receipts, what a redacted warning reveals (r8 H2, r9 H2): (a) the Record Anyway token is a random 32-hex nonce
--       followed by HMAC(key, nonce || the bound inputs), so identical requests get different tokens and Record Anyway
--       recomputes it with the nonce it sends back (a changed match set still makes it stale); (b) a returned check is
--       left out of the matches only for admin and Office, who may read returns; for everyone else it still matches,
--       so whether a warning appears and which entries it names never depend on returned-check state they cannot
--       read. Swept: the other receipt and duplicate paths (Prepay Credits create and edit, returned check, outside
--       refund) are admin or admin/Office only; allocate_payment's Record Anyway match list goes only to the admin-only
--       audit log, and its activity text for others is the round-5 generic text.
--   Billing activity (r8 H3, r9 H1, r10 H1-H2): one classifier, _activity_is_billing(event_type, related_entity_type),
--       holds round 7's billing rule; _activity_row_hidden_from_caller uses it, and activity_insert refuses every client
--       billing row. The database writes the four billing entries the screens used to write, inside the operation, from
--       its committed record (one trigger function, _activity_feed_from_billing_record, owner postgres):
--         apply_write_off: a write_offs row of kind 'write_off' (early-pay discounts write none);
--         return_credited: a return whose status becomes 'credited';
--         prepay_check_created: the Prepay Credits check audit row (one per check, not per bucket);
--         prepay_applied: each prepay_applications row (single-invoice apply; batch apply calls it per invoice).
--       Same event type, description, related entity and actor as the screens wrote. The screens' own logActivity
--       calls for them are now refused, and logActivity swallows that (it returns false). write_off_reversed and
--       commission_payment_voided are already logged by their own RPCs; commission payment create, post and batch are
--       off until M16; customer-wide prepay apply is disabled. The definer writers run as the table owner.
--       The records the feed is built from cannot be inserted by a signed-in user: INSERT on write_offs is revoked from
--       anon and authenticated (only the admin policy of 20260727145843 allowed it, and no screen uses it), and the
--       pre- and postflight refuse any other role with INSERT on write_offs, prepay_applications, financial_audit_log or
--       returns (service_role, the server key, is allowed).
--   Receipts, one decision (r11 H1): the duplicate decision never depends on redaction or on a role read twice. The
--       lookup reads the caller's role once, after the caller's locks; the Prepay Credits edit (admin only, its role read
--       moved after its month and receipt locks) gets the lookup's internal count (admin matching, never redacted, not
--       tied to the caller's role) and refuses if a count is missing. Payments and Prepay Credits check create refuse on
--       any match whatever the redaction.
--   Job ids (r8 H4, r9 H3, r11 H2-H3): a caller who cannot read jobs (jobs_select: admin and sales reps) never learns whether a
--       job id exists or takes stock in batches. Swept every SECURITY DEFINER function in the release that takes a job
--       id: Start (missing job: the common refusal for everyone; Office's batch refusal too), Complete (the wrapper's
--       batch refusal and the body's missing-job refusal), offline staging (a missing job is NOT_AUTHORIZED, not
--       TARGET_NOT_FOUND), offline processing (maps Complete's refusals; unchanged). The other release functions take no
--       job id (job creation takes a quote) or are triggers. One helper, _job_visible_to_caller() (jobs_select: admin and
--       sales reps), decides every such refusal, so the assigned applicator gets the common refusal on a batch job too;
--       one helper, _job_action_authorized_now(job) (offline staging's rule), is checked by offline processing before it
--       reports a pending job receipt's snapshot outcome (a completion already saved under the same key still replays).
--   Round 12, each swept as a class across the final state:
--     H1 (feed text): _activity_feed_from_billing_record builds every description with format() and COALESCE, so a
--       missing optional value (a Prepay Credits check saved without a number: "Prepay check (no number)") never makes
--       the NOT NULL description fail and roll back the receipt. Every branch was checked: the only nullable inputs are
--       the check record's number, total and split count, and the actors (no actor still writes no entry).
--     H2 (role after locks): the lookup every receipt writer calls after its locks (payment, Prepay Credits check create
--       and edit; Record Anyway goes through them) reads the caller's role again there, for that writer's own roles,
--       and holds the profile row FOR SHARE so a later change waits for the receipt (RECEIPT_NOT_AUTHORIZED, 42501).
--       The edit's own admin read, after its locks and before its credit row lock, is held FOR SHARE too. The early
--       checks stay for their messages.
--     H3 (job ids, every role): _job_action_authorized_now applies complete_job's caller rules for every role, stock
--       path included (nobody completes a batch job offline; Office only a live at-completion job), and offline staging
--       tells only an admin that a job is missing, so for every other role a missing, batch or forbidden job is the same
--       NOT_AUTHORIZED at staging and at processing.
--     H4 (offline replay): offline processing first looks for this receipt's exact, unexpired completion (key, actor,
--       job, complete_job's fingerprint of the payload: stage_offline_action's rule) and returns it, before any access or
--       version check; round 11's looser exception is gone.
--   Round 13:
--     H1 (job status): the private Complete body's status refusal goes through _job_visible_to_caller() like every other
--       job-specific refusal, so Billing Office and the assigned applicator get the common refusal for a scheduled or
--       completed job (Start's status refusal already did). Swept the final state: every job-id RPC granted to signed-in
--       users. Inside this release only Complete's status refusal was ungated. Outside it: get_job_billed_customers
--       (known: Job not found before its role gate); record_job_pre/post_notifications (admin and sales reps only,
--       who read jobs); confirm_field_load and get_mixable_job_recipe (one refusal for any job not open on the batch
--       path, missing included); close_field_job and end_field_job_unsprayed (Office's own batch field review).
--     H2 (offline fingerprint): one function, _complete_job_work_canonical, gives complete_job's work one canonical form
--       (precondition and nulls dropped, decimal strings as numbers without trailing zeros, times in UTC, field_acres
--       sorted by field id). complete_job, offline staging and offline processing all fingerprint that form, so the
--       work staged and the same work completed online match. Receipts saved before it (the work as sent) still match:
--       complete_job reuses an existing receipt's earlier fingerprint, staging and processing accept either form.
--   Round 13b (deliveries, same class): offline staging tells only an admin that a job or a delivery is missing; every
--     other role gets NOT_AUTHORIZED, the outcome of one they may not complete. Offline processing re-checks access
--     for a delivery receipt too, before reporting its snapshot outcome, through _delivery_action_authorized_now
--     (staging's rule: active admin or sales rep, or the active driver it is assigned to), which staging now uses as
--     well. complete_job and complete_delivery are the only operations of both functions.
--     Not added: an exact-replay lookup for delivery receipts. complete_delivery keeps an idempotency receipt, but its
--     fingerprint includes the completion evidence (20270104), which an offline payload cannot carry; offline
--     processing calls it without evidence, and that path only replays a pre-evidence receipt and otherwise completes
--     nothing (Goal 5, 20261022075000): the receipt goes to Office review. No offline delivery receipt can be the same
--     work as a completion saved since then, so there is no committed result to return.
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
  IF to_regprocedure('public._activity_is_billing(text,text)') IS NOT NULL
     OR to_regprocedure('public._activity_feed_from_billing_record()') IS NOT NULL
     OR to_regprocedure('public._job_visible_to_caller()') IS NOT NULL
     OR to_regprocedure('public._job_action_authorized_now(uuid)') IS NOT NULL
     OR to_regprocedure('public._complete_job_work_canonical(jsonb)') IS NOT NULL
     OR to_regprocedure('public._delivery_action_authorized_now(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: already applied';
  END IF;
  -- The six bodies replaced, plus the Start wrapper left as it is.
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '8b8bdbb533516a29701f842f92737a4e', false, '{postgres=X/postgres}'),
      ('public._start_job_replay_impl_20261015(uuid,uuid,text)', 'ed05015351598b428fc58cea215c53c1', true, '{postgres=X/postgres}'),
      ('public._activity_row_hidden_from_caller(text,text)', '819dbf02732897fc8799a023b254c8fe', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._complete_job_replay_impl_20261015(uuid,jsonb,uuid,text)', '86353f999898888cd0bfcc172302f6b7', true, '{postgres=X/postgres}'),
      ('public.complete_job(uuid,jsonb,uuid,text)', '841a0b5fc92f5c9245fd3d16fcbca7a8', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public.stage_offline_action(uuid,text,uuid,integer,timestamp with time zone,jsonb,text,timestamp with time zone)', '47e95e851c97a91acef3a3e1196bd2f1', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._edit_prepay_credit_replay_impl_20261015(uuid,bigint,text,text,text,uuid,text)', '4d78fc3bcad1046cfe2bb26610f24270', true, '{postgres=X/postgres}'),
      ('public.process_offline_action(uuid,text)', '499e9b58a22430b2d657967ec1270699', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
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
  -- Receipts: the lookup's callers are the three receipt writers reviewed (each takes the customer receipt lock first).
  SELECT string_agg(p.proname, ',' ORDER BY p.proname) INTO v_bad
    FROM pg_proc p WHERE p.prosrc ~ '_check_duplicate_receipt_20261213\(' AND p.proname <> '_check_duplicate_receipt_20261213';
  IF v_bad IS DISTINCT FROM '_create_prepay_check_splits_replay_impl_20261015,_edit_prepay_credit_replay_impl_20261015,allocate_payment' THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: duplicate lookup callers are not the three reviewed: %', v_bad;
  END IF;
  -- Billing activity: activity_insert is the feed's only insert policy and is as 20270427170000 left it; the feed is
  -- owned by postgres without FORCE ROW LEVEL SECURITY, so the definer writers (owner postgres) are not bound by it; the
  -- columns the feed triggers read exist, and write-offs have exactly the two reviewed kinds.
  IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a' AND polpermissive
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) =
              '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text))')
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.activity_feed'::regclass AND relrowsecurity AND NOT relforcerowsecurity
                     AND pg_get_userbyid(relowner) = 'postgres')
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('write_offs', 'kind'), ('write_offs', 'created_by'), ('write_offs', 'reason'),
                                            ('returns', 'return_number'), ('returns', 'credited_by'), ('returns', 'customer_id'),
                                            ('financial_audit_log', 'actor_user_id'), ('financial_audit_log', 'new_values'),
                                            ('prepay_applications', 'applied_by'), ('prepay_credits', 'customer_id'))) <> 10
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.write_offs'::regclass AND contype = 'c'
                     AND pg_get_constraintdef(oid) = 'CHECK ((kind = ANY (ARRAY[''write_off''::text, ''early_pay_discount''::text])))')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgname = 'zz_activity_feed_from_billing_record') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy, row security or billing records are not the ones reviewed';
  END IF;
  -- The feed's billing entries are built from these records, so no signed-in user may insert them. Same reviewed role
  -- set as 20270429130000 (authenticator, pg_write_all_data, postgres, supabase_*), plus service_role (the server key);
  -- authenticated's INSERT on write_offs (20260727145843, admins only) is the one grant revoked below.
  SELECT string_agg(r.rolname || ':' || t.tab, ',' ORDER BY r.rolname, t.tab) INTO v_bad
    FROM pg_roles r
    CROSS JOIN (VALUES ('public.write_offs'), ('public.prepay_applications'), ('public.financial_audit_log'), ('public.returns')) t(tab)
   WHERE NOT r.rolsuper
     AND r.rolname NOT IN ('authenticator', 'pg_write_all_data', 'postgres', 'service_role')
     AND r.rolname NOT LIKE 'supabase\_%'
     AND NOT pg_has_role(r.oid, (SELECT relowner FROM pg_class WHERE oid = t.tab::regclass), 'MEMBER')
     AND NOT (r.rolname = 'authenticated' AND t.tab = 'public.write_offs')
     AND EXISTS (SELECT 1 FROM pg_roles i WHERE pg_has_role(r.oid, i.oid, 'MEMBER') AND has_any_column_privilege(i.oid, t.tab, 'INSERT'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: these roles can insert billing records directly: %', v_bad;
  END IF;
  -- Job ids: Billing Office and field roles have no read on jobs (jobs_select: admin and sales reps only), and only the
  -- reviewed wrappers call the private Start and Complete bodies.
  IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.jobs'::regclass AND polcmd IN ('r', '*')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.jobs'::regclass AND polname = 'jobs_select' AND polcmd = 'r'
                     AND pg_get_expr(polqual, polrelid) = '(is_admin() OR is_sales_rep())') THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: jobs read policy is not the one reviewed';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p
   WHERE (p.prosrc ~ '_start_job_replay_impl_20261015\(' AND p.oid <> 'public.start_job(uuid,uuid,text)'::regprocedure)
      OR (p.prosrc ~ '_complete_job_replay_impl_20261015\(' AND p.oid <> 'public.complete_job(uuid,jsonb,uuid,text)'::regprocedure);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_PREFLIGHT: unexpected callers of the private Start or Complete body: %', v_bad;
  END IF;
END;
$preflight$;

-- Receipts. Body from 20270429110000; the isolation refusal, the randomized token and the returned-check rule are new.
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
  -- v0.5.0 apply review 12 (H2): every receipt writer (payment, Prepay Credits check, its edit, Record Anyway through
  -- them) checks the caller's role before it waits on the month and customer locks. A deactivation or role change
  -- committed during that wait must still stop the save, so the role is read again here, after the locks, and the
  -- profile row is held FOR SHARE: a later change to it waits until this receipt commits or rolls back (the pattern of
  -- _job_staff_can_start_or_complete). The roles are each writer's own early check.
  PERFORM 1 FROM public.profiles pr
   WHERE pr.id = p_actor AND pr.is_active
     AND pr.role = ANY (CASE p_kind WHEN 'allocate_payment' THEN ARRAY['admin', 'sales_rep', 'office']
                                    WHEN 'create_prepay_check_splits' THEN ARRAY['admin', 'office']
                                    WHEN 'edit_prepay_credit' THEN ARRAY['admin'] END)
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_AUTHORIZED: your access changed while this receipt was waiting to save. Nothing was saved.'
      USING ERRCODE = '42501';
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

  -- Which receipts matched (their dates, numbers and how many) can show which one a returned check excluded, and only
  -- admin and Office may read returns (v0.5.0 apply review 3, H3).
  -- v0.5.0 apply review 11 (H1): this is the one role read for the duplicate decision, after the caller's locks. The
  -- Prepay Credits edit (admin only, checked once after its locks) asks for the internal count: admin matching, never
  -- redacted and independent of the caller's role, so a demotion mid-edit cannot turn its guard into a no-op.
  v_billing := p_kind = 'edit_prepay_credit'
    OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = p_actor AND pr.is_active AND pr.role IN ('admin', 'office'));

  -- Match within the same method group at the whole receipt total. Unknown methods match neither group.
  -- v0.5.0 apply review 9 (H2): a returned check is left out only for admin and Office, who may read returns. For
  -- everyone else it still matches, so whether a warning appears, and which entries it names, never depends on
  -- returned-check state they cannot read.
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
       AND (NOT v_billing OR NOT EXISTS (SELECT 1 FROM public.money_reversals mr WHERE mr.kind = 'returned_check' AND mr.allocation_set_id = a.id))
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
     WHERE b.total = p_total_cents AND (NOT v_billing OR NOT b.returned)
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

  -- Everyone but admin and Office gets the same refusal with one generic match, and their override's activity entry
  -- names no earlier receipt; the admin-only audit entry still lists every match (v0.5.0 apply review 3, H3).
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

-- Billing activity. Round 7's billing rule (20270429130000), unchanged, as the one classifier the read and insert rules share.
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

-- Billing activity. Body from 20270429130000; the billing test now calls the shared classifier, the rest is unchanged.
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

-- Billing activity. A signed-in user cannot insert any billing entry; the database writes them.
ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type));

-- Billing activity. The four entries the screens wrote, now written by the database from the committed record, with
-- the screens' event type, description, related entity and actor. No actor (a server job) writes no entry, so the
-- operation itself never fails on the feed.
-- idempotency-body-check: exempt -- trigger, not a callable RPC.
CREATE OR REPLACE FUNCTION public._activity_feed_from_billing_record()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event text;
  v_description text;
  v_entity_type text;
  v_entity_id uuid;
  v_customer uuid;
  v_actor uuid;
BEGIN
  -- v0.5.0 apply review 10 (H1, H2): clients cannot write billing entries, so the operation's own record writes them.
  IF TG_TABLE_NAME = 'write_offs' THEN
    -- v0.5.0 apply review 12 (H1): format() writes a missing value as empty text, so no input can make the description
    -- NULL (activity_feed.description is NOT NULL and a failed feed insert would roll back the receipt itself).
    SELECT 'apply_write_off', format('Write-off of $%s applied to invoice %s. Reason: %s',
             to_char(NEW.amount_cents / 100.0, 'FM999,999,999,990.00'), i.invoice_number, btrim(NEW.reason)),
           'invoice', NEW.invoice_id, NULL::uuid, NEW.created_by
      INTO v_event, v_description, v_entity_type, v_entity_id, v_customer, v_actor
      FROM public.invoices i WHERE i.id = NEW.invoice_id;
  ELSIF TG_TABLE_NAME = 'returns' THEN
    SELECT 'return_credited', format('Credit issued for return %s', NEW.return_number), 'return', NEW.id, NULL::uuid,
           COALESCE(NEW.credited_by, auth.uid())
      INTO v_event, v_description, v_entity_type, v_entity_id, v_customer, v_actor;
  ELSIF TG_TABLE_NAME = 'financial_audit_log' THEN
    -- A check may be saved without a number (20270429001200): it reads "Prepay check (no number)".
    SELECT 'prepay_check_created', format('Prepay check %s ($%s) split into %s bucket(s)',
             COALESCE('#' || NULLIF(btrim(NEW.new_values ->> 'reference_number'), ''), '(no number)'),
             COALESCE(to_char((NEW.new_values ->> 'total_cents')::numeric / 100.0, 'FM999,999,999,990.00'), '?'),
             COALESCE(NEW.new_values ->> 'split_count', '?')),
           'customer', NEW.entity_id, NEW.entity_id, NEW.actor_user_id
      INTO v_event, v_description, v_entity_type, v_entity_id, v_customer, v_actor;
  ELSIF TG_TABLE_NAME = 'prepay_applications' THEN
    SELECT 'prepay_applied', format('Applied $%s prepay to 1 invoice(s) for %s',
             to_char(NEW.applied_amount_cents / 100.0, 'FM999,999,999,990.00'), c.farm_name),
           'customer', c.id, c.id, COALESCE(NEW.applied_by, auth.uid())
      INTO v_event, v_description, v_entity_type, v_entity_id, v_customer, v_actor
      FROM public.prepay_credits pc JOIN public.customers c ON c.id = pc.customer_id WHERE pc.id = NEW.prepay_credit_id;
  END IF;
  IF v_event IS NOT NULL AND v_actor IS NOT NULL THEN
    INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES (v_event, COALESCE(v_description, v_event), v_actor, v_entity_type, v_entity_id, v_customer);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._activity_feed_from_billing_record() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_activity_feed_from_billing_record AFTER INSERT ON public.write_offs
  FOR EACH ROW WHEN (NEW.kind = 'write_off') EXECUTE FUNCTION public._activity_feed_from_billing_record();
CREATE TRIGGER zz_activity_feed_from_billing_record AFTER UPDATE OF status ON public.returns
  FOR EACH ROW WHEN (NEW.status = 'credited' AND OLD.status IS DISTINCT FROM 'credited')
  EXECUTE FUNCTION public._activity_feed_from_billing_record();
CREATE TRIGGER zz_activity_feed_from_billing_record AFTER INSERT ON public.financial_audit_log
  FOR EACH ROW WHEN (NEW.operation_type = 'prepay_credit_created' AND NEW.entity_type = 'prepay_credit' AND NEW.new_values ? 'split_count')
  EXECUTE FUNCTION public._activity_feed_from_billing_record();
CREATE TRIGGER zz_activity_feed_from_billing_record AFTER INSERT ON public.prepay_applications
  FOR EACH ROW EXECUTE FUNCTION public._activity_feed_from_billing_record();

-- Billing records: no screen inserts write-offs (apply_write_off and the early-pay sync are definer functions).
REVOKE INSERT ON public.write_offs FROM PUBLIC, anon, authenticated;


-- Job ids. Whether the caller can read jobs at all (jobs_select: admin and sales reps). Every job RPC in the release asks
-- this before any job-specific refusal (missing job, stock path, status): a caller who cannot read jobs gets the common
-- refusal instead (v0.5.0 apply review 11, H2).
-- idempotency-body-check: exempt -- read check, not a callable RPC.
CREATE OR REPLACE FUNCTION public._job_visible_to_caller()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(public.is_admin() OR public.is_sales_rep(), false);
$function$;
REVOKE ALL ON FUNCTION public._job_visible_to_caller() FROM PUBLIC, anon, authenticated, service_role;

-- Job ids. Whether the caller may complete this job right now: offline staging's own rule (20270428150000), shared with
-- offline processing so a pending receipt never reports the job's state to someone who lost access (apply review 11, H3).
-- v0.5.0 apply review 12 (H3): complete_job's caller rules for every role, its stock-path rules included (nobody
-- completes a batch job here; Office only a live at-completion job), so for anyone but an admin a missing job, a batch
-- job and a job they may not complete give the same NOT_AUTHORIZED at staging and at processing.
-- idempotency-body-check: exempt -- read check, not a callable RPC.
CREATE OR REPLACE FUNCTION public._job_action_authorized_now(p_entity_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
BEGIN
  SELECT p.role INTO v_actor_role FROM public.profiles p WHERE p.id = v_actor AND p.is_active = true;
  IF NOT FOUND OR NOT COALESCE(public.is_admin() OR public.is_office() OR public.is_sales_rep() OR public.is_applicator(), false) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.jobs j
     WHERE j.id = p_entity_id AND j.stock_path IS DISTINCT FROM 'batch'
       AND (NOT public.is_office() OR (j.stock_path = 'at_completion' AND j.deleted_at IS NULL))
  ) THEN
    RETURN false;
  END IF;
  RETURN COALESCE((
      public._job_staff_can_start_or_complete(p_entity_id, false)
      OR public._is_job_applicator(p_entity_id)  -- KI-73 part C: access ends when the job ends
      OR (
        public.is_applicator()
        AND public._is_dispatched_to_me(p_entity_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.job_fields jf2
          WHERE jf2.job_id = p_entity_id
            AND NOT EXISTS (
              SELECT 1
              FROM public.job_location_dispatches d2
              WHERE d2.job_field_id = jf2.id
                AND d2.dispatch_status = 'dispatched'
                AND (
                  d2.applicator_id = v_actor
                  OR (
                    d2.crew_id IS NOT NULL
                    AND EXISTS (
                      SELECT 1
                      FROM public.ground_crew_members gcm
                      JOIN public.ground_crews gc ON gc.id = gcm.crew_id
                      WHERE gcm.crew_id = d2.crew_id
                        AND gcm.profile_id = v_actor
                        AND gcm.is_active
                        AND gc.is_active
                    )
                  )
                )
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.job_location_dispatches d
          WHERE d.job_id = p_entity_id
            AND d.dispatch_status = 'dispatched'
            AND NOT (
              (d.applicator_id IS NOT NULL AND d.applicator_id = v_actor)
              OR (
                d.crew_id IS NOT NULL
                AND EXISTS (
                  SELECT 1
                  FROM public.ground_crew_members gcm
                  JOIN public.ground_crews gc ON gc.id = gcm.crew_id
                  WHERE gcm.crew_id = d.crew_id
                    AND gcm.profile_id = v_actor
                    AND gcm.is_active
                    AND gc.is_active
                )
              )
            )
        )
      )
    ), false);
END;
$function$;
REVOKE ALL ON FUNCTION public._job_action_authorized_now(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Deliveries: offline Complete. Whether the caller may complete this delivery right now: offline staging's own rule
-- (active admin or sales rep, or the active driver it is assigned to), shared with offline processing so a pending
-- receipt never reports the delivery's state to someone who lost it (v0.5.0 apply review 13b).
-- idempotency-body-check: exempt -- read check, not a callable RPC.
CREATE OR REPLACE FUNCTION public._delivery_action_authorized_now(p_entity_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN public.deliveries d ON d.id = p_entity_id
     WHERE p.id = auth.uid() AND p.is_active = true
       AND (p.role IN ('admin', 'sales_rep')
            OR (p.role = 'driver' AND d.assigned_driver IS NOT NULL AND d.assigned_driver = p.id))
  );
$function$;
REVOKE ALL ON FUNCTION public._delivery_action_authorized_now(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Job ids: offline Complete. complete_job's work in one canonical form for the replay fingerprint, used by complete_job,
-- offline staging and offline processing (v0.5.0 apply review 13, H2): the version precondition and JSON nulls dropped,
-- decimal strings as numbers without trailing zeros, times as UTC, field_acres as {field_id, acres_applied} sorted by
-- field id. Values it cannot read are kept as sent (complete_job validates them). Staging's stored payload and the
-- payload it came from give the same form.
-- idempotency-body-check: exempt -- pure transform, not a callable RPC.
CREATE OR REPLACE FUNCTION public._complete_job_work_canonical(p_applied_info jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_num constant text := '^-?([0-9]+(\.[0-9]+)?|\.[0-9]+)$';
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v jsonb;
  v_key text;
BEGIN
  IF jsonb_typeof(p_applied_info) IS DISTINCT FROM 'object' THEN RETURN p_applied_info; END IF;
  SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v
    FROM jsonb_each(p_applied_info - 'expected_job_updated_at') e WHERE e.value <> 'null'::jsonb;
  FOREACH v_key IN ARRAY ARRAY['wind_speed', 'temperature', 'humidity', 'actual_gallons_applied'] LOOP
    IF jsonb_typeof(v -> v_key) IN ('number', 'string') AND (v ->> v_key) ~ v_num THEN
      v := v || jsonb_build_object(v_key, trim_scale((v ->> v_key)::numeric));
    END IF;
  END LOOP;
  FOREACH v_key IN ARRAY ARRAY['actual_start_time', 'actual_end_time'] LOOP
    IF jsonb_typeof(v -> v_key) = 'string' THEN
      BEGIN
        v := v || jsonb_build_object(v_key,
          to_char((v ->> v_key)::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
      EXCEPTION WHEN data_exception THEN NULL;
      END;
    END IF;
  END LOOP;
  IF jsonb_typeof(v -> 'field_acres') = 'array' AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v -> 'field_acres') e
     WHERE jsonb_typeof(e) <> 'object' OR (e - ARRAY['field_id', 'acres_applied']) <> '{}'::jsonb
        OR jsonb_typeof(e -> 'field_id') IS DISTINCT FROM 'string' OR (e ->> 'field_id') !~* v_uuid
        OR jsonb_typeof(e -> 'acres_applied') NOT IN ('number', 'string') OR (e ->> 'acres_applied') !~ v_num
  ) THEN
    v := v || jsonb_build_object('field_acres', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id', (e ->> 'field_id')::uuid,
                                                   'acres_applied', trim_scale((e ->> 'acres_applied')::numeric))
                                ORDER BY lower(e ->> 'field_id')), '[]'::jsonb)
        FROM jsonb_array_elements(v -> 'field_acres') e));
  END IF;
  RETURN v;
END;
$function$;
REVOKE ALL ON FUNCTION public._complete_job_work_canonical(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Job ids: Start. Body from 20270429110000; only the missing-job refusal and the common refusal on stock path and status
-- for callers who cannot read jobs are new.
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
    IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to start this job'; END IF;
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
    IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to start this job'; END IF;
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

-- Job ids: Complete's body. Body from 20270428150000; only the missing-job refusal for a caller who cannot read jobs is new.
CREATE OR REPLACE FUNCTION public._complete_job_replay_impl_20261015(p_job_id uuid, p_applied_info jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor          uuid := auth.uid();
  v_existing       jsonb;
  v_job            record;
  v_actual_note    text := p_applied_info->>'notes';
  v_note_space constant text := E' \t\n\r\f\013\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000';
  v_record_number  text;
  v_record_id      uuid;
  v_product_data   jsonb;
  v_weather        jsonb;
  v_chem           record;
  v_inv            record;
  v_inv_found      boolean;
  v_jf             record;
  v_first_field_id uuid;
  v_field_count    int := 0;
  v_short_count    int := 0;
  v_new_avail      numeric;
  v_short_flag     boolean;
  v_result         jsonb;
  v_deduct_qty     numeric;
  -- Count once: this line's claim, the job/ticket group's claims and amount taken so far,
  -- and the part of the claim another posting already took.
  v_claim          numeric;
  v_cj             numeric;
  v_ct             numeric;
  v_taken          numeric;
  v_counted        numeric;
  v_counted_count  int := 0;
  -- U11<<< raw-fallback bookkeeping for unconvertible units
  v_unconverted    boolean;
  v_unconv_count   int := 0;
  -- >>>U11
  -- U12 (Codex R2 P2): running sum of the per-field acres actually recorded, so
  -- the record header can be corrected when the caller sent 'field_acres' overrides.
  v_acres_sum      numeric := 0;
  v_auto_draft_on    boolean := false;
  v_existing_invoice uuid;
  v_auto_draft_key   text;
  -- N2-7 #106a/#106b<<< actual application date + applicator snapshot locals.
  v_application_date date;
  -- KI-185 (decision 33): sprayed acres per job field, the planned and sprayed totals, each line's sprayed quantity.
  v_elem           jsonb;
  v_acres_txt      text;
  v_match          uuid;
  v_field_name     text;
  v_field_size     numeric;
  v_given          jsonb := '{}'::jsonb;
  v_confirm_acres  boolean;
  v_planned        numeric := 0;
  v_applicator_id      uuid;
  v_applicator_name    text;
  v_applicator_license text;
  -- >>>N2-7
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing
      FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'complete_job';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT j.*, c.farm_name AS customer_name
    INTO v_job
    FROM jobs j
    JOIN customers c ON c.id = j.customer_id
   WHERE j.id = p_job_id
   FOR UPDATE OF j;

  IF NOT FOUND THEN
    -- v0.5.0 apply review 9 (H3): a caller who cannot read jobs (jobs_select: admin and sales reps) gets the same
    -- refusal for a missing job as for a job they may not complete.
    IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to complete this job'; END IF;
    RAISE EXCEPTION 'Job not found: %', p_job_id;
  END IF;

  -- Location-only completion still requires full coverage and no competing dispatch.
  IF NOT (
    public._job_staff_can_start_or_complete(p_job_id, true)
    OR public._is_job_applicator(p_job_id)  -- KI-73 part C: access ends when the job ends
    OR (
      is_applicator()
      AND public._is_dispatched_to_me(p_job_id)
      -- (1) every field on the job is actively dispatched to the caller.
      -- Crew ownership requires BOTH the membership row AND the crew itself to
      -- be active (RLS R2 M2) — matching _is_dispatched_to_me and the
      -- job_location_dispatches_select policy, so the completion power is never
      -- looser than the read power.
      AND NOT EXISTS (
        SELECT 1
          FROM job_fields jf2
         WHERE jf2.job_id = p_job_id
           AND NOT EXISTS (
             SELECT 1
               FROM job_location_dispatches d2
              WHERE d2.job_field_id = jf2.id
                AND d2.dispatch_status = 'dispatched'
                AND (
                  d2.applicator_id = v_actor
                  OR (d2.crew_id IS NOT NULL AND EXISTS (
                        SELECT 1
                          FROM ground_crew_members gcm
                          JOIN ground_crews gc ON gc.id = gcm.crew_id
                         WHERE gcm.crew_id = d2.crew_id
                           AND gcm.profile_id = v_actor
                           AND gcm.is_active
                           AND gc.is_active))
                )
           )
      )
      -- (2) and nobody ELSE holds an active dispatch on the job. The applicator
      -- comparison is wrapped null-safe (RLS R2 M1): on a crew-held dispatch
      -- d.applicator_id IS NULL, and `NULL = v_actor` would poison the NOT()
      -- into NULL and silently drop the row from the EXISTS.
      AND NOT EXISTS (
        SELECT 1
          FROM job_location_dispatches d
         WHERE d.job_id = p_job_id
           AND d.dispatch_status = 'dispatched'
           AND NOT (
             (d.applicator_id IS NOT NULL AND d.applicator_id = v_actor)
             OR (d.crew_id IS NOT NULL AND EXISTS (
                   SELECT 1
                     FROM ground_crew_members gcm
                     JOIN ground_crews gc ON gc.id = gcm.crew_id
                    WHERE gcm.crew_id = d.crew_id
                      AND gcm.profile_id = v_actor
                      AND gcm.is_active
                      AND gc.is_active))
           )
      )
    )
  ) THEN
    IF public.is_sales_rep() THEN
      RAISE EXCEPTION 'This job needs its selling rep or job creator with Jobs access. Ask an admin for help.';
    END IF;
    RAISE EXCEPTION 'Not authorized to complete this job';
  END IF;

  IF v_job.status != 'in_progress' THEN
    -- v0.5.0 apply review 13 (H1): Billing Office and applicators cannot read jobs; a job they may complete that is not
    -- in progress gets the common refusal, not its status.
    IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to complete this job'; END IF;
    RAISE EXCEPTION 'Job must be in_progress before completion. Current status: %. Use start_job() first.', v_job.status;
  END IF;

  -- Check the version after authorization while the job is locked and before any completion writes.
  IF jsonb_typeof(p_applied_info) = 'object' AND p_applied_info ? 'expected_job_updated_at'
     AND (p_applied_info->>'expected_job_updated_at')::timestamptz IS DISTINCT FROM v_job.updated_at THEN
    RAISE EXCEPTION 'JOB_CHANGED_SINCE_LOADED: This job changed after you opened it. Reload the job and recheck the applied acres before completing.';
  END IF;

  -- Existing callers keep their previous contract. Never silently use planned
  -- acres for staff newly admitted by #3711. Ownership was checked above.
  v_confirm_acres := public.is_office() OR (public.is_sales_rep() AND EXISTS (
    SELECT 1 FROM public.quotes q WHERE q.id = v_job.quote_id AND q.created_by IS DISTINCT FROM v_actor
  ));
  IF v_confirm_acres AND (p_applied_info->>'expected_job_updated_at') IS NULL THEN
    RAISE EXCEPTION 'Review the started job and confirm acres sprayed for every field before completing. Use a form that supports per-field acres.' USING ERRCODE = '22023';
  END IF;

  -- KI-185: the acres sprayed on each job field, by its master field (a field is on a job once:
  -- job_fields_job_id_field_id_key). A job field not listed keeps today's fallback (planned acres): the phone sends [] for a whole-job card and only
  -- the fields its card shows. A bad entry refuses
  -- the completion; nothing is clamped or guessed.
  IF p_applied_info ? 'field_acres' THEN
    IF jsonb_typeof(p_applied_info->'field_acres') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'FIELD_ACRES_INVALID: the acres sprayed must be sent as a list of fields. Nothing was completed.' USING ERRCODE = '22023';
    END IF;
    FOR v_elem IN SELECT e FROM jsonb_array_elements(p_applied_info->'field_acres') e LOOP
      IF jsonb_typeof(v_elem) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'FIELD_ACRES_INVALID: each field''s acres sprayed must name its field. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      v_acres_txt := btrim(v_elem->>'acres_applied');
      IF v_acres_txt IS NULL OR v_acres_txt !~ '^([0-9]+(\.[0-9]*)?|\.[0-9]+)$' THEN
        RAISE EXCEPTION 'FIELD_ACRES_INVALID: acres sprayed must be a number of 0 or more for every field. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      SELECT jf.field_id INTO v_match FROM job_fields jf
       WHERE jf.job_id = p_job_id AND jf.field_id::text = lower(btrim(v_elem->>'field_id'));
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_ACRES_UNKNOWN_FIELD: acres sprayed were sent for a field that is not on this job. Reload the job and try again. Nothing was completed.' USING ERRCODE = '22023';
      ELSIF v_given ? v_match::text THEN
        RAISE EXCEPTION 'FIELD_ACRES_DUPLICATE: acres sprayed were sent twice for one field. Reload the job and try again. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      -- Mason, 2026-12-06 ("guard"): a field cannot be sprayed on more acres than the field has (a typo like 800 for 80);
      -- overspray up to the field's size is allowed. The size is the largest the app knows (the office override, the mapped
      -- size, the recorded size, or this job's planned acres for it, Sol 2026-12-06), so a job scheduled from any of them
      -- completes; a field with no size anywhere is not checked.
      SELECT f.field_name, GREATEST(COALESCE(f.override_acres, 0), COALESCE(f.measured_acres, 0), COALESCE(f.total_acres, 0),
                                    COALESCE((SELECT max(jf.acres_to_treat) FROM job_fields jf WHERE jf.job_id = p_job_id AND jf.field_id = f.id), 0))
        INTO v_field_name, v_field_size FROM fields f WHERE f.id = v_match;
      IF v_field_size > 0 AND v_acres_txt::numeric > v_field_size THEN
        RAISE EXCEPTION 'FIELD_ACRES_TOO_LARGE: % acres sprayed is more than field % has (% acres). Check the number. Nothing was completed.',
          v_acres_txt::numeric, v_field_name, v_field_size USING ERRCODE = '22023';
      END IF;
      v_given := v_given || jsonb_build_object(v_match::text, v_acres_txt::numeric);
    END LOOP;
  END IF;
  -- Crew View seeds field_acres from the plan. Only an explicit confirmation
  -- of the reviewed values can enable a newly admitted completion.
  IF v_confirm_acres AND ((p_applied_info->'acres_confirmed') IS DISTINCT FROM 'true'::jsonb
    OR v_given = '{}'::jsonb OR EXISTS (
    SELECT 1 FROM public.job_fields jf LEFT JOIN public.fields f ON f.id = jf.field_id
     WHERE jf.job_id = p_job_id AND (f.id IS NULL OR NOT (v_given ? jf.field_id::text))
  )) THEN
    RAISE EXCEPTION 'Confirm acres sprayed for every field before completing this job.' USING ERRCODE = '22023';
  END IF;

  -- Fires A4's jobs lifecycle trigger → _sync_job_holds releases this job's hold
  -- and re-syncs the parent quote (keeping the draw). The quote hold / booking is
  -- owned by A4 from here; the loop below only deducts physical stock.
  UPDATE jobs SET status = 'completed' WHERE id = p_job_id;

  INSERT INTO job_applied_info (
    job_id, actual_start_time, actual_end_time,
    wind_speed, wind_direction, temperature, humidity,
    actual_gallons_applied, notes
  ) VALUES (
    p_job_id,
    CASE WHEN p_applied_info->>'actual_start_time' IS NOT NULL
      THEN (p_applied_info->>'actual_start_time')::timestamptz ELSE NULL END,
    CASE WHEN p_applied_info->>'actual_end_time' IS NOT NULL
      THEN (p_applied_info->>'actual_end_time')::timestamptz ELSE NULL END,
    (p_applied_info->>'wind_speed')::numeric,
    p_applied_info->>'wind_direction',
    (p_applied_info->>'temperature')::numeric,
    (p_applied_info->>'humidity')::numeric,
    (p_applied_info->>'actual_gallons_applied')::numeric,
    p_applied_info->>'notes'
  )
  ON CONFLICT (job_id) DO UPDATE SET
    actual_start_time      = COALESCE(EXCLUDED.actual_start_time,      job_applied_info.actual_start_time),
    actual_end_time        = EXCLUDED.actual_end_time,
    wind_speed             = EXCLUDED.wind_speed,
    wind_direction         = EXCLUDED.wind_direction,
    temperature            = EXCLUDED.temperature,
    humidity               = EXCLUDED.humidity,
    actual_gallons_applied = EXCLUDED.actual_gallons_applied,
    notes                  = EXCLUDED.notes;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'product_id',       jc.product_id,
        'job_chemical_id',  jc.id,  -- KI-185: ties the line's stock claim to it (ids change if the job is saved later)
        'product_name',     p.product_name,
        'quantity',         jc.quantity,
        'unit',             jc.unit,
        'rate_per_acre',    jc.rate_per_acre,
        'rate_unit',        jc.rate_unit,
        'epa_registration', p.epa_registration,
        'is_rup',           COALESCE(p.is_rup, false),
        -- U4<<< legal record marks a grower-supplied product; the row STAYS in
        -- product_data (REI/PHI watchdog + as-applied proof still see it). (#53/#54)
        'customer_supplied', jc.customer_supplied
        -- >>>U4
      )
      ORDER BY jc.sort_order
    ),
    '[]'::jsonb
  )
  INTO v_product_data
  FROM job_chemicals jc
  LEFT JOIN products p ON p.id = jc.product_id
  WHERE jc.job_id = p_job_id;

  v_weather := jsonb_build_object(
    'wind_speed',     (p_applied_info->>'wind_speed')::numeric,
    'wind_direction', p_applied_info->>'wind_direction',
    'temperature',    (p_applied_info->>'temperature')::numeric,
    'humidity',       (p_applied_info->>'humidity')::numeric
  );

  v_record_number := next_application_record_number();

  SELECT field_id INTO v_first_field_id
    FROM job_fields
   WHERE job_id = p_job_id
   ORDER BY sort_order, id
   LIMIT 1;

  -- N2-7 #106a<<< the ACTUAL application date. The job_applied_info upsert above already
  -- merged the completer-sent start with the start_job-stamped start
  -- (COALESCE(EXCLUDED.actual_start_time, existing)), so that row's actual_start_time is
  -- the single source of truth for "when it was actually applied". Prefer the just-sent
  -- value, then the stored start, then fall back to v_job.job_date EXACTLY as before this
  -- migration when no actual start exists anywhere (byte-identical to old behavior).
  -- Codex R1 P2: cast through the BUSINESS timezone, not the session default
  -- (UTC on Supabase) — a 7:30 PM Central start is still "today" on the legal
  -- record, not tomorrow. CRX operates in US Central only (single-region ag
  -- retailer); if that ever changes this becomes an app_settings value.
  v_application_date := COALESCE(
    (
      COALESCE(
        (p_applied_info->>'actual_start_time')::timestamptz,
        (SELECT jai.actual_start_time FROM job_applied_info jai WHERE jai.job_id = p_job_id)
      ) AT TIME ZONE 'America/Chicago'
    )::date,
    v_job.job_date
  );
  -- >>>N2-7 #106a

  -- N2-7 #106b<<< snapshot the applicator's identity as-of NOW onto the legal record.
  -- Same applicator the record is attributed to (below): the completer when they're an
  -- applicator, else the job-header applicator (which may be NULL for wizard-dispatched
  -- jobs → both snapshot columns stay NULL, additive-safe).
  v_applicator_id := CASE WHEN is_applicator() THEN v_actor ELSE v_job.applicator_id END;
  IF v_applicator_id IS NOT NULL THEN
    SELECT pr.full_name, pr.applicator_license_number
      INTO v_applicator_name, v_applicator_license
      FROM profiles pr WHERE pr.id = v_applicator_id;
    -- Codex R1 P2: applicator_licenses is the CANONICAL license store for staff
    -- (the assignment gate + UI read it); profiles.applicator_license_number is
    -- not maintained by the current frontend. Prefer the newest active canonical
    -- license; keep the profiles value only as a fallback for shops that typed
    -- it there.
    SELECT COALESCE(
             (SELECT al.license_number
                FROM applicator_licenses al
               WHERE al.profile_id = v_applicator_id
                 AND al.is_active = true
               ORDER BY al.expiry_date DESC NULLS LAST
               LIMIT 1),
             v_applicator_license
           )
      INTO v_applicator_license;
  END IF;
  -- >>>N2-7 #106b

  INSERT INTO application_records (
    record_number, source_type, source_id,
    customer_id, applicator_id, field_id,
    application_date, product_data,
    total_acres, total_volume, total_volume_unit,
    vehicle_id, weather_conditions,
    notes, season, created_by,
    -- N2-7 #106b: legal-record applicator snapshot columns.
    applicator_name, applicator_license_number
  ) VALUES (
    v_record_number, 'job', p_job_id,
    v_job.customer_id,
    -- U12 (Codex R2 P1): attribute the legal application record to the person who
    -- ACTUALLY completed it when that person is an applicator — the new location-
    -- dispatch path means the completer may not be jobs.applicator_id (which can
    -- even be NULL for wizard-dispatched jobs). For the whole-job assignee this is
    -- the same value as before (v_actor = v_job.applicator_id); for office closes
    -- (admin/sales_rep) keep the job-header applicator exactly as today.
    -- N2-7: this is exactly v_applicator_id (computed above from the same CASE), so
    -- applicator_id is byte-identical to live; reusing the local keeps it in lockstep
    -- with the name/license snapshot.
    v_applicator_id,
    v_first_field_id,
    -- N2-7 #106a: actual application date (was v_job.job_date).
    v_application_date, v_product_data,
    v_job.total_acres,
    (p_applied_info->>'actual_gallons_applied')::numeric,
    'gallons',
    v_job.vehicle_id, v_weather,
    CASE
      WHEN nullif(btrim(v_actual_note, v_note_space), '') IS NULL THEN
        CASE WHEN btrim(v_job.notes, v_note_space) <> '' THEN v_job.notes END
      WHEN nullif(btrim(v_job.notes, v_note_space), '') IS NULL
        OR btrim(v_job.notes, v_note_space) = btrim(v_actual_note, v_note_space) THEN v_actual_note
      ELSE 'Planned: ' || v_job.notes || E'\nCompletion: ' || v_actual_note
    END,
    v_job.season,
    p_performed_by,
    -- N2-7 #106b: applicator identity snapshot.
    v_applicator_name, v_applicator_license
  )
  RETURNING id INTO v_record_id;

  FOR v_jf IN
    SELECT jf.field_id,
           -- KI-185: the validated acres sprayed for this job field, else the ORIGINAL chain (planned acres).
           COALESCE((v_given->>jf.field_id::text)::numeric, jf.acres_to_treat, f.total_acres, 0) AS acres,
           COALESCE(jf.acres_to_treat, f.total_acres, 0) AS planned,  -- the plan the record falls back to
           COALESCE(jf.sort_order, 0)                    AS sort_order
      FROM job_fields jf
      JOIN fields f ON f.id = jf.field_id
     WHERE jf.job_id = p_job_id
     ORDER BY jf.sort_order, jf.id
  LOOP
    INSERT INTO application_record_fields (application_record_id, field_id, acres, sort_order)
    VALUES (v_record_id, v_jf.field_id, v_jf.acres, v_jf.sort_order);
    v_field_count := v_field_count + 1;
    v_acres_sum   := v_acres_sum + COALESCE(v_jf.acres, 0);
    v_planned     := v_planned + v_jf.planned;
  END LOOP;
  -- KI-185: the acres as stored (the column's own rounding), so stock and billing start from one figure.
  SELECT COALESCE(sum(arf.acres), 0) INTO v_acres_sum FROM application_record_fields arf WHERE arf.application_record_id = v_record_id;

  -- KI-185 (Mason, 2026-11-22, answer 4): a job with 0 acres sprayed on every field is not completed; the office cancels it.
  -- A job planned at 0 (blank) acres on every field is not a short spray: it completes and bills its plan, as today (Taha, 2026-12-07).
  IF v_acres_sum = 0 AND (v_confirm_acres OR (v_field_count > 0 AND v_planned > 0)) THEN
    RAISE EXCEPTION 'NOTHING_SPRAYED: every field on this job has 0 acres sprayed. Nothing was completed; cancel the job instead.' USING ERRCODE = 'P0001';
  END IF;

  -- KI-185: the record keeps what was sprayed. Each product line carries its sprayed quantity (quantity) beside the
  -- planned one; the header carries the planned and sprayed totals; billing reads these, never the plan. A job with no
  -- fields is left as before (nothing to scale; billed as before).
  UPDATE application_records ar
     SET sprayed_revision = 1,
         planned_acres    = v_planned,
         product_data     = COALESCE((
           SELECT jsonb_agg(e || jsonb_build_object(
                    'planned_quantity', e->'quantity',
                    'quantity', public._job_sprayed_qty_20270418((e->>'quantity')::numeric, v_planned, v_acres_sum))
                  ORDER BY ord)
             FROM jsonb_array_elements(ar.product_data) WITH ORDINALITY x(e, ord)), '[]'::jsonb)
   WHERE ar.id = v_record_id AND v_field_count > 0
     AND (v_planned > 0 OR v_acres_sum > 0);  -- all-blank job: no sprayed record, so it bills and draws the plan as today

  -- KI-185 (Mason, 2026-12-06: "Fix it in this PR"): a booking-backed job draws only what was sprayed; the unused
  -- booked quantity stays on the customer's booking. The status trigger above drew the plan; rebuild this job's draw now
  -- that the record holds the sprayed quantities (the trigger's own completing mark, cleared the same way).
  IF v_job.quote_id IS NOT NULL AND v_field_count > 0 AND v_acres_sum IS DISTINCT FROM v_planned THEN
    PERFORM set_config('crx.job_completing', p_job_id::text, true);
    PERFORM public._sync_quote_job_reservations(v_job.quote_id, auth.uid());
    PERFORM set_config('crx.job_completing', '', true);
  END IF;

  -- U12 (Codex R2 P2): when the caller sent per-field applied-acres overrides,
  -- the record HEADER must reflect what was actually recorded, not the planned
  -- job total — reports read application_records.total_acres. Only corrected
  -- when 'field_acres' was provided: callers that omit it keep today's header
  -- value byte-for-byte (v_job.total_acres), preserving backward compatibility.
  IF v_field_count > 0 THEN
    UPDATE application_records
       SET total_acres = v_acres_sum
     WHERE id = v_record_id;
  END IF;

  FOR v_chem IN
    SELECT jc.product_id, jc.unit, p.inventory_unit AS inv_unit, p.product_form AS prod_form,
           jc.quantity AS planned_quantity,
           public._job_sprayed_qty_20270418(jc.quantity, v_planned, v_acres_sum) AS quantity  -- KI-185: what was sprayed
      FROM job_chemicals jc
      JOIN products p ON p.id = jc.product_id
     -- U4<<< skip customer-supplied lines: they came from the grower, not our
     -- shed — no stock to deduct, no 'job_applied' inventory transaction. (#53/#54)
     WHERE jc.job_id = p_job_id AND jc.quantity > 0 AND jc.customer_supplied = false
     -- >>>U4
     ORDER BY jc.sort_order, jc.id  -- count once: credit goes to lines in a fixed order
  LOOP
    -- U11<<< convert the rate-unit job-chem quantity to the product's inventory unit
    -- before deducting stock (a 16-pt line on a gallons-stocked product must remove 2
    -- gal, not 16). On an unconvertible / blank / unknown unit, DO NOT block the field
    -- job (a stuck applicator can't ship the day's work): fall back to the RAW quantity
    -- and flag the row for office review. This mirrors the hold engine EXACTLY —
    -- _sync_job_holds reserved COALESCE(field_app_priced_quantity(...), jc.quantity)
    -- inventory-units for this same line, so deducting the same fallback keeps the
    -- "reserved X → removed X" invariant intact (was: A6 hard RAISE JOB_INV_UNIT_UNCONVERTIBLE,
    -- which blocked completion of ANY job carrying an unconvertible unit).
    -- Codex P1: normalize FIRST — legacy rows may carry per-acre-suffixed units
    -- ('pt/ac'); the raw string NULLs out of the converter and would raw-deduct
    -- 16 "pt/ac" as 16 gal. normalize_rate_unit('pt/ac')='pt' → converts to 2 gal.
    -- (The hold engines share this normalization gap — queued as a follow-up;
    -- correcting the PHYSICAL deduction takes precedence over symmetry.)
    v_deduct_qty  := field_app_priced_quantity(v_chem.quantity, normalize_rate_unit(v_chem.unit), v_chem.inv_unit, v_chem.prod_form);
    v_unconverted := (v_deduct_qty IS NULL);
    IF v_unconverted THEN
      v_deduct_qty   := v_chem.quantity;      -- raw fallback, equals the reserved hold
      v_unconv_count := v_unconv_count + 1;
    END IF;
    -- >>>U11

    -- Count once: v_deduct_qty is this line's claim. Take only what the job's claims and its linked tickets'
    -- claims, whichever is larger, still need beyond what this job and its tickets already took. Earlier
    -- lines of this completion are already in the ledger and counted.
    v_claim := v_deduct_qty;
    SELECT g.job_claim, g.ticket_claim, g.taken INTO v_cj, v_ct, v_taken
      FROM public._job_stock_group_20270310(p_job_id, v_chem.product_id) g;
    -- Never more than this line claims: a ticket reversed before this rule could otherwise leave extra.
    v_deduct_qty := LEAST(v_claim, GREATEST(0, GREATEST(v_cj + v_claim, v_ct) - v_taken));
    v_counted := v_claim - v_deduct_qty;
    IF v_counted > 0 THEN
      v_counted_count := v_counted_count + 1;
    END IF;

    SELECT * INTO v_inv
      FROM inventory
     WHERE product_id = v_chem.product_id AND location = 'Main Warehouse'
     FOR UPDATE;
    v_inv_found := FOUND;

    v_new_avail  := COALESCE(v_inv.quantity_available, 0) - v_deduct_qty;
    v_short_flag := v_deduct_qty > 0 AND v_new_avail < 0;  -- a line that moves nothing is not short
    IF v_short_flag THEN
      v_short_count := v_short_count + 1;
    END IF;

    -- LAYER2<<< §3.5 fix: deduct physical stock ONLY. The parent quote's holds
    -- and prebooked are owned by A4's jobs lifecycle trigger (which already fired
    -- on the status='completed' update above). The removed "Phase 7" drain
    -- (v_hold_qty / v_decrement_pb / prebooked decrement / crop_program FIFO
    -- drain) double-reduced free stock for order-drawn planned quotes.
    IF NOT v_inv_found THEN
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES (v_chem.product_id, 'Main Warehouse', -v_deduct_qty, 0, 0);
    ELSE
      UPDATE inventory SET
        quantity_available = quantity_available - v_deduct_qty,
        updated_at         = now()
      WHERE product_id = v_chem.product_id AND location = 'Main Warehouse';
    END IF;
    -- >>>LAYER2

    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity, from_location,
      performed_by, notes, job_id, requires_review, application_record_id, already_counted
    ) VALUES (
      v_chem.product_id, 'job_applied', v_deduct_qty, 'Main Warehouse',
      p_performed_by,
      -- U11<<< recorded qty ALWAYS = what stock moved (converted, or raw fallback). Name
      -- the original line qty/unit when a conversion (or a raw fallback) happened, so the
      -- audit row is self-explaining and reconcilable (mirrors A5's link/audit-row lesson).
      'Job ' || v_job.job_number || ' completed — ' || v_deduct_qty || ' units applied' ||
        CASE
          WHEN v_unconverted
            THEN ' [UNIT NOT CONVERTIBLE — line ' || v_chem.quantity || ' ' || COALESCE(NULLIF(v_chem.unit, ''), '?')
                 || ' recorded raw vs inventory unit ' || COALESCE(NULLIF(v_chem.inv_unit, ''), '?') || '; review required]'
          WHEN lower(btrim(COALESCE(v_chem.unit, ''))) IS DISTINCT FROM lower(btrim(COALESCE(v_chem.inv_unit, '')))
            THEN ' (converted from ' || v_chem.quantity || ' ' || COALESCE(NULLIF(v_chem.unit, ''), '?') || ')'
          ELSE ''
        END ||
        CASE WHEN v_short_flag THEN ' [SHORT STOCK — review required]' ELSE '' END ||
        CASE WHEN v_counted > 0 THEN ' [' || v_counted || ' already counted by blend ticket(s) for this job — review]' ELSE '' END ||
        CASE WHEN v_acres_sum IS DISTINCT FROM v_planned
             THEN ' [sprayed ' || v_acres_sum || ' of ' || v_planned || ' planned acres; planned ' || v_chem.planned_quantity || ']'
             ELSE '' END,
      p_job_id,
      (v_short_flag OR v_unconverted OR v_counted > 0),
      v_record_id, NULLIF(v_counted, 0)
      -- >>>U11
    );
  END LOOP;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'job_completed',
    'Job ' || v_job.job_number || ' completed across ' || v_field_count || ' field(s). Application record: ' || v_record_number ||
      CASE WHEN v_short_count > 0
           THEN ' (⚠ ' || v_short_count || ' short-stock chemical(s) — review required)'
           ELSE '' END ||
      -- U11<<< surface raw-fallback lines to the office the same way short-stock is surfaced
      CASE WHEN v_unconv_count > 0
           THEN ' (⚠ ' || v_unconv_count || ' chemical(s) with non-convertible units — recorded raw, review required)'
           ELSE '' END ||
      CASE WHEN v_counted_count > 0
           THEN ' (' || v_counted_count || ' chemical line(s) already counted by blend tickets — review)'
           ELSE '' END,
      -- >>>U11
    p_performed_by, 'job', p_job_id, v_job.customer_id
  );

  v_result := jsonb_build_object(
    'success',                true,
    'job_id',                 p_job_id,
    'application_record_id',  v_record_id,
    'record_number',          v_record_number,
    'field_count',            v_field_count,
    'short_stock_count',      v_short_count
  );

  BEGIN
    SELECT (setting_value = 'true')
      INTO v_auto_draft_on
      FROM app_settings
     WHERE setting_key = 'auto_draft_invoice_on_job_completion';
    v_auto_draft_on := COALESCE(v_auto_draft_on, false);

    -- #117<<< make every skip visible. Previously: the flag-ON + non-office case
    -- (the #107 applicator gap) and the already-invoiced case both did NOTHING —
    -- silence indistinguishable from success. Now each writes an
    -- 'auto_draft_skipped' activity row. The POLICY (should applicator
    -- completions auto-draft?) is unchanged and stays an owner decision (#107).
    IF v_auto_draft_on THEN
      IF (is_admin() OR is_sales_rep()) THEN
        SELECT i.id INTO v_existing_invoice
          FROM invoices i
         WHERE i.job_id = p_job_id
           AND i.deleted_at IS NULL
           AND i.status NOT IN ('voided', 'cancelled')
         LIMIT 1;

        IF v_existing_invoice IS NULL THEN
          v_auto_draft_key := 'auto_draft_job:' || p_job_id::text;
          PERFORM transfer_job_to_invoice(p_job_id, p_performed_by, v_auto_draft_key);
        ELSE
          INSERT INTO activity_feed (
            event_type, description, performed_by,
            related_entity_type, related_entity_id, customer_id
          ) VALUES (
            'auto_draft_skipped',
            'Job ' || v_job.job_number || ' completed — automatic draft invoice skipped: '
              || 'an active invoice already exists for this job.',
            p_performed_by, 'job', p_job_id, v_job.customer_id
          );
        END IF;
      ELSE
        INSERT INTO activity_feed (
          event_type, description, performed_by,
          related_entity_type, related_entity_id, customer_id
        ) VALUES (
          'auto_draft_skipped',
          'Job ' || v_job.job_number || ' completed — automatic draft '
            || 'invoice skipped (auto-draft only runs for admin or sales rep completions). '
            || 'Bill this job manually.',
          p_performed_by, 'job', p_job_id, v_job.customer_id
        );
      END IF;
    END IF;
    -- >>>#117
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO activity_feed (
        event_type, description, performed_by,
        related_entity_type, related_entity_id, customer_id
      ) VALUES (
        'auto_draft_failed',
        'Job ' || v_job.job_number || ' completed, but the automatic draft invoice could '
          || 'not be created (needs attention — bill it manually). Reason: '
          -- every active profile reads activity_feed; a below-cost detail can carry the admin's cost
          || CASE WHEN SQLERRM LIKE 'BELOW\_COST\_%' THEN split_part(SQLERRM, ':', 1) ELSE SQLERRM END,
        p_performed_by, 'job', p_job_id, v_job.customer_id
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'complete_job', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._complete_job_replay_impl_20261015(uuid, jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- Job ids: Complete. Body from 20270429011900; only the batch refusal for a caller who cannot read jobs is new.
CREATE OR REPLACE FUNCTION public.complete_job(p_job_id uuid, p_applied_info jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_old_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: complete_job requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by does not match authenticated user';
  END IF;
  -- v0.5.0 apply review 13 (H2): the work in its one canonical form (offline staging and processing use the same).
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'job_id', p_job_id, 'applied_info', public._complete_job_work_canonical(p_applied_info)));
  -- A receipt saved before this form keeps its own: the submitted work without the precondition.
  v_old_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'job_id', p_job_id, 'applied_info',
    CASE WHEN jsonb_typeof(p_applied_info) = 'object' THEN p_applied_info - 'expected_job_updated_at'
         ELSE p_applied_info END));
  IF v_old_fingerprint <> v_fingerprint AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
     WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'complete_job'
       AND k.request_actor_id = v_actor AND k.request_fingerprint = v_old_fingerprint
  ) THEN
    v_fingerprint := v_old_fingerprint;
  END IF;
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'complete_job', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  IF v_replay IS NULL THEN
    IF NOT (public.is_admin() OR public.is_office() OR public.is_sales_rep() OR public.is_applicator()) THEN
      RAISE EXCEPTION 'Not authorized to complete this job';
    END IF;
    PERFORM 1 FROM public.jobs j WHERE j.id = p_job_id FOR NO KEY UPDATE;
    -- Billing Office has no general read grant. Don't distinguish missing,
    -- hidden and batch jobs in the refusal on this new path.
    IF public.is_office() AND NOT EXISTS (
      SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL AND j.stock_path = 'at_completion'
    ) THEN
      RAISE EXCEPTION 'Not authorized to complete this job';
    END IF;
    IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.stock_path = 'batch') THEN
      -- v0.5.0 apply review 9 (H3): this runs before the job's own authorization, so a caller who cannot read jobs
      -- gets the common refusal instead of learning that the job exists and takes stock in batches.
      IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to complete this job'; END IF;
      RAISE EXCEPTION 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
    -- Taha review (a46ae0e) MED: take the PO/stock lock before the hold-sync trigger locks any stock
    -- row, so receiving (73492009, then rows) and loads cannot invert against this completion.
    PERFORM pg_advisory_xact_lock(73492009);
  END IF;
  PERFORM set_config('crx.complete_job_rpc', p_job_id::text, true);
  v_result := public._complete_job_replay_impl_20261015(p_job_id, p_applied_info, p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.complete_job_rpc', '', true);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'complete_job', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_job(uuid, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_job(uuid, jsonb, uuid, text) TO authenticated, service_role;

-- Job ids: offline staging. Body from 20270428150000; only the missing-job outcome for a caller who cannot read jobs is new.
CREATE OR REPLACE FUNCTION public.stage_offline_action(p_client_action_id uuid, p_operation text, p_entity_id uuid, p_schema_version integer, p_client_created_at timestamp with time zone, p_payload jsonb, p_idempotency_key text DEFAULT NULL::text, p_entity_snapshot_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_existing public.offline_action_receipts%ROWTYPE;
  v_fingerprint text;
  v_replay jsonb;
  v_canonical jsonb := '{}'::jsonb;
  v_quantities jsonb;
  v_canonical_quantities jsonb := '{}'::jsonb;
  v_field_acres jsonb := '[]'::jsonb;
  v_canonical_field_acres jsonb := '[]'::jsonb;
  v_seen_fields jsonb := '{}'::jsonb;
  v_key text;
  v_text text;
  v_value jsonb;
  v_uuid uuid;
  v_number numeric;
  v_timestamp timestamptz;
  v_assigned_driver uuid;
  v_job_applicator uuid;
  v_target_updated_at timestamptz;
  v_target_exists boolean := false;
  v_authorized boolean := false;
  v_initial_status text := 'received';
  v_failure_code text;
  v_failure_summary text;
  v_payload_requires_review boolean := false;
  v_payload_review_summary text;
  v_now timestamptz := now();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  SELECT p.role
    INTO v_actor_role
    FROM public.profiles p
   WHERE p.id = v_actor
     AND p.is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: active profile required';
  END IF;

  IF p_client_action_id IS NULL OR p_entity_id IS NULL OR p_client_created_at IS NULL THEN
    RAISE EXCEPTION 'PAYLOAD_INVALID: action, entity, and client timestamp are required';
  END IF;
  IF p_client_created_at > v_now + interval '24 hours' THEN
    RAISE EXCEPTION 'PAYLOAD_INVALID: client timestamp is too far in the future';
  END IF;
  IF p_schema_version IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'UNSUPPORTED_SCHEMA_VERSION';
  END IF;
  IF p_operation IS NULL
     OR p_operation NOT IN ('complete_delivery', 'complete_job') THEN
    RAISE EXCEPTION 'UNSUPPORTED_OPERATION';
  END IF;
  IF p_idempotency_key IS NULL
     OR btrim(p_idempotency_key) = ''
     OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'PAYLOAD_INVALID: a bounded idempotency key is required';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'PAYLOAD_INVALID: payload must be a JSON object';
  END IF;
  IF pg_column_size(p_payload) > 65536 THEN
    RAISE EXCEPTION 'PAYLOAD_TOO_LARGE';
  END IF;

  IF p_operation = 'complete_delivery' THEN
    IF (p_payload - ARRAY['signed_by', 'quantities', 'issue_type', 'issue_notes', 'completed_at']) <> '{}'::jsonb THEN
      RAISE EXCEPTION 'PAYLOAD_INVALID: unsupported complete_delivery field';
    END IF;

    v_text := btrim(COALESCE(p_payload->>'signed_by', ''));
    IF v_text = '' OR length(v_text) > 200 THEN
      RAISE EXCEPTION 'PAYLOAD_INVALID: signed_by is required and limited to 200 characters';
    END IF;
    v_canonical := jsonb_build_object('signed_by', v_text);

    IF p_payload ? 'quantities' AND p_payload->'quantities' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'quantities') <> 'object' THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: quantities must be an object';
      END IF;
      v_quantities := p_payload->'quantities';
      IF (SELECT count(*) FROM jsonb_object_keys(v_quantities)) > 500 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE: quantities exceeds 500 entries';
      END IF;

      FOR v_key, v_value IN SELECT key, value FROM jsonb_each(v_quantities)
      LOOP
        IF v_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: quantity key must be a UUID';
        END IF;
        IF jsonb_typeof(v_value) NOT IN ('number', 'string') THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: quantity must be numeric';
        END IF;
        v_text := v_value #>> '{}';
        IF v_text IS NULL OR v_text !~ '^-?([0-9]+(\.[0-9]+)?|\.[0-9]+)$' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: quantity must be a finite decimal';
        END IF;
        v_number := v_text::numeric;
        IF v_number < 0 THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: quantity cannot be negative';
        END IF;
        v_uuid := v_key::uuid;
        v_canonical_quantities := v_canonical_quantities || jsonb_build_object(v_uuid::text, to_jsonb(v_number));
      END LOOP;
      v_canonical := v_canonical || jsonb_build_object('quantities', v_canonical_quantities);
    END IF;

    IF p_payload ? 'issue_type' AND p_payload->'issue_type' <> 'null'::jsonb THEN
      v_text := p_payload->>'issue_type';
      IF v_text NOT IN ('none', 'customer_not_home', 'gate_locked', 'road_blocked', 'wrong_address', 'refused', 'weather', 'other') THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: issue_type is not supported';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('issue_type', v_text);
    END IF;

    IF p_payload ? 'issue_notes' AND p_payload->'issue_notes' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'issue_notes') <> 'string' OR length(p_payload->>'issue_notes') > 2000 THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: issue_notes must be text up to 2000 characters';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('issue_notes', p_payload->>'issue_notes');
    END IF;

    IF p_payload ? 'completed_at' AND p_payload->'completed_at' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'completed_at') <> 'string' THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: completed_at must be an ISO timestamp';
      END IF;
      BEGIN
        v_timestamp := (p_payload->>'completed_at')::timestamptz;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: completed_at must be an ISO timestamp';
      END;
      IF v_timestamp > v_now + interval '5 minutes' THEN
        v_payload_requires_review := true;
        v_payload_review_summary := 'The saved completion time is ahead of the server clock. Office review is required.';
      ELSIF v_timestamp < v_now - interval '14 days' THEN
        v_payload_requires_review := true;
        v_payload_review_summary := 'The saved completion time is more than 14 days old. Office review is required before posting into a prior period.';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('completed_at', to_jsonb(v_timestamp));
    END IF;

    SELECT d.assigned_driver, d.updated_at
      INTO v_assigned_driver, v_target_updated_at
      FROM public.deliveries d
     WHERE d.id = p_entity_id;
    v_target_exists := FOUND;
    -- v0.5.0 apply review 13b: the rule lives in _delivery_action_authorized_now, shared with offline processing.
    v_authorized := v_target_exists AND public._delivery_action_authorized_now(p_entity_id);

    IF v_target_exists AND v_quantities IS NOT NULL AND EXISTS (
      SELECT 1
      FROM jsonb_object_keys(v_quantities) q(item_id)
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.delivery_items di
        WHERE di.id = q.item_id::uuid
          AND di.delivery_id = p_entity_id
      )
    ) THEN
      v_payload_requires_review := true;
      v_payload_review_summary := 'A saved delivery item no longer belongs to this delivery. Office review is required.';
    END IF;

  ELSE
    IF (p_payload - ARRAY[
      'actual_start_time', 'actual_end_time', 'wind_speed', 'wind_direction',
      'temperature', 'humidity', 'actual_gallons_applied', 'notes', 'field_acres', 'acres_confirmed'
    ]) <> '{}'::jsonb THEN
      RAISE EXCEPTION 'PAYLOAD_INVALID: unsupported complete_job field';
    END IF;
    IF p_payload ? 'acres_confirmed' THEN
      IF jsonb_typeof(p_payload->'acres_confirmed') <> 'boolean' THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: acres_confirmed must be a boolean';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('acres_confirmed', p_payload->'acres_confirmed');
    END IF;

    FOREACH v_key IN ARRAY ARRAY['wind_speed', 'temperature', 'humidity', 'actual_gallons_applied']::text[]
    LOOP
      IF p_payload ? v_key AND p_payload->v_key <> 'null'::jsonb THEN
        IF jsonb_typeof(p_payload->v_key) NOT IN ('number', 'string') THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: % must be numeric', v_key;
        END IF;
        v_text := p_payload->>v_key;
        IF v_text IS NULL OR v_text !~ '^-?([0-9]+(\.[0-9]+)?|\.[0-9]+)$' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: % must be a finite decimal', v_key;
        END IF;
        v_number := v_text::numeric;
        v_canonical := v_canonical || jsonb_build_object(v_key, to_jsonb(v_number));
      END IF;
    END LOOP;

    IF p_payload ? 'wind_direction' AND p_payload->'wind_direction' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'wind_direction') <> 'string' OR length(p_payload->>'wind_direction') > 64 THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: wind_direction must be text up to 64 characters';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('wind_direction', p_payload->>'wind_direction');
    END IF;

    IF p_payload ? 'notes' AND p_payload->'notes' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'notes') <> 'string' OR length(p_payload->>'notes') > 4000 THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: notes must be text up to 4000 characters';
      END IF;
      v_canonical := v_canonical || jsonb_build_object('notes', p_payload->>'notes');
    END IF;

    FOREACH v_key IN ARRAY ARRAY['actual_start_time', 'actual_end_time']::text[]
    LOOP
      IF p_payload ? v_key AND p_payload->v_key <> 'null'::jsonb THEN
        IF jsonb_typeof(p_payload->v_key) <> 'string' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: % must be an ISO timestamp', v_key;
        END IF;
        BEGIN
          v_timestamp := (p_payload->>v_key)::timestamptz;
        EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: % must be an ISO timestamp', v_key;
        END;
        v_canonical := v_canonical || jsonb_build_object(v_key, to_jsonb(v_timestamp));
      END IF;
    END LOOP;

    IF p_payload ? 'field_acres' AND p_payload->'field_acres' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'field_acres') <> 'array' THEN
        RAISE EXCEPTION 'PAYLOAD_INVALID: field_acres must be an array';
      END IF;
      v_field_acres := p_payload->'field_acres';
      IF jsonb_array_length(v_field_acres) > 500 THEN
        RAISE EXCEPTION 'PAYLOAD_TOO_LARGE: field_acres exceeds 500 entries';
      END IF;

      FOR v_value IN SELECT value FROM jsonb_array_elements(v_field_acres)
      LOOP
        IF jsonb_typeof(v_value) <> 'object'
           OR (v_value - ARRAY['field_id', 'acres_applied']) <> '{}'::jsonb
           OR NOT (v_value ? 'field_id')
           OR NOT (v_value ? 'acres_applied') THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: field_acres entry shape is invalid';
        END IF;
        v_text := v_value->>'field_id';
        IF v_text IS NULL OR v_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: field_id must be a UUID';
        END IF;
        v_uuid := v_text::uuid;
        IF v_seen_fields ? v_uuid::text THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: duplicate field_id';
        END IF;
        v_seen_fields := v_seen_fields || jsonb_build_object(v_uuid::text, true);

        IF jsonb_typeof(v_value->'acres_applied') NOT IN ('number', 'string') THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: acres_applied must be numeric';
        END IF;
        v_text := v_value->>'acres_applied';
        IF v_text IS NULL OR v_text !~ '^-?([0-9]+(\.[0-9]+)?|\.[0-9]+)$' THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: acres_applied must be a finite decimal';
        END IF;
        v_number := v_text::numeric;
        IF v_number < 0 THEN
          RAISE EXCEPTION 'PAYLOAD_INVALID: acres_applied cannot be negative';
        END IF;
        v_canonical_field_acres := v_canonical_field_acres || jsonb_build_array(
          jsonb_build_object('field_id', v_uuid, 'acres_applied', v_number)
        );
      END LOOP;

      SELECT COALESCE(jsonb_agg(e.value ORDER BY e.value->>'field_id'), '[]'::jsonb)
        INTO v_canonical_field_acres
        FROM jsonb_array_elements(v_canonical_field_acres) e(value);
      v_canonical := v_canonical || jsonb_build_object('field_acres', v_canonical_field_acres);
    END IF;

    SELECT j.applicator_id, j.updated_at
      INTO v_job_applicator, v_target_updated_at
      FROM public.jobs j
     WHERE j.id = p_entity_id;
    v_target_exists := FOUND;

    -- v0.5.0 apply review 11 (H3): the rule lives in _job_action_authorized_now, shared with offline processing.
    v_authorized := v_target_exists AND public._job_action_authorized_now(p_entity_id);

    IF v_target_exists AND p_payload ? 'field_acres' AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_canonical_field_acres) e(value)
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.job_fields jf
        WHERE jf.job_id = p_entity_id
          AND jf.field_id = (e.value->>'field_id')::uuid
      )
    ) THEN
      v_payload_requires_review := true;
      v_payload_review_summary := 'A saved field no longer belongs to this job. Office review is required.';
    END IF;
  END IF;

  -- A stage replay of an existing receipt returns the stored row, so it skips the key lock: taking it there
  -- could deadlock with process_offline_action, which holds this receipt's row lock while it waits for the same key.
  IF p_operation = 'complete_job' AND NOT EXISTS (
    SELECT 1 FROM public.offline_action_receipts r WHERE r.client_action_id = p_client_action_id
  ) THEN
    -- Serialize with complete_job before checking its bound, committed receipt.
    PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
    -- v0.5.0 apply review 13 (H2): complete_job's canonical form, or a receipt saved before it (the work as sent).
    v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
      'actor_id', v_actor, 'job_id', p_entity_id, 'applied_info', public._complete_job_work_canonical(p_payload)));
    SELECT k.result INTO v_replay
      FROM public.idempotency_keys k
     WHERE k.idempotency_key = p_idempotency_key
       AND k.operation = 'complete_job'
       AND k.request_actor_id = v_actor
       AND k.request_fingerprint IN (v_fingerprint, public._replay_fingerprint_20261015(jsonb_build_object(
             'actor_id', v_actor, 'job_id', p_entity_id, 'applied_info', p_payload)))
       AND k.expires_at >= now()
       AND jsonb_typeof(k.result) = 'object'
       AND k.result->'success' = 'true'::jsonb
       AND k.result->>'job_id' = p_entity_id::text
       AND jsonb_typeof(k.result->'record_number') = 'string'
       AND (k.result->>'record_number') ~ '[[:alnum:]]';
  END IF;

  IF v_replay IS NOT NULL THEN
    v_initial_status := 'succeeded';
  -- v0.5.0 apply review 9 (H3), 12 (H3), 13b: for a job or a delivery, only an admin hears that it is missing; every
  -- other role gets NOT_AUTHORIZED (v_authorized is false then), the outcome of one they may not complete.
  ELSIF NOT v_target_exists AND public.is_admin() THEN
    v_initial_status := 'needs_review';
    v_failure_code := 'TARGET_NOT_FOUND';
    v_failure_summary := 'The referenced delivery or job no longer exists.';
  ELSIF NOT v_authorized THEN
    v_initial_status := 'needs_review';
    v_failure_code := 'NOT_AUTHORIZED';
    v_failure_summary := 'The current user is no longer authorized to complete this delivery or job.';
  ELSIF p_entity_snapshot_at IS NULL THEN
    v_initial_status := 'needs_review';
    v_failure_code := 'LEGACY_OUTCOME_UNKNOWN';
    v_failure_summary := 'This saved action does not include a target snapshot. Office review is required before it can run.';
  ELSIF p_entity_snapshot_at IS NOT NULL
        AND v_target_updated_at IS DISTINCT FROM p_entity_snapshot_at THEN
    v_initial_status := 'needs_review';
    v_failure_code := 'TARGET_STATE_CONFLICT';
    v_failure_summary := 'The delivery or job changed after this action was saved offline. Office review is required.';
  ELSIF v_payload_requires_review THEN
    v_initial_status := 'needs_review';
    v_failure_code := 'PAYLOAD_INVALID';
    v_failure_summary := v_payload_review_summary;
  END IF;

  INSERT INTO public.offline_action_receipts (
    client_action_id, actor_id, operation, entity_id, schema_version,
    client_created_at, entity_snapshot_at, request_payload, idempotency_key,
    status, failure_code, failure_summary, needs_review_at, result, succeeded_at
  ) VALUES (
    p_client_action_id, v_actor, p_operation, p_entity_id, p_schema_version,
    p_client_created_at, p_entity_snapshot_at, v_canonical, p_idempotency_key,
    v_initial_status, v_failure_code, v_failure_summary,
    CASE WHEN v_initial_status = 'needs_review' THEN v_now ELSE NULL END,
    v_replay, CASE WHEN v_initial_status = 'succeeded' THEN v_now ELSE NULL END
  )
  ON CONFLICT DO NOTHING;

  SELECT *
    INTO v_existing
    FROM public.offline_action_receipts r
   WHERE r.client_action_id = p_client_action_id;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM public.offline_action_receipts r
      WHERE r.idempotency_key = p_idempotency_key
    ) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSE';
    END IF;
    RAISE EXCEPTION 'OFFLINE_STAGE_CONFLICT';
  END IF;

  IF v_existing.actor_id IS DISTINCT FROM v_actor
     OR v_existing.operation IS DISTINCT FROM p_operation
     OR v_existing.entity_id IS DISTINCT FROM p_entity_id
     OR v_existing.schema_version IS DISTINCT FROM p_schema_version
     OR v_existing.client_created_at IS DISTINCT FROM p_client_created_at
     OR v_existing.entity_snapshot_at IS DISTINCT FROM p_entity_snapshot_at
     OR v_existing.idempotency_key IS DISTINCT FROM p_idempotency_key
     OR v_existing.request_payload IS DISTINCT FROM v_canonical THEN
    RAISE EXCEPTION 'OFFLINE_ACTION_ID_REUSE';
  END IF;

  RETURN jsonb_build_object(
    'client_action_id', v_existing.client_action_id,
    'operation', v_existing.operation,
    'entity_id', v_existing.entity_id,
    'status', v_existing.status,
    'result', v_existing.result,
    'failure_code', v_existing.failure_code,
    'failure_summary', v_existing.failure_summary,
    'attempt_count', v_existing.attempt_count,
    'client_created_at', v_existing.client_created_at,
    'received_at', v_existing.received_at,
    'updated_at', v_existing.updated_at
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.stage_offline_action(uuid, text, uuid, integer, timestamptz, jsonb, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stage_offline_action(uuid, text, uuid, integer, timestamptz, jsonb, text, timestamptz) TO authenticated, service_role;

-- Receipts: the Prepay Credits edit. Body from 20270429100000; only the role read (moved after the locks) and the
-- refusal on a missing count are new (v0.5.0 apply review 11, H1).
CREATE OR REPLACE FUNCTION public._edit_prepay_credit_replay_impl_20261015(p_credit_id uuid, p_new_balance_cents bigint DEFAULT NULL::bigint, p_reference_number text DEFAULT NULL::text, p_bucket_label text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit      record;
  v_old_balance bigint;
  v_delta       bigint;
  v_actor       uuid;
  v_actor_role  text;
  v_existing    jsonb;
  v_sum_applied bigint;
  v_check_cents bigint;
  v_matches_before integer;
  v_matches_after integer;
  v_dup_detail  text;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing
      FROM idempotency_keys
      WHERE idempotency_key = p_idempotency_key AND operation = 'edit_prepay_credit';
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('success', true, 'credit_id', p_credit_id, 'idempotent', true);
    END IF;
  END IF;

  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  -- The month lock(s) this writer will need, then the customer's receipt lock, before any row lock: a payment save's
  -- order (check_period_open, then the receipt lock), so a queued Month-End Close cannot deadlock them (apply review 3 r2).
  -- An edit rewrites the credit (its month, by the closed-month trigger).
  PERFORM _lock_accounting_months(ARRAY(SELECT (c.created_at AT TIME ZONE 'America/Chicago')::date FROM prepay_credits c WHERE c.id = p_credit_id), false);
  PERFORM pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:' || c.customer_id::text, 0))
     FROM prepay_credits c WHERE c.id = p_credit_id;

  -- v0.5.0 apply review 11 (H1): the one role read, after the month and receipt locks. Codex P1 fix (2026-05-16):
  -- IS DISTINCT FROM treats NULL (deactivated user or missing profile row) as "not admin" and raises.
  -- v0.5.0 apply review 12 (H2): held FOR SHARE, so a role change waits for this edit instead of landing during the
  -- credit row wait below.
  SELECT role INTO v_actor_role
  FROM profiles
  WHERE id = v_actor AND is_active = true
  FOR SHARE;

  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Admin access required to edit prepay credits';
  END IF;
  SELECT * INTO v_credit FROM prepay_credits WHERE id = p_credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepay credit not found: %', p_credit_id; END IF;

  -- M9: a credit with a refund or a returned check recorded on it keeps its amounts (the edit would rewrite its
  -- original amount and erase them). Reference, label and notes can still change; the screen always sends the
  -- balance, so an unchanged balance is treated as no balance change.
  -- A Prepayment Manager check's amounts are locked too (its creation entry records them; a mistyped check is deleted
  -- whole and entered again). So is an overpayment's: its payment records it (an edit would break the payment's totals
  -- and stop the customer's refunds and returns); the payment is voided instead.
  IF public._prepay_credit_reversed_20270225(p_credit_id)
     OR (v_credit.source_type = 'check' AND v_credit.allocation_set_id IS NULL)
     OR v_credit.source_type = 'overpayment' THEN
    IF p_new_balance_cents IS NOT NULL AND p_new_balance_cents IS DISTINCT FROM v_credit.balance_cents THEN
      IF public._prepay_credit_reversed_20270225(p_credit_id) THEN
        RAISE EXCEPTION 'PREPAY_CREDIT_HAS_REVERSALS: this credit has a refund or returned check recorded; its balance cannot be edited';
      END IF;
      IF v_credit.source_type = 'overpayment' THEN
        RAISE EXCEPTION 'PREPAY_OVERPAYMENT_LOCKED: an overpayment''s amount comes from its payment and cannot be edited; void the payment to undo it';
      END IF;
      RAISE EXCEPTION 'PREPAY_CHECK_AMOUNT_LOCKED: a prepayment check''s amount cannot be edited; delete the whole check and enter it again';
    END IF;
    p_new_balance_cents := NULL;
  END IF;

  v_old_balance := v_credit.balance_cents;

  SELECT COALESCE(SUM(applied_amount_cents), 0) INTO v_sum_applied
  FROM prepay_applications WHERE prepay_credit_id = p_credit_id;

  -- A new reference on a Prepayment Manager check must not make it match another active receipt (same customer, number
  -- and check total): an edit has no Record Anyway. The duplicate lookup counts the matches for the new number before
  -- and after the change, under the receipt lock taken above (v0.5.0 apply review 3, H2).
  IF p_reference_number IS NOT NULL AND v_credit.source_type = 'check' AND v_credit.allocation_set_id IS NULL
     AND v_credit.original_amount_cents > 0 THEN
    -- The check's total as the lookup sums it: every bucket of the same entry.
    SELECT COALESCE(sum(p.original_amount_cents), 0)::bigint INTO v_check_cents
      FROM prepay_credits p
     WHERE p.customer_id = v_credit.customer_id AND p.source_type = 'check' AND p.allocation_set_id IS NULL
       AND p.original_amount_cents > 0 AND p.created_at = v_credit.created_at
       AND p.source_reference IS NOT DISTINCT FROM v_credit.source_reference
       AND (SELECT a.id FROM financial_audit_log a
             WHERE a.operation_type = 'prepay_credit_created' AND a.entity_type = 'prepay_credit'
               AND a.entity_id = v_credit.customer_id AND a.new_values -> 'credit_ids' ? p.id::text ORDER BY a.id LIMIT 1)
           IS NOT DISTINCT FROM
           (SELECT a.id FROM financial_audit_log a
             WHERE a.operation_type = 'prepay_credit_created' AND a.entity_type = 'prepay_credit'
               AND a.entity_id = v_credit.customer_id AND a.new_values -> 'credit_ids' ? p_credit_id::text ORDER BY a.id LIMIT 1);
    BEGIN
      PERFORM public._check_duplicate_receipt_20261213(v_credit.customer_id, ARRAY[p_reference_number], v_check_cents,
        NULL, v_actor, 'edit_prepay_credit', NULL, '{"payment_method": "check"}'::jsonb);
      v_matches_before := 0;
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS v_dup_detail = PG_EXCEPTION_DETAIL;
      v_matches_before := (v_dup_detail::jsonb ->> 'match_count')::integer;
    END;
    -- The lookup's internal count is never redacted; a missing one refuses (v0.5.0 apply review 11, H1).
    IF v_matches_before IS NULL THEN
      RAISE EXCEPTION 'PREPAY_EDIT_DUPLICATE_RECEIPT: Another receipt already has this check number and amount. Nothing was saved.';
    END IF;
  END IF;

  UPDATE prepay_credits SET
    balance_cents    = COALESCE(p_new_balance_cents, balance_cents),
    original_amount_cents = CASE
      WHEN p_new_balance_cents IS NOT NULL THEN p_new_balance_cents + v_sum_applied
      ELSE original_amount_cents
    END,
    reference_number = COALESCE(p_reference_number, reference_number),
    bucket_label     = COALESCE(p_bucket_label, bucket_label),
    notes            = COALESCE(p_notes, notes),
    updated_at       = now()
  WHERE id = p_credit_id;

  -- Another receipt already matched the new number; the change added this check to them.
  IF v_matches_before > 0 THEN
    BEGIN
      PERFORM public._check_duplicate_receipt_20261213(v_credit.customer_id, ARRAY[p_reference_number], v_check_cents,
        NULL, v_actor, 'edit_prepay_credit', NULL, '{"payment_method": "check"}'::jsonb);
      v_matches_after := 0;
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS v_dup_detail = PG_EXCEPTION_DETAIL;
      v_matches_after := (v_dup_detail::jsonb ->> 'match_count')::integer;
    END;
    -- The lookup's internal count is never redacted; a missing one refuses (v0.5.0 apply review 11, H1).
    IF v_matches_after IS NULL OR v_matches_after > v_matches_before THEN
      RAISE EXCEPTION 'PREPAY_EDIT_DUPLICATE_RECEIPT: Another receipt already has this check number and amount. Nothing was saved.';
    END IF;
  END IF;

  IF p_new_balance_cents IS NOT NULL AND p_new_balance_cents != v_old_balance THEN
    v_delta := p_new_balance_cents - v_old_balance;
    UPDATE customers
    SET prepay_balance_cents = GREATEST(prepay_balance_cents + v_delta, 0), updated_at = now() /* M9: the cached balance changed */
    WHERE id = v_credit.customer_id;
  END IF;

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id,
    actor_user_id, old_values, new_values,
    total_impact_cents, description
  ) VALUES (
    'prepay_edited', 'prepay', p_credit_id, v_actor,
    jsonb_build_object(
      'balance_cents', v_old_balance,
      'original_amount_cents', v_credit.original_amount_cents,
      'sum_applied_cents', v_sum_applied,
      'reference_number', v_credit.reference_number,
      'bucket_label', v_credit.bucket_label
    ),
    jsonb_build_object(
      'balance_cents', COALESCE(p_new_balance_cents, v_old_balance),
      'original_amount_cents', CASE
        WHEN p_new_balance_cents IS NOT NULL THEN p_new_balance_cents + v_sum_applied
        ELSE v_credit.original_amount_cents
      END,
      'reference_number', COALESCE(p_reference_number, v_credit.reference_number),
      'bucket_label', COALESCE(p_bucket_label, v_credit.bucket_label)
    ),
    COALESCE(p_new_balance_cents - v_old_balance, 0),
    'Edited prepay credit ' || COALESCE(v_credit.reference_number, v_credit.id::text)
  );

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'edit_prepay_credit', jsonb_build_object('credit_id', p_credit_id));
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'credit_id', p_credit_id,
    'old_balance_cents', v_old_balance,
    'new_balance_cents', COALESCE(p_new_balance_cents, v_old_balance)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public._edit_prepay_credit_replay_impl_20261015(uuid, bigint, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- Job ids: offline processing. Body from 20270428150000; only the authorization check before the snapshot outcome is new.
CREATE OR REPLACE FUNCTION public.process_offline_action(p_client_action_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_receipt public.offline_action_receipts%ROWTYPE;
  v_result jsonb;
  v_sqlstate text;
  v_message text;
  v_failure_code text;
  v_failure_summary text;
  v_target_updated_at timestamptz;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = v_actor AND p.is_active = true
  ) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: active profile required';
  END IF;
  IF p_client_action_id IS NULL OR p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'PAYLOAD_INVALID: action ID and idempotency key are required';
  END IF;

  SELECT *
    INTO v_receipt
    FROM public.offline_action_receipts r
   WHERE r.client_action_id = p_client_action_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_NOT_FOUND: offline receipt not found';
  END IF;
  IF v_receipt.actor_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF v_receipt.idempotency_key IS DISTINCT FROM p_idempotency_key THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSE';
  END IF;

  IF v_receipt.status = 'succeeded' THEN
    RETURN jsonb_build_object(
      'client_action_id', v_receipt.client_action_id,
      'operation', v_receipt.operation,
      'entity_id', v_receipt.entity_id,
      'status', v_receipt.status,
      'result', v_receipt.result,
      'attempt_count', v_receipt.attempt_count,
      'succeeded_at', v_receipt.succeeded_at,
      'updated_at', v_receipt.updated_at
    );
  END IF;
  IF v_receipt.status = 'needs_review' THEN
    RAISE EXCEPTION 'OFFLINE_ACTION_NEEDS_REVIEW';
  END IF;

  -- Re-check immediately before the canonical mutation. This closes the gap
  -- where staging committed as received, the target changed, and processing
  -- retried later after a weak-connection interruption.
  IF v_receipt.entity_snapshot_at IS NOT NULL THEN
    IF v_receipt.operation = 'complete_delivery' THEN
      SELECT d.updated_at INTO v_target_updated_at
      FROM public.deliveries d
      WHERE d.id = v_receipt.entity_id
      FOR UPDATE;
    ELSE
      -- Take the same per-request lock as online completion before the job lock.
      PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
      SELECT j.updated_at INTO v_target_updated_at
      FROM public.jobs j
      WHERE j.id = v_receipt.entity_id
      FOR UPDATE;
    END IF;
  END IF;

  -- v0.5.0 apply review 12 (H4): this receipt's completion may already be saved (the reply was lost and the same work
  -- reached complete_job under the same key). An exact, unexpired completion receipt (key, actor, job and complete_job's
  -- own fingerprint of this payload, the rules stage_offline_action uses) is the result, before any access or version
  -- check: the completed job has moved past the snapshot and its applicator's access has ended.
  IF v_receipt.operation = 'complete_job' THEN
    -- complete_job's per-request lock (taken above too when there is a snapshot; it is re-entrant).
    PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
    SELECT k.result INTO v_result
      FROM public.idempotency_keys k
     WHERE k.idempotency_key = v_receipt.idempotency_key
       AND k.operation = 'complete_job'
       AND k.request_actor_id = v_actor
       -- v0.5.0 apply review 13 (H2): complete_job's canonical form of the stored work (the same for the work as sent
       -- and as staging stored it), or a receipt saved before that form for this stored work.
       AND k.request_fingerprint IN (
             public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', v_receipt.entity_id,
               'applied_info', public._complete_job_work_canonical(v_receipt.request_payload))),
             public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', v_receipt.entity_id,
               'applied_info', CASE WHEN jsonb_typeof(v_receipt.request_payload) = 'object'
                                    THEN v_receipt.request_payload - 'expected_job_updated_at' ELSE v_receipt.request_payload END)))
       AND k.expires_at >= now()
       AND jsonb_typeof(k.result) = 'object'
       AND k.result->'success' = 'true'::jsonb
       AND k.result->>'job_id' = v_receipt.entity_id::text
       AND jsonb_typeof(k.result->'record_number') = 'string'
       AND (k.result->>'record_number') ~ '[[:alnum:]]';
    IF FOUND THEN
      UPDATE public.offline_action_receipts
         SET status = 'succeeded', result = v_result, failure_code = NULL, failure_summary = NULL,
             succeeded_at = now(), needs_review_at = NULL
       WHERE client_action_id = p_client_action_id
       RETURNING * INTO v_receipt;
      RETURN jsonb_build_object(
        'client_action_id', v_receipt.client_action_id,
        'operation', v_receipt.operation,
        'entity_id', v_receipt.entity_id,
        'status', v_receipt.status,
        'result', v_receipt.result,
        'attempt_count', v_receipt.attempt_count,
        'succeeded_at', v_receipt.succeeded_at,
        'updated_at', v_receipt.updated_at
      );
    END IF;
  END IF;

  -- v0.5.0 apply review 11 (H3), 13b: a pending receipt says nothing about its job or delivery (changed, missing) to a
  -- caller who may no longer complete it. These are the only two operations.
  IF (v_receipt.operation = 'complete_job' AND NOT public._job_action_authorized_now(v_receipt.entity_id))
     OR (v_receipt.operation = 'complete_delivery' AND NOT public._delivery_action_authorized_now(v_receipt.entity_id)) THEN
    UPDATE public.offline_action_receipts
       SET status = 'needs_review',
           failure_code = 'NOT_AUTHORIZED',
           failure_summary = 'The current user is not authorized to complete this delivery or job.',
           needs_review_at = now()
     WHERE client_action_id = p_client_action_id;
    RETURN jsonb_build_object(
      'client_action_id', v_receipt.client_action_id,
      'operation', v_receipt.operation,
      'entity_id', v_receipt.entity_id,
      'status', 'needs_review',
      'failure_code', 'NOT_AUTHORIZED',
      'failure_summary', 'The current user is not authorized to complete this delivery or job.',
      'attempt_count', v_receipt.attempt_count
    );
  END IF;

  IF v_receipt.entity_snapshot_at IS NULL
     OR v_target_updated_at IS DISTINCT FROM v_receipt.entity_snapshot_at THEN
    v_failure_code := CASE
      WHEN v_receipt.entity_snapshot_at IS NULL THEN 'LEGACY_OUTCOME_UNKNOWN'
      ELSE 'TARGET_STATE_CONFLICT'
    END;
    v_failure_summary := CASE
      WHEN v_receipt.entity_snapshot_at IS NULL
        THEN 'This saved action does not include a target snapshot. Office review is required before it can run.'
      ELSE 'The delivery or job changed after this action reached the server. Office review is required.'
    END;
    UPDATE public.offline_action_receipts
       SET status = 'needs_review',
           failure_code = v_failure_code,
           failure_summary = v_failure_summary,
           needs_review_at = now()
     WHERE client_action_id = p_client_action_id;
    RETURN jsonb_build_object(
      'client_action_id', v_receipt.client_action_id,
      'operation', v_receipt.operation,
      'entity_id', v_receipt.entity_id,
      'status', 'needs_review',
      'failure_code', v_failure_code,
      'failure_summary', v_failure_summary,
      'attempt_count', v_receipt.attempt_count
    );
  END IF;

  IF v_receipt.attempt_count >= 50 THEN
    UPDATE public.offline_action_receipts
       SET status = 'needs_review',
           failure_code = 'RETRY_LIMIT',
           failure_summary = 'The server retry limit was reached. Office review is required.',
           needs_review_at = now()
     WHERE client_action_id = p_client_action_id;
    RETURN jsonb_build_object(
      'client_action_id', v_receipt.client_action_id,
      'operation', v_receipt.operation,
      'entity_id', v_receipt.entity_id,
      'status', 'needs_review',
      'failure_code', 'RETRY_LIMIT',
      'failure_summary', 'The server retry limit was reached. Office review is required.'
    );
  END IF;

  UPDATE public.offline_action_receipts
     SET attempt_count = attempt_count + 1,
         last_attempt_at = now()
   WHERE client_action_id = p_client_action_id;

  BEGIN
    IF v_receipt.operation = 'complete_delivery' THEN
      SELECT public.complete_delivery(
        p_delivery_id => v_receipt.entity_id,
        p_signed_by => v_receipt.request_payload->>'signed_by',
        p_performed_by => v_actor,
        p_quantities => v_receipt.request_payload->'quantities',
        p_issue_type => v_receipt.request_payload->>'issue_type',
        p_issue_notes => v_receipt.request_payload->>'issue_notes',
        p_idempotency_key => v_receipt.idempotency_key,
        p_completed_at => (v_receipt.request_payload->>'completed_at')::timestamptz
      ) INTO v_result;

      IF jsonb_typeof(v_result) <> 'object'
         OR v_result->>'delivery_id' IS DISTINCT FROM v_receipt.entity_id::text
         OR v_result->>'status' NOT IN ('completed', 'partial') THEN
        RAISE EXCEPTION 'OFFLINE_RESULT_INVALID';
      END IF;

    ELSIF v_receipt.operation = 'complete_job' THEN
      SELECT public.complete_job(
        p_job_id => v_receipt.entity_id,
        -- Forward the checked version without changing the stored payload or replay fingerprint.
        p_applied_info => v_receipt.request_payload ||
          jsonb_build_object('expected_job_updated_at', v_receipt.entity_snapshot_at),
        p_performed_by => v_actor,
        p_idempotency_key => v_receipt.idempotency_key
      ) INTO v_result;

      IF jsonb_typeof(v_result) <> 'object'
         OR v_result->'success' IS DISTINCT FROM 'true'::jsonb
         OR v_result->>'job_id' IS DISTINCT FROM v_receipt.entity_id::text
         OR COALESCE(btrim(v_result->>'record_number'), '') = '' THEN
        RAISE EXCEPTION 'OFFLINE_RESULT_INVALID';
      END IF;

    ELSE
      RAISE EXCEPTION 'UNSUPPORTED_OPERATION';
    END IF;

  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      v_sqlstate = RETURNED_SQLSTATE,
      v_message = MESSAGE_TEXT;

    -- These classes are retryable infrastructure/transaction failures. Re-raise
    -- so this entire call, including attempt_count, rolls back to received.
    IF left(v_sqlstate, 2) IN ('08', '40', '53', '57', '58') THEN
      RAISE;
    END IF;

    -- The canonical functions currently use stable English tokens rather than
    -- structured SQLSTATEs for business failures. Keep these phrases aligned
    -- with their live definitions; the rolled-back smoke deliberately catches
    -- drift in the lifecycle-conflict phrase.
    IF v_message = 'OFFLINE_RESULT_INVALID' THEN
      v_failure_code := 'RESULT_INVALID';
      v_failure_summary := 'The business action returned an unexpected result. Office review is required.';
    ELSIF v_message IN (
      'Not authorized to complete this delivery',
      'Not authorized to complete this job',
      'This job needs its selling rep or job creator with Jobs access. Ask an admin for help.'
    ) THEN
      v_failure_code := 'NOT_AUTHORIZED';
      v_failure_summary := 'The current user is not authorized to complete this delivery or job.';
    ELSIF v_message LIKE 'Delivery not found:%'
       OR v_message LIKE 'Job not found:%' THEN
      v_failure_code := 'TARGET_NOT_FOUND';
      v_failure_summary := 'The referenced delivery or job no longer exists.';
    ELSIF v_message LIKE 'Delivery must be in_progress to complete%'
       OR v_message LIKE 'Job must be in_progress before completion.%' THEN
      v_failure_code := 'TARGET_STATE_CONFLICT';
      v_failure_summary := 'The delivery or job changed after this offline action was saved. Office comparison is required.';
    ELSIF v_message ILIKE '%IDEMPOTENCY%CROSS%OP%'
       OR v_message ILIKE '%idempotency%reuse%' THEN
      v_failure_code := 'IDEMPOTENCY_KEY_REUSE';
      v_failure_summary := 'The idempotency key is already tied to different work. Office review is required.';
    ELSIF v_sqlstate = '23505' THEN
      -- A canonical UNIQUE failure is not necessarily an idempotency collision
      -- (for example, a record-number collision). Do not mislabel it.
      v_failure_code := 'UNEXPECTED_SERVER_ERROR';
      v_failure_summary := 'The business action hit an unexpected uniqueness conflict. Office review is required.';
    ELSIF v_receipt.operation = 'complete_job' AND
        (v_message LIKE 'Confirm acres sprayed%' OR v_message LIKE 'NOTHING_SPRAYED:%') THEN
      v_failure_code := 'PAYLOAD_INVALID';
      v_failure_summary := 'Check the acres sprayed on every field before completing this job.';
    ELSIF left(v_sqlstate, 2) IN ('22', '23') THEN
      v_failure_code := 'PAYLOAD_INVALID';
      v_failure_summary := 'The saved action no longer satisfies the database contract. Office review is required.';
    ELSE
      v_failure_code := 'UNEXPECTED_SERVER_ERROR';
      v_failure_summary := 'The server could not safely complete this action. Office review is required.';
    END IF;

    UPDATE public.offline_action_receipts
       SET status = 'needs_review',
           result = NULL,
           failure_code = v_failure_code,
           failure_summary = v_failure_summary,
           needs_review_at = now()
     WHERE client_action_id = p_client_action_id;

    RETURN jsonb_build_object(
      'client_action_id', v_receipt.client_action_id,
      'operation', v_receipt.operation,
      'entity_id', v_receipt.entity_id,
      'status', 'needs_review',
      'failure_code', v_failure_code,
      'failure_summary', v_failure_summary,
      'attempt_count', v_receipt.attempt_count + 1
    );
  END;

  UPDATE public.offline_action_receipts
     SET status = 'succeeded',
         result = v_result,
         failure_code = NULL,
         failure_summary = NULL,
         succeeded_at = now(),
         needs_review_at = NULL
   WHERE client_action_id = p_client_action_id
   RETURNING * INTO v_receipt;

  RETURN jsonb_build_object(
    'client_action_id', v_receipt.client_action_id,
    'operation', v_receipt.operation,
    'entity_id', v_receipt.entity_id,
    'status', v_receipt.status,
    'result', v_receipt.result,
    'attempt_count', v_receipt.attempt_count,
    'succeeded_at', v_receipt.succeeded_at,
    'updated_at', v_receipt.updated_at
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.process_offline_action(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_offline_action(uuid, text) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)', '6c8c2e8ddad8ea6eb5e5fed8edf21776', false, '{postgres=X/postgres}'),
      ('public._start_job_replay_impl_20261015(uuid,uuid,text)', 'a770a85e84c3af493a7627ecfb86bd3f', true, '{postgres=X/postgres}'),
      ('public._activity_row_hidden_from_caller(text,text)', 'de72a6298da182991934d9ecbd76c385', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._activity_is_billing(text,text)', '4c7b750c10d9ff67a4576986af48578d', false, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._activity_feed_from_billing_record()', '18e93446d3814c071f3dafc6b47b27ae', true, '{postgres=X/postgres}'),
      ('public._job_visible_to_caller()', '1ecd2b4b7da59c96bb0773b918bb013f', false, '{postgres=X/postgres}'),
      ('public._job_action_authorized_now(uuid)', 'aad1a173925a5eec881c467b0e2b9ff3', true, '{postgres=X/postgres}'),
      ('public._complete_job_work_canonical(jsonb)', 'e3929a999bbca16ceb96c923f606372b', false, '{postgres=X/postgres}'),
      ('public._delivery_action_authorized_now(uuid)', 'ba723dfcfa8331f208863d603724a2fd', true, '{postgres=X/postgres}'),
      ('public._edit_prepay_credit_replay_impl_20261015(uuid,bigint,text,text,text,uuid,text)', '81181a0756c347952416b5cbbc7e826b', true, '{postgres=X/postgres}'),
      ('public.process_offline_action(uuid,text)', '9d00137bb13f02f657b6ed1313d648c0', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._complete_job_replay_impl_20261015(uuid,jsonb,uuid,text)', '6993bdfa8c16795be127bf448a78568c', true, '{postgres=X/postgres}'),
      ('public.complete_job(uuid,jsonb,uuid,text)', '18d47799bcdd8d3eef531567ef104f24', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public.stage_offline_action(uuid,text,uuid,integer,timestamp with time zone,jsonb,text,timestamp with time zone)', 'bc3d83d42933a664556c9c1250ae0750', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}')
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
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_POSTFLIGHT: activity_insert is not the one applied';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname = 'zz_activity_feed_from_billing_record'
        AND t.tgenabled = 'O' AND t.tgfoid = 'public._activity_feed_from_billing_record()'::regprocedure
        AND t.tgrelid IN ('public.write_offs'::regclass, 'public.returns'::regclass, 'public.financial_audit_log'::regclass,
                          'public.prepay_applications'::regclass)) <> 4 THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_POSTFLIGHT: the four billing feed triggers are not in place';
  END IF;
  SELECT string_agg(r.rolname || ':' || t.tab, ',' ORDER BY r.rolname, t.tab) INTO v_bad
    FROM pg_roles r
    CROSS JOIN (VALUES ('public.write_offs'), ('public.prepay_applications'), ('public.financial_audit_log'), ('public.returns')) t(tab)
   WHERE NOT r.rolsuper
     AND r.rolname NOT IN ('authenticator', 'pg_write_all_data', 'postgres', 'service_role')
     AND r.rolname NOT LIKE 'supabase\_%'
     AND NOT pg_has_role(r.oid, (SELECT relowner FROM pg_class WHERE oid = t.tab::regclass), 'MEMBER')
     AND EXISTS (SELECT 1 FROM pg_roles i WHERE pg_has_role(r.oid, i.oid, 'MEMBER') AND has_any_column_privilege(i.oid, t.tab, 'INSERT'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_8_POSTFLIGHT: these roles can still insert billing records directly: %', v_bad;
  END IF;
END;
$postflight$;
