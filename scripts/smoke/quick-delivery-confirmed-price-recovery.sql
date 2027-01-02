-- Recovery for 20270510170000_quick_delivery_confirmed_price, for when its checks refuse good quick deliveries.
-- Run as ONE transaction (psql -1 with ON_ERROR_STOP).
--
-- WHAT: replaces one private function, _create_quick_delivery_confirmed, with a simpler one. create_quick_delivery,
--   preview_quick_delivery, the receipt rules, grants and signatures stay, so old and new screens both keep saving and
--   receipts made before or after still match. Touches no row.
-- KEPT: every confirmed or sent line price is still compared with the saved line at that place; a difference is refused.
-- LOST WHILE THIS IS IN PLACE: the order total, price level, product, quantity and unit are not compared, and nothing on the
--   invoice is. If the standing discount changes between the confirmation and the save, THE DRAFT INVOICE CAN DIFFER
--   FROM THE TOTAL THE USER CONFIRMED and nobody is told. Ask the office to check quick-delivery draft totals meanwhile.
-- CANNOT FIX: preview_quick_delivery. The new screen asks it before every save, so if the preview itself fails or shows
--   wrong figures, this file does not help: that needs a new migration. This file refuses to run unless all five functions
--   are the reviewed ones, so after such a migration it must be reviewed again with the new pins.
-- BACK AGAIN: 20270510170000 applies on top of this file. Its ledger row (supabase_migrations.schema_migrations) stays; deal
--   with that row separately, as its own approved step, first: a listed migration is not run a second time.
-- idempotency-body-check: exempt -- create_quick_delivery checks the key and binds the receipt to its owner; the private
--   step behind it looks the key up and records it (check_idempotency, save_idempotency).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quick_delivery_recovery_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.quick_delivery_recovery_tx') IS NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_RECOVERY_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quick_delivery_recovery_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_RECOVERY_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', '21bcb2e95303eb59cf213c9d1eca4158'),
      ('public._create_quick_delivery_confirmed(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', 'a65617920ecdebf5d9b3ade1c46e852b'),
      ('public.preview_quick_delivery(uuid,jsonb,boolean)', '2bc60aa5122ac71fc4fb6b6682f3a0a7'),
      ('public._quick_delivery_saved_figures(uuid,uuid,uuid)', 'b5d3fdc3c81a1b7397312c2be9d3abf8'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '4cd865a6a3b49cff3518b58666932066')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_RECOVERY_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
  -- The same five the migration expects when it is applied again.
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
        AND o.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802', 'preview_quick_delivery',
                          '_create_quick_delivery_confirmed', '_quick_delivery_saved_figures')) <> 5 THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_RECOVERY_PREFLIGHT: expected exactly one version of each function';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._create_quick_delivery_confirmed(p_customer_id uuid, p_items jsonb, p_driver_id uuid, p_scheduled_date date, p_delivery_notes text, p_performed_by uuid, p_idempotency_key text, p_skip_invoice boolean, p_confirmed jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- RECOVERY VERSION: line prices only. See scripts/smoke/quick-delivery-confirmed-price-recovery.sql.
DECLARE
  v_result jsonb;
BEGIN
  v_result := public._create_quick_delivery_intent_impl_20260802(
    p_customer_id, p_items, p_driver_id, p_scheduled_date,
    p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice
  );

  IF p_confirmed IS NOT NULL THEN
    -- Anything but a list of lines is no confirmation at all: null, so refused below.
    IF (CASE WHEN jsonb_typeof(p_confirmed->'lines') = 'array' THEN
          (SELECT jsonb_agg(c.line->'unit_price_cents' ORDER BY c.ord) FROM jsonb_array_elements(p_confirmed->'lines') WITH ORDINALITY AS c(line, ord)) END)
       IS DISTINCT FROM
       (SELECT jsonb_agg(oi.price_per_unit * 100 ORDER BY oi.sort_order, oi.id) FROM public.order_items oi WHERE oi.order_id = (v_result->>'order_id')::uuid) THEN
      RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) WITH ORDINALITY AS sent(item, ord)
      LEFT JOIN public.order_items oi ON oi.order_id = (v_result->>'order_id')::uuid AND oi.sort_order = sent.ord
     WHERE sent.item ? 'price_cents'
       AND (sent.item->'price_cents') IS DISTINCT FROM to_jsonb(oi.price_per_unit * 100)
  ) THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';
  END IF;
  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._create_quick_delivery_confirmed(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)')) IS DISTINCT FROM 'e0f12f24c4d3fbdc7a78dd92b9634864' THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_RECOVERY_POSTFLIGHT: body, attributes or grants not as written';
  END IF;
END;
$postflight$;
