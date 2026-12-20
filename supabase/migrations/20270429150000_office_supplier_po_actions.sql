-- Purpose: let active Office users read supplier PO headers and lines, submit eligible drafts,
-- and cancel eligible POs. Existing actor, replay, stock, bill, and received-goods rules stay intact.
-- Apply after M8 Office role, 20270423233000_office_reads_customer_prep_card, and PO close-short.
-- Apply and verify as one transaction. Stop on any preflight or postflight drift.
-- Rollback: revert the Office screen first, then use scripts/smoke/office-supplier-po-actions-reverse.sql.
-- Proof: node scripts/smoke/prove-office-supplier-po-actions-real-schema.mjs
-- Office supplier PO visibility, submit and cancel rights. Mason's 2026-12-13 decision
-- supersedes the November 30 M8 planning answer that Office had no purchasing access.
-- The UI follows separately and must keep every other PO action hidden from Office.

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE office_supplier_po_transaction ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- Take a tuple write lock on every function row before capturing the baseline snapshot.
-- ALTER FUNCTION with its current COST updates the same pg_proc tuple that CREATE OR REPLACE
-- updates, so concurrent function DDL must finish first or wait until this migration commits.
-- The preflight below then rejects any definition changed while these locks were being acquired.
DO $function_locks$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS signature, p.procost
    FROM pg_proc p
    WHERE p.oid IN (
      to_regprocedure('public.submit_purchase_order(uuid,uuid,text)'),
      to_regprocedure('public.cancel_purchase_order(uuid,text,uuid,text)'),
      to_regprocedure('public._section9_submit_purchase_order_serialized(uuid,uuid,text)'),
      to_regprocedure('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'),
      to_regprocedure('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)'),
      to_regprocedure('public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)'),
      to_regprocedure('public.is_office()'),
      to_regprocedure('public.caller_page_allowed(text)')
    )
  LOOP
    EXECUTE format('ALTER FUNCTION %s COST %s', r.signature, r.procost);
  END LOOP;
END
$function_locks$;

CREATE TEMP TABLE office_supplier_po_before ON COMMIT DROP AS
SELECT
  'public.' || p.oid::regprocedure::text AS signature,
  p.prosrc,
  p.prosecdef,
  p.proisstrict,
  p.provolatile,
  p.proleakproof,
  p.proowner,
  p.proconfig,
  pg_get_function_arguments(p.oid) AS arguments,
  CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
    SELECT string_agg(g, chr(31) ORDER BY g)
    FROM (
      SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
        || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
      FROM aclexplode(p.proacl) a
    ) acl_rows
  ), '<empty>') END AS grants_fingerprint,
  md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|'
    || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
    || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|'
    || pg_get_function_arguments(p.oid) || '|'
    || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
      SELECT string_agg(g, chr(31) ORDER BY g)
      FROM (
        SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
          || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
        FROM aclexplode(p.proacl) a
      ) acl_rows
    ), '<empty>') END) AS fingerprint
FROM pg_proc p
WHERE p.oid IN (
  to_regprocedure('public.submit_purchase_order(uuid,uuid,text)'),
  to_regprocedure('public.cancel_purchase_order(uuid,text,uuid,text)'),
  to_regprocedure('public._section9_submit_purchase_order_serialized(uuid,uuid,text)'),
  to_regprocedure('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'),
  to_regprocedure('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)'),
  to_regprocedure('public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)'),
  to_regprocedure('public.is_office()')
);

CREATE TEMP TABLE office_supplier_po_replacements (
  signature text PRIMARY KEY,
  old_gate text NOT NULL,
  old_message text NOT NULL DEFAULT '',
  new_gate text NOT NULL,
  new_message text NOT NULL DEFAULT '',
  old_context text NOT NULL DEFAULT '',
  new_context text NOT NULL DEFAULT '',
  old_declarations text NOT NULL DEFAULT '',
  new_declarations text NOT NULL DEFAULT '',
  old_bill_block text NOT NULL DEFAULT '',
  new_bill_block text NOT NULL DEFAULT '',
  old_after_lock_context text NOT NULL DEFAULT '',
  new_after_lock_context text NOT NULL DEFAULT '',
  old_actor_check text NOT NULL DEFAULT '',
  new_actor_check text NOT NULL DEFAULT '',
  old_actor_exception text NOT NULL DEFAULT '',
  new_actor_exception text NOT NULL DEFAULT ''
) ON COMMIT DROP;

