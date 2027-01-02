-- ============================================================================
-- 20270510100000_rep_undoes_own_invoices_only
-- A sales rep unposts and sends back only invoices under their own name, and a quote's season and creation date
-- are written by the quote functions only.
-- STATUS: NOT APPLIED
-- ============================================================================
-- idempotency-body-check: exempt -- both re-emitted functions are private and keep their retry-key handling; the
--   public unpost_invoice, unpost_invoice_group and transfer_invoice_to_job require p_idempotency_key and bind it.
--
-- WHY: Mason's rule of 2026-10-13: a sales rep changes only invoices under their own name. Posting already asks
--   for it; taking a posting back and sending a job's invoice back now ask for it too (KNOWN_ISSUES KI-03).
--   Contract docs/plans/2027-01-01-rep-undoes-own-invoices-CONTRACT.md.
--
-- WHAT:
--   1. Re-emits _unpost_invoice_replay_impl_20261015 (body from 20270225210000, md5 pinned below). unpost_invoice
--      and unpost_invoice_group both go through it, the set one member at a time in one transaction, so a rep
--      needs every invoice of a set to be theirs, as post_invoice_group asks.
--   2. Re-emits _transfer_invoice_to_job_replay_impl_20261015 (body from 20270507023000), used by
--      transfer_invoice_to_job.
--      Both: after the invoice is locked they lock the caller's profile row FOR SHARE, read the role again and
--      require a sales rep's invoice to be under their own name (INVOICE_SCOPE_DENIED): they are its salesperson,
--      or it has none and they created it. Every other line is the earlier body.
--      Lock order: invoice, then the profile row FOR SHARE, as in 20270430010200 and 20270504170000.
--   3. Takes INSERT and UPDATE of quotes.season and quotes.created_at from the app roles, as 20261101100000 did for
--      expires_at. The quote functions (owner rights) still write them; no screen writes them directly.
--
-- NOT CHANGED: admins; signatures, owner, SECURITY DEFINER, search_path, function grants; status, money, period and
--   split-set checks; audit rows; a retry of a request that already succeeded returns its saved result, as posting
--   does. No table, column or policy changes and no rows change.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/rep-undoes-own-invoices-reverse.sql (one transaction) restores the earlier bodies and
--   the column grants.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE rep_undoes_own_invoices_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.rep_undoes_own_invoices_tx') IS NULL THEN
    RAISE EXCEPTION 'REP_UNDO_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.rep_undoes_own_invoices_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REP_UNDO_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('_unpost_invoice_replay_impl_20261015', 'a9d2d95b50a1624076ad0dd09a12c764'),
        ('_transfer_invoice_to_job_replay_impl_20261015', '5416f0c4177b5ecd4ff06a499af745fb')
      ) AS pin(fn, body_md5)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || pin.fn || '(uuid,uuid,text)')
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o
             WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
        OR p.proowner <> 'postgres'::regrole
        OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
           IS DISTINCT FROM ARRAY['postgres']
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_REP_UNDO_DRIFT: a re-emitted function differs from its pinned body, owner, mode, search_path, defaults or grants';
  END IF;
  -- A table-wide write grant would make the column REVOKE below do nothing.
  IF has_table_privilege('authenticated', 'public.quotes', 'INSERT') OR has_table_privilege('authenticated', 'public.quotes', 'UPDATE')
     OR has_table_privilege('anon', 'public.quotes', 'INSERT') OR has_table_privilege('anon', 'public.quotes', 'UPDATE') THEN
    RAISE EXCEPTION 'PREFLIGHT_QUOTES_GRANT_DRIFT: an app role holds a table-wide write grant on quotes';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._unpost_invoice_replay_impl_20261015(p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inv RECORD;
  v_actor_role text;
  v_existing jsonb;
  v_result jsonb;
  v_alloc_count int := 0;
  v_prepay_count int := 0;
  v_rup_voided int := 0;
  v_credit_app_count int := 0;  -- CREDIT-APPLY
  v_history_unlinked jsonb := '[]'::jsonb;  -- #2265
  v_history_ids uuid[] := '{}';  -- #2265
  v_history_elsewhere uuid;  -- #2265
  v_history_sets uuid[] := '{}';  -- #2265
BEGIN
  SELECT role INTO v_actor_role FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;
  IF p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'unpost_invoice');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found: %', p_invoice_id; END IF;
  -- The lock above can wait: read the caller's role again, with the profile row held to commit, so the rule
  -- below uses the role and the salesperson of now. The rule is the one post_invoice uses: a sales rep acts only
  -- on an invoice under their own name (they are its salesperson, or it has none and they created it).
  PERFORM 1 FROM profiles WHERE id = auth.uid() FOR SHARE;
  SELECT role INTO v_actor_role FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;
  IF v_actor_role = 'sales_rep'
     AND NOT (v_inv.salesman_id IS NOT DISTINCT FROM auth.uid()
             OR (v_inv.salesman_id IS NULL AND v_inv.created_by IS NOT DISTINCT FROM auth.uid())) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED: a sales rep unposts only invoices under their own name';
  END IF;
  IF v_inv.status NOT IN ('posted', 'overdue') THEN
    IF v_inv.status IN ('draft', 'unposted') THEN
      RAISE EXCEPTION 'Invoice % is not posted (status: %); there is nothing to unpost', v_inv.invoice_number, v_inv.status;
    ELSE
      RAISE EXCEPTION 'Cannot unpost a % invoice (%). Only a posted, unpaid invoice can be returned to the Unposted list.', v_inv.status, v_inv.invoice_number;
    END IF;
  END IF;

  -- #2265: a voided payment keeps its allocation rows as history on an inactive payment set
  -- (20260718221505); they are no longer money on this invoice, so they do not block unpost.
  -- Every other allocation (an active payment, any order or invoice set) still does, whether it names
  -- this invoice or only one of its lines (a pre-2026-03-15 row may carry the line alone).
  -- First a lock-free read, so every refusal that needs no lock happens before any history lock: an
  -- active set only ever turns inactive, so a blocking row seen here really blocks.
  SELECT count(*) FILTER (WHERE NOT h.voided),
         (array_agg(h.id ORDER BY h.id) FILTER (WHERE h.voided AND h.on_line
                                                  AND h.invoice_id IS NOT NULL AND h.invoice_id <> p_invoice_id))[1]
    INTO v_alloc_count, v_history_elsewhere
    FROM (SELECT ila.id, ila.invoice_id,
                 COALESCE(ila.invoice_item_id IN (SELECT ii.id FROM invoice_items ii WHERE ii.invoice_id = p_invoice_id), false) AS on_line,
                 EXISTS (SELECT 1 FROM allocation_sets hist WHERE hist.id = ila.allocation_set_id
                           AND hist.entity_type = 'payment' AND hist.is_active = false) AS voided
            -- A UNION of two index lookups (invoice_id, then invoice_item_id through this invoice's lines):
            -- an OR with an IN-subquery here makes the planner scan the whole table.
            FROM (SELECT a.id, a.invoice_id, a.invoice_item_id, a.allocation_set_id
                    FROM invoice_line_allocations a WHERE a.invoice_id = p_invoice_id
                  UNION
                  SELECT a.id, a.invoice_id, a.invoice_item_id, a.allocation_set_id
                    FROM invoice_line_allocations a JOIN invoice_items ii ON ii.id = a.invoice_item_id
                   WHERE ii.invoice_id = p_invoice_id) ila) h;
  SELECT count(*) INTO v_prepay_count FROM prepay_applications     WHERE invoice_id = p_invoice_id;
  -- CREDIT-APPLY: active applications where this invoice is the memo OR the target.
  SELECT count(*) INTO v_credit_app_count FROM credit_memo_applications
   WHERE reversed_at IS NULL AND (credit_memo_id = p_invoice_id OR target_invoice_id = p_invoice_id);
  IF v_alloc_count > 0
     OR v_prepay_count > 0
     OR v_credit_app_count > 0
     OR COALESCE(v_inv.paid_amount_cents, 0)    <> 0
     OR COALESCE(v_inv.prepay_applied_cents, 0) <> 0
     OR COALESCE(v_inv.write_off_cents, 0)      <> 0
     OR COALESCE(v_inv.credit_applied_cents, 0) <> 0
  THEN
    RAISE EXCEPTION 'Cannot unpost invoice % — it has payments, prepay, write-offs, or applied credit. Reverse those first (or void the invoice instead).', v_inv.invoice_number;
  END IF;
  -- #2265: a voided payment row that names one of this invoice's lines but records ANOTHER invoice is
  -- left for a person: unlinking it would leave that other invoice as its only target.
  IF v_history_elsewhere IS NOT NULL THEN
    RAISE EXCEPTION 'UNPOST_HISTORY_NEEDS_HAND_CHECK: invoice % has a voided payment allocation (%) that names one of its lines but is recorded against another invoice. Nothing was changed; check that allocation by hand before unposting.', v_inv.invoice_number, v_history_elsewhere;
  END IF;

  -- #2265: then lock only what the unlink below changes: the voided-payment sets behind rows naming
  -- one of this invoice's lines (FOR SHARE, id order) and those rows (FOR UPDATE, id order), and check
  -- again under the locks. Exactly the locked sets count as history. An active set is never locked
  -- here: it blocks whatever happens to it next, and locking it after the invoice would invert
  -- void_payment's set-then-invoice order and deadlock.
  SELECT COALESCE(array_agg(x.id ORDER BY x.id), '{}') INTO v_history_sets
    FROM (SELECT s.id FROM allocation_sets s
           WHERE s.entity_type = 'payment' AND s.is_active = false
             AND s.id IN (SELECT ila.allocation_set_id FROM invoice_line_allocations ila
                           WHERE ila.invoice_item_id IN (SELECT ii.id FROM invoice_items ii WHERE ii.invoice_id = p_invoice_id))
           ORDER BY s.id
             FOR SHARE) x;
  SELECT count(*) FILTER (WHERE NOT h.voided),
         COALESCE(array_agg(h.id ORDER BY h.id) FILTER (WHERE h.voided), '{}'),
         (array_agg(h.id ORDER BY h.id) FILTER (WHERE h.voided
                                                  AND h.invoice_id IS NOT NULL AND h.invoice_id <> p_invoice_id))[1]
    INTO v_alloc_count, v_history_ids, v_history_elsewhere
    FROM (SELECT ila.id, ila.invoice_id,
                 COALESCE(ila.allocation_set_id = ANY (v_history_sets), false) AS voided
            FROM invoice_line_allocations ila
           WHERE ila.invoice_item_id IN (SELECT ii.id FROM invoice_items ii WHERE ii.invoice_id = p_invoice_id)
           ORDER BY ila.id
             FOR UPDATE OF ila) h;
  IF v_alloc_count > 0 THEN
    RAISE EXCEPTION 'Cannot unpost invoice % — it has payments, prepay, write-offs, or applied credit. Reverse those first (or void the invoice instead).', v_inv.invoice_number;
  END IF;
  IF v_history_elsewhere IS NOT NULL THEN
    RAISE EXCEPTION 'UNPOST_HISTORY_NEEDS_HAND_CHECK: invoice % has a voided payment allocation (%) that names one of its lines but is recorded against another invoice. Nothing was changed; check that allocation by hand before unposting.', v_inv.invoice_number, v_history_elsewhere;
  END IF;

  PERFORM check_period_open(v_inv.invoice_date);

  PERFORM set_config('app.admin_override', 'true', true);
  UPDATE invoices SET
    status      = 'unposted',
    posted_by   = NULL,
    posted_at   = NULL,
    updated_at  = now()
  WHERE id = p_invoice_id;
  PERFORM set_config('app.admin_override', 'false', true);

  -- #2265: a draft save deletes and re-adds every line, and invoice_line_allocations.invoice_item_id
  -- has no ON DELETE, so a history row still naming one of this invoice's lines would refuse the
  -- first save. Unlink the line only (the history rows on a line locked above);
  -- each keeps its amount and set, and a missing invoice_id is filled with this invoice
  -- (ila_target_check needs one of the two). The audit row below keeps each row's line, amount and
  -- prior invoice_id.
  WITH history AS (
    SELECT ila.id, ila.invoice_id, ila.invoice_item_id, ila.amount_cents
      FROM invoice_line_allocations ila
     WHERE ila.id = ANY (v_history_ids)
  ), unlinked AS (
    UPDATE invoice_line_allocations ila
       SET invoice_item_id = NULL, invoice_id = COALESCE(ila.invoice_id, p_invoice_id)
      FROM history h WHERE ila.id = h.id
    RETURNING h.id, h.invoice_id, h.invoice_item_id, h.amount_cents
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('allocation_id', u.id, 'invoice_item_id', u.invoice_item_id,
                                               'amount_cents', u.amount_cents, 'invoice_id_before', u.invoice_id)
                    ORDER BY u.id), '[]'::jsonb)
    INTO v_history_unlinked
    FROM unlinked u;

  UPDATE rup_sales_records SET
    voided_at  = now(),
    voided_by  = auth.uid(),
    void_reason = 'Invoice ' || v_inv.invoice_number || ' unposted'
  WHERE invoice_id = p_invoice_id
    AND voided_at IS NULL;
  GET DIAGNOSTICS v_rup_voided = ROW_COUNT;

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    old_values, new_values, total_impact_cents, description
  ) VALUES (
    'invoice_unposted', 'invoice', p_invoice_id, auth.uid(), v_actor_role,
    jsonb_build_object('status', v_inv.status, 'posted_at', v_inv.posted_at),
    jsonb_build_object('status', 'unposted', 'unposted_at', now()::text, 'rup_rows_voided', v_rup_voided,
      'voided_payment_history_unlinked', v_history_unlinked),
    -1 * COALESCE(v_inv.total_amount_cents, 0),
    'Unposted ' || v_inv.invoice_number || ' (was ' || v_inv.status || ') — $' || (COALESCE(v_inv.total_amount_cents,0) * 0.01)::numeric(20,2)
      || CASE WHEN v_rup_voided > 0 THEN '; ' || v_rup_voided || ' RUP sale row(s) voided' ELSE '' END
  );

  IF v_rup_voided > 0 THEN
    INSERT INTO financial_audit_log (
      operation_type, entity_type, entity_id, actor_user_id, actor_role,
      new_values, total_impact_cents, description
    ) VALUES (
      'rup_sales_voided', 'invoice', p_invoice_id, auth.uid(), v_actor_role,
      jsonb_build_object('rows_voided', v_rup_voided, 'reason', 'invoice_unposted'),
      0,
      v_rup_voided || ' RUP sale row(s) voided for invoice ' || v_inv.invoice_number || ' on unpost'
    );
  END IF;

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_unposted',
    'Unposted invoice ' || v_inv.invoice_number || ' — returned to the Unposted list',
    COALESCE(p_performed_by, auth.uid()), 'invoice', p_invoice_id, v_inv.customer_id);

  v_result := jsonb_build_object(
    'success', true,
    'invoice_id', p_invoice_id,
    'invoice_number', v_inv.invoice_number,
    'previous_status', v_inv.status,
    'status', 'unposted',
    'rup_rows_voided', v_rup_voided
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'unpost_invoice', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._transfer_invoice_to_job_replay_impl_20261015(p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inv RECORD;
  v_job RECORD;
  v_existing jsonb;
  v_result jsonb;
  v_actor_role text;
  v_commissions_cancelled integer := 0;  -- U8 (#99)
BEGIN
  -- Role gate (active admin/sales_rep) on the authenticated user.
  SELECT role INTO v_actor_role FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;

  -- Strict actor: the recorded performer must be the authenticated user
  -- (mirrors transfer_job_to_invoice / complete_job / save_field_app_invoice).
  IF p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'transfer_invoice_to_job');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found: %', p_invoice_id; END IF;
  -- The lock above can wait: read the caller's role again, with the profile row held to commit, so the rule
  -- below uses the role and the salesperson of now. The rule is the one post_invoice uses: a sales rep acts only
  -- on an invoice under their own name (they are its salesperson, or it has none and they created it).
  PERFORM 1 FROM profiles WHERE id = auth.uid() FOR SHARE;
  SELECT role INTO v_actor_role FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;
  IF v_actor_role = 'sales_rep'
     AND NOT (v_inv.salesman_id IS NOT DISTINCT FROM auth.uid()
             OR (v_inv.salesman_id IS NULL AND v_inv.created_by IS NOT DISTINCT FROM auth.uid())) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED: a sales rep sends back only invoices under their own name';
  END IF;

  IF v_inv.invoice_type IS DISTINCT FROM 'field_application' THEN
    RAISE EXCEPTION 'Only a field application invoice can be transferred back to a job';
  END IF;
  IF v_inv.job_id IS NULL THEN
    RAISE EXCEPTION 'This invoice was not created from a job, so it cannot be returned to scheduling';
  END IF;
  IF v_inv.status NOT IN ('draft', 'unposted') THEN
    RAISE EXCEPTION 'Only a draft or unposted invoice can be returned to scheduling (status: %). Void the invoice first.', v_inv.status;
  END IF;

  -- Lock the source job and confirm it still owns this invoice (no race / double reverse).
  SELECT * INTO v_job FROM jobs WHERE id = v_inv.job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source job not found: %', v_inv.job_id; END IF;
  IF v_job.stock_path = 'batch' THEN
    RAISE EXCEPTION 'FIELD_JOB_USE_SEND_BACK: Job % takes its stock from tanks. Use Send back on the job instead.', v_job.job_number;
  END IF;
  IF v_job.status <> 'invoiced' THEN
    RAISE EXCEPTION 'Source job % is no longer invoiced (status: %); cannot return this invoice to scheduling', v_job.job_number, v_job.status;
  END IF;
  IF v_job.invoice_id IS DISTINCT FROM p_invoice_id THEN
    RAISE EXCEPTION 'Source job % no longer points at this invoice; refusing to reverse', v_job.job_number;
  END IF;

  -- U7: a multi-owner split cannot be reversed member-by-member here (it would release the
  -- job while sibling owner-invoices stay live). Direct the office to void the owner
  -- invoices instead -- voiding the LAST live member reopens the job (group-aware void).
  IF v_inv.invoice_group_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM invoices o
    WHERE o.job_id = v_inv.job_id AND o.id <> p_invoice_id
      AND o.invoice_type = 'field_application'
      AND o.status NOT IN ('voided', 'cancelled') AND o.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'JOB_BILLED_AS_GROUP: job % was invoiced as a multi-owner split; return it to scheduling by voiding each owner invoice (voiding the last one reopens the job).', v_job.job_number;
  END IF;

  -- Detach the as-applied legal records from this invoice (inverse of the forward
  -- UPDATE application_records SET invoice_id = v_invoice_id ...).
  UPDATE application_records SET invoice_id = NULL
    WHERE source_type = 'job' AND source_id = v_inv.job_id AND invoice_id = p_invoice_id;

  -- Tear down the invoice contents the forward transfer built.
  DELETE FROM invoice_shares WHERE invoice_id = p_invoice_id;
  DELETE FROM invoice_items  WHERE invoice_id = p_invoice_id;

  -- Cancel the invoice (draft|unposted -> cancelled is an allowed transition; no override).
  -- total/paid/prepay are already 0 on a never-posted invoice; zero them defensively.
  -- total_cost_cents (the internal COGS header) is ALSO zeroed here (P3 remediation) so a
  -- cancelled, line-less invoice does not keep a stale forward cost total on its PDF.
  UPDATE invoices SET
    status = 'cancelled',
    void_reason = 'Returned to scheduling (job ' || v_job.job_number || ')',
    total_amount_cents = 0,
    paid_amount_cents = 0,
    prepay_applied_cents = 0,
    total_cost_cents = 0,
    updated_at = now()
  WHERE id = p_invoice_id;

  -- U8<<< (#99): the forward transfer minted this invoice's pending commissions —
  -- reverse them with it (a re-transfer creates a fresh pending set). Codex R1 P1:
  -- scoped by commissions.invoice_id so only THIS invoice's generation is touched.
  -- Codex R6 P1: order-channel payout protections (batched-pending blocks; paid
  -- rows stay + admins notified).
  IF EXISTS (
    SELECT 1 FROM commissions c
    JOIN commission_payment_items cpi ON cpi.commission_id = c.id
    JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
    WHERE c.job_id = v_inv.job_id AND c.invoice_id = p_invoice_id
      AND c.status = 'pending' AND cp.status <> 'voided'
  ) THEN
    RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this job invoice''s pending commissions are in an active payout batch — void that commission payment first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM commissions
    WHERE job_id = v_inv.job_id AND invoice_id = p_invoice_id AND status = 'paid'
  ) THEN
    INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
    SELECT p.id, 'Job invoice returned to scheduling — commissions already paid',
      'Invoice ' || v_inv.invoice_number || ' was returned to scheduling but its commissions were already paid out. Manual review needed before the job is re-invoiced.',
      'commission_review', 'invoice', p_invoice_id
    FROM profiles p WHERE p.role = 'admin' AND p.is_active = true;
  END IF;
  UPDATE commissions SET status = 'cancelled', commission_amount = 0
    WHERE job_id = v_inv.job_id AND invoice_id = p_invoice_id AND status = 'pending';
  GET DIAGNOSTICS v_commissions_cancelled = ROW_COUNT;
  -- >>>U8

  -- Return the job to 'completed' so it is editable / re-transferable. The reverse
  -- invoiced -> completed transition is only sanctioned via the admin-override GUC
  -- (SET LOCAL = transaction-scoped); RESET immediately after the single UPDATE.
  SET LOCAL app.admin_override = 'true';
  UPDATE jobs SET status = 'completed', invoice_id = NULL WHERE id = v_inv.job_id;
  RESET app.admin_override;

  -- Append-only money ledger: record the cancellation (mirrors void_invoice's
  -- draft/unposted -> cancelled audit row), with the source-job provenance.
  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    old_values, new_values, total_impact_cents, description
  ) VALUES (
    'invoice_cancelled', 'invoice', p_invoice_id, auth.uid(), v_actor_role,
    jsonb_build_object('status', v_inv.status, 'total_cents', v_inv.total_amount_cents, 'job_id', v_inv.job_id),
    jsonb_build_object('status', 'cancelled', 'reason', 'transfer_to_scheduling', 'job_id', v_inv.job_id, 'commissions_cancelled', v_commissions_cancelled),
    -1 * COALESCE(v_inv.total_amount_cents, 0),
    'Invoice ' || v_inv.invoice_number || ' returned to scheduling (job ' || v_job.job_number || ')'
  );

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_transferred_to_scheduling',
    'Invoice ' || v_inv.invoice_number || ' returned to scheduling — job ' || v_job.job_number || ' reopened',
    COALESCE(p_performed_by, auth.uid()), 'job', v_inv.job_id, v_inv.customer_id);

  v_result := jsonb_build_object(
    'success', true,
    'invoice_id', p_invoice_id,
    'job_id', v_inv.job_id,
    'job_number', v_job.job_number,
    'invoice_status', 'cancelled',
    'job_status', 'completed',
    'commissions_cancelled', v_commissions_cancelled
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'transfer_invoice_to_job', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- caller-analysis: _unpost_invoice_replay_impl_20261015 :: called only by unpost_invoice and _unpost_invoice_group_replay_impl_20261015, SECURITY DEFINER functions owned by postgres; no app role may call it, before or after.
REVOKE ALL ON FUNCTION public._unpost_invoice_replay_impl_20261015(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
-- caller-analysis: _transfer_invoice_to_job_replay_impl_20261015 :: called only by transfer_invoice_to_job, a SECURITY DEFINER function owned by postgres; no app role may call it, before or after.
REVOKE ALL ON FUNCTION public._transfer_invoice_to_job_replay_impl_20261015(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE INSERT (season, created_at), UPDATE (season, created_at) ON public.quotes FROM PUBLIC, anon, authenticated;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('_unpost_invoice_replay_impl_20261015', 'fad5be2b026d4e10dcc16f30a89e3bd5'),
        ('_transfer_invoice_to_job_replay_impl_20261015', 'b61ec596f59c1da58399d491766e98f5')
      ) AS pin(fn, body_md5)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.' || pin.fn || '(uuid,uuid,text)')
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o
             WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
        OR p.proowner <> 'postgres'::regrole
        OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
           IS DISTINCT FROM ARRAY['postgres']
  ) THEN
    RAISE EXCEPTION 'REP_UNDO_OWN_POSTFLIGHT: a function is not the new body with unchanged owner, mode, search_path, defaults and grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['season', 'created_at']) c, unnest(ARRAY['INSERT', 'UPDATE']) v
     WHERE has_column_privilege(r, 'public.quotes', c, v)
  ) OR NOT has_column_privilege('authenticated', 'public.quotes', 'season', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.quotes', 'created_at', 'SELECT') THEN
    RAISE EXCEPTION 'REP_UNDO_OWN_POSTFLIGHT: quotes.season and quotes.created_at must be readable and not writable by the app roles';
  END IF;
END
$postflight$;
