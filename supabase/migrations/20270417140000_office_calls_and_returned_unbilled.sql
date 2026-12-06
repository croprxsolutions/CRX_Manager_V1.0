-- Audit 3 Dec 2026 fixes: Office can log customer calls (#2778 MED); a fully returned, never-billed delivery leaves the
-- Unbilled list (#2782 MED). Record: docs/reference/migrations.d/20270417140000_office_calls_and_returned_unbilled.md
--
-- 1. #2778 (Mason, #25 thread, 3 Dec: "let Office log calls on a customer page. Billing staff call customers about
--    balances, so please fix the save rather than hide the button.")
--    WHAT WAS WRONG: M8 opened customer pages to Office, and "Log call" shows for every role, but
--    log_customer_interaction let only an admin or a sales rep save, so Office's save failed INTERACTION_ACCESS_DENIED
--    and the note was lost. Office could not read customer_interactions either, so the call history stayed empty.
--    WHAT THIS DOES: re-creates log_customer_interaction from its newest body (20261013220000) with one change, an
--    active Office user may log a call (`public.is_office() AND p_interaction_type = 'call'`: calls only, Taha 4 Dec),
--    on any customer, as M8 scopes Office; the screen offers Office only Call. The row stays
--    pinned to source 'rep', created_by and owner = the caller; a follow-up note works as for a rep. The row rule
--    customer_interactions_admin_select gains Office beside the admin (M8's pattern), so Office reads the call history.
--    NOT CHANGED: no write rule (Office still cannot insert, update or delete rows directly; only through this
--    function), interaction_transcripts, call lists, facts, documents; drivers and applicators are still refused.
--
-- 2. #2782 WHAT WAS WRONG: X9 (#2782) made Bill the rest refuse a delivery every unit of which was returned before any
--    was billed (UNBILLED_ALL_RETURNED), but the Unbilled lists still listed it whenever no live invoice covered it:
--    get_dashboard_action_items section 9 (dashboard; Office Cockpit mirrors it on the client) and
--    get_month_end_unbilled (Month-End: "nothing billed, amount not known", a review tick every month). The only way
--    off was "billed outside CRX", which is false.
--    WHAT THIS DOES: one test, _deliveries_all_returned_unbilled_20270416() (some units a live or settled return took
--    off the units on no invoice, and none left unbilled: delivery_billing_remainders, X9), used by all three:
--    Bill the rest (_create_invoice_for_unbilled_delivery_impl_20260718, same refusal, now through the helper),
--    dashboard section 9 and Month-End (the delivery is left out). A partly returned delivery stays listed for its
--    unreturned units; nothing billed, credited or paid changes. Office Cockpit and Integrity Cleanup use the same test
--    on the same view (src/lib/deliveryInvoiceCoverage.ts fetchAllReturnedDeliveryIds).
--    The helper is SECURITY INVOKER with no API grant: only these SECURITY DEFINER functions call it.
--    SOL (4 Dec, Taha: fix both HIGHs here): Bill the rest now refuses a delivery recorded as billed outside CRX
--    (DELIVERY_BILLED_OUTSIDE_CRX) under the order lock, and runs the all-returned refusal before the Bill Split
--    branch, both before an invoice number is drawn (before: refused only by the invoices trigger or the order cap,
--    after a number was drawn, leaving a gap).
--
-- NOT CHANGED: every other line of the four re-created bodies (each is its newest staging body, md5 pinned, plus only
-- the hunks above), their owner, security mode, settings and grants (CREATE OR REPLACE keeps them); the view; rows.
-- PINS: one fingerprint (#2832's) per function: body (CR stripped), kind, language, return type, planner support,
-- security mode, strict, volatility, leakproof, cost, parallel, owner, settings, arguments and sorted grants; the
-- policy by md5 of its expression; M8's is_office() unchanged. Checked before and after a lock (a no-op ALTER per
-- function, the table lock for the policy) at READ COMMITTED, as #2832 does; one transaction only (Q-A).
-- ROLLBACK (its own reviewed migration): scripts/smoke/office-calls-and-returned-unbilled-reverse.sql, pinned both ways.
-- Proof: node scripts/smoke/prove-office-calls-and-returned-unbilled-real-schema.mjs
-- ORDERING: after 20270417110000 (staging's newest, 6 Dec; restamped from 20270416150000, which staging passed) and every open PR's stamp (newest 20270417130000, #3142).
-- Re-creates log_customer_interaction, get_dashboard_action_items, get_month_end_unbilled and
-- _create_invoice_for_unbilled_delivery_impl_20260718: no staging migration since 4 Dec and no open PR re-creates any of them (checked 6 Dec).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_calls_unbilled_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

-- One md5 over a function's body (CR stripped), kind, language, return type, planner support, security mode, strict,
-- volatility, leakproof, cost, parallel, owner, settings, argument list and sorted EXECUTE grants (with grant option
-- and grantor), the same in any session's search_path (the #2832 fingerprint). CREATE OR REPLACE: the forward file and
-- its reverse can run in one session.
CREATE OR REPLACE FUNCTION pg_temp.office_calls_unbilled_fingerprint(p_sig text) RETURNS text LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $fp$
  SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prokind::text || '|' || p.prolang::regproc::text || '|' || p.prolang::text
    || '|' || p.prorettype::regtype::text || '|' || p.proretset::text || '|' || p.prosupport::text
    || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text
    || '|' || p.proleakproof::text || '|' || p.procost::text || '|' || p.proparallel::text || '|' || p.proowner::regrole::text
    || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM pg_catalog.unnest(p.proconfig) AS u(c)), '<none>')
    || '|' || pg_catalog.pg_get_function_arguments(p.oid)
    || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (
         SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
           || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM pg_catalog.aclexplode(p.proacl) a) x), '<empty>') END)
    FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(p_sig)
$fp$;

DO $guard$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.office_calls_unbilled_tx') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: run this file as one transaction (psql -1 -v ON_ERROR_STOP=1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.office_calls_unbilled_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: run this file as one transaction (psql -1 -v ON_ERROR_STOP=1 or the apply script)';
  END IF;
  -- Each check below reads the catalog afresh, after the locks: only READ COMMITTED does that.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: run at READ COMMITTED (the checks must see every committed definition)';
  END IF;
