-- ============================================================================
-- ROLLED-BACK smoke: a saved tank says whether its leftover was recorded for the mix it holds now
-- ----------------------------------------------------------------------------
-- Migration 20270504230000_tank_leftover_is_current. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  no login can execute the private function, and only a signed-in one can record a leftover
--   S2  each of the latest 500 tanks says what its own row says: a leftover recorded, and recorded for its current revision
-- The last line says how many tanks of each kind there were; none means S2 had nothing to test there.
-- Every step of a tank, beside what closing its job says, is proven on a disposable database by
-- prove-field-tank-leftover-current-real-schema.mjs.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_wrong integer;
  v_kinds text;
  v_fails text := '';
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN (VALUES
        ('public._field_load_public_json(uuid)', 'c60e1de24a5fc0e3b9edfb8fe9978fe5'),
        ('public.record_field_load_leftover(uuid,uuid,numeric,text,text)', 'd4198bbccb053a9b61968538a65f97a8')) AS pin(sig, body_md5)
      ON p.oid = to_regprocedure(pin.sig) AND md5(replace(p.prosrc, chr(13), '')) = pin.body_md5) <> 2 THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270504230000_tank_leftover_is_current is not applied, or one of its functions changed since';
  END IF;

  -- S1
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS login(name)
              WHERE has_function_privilege(login.name, 'public._field_load_public_json(uuid)', 'EXECUTE')
                 OR has_function_privilege(login.name, 'public.record_field_load_leftover(uuid,uuid,numeric,text,text)', 'EXECUTE') <> (login.name = 'authenticated')) THEN
    v_fails := v_fails || ' S1: a login can execute the private function, or who can record a leftover changed;';
  END IF;

  -- S2
  WITH tank AS (
    SELECT public._field_load_public_json(l.id) -> 'leftover_is_current' AS says,
           CASE WHEN l.leftover_disposition IS NULL THEN 'not recorded'
                WHEN l.leftover_recorded_revision_id = l.current_revision_id THEN 'up to date' ELSE 'out of date' END AS kind
      FROM (SELECT * FROM public.field_loads ORDER BY confirmed_at DESC LIMIT 500) l
  )
  SELECT count(*) FILTER (WHERE says IS DISTINCT FROM to_jsonb(kind = 'up to date')),
         format('%s up to date, %s out of date, %s not recorded', count(*) FILTER (WHERE kind = 'up to date'),
                count(*) FILTER (WHERE kind = 'out of date'), count(*) FILTER (WHERE kind = 'not recorded'))
    INTO v_wrong, v_kinds FROM tank;
  IF v_wrong > 0 THEN v_fails := v_fails || format(' S2: %s tanks answer wrong;', v_wrong); END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK tank leftover current: S1 ok, S2 ok (%)', v_kinds;
END;
$smoke$;
