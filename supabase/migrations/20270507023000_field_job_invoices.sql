-- Field job billing, PR 2: make a job's invoices, and send an unposted set back.
-- Contract: docs/plans/field-application/CONTRACT-field-billing.md. Screens come later; nothing can be billed until the start date is set.
--
--   1. field_job_billings: one row per time a job is billed (what was billed, and to whom). No login reads or writes it.
--   2. field_billing_start_date: one app_settings row, empty here, changed only by set_field_billing_start_date (admin), and
--      never again once a job has been billed.
--   3. invoice_field_job makes one unposted invoice per payer, all or none. It is the only way a tank-stock job is invoiced.
--   4. return_field_job_invoices cancels a whole unposted set and gives the job back. No stock moves in either.
--   5. get_field_job_invoices: the set, whether it can go back, "Usage changed" and "Invoice edited". Read only.
--   6. A spray record filed by a correction on an invoiced job is linked to its invoice like the job's other records.
--   7. A tank-stock job's billed lines are locked: a save of its invoice changes the header only, and is refused when it changes a
--      line, comes from a screen whose copy is no longer the saved one, or gives a date after today; and tank-stock jobs go back
--      through Send back, so "return to scheduling" refuses them. Every other invoice and job: both exactly as before.
--   8. The field application invoice screen's two header saves, for billing details and for spray details, refuse a tank-stock job's
--      invoice (Mason, 2026-12-25): its own page is where it is changed. Every other invoice: both exactly as before.
--   9. The payer lines of a tank-stock job's invoice are written only by the app's own functions (Mason, 2026-12-25).
--
-- PERMISSION CHANGE: the below-cost wall takes an active sales rep's typed reason for the operation invoice_field_job, and for
-- nothing else (Mason, 2026-12-22). Every other route is judged exactly as before. And two activity-feed event types are reserved
-- for the database.
--
-- No money is worked out here: invoices are written from _field_job_billing_answer, the preview's own answer. The cents and
-- printed quantity of one line move from _field_job_bill_basis into _field_job_line_amounts, so "Usage changed" asks the same one.
--
-- ROLLBACK: scripts/smoke/field-job-invoices-reverse.sql, only while no job has been billed. After the first bill, pause instead:
--   REVOKE EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text) FROM authenticated;
-- actor-binding-check: exempt (no public RPC takes an actor; callers are read from auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _field_job_invoices_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
  -- Both rules the activity feed may have here (below) begin so.
  v_feed constant text := 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
    || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
    || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text]))';