END $guard$;

-- Check everything before the lock too (#2832 Sol r3): the lock sets search_path to the reviewed value, so a drift in
-- that one setting would be reset by it and pass the check after it. Checked here first, it is refused.
DO $prelock$
BEGIN
  IF pg_temp.office_calls_unbilled_fingerprint('public.log_customer_interaction(uuid,text,text,timestamp with time zone,text,uuid,integer,text,text,text,uuid,date,text)') IS DISTINCT FROM 'ac83c855efcdcb1640d834d797f3b7a9' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: log_customer_interaction is not the reviewed staging (checked before the lock) definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_dashboard_action_items(integer)') IS DISTINCT FROM 'babbfca8b245d47c4960630e0d37b354' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: get_dashboard_action_items is not the reviewed staging (checked before the lock) definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_month_end_unbilled(date,date)') IS DISTINCT FROM '534efd84a3ea1674ea222fa08ea29152' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: get_month_end_unbilled is not the reviewed staging (checked before the lock) definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)') IS DISTINCT FROM '17b582085e6d353c59fba2702d06c63d' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: _create_invoice_for_unbilled_delivery_impl_20260718 is not the reviewed staging (checked before the lock) definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.is_office()') IS DISTINCT FROM '27f0980ec172264b798cfbe11efbbf38' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: is_office() is not M8''s reviewed definition (M8, 20270405130000, must be applied and unchanged)';
  END IF;
  IF (SELECT md5(qual) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'customer_interactions'
        AND policyname = 'customer_interactions_admin_select' AND cmd = 'SELECT' AND roles = '{authenticated}') IS DISTINCT FROM '5533b5b0c6cb6bc41c771c2f6a2c8f37' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: customer_interactions_admin_select is not the reviewed staging (checked before the lock) rule';
  END IF;
  IF to_regprocedure('public._deliveries_all_returned_unbilled_20270416()') IS NOT NULL THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: _deliveries_all_returned_unbilled_20270416 already exists';
  END IF;
END $prelock$;

-- Lock what this file replaces before checking it (#2832's pattern): each no-op ALTER rewrites the function's catalog
-- row with the setting it already has, and the table lock holds the row rule, so a change another session committed
-- earlier is seen by the checks below, and one it tries later waits for this transaction and then fails.
ALTER FUNCTION public.log_customer_interaction(uuid,text,text,timestamp with time zone,text,uuid,integer,text,text,text,uuid,date,text) SET search_path = public, pg_temp;
ALTER FUNCTION public.get_dashboard_action_items(integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.get_month_end_unbilled(date,date) SET search_path = public, pg_temp;
ALTER FUNCTION public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric) SET search_path = public, pg_temp;
LOCK TABLE public.customer_interactions IN ACCESS EXCLUSIVE MODE;

DO $preflight$
BEGIN
  IF pg_temp.office_calls_unbilled_fingerprint('public.log_customer_interaction(uuid,text,text,timestamp with time zone,text,uuid,integer,text,text,text,uuid,date,text)') IS DISTINCT FROM 'ac83c855efcdcb1640d834d797f3b7a9' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: log_customer_interaction is not the reviewed staging definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_dashboard_action_items(integer)') IS DISTINCT FROM 'babbfca8b245d47c4960630e0d37b354' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: get_dashboard_action_items is not the reviewed staging definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_month_end_unbilled(date,date)') IS DISTINCT FROM '534efd84a3ea1674ea222fa08ea29152' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: get_month_end_unbilled is not the reviewed staging definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)') IS DISTINCT FROM '17b582085e6d353c59fba2702d06c63d' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: _create_invoice_for_unbilled_delivery_impl_20260718 is not the reviewed staging definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.is_office()') IS DISTINCT FROM '27f0980ec172264b798cfbe11efbbf38' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: is_office() is not M8''s reviewed definition (M8, 20270405130000, must be applied and unchanged)';
  END IF;
  IF (SELECT md5(qual) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'customer_interactions'
        AND policyname = 'customer_interactions_admin_select' AND cmd = 'SELECT' AND roles = '{authenticated}') IS DISTINCT FROM '5533b5b0c6cb6bc41c771c2f6a2c8f37' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: customer_interactions_admin_select is not the reviewed staging rule';
  END IF;
  IF to_regprocedure('public._deliveries_all_returned_unbilled_20270416()') IS NOT NULL THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_PREFLIGHT: _deliveries_all_returned_unbilled_20270416 already exists';
  END IF;
END $preflight$;

