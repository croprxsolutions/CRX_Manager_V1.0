#!/usr/bin/env node
// Run with node on a machine with Docker. The shared harness replays the schema in a disposable,
// network-disabled PostgreSQL container. Each probe rolls back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildContainer, removeContainer, seedUsers, seed, attempt, asUser, refuse, id, USERS, psql } from './undo-paths/harness.mjs';

const migration = '20270417100000_product_msrp.sql';
const first = id('4101');
const second = id('4102');
const cents = (product) => `(SELECT msrp_cents FROM public.products WHERE id = '${product}')`;
const history = `FROM public.product_change_history WHERE product_id = '${first}' AND field_name = 'msrp_cents'`;
const productRow = (product) => `(
  SELECT entry FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') AS rows(entry)
  WHERE entry->>'product_id' = '${product}')`;
const change = (product, patch) => `jsonb_build_object(
  'product_id', '${product}', 'setup_fingerprint', ${productRow(product)}->>'setup_fingerprint',
  'changes', '${JSON.stringify(patch)}'::jsonb)`;
const save = (rows, key, actor = USERS.admin) => `public.apply_product_setup(${rows}, '${actor}', 'msrp-${key}')`;
const oneRow = (patch) => `jsonb_build_array(${change(first, patch)})`;
const pricing = `(SELECT to_jsonb(p) - ARRAY['msrp_cents', 'updated_at'] FROM public.products p WHERE id = '${first}')`;