BEGIN
  IF (SELECT transaction_id FROM _field_job_invoices_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regclass('public.field_job_billings') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: this migration was already applied';
  END IF;
  IF to_regprocedure('public._field_job_bill_basis(uuid)') IS NULL OR to_regprocedure('public._field_job_billing_answer(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: apply 20270505030000 (field billing before invoices) first';
  END IF;
  IF to_regprocedure('public._field_app_invoice_gl_lb(numeric,text,text)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: apply 20270427160000 (field invoice money batch) first';
  END IF;
  -- The bodies replaced below must be the reviewed ones, each with one overload.
  SELECT string_agg(pin.fn, ', ' ORDER BY pin.fn) INTO v_names
    FROM (VALUES
      ('_field_job_bill_basis', 'public._field_job_bill_basis(uuid)', 'd65c6b606909e6c3b2bb7bbcc854459b'),
      ('_enforce_below_cost_line', 'public._enforce_below_cost_line()', 'edb02d3d924a28a6e3cb3753220919ab'),
      ('_field_job_billing_answer', 'public._field_job_billing_answer(uuid)', '4d357cd01552f90ceb002dc12ec704b8'),
      ('preview_field_job_invoices', 'public.preview_field_job_invoices(uuid)', '4e2e756e13322d3f05592aaf4f9438c5'),
      ('_save_invoice_lineage_unaware_impl_20260827', 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', '583101c1540c5f4964c4aa0038595f99'),
      ('_transfer_invoice_to_job_replay_impl_20261015', 'public._transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text)', '7394bd0343c19e98bf746576a56bf6e4'),
      ('_update_field_app_invoice_billing_replay_impl_20261015', 'public._update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb)', 'a28f8cb180a037f2468c749345c1b784'),
      ('_update_field_app_applied_info_replay_impl_20261015', 'public._update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time,text,numeric,numeric,text,numeric,time,text,boolean,boolean,numeric,boolean)', 'e6d5f41411e96cd4453d2209c846645d')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: a replaced function is not the reviewed body: %', v_names;
  END IF;
  -- The operation list widened below must be the reviewed one: a value added meanwhile would be lost.
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
       WHERE c.conrelid = 'public.below_cost_approvals'::regclass AND c.conname = 'below_cost_approvals_operation_check')
     IS DISTINCT FROM 'CHECK ((operation = ANY (ARRAY[''create_direct_order''::text, ''create_rush_order''::text, ''bulk_import_order''::text, '
       || '''update_order_items''::text, ''price_order''::text, ''save_invoice''::text, ''save_quote''::text, ''convert_quote_to_order''::text, '
       || '''draw_down_quote''::text, ''restore_quote_version''::text, ''duplicate_quote''::text, ''create_invoice_from_blend_ticket''::text, '
       || '''field_app_grower_share''::text])))' THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: the below-cost operation list is not the reviewed one';
  END IF;
  -- The feed's one insert rule, re-written below with two more reserved kinds, must be 20270430110100's, or 20270502120000's (PR 4472),
  -- which reserves one kind more. Section 13 keeps that kind and notes which of the two it found, for the undo.
  -- Every policy that covers an insert is read, so a second one, or one with no check, is refused too.
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
       IN (v_feed || ')', v_feed || ' AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ''fieldappsplitdraftcancelled''::text))') IS NOT TRUE
     OR (SELECT obj_description(oid, 'pg_policy') FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: the activity feed''s insert rule is not the reviewed one';
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_settings WHERE setting_key = 'field_billing_start_date') THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: field_billing_start_date already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.jobs WHERE stock_path = 'batch' AND (status = 'invoiced' OR invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_PREFLIGHT: a tank-stock job is already invoiced; nothing could have invoiced it';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. What was billed. One row per time a job is billed. It never changes, but for one closing note: that the set was sent back.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE public.field_job_billings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  -- The set. Its invoices carry this id when there is more than one, as Create Invoice does; one invoice alone has no group.
  invoice_group_id uuid NOT NULL UNIQUE,
  invoice_ids uuid[] NOT NULL CHECK (cardinality(invoice_ids) > 0 AND array_position(invoice_ids, NULL) IS NULL),
  first_spray_day date NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  -- products (quantity, how it was billed, price and its source), service rate, passes with their split version, each payer's
  -- fields and lines, and each invoice's lines as written, each with its cost, for the line lock. No function returns this column.
  basis jsonb NOT NULL,
  below_cost_reason text CHECK (below_cost_reason ~ '[[:alnum:]]' AND char_length(below_cost_reason) <= 500),
  billed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  billed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  request_fingerprint text NOT NULL,
  returned_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  returned_at timestamptz,
  return_reason text CHECK (return_reason ~ '[[:alnum:]]' AND char_length(return_reason) <= 500),
  return_key text UNIQUE CHECK (btrim(return_key) <> ''),
  return_fingerprint text,
  return_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_job_billings_return_whole CHECK (
    num_nulls(returned_by, returned_at, return_reason, return_key, return_fingerprint, return_result) IN (0, 6))
);
CREATE INDEX field_job_billings_job_idx ON public.field_job_billings(job_id, billed_at DESC);
COMMENT ON TABLE public.field_job_billings IS
  'One row per time a field job is billed: the set, what each payer was billed and why, and when it was sent back. Written only by invoice_field_job and return_field_job_invoices; read only through get_field_job_invoices.';

ALTER TABLE public.field_job_billings ENABLE ROW LEVEL SECURITY;
-- No API role has any grant on this table; this policy is what would apply if a later change ever granted SELECT.
CREATE POLICY field_job_billings_admin_select ON public.field_job_billings
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));
REVOKE ALL ON TABLE public.field_job_billings FROM PUBLIC, anon, authenticated, service_role;
-- Default privileges also give new tables to other roles (a reporting login on production): take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.field_job_billings'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.field_job_billings FROM %s', v_role);
  END LOOP;
END
$strip_grants$;

CREATE FUNCTION public._field_job_billings_final()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_note text[] := ARRAY['returned_by','returned_at','return_reason','return_key','return_fingerprint','return_result','updated_at'];
BEGIN
  IF TG_OP = 'DELETE' OR OLD.returned_at IS NOT NULL OR NEW.returned_at IS NULL OR to_jsonb(NEW) - v_note IS DISTINCT FROM to_jsonb(OLD) - v_note THEN
    RAISE EXCEPTION 'FIELD_BILLING_RECORD_FINAL: a billing record is kept as made; it only gains the note that its set was sent back.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_billings_final() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_job_billings_final BEFORE UPDATE OR DELETE ON public.field_job_billings
  FOR EACH ROW EXECUTE FUNCTION public._field_job_billings_final();
CREATE TRIGGER set_field_job_billings_updated_at BEFORE UPDATE ON public.field_job_billings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The start date (R10). Empty until an admin sets it, and fixed once a job has been billed.
-- ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.app_settings(setting_key, setting_value, description)
VALUES ('field_billing_start_date', '', 'First spray day CRX bills field jobs from (YYYY-MM-DD). Empty: no field job can be invoiced. Changed only by set_field_billing_start_date.');

-- Admins can write app_settings directly, so the row guards itself.
CREATE FUNCTION public._field_billing_start_date_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_key constant text := 'field_billing_start_date';
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.setting_key IS DISTINCT FROM v_key) OR (TG_OP = 'DELETE' AND OLD.setting_key IS DISTINCT FROM v_key)
     OR (TG_OP = 'UPDATE' AND ((OLD.setting_key IS DISTINCT FROM v_key AND NEW.setting_key IS DISTINCT FROM v_key)
       -- The whole row: who set it, when (the setter checks the admin's screen against that) and what it says, not only the date.
       OR NEW IS NOT DISTINCT FROM OLD)) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP <> 'UPDATE' OR OLD.setting_key IS DISTINCT FROM NEW.setting_key
     OR current_setting('crx.field_billing_start_date', true) IS DISTINCT FROM 'set' THEN
    RAISE EXCEPTION 'FIELD_BILLING_START_DATE_GUARDED: the field billing start date is changed only by its own admin action, and never removed.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_job_billings) THEN
    RAISE EXCEPTION 'FIELD_BILLING_START_DATE_LOCKED: a field job has been billed, so the start date can no longer change.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_billing_start_date_guard() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_billing_start_date_guard BEFORE INSERT OR UPDATE OR DELETE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public._field_billing_start_date_guard();

-- Anything that is not a plain date reads as no date, so nothing can be billed.
CREATE FUNCTION public._field_billing_start_date()
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN s.setting_value ~ '^\d{4}-\d{2}-\d{2}$' THEN s.setting_value::date END
    FROM public.app_settings s WHERE s.setting_key = 'field_billing_start_date'
$function$;
REVOKE ALL ON FUNCTION public._field_billing_start_date() FROM PUBLIC, anon, authenticated, service_role;

-- p_shown_updated_at is app_settings.updated_at of the row as the admin's screen read it. A change since then, also one that put
-- the same date back, refuses this one: a late retry never undoes a newer decision, so the action needs no record of its own.
CREATE FUNCTION public.set_field_billing_start_date(p_start_date date, p_shown_updated_at timestamptz, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_before date;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before setting the start date.'; END IF;
  -- Every check after a lock must see what was saved while waiting for it; only READ COMMITTED does. Every app call runs so.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF NOT isfinite(p_start_date) OR p_start_date NOT BETWEEN '2020-01-01' AND '2099-12-31' THEN
    RAISE EXCEPTION 'FIELD_BILLING_START_DATE_INVALID: Enter a real date, or none.';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role = 'admin') THEN
    RAISE EXCEPTION 'FIELD_BILLING_ADMIN_ONLY: Only an admin can set the field billing start date.';
  END IF;
  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'start_date', p_start_date, 'shown', p_shown_updated_at));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_field_billing_start_date', v_actor, v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The first bill holds this row, so a change and the first bill run one after the other.
  PERFORM 1 FROM public.app_settings WHERE setting_key = 'field_billing_start_date' FOR UPDATE;
  IF p_shown_updated_at IS NULL OR p_shown_updated_at IS DISTINCT FROM (SELECT s.updated_at FROM public.app_settings s WHERE s.setting_key = 'field_billing_start_date') THEN
    RAISE EXCEPTION 'FIELD_BILLING_START_DATE_CHANGED: The start date was changed since you opened this. Look at it again before you change it.';
  END IF;
  v_before := public._field_billing_start_date();
  IF v_before IS DISTINCT FROM p_start_date THEN
    PERFORM set_config('crx.field_billing_start_date', 'set', true);
    UPDATE public.app_settings SET setting_value = COALESCE(to_char(p_start_date, 'YYYY-MM-DD'), ''), updated_by = v_actor, updated_at = now()
     WHERE setting_key = 'field_billing_start_date';
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_BILLING_START_DATE_INVALID: The start date setting is missing.'; END IF;
    PERFORM set_config('crx.field_billing_start_date', '', true);
    INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type)
    VALUES ('field_billing_start_date_set', 'Field billing start date changed from ' || COALESCE(v_before::text, 'none') || ' to ' || COALESCE(p_start_date::text, 'none'),
      v_actor, 'setting');
  END IF;
  v_result := jsonb_build_object('success', true, 'start_date', p_start_date);
  PERFORM public.save_idempotency(p_idempotency_key, 'set_field_billing_start_date', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_field_billing_start_date', v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. The below-cost wall: 20270501100000's body with one condition added to its admin check, and the operation's name.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE public.below_cost_approvals DROP CONSTRAINT below_cost_approvals_operation_check;
ALTER TABLE public.below_cost_approvals ADD CONSTRAINT below_cost_approvals_operation_check CHECK (operation IN (
  'create_direct_order','create_rush_order','bulk_import_order','update_order_items','price_order','save_invoice','save_quote',
  'convert_quote_to_order','draw_down_quote','restore_quote_version','duplicate_quote','create_invoice_from_blend_ticket',
  'field_app_grower_share','invoice_field_job'));

CREATE OR REPLACE FUNCTION public._enforce_below_cost_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_operation text := current_setting('app.crx_below_cost_operation', true);
  v_reason text := NULLIF(btrim(current_setting('app.crx_below_cost_reason', true)), '');
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_product_name text;
  v_cost numeric;
  v_cost_cents bigint;
  v_price_cents bigint;
  v_quantity numeric;
  v_entity_type text;
  v_entity_id uuid;
  v_line_id uuid;
  v_product_id uuid;
  v_is_application_fee boolean;
  v_detail jsonb;
  v_grower_share boolean := false;
  v_pending jsonb;
  v_pending_key text;
  v_carried jsonb;
  v_shortfall_cents bigint;
  v_shown text;
  v_kept_cents bigint;
  v_no_cost boolean := false;
BEGIN
  -- #2617 (Mason, 2026-11-26: "Yes, refuse if changed"): a reason ending in [shown:<32 hex>] was typed for the list
  -- with that fingerprint. The marker is not part of the reason; the lines it covers are checked at commit.
  v_shown := substring(v_reason FROM '\[shown:([0-9a-f]{32})\][[:space:]]*$');
  IF v_shown IS NOT NULL THEN
    v_reason := NULLIF(btrim(regexp_replace(v_reason, '[[:space:]]*\[shown:[0-9a-f]{32}\][[:space:]]*$', '')), '');
  END IF;

  -- Pricing audit fix 1: a noted row keeps its note until it is judged at or above cost (forgotten at that RETURN
  -- below) or noted again (replaced). An exempt write (bookkeeping, a quantity cut, a restore) returns early and keeps
  -- it, so the save still asks. A row whose id changes (save_invoice restoring a kept line's saved id, #13) takes its
  -- note to the new id; an invoice product line's note takes the new quantity and its shortfall. A carried order or
  -- quote line exempted with less quantity keeps its old, larger shortfall: the prompt can only overstate.
  IF TG_OP = 'UPDATE' AND NEW.id IS DISTINCT FROM OLD.id
     AND COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
    v_pending := current_setting('app.crx_below_cost_pending', true)::jsonb;
    v_carried := v_pending -> 'lines' -> (TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, ''));
    IF v_carried IS NOT NULL THEN
      v_pending := v_pending #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, '')];
      v_carried := v_carried || jsonb_build_object('line_id', NEW.id);
      -- Nested so NEW's invoice columns are read only on an invoice_items row.
      IF TG_TABLE_NAME = 'invoice_items' THEN
        IF v_carried ->> 'per' = 'unit' THEN
          v_carried := v_carried || jsonb_build_object('quantity', COALESCE(NEW.quantity, 0),
            'line_shortfall_cents', round(((v_carried ->> 'locked_unit_cost_cents')::numeric
              - (v_carried ->> 'unit_price_cents')::numeric) * COALESCE(NEW.quantity, 0))::bigint);
        END IF;
      END IF;
      v_pending := jsonb_set(v_pending, ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')], v_carried);
      PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    END IF;
    v_pending := NULL;
    v_carried := NULL;
  END IF;

  -- KI-156 (Mason, 2026-11-15: "Admins and reps"): _save_field_app_invoice_impl_20260714 declares
  -- 'field_app_grower_share' around its $0 "included in grower share" line only. That line is not a
  -- below-cost sale; it is judged at the refusal below. For every other check this context counts as none.
  -- No-cost items (Mason 2026-12-21, M1-M5): a marked product's line is sold at exactly $0 (until commission
  -- excludes these lines, so it can never earn commission) and always records a $0 cost, on every write this
  -- trigger sees (its column list), including the exempt and early-return paths below. The cost read under
  -- FOR SHARE further down re-checks the price, so a line racing the mark cannot slip through. Nested per table
  -- so NEW's columns are read only on the table that has them.
  IF (to_jsonb(NEW) ->> 'product_id') IS NOT NULL
     AND public._is_no_cost_item((to_jsonb(NEW) ->> 'product_id')::uuid) THEN
    IF TG_TABLE_NAME = 'quote_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.price_override, 0) <> 0
         OR COALESCE(NEW.price_per_acre, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      IF NEW.cost_at_quote_cents IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
      END IF;
      NEW.current_cost := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'order_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_per_unit := 0;
      NEW.cost_at_time_cents := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'invoice_items' THEN
      IF COALESCE(NEW.unit_price_cents, 0) <> 0 OR COALESCE(NEW.extended_cents, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_cents := 0;
    END IF;
  END IF;

  IF v_operation = 'field_app_grower_share' THEN
    v_grower_share := TG_TABLE_NAME = 'invoice_items' AND TG_OP = 'INSERT';
    v_operation := NULL;
  END IF;

  IF TG_TABLE_NAME = 'order_items' THEN
    -- Delivery completion and cancellation update fulfillment counters on an
    -- already-approved sale. They do not make a new pricing decision. Let
    -- context-free bookkeeping (and exposure-reducing quantity corrections)
    -- proceed, while a product/price change or quantity increase still reaches
    -- the fail-closed approval wall below.
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    -- Rush orders intentionally carry zero prices until price_order. They are
    -- not sales decisions yet, so defer the wall to the pricing RPC.
    IF NEW.pricing_pending = true AND NEW.price_per_unit = 0 THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'order';
    v_entity_id := NEW.order_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := NEW.total_units_needed;
    -- A1 (Mason, 2026-11-25: "An edit never re-costs a line, including the edited line. Only a new product line or a
    -- product swap takes today's cost."): an order edit that keeps a line's product keeps the cost the line was booked
    -- at, whatever the caller sent. That kept cost is the line's cost below (stored and judged, Taha 2026-11-30 Q1), so
    -- today's cost is not needed for it. Taha, 2026-12-01 (Q-B): a line with no dollar cost (0) but a valid cents
    -- snapshot keeps the snapshot, unless it is a rush line still waiting for a price (priced at today's cost, Q2).
    -- Any other missing, zero or fractional cost (old data) leaves v_kept_cents NULL: today's cost, as before. A new
    -- line, a swap, a new order, an import and price_order (Q2) take today's cost too.
    -- Desk #2805: a rush line still waiting for a price keeps no cost at all (a $0 pending line can carry a caller-written
    -- cost the stamp below never judged); it takes today's cost when it is priced (Q2).
    IF v_operation = 'update_order_items'
       AND TG_OP = 'UPDATE'
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NOT COALESCE(OLD.pricing_pending, false) THEN
      IF OLD.cost_per_unit > 0
         AND OLD.cost_per_unit < 'Infinity'::numeric
         AND OLD.cost_per_unit = round(OLD.cost_per_unit, 2) THEN
        v_kept_cents := round(OLD.cost_per_unit * 100)::bigint;
      ELSIF COALESCE(OLD.cost_per_unit, 0) = 0
            AND OLD.cost_at_time_cents > 0 THEN
        v_kept_cents := OLD.cost_at_time_cents;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'invoice_items' THEN
    -- complete_delivery can materialize an invoice line from an already-made
    -- order pricing decision. Permit only an exact, exposure-bounded descendant
    -- of that governed order line; a caller cannot use this hatch to substitute
    -- another Product, price, cost snapshot, or larger quantity. Browser roles
    -- also have no direct INSERT privilege on invoice_items.
    -- save_invoice rebuilds a draft's lines; an order-linked line it writes back
    -- unchanged is the same descendant and is judged the same way (#13), not
    -- against today's product cost. A draft line repriced above its order price
    -- (checked against cost when it was repriced) keeps that higher price: it
    -- is less exposed below cost than the order decision it descends from.
    IF TG_OP = 'INSERT'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.order_item_id IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM public.order_items oi
         WHERE oi.id = NEW.order_item_id
           AND oi.product_id IS NOT DISTINCT FROM NEW.product_id
           AND (round(oi.price_per_unit * 100)::bigint = NEW.unit_price_cents
                OR (COALESCE(v_operation, '') = 'save_invoice'
                    AND NEW.unit_price_cents > round(oi.price_per_unit * 100)::bigint
                    -- d8/15 (Sol r1): a raise above the order price that is still under the line's cost is judged.
                    -- Final Sol HIGH 1: the line's cost here is the larger of its own and its order line's cents
                    -- snapshot, so an old $0 dollar cost cannot let a price under the real cost through.
                    AND NEW.unit_price_cents >= GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0))))
           AND round(COALESCE(oi.cost_per_unit, 0) * 100)::bigint = NEW.cost_cents
           AND COALESCE(NEW.quantity, 0) >= 0
           AND COALESCE(NEW.quantity, 0) <= COALESCE(oi.total_units_needed, 0)
       ) THEN
      RETURN NEW;
    END IF;
    -- Partial delivery can reduce a draft invoice line and tote-copy updates
    -- bookkeeping only. Neither increases the approved below-cost exposure.
    -- save_invoice restores a rebuilt line's identity the same way (#13).
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.product_id IS NOT NULL
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.order_item_id IS NOT DISTINCT FROM OLD.order_item_id
       AND NEW.unit_price_cents IS NOT DISTINCT FROM OLD.unit_price_cents
       AND NEW.cost_cents IS NOT DISTINCT FROM OLD.cost_cents
       AND COALESCE(NEW.is_application_fee, false)
           IS NOT DISTINCT FROM COALESCE(OLD.is_application_fee, false)
       AND COALESCE(NEW.quantity, 0) <= COALESCE(OLD.quantity, 0) THEN
      RETURN NEW;
    END IF;
    -- d8/15 (Mason, 2026-11-22: "Below-cost still needs an admin"; Taha, 2026-12-01, Q1): an order-linked draft line
    -- that save_invoice writes back as its order line's product is judged against the cost it carries, the line's kept
    -- cost (the rebuild keeps it from the saved line; a caller cannot set it), as an order line is under
    -- update_order_items. That cost is the one stored and logged. Any other invoice line is judged against today's cost,
    -- as before.
    -- Final Sol HIGH 1: that cost is the larger of the line's own and its order line's cents snapshot, so an old $0
    -- dollar cost is judged against the real cost; with neither above zero, today's cost as before.
    IF v_operation = 'save_invoice' AND NEW.order_item_id IS NOT NULL AND NEW.product_id IS NOT NULL THEN
      SELECT NULLIF(GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0)), 0)
        INTO v_kept_cents
        FROM public.order_items oi
       WHERE oi.id = NEW.order_item_id AND oi.product_id IS NOT DISTINCT FROM NEW.product_id;
    END IF;
    v_is_application_fee := COALESCE(NEW.is_application_fee, false);
    IF v_is_application_fee AND NEW.product_id IS NOT NULL THEN
      RAISE EXCEPTION 'APPLICATION_FEE_PRODUCT_INVALID';
    END IF;
    v_entity_type := 'invoice';
    v_entity_id := NEW.invoice_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    IF v_product_id IS NULL THEN
      -- A non-product line has no catalog row to lock, but save_invoice lets a
      -- caller supply cost_cents. Zero-cost fees/miscellaneous charges are not
      -- below cost. Positive-cost lines compare their total stored revenue to
      -- total stored cost and use quantity=1 in the approval audit so neither
      -- an application fee nor a null-product misc line can bypass the wall.
      IF COALESCE(NEW.cost_cents, 0) < 0 THEN
        RAISE EXCEPTION 'INVALID_COST';
      END IF;
      IF NEW.quantity IS NULL
         OR NEW.quantity::text IN ('NaN', 'Infinity', '-Infinity')
         OR NEW.quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QUANTITY';
      END IF;
      IF COALESCE(NEW.cost_cents, 0) = 0 THEN
        -- Pricing audit fix 1: a zero-cost line is not below cost, so forget any earlier note of this row.
        IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
          PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
            #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
        END IF;
        RETURN NEW;
      END IF;
      v_product_name := COALESCE(
        NULLIF(btrim(NEW.description), ''),
        CASE WHEN v_is_application_fee
          THEN 'Application fee'
          ELSE 'Non-product invoice line'
        END
      );
      v_price_cents := COALESCE(
        NEW.extended_cents,
        round(COALESCE(NEW.unit_price_cents, 0) * COALESCE(NEW.quantity, 0))::bigint
      );
      v_cost_cents := CASE
        WHEN v_is_application_fee THEN NEW.cost_cents
        ELSE round(NEW.cost_cents * COALESCE(NEW.quantity, 0))::bigint
      END;
      v_quantity := 1;
    ELSE
      v_price_cents := NEW.unit_price_cents;
      v_quantity := NEW.quantity;
    END IF;
  ELSIF TG_TABLE_NAME = 'quote_items' THEN
    -- save_quote first inserts the client shape and then, in the same
    -- transaction, recomputes every line from the locked Product row. App
    -- roles cannot insert quote_items directly. Defer this private transient
    -- INSERT so the authoritative UPDATE below is the single enforcement and
    -- approval-audit point; any failure there rolls the entire save back.
    IF TG_OP = 'INSERT' AND v_operation = 'save_quote' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'quote';
    v_entity_id := NEW.quote_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := COALESCE(NEW.total_units_needed, 0);
  ELSE
    RAISE EXCEPTION 'BELOW_COST_TRIGGER_TABLE_INVALID';
  END IF;

  IF v_price_cents < 0 THEN RAISE EXCEPTION 'INVALID_PRICE'; END IF;

  IF v_product_id IS NOT NULL THEN
    -- FOR SHARE prevents products.current_cost from changing between the check
    -- and the line write, while allowing unrelated product rows to proceed.
    SELECT p.product_name, p.current_cost, p.no_cost_item
      INTO v_product_name, v_cost, v_no_cost
    FROM public.products p
    WHERE p.id = v_product_id
    FOR SHARE;

    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
    -- Re-checked under the lock: a line that raced the mark past the unlocked read above is still held to $0.
    IF v_no_cost AND v_price_cents <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', v_product_id USING ERRCODE = 'P0001';
    END IF;
    IF v_kept_cents IS NOT NULL THEN
      -- A1: a kept order line keeps its booked cost; today's catalog cost is neither needed nor used. d8/15: so does an
      -- order-linked draft invoice line saved by save_invoice.
      v_cost_cents := v_kept_cents;
    ELSE
      IF v_cost IS NULL
         OR v_cost::text IN ('NaN', 'Infinity', '-Infinity')
         OR v_cost < 0
         OR (v_cost = 0 AND NOT v_no_cost) THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
      END IF;
      IF v_cost <> round(v_cost, 2) THEN
        RAISE EXCEPTION 'COST_BASIS_CENTS_REQUIRED:%', v_product_id;
      END IF;

      v_cost_cents := round(v_cost * 100)::bigint;
    END IF;
  END IF;

  -- update_order_items previously trusted p_items.cost_per_unit, and
  -- price_order previously reused an older snapshot. Both must write the same
  -- locked current cost used by this guard, including every dependent amount.
  IF TG_TABLE_NAME = 'order_items'
     AND v_operation IN (
       'create_direct_order', 'bulk_import_order',
       'update_order_items', 'price_order'
     ) THEN
    -- A1: for a kept order line v_cost_cents is its kept cost, so both cost columns keep it (and agree).
    NEW.cost_per_unit := v_cost_cents::numeric / 100;
    NEW.cost_at_time_cents := v_cost_cents;
    -- This trigger sorts after trg_order_items_round_money, so it must preserve
    -- that canonical whole-cent invariant after replacing caller/stale cost.
    NEW.total_price := round(NEW.price_per_unit * NEW.total_units_needed, 2);
    NEW.profit := NEW.total_price
                  - round(NEW.cost_per_unit * NEW.total_units_needed, 2);
    NEW.net_margin := CASE
      WHEN NEW.price_per_unit > 0
        THEN round(((NEW.price_per_unit - NEW.cost_per_unit) / NEW.price_per_unit) * 100, 2)
      ELSE 0
    END;
    -- A1 (Taha, 2026-11-30, Q1): a kept line saved back unchanged (same product, same price, no more quantity, its
    -- booked cost kept) is not re-judged, as an order-linked invoice line saved back unchanged is not (#13). Like the
    -- other exempt writes, it keeps any note of this row. A kept line whose price drops or whose quantity rises is
    -- judged against its kept cost; a line whose missing cost was just filled with today's is judged as before.
    IF v_kept_cents IS NOT NULL
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0) <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF v_price_cents >= v_cost_cents THEN
    -- Pricing audit fix 1: judged at or above cost, so forget any earlier note of this row.
    IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
      PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
        #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
    END IF;
    RETURN NEW;
  END IF;

  -- KI-156: the declared $0 grower-share line (no price, no amount, not a fee, not from an order) saves for an
  -- active admin or sales rep. Nested so NEW's invoice columns are read only on an invoice_items row.
  IF v_grower_share THEN
    IF NEW.unit_price_cents = 0
       AND COALESCE(NEW.extended_cents, 0) = 0
       AND NOT COALESCE(NEW.is_application_fee, false)
       AND NEW.order_item_id IS NULL
       AND (public.is_admin() OR public.is_sales_rep()) THEN
      -- #1990 Sol (Mason, 2026-11-20: "Reps if price covers cost"): a sales rep's grower-share chemicals must be
      -- paid for by the per-acre price. The save writes this invoice's per-acre lines (no product, acres set, not a
      -- fee) before any $0 line, so these sums are the whole invoice's by its last $0 line. Earlier $0 lines are
      -- counted from their approval rows whose line still exists (a re-save deletes the old lines). An admin may
      -- save it uncovered, as before. The message never states a cost (cost is admin-only, 2026-10-15).
      -- Mason, 2026-11-21 (#2068 Sol round 3, chose "Add a cushion"): each $0 line's cost is counted as it is
      -- booked (rounded per line, as the invoice records it) plus 51 cents. The save already refuses a line whose
      -- booked cost differs from its exact cost by more than 50 cents (20270129171000), so the per-acre total then
      -- covers the chemicals' exact cost however the lines are split or rounded.
      IF NOT public.is_admin()
         AND (SELECT COALESCE(sum(a.total_shortfall_cents + 51), 0)
                FROM public.below_cost_approvals a
               WHERE a.operation = 'field_app_grower_share'
                 AND a.entity_type = 'invoice'
                 AND a.entity_id = NEW.invoice_id
                 AND EXISTS (SELECT 1 FROM public.invoice_items ii
                              WHERE ii.id = a.line_id AND ii.invoice_id = NEW.invoice_id))
             + round((v_cost_cents - v_price_cents) * v_quantity)::bigint + 51
           > (SELECT COALESCE(sum(ii.extended_cents), 0)
                FROM public.invoice_items ii
               WHERE ii.invoice_id = NEW.invoice_id
                 AND ii.product_id IS NULL
                 AND ii.acres IS NOT NULL
                 AND NOT COALESCE(ii.is_application_fee, false)
                 AND ii.order_item_id IS NULL) THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = 'FIELD_APP_GROWER_SHARE_BELOW_COST: the grower''s per-acre price on this invoice does not cover the cost of the chemicals included in it, with a small allowance for rounding. Raise the per-acre price, bill the chemicals on their own lines, or ask an admin to save this invoice.';
      END IF;
      -- Mason, 2026-11-16 ("Yes, record it"): log who approved this $0 line, in this transaction.
      INSERT INTO public.below_cost_approvals (
        operation, entity_type, entity_id, line_id, product_id, actor_user_id,
        reason, unit_price_cents, locked_unit_cost_cents, quantity,
        total_shortfall_cents
      ) VALUES (
        'field_app_grower_share', v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
        'Included in the grower''s per-acre price', v_price_cents, v_cost_cents, v_quantity,
        round((v_cost_cents - v_price_cents) * v_quantity)::bigint
      );
      RETURN NEW;
    END IF;
  END IF;

  -- Cost is admin-only (Mason, 2026-10-15). Look the caller up BEFORE the
  -- refusal detail is built: the detail travels back to the browser in the
  -- error message, so it may carry the locked cost only for an active admin.
  -- Without this, a sales rep could type a one-cent price and read the exact
  -- product cost out of BELOW_COST_ADMIN_REQUIRED.
  SELECT p.role INTO v_actor_role
  FROM public.profiles p
  WHERE p.id = v_actor
    AND p.is_active = true;

  v_detail := jsonb_build_object(
    'operation', v_operation,
    'entity_type', v_entity_type,
    'entity_id', v_entity_id,
    'line_id', v_line_id,
    'product_id', v_product_id,
    'product_name', v_product_name,
    'unit_price_cents', v_price_cents,
    'locked_unit_cost_cents', v_cost_cents
  );
  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    v_detail := v_detail - 'locked_unit_cost_cents';
  END IF;

  -- There are many owner-run RPCs and triggers that can write these shared line
  -- tables. A missing context may proceed above cost, but it can never create a
  -- below-cost sale. Known customer-facing paths declare context through thin
  -- wrappers below; any missed future path fails closed here automatically.
  IF v_operation IS NULL OR v_operation = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_CONTEXT_REQUIRED:' || v_detail::text;
  END IF;

  -- Field job billing (Mason, 2026-12-22): a new line written by invoice_field_job also takes an active sales rep's plain typed
  -- reason. Every other operation, table and write is judged as before, and an admin's path below is unchanged.
  IF v_actor_role IS DISTINCT FROM 'admin'
     AND NOT (v_operation = 'invoice_field_job' AND TG_TABLE_NAME = 'invoice_items' AND TG_OP = 'INSERT'
              AND COALESCE(v_actor_role, '') = 'sales_rep' AND v_reason IS NOT NULL AND v_shown IS NULL) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_ADMIN_REQUIRED:' || v_detail::text;
  END IF;
  -- #2617: a reason with a [shown:] marker notes the line like a missing reason does (plus approved_shown, the reason
  -- and the approver) and logs nothing yet: at commit, _raise_below_cost_reason_list compares the surviving lines with
  -- what the prompt showed and logs their approvals only if they match. A reason without a marker (the screen deployed
  -- before #2617) notes nothing and logs the approval here, as before.
  IF v_reason IS NULL OR v_shown IS NOT NULL THEN
    -- Pricing audit fix 1 (Mason, 2026-11-25): instead of stopping at this first line, note it and
    -- let the save write on. _raise_below_cost_reason_list (a deferred trigger) then refuses the
    -- save ONCE, after the RPC returns, listing every below-cost line it wrote; the whole save rolls
    -- back as before. Only an active admin reaches this branch, so the noted detail may carry cost.
    -- A line written twice in one save is noted once, with its latest values (this note replaces the
    -- earlier one). The shortfall is the approval log's formula; a missing quantity counts as 0.
    v_shortfall_cents := round((v_cost_cents - v_price_cents) * COALESCE(v_quantity, 0))::bigint;
    v_pending := COALESCE(
      NULLIF(current_setting('app.crx_below_cost_pending', true), '')::jsonb,
      '{"seq": 0, "lines": {}}'::jsonb);
    v_pending_key := TG_TABLE_NAME || ':' || COALESCE(v_line_id::text, '');
    v_pending := jsonb_set(v_pending, ARRAY['lines', v_pending_key], v_detail || jsonb_build_object(
      'quantity', COALESCE(v_quantity, 0),
      'line_shortfall_cents', v_shortfall_cents,
      'per', CASE WHEN TG_TABLE_NAME = 'invoice_items' AND v_product_id IS NULL THEN 'line' ELSE 'unit' END,
      'order_item_id', to_jsonb(NEW) -> 'order_item_id',
      'approved_shown', CASE WHEN v_reason IS NULL THEN NULL ELSE v_shown END,
      'approved_reason', left(v_reason, 1000),
      'approved_by', v_actor,
      'seq', (v_pending ->> 'seq')::bigint));
    v_pending := jsonb_set(v_pending, '{seq}', to_jsonb((v_pending ->> 'seq')::bigint + 1));
    PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    -- #2617: a marked approval is logged at commit, for the lines that survive the save, only if they match.
    RETURN NEW;
  END IF;

  INSERT INTO public.below_cost_approvals (
    operation, entity_type, entity_id, line_id, product_id, actor_user_id,
    reason, unit_price_cents, locked_unit_cost_cents, quantity,
    total_shortfall_cents
  ) VALUES (
    v_operation, v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
    left(v_reason, 1000), v_price_cents, v_cost_cents, v_quantity,
    round((v_cost_cents - v_price_cents) * v_quantity)::bigint
  );

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._enforce_below_cost_line() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. One line's cents and printed quantity (R4, R7), in one place. _field_job_bill_basis is 20270505030000's body asking it.
-- ---------------------------------------------------------------------------------------------------------------
-- R7: the rate prints only when the product was billed as planned, and only when the recipe gives it one rate.
CREATE FUNCTION public._field_job_printed_rate(p_job_id uuid, p_product_id uuid, p_customer_supplied boolean, p_billed_as text)
RETURNS TABLE(rate_per_acre numeric, rate_unit text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT max(jc.rate_per_acre), max(COALESCE(NULLIF(btrim(jc.rate_unit), ''), NULLIF(btrim(jc.unit), '')))
    FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.product_id = p_product_id AND COALESCE(jc.customer_supplied, false) = p_customer_supplied
  HAVING count(*) = 1 AND p_billed_as = 'planned'
$function$;
REVOKE ALL ON FUNCTION public._field_job_printed_rate(uuid,uuid,boolean,text) FROM PUBLIC, anon, authenticated, service_role;

-- cents: the exact quantity x price, read at a millionth of a cent and rounded once. units: ten-thousandths, the quantity as billed; a customer-supplied amount too small
-- to print is one. NULL when too large to be real, or for an invoice line, which holds 8 digits before the point in its quantity, its GL/LB
-- equivalent (of the quantity as billed) and its rate: the job is then not complete and is never billed. The preview, the bill and "Usage
-- changed" all ask here.
CREATE FUNCTION public._field_job_line_amounts(p_job_id uuid, p_product_id uuid, p_customer_supplied boolean, p_unit text, p_billed_as text, p_quantity numeric, p_price_cents bigint)
RETURNS TABLE(cents bigint, units bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN p_quantity * p_price_cents < 1e15 AND round(p_quantity, 4) < 1e8 THEN round(round(p_quantity * p_price_cents, 6))::bigint END,
         CASE WHEN u.units < 1e12
               AND NOT EXISTS (SELECT 1 FROM public.products p, public._field_app_invoice_gl_lb(round(u.units / 10000.0, 4), p_unit, p.product_form::text) g
                                WHERE p.id = p_product_id AND g.converted_value >= 1e8)
               AND NOT EXISTS (SELECT 1 FROM public._field_job_printed_rate(p_job_id, p_product_id, p_customer_supplied, p_billed_as) r WHERE round(r.rate_per_acre, 4) >= 1e8)
           THEN u.units::bigint END
    FROM (SELECT CASE WHEN p_quantity IS NOT NULL THEN GREATEST(CASE WHEN p_customer_supplied THEN 1 ELSE 0 END, round(round(p_quantity, 8) * 10000)) END AS units) u
$function$;
REVOKE ALL ON FUNCTION public._field_job_line_amounts(uuid,uuid,boolean,text,text,numeric,bigint) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_job_bill_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), passes AS MATERIALIZED (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS MATERIALIZED (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, a.cents, a.units
      FROM u CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, u.product_id, u.cs, u.unit, u.billed_as, u.qty, u.price) a WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false,
           a.cents, a.units
      FROM svc CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, NULL, false, 'ac', 'sprayed', svc.acres, svc.rate_cents) a WHERE svc.billed AND svc.acres > 0
  )
  SELECT jsonb_build_object('customer_id', j.customer_id,
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM lines l), '[]'::jsonb),
    'passes', COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM passes p), '[]'::jsonb),
    'segs', COALESCE((SELECT jsonb_agg(to_jsonb(g)) FROM segs g), '[]'::jsonb),
    'tank_acres', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM tank_acres t), '[]'::jsonb),
    'used', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g)) t), '[]'::jsonb),
    'pay', COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM public._field_job_payer_options(p_job_id) o), '[]'::jsonb))
    FROM j
$function$;
REVOKE ALL ON FUNCTION public._field_job_bill_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- R7: a field is on a payer's bill exactly when they have a share of it, however small, that something billed to them was worked out from:
-- an application share for a service line; a product share for a product line, where its tanks were put on if it was shared by tank. Its
-- acres are their application acres there when the service bills them from it, else their product acres there, and at least 0.0001.
-- Judged on the exact shares; the bill's own acres are rounded already. Drops every other field. A service line's quantity is the payer's
-- own application acres, whoever takes the cents the others' rounding leaves (R5). p_basis: what the bill was worked out from. p_except: lines
-- "Usage changed" cannot compare ([{product_id, customer_supplied}], the service has no product_id); it reads the bill as if without them.
CREATE FUNCTION public._field_job_billed_fields(p_bill jsonb, p_basis jsonb, p_except jsonb DEFAULT '[]')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH pay AS MATERIALIZED (
    SELECT o.* FROM jsonb_to_recordset(p_basis->'pay') AS o(record_field_id uuid, field_id uuid, acres numeric, customer_id uuid,
        product_share numeric, application_share numeric, in_use boolean) WHERE o.in_use
  ), share AS MATERIALIZED (
    SELECT y.customer_id, y.field_id, sum(y.acres * y.product_share) AS product, sum(y.acres * y.application_share) AS application FROM pay y GROUP BY 1, 2
  ), put_on AS MATERIALIZED (
    SELECT DISTINCT y.customer_id, y.field_id, t.product_id, t.customer_supplied AS cs
      FROM jsonb_to_recordset(p_basis->'segs') AS g(record_field_id uuid, load_id uuid)
      JOIN jsonb_to_recordset(p_basis->'used') AS t(load_id uuid, product_id uuid, customer_supplied boolean, used numeric) ON t.load_id = g.load_id AND t.used > 0
      JOIN pay y ON y.record_field_id = g.record_field_id AND y.product_share > 0
  ), payers AS MATERIALIZED (
    SELECT p.n, p.value || jsonb_build_object('lines', COALESCE((SELECT jsonb_agg(CASE WHEN l.value->>'kind' = 'service' AND own.acres > 0
               THEN l.value || jsonb_build_object('quantity', GREATEST(round(own.acres, 4), 0.0001)) ELSE l.value END ORDER BY l.n) FROM jsonb_array_elements(p.value->'lines') WITH ORDINALITY l(value, n)
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_except) x
                                WHERE x->'product_id' = l.value->'product_id' AND x->'customer_supplied' = l.value->'customer_supplied')), '[]'::jsonb)) AS p
      FROM jsonb_array_elements(p_bill->'payers') WITH ORDINALITY p(value, n)
      CROSS JOIN LATERAL (SELECT sum(x.application) AS acres FROM share x WHERE x.customer_id::text = p.value->>'customer_id') own
  ), line AS MATERIALIZED (
    SELECT (p->>'customer_id')::uuid AS customer_id, l->>'kind' AS kind, (l->>'product_id')::uuid AS product_id, (l->>'customer_supplied')::boolean AS cs,
           EXISTS (SELECT 1 FROM jsonb_array_elements(p_bill->'lines') j WHERE j->>'shared_by' = 'tank' AND j->>'kind' = l->>'kind'
                      AND j->>'product_id' = l->>'product_id' AND j->'customer_supplied' = l->'customer_supplied') AS by_tank
      FROM payers CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l
  ), covers AS MATERIALIZED (
    SELECT l.customer_id, l.kind, true AS every, NULL::uuid AS field_id FROM line l WHERE NOT l.by_tank
    UNION SELECT l.customer_id, l.kind, false, o.field_id FROM line l JOIN put_on o ON o.customer_id = l.customer_id AND o.product_id = l.product_id AND o.cs = l.cs WHERE l.by_tank
  )
  SELECT p_bill || jsonb_build_object('payers', COALESCE((
      SELECT jsonb_agg(p.p || jsonb_build_object('fields', COALESCE((
          SELECT jsonb_agg(f.value || jsonb_build_object('acres', CASE WHEN a.application > 0 THEN a.application ELSE a.product END,
              'product_acres', a.product, 'application_acres', a.application) ORDER BY f.n)
            FROM jsonb_array_elements(p.p->'fields') WITH ORDINALITY f(value, n)
            JOIN share x ON x.customer_id::text = p.p->>'customer_id' AND x.field_id::text IS NOT DISTINCT FROM f.value->>'field_id'
            CROSS JOIN LATERAL (SELECT COALESCE(bool_or(c.kind = 'product'), false) AS product, COALESCE(bool_or(c.kind = 'service'), false) AS service
                                  FROM covers c WHERE c.customer_id::text = p.p->>'customer_id' AND (c.every OR c.field_id::text = f.value->>'field_id')) h
            CROSS JOIN LATERAL (SELECT CASE WHEN h.product AND x.product > 0 THEN GREATEST(round(x.product, 4), 0.0001) ELSE 0 END AS product,
                                       CASE WHEN h.service AND x.application > 0 THEN GREATEST(round(x.application, 4), 0.0001) ELSE 0 END AS application) a
           WHERE a.product > 0 OR a.application > 0), '[]'::jsonb)) ORDER BY p.n)
        FROM payers p), '[]'::jsonb))
$function$;
REVOKE ALL ON FUNCTION public._field_job_billed_fields(jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- The preview's answer: 20270505030000's body with each payer's fields as billed, and two additions to the state. The commission split:
-- a job with none of its own is paid on its quote's. And everything else the writer copies onto an invoice. A change in any of it asks
-- for another look.
CREATE OR REPLACE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_basis jsonb; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb; v_unbilled text[];
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_basis := public._field_job_bill_basis(p_job_id);
  v_calc := public._field_job_split_bill(v_basis);
  IF (v_calc->>'complete')::boolean THEN v_calc := public._field_job_billed_fields(v_calc, v_basis); END IF;
  -- A priced line that comes to no cents is on nobody's bill (R5), so when its cost comes to no cents either its
  -- price is not asked about or called below cost. A price nobody has saved (below_cost null) then needs no saving either.
  v_unbilled := ARRAY(SELECT (l->>'kind') || COALESCE(l->>'product_id', '') FROM jsonb_array_elements(v_calc->'lines') l
    WHERE (l->>'unit_price_cents')::bigint > 0 AND (l->>'amount_cents')::bigint = 0
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_calc->'costs') c WHERE c->>'kind' = l->>'kind' AND c->>'product_id' IS NOT DISTINCT FROM l->>'product_id'
        AND COALESCE((c->>'cost_cents')::bigint, CASE WHEN (c->>'no_cost_item')::boolean THEN 0 END) = 0));
  IF v_unbilled <> '{}' THEN
    SELECT v_calc || jsonb_object_agg(x.part, (SELECT jsonb_agg(CASE WHEN (e.value->>'kind') || COALESCE(e.value->>'product_id', '') = ANY (v_unbilled)
        THEN e.value || '{"below_cost": false}' ELSE e.value END ORDER BY e.n) FROM jsonb_array_elements(v_calc->x.part) WITH ORDINALITY e(value, n)))
      INTO v_calc FROM unnest(ARRAY['lines','costs']) AS x(part);
  END IF;
  v_reasons := public._field_job_total_reasons(public._field_job_open_questions(p_job_id), v_calc);

  SELECT v_calc || jsonb_build_object(
    'job_id', v_job.id, 'job_number', v_job.job_number, 'status', v_job.status, 'job_customer_id', v_job.customer_id,
    'first_spray_day', public._field_job_first_spray_day(p_job_id),
    'ready', v_reasons = '[]'::jsonb, 'reasons', v_reasons,
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', pr.product_id, 'product_name', p.product_name,
        'status', pr.status, 'price_cents', pr.price_cents, 'source', pr.source, 'source_quote_number', pr.source_quote_number,
        'pick_why', to_jsonb(pr.pick_why), 'price_day', pr.price_day, 'unit', pr.stock_unit,
        'pick', CASE WHEN pr.pick_id IS NOT NULL THEN jsonb_build_object('id', pr.pick_id, 'reason', pr.pick_reason, 'by', pr.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = pr.picked_by), 'at', pr.picked_at) END,
        'pick_lapsed', pr.pick_lapsed,
        'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('source', o.source, 'quote_id', o.quote_id, 'quote_number', o.quote_number,
              'quote_was_sent', o.quote_was_sent, 'listed_cents', o.listed_cents, 'listed_unit', o.listed_unit, 'price_cents', o.price_cents)
              ORDER BY o.source, o.quote_number, o.listed_cents, o.listed_unit)
            FROM public._field_job_price_options(p_job_id) o WHERE o.product_id = pr.product_id), '[]'::jsonb))
        ORDER BY p.product_name, pr.product_id)
      FROM public._field_job_prices(p_job_id) pr JOIN public.products p ON p.id = pr.product_id), '[]'::jsonb),
    'service', (SELECT jsonb_build_object('service_id', s.service_id, 'name', s.service_name, 'billed', s.billed, 'acres', s.acres,
        'stored_rate_cents', s.stored_cents, 'rate_cents', s.rate_cents, 'source', s.source,
        'pick', CASE WHEN s.pick_id IS NOT NULL THEN jsonb_build_object('id', s.pick_id, 'reason', s.pick_reason, 'by', s.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = s.picked_by), 'at', s.picked_at) END,
        'pick_lapsed', s.pick_lapsed) FROM public._field_job_service_rate(p_job_id) s WHERE s.service_id IS NOT NULL),
    -- Fields whose saved job split differs from Field Setup, with each payer's dollars both ways, and any split pick, in use or lapsed.
    'splits', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', k.field_id, 'field_name', fl.field_name,
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs,
        'can_use_job_split', k.usable AND k.differs AND v_job.status = 'completed' AND v_job.invoice_id IS NULL,
        'pick', CASE WHEN k.pick_id IS NOT NULL THEN jsonb_build_object('id', k.pick_id, 'reason', k.pick_reason, 'by', k.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = k.picked_by), 'at', k.picked_at) END,
        'pick_lapsed', k.pick_lapsed,
        'job_split', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'name', c.farm_name, 'percent', s.split_pct)
              ORDER BY c.farm_name, s.customer_id) FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id
             WHERE s.job_id = p_job_id AND s.field_id = k.field_id), '[]'::jsonb),
        'field_setup', COALESCE((SELECT jsonb_agg(jsonb_build_object('spray_day', s.spray_day, 'customer_id', s.customer_id, 'name', c.farm_name,
              'product_percent', round(s.product_share * 100, 6), 'application_percent', round(s.application_share * 100, 6), 'source', s.source)
              ORDER BY s.spray_day, c.farm_name, s.customer_id, s.source, s.product_share, s.application_share)
            FROM (SELECT DISTINCT y.spray_day, y.customer_id, y.product_share, y.application_share, y.source
                    FROM public._field_job_setup_payers(p_job_id) y WHERE y.field_id = k.field_id) s
            JOIN public.customers c ON c.id = s.customer_id), '[]'::jsonb),
        'payer_totals', (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name', 'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(v_calc->'payers') e),
        'payer_totals_other', CASE WHEN k.usable THEN (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name',
              'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(public._field_job_split_bill(v_basis, k.field_id)->'payers') e) END)
        ORDER BY fl.field_name, k.field_id)
      FROM public._field_job_split_picks(p_job_id) k JOIN public.fields fl ON fl.id = k.field_id
     WHERE k.differs OR k.picked OR k.pick_lapsed), '[]'::jsonb)
  ) INTO v_answer;

  -- No cost goes into the fingerprint, only a mark that moves when one changes: a rep who holds the rest of the answer
  -- could otherwise work the cost out from it.
  SELECT jsonb_build_object(
    'job', jsonb_build_object('customer', v_job.customer_id, 'commission', COALESCE(v_job.commission_split,
        (SELECT q.commission_split FROM public.quotes q WHERE q.id = v_job.quote_id)), 'service', v_job.application_service_id,
      'bills', v_job.application_service_bills_customer,
      'service_version', (SELECT s.updated_at FROM public.application_services s WHERE s.id = v_job.application_service_id)),
    'passes', (SELECT jsonb_agg(jsonb_build_array(r.id, r.entry_version, COALESCE(r.spray_date, r.application_date), f.id, f.field_id, f.applied_acres,
          (SELECT jsonb_agg(jsonb_build_array(s.load_id, s.applied_acres) ORDER BY s.load_id, s.applied_acres)
             FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id)) ORDER BY r.id, f.id)
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
       WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0),
    'tanks', (SELECT jsonb_agg(jsonb_build_array(l.id, l.current_revision_id, l.finished_gallons, l.carried_in_gallons, l.leftover_gallons,
          l.leftover_disposition, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.product_id, t.customer_supplied) FROM public._field_job_tank_used(ARRAY[l.id]) t),
          (SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
             JOIN public.job_applied_records r ON r.id = f.application_record_id
            WHERE s.load_id = l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0)) ORDER BY l.id)
        FROM public.field_loads l WHERE l.id IN (SELECT lj.load_id FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id)),
    -- Tanks carried into those, up the chain: any fix to one refuses an old screen too.
    'carried', (WITH RECURSIVE chain(load_id, depth) AS (
        SELECT lj.load_id, 0 FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id
        UNION
        SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
         WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
      SELECT jsonb_agg(DISTINCT jsonb_build_array(l.id, l.current_revision_id)) FROM chain JOIN public.field_loads l ON l.id = chain.load_id WHERE chain.depth > 0),
    'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, u.state, u.billable, p.pricing_version, p.inventory_unit)
          ORDER BY u.product_id, u.customer_supplied)
        FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
    'payers', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share,
          c.default_commission_split, c.payment_terms) ORDER BY y.record_field_id, y.customer_id)
        FROM public._field_job_pass_payers(p_job_id) y JOIN public.customers c ON c.id = y.customer_id),
    'field_setup', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share)
          ORDER BY y.record_field_id, y.customer_id) FROM public._field_job_setup_payers(p_job_id) y),
    -- Every pick ever saved: one put back to automatic still moves the state.
    'picks', (SELECT jsonb_agg(c.id ORDER BY c.id) FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id),
    'job_splits', (SELECT jsonb_agg(jsonb_build_array(k.field_id, k.basis, k.picked) ORDER BY k.field_id) FROM public._field_job_split_picks(p_job_id) k),
    -- What invoice_field_job copies onto the invoices besides. Names, lines and payers are in the answer itself.
    'printed', jsonb_build_object('notes', v_job.notes, 'season', v_job.season,
      'applicator', (SELECT f.full_name FROM public.profiles f WHERE f.id = v_job.applicator_id),
      'vehicle', (SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = v_job.vehicle_id),
      'crops', (SELECT jsonb_agg(jsonb_build_array(fl.id, fl.crop_type) ORDER BY fl.id) FROM public.fields fl
                 WHERE fl.id IN (SELECT (f->>'field_id')::uuid FROM jsonb_array_elements(v_calc->'payers') e CROSS JOIN LATERAL jsonb_array_elements(e->'fields') f)),
      'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, p.product_form,
            CASE WHEN public._job_kept_no_epa(p_job_id, u.product_id) THEN '—' ELSE COALESCE(public._job_kept_epa(p_job_id, u.product_id), p.epa_registration) END)
            ORDER BY u.product_id, u.customer_supplied)
          FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
      'rates', (SELECT jsonb_agg(jsonb_build_array(jc.id, jc.product_id, jc.customer_supplied, jc.rate_per_acre, jc.rate_unit, jc.unit) ORDER BY jc.id)
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id))
  ) INTO v_behind;
  RETURN v_answer || jsonb_build_object('state', md5((v_answer - 'costs')::text || v_behind::text));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_answer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The preview: 20270504080000's body, also naming the person looking. The invoices go under whoever makes them, as Create
-- Invoice's do, and posting follows that name; each payer's sales_rep is the customer's own rep. Outside the state: it is the
-- same bill whoever looks. Once the job is billed it says what those invoices say, so then it is only for who may read all of them, as in section 9.
CREATE OR REPLACE FUNCTION public.preview_field_job_invoices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_answer jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to preview a bill.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can preview a bill.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  IF NOT public.is_admin() AND EXISTS (SELECT 1 FROM public.field_job_billings b WHERE b.job_id=p_job_id
      AND EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id) l WHERE l.id=ANY(b.invoice_ids))
      AND EXISTS (SELECT 1 FROM unnest(b.invoice_ids) u(id) LEFT JOIN public.invoices i ON i.id=u.id
        WHERE NOT COALESCE(CASE WHEN i.id IS NULL THEN b.billed_by=v_actor ELSE i.created_by=v_actor OR i.salesman_id=v_actor END,false))) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED: This job is billed. Only an admin, or the rep its invoices are under, can see them.';
  END IF;
  v_answer:=public._field_job_billing_answer(p_job_id);
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN
    v_answer:=v_answer-'costs';
  END IF;
  RETURN v_answer||jsonb_build_object('invoices_under_name',(SELECT p.full_name FROM public.profiles p WHERE p.id=v_actor));
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. What was billed against what the job says now (R12). Read only; nothing here changes an invoice.
-- ---------------------------------------------------------------------------------------------------------------

-- What a billed line says, as one list: "Invoice edited" and the lock on these lines (section 11) both read it. p_line: a stored line, or one
-- as the invoice screen sends it, where a rate or acres of 0 comes as none. Its total is not in the list: it follows from quantity and price.
CREATE FUNCTION public._field_job_line_says(p_line jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT to_jsonb(l) || jsonb_build_object('rate_per_acre', NULLIF(l.rate_per_acre, 0), 'acres', NULLIF(l.acres, 0), 'is_application_fee', COALESCE(l.is_application_fee, false))
    FROM jsonb_to_record(p_line) AS l(order_item_id text, product_id text, vendor text, description text, quantity numeric, unit_price_cents bigint, cost_cents bigint,
      rate_per_acre numeric, acres numeric, unit_size text, notes text, is_application_fee boolean, rate_unit text, total_applied numeric, total_applied_unit text,
      total_applied_gl_lb numeric, gl_lb_unit text, epa_registration text, product_form text, price_source text, quoted_price_cents bigint, charge_type text)
$function$;
REVOKE ALL ON FUNCTION public._field_job_line_says(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- An invoice's payer, total and lines, in the order they print. (A save never rewrites a line: section 11.)
CREATE FUNCTION public._field_job_invoice_as_written(p_invoice_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object('customer_id', i.customer_id, 'total_cents', i.total_amount_cents, 'lines', COALESCE((
      SELECT jsonb_agg(public._field_job_line_says(to_jsonb(ii)) || jsonb_build_object('amount_cents', ii.extended_cents) ORDER BY ii.sort_order, ii.id)
        FROM public.invoice_items ii WHERE ii.invoice_id = i.id), '[]'::jsonb))
    FROM public.invoices i WHERE i.id = p_invoice_id
$function$;
REVOKE ALL ON FUNCTION public._field_job_invoice_as_written(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The job's bill as it would be now, at the prices it was billed at and each product read the way it was billed: planned and
-- actual follow the job, a typed amount stays. Everything else (passes, tanks, who pays, the customer's own products) is today's.
-- needs_pick: products now over 5% off plan with no current pick. unknown: products with no amount, new ones with no price, lines now
-- too large to work out, and products whose stock unit is no longer the one billed, priced or put in the tank; and typed amounts not shared today the way they were billed (by tank, or by acres), or gone from the job.
-- They have no line here, so no dollars are guessed.
CREATE FUNCTION public._field_job_as_billed(p_job_id uuid, p_billed jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH b AS MATERIALIZED (SELECT public._field_job_bill_basis(p_job_id) AS basis
  ), today AS MATERIALIZED (
    SELECT l.* FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text,
      unit text, qty numeric, billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, cents bigint, units bigint)
  ), billed AS MATERIALIZED (
    SELECT w.* FROM jsonb_to_recordset(CASE WHEN jsonb_typeof(p_billed->'products') = 'array' THEN p_billed->'products' ELSE '[]'::jsonb END) AS w(product_id uuid, quantity numeric, billed_as text, price_cents bigint)
  ), was AS MATERIALIZED (
    SELECT (l->>'product_id')::uuid AS product_id, (l->>'customer_supplied')::boolean AS cs, lower(btrim(l->>'unit')) AS unit
      FROM jsonb_array_elements(p_billed->'lines') l WHERE l->>'kind' = 'product'
  ), crx AS MATERIALIZED (
    SELECT COALESCE(pr.status = 'unit_changed', false) OR lower(btrim(u.unit)) IS DISTINCT FROM COALESCE(b.unit, lower(btrim(u.unit))) AS unit_moved, u.product_id, u.product_name, u.unit, u.flagged AND u.billable IS NULL AS needs_pick,
           CASE w.billed_as WHEN 'planned' THEN u.planned WHEN 'actual' THEN u.actual WHEN 'typed' THEN w.quantity ELSE u.billable END AS qty, u.planned,
           COALESCE(w.billed_as, CASE WHEN u.flagged THEN u.decision_choice ELSE 'planned' END) AS billed_as,
           COALESCE(w.price_cents, pr.price_cents) AS price
      FROM public._field_job_usage_lines(p_job_id) u
      LEFT JOIN billed w ON w.product_id = u.product_id
      LEFT JOIN was b ON b.product_id = u.product_id AND NOT b.cs
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = u.product_id
     WHERE NOT u.customer_supplied
  ), priced AS MATERIALIZED (
    SELECT 'product' AS kind, c.product_id, false AS cs, c.product_name, c.unit, c.qty, c.billed_as, c.price, false AS unsaved, a.cents, a.units
      FROM crx c CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, c.product_id, false, c.unit, c.billed_as, c.qty, c.price) a WHERE c.qty > 0 AND c.price IS NOT NULL AND NOT c.unit_moved
    UNION ALL
    SELECT t.kind, t.product_id, t.cs, t.product_name, t.unit, t.qty, t.billed_as, r.price, false, a.cents, a.units
      FROM today t CROSS JOIN LATERAL (SELECT CASE WHEN t.kind = 'service' THEN COALESCE((p_billed->>'service_rate_cents')::bigint, t.price) ELSE t.price END AS price) r
      CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, t.product_id, t.cs, t.unit, t.billed_as, t.qty, r.price) a
     WHERE t.kind = 'service' OR (t.cs AND t.qty IS NOT NULL AND NOT EXISTS (SELECT 1 FROM was b WHERE b.cs AND b.product_id = t.product_id AND b.unit <> lower(btrim(t.unit))))
  ), split AS MATERIALIZED (
    SELECT public._field_job_split_bill(b.basis || jsonb_build_object('lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM priced l WHERE l.units IS NOT NULL AND (l.cs OR l.cents IS NOT NULL)), '[]'::jsonb))) AS bill FROM b
  ), unknown AS MATERIALIZED (
    SELECT c.product_id, c.product_name, false AS cs, CASE WHEN c.unit_moved THEN 'unit' WHEN c.qty IS NULL THEN 'amount' ELSE 'price' END AS why
      FROM crx c WHERE c.qty IS NULL OR (c.qty > 0 AND (c.price IS NULL OR c.unit_moved))
    UNION ALL SELECT t.product_id, t.product_name, true, CASE WHEN b.unit <> lower(btrim(t.unit)) THEN 'unit' ELSE 'amount' END
      FROM today t LEFT JOIN was b ON b.cs AND b.product_id = t.product_id WHERE t.cs AND (t.qty IS NULL OR b.unit <> lower(btrim(t.unit)))
    UNION ALL SELECT l.product_id, l.product_name, l.cs, 'too_large' FROM priced l WHERE l.units IS NULL OR (NOT l.cs AND l.cents IS NULL)
    UNION ALL SELECT w.product_id, was->>'name', false, 'shared_differently'
      FROM billed w JOIN jsonb_array_elements(p_billed->'lines') was ON was->>'product_id' = w.product_id::text AND NOT (was->>'customer_supplied')::boolean
     WHERE w.billed_as = 'typed' AND NOT EXISTS (SELECT 1 FROM crx c WHERE c.product_id = w.product_id AND c.unit_moved AND c.qty > 0) AND NOT EXISTS (SELECT 1 FROM split s, jsonb_array_elements(s.bill->'lines') l
             WHERE l->>'product_id' = was->>'product_id' AND NOT (l->>'customer_supplied')::boolean AND l->>'shared_by' = was->>'shared_by')
  ), named AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', x.product_id, 'name', x.product_name, 'customer_supplied', x.cs, 'why', x.why)
      ORDER BY x.product_name, x.product_id, x.cs), '[]'::jsonb) AS unknown FROM unknown x
  ), may_owe AS MATERIALIZED (
    -- While any product cannot be compared, whoever buys product on the job stays. When in doubt a payer stays, even one who will owe nothing.
    SELECT y.customer_id FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'pay') AS y(customer_id uuid, product_share numeric, in_use boolean)
     WHERE y.in_use AND y.product_share > 0 AND EXISTS (SELECT 1 FROM unknown)
  )
  -- Only what is on an invoice counts: a payer who would get none, with no product in doubt, is left out.
  SELECT public._field_job_billed_fields(s.bill || jsonb_build_object('payers', COALESCE((SELECT jsonb_agg(p.value ORDER BY p.n) FROM jsonb_array_elements(s.bill->'payers') WITH ORDINALITY p(value, n)
           WHERE (p.value->>'total_cents')::bigint > 0 OR (p.value->>'customer_id')::uuid IN (SELECT m.customer_id FROM may_owe m)), '[]'::jsonb)), b.basis, d.unknown) || jsonb_build_object('unknown', d.unknown,
      'needs_pick', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', c.product_id, 'name', c.product_name) ORDER BY c.product_name, c.product_id)
        FROM crx c WHERE c.needs_pick AND NOT c.unit_moved), '[]'::jsonb))
    FROM b CROSS JOIN split s CROSS JOIN named d
$function$;
REVOKE ALL ON FUNCTION public._field_job_as_billed(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- "Usage changed": each payer's fields, quantities and cents, billed and now, only where they differ. Also shown when only the
-- first spray day moved (contract, "Before PR 2", note 3). What cannot be compared (unknown, above) is
-- named and left out of both sides. A field on the bill only for such a line stays as printed.
CREATE FUNCTION public._field_job_usage_changed(p_billing_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH k AS (SELECT * FROM public.field_job_billings WHERE id = p_billing_id
  ), n AS MATERIALIZED (SELECT public._field_job_as_billed(k.job_id, k.basis) AS bill, public._field_job_first_spray_day(k.job_id) AS day FROM k
  ), side AS MATERIALIZED (
    SELECT false AS is_now, p.value AS payer FROM k, n, jsonb_array_elements(public._field_job_billed_fields(k.basis, k.basis->'shared_from', n.bill->'unknown')->'payers') p
     -- One rule for both sides: only what is on an invoice counts (now: _field_job_as_billed).
     WHERE (p.value->>'gets_invoice')::boolean
    UNION ALL SELECT true, p.value FROM n, jsonb_array_elements(n.bill->'payers') p
  ), lines AS (
    SELECT (s.payer->>'customer_id')::uuid AS customer_id, l->>'kind' AS kind, (l->>'product_id')::uuid AS product_id, (l->>'customer_supplied')::boolean AS cs,
           max(l->>'name') AS name, max(l->>'unit') AS unit,
           COALESCE(sum((l->>'quantity')::numeric) FILTER (WHERE NOT s.is_now), 0) AS was_qty, COALESCE(sum((l->>'quantity')::numeric) FILTER (WHERE s.is_now), 0) AS now_qty,
           COALESCE(sum((l->>'amount_cents')::bigint) FILTER (WHERE NOT s.is_now), 0)::bigint AS was_cents, COALESCE(sum((l->>'amount_cents')::bigint) FILTER (WHERE s.is_now), 0)::bigint AS now_cents
      FROM side s CROSS JOIN LATERAL jsonb_array_elements(s.payer->'lines') l GROUP BY 1, 2, 3, 4
  ), acres AS (
    SELECT (s.payer->>'customer_id')::uuid AS customer_id, (f->>'field_id')::uuid AS field_id, max(f->>'field_name') AS field_name,
           COALESCE(sum((f->>'product_acres')::numeric) FILTER (WHERE NOT s.is_now), 0) AS was_product, COALESCE(sum((f->>'product_acres')::numeric) FILTER (WHERE s.is_now), 0) AS now_product,
           COALESCE(sum((f->>'application_acres')::numeric) FILTER (WHERE NOT s.is_now), 0) AS was_service, COALESCE(sum((f->>'application_acres')::numeric) FILTER (WHERE s.is_now), 0) AS now_service
      FROM side s CROSS JOIN LATERAL jsonb_array_elements(s.payer->'fields') f GROUP BY 1, 2
  ), printed AS (
    SELECT (p->>'customer_id')::uuid AS customer_id, (f->>'field_id')::uuid AS field_id, f->>'field_name' AS field_name,
           (f->>'product_acres')::numeric AS product, (f->>'application_acres')::numeric AS application
      FROM k, jsonb_array_elements(k.basis->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'fields') f WHERE (p->>'gets_invoice')::boolean
  ), fields AS (
    SELECT customer_id, field_id, COALESCE(p.field_name, a.field_name) AS field_name, COALESCE(p.product, 0) AS was_product, COALESCE(p.application, 0) AS was_service,
           CASE WHEN p.product > 0 AND COALESCE(a.was_product, 0) = 0 THEN p.product ELSE COALESCE(a.now_product, 0) END AS now_product,
           CASE WHEN p.application > 0 AND COALESCE(a.was_service, 0) = 0 THEN p.application ELSE COALESCE(a.now_service, 0) END AS now_service
      FROM acres a FULL JOIN printed p USING (customer_id, field_id)
  ), payers AS (
    SELECT c.id, c.farm_name, t.was_cents, t.now_cents,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'name', l.name, 'customer_supplied', l.cs, 'unit', l.unit,
               'quantity_billed', l.was_qty, 'quantity_now', l.now_qty, 'amount_billed_cents', l.was_cents, 'amount_now_cents', l.now_cents)
               ORDER BY l.kind, l.name, l.product_id, l.cs) FROM lines l WHERE l.customer_id = c.id AND (l.was_qty <> l.now_qty OR l.was_cents <> l.now_cents)), '[]'::jsonb) AS lines,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', f.field_name, 'product_acres_billed', f.was_product, 'product_acres_now', f.now_product,
               'application_acres_billed', f.was_service, 'application_acres_now', f.now_service)
               ORDER BY f.field_name, f.field_id) FROM fields f WHERE f.customer_id = c.id AND (f.was_product <> f.now_product OR f.was_service <> f.now_service)), '[]'::jsonb) AS fields
      FROM public.customers c CROSS JOIN LATERAL (SELECT COALESCE(sum(l.was_cents), 0)::bigint AS was_cents, COALESCE(sum(l.now_cents), 0)::bigint AS now_cents
        FROM lines l WHERE l.customer_id = c.id) t
     -- Only who has an invoice in the set, or would get one now: whoever owes nothing before and after has no bill to change.
     WHERE c.id IN (SELECT (p->>'customer_id')::uuid FROM k, jsonb_array_elements(k.basis->'payers') p WHERE (p->>'gets_invoice')::boolean
              UNION SELECT (s.payer->>'customer_id')::uuid FROM side s WHERE s.is_now AND (s.payer->>'total_cents')::bigint > 0)
  )
  SELECT jsonb_build_object(
    'changed', k.first_spray_day IS DISTINCT FROM n.day OR n.bill->'unknown' <> '[]'::jsonb OR EXISTS (SELECT 1 FROM payers p WHERE p.lines <> '[]'::jsonb OR p.fields <> '[]'::jsonb),
    'first_spray_day_billed', k.first_spray_day, 'first_spray_day_now', n.day,
    'payers', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', p.id, 'name', p.farm_name, 'billed_cents', p.was_cents, 'now_cents', p.now_cents,
        'difference_cents', p.now_cents - p.was_cents, 'lines', p.lines, 'fields', p.fields) ORDER BY p.farm_name, p.id)
      FROM payers p WHERE p.lines <> '[]'::jsonb OR p.fields <> '[]'::jsonb), '[]'::jsonb),
    'needs_pick', n.bill->'needs_pick', 'unknown', n.bill->'unknown')
    FROM k CROSS JOIN n
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_changed(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. The set.
-- ---------------------------------------------------------------------------------------------------------------

-- The job's live invoices, found by job_id: jobs.invoice_id names only one of them.
CREATE FUNCTION public._field_job_live_invoices(p_job_id uuid)
RETURNS SETOF public.invoices LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT i.* FROM public.invoices i WHERE i.job_id = p_job_id AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_live_invoices(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What the screen showed of a set: every invoice in it, whatever its status, by the version posting uses.
CREATE FUNCTION public._field_job_set_state(p_invoice_ids uuid[])
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT md5(string_agg(x.id::text || ':' || COALESCE(public._invoice_post_version(x.id), '-'), '|' ORDER BY x.id)) FROM unnest(p_invoice_ids) x(id)
$function$;
REVOKE ALL ON FUNCTION public._field_job_set_state(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Why the job's live invoices cannot be sent back by this person now; NULL when they can. An admin may send any set back, a sales
-- rep only one whose every invoice not deleted, voided ones too, is under their name (the rule posting uses).
CREATE FUNCTION public._field_job_return_blocker(p_job_id uuid, p_invoice_ids uuid[], p_actor uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id)) THEN 'NOTHING_LIVE'
    WHEN EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id) i WHERE i.id <> ALL (p_invoice_ids)) THEN 'OTHER_SET'
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_actor AND p.is_active AND p.role = 'admin')
     AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL
                  AND NOT (i.salesman_id IS NOT DISTINCT FROM p_actor OR (i.salesman_id IS NULL AND i.created_by IS NOT DISTINCT FROM p_actor))) THEN 'NOT_YOURS'
    WHEN EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id) i WHERE i.status <> 'unposted') THEN
      -- A set with a voided invoice in it cannot be unposted: the way back is to void the rest.
      CASE WHEN EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL AND i.status IN ('voided','cancelled'))
        THEN 'POSTED_MEMBER_VOIDED' ELSE 'POSTED' END
    WHEN EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id) i
                  WHERE COALESCE(i.paid_amount_cents, 0) <> 0 OR COALESCE(i.prepay_applied_cents, 0) <> 0 OR COALESCE(i.credit_applied_cents, 0) <> 0 OR COALESCE(i.write_off_cents, 0) <> 0
                     -- What a returned check took back keeps its rows as history too: only what is still applied counts.
                     OR EXISTS (SELECT 1 FROM public.prepay_applications a WHERE a.invoice_id = i.id
                                 AND a.applied_amount_cents > COALESCE((SELECT sum(l.amount_cents) FROM public.money_reversal_lines l WHERE l.prepay_application_id = a.id), 0))
                     OR EXISTS (SELECT 1 FROM public.credit_memo_applications a WHERE a.reversed_at IS NULL AND i.id IN (a.target_invoice_id, a.credit_memo_id))
                     OR EXISTS (SELECT 1 FROM public.write_offs w WHERE w.invoice_id = i.id AND w.reversed_at IS NULL)
                     -- A voided payment keeps its rows as history on an inactive payment set, as unposting reads them.
                     OR EXISTS (SELECT 1 FROM public.invoice_line_allocations a
                                 WHERE (a.invoice_id = i.id OR a.split_invoice_id = i.id OR a.invoice_item_id IN (SELECT ii.id FROM public.invoice_items ii WHERE ii.invoice_id = i.id))
                                   AND NOT EXISTS (SELECT 1 FROM public.allocation_sets s WHERE s.id = a.allocation_set_id AND s.entity_type = 'payment' AND NOT s.is_active)
                                   AND NOT EXISTS (SELECT 1 FROM public.money_reversals r WHERE r.allocation_set_id = a.allocation_set_id AND r.kind = 'returned_check'))) THEN 'HAS_MONEY'
    WHEN EXISTS (SELECT 1 FROM public.commissions c JOIN public.commission_payment_items ci ON ci.commission_id = c.id JOIN public.commission_payments cp ON cp.id = ci.commission_payment_id
                  WHERE c.job_id = p_job_id AND c.invoice_id = ANY (p_invoice_ids) AND c.status = 'pending' AND cp.status <> 'voided') THEN 'COMMISSION_BATCHED'
  END
$function$;
REVOKE ALL ON FUNCTION public._field_job_return_blocker(uuid,uuid[],uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What keeps a ready job from being invoiced: no start date, work before it (unless CRX billed the job once already), or a blend
-- ticket on the job that is billed.
CREATE FUNCTION public._field_job_billing_gate(p_job_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN d.start_date IS NULL THEN 'NO_START_DATE'
    WHEN public._field_job_first_spray_day(p_job_id) < d.start_date AND NOT EXISTS (SELECT 1 FROM public.field_job_billings b WHERE b.job_id = p_job_id) THEN 'BEFORE_START_DATE'
    WHEN EXISTS (SELECT 1 FROM public.blend_tickets t WHERE t.job_id = p_job_id AND ((t.payment_status = 'billed' AND t.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.blend_ticket_id = t.id AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL))) THEN 'BLEND_TICKET_BILLED'
  END
    FROM (SELECT public._field_billing_start_date() AS start_date) d
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_gate(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Why posting would refuse this set now, by the rules of posting named here; NULL when none of them does. Best effort: posting itself
-- decides. It reads every invoice not deleted, so a voided member stops the whole set, and a deleted one does not.
CREATE FUNCTION public._field_job_post_blocker(p_invoice_ids uuid[], p_actor uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL AND i.status NOT IN ('voided','cancelled')) THEN 'NOTHING_LIVE'
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_actor AND p.is_active AND p.role = 'admin')
     AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL
                   AND NOT (i.salesman_id IS NOT DISTINCT FROM p_actor OR (i.salesman_id IS NULL AND i.created_by IS NOT DISTINCT FROM p_actor))) THEN 'NOT_YOURS'
    WHEN EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL AND i.status NOT IN ('draft','unposted','voided','cancelled')) THEN 'POSTED'
    WHEN EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL AND i.status IN ('voided','cancelled')) THEN 'MEMBER_VOIDED'
    WHEN EXISTS (SELECT 1 FROM public.invoices i JOIN public.accounting_periods a ON a.status = 'closed' AND i.invoice_date BETWEEN a.period_start AND a.period_end
                  WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL) THEN 'PERIOD_CLOSED'
    WHEN EXISTS (SELECT 1 FROM public.invoices i LEFT JOIN public.customers c ON c.id = i.customer_id
                  WHERE i.id = ANY (p_invoice_ids) AND i.deleted_at IS NULL AND c.is_active IS NOT TRUE) THEN 'PAYER_INACTIVE'
  END
$function$;
REVOKE ALL ON FUNCTION public._field_job_post_blocker(uuid[],uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The saved answer to "Make invoices": payers, numbers and cents as first made, and who made it, with each invoice's status and
-- whether they can post the set as of now. The first answer and every retry come from here.
CREATE FUNCTION public._field_job_billing_result(p_billing_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object('success', true, 'job_id', b.job_id, 'billing_id', b.id, 'invoice_group_id', b.invoice_group_id, 'total_cents', b.total_cents,
    'reason_saved', b.below_cost_reason IS NOT NULL, 'sent_back', b.returned_at IS NOT NULL,
    'under_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.billed_by), 'can_post', x.blocker IS NULL, 'post_blocked_by', x.blocker,
    'invoices', (SELECT jsonb_agg(m.value || jsonb_build_object('status', CASE WHEN i.id IS NULL OR i.deleted_at IS NOT NULL THEN 'deleted' ELSE i.status END) ORDER BY m.n)
      FROM jsonb_array_elements(b.basis->'made') WITH ORDINALITY m(value, n) LEFT JOIN public.invoices i ON i.id = (m.value->>'invoice_id')::uuid))
    FROM public.field_job_billings b CROSS JOIN LATERAL (SELECT public._field_job_post_blocker(b.invoice_ids, b.billed_by) AS blocker) x WHERE b.id = p_billing_id
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_result(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The payers billed in this set whose invoice was voided or deleted since, or is gone: they are no longer billed, with the amount it
-- last had (as first made when the row itself is gone). Not the ones the set's own send-back cancelled.
CREATE FUNCTION public._field_job_not_billed(p_billing_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('invoice_id', m.value->'invoice_id', 'customer_id', m.value->'customer_id', 'name', m.value->'name',
      'billed_cents', COALESCE(to_jsonb(i.total_amount_cents), m.value->'total_cents'), 'status', CASE WHEN i.id IS NULL OR i.deleted_at IS NOT NULL THEN 'deleted' ELSE i.status END) ORDER BY m.n), '[]'::jsonb)
    FROM public.field_job_billings b CROSS JOIN LATERAL jsonb_array_elements(b.basis->'made') WITH ORDINALITY m(value, n)
    LEFT JOIN public.invoices i ON i.id = (m.value->>'invoice_id')::uuid
   WHERE b.id = p_billing_id AND (i.id IS NULL OR i.status IN ('voided','cancelled') OR i.deleted_at IS NOT NULL)
     AND NOT COALESCE(b.return_result->'cancelled_invoice_ids' ? (m.value->>'invoice_id'), false)
$function$;
REVOKE ALL ON FUNCTION public._field_job_not_billed(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- A retry key already used for good by any field billing action: a pick, a quantity, a bill or a send-back.
CREATE FUNCTION public._field_job_billing_key_used(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.field_job_billings b WHERE b.idempotency_key = p_key OR b.return_key = p_key)
      OR EXISTS (SELECT 1 FROM public.field_job_billing_choices c WHERE c.idempotency_key = p_key)
      OR EXISTS (SELECT 1 FROM public.field_job_billing_decisions d WHERE d.idempotency_key = p_key)
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_key_used(text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. invoice_field_job: the whole set or nothing. The screen sends the job, the state it showed and, when a price is below cost,
--    a reason; every amount comes from the answer behind that state.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.invoice_field_job(p_job_id uuid, p_state text, p_below_cost_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_role text; v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_row public.field_job_billings%ROWTYPE;
  v_reason text := CASE WHEN p_below_cost_reason ~ '[[:alnum:]]' THEN btrim(p_below_cost_reason) END;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date; v_gate text; v_reasons jsonb; v_splits jsonb; v_terms jsonb; v_job_split jsonb; v_answer jsonb; v_names text;
  v_below boolean; v_operation text; v_wall_reason text; v_payer jsonb; v_customer uuid; v_group uuid := gen_random_uuid(); v_many boolean;
  v_invoice uuid; v_number text; v_acres numeric; v_total bigint; v_cost bigint; v_profit bigint; v_sum bigint := 0; v_ids uuid[] := '{}'; v_anchor uuid;
  v_season integer; v_crop text; v_fields text[]; v_applicator text; v_vehicle text; v_order integer := 0;
  v_basis jsonb; v_svc_cost bigint; v_svc_acres jsonb; v_svc_all numeric; v_svc_seen numeric := 0; v_svc_mine numeric; v_svc_share bigint;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before making invoices.'; END IF;
  -- Every check after a lock must see what was saved while waiting for it; only READ COMMITTED does. Every app call runs so.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR NULLIF(btrim(p_state), '') IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Job and the shown state are required.'; END IF;
  -- The marker belongs to the order and invoice screens' own prompt, which this action does not use.
  IF char_length(v_reason) > 500 OR v_reason ~* '\[shown:' THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Type a plain reason of 500 characters or fewer.'; END IF;
  -- Read gate only before the retry checks, as the other billing actions do: a lost reply still gets its saved result.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', p_job_id, 'state', btrim(p_state), 'reason', v_reason));
  SELECT * INTO v_row FROM public.field_job_billings b
   WHERE b.billed_by = v_actor AND b.idempotency_key = p_idempotency_key AND b.request_fingerprint = v_fp AND b.job_id = p_job_id;
  IF FOUND THEN RETURN public._field_job_billing_result(v_row.id); END IF;
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'invoice_field_job', v_actor, v_fp);
  -- The key is held from here, so a second copy of this same press waited above and finds the first one's row.
  SELECT * INTO v_row FROM public.field_job_billings b
   WHERE b.billed_by = v_actor AND b.idempotency_key = p_idempotency_key AND b.request_fingerprint = v_fp AND b.job_id = p_job_id;
  IF FOUND THEN RETURN public._field_job_billing_result(v_row.id); END IF;
  IF v_replay IS NOT NULL OR public._field_job_billing_key_used(p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for something else';
  END IF;

  -- The close order: this job and every job sharing its tanks, the tanks and what was carried into them, then the fields (a split
  -- save holds its field), the products and the service. Whatever the bill reads is still until it is saved.
  PERFORM j.id FROM public.jobs j WHERE j.id = p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id = p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  IF public._field_job_is_invoiced(p_job_id) OR EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id)) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVOICED: This job is already invoiced.';
  END IF;
  PERFORM public._field_job_lock_tanks(p_job_id);
  -- Access can change while waiting: checked again now, and the caller's staff record held until the invoices are saved.
  v_job := public._field_job_office_write(p_job_id, v_actor);
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_actor AND p.is_active;
  PERFORM f.id FROM public.fields f WHERE f.id IN (
      SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id = p_job_id
      UNION SELECT rf.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id WHERE r.job_id = p_job_id)
    ORDER BY f.id FOR SHARE;
  PERFORM p.id FROM public.products p WHERE p.id IN (SELECT u.product_id FROM public._field_job_billed_quantities(p_job_id) u) ORDER BY p.id FOR SHARE;
  PERFORM 1 FROM public.application_services s WHERE s.id = v_job.application_service_id FOR SHARE;
  PERFORM 1 FROM public.app_settings s WHERE s.setting_key = 'field_billing_start_date' FOR SHARE;

  v_gate := public._field_job_billing_gate(p_job_id);
  IF v_gate = 'NO_START_DATE' THEN RAISE EXCEPTION 'FIELD_BILLING_NOT_STARTED: Field billing has no start date yet, so nothing can be invoiced.';
  ELSIF v_gate = 'BEFORE_START_DATE' THEN RAISE EXCEPTION 'FIELD_BILLING_BEFORE_START: This job was first sprayed before the field billing start date. It is not billed in CRX.';
  ELSIF v_gate = 'BLEND_TICKET_BILLED' THEN RAISE EXCEPTION 'BLEND_TICKET_ALREADY_BILLED: A blend ticket for this job is already billed, so invoicing the job too would bill the work twice.';
  END IF;
  -- The answer and who earns each payer's commission (the job's split, else its quote's or its customer's, and each payer's own)
  -- come from one statement, so from one moment: the splits paid are the very ones in the state checked below. So do the payers' terms
  -- (none is Net 30, as on every field invoice) and the two names no lock here holds. Everything else the invoices copy is on rows
  -- locked above.
  SELECT public._field_job_billing_answer(p_job_id),
         COALESCE(v_job.commission_split, CASE WHEN v_job.quote_id IS NOT NULL THEN (SELECT q.commission_split FROM public.quotes q WHERE q.id = v_job.quote_id)
           ELSE (SELECT c.default_commission_split FROM public.customers c WHERE c.id = v_job.customer_id) END),
         (SELECT jsonb_object_agg(c.id, c.default_commission_split) FROM public.customers c WHERE c.id IN (SELECT y.customer_id FROM public._field_job_pass_payers(p_job_id) y)),
         (SELECT jsonb_object_agg(c.id, COALESCE(NULLIF(btrim(c.payment_terms), ''), 'Net 30')) FROM public.customers c WHERE c.id IN (SELECT y.customer_id FROM public._field_job_pass_payers(p_job_id) y)),
         (SELECT pr.full_name FROM public.profiles pr WHERE pr.id = v_job.applicator_id), (SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = v_job.vehicle_id)
    INTO v_answer, v_job_split, v_splits, v_terms, v_applicator, v_vehicle;
  v_basis := public._field_job_bill_basis(p_job_id);
  v_reasons := v_answer->'reasons';
  IF v_reasons = '[{"code": "NOTHING_TO_BILL"}]'::jsonb THEN RAISE EXCEPTION 'NOTHING_TO_BILL: Everything on this job is $0, so there is nothing to invoice.'; END IF;
  IF (v_answer->>'ready')::boolean IS NOT TRUE THEN
    SELECT string_agg((r->>'code') || COALESCE(' (' || COALESCE(r->>'product_name', r->>'field_name', r->>'service_name') || ')', ''), ', ') INTO v_names FROM jsonb_array_elements(v_reasons) r;
    RAISE EXCEPTION 'FIELD_BILLING_NOT_READY: Finish these first: %', COALESCE(v_names, 'the job is not ready');
  END IF;
  IF v_answer->>'state' IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.'; END IF;

  -- R9. A price nobody has saved is never answered about to a sales rep: they save it as this job's price first.
  IF v_role <> 'admin' THEN
    SELECT string_agg(l->>'name', ', ' ORDER BY l->>'name') INTO v_names FROM jsonb_array_elements(v_answer->'lines') l WHERE jsonb_typeof(l->'below_cost') IS DISTINCT FROM 'boolean';
    IF v_names IS NOT NULL THEN RAISE EXCEPTION 'FIELD_BILLING_PRICE_NOT_SAVED: Save the price for % as this job''s price first.', v_names; END IF;
  END IF;
  SELECT string_agg(l->>'name', ', ' ORDER BY l->>'name') INTO v_names
    FROM jsonb_array_elements(v_answer->'costs') c JOIN jsonb_array_elements(v_answer->'lines') l
      ON l->>'kind' = c->>'kind' AND l->>'product_id' IS NOT DISTINCT FROM c->>'product_id' AND NOT (l->>'customer_supplied')::boolean
   WHERE (c->>'below_cost')::boolean;
  v_below := v_names IS NOT NULL;
  IF v_below AND v_reason IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_BELOW_COST: The price is below cost for %. Enter a reason to bill it.', v_names; END IF;

  -- The same shape Create Invoice writes: a draft, its lines, its share row, then unposted. One payer has no group.
  v_season := COALESCE(v_job.season, extract(year FROM v_today)::integer + CASE WHEN extract(month FROM v_today) >= 10 THEN 1 ELSE 0 END);
  v_many := (SELECT count(*) > 1 FROM jsonb_array_elements(v_answer->'payers') p WHERE (p->>'gets_invoice')::boolean);
  -- The service's cost for the job, shared over every payer with running totals, so the shares add up to it exactly. At a rate below cost
  -- each payer's share is that of their own acres, also of one whose service came to nothing or who gets no invoice: it is on no invoice,
  -- and never on another payer's. At any other rate it follows their service cents, so no line looks below cost: whoever takes the cents the
  -- others' rounding leaves (R5) takes their cost too, less than a cent for each of them.
  v_svc_cost := COALESCE((SELECT (c->>'cost_cents')::bigint FROM jsonb_array_elements(v_answer->'costs') c WHERE c->>'kind' = 'service'), 0);
  SELECT jsonb_object_agg(w.customer_id, w.acres), sum(w.acres) INTO v_svc_acres, v_svc_all
    FROM (SELECT y.customer_id, sum(y.acres * y.application_share) AS acres FROM public._field_job_pass_payers(p_job_id) y GROUP BY y.customer_id) w
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v_answer->'costs') c WHERE c->>'kind' = 'service' AND (c->>'below_cost')::boolean);
  IF v_svc_acres IS NULL THEN
    SELECT NULLIF(sum((l->>'amount_cents')::numeric), 0) INTO v_svc_all
      FROM jsonb_array_elements(v_answer->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l WHERE l->>'kind' = 'service';
  END IF;
  v_operation := current_setting('app.crx_below_cost_operation', true); v_wall_reason := current_setting('app.crx_below_cost_reason', true);
  PERFORM set_config('app.crx_below_cost_operation', 'invoice_field_job', true);
  PERFORM set_config('app.crx_below_cost_reason', CASE WHEN v_below THEN v_reason ELSE '' END, true);
  FOR v_payer IN SELECT p.value FROM jsonb_array_elements(v_answer->'payers') WITH ORDINALITY p(value, n) ORDER BY p.n LOOP
    v_customer := (v_payer->>'customer_id')::uuid;
    v_svc_mine := CASE WHEN v_svc_acres IS NOT NULL THEN COALESCE((v_svc_acres->>(v_customer::text))::numeric, 0)
      ELSE COALESCE((SELECT sum((l->>'amount_cents')::numeric) FROM jsonb_array_elements(v_payer->'lines') l WHERE l->>'kind' = 'service'), 0) END;
    v_svc_share := COALESCE(div(v_svc_cost * (v_svc_seen + v_svc_mine), v_svc_all) - div(v_svc_cost * v_svc_seen, v_svc_all), 0);
    v_svc_seen := v_svc_seen + v_svc_mine;
    CONTINUE WHEN (v_payer->>'gets_invoice')::boolean IS NOT TRUE;
    v_order := v_order + 1;
    SELECT sum((f->>'acres')::numeric), array_agg(f->>'field_name' ORDER BY f->>'field_name'), mode() WITHIN GROUP (ORDER BY fl.crop_type)
      INTO v_acres, v_fields, v_crop FROM jsonb_array_elements(v_payer->'fields') f LEFT JOIN public.fields fl ON fl.id = (f->>'field_id')::uuid;
    v_number := public.next_invoice_number('field_application');
    INSERT INTO public.invoices(invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, total_cost_cents, paid_amount_cents,
        prepay_applied_cents, field_names, crop_type, total_acres, applicator_name, vehicle_name, application_date, header_notes, season, created_by, job_id,
        application_service_id, invoice_group_id, payment_terms)
      -- The job's notes print only on the job customer's own invoice; the due date follows the payer's terms, as today.
      VALUES (v_number, v_customer, 'field_application', 'draft', v_today, NULL, 0, 0, 0, 0, v_fields, v_crop, v_acres, v_applicator, v_vehicle,
        (v_answer->>'first_spray_day')::date, CASE WHEN v_customer = v_job.customer_id THEN v_job.notes END, v_season, v_actor, p_job_id,
        v_job.application_service_id, CASE WHEN v_many THEN v_group END, v_terms->>(v_customer::text))
      RETURNING id INTO v_invoice;
    INSERT INTO public.invoice_items(invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents, cost_cents, sort_order, acres,
        rate_per_acre, rate_unit, total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit, epa_registration, product_form, is_application_fee, price_source)
    SELECT v_invoice, CASE WHEN l.kind = 'product' AND NOT l.customer_supplied THEN l.product_id END, l.name || CASE WHEN l.customer_supplied THEN ' (customer supplied)' ELSE '' END,
           l.quantity, CASE WHEN l.kind = 'service' THEN 'acre' ELSE l.unit END, l.unit_price_cents, l.amount_cents,
           -- A product's cost is per stock unit; the service's is for the line.
           CASE WHEN l.customer_supplied THEN 0 WHEN l.kind = 'product' THEN c.unit_cost_cents ELSE v_svc_share END,
           row_number() OVER (ORDER BY l.kind, l.name, l.product_id, l.customer_supplied),
           -- The service line: the acres it charges, and no rate, which would print as an amount applied to each acre.
           CASE WHEN l.kind = 'service' THEN l.quantity ELSE v_acres END,
           r.rate_per_acre, r.rate_unit,
           CASE WHEN l.kind = 'product' THEN l.quantity END, CASE WHEN l.kind = 'product' THEN l.unit END, g.converted_value, g.converted_unit,
           CASE WHEN l.kind = 'product' THEN CASE WHEN public._job_kept_no_epa(p_job_id, l.product_id) THEN '—' ELSE COALESCE(public._job_kept_epa(p_job_id, l.product_id), p.epa_registration) END END,
           p.product_form, l.kind = 'service', CASE WHEN l.kind = 'service' THEN 'tier' ELSE 'manual' END
      FROM jsonb_to_recordset(v_payer->'lines') AS l(kind text, product_id uuid, name text, customer_supplied boolean, unit text, quantity numeric, billed_as text,
             unit_price_cents bigint, amount_cents bigint)
      LEFT JOIN public.products p ON p.id = l.product_id
      LEFT JOIN jsonb_to_recordset(v_answer->'costs') AS c(kind text, product_id uuid, unit_cost_cents bigint, below_cost boolean)
        ON c.kind = l.kind AND c.product_id IS NOT DISTINCT FROM l.product_id AND NOT l.customer_supplied
      LEFT JOIN LATERAL public._field_job_printed_rate(p_job_id, l.product_id, l.customer_supplied, l.billed_as) r ON true
      LEFT JOIN LATERAL public._field_app_invoice_gl_lb(l.quantity, l.unit, p.product_form::text) g ON l.kind = 'product';
    SELECT COALESCE(sum(ii.extended_cents), 0),
           COALESCE(sum(CASE WHEN ii.is_application_fee THEN COALESCE(ii.cost_cents, 0) ELSE public.safe_cents_qty(COALESCE(ii.cost_cents, 0), ii.quantity) END), 0),
           COALESCE(sum(ii.extended_cents - public.safe_cents_qty(COALESCE(ii.cost_cents, 0), ii.quantity)) FILTER (WHERE ii.product_id IS NOT NULL AND NOT ii.is_application_fee), 0)
      INTO v_total, v_cost, v_profit FROM public.invoice_items ii WHERE ii.invoice_id = v_invoice;
    IF v_total IS DISTINCT FROM (v_payer->>'total_cents')::bigint OR v_total <= 0 THEN
      RAISE EXCEPTION 'FIELD_BILLING_TOTAL_MISMATCH: An invoice did not add up to what was reviewed. Nothing was invoiced.';
    END IF;
    UPDATE public.invoices SET total_amount_cents = v_total, total_cost_cents = v_cost WHERE id = v_invoice;
    INSERT INTO public.invoice_shares(invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
      VALUES (v_invoice, v_customer, v_payer->>'name', 100, v_acres, v_total, v_customer = v_job.customer_id, v_order);
    UPDATE public.invoices SET status = 'unposted' WHERE id = v_invoice;
    -- Each payer's own profit, products only, paid by their own split; the job's customer keeps the job's.
    BEGIN
      PERFORM public._insert_commissions_for_job(p_job_id, v_invoice, v_customer, v_profit::numeric / 100,
        CASE WHEN v_customer = v_job.customer_id THEN v_job_split ELSE NULLIF(v_splits->(v_customer::text), 'null'::jsonb) END, v_today);
    EXCEPTION WHEN check_violation THEN
      -- A few cents between several people: each share rounded up leaves the last of them below zero, which the commission table refuses.
      -- Their rows are then made at nothing and shared by running totals, the largest share first: never below zero, and exact.
      PERFORM public._insert_commissions_for_job(p_job_id, v_invoice, v_customer, 0,
        CASE WHEN v_customer = v_job.customer_id THEN v_job_split ELSE NULLIF(v_splits->(v_customer::text), 'null'::jsonb) END, v_today);
      UPDATE public.commissions c SET order_profit = v_profit::numeric / 100, commission_amount = x.amount
        FROM (SELECT s.id, (round(v_profit * s.upto / s.whole) - round(v_profit * (s.upto - s.split_percentage) / s.whole)) / 100 AS amount
                FROM (SELECT m.id, m.split_percentage, sum(m.split_percentage) OVER (ORDER BY m.split_percentage DESC, m.recipient, m.recipient_user_id, m.id) AS upto,
                             sum(m.split_percentage) OVER () AS whole FROM public.commissions m WHERE m.invoice_id = v_invoice) s) x
       WHERE c.id = x.id;
    END;
    INSERT INTO public.financial_audit_log(operation_type, entity_type, entity_id, actor_user_id, actor_role, new_values, total_impact_cents, description)
      VALUES ('invoice_created', 'invoice', v_invoice, v_actor, v_role, jsonb_build_object('invoice_number', v_number, 'job_id', p_job_id, 'customer_id', v_customer,
        'invoice_group_id', v_group, 'total_cents', v_total), v_total, 'Invoice ' || v_number || ' created from field job ' || v_job.job_number);
    v_ids := v_ids || v_invoice; v_sum := v_sum + v_total;
    IF v_customer = v_job.customer_id THEN v_anchor := v_invoice; END IF;
  END LOOP;
  PERFORM set_config('app.crx_below_cost_operation', COALESCE(v_operation, ''), true);
  PERFORM set_config('app.crx_below_cost_reason', COALESCE(v_wall_reason, ''), true);
  IF v_order = 0 OR v_sum IS DISTINCT FROM (v_answer->>'total_cents')::bigint THEN
    RAISE EXCEPTION 'FIELD_BILLING_TOTAL_MISMATCH: The invoices did not add up to what was reviewed. Nothing was invoiced.';
  END IF;

  v_anchor := COALESCE(v_anchor, v_ids[1]);
  PERFORM set_config('crx.field_billing', p_job_id::text, true);
  -- Read back as stored: writing a split puts today's names and ids in it.
  UPDATE public.jobs SET status = 'invoiced', invoice_id = v_anchor, commission_split = COALESCE(v_job_split, '{"splits":[]}'::jsonb) WHERE id = p_job_id
    RETURNING commission_split INTO v_job_split;
  PERFORM set_config('crx.field_billing', '', true);
  UPDATE public.application_records SET invoice_id = v_anchor WHERE source_type = 'job' AND source_id = p_job_id;

  INSERT INTO public.field_job_billings(job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, below_cost_reason, billed_by, idempotency_key, request_fingerprint, basis)
    VALUES (p_job_id, v_group, v_ids, (v_answer->>'first_spray_day')::date, v_sum, CASE WHEN v_below THEN v_reason END, v_actor, p_idempotency_key, v_fp, jsonb_build_object(
      -- The job's own commission split before this bill, and the one stored on it with this bill: a job that had none has none again
      -- after a send-back.
      'commission_split_before', v_job.commission_split, 'commission_split_billed', v_job_split,
      'job_customer_id', v_job.customer_id, 'state', v_answer->>'state', 'lines', v_answer->'lines', 'payers', v_answer->'payers', 'prices', v_answer->'prices',
      -- Which passes and tanks each line was shared by, for "Usage changed": the fields a line was billed on.
      'shared_from', jsonb_build_object('pay', v_basis->'pay', 'segs', v_basis->'segs', 'used', v_basis->'used'),
      'products', (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', q.product_id, 'quantity', q.billable, 'billed_as', CASE WHEN q.flagged THEN q.choice ELSE 'planned' END,
          'price_cents', (SELECT pr->'price_cents' FROM jsonb_array_elements(v_answer->'prices') pr WHERE pr->>'product_id' = q.product_id::text)) ORDER BY q.product_id), '[]'::jsonb)
        FROM public._field_job_billed_quantities(p_job_id) q WHERE NOT q.cs),
      'service_id', v_job.application_service_id, 'service_rate_cents', (SELECT l->'unit_price_cents' FROM jsonb_array_elements(v_answer->'lines') l WHERE l->>'kind' = 'service'),
      'passes', (SELECT jsonb_agg(to_jsonb(y) ORDER BY y.spray_day, y.record_field_id, y.customer_id) FROM public._field_job_pass_payers(p_job_id) y),
      -- The first answer, kept: a retry returns these payers, numbers and cents whatever is edited later.
      'made', (SELECT jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number, 'customer_id', i.customer_id,
          'name', (SELECT p->>'name' FROM jsonb_array_elements(v_answer->'payers') p WHERE p->>'customer_id' = i.customer_id::text), 'total_cents', i.total_amount_cents) ORDER BY x.n)
        FROM unnest(v_ids) WITH ORDINALITY x(id, n) JOIN public.invoices i ON i.id = x.id),
      'invoices', (SELECT jsonb_object_agg(x.id, public._field_job_invoice_as_written(x.id)) FROM unnest(v_ids) x(id))))
    RETURNING * INTO v_row;
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('job_invoiced', 'Job ' || v_job.job_number || ' billed on ' || v_order || ' invoice' || CASE WHEN v_order > 1 THEN 's' ELSE '' END, v_actor, 'job', p_job_id, v_job.customer_id);
  v_result := public._field_job_billing_result(v_row.id);
  PERFORM public.save_idempotency(p_idempotency_key, 'invoice_field_job', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'invoice_field_job', v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. return_field_job_invoices: cancel the whole unposted set, as it was shown, and give the job back. Moves no stock.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.return_field_job_invoices(p_job_id uuid, p_invoice_group_id uuid, p_group_state text, p_reason text, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_role text; v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_row public.field_job_billings%ROWTYPE;
  v_reason text := CASE WHEN p_reason ~ '[[:alnum:]]' THEN btrim(p_reason) END; v_blocker text; v_live uuid[]; v_invoice record; v_commissions integer; v_all_commissions integer := 0;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before sending invoices back.'; END IF;
  -- Every check after a lock must see what was saved while waiting for it; only READ COMMITTED does. Every app call runs so.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_invoice_group_id IS NULL OR NULLIF(btrim(p_group_state), '') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVALID: Job, the set and its shown state are required.';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 500 THEN RAISE EXCEPTION 'FIELD_BILLING_REASON_REQUIRED: Enter why these invoices are sent back, in 500 characters or fewer.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', p_job_id, 'invoice_group_id', p_invoice_group_id,
    'group_state', btrim(p_group_state), 'reason', v_reason));
  SELECT * INTO v_row FROM public.field_job_billings b WHERE b.returned_by = v_actor AND b.return_key = p_idempotency_key AND b.return_fingerprint = v_fp;
  IF FOUND THEN RETURN v_row.return_result; END IF;
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'return_field_job_invoices', v_actor, v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  IF public._field_job_billing_key_used(p_idempotency_key) THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for something else'; END IF;

  SELECT * INTO v_row FROM public.field_job_billings b WHERE b.job_id = p_job_id AND b.invoice_group_id = p_invoice_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_BILLING_SET_CHANGED: This job has no such set of invoices. Reload the job.'; END IF;
  -- Posting's order: the group, its invoices, then (as voiding does) the job. Making invoices takes the job first, but its
  -- invoices are new, so neither waits for the other.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_invoice_group_id::text, 0));
  PERFORM i.id FROM public.invoices i WHERE i.id = ANY (v_row.invoice_ids) ORDER BY i.id FOR UPDATE;
  PERFORM 1 FROM public.jobs WHERE id = p_job_id FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_actor AND p.is_active;
  SELECT * INTO v_row FROM public.field_job_billings b WHERE b.id = v_row.id FOR UPDATE;
  IF v_row.returned_at IS NOT NULL THEN RAISE EXCEPTION 'FIELD_BILLING_SENT_BACK: These invoices were already sent back.'; END IF;
  -- A payout batch holds the commissions it takes: one being made right now is waited for and seen by the check below.
  PERFORM c.id FROM public.commissions c WHERE c.job_id = p_job_id AND c.invoice_id = ANY (v_row.invoice_ids) ORDER BY c.id FOR UPDATE;
  v_blocker := public._field_job_return_blocker(p_job_id, v_row.invoice_ids, v_actor);
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION '%', CASE v_blocker
      WHEN 'NOTHING_LIVE' THEN 'FIELD_BILLING_SET_CHANGED: Every invoice in this set is already voided or cancelled. Reload the job.'
      WHEN 'OTHER_SET' THEN 'FIELD_BILLING_SET_CHANGED: This is not the job''s current set of invoices. Reload the job.'
      WHEN 'NOT_YOURS' THEN 'INVOICE_SCOPE_DENIED: Only an admin, or the rep every invoice in the set is under, can send it back.'
      WHEN 'POSTED' THEN 'FIELD_BILLING_POSTED: An invoice in this set is posted. Unpost the set first.'
      WHEN 'POSTED_MEMBER_VOIDED' THEN 'FIELD_BILLING_POSTED: One invoice in this set was voided, so the others cannot be unposted. An admin voids the others too, after taking any payment off them and reopening the month if it is closed. The job can then be billed again. One that a returned check was on cannot be voided: the set then stays as it is.'
        || CASE WHEN EXISTS (SELECT 1 FROM public.commissions c WHERE c.job_id = p_job_id AND c.invoice_id = ANY (v_row.invoice_ids) AND c.status = 'paid')
             THEN ' Commissions already paid out stay paid, and the next bill writes new ones in full.' ELSE '' END
      WHEN 'HAS_MONEY' THEN 'FIELD_BILLING_HAS_MONEY: An invoice in this set has a payment, prepay or credit on it. Take that off first.'
      ELSE 'JOB_HAS_BATCHED_COMMISSIONS: this set''s pending commissions are in an active payout batch; void that commission payment first' END;
  END IF;
  IF public._field_job_set_state(v_row.invoice_ids) IS DISTINCT FROM btrim(p_group_state) THEN
    RAISE EXCEPTION 'FIELD_BILLING_SET_CHANGED: An invoice in this set changed. Review it again.';
  END IF;

  SELECT array_agg(i.id ORDER BY i.id) INTO v_live FROM public._field_job_live_invoices(p_job_id) i;
  FOR v_invoice IN SELECT i.* FROM public.invoices i WHERE i.id = ANY (v_live) ORDER BY i.id LOOP
    -- What voiding an unposted job invoice does today, for each of them (that action is admin only).
    UPDATE public.invoices SET status = 'cancelled', void_reason = v_reason, updated_at = now() WHERE id = v_invoice.id;
    IF EXISTS (SELECT 1 FROM public.commissions c WHERE c.job_id = p_job_id AND c.invoice_id = v_invoice.id AND c.status = 'paid') THEN
      INSERT INTO public.notifications(user_id, title, message, notification_type, related_entity_type, related_entity_id)
      SELECT p.id, 'Job invoice sent back — commissions already paid', 'Invoice ' || v_invoice.invoice_number
          || ' was sent back but its commissions were already paid out. They stay paid, and billing the job again writes new ones in full. Review them before the job is billed again.', 'commission_review', 'invoice', v_invoice.id
        FROM public.profiles p WHERE p.role = 'admin' AND p.is_active;
    END IF;
    UPDATE public.commissions SET status = 'cancelled', commission_amount = 0 WHERE job_id = p_job_id AND invoice_id = v_invoice.id AND status = 'pending';
    GET DIAGNOSTICS v_commissions = ROW_COUNT;
    v_all_commissions := v_all_commissions + v_commissions;
    INSERT INTO public.financial_audit_log(operation_type, entity_type, entity_id, actor_user_id, actor_role, old_values, new_values, total_impact_cents, description)
      VALUES ('invoice_cancelled', 'invoice', v_invoice.id, v_actor, v_role, jsonb_build_object('status', v_invoice.status, 'total_cents', v_invoice.total_amount_cents, 'job_id', p_job_id),
        jsonb_build_object('status', 'cancelled', 'void_reason', v_reason, 'invoice_group_id', p_invoice_group_id, 'commissions_cancelled', v_commissions), 0,
        'Cancelled ' || v_invoice.invoice_number || ' (sent back to field job ' || v_job.job_number || ') — ' || v_reason);
  END LOOP;
  UPDATE public.application_records SET invoice_id = NULL WHERE source_type = 'job' AND source_id = p_job_id AND invoice_id = ANY (v_row.invoice_ids);
  -- invoiced -> completed is allowed only under this setting, as every route that reopens a job does.
  PERFORM set_config('app.admin_override', 'true', true);
  UPDATE public.jobs SET status = 'completed', invoice_id = NULL WHERE id = p_job_id;
  -- A job with no commission split before the bill has none again, unless someone gave it one since: it reads its quote's again on the
  -- next bill, corrected or not. Apart, and only then: naming the column looks every person in the split up again, and one who has
  -- left since would stop the send-back.
  UPDATE public.jobs SET commission_split = NULL
   WHERE id = p_job_id AND jsonb_typeof(COALESCE(v_row.basis->'commission_split_before', 'null'::jsonb)) = 'null' AND commission_split = v_row.basis->'commission_split_billed';
  PERFORM set_config('app.admin_override', 'false', true);
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    -- Who and which, not why: more people read the feed than may open the job. The reason is on the job's own record.
    SELECT 'job_invoices_sent_back', 'Job ' || v_job.job_number || ': ' || COALESCE((SELECT p.full_name FROM public.profiles p WHERE p.id = v_actor), 'someone')
      || ' sent back unposted invoice' || CASE WHEN count(*) > 1 THEN 's ' ELSE ' ' END || string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number), v_actor, 'job', p_job_id, v_job.customer_id
      FROM public.invoices i WHERE i.id = ANY (v_live);
  v_result := jsonb_build_object('success', true, 'job_id', p_job_id, 'invoice_group_id', p_invoice_group_id, 'cancelled_invoice_ids', to_jsonb(v_live), 'commissions_cancelled', v_all_commissions);
  UPDATE public.field_job_billings SET returned_by = v_actor, returned_at = clock_timestamp(), return_reason = v_reason, return_key = p_idempotency_key,
    return_fingerprint = v_fp, return_result = v_result WHERE id = v_row.id;
  PERFORM public.save_idempotency(p_idempotency_key, 'return_field_job_invoices', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'return_field_job_invoices', v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 9. get_field_job_invoices: what the job's billing screen reads. The people who may read the preview may read this. No cost.
-- The invoices themselves follow invoices_select (20270505040000): a rep who may not read every invoice of a set sees who billed
-- it and when, and why it was sent back, and no number, amount, status or payer, nor the set's id: posting and unposting take that id.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.get_field_job_invoices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_job public.jobs%ROWTYPE; v_row public.field_job_billings%ROWTYPE; v_set jsonb; v_blocker text; v_post_blocker text; v_seen uuid[];
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view this job''s invoices.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can view this.'; END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  SELECT * INTO v_row FROM public.field_job_billings b
   WHERE b.job_id = p_job_id AND EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id) i WHERE i.id = ANY (b.invoice_ids)) ORDER BY b.billed_at DESC LIMIT 1;
  -- The job's sets this person may read: every invoice in them by the rule on the table; one whose row is gone by who billed it.
  SELECT COALESCE(array_agg(b.id), '{}') INTO v_seen FROM public.field_job_billings b
   WHERE b.job_id = p_job_id AND (public.is_admin() OR NOT EXISTS (SELECT 1 FROM unnest(b.invoice_ids) u(id) LEFT JOIN public.invoices i ON i.id = u.id
     WHERE NOT COALESCE(CASE WHEN i.id IS NULL THEN b.billed_by = v_actor ELSE i.created_by = v_actor OR i.salesman_id = v_actor END, false)));
  IF v_row.id IS NOT NULL AND v_row.id <> ALL (v_seen) THEN
    v_set := jsonb_build_object('hidden', true, 'billed_at', v_row.billed_at,
      'billed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_row.billed_by), 'can_post', false, 'can_send_back', false);
  ELSIF v_row.id IS NOT NULL THEN
    v_blocker := public._field_job_return_blocker(p_job_id, v_row.invoice_ids, v_actor);
    v_post_blocker := public._field_job_post_blocker(v_row.invoice_ids, v_actor);
    v_set := jsonb_build_object('hidden', false, 'invoice_group_id', v_row.invoice_group_id, 'group_state', public._field_job_set_state(v_row.invoice_ids),
      'billed_at', v_row.billed_at, 'billed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_row.billed_by), 'billed_total_cents', v_row.total_cents,
      'can_post', v_post_blocker IS NULL, 'post_blocked_by', v_post_blocker, 'not_billed', public._field_job_not_billed(v_row.id),
      'can_send_back', v_blocker IS NULL, 'send_back_blocked_by', v_blocker,
      'invoices', (SELECT jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number, 'customer_id', i.customer_id,
          'name', (SELECT c.farm_name FROM public.customers c WHERE c.id = i.customer_id), 'total_cents', i.total_amount_cents,
          'under_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = COALESCE(i.salesman_id, i.created_by)),
          'billed_cents', (v_row.basis->'invoices'->(i.id::text)->>'total_cents')::bigint, 'live', x.live, 'status', CASE WHEN i.deleted_at IS NOT NULL THEN 'deleted' ELSE i.status END,
          'edited', x.live AND public._field_job_invoice_as_written(i.id) IS DISTINCT FROM v_row.basis->'invoices'->(i.id::text)) ORDER BY u.n)
        FROM unnest(v_row.invoice_ids) WITH ORDINALITY u(id, n) JOIN public.invoices i ON i.id = u.id
        CROSS JOIN LATERAL (SELECT i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL AS live) x),
      'usage', public._field_job_usage_changed(v_row.id));
  END IF;
  RETURN jsonb_build_object('job_id', p_job_id, 'status', v_job.status, 'start_date', public._field_billing_start_date(),
    -- Only for a job with nothing left to do: what an unfinished one still needs is in the preview.
    'blocked_by', CASE WHEN v_set IS NULL AND (public._field_job_billing_answer(p_job_id)->>'ready')::boolean THEN public._field_job_billing_gate(p_job_id) END, 'set', v_set,
    'earlier_sets', COALESCE((SELECT jsonb_agg(jsonb_build_object('invoice_group_id', CASE WHEN x.seen THEN b.invoice_group_id END, 'billed_at', b.billed_at, 'hidden', NOT x.seen, 'total_cents', CASE WHEN x.seen THEN b.total_cents END,
        'billed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.billed_by), 'sent_back_at', b.returned_at, 'sent_back_reason', b.return_reason,
        'sent_back_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.returned_by),
        'not_billed', CASE WHEN x.seen THEN public._field_job_not_billed(b.id) ELSE '[]'::jsonb END,
        'invoice_numbers', CASE WHEN x.seen THEN (SELECT jsonb_agg(m->'invoice_number' ORDER BY m->>'invoice_number') FROM jsonb_array_elements(b.basis->'made') m) ELSE '[]'::jsonb END) ORDER BY b.billed_at DESC)
      FROM public.field_job_billings b CROSS JOIN LATERAL (SELECT b.id = ANY (v_seen) AS seen) x WHERE b.job_id = p_job_id AND b.id IS DISTINCT FROM v_row.id), '[]'::jsonb));
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 10. A pass a correction adds to an invoiced job is filed as a new spray record: it names the same invoice as the others.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._field_job_record_keeps_invoice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  NEW.invoice_id := (SELECT j.invoice_id FROM public.jobs j WHERE j.id = NEW.source_id);
  -- Whoever sends back, voids or posts holds the invoice and may then want the job, which a correction being finished already holds.
  -- So it does not wait for them: it says so at once.
  IF NEW.invoice_id IS NOT NULL THEN PERFORM 1 FROM public.invoices i WHERE i.id = NEW.invoice_id FOR KEY SHARE NOWAIT; END IF;
  RETURN NEW;
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'FIELD_BILLING_BUSY: Someone is changing this job''s invoices right now. Nothing was saved. Try again in a moment.';
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_record_keeps_invoice() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_job_record_keeps_invoice BEFORE INSERT ON public.application_records
  FOR EACH ROW WHEN (NEW.source_type = 'job' AND NEW.job_applied_record_id IS NOT NULL AND NEW.invoice_id IS NULL)
  EXECUTE FUNCTION public._field_job_record_keeps_invoice();

-- ---------------------------------------------------------------------------------------------------------------
-- 11. Four of today's functions, with conditions for tank-stock jobs only. Every other invoice and job: as before.
-- ---------------------------------------------------------------------------------------------------------------
-- The invoice editor (20270416180000's body). On a tank-stock job's invoice a save stops after the header: it never takes the lines out,
-- writes them again and works the commissions out again. Refused, with nothing saved: a changed line, a version that is missing or not
-- the saved one, a new date after today, and a deleted invoice.
CREATE OR REPLACE FUNCTION public._save_invoice_lineage_unaware_impl_20260827(p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid(); v_invoice_id uuid; v_is_new boolean := false; v_item jsonb;
  v_total_cents bigint := 0; v_qty numeric; v_unit_price bigint; v_extended bigint;
  v_cost_cents bigint; v_product record; v_order_id uuid; v_blend_id uuid; v_existing jsonb;
  v_total_cost bigint := 0;
  v_is_field boolean := false;
  v_is_fee boolean;
  v_from_scratch boolean := false;  -- Goal 3 (20261021050000)
  v_charge_type text;               -- Goal 3 (20261021050000)
  -- #13: each order-linked line of this draft, keyed by line id, before the rebuild.
  v_kept jsonb := '{}'::jsonb;
  v_kept_line jsonb;
  v_order_item_id uuid;
  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): each product line of a job's owner invoice, by line id.
  v_job_cents jsonb := '{}'::jsonb;
  v_job_line jsonb;
  -- Field job billing: whether this is a tank-stock job's invoice, and its date before this save.
  v_tank_job boolean := false;
  v_was_date date;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT (is_admin() OR is_sales_rep() OR public.is_office()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save invoices';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_invoice');
    IF v_existing IS NOT NULL THEN RETURN (v_existing->>'invoice_id')::uuid; END IF;
  END IF;

  v_invoice_id := (p_invoice->>'id')::uuid;
  v_order_id := (p_invoice->>'order_id')::uuid;
  v_blend_id := (p_invoice->>'blend_ticket_id')::uuid;

  IF v_invoice_id IS NULL THEN
    -- PARKED-002 (codex-driven cycle 1 #1 MED): credit memos must come exclusively
    -- from issue_return_credit (the ONLY caller that derives the credit from a
    -- 'received' return and gates on check_period_open). save_invoice's NEW-invoice
    -- branch otherwise allows an admin/sales-rep to forge a posted credit memo by
    -- riding on the enforce_invoice_draft_on_insert credit_memo exemption. Reject
    -- BEFORE the order/blend check so the error surfaced is the intent-mismatch one.
    IF (p_invoice->>'invoice_type') = 'credit_memo' THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;
    -- Manual miscellaneous charges are the one controlled orderless invoice
    -- type. Chemical sales still require a source order/blend ticket.
    IF v_order_id IS NULL
       AND v_blend_id IS NULL
       AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') <> 'misc_charge' THEN
      RAISE EXCEPTION 'Invoices must link to an order or blend ticket. Provide order_id or blend_ticket_id in p_invoice payload.';
    END IF;
    IF COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') = 'misc_charge'
       AND COALESCE(NULLIF(p_invoice->>'status', ''), 'draft') <> 'draft' THEN
      RAISE EXCEPTION 'MISC_CHARGE_MUST_START_DRAFT: orderless miscellaneous charges must be reviewed before posting';
    END IF;
    v_is_new := true;
    INSERT INTO invoices (order_id, blend_ticket_id, customer_id, invoice_type, status, season, salesman_id,
      invoice_date, due_date, payment_terms, purchase_order_ref, header_notes, footer_notes, total_amount_cents, created_by)
    VALUES (v_order_id, v_blend_id, (p_invoice->>'customer_id')::uuid,
      COALESCE(p_invoice->>'invoice_type', 'chemical_sale'),
      COALESCE(p_invoice->>'status', 'draft'),
      -- Season follows the SAME date this row is stamped with (2026-09-04). It previously read
      -- the current-season helper, which is compute_season of the UTC current-date built-in --
      -- an INDEPENDENT clock read of the UTC calendar day. From 7 pm America/Chicago on 2026-09-30
      -- the helper returns 2027 while the line below stamps invoice_date 2026-09-30 (season 2026),
      -- and season drives customer_application_rates lookups and year-end statements.
      -- A caller-supplied season still wins; only the fallback changes. This is the INSERT path:
      -- the UPDATE path below still keeps whatever season the row already carries.
      COALESCE((p_invoice->>'season')::int,
               compute_season(COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date))),
      (p_invoice->>'salesman_id')::uuid,
      COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date),  -- fallback is the America/Chicago business date, never UTC (2026-09-03)
      (p_invoice->>'due_date')::date,
      NULLIF(btrim(COALESCE(p_invoice->>'payment_terms', '')), ''),
      p_invoice->>'purchase_order_ref',
      p_invoice->>'header_notes',
      p_invoice->>'footer_notes',
      0, v_actor) RETURNING id INTO v_invoice_id;
  ELSE
    -- An orderless miscellaneous charge must remain a miscellaneous charge.
    -- The edit payload does not carry source IDs, so enforce this against the
    -- stored invoice rather than trusting the client to keep the type locked.
    IF EXISTS (
      SELECT 1
       FROM invoices
       WHERE id = v_invoice_id
         AND invoice_type = 'misc_charge'
         AND order_id IS NULL
         AND blend_ticket_id IS NULL
         AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), invoice_type) <> 'misc_charge'
    ) THEN
      RAISE EXCEPTION 'ORDERLESS_INVOICE_TYPE_LOCKED: an orderless miscellaneous charge cannot be reclassified';
    END IF;

    -- PARKED-002 (Codex r3): EXPLICIT pre-UPDATE guard on the credit_memo boundary.
    -- A silent CASE-keep would swallow an attempted chemical_sale -> credit_memo flip
    -- (other payload fields still save) so the caller never sees the rejection. Fail
    -- LOUDLY with CREDIT_MEMO_VIA_SAVE_INVOICE whenever OLD or NEW crosses 'credit_memo'.
    -- Mirrors how enforce_field_application_type_lock errors on its boundary cross,
    -- except this is RPC-side because credit_memo is born 'posted' and the trigger only
    -- fires on UPDATE OF invoice_type (a posted credit_memo never gets here at all).
    -- PARKED-002 (Codex r4): drop the status filter — surface the boundary cross even
    -- when the target invoice is posted/voided/etc. The existing post-UPDATE
    -- "NOT EXISTS ... status IN ('draft','unposted')" path would otherwise silently
    -- no-op a posted-invoice credit_memo attempt; the caller deserves a clear error.
    IF EXISTS (
      SELECT 1 FROM invoices
       WHERE id = v_invoice_id
         AND (
              invoice_type = 'credit_memo'
           OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
         )
         AND invoice_type IS DISTINCT FROM COALESCE(p_invoice->>'invoice_type', invoice_type)
    ) THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;

    SELECT true, i.invoice_date INTO v_tank_job, v_was_date
      FROM invoices i JOIN jobs j ON j.id = i.job_id
     WHERE i.id = v_invoice_id AND i.invoice_type = 'field_application' AND j.stock_path = 'batch' FOR NO KEY UPDATE OF i;
    v_tank_job := COALESCE(v_tank_job, false);
    IF v_tank_job AND public.is_office() THEN  -- as below, and before anything that would tell them to reload
      RAISE EXCEPTION 'OFFICE_FIELD_INVOICE_REFUSED: a field application invoice is saved by an admin or sales rep';
    END IF;
    -- The version covers the customer's payment terms, and the due date follows them: held from here on, after the invoice, as posting does.
    IF v_tank_job THEN PERFORM 1 FROM customers c WHERE c.id = (SELECT i.customer_id FROM invoices i WHERE i.id = v_invoice_id) FOR SHARE; END IF;
    -- Read under that row's lock, before anything is written: a tank-stock job's invoice is not saved once deleted, nor from a screen
    -- whose copy is not the saved one (posted, sent back, paid or saved since), nor from one that does not say which copy it has.
    IF v_tank_job AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = v_invoice_id AND i.deleted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'FIELD_BILLING_INVOICE_DELETED: This invoice was deleted after you opened it. Nothing was saved. Go back to the job to see its invoices.';
    END IF;
    IF v_tank_job AND (p_invoice->>'expected_version') IS DISTINCT FROM public._invoice_post_version(v_invoice_id) THEN
      RAISE EXCEPTION 'FIELD_BILLING_INVOICE_CHANGED: This invoice changed since you opened it. Reload and try again.';
    END IF;

    UPDATE invoices SET
      customer_id = CASE WHEN invoice_type = 'field_application'
                         THEN customer_id
                         ELSE COALESCE((p_invoice->>'customer_id')::uuid, customer_id) END,
      -- PARKED-002 (Codex r2): symmetric lock — credit_memo is a SEGREGATION boundary like
      -- field_application. The pre-UPDATE guard above ALREADY rejected any cross-boundary
      -- attempt with CREDIT_MEMO_VIA_SAVE_INVOICE; this CASE is the second-line invariant
      -- so a bug in the guard can't silently let the column flip. Stacks on top of DELTA-F.
      invoice_type = CASE
        WHEN invoice_type = 'field_application'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'field_application'
        THEN invoice_type
        WHEN invoice_type = 'credit_memo'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
        THEN invoice_type
        ELSE COALESCE(p_invoice->>'invoice_type', invoice_type) END,
      season = CASE WHEN v_tank_job THEN season ELSE COALESCE((p_invoice->>'season')::int, season) END,
      salesman_id = (p_invoice->>'salesman_id')::uuid,
      invoice_date = COALESCE((p_invoice->>'invoice_date')::date, invoice_date),
      due_date = CASE WHEN p_invoice ? 'due_date' THEN (p_invoice->>'due_date')::date ELSE due_date END,
      payment_terms = CASE WHEN p_invoice ? 'payment_terms' THEN NULLIF(btrim(p_invoice->>'payment_terms'), '') ELSE payment_terms END,
      purchase_order_ref = p_invoice->>'purchase_order_ref',
      header_notes = p_invoice->>'header_notes',
      footer_notes = p_invoice->>'footer_notes',
      updated_at = now()
    WHERE id = v_invoice_id AND status IN ('draft', 'unposted');
  END IF;

  IF NOT v_is_new THEN
    -- Posted, voided or cancelled since it was opened (Sol, M8 round 2): refuse, never a silent "saved".
    IF NOT EXISTS (SELECT 1 FROM invoices WHERE id = v_invoice_id AND status IN ('draft', 'unposted')) THEN
      RAISE EXCEPTION 'INVOICE_SAVE_NOT_DRAFT: this invoice is no longer a draft (it was posted, voided or cancelled after you opened it); nothing was saved. Reload it to see the current version'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  v_is_field := (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application';
  -- M8: Office bills chemical sales and charges; a field application invoice is saved by an admin or sales rep.
  IF v_is_field AND public.is_office() THEN
    RAISE EXCEPTION 'OFFICE_FIELD_INVOICE_REFUSED: a field application invoice is saved by an admin or sales rep';
  END IF;

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE v_share_n int; v_has_ovr boolean;
    BEGIN
      SELECT count(*), COALESCE(bool_or(price_per_acre_cents IS NOT NULL), false)
        INTO v_share_n, v_has_ovr
        FROM invoice_shares WHERE invoice_id = v_invoice_id;
      IF v_share_n > 1 OR v_has_ovr THEN
        RAISE EXCEPTION 'FIELD_INVOICE_SPLIT_LOCKED: this field invoice is split across growers (or has a fixed-price grower) — void and reissue to change it';
      END IF;
    END;
  END IF;

  -- Goal 3 (Mason, 2026-10-14 6e; 2026-10-15): an invoice made from scratch -- a misc_charge or
  -- chemical_sale invoice with no order and no delivery behind it -- carries no product lines.
  -- Each of its lines is a typed charge line (freight, application fee, service, other) with a
  -- description and an amount. Judged on the stored row after the header write above, so a new
  -- and an edited invoice are treated alike. The invoice_items trigger
  -- trg_refuse_from_scratch_invoice_product_lines enforces the product half on every other path.
  SELECT i.invoice_type IN ('misc_charge', 'chemical_sale')
         AND i.order_id IS NULL
         AND i.delivery_id IS NULL
    INTO v_from_scratch
    FROM invoices i
   WHERE i.id = v_invoice_id;
  IF v_from_scratch THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'product_id'), '') IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_PRODUCT_LINE_REFUSED: an invoice with no order or delivery cannot carry product lines; sell product through an order or a quick delivery'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'charge_type'), '') IS NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_CHARGE_TYPE_REQUIRED: every line on an invoice with no order or delivery must be a charge line with a type (freight, application fee, service, other)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Field job billing. A tank-stock job's invoice is not given a date after today (an unchanged one passes).
  IF v_tank_job AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = v_invoice_id AND i.invoice_date IS DISTINCT FROM v_was_date
                               AND i.invoice_date > (now() AT TIME ZONE 'America/Chicago')::date) THEN
    RAISE EXCEPTION 'FIELD_BILLING_DATE_IN_FUTURE: The invoice date cannot be after today. Nothing was saved. Pick today or an earlier date.';
  END IF;

  -- A tank-stock job's billed lines are locked (Mason, 2026-12-25). A save of its invoice is a save of the header above and nothing
  -- more: the lines, their cents and cost, the share and the commissions stay as billed, and a line added, removed or changed is
  -- refused. What each line says is one list, shared with "Invoice edited" (_field_job_line_says); what counts is the order, not the
  -- stored number.
  IF v_tank_job THEN
    IF (
      SELECT jsonb_agg(jsonb_build_array(ii.id, public._field_job_line_says(to_jsonb(ii))) ORDER BY ii.sort_order, ii.id)
        FROM invoice_items ii WHERE ii.invoice_id = v_invoice_id
    ) IS DISTINCT FROM (
      SELECT jsonb_agg(jsonb_build_array(s.item->>'id', public._field_job_line_says(s.item)) ORDER BY s.n) FROM jsonb_array_elements(p_items) WITH ORDINALITY s(item, n)
    ) THEN
      RAISE EXCEPTION 'FIELD_BILLING_LINES_LOCKED: This invoice bills a field job, so its lines cannot be changed here. Nothing was saved. To fix a line, send the set back, fix the job and bill again.';
    END IF;
    -- A new date is refused, as below, once a commission of this invoice is in a payout or paid.
    IF EXISTS (SELECT 1 FROM invoices i WHERE i.id = v_invoice_id AND i.invoice_date IS DISTINCT FROM v_was_date) THEN
      IF EXISTS (SELECT 1 FROM commissions c JOIN commission_payment_items cpi ON cpi.commission_id = c.id JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                  WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL AND c.status = 'pending' AND cp.status <> 'voided') THEN
        RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this invoice''s pending commissions are in an active payout batch — void that commission payment before editing';
      END IF;
      IF EXISTS (SELECT 1 FROM commissions c WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL AND c.status = 'paid') THEN
        RAISE EXCEPTION 'JOB_COMMISSIONS_PAID: this invoice''s commissions were already paid out — void that commission payment before editing the invoice';
      END IF;
    END IF;
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'save_invoice', jsonb_build_object('invoice_id', v_invoice_id, 'is_new', false));
    END IF;
    RETURN v_invoice_id;
  END IF;

  -- #13 (bug list): a draft is rebuilt line by line, and a product line used to take today's
  -- product cost. An order-linked line saved back as the same product and unit keeps the cost it
  -- was invoiced at and its order line, so a later cost change neither re-costs the draft nor
  -- makes the below-cost check refuse a note edit. Only a line no larger than it was saved keeps
  -- them, and each saved line is kept once. d8/15 (Mason, 2026-11-22/23; Taha, 2026-12-01): a line
  -- whose price changed keeps them too, so the below-cost check sees the order line and judges a
  -- lower price against the kept cost; a re-save still cannot lower a price without the check.
  SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
           'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
           'unit_size', ii.unit_size, 'cost_cents', ii.cost_cents,
           'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents)), '{}'::jsonb)
    INTO v_kept
    FROM invoice_items ii
   WHERE ii.invoice_id = v_invoice_id
     AND ii.order_item_id IS NOT NULL
     AND ii.quantity > 0;

  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): Create Invoice shares a job line's cents between its
  -- owners' invoices, so an owner's line can differ from round(quantity x price). A line of such an invoice saved back as
  -- the same product in the same unit at its saved quantity and unit price keeps its stored cents (once per saved line),
  -- the way S16b keeps an order line's; a changed unit, quantity or price is re-rounded as before.
  IF v_is_field AND EXISTS (SELECT 1 FROM invoices i
                             WHERE i.id = v_invoice_id AND i.job_id IS NOT NULL AND i.invoice_group_id IS NOT NULL) THEN
    SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
             'product_id', ii.product_id, 'unit_size', ii.unit_size, 'quantity', ii.quantity,
             'unit_price_cents', ii.unit_price_cents, 'extended_cents', ii.extended_cents)), '{}'::jsonb)
      INTO v_job_cents
      FROM invoice_items ii
     WHERE ii.invoice_id = v_invoice_id
       AND ii.product_id IS NOT NULL
       AND NOT COALESCE(ii.is_application_fee, false);
  END IF;

  DELETE FROM invoice_items WHERE invoice_id = v_invoice_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Invoice line item quantity must be greater than zero'; END IF;
    v_unit_price := COALESCE((v_item->>'unit_price_cents')::bigint, 0);
    v_is_fee := COALESCE((v_item->>'is_application_fee')::boolean, false) AND (v_item->>'product_id') IS NULL;
    v_extended := ROUND(v_qty * v_unit_price)::bigint;
    IF v_is_fee
       AND (v_item->>'extended_cents') IS NOT NULL
       AND ABS((v_item->>'extended_cents')::bigint - v_extended) <= CEIL(v_qty)::bigint + 1 THEN
      v_extended := (v_item->>'extended_cents')::bigint;
    END IF;
    -- Keyed by the id as a uuid, so any spelling Postgres accepts finds its line. Only on a job owner invoice being
    -- edited, whose line ids _save_invoice_scoped_impl has already cast and checked, so the cast cannot fail here.
    v_job_line := CASE WHEN v_job_cents <> '{}'::jsonb AND NULLIF(v_item->>'id', '') IS NOT NULL
                       THEN v_job_cents -> ((v_item->>'id')::uuid)::text END;
    IF v_job_line IS NOT NULL THEN
      v_job_cents := v_job_cents - ((v_item->>'id')::uuid)::text;  -- used up by the first entry with its id, kept or not
      IF (v_job_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
         AND (v_job_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
         AND (v_job_line->>'quantity')::numeric = v_qty
         AND (v_job_line->>'unit_price_cents')::bigint = v_unit_price THEN
        v_extended := (v_job_line->>'extended_cents')::bigint;
      END IF;
    END IF;
    v_cost_cents := COALESCE((v_item->>'cost_cents')::bigint, 0);
    IF (v_item->>'product_id') IS NOT NULL AND NOT v_is_field THEN
      SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::uuid;
      IF FOUND AND v_product.current_cost IS NOT NULL THEN
        v_cost_cents := (v_product.current_cost * 100)::bigint;
      END IF;
    END IF;
    v_kept_line := v_kept -> lower(NULLIF(v_item->>'id', ''));
    IF v_kept_line IS NOT NULL THEN
      v_kept := v_kept - lower(v_item->>'id');  -- the first entry with a saved line's id uses it up, kept or not
    END IF;
    v_order_item_id := NULL;
    IF v_kept_line IS NOT NULL AND NOT v_is_field
       AND (v_kept_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
       AND (v_kept_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
       AND v_qty <= (v_kept_line->>'quantity')::numeric THEN
      v_cost_cents := (v_kept_line->>'cost_cents')::bigint;
      v_order_item_id := (v_kept_line->>'order_item_id')::uuid;
    END IF;
    -- A charge line carries no cost (Mason, 2026-10-15); the shape CHECK refuses anything else.
    v_charge_type := NULLIF(btrim(v_item->>'charge_type'), '');
    IF v_charge_type IS NOT NULL THEN
      v_cost_cents := 0;
    END IF;
    INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents,
      cost_cents, sort_order, rate_per_acre, acres, unit_size, notes,
      rate_unit, is_application_fee, total_applied, total_applied_unit,
      total_applied_gl_lb, gl_lb_unit, epa_registration, product_form,
      price_source, quoted_price_cents, charge_type, order_item_id)
    VALUES (v_invoice_id, (v_item->>'product_id')::uuid,
      COALESCE(v_item->>'description', ''),
      v_qty, v_unit_price, v_extended, v_cost_cents,
      COALESCE((v_item->>'sort_order')::int, 0),
      (v_item->>'rate_per_acre')::numeric, (v_item->>'acres')::numeric,
      v_item->>'unit_size', v_item->>'notes',
      v_item->>'rate_unit',
      v_is_fee,
      (v_item->>'total_applied')::numeric,
      v_item->>'total_applied_unit',
      (v_item->>'total_applied_gl_lb')::numeric,
      v_item->>'gl_lb_unit',
      v_item->>'epa_registration',
      v_item->>'product_form',
      CASE WHEN v_item->>'price_source' IN ('quoted','tier','manual') THEN v_item->>'price_source' ELSE NULL END,
      (v_item->>'quoted_price_cents')::bigint,
      v_charge_type,
      v_order_item_id);
    v_total_cents := v_total_cents + v_extended;
    v_total_cost := v_total_cost + CASE
      WHEN v_is_fee THEN v_cost_cents
      ELSE ROUND(v_cost_cents * v_qty)::bigint END;
  END LOOP;

  UPDATE invoices SET total_amount_cents = v_total_cents,
    total_cost_cents = CASE WHEN invoice_type = 'field_application' THEN v_total_cost ELSE total_cost_cents END,
    updated_at = now()
  WHERE id = v_invoice_id AND status IN ('draft', 'unposted');

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    WITH s AS (
      SELECT id, COALESCE(amount_cents, 0) AS amount_cents,
             row_number() OVER (ORDER BY is_primary DESC, sort_order, id) AS rn,
             SUM(COALESCE(amount_cents, 0)) OVER () AS tot
      FROM invoice_shares WHERE invoice_id = v_invoice_id
    ),
    alloc AS (
      SELECT id, rn,
             CASE WHEN tot > 0 THEN ROUND(v_total_cents * amount_cents / tot)::bigint
                  WHEN rn = 1 THEN v_total_cents ELSE 0 END AS part
      FROM s
    ),
    recon AS (
      SELECT id, rn, part, v_total_cents - COALESCE(SUM(part) OVER (), 0) AS rem
      FROM alloc
    )
    UPDATE invoice_shares isr
       SET amount_cents = r.part + CASE WHEN r.rn = 1 THEN r.rem ELSE 0 END
      FROM recon r WHERE isr.id = r.id;
  END IF;

  -- U8<<< (Codex R2 P1): a job-born field_application invoice stays editable while
  -- draft/unposted, and the items rewrite above changes chemical-line profit without
  -- touching the pending job commissions minted at transfer time. Recompute them from
  -- the just-written lines — the exact mirror of update_order_items' commission-
  -- recompute-on-edit (20260617040000), including its batch-freeze guard. Scoped by
  -- commissions.invoice_id (generation-precise): order-channel rows and other
  -- generations are untouched, and a non-job invoice simply matches zero rows.
  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE
      v_u8_profit numeric;
    BEGIN
      -- Codex R6 P2: an edit while any of this generation's pending commissions sit
      -- in an active payout batch would leave that batch stale (post_commission_payment
      -- pays the OLD amount) — block, mirroring the reversal paths' guard.
      IF EXISTS (
        SELECT 1 FROM commissions c
        JOIN commission_payment_items cpi ON cpi.commission_id = c.id
        JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL
          AND c.status = 'pending' AND cp.status <> 'voided'
      ) THEN
        RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this invoice''s pending commissions are in an active payout batch — void that commission payment before editing';
      END IF;
      -- Codex R7 P1: commissions already PAID against this still-unposted invoice
      -- must also block the edit — the recompute below only touches pending rows,
      -- so an edit would silently strand the paid ledger on the old profit. Fully
      -- recoverable: void the commission payment (rows reset to pending because
      -- this invoice is live), edit, then re-batch.
      IF EXISTS (
        SELECT 1 FROM commissions c
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL AND c.status = 'paid'
      ) THEN
        RAISE EXCEPTION 'JOB_COMMISSIONS_PAID: this invoice''s commissions were already paid out — void that commission payment before editing the invoice';
      END IF;

      -- Codex R6 P2: COGS per line is cost_cents × quantity (save_invoice stores
      -- per-unit cost — the SAME math its own v_total_cost uses); transfer-minted
      -- lines carry quantity=1 with line-total cost, so ×1 is identical there.
      SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - ROUND(COALESCE(ii.cost_cents, 0) * COALESCE(ii.quantity, 1))::bigint), 0)::numeric / 100.0
        INTO v_u8_profit
      FROM invoice_items ii
      WHERE ii.invoice_id = v_invoice_id
        AND COALESCE(ii.is_application_fee, false) = false
        AND ii.product_id IS NOT NULL;

      UPDATE commissions c
         SET order_profit      = ROUND(COALESCE(v_u8_profit, 0), 2),
             commission_amount = calc.new_amount
        FROM (
          SELECT x.id,
                 -- Codex R5 P2: mirror the mint's last-row penny reconciliation so the
                 -- recomputed rows sum EXACTLY to the rounded profit (a 33.33/33.33/33.34
                 -- split of $0.02 must not round up to $0.03). Only safe when the eligible
                 -- pending rows ARE the whole generation (x.cnt = x.cnt_all, and cnt_all
                 -- counts EVERY non-deleted row of the generation regardless of status —
                 -- drift-review R6 H1: a sibling already PAID via a posted batch must
                 -- force the per-row fallback, or the last pending row would absorb the
                 -- paid recipient's entire share, not a penny). The mixed case keeps the
                 -- per-row math (update_order_items parity).
                 CASE WHEN x.rn = x.cnt AND x.cnt = x.cnt_all THEN
                     GREATEST(ROUND(COALESCE(v_u8_profit, 0), 2), 0)
                     - COALESCE(SUM(compute_commission_amount(v_u8_profit, x.split_percentage))
                         OVER (ORDER BY x.rn ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
                   ELSE compute_commission_amount(v_u8_profit, x.split_percentage)
                 END AS new_amount
          FROM (
            SELECT c2.id, c2.split_percentage,
                   row_number() OVER (ORDER BY c2.id) AS rn,
                   count(*) OVER () AS cnt,
                   (SELECT count(*) FROM commissions c3
                     WHERE c3.invoice_id = v_invoice_id AND c3.job_id IS NOT NULL
                       AND c3.deleted_at IS NULL) AS cnt_all
            FROM commissions c2
            WHERE c2.invoice_id = v_invoice_id
              AND c2.job_id IS NOT NULL
              AND c2.status = 'pending'
              AND c2.deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM commission_payment_items cpi
                JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                WHERE cpi.commission_id = c2.id AND cp.status <> 'voided'
              )
          ) x
        ) calc
       WHERE c.id = calc.id;
    END;
  END IF;
  -- >>>U8

  IF v_is_new THEN
    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('invoice_created',
      'Invoice ' || (SELECT invoice_number FROM invoices WHERE id = v_invoice_id) || ' created',
      v_actor, 'invoice', v_invoice_id, (p_invoice->>'customer_id')::uuid);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_invoice', jsonb_build_object('invoice_id', v_invoice_id, 'is_new', v_is_new));
  END IF;

  RETURN v_invoice_id;
END;
$function$;
REVOKE ALL ON FUNCTION public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;

-- "Return to scheduling" (20260707140000's body): tank-stock jobs go back through Send back.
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
REVOKE ALL ON FUNCTION public._transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

-- The field application invoice screen's two header saves (20261120100000's and 20260630190000's bodies) ask this just before they write:
-- a tank-stock job's invoice is refused for everyone, and nothing in the same save is written. Whoever may open the invoice is told where
-- to change it; anyone else gets the action's own answer for an invoice it does not find.
CREATE FUNCTION public._refuse_field_job_invoice_side_save(p_invoice_ids uuid[], p_what text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE v_theirs boolean; v_others integer;
BEGIN
  SELECT bool_or(public.is_admin() OR i.created_by = auth.uid() OR i.salesman_id = auth.uid()) FILTER (WHERE t.tank),
         count(*) FILTER (WHERE NOT t.tank AND i.invoice_type = 'field_application' AND i.status IN ('draft', 'unposted'))
    INTO v_theirs, v_others
    FROM public.invoices i
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = i.job_id AND j.stock_path = 'batch') AS tank) t
   WHERE i.id = ANY (p_invoice_ids)
  HAVING bool_or(t.tank);
  IF NOT FOUND THEN RETURN; END IF;
  IF v_theirs THEN
    RAISE EXCEPTION 'FIELD_BILLING_OWN_PAGE: This invoice bills a field job, so it is changed on its own page. Nothing was saved. Open it from the job to change its notes, terms or PO number. Its spray details come from the job.';
  END IF;
  RAISE EXCEPTION '% affected % of % invoice(s) — some are not editable field-application invoices', p_what, v_others, cardinality(p_invoice_ids);
END;
$function$;
CREATE OR REPLACE FUNCTION public._update_field_app_invoice_billing_replay_impl_20261015(
  p_invoice_ids        uuid[],
  p_purchase_order_ref text DEFAULT NULL,
  p_payment_terms      text DEFAULT NULL,
  p_header_notes       text DEFAULT NULL,
  p_due_date           date DEFAULT NULL,
  p_footer_notes       text DEFAULT NULL,
  p_internal_notes     text DEFAULT NULL,
  -- Per-invoice discount map: { "<invoice_id>": { "amount_cents": <bigint>, "date": "<YYYY-MM-DD|null>" }, ... }
  -- Any id absent from the map keeps amount 0 / date NULL (the column defaults).
  p_discounts          jsonb DEFAULT '{}'::jsonb,
  p_performed_by       uuid DEFAULT NULL,
  p_idempotency_key    text DEFAULT NULL,
  -- KI-14 per-invoice terms: { "<invoice_id>": { "payment_terms": <text|null>, "due_date": "<YYYY-MM-DD|null>" }, ... }
  -- with exactly one entry per id. A due_date is a typed date; NULL follows the terms.
  p_terms_by_invoice   jsonb DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_expected int;
  v_updated  int;
  v_existing jsonb;
  v_result   jsonb;
  v_disc     jsonb := COALESCE(p_discounts, '{}'::jsonb);
  v_terms    jsonb := p_terms_by_invoice;
  v_id       uuid;
  v_amount   bigint;
  v_entry    jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match the authenticated user';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save invoice billing details';
  END IF;

  v_expected := COALESCE(array_length(p_invoice_ids, 1), 0);
  IF v_expected = 0 THEN
    RAISE EXCEPTION 'At least one invoice id is required';
  END IF;

  -- Validate any supplied discount amounts up-front (non-negative; matches the
  -- column CHECK). A blank/absent entry leaves the column at 0 (off).
  FOR v_id, v_amount IN
    SELECT key::uuid, COALESCE((value->>'amount_cents')::bigint, 0)
      FROM jsonb_each(v_disc)
  LOOP
    IF v_amount < 0 THEN
      RAISE EXCEPTION 'Discount Earned cannot be negative for invoice %', v_id;
    END IF;
  END LOOP;

  -- KI-14: per-invoice terms, when sent, must name every invoice exactly once,
  -- and replace the uniform terms/date.
  IF v_terms IS NOT NULL AND jsonb_typeof(v_terms) <> 'null' THEN
    IF jsonb_typeof(v_terms) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: per-invoice terms must be an object' USING ERRCODE = '22023';
    END IF;
    IF p_payment_terms IS NOT NULL OR p_due_date IS NOT NULL THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: send terms per invoice or for all invoices, not both' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(v_terms)) <> (SELECT count(DISTINCT x) FROM unnest(p_invoice_ids) x)
       OR EXISTS (SELECT 1 FROM unnest(p_invoice_ids) x WHERE NOT (v_terms ? x::text)) THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: per-invoice terms must have exactly one entry for each invoice' USING ERRCODE = '22023';
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_each(v_terms) LOOP
      IF jsonb_typeof(v_entry) IS DISTINCT FROM 'object'
         OR NOT (v_entry ? 'payment_terms' AND v_entry ? 'due_date')
         OR jsonb_typeof(v_entry -> 'payment_terms') NOT IN ('string', 'null')
         OR jsonb_typeof(v_entry -> 'due_date') NOT IN ('string', 'null')
         OR (v_entry ->> 'due_date') !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: each invoice needs payment_terms and due_date (YYYY-MM-DD or null)' USING ERRCODE = '22023';
      END IF;
      PERFORM (v_entry ->> 'due_date')::date;   -- refuses an impossible date such as 2026-02-30
    END LOOP;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'update_field_app_invoice_billing';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- An app tab opened before per-invoice terms sends no map: its uniform terms/due date are ignored and each
  -- invoice keeps its own (Mason, 2026-11-06); the PO, notes and discounts still save.
  IF jsonb_typeof(v_terms) = 'null' THEN v_terms := NULL; END IF;

  PERFORM 1 FROM invoices WHERE id = ANY(p_invoice_ids) ORDER BY id FOR UPDATE;

  PERFORM public._refuse_field_job_invoice_side_save(p_invoice_ids, 'Invoice billing update');

  -- Header fields apply uniformly; the discount and the terms are resolved per invoice.
  -- Only editable field-application invoices.
  UPDATE invoices i SET
    purchase_order_ref    = p_purchase_order_ref,
    payment_terms         = CASE WHEN v_terms IS NULL THEN i.payment_terms
                                 ELSE NULLIF(btrim(v_terms -> i.id::text ->> 'payment_terms'), '') END,
    header_notes          = p_header_notes,
    due_date              = CASE WHEN v_terms IS NULL THEN i.due_date
                                 ELSE (v_terms -> i.id::text ->> 'due_date')::date END,
    due_date_is_custom    = CASE WHEN v_terms IS NULL THEN i.due_date_is_custom
                                 ELSE (v_terms -> i.id::text ->> 'due_date') IS NOT NULL END,
    footer_notes          = p_footer_notes,
    internal_notes        = p_internal_notes,
    discount_earned_cents = COALESCE((v_disc -> i.id::text ->> 'amount_cents')::bigint, 0),
    discount_date         = (v_disc -> i.id::text ->> 'date')::date,
    updated_at            = now()
  WHERE i.id = ANY(p_invoice_ids)
    AND i.invoice_type = 'field_application'
    AND i.status IN ('draft', 'unposted');
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'Invoice billing update affected % of % invoice(s) — some are not editable field-application invoices', v_updated, v_expected;
  END IF;

  v_result := jsonb_build_object('updated', v_updated);

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'update_field_app_invoice_billing', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public._update_field_app_applied_info_replay_impl_20261015(
  p_invoice_ids uuid[],
  p_wind_direction text DEFAULT NULL::text,
  p_temperature_text text DEFAULT NULL::text,
  p_applicator_name text DEFAULT NULL::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  -- Structured START/END weather (Stage 1). NULL-default so the original 6-arg
  -- callers keep working unchanged; written only when p_update_weather = TRUE.
  p_start_temp_f numeric DEFAULT NULL::numeric,
  p_start_wind_mph numeric DEFAULT NULL::numeric,
  p_start_wind_direction text DEFAULT NULL::text,
  p_start_humidity_pct numeric DEFAULT NULL::numeric,
  p_start_weather_time time DEFAULT NULL::time,
  p_start_weather_source text DEFAULT NULL::text,
  p_end_temp_f numeric DEFAULT NULL::numeric,
  p_end_wind_mph numeric DEFAULT NULL::numeric,
  p_end_wind_direction text DEFAULT NULL::text,
  p_end_humidity_pct numeric DEFAULT NULL::numeric,
  p_end_weather_time time DEFAULT NULL::time,
  p_end_weather_source text DEFAULT NULL::text,
  p_weather_manual_override boolean DEFAULT NULL::boolean,
  p_update_weather boolean DEFAULT false,
  -- New (additive) diluent / carrier-water rate per acre. NULL-default so the
  -- existing callers keep working unchanged; passing p_update_diluent = TRUE writes
  -- the column (NULL there = an intentional clear, mirroring the weather sentinel).
  p_diluent_rate_gpa numeric DEFAULT NULL::numeric,
  -- Sentinel: only TRUE callers (the field-app invoice UI) intend to write the
  -- diluent column. A stale OLD-bundle tab calls a shorter form where this defaults
  -- to FALSE, so its NULL diluent param is NOT written — the recorded rate is
  -- preserved (a NULL-param "omitted" must not erase a captured rate). When TRUE,
  -- the column is written exactly as passed (NULL there = an intentional clear).
  p_update_diluent boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_expected int;
  v_updated  int;
  v_existing jsonb;
  v_result   jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match the authenticated user';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save applied info';
  END IF;

  v_expected := COALESCE(array_length(p_invoice_ids, 1), 0);
  IF v_expected = 0 THEN
    RAISE EXCEPTION 'At least one invoice id is required';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'update_field_app_applied_info';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- Validate the structured weather at the RPC layer (equivalent to job_applied_records'
  -- DB CHECKs, but kept OFF the invoices money table — invoices must not gain a new CHECK).
  -- Reject only physically-impossible values; NULLs (unentered) always pass. Wind speed and
  -- humidity cannot be negative; humidity is a 0-100 percentage; the source flag, when set,
  -- must be 'auto' or 'manual'. Temperature is left unbounded (legitimately can be sub-zero F).
  IF p_start_wind_mph IS NOT NULL AND p_start_wind_mph < 0
     OR p_end_wind_mph IS NOT NULL AND p_end_wind_mph < 0 THEN
    RAISE EXCEPTION 'Wind speed cannot be negative';
  END IF;
  IF p_start_humidity_pct IS NOT NULL AND (p_start_humidity_pct < 0 OR p_start_humidity_pct > 100)
     OR p_end_humidity_pct IS NOT NULL AND (p_end_humidity_pct < 0 OR p_end_humidity_pct > 100) THEN
    RAISE EXCEPTION 'Humidity must be between 0 and 100 percent';
  END IF;
  IF p_start_weather_source IS NOT NULL AND p_start_weather_source NOT IN ('auto', 'manual')
     OR p_end_weather_source IS NOT NULL AND p_end_weather_source NOT IN ('auto', 'manual') THEN
    RAISE EXCEPTION 'Weather source must be auto or manual';
  END IF;

  -- Validate the diluent rate at the RPC layer (kept OFF the invoices money table — no new
  -- CHECK). A diluent rate is a non-negative quantity; NULL (unentered/cleared) always passes.
  -- Only enforced when this caller actually intends to write diluent (p_update_diluent),
  -- so an old-bundle caller can never trip a validation it does not even pass a value to.
  IF p_update_diluent AND p_diluent_rate_gpa IS NOT NULL AND p_diluent_rate_gpa < 0 THEN
    RAISE EXCEPTION 'Diluent rate cannot be negative';
  END IF;

  PERFORM public._refuse_field_job_invoice_side_save(p_invoice_ids, 'Applied info update');

  -- Only editable field-application invoices — never a posted/voided row or a non-field invoice.
  -- Structured weather columns are written ONLY when p_update_weather = TRUE (the new UI). A
  -- stale 6-arg caller leaves p_update_weather = FALSE, so each weather column keeps its current
  -- value (= column) — captured weather is never silently erased by an old-bundle save. When the
  -- new UI saves (TRUE), the weather columns are written exactly as passed (NULL there = an
  -- intentional clear, mirroring the legacy free-text "blank clears" behavior).
  -- diluent_rate_gpa follows the SAME sentinel rule with p_update_diluent.
  UPDATE invoices SET
    wind_direction          = p_wind_direction,
    temperature_text        = p_temperature_text,
    applicator_name         = p_applicator_name,
    start_temp_f            = CASE WHEN p_update_weather THEN p_start_temp_f         ELSE start_temp_f         END,
    start_wind_mph          = CASE WHEN p_update_weather THEN p_start_wind_mph       ELSE start_wind_mph       END,
    start_wind_direction    = CASE WHEN p_update_weather THEN p_start_wind_direction ELSE start_wind_direction END,
    start_humidity_pct      = CASE WHEN p_update_weather THEN p_start_humidity_pct   ELSE start_humidity_pct   END,
    start_weather_time      = CASE WHEN p_update_weather THEN p_start_weather_time   ELSE start_weather_time   END,
    start_weather_source    = CASE WHEN p_update_weather THEN p_start_weather_source ELSE start_weather_source END,
    end_temp_f              = CASE WHEN p_update_weather THEN p_end_temp_f           ELSE end_temp_f           END,
    end_wind_mph            = CASE WHEN p_update_weather THEN p_end_wind_mph         ELSE end_wind_mph         END,
    end_wind_direction      = CASE WHEN p_update_weather THEN p_end_wind_direction   ELSE end_wind_direction   END,
    end_humidity_pct        = CASE WHEN p_update_weather THEN p_end_humidity_pct     ELSE end_humidity_pct     END,
    end_weather_time        = CASE WHEN p_update_weather THEN p_end_weather_time     ELSE end_weather_time     END,
    end_weather_source      = CASE WHEN p_update_weather THEN p_end_weather_source   ELSE end_weather_source   END,
    weather_manual_override = CASE WHEN p_update_weather THEN COALESCE(p_weather_manual_override, false) ELSE weather_manual_override END,
    diluent_rate_gpa        = CASE WHEN p_update_diluent THEN p_diluent_rate_gpa     ELSE diluent_rate_gpa    END,
    updated_at              = now()
  WHERE id = ANY(p_invoice_ids)
    AND invoice_type = 'field_application'
    AND status IN ('draft', 'unposted');
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'Applied info update affected % of % invoice(s) — some are not editable field-application invoices', v_updated, v_expected;
  END IF;

  v_result := jsonb_build_object('updated', v_updated);

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'update_field_app_applied_info', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time,text,numeric,numeric,text,numeric,time,text,boolean,boolean,numeric,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._refuse_field_job_invoice_side_save(uuid[],text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 12. The payer lines (invoice_shares) of a tank-stock job's invoice are written only by the app's own functions (Mason, 2026-12-25).
-- ---------------------------------------------------------------------------------------------------------------
-- The app's functions write as their owner. The answer is the table's ordinary permission answer. First by name, so before the check for
-- a posted invoice.
CREATE FUNCTION public._field_job_invoice_payer_lines()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoices i JOIN public.jobs j ON j.id = i.job_id AND j.stock_path = 'batch'
              WHERE (TG_OP <> 'DELETE' AND i.id = NEW.invoice_id) OR (TG_OP <> 'INSERT' AND i.id = OLD.invoice_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = CASE WHEN TG_OP = 'INSERT' THEN 'new row violates row-level security policy for table "invoice_shares"'
      ELSE 'permission denied for table invoice_shares' END;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_invoice_payer_lines() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a0_field_job_invoice_payer_lines BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_shares
  FOR EACH ROW WHEN (current_user IN ('anon', 'authenticated', 'service_role')) EXECUTE FUNCTION public._field_job_invoice_payer_lines();

-- ---------------------------------------------------------------------------------------------------------------
-- 13. Activity feed: this file's two new kinds of line are written only by its functions. 20270430110100's rule, three kinds longer: these
--     two, and field_app_split_draft_cancelled, which 20270502120000 reserves and this rule keeps, whichever of the two it started from.
--     The Timeline turns underscores into spaces, so all three are compared without case, underscores or spaces, as 20270502120000 does.
-- ---------------------------------------------------------------------------------------------------------------
-- The undo puts back exactly the rule found here (the preflight took only these two), and this note is how it knows which.
DO $feed_note$
BEGIN
  EXECUTE format('COMMENT ON POLICY activity_insert ON public.activity_feed IS %L', 'field_job_invoices replaced the rule of ' ||
    CASE WHEN (SELECT pg_get_expr(polwithcheck, polrelid) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert')
              LIKE '%fieldappsplitdraftcancelled%' THEN '20270502120000' ELSE '20270430110100' END);
END
$feed_note$;
ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') NOT IN ('fieldappsplitdraftcancelled', 'fieldbillingstartdateset', 'jobinvoicessentback'));

-- ---------------------------------------------------------------------------------------------------------------
-- 14. Grants and checks.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.invoice_field_job(uuid,text,text,text), public.return_field_job_invoices(uuid,uuid,text,text,text),
  public.get_field_job_invoices(uuid), public.set_field_billing_start_date(date,timestamptz,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text), public.return_field_job_invoices(uuid,uuid,text,text,text),
  public.get_field_job_invoices(uuid), public.set_field_billing_start_date(date,timestamptz,text) TO authenticated;

DO $postflight$
DECLARE v_private text[] := ARRAY['_field_job_billings_final','_field_billing_start_date_guard','_field_billing_start_date','_field_job_line_amounts','_field_job_printed_rate','_field_job_invoice_payer_lines','_field_job_bill_basis',
    '_field_job_invoice_as_written','_field_job_line_says','_field_job_as_billed','_field_job_usage_changed','_field_job_live_invoices','_field_job_set_state','_field_job_return_blocker',
    '_field_job_billing_gate','_field_job_billing_result','_field_job_not_billed','_field_job_post_blocker','_field_job_billing_key_used','_field_job_billed_fields','_field_job_record_keeps_invoice','_field_job_billing_answer',
    '_save_invoice_lineage_unaware_impl_20260827','_transfer_invoice_to_job_replay_impl_20261015','_refuse_field_job_invoice_side_save',
    '_update_field_app_invoice_billing_replay_impl_20261015','_update_field_app_applied_info_replay_impl_20261015'];
  v_public text[] := ARRAY['invoice_field_job','return_field_job_invoices','get_field_job_invoices','set_field_billing_start_date','preview_field_job_invoices'];
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname = ANY (v_private || v_public)
        AND p.proconfig @> ARRAY['search_path=public, pg_temp']) <> cardinality(v_private || v_public)
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_private || v_public)) <> cardinality(v_private || v_public) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_POSTFLIGHT: a function is missing, overloaded, or runs without its settings';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) a(role) WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname = ANY (v_private || v_public) AND has_function_privilege(a.role, p.oid, 'EXECUTE') <> (a.role = 'authenticated' AND p.proname = ANY (v_public))) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_POSTFLIGHT: a function has the wrong grants';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) a(role), unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) w(priv)
       WHERE has_table_privilege(a.role, 'public.field_job_billings', w.priv)) OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.field_job_billings'::regclass) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_POSTFLIGHT: field_job_billings is open to an API role';
  END IF;
  IF public._field_billing_start_date() IS NOT NULL THEN RAISE EXCEPTION 'FIELD_INVOICES_POSTFLIGHT: field billing must start switched off'; END IF;
END
$postflight$;
