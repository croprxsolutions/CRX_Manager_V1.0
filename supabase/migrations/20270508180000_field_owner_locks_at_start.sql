-- ============================================================================
-- 20270508180000_field_owner_locks_at_start
-- A field's owner is locked for a job when the job starts.
-- ============================================================================
-- Contract: docs/plans/2026-12-29-field-owner-locks-at-start-CONTRACT.md.
--
-- WHY: the owner's rule (2026-12-29, 2026-12-30): a job sticks with the field's owner when it was started, even over a farm picked by
--   hand; another farm pays only through Field Setup. Before, selling a field after the work began could move the bill, both spraying
--   notices and the proof to the new owner, and an ordinary job kept whoever was saved on it.
--
-- WHAT:
--   1. job_field_owners, private: the locked owner of each field of a started job. Written once, never changed, never dropped by
--      what leaves or joins the job.
--   2. _job_field_owner(job, field), private: the locked owner of a started job; before the start, without a lock, or once the job is
--      cancelled, the owner now. _job_one_farm_fields(job), private: the fields with one farm saved at 100%.
--   3. The start (jobs.status goes from 'scheduled' to the work, whoever writes it) locks every field of the job. One farm saved for a
--      whole field becomes Field Setup's split of today, or without one the owner; a program linked to a farm that no longer pays goes
--      with it. On an ordinary job a planned field with nothing saved gets the same, for Create Invoice bills by the saved split. A
--      split between farms stays as it is.
--   4. A field that joins a started job for the first time, planned or added by the crew, is locked then.
--   5. The readers that fell back to the owner, or on a tank-stock job to the job's customer, take the locked owner:
--      _field_job_setup_payers (bill and the notice after spraying), _job_post_notice_farms (that notice, ordinary job),
--      _job_pre_notice_farms and preview_job_pre_notice (the notice before; until the start they also pass over one farm saved for a
--      whole field, as the start will), _field_work_extra_eligible and _field_work_extra_payer (may the crew add a field, and under
--      whom), resolve_line_split_vector (Split Billing) and the last fallback of get_job_proof_data.
--   6. get_job_page_payers, for the job page: the locked owners of a started job.
--   7. Jobs that are there already: a lock for each field of a started or completed job with no live invoice, with today's owner.
--
-- CHANGES AT THE APPLY: no job, split or bill. Two answers can change: the proof of a started job with no live invoice and no split
--   saved, from the job's customer to the owner, who is billed; and the notice before spraying of a planned job with one farm saved that
--   is not who Field Setup, or without a split there the field's owner, says: it names the farm the start will take, and on a
--   tank-stock job no longer lists the saved farm as on the split but not told.
-- NOT CHANGED: signatures, grants, roles and checks of what was there; bills, notices and records already made.
-- LOCKS: the start reads the owners once and takes no row lock on a field itself, but the foreign keys of the rows it writes do take
--   a key-share lock. save_field and set_field_boundary hold the field FOR UPDATE and then update its jobs when the acres change.
--   So one of those and a start at the same moment can deadlock: PostgreSQL undoes one of the two whole, and a retry works. Other
--   saves of a job's rows carry the same risk today. An owner change alone never touches a job.
-- caller-analysis: _field_job_setup_payers :: _field_job_split_picks, _field_job_payer_options and _field_job_billing_answer; EXECUTE stays revoked from every API role
-- caller-analysis: _field_work_extra_payer :: save_field_work_pass and link_field_work_pass_field; EXECUTE stays revoked from every API role
-- caller-analysis: _field_work_extra_eligible :: save_field_work_pass and get_field_extra_field_choices; EXECUTE stays revoked from every API role
-- caller-analysis: _job_pre_notice_farms :: preview_job_pre_notice and _record_job_pre_notifications_replay_impl_20261015; EXECUTE stays revoked from every API role
-- caller-analysis: _job_post_notice_farms :: preview_job_post_notice and _record_job_post_notifications_replay_impl_20261015; EXECUTE stays revoked from every API role
-- caller-analysis: preview_job_pre_notice :: grants unchanged; the job page runs it as authenticated and keeps EXECUTE
-- caller-analysis: resolve_line_split_vector :: _save_field_app_split_invoice_impl and the Split Billing page, which runs it as authenticated; grants unchanged
-- caller-analysis: get_job_proof_data :: grants unchanged; the proof preview and send on the field invoice page run as authenticated and keep EXECUTE
-- actor-binding-check: exempt (no function here takes an actor)
--
-- NEEDS: 20270504080000 (who pays a tank-stock job, with the office's picks) and 20270507020000 (the notice before spraying).
-- APPLY: with the migration runner: one transaction, and the ledger row that the undo needs. The job page goes in with it, in the
--   same step: it asks for get_job_page_payers, and cannot save a job where that is not there.
-- ROLLBACK: the job page first, then scripts/smoke/field-owner-locks-at-start-reverse.sql. Splits written at a start stay: they are who
--   those jobs were started with. The farm a start replaced, and a program link it removed, do not come back.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _owner_lock_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _owner_lock_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'OWNER_LOCK_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regclass('public.job_field_owners') IS NOT NULL OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('_job_locked_owner', '_job_field_owner', '_job_one_farm_fields', 'get_job_page_payers',
         '_lock_joining_field_owner', '_lock_job_field_owners')) THEN
    RAISE EXCEPTION 'OWNER_LOCK_PREFLIGHT: this migration was already applied';
  END IF;
  -- The bodies replaced below, and what the new functions read.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_job_setup_payers', 'public._field_job_setup_payers(uuid)', '7d49e116940d404a8f8af8215d58dab5', true, 'public', 'postgres=X/postgres'),
      ('_field_work_extra_payer', 'public._field_work_extra_payer(uuid,uuid,date)', '09402862c6de49bf6aaca6797554f3ba', true, 'public', 'postgres=X/postgres'),
      ('_job_pre_notice_farms', 'public._job_pre_notice_farms(uuid)', 'bcce9d0188e640dba2e169485fdbae3b', true, 'public', 'postgres=X/postgres'),
      ('get_job_proof_data', 'public.get_job_proof_data(uuid,uuid)', 'f06e31439f4fec3689153befa510e6f2', true, 'public, extensions', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_field_work_extra_eligible', 'public._field_work_extra_eligible(uuid,uuid,date)', '8a16f30665d3c36d7ba7a26203e26967', true, 'public', 'postgres=X/postgres'),
      ('_job_post_notice_farms', 'public._job_post_notice_farms(uuid)', '082f55b3c43bfab6d4d35c4cfd23cb1f', true, 'public', 'postgres=X/postgres'),
      ('preview_job_pre_notice', 'public.preview_job_pre_notice(uuid)', 'c2bed58943525fb1b069d1f7063978f2', true, 'public', 'authenticated=X/postgres postgres=X/postgres'),
      ('resolve_line_split_vector', 'public.resolve_line_split_vector(uuid[],uuid,jsonb)', '11d71706802470dcb944648ff2cf3205', true, 'public', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_job_has_live_invoice_20270317', 'public._job_has_live_invoice_20270317(uuid)', 'ab1c236a328551d2fab5de160d003db9', true, 'public', 'postgres=X/postgres'),
      ('_field_billing_copy_expected_20270303', 'public._field_billing_copy_expected_20270303(uuid)', 'a9ea625ccfbb1335ee491e742668a35b', false, 'public', 'postgres=X/postgres')
    ) AS pin(fn, sig, body_md5, secdef, path, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR p.prosecdef IS DISTINCT FROM pin.secdef OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=' || pin.path || ', pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LOCK_PREFLIGHT: not as reviewed (body, owner, settings or grants): %', v_names;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The table. It never stands in the way of a delete: the row goes with its job, field or customer.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE public.job_field_owners (
  job_id   uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  field_id uuid NOT NULL REFERENCES public.fields(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, field_id)
);
CREATE INDEX job_field_owners_field_idx ON public.job_field_owners (field_id);
CREATE INDEX job_field_owners_owner_idx ON public.job_field_owners (owner_id);
ALTER TABLE public.job_field_owners ENABLE ROW LEVEL SECURITY;
CREATE POLICY job_field_owners_deny_api ON public.job_field_owners FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.job_field_owners FROM PUBLIC, anon, authenticated, service_role;
-- Default privileges also give new tables to other roles (a reporting login on production): take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.job_field_owners'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.job_field_owners FROM %s', v_role);
  END LOOP;
