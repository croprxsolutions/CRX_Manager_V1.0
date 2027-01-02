-- ============================================================================
-- 20270510110000_owner_lock_gaps
-- Five cases in which a started job's bill could still go to the wrong farm, or not be made at all.
-- ============================================================================
-- Contract: docs/plans/2027-01-01-owner-lock-gaps-CONTRACT.md. Builds on 20270508180000 (a field's owner locks at the start).
--
-- WHAT:
--   1. save_job: a payer that the job page only filled in (its rows say filled_in) is looked up again at the save: Field Setup's split
--      of today, or the owner, on a started job the locked one. Before, the page's own answer was stored: yesterday's split until Field
--      Setup's copy is refreshed a few minutes after midnight, or the owner from before a sale.
--   2. save_job: a page from before this file, on a started job, for a field with nothing saved, can store only the farm that pays now.
--      Any other single farm is refused like a job that changed after it was opened.
--   3. An ordinary job's split at most 0.01% off is made a whole 100% when it is saved and when the job starts, also one farm at 99.996%.
--      The start had that rule for Field Setup's splits; now both use _make_job_splits_whole. A tank job's own split stays as it is: its
--      bill goes by each farm's part of the total, and a choice to bill that split is bound to its exact percents.
--   4. A tank job billed before the owner lock gets its lock from its first bill, so a bill sent back and made again keeps its farm.
--   5. pick_completed_job_payer: on a completed ordinary job the office picks the farm that pays for a field with no payer anywhere, and
--      can change that pick until the job is invoiced. get_job_page_payers says which fields were picked that way. Each pick is a line in
--      the activity feed that only this function can write (activity_insert reserves its kind).
--
-- CHANGES AT THE APPLY: splits at most 0.01% off on ordinary jobs without a live invoice that are not cancelled or deleted become a whole
--   100%; locks for tank jobs that were billed before the owner lock, and for one whose lock was written after that bill its owner. The
--   proof, both notices and the next bill of such a job then name the farm it was billed to. A NOTICE says how many of each.
-- NOT CHANGED: signatures, grants and roles of what was there; locks written before that first bill, as one from a start is; bills, notices and records already made.
-- LOCKS: the new table's foreign keys hold off writes to jobs, fields, customers and profiles until the end, the feed's rule holds off reads
--   and writes of activity_feed, and the splits take a row lock on their job. A save under way then can deadlock with the apply: one of the two is undone whole, and a retry works.
-- caller-analysis: save_job :: the job page is its only caller in the app and runs it as authenticated; grants unchanged
-- caller-analysis: get_job_page_payers :: the job page runs it as authenticated; grants unchanged, one more key, and only for a completed job
--
-- NEEDS: 20270508180000. APPLY: with the migration runner: one transaction, and the ledger row that the undo needs.
-- ROLLBACK: the job page first, then scripts/smoke/owner-lock-gaps-reverse.sql. Splits made whole, the locks of 4 and farms picked stay saved.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _owner_gaps_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _owner_gaps_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'OWNER_GAPS_PREFLIGHT: run this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('_field_payers_today', '_make_job_splits_whole', '_settle_saved_job_payers', 'pick_completed_job_payer', '_job_payer_is_picked')) OR to_regclass('public.job_payer_picks') IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_PREFLIGHT: this migration was already applied';
  END IF;
  -- The bodies replaced below, and what the new functions read.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('save_job', 'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '450c7d6c96812501ebc8a3cbd48e65b3', true, 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_lock_job_field_owners', 'public._lock_job_field_owners()', 'd992406f711a83b8c380461fed6c0cf1', true, 'postgres=X/postgres'),
      ('get_job_page_payers', 'public.get_job_page_payers(uuid)', '074ec6456495fc840d0139e19cb80a4b', true, 'authenticated=X/postgres postgres=X/postgres'),
      ('_job_field_owner', 'public._job_field_owner(uuid,uuid)', '1239619ddd60811659e08b0d5a289c3e', true, 'postgres=X/postgres'),
      ('_field_billing_copy_expected_20270303', 'public._field_billing_copy_expected_20270303(uuid)', 'a9ea625ccfbb1335ee491e742668a35b', false, 'postgres=X/postgres'),
      ('_job_has_live_invoice_20270317', 'public._job_has_live_invoice_20270317(uuid)', 'ab1c236a328551d2fab5de160d003db9', true, 'postgres=X/postgres'),
      ('_field_job_share_basis', 'public._field_job_share_basis(uuid)', 'b1806492f00965ed4999108e7f694209', true, 'postgres=X/postgres')
    ) AS pin(fn, sig, body_md5, secdef, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR p.prosecdef IS DISTINCT FROM pin.secdef OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_PREFLIGHT: not as reviewed (body, owner, settings or grants): %', v_names;
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text])))'
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'OWNER_GAPS_PREFLIGHT: the activity feed''s insert rule is not the one 20270507090000 wrote, or is off. Find out what changed it first.';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The farms picked by hand on completed jobs. Apart from the locks, which say who owned a field and never change.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE public.job_payer_picks (
  job_id      uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  field_id    uuid NOT NULL REFERENCES public.fields(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  picked_by   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  picked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, field_id)
);
CREATE INDEX job_payer_picks_field_idx ON public.job_payer_picks (field_id);
CREATE INDEX job_payer_picks_customer_idx ON public.job_payer_picks (customer_id);
CREATE INDEX job_payer_picks_picked_by_idx ON public.job_payer_picks (picked_by);
ALTER TABLE public.job_payer_picks ENABLE ROW LEVEL SECURITY;
CREATE POLICY job_payer_picks_deny_api ON public.job_payer_picks FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.job_payer_picks FROM PUBLIC, anon, authenticated, service_role;
-- Default privileges also give new tables to other roles (a reporting login on production): take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.job_payer_picks'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.job_payer_picks FROM %s', v_role);
  END LOOP;
