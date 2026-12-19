-- Sizes added on 2026-12-16: the 4 no-return settings.
--
-- Owner decision (Mason, 2026-12-16): the 4 sizes added that day from the 2027
-- pricing sheet are all sold as no return. None is a full tote. The app has no
-- screen for this column, so this is a reviewed migration on the same locked
-- path as 20270427160100. Rows are addressed by primary key only, so no catalog
-- names or sizes enter this public repository. The ids were read back live
-- with their names on 2026-12-16, all 4 at return_policy 'unknown' and not
-- full-tote-only.
--   * 4 products -> return_policy 'no_return' (is_full_tote_only stays false)
-- Nothing else changes and no other product is written.
--
-- The rows exist on production only, so staging and fresh databases skip.
--
-- WRITE PATH: advisory lock in UUID order -> verify the expected prior state ->
-- assert no active return -> authorize -> UPDATE -> de-authorize -> post-check.
-- Re-runnable: rows already at their final value are accepted and left alone.
--
-- REVERT (run as the migration role). Put in v_all ONLY the ids the apply's
-- NOTICE listed as updated (a row that was already no_return before the apply
-- is not listed and must keep it). It resets only rows still at the value set
-- here, so a later, different decision on any of them is left alone.
--   DO $revert$
--   DECLARE
--     v_all uuid[] := ARRAY[
--       -- the ids from 'dec16-new-sizes-no-return: N product(s) updated: {...}'
--     ]::uuid[];
--   BEGIN
--     PERFORM set_config('lock_timeout', '10s', true);
--     PERFORM public.lock_phase3_product_policy_products(v_all);
--     PERFORM public.assert_phase3_product_metadata_change_safe(p.id) FROM public.products p
--      WHERE p.id = ANY (v_all) AND p.return_policy = 'no_return' AND p.is_full_tote_only = false;
--     PERFORM set_config('app.phase3_metadata_authorized', 'true', true);
--     UPDATE public.products SET return_policy = 'unknown', updated_at = now()
--      WHERE id = ANY (v_all) AND return_policy = 'no_return' AND is_full_tote_only = false;
--     PERFORM set_config('app.phase3_metadata_authorized', 'false', true);
--   END $revert$;

DO $$
DECLARE
  v_all uuid[] := ARRAY[
    '06bb47d2-3e6f-4074-a290-54e37bed25cc',
    'a30f6fd9-ce34-4eee-8796-ed4861e5ca53',
    'd9bbc426-ddbc-44a6-8b4f-00c81d5015f3',
    'dcc43e54-b9ae-43f2-8b98-9132d3826625'
  ]::uuid[];
  v_present integer;
  v_bad integer;
  v_updated integer;
  v_changed uuid[];
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);

  SELECT count(*) INTO v_present FROM public.products WHERE id = ANY (v_all);

  IF v_present = 0 THEN
    RAISE NOTICE 'dec16-new-sizes-no-return: no target products present; skipping.';
    RETURN;
  END IF;

  IF v_present <> array_length(v_all, 1) THEN
    RAISE EXCEPTION 'DEC16_NO_RETURN_TARGET_DRIFT: expected % target products, found %', array_length(v_all, 1), v_present;
  END IF;

  PERFORM public.lock_phase3_product_policy_products(v_all);

  -- Each target is either untouched or already final. Anything else means
  -- someone decided otherwise by another path: stop, change nothing.
  SELECT count(*) INTO v_bad
  FROM public.products p
  WHERE p.id = ANY (v_all)
    AND NOT (p.is_full_tote_only = false AND p.return_policy IN ('unknown', 'no_return'));

  IF v_bad > 0 THEN
    RAISE EXCEPTION 'DEC16_NO_RETURN_UNEXPECTED_PRIOR_STATE: % target product(s) already classified differently', v_bad;
  END IF;

  -- Scoped to rows the UPDATE will change.
  PERFORM public.assert_phase3_product_metadata_change_safe(p.id)
  FROM public.products p
  WHERE p.id = ANY (v_all)
    AND p.return_policy IS DISTINCT FROM 'no_return';

  -- Transaction-local, scoped to this UPDATE only.
  PERFORM set_config('app.phase3_metadata_authorized', 'true', true);

  WITH changed AS (
    UPDATE public.products
       SET return_policy = 'no_return',
           updated_at    = now()
     WHERE id = ANY (v_all)
       AND return_policy IS DISTINCT FROM 'no_return'
    RETURNING id
  )
  SELECT count(*), coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[])
    INTO v_updated, v_changed
    FROM changed;

  PERFORM set_config('app.phase3_metadata_authorized', 'false', true);
  -- The REVERT note above resets only the ids printed here.
  RAISE NOTICE 'dec16-new-sizes-no-return: % product(s) updated: %', v_updated, v_changed;

  IF (SELECT count(*) FROM public.products
       WHERE id = ANY (v_all)
         AND return_policy = 'no_return'
         AND is_full_tote_only = false) <> array_length(v_all, 1) THEN
    RAISE EXCEPTION 'DEC16_NO_RETURN_POSTCHECK_FAILED';
  END IF;
END $$;
