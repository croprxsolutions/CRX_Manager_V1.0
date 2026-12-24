-- Reverse of 20270503090000_field_before_stock_switch.sql.
-- Puts back the ten bodies it replaced, drops the four functions it added, and drops field_job_acre_closures.settled_report.
-- Each body is made from the one in place by taking out exactly what the migration put in. It must start as the body the migration
-- wrote and end as the body before it (md5 both ways); anything else stops the whole file.
-- CHANGES SHOWN: acres the office closed, on a pass that was saved again with the same report, show as open again until closed again.
-- A correction that was open while the migration went on, and was finished after it, may show "usage changed": its first list has no
-- billed_from entry and its last one does, and a finished correction is never rewritten. There are none unless the stock switch was
-- on by then.
-- KEPT: every closure, correction and lot. An open correction's list loses its billed_from entry, so it finishes by the earlier
-- comparison; a finished one keeps both lists, so its answer stays the one first given.
-- TO APPLY 20270503090000 AGAIN: this file leaves its row in supabase_migrations.schema_migrations, and a replay skips a version
-- recorded there. Take out the row with version 20270503090000 first, or give the migration a new version.
-- Run it before field-billing-before-invoices-reverse.sql, field-billing-preview-reverse.sql and field-25-lite-reverse.sql.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';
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
      ('public._field_job_billed_plan(uuid)', 'd8e786a83de1da8667e68de1b1a4d94d'),
      ('public._field_job_close_checks(uuid)', 'a98f2a2e974cb51054044421491e212c'),
      ('public._field_job_field_acres(uuid)', '69c6e7173ab001198394657085a5384d'),
      ('public._field_job_label_check(uuid)', 'd950c915c868b4a4f1a02e9efdfe7eec'),
      ('public._field_trace_name(uuid,text)', '21f8ec9da12af1a223db1d41db1f53e2'),
      ('public._field_work_acres_open(uuid)', 'eeb7d58e70a99427614afd926c17de29'),
      ('public._field_work_latest_reports(uuid)', '1d6267a61ba7efa2884c873a1d7b2942'),
      ('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', 'cca56d388e2bdd3bca10b85869bebc98'),
      ('public.correct_field_load(uuid,uuid,text,jsonb,text)', '487bee537e6315dafebc35c92bffbdd3'),
      ('public.get_field_job_work(uuid)', '958da91dcf98776057303ae97a6ca3d4'),
      ('public.get_lot_application_trace(text)', 'b796fd331d0927d40092092b3c2f16bd'),
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '450c7d6c96812501ebc8a3cbd48e65b3'),
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', '77e5252fde8a4a37208e2224b6d27e49')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_REVERSE: a function is not the body 20270503090000 wrote: %. Reverse the later migration first.', v_names;
  END IF;
  -- So must a later function that uses what this file takes away.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names
    FROM pg_proc p WHERE (p.prosrc || ' ' || coalesce(pg_get_function_sqlbody(p.oid), ''))
           ~ '(_field_job_billed_plan|_field_work_latest_reports|_field_work_acres_open|_field_trace_name|settled_report)\M'
     AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['_field_work_latest_reports(uuid)','_field_work_acres_open(uuid)','_field_job_close_checks(uuid)',
       'get_field_job_work(uuid)','close_field_remaining_acres(uuid,uuid,numeric,text,text)','get_lot_application_trace(text)',
       'save_job(uuid,jsonb,jsonb,jsonb,uuid,text)']) AS today(sig) WHERE to_regprocedure('public.' || today.sig) = p.oid);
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
  $t$  -- Finish follows a sprayed tank through 100 corrections$t$, $t$  -- The recorded leftover follows the fix$t$, '');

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

SELECT pg_temp.put_back('public._field_job_close_checks(uuid)',
  $t$  IF public._field_work_acres_open(p_job_id) THEN$t$, $t$  IF EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND (f.field_id IS NULL$t$, $t$  IF EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT ON(f.field_id) f.field_id,f.acres_left,r.updated_at
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
       ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
    ) latest WHERE COALESCE(latest.acres_left,0)>COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
      WHERE c.job_id=p_job_id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at
      ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ACRES_LEFT: Reported acres remain open. Close the remaining acres first.'; END IF;
$t$);

SELECT pg_temp.put_back('public.get_field_job_work(uuid)',
  $t$      (CASE WHEN public._field_work_acres_open(v_job.id)$t$, $t$        THEN 'Reported acres remain open.'$t$, $t$      (CASE WHEN EXISTS(SELECT 1 FROM (
        SELECT DISTINCT ON (f.field_id) f.field_id,f.acres_left,r.updated_at
          FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
         ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
      ) latest WHERE COALESCE(latest.acres_left,0)>
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0))
$t$);

SELECT pg_temp.put_back('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)',
  $t$ v_seen jsonb; v_report jsonb;$t$, $t$
BEGIN
$t$, '');
SELECT pg_temp.put_back('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)',
  $t$  SELECT latest.report INTO v_seen$t$, $t$  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;$t$, '');
SELECT pg_temp.put_back('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)',
  $t$  -- As save_field_work_pass refuses$t$, $t$  -- Luna r17 MED 10: stamp after the locks$t$, '');
SELECT pg_temp.put_back('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)',
  $t$closed_by,closed_at,settled_report)$t$, $t$
    VALUES(p_job_id$t$, $t$closed_by,closed_at)$t$);
SELECT pg_temp.put_back('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)',
  $t$clock_timestamp(),
      CASE WHEN (v_report$t$, $t$ RETURNING id INTO v_id;$t$, $t$clock_timestamp())$t$);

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
  $t$  v_saved_at timestamptz;
$t$, $t$BEGIN
  IF p_idempotency_key IS NULL$t$, '');
SELECT pg_temp.put_back('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)',
  $t$  -- When the receipt was written$t$, $t$  v_replay := public.check_idempotency_intent($t$, '');
SELECT pg_temp.put_back('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)',
  $t$    -- A correction finished after this save$t$, $t$    RETURN v_replay->'result';$t$, '');

SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$from the archived copy, by the name it had$t$, $t$
    COALESCE(
      CASE WHEN arl.lot_cleared$t$, $t$from the archived copy.$t$);
SELECT pg_temp.put_back('public.get_lot_application_trace(text)',
  $t$public._field_trace_name(o.field_id, o.field_name)$t$, $t$, ', ' ORDER BY o.sort_order)$t$, $t$COALESCE(f3.field_name, o.field_name)$t$);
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

DROP FUNCTION public._field_work_acres_open(uuid);
DROP FUNCTION public._field_work_latest_reports(uuid);
DROP FUNCTION public._field_job_billed_plan(uuid);
DROP FUNCTION public._field_trace_name(uuid, text);
ALTER TABLE public.field_job_acre_closures DROP COLUMN settled_report;

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '00d5d4b14c316e50d68537f81a456c0d'),
      ('public.correct_field_load(uuid,uuid,text,jsonb,text)', 'ec49e62f6459f82e7af3f0e696b8912c'),
      ('public._field_job_field_acres(uuid)', '5c7b1f573ac3a3fe9607cba0dbcdd602'),
      ('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', '49938c956cd0180431ae7aacfd6989cd'),
      ('public._field_job_close_checks(uuid)', '73daf6a49d9206ad5991a5feaecdecee'),
      ('public.get_field_job_work(uuid)', 'fefa09ad798dc0e94474adf9678a35ce'),
      ('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', '1ef0a73c165468ccf5547664fee7c125'),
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

COMMIT;