-- 1. (#2778) Office logs calls on a customer page, and reads them back in the call history ----------------------------
CREATE OR REPLACE FUNCTION public.log_customer_interaction(p_customer_id uuid, p_interaction_type text, p_direction text, p_occurred_at timestamp with time zone, p_summary text, p_contact_id uuid DEFAULT NULL::uuid, p_duration_seconds integer DEFAULT NULL::integer, p_outcome text DEFAULT NULL::text, p_follow_up_title text DEFAULT NULL::text, p_follow_up_content text DEFAULT NULL::text, p_follow_up_assigned_to uuid DEFAULT NULL::uuid, p_follow_up_due_date date DEFAULT NULL::date, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_interaction_id uuid;
  v_note_id uuid;
  v_follow_up_error text;
  v_existing jsonb;
  v_result jsonb;
  v_fingerprint text;
BEGIN
  -- Argument validation mirrors the customer_interactions CHECK constraints so
  -- callers get stable machine-readable tokens instead of raw constraint
  -- errors. All checks are deterministic on the arguments, so running them
  -- before the idempotency replay cannot reject a replay of a committed call.
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_ID_REQUIRED';
  END IF;
  IF p_interaction_type IS NULL OR p_interaction_type NOT IN
     ('call', 'visit', 'meeting', 'text', 'email', 'voicemail') THEN
    RAISE EXCEPTION 'INTERACTION_TYPE_INVALID';
  END IF;
  IF p_direction IS NOT NULL AND p_direction NOT IN ('inbound', 'outbound') THEN
    RAISE EXCEPTION 'INTERACTION_DIRECTION_INVALID';
  END IF;
  IF p_occurred_at IS NULL THEN
    RAISE EXCEPTION 'INTERACTION_OCCURRED_AT_REQUIRED';
  END IF;
  IF p_summary IS NULL OR btrim(p_summary) = '' THEN
    RAISE EXCEPTION 'INTERACTION_SUMMARY_REQUIRED';
  END IF;
  IF p_duration_seconds IS NOT NULL AND p_duration_seconds < 0 THEN
    RAISE EXCEPTION 'INTERACTION_DURATION_INVALID';
  END IF;
  IF p_outcome IS NOT NULL AND p_outcome NOT IN
     ('connected', 'left_voicemail', 'no_answer', 'busy', 'follow_up_needed',
      'order_placed', 'resolved', 'other') THEN
    RAISE EXCEPTION 'INTERACTION_OUTCOME_INVALID';
  END IF;
  -- Follow-up fields are only meaningful with a title; fail closed rather than
  -- silently dropping an assignee or due date the caller thought was saved.
  IF p_follow_up_title IS NULL
     AND (p_follow_up_content IS NOT NULL
          OR p_follow_up_assigned_to IS NOT NULL
          OR p_follow_up_due_date IS NOT NULL) THEN
    RAISE EXCEPTION 'FOLLOW_UP_TITLE_REQUIRED';
  END IF;
  IF p_follow_up_title IS NOT NULL AND btrim(p_follow_up_title) = '' THEN
    RAISE EXCEPTION 'FOLLOW_UP_TITLE_REQUIRED';
  END IF;

  -- Authorization mirrors the customer_interactions rep INSERT policy: an
  -- active admin, or an active sales rep (any customer, Mason 2026-10-13). The row is
  -- always pinned to source = 'rep' and the caller's own identity below, so
  -- AI/web/system provenance is never writable through this path.
  -- An active Office user logs calls (calls only, Taha 4 Dec) on any customer as an admin does (Mason, 3 Dec: billing
  -- staff call customers about balances; audit on #2778). Office has no direct write on customer_interactions.
  IF NOT EXISTS (
       SELECT 1 FROM public.profiles p
       WHERE p.id = auth.uid() AND p.is_active
     )
     OR NOT (public.is_admin() OR (public.is_office() AND p_interaction_type = 'call')
             OR (public.is_sales_rep() AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = p_customer_id
     ))) THEN
    RAISE EXCEPTION 'INTERACTION_ACCESS_DENIED';
  END IF;

  -- Same-customer contact check (the composite FK also enforces this; the
  -- explicit check returns a stable token instead of an FK error).
  IF p_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customer_contacts cc
    WHERE cc.id = p_contact_id AND cc.customer_id = p_customer_id
  ) THEN
    RAISE EXCEPTION 'INTERACTION_CONTACT_INVALID';
  END IF;

  -- Exact-request replay only (Codex 2026-07-17, same pattern as the bulk-PO
  -- replay fix): a replayed key must carry the same payload. If the rep edited
  -- the form between a lost-response commit and the retry, silently returning
  -- the old result would discard the edits — raise instead so the UI can tell
  -- the rep the earlier attempt already saved.
  v_fingerprint := md5(jsonb_build_object(
    'customer_id', p_customer_id,
    'contact_id', p_contact_id,
    'interaction_type', p_interaction_type,
    'direction', p_direction,
    'occurred_at', to_char(p_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'duration_seconds', p_duration_seconds,
    'outcome', p_outcome,
    'summary', btrim(p_summary),
    'follow_up_title', CASE WHEN p_follow_up_title IS NULL THEN NULL ELSE btrim(p_follow_up_title) END,
    'follow_up_content', p_follow_up_content,
    'follow_up_assigned_to', p_follow_up_assigned_to,
    'follow_up_due_date', p_follow_up_due_date
  )::text);

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'log_customer_interaction');
    IF v_existing IS NOT NULL THEN
      IF v_existing->>'request_fingerprint' IS DISTINCT FROM v_fingerprint THEN
        RAISE EXCEPTION 'INTERACTION_REPLAY_PAYLOAD_MISMATCH: this key already logged an interaction with different values';
      END IF;
      RETURN v_existing;
    END IF;
  END IF;

  INSERT INTO public.customer_interactions (
    customer_id, contact_id, interaction_type, direction, source,
    occurred_at, duration_seconds, outcome, summary,
    owner_user_id, created_by
  ) VALUES (
    p_customer_id, p_contact_id, p_interaction_type, p_direction, 'rep',
    p_occurred_at, p_duration_seconds, p_outcome, btrim(p_summary),
    auth.uid(), auth.uid()
  )
  RETURNING id INTO v_interaction_id;

  IF p_follow_up_title IS NOT NULL THEN
    -- Partial-success seam: the interaction is the record of truth. A failed
    -- follow-up insert (bad assignee, constraint change, ...) reports back in
    -- the result instead of rolling back the committed call log — the same
    -- behavior the modal had when these were two separate writes.
    BEGIN
      INSERT INTO public.team_notes (
        title, content, note_type, priority, assigned_to, due_date,
        created_by, linked_entity_type, linked_entity_id
      ) VALUES (
        btrim(p_follow_up_title), p_follow_up_content, 'todo', 'medium',
        p_follow_up_assigned_to, p_follow_up_due_date,
        auth.uid(), 'customer', p_customer_id
      )
      RETURNING id INTO v_note_id;
    EXCEPTION WHEN OTHERS THEN
      v_note_id := NULL;
      v_follow_up_error := SQLERRM;
    END;
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'interaction_id', v_interaction_id,
    'follow_up_requested', p_follow_up_title IS NOT NULL,
    'follow_up_note_id', v_note_id,
    'follow_up_error', v_follow_up_error,
    'request_fingerprint', v_fingerprint
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'log_customer_interaction', v_result);
  END IF;
  RETURN v_result;
END;
$function$;

ALTER POLICY customer_interactions_admin_select ON public.customer_interactions USING ((is_admin() OR public.is_office()));