END
$strip_grants$;
COMMENT ON TABLE public.job_payer_picks IS
  'Private. The farm the office last picked to pay for a field of a completed job (pick_completed_job_payer). It counts only while that farm is the one saved on the job.';

CREATE FUNCTION public._job_payer_is_picked(p_job_id uuid, p_field_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.job_payer_picks k WHERE k.job_id = p_job_id AND k.field_id = p_field_id
                    AND (SELECT array_agg(s.customer_id) FROM public.job_field_shares s WHERE s.job_id = p_job_id AND s.field_id = p_field_id) = ARRAY[k.customer_id])
$function$;
COMMENT ON FUNCTION public._job_payer_is_picked(uuid, uuid) IS
  'Private. Whether the one farm saved for a field of a job is the one the office picked with pick_completed_job_payer.';
REVOKE ALL ON FUNCTION public._job_payer_is_picked(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Who pays today, and a split made whole.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._field_payers_today(p_field_id uuid, p_owner_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  -- Field Setup's split of today itself, not the copy of it, which is refreshed a few minutes after midnight.
  SELECT COALESCE(NULLIF(public._field_billing_copy_expected_20270303(p_field_id), '[]'::jsonb),
                  jsonb_build_array(jsonb_build_object('c', p_owner_id, 'pct', 100, 'pri', true)))
$function$;
COMMENT ON FUNCTION public._field_payers_today(uuid, uuid) IS
  'Private. Who pays for a field by Field Setup''s split of today, or without one this owner at 100%: [{c: farm, pct, pri: main payer}].';
REVOKE ALL ON FUNCTION public._field_payers_today(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._make_job_splits_whole(p_job_id uuid, p_fields uuid[])
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  -- Field Setup takes a split up to 0.01% off (3 x 33.33), and a save one that rounds to 100.00. A job's must be 100%, so the main payer
  -- takes the rest. One with no more than 0.01% itself could end at nothing, which no share may be: then the largest payer takes it.
  UPDATE public.job_field_shares s SET split_pct = s.split_pct + x.rest
    FROM (SELECT DISTINCT ON (t.field_id) t.id, 100 - sum(t.split_pct) OVER (PARTITION BY t.field_id) AS rest
            FROM public.job_field_shares t JOIN public.jobs j ON j.id = t.job_id
           -- A tank job bills each farm's part of the split's own total, so cents never move there; and the office's choice to bill the job's
           -- split counts only while its percents are the ones chosen. So there only the fields just written.
           WHERE t.job_id = p_job_id AND (j.stock_path IS DISTINCT FROM 'batch' OR t.field_id = ANY (p_fields))
           ORDER BY t.field_id, (t.is_primary AND t.split_pct > 0.01) DESC, t.split_pct DESC, t.customer_id) x
   WHERE s.id = x.id AND x.rest <> 0 AND abs(x.rest) <= 0.01
$function$;
COMMENT ON FUNCTION public._make_job_splits_whole(uuid, uuid[]) IS
  'Private. Makes each split of an ordinary job that is at most 0.01% off a whole 100%, and of a tank job only these fields'' splits. One that is further off stays as it is.';
REVOKE ALL ON FUNCTION public._make_job_splits_whole(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. The start: the body of 20270508180000, with the two functions above in place of its own copy of them.
-- ---------------------------------------------------------------------------------------------------------------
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
  SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id', f.id, 'owner_id', f.customer_id, 'payers',
           public._field_payers_today(f.id, f.customer_id))), '[]'::jsonb)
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
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
    SELECT NEW.id, (e->>'field_id')::uuid, (p->>'c')::uuid, (p->>'pct')::numeric, (p->>'pri')::boolean
      FROM jsonb_array_elements(v_fields) e, jsonb_array_elements(e->'payers') p
     WHERE (e->>'field_id')::uuid = ANY (v_write);
  END IF;
  -- Also a split that stays as it was saved.
  PERFORM public._make_job_splits_whole(NEW.id, v_write);
  -- A farm picked when this job was completed before, and then opened again, is no pick any more.
  DELETE FROM public.job_payer_picks k WHERE k.job_id = NEW.id;

  INSERT INTO public.job_field_owners (job_id, field_id, owner_id)
  SELECT NEW.id, (e->>'field_id')::uuid, (e->>'owner_id')::uuid FROM jsonb_array_elements(v_fields) e
  ON CONFLICT (job_id, field_id) DO NOTHING;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._lock_job_field_owners() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. The save.
-- ---------------------------------------------------------------------------------------------------------------
-- idempotency-body-check: exempt -- private step of save_job, which holds the key; no API role may execute it.
CREATE FUNCTION public._settle_saved_job_payers(p_job_id uuid, p_shares jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_fields jsonb; -- the fields whose payers the page only filled in, with who pays them today
BEGIN
  SELECT jsonb_agg(jsonb_build_object('field_id', x.field_id, 'payers', public._field_payers_today(x.field_id, public._job_field_owner(p_job_id, x.field_id))))
    INTO v_fields
    FROM (SELECT (e->>'field_id')::uuid AS field_id FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_shares) = 'array' THEN p_shares ELSE '[]'::jsonb END) e
           GROUP BY 1 HAVING bool_and(COALESCE(e->'filled_in' = 'true'::jsonb, false))) x;
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.status IN ('scheduled', 'in_progress')) THEN
    -- On a job that was opened again, who pays is settled by its saves and its start: a farm picked while it was completed is no pick any more.
    DELETE FROM public.job_payer_picks k WHERE k.job_id = p_job_id;
  ELSE
    v_fields := NULL;
  END IF;
  IF v_fields IS NOT NULL THEN
    DELETE FROM public.job_field_shares s WHERE s.job_id = p_job_id AND s.field_id IN (SELECT (e->>'field_id')::uuid FROM jsonb_array_elements(v_fields) e);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
    SELECT p_job_id, (e->>'field_id')::uuid, (p->>'c')::uuid, (p->>'pct')::numeric, (p->>'pri')::boolean
      FROM jsonb_array_elements(v_fields) e, jsonb_array_elements(e->'payers') p;
  END IF;
  PERFORM public._make_job_splits_whole(p_job_id, ARRAY(SELECT (e->>'field_id')::uuid FROM jsonb_array_elements(COALESCE(v_fields, '[]'::jsonb)) e));
