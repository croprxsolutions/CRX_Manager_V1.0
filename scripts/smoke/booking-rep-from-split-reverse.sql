-- Rollback of 20270430160000_booking_rep_from_split: restores _quote_rep_20270125 as 20270323130000 installed it, only while the
-- installed body is still that migration's. Apply as one transaction. Sales already made keep their rep.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE booking_rep_from_split_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.booking_rep_from_split_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_REVERSE: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.booking_rep_from_split_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_REVERSE: apply this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_rep_20270125(uuid,uuid)')
                  AND md5(replace(p.prosrc, chr(13), '')) = '08a50a93f00d2cc990028071ad444f26'
                  AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'uuid'::regtype
                  AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                  AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                              FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                      IS NOT DISTINCT FROM ARRAY['postgres']::text[]) THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_REVERSE: the installed body is not the one 20270430160000 installed';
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
  SELECT p.id
    FROM quotes q
    JOIN profiles p ON p.role = 'sales_rep' AND p.is_active
     AND (p.id = q.salesman_id
          OR (p.id = q.created_by AND NOT EXISTS (SELECT 1 FROM quote_rollover_sources r WHERE r.quote_id = q.id)))
   WHERE q.id = p_quote_id AND q.customer_id = p_customer_id
   ORDER BY (p.id = q.salesman_id) DESC
   LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public._quote_rep_20270125(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_rep_20270125(uuid,uuid)')
                  AND md5(replace(p.prosrc, chr(13), '')) = 'a7da2204d4732fe54df5d945c04d0b5d'
                  AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'uuid'::regtype
                  AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                  AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                              FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                      IS NOT DISTINCT FROM ARRAY['postgres']::text[]) THEN
    RAISE EXCEPTION 'BOOKING_REP_FROM_SPLIT_REVERSE: the previous body did not come back';
  END IF;
END
$post$;
