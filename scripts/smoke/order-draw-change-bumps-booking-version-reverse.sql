-- Reverse of 20270317110000_order_draw_change_bumps_booking_version.sql (ship as its own reviewed migration): drops the
-- trigger on quote_product_draws and its function. No body, grant or row changes; staging's behaviour comes back.
-- Proven by scripts/smoke/prove-order-draw-change-bumps-booking-version-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regprocedure('public._quote_draws_bump_booking_version()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.quote_product_draws'::regclass
                     AND tgname = 'quote_draws_bump_booking_version'
                     AND tgfoid = to_regprocedure('public._quote_draws_bump_booking_version()')) THEN
    RAISE EXCEPTION 'ORDER_DRAW_VERSION_REVERSE_DRIFT: the 20270317110000 trigger is not installed';
  END IF;
END
$preflight$;

DROP TRIGGER quote_draws_bump_booking_version ON public.quote_product_draws;
DROP FUNCTION public._quote_draws_bump_booking_version();

DO $postflight$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.quote_product_draws'::regclass
              AND tgname = 'quote_draws_bump_booking_version')
     OR to_regprocedure('public._quote_draws_bump_booking_version()') IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_DRAW_VERSION_REVERSE_POSTFLIGHT: the trigger or its function is still there';
  END IF;
  RAISE NOTICE 'ORDER_DRAW_VERSION_REVERSE_OK';
END
$postflight$;
