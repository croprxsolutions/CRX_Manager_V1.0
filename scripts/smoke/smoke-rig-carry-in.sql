-- ============================================================================
-- ROLLED-BACK smoke: what a rig carries in, as the mix form reads it before Confirm
-- ----------------------------------------------------------------------------
-- Migration 20270505080000_rig_carry_in. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  only a signed-in login can call the read
--   S2  each active rig (up to 200) answers the gallons Confirm would take from its newest tank, or the right one of the reasons there
--       is nothing; each product in it is named with its own amount, unit and owner as the saved tank would show them, and an amount is
--       left out only where it cannot be known; only the agreed keys, so nothing about a customer, job, supplier, warehouse or price
--   S3  a person whose role may not mix is refused, and so is one whose Mixer Tablet page is off
-- The last line says how many rigs had something to take; none means S2 had no product to look at there. S3 switches one person's page
-- off inside this rolled-back run.
-- Every case, beside the Confirm that follows it, is proven on a disposable database by prove-field-rig-carry-in-real-schema.mjs.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_person uuid;
  v_rig uuid;
  v_says jsonb;
  v_loads uuid[];
  v_waiting boolean[];
  v_last public.field_loads;
  v_reason text;
  v_rigs integer := 0;
  v_carrying integer := 0;
  v_wrong integer := 0;
  v_fails text := '';
