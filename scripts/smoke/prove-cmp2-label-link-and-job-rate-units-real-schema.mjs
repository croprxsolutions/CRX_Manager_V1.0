#!/usr/bin/env node
/**
 * Real-schema proof for 20270429100300_cmp2_label_link_and_job_rate_units.sql (release v0.5.0 live-apply review 3).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs).
 *   1. BEFORE (red): an admin records a printed precision from a label link that is not the registration's label, and
 *      a zero-priced line on a booking-linked job stores 'gal/ac' as its stock unit.
 *   2. The candidate: an autocommit apply is refused; the one-message apply succeeds; a second apply is refused.
 *   3. AFTER (green): the same precision is refused (preview and save, CHEMISTRY_LABEL_NOT_REGISTRY_LABEL), as is any
 *      printed precision on a registration with no label on file; the registration's own label link saves it; a
 *      correction without a printed number still saves from any link. A rate stock unit ('gal/ac', 'oz per acre') is
 *      refused on insert, through save_job and on a unit change (CHEM_STOCK_UNIT_IS_A_RATE); a plain unit, a
 *      customer-supplied line, a job not from a booking and a quantity update of an existing rate-unit row still go
 *      through. A refused save_job leaves the job's lines as they were.
 *   4. ROLLBACK: the reverse script restores both earlier bodies and both gaps come back; the candidate re-applies.
 *
 * Run: node scripts/smoke/prove-cmp2-label-link-and-job-rate-units-real-schema.mjs   (needs Docker; never touches live)
 * Prints LABEL_LINK_RATE_UNITS_PROOF_PASS on success. KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, NAME, applyAsOneMessage, asUser, attempt, buildContainer, docker, id, psql, refuse, removeContainer,
  scalar, seedUsers,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270429100300_cmp2_label_link_and_job_rate_units.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const ADMIN = USERS.admin;
const md5 = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const ALC = 'public._apply_label_correction(uuid,jsonb,text,text,text)';
const JCU = 'public._job_chemical_unit_convertible()';

// CMP-2 fixture: parent A's registration has a label on file; parent B's has none.
const acid = id('d001');
const regA = '99999-71';
const regB = '99999-72';
const parentA = id('d0a1');
const rowA = id('d0a2');
const parentB = id('d0b1');
const rowB = id('d0b2');
const REGISTRY_URL = 'https://example.invalid/current-label.pdf';
const OTHER_URL = 'https://example.invalid/old-label-2019.pdf';

// Job fixture.
const customer = id('d101');
const gal = id('d102');
const quote = id('d103');
const section = id('d104');
const job = id('d105'); // from the booking
const plainJob = id('d106'); // not from a booking
const legacy = id('d107'); // an existing line on the booking job that already carries 'gal/ac'
const field = id('d108');

const correction = (row, value, printed) => `'${JSON.stringify([{
  row_id: row, ingredient_id: acid, strength_value: value, strength_unit: 'lb_per_gal', strength_basis: 'active_ingredient',
  ...(printed === undefined ? {} : { printed_strength: printed }),
}])}'::jsonb`;
let key = 0;
/** Preview then save as the admin; returns 'ok|saved', or the preview's refusal / the save's error. */
function labelSave(parent, row, reg, url, value, printed) {
  const entries = correction(row, value, printed);
  key += 1;
  return attempt(ADMIN, `
    ${asUser(`r := public.preview_parent_label_correction('${parent}', ${entries}, '${reg}', '${url}');`)}
    IF r->>'refusal' IS NOT NULL THEN
      ASSERT r->>'preview_fingerprint' IS NULL;
      v := 'preview:' || (r->>'refusal');
    ELSE
      ${refuse(`r2 := public.correct_parent_chemistry_from_label('${parent}', (r->>'chemistry_version')::bigint,
        r->>'preview_fingerprint', ${entries}, '${reg}', '${url}', 'Checked label', 'llru-${key}');`)}
      IF t = 'NOT REFUSED' THEN
        SELECT 'saved:' || COALESCE(label_decimal_places::text, '-') || ':' || COALESCE(label_precision_url, '-') INTO v
          FROM public.product_parent_ingredients WHERE parent_id = '${parent}' AND status = 'active';
      ELSE
        v := 'save:' || t;
      END IF;
    END IF;`);
}
/** Direct DML as postgres (every writer, save_job included, reaches the trigger); 'NOT REFUSED' or the error. */
const dml = (stmt) => `BEGIN ${stmt} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END;`;
const insertLine = (jobId, unit, { price = 0, supplied = false } = {}) => attempt(ADMIN, `
  ${dml(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied)
    VALUES ('${jobId}', '${gal}', 5, '${unit}', 1, 'gal/ac', ${price}, ${supplied});`)}
  v := t;`);
const updateLegacy = (set) => attempt(ADMIN, `${dml(`UPDATE public.job_chemicals SET ${set} WHERE id = '${legacy}';`)} v := t;`);
/** save_job on the booking job with one zero-priced line in `unit`; returns the outcome and the job's lines afterwards. */
function saveJob(unit) {
  key += 1;
  return attempt(ADMIN, `
    SELECT jsonb_build_object('customer_id', j.customer_id, 'status', j.status, 'total_acres', 5, 'quote_id', j.quote_id,
        'quote_section_id', j.quote_section_id, 'job_date', j.job_date, 'notes', 'rate unit proof', 'field_shares', '[]'::jsonb,
        'expected_version', public._job_edit_version(j.id))
      INTO r FROM public.jobs j WHERE j.id = '${job}';
    r2 := jsonb_build_array(jsonb_build_object('product_id', '${gal}', 'quantity', 5, 'unit', '${unit}', 'rate_per_acre', 1,
      'rate_unit', 'gal/ac', 'price_per_unit_cents', 0, 'cost_per_unit_cents', 0));
    ${refuse(`r3 := public.save_job('${job}', r, '[{"field_id":"${field}","acres_to_treat":5}]'::jsonb, r2, '${ADMIN}', 'llru-job-${key}');`)}
    SELECT t || ' / lines: ' || COALESCE(string_agg(unit, ',' ORDER BY unit), '') INTO v FROM public.job_chemicals WHERE job_id = '${job}';`);
}

function red(when) {
  assert.match(labelSave(parentA, rowA, regA, OTHER_URL, 2.1, '2.10'), new RegExp(`^ok\\|saved:2:${REGISTRY_URL}$`),
    `${when}: precision from another label is recorded against the registry label`);
  assert.equal(insertLine(job, 'gal/ac'), 'ok|NOT REFUSED', `${when}: a zero-priced per-acre stock unit saves`);
  console.log(`${when}: precision read from ${OTHER_URL} is recorded as checked against ${REGISTRY_URL}; 'gal/ac' saves as a stock unit.`);
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.active_ingredients (id, name, is_parent_form, created_by, updated_by)
      VALUES ('${acid}', '[LLRU] Label acid', true, '${ADMIN}', '${ADMIN}');
    INSERT INTO public.epa_registrations (epa_registration, label_url, created_by, updated_by) VALUES
      ('${regA}', '${REGISTRY_URL}', '${ADMIN}', '${ADMIN}'), ('${regB}', NULL, '${ADMIN}', '${ADMIN}');
    INSERT INTO public.product_parents (id, name, product_form, formulation_type, category, generic_epa_registration, created_by, updated_by) VALUES
      ('${parentA}', '[LLRU] Label on file', 'liquid', 'SL', 'Herbicide', '${regA}', '${ADMIN}', '${ADMIN}'),
      ('${parentB}', '[LLRU] No label on file', 'liquid', 'SL', 'Herbicide', '${regB}', '${ADMIN}', '${ADMIN}');
    INSERT INTO public.product_parent_ingredients (id, parent_id, ingredient_id, strength_value, strength_unit, strength_basis, source, source_note, created_by, updated_by) VALUES
      ('${rowA}', '${parentA}', '${acid}', 2.0, 'lb_per_gal', 'active_ingredient', 'label', '${REGISTRY_URL}', '${ADMIN}', '${ADMIN}'),
      ('${rowB}', '${parentB}', '${acid}', 2.0, 'lb_per_gal', 'active_ingredient', 'label', '${REGISTRY_URL}', '${ADMIN}', '${ADMIN}');
    INSERT INTO public.product_parent_chemistry_state (parent_id, chemistry_version, updated_by) VALUES
      ('${parentA}', 1, '${ADMIN}'), ('${parentB}', 1, '${ADMIN}');

    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[LLRU] Farm');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${field}', '${customer}', '[LLRU] North', 50, true);
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${gal}', '[LLRU] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    INSERT INTO public.quotes (id, quote_number, customer_id, status, tier, created_by, is_planned)
      VALUES ('${quote}', '[LLRU] Q-1', '${customer}', 'draft', 1, '${USERS.rep}', true);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${section}', '${quote}', 'North', 0);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, quote_id, quote_section_id) VALUES
      ('${job}', 'LLRU-1', '${customer}', DATE '2027-05-01', '${quote}', '${section}');
    INSERT INTO public.jobs (id, job_number, customer_id, job_date) VALUES ('${plainJob}', 'LLRU-2', '${customer}', DATE '2027-05-01');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 5, 1);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents)
      VALUES ('${legacy}', '${job}', '${gal}', 5, 'gal/ac', 1, 'gal/ac', 0);
    COMMIT;`);

  const oldAlc = md5(ALC);
  const oldJcu = md5(JCU);
  red('BEFORE');

  // An autocommit apply is refused before it changes anything.
  const autocommit = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(FILE, 'utf8'), allowFailure: true });
  assert.notEqual(autocommit.status, 0);
  assert.match(autocommit.stderr, /LABEL_LINK_RATE_UNITS_PREFLIGHT: run as one transaction/);
  assert.deepEqual([md5(ALC), md5(JCU)], [oldAlc, oldJcu]);
  applyAsOneMessage(FILE);
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /LABEL_LINK_RATE_UNITS_PREFLIGHT: already applied/);
  console.log('APPLY: autocommit refused, one-message apply ok, second apply refused as already applied.');

  // CMP-2 H1.
  assert.match(labelSave(parentA, rowA, regA, OTHER_URL, 2.1, '2.10'),
    /^ok\|preview:CHEMISTRY_LABEL_NOT_REGISTRY_LABEL: .*99999-71\. Use the label link from the registration \(https:\/\/example\.invalid\/current-label\.pdf\)/);
  assert.match(labelSave(parentB, rowB, regB, REGISTRY_URL, 2.1, '2.10'),
    /^ok\|preview:CHEMISTRY_LABEL_NOT_REGISTRY_LABEL: .*99999-72\. That registration has no label on file yet/);
  assert.equal(labelSave(parentA, rowA, regA, REGISTRY_URL, 2.1, '2.10'), `ok|saved:2:${REGISTRY_URL}`);
  assert.equal(labelSave(parentA, rowA, regA, ` ${REGISTRY_URL} `, 2.1, '2.10'), `ok|saved:2:${REGISTRY_URL}`);
  assert.equal(labelSave(parentA, rowA, regA, OTHER_URL, 2.1), 'ok|saved:-:-');
  assert.equal(labelSave(parentB, rowB, regB, OTHER_URL, 2.1), 'ok|saved:-:-');
  // The save itself refuses too: a direct call to the private writer with a non-registry link.
  assert.match(attempt(ADMIN, `${dml(`r := public._apply_label_correction('${parentA}', ${correction(rowA, 2.1, '2.10')}, '${regA}', '${OTHER_URL}', 'direct');`)} v := t;`),
    /^ok\|CHEMISTRY_LABEL_NOT_REGISTRY_LABEL/);
  console.log('AFTER CMP-2: other label and no label on file refused; registry label saves; no printed number saves from any link.');

  // Quote job H1.
  const rate = /^ok\|CHEM_STOCK_UNIT_IS_A_RATE: \[LLRU\] Herbicide carries a stock Unit of "/;
  assert.match(insertLine(job, 'gal/ac'), rate);
  assert.match(insertLine(job, 'Gal / Acre'), rate);
  assert.match(insertLine(job, 'oz per acre'), rate);
  assert.equal(insertLine(job, 'Gal'), 'ok|NOT REFUSED');
  assert.equal(insertLine(job, 'gal/ac', { supplied: true }), 'ok|NOT REFUSED');
  assert.equal(insertLine(plainJob, 'gal/ac'), 'ok|NOT REFUSED');
  assert.equal(updateLegacy('quantity = 6'), 'ok|NOT REFUSED');
  assert.equal(updateLegacy("unit = 'Gal'"), 'ok|NOT REFUSED');
  assert.match(updateLegacy("unit = 'oz/ac'"), rate);
  const refusedSave = saveJob('gal/ac');
  assert.match(refusedSave, /^ok\|CHEM_STOCK_UNIT_IS_A_RATE: .* \/ lines: gal\/ac$/, refusedSave);
  assert.equal(saveJob('Gal'), 'ok|NOT REFUSED / lines: Gal');
  console.log('AFTER job: rate units refused on insert, unit change and save_job (lines kept); plain, customer-supplied, non-booking and quantity-only updates pass.');

  // Rollback.
  const reverse = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', 'cmp2-label-link-and-job-rate-units-reverse.sql'), 'utf8') });
  assert.equal(reverse.status, 0);
  assert.deepEqual([md5(ALC), md5(JCU)], [oldAlc, oldJcu]);
  red('REVERSED');
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`);
  applyAsOneMessage(FILE);
  assert.match(insertLine(job, 'gal/ac'), rate);
  console.log('LABEL_LINK_RATE_UNITS_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
