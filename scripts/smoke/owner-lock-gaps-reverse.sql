-- Undo of 20270510110000_owner_lock_gaps.sql. One transaction. Newest first: it refuses while any later migration is in the ledger.
-- The job page that came with it goes back first.
--
-- Puts back the three function bodies of before and takes away the five new functions, the table job_payer_picks and the reserved feed line.
-- Splits made a whole 100%, locks taken from a tank job's first bill and farms picked on completed jobs stay: they are who those jobs bill.
-- Who picked a farm by hand is then only in the activity feed. Takes its own row out of the migration ledger.
-- caller-analysis: save_job :: same name, arguments and grants
-- caller-analysis: get_job_page_payers :: same name, arguments and grants
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20270510110000' OR name = '20270510110000_owner_lock_gaps') THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: 20270510110000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE (me.version = '20270510110000' OR me.name = '20270510110000_owner_lock_gaps')
     AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > '20270510110000_owner_lock_gaps'));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_payers_today(uuid,uuid)', '37f63ce087a9fc666ba7edcf44629ccd', 'postgres=X/postgres'),
      ('public._make_job_splits_whole(uuid,uuid[])', '7523b7b742dd4d3081ebf014a44a3792', 'postgres=X/postgres'),
      ('public._job_payer_is_picked(uuid,uuid)', '342d529c653ee75868b0deb6ca88291b', 'postgres=X/postgres'),
      ('public._settle_saved_job_payers(uuid,jsonb)', 'fb1a5dc17b6b021a2fa475f38ef47a20', 'postgres=X/postgres'),
      ('public.pick_completed_job_payer(uuid,uuid,uuid,text)', 'fead852e79096d6e8bb432b1262151ec', 'authenticated=X/postgres postgres=X/postgres'),
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', 'cd845283f6d370dd09c63d228bd64478', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('public._lock_job_field_owners()', '47afbe396f2335bf7674486df279f35a', 'postgres=X/postgres'),
      ('public.get_job_page_payers(uuid)', '2ffcd0d4812ecbc422084ef4520a3f98', 'authenticated=X/postgres postgres=X/postgres')
    ) AS pin(sig, body_md5, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: not as 20270510110000 wrote it: %. Find out what changed it first.', v_names;
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text, ''jobpayerpicked''::text])))'
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: the activity feed''s insert rule is not the one 20270510110000 wrote. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

-- idempotency-body-check: exempt -- trigger function, not a callable RPC; no API role may execute it.
CREATE OR REPLACE FUNCTION public._lock_job_field_owners()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_fields jsonb;  -- each field of the job, also one the crew added with the first pass: its owner now, and who pays it by Field Setup
  v_write  uuid[]; -- the fields whose saved split the start writes