INSERT INTO office_supplier_po_replacements(signature, old_gate, old_message, new_gate, new_message) VALUES
  ('public.submit_purchase_order(uuid,uuid,text)',
   'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN', '',
   E'SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN', ''),
  ('public.cancel_purchase_order(uuid,text,uuid,text)',
   'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN',
   'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders',
   E'SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN',
   'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders'),
  ('public._section9_submit_purchase_order_serialized(uuid,uuid,text)',
   'IF NOT (is_admin() OR is_sales_rep()) THEN', '',
   E'SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN', ''),
  ('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)',
   'IF NOT (is_admin() OR is_sales_rep()) THEN',
   'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders',
   E'SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN',
   'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders');

UPDATE office_supplier_po_replacements
SET old_context = E'END IF;\n  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(',
    new_context = E'END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;\n  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(',
    old_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_fingerprint text;',
    new_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_is_admin boolean;\n  v_is_sales_rep boolean;\n  v_is_office boolean;\n  v_has_purchase_orders_access boolean;\n  v_fingerprint text;'
WHERE signature = 'public.submit_purchase_order(uuid,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_context = E'END IF;\n\n  IF p_idempotency_key IS NOT NULL THEN',
    new_context = E'END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;\n\n  IF p_idempotency_key IS NOT NULL THEN',
    old_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_status text;',
    new_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_is_admin boolean;\n  v_is_sales_rep boolean;\n  v_is_office boolean;\n  v_has_purchase_orders_access boolean;\n  v_status text;'
WHERE signature = 'public._section9_submit_purchase_order_serialized(uuid,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_fingerprint text;\n  v_replay jsonb;\n  v_result jsonb;',
    new_declarations = E'DECLARE\n  v_actor uuid := auth.uid();\n  v_is_admin boolean;\n  v_is_sales_rep boolean;\n  v_is_office boolean;\n  v_has_purchase_orders_access boolean;\n  v_fingerprint text;\n  v_replay jsonb;\n  v_result jsonb;'
