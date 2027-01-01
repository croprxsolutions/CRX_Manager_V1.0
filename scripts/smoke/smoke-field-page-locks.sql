-- 20270506160000 (page off means off, five job items). Invented rep, customer, product, job and spray record; a real active admin.
-- The rep saves a tag, a tag on a job, a worksheet, an attachment row, lot numbers and a notice with their pages on; with the page off each is
-- refused with the page message and nothing changes; the notice after spraying still goes with one of its two pages on; the
-- admin is never stopped. The full matrix is in prove-field-page-locks-real-schema.mjs. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid := gen_random_uuid();
  v_grower uuid;
  v_product uuid;
  v_ahead uuid;
  v_done uuid;
  v_record uuid;
  v_version text;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_save record;
BEGIN
  IF to_regprocedure('public.my_page_is_on(text[])') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270506160000_page_off_locks_job_extras is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;

  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES (v_rep, 'smoke-' || v_tag || '@example.invalid',
    jsonb_build_object('full_name', '[SMOKE] Rep ' || v_tag, 'role', 'sales_rep'));
  INSERT INTO public.customers (farm_name, email) VALUES ('[SMOKE] Page Grower ' || v_tag, 'smoke-grower-' || v_tag || '@example.invalid') RETURNING id INTO v_grower;
  INSERT INTO public.products (product_name, product_form, unit_size, inventory_unit)
    VALUES ('[SMOKE] Page Product ' || v_tag, 'liquid', 'Gal', 'Gal') RETURNING id INTO v_product;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO public.jobs (job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('SMK-A-' || v_tag, v_grower, current_date, 'scheduled', 10, v_admin) RETURNING id INTO v_ahead;
  -- A job that is already finished: no screen makes one in a single step, so this one row is written with triggers off.
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.jobs (job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('SMK-D-' || v_tag, v_grower, current_date, 'completed', 10, v_admin) RETURNING id INTO v_done;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.application_records (record_number, source_type, source_id, customer_id, application_date, product_data, created_by)
    VALUES ('SMK-R-' || v_tag, 'blend_ticket', gen_random_uuid(), v_grower, current_date,
            jsonb_build_array(jsonb_build_object('product_id', v_product)), v_admin) RETURNING id INTO v_record;
  v_version := public._application_record_lots_version(v_record);

  -- who, the pages switched off, the save, and the refusal expected (NULL: it saves).
  FOR v_save IN
    SELECT s.who, s.off, s.run, s.refusal, s.n FROM (
      SELECT 1 AS n, v_rep AS who, '{}'::text[] AS off, format('INSERT INTO public.job_tags (name) VALUES (%L)', 'smk-on-' || v_tag) AS run, NULL::text AS refusal
      UNION ALL SELECT 2, v_rep, '{jobs}', format('INSERT INTO public.job_tags (name) VALUES (%L)', 'smk-off-' || v_tag), 'jobs'
      UNION ALL SELECT 3, v_rep, '{jobs}', format('DELETE FROM public.job_tags WHERE name = %L', 'smk-on-' || v_tag), 'jobs'
      UNION ALL SELECT 4, v_admin, '{jobs}', format('DELETE FROM public.job_tags WHERE name = %L', 'smk-on-' || v_tag), NULL
      UNION ALL SELECT 5, v_rep, '{}', format('INSERT INTO public.job_loader_worksheets (job_id, capacity_gal) VALUES (%L, 500)', v_ahead), NULL
      UNION ALL SELECT 6, v_rep, '{jobs}', format('UPDATE public.job_loader_worksheets SET capacity_gal = 600 WHERE job_id = %L', v_ahead), 'jobs'
      UNION ALL SELECT 7, v_rep, '{}', format('INSERT INTO public.job_attachments (job_id, storage_path, file_name, uploaded_by) VALUES (%L, %L, %L, %L)', v_ahead, v_ahead || '/smoke.pdf', 'smoke.pdf', v_rep), NULL
      UNION ALL SELECT 8, v_rep, '{jobs}', format('DELETE FROM public.job_attachments WHERE job_id = %L', v_ahead), 'jobs'
      UNION ALL SELECT 9, v_rep, '{application-records}', format('SELECT public.set_application_record_lots(%L, %L::jsonb, %L, ''{}''::jsonb, %L, %L)', v_record,
        jsonb_build_array(jsonb_build_object('product_id', v_product, 'lot_number', 'SMK')), v_rep, 'smk-lots-off-' || v_tag, v_version), 'application-records'
      UNION ALL SELECT 10, v_rep, '{jobs}', format('SELECT public.set_application_record_lots(%L, %L::jsonb, %L, ''{}''::jsonb, %L, %L)', v_record,
        jsonb_build_array(jsonb_build_object('product_id', v_product, 'lot_number', 'SMK')), v_rep, 'smk-lots-on-' || v_tag, v_version), NULL
      UNION ALL SELECT 11, v_rep, '{jobs}', format('SELECT public.record_job_pre_notifications(%L, ''Smoke'', ''Smoke'', NULL, %L)', v_ahead, 'smk-pre-off-' || v_tag), 'jobs'
      UNION ALL SELECT 12, v_rep, '{}', format('SELECT public.record_job_pre_notifications(%L, ''Smoke'', ''Smoke'', NULL, %L)', v_ahead, 'smk-pre-on-' || v_tag), NULL
      UNION ALL SELECT 13, v_rep, '{jobs,field-invoices}', format('SELECT public.record_job_post_notifications(%L, ''Smoke'', ''Smoke'', NULL, %L)', v_done, 'smk-post-off-' || v_tag), 'jobs, field-invoices'
      UNION ALL SELECT 14, v_rep, '{jobs}', format('SELECT public.record_job_post_notifications(%L, ''Smoke'', ''Smoke'', NULL, %L)', v_done, 'smk-post-on-' || v_tag), NULL
      UNION ALL SELECT 15, v_rep, '{jobs,field-invoices}', format('SELECT public.confirm_job_notification_sent(n.id, NULL, NULL, NULL, %L) FROM public.job_notifications n WHERE n.job_id = %L', 'smk-sent-off-' || v_tag, v_done), 'jobs, field-invoices'
      UNION ALL SELECT 16, v_rep, '{jobs}', format('SELECT public.confirm_job_notification_sent(n.id, NULL, NULL, NULL, %L) FROM public.job_notifications n WHERE n.job_id = %L', 'smk-sent-on-' || v_tag, v_done), NULL
      UNION ALL SELECT 17, v_rep, '{}', format('INSERT INTO public.job_tags (name) VALUES (%L)', 'link-' || v_tag), NULL
      UNION ALL SELECT 18, v_rep, '{jobs}', format('INSERT INTO public.job_tag_assignments (job_id, tag_id) SELECT %L, t.id FROM public.job_tags t WHERE t.name = %L', v_ahead, 'link-' || v_tag), 'jobs'
      UNION ALL SELECT 19, v_rep, '{}', format('INSERT INTO public.job_tag_assignments (job_id, tag_id) SELECT %L, t.id FROM public.job_tags t WHERE t.name = %L', v_ahead, 'link-' || v_tag), NULL
      UNION ALL SELECT 20, v_rep, '{jobs}', format('DELETE FROM public.job_tag_assignments WHERE job_id = %L', v_ahead), 'jobs'
    ) s ORDER BY s.n
  LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    UPDATE public.profiles SET denied_pages = v_save.off WHERE id = v_save.who;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_save.who, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_save.who::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE v_save.run;
      RESET ROLE;
      IF v_save.refusal IS NOT NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: step % was not refused', v_save.n; END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      IF SQLERRM IS DISTINCT FROM 'PAGE_ACCESS_DENIED: ' || coalesce(v_save.refusal, '') THEN
        RAISE EXCEPTION 'SMOKE_FAIL: step % said "%"', v_save.n, SQLERRM;
      END IF;
    END;
  END LOOP;

  IF (SELECT count(*) FROM public.job_loader_worksheets WHERE job_id = v_ahead AND capacity_gal = 500) <> 1
     OR (SELECT count(*) FROM public.job_attachments WHERE job_id = v_ahead) <> 1
     OR (SELECT count(*) FROM public.job_tag_assignments WHERE job_id = v_ahead) <> 1
     OR (SELECT count(*) FROM public.application_record_lots WHERE application_record_id = v_record) <> 1
     OR (SELECT count(*) FROM public.job_notifications WHERE job_id IN (v_ahead, v_done)) <> 2
     OR (SELECT count(*) FROM public.job_notifications WHERE job_id = v_done AND status = 'sent') <> 1
     OR EXISTS (SELECT 1 FROM public.job_tags WHERE name LIKE 'smk-%' || v_tag) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a refused save changed something, or an allowed one did not save';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