-- 2. (#2782) One test for "every unit returned before any was billed" -------------------------------------------------
CREATE FUNCTION public._deliveries_all_returned_unbilled_20270416()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Completed deliveries every unit of which was returned before any of it was billed: units a live or settled
  -- return took off the units on no invoice, and none left unbilled (delivery_billing_remainders, X9). Bill the rest
  -- refuses them (UNBILLED_ALL_RETURNED); the Unbilled lists leave them out (audit 3 Dec on #2782). A partly
  -- returned delivery is not here: its unreturned units are still unbilled.
  SELECT r.delivery_id
    FROM public.delivery_billing_remainders r
   GROUP BY r.delivery_id
  HAVING bool_or(r.delivered_qty - r.billed_qty - r.unbilled_qty > 0)
     AND NOT bool_or(r.unbilled_qty > 0)
$function$;

ALTER FUNCTION public._deliveries_all_returned_unbilled_20270416() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._deliveries_all_returned_unbilled_20270416() FROM PUBLIC, anon, authenticated, service_role;

-- 3. Bill the rest refuses by it (same rule as before, now shared) -------------------------------------------------
CREATE OR REPLACE FUNCTION public._create_invoice_for_unbilled_delivery_impl_20260718(p_delivery_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_scope text DEFAULT NULL::text, p_expected_cents bigint DEFAULT NULL::bigint, p_expected_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid; v_existing jsonb; v_delivery record; v_existing_count integer;
  v_invoice_id uuid; v_invoice_number text; v_total_cents bigint := 0;
  v_cost_cents bigint := 0; v_item record; v_result jsonb;
  -- CRX-MONEY-LIFECYCLE-001: see public._allocated_delivery_cents.
  v_line_alloc_cents bigint := 0;
  v_invoice_ids uuid[];
  -- A4: v_rest when this bills the units an active invoice left unbilled; v_order_level when a whole-order invoice
  -- covers the order, so the rest is every unbilled unit on the order. v_scope is what this call does.
  v_rest boolean := false;
  v_order_level boolean := false;
  v_scope text := 'new';
  v_ambiguous_product text;
  v_rest_cents bigint;
  v_rest_units numeric;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT public.is_billing_staff() THEN RAISE EXCEPTION 'Billing staff (Admin or Office) access required to create an invoice for a delivery'; END IF;  -- (X9)
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;
  SELECT * INTO v_delivery FROM deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found: %', p_delivery_id; END IF;
  IF v_delivery.status != 'completed' THEN
    RAISE EXCEPTION 'Delivery is not completed (current status: %). Only completed deliveries can be invoiced retroactively.', v_delivery.status;
  END IF;
  IF v_delivery.order_id IS NULL THEN RAISE EXCEPTION 'Delivery has no order_id — cannot auto-invoice an orphan delivery'; END IF;
  -- (X9; Sol r2 #11) a deleted delivery is never invoiced (delivery_billing_remainders leaves it out too)
  IF v_delivery.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_DELETED: delivery % is deleted; restore it before invoicing', v_delivery.delivery_number
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM orders WHERE id = v_delivery.order_id FOR UPDATE;
  -- (Sol HIGH 1 on #2782's fix; Taha, 4 Dec) a delivery recorded as billed outside CRX is never drafted here, checked
  -- under the order lock the recording takes, before an invoice number is drawn (the invoices trigger refuses too).
  IF EXISTS (SELECT 1 FROM public.delivery_external_billings b WHERE b.delivery_id = p_delivery_id) THEN
    RAISE EXCEPTION 'DELIVERY_BILLED_OUTSIDE_CRX: delivery % was billed outside CRX, so CRX will not invoice it again', v_delivery.delivery_number
      USING ERRCODE = 'check_violation';
  END IF;

  -- CODE-RABBIT FIX: child allocation inserts take a KEY SHARE lock on their
  -- parent item. Lock every item in stable id order before checking OIFA rows.
  PERFORM 1
    FROM order_items
   WHERE order_id = v_delivery.order_id
   ORDER BY id
   FOR UPDATE;

  -- The flag alone doesn't refuse a Bill Split sale: a field allocation removed after a part delivery
  -- leaves it set with no field split to bill through.
  IF ((SELECT COALESCE(needs_split_billing, false) FROM orders WHERE id = v_delivery.order_id)
      AND NOT public._order_has_bill_split(v_delivery.order_id))
     OR EXISTS (
       SELECT 1 FROM order_item_field_allocations oifa
       JOIN order_items oi ON oi.id = oifa.order_item_id
       WHERE oi.order_id = v_delivery.order_id
     ) THEN
    RAISE EXCEPTION 'ORDER_NEEDS_SPLIT_BILLING: delivery %''s order uses split billing — a single backfilled invoice would mono-bill it and mis-attribute AR. Create the split invoices through the split-billing flow instead.', v_delivery.delivery_number;
  END IF;

  SELECT COUNT(*) INTO v_existing_count FROM invoices
  WHERE order_id = v_delivery.order_id AND status NOT IN ('voided', 'cancelled')
    AND invoice_type <> 'credit_memo'
    AND (delivery_id = p_delivery_id OR delivery_id IS NULL) AND deleted_at IS NULL;
  IF v_existing_count > 0 THEN
    -- A4 (Mason, 2026-11-25): an invoice that bills fewer units than the delivery delivered leaves the rest on
    -- Unbilled; this bills exactly that rest on a new draft (delivery_billing_remainders).
    IF NOT EXISTS (SELECT 1 FROM public.delivery_billing_remainders r
                    WHERE r.delivery_id = p_delivery_id AND r.unbilled_qty > 0) THEN
      -- (X9; Sol r2 #10) a screen that showed a rest (a return took it since) is told the billing changed
      IF p_expected_scope IN ('rest_delivery', 'rest_order') THEN
        RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (nothing is left to bill now); reload the delivery and check again', v_delivery.delivery_number
          USING ERRCODE = 'check_violation';
      END IF;
      RAISE EXCEPTION 'This delivery already has an active invoice (or an order-level invoice covers the whole order) — nothing to backfill. Find and review the existing invoice instead.';
    END IF;
    IF public._order_has_bill_split(v_delivery.order_id) THEN
      RAISE EXCEPTION 'BILL_SPLIT_REST_NOT_SUPPORTED: delivery % is billed per payer and part of it is not billed yet; void its Bill Split invoices, then Create Invoice bills it again in full', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    v_rest := true;
    -- Beside a whole-order invoice a delivery invoice is refused (ORDER_INVOICE_OVERLAPS_DELIVERY_INVOICE), and the
    -- whole-order lines cover the order rather than one delivery.
    v_order_level := EXISTS (
      SELECT 1 FROM invoices i
       WHERE i.order_id = v_delivery.order_id AND i.delivery_id IS NULL
         AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL);
    v_scope := CASE WHEN v_order_level THEN 'rest_order' ELSE 'rest_delivery' END;
  END IF;
  -- The screen's confirmation names what it will bill; a change since it was read is refused, not billed. A caller
  -- that names no scope (a screen from before A4) could only ever offer a first invoice, so it gets 'new' only.
  IF COALESCE(p_expected_scope, 'new') IS DISTINCT FROM v_scope THEN
    RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (it would now be %, not %); reload the delivery and check again', v_delivery.delivery_number, v_scope, COALESCE(p_expected_scope, 'new')
      USING ERRCODE = 'check_violation';
  END IF;
  -- An invoice line with no order line is matched to the order's lines by product. When the order has that product
  -- on more than one order line at different prices, which line it billed is unknown: refuse rather than guess.
  IF v_rest THEN
    SELECT p.product_name INTO v_ambiguous_product
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      JOIN products p ON p.id = ii.product_id
     WHERE i.order_id = v_delivery.order_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
       AND i.status NOT IN ('voided', 'cancelled') AND ii.order_item_id IS NULL AND ii.charge_type IS NULL
       AND (SELECT count(*) FROM order_items oi
             WHERE oi.order_id = v_delivery.order_id AND oi.product_id = ii.product_id) > 1
     ORDER BY p.product_name
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'UNBILLED_REST_LINE_AMBIGUOUS: an invoice line for % on this order has no order line, and the order has % on more than one order line; link the line to its order line first', v_ambiguous_product, v_ambiguous_product
        USING ERRCODE = 'check_violation';
    END IF;
    -- The screen confirmed these units and cents; a change since (an invoice edited meanwhile) is refused before
    -- anything, an invoice number included, is written.
    SELECT COALESCE(sum(GREATEST(public._allocated_cumulative_cents(x.order_item_id, x.line_billed + x.quantity)
                                 - public._allocated_cumulative_cents(x.order_item_id, x.line_billed), 0)), 0),
           COALESCE(sum(x.quantity), 0)
      INTO v_rest_cents, v_rest_units
      FROM (SELECT r.order_item_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed
              FROM public.delivery_billing_remainders r
             WHERE r.unbilled_qty > 0
               AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
             GROUP BY r.order_item_id, r.product_id) x;
    IF (p_expected_cents IS NOT NULL AND p_expected_cents IS DISTINCT FROM v_rest_cents)
       OR (p_expected_units IS NOT NULL AND round(p_expected_units, 4) IS DISTINCT FROM round(v_rest_units, 4)) THEN
      RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (the rest is now % units for % cents, not % for %); reload the delivery and check again', v_delivery.delivery_number, v_rest_units, v_rest_cents, p_expected_units, p_expected_cents
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- (X9; Sol r1 H1) Units returned before they were billed are not billed by a first invoice either; when every unit
  -- was returned there is nothing to draft (checked before an invoice number is drawn, and before the Bill Split
  -- branch: Sol HIGH 2 on #2782's fix, Taha 4 Dec). The test is the one the Unbilled lists use,
  -- _deliveries_all_returned_unbilled_20270416 (audit 3 Dec on #2782).
  IF NOT v_rest
     AND p_delivery_id IN (SELECT a.id FROM public._deliveries_all_returned_unbilled_20270416() AS a(id)) THEN
    RAISE EXCEPTION 'UNBILLED_ALL_RETURNED: every unit delivery % delivered was returned before it was billed; there is nothing to bill', v_delivery.delivery_number
      USING ERRCODE = 'check_violation';
  END IF;
  -- Billing plan M2: a Bill Split sale is drafted per payer, as completing the delivery does.
  IF public._order_has_bill_split(v_delivery.order_id) THEN
    v_invoice_ids := public._create_bill_split_delivery_invoices(
      p_delivery_id,
      -- Dated the day it runs, as a plain Create Invoice is (Mason, 2026-11-09): a rush sale billed after pricing
      -- lands in the month it was billed.
      (now() AT TIME ZONE 'America/Chicago')::date,
      v_actor);
    IF cardinality(v_invoice_ids) = 0 THEN
      RAISE EXCEPTION 'BILL_SPLIT_NOTHING_TO_BILL: delivery % delivered no quantity, so there is nothing to bill', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    -- The flag stays while another completed delivery on the order is still unbilled.
    UPDATE orders SET needs_split_billing = false, updated_at = now()
     WHERE id = v_delivery.order_id AND needs_split_billing
       AND NOT EXISTS (
         SELECT 1 FROM deliveries d
          WHERE d.order_id = v_delivery.order_id AND d.id <> p_delivery_id
            AND d.status = 'completed' AND d.deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM invoices i
               WHERE i.delivery_id = d.id AND i.status NOT IN ('voided', 'cancelled')
                 AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL));
    SELECT id, invoice_number INTO v_invoice_id, v_invoice_number FROM invoices WHERE id = v_invoice_ids[1];
    v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id, 'billed_rest', false, 'scope', v_scope,
      'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'invoice_ids', to_jsonb(v_invoice_ids),
      'invoice_numbers', (SELECT jsonb_agg(invoice_number ORDER BY invoice_number) FROM invoices WHERE id = ANY (v_invoice_ids)),
      'total_cents', (SELECT sum(total_amount_cents) FROM invoices WHERE id = ANY (v_invoice_ids)));
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
    END IF;
    RETURN v_result;
  END IF;
  v_invoice_number := next_invoice_number('chemical_sale');
  INSERT INTO invoices (invoice_number, invoice_type, order_id, customer_id, delivery_id,
    status, invoice_date, total_amount_cents, total_cost_cents, created_by)
  VALUES (v_invoice_number, 'chemical_sale', v_delivery.order_id, v_delivery.customer_id,
    CASE WHEN v_order_level THEN NULL ELSE p_delivery_id END, 'draft', (now() AT TIME ZONE 'America/Chicago')::date, 0, 0, v_actor) RETURNING id INTO v_invoice_id;
  -- A4: the rest is drafted from delivery_billing_remainders, one line per order line and product, priced at the order
  -- line's allocation for these units after every unit already billed on that line (editor-added lines included). On
  -- a whole-order invoice it bills every unbilled unit on the order.
  IF v_rest THEN
    FOR v_item IN
      SELECT r.order_item_id, r.product_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed,
             oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name,
             (SELECT di.unit_size FROM delivery_items di
               WHERE di.order_item_id = r.order_item_id AND di.product_id = r.product_id
                 AND (v_order_level OR di.delivery_id = p_delivery_id)
               ORDER BY di.id LIMIT 1) AS unit_size
        FROM public.delivery_billing_remainders r
        JOIN order_items oi ON oi.id = r.order_item_id
        JOIN products p ON p.id = r.product_id
       WHERE r.unbilled_qty > 0
         AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
       GROUP BY r.order_item_id, r.product_id, oi.price_per_unit, oi.cost_per_unit, oi.product_name, p.product_name
       ORDER BY r.order_item_id, r.product_id
    LOOP
      v_line_alloc_cents := GREATEST(
        public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed + v_item.quantity)
        - public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed), 0);
      v_total_cents := v_total_cents + v_line_alloc_cents;
      v_cost_cents := v_cost_cents + ROUND(v_item.quantity * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
      INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
        quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
      VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
        COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity,
        ROUND(v_item.price_per_unit * 100)::bigint,
        v_line_alloc_cents,
        ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
    END LOOP;
  END IF;
  FOR v_item IN
    -- (X9) less the units returned before they were billed (delivery_billing_remainders), off this delivery's lines of
    -- that order line and product in line order
    SELECT x.product_id, x.quantity_delivered - LEAST(x.quantity_delivered, GREATEST(x.returned - x.before, 0)) AS quantity_delivered,
      x.unit_size, x.order_item_id, x.price_per_unit, x.cost_per_unit, x.oi_product_name, x.p_name
    FROM (
    SELECT di.product_id, di.quantity_delivered, di.unit_size, di.order_item_id,
      oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name,
      COALESCE(rt.returned, 0) AS returned,
      COALESCE(sum(di.quantity_delivered) OVER (PARTITION BY di.order_item_id, di.product_id ORDER BY di.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
    FROM delivery_items di JOIN order_items oi ON oi.id = di.order_item_id
    JOIN products p ON p.id = di.product_id
    LEFT JOIN (SELECT r.order_item_id, r.product_id, sum(r.delivered_qty - r.billed_qty - r.unbilled_qty) AS returned
                 FROM public.delivery_billing_remainders r WHERE r.delivery_id = p_delivery_id
                GROUP BY r.order_item_id, r.product_id) rt ON rt.order_item_id = di.order_item_id AND rt.product_id = di.product_id
    WHERE di.delivery_id = p_delivery_id AND COALESCE(di.quantity_delivered, 0) > 0
      AND NOT v_rest
    ) x
    WHERE x.quantity_delivered - LEAST(x.quantity_delivered, GREATEST(x.returned - x.before, 0)) > 0
  LOOP
    v_line_alloc_cents := public._allocated_delivery_cents(
                            v_item.order_item_id, v_item.quantity_delivered, NULL);
    v_total_cents := v_total_cents + v_line_alloc_cents;
    v_cost_cents := v_cost_cents + ROUND(v_item.quantity_delivered * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
    INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
      quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
    VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
      COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity_delivered,
      ROUND(v_item.price_per_unit * 100)::bigint,
      v_line_alloc_cents,
      ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
  END LOOP;
  UPDATE invoices SET total_amount_cents = v_total_cents, total_cost_cents = v_cost_cents WHERE id = v_invoice_id;
  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description)
  VALUES ('invoice_created', 'invoice', v_invoice_id,
    (SELECT role FROM profiles WHERE id = v_actor),
    jsonb_build_object('invoice_number', v_invoice_number, 'delivery_id', p_delivery_id,
      'order_id', v_delivery.order_id, 'customer_id', v_delivery.customer_id, 'total_cents', v_total_cents, 'billed_rest', v_rest, 'scope', v_scope),
    v_total_cents, 'Invoice ' || v_invoice_number
      || CASE v_scope WHEN 'rest_order' THEN ' bills the unbilled rest of the order of completed delivery '
                      WHEN 'rest_delivery' THEN ' bills the unbilled rest of completed delivery '
                      ELSE ' backfilled for completed delivery ' END
      || v_delivery.delivery_number);
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_backfilled_for_delivery', CASE v_scope WHEN 'rest_order' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of the order of'
      WHEN 'rest_delivery' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of'
      ELSE 'Backfilled draft invoice ' || v_invoice_number || ' for' END ||
    ' completed delivery ' || v_delivery.delivery_number, v_actor, 'invoice', v_invoice_id, v_delivery.customer_id);
  v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id,
    'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'total_cents', v_total_cents,
    'billed_rest', v_rest, 'scope', v_scope);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
  END IF;
  RETURN v_result;
END;
$function$;

-- 4. The dashboard / Office Cockpit Unbilled list (section 9) leaves it out ------------------------------------------
CREATE OR REPLACE FUNCTION public.get_dashboard_action_items(p_limit integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_items jsonb;
  v_count bigint;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_or_sales_rep();
  -- Each group: one filter (CTE m) feeds both the first p_limit rows and the exact count (H36).

  -- 1. Overdue Invoices
  WITH m AS (
    SELECT
      'overdue_invoice' AS category,
      i.id,
      i.invoice_number AS primary_text,
      c.farm_name AS secondary_text,
      (v_today - i.due_date) AS days_overdue,
      i.balance_cents AS amount_cents
    FROM invoices i
    JOIN customers c ON c.id = i.customer_id
    WHERE i.status = 'overdue'
      AND i.balance_cents > 0
      AND i.invoice_type <> 'credit_memo'
      AND i.deleted_at IS NULL
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT category, id, primary_text, secondary_text, days_overdue, amount_cents
      FROM m ORDER BY days_overdue DESC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('overdue_invoices', v_items);
  v_counts := v_counts || jsonb_build_object('overdue_invoices', v_count);

  -- 2. Cancelled Orders with Posted Invoices (one row per order and posted invoice, as listed)
  WITH m AS (
    SELECT
      o.id,
      o.order_number AS primary_text,
      c.farm_name AS secondary_text,
      i.invoice_number,
      o.created_at AS sort_created_at
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    JOIN invoices i ON i.order_id = o.id
      AND i.status = 'posted'
      AND i.invoice_type <> 'credit_memo'
      AND i.deleted_at IS NULL
    WHERE o.status = 'cancelled'
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, invoice_number
      FROM m ORDER BY sort_created_at DESC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('cancelled_posted', v_items);
  v_counts := v_counts || jsonb_build_object('cancelled_posted', v_count);

  -- 3. Overdue Deliveries
  WITH m AS (
    SELECT
      d.id,
      d.delivery_number AS primary_text,
      c.farm_name AS secondary_text,
      (v_today - d.scheduled_date) AS days_overdue,
      d.scheduled_date AS sort_date
    FROM deliveries d
    JOIN customers c ON c.id = d.customer_id
    WHERE d.status IN ('scheduled', 'in_progress')
      AND d.scheduled_date < v_today
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, days_overdue
      FROM m ORDER BY sort_date ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('overdue_deliveries', v_items);
  v_counts := v_counts || jsonb_build_object('overdue_deliveries', v_count);

  -- 4. Low Stock Items
  WITH m AS (
    SELECT
      p.id,
      p.product_name AS primary_text,
      p.category AS secondary_text,
      COALESCE(inv.quantity_available, 0) AS current_qty,
      COALESCE(inv.reorder_point, 0) AS reorder_point,
      (COALESCE(inv.quantity_available, 0)::float / NULLIF(inv.reorder_point, 0)) AS sort_ratio
    FROM products p
    JOIN inventory inv ON inv.product_id = p.id
    WHERE p.is_active = true
      AND (
        (inv.reorder_point IS NOT NULL
          AND inv.reorder_point > 0
          AND COALESCE(inv.quantity_available, 0) < inv.reorder_point)
        OR COALESCE(inv.quantity_available, 0) < 0
      )
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, current_qty, reorder_point
      FROM m ORDER BY sort_ratio ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('low_stock', v_items);
  v_counts := v_counts || jsonb_build_object('low_stock', v_count);

  -- 5. Expiring Quotes (within 7 days)
  WITH m AS (
    SELECT
      q.id,
      q.quote_number AS primary_text,
      c.farm_name AS secondary_text,
      (q.expires_at::date - v_today) AS days_until_expiry,
      q.expires_at AS sort_expires_at
    FROM quotes q
    JOIN customers c ON c.id = q.customer_id
    WHERE q.status IN ('sent', 'revised')
      AND q.is_planned = false
      AND q.expires_at IS NOT NULL
      AND q.expires_at::date BETWEEN v_today AND (v_today + interval '7 days')
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, days_until_expiry
      FROM m ORDER BY sort_expires_at ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('expiring_quotes', v_items);
  v_counts := v_counts || jsonb_build_object('expiring_quotes', v_count);

  -- 6. Unassigned Deliveries
  WITH m AS (
    SELECT
      d.id,
      d.delivery_number AS primary_text,
      c.farm_name AS secondary_text,
      d.scheduled_date
    FROM deliveries d
    JOIN customers c ON c.id = d.customer_id
    WHERE d.status = 'scheduled'
      AND d.assigned_driver IS NULL
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, scheduled_date
      FROM m ORDER BY scheduled_date ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('unassigned_deliveries', v_items);
  v_counts := v_counts || jsonb_build_object('unassigned_deliveries', v_count);

  -- 7. Unassigned Jobs (findings #15-21/#111): a SCHEDULED job with no currently-active
  -- per-location dispatch and no legacy whole-job applicator (unchanged from 20261023090000).
  WITH m AS (
    SELECT
      j.id,
      j.job_number AS primary_text,
      c.farm_name AS secondary_text,
      j.job_date AS scheduled_date
    FROM jobs j
    JOIN customers c ON c.id = j.customer_id
    WHERE j.status = 'scheduled'
      AND j.deleted_at IS NULL
      AND j.applicator_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM job_location_dispatches d
        WHERE d.job_id = j.id AND d.dispatch_status = 'dispatched'
      )
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, scheduled_date
      FROM m ORDER BY scheduled_date ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('unassigned_jobs', v_items);
  v_counts := v_counts || jsonb_build_object('unassigned_jobs', v_count);

  -- 8. Due-today deliveries that have not been started.
  WITH m AS (
    SELECT
      d.id,
      d.delivery_number AS primary_text,
      c.farm_name AS secondary_text,
      d.scheduled_date
    FROM deliveries d
    JOIN customers c ON c.id = d.customer_id
    WHERE d.scheduled_date = v_today
      AND d.status = 'scheduled'
      AND d.deleted_at IS NULL
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, scheduled_date
      FROM m ORDER BY primary_text ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('due_today_not_started', v_items);
  v_counts := v_counts || jsonb_build_object('due_today_not_started', v_count);

  -- 9. Completed deliveries not covered by an active delivery- or order-level invoice, or with delivered units
  --    those invoices leave unbilled (A4, delivery_billing_remainders), and not billed outside CRX
  --    (delivery_external_billings). A delivery every unit of which was returned before any was billed has nothing
  --    to bill: left out, by Bill the rest's own test (UNBILLED_ALL_RETURNED; audit 3 Dec on #2782).
  WITH m AS (
    SELECT
      d.id,
      d.delivery_number AS primary_text,
      c.farm_name AS secondary_text,
      d.scheduled_date
    FROM deliveries d
    JOIN customers c ON c.id = d.customer_id
    WHERE d.status = 'completed'
      AND d.deleted_at IS NULL
      AND d.order_id IS NOT NULL
      AND (NOT EXISTS (
        SELECT 1
        FROM invoices i
        WHERE i.order_id = d.order_id
          AND i.status NOT IN ('voided', 'cancelled')
          AND (i.delivery_id = d.id OR i.delivery_id IS NULL)
          AND i.invoice_type <> 'credit_memo'
          AND i.deleted_at IS NULL
      ) OR d.id IN (SELECT r.delivery_id FROM public.delivery_billing_remainders r WHERE r.unbilled_qty > 0))
      AND NOT EXISTS (
        SELECT 1 FROM delivery_external_billings b WHERE b.delivery_id = d.id
      )
      AND d.id NOT IN (SELECT a.id FROM public._deliveries_all_returned_unbilled_20270416() AS a(id))
  )
  SELECT
    COALESCE((SELECT jsonb_agg(row_to_json(t)) FROM (
      SELECT id, primary_text, secondary_text, scheduled_date
      FROM m ORDER BY scheduled_date ASC LIMIT p_limit
    ) t), '[]'::jsonb),
    (SELECT count(*) FROM m)
  INTO v_items, v_count;
  v_result := v_result || jsonb_build_object('unbilled_deliveries', v_items);
  v_counts := v_counts || jsonb_build_object('unbilled_deliveries', v_count);

  RETURN v_result || jsonb_build_object('counts', v_counts);
END;
$function$;

-- 5. Month-End leaves it out -----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_month_end_unbilled(p_period_start date, p_period_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from timestamptz := p_period_start::timestamp AT TIME ZONE 'America/Chicago';
  v_to timestamptz := (p_period_end + 1)::timestamp AT TIME ZONE 'America/Chicago';
BEGIN
  PERFORM require_admin();
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end < p_period_start THEN
    RAISE EXCEPTION 'BAD_VALUE: give the period''s first and last day';
  END IF;
  RETURN jsonb_build_object(
    'deliveries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'delivery_id', d.id, 'delivery_number', d.delivery_number, 'farm_name', c.farm_name,
               'completed_on', (d.completed_at AT TIME ZONE 'America/Chicago')::date,
               'delivered_qty', r.delivered, 'unbilled_qty', COALESCE(r.unbilled, r.delivered), 'unit', r.unit,
               'unbilled_cents', r.cents, 'nothing_billed', NOT x.covered)
             ORDER BY d.completed_at, d.delivery_number)
        FROM deliveries d
        JOIN customers c ON c.id = d.customer_id
        CROSS JOIN LATERAL (SELECT EXISTS (
            SELECT 1 FROM invoices i
             WHERE i.order_id = d.order_id
               AND i.status NOT IN ('voided', 'cancelled')
               AND (i.delivery_id = d.id OR i.delivery_id IS NULL)
               AND i.invoice_type <> 'credit_memo'
               AND i.deleted_at IS NULL) AS covered) x
        LEFT JOIN LATERAL (
          SELECT sum(b.delivered_qty) AS delivered,
                 sum(b.unbilled_qty) FILTER (WHERE b.unbilled_qty > 0) AS unbilled,
                 -- null when any unbilled line has no price, so a partial sum is never shown as the whole amount
                 CASE WHEN bool_and(b.unbilled_cents IS NOT NULL) FILTER (WHERE b.unbilled_qty > 0)
                      THEN sum(b.unbilled_cents) FILTER (WHERE b.unbilled_qty > 0) END AS cents,
                 -- one unit when every line has the same known unit (the screen says "4 of 10 gal"); else null and
                 -- the screen shows no quantities (adding gallons to pounds means nothing)
                 CASE WHEN count(DISTINCT oi.unit_size) = 1 AND count(oi.unit_size) = count(*) THEN max(oi.unit_size) END AS unit
            FROM delivery_billing_remainders b
            JOIN order_items oi ON oi.id = b.order_item_id
           WHERE b.delivery_id = d.id) r ON true
       WHERE d.status = 'completed'
         AND d.deleted_at IS NULL
         AND d.order_id IS NOT NULL
         AND d.completed_at >= v_from AND d.completed_at < v_to
         AND NOT EXISTS (SELECT 1 FROM delivery_external_billings eb WHERE eb.delivery_id = d.id)
         -- every unit returned before any was billed: nothing to bill (Bill the rest's own test; audit 3 Dec on #2782)
         AND d.id NOT IN (SELECT a.id FROM public._deliveries_all_returned_unbilled_20270416() AS a(id))
         AND (NOT x.covered OR r.unbilled > 0)), '[]'::jsonb),
    'rush_orders', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('order_id', o.id, 'order_number', o.order_number, 'farm_name', c.farm_name,
               'order_date', o.order_date) ORDER BY o.order_date, o.order_number)
        FROM orders o
        JOIN customers c ON c.id = o.customer_id
       WHERE o.pricing_status = 'needs_pricing'
         AND o.status NOT IN ('cancelled', 'voided')
         AND o.deleted_at IS NULL
         AND o.order_date <= p_period_end), '[]'::jsonb));
END;
$function$;

DO $postflight$
BEGIN
  IF pg_temp.office_calls_unbilled_fingerprint('public.log_customer_interaction(uuid,text,text,timestamp with time zone,text,uuid,integer,text,text,text,uuid,date,text)') IS DISTINCT FROM '9125301eeaf2664a100cb3bc7fd9f5f8' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: log_customer_interaction is not the this file''s definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_dashboard_action_items(integer)') IS DISTINCT FROM '7cb0224ac3462d5f176abe2bf1b49f6b' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: get_dashboard_action_items is not the this file''s definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.get_month_end_unbilled(date,date)') IS DISTINCT FROM 'ea6ec7b8ed7dad3c27e0c1909c28c25f' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: get_month_end_unbilled is not the this file''s definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)') IS DISTINCT FROM 'b66c896a65abf93f6adbd24365464ee5' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: _create_invoice_for_unbilled_delivery_impl_20260718 is not the this file''s definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public.is_office()') IS DISTINCT FROM '27f0980ec172264b798cfbe11efbbf38' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: is_office() is not M8''s reviewed definition (M8, 20270405130000, must be applied and unchanged)';
  END IF;
  IF (SELECT md5(qual) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'customer_interactions'
        AND policyname = 'customer_interactions_admin_select' AND cmd = 'SELECT' AND roles = '{authenticated}') IS DISTINCT FROM 'e7453a4409b384707505793a5b308792' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: customer_interactions_admin_select is not the this file''s rule';
  END IF;
  IF pg_temp.office_calls_unbilled_fingerprint('public._deliveries_all_returned_unbilled_20270416()') IS DISTINCT FROM '286442236308eca7c6f1c7a1132f8d7b' THEN
    RAISE EXCEPTION 'OFFICE_CALLS_UNBILLED_POSTFLIGHT: _deliveries_all_returned_unbilled_20270416 is not the this file''s definition';
  END IF;
END $postflight$;