END
$strip_grants$;
COMMENT ON TABLE public.job_field_owners IS
  'Private. Each field''s owner when its job started, or when the field joined the started job. Written once, never changed.';

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The owner that counts for a job, and the fields with one farm saved.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._job_locked_owner(p_job_id uuid, p_field_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT o.owner_id FROM public.job_field_owners o JOIN public.jobs j ON j.id = o.job_id
   WHERE o.job_id = p_job_id AND o.field_id = p_field_id AND j.status NOT IN ('scheduled', 'cancelled')
$function$;
COMMENT ON FUNCTION public._job_locked_owner(uuid, uuid) IS
  'Private. The owner locked for a field of a started job; NULL before the start, without a lock, or once the job is cancelled.';
REVOKE ALL ON FUNCTION public._job_locked_owner(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._job_field_owner(p_job_id uuid, p_field_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(public._job_locked_owner(p_job_id, p_field_id), (SELECT f.customer_id FROM public.fields f WHERE f.id = p_field_id))
$function$;
COMMENT ON FUNCTION public._job_field_owner(uuid, uuid) IS
  'Private. The field''s owner for this job: the one locked at the start, else the field''s owner now.';
REVOKE ALL ON FUNCTION public._job_field_owner(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._job_one_farm_fields(p_job_id uuid)
RETURNS TABLE(field_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT s.field_id FROM public.job_field_shares s WHERE s.job_id = p_job_id
   GROUP BY s.field_id HAVING count(*) = 1 AND round(max(s.split_pct), 2) = 100
$function$;
COMMENT ON FUNCTION public._job_one_farm_fields(uuid) IS
  'Private. The fields of a job with one farm saved for all of it. Until the job is started that farm decides nothing: the start puts Field Setup''s split there, or the owner.';
REVOKE ALL ON FUNCTION public._job_one_farm_fields(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_job_page_payers(p_job_id uuid)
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

-- ---------------------------------------------------------------------------------------------------------------
-- 3. A field that joins a started job is locked then. The first lock stays.
-- ---------------------------------------------------------------------------------------------------------------
-- idempotency-body-check: exempt -- trigger function, not a callable RPC; no API role may execute it.
CREATE FUNCTION public._lock_joining_field_owner()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_job uuid;
BEGIN
  IF TG_TABLE_NAME = 'job_fields' THEN
    v_job := NEW.job_id;
  ELSE
    SELECT r.job_id INTO v_job FROM public.job_applied_records r WHERE r.id = NEW.application_record_id;
  END IF;
  INSERT INTO public.job_field_owners (job_id, field_id, owner_id)
  SELECT j.id, f.id, f.customer_id FROM public.jobs j JOIN public.fields f ON f.id = NEW.field_id
   WHERE j.id = v_job AND j.status NOT IN ('scheduled', 'cancelled')
  ON CONFLICT (job_id, field_id) DO NOTHING;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._lock_joining_field_owner() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_lock_joining_field_owner AFTER INSERT OR UPDATE OF job_id, field_id ON public.job_fields
  FOR EACH ROW EXECUTE FUNCTION public._lock_joining_field_owner();
CREATE TRIGGER zz_lock_joining_field_owner AFTER INSERT OR UPDATE OF field_id, extra_field ON public.job_applied_record_fields
  FOR EACH ROW WHEN (NEW.extra_field AND NEW.field_id IS NOT NULL) EXECUTE FUNCTION public._lock_joining_field_owner();

-- ---------------------------------------------------------------------------------------------------------------
-- 4. The start.
-- ---------------------------------------------------------------------------------------------------------------
-- idempotency-body-check: exempt -- trigger function, not a callable RPC; no API role may execute it.
CREATE FUNCTION public._lock_job_field_owners()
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

CREATE TRIGGER zz_lock_job_field_owners AFTER UPDATE OF status ON public.jobs
  FOR EACH ROW WHEN (OLD.status = 'scheduled' AND NEW.status IN ('in_progress', 'completed'))
  EXECUTE FUNCTION public._lock_job_field_owners();

-- ---------------------------------------------------------------------------------------------------------------
-- 5. The readers: the same bodies, with the locked owner in place of the owner of now (in the proof, of the job's customer). Until the
--    start the notice before spraying passes over one farm saved for a whole field, as the start will.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._field_job_setup_payers(p_job_id uuid)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH rf AS (
    SELECT f.id, f.field_id, f.applied_acres AS acres, COALESCE(r.spray_date, r.application_date) AS day,
           CASE WHEN f.extra_field THEN f.extra_added_under_customer_id END AS added_under,
           CASE WHEN f.field_id IS NOT NULL
                THEN public._field_split_in_force_20270303(f.field_id, COALESCE(r.spray_date, r.application_date)) END AS version_id
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), t AS (
    SELECT rf.*, (SELECT sum(p.product_share_micro_pct) FROM public.field_billing_split_payers p WHERE p.version_id = rf.version_id) AS product_total,
           (SELECT sum(p.application_share_micro_pct) FROM public.field_billing_split_payers p WHERE p.version_id = rf.version_id) AS application_total
      FROM rf
  )
  SELECT t.id, t.field_id, t.day, t.acres, p.customer_id,
         CASE WHEN t.product_total > 0 THEN p.product_share_micro_pct::numeric(60,40) / t.product_total ELSE 0 END,
         CASE WHEN t.application_total > 0 THEN p.application_share_micro_pct::numeric(60,40) / t.application_total ELSE 0 END,
         'field_setup', t.version_id
    FROM t JOIN public.field_billing_split_payers p ON p.version_id = t.version_id
   WHERE p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0
  UNION ALL
  SELECT t.id, t.field_id, t.day, t.acres, o.payer, 1, 1,
         CASE WHEN t.added_under IS NOT NULL THEN 'added_under' ELSE 'field_owner' END, NULL
    FROM t CROSS JOIN LATERAL (SELECT COALESCE(t.added_under, public._job_field_owner(p_job_id, t.field_id)) AS payer) o
   WHERE t.product_total IS NULL AND o.payer IS NOT NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_setup_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_work_extra_payer(p_job_id uuid,p_field_id uuid,p_on_date date)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
  WITH job_payers AS (
    SELECT j.customer_id AS customer_id FROM public.jobs j WHERE j.id=p_job_id
    UNION SELECT DISTINCT p.customer_id FROM public.job_fields jf
      JOIN public.field_billing_split_payers p ON p.version_id=public._field_split_in_force_20270303(jf.field_id,p_on_date)
     WHERE jf.job_id=p_job_id AND (p.product_share_micro_pct>0 OR p.application_share_micro_pct>0)
       AND NOT EXISTS (SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id=jf.job_id AND jfs.field_id=jf.field_id)
    -- Astra r3 #3: a planned field's job-specific shares (job_field_shares), when it has any, say who pays on it for this
    -- job, as the customer proof reads them; otherwise its normal split does.
    UNION
    SELECT jfs.customer_id FROM public.job_field_shares jfs JOIN public.job_fields jf ON jf.job_id=jfs.job_id AND jf.field_id=jfs.field_id
     WHERE jfs.job_id=p_job_id
  ), target AS (
    SELECT f.id,public._job_field_owner(p_job_id,f.id) AS owner_id,public._field_split_in_force_20270303(f.id,p_on_date) AS version_id
      FROM public.fields f WHERE f.id=p_field_id
  ), paying AS (
    -- Crew eligibility guarantees a job payer here; office links to any field fall back to any split payer, never NULL.
    SELECT p.customer_id FROM target t JOIN public.field_billing_split_payers p ON p.version_id=t.version_id
     WHERE p.product_share_micro_pct>0 OR p.application_share_micro_pct>0
    UNION
    SELECT t.owner_id FROM target t WHERE t.version_id IS NULL
  ) SELECT customer_id FROM paying ORDER BY (customer_id=(SELECT customer_id FROM public.jobs WHERE id=p_job_id)) DESC,
    (customer_id IN (SELECT customer_id FROM job_payers)) DESC,customer_id LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._field_work_extra_payer(uuid,uuid,date) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_work_extra_eligible(p_job_id uuid, p_field_id uuid, p_on_date date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH job_payers AS (
    SELECT j.customer_id AS customer_id FROM public.jobs j WHERE j.id = p_job_id
    UNION
    SELECT DISTINCT p.customer_id
      FROM public.job_fields jf
      CROSS JOIN LATERAL (SELECT public._field_split_in_force_20270303(jf.field_id, p_on_date) AS version_id) v
      JOIN public.field_billing_split_payers p ON p.version_id = v.version_id
     WHERE jf.job_id = p_job_id AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0)
       AND NOT EXISTS (SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id = jf.job_id AND jfs.field_id = jf.field_id)
    -- Astra r3 #3: a planned field's job-specific shares (job_field_shares), when it has any, say who pays on it for this
    -- job, as the customer proof reads them; otherwise its normal split does.
    UNION
    SELECT jfs.customer_id FROM public.job_field_shares jfs JOIN public.job_fields jf ON jf.job_id=jfs.job_id AND jf.field_id=jfs.field_id
     WHERE jfs.job_id=p_job_id
  ), target AS (
    SELECT f.id, public._job_field_owner(p_job_id, f.id) AS owner_id,
           public._field_split_in_force_20270303(f.id, p_on_date) AS version_id
      FROM public.fields f WHERE f.id = p_field_id
  )
  SELECT CASE
    WHEN t.version_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM public.field_billing_split_payers p JOIN job_payers jp USING (customer_id)
       WHERE p.version_id = t.version_id AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0))
    -- field_billing_defaults is only today's copy. A past spray date with no
    -- split must use the field owner fallback, never today's payer list.
    ELSE EXISTS (SELECT 1 FROM job_payers jp WHERE jp.customer_id = t.owner_id)
  END FROM target t
$function$;
REVOKE ALL ON FUNCTION public._field_work_extra_eligible(uuid,uuid,date) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._job_post_notice_farms(p_job_id uuid)
RETURNS TABLE(customer_id uuid, farm_name text, email text, account_number text, is_primary boolean,
  spray_day date, day_source text, field_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_customer        uuid;
  v_status          text;
  v_stock_path      text;
  v_job_date        date;
  v_ended_unsprayed boolean;
  v_record          uuid;
  v_silent          boolean;
  v_unclear         boolean;
  v_day             date;
  v_source          text := 'spray_record';
BEGIN
  SELECT j.customer_id, j.status, j.stock_path, j.job_date, j.field_ended_unsprayed_at IS NOT NULL
    INTO v_customer, v_status, v_stock_path, v_job_date, v_ended_unsprayed
    FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;
  IF v_status NOT IN ('completed', 'invoiced') THEN
    RAISE EXCEPTION 'JOB_NOT_POST_NOTIFIABLE: job % is % (post-notice requires completed or invoiced)', p_job_id, v_status;
  END IF;
  -- The acres may be the ones being corrected, so nobody is told until the correction is finished. A job whose last pass was
  -- removed by an earlier correction has no filed record left to carry the mark, so the correction itself is asked too.
  IF EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND ar.being_corrected)
     OR public._field_job_open_correction(p_job_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: this job''s spray record is being corrected. Finish the correction, then send the notice. Nothing was sent.';
  END IF;

  IF v_stock_path = 'batch' THEN
    RETURN QUERY
    WITH pay AS MATERIALIZED (
      SELECT p.record_field_id, p.field_id, p.spray_day, p.customer_id FROM public._field_job_pass_payers(p_job_id) p
    ), passes AS (
      SELECT p.field_id, count(DISTINCT p.record_field_id) AS n FROM pay p GROUP BY p.field_id
    ), farm AS (
      SELECT p.customer_id, max(p.spray_day) AS last_day FROM pay p GROUP BY p.customer_id
    ), always AS (
      SELECT p.customer_id, p.field_id FROM pay p JOIN passes s ON s.field_id = p.field_id
       GROUP BY p.customer_id, p.field_id, s.n HAVING count(DISTINCT p.record_field_id) = s.n
    )
    SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer,
           f.last_day, 'spray_record'::text,
           ARRAY(SELECT a.field_id FROM always a WHERE a.customer_id = c.id ORDER BY a.field_id)
      FROM farm f JOIN public.customers c ON c.id = f.customer_id;
    RETURN;
  END IF;

  -- The completion record that kept the sprayed acres, the one billing reads; without one, every record filed for the job.
  v_record := public._job_sprayed_record_20270418(p_job_id);
  -- No record of this job says what was sprayed per field: none was filed, or it has no field rows.
  v_silent := v_record IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.application_records ar
    LEFT JOIN public.application_record_fields arf ON arf.application_record_id = ar.id
    WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (ar.job_applied_record_id IS NOT NULL OR arf.id IS NOT NULL));
  -- An older completion record like that does not say who was sprayed.
  v_unclear := v_silent AND NOT v_ended_unsprayed
    AND EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id);

  SELECT ar.application_date INTO v_day FROM public.application_records ar
   WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (v_record IS NULL OR ar.id = v_record)
   ORDER BY ar.job_applied_record_id IS NOT NULL, ar.created_at, ar.id LIMIT 1;
  IF v_day IS NULL THEN
    SELECT (max(i.actual_start_time) AT TIME ZONE 'America/Chicago')::date INTO v_day FROM public.job_applied_info i WHERE i.job_id = p_job_id;
    v_source := 'job_start';
  END IF;
  IF v_day IS NULL THEN
    v_day := v_job_date;
    v_source := 'job_date';
  END IF;

  RETURN QUERY
  WITH sprayed AS (
    SELECT arf.field_id FROM public.application_records ar
      JOIN public.application_record_fields arf ON arf.application_record_id = ar.id AND arf.acres > 0
     WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (v_record IS NULL OR ar.id = v_record)
    UNION
    SELECT jf.field_id FROM public.job_fields jf WHERE v_unclear AND jf.job_id = p_job_id AND jf.field_id IS NOT NULL
  ), payer AS (
    SELECT s.field_id, jfs.customer_id FROM sprayed s
      JOIN public.job_field_shares jfs ON jfs.job_id = p_job_id AND jfs.field_id = s.field_id
    UNION
    SELECT s.field_id, d.customer_id FROM sprayed s
      JOIN public.field_billing_defaults d ON d.field_id = s.field_id
     WHERE NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = s.field_id)
    UNION
    SELECT s.field_id, COALESCE(public._job_field_owner(p_job_id, s.field_id), v_customer) FROM sprayed s
     WHERE NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = s.field_id)
       AND NOT EXISTS (SELECT 1 FROM public.field_billing_defaults d WHERE d.field_id = s.field_id)
    UNION
    -- No fields, so no acres per field to check.
    SELECT NULL::uuid, v_customer
     WHERE v_silent AND NOT v_ended_unsprayed
       AND NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = p_job_id AND jf.field_id IS NOT NULL)
  )
  SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer,
         v_day, v_source,
         CASE WHEN NOT v_silent THEN f.fields END
    FROM (SELECT p.customer_id, array_agg(p.field_id ORDER BY p.field_id) AS fields FROM payer p GROUP BY p.customer_id) f
    JOIN public.customers c ON c.id = f.customer_id;
END;
$function$;
REVOKE ALL ON FUNCTION public._job_post_notice_farms(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.preview_job_pre_notice(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_farms      jsonb;
  v_split_only jsonb;
  v_result     jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(ARRAY['jobs']);

  -- split_only: on a tank-stock job, a farm on the job's own split for a field with work expected that is not told.
  -- An account number only where two farms, on either list, share a name.
  WITH told AS MATERIALIZED (
    SELECT t.* FROM public._job_pre_notice_farms(p_job_id) t
  ), split_only AS (
    SELECT DISTINCT s.customer_id
      FROM public._job_pre_notice_fields(p_job_id) n
      JOIN public.job_field_shares s ON s.job_id = p_job_id AND s.field_id = n.field_id
      JOIN public.jobs j ON j.id = p_job_id AND j.stock_path = 'batch'
     WHERE n.expected AND NOT EXISTS (SELECT 1 FROM told t WHERE t.customer_id = s.customer_id)
       AND NOT (j.status = 'scheduled' AND s.field_id IN (SELECT a.field_id FROM public._job_one_farm_fields(p_job_id) a))
  ), named AS (
    SELECT l.*, count(*) OVER (PARTITION BY lower(btrim(regexp_replace(l.farm_name, '\s+', ' ', 'g')))) AS same_name
      FROM (SELECT t.customer_id, t.farm_name, t.account_number, t.email IS NOT NULL AS has_email, t.is_primary, true AS is_told FROM told t
            UNION ALL
            SELECT c.id, c.farm_name::text, c.account_number::text, NULL::boolean, false, false
              FROM split_only o JOIN public.customers c ON c.id = o.customer_id) l
  )
  SELECT jsonb_agg(jsonb_build_object('customer_id', n.customer_id, 'farm_name', n.farm_name,
             'account_number', CASE WHEN n.same_name > 1 THEN n.account_number END, 'has_email', n.has_email)
             ORDER BY n.is_primary DESC, n.farm_name, n.customer_id) FILTER (WHERE n.is_told),
         jsonb_agg(jsonb_build_object('customer_id', n.customer_id, 'farm_name', n.farm_name,
             'account_number', CASE WHEN n.same_name > 1 THEN n.account_number END)
             ORDER BY n.farm_name, n.customer_id) FILTER (WHERE NOT n.is_told)
    INTO v_farms, v_split_only
    FROM named n;

  -- A possible double entry is named by its field, with the field's farm where two fields on this job share that name.
  SELECT jsonb_build_object('job_id', p_job_id, 'job_date', j.job_date, 'marked_done', j.field_work_done_at IS NOT NULL,
           'no_fields', x.no_fields, 'double_entry_fields', x.doubles, 'unlinked_acres', x.spots,
           'farms', COALESCE(v_farms, '[]'::jsonb), 'split_only_farms', COALESCE(v_split_only, '[]'::jsonb))
    INTO v_result
    FROM public.jobs j
    CROSS JOIN (SELECT count(n.field_id) = 0 AS no_fields, trim_scale(COALESCE(sum(n.spot_acres), 0)) AS spots,
                       COALESCE(jsonb_agg(n.label ORDER BY n.label, n.field_id) FILTER (WHERE n.possible_double), '[]'::jsonb) AS doubles
                  FROM (SELECT t.*, t.field_name || CASE WHEN count(*) OVER (PARTITION BY lower(btrim(regexp_replace(t.field_name, '\s+', ' ', 'g')))) > 1
                                                         THEN ' (' || btrim(c.farm_name) || ')' ELSE '' END AS label
                          FROM public._job_pre_notice_fields(p_job_id) t
                          LEFT JOIN public.fields f ON f.id = t.field_id LEFT JOIN public.customers c ON c.id = f.customer_id) n) x
   WHERE j.id = p_job_id;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.preview_job_pre_notice(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_job_pre_notice(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public._job_pre_notice_farms(p_job_id uuid)
RETURNS TABLE(customer_id uuid, farm_name text, email text, account_number text, is_primary boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_customer uuid;
  v_status   text;
  v_tank     boolean;
  v_day      date;
BEGIN
  SELECT j.customer_id, j.status, j.stock_path = 'batch', GREATEST(j.job_date, public._field_split_today_20270303())
    INTO v_customer, v_status, v_tank, v_day
    FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;
  IF v_status NOT IN ('scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'JOB_NOT_PRE_NOTIFIABLE: job % is % (pre-notice requires scheduled or in_progress)', p_job_id, v_status;
  END IF;

  RETURN QUERY
  WITH on_job AS MATERIALIZED (
    SELECT n.field_id, n.expected FROM public._job_pre_notice_fields(p_job_id) n WHERE n.field_id IS NOT NULL
  ), need AS (
    SELECT o.field_id FROM on_job o WHERE o.expected
  ), own AS (
    -- The job's own splits. Until the start, one farm saved for a whole field decides nothing: the start replaces it.
    SELECT s.field_id, s.customer_id FROM public.job_field_shares s
     WHERE NOT v_tank AND s.job_id = p_job_id
       AND NOT (v_status = 'scheduled' AND s.field_id IN (SELECT a.field_id FROM public._job_one_farm_fields(p_job_id) a))
  ), split AS (
    -- Tank-stock: the split in force on the day. The office can pick the job's own split only after closing.
    SELECT n.field_id, p.customer_id FROM need n
      JOIN public.field_billing_split_payers p ON p.version_id = public._field_split_in_force_20270303(n.field_id, v_day)
     WHERE v_tank AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0)
    UNION
    SELECT n.field_id, s.customer_id FROM need n JOIN own s ON s.field_id = n.field_id
    UNION
    SELECT n.field_id, d.customer_id FROM need n JOIN public.field_billing_defaults d ON d.field_id = n.field_id
     WHERE NOT v_tank AND NOT EXISTS (SELECT 1 FROM own x WHERE x.field_id = n.field_id)
  ), payer AS (
    SELECT s.customer_id FROM split s
    UNION
    SELECT public._job_field_owner(p_job_id, n.field_id) FROM need n
     WHERE NOT EXISTS (SELECT 1 FROM split s WHERE s.field_id = n.field_id)
    UNION
    SELECT v_customer WHERE NOT EXISTS (SELECT 1 FROM on_job)
  )
  SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer
    FROM payer p JOIN public.customers c ON c.id = p.customer_id;
END;
$function$;
REVOKE ALL ON FUNCTION public._job_pre_notice_farms(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_job_proof_data(p_job_id uuid,p_customer_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,extensions,pg_temp
AS $function$
DECLARE
  v_actor uuid:=auth.uid(); v_role text; v_primary_customer_id uuid; v_job record; v_season integer;
  v_fields jsonb:='[]'::jsonb; v_products jsonb:='[]'::jsonb; v_weather jsonb:=NULL; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id=v_actor AND p.is_active;
  IF v_role IS NULL OR v_role NOT IN ('admin','sales_rep') THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required'; END IF;
  SELECT j.id,j.job_number,j.status,j.job_date,j.season,j.customer_id,j.applicator_id,j.stock_path,j.field_ended_unsprayed_at,
    pr.full_name AS applicator_name INTO v_job FROM public.jobs j LEFT JOIN public.profiles pr ON pr.id=j.applicator_id
    WHERE j.id=p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOB_NOT_FOUND: This job is unavailable.'; END IF;
  v_season:=v_job.season; v_primary_customer_id:=v_job.customer_id;

  IF v_job.stock_path='batch' THEN
    SELECT COALESCE(jsonb_agg(row_data ORDER BY (row_data->>'sort_order')::integer NULLS LAST,row_data->>'field_name'),'[]'::jsonb)
      INTO v_fields FROM (
      SELECT jsonb_build_object('field_id',rows.field_id,'field_name',rows.field_name,'county',rows.county,'state',rows.state,
        'acres',rows.acres,'acres_source',rows.acres_source,'centroid_geojson',rows.centroid_geojson,
        'boundary_geojson',rows.boundary_geojson,'harvest_date',rows.harvest_date,'sort_order',rows.sort_order) AS row_data
      FROM (
        SELECT f.id AS field_id,f.field_name,f.county,f.state,
          -- Luna r17 MED 9: a job ended unsprayed shows no applied acres for a field with no pass.
          CASE WHEN passes.any_pass THEN greatest(COALESCE(passes.active_acres,0),0)
               -- Astra r4 #15: once the job is closed, a field with no pass was not sprayed.
               WHEN closures.fully_closed OR v_job.field_ended_unsprayed_at IS NOT NULL OR v_job.status IN ('completed','invoiced') THEN 0
               ELSE greatest(COALESCE(f.override_acres,f.measured_acres,f.total_acres,0),0) END AS acres,
          CASE WHEN passes.any_pass THEN 'applied' WHEN closures.fully_closed THEN 'closed'
               WHEN v_job.field_ended_unsprayed_at IS NOT NULL OR v_job.status IN ('completed','invoiced') THEN 'unsprayed'
               WHEN f.override_acres IS NOT NULL THEN 'override' WHEN f.measured_acres IS NOT NULL THEN 'measured'
               WHEN f.total_acres IS NOT NULL THEN 'total' ELSE NULL END AS acres_source,
          ST_AsGeoJSON(f.centroid)::text AS centroid_geojson,
          ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text AS boundary_geojson,
          (SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
             AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL
             ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1) AS harvest_date,
          jf.sort_order
        FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id
        -- Luna r18 MED: a field whose only passes were removed counts as having no pass.
        LEFT JOIN LATERAL (SELECT bool_or(r.review_decision IS DISTINCT FROM 'removed') AS any_pass,
          sum(CASE WHEN r.review_decision IS DISTINCT FROM 'removed' AND (p_customer_id IS NULL
                OR EXISTS(SELECT 1 FROM public.job_field_shares js WHERE js.job_id=p_job_id AND js.field_id=f.id)
                OR public._field_work_pays_on(f.id,p_customer_id,COALESCE(r.spray_date,r.application_date),COALESCE(public._job_locked_owner(p_job_id,f.id),v_primary_customer_id)))
               THEN rf.applied_acres ELSE 0 END) AS active_acres
          FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=p_job_id AND rf.field_id=f.id AND NOT rf.extra_field) passes ON true
        LEFT JOIN LATERAL (SELECT COALESCE(c.acres_closed,0)>=public._field_work_planned_acres(jf.job_id,jf.field_id) AS fully_closed
          FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id AND c.field_id=f.id
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1) closures ON true
        WHERE jf.job_id=p_job_id
          -- A field sprayed only as a saved extra is shown once, by the extra branch below with its stored payer (Codex App P2).
          AND (COALESCE(passes.any_pass,false) OR NOT EXISTS(SELECT 1 FROM public.job_applied_records rx
                 JOIN public.job_applied_record_fields rfx ON rfx.application_record_id=rx.id
                WHERE rx.job_id=p_job_id AND rfx.field_id=f.id AND rfx.extra_field AND rx.review_decision IS DISTINCT FROM 'removed'))
          AND (
          p_customer_id IS NULL OR EXISTS(SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id=p_job_id AND jfs.field_id=f.id AND jfs.customer_id=p_customer_id)
          -- Mason 2026-12-06 ("Fix them first"): the payer is the split in force on each active pass's spray date (the
          -- job date before any pass), not today's billing defaults, so a later split change cannot move sprayed acres.
          OR (NOT EXISTS(SELECT 1 FROM public.job_field_shares jfs2 WHERE jfs2.job_id=p_job_id AND jfs2.field_id=f.id)
            AND EXISTS(SELECT 1 FROM (
                SELECT DISTINCT COALESCE(sr.spray_date,sr.application_date) AS d FROM public.job_applied_records sr
                  JOIN public.job_applied_record_fields srf ON srf.application_record_id=sr.id
                 WHERE sr.job_id=p_job_id AND srf.field_id=f.id AND sr.review_decision IS DISTINCT FROM 'removed'
                UNION ALL
                SELECT COALESCE(v_job.job_date,current_date) WHERE NOT COALESCE(passes.any_pass,false)) dd
              WHERE public._field_work_pays_on(f.id,p_customer_id,dd.d,COALESCE(public._job_locked_owner(p_job_id,f.id),v_primary_customer_id))))
        )
        UNION ALL
        SELECT f.id,f.field_name,f.county,f.state,greatest(sum(rf.applied_acres),0),'applied',
          ST_AsGeoJSON(f.centroid)::text,ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text,
          (SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
             AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL
             ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1),NULL::integer
        FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          JOIN public.fields f ON f.id=rf.field_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND rf.extra_field AND rf.field_id IS NOT NULL
          AND (p_customer_id IS NULL OR rf.extra_added_under_customer_id=p_customer_id)
          -- A saved extra keeps its stored payer even if the office later adds the field to the plan.
        GROUP BY f.id,f.field_name,f.county,f.state,f.centroid,f.boundary_geom,f.boundary
      ) rows
    ) fields;
  ELSE
    -- Legacy at_completion fields/products retain the 20270225193000 behavior.
    SELECT COALESCE(jsonb_agg(fr ORDER BY (fr->>'sort_order')::int NULLS LAST,fr->>'field_name'),'[]'::jsonb) INTO v_fields
    FROM (SELECT jsonb_build_object('field_id',f.id,'field_name',f.field_name,'county',f.county,'state',f.state,
      'acres',CASE WHEN applied.applied_acres IS NOT NULL THEN greatest(applied.applied_acres,0)
        ELSE greatest(COALESCE(f.override_acres,f.measured_acres,f.total_acres,0),0) END,
      'acres_source',CASE WHEN applied.applied_acres IS NOT NULL THEN 'applied' WHEN f.override_acres IS NOT NULL THEN 'override'
        WHEN f.measured_acres IS NOT NULL THEN 'measured' WHEN f.total_acres IS NOT NULL THEN 'total' ELSE NULL END,
      'centroid_geojson',ST_AsGeoJSON(f.centroid)::text,'boundary_geojson',ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text,
      'harvest_date',(SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
        AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1),
      'sort_order',jf.sort_order) AS fr
      FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id
      LEFT JOIN LATERAL(SELECT sum(rf.applied_acres) AS applied_acres FROM public.job_applied_records r
        JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id AND rf.field_id=f.id
        WHERE r.job_id=p_job_id AND rf.applied_acres IS NOT NULL HAVING sum(rf.applied_acres)>0) applied ON true
      WHERE jf.job_id=p_job_id AND (p_customer_id IS NULL OR EXISTS(SELECT 1 FROM public.job_field_shares jfs
        WHERE jfs.job_id=p_job_id AND jfs.field_id=f.id AND jfs.customer_id=p_customer_id)
        OR (NOT EXISTS(SELECT 1 FROM public.job_field_shares jfs2 WHERE jfs2.job_id=p_job_id AND jfs2.field_id=f.id)
          AND (EXISTS(SELECT 1 FROM public.field_billing_defaults fbd WHERE fbd.field_id=f.id AND fbd.customer_id=p_customer_id)
            OR (NOT EXISTS(SELECT 1 FROM public.field_billing_defaults fbd2 WHERE fbd2.field_id=f.id) AND p_customer_id=COALESCE(public._job_locked_owner(p_job_id,f.id),v_primary_customer_id)))))
    ) s;
  END IF;

  SELECT COALESCE(jsonb_agg(pr ORDER BY (pr->>'sort_order')::int NULLS LAST,pr->>'product_name'),'[]'::jsonb) INTO v_products
  FROM (SELECT jsonb_build_object('product_name',p.product_name,'rate_per_acre',jc.rate_per_acre,'rate_unit',jc.rate_unit,
    'rei_hours',COALESCE(jc.rei_hours,p.rei_hours),'phi_days',COALESCE(jc.phi_days,p.phi_days),'signal_word',p.signal_word,
    'epa_registration',CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END,
    'epa_kept',k.job_id IS NOT NULL,'epa_not_recorded',COALESCE(k.not_recorded,false),'sort_order',jc.sort_order) AS pr
    FROM public.job_chemicals jc JOIN public.products p ON p.id=jc.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=jc.job_id AND k.product_id=jc.product_id WHERE jc.job_id=p_job_id) s;
  SELECT jsonb_build_object('temperature',ja.temperature,'wind_speed',ja.wind_speed,'wind_direction',ja.wind_direction,
      'humidity',ja.humidity,'actual_start',ja.actual_start_time,'actual_end',ja.actual_end_time) INTO v_weather
    FROM public.job_applied_info ja WHERE ja.job_id=p_job_id AND (ja.temperature IS NOT NULL OR ja.wind_speed IS NOT NULL
      OR ja.wind_direction IS NOT NULL OR ja.humidity IS NOT NULL) ORDER BY ja.updated_at DESC NULLS LAST,ja.created_at DESC LIMIT 1;
  RETURN jsonb_build_object('job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'application_date',to_char(v_job.job_date,'YYYY-MM-DD'),'applicator_name',v_job.applicator_name,
    'scoped_customer_id',p_customer_id,'fields',v_fields,'products',v_products,'weather',v_weather);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.resolve_line_split_vector(p_field_ids uuid[], p_source_job_id uuid, p_applied_acres_map jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_field       uuid;
  v_acres       numeric;
  v_field_rows  jsonb;
  v_weights     jsonb := '[]'::jsonb;
  v_result      jsonb;
BEGIN
  -- Authorization (RLS review M1): this is a SECURITY DEFINER read that bypasses the
  -- RLS on job_field_shares / field_billing_defaults / fields, so restrict the
  -- enumeration surface to the app's trust boundary — active admin/sales_rep — exactly
  -- like the save wrapper. (When called from the save writer the actor is already an
  -- admin/sales_rep, so this is a no-op there; it closes the direct-call surface.)
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles
                  WHERE id = auth.uid() AND is_active = true
                    AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized: active admin or sales role required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_field_ids IS NULL OR array_length(p_field_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'RESOLVER_NO_FIELDS: at least one field_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOREACH v_field IN ARRAY p_field_ids
  LOOP
    v_acres := COALESCE((p_applied_acres_map->>v_field::text)::numeric, 0);
    IF v_acres <= 0 THEN
      RAISE EXCEPTION 'RESOLVER_ZERO_ACRES: applied acres must be > 0 for field %', v_field
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF p_source_job_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM job_field_shares s
                    WHERE s.job_id = p_source_job_id AND s.field_id = v_field) THEN
      -- 1) Job snapshot wins.
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', s.customer_id::text,
               'weight',      v_acres * (s.split_pct / 100.0)))
        INTO v_field_rows
        FROM job_field_shares s
       WHERE s.job_id = p_source_job_id AND s.field_id = v_field;
    ELSIF EXISTS (SELECT 1 FROM field_billing_defaults d WHERE d.field_id = v_field) THEN
      -- 2) Field ownership default.
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', d.customer_id::text,
               'weight',      v_acres * (d.split_pct / 100.0)))
        INTO v_field_rows
        FROM field_billing_defaults d
       WHERE d.field_id = v_field;
    ELSE
      -- 3) Fallback: the field's owner at 100%, for a started job the one locked at its start.
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', COALESCE(public._job_locked_owner(p_source_job_id, f.id), f.customer_id)::text,
               'weight',      v_acres))
        INTO v_field_rows
        FROM fields f
       WHERE f.id = v_field;
    END IF;

    IF v_field_rows IS NOT NULL THEN
      v_weights := v_weights || v_field_rows;
    END IF;
  END LOOP;

  -- Largest-remainder conversion of the aggregate weights → micro_pct summing to
  -- exactly 100000000, tie-break customer_id ASC (identical rule to the calculator).
  WITH agg AS (
    SELECT e->>'customer_id' AS customer_id, SUM((e->>'weight')::numeric) AS w
      FROM jsonb_array_elements(v_weights) AS e
     GROUP BY e->>'customer_id'
  ),
  tot AS (SELECT SUM(w) AS total FROM agg),
  ideals AS (
    SELECT a.customer_id,
           (a.w / t.total) * 100000000::numeric AS ideal
      FROM agg a CROSS JOIN tot t
     WHERE t.total > 0
  ),
  bases AS (
    SELECT customer_id, floor(ideal)::bigint AS base, ideal - floor(ideal) AS frac
      FROM ideals
  ),
  resid AS (SELECT 100000000 - COALESCE(SUM(base), 0) AS residual FROM bases),
  ranked AS (
    SELECT customer_id, base,
           row_number() OVER (ORDER BY frac DESC, customer_id ASC) AS rn
      FROM bases
  ),
  allocated AS (
    SELECT customer_id,
           base + CASE WHEN rn <= (SELECT residual FROM resid) THEN 1 ELSE 0 END AS micro_pct
      FROM ranked
  )
  SELECT jsonb_agg(
           jsonb_build_object('customer_id', customer_id, 'micro_pct', micro_pct)
           ORDER BY customer_id ASC
         )
    INTO v_result
    FROM allocated;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'RESOLVER_EMPTY_VECTOR: no billing customers derived from fields'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The Codex round-12 assigned-rep boundary on direct calls is removed (20261013220000):
  -- reps bill and see ANY customer (Mason, 2026-10-13). The active admin/sales_rep gate at the
  -- top still closes this read to every other role.

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.resolve_line_split_vector(uuid[],uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_line_split_vector(uuid[],uuid,jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Jobs that are there already, once. The triggers above hold off every save until this file is in.
-- ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.job_field_owners (job_id, field_id, owner_id)
SELECT k.job_id, k.field_id, f.customer_id
  FROM (SELECT jf.job_id, jf.field_id FROM public.job_fields jf
        UNION
        -- Every pass, also one the office removed: its field may be off the plan now and come back after a sale.
        SELECT r.job_id, rf.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id
        UNION
        -- Sprayed, and taken off the plan of an ordinary job since: the notice after spraying reads it from the filed record.
        SELECT ar.source_id, arf.field_id FROM public.application_records ar JOIN public.application_record_fields arf ON arf.application_record_id = ar.id
         WHERE ar.source_type = 'job' AND arf.field_id IS NOT NULL) k
  JOIN public.jobs j ON j.id = k.job_id AND j.status NOT IN ('scheduled', 'cancelled')
  JOIN public.fields f ON f.id = k.field_id
 WHERE NOT public._job_has_live_invoice_20270317(j.id);

-- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
DO $new_function_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid IN ('public._job_locked_owner(uuid,uuid)'::regprocedure,
         'public._job_field_owner(uuid,uuid)'::regprocedure,
         'public._job_one_farm_fields(uuid)'::regprocedure,
         'public.get_job_page_payers(uuid)'::regprocedure,
         'public._lock_joining_field_owner()'::regprocedure,
         'public._lock_job_field_owners()'::regprocedure)
       AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = 'get_job_page_payers' AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
END
$new_function_grants$;

DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_job_field_owner', 'public._job_field_owner(uuid,uuid)', '1239619ddd60811659e08b0d5a289c3e', 's', 'public', 'postgres=X/postgres'),
      ('_job_locked_owner', 'public._job_locked_owner(uuid,uuid)', 'd493d83c00228cce199d1ca4640cd233', 's', 'public', 'postgres=X/postgres'),
      ('_job_one_farm_fields', 'public._job_one_farm_fields(uuid)', 'f9731dfc92716a34d872b35079ee6328', 's', 'public', 'postgres=X/postgres'),
      ('get_job_page_payers', 'public.get_job_page_payers(uuid)', '074ec6456495fc840d0139e19cb80a4b', 's', 'public', 'authenticated=X/postgres postgres=X/postgres'),
      ('_field_work_extra_eligible', 'public._field_work_extra_eligible(uuid,uuid,date)', '3dcea6a4231ed527aa90f010902fca88', 's', 'public', 'postgres=X/postgres'),
      ('_job_post_notice_farms', 'public._job_post_notice_farms(uuid)', 'b252484dfb317c2c7883aedf451b6c0f', 's', 'public', 'postgres=X/postgres'),
      ('preview_job_pre_notice', 'public.preview_job_pre_notice(uuid)', '7264607bfdcb772117a0beb2cb891a7d', 's', 'public', 'authenticated=X/postgres postgres=X/postgres'),
      ('_lock_joining_field_owner', 'public._lock_joining_field_owner()', '7bdd647eca2e50a15dd432ea4c9a776b', 'v', 'public', 'postgres=X/postgres'),
      ('_lock_job_field_owners', 'public._lock_job_field_owners()', 'd992406f711a83b8c380461fed6c0cf1', 'v', 'public', 'postgres=X/postgres'),
      ('_field_job_setup_payers', 'public._field_job_setup_payers(uuid)', '7d787742fecfd5a1f6a2a3dc128d4cd2', 's', 'public', 'postgres=X/postgres'),
      ('_field_work_extra_payer', 'public._field_work_extra_payer(uuid,uuid,date)', 'e76a2e16d00aaeecede2a8972f82856b', 's', 'public', 'postgres=X/postgres'),
      ('_job_pre_notice_farms', 'public._job_pre_notice_farms(uuid)', '60e533d396d5277c58f6c77aa7ff497e', 's', 'public', 'postgres=X/postgres'),
      ('resolve_line_split_vector', 'public.resolve_line_split_vector(uuid[],uuid,jsonb)', '9479fb261e78e0380e2c1637958a288f', 's', 'public', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('get_job_proof_data', 'public.get_job_proof_data(uuid,uuid)', '02cb793cfb19b986e6f9c044012b9c1f', 's', 'public, extensions', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
    ) AS pin(fn, sig, body_md5, volatility, path, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR NOT p.prosecdef OR p.provolatile <> pin.volatility::"char" OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=' || pin.path || ', pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LOCK_POSTFLIGHT: a function has the wrong body, mode, owner, settings or grants: %', v_names;
  END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgenabled = 'O' AND NOT t.tgisinternal AND (t.tgrelid, t.tgname, t.tgfoid) IN (
        ('public.jobs'::regclass, 'zz_lock_job_field_owners', 'public._lock_job_field_owners()'::regprocedure),
        ('public.job_fields'::regclass, 'zz_lock_joining_field_owner', 'public._lock_joining_field_owner()'::regprocedure),
        ('public.job_applied_record_fields'::regclass, 'zz_lock_joining_field_owner', 'public._lock_joining_field_owner()'::regprocedure))) <> 3 THEN
    RAISE EXCEPTION 'OWNER_LOCK_POSTFLIGHT: a trigger is missing or off';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.job_field_owners'::regclass) OR EXISTS (
       SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = 'public.job_field_owners'::regclass AND a.grantee <> c.relowner) THEN
    RAISE EXCEPTION 'OWNER_LOCK_POSTFLIGHT: the table is open';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
