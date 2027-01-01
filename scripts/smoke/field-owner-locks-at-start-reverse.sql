-- Undo of 20270507030000_field_owner_locks_at_start.sql. One transaction. Newest first: it refuses while any later migration is in
-- the ledger. The job page that came with it goes back first.
--
-- Puts back the eight function bodies of before and takes away the triggers, their functions and job_field_owners. The splits written
-- when a job was started stay: they are who those jobs were started with. A farm that a start replaced, and a program link it removed,
-- do not come back (the link's history says what it was). On a tank-stock job with no split in Field Setup the bill
-- and the notices follow the field's owner of now again. Takes its own row out of the migration ledger.
-- caller-analysis: _field_job_setup_payers :: same name, arguments and grants
-- caller-analysis: _field_work_extra_payer :: same name, arguments and grants
-- caller-analysis: _job_pre_notice_farms :: same name, arguments and grants
-- caller-analysis: _field_work_extra_eligible :: same name, arguments and grants
-- caller-analysis: _job_post_notice_farms :: same name, arguments and grants
-- caller-analysis: preview_job_pre_notice :: same name, arguments and grants
-- caller-analysis: resolve_line_split_vector :: same name, arguments and grants
-- caller-analysis: get_job_proof_data :: same name, arguments and grants
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20270507030000' OR name = '20270507030000_field_owner_locks_at_start') THEN
    RAISE EXCEPTION 'OWNER_LOCK_REVERSE: 20270507030000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE (me.version = '20270507030000' OR me.name = '20270507030000_field_owner_locks_at_start')
     AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > '20270507030000_field_owner_locks_at_start'));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LOCK_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._job_field_owner(uuid,uuid)', '1239619ddd60811659e08b0d5a289c3e', 'postgres=X/postgres'),
      ('public._job_locked_owner(uuid,uuid)', 'd493d83c00228cce199d1ca4640cd233', 'postgres=X/postgres'),
      ('public._job_one_farm_fields(uuid)', 'f9731dfc92716a34d872b35079ee6328', 'postgres=X/postgres'),
      ('public.get_job_page_payers(uuid)', '0372f8e3466ebb9ec67f1a603a15f2c5', 'authenticated=X/postgres postgres=X/postgres'),
      ('public._field_work_extra_eligible(uuid,uuid,date)', '3dcea6a4231ed527aa90f010902fca88', 'postgres=X/postgres'),
      ('public._job_post_notice_farms(uuid)', 'b252484dfb317c2c7883aedf451b6c0f', 'postgres=X/postgres'),
      ('public.preview_job_pre_notice(uuid)', '7264607bfdcb772117a0beb2cb891a7d', 'authenticated=X/postgres postgres=X/postgres'),
      ('public._lock_joining_field_owner()', '7bdd647eca2e50a15dd432ea4c9a776b', 'postgres=X/postgres'),
      ('public._lock_job_field_owners()', '2b3fd61da170644d7a32fc93d4ab0b79', 'postgres=X/postgres'),
      ('public._field_job_setup_payers(uuid)', '7d787742fecfd5a1f6a2a3dc128d4cd2', 'postgres=X/postgres'),
      ('public._field_work_extra_payer(uuid,uuid,date)', 'e76a2e16d00aaeecede2a8972f82856b', 'postgres=X/postgres'),
      ('public._job_pre_notice_farms(uuid)', '60e533d396d5277c58f6c77aa7ff497e', 'postgres=X/postgres'),
      ('public.resolve_line_split_vector(uuid[],uuid,jsonb)', '9479fb261e78e0380e2c1637958a288f', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('public.get_job_proof_data(uuid,uuid)', '02cb793cfb19b986e6f9c044012b9c1f', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
    ) AS pin(sig, body_md5, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LOCK_REVERSE: not as 20270507030000 wrote it: %. Find out what changed it first.', v_names;
  END IF;
END
$reverse_preflight$;

DROP TRIGGER zz_lock_job_field_owners ON public.jobs;
DROP TRIGGER zz_lock_joining_field_owner ON public.job_fields;
DROP TRIGGER zz_lock_joining_field_owner ON public.job_applied_record_fields;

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
  SELECT t.id, t.field_id, t.day, t.acres, COALESCE(t.added_under, fl.customer_id), 1, 1,
         CASE WHEN t.added_under IS NOT NULL THEN 'added_under' ELSE 'field_owner' END, NULL
    FROM t LEFT JOIN public.fields fl ON fl.id = t.field_id
   WHERE t.product_total IS NULL AND COALESCE(t.added_under, fl.customer_id) IS NOT NULL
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
    SELECT f.id,f.customer_id AS owner_id,public._field_split_in_force_20270303(f.id,p_on_date) AS version_id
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
    SELECT f.id, f.customer_id AS owner_id,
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
    SELECT s.field_id, COALESCE(f.customer_id, v_customer) FROM sprayed s LEFT JOIN public.fields f ON f.id = s.field_id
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
  ), split AS (
    -- Tank-stock: the split in force on the day. The office can pick the job's own split only after closing.
    SELECT n.field_id, p.customer_id FROM need n
      JOIN public.field_billing_split_payers p ON p.version_id = public._field_split_in_force_20270303(n.field_id, v_day)
     WHERE v_tank AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0)
    UNION
    SELECT n.field_id, s.customer_id FROM need n
      JOIN public.job_field_shares s ON s.job_id = p_job_id AND s.field_id = n.field_id
     WHERE NOT v_tank
    UNION
    SELECT n.field_id, d.customer_id FROM need n JOIN public.field_billing_defaults d ON d.field_id = n.field_id
     WHERE NOT v_tank AND NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = n.field_id)
  ), payer AS (
    SELECT s.customer_id FROM split s
    UNION
    SELECT f.customer_id FROM need n JOIN public.fields f ON f.id = n.field_id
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
                OR public._field_work_pays_on(f.id,p_customer_id,COALESCE(r.spray_date,r.application_date),v_primary_customer_id))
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
              WHERE public._field_work_pays_on(f.id,p_customer_id,dd.d,v_primary_customer_id)))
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
            OR (NOT EXISTS(SELECT 1 FROM public.field_billing_defaults fbd2 WHERE fbd2.field_id=f.id) AND p_customer_id=v_primary_customer_id))))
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
      -- 3) Fallback: the field's owner at 100%.
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', f.customer_id::text,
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

