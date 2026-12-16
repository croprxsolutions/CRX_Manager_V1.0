-- ============================================================================
-- 20270430160000_booking_rep_from_split
-- A draw on a booking that names no rep credits the rep on its commission split (Mason 2026-12-10).
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY: Mason, 2026-12-10: "an admin's draw on a booking takes the booking's rep (salesman_id), so the rep sees the sale
--   and gets commission credit, same as the 30 Nov rule", asked about a booking whose commission is split to a rep. A
--   booking that names its rep already does this (20270323130000), and an admin's new quote takes the customer's
--   assigned rep (20270426170000). An admin's booking that names nobody, for a farm with no assigned rep, still gave
--   its sales nobody even with one rep on its split.
--
-- WHAT: re-emits _quote_rep_20270125 (body from 20270323130000, md5 a7da2204d4732fe54df5d945c04d0b5d) with a last fallback: the one active sales
--   rep on the quote's commission split (recipient_user_id). Two or more reps, or none: nobody, as before.
--   Every new sale from a quote (draw, convert) reads it through z_orders_fill_salesman_20270125, and so does a season
--   rollover of such a quote (z_quotes_rollover_rep_20270125), which then names that rep.
--
-- NOT CHANGED: a booking's own rep, then its rep creator, still come first; quotes and orders already saved (no
--   backfill); commission_split; who may schedule a job (quotes.salesman_id only, Mason 2026-12-14); the triggers.
--
-- ROLLBACK: scripts/smoke/booking-rep-from-split-reverse.sql (one transaction) restores the previous body. Sales made
--   meanwhile keep their rep.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE booking_rep_from_split_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.booking_rep_from_split_tx') IS NULL THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.booking_rep_from_split_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_rep_20270125(uuid,uuid)')
                  AND md5(replace(p.prosrc, chr(13), '')) = 'a7da2204d4732fe54df5d945c04d0b5d'
                  AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'uuid'::regtype
                  AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                  AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                              FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                      IS NOT DISTINCT FROM ARRAY['postgres']::text[]) THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_PREFLIGHT: _quote_rep_20270125 is not the one 20270323130000 installed';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._quote_rep_20270125(p_quote_id uuid, p_customer_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Its own rep if active, else its creator if an active sales rep and the quote isn't a rollover.
  SELECT COALESCE((SELECT p.id
    FROM quotes q
    JOIN profiles p ON p.role = 'sales_rep' AND p.is_active
     AND (p.id = q.salesman_id
          OR (p.id = q.created_by AND NOT EXISTS (SELECT 1 FROM quote_rollover_sources r WHERE r.quote_id = q.id)))
   WHERE q.id = p_quote_id AND q.customer_id = p_customer_id
   ORDER BY (p.id = q.salesman_id) DESC
   LIMIT 1),
  -- Else the one active sales rep on its commission split (Mason 2026-12-10); two or more reps: nobody.
  (SELECT (array_agg(DISTINCT p.id))[1]
    FROM quotes q
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q.commission_split->'splits') = 'array'
                                                THEN q.commission_split->'splits' ELSE '[]'::jsonb END) s
    JOIN profiles p ON p.id::text = lower(s->>'recipient_user_id') AND p.role = 'sales_rep' AND p.is_active
   WHERE q.id = p_quote_id AND q.customer_id = p_customer_id
  HAVING count(DISTINCT p.id) = 1))
$function$;

REVOKE ALL ON FUNCTION public._quote_rep_20270125(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_rep_20270125(uuid,uuid)')
                  AND md5(replace(p.prosrc, chr(13), '')) = '08a50a93f00d2cc990028071ad444f26'
                  AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'uuid'::regtype
                  AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                  AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                              FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                      IS NOT DISTINCT FROM ARRAY['postgres']::text[]) THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_POSTFLIGHT: body, owner, search_path or grant drifted';
  END IF;
END
$postflight$;