BEGIN
  -- Read once, so the split written and the lock always speak of the same moment, whatever Field Setup saves meanwhile.
  -- Field Setup's split of today itself, not the copy of it, which is refreshed a few minutes after midnight.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id', f.id, 'owner_id', f.customer_id, 'payers',
           COALESCE(NULLIF(public._field_billing_copy_expected_20270303(f.id), '[]'::jsonb),
                    jsonb_build_array(jsonb_build_object('c', f.customer_id, 'pct', 100, 'pri', true))))), '[]'::jsonb)
    INTO v_fields
    FROM public.fields f
   WHERE f.id IN (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id = NEW.id
                  UNION
                  SELECT rf.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id
                   WHERE r.job_id = NEW.id AND rf.extra_field);

  -- One farm saved that is not who pays; and on an ordinary job a planned field with nothing saved: Create Invoice bills by the saved split.
  SELECT array_agg(x.field_id) INTO v_write
    FROM (SELECT (e->>'field_id')::uuid AS field_id, e->'payers' AS payers FROM jsonb_array_elements(v_fields) e) x
   WHERE (x.field_id IN (SELECT a.field_id FROM public._job_one_farm_fields(NEW.id) a)
          AND NOT (jsonb_array_length(x.payers) = 1 AND EXISTS (SELECT 1 FROM public.job_field_shares s
                    WHERE s.job_id = NEW.id AND s.field_id = x.field_id AND s.customer_id::text = x.payers->0->>'c')))
      OR (NEW.stock_path IS DISTINCT FROM 'batch'
          AND EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = NEW.id AND jf.field_id = x.field_id)
          AND NOT EXISTS (SELECT 1 FROM public.job_field_shares s WHERE s.job_id = NEW.id AND s.field_id = x.field_id));

  IF v_write IS NOT NULL THEN
    -- A program linked to a farm that no longer pays for the field's products goes with that farm's share: a link can only name a
    -- farm on the saved split (job_payer_program_links_saved_split_fk), also when that farm still pays for the application.
    WITH gone AS (
      DELETE FROM public.job_payer_program_links l
       WHERE l.job_id = NEW.id AND l.field_id = ANY (v_write) AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_fields) e, jsonb_array_elements(e->'payers') p
          WHERE e->>'field_id' = l.field_id::text AND p->>'c' = l.payer_id::text)
      RETURNING l.field_id, l.payer_id, l.section_id
    )
    INSERT INTO public.job_payer_program_link_events (job_id, field_id, payer_id, previous_section_id, section_id, description, performed_by)
    SELECT NEW.id, g.field_id, g.payer_id, g.section_id, NULL,
           format('Paying farm program for %s removed: the job started and another farm pays for its products', f.field_name), auth.uid()
      FROM gone g JOIN public.fields f ON f.id = g.field_id
     WHERE auth.uid() IS NOT NULL;

    DELETE FROM public.job_field_shares s WHERE s.job_id = NEW.id AND s.field_id = ANY (v_write);
    -- Field Setup takes a split up to 0.01% off (3 x 33.33); a job's must be 100%, so the main payer takes the rest. One with no more
    -- than 0.01% itself could end at nothing, which no share may be: then the largest payer takes it.
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
    SELECT NEW.id, (e->>'field_id')::uuid, (p->>'c')::uuid, (p->>'pct')::numeric + CASE WHEN p->>'c' = (
               SELECT a->>'c' FROM jsonb_array_elements(e->'payers') a
                ORDER BY ((a->>'pri')::boolean AND (a->>'pct')::numeric > 0.01) DESC, (a->>'pct')::numeric DESC, a->>'c' LIMIT 1)
             THEN 100 - (SELECT sum((a->>'pct')::numeric) FROM jsonb_array_elements(e->'payers') a) ELSE 0 END, (p->>'pri')::boolean
      FROM jsonb_array_elements(v_fields) e, jsonb_array_elements(e->'payers') p
     WHERE (e->>'field_id')::uuid = ANY (v_write);
  END IF;

  INSERT INTO public.job_field_owners (job_id, field_id, owner_id)
  SELECT NEW.id, (e->>'field_id')::uuid, (e->>'owner_id')::uuid FROM jsonb_array_elements(v_fields) e
  ON CONFLICT (job_id, field_id) DO NOTHING;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._lock_job_field_owners() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_job(p_job_id uuid, p_job_payload jsonb, p_fields jsonb, p_chemicals jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_chemicals jsonb := p_chemicals;
  v_source_payload jsonb;
  v_line jsonb;
  v_completed boolean := false;
  v_admin_actor boolean := public.is_admin();
  v_result jsonb;
  v_before jsonb;
  v_plan jsonb;
  v_expected jsonb := p_job_payload -> 'expected_version';
  v_replay boolean := false;
  v_legacy_replay boolean := false;
  v_current jsonb;
  v_stock_path text;
  v_source_vendor_id uuid;
  v_active_vendor boolean;
  v_customer_source boolean := false;
  v_existing_vendor_ids uuid[] := '{}';
BEGIN
  IF auth.uid() IS NULL OR p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match auth.uid()' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
       AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_job_id IS NULL OR jsonb_typeof(v_expected) = 'null' THEN v_expected := NULL; END IF;
  IF v_expected IS NOT NULL AND (jsonb_typeof(v_expected) <> 'object'
       OR jsonb_typeof(v_expected -> 'core') IS DISTINCT FROM 'string'
       OR CASE WHEN jsonb_typeof(v_expected -> 'dispatches') = 'array'
               THEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_expected -> 'dispatches') e WHERE jsonb_typeof(e) <> 'string')
               ELSE true END) THEN
    RAISE EXCEPTION 'EXPECTED_VERSION_INVALID: expected_version must be what job_edit_version returned' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_chemicals) = 'array' THEN
    SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(t.e -> 'rate_unit') = 'string'
      THEN jsonb_set(t.e, '{rate_unit}', to_jsonb(public.unit_fold_invisible(t.e ->> 'rate_unit'))) ELSE t.e END ORDER BY t.o), '[]'::jsonb)
      INTO v_chemicals FROM jsonb_array_elements(p_chemicals) WITH ORDINALITY AS t(e, o);
  END IF;
  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
    SELECT coalesce(k.request_fingerprint, '') NOT LIKE 'job-cost-v2:%' INTO v_legacy_replay
      FROM public.idempotency_keys k WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'save_job'
      AND (k.expires_at IS NULL OR k.expires_at >= now()) FOR SHARE;
    v_replay := FOUND;
    v_legacy_replay := v_replay AND v_legacy_replay;
  END IF;
  IF p_job_id IS NOT NULL THEN
    SELECT j.status = 'completed', j.stock_path INTO v_completed, v_stock_path
      FROM public.jobs j WHERE j.id = p_job_id FOR UPDATE;
    SELECT COALESCE(array_agg(DISTINCT jc.source_vendor_id ORDER BY jc.source_vendor_id), '{}')
      INTO v_existing_vendor_ids FROM public.job_chemicals jc
     WHERE jc.job_id = p_job_id AND jc.source_vendor_id IS NOT NULL;
  ELSE
    -- Holds the setting row shared through insertion, so the save and its BEFORE INSERT trigger
    -- choose the same stock path even when the release switch is changing.
    v_stock_path := public._field_batch_stock_path();
  END IF;
  -- A new-job retry belongs to the path chosen by the original insert, even if the
  -- release switch has since changed. Resolve that path from the committed receipt's
  -- job row so a batch receipt continues through the same fingerprinting writer.
  IF v_replay AND p_job_id IS NULL THEN
    SELECT j.stock_path INTO v_stock_path
      FROM public.idempotency_keys k
      JOIN public.jobs j ON j.id = NULLIF(k.result->>'job_id', '')::uuid
     WHERE k.idempotency_key = p_idempotency_key
       AND k.operation = 'save_job'
       AND (k.expires_at IS NULL OR k.expires_at >= now());
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
    AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false))) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF v_stock_path = 'batch' THEN
    IF NOT v_replay THEN
      IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch save_job requires p_idempotency_key' USING ERRCODE = '22023';
      END IF;
      IF p_job_payload->'chemicals_source_aware' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'BATCH_SOURCE_AWARE_SAVE_REQUIRED: reload this batch job in the current office screen';
      END IF;
      IF p_job_id IS NOT NULL AND v_expected IS NULL THEN
        RAISE EXCEPTION 'EXPECTED_VERSION_REQUIRED: reload this batch job before saving';
      END IF;
      IF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID'; END IF;
    ELSIF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID';
    END IF;
    v_source_payload := v_chemicals;
    v_chemicals := '[]'::jsonb;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_source_payload)
    LOOP
      IF jsonb_typeof(v_line) IS DISTINCT FROM 'object' THEN
        v_chemicals := v_chemicals || jsonb_build_array(v_line);
        CONTINUE;
      END IF;
      IF NOT (v_line ? 'source_vendor_id') THEN
        RAISE EXCEPTION 'This screen is out of date. Reload the page. Nothing was saved.' USING ERRCODE = 'P0001';
      END IF;
      v_source_vendor_id := NULLIF(v_line->>'source_vendor_id', '')::uuid;
      IF v_source_vendor_id IS NOT NULL THEN
        SELECT v.is_customer_source, v.deleted_at IS NULL
          INTO v_customer_source, v_active_vendor
          FROM public.vendors v WHERE v.id = v_source_vendor_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor'; END IF;
        IF NOT v_replay AND NOT v_active_vendor AND NOT EXISTS (
          SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.source_vendor_id = v_source_vendor_id
        ) THEN
          RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor';
        END IF;
      ELSE
        v_customer_source := false;
      END IF;
      v_chemicals := v_chemicals || jsonb_build_array(
        v_line || jsonb_build_object(
          'customer_supplied', v_customer_source,
          'cost_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'cost_per_unit_cents' END,
          'price_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'price_per_unit_cents' END));
    END LOOP;
  ELSIF v_stock_path = 'at_completion' AND NOT v_replay AND jsonb_typeof(v_chemicals) = 'array' THEN
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_chemicals)
    LOOP
      IF jsonb_typeof(v_line) = 'object'
         AND NULLIF(v_line->>'source_vendor_id', '') IS NOT NULL THEN
        RAISE EXCEPTION 'FIELD_VENDOR_OLD_PATH_NOT_ALLOWED: source vendors are only valid on batch jobs';
      END IF;
    END LOOP;
  END IF;

  IF p_job_id IS NOT NULL AND v_expected IS NOT NULL AND NOT v_replay THEN
    PERFORM 1 FROM public.job_location_dispatches d WHERE d.job_id = p_job_id FOR SHARE;
    v_current := public._job_edit_version(p_job_id);
    IF v_current IS NOT NULL AND (
         v_current ->> 'core' IS DISTINCT FROM v_expected ->> 'core'
         OR ARRAY(SELECT jsonb_array_elements_text(v_current -> 'dispatches') ORDER BY 1)
            IS DISTINCT FROM ARRAY(SELECT jsonb_array_elements_text(v_expected -> 'dispatches') ORDER BY 1)) THEN
      RAISE EXCEPTION 'JOB_CHANGED_SINCE_LOADED: This job changed after you opened it. Nothing was saved. Reload the page to see the job as it is now, then make your edits again.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_completed THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', jc.product_id, 'quantity', jc.quantity, 'unit', jc.unit,
      'customer_supplied', jc.customer_supplied, 'source_vendor_id', jc.source_vendor_id,
      'cost_rate', CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END)), '[]'::jsonb)
      INTO v_before FROM public.job_chemicals jc WHERE jc.job_id = p_job_id;
  END IF;
  IF v_stock_path = 'batch' AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.status IN ('completed','invoiced')) THEN
    v_plan := public._field_job_billed_plan(p_job_id);
  END IF;
  IF v_stock_path = 'batch' THEN
    IF p_job_id IS NOT NULL AND cardinality(v_existing_vendor_ids) > 0 THEN
      INSERT INTO public._field_batch_vendor_reuse_scope(transaction_id, job_id, vendor_id)
      SELECT txid_current(), p_job_id, vendor_id FROM unnest(v_existing_vendor_ids) AS vendor_id
      ON CONFLICT DO NOTHING;
    END IF;
    IF public.is_admin() OR NOT v_legacy_replay THEN
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
    ELSE
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields,
        public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
    END IF;
    IF p_job_id IS NOT NULL THEN
      DELETE FROM public._field_batch_vendor_reuse_scope
       WHERE transaction_id = txid_current() AND job_id = p_job_id;
    END IF;
  ELSIF public.is_admin() OR NOT v_legacy_replay THEN
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
  ELSE
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields,
      public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
  END IF;
  IF v_completed AND EXISTS (
       (SELECT product_id, quantity, unit, customer_supplied, source_vendor_id, cost_rate FROM jsonb_to_recordset(v_before)
         AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid, cost_rate numeric)
        EXCEPT ALL SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id,
          CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id)
       UNION ALL
       (SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id,
          CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id
        EXCEPT ALL SELECT product_id, quantity, unit, customer_supplied, source_vendor_id, cost_rate FROM jsonb_to_recordset(v_before)
          AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid, cost_rate numeric))) THEN
    RAISE EXCEPTION 'JOB_COMPLETED_CHEMICALS_LOCKED: This job is complete. Keep its chemical lines and booked costs as recorded. Nothing was saved.' USING ERRCODE = 'P0001';
  END IF;
  -- A completed or invoiced batch job bills from its plan and its passes, so the rest of the plan is held too, for everyone.
  IF v_plan IS NOT NULL AND v_plan IS DISTINCT FROM public._field_job_billed_plan(p_job_id) THEN
    RAISE EXCEPTION 'JOB_COMPLETED_CHEMICALS_LOCKED: This job is complete. Keep its customer, season, service, fields, split, rates and prices as recorded. To fix what was sprayed, start a correction on the job. Nothing was saved.' USING ERRCODE = 'P0001';
  END IF;
  IF v_replay AND jsonb_typeof(v_result) = 'object' THEN v_result := v_result || jsonb_build_object('replayed', true); END IF;
  RETURN v_result;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_job_page_payers(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(ARRAY['jobs']);
  RETURN (
    SELECT jsonb_build_object('started', j.status NOT IN ('scheduled', 'cancelled'), 'fields', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('field_id', o.field_id, 'customer_id', c.id,
               'customer', jsonb_build_object('farm_name', c.farm_name, 'is_active', c.is_active)) ORDER BY o.field_id)
        FROM public.job_field_owners o JOIN public.customers c ON c.id = o.owner_id
       WHERE o.job_id = j.id AND j.status NOT IN ('scheduled', 'cancelled')), '[]'::jsonb),
      'sprayed', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('field_id', p.field_id, 'customer_id', c.id,
               'customer', jsonb_build_object('farm_name', c.farm_name, 'is_active', c.is_active)) ORDER BY p.field_id, c.id)
        FROM (SELECT DISTINCT x.field_id, x.customer_id FROM public._field_job_pass_payers(j.id) x WHERE x.field_id IS NOT NULL) p
        JOIN public.customers c ON c.id = p.customer_id
       WHERE j.stock_path = 'batch' AND j.status NOT IN ('scheduled', 'cancelled')), '[]'::jsonb))
      FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL);