try {
  buildContainer({ stopBefore: migration });
  psql(`BEGIN;\n${readFileSync(new URL(`../../supabase/migrations/${migration}`, import.meta.url), 'utf8')}\nCOMMIT;`);
  seedUsers();
  seed('product-msrp', `
    INSERT INTO public.products (id, product_name, product_form, inventory_unit)
    VALUES ('${first}', '[MSRP] First', 'liquid', 'Gal'), ('${second}', '[MSRP] Second', 'liquid', 'Gal');
  `);

  assert.equal(attempt(USERS.rep, `
    UPDATE public.products SET msrp_cents = 45678 WHERE id = '${first}';
    ${asUser(`SELECT msrp_cents INTO n FROM public.products WHERE id = '${first}';`)}
    IF n IS DISTINCT FROM 45678 THEN RAISE EXCEPTION 'rep could not read MSRP'; END IF;
    ${refuse(`PERFORM current_cost FROM public.products WHERE id = '${first}';`)}
    IF t NOT LIKE 'permission denied%' THEN RAISE EXCEPTION 'rep cost read: %', t; END IF;
    ${asUser(`UPDATE public.products SET msrp_cents = 1 WHERE id = '${first}'; GET DIAGNOSTICS n = ROW_COUNT;`)}
    IF n <> 0 OR ${cents(first)} IS DISTINCT FROM 45678 THEN RAISE EXCEPTION 'rep updated MSRP'; END IF;
    ${refuse(`PERFORM public.get_product_setup_workbook();`)}
    IF t <> 'ADMIN_REQUIRED' THEN RAISE EXCEPTION 'rep setup export: %', t; END IF;
    ${refuse(`PERFORM ${save("'[]'::jsonb", 'rep', USERS.rep)};`)}
    IF t <> 'ADMIN_REQUIRED' THEN RAISE EXCEPTION 'rep setup save: %', t; END IF;
    v := 'permissions';
  `), 'ok|permissions');

  assert.equal(attempt(USERS.admin, `
    r3 := ${pricing};
    ${asUser(`
      r := ${oneRow({ msrp_cents: 45678 })};
      r2 := ${save('r', 'set')};
      IF r2 IS DISTINCT FROM ${save('r', 'set')} THEN RAISE EXCEPTION 'retry receipt changed'; END IF;
      IF ${productRow(first)}->'msrp_cents' IS DISTINCT FROM '45678'::jsonb
         OR ${productRow(first)}->>'setup_fingerprint' IS NOT DISTINCT FROM r->0->>'setup_fingerprint'
      THEN RAISE EXCEPTION 'export omitted the new MSRP or fingerprint'; END IF;
    `)}
    IF ${cents(first)} IS DISTINCT FROM 45678 OR ${pricing} IS DISTINCT FROM r3
       OR (SELECT count(*) ${history}) <> 1
       OR NOT EXISTS (SELECT 1 ${history} AND old_value IS NULL AND new_value = '45678'
                      AND changed_by = '${USERS.admin}')
    THEN RAISE EXCEPTION 'set or retry changed pricing or failed to record exactly one scalar event'; END IF;

    ${refuse(`PERFORM ${save(oneRow({ msrp_cents: 0 }), 'set')};`)}
    IF t <> 'IDEMPOTENCY_PAYLOAD_MISMATCH' THEN RAISE EXCEPTION 'changed retry: %', t; END IF;
    ${refuse(`PERFORM ${save('r', 'stale')};`)}
    IF t NOT LIKE 'PRODUCT_SETUP_STALE:%' THEN RAISE EXCEPTION 'stale workbook: %', t; END IF;
    IF EXISTS (SELECT 1 FROM public.products p WHERE id = '${first}'
        AND public._product_setup_fingerprint(p) = public._product_setup_fingerprint(
          jsonb_populate_record(p, '{"inventory_unit":"Qt"}')))
    THEN RAISE EXCEPTION 'inventory unit missing from fingerprint'; END IF;

    ${asUser(`PERFORM ${save(oneRow({ manufacturer: 'New manufacturer' }), 'unrelated')};`)}
    IF ${cents(first)} IS DISTINCT FROM 45678 OR (SELECT count(*) ${history}) <> 1
    THEN RAISE EXCEPTION 'unrelated save changed or logged MSRP'; END IF;
    ${asUser(`PERFORM ${save(oneRow({ msrp_cents: null }), 'clear')};`)}
    IF ${cents(first)} IS NOT NULL OR NOT EXISTS (SELECT 1 ${history} AND old_value = '45678' AND new_value IS NULL)
    THEN RAISE EXCEPTION 'clear did not store and log SQL NULL'; END IF;
    ${asUser(`PERFORM ${save(oneRow({ msrp_cents: 0 }), 'zero')};`)}
    IF ${cents(first)} IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'zero MSRP refused'; END IF;
    ${asUser(`PERFORM ${save(oneRow({ msrp_cents: 100000000 }), 'cap')};`)}
    v := ${cents(first)}::text;
  `), 'ok|100000000');

  for (const invalid of [1.5, -1, 100000001, '45678', true, {}, []]) {
    const batch = `jsonb_build_array(${change(first, { msrp_cents: 123 })}, ${change(second, { msrp_cents: invalid })})`;
    assert.equal(attempt(USERS.admin, `
      ${refuse(`PERFORM ${save(batch, 'invalid')};`)}
      IF ${cents(first)} IS NOT NULL OR ${cents(second)} IS NOT NULL OR EXISTS (SELECT 1 ${history})
      THEN RAISE EXCEPTION 'invalid batch left a partial change'; END IF;
      v := split_part(t, ':', 1);
    `), 'ok|PRODUCT_SETUP_INVALID', `unexpected result for ${JSON.stringify(invalid)}`);
  }

  const importRow = { product_name: '[MSRP] Imported', product_form: 'liquid', inventory_unit: 'Gal' };
  assert.equal(attempt(USERS.admin, `
    IF has_column_privilege('authenticated', 'public.products', 'msrp_cents', 'INSERT')
       OR has_function_privilege('authenticated', 'public._apply_product_setup_update(jsonb,uuid,text)', 'EXECUTE')
    THEN RAISE EXCEPTION 'direct MSRP insert or private setup call granted'; END IF;
    ${refuse(`PERFORM ${save(`'${JSON.stringify([{ insert: { ...importRow, msrp_cents: 45678 } }])}'::jsonb`, 'import-extra')};`)}
    IF t NOT LIKE 'PRODUCT_SETUP_ROW_SHAPE_INVALID:%'
       OR EXISTS (SELECT 1 FROM public.products WHERE product_name = '[MSRP] Imported')
    THEN RAISE EXCEPTION 'import accepted MSRP: %', t; END IF;
    ${asUser(`r := ${save(`'${JSON.stringify([{ insert: importRow }])}'::jsonb`, 'import-plain')};`)}
    IF r->>'inserted_count' IS DISTINCT FROM '1'
       OR NOT EXISTS (SELECT 1 FROM public.products WHERE product_name = '[MSRP] Imported' AND msrp_cents IS NULL)
    THEN RAISE EXCEPTION 'ordinary import did not create a product with blank MSRP'; END IF;
    v := 'import';
  `), 'ok|import');

  console.log('PRODUCT_MSRP_PROOF_PASS');
} finally {
  removeContainer();
}
