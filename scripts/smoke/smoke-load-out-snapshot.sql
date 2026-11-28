-- Run the same rollback-only block at both isolation levels locally.
-- PostgREST's repeatable-read request path has a separate browser proof.
DO $smoke$
DECLARE
  v_admin uuid;
  v_denied_rep uuid;
  v_snapshot jsonb;
  v_expected_lines bigint;
BEGIN
  IF to_regprocedure('public.get_load_out_snapshot()') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: Load-Out snapshot migration is missing';
  END IF;
  IF has_function_privilege('anon', 'public.get_load_out_snapshot()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_load_out_snapshot()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Load-Out execution grants are too broad';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid = 'public.get_load_out_snapshot()'::regprocedure
      AND NOT prosecdef AND 'default_transaction_isolation=repeatable read' = ANY (proconfig)
  ) THEN
    RAISE EXCEPTION 'Load-Out invoker or transaction configuration differs';
  END IF;

  SELECT id INTO v_admin FROM public.profiles
    WHERE role = 'admin' AND is_active ORDER BY id LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'No active administrator for Load-Out smoke';
  END IF;
  SELECT id INTO v_denied_rep FROM public.profiles
    WHERE role = 'sales_rep' AND is_active AND 'to-ship' = ANY (denied_pages)
    ORDER BY id LIMIT 1;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  IF current_setting('transaction_isolation') IN ('repeatable read', 'serializable') THEN
    v_snapshot := public.get_load_out_snapshot();
    SELECT count(*) INTO v_expected_lines
      FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
      WHERE o.deleted_at IS NULL AND o.status IN ('confirmed', 'partially_fulfilled')
        AND i.quantity_remaining > 0;
    IF jsonb_typeof(v_snapshot->'lines') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_snapshot->'positions') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_snapshot->'lines') <> v_expected_lines THEN
      RAISE EXCEPTION 'Load-Out snapshot shape or open demand differs from the source';
    END IF;
    IF jsonb_path_exists(v_snapshot, '$.positions[*].current_cost')
       OR jsonb_path_exists(v_snapshot, '$.lines[*].cost_per_unit') THEN
      RAISE EXCEPTION 'Load-Out snapshot returned inventory or line cost';
    END IF;
  ELSE
    BEGIN
      PERFORM public.get_load_out_snapshot();
      RAISE EXCEPTION 'Load-Out accepted a transaction without repeatable read';
    EXCEPTION WHEN SQLSTATE '25000' THEN
      IF SQLERRM NOT LIKE '%Load-Out requires a repeatable-read transaction%' THEN RAISE; END IF;
    END;
  END IF;

  IF v_denied_rep IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_denied_rep::text, true);
    BEGIN
      PERFORM public.get_load_out_snapshot();
      RAISE EXCEPTION 'Load-Out accepted a sales rep without Page Access';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM NOT LIKE '%Load-Out Page Access%' THEN RAISE; END IF;
    END;
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: Load-Out authorization and snapshot isolation at %', current_setting('transaction_isolation');
END;
$smoke$;
