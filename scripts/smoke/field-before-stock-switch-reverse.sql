-- Reverse of 20270503090000_field_before_stock_switch.sql.
-- Puts back the nine bodies it replaced and drops the two functions it added.
-- Each body is made from the one in place by taking out exactly what the migration put in. It must start as the body the migration
-- wrote and end as the body before it (md5 both ways); anything else stops the whole file.
-- CHANGES SHOWN: a correction that was open while the migration went on, and was finished after it, may show "usage changed": its first
-- list has no billed_from entry and its last one does, and a finished correction is never rewritten. There are none unless the stock
-- switch was on by then.
-- KEPT: every closure, correction and lot. An open correction's list loses its billed_from entry, so it finishes by the earlier
-- comparison; a finished one keeps both lists, so its answer stays the one first given.
-- It takes the migration's own row out of the ledger, so the migration can be applied again and the undo of an earlier one can go on.
-- Undo newest first: any later migration (field-billing-list-and-double-bill-reverse.sql for 20270503160000), then this file, then
-- field-job-invoices-reverse.sql (20270503030000), which refuses while a later migration is listed,
-- field-billing-before-invoices-reverse.sql, field-billing-preview-reverse.sql and field-25-lite-reverse.sql.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';
-- No correction may start or finish until this is done: one that started now would keep a list the earlier comparison misreads. This
-- waits for one that is being saved, and gives up after five seconds.
LOCK TABLE public.field_job_corrections IN EXCLUSIVE MODE;
-- A body is put back in steps, so it is not checked while half done; the md5 check at the end proves each finished one.
SET LOCAL check_function_bodies = off;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF to_regprocedure('public._field_job_billed_plan(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: 20270503090000 is not applied here';
  END IF;
  -- A later migration that changed one of these bodies must be reversed first, or this would overwrite it.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', '5409177e77f938076035d12e1f1ef7db'),
      ('public._field_job_billed_plan(uuid)', '5fef8c374aa4a462fed20cb3a1f5bb7c'),
      ('public._field_job_field_acres(uuid)', '1523fe83b1aa13e02396ccbf74686948'),
      ('public._field_job_label_check(uuid)', 'd950c915c868b4a4f1a02e9efdfe7eec'),
      ('public._field_trace_name(uuid,text,uuid)', '09892922a6a144c35ce081744fdb54d3'),
      ('public.correct_field_load(uuid,uuid,text,jsonb,text)', '3ac0ac836e7ad788e4d9b30736a02524'),
      ('public.get_field_job_work(uuid)', '2efcbc7f749c4343b38a845316079a6e'),
      ('public.get_mixable_jobs()', 'f4d28ed0fa1cb9c5cf9df9741d42131c'),
      ('public.get_lot_application_trace(text)', '14030617fd0a454b4ea520e74c49df3d'),
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '450c7d6c96812501ebc8a3cbd48e65b3'),
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'c5ca970e5e96cc00845648a5e1acd54b')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: a function is not the body 20270503090000 wrote: %. Reverse the later migration first.', v_names;
  END IF;
  -- So must a later function that uses what this file takes away.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names
    FROM pg_proc p WHERE (p.prosrc || ' ' || coalesce(pg_get_function_sqlbody(p.oid), ''))
           ~ '(_field_job_billed_plan|_field_trace_name)\M'
     AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['get_lot_application_trace(text)','save_job(uuid,jsonb,jsonb,jsonb,uuid,text)'])
       AS today(sig) WHERE to_regprocedure('public.' || today.sig) = p.oid);
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: a later function uses these helpers: %. Reverse that migration first.', v_names;
  END IF;
END
$reverse_preflight$;