END;
$function$;
COMMENT ON FUNCTION public._settle_saved_job_payers(uuid, jsonb) IS
  'Private step of save_job, after the splits are stored: the payers the page only filled in are looked up again, and each split is made a whole 100%.';
REVOKE ALL ON FUNCTION public._settle_saved_job_payers(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Body of 20270505070000 with two steps added: the page from before this file, and _settle_saved_job_payers.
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
  -- A page from before 20270510110000 does not say which payers it only filled in (filled_in). On a started job with nothing saved for a
  -- field it can hold the owner of before a sale, so it stores one farm only if that is who pays now. Picked by hand on a page of today is fine.
  IF p_job_id IS NOT NULL AND NOT v_replay AND jsonb_typeof(p_job_payload->'field_shares') = 'array' AND EXISTS (
       SELECT 1 FROM public.jobs j CROSS JOIN LATERAL jsonb_array_elements(p_job_payload->'field_shares') e
         CROSS JOIN LATERAL public._field_payers_today((e->>'field_id')::uuid, public._job_field_owner(j.id, (e->>'field_id')::uuid)) t(payers)
        WHERE j.id = p_job_id AND j.status = 'in_progress' AND NOT e ? 'filled_in' AND round((e->>'split_pct')::numeric, 2) = 100
          AND NOT EXISTS (SELECT 1 FROM public.job_field_shares s WHERE s.job_id = j.id AND s.field_id = (e->>'field_id')::uuid)
          AND NOT (jsonb_array_length(t.payers) = 1 AND (t.payers->0->>'c')::uuid = (e->>'customer_id')::uuid)) THEN
    RAISE EXCEPTION 'JOB_CHANGED_SINCE_LOADED: This job changed after you opened it. Nothing was saved. Reload the page to see the job as it is now, then make your edits again.'
      USING ERRCODE = 'P0001';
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
  IF NOT v_replay THEN
    PERFORM public._settle_saved_job_payers(COALESCE(p_job_id, (v_result->>'job_id')::uuid), p_job_payload->'field_shares');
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

-- ---------------------------------------------------------------------------------------------------------------
-- 5. A completed ordinary job with no payer for a field: the office picks one.
-- ---------------------------------------------------------------------------------------------------------------
-- 20270507090000's rule with one more reserved kind, 'jobpayerpicked': who picked a farm is written by the function below only.
ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') NOT IN ('fieldappsplitdraftcancelled', 'fieldbillingstartdateset', 'jobinvoicessentback', 'jobinvoiced', 'jobpayerpicked'));

CREATE FUNCTION public.pick_completed_job_payer(p_job_id uuid, p_field_id uuid, p_customer_id uuid, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fp text; v_replay jsonb; v_result jsonb;
  v_job public.jobs%ROWTYPE;
  v_field text; v_farm text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(ARRAY['jobs']);
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF p_job_id IS NULL OR p_field_id IS NULL OR p_customer_id IS NULL THEN
    RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. Pick the farm that pays first.';
  END IF;
  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', p_job_id, 'field_id', p_field_id, 'customer_id', p_customer_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'pick_completed_job_payer', v_actor, v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;

  -- Create Invoice holds the job too, so a pick is either in the invoice or refused. Whatever changed while this waited is read after it.
  SELECT * INTO v_job FROM public.jobs j WHERE j.id = p_job_id FOR UPDATE;
  PERFORM 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role IN ('admin', 'sales_rep') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required'; END IF;
  PERFORM public.require_my_page(ARRAY['jobs']);
  IF v_job.id IS NULL OR v_job.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'JOB_NOT_FOUND: This job is unavailable.'; END IF;
  IF v_job.status <> 'completed' OR v_job.stock_path IS NOT DISTINCT FROM 'batch' OR public._job_has_live_invoice_20270317(p_job_id) THEN
    RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. The farm that pays can be picked here only while the job is completed and not invoiced. Reload the page to see the job as it is now.';
  END IF;
  -- As Create Invoice does: a Field Setup save under way, which holds the field, is waited for, and its split is seen below.
  SELECT f.field_name INTO v_field FROM public.job_fields jf JOIN public.fields f ON f.id = jf.field_id WHERE jf.job_id = p_job_id AND jf.field_id = p_field_id FOR SHARE OF f;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. That field is not on this job any more. Reload the page to see the job as it is now.'; END IF;
  SELECT c.farm_name INTO v_farm FROM public.customers c WHERE c.id = p_customer_id AND c.is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. That farm is not active. Make the customer active first, then pick it again.'; END IF;

  -- Only where nobody is saved, or the farm saved is an earlier pick made here.
  IF NOT public._job_payer_is_picked(p_job_id, p_field_id) AND (EXISTS (SELECT 1 FROM public.job_field_shares s WHERE s.job_id = p_job_id AND s.field_id = p_field_id)
       OR EXISTS (SELECT 1 FROM public.field_billing_defaults d WHERE d.field_id = p_field_id)
       OR public._field_billing_copy_expected_20270303(p_field_id) <> '[]'::jsonb) THEN
    RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. This field has a payer by now, on the job or in Field Setup. Reload the page to see it. A Field Setup split that starts today can take a few minutes after midnight to show.';
  END IF;

  -- A linked program can only name a farm on the saved split (job_payer_program_links_saved_split_fk).
  IF EXISTS (SELECT 1 FROM public.job_payer_program_links l WHERE l.job_id = p_job_id AND l.field_id = p_field_id AND l.payer_id <> p_customer_id) THEN
    RAISE EXCEPTION 'JOB_PAYER_PICK_REFUSED: Nothing was saved. A program of the farm that pays now is linked to this field. Take that link off this job first, then pick again.';
  END IF;

  DELETE FROM public.job_field_shares s WHERE s.job_id = p_job_id AND s.field_id = p_field_id;
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (p_job_id, p_field_id, p_customer_id, 100, true);
  INSERT INTO public.job_payer_picks AS k (job_id, field_id, customer_id, picked_by, picked_at) VALUES (p_job_id, p_field_id, p_customer_id, v_actor, now())
  ON CONFLICT (job_id, field_id) DO UPDATE SET customer_id = EXCLUDED.customer_id, picked_by = EXCLUDED.picked_by, picked_at = EXCLUDED.picked_at;
  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('job_payer_picked', format('Job %s: %s picked as the farm that pays for %s', v_job.job_number, v_farm, v_field), v_actor, 'job', p_job_id, p_customer_id);

  v_result := jsonb_build_object('success', true, 'job_id', p_job_id, 'field_id', p_field_id, 'customer_id', p_customer_id);
  PERFORM public.save_idempotency(p_idempotency_key, 'pick_completed_job_payer', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'pick_completed_job_payer', v_fp);
  RETURN v_result;
END;
$function$;
COMMENT ON FUNCTION public.pick_completed_job_payer(uuid, uuid, uuid, text) IS
  'On a completed ordinary job that is not invoiced: saves the farm that pays for a field with no payer on the job or in Field Setup, at 100%, or changes an earlier pick. Active admin or sales rep with the jobs page.';
REVOKE ALL ON FUNCTION public.pick_completed_job_payer(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pick_completed_job_payer(uuid, uuid, uuid, text) TO authenticated;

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
      || CASE WHEN j.status = 'completed' THEN jsonb_build_object('picked', COALESCE((
      SELECT jsonb_agg(k.field_id ORDER BY k.field_id) FROM public.job_payer_picks k
       WHERE k.job_id = j.id AND public._job_payer_is_picked(j.id, k.field_id)), '[]'::jsonb)) ELSE '{}'::jsonb END
      FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL);
END;
$function$;
COMMENT ON FUNCTION public.get_job_page_payers(uuid) IS
  'The locked owner of each field of a started job, also one off the plan now, and on a tank job every farm that pays for what was sprayed there; nothing before the start or once cancelled. On a completed job also picked: the fields whose farm the office picked with pick_completed_job_payer. NULL for a deleted job. Read only. Active admin or sales rep.';
REVOKE ALL ON FUNCTION public.get_job_page_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_job_page_payers(uuid) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Jobs that are there already, once.
-- ---------------------------------------------------------------------------------------------------------------
-- The first bill of a tank job that names a field's owner (source field_owner), also where it went by the job's own split (in_use false):
-- either way it is the earliest record of who owned the field.
COMMENT ON TABLE public.job_field_owners IS
  'Private. Each field''s owner when its job started, or when the field joined the started job. Written once, never changed; only 20270510110000 took the owner of tank jobs billed before the lock from their first bill.';
DO $once$
DECLARE v_locks integer; v_jobs integer; v_old record;
BEGIN
-- Nothing else keeps the owner that a lock written after the first bill had.
CREATE TEMP TABLE _owner_gaps_locks ON COMMIT DROP AS SELECT o.* FROM public.job_field_owners o;
WITH first_bill AS (
SELECT DISTINCT ON (b.job_id, p.field_id) b.job_id, p.field_id, p.customer_id, b.billed_at
  FROM public.field_job_billings b
  JOIN public.jobs j ON j.id = b.job_id AND j.status NOT IN ('scheduled', 'cancelled')
  CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'shared_from'->'pay') AS p(field_id uuid, customer_id uuid, source text)
  JOIN public.fields f ON f.id = p.field_id
  JOIN public.customers c ON c.id = p.customer_id
 WHERE p.source = 'field_owner'
 ORDER BY b.job_id, p.field_id, b.billed_at, b.id
)
INSERT INTO public.job_field_owners AS o (job_id, field_id, owner_id)
SELECT f.job_id, f.field_id, f.customer_id FROM first_bill f
-- A lock written after that bill is not from the start: 20270508180000 gave a job whose bill was sent back by then the owner of that day.
ON CONFLICT (job_id, field_id) DO UPDATE SET owner_id = EXCLUDED.owner_id
 WHERE o.owner_id <> EXCLUDED.owner_id AND o.locked_at > (SELECT f.billed_at FROM first_bill f WHERE f.job_id = o.job_id AND f.field_id = o.field_id);
GET DIAGNOSTICS v_locks = ROW_COUNT;
FOR v_old IN SELECT b.job_id, b.field_id, b.owner_id AS was, o.owner_id AS is_now FROM _owner_gaps_locks b JOIN public.job_field_owners o USING (job_id, field_id) WHERE o.owner_id <> b.owner_id LOOP
  RAISE NOTICE 'OWNER_GAPS: job % field %: the locked owner was % and is now %', v_old.job_id, v_old.field_id, v_old.was, v_old.is_now;
END LOOP;

PERFORM public._make_job_splits_whole(j.id, NULL) FROM public.jobs j
 WHERE j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress', 'completed') AND j.stock_path IS DISTINCT FROM 'batch' AND NOT public._job_has_live_invoice_20270317(j.id)
   AND EXISTS (SELECT 1 FROM public.job_field_shares s WHERE s.job_id = j.id GROUP BY s.field_id HAVING sum(s.split_pct) <> 100 AND abs(sum(s.split_pct) - 100) <= 0.01);
GET DIAGNOSTICS v_jobs = ROW_COUNT;
RAISE NOTICE 'OWNER_GAPS: % field locks taken from a first bill, splits made whole on % jobs', v_locks, v_jobs;
END
$once$;

-- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
DO $new_function_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid IN ('public._field_payers_today(uuid,uuid)'::regprocedure,
         'public._make_job_splits_whole(uuid,uuid[])'::regprocedure,
         'public._job_payer_is_picked(uuid,uuid)'::regprocedure,
         'public._settle_saved_job_payers(uuid,jsonb)'::regprocedure,
         'public.pick_completed_job_payer(uuid,uuid,uuid,text)'::regprocedure)
       AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = 'pick_completed_job_payer' AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
END
$new_function_grants$;

DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_payers_today', 'public._field_payers_today(uuid,uuid)', '37f63ce087a9fc666ba7edcf44629ccd', 's', 'postgres=X/postgres'),
      ('_make_job_splits_whole', 'public._make_job_splits_whole(uuid,uuid[])', '7523b7b742dd4d3081ebf014a44a3792', 'v', 'postgres=X/postgres'),
      ('_job_payer_is_picked', 'public._job_payer_is_picked(uuid,uuid)', '342d529c653ee75868b0deb6ca88291b', 's', 'postgres=X/postgres'),
      ('_settle_saved_job_payers', 'public._settle_saved_job_payers(uuid,jsonb)', 'fb1a5dc17b6b021a2fa475f38ef47a20', 'v', 'postgres=X/postgres'),
      ('pick_completed_job_payer', 'public.pick_completed_job_payer(uuid,uuid,uuid,text)', 'fead852e79096d6e8bb432b1262151ec', 'v', 'authenticated=X/postgres postgres=X/postgres'),
      ('save_job', 'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', 'cd845283f6d370dd09c63d228bd64478', 'v', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_lock_job_field_owners', 'public._lock_job_field_owners()', '47afbe396f2335bf7674486df279f35a', 'v', 'postgres=X/postgres'),
      ('get_job_page_payers', 'public.get_job_page_payers(uuid)', '2ffcd0d4812ecbc422084ef4520a3f98', 's', 'authenticated=X/postgres postgres=X/postgres')
    ) AS pin(fn, sig, body_md5, volatility, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR NOT p.prosecdef OR p.provolatile <> pin.volatility::"char" OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_GAPS_POSTFLIGHT: a function has the wrong body, mode, owner, settings or grants: %', v_names;
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.job_payer_picks'::regclass)
     OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid = 'public.job_payer_picks'::regclass AND a.grantee <> c.relowner) THEN
    RAISE EXCEPTION 'OWNER_GAPS_POSTFLIGHT: the table is open';
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text, ''jobpayerpicked''::text])))'
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'OWNER_GAPS_POSTFLIGHT: the activity feed does not reserve the payer picked line';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