WHERE signature = 'public.cancel_purchase_order(uuid,text,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_context = E'  END IF;\n  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(',
    new_context = E'  END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;\n  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('
WHERE signature = 'public.cancel_purchase_order(uuid,text,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_context = E'  END IF;\n\n  IF p_idempotency_key IS NOT NULL THEN',
    new_context = E'  END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;\n\n  IF p_idempotency_key IS NOT NULL THEN',
    old_declarations = E'DECLARE\n  v_po record;',
    new_declarations = E'DECLARE\n  v_is_admin boolean;\n  v_is_sales_rep boolean;\n  v_is_office boolean;\n  v_has_purchase_orders_access boolean;\n  v_po record;',
    old_bill_block = E'  IF v_active_bill_count > 0 THEN\n    RAISE EXCEPTION ''PO_HAS_ACTIVE_BILLS: cannot cancel PO % — % active vendor bill(s) reference it. Void the bill(s) first.'',\n      v_po.po_number, v_active_bill_count;\n  END IF;',
    new_bill_block = E'  IF v_active_bill_count > 0 THEN\n    IF v_is_office THEN\n      RAISE EXCEPTION ''PO_HAS_ACTIVE_BILLS: an active vendor bill prevents this PO from being cancelled. Contact an administrator.'';\n    END IF;\n    RAISE EXCEPTION ''PO_HAS_ACTIVE_BILLS: cannot cancel PO % — % active vendor bill(s) reference it. Void the bill(s) first.'',\n      v_po.po_number, v_active_bill_count;\n  END IF;'
WHERE signature = 'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_after_lock_context = E'IF NOT FOUND THEN RAISE EXCEPTION ''PURCHASE_ORDER_NOT_FOUND''; END IF;',
    new_after_lock_context = E'IF NOT FOUND THEN RAISE EXCEPTION ''PURCHASE_ORDER_NOT_FOUND''; END IF;\n  -- Revalidate every actor after the PO row lock. Hold the caller profile through commit so role,
  -- active state or Page Access cannot change between authorization and side effects. Profile updates
  -- do not acquire PO row locks, so this PO-then-profile order has no reverse lock dependency.\n  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;\n  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN\n    RAISE EXCEPTION ''INSUFFICIENT_ROLE'';\n  END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;'
WHERE signature = 'public._section9_submit_purchase_order_serialized(uuid,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_after_lock_context = E'IF NOT FOUND THEN RAISE EXCEPTION ''Purchase order not found''; END IF;',
    new_after_lock_context = E'IF NOT FOUND THEN RAISE EXCEPTION ''Purchase order not found''; END IF;\n  -- Revalidate every actor after the PO row lock, before cancellation checks or writes. Hold the
  -- caller profile through commit so role, active state or Page Access cannot change during the
  -- mutation. Profile updates do not acquire PO row locks, avoiding a reverse lock dependency.\n  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;\n  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed(''purchase-orders'')\n    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;\n  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN\n    RAISE EXCEPTION ''INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders'';\n  END IF;\n  IF v_is_office AND current_setting(''transaction_isolation'') <> ''read committed'' THEN\n    RAISE EXCEPTION ''OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction'';\n  END IF;'
WHERE signature = 'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)';

UPDATE office_supplier_po_replacements
SET old_actor_check = 'IF p_performed_by IS NOT NULL AND p_performed_by <> v_actor THEN',
    new_actor_check = 'IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN',
    old_actor_exception = 'RAISE EXCEPTION ''Actor mismatch'';',
    new_actor_exception = 'RAISE EXCEPTION ''ACTOR_MISMATCH'';'
WHERE signature IN ('public.cancel_purchase_order(uuid,text,uuid,text)',
                    'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)');

DO $preflight$
DECLARE
  v_transaction_id text;
  v_cost boolean;
  v_expected_column_read boolean;
  r record;
  v_trigger text;
  v_trigger_enabled "char";
  v_page_access_oid oid := to_regprocedure('public.caller_page_allowed(text)');
BEGIN
  IF to_regclass('pg_temp.office_supplier_po_transaction') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: run this file as one transaction';
  END IF;
  SELECT transaction_id INTO v_transaction_id FROM pg_temp.office_supplier_po_transaction;
  IF v_transaction_id IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: run this file as one transaction';
  END IF;

  -- ALTER POLICY needs an ACCESS EXCLUSIVE table lock. Take it before checking policies so
  -- concurrent policy DDL cannot tighten a predicate between this check and our ALTER POLICY.
  -- lock_timeout above makes contention fail fast; the lock is held only through this transaction.
  LOCK TABLE public.purchase_orders, public.purchase_order_items IN ACCESS EXCLUSIVE MODE;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270405130000_m8_office_role')
     OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270423233000_office_reads_customer_prep_card')
     OR NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270103180000_po_close_short') THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: the M8 Office-role, Office helper grant refresh, and PO close-short migrations must be applied first';
  END IF;

  IF v_page_access_oid IS NULL
     OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = v_page_access_oid), chr(13), '')) IS DISTINCT FROM 'd89f6163ca80f9c4cbee9fecbd181adb'
     OR (SELECT (prosecdef AND proowner = 'postgres'::regrole AND proconfig = ARRAY['search_path=public, pg_temp']::text[])
         FROM pg_proc WHERE oid = v_page_access_oid) IS DISTINCT FROM true
     OR (SELECT (NOT proisstrict AND NOT proleakproof AND provolatile = 's' AND pg_get_function_arguments(oid) = 'p_page text')
         FROM pg_proc WHERE oid = v_page_access_oid) IS DISTINCT FROM true
     OR NOT has_function_privilege('authenticated', v_page_access_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_page_access_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_page_access_oid, 'EXECUTE')
     OR (SELECT COALESCE(string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
          || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text, '|' ORDER BY
          CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
          a.privilege_type, a.is_grantable, a.grantor::regrole::text), '<empty>')
         FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid = v_page_access_oid)
       IS DISTINCT FROM 'authenticated:EXECUTE:false:postgres|postgres:EXECUTE:false:postgres'
     OR obj_description(v_page_access_oid, 'pg_proc') IS DISTINCT FROM
       'Checks Page Access for the caller''s own active profile: true for an active admin, or for any other active role without p_page in denied_pages; false for an unknown page key. It does not check role: use it alongside each policy''s role and row checks.' THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: caller_page_allowed function body, security or grants drifted';
  END IF;

  IF (SELECT count(*) FROM pg_temp.office_supplier_po_before) <> 7 THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: a required function is missing or overloaded';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('submit_purchase_order'),
      ('cancel_purchase_order'),
      ('_section9_submit_purchase_order_serialized'),
      ('_section9_cancel_purchase_order_serialized'),
      ('_submit_purchase_order_replay_impl_20261015'),
      ('_cancel_purchase_order_replay_impl_20261015'),
      ('is_office')
    ) expected(proname)
    WHERE (SELECT count(*) FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = expected.proname) <> 1
  ) THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: a required function name has an overload; stop and re-review';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('public.submit_purchase_order(uuid,uuid,text)', '98401c8de44201ba1db3df5c015e318c'),
      ('public.cancel_purchase_order(uuid,text,uuid,text)', 'e918d80cd3922103a8731cb6e8ecd606'),
      ('public._section9_submit_purchase_order_serialized(uuid,uuid,text)', 'c2ef24e77ed5fbd9526954aa82a0114e'),
      ('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)', 'b17a2bf79ef580b6750af38865465e43'),
      ('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)', '288dd9fe46876b3c1f6e3c74ae324066'),
      ('public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)', '5f625a2eec88ecb6b1685e2bcfe5465f'),
      ('public.is_office()', '71c198844ddb03f8d86ce7035de8eb55')
    ) expected(signature, fingerprint)
    LEFT JOIN pg_temp.office_supplier_po_before actual USING (signature)
    WHERE actual.fingerprint IS DISTINCT FROM expected.fingerprint
  ) THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: a pinned function changed; stop and re-review';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_temp.office_supplier_po_before
    WHERE prosecdef IS DISTINCT FROM true
       OR proisstrict IS DISTINCT FROM false
       OR proleakproof IS DISTINCT FROM false
       OR provolatile IS DISTINCT FROM CASE WHEN signature = 'public.is_office()' THEN 's'::"char" ELSE 'v'::"char" END
       OR proowner::regrole::text IS DISTINCT FROM 'postgres'
       OR proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: function security metadata drift; stop and re-review';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.submit_purchase_order(uuid,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.cancel_purchase_order(uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.submit_purchase_order(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.cancel_purchase_order(uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._section9_submit_purchase_order_serialized(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: function EXECUTE grants drifted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_orders' AND policyname = 'po_select'
      AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[] AND cmd = 'SELECT'
      AND qual = '(is_admin() OR is_sales_rep())'
  ) OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'purchase_orders' AND cmd IN ('SELECT','ALL')) <> 1
     OR NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND policyname = 'po_items_select'
      AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[] AND cmd = 'SELECT'
      AND qual = '(is_admin() OR is_sales_rep())'
  ) OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND cmd IN ('SELECT','ALL')) <> 1 THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: purchase order read policy drifted or an extra SELECT policy exists';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.purchase_orders'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.purchase_order_items'::regclass) THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: row level security is not enabled';
  END IF;

  SELECT pg_get_triggerdef(t.oid), t.tgenabled INTO v_trigger, v_trigger_enabled
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.idempotency_keys'::regclass
    AND t.tgname = 'require_bound_replay_receipt_20261015'
    AND NOT t.tgisinternal;
  IF v_trigger IS NULL OR v_trigger_enabled IS DISTINCT FROM 'O'::"char"
     OR md5(v_trigger) IS DISTINCT FROM '77a2728c90a1d0d1850ee9830f8ebc13'
     OR v_trigger NOT LIKE '%submit_purchase_order%'
     OR v_trigger NOT LIKE '%cancel_purchase_order%' THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: replay receipt guard drifted or no longer covers both operations';
  END IF;

  FOR r IN
    SELECT c.oid::regclass AS tbl, a.attname, role.name AS rolname, priv.name AS privname
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN (VALUES ('authenticated'), ('anon')) AS role(name)
    CROSS JOIN (VALUES ('SELECT'), ('REFERENCES')) AS priv(name)
    WHERE c.oid IN ('public.purchase_orders'::regclass, 'public.purchase_order_items'::regclass)
      AND NOT (role.name = 'anon' AND priv.name = 'REFERENCES')
  LOOP
    v_cost := r.attname IN ('unit_cost', 'unit_cost_cents', 'total_cost', 'total_cost_cents');
    v_expected_column_read := r.rolname = 'authenticated' AND NOT v_cost;
    IF has_column_privilege(r.rolname, r.tbl, r.attname, r.privname) IS DISTINCT FROM v_expected_column_read THEN
      RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: cost column lock drifted for %.%', r.tbl, r.attname;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.purchase_order_items', 'SELECT')
     OR has_table_privilege('authenticated', 'public.purchase_orders', 'SELECT')
     OR has_table_privilege('anon', 'public.purchase_order_items', 'SELECT')
     OR has_table_privilege('anon', 'public.purchase_orders', 'SELECT') THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: table-wide SELECT grant survived the cost lock';
  END IF;

  -- The temp snapshot predates this block. Re-read each pinned row now so a migration committed
  -- during the other preflight checks is refused before any replacement is applied.
  IF EXISTS (
    SELECT 1
    FROM pg_temp.office_supplier_po_before b
    JOIN pg_proc p ON p.oid = to_regprocedure(b.signature)
    WHERE b.fingerprint IS DISTINCT FROM md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|'
      || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
      || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|'
      || pg_get_function_arguments(p.oid) || '|'
      || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
        SELECT string_agg(g, chr(31) ORDER BY g)
        FROM (
          SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
            || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
          FROM aclexplode(p.proacl) a
        ) acl_rows
      ), '<empty>') END)
  ) THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: pinned function changed after initial snapshot; stop and re-review';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.caller_page_allowed(p_page text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE((
    SELECT p.role = 'admin' OR NOT COALESCE(p_page = ANY(p.denied_pages), false)
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid()) AND p.is_active = true
      -- Known page keys only: a misspelled key fails closed.
      AND p_page IN ('reports', 'sales-reports', 'inventory', 'customers', 'products', 'purchase-orders')
  ), false);