-- Takes out of one body the text from p_from up to (not including) p_until, and puts p_old there. Each must be found once.
CREATE FUNCTION pg_temp.put_back(p_sig text, p_from text, p_until text, p_old text) RETURNS void LANGUAGE plpgsql AS $put_back$
DECLARE v_def text := replace(pg_get_functiondef(to_regprocedure(p_sig)), chr(13), ''); v_start integer; v_length integer;
BEGIN
  v_start := strpos(v_def, p_from);
  v_length := strpos(substr(v_def, v_start + length(p_from)), p_until);
  IF v_start = 0 OR v_length = 0 OR strpos(substr(v_def, v_start + 1), p_from) > 0 THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: text not found once in %: %', p_sig, p_from;
  END IF;
  EXECUTE left(v_def, v_start - 1) || p_old || substr(v_def, v_start + length(p_from) + v_length - 1);
END
$put_back$;

SELECT pg_temp.put_back('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)',
  $t$  IF v_stock_path = 'batch' AND EXISTS (SELECT 1 FROM public.jobs j$t$, $t$  IF v_stock_path = 'batch' THEN
    IF p_job_id IS NOT NULL$t$, '');
SELECT pg_temp.put_back('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)',
  $t$  -- A completed or invoiced batch job bills from its plan$t$, $t$  IF v_replay AND jsonb_typeof(v_result)$t$, '');
SELECT pg_temp.put_back('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)',
  $t$  v_plan jsonb;$t$, $t$  v_expected jsonb$t$, '');

SELECT pg_temp.put_back('public.correct_field_load(uuid,uuid,text,jsonb,text)',
  $t$  -- Finish refuses a whole job when any tank it sprayed$t$, $t$  -- The recorded leftover follows the fix$t$, '');
SELECT pg_temp.put_back('public.correct_field_load(uuid,uuid,text,jsonb,text)', $t$ v_long uuid[];$t$, $t$
BEGIN$t$, '');

CREATE OR REPLACE FUNCTION public._field_job_field_acres(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.field_id, a.extra_payer_id), '[]'::jsonb)
    FROM (SELECT f.field_id, CASE WHEN f.extra_field THEN f.extra_added_under_customer_id END AS extra_payer_id, sum(f.applied_acres) AS acres
            FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
           WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
           GROUP BY 1, 2) a
$function$;

SELECT pg_temp.put_back('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)',
  $t$    OR
    (SELECT COALESCE(jsonb_agg(x.e ORDER BY x.o)$t$, $t$
    FROM (SELECT NOT EXISTS$t$, $t$    OR COALESCE(p_acres_before,'[]'::jsonb) IS DISTINCT FROM p_acres_after)$t$);
SELECT pg_temp.put_back('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)',
  $t$ AS recorded,$t$, $t$ k
$t$, $t$ AS recorded)$t$);

SELECT pg_temp.put_back('public.get_field_job_work(uuid)',
  $t$        -- Close asks again for acres a pass reports left$t$, $t$        COALESCE((SELECT c.acres_closed$t$, '');
SELECT pg_temp.put_back('public.get_field_job_work(uuid)',
  $t$
            AND NOT EXISTS (SELECT 1 FROM (SELECT rf.acres_left,r.updated_at$t$, $t$
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0) AS closed_acres$t$, '');

SELECT pg_temp.put_back('public.get_mixable_jobs()',
  $t$              AND NOT EXISTS (SELECT 1 FROM (SELECT rf.acres_left,r.updated_at$t$, $t$              ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)))$t$, '');

SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$    SELECT r.id AS record_id, s.id AS segment_id,$t$, $t$
      FROM public.job_applied_records r$t$, $t$    SELECT r.id AS record_id, s.id AS segment_id, l.id AS load_id, r.carrier_rate_gpa,
           l.finished_gallons + l.carried_in_gallons AS held, s.sprayed_revision_id, l.carried_in_from_load_id, l.carried_in_gallons$t$);
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$ AND f.applied_acres > 0 AND s.applied_acres > 0$t$, $t$
  ), doses AS ($t$, $t$ AND f.applied_acres > 0 AND s.applied_acres > 0
       AND r.carrier_rate_gpa > 0 AND l.finished_gallons + l.carried_in_gallons > 0$t$);
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$i.input_amount / seg.tank_acres$t$, $t$ AS dose$t$, $t$i.input_amount / (seg.held / seg.carrier_rate_gpa)$t$);
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$c.amount / seg.tank_acres$t$, $t$, c.unit$t$, $t$c.amount / (seg.held / seg.carrier_rate_gpa)$t$);
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$
    UNION ALL
    -- The mix leaves these out$t$, $t$
  ), limits AS ($t$, '');
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$FILTER (WHERE ps.comparable OR$t$, $t$, p.max_label_rate, p.max_label_rate_unit,$t$, 'FILTER (WHERE ps.comparable)');
SELECT pg_temp.put_back('public._field_job_label_check(uuid)',
  $t$COALESCE(bool_or(round(ps.rate, 10)$t$, $t$ > p.max_label_rate), false)$t$, 'COALESCE(bool_or(ps.comparable AND round(ps.rate, 10)');