BEGIN
  IF to_regprocedure('public.get_rig_carry_in(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270505080000_rig_carry_in is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- S1
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS login(name)
              WHERE has_function_privilege(login.name, 'public.get_rig_carry_in(uuid)', 'EXECUTE') <> (login.name = 'authenticated')) THEN
    v_fails := v_fails || ' S1: who can call the read changed;';
  END IF;

  -- S2
  FOR v_rig IN SELECT id FROM public.vehicles WHERE status = 'active' ORDER BY id LIMIT 200 LOOP
    v_rigs := v_rigs + 1;
    v_says := public.get_rig_carry_in(v_rig);
    SELECT array_agg(l.id ORDER BY l.confirmed_at DESC, l.id DESC),
           array_agg(l.leftover_disposition = 'carried' AND l.leftover_gallons > 0 AND l.carried_in_taken_by_load_id IS NULL ORDER BY l.confirmed_at DESC, l.id DESC)
      INTO v_loads, v_waiting
      FROM (SELECT * FROM public.field_loads WHERE vehicle_id = v_rig ORDER BY confirmed_at DESC, id DESC LIMIT 2) l;
    SELECT * INTO v_last FROM public.field_loads WHERE id = v_loads[1];
    v_reason := CASE WHEN v_loads IS NULL THEN 'NO_EARLIER_LOAD' WHEN v_waiting[1] THEN 'CARRIED' WHEN v_waiting[2] THEN 'EARLIER_NOT_COUNTED'
      WHEN v_last.carried_in_taken_by_load_id IS NOT NULL THEN 'ALREADY_TAKEN' WHEN v_last.leftover_disposition IS NULL THEN 'NOT_RECORDED' ELSE 'NOTHING_CARRIED' END;
    IF v_says ->> 'reason' IS DISTINCT FROM v_reason
       OR (v_says ->> 'gallons')::numeric IS DISTINCT FROM (CASE WHEN v_reason = 'CARRIED' THEN v_last.leftover_gallons ELSE 0 END)
       OR (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(v_says) k) IS DISTINCT FROM 'gallons,leftover_is_current,products,reason'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_says -> 'products') p
                   WHERE (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM 'amount,customer_supplied,product_name,unit') THEN
      v_wrong := v_wrong + 1;
    ELSIF v_reason <> 'CARRIED' THEN
      IF v_says -> 'products' <> '[]'::jsonb THEN v_wrong := v_wrong + 1; END IF;
    ELSE
      v_carrying := v_carrying + 1;
      WITH RECURSIVE chain AS (
        SELECT v_last AS tank, v_last.leftover_gallons AS taken, 0 AS depth
        UNION ALL
        SELECT source, (chain.tank).carried_in_gallons, chain.depth + 1
          FROM chain JOIN public.field_loads source ON source.id = (chain.tank).carried_in_from_load_id
         WHERE (chain.tank).carried_in_gallons > 0 AND chain.depth < 100
      ), put_in AS (
        SELECT i.product_id, i.source_customer_supplied AS own, i.stock_amount IS NULL AS unconverted,
               first_value(i.product_name) OVER (PARTITION BY i.product_id ORDER BY chain.depth, i.product_name) AS name
          FROM chain JOIN public.field_load_inputs i ON i.revision_id = (chain.tank).current_revision_id WHERE i.input_amount > 0
      ), held AS (
        SELECT product_id, own, name, bool_or(unconverted) OR (SELECT bool_or(taken > (tank).finished_gallons + (tank).carried_in_gallons
                 OR (depth = 100 AND (tank).carried_in_gallons > 0)) FROM chain) AS unknown
          FROM put_in GROUP BY product_id, own, name
      ), saved AS (
        SELECT c.product_id, c.customer_supplied AS own, c.unit, sum(c.amount) AS amount
          FROM jsonb_to_recordset(public._field_load_carried_mix(v_last.id, v_last.leftover_gallons)) AS c(product_id uuid, customer_supplied boolean, unit text, amount numeric)
         WHERE c.amount > 0 GROUP BY c.product_id, c.customer_supplied, c.unit
      ), due AS (
        SELECT held.name, held.own, saved.unit, saved.amount
          FROM held LEFT JOIN saved ON saved.product_id = held.product_id AND saved.own = held.own AND NOT held.unknown
      ), named AS (
        SELECT p ->> 'product_name' AS name, (p ->> 'customer_supplied')::boolean AS own, p ->> 'unit' AS unit, (p ->> 'amount')::numeric AS amount
          FROM jsonb_array_elements(v_says -> 'products') p
      )
      SELECT v_wrong + (EXISTS (SELECT * FROM named EXCEPT ALL SELECT * FROM due) OR EXISTS (SELECT * FROM due EXCEPT ALL SELECT * FROM named))::integer INTO v_wrong;
    END IF;
  END LOOP;
  IF v_wrong > 0 THEN v_fails := v_fails || format(' S2: %s rigs answer wrong;', v_wrong); END IF;

  -- S3. The page is switched off as the owner with the admin's claims, which the role lock on profiles allows.
  SELECT id INTO v_person FROM public.profiles
   WHERE is_active AND (role = 'applicator' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false))) ORDER BY created_at, id LIMIT 1;
  IF v_person IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: an active applicator, or sales rep with Job Schedule, is required'; END IF;
  UPDATE public.profiles SET denied_pages = array_append(COALESCE(denied_pages, '{}'), 'mixer') WHERE id = v_person;
  FOR v_person, v_reason IN
    SELECT v_person, 'PAGE_ACCESS_DENIED: mixer'
    UNION ALL
    SELECT COALESCE((SELECT id FROM public.profiles WHERE is_active AND role NOT IN ('admin', 'sales_rep', 'applicator') ORDER BY created_at, id LIMIT 1), gen_random_uuid()), 'INSUFFICIENT_ROLE'
  LOOP
    PERFORM set_config('request.jwt.claim.sub', v_person::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_person, 'role', 'authenticated')::text, true);
    v_says := NULL;
    BEGIN
      v_says := public.get_rig_carry_in(v_rig);
    EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
      IF SQLERRM <> v_reason THEN v_fails := v_fails || format(' S3: %s, not %s;', SQLERRM, v_reason); END IF;
      CONTINUE;
    END;
    v_fails := v_fails || format(' S3: answered instead of %s;', v_reason);
  END LOOP;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK rig carry-in: S1 ok, S2 ok (% rigs, % with a leftover to take), S3 ok', v_rigs, v_carrying;
END;
$smoke$;
