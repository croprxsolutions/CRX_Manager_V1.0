-- Reverse of 20270506160000_page_off_locks_job_extras.sql.
-- Takes the page check out of the four functions, and drops the fifteen page rules and the two functions behind them. Page Access then
-- hides the screens again but no longer stops these saves. No row is touched: tags, worksheets, attachments, notices and lots stay.
-- Each function is made from the one in place by taking out exactly the lines the migration put in. It must start as the body the
-- migration wrote and end as the body before it (md5 both ways). Each rule must still say exactly what the migration wrote, not only
-- carry its name. Anything else stops the whole file.
-- FIRST put the earlier send-email function back: the newer one asks my_page_is_on and sends no job notice without an answer.
-- Then undo newest first: any later migration, this file, logbooks-name-every-farm-reverse.sql (20270506100000),
-- split-billing-sprayed-fields-and-farm-acres-reverse.sql (20270505100000), field-rig-carry-in-reverse.sql (20270505080000),
-- field-before-stock-switch-reverse.sql (20270505070000), and so on. Where a file leaves its own ledger row, take that row out
-- before the next one: field-rig-carry-in-reverse.sql is refused while a later row is there.
-- Never undo 20270505070000 or 20270504130000 before this one. The first refuses by itself; the second does not, so mind the order.
-- It takes the migration's own row out of the ledger, so the migration can be applied again.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE
  v_names text;
  -- The two conditions the fifteen rules are made of, as Postgres prints them (compared without "public.", which it prints or
  -- leaves out depending on the session's search path).
  v_table_rule CONSTANT text := '( SELECT require_my_page(ARRAY[''jobs''::text]) AS require_my_page)';
  v_file_rule CONSTANT text := '((bucket_id IS DISTINCT FROM ''job-attachments''::text) OR ( SELECT my_page_is_on(ARRAY[''jobs''::text]) AS my_page_is_on))';
BEGIN
  IF to_regprocedure('public.my_page_is_on(text[])') IS NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: 20270506160000 is not applied here';
  END IF;
  -- A later migration that changed one of these bodies must be reversed first, or this would overwrite it.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.my_page_is_on(text[])', 'e1e304c2fec55dfcc43d8b511fd4c6b1'),
      ('public.require_my_page(text[])', '8dd7d86a76ef1e548c925f8738e7b316'),
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'eb90f708645c6fa9723819893dadd85d'),
      ('public.confirm_job_notification_sent(uuid,text,text,uuid,text)', '27f403be59a9bb32123b4d5e9371eb9d'),
      ('public.record_job_pre_notifications(uuid,text,text,uuid,text)', '61e21278b76e01d47415d731ab1a9cf3'),
      ('public.record_job_post_notifications(uuid,text,text,uuid,text)', '66a2406dedbcbf315cb36f9982f9188c')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: a function is not the body 20270506160000 wrote: %. Reverse the later migration first.', v_names;
  END IF;
  -- So must a later migration that changed or removed one of the rules: dropping it by name would lose that change.
  SELECT string_agg(pin.tbl || ' ' || pin.rule, ', ' ORDER BY pin.tbl, pin.rule) INTO v_names
    FROM (SELECT t.tbl, t.stem || '_page_' || lower(c.cmd) AS rule, c.cmd,
                 CASE t.tbl WHEN 'storage.objects' THEN v_file_rule ELSE v_table_rule END AS says
            FROM (VALUES ('public.job_tags', 'job_tags'), ('public.job_tag_assignments', 'job_tag_assignments'),
                         ('public.job_loader_worksheets', 'job_loader_worksheets'), ('public.job_attachments', 'job_attachments'),
                         ('storage.objects', 'job_attachments_objects')) AS t(tbl, stem),
                 (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) AS c(cmd)) AS pin
    LEFT JOIN pg_policies w ON w.schemaname || '.' || w.tablename = pin.tbl AND w.policyname = pin.rule
   WHERE w.policyname IS NULL OR w.cmd <> pin.cmd OR w.permissive <> 'RESTRICTIVE' OR w.roles <> '{authenticated}'
      OR replace(w.qual, 'public.', '') IS DISTINCT FROM CASE WHEN pin.cmd <> 'INSERT' THEN pin.says END
      OR replace(w.with_check, 'public.', '') IS DISTINCT FROM CASE WHEN pin.cmd <> 'DELETE' THEN pin.says END;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: a page rule is not the one 20270506160000 wrote: %. Reverse the later migration first.', v_names;
  END IF;
  -- So must a later function or rule that uses what this file takes away.
  SELECT string_agg(x.name, ', ' ORDER BY x.name) INTO v_names
    FROM (
      SELECT p.oid::regprocedure::text AS name FROM pg_proc p
       WHERE (p.prosrc || ' ' || coalesce(pg_get_function_sqlbody(p.oid), '')) ~ '\m(my_page_is_on|require_my_page)\M'
         AND NOT p.oid = ANY (ARRAY['public.my_page_is_on(text[])', 'public.require_my_page(text[])',
           'public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'public.confirm_job_notification_sent(uuid,text,text,uuid,text)',
           'public.record_job_pre_notifications(uuid,text,text,uuid,text)', 'public.record_job_post_notifications(uuid,text,text,uuid,text)']::regprocedure[]::oid[])
      UNION ALL
      SELECT w.schemaname || '.' || w.tablename || ' ' || w.policyname FROM pg_policies w
       WHERE coalesce(w.qual, '') || ' ' || coalesce(w.with_check, '') ~ '\m(my_page_is_on|require_my_page)\M'
         AND (w.schemaname || '.' || w.tablename, regexp_replace(w.policyname, '_page_(insert|update|delete)$', '')) NOT IN (
           ('public.job_tags', 'job_tags'), ('public.job_tag_assignments', 'job_tag_assignments'),
           ('public.job_loader_worksheets', 'job_loader_worksheets'), ('public.job_attachments', 'job_attachments'),
           ('storage.objects', 'job_attachments_objects'))
    ) x;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: later functions or rules use these two functions: %. Reverse that migration first.', v_names;
  END IF;