SELECT pg_temp.put_back('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)',
  $t$    -- A correction that filed the record again$t$, $t$    RETURN v_replay->'result';$t$, '');

SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$from the archived copy, by the name it had$t$, $t$
    COALESCE(
      CASE WHEN arl.lot_cleared$t$, $t$from the archived copy.$t$);
SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$public._field_trace_name(o.field_id, o.field_name, ar.customer_id)$t$, $t$, ', ' ORDER BY o.sort_order)$t$, $t$COALESCE(f3.field_name, o.field_name)$t$);
SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$ AS o(field_id uuid, field_name text, sort_order integer)$t$, $t$) END,$t$,
  $t$ AS o(field_id uuid, field_name text, sort_order integer) LEFT JOIN fields f3 ON f3.id = o.field_id$t$);
SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$CASE WHEN ar.job_applied_record_id IS NULL$t$, $t$, ', ' ORDER BY arf.sort_order)$t$, 'f.field_name');

DROP FUNCTION pg_temp.put_back(text, text, text, text);

-- An open correction finishes with a list that has no billed_from entry, and the earlier comparison reads the whole list.
UPDATE public.field_job_corrections c
   SET field_acres_before = (SELECT COALESCE(jsonb_agg(x.e ORDER BY x.o), '[]'::jsonb)
                               FROM jsonb_array_elements(c.field_acres_before) WITH ORDINALITY x(e, o) WHERE NOT x.e ? 'billed_from')
 WHERE c.closed_at IS NULL AND jsonb_typeof(c.field_acres_before) = 'array'
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.field_acres_before) e WHERE e ? 'billed_from');

DROP FUNCTION public._field_job_billed_plan(uuid);
DROP FUNCTION public._field_trace_name(uuid, text, uuid);

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '00d5d4b14c316e50d68537f81a456c0d'),
      ('public.correct_field_load(uuid,uuid,text,jsonb,text)', 'ec49e62f6459f82e7af3f0e696b8912c'),
      ('public._field_job_field_acres(uuid)', '5c7b1f573ac3a3fe9607cba0dbcdd602'),
      ('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', '49938c956cd0180431ae7aacfd6989cd'),
      ('public.get_field_job_work(uuid)', 'fefa09ad798dc0e94474adf9678a35ce'),
      ('public.get_mixable_jobs()', '8bd299da01b7e4c7fcb9fc58d9dcf557'),
      ('public._field_job_label_check(uuid)', '5e441dcf34c7db61bb72fa7b42ac9aa5'),
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', '6bc0dd39cebcbd8711d72ea1d6fc3c10'),
      ('public.get_lot_application_trace(text)', '9c110744ba2d95bed08f118c91339223')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR array_to_string(p.proconfig, ',') <> 'search_path=public, pg_temp' OR has_function_privilege('anon', p.oid, 'EXECUTE');
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: a restored function is not the earlier body: %', v_names;
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270503090000' OR name = '20270503090000_field_before_stock_switch';

COMMIT;
