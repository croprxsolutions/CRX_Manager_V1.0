-- Reverse of 20270504210000_tank_correction_keeps_saved_rows.sql.
-- Puts back the two bodies it replaced (copied unchanged from 20270413210000_field_loads_and_stock.sql; md5 checked below).
-- ORDER: 1. run this file with its last line COMMIT changed to ROLLBACK: it names the tanks under KEPT and changes nothing;
-- 2. on the tablet, make one row of the pairs it says may be; 3. put the earlier screen back AND have every open
-- mixer page reloaded or closed; 4. run this file as it is.
-- THE TABLET SCREEN GOES BACK BEFORE STEP 4. The earlier body does not read which saved row a corrected row continues, so a second row
-- of a product would be matched to the first by its name again.
-- A page still open from before keeps the newer screen: a product it adds could be filed as the grower's own and take no stock.
-- NEWEST FIRST: it is refused while the ledger (supabase_migrations.schema_migrations) holds any later migration. Undo that one
-- first. This file takes out its own row, so the migration can be applied again and the undo of an earlier one can go on.
-- KEPT: every tank, correction and stock row as saved meanwhile. A tank corrected meanwhile may hold one product on two rows the
-- earlier body cannot tell apart. It stays as it is and counts once each, but the earlier body refuses a correction that sends
-- both rows. This file names those tanks by the earlier body's own tests, pair by pair, each row with its amount, unit, warehouse,
-- job, supplier and rate, in two lists:
--   - rows in one unit that differ in nothing stock or billing counts: BEFORE the screen goes back they may be made one row on the
--     tablet (remove one of the two rows named, put both amounts on the other);
--   - rows from another warehouse, planned line or supplier, at another rate, in two units, or in a unit stock cannot count: never
--     make them one row, that moves stock, changes whose it was, loses a rate or makes up an amount.
-- For two rows of one planned line even a single merged row is refused afterwards. To correct a named tank then, put this
-- migration and its screen on again; nothing was lost.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE v_names text; v_apart text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270504210000_tank_correction_keeps_saved_rows') THEN
    RAISE EXCEPTION 'TANK_CORRECTION_ROWS_REVERSE: 20270504210000 is not in the ledger, so it is not applied here or what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270504210000_tank_correction_keeps_saved_rows' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'TANK_CORRECTION_ROWS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be overwritten.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_load_store_inputs', 'public._field_load_store_inputs(uuid,uuid,jsonb)', '58bc451313caa78c565003e83d277b90'),
      ('_field_load_public_json', 'public._field_load_public_json(uuid)', '7b8f0879cec594bf3e43684156bd47e5')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'TANK_CORRECTION_ROWS_REVERSE: a function is not the body 20270504210000 wrote: %', v_names;
  END IF;
  WITH now_on AS (
    SELECT i.id, l.id AS load_id, i.product_id, i.product_name, i.stock_location AS place, i.originating_job_id AS job, i.originating_job_chemical_id AS line,
           i.substitute_for AS sub, i.source_vendor_id AS vendor, i.source_customer_supplied AS theirs, trim_scale(i.rate_per_acre) AS rate, i.rate_unit,
           i.input_unit AS unit, i.conversion_missing AS uncounted,
           -- One warehouse is its id; a row keeps the name it was saved with, and stock is counted by that name.
           COALESCE(i.warehouse_id::text, i.stock_location) AS house,
           -- The row as the tablet shows it, so nobody takes another row of the product for it.
           concat_ws(', ', trim_scale(i.input_amount) || ' ' || i.input_unit, i.stock_location, COALESCE(j.job_number, 'not on the plan'),
             CASE WHEN i.substitute_for IS NOT NULL THEN 'substitute' END, CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE COALESCE(i.source_vendor_name, 'CRX stock') END,
             trim_scale(i.rate_per_acre) || ' ' || i.rate_unit) AS says
      FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id = l.current_revision_id
      LEFT JOIN public.jobs j ON j.id = i.originating_job_id
     WHERE NOT i.is_carried_in
  ), pair AS (
    SELECT format('%s: %s: [%s] and [%s]', a.load_id, a.product_name, CASE WHEN a.id < b.id THEN a.says ELSE b.says END, CASE WHEN a.id < b.id THEN b.says ELSE a.says END) AS names,
           (a.house, a.place) = (b.house, b.place) AND (a.job, a.line, a.sub, a.vendor, a.theirs) IS NOT DISTINCT FROM (b.job, b.line, b.sub, b.vendor, b.theirs)
             AND a.unit = b.unit AND (a.rate, a.rate_unit) IS NOT DISTINCT FROM (b.rate, b.rate_unit) AND NOT a.uncounted AND NOT b.uncounted AS alike
      FROM now_on a JOIN now_on b ON b.load_id = a.load_id AND b.product_id = a.product_id AND b.id <> a.id
     WHERE -- a row with a planned line is looked up by it, whatever the warehouse
           (a.line = b.line AND a.sub IS NOT DISTINCT FROM b.sub)
           -- a row without one is looked up by product, rate and warehouse, and finds planned rows too
        OR (a.line IS NULL AND b.sub IS NULL AND (a.job IS NULL OR a.job = b.job) AND (a.rate, a.rate_unit) IS NOT DISTINCT FROM (b.rate, b.rate_unit) AND a.house = b.house)
           -- and no two rows may share product, supplier, warehouse, job and line
        OR (a.house = b.house AND (a.vendor, a.job, a.line) IS NOT DISTINCT FROM (b.vendor, b.job, b.line))
  )
  SELECT string_agg(DISTINCT names, '; ') FILTER (WHERE alike), string_agg(DISTINCT names, '; ') FILTER (WHERE NOT alike) INTO v_names, v_apart FROM pair;
  IF v_names IS NOT NULL THEN
    RAISE WARNING 'TANK_CORRECTION_ROWS_REVERSE: two rows that may be made one, see KEPT above: %', v_names;
  END IF;
  IF v_apart IS NOT NULL THEN
    RAISE WARNING 'TANK_CORRECTION_ROWS_REVERSE: two rows that differ in warehouse, planned line, supplier, rate or unit, or have no stock amount. Do not make them one row, see KEPT above: %', v_apart;
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public._field_load_store_inputs(p_load_id uuid, p_revision_id uuid, p_inputs jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_item jsonb;
  v_product_id uuid;
  v_line_id uuid;
  v_origin_job_id uuid;
  v_requested_job_id uuid;
  v_substitute_for uuid;
  v_amount numeric;
  v_input_unit text;
  v_stock_unit text;
  v_stock_amount numeric;
  v_rate numeric;
  v_rate_unit text;
  v_warehouse_id uuid;
  v_stock_location text;
  v_source_vendor_id uuid;
  v_source_vendor_name text;
  v_customer_supplied boolean;
  v_product_name text;
  v_product_form text;
  v_revision_kind text;
  v_previous_revision_id uuid;
  v_previous_input public.field_load_inputs%ROWTYPE;
  v_previous_match_count integer;
  v_previous_candidate_count integer;
  v_previous_match_mode text;
  v_previous_by_warehouse boolean;
  v_source_snapshot boolean := false;
  v_merged_add boolean;
  v_line record;
  v_flags text[];
BEGIN
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs) > 200 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_TOO_LARGE';
  END IF;
  SELECT r.kind INTO v_revision_kind
    FROM public.field_load_revisions r WHERE r.id = p_revision_id;
  SELECT l.current_revision_id INTO v_previous_revision_id
    FROM public.field_loads l WHERE l.id = p_load_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_inputs)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
       OR (v_item->>'product_id') IS NULL
       OR (v_item->>'amount') IS NULL
       OR NULLIF(btrim(v_item->>'unit'), '') IS NULL THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_INVALID: each input needs product_id, amount and unit';
    END IF;
    v_product_id := (v_item->>'product_id')::uuid;
    v_amount := (v_item->>'amount')::numeric;
    v_input_unit := public.normalize_rate_unit(v_item->>'unit');
    IF v_amount < 0 OR v_amount::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID';
    END IF;

    v_substitute_for := NULLIF(v_item->>'substitute_for', '')::uuid;
    IF v_substitute_for IS NOT NULL AND NULLIF(v_item->>'job_chemical_id', '') IS NOT NULL
       AND NULLIF(v_item->>'job_chemical_id', '')::uuid IS DISTINCT FROM v_substitute_for THEN
      RAISE EXCEPTION 'FIELD_LOAD_SUBSTITUTE_LINE_INVALID: substitute_for must identify its originating job line';
    END IF;
    v_line_id := COALESCE(v_substitute_for, NULLIF(v_item->>'job_chemical_id', '')::uuid);
    v_requested_job_id := NULLIF(v_item->>'job_id', '')::uuid;
    v_origin_job_id := NULL;
    v_source_vendor_id := NULL;
    v_source_vendor_name := NULL;
    v_customer_supplied := false;
    v_source_snapshot := false;
    v_warehouse_id := NULL;
    v_product_name := NULL;
    v_stock_unit := NULL;
    v_product_form := NULL;
    v_stock_location := 'Main Warehouse';
    BEGIN
      v_rate := NULLIF(v_item->>'rate_per_acre', '')::numeric;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_RATE_INVALID';
    END;
    IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate::text IN ('NaN','Infinity','-Infinity')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_RATE_INVALID';
    END IF;
    v_rate_unit := NULLIF(v_item->>'rate_unit', '');

    IF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL AND v_line_id IS NULL THEN
      SELECT count(*)::integer INTO v_previous_match_count
        FROM public.field_load_inputs i
       WHERE i.revision_id = v_previous_revision_id
         AND i.product_id = v_product_id
         AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
         AND i.substitute_for IS NULL
         AND i.rate_per_acre IS NOT DISTINCT FROM v_rate
         AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit
         AND NOT i.is_carried_in;
      v_previous_match_mode := 'rate';
      v_previous_by_warehouse := false;
      IF v_previous_match_count = 0 THEN
        v_previous_match_mode := 'any';
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND NOT i.is_carried_in;
      END IF;
      IF v_previous_match_count > 1 AND NULLIF(v_item->>'warehouse_id', '') IS NOT NULL THEN
        v_previous_candidate_count := v_previous_match_count;
        v_previous_by_warehouse := true;
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND i.warehouse_id = (v_item->>'warehouse_id')::uuid
           -- Taha MED 4: narrow the rate-matched set by warehouse; never widen past the rate.
           AND (v_previous_match_mode = 'any' OR (i.rate_per_acre IS NOT DISTINCT FROM v_rate
                AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit))
           AND NOT i.is_carried_in;
        IF v_previous_match_count = 0 THEN
          v_previous_match_count := v_previous_candidate_count;
        END IF;
      END IF;
      IF v_previous_match_count > 1 THEN
        RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: unlinked product has multiple prior snapshots';
      ELSIF v_previous_match_count = 1 THEN
        SELECT i.* INTO v_previous_input
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND NOT i.is_carried_in
           -- Codex P2 (717dfd3cf): pick the one snapshot the count above validated, never another source.
           AND (v_previous_match_mode = 'any' OR (i.rate_per_acre IS NOT DISTINCT FROM v_rate
                AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit))
           AND (NOT v_previous_by_warehouse OR i.warehouse_id = (v_item->>'warehouse_id')::uuid);
        v_source_snapshot := true;
      END IF;
    ELSIF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL AND v_line_id IS NOT NULL THEN
      SELECT count(*)::integer INTO v_previous_match_count
        FROM public.field_load_inputs i
       WHERE i.revision_id = v_previous_revision_id
         AND i.originating_job_chemical_id = v_line_id
         AND i.product_id = v_product_id
         AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
         AND NOT i.is_carried_in;
      IF v_previous_match_count > 1 THEN
        RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: line has multiple prior snapshots';
      ELSIF v_previous_match_count = 1 THEN
        SELECT i.* INTO v_previous_input
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.originating_job_chemical_id = v_line_id
           AND i.product_id = v_product_id
           AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
           AND NOT i.is_carried_in;
        v_source_snapshot := true;
      END IF;
    END IF;

    IF v_source_snapshot THEN
      v_origin_job_id := v_previous_input.originating_job_id;
      IF v_requested_job_id IS NOT NULL AND v_requested_job_id IS DISTINCT FROM v_origin_job_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line and job do not match';
      END IF;
      IF v_substitute_for IS NULL AND v_previous_input.product_id IS DISTINCT FROM v_product_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_LINE_MISMATCH: product does not match the selected job line';
      END IF;
      v_source_vendor_id := v_previous_input.source_vendor_id;
      v_source_vendor_name := v_previous_input.source_vendor_name;
      v_customer_supplied := v_previous_input.source_customer_supplied;
      v_rate := v_previous_input.rate_per_acre;
      v_rate_unit := v_previous_input.rate_unit;
      v_stock_location := v_previous_input.stock_location;
    ELSIF v_line_id IS NOT NULL THEN
      SELECT jc.job_id, jc.product_id, jc.source_vendor_id,
             COALESCE(source_vendor.is_customer_source, false) AS is_customer_source,
             jc.rate_per_acre, jc.rate_unit, NULLIF(btrim(jc.warehouse), '') AS warehouse
        INTO v_line
        FROM public.job_chemicals jc
        LEFT JOIN public.vendors source_vendor ON source_vendor.id = jc.source_vendor_id
        JOIN public.field_load_jobs lj ON lj.job_id = jc.job_id AND lj.load_id = p_load_id
       WHERE jc.id = v_line_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line must belong to a job on this load';
      END IF;
      v_origin_job_id := v_line.job_id;
      IF v_requested_job_id IS NOT NULL AND v_requested_job_id IS DISTINCT FROM v_origin_job_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line and job do not match';
      END IF;
      IF v_substitute_for IS NULL AND v_line.product_id IS DISTINCT FROM v_product_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_LINE_MISMATCH: product does not match the selected job line';
      END IF;
      v_source_vendor_id := CASE WHEN v_substitute_for IS NULL THEN v_line.source_vendor_id ELSE NULL END;
      v_customer_supplied := CASE WHEN v_substitute_for IS NULL THEN v_line.is_customer_source ELSE false END;
      -- A linked recipe line is authoritative for its saved rate; caller JSON may
      -- describe a free input but cannot rewrite the recipe snapshot.
      v_rate := v_line.rate_per_acre;
      v_rate_unit := v_line.rate_unit;
      v_stock_location := COALESCE(v_line.warehouse, 'Main Warehouse');

      IF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL THEN
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
           AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
           AND i.rate_per_acre IS NOT DISTINCT FROM v_rate
           AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit
           AND NOT i.is_carried_in;
        IF v_previous_match_count = 0 THEN
          SELECT count(*)::integer INTO v_previous_match_count
            FROM public.field_load_inputs i
           WHERE i.revision_id = v_previous_revision_id
             AND i.product_id = v_product_id
             AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
             AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
             AND NOT i.is_carried_in;
        END IF;
        IF v_previous_match_count > 1 THEN
          RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: product has multiple prior snapshots';
        ELSIF v_previous_match_count = 1 THEN
          SELECT i.* INTO v_previous_input
            FROM public.field_load_inputs i
           WHERE i.revision_id = v_previous_revision_id
             AND i.product_id = v_product_id
             AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
             AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
             AND NOT i.is_carried_in
           ORDER BY (i.rate_per_acre IS NOT DISTINCT FROM v_rate AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit) DESC
           LIMIT 1;
          v_source_snapshot := true;
          v_line_id := v_previous_input.originating_job_chemical_id;
          v_source_vendor_id := v_previous_input.source_vendor_id;
          v_source_vendor_name := v_previous_input.source_vendor_name;
          v_customer_supplied := v_previous_input.source_customer_supplied;
          v_rate := v_previous_input.rate_per_acre;
          v_rate_unit := v_previous_input.rate_unit;
          v_stock_location := v_previous_input.stock_location;
        END IF;
      END IF;
    ELSE
      IF v_requested_job_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id = p_load_id AND lj.job_id = v_requested_job_id
      ) THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_INVALID: job must be linked to this load';
      END IF;
      v_origin_job_id := v_requested_job_id;
    END IF;

    SELECT p.product_name, NULLIF(p.inventory_unit, ''), p.product_form::text
      INTO v_product_name, v_stock_unit, v_product_form
      FROM public.products p WHERE p.id = v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_NOT_FOUND'; END IF;
    -- The product's inventory unit defines the ledger unit. The warehouse is selected
    -- independently and never taken from caller-supplied source fields.
    IF NULLIF(v_item->>'warehouse_id', '') IS NOT NULL THEN
      v_warehouse_id := (v_item->>'warehouse_id')::uuid;
      SELECT w.name INTO v_stock_location FROM public.warehouses w WHERE w.id = v_warehouse_id AND w.is_active;
    ELSIF v_source_snapshot AND v_previous_input.warehouse_id IS NOT NULL THEN
      v_warehouse_id := v_previous_input.warehouse_id;
      PERFORM 1 FROM public.warehouses w WHERE w.id = v_warehouse_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_WAREHOUSE_INVALID: prior warehouse snapshot is missing'; END IF;
    ELSE
      SELECT w.id, w.name INTO v_warehouse_id, v_stock_location
        FROM public.warehouses w WHERE w.name = v_stock_location AND w.is_active;
    END IF;
    IF v_warehouse_id IS NULL OR v_stock_location IS NULL THEN
      RAISE EXCEPTION 'FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse';
    END IF;

    v_stock_amount := NULL;
    IF v_stock_unit IS NOT NULL THEN
      -- Raw unit: normalize_rate_unit folds 'fl oz' to 'oz', which would hide a fluid unit on a dry product.
      v_stock_amount := public._field_load_convert_to_stock(v_amount, v_item->>'unit', v_stock_unit, v_product_form);
    END IF;
    v_flags := '{}';
    IF v_stock_amount IS NULL THEN v_flags := array_append(v_flags, 'UNIT_CONVERSION_MISSING'); END IF;
    IF v_source_vendor_id IS NOT NULL AND NOT v_source_snapshot THEN
      SELECT v.name INTO v_source_vendor_name FROM public.vendors v WHERE v.id = v_source_vendor_id;
    END IF;
    IF v_customer_supplied AND v_source_vendor_id IS NOT NULL THEN
      IF v_origin_job_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.field_load_jobs lj
          JOIN public.jobs other_job ON other_job.id = lj.job_id
          JOIN public.jobs source_job ON source_job.id = v_origin_job_id
         WHERE lj.load_id = p_load_id AND other_job.customer_id IS DISTINCT FROM source_job.customer_id
      ) THEN
        v_flags := array_append(v_flags, 'VENDOR_USED_FOR_ANOTHER_CUSTOMER');
      END IF;
    END IF;

    v_merged_add := false;
    IF v_revision_kind = 'add' THEN
      -- Add RPCs pass the delta. Fold a repeated product line into the copied
      -- full-content snapshot so revision 2 contains 61 rather than duplicate
      -- 58 and 3 rows for the same source/location.
      UPDATE public.field_load_inputs existing
         SET input_amount = existing.input_amount + v_amount,
             stock_amount = CASE WHEN existing.conversion_missing OR v_stock_amount IS NULL
                                 THEN NULL ELSE existing.stock_amount + v_stock_amount END,
             conversion_missing = existing.conversion_missing OR v_stock_amount IS NULL,
             review_flags = ARRAY(SELECT DISTINCT flag FROM unnest(existing.review_flags || v_flags) flag ORDER BY flag)
       WHERE existing.revision_id = p_revision_id
         AND existing.product_id = v_product_id
         AND existing.source_customer_supplied = v_customer_supplied
         AND existing.source_vendor_id IS NOT DISTINCT FROM v_source_vendor_id
         AND existing.stock_location = v_stock_location
         AND existing.warehouse_id IS NOT DISTINCT FROM v_warehouse_id
         AND existing.stock_unit IS NOT DISTINCT FROM v_stock_unit
         AND existing.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
         AND existing.originating_job_chemical_id IS NOT DISTINCT FROM v_line_id
         AND existing.input_unit = v_item->>'unit'
         AND existing.rate_per_acre IS NOT DISTINCT FROM v_rate
         AND existing.rate_unit IS NOT DISTINCT FROM v_rate_unit
         AND existing.substitute_for IS NOT DISTINCT FROM v_substitute_for;
      v_merged_add := FOUND;
    END IF;

    IF NOT v_merged_add THEN
      INSERT INTO public.field_load_inputs (
      load_id, revision_id, product_id, product_name, input_amount, input_unit, stock_amount, stock_unit,
      rate_per_acre, rate_unit, originating_job_id, originating_job_chemical_id,
      source_customer_supplied, source_vendor_id, source_vendor_name, warehouse_id, stock_location,
      substitute_for, conversion_missing, review_flags
      ) VALUES (
      p_load_id, p_revision_id, v_product_id, v_product_name, v_amount, v_item->>'unit', v_stock_amount,
      v_stock_unit, v_rate, v_rate_unit, v_origin_job_id, v_line_id,
      v_customer_supplied, v_source_vendor_id, v_source_vendor_name, v_warehouse_id, v_stock_location,
      v_substitute_for, v_stock_amount IS NULL, v_flags
      );
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.field_load_inputs i
     WHERE i.revision_id = p_revision_id AND NOT i.is_carried_in
     GROUP BY i.product_id, i.source_vendor_id, i.stock_location,
              i.originating_job_id, i.originating_job_chemical_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'FIELD_LOAD_DUPLICATE_INPUT: repeat a product only with a different source line or warehouse';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_store_inputs(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_load_public_json(p_load_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'load_id', l.id, 'vehicle_id', l.vehicle_id, 'vehicle_name', v.vehicle_name,
    'mixed_by_name', l.mixed_by_name, 'confirmed_by', l.confirmed_by, 'confirmed_at', l.confirmed_at,
    'finished_gallons', l.finished_gallons, 'water_gallons', l.water_gallons,
    'carried_in_from_load_id', l.carried_in_from_load_id, 'carried_in_gallons', l.carried_in_gallons,
    'leftover_gallons', l.leftover_gallons, 'leftover_disposition', l.leftover_disposition,
    'status', l.status, 'current_revision_id', l.current_revision_id,
    'requires_review', l.requires_review, 'review_flags', l.review_flags,
    'jobs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'job_id', j.id, 'job_number', j.job_number, 'customer_name', c.farm_name,
        'field_names', COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name)
                                  FROM public.job_fields jf JOIN public.fields f ON f.id = jf.field_id
                                 WHERE jf.job_id = j.id), '{}')) ORDER BY j.job_number)
      FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
      JOIN public.customers c ON c.id = j.customer_id WHERE lj.load_id = l.id), '[]'::jsonb),
    'revisions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'revision_id', r.id, 'revision_number', r.revision_number, 'kind', r.kind,
        'corrects_revision_id', r.corrects_revision_id, 'reason', r.reason,
        'performed_by', r.performed_by, 'created_at', r.created_at,
        'inputs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'product_id', i.product_id, 'product_name', i.product_name, 'amount', i.input_amount,
            'unit', i.input_unit, 'stock_amount', i.stock_amount, 'stock_unit', i.stock_unit,
            'rate_per_acre', i.rate_per_acre, 'rate_unit', i.rate_unit,
            'source_vendor_id', i.source_vendor_id, 'source_vendor_name', i.source_vendor_name,
            'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
            'customer_supplied', i.source_customer_supplied, 'warehouse_id', i.warehouse_id,
            'warehouse', i.stock_location, 'originating_job_id', i.originating_job_id,
            'originating_job_chemical_id', i.originating_job_chemical_id,
            'substitute_for', i.substitute_for, 'conversion_missing', i.conversion_missing,
            'review_flags', i.review_flags) ORDER BY i.id)
          FROM public.field_load_inputs i WHERE i.revision_id = r.id), '[]'::jsonb))
        ORDER BY r.revision_number)
      FROM public.field_load_revisions r WHERE r.load_id = l.id), '[]'::jsonb),
    'carried_in_mix', CASE WHEN source.id IS NULL THEN '[]'::jsonb
      ELSE public._field_load_carried_mix(source.id, l.carried_in_gallons) END
  )
  FROM public.field_loads l
  JOIN public.vehicles v ON v.id = l.vehicle_id
  LEFT JOIN public.field_loads source ON source.id = l.carried_in_from_load_id
  WHERE l.id = p_load_id;
$function$;
REVOKE ALL ON FUNCTION public._field_load_public_json(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_load_store_inputs(uuid,uuid,jsonb)', '00e018af2fc9501345fd3356d6ed21a9'),
      ('public._field_load_public_json(uuid)', 'f47d5f876fabd93a4638e8e1c9401436')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR array_to_string(p.proconfig, ',') <> 'search_path=public, pg_temp'
      OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      OR has_function_privilege('service_role', p.oid, 'EXECUTE');
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'TANK_CORRECTION_ROWS_REVERSE: a restored function is not the earlier body, or its access moved: %', v_names;
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270504210000_tank_correction_keeps_saved_rows';

COMMIT;
