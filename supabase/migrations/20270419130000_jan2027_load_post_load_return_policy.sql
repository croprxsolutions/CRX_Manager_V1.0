-- January 2027 supplier product load: the four post-load return-policy edits.
--
-- Owner decision (Mason, 2026-12-06): the load's reviewed contract (v9,
-- decision L7, "load now, clean up after") lists these edits; Mason approved
-- applying them and chose to ship them with the weekly release. Rows are
-- addressed by primary key only, as in 20260729213733, so no catalog names,
-- supplier or sizes enter this public repository. The four ids were read back
-- live with their names and confirmed against the load's reconcile receipts
-- on 2026-12-06, all at return_policy 'unknown' and not full-tote-only.
--   * 3 products -> return_policy 'no_return'
--   * 1 product  -> return_policy 'no_return' and is_full_tote_only (v_tote)
-- 'no_return' is the value the 10 existing full-tote no-return products use
-- (20260729213733). Nothing else changes: product_family_id and
-- packaging_variant are untouched, and no other product is written.
-- is_full_tote_only is a label (see 20260729213733's record): it changes what
-- the product badge says, not what any screen allows.
--
-- The four rows were created on production only, by the one-time load of
-- 2026-12-06, so staging and fresh databases do not have them: there this
-- migration finds no target and does nothing.
--
-- WRITE PATH: the same protocol as set_product_phase3_metadata() and the 3C
-- classification migration 20260729213733 (which explains why the RPC itself
-- cannot be called from a migration): advisory lock in UUID order -> verify the
-- expected prior state -> assert no active return -> authorize -> UPDATE ->
-- de-authorize -> post-checks. Re-runnable: rows already at their final value
-- are accepted and left alone.
--
-- REVERT (run as the migration role; same literal ids, for the reason given in
-- 20260729213733). It resets only rows still at the values this migration set,
-- so a later, different decision on any of the four is left alone.
--   DO $revert$
--   DECLARE
--     v_all uuid[] := ARRAY[
--       '0ad387ca-0033-41e9-865a-87b71dae7fd3','5ad94ed3-f72e-40be-b274-2e7955f59ee5',
--       'afd1adfd-2d12-4942-b5b6-28bb6a93e444','f5082125-363e-4cd3-ae0a-75b70fb2b0c3'
--     ]::uuid[];
--   BEGIN
--     PERFORM set_config('lock_timeout', '10s', true);
--     PERFORM public.lock_phase3_product_policy_products(v_all);
--     PERFORM public.assert_phase3_product_metadata_change_safe(p.id) FROM public.products p
--      WHERE p.id = ANY (v_all) AND p.return_policy = 'no_return'
--        AND p.is_full_tote_only = (p.id = 'f5082125-363e-4cd3-ae0a-75b70fb2b0c3');
--     PERFORM set_config('app.phase3_metadata_authorized', 'true', true);
--     UPDATE public.products SET return_policy = 'unknown', is_full_tote_only = false, updated_at = now()
--      WHERE id = ANY (v_all) AND return_policy = 'no_return'
--        AND is_full_tote_only = (id = 'f5082125-363e-4cd3-ae0a-75b70fb2b0c3');
--     PERFORM set_config('app.phase3_metadata_authorized', 'false', true);
--   END $revert$;

DO $$
DECLARE
  v_tote uuid := 'f5082125-363e-4cd3-ae0a-75b70fb2b0c3';
  v_all uuid[] := ARRAY[
    '0ad387ca-0033-41e9-865a-87b71dae7fd3',
    '5ad94ed3-f72e-40be-b274-2e7955f59ee5',
    'afd1adfd-2d12-4942-b5b6-28bb6a93e444',
    'f5082125-363e-4cd3-ae0a-75b70fb2b0c3'
  ]::uuid[];
  v_present integer;
  v_bad integer;
  v_updated integer;
BEGIN
  PERFORM set_config('lock_timeout', '10s', true);

  SELECT count(*) INTO v_present FROM public.products WHERE id = ANY (v_all);

  IF v_present = 0 THEN
    RAISE NOTICE 'jan2027-post-load: no target products present; skipping.';
    RETURN;
  END IF;

  IF v_present <> array_length(v_all, 1) THEN
    RAISE EXCEPTION 'JAN2027_POST_LOAD_TARGET_DRIFT: expected 4 target products, found %', v_present;
  END IF;

  PERFORM public.lock_phase3_product_policy_products(v_all);

  -- Each target must be either untouched (the load's defaults) or already at
  -- its final value. Anything else means someone decided otherwise by another
  -- path: stop, change nothing.
  SELECT count(*) INTO v_bad
  FROM public.products p
  WHERE p.id = ANY (v_all)
    AND NOT (
      (p.return_policy = 'unknown' AND p.is_full_tote_only = false)
      OR
      (p.return_policy = 'no_return' AND p.is_full_tote_only = (p.id = v_tote))
    );

  IF v_bad > 0 THEN
    RAISE EXCEPTION 'JAN2027_POST_LOAD_UNEXPECTED_PRIOR_STATE: % target product(s) already classified differently', v_bad;
  END IF;

  -- Scoped to rows the UPDATE will change, as in 20260729213733.
  PERFORM public.assert_phase3_product_metadata_change_safe(p.id)
  FROM public.products p
  WHERE p.id = ANY (v_all)
    AND (p.return_policy IS DISTINCT FROM 'no_return'
         OR p.is_full_tote_only IS DISTINCT FROM (p.id = v_tote));

  -- Transaction-local, scoped to this UPDATE only.
  PERFORM set_config('app.phase3_metadata_authorized', 'true', true);

  UPDATE public.products
     SET return_policy     = 'no_return',
         is_full_tote_only = (id = v_tote),
         updated_at        = now()
   WHERE id = ANY (v_all)
     AND (return_policy IS DISTINCT FROM 'no_return'
          OR is_full_tote_only IS DISTINCT FROM (id = v_tote));
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  PERFORM set_config('app.phase3_metadata_authorized', 'false', true);
  RAISE NOTICE 'jan2027-post-load: % product(s) updated.', v_updated;

  IF (SELECT count(*) FROM public.products
       WHERE id = ANY (v_all)
         AND return_policy = 'no_return'
         AND is_full_tote_only = (id = v_tote)) <> array_length(v_all, 1) THEN
    RAISE EXCEPTION 'JAN2027_POST_LOAD_POSTCHECK_FAILED';
  END IF;
END $$;