END
$reverse_preflight$;

DROP POLICY job_tags_page_insert ON public.job_tags;
DROP POLICY job_tags_page_update ON public.job_tags;
DROP POLICY job_tags_page_delete ON public.job_tags;
DROP POLICY job_tag_assignments_page_insert ON public.job_tag_assignments;
DROP POLICY job_tag_assignments_page_update ON public.job_tag_assignments;
DROP POLICY job_tag_assignments_page_delete ON public.job_tag_assignments;
DROP POLICY job_loader_worksheets_page_insert ON public.job_loader_worksheets;
DROP POLICY job_loader_worksheets_page_update ON public.job_loader_worksheets;
DROP POLICY job_loader_worksheets_page_delete ON public.job_loader_worksheets;
DROP POLICY job_attachments_page_insert ON public.job_attachments;
DROP POLICY job_attachments_page_update ON public.job_attachments;
DROP POLICY job_attachments_page_delete ON public.job_attachments;
DROP POLICY job_attachments_objects_page_insert ON storage.objects;
DROP POLICY job_attachments_objects_page_update ON storage.objects;
DROP POLICY job_attachments_objects_page_delete ON storage.objects;

-- Takes the given lines out of one function. They must be found once.
CREATE FUNCTION pg_temp.take_out(p_sig text, p_lines text) RETURNS void LANGUAGE plpgsql AS $take_out$
DECLARE v_def text := replace(pg_get_functiondef(to_regprocedure(p_sig)), chr(13), ''); v_lines text := replace(p_lines, chr(13), '');
BEGIN
  IF (length(v_def) - length(replace(v_def, v_lines, ''))) <> length(v_lines) THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: the added lines are not found once in %', p_sig;
  END IF;
  EXECUTE replace(v_def, v_lines, '');
END
$take_out$;

SELECT pg_temp.take_out('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)',
$t$  -- The Record Book page, read under the same hold and before a saved answer is looked up.
  PERFORM public.require_my_page(ARRAY['application-records']);
$t$);
SELECT pg_temp.take_out('public.confirm_job_notification_sent(uuid,text,text,uuid,text)',
$t$  -- For a call with or without a key: first the checks this function already makes further down, in the same order and words, so
  -- nobody without the role learns anything about a notice. Then the page the notice belongs to. The person is held until the save,
  -- so a page switched off meanwhile waits for this call. A notice that does not exist is answered below, as before.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(CASE WHEN EXISTS (
      SELECT 1 FROM public.job_notifications n WHERE n.id = p_notification_id AND n.notification_type = 'pre')
    THEN ARRAY['jobs'] ELSE ARRAY['jobs', 'field-invoices'] END);
$t$);
SELECT pg_temp.take_out('public.record_job_pre_notifications(uuid,text,text,uuid,text)',
$t$  -- The Job Schedule page. The person is held until the save, so a page switched off meanwhile waits for this call.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public.require_my_page(ARRAY['jobs']);
$t$);
SELECT pg_temp.take_out('public.record_job_post_notifications(uuid,text,text,uuid,text)',
$t$  -- Job Schedule or Field Invoices: this notice is sent from the job and from the field invoice. Held as for the notice before.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);
$t$);

DROP FUNCTION pg_temp.take_out(text, text);
DROP FUNCTION public.require_my_page(text[]);
DROP FUNCTION public.my_page_is_on(text[]);

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'c5ca970e5e96cc00845648a5e1acd54b'),
      ('public.confirm_job_notification_sent(uuid,text,text,uuid,text)', '96d113ca62eec607cca5f143b1549e54'),
      ('public.record_job_pre_notifications(uuid,text,text,uuid,text)', '7169d31cdb3fc6d3aa78f4f9ff103d55'),
      ('public.record_job_post_notifications(uuid,text,text,uuid,text)', '377a3d5ff06185328686bc30c81d0601')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR array_to_string(p.proconfig, ',') <> 'search_path=public, pg_temp' OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE');
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_REVERSE: a restored function is not the earlier one: %', v_names;
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270506160000' OR name = '20270506160000_page_off_locks_job_extras';

NOTIFY pgrst, 'reload schema';

COMMIT;