END;
$function$;
COMMENT ON FUNCTION public.get_job_page_payers(uuid) IS
  'The locked owner of each field of a started job, also one off the plan now, and on a tank job every farm that pays for what was sprayed there; nothing before the start or once cancelled. NULL for a deleted job. Read only. Active admin or sales rep.';
REVOKE ALL ON FUNCTION public.get_job_page_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_job_page_payers(uuid) TO authenticated;

COMMENT ON TABLE public.job_field_owners IS
  'Private. Each field''s owner when its job started, or when the field joined the started job. Written once, never changed.';

DROP FUNCTION public.pick_completed_job_payer(uuid, uuid, uuid, text);
DROP FUNCTION public._settle_saved_job_payers(uuid, jsonb);
DROP FUNCTION public._make_job_splits_whole(uuid, uuid[]);
DROP FUNCTION public._field_payers_today(uuid, uuid);
DROP FUNCTION public._job_payer_is_picked(uuid, uuid);
DROP TABLE public.job_payer_picks;

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') NOT IN ('fieldappsplitdraftcancelled', 'fieldbillingstartdateset', 'jobinvoicessentback', 'jobinvoiced'));

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '450c7d6c96812501ebc8a3cbd48e65b3', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('public._lock_job_field_owners()', 'd992406f711a83b8c380461fed6c0cf1', 'postgres=X/postgres'),
      ('public.get_job_page_payers(uuid)', '074ec6456495fc840d0139e19cb80a4b', 'authenticated=X/postgres postgres=X/postgres')
    ) AS pin(sig, body_md5, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: not put back: %', v_names;
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text])))'
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'OWNER_GAPS_REVERSE: the activity feed''s insert rule was not put back';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270510110000' OR name = '20270510110000_owner_lock_gaps';
NOTIFY pgrst, 'reload schema';
COMMIT;
