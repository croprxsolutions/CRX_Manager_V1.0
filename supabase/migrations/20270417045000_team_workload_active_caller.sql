-- WHY: Team Board workload must use the same active-profile rule as Team Board notes (#2962).
-- WHAT: Check the caller before reading the workload. Keep the existing counts,
-- SECURITY DEFINER, search_path, owner and EXECUTE grants.
-- ROLLBACK: A reviewed forward migration can restore get_team_workload() from
-- 20270416040000_team_note_expiry_and_due_reminders.sql. This would undo the access check.
DO $preflight$
DECLARE
  v_fn pg_proc;
BEGIN
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.get_team_workload()');
  IF v_fn.oid IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: public.get_team_workload() is missing';
  END IF;

  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'get_team_workload') <> 1
     OR md5(replace(v_fn.prosrc, chr(13), '')) NOT IN ('41cef289d7d81bb1bc3f2074792ec7cf', '839285821577937de714c498c34727a5')
     OR v_fn.prorettype <> 'jsonb'::regtype
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR NOT v_fn.prosecdef
     OR pg_get_userbyid(v_fn.proowner) <> 'postgres'
     OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL')
        IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: get_team_workload() signature, body, settings, SECURITY DEFINER, owner or grants drifted';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_team_workload()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  IF public.is_active_profile() IS NOT TRUE THEN
    RAISE EXCEPTION 'Access denied: active profile required' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_agg(row_to_json(t) ORDER BY t.full_name)
  INTO v_result
  FROM (
    SELECT
      p.id,
      p.full_name,
      p.role,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
         -- #2715: an announcement past its last day is history, not open work.
         AND NOT (tn.note_type = 'announcement' AND tn.due_date IS NOT NULL AND tn.due_date < v_today)
      )::int AS open_tasks,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
         AND tn.due_date < v_today
         -- #2715: announcements expire instead of going overdue.
         AND tn.note_type <> 'announcement'
      )::int AS overdue_tasks,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date = v_today
         AND d.status IN ('scheduled', 'in_progress')
      )::int AS today_deliveries,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date >= date_trunc('week', v_today)
         AND d.scheduled_date < date_trunc('week', v_today) + interval '7 days'
         AND d.status IN ('scheduled', 'in_progress', 'completed')
      )::int AS week_deliveries
    FROM profiles p
    WHERE p.is_active = true
  ) t;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

DO $postflight$
DECLARE
  v_fn pg_proc;
BEGIN
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.get_team_workload()');
  IF v_fn.oid IS NULL
     OR md5(replace(v_fn.prosrc, chr(13), '')) <> '839285821577937de714c498c34727a5'
     OR v_fn.prorettype <> 'jsonb'::regtype
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR NOT v_fn.prosecdef
     OR pg_get_userbyid(v_fn.proowner) <> 'postgres'
     OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL')
        IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: get_team_workload() definition or privileges did not match';
  END IF;
END;
$postflight$;