$function$;

COMMENT ON FUNCTION public.caller_page_allowed(text) IS
  'Checks Page Access for the caller''s own active profile: true for an active admin, or for any other active role without p_page in denied_pages; false for an unknown page key. It does not check role: use it alongside each policy''s role and row checks. Purchase Orders is enforced for Office supplier PO reads and actions.';

-- Explicit same-signature definitions avoid cloning function bodies from the catalog.
-- submit/cancel wrappers are copied from 20261110160000_bind_money_inventory_replay_receipts_batch4c.sql.
-- The serialized submit body is from 20260716120104_gauntlet_access_boundaries.sql.
-- The serialized cancel body is the current 20270103180000_po_close_short.sql definition.
CREATE OR REPLACE FUNCTION public.submit_purchase_order(
  p_po_id uuid,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_is_sales_rep boolean;
  v_is_office boolean;
  v_has_purchase_orders_access boolean;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: submit_purchase_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  PERFORM pg_advisory_xact_lock(73492009);
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'po_id', p_po_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'submit_purchase_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._submit_purchase_order_replay_impl_20261015(p_po_id, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'submit_purchase_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_purchase_order(
  p_po_id uuid,
  p_reason text DEFAULT 'Cancelled'::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_is_sales_rep boolean;
  v_is_office boolean;
  v_has_purchase_orders_access boolean;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: cancel_purchase_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  PERFORM pg_advisory_xact_lock(73492009);
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders';
  END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'po_id', p_po_id, 'reason', p_reason));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'cancel_purchase_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._cancel_purchase_order_replay_impl_20261015(p_po_id, p_reason, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'cancel_purchase_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._section9_submit_purchase_order_serialized(
  p_po_id uuid,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_is_sales_rep boolean;
  v_is_office boolean;
  v_has_purchase_orders_access boolean;
  v_status text;
  v_po_number text;
  v_existing jsonb;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'submit_purchase_order');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT status, po_number
    INTO v_status, v_po_number
  FROM purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_ORDER_NOT_FOUND'; END IF;
  -- Revalidate every actor after the PO row lock. Hold the caller profile through commit so role,
  -- active state or Page Access cannot change between authorization and side effects. Profile updates
  -- do not acquire PO row locks, so this PO-then-profile order has no reverse lock dependency.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_SUBMIT_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'PO_SUBMIT_REQUIRES_DRAFT: %', v_status;
  END IF;

  UPDATE purchase_orders
  SET status = 'submitted',
      submitted_date = (now() AT TIME ZONE 'America/Chicago')::date,
      updated_at = now()
  WHERE id = p_po_id;

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'po_submitted',
    'PO ' || COALESCE(v_po_number, '') || ' submitted',
    v_actor, 'purchase_order', p_po_id
  );

  v_result := jsonb_build_object('status', 'submitted', 'po_id', p_po_id);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'submit_purchase_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._section9_cancel_purchase_order_serialized(
  p_po_id uuid,
  p_reason text DEFAULT 'Cancelled'::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_admin boolean;
  v_is_sales_rep boolean;
  v_is_office boolean;
  v_has_purchase_orders_access boolean;
  v_po record;
  v_actor uuid;
  v_cached_result jsonb;
  v_result jsonb;
  v_received_qty numeric;
  v_active_bill_count integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders';
  END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_cached_result := check_idempotency(p_idempotency_key, 'cancel_purchase_order');
    IF v_cached_result IS NOT NULL THEN RETURN v_cached_result; END IF;
  END IF;

  SELECT * INTO v_po FROM purchase_orders WHERE id = p_po_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;
  -- Revalidate every actor after the PO row lock, before cancellation checks or writes. Hold the
  -- caller profile through commit so role, active state or Page Access cannot change during the
  -- mutation. Profile updates do not acquire PO row locks, avoiding a reverse lock dependency.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  SELECT public.is_admin(), public.is_sales_rep(), public.is_office(), public.caller_page_allowed('purchase-orders')
    INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access;
  IF NOT (v_is_admin OR v_is_sales_rep OR (v_is_office AND v_has_purchase_orders_access)) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff with Purchase Orders access can cancel purchase orders';
  END IF;
  IF v_is_office AND current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_CANCEL_REQUIRES_READ_COMMITTED: use a standard Read Committed transaction';
  END IF;

  IF v_po.status = 'cancelled' THEN
    v_result := jsonb_build_object('status', 'already_cancelled', 'po_id', p_po_id, 'po_number', v_po.po_number);
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'cancel_purchase_order', v_result);
    END IF;
    RETURN v_result;
  END IF;

  IF v_po.status = 'closed' THEN
    RAISE EXCEPTION 'PO_CLOSED: cannot cancel PO %: it was already closed short', v_po.po_number;
  END IF;

  SELECT count(*) INTO v_active_bill_count FROM vendor_bills
  WHERE purchase_order_id = p_po_id AND status NOT IN ('voided') AND deleted_at IS NULL;

  IF v_active_bill_count > 0 THEN
    IF v_is_office THEN
      RAISE EXCEPTION 'PO_HAS_ACTIVE_BILLS: an active vendor bill prevents this PO from being cancelled. Contact an administrator.';
    END IF;
    RAISE EXCEPTION 'PO_HAS_ACTIVE_BILLS: cannot cancel PO % — % active vendor bill(s) reference it. Void the bill(s) first.',
      v_po.po_number, v_active_bill_count;
  END IF;

  SELECT COALESCE(SUM(quantity_received), 0) INTO v_received_qty
  FROM purchase_order_items WHERE purchase_order_id = p_po_id;

  IF v_received_qty > 0 THEN
    RAISE EXCEPTION 'Cannot cancel PO %: % units already received. Use Close Short to stop waiting for the rest.',
      v_po.po_number, v_received_qty;
  END IF;

  IF v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Cannot cancel PO %: already fully received', v_po.po_number;
  END IF;

  UPDATE purchase_orders SET status = 'cancelled', cancelled_at = now(),
    cancelled_by = v_actor,
    cancel_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled'),
    updated_at = now()
  WHERE id = p_po_id;

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'po_cancelled',
    'Purchase order ' || v_po.po_number || ' cancelled. Reason: '
      || COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled'),
    v_actor, 'purchase_order', p_po_id
  );

  v_result := jsonb_build_object('status', 'cancelled', 'po_id', p_po_id, 'po_number', v_po.po_number);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'cancel_purchase_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