DROP FUNCTION public._lock_job_field_owners();
DROP FUNCTION public._lock_joining_field_owner();
DROP FUNCTION public.get_job_page_payers(uuid);
DROP FUNCTION public._job_one_farm_fields(uuid);
DROP FUNCTION public._job_field_owner(uuid, uuid);
DROP FUNCTION public._job_locked_owner(uuid, uuid);
DROP TABLE public.job_field_owners;

DO $reverse_postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public._field_job_setup_payers(uuid)', '7d49e116940d404a8f8af8215d58dab5', 'public', 'postgres=X/postgres'),
        ('public._field_work_extra_payer(uuid,uuid,date)', '09402862c6de49bf6aaca6797554f3ba', 'public', 'postgres=X/postgres'),
        ('public._job_pre_notice_farms(uuid)', 'bcce9d0188e640dba2e169485fdbae3b', 'public', 'postgres=X/postgres'),
        ('public._field_work_extra_eligible(uuid,uuid,date)', '8a16f30665d3c36d7ba7a26203e26967', 'public', 'postgres=X/postgres'),
        ('public._job_post_notice_farms(uuid)', '082f55b3c43bfab6d4d35c4cfd23cb1f', 'public', 'postgres=X/postgres'),
        ('public.preview_job_pre_notice(uuid)', 'c2bed58943525fb1b069d1f7063978f2', 'public', 'authenticated=X/postgres postgres=X/postgres'),
        ('public.resolve_line_split_vector(uuid[],uuid,jsonb)', '11d71706802470dcb944648ff2cf3205', 'public', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
        ('public.get_job_proof_data(uuid,uuid)', 'f06e31439f4fec3689153befa510e6f2', 'public, extensions', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')) AS pin(sig, body_md5, path, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=' || pin.path || ', pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 8 THEN
    RAISE EXCEPTION 'OWNER_LOCK_REVERSE: a function was not put back as it was';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270507030000' OR name = '20270507030000_field_owner_locks_at_start';
NOTIFY pgrst, 'reload schema';
COMMIT;
