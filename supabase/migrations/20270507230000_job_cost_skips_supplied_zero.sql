-- 20270507230000_job_cost_skips_supplied_zero
-- save_job, one costing rule: a line saved at $0 while the customer supplied it does not keep that $0 as its cost once CRX supplies
-- the line. It is costed from the catalog, as a new line is. Before, a sales rep un-ticking Customer supplied recorded the job at no cost.
-- Contract: docs/plans/2027-01-01-supplied-chemical-blank-cost-CONTRACT.md.
--
-- Same as before: a line still customer supplied, a cost above $0 the line kept (one that rounds to 0 cents in a small unit too), a
-- cost an admin sends ($0 too), a line CRX already supplied at $0, a product with no catalog cost, and every batch job. A line unit the
-- catalog cost cannot be converted to is refused, as on a new line (CHEM_COST_UNIT_UNCONVERTIBLE); before, it recorded $0.
-- Saved jobs are not changed; the rule applies the next time such a line is saved.
--
-- One private function body. Its arguments, answer, owner and grants stay. It changes no row.
-- NEEDS FIRST: 20270424050000 (job catalog cost basis). Without it this refuses and changes nothing.
-- caller-analysis: _resolve_job_save_costs :: called only by save_job's two private writers; EXECUTE stays with the owner
-- ROLLBACK: scripts/smoke/job-cost-skips-supplied-zero-reverse.sql (one transaction).
-- actor-binding-check: exempt (no actor argument; the callers check the actor, and is_admin() reads auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _job_cost_supplied_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _job_cost_supplied_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'JOB_COST_SUPPLIED_PREFLIGHT: run this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._resolve_job_save_costs(uuid,jsonb,boolean)')
       AND md5(replace(p.prosrc, chr(13), '')) = '8cb497b9a66636401e56e1e55a0273a3' AND NOT p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND p.provolatile = 'v' AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'postgres=X/postgres') THEN
    RAISE EXCEPTION 'JOB_COST_SUPPLIED_PREFLIGHT: the costing function is not the body, setting or grants 20270424050000 left. Apply that first, or find out what changed it.';
  END IF;
END
$preflight$;