ALTER POLICY po_select ON public.purchase_orders
  USING (is_admin() OR is_sales_rep() OR ((SELECT public.is_office()) AND current_setting('transaction_isolation') = 'read committed' AND (SELECT public.caller_page_allowed('purchase-orders'))));
ALTER POLICY po_items_select ON public.purchase_order_items
  USING (is_admin() OR is_sales_rep() OR ((SELECT public.is_office()) AND current_setting('transaction_isolation') = 'read committed' AND (SELECT public.caller_page_allowed('purchase-orders'))));

-- Supplier PO activity follows the same Purchase Orders Page Access switch for Office (pre-staging review H1).
DO $activity_preflight$
BEGIN
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._activity_row_hidden_from_caller(text,text)')), chr(13), ''))
       IS DISTINCT FROM 'de72a6298da182991934d9ecbd76c385' THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: _activity_row_hidden_from_caller is not the v0.5.0 (20270429140000) definition';
  END IF;
END
$activity_preflight$;

CREATE OR REPLACE FUNCTION public._activity_row_hidden_from_caller(p_event_type text, p_related_entity_type text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- v0.5.0 apply review 7, Rule A (Mason, 16 Dec): receipt and payment activity is for admins and Office only.
  -- v0.5.0 apply review 8 (H3): the billing test is _activity_is_billing, shared with the activity_insert policy.
  -- Supplier PO activity is hidden from Office staff whose Purchase Orders Page Access is off, and from
  -- Office outside Read Committed (as the PO read policies), so an older snapshot cannot outlive a revocation.
  -- The Page Access test reads the caller's own profile row (the caller_page_allowed rule for a non-admin)
  -- instead of calling caller_page_allowed, which service_role may not execute (pre-staging review round 4).
  SELECT public._activity_is_billing(p_event_type, p_related_entity_type)
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = (SELECT auth.uid()) AND p.role IN ('admin', 'office'))
  OR (COALESCE(p_event_type, '') LIKE 'rebate\_%' OR COALESCE(p_related_entity_type, '') LIKE 'rebate\_%')
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid()) AND p.role <> 'admin'
         AND (p.role <> 'sales_rep' OR 'rebates' = ANY(p.denied_pages)))
  OR (COALESCE(p_event_type, '') LIKE 'po\_%' OR COALESCE(p_related_entity_type, '') = 'purchase_order')
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid()) AND p.role = 'office'
         AND (current_setting('transaction_isolation') <> 'read committed'
              OR NOT p.is_active OR COALESCE('purchase-orders' = ANY(p.denied_pages), false)));
