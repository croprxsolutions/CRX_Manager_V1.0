-- 20270507060000_logbook_one_farm
-- The By Customer logbook shows one farm its own part of a spray record it shares, and not the other farm.
-- Contract: docs/plans/2027-01-01-logbook-one-farm-CONTRACT.md. Apply status: docs/reference/migrations.d/.
--
-- WHY: Mason, 2027-01-01: when two farms share a spray, a farmer's logbook leaves the other farm out. Since 20270506100000 the row
--   named both farms, all fields and every invoice of the bill, beside the whole record's acres and amounts.
-- WHAT (get_logbook_by_customer only, 20270506100000's body; the records it finds and their order do not change):
--   1. customer_name: the chosen farm.
--   2. A record is shared when the farm owns some of its fields and another farm owns others (owner now, as in Field Setup). Its row
--      holds the farm's own fields and their filed acres. total_volume and the amounts in product_data are the farm's part: its acres
--      over the record's filed acres.
--   3. Such a part is NULL, never the whole record's, when it cannot be worked out: nobody entered acres for one of the record's
--      fields (a ticket field without acres, or a job field filed at 0 whose plan has no acres), the field acres do not add up to the
--      record's total, or the farm's own acres are 0. planned_quantity is always NULL there: the record does not keep the plan of
--      each field. total_acres is NULL when nobody entered acres for one of the farm's own fields, which is then named without acres.
--      A 0 filed on a field that had planned acres is a real 0.
--   4. invoice_number of a shared record: this farm's invoices only. None of its own, no number. One that no longer counts shows only
--      while no invoice of its bill counts.
--   5. A record that is not shared keeps everything but the other farm's name, its invoice numbers too, whoever pays: a record of one
--      farm, one with no field rows, and one whose customer owns none of its fields now (sold), which keeps every field.
-- rls: no table, policy or function is added. It still runs as the caller and keeps its arguments, columns, page check, search_path,
--   owner and grants. The other logbooks, the Field Dashboard and every stored row stay.
-- NEEDS FIRST: 20270506100000. Without its body this refuses and changes nothing.
-- caller-analysis: get_logbook_by_customer :: LogbookReport.tsx calls it signed in; same arguments and columns, grants untouched
-- UNDO: scripts/smoke/logbook-one-farm-reverse.sql (one transaction).
-- PROOF: scripts/smoke/prove-logbook-one-farm-real-schema.mjs

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _logbook_one_farm_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _logbook_one_farm_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_PREFLIGHT: run this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_logbook_by_customer(uuid,date,date)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'dc24492e7f351e00b18c7e7cf7b31269'
       AND NOT p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_PREFLIGHT: the logbook is not the body, mode, owner, setting or grants 20270506100000 left. This file is already applied, that one is not, or something changed it.';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_logbook_by_customer(p_customer_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, field_name text, field_legal_description text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_type text, vehicle_registration text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, source_type text, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  -- Mason, 2027-01-01: this list goes to one farmer, so nothing in it may name or count another farm on a shared record.
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    NULLIF(c.farm_name, ''), COALESCE(ar.applicator_name, p.full_name), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN sprayed.field_count > 0 THEN sprayed.names ELSE f.field_name END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.legal_descriptions ELSE f.legal_description END,
    CASE WHEN sprayed.shared THEN sprayed.acres ELSE ar.total_acres END,
    CASE WHEN sprayed.shared THEN trim_scale(ar.total_volume * sprayed.part_acres / sprayed.filed_acres) ELSE ar.total_volume END,
    ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions,
    CASE WHEN sprayed.shared IS NOT TRUE THEN ar.product_data
         WHEN jsonb_typeof(ar.product_data) = 'array' THEN COALESCE((
      SELECT jsonb_agg(line.product || (
               SELECT COALESCE(jsonb_object_agg(amount, CASE WHEN amount <> 'planned_quantity' AND jsonb_typeof(line.product -> amount) = 'number'
                        THEN trim_scale((line.product ->> amount)::numeric * sprayed.part_acres / sprayed.filed_acres) END), '{}'::jsonb)
                 FROM unnest(ARRAY['quantity', 'planned_quantity', 'crx_quantity', 'customer_quantity']) amount
                WHERE line.product ? amount) ORDER BY line.place)
        FROM jsonb_array_elements(ar.product_data) WITH ORDINALITY line(product, place)), '[]'::jsonb)
         ELSE '[]'::jsonb END, -- not a list, so it cannot be split
    COALESCE(billed.numbers, CASE WHEN sprayed.shared IS NOT TRUE OR (inv.customer_id = p_customer_id AND billed.live = 0) THEN inv.invoice_number END),
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = p_customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  -- #3807: the fields on the record; field_id is the answer only for an older record with no field rows.
  -- On a shared record this farm's own only. A farm that owns none of them now has every field.
  LEFT JOIN LATERAL (
    SELECT count(*) AS field_count, bool_or(r.owns_some AND r.others_own_some) AS shared,
           CASE WHEN count(*) = 1 THEN min(r.field_name)
                ELSE string_agg(r.field_name || CASE
                  -- No acres were entered for this field on the ticket or job: its whole size was filed, or 0, so name it without
                  -- acres. A record that is not shared keeps its "(0 ac)", as before.
                  WHEN r.not_entered AND (r.acres > 0 OR (r.owns_some AND r.others_own_some)) THEN ''
                  ELSE ' (' || trim_scale(round(r.acres, 4)) || ' ac)' END, ', ' ORDER BY r.sort_order, r.field_name, r.id)
           END AS names,
           CASE WHEN count(*) = 1 THEN min(r.legal_description)
                ELSE string_agg(r.field_name || ': ' || NULLIF(btrim(r.legal_description), ''), '; ' ORDER BY r.sort_order, r.field_name, r.id)
           END AS legal_descriptions,
           CASE WHEN NOT bool_or(r.not_entered) THEN sum(r.acres) END AS acres,
           -- The farm's part of the amounts is part_acres / filed_acres. NULL when that is not known, so no amount is made up.
           CASE WHEN bool_and(r.adds_up) THEN NULLIF(sum(r.acres), 0) END AS part_acres,
           min(r.filed_acres) AS filed_acres
      FROM (
        SELECT arf.id, arf.acres, arf.sort_order, sf.field_name, sf.legal_description, ticket.not_entered,
               sf.customer_id = p_customer_id AS own,
               bool_or(sf.customer_id = p_customer_id) OVER () AS owns_some,
               bool_or(sf.customer_id <> p_customer_id) OVER () AS others_own_some,
               sum(arf.acres) OVER () AS filed_acres,
               -- To 0.01 acre for each field, because each was rounded on its own.
               NOT bool_or(ticket.not_entered) OVER ()
                 AND abs(sum(arf.acres) OVER () - COALESCE(ar.total_acres, sum(arf.acres) OVER ())) <= 0.01 * count(*) OVER () AS adds_up
          FROM public.application_record_fields arf
          JOIN public.fields sf ON sf.id = arf.field_id
          CROSS JOIN LATERAL (
            SELECT (ar.source_type = 'blend_ticket' AND EXISTS (SELECT 1 FROM public.blend_ticket_fields btf
                     WHERE btf.blend_ticket_id = ar.source_id AND btf.field_id = arf.field_id
                       AND btf.actual_acres IS NULL AND btf.planned_acres IS NULL))
                -- A job carries a blank plan forward as 0, so 0 filed where nothing was planned is a blank. 0 of planned acres is a real 0.
                OR (ar.source_type = 'job' AND arf.acres = 0 AND EXISTS (SELECT 1 FROM public.job_fields jf
                     WHERE jf.job_id = ar.source_id AND jf.field_id = arf.field_id
                       AND COALESCE(jf.acres_to_treat, 0) = 0)) AS not_entered
          ) ticket
         WHERE arf.application_record_id = ar.id
      ) r
     WHERE r.own OR NOT r.owns_some
  ) sprayed ON true
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  -- Every invoice of the same bill that still counts (live). On a shared record only this farm's are shown.
  LEFT JOIN LATERAL (
    SELECT string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number) FILTER (WHERE i.customer_id = p_customer_id OR sprayed.shared IS NOT TRUE) AS numbers,
           count(*) AS live
      FROM public.invoices i
     WHERE i.invoice_group_id = inv.invoice_group_id
       AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
  ) billed ON true
  WHERE (ar.customer_id = p_customer_id
         OR EXISTS (SELECT 1 FROM public.application_record_fields arf JOIN public.fields owned ON owned.id = arf.field_id
                     WHERE arf.application_record_id = ar.id AND owned.customer_id = p_customer_id))
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_logbook_by_customer(uuid,date,date)')
       AND md5(replace(p.prosrc, chr(13), '')) = '36c0b36a9c721ea16ad1d6c6eb9e1631'
       AND NOT p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_POSTFLIGHT: the logbook has another body, mode, owner, setting or grant';
  END IF;
END
$postflight$;