-- 20270424050000's body; only the two lookups of the line's own saved cost changed.
CREATE OR REPLACE FUNCTION public._resolve_job_save_costs(p_job_id uuid, p_lines jsonb, p_batch boolean)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $costs$
  DECLARE
    v_out jsonb := '[]'::jsonb;
    v_line jsonb;
    v_product_id uuid;
    v_supplier uuid;
    v_line_id uuid;
    v_used_ids uuid[] := '{}';
    v_customer boolean;
    v_admin boolean := public.is_admin();
    v_manual boolean;
    v_use_catalog boolean;
    v_unit text;
    v_sort integer;
    v_saved public.job_chemicals%ROWTYPE;
    v_peer public.job_chemicals%ROWTYPE;
    v_peer_rate numeric;
    v_agreed_rate numeric;
    v_cost bigint;
    v_stock_cost bigint;
    v_product_cost bigint;
    v_product_name text;
    v_stock_unit text;
    v_quantity_factor numeric;
    v_form text;
  BEGIN
    IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RETURN p_lines; END IF;
    FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS lines(value, ord) ORDER BY ord LOOP
      IF jsonb_typeof(v_line) IS DISTINCT FROM 'object' THEN
        v_out := v_out || jsonb_build_array(v_line);
        CONTINUE;
      END IF;
      v_product_id := public._cost_step2_try_uuid(v_line->>'product_id');
      v_supplier := CASE WHEN p_batch THEN public._cost_step2_try_uuid(v_line->>'source_vendor_id') END;
      v_customer := coalesce((v_line->>'customer_supplied')::boolean, false);
      v_unit := lower(btrim(coalesce(v_line->>'unit', '')));
      v_sort := CASE WHEN (v_line->>'sort_order') ~ '^-?[0-9]{1,9}$' THEN (v_line->>'sort_order')::integer END;
      v_line_id := public._cost_step2_try_uuid(v_line->>'id');
      IF p_job_id IS NOT NULL AND v_line_id IS NOT NULL THEN
        IF v_line_id = ANY(v_used_ids) THEN
          IF NOT p_batch THEN
            RAISE EXCEPTION 'CHEM_COST_DUPLICATE_LINE_ID: a saved line can only be edited once per request';
          END IF;
          v_line_id := NULL;
        ELSIF NOT p_batch OR EXISTS (
          SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.id = v_line_id
            AND jc.product_id = v_product_id AND jc.source_vendor_id IS NOT DISTINCT FROM v_supplier
        ) THEN
          v_used_ids := v_used_ids || v_line_id;
        END IF;
      END IF;
      v_manual := v_admin AND coalesce(v_line->'cost_manually_entered' = 'true'::jsonb, false);
      v_use_catalog := NOT v_admin
        OR (NOT v_manual AND (
          coalesce(v_line->'cost_from_catalog' = 'true'::jsonb, false)
          OR (p_batch AND coalesce(v_line->'id' = 'null'::jsonb, false))
        ));
      v_cost := CASE WHEN v_admin THEN coalesce(nullif(v_line->>'cost_per_unit_cents', '')::bigint, 0) END;
      v_stock_cost := NULL;
      v_quantity_factor := NULL;
      v_saved := NULL;

      IF v_customer AND p_batch THEN
        v_cost := 0;
      ELSIF v_product_id IS NOT NULL THEN
        SELECT (p.current_cost * 100)::bigint, p.product_name,
          lower(coalesce(nullif(btrim(p.inventory_unit), ''), nullif(btrim(p.unit_size), ''), '')),
          p.product_form::text
        INTO v_product_cost, v_product_name, v_stock_unit, v_form
        FROM public.products p WHERE p.id = v_product_id;
        v_form := coalesce(v_form, CASE WHEN public.normalize_rate_unit(v_stock_unit) IN ('lb','ton') THEN 'dry' END);
        IF p_job_id IS NOT NULL AND NOT v_manual THEN
          IF v_line_id IS NOT NULL THEN
            SELECT jc.* INTO v_saved FROM public.job_chemicals jc
            WHERE jc.id = v_line_id AND jc.job_id = p_job_id AND jc.product_id = v_product_id
              AND public._job_cost_units_match(jc.unit, v_unit, v_form)
              AND jc.source_vendor_id IS NOT DISTINCT FROM v_supplier
              AND (NOT p_batch OR NOT coalesce(jc.customer_supplied, false))
              -- A $0 saved while the customer supplied the line is no cost to keep once CRX supplies it, when the catalog has one.
              -- A small unit can round to 0 cents, so its stock-unit cost decides first.
              AND (v_customer OR NOT coalesce(jc.customer_supplied, false) OR v_product_cost IS NULL
                OR coalesce(jc.catalog_cost_stock_cents, jc.cost_per_unit_cents, 0) <> 0);
          END IF;
          -- Batch costing uses the destination's saved facts even for a new row on this job.
          IF p_batch AND v_saved.cost_per_unit_cents IS NULL AND v_use_catalog THEN
            v_agreed_rate := NULL;
            FOR v_peer IN
              SELECT jc.* FROM public.job_chemicals jc
              WHERE jc.job_id = p_job_id AND jc.product_id = v_product_id
                AND jc.source_vendor_id IS NOT DISTINCT FROM v_supplier
                AND NOT coalesce(jc.customer_supplied, false) AND jc.cost_per_unit_cents IS NOT NULL
                AND public._job_cost_units_match(jc.unit, v_unit, v_form)
              ORDER BY (jc.catalog_cost_stock_cents IS NOT NULL) DESC, jc.id
            LOOP
              v_peer_rate := coalesce(v_peer.catalog_cost_stock_cents * v_peer.catalog_cost_factor, v_peer.cost_per_unit_cents);
              IF v_agreed_rate IS NULL THEN
                v_saved := v_peer;
                v_agreed_rate := v_peer_rate;
              ELSIF v_agreed_rate <> v_peer_rate THEN
                RAISE EXCEPTION 'CHEM_COST_SUPPLIER_CONFLICT: an admin must enter the cost'
                  USING DETAIL = format('%s (%s)', v_product_name, coalesce(nullif(v_unit, ''), 'unit missing'));
              END IF;
            END LOOP;
          ELSIF v_saved.cost_per_unit_cents IS NULL AND NOT (v_line ? 'id') AND (NOT v_admin OR NOT v_use_catalog) THEN
            SELECT jc.* INTO v_saved FROM public.job_chemicals jc
            WHERE jc.job_id = p_job_id AND jc.product_id = v_product_id
              AND lower(btrim(coalesce(jc.unit, ''))) = v_unit
              AND jc.source_vendor_id IS NOT DISTINCT FROM v_supplier
              AND (NOT p_batch OR NOT coalesce(jc.customer_supplied, false))
              AND (v_customer OR NOT coalesce(jc.customer_supplied, false) OR v_product_cost IS NULL
                OR coalesce(jc.catalog_cost_stock_cents, jc.cost_per_unit_cents, 0) <> 0)
              -- Older admin requests have no line ID. Preserve a rate only when the matching lines agree.
              AND (NOT v_admin OR NOT EXISTS (
                  SELECT 1 FROM public.job_chemicals other
                  WHERE other.job_id = p_job_id AND other.product_id = v_product_id AND other.id <> jc.id
                    AND other.source_vendor_id IS NOT DISTINCT FROM v_supplier
                    AND (NOT p_batch OR NOT coalesce(other.customer_supplied, false))
                    AND lower(btrim(coalesce(other.unit, ''))) = v_unit
                    AND coalesce(other.catalog_cost_stock_cents * other.catalog_cost_factor, other.cost_per_unit_cents)
                      IS DISTINCT FROM coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents)
              ))
            ORDER BY (jc.sort_order IS NOT DISTINCT FROM v_sort) DESC, jc.sort_order, jc.id LIMIT 1;
          END IF;
        END IF;

        IF v_saved.cost_per_unit_cents IS NOT NULL
           AND (v_use_catalog OR v_cost = v_saved.cost_per_unit_cents) THEN
          v_cost := v_saved.cost_per_unit_cents;
          v_stock_cost := v_saved.catalog_cost_stock_cents;
          v_quantity_factor := v_saved.catalog_cost_factor;
        ELSIF v_use_catalog AND v_stock_unit IS NOT NULL THEN
          v_stock_cost := v_product_cost;
          IF v_admin AND v_stock_cost IS NULL THEN
            RAISE EXCEPTION 'CHEM_COST_CATALOG_MISSING: enter the cost in the line unit'
              USING DETAIL = format('%s (%s)', v_product_name, coalesce(nullif(v_unit, ''), 'unit missing'));
          END IF;
          v_quantity_factor := CASE
            WHEN v_unit = '' OR v_stock_unit = '' THEN NULL
            WHEN public._job_cost_units_match(v_unit, v_stock_unit, v_form) THEN 1
            ELSE public.field_app_priced_quantity(1, public._job_cost_unit_key(v_unit),
              public._job_cost_unit_key(v_stock_unit), v_form)
          END;
          IF v_quantity_factor IS NULL THEN
            RAISE EXCEPTION 'CHEM_COST_UNIT_UNCONVERTIBLE: catalog and line units have no supported conversion'
              USING DETAIL = format('%s (stock unit %s, line unit %s)', v_product_name,
                coalesce(nullif(v_stock_unit, ''), 'missing'), coalesce(nullif(v_unit, ''), 'missing'));
          END IF;
          v_cost := round(coalesce(v_stock_cost, 0) * v_quantity_factor)::bigint;
          IF v_quantity_factor = 1 OR v_stock_cost IS NULL THEN
            v_stock_cost := NULL;
            v_quantity_factor := NULL;
          END IF;
        END IF;
      END IF;

      -- Replace these keys even when the basis is NULL. Only the database supplies the basis.
      v_out := v_out || jsonb_build_array(v_line || jsonb_build_object(
        'cost_per_unit_cents', coalesce(v_cost, 0),
        'catalog_cost_stock_cents', v_stock_cost,
        'catalog_cost_factor', v_quantity_factor));
    END LOOP;
    RETURN v_out;
  END;
  $costs$;
REVOKE ALL ON FUNCTION public._resolve_job_save_costs(uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._resolve_job_save_costs(uuid,jsonb,boolean)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'e53d69f3de846579b876e2a8e2636314' AND NOT p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND p.provolatile = 'v' AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'postgres=X/postgres') THEN
    RAISE EXCEPTION 'JOB_COST_SUPPLIED_POSTFLIGHT: the costing function did not end up as written';
  END IF;
END
$postflight$;