$function$;
REVOKE ALL ON FUNCTION public._activity_row_hidden_from_caller(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._activity_row_hidden_from_caller(text, text) TO authenticated, service_role;

DO $activity_postflight$
BEGIN
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._activity_row_hidden_from_caller(text,text)')), chr(13), ''))
       IS DISTINCT FROM '9859df26bbb8b57bbac1a47c86f93c55'
     OR (SELECT (NOT prosecdef AND proowner = 'postgres'::regrole AND provolatile = 's'
                 AND proconfig = ARRAY['search_path=public, pg_temp']::text[])
         FROM pg_proc WHERE oid = to_regprocedure('public._activity_row_hidden_from_caller(text,text)')) IS DISTINCT FROM true
     OR NOT has_function_privilege('authenticated', 'public._activity_row_hidden_from_caller(text,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public._activity_row_hidden_from_caller(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._activity_row_hidden_from_caller(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: _activity_row_hidden_from_caller Purchase Orders rule drifted';
  END IF;
END
$activity_postflight$;

-- Supplier PO status lines (po_*) come only from the PO database functions, so signed-in users can no
-- longer write them directly (pre-staging review round 3). Other activity inserts are unchanged.
DO $activity_insert_preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'OFFICE_PO_PREFLIGHT: activity_insert is not the v0.5.0 (20270429140000) policy';
  END IF;
END
$activity_insert_preflight$;

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%');

DO $activity_insert_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: activity_insert does not block client po_* lines';
  END IF;
  -- Every PO-status activity writer must bypass the client insert policy (definer, owned by the table owner).
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND NOT p.prosecdef
                AND p.prosrc ~ 'activity_feed' AND p.prosrc ~ '''po_[a-z_]+''') THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: a non-definer function writes po_* activity';
  END IF;
END
$activity_insert_postflight$;

DO $postflight$
DECLARE
  r record;
  v_expected text;
  v_policy_count integer;
  v_cost boolean;
  v_expected_column_read boolean;
BEGIN
  FOR r IN SELECT * FROM pg_temp.office_supplier_po_replacements ORDER BY signature LOOP
    SELECT prosrc INTO STRICT v_expected FROM pg_temp.office_supplier_po_before WHERE signature = r.signature;
    v_expected := replace(v_expected, chr(13), '');
    v_expected := replace(v_expected, r.old_gate, r.new_gate);
    IF r.old_message <> '' THEN v_expected := replace(v_expected, r.old_message, r.new_message); END IF;
    IF r.old_context <> '' THEN v_expected := replace(v_expected, r.old_context, r.new_context); END IF;
    IF r.old_after_lock_context <> '' THEN v_expected := replace(v_expected, r.old_after_lock_context, r.new_after_lock_context); END IF;
    IF r.old_declarations <> '' THEN v_expected := replace(v_expected, r.old_declarations, r.new_declarations); END IF;
    IF r.old_bill_block <> '' THEN v_expected := replace(v_expected, r.old_bill_block, r.new_bill_block); END IF;
    IF r.old_actor_check <> '' THEN v_expected := replace(v_expected, r.old_actor_check, r.new_actor_check); END IF;
    IF r.old_actor_exception <> '' THEN v_expected := replace(v_expected, r.old_actor_exception, r.new_actor_exception); END IF;
    IF replace((SELECT p.prosrc FROM pg_proc p WHERE p.oid=to_regprocedure(r.signature)),chr(13),'')
       IS DISTINCT FROM replace(v_expected,chr(13),'') THEN
      RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: % changed beyond its approved role gates, lock revalidation, or cancel wording', r.signature;
    END IF;
  END LOOP;

  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.caller_page_allowed(text)')), chr(13), ''))
       IS DISTINCT FROM '43596c6120b8a0f3cb2a37d1ccf560eb'
     OR (SELECT (prosecdef AND proowner = 'postgres'::regrole AND proconfig = ARRAY['search_path=public, pg_temp']::text[])
         FROM pg_proc WHERE oid = to_regprocedure('public.caller_page_allowed(text)')) IS DISTINCT FROM true
     OR (SELECT (NOT proisstrict AND NOT proleakproof AND provolatile = 's' AND pg_get_function_arguments(oid) = 'p_page text')
         FROM pg_proc WHERE oid = to_regprocedure('public.caller_page_allowed(text)')) IS DISTINCT FROM true
     OR NOT has_function_privilege('authenticated', 'public.caller_page_allowed(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.caller_page_allowed(text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.caller_page_allowed(text)', 'EXECUTE')
     OR (SELECT COALESCE(string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
          || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text, '|' ORDER BY
          CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
          a.privilege_type, a.is_grantable, a.grantor::regrole::text), '<empty>')
         FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure('public.caller_page_allowed(text)'))
       IS DISTINCT FROM 'authenticated:EXECUTE:false:postgres|postgres:EXECUTE:false:postgres'
     OR obj_description(to_regprocedure('public.caller_page_allowed(text)'), 'pg_proc') IS DISTINCT FROM
       'Checks Page Access for the caller''s own active profile: true for an active admin, or for any other active role without p_page in denied_pages; false for an unknown page key. It does not check role: use it alongside each policy''s role and row checks. Purchase Orders is enforced for Office supplier PO reads and actions.' THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: caller_page_allowed Purchase Orders Page Access extension drifted';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.purchase_orders'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.purchase_order_items'::regclass) THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: row level security is not enabled';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_temp.office_supplier_po_before b
    JOIN pg_proc p ON p.oid = to_regprocedure(b.signature)
    WHERE (p.prosecdef, p.proisstrict, p.provolatile, p.proleakproof, p.proowner,
           p.proconfig, pg_get_function_arguments(p.oid),
           CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
             SELECT string_agg(g, chr(31) ORDER BY g)
             FROM (
               SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
               FROM aclexplode(p.proacl) a
             ) acl_rows
           ), '<empty>') END)
       IS DISTINCT FROM
          (b.prosecdef, b.proisstrict, b.provolatile, b.proleakproof, b.proowner,
           b.proconfig, b.arguments, b.grants_fingerprint)
  ) THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: a function owner, security setting, arguments or grant changed';
  END IF;
  IF EXISTS (
        SELECT 1
        FROM pg_temp.office_supplier_po_before b
        JOIN pg_proc p ON p.oid = to_regprocedure(b.signature)
        WHERE b.signature IN (
          'public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)',
          'public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)',
          'public.is_office()'
        )
          AND md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|'
            || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
            || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|'
            || pg_get_function_arguments(p.oid) || '|'
            || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
              SELECT string_agg(g, chr(31) ORDER BY g)
              FROM (
                SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                  || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
                FROM aclexplode(p.proacl) a
              ) acl_rows
            ), '<empty>') END) IS DISTINCT FROM b.fingerprint
      ) THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: active Office helper or replay-lock wrapper changed';
  END IF;

  SELECT count(*) INTO v_policy_count FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'purchase_orders' AND cmd IN ('SELECT','ALL')
    AND policyname = 'po_select' AND permissive = 'PERMISSIVE'
    AND roles = ARRAY['authenticated']::name[]
    AND regexp_replace(qual, '[[:space:]]', '', 'g') = '(is_admin()ORis_sales_rep()OR((SELECTis_office()ASis_office)AND(current_setting(''transaction_isolation''::text)=''readcommitted''::text)AND(SELECTcaller_page_allowed(''purchase-orders''::text)AScaller_page_allowed)))';
  IF v_policy_count <> 1 OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'purchase_orders' AND cmd IN ('SELECT','ALL')) <> 1 THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: purchase_orders SELECT policy is not the exact approved rule';
  END IF;
  SELECT count(*) INTO v_policy_count FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND cmd IN ('SELECT','ALL')
    AND policyname = 'po_items_select' AND permissive = 'PERMISSIVE'
    AND roles = ARRAY['authenticated']::name[]
    AND regexp_replace(qual, '[[:space:]]', '', 'g') = '(is_admin()ORis_sales_rep()OR((SELECTis_office()ASis_office)AND(current_setting(''transaction_isolation''::text)=''readcommitted''::text)AND(SELECTcaller_page_allowed(''purchase-orders''::text)AScaller_page_allowed)))';
  IF v_policy_count <> 1 OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND cmd IN ('SELECT','ALL')) <> 1 THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: purchase_order_items SELECT policy is not the exact approved rule';
  END IF;

  FOR r IN
    SELECT c.oid::regclass AS tbl, a.attname, role.name AS rolname, priv.name AS privname
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN (VALUES ('authenticated'), ('anon')) AS role(name)
    CROSS JOIN (VALUES ('SELECT'), ('REFERENCES')) AS priv(name)
    WHERE c.oid IN ('public.purchase_orders'::regclass, 'public.purchase_order_items'::regclass)
      AND NOT (role.name = 'anon' AND priv.name = 'REFERENCES')
  LOOP
    v_cost := r.attname IN ('unit_cost', 'unit_cost_cents', 'total_cost', 'total_cost_cents');
    v_expected_column_read := r.rolname = 'authenticated' AND NOT v_cost;
    IF has_column_privilege(r.rolname, r.tbl, r.attname, r.privname) IS DISTINCT FROM v_expected_column_read THEN
      RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: cost column lock changed for %.%', r.tbl, r.attname;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.purchase_order_items', 'SELECT')
     OR has_table_privilege('authenticated', 'public.purchase_orders', 'SELECT')
     OR has_table_privilege('anon', 'public.purchase_order_items', 'SELECT')
     OR has_table_privilege('anon', 'public.purchase_orders', 'SELECT') THEN
    RAISE EXCEPTION 'OFFICE_PO_POSTFLIGHT: table-wide SELECT grant was added';
  END IF;
END
$postflight$;
