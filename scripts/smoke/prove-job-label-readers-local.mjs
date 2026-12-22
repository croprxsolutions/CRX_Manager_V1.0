#!/usr/bin/env node
/**
 * Local proof for #2952 part 2 PR B (20270430170000_job_label_readers_use_kept_values): the customer proof
 * (get_job_proof_data) and the watchdog (refresh_watchdog_flags) judge a sprayed or finished job by the label values
 * it kept (PR A), not by a later catalog correction. Builds the checked-in baseline plus every migration before the
 * candidate (shared undo-paths harness, local Docker, no network), shows each case failing BEFORE the candidate and
 * passing AFTER it (docs/plans/2026-12-22-epa-job-label-readers-PR-B-CONTRACT.md, proof cases 1-6).
 *
 * Run: node scripts/smoke/prove-job-label-readers-local.mjs   (needs Docker; KEEP_CONTAINER=1 keeps the database)
 * Prints JOB_LABEL_READERS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-screen-labelreaders-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, psql, scalar, docker, USERS, id, NAME, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270430170000_job_label_readers_use_kept_values.sql';
const KEEP = process.env.KEEP_CONTAINER === '1';
const CUST = id('e1'); const FIELD = id('e2'); const FIELD2 = id('e3');
const P_A = id('e4'); const P_BLANK = id('e5'); const P_NULLSRC = id('e6'); const P_RATE = id('e7'); const P_REI = id('e8');
const J_SPRAYED = id('e9'); const J_LINE = id('ea'); const J_OPEN = id('eb'); const J_RATE = id('ec');
const J_PRIOR = id('ed'); const J_CUR = id('ee');

const as = (uid, sql) => `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
  SELECT set_config('request.jwt.claim.sub', '${uid}', true); SET LOCAL ROLE authenticated; ${sql} COMMIT;`;
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const out = (r) => `${r.stdout}${r.stderr}`;
// Exactly what FieldApplicationInvoice sends ({ p_job_id }), products keyed by name.
const proof = (job) => {
  const p = JSON.parse(scalar(as(USERS.admin, `SELECT public.get_job_proof_data(p_job_id => '${job}')::text;`)));
  return Object.fromEntries(p.products.map((x) => [x.product_name, x]));
};
const proofRaw = (job) => {
  const p = JSON.parse(scalar(as(USERS.admin, `SELECT public.get_job_proof_data(p_job_id => '${job}')::text;`)));
  p.products.sort((a, b) => a.product_name.localeCompare(b.product_name));
  return p;
};
const pick = (x) => [x.rei_hours, x.phi_days, x.signal_word];
// A label correction as the catalog lands it (replica: only the product row changes).
const correct = (product, sets) => psql(`SET session_replication_role = replica; UPDATE public.products SET ${sets} WHERE id = '${product}';`);
const refresh = () => {
  const r = run(as(USERS.admin, `SELECT public.refresh_watchdog_flags();`));
  assert.equal(r.status, 0, `the watchdog refresh runs: ${out(r)}`);
};
const flags = (type, job) => Number(scalar(`SELECT count(*) FROM public.watchdog_flags WHERE flag_type = '${type}' AND job_id = '${job}';`));

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();

  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] Readers Farm', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES
      ('${FIELD}', '${CUST}', '[PROVER] Readers Field', 80), ('${FIELD2}', '${CUST}', '[PROVER] Reentry Field', 40);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, category, epa_registration, is_active,
                                 rei_hours, phi_days, max_label_rate, max_label_rate_unit, signal_word) VALUES
      ('${P_A}', '[PROVER] Herb A', 'RDR-A', 'liquid', 'Gal', 'Herbicide', '100-1', true, 12, 7, 2, 'pt', 'Caution'),
      ('${P_BLANK}', '[PROVER] No REI', 'RDR-B', 'liquid', 'Gal', 'Herbicide', '200-1', true, NULL, 5, NULL, NULL, 'Caution'),
      ('${P_NULLSRC}', '[PROVER] Not Kept', 'RDR-N', 'liquid', 'Gal', 'Herbicide', '300-1', true, 4, 2, NULL, NULL, 'Caution'),
      ('${P_RATE}', '[PROVER] Rate Herb', 'RDR-R', 'liquid', 'Gal', 'Herbicide', '400-1', true, 4, 2, 2, 'pt', 'Caution'),
      ('${P_REI}', '[PROVER] Reentry Herb', 'RDR-E', 'liquid', 'Gal', 'Herbicide', '500-1', true, 24, 2, NULL, NULL, 'Caution');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, scheduled_time, created_by, applicator_id) VALUES
      ('${J_SPRAYED}', 'RDR-SPRAYED', '${CUST}', 'in_progress', current_date - 5, '08:00', '${USERS.admin}', '${USERS.applicator}'),
      ('${J_LINE}', 'RDR-LINE', '${CUST}', 'in_progress', current_date - 5, '08:00', '${USERS.admin}', '${USERS.applicator}'),
      ('${J_OPEN}', 'RDR-OPEN', '${CUST}', 'scheduled', current_date + 1, '08:00', '${USERS.admin}', '${USERS.applicator}'),
      ('${J_RATE}', 'RDR-RATE', '${CUST}', 'in_progress', current_date - 4, '08:00', '${USERS.admin}', '${USERS.applicator}'),
      ('${J_PRIOR}', 'RDR-PRIOR', '${CUST}', 'in_progress', current_date - 3, '08:00', '${USERS.admin}', '${USERS.applicator}'),
      ('${J_CUR}', 'RDR-CUR', '${CUST}', 'in_progress', current_date - 2, '02:00', '${USERS.admin}', '${USERS.applicator}');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES
      ('${J_SPRAYED}', '${FIELD}', 80, 0), ('${J_LINE}', '${FIELD}', 80, 0), ('${J_OPEN}', '${FIELD}', 80, 0),
      ('${J_RATE}', '${FIELD}', 80, 0), ('${J_PRIOR}', '${FIELD2}', 40, 0), ('${J_CUR}', '${FIELD2}', 40, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, rei_hours, phi_days,
                                      price_per_unit_cents, customer_supplied, sort_order) VALUES
      ('${J_SPRAYED}', '${P_A}', 10, 'Gal', 1, 'pt', NULL, NULL, 0, true, 0),
      ('${J_SPRAYED}', '${P_BLANK}', 10, 'Gal', 1, 'pt', NULL, NULL, 0, true, 1),
      ('${J_LINE}', '${P_A}', 10, 'Gal', 1, 'pt', 36, 21, 0, true, 0),
      ('${J_OPEN}', '${P_A}', 10, 'Gal', 1, 'pt', NULL, NULL, 0, true, 0),
      ('${J_RATE}', '${P_RATE}', 10, 'Gal', 2, 'pt', NULL, NULL, 0, true, 0),
      ('${J_PRIOR}', '${P_REI}', 10, 'Gal', 1, 'pt', NULL, NULL, 0, true, 0),
      ('${J_CUR}', '${P_A}', 10, 'Gal', 1, 'pt', NULL, NULL, 0, true, 0);
    SET session_replication_role = origin;`);
  // Spray through the real recording trigger: the job keeps the label of that moment (PR A).
  for (const [job, date, time] of [[J_SPRAYED, 5, '08:00'], [J_LINE, 5, '08:00'], [J_RATE, 4, '08:00'], [J_PRIOR, 3, '08:00'], [J_CUR, 2, '02:00']]) {
    const r = run(`INSERT INTO public.job_applied_records (job_id, application_date, start_weather_time, applied_acres)
      VALUES ('${job}', current_date - ${date}, '${time}', 40);`);
    assert.equal(r.status, 0, `a spray record saves: ${out(r)}`);
  }
  for (const job of [J_RATE, J_PRIOR, J_CUR]) {
    const r = run(`UPDATE public.jobs SET status = 'completed', completed_at = now() WHERE id = '${job}';`);
    assert.equal(r.status, 0, `the job finishes: ${out(r)}`);
  }
  // A kept row with no label copy (written while capture was rolled back, PR A rule 1): readers use the product.
  psql(`SET session_replication_role = replica;
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied, sort_order)
      VALUES ('${J_SPRAYED}', '${P_NULLSRC}', 10, 'Gal', 1, 'pt', 0, true, 2);
    INSERT INTO public.job_product_epa (job_id, product_id, epa_registration, not_recorded) VALUES ('${J_SPRAYED}', '${P_NULLSRC}', '300-1', false);`);
  assert.equal(scalar(`SELECT label_source FROM public.job_product_epa WHERE job_id = '${J_SPRAYED}' AND product_id = '${P_A}';`), 'captured');
  assert.equal(scalar(`SELECT coalesce(label_source, 'NULL') FROM public.job_product_epa WHERE job_id = '${J_SPRAYED}' AND product_id = '${P_NULLSRC}';`), 'NULL');

  // The REI window: prior job sprayed 08:00, the current job entered 02:00 next day (18 h). Prior REI 24 → flagged.
  refresh();
  assert.equal(flags('rei_not_cleared', J_CUR), 1, 'fixture: an 18 h re-entry under a 24 h REI is flagged');
  assert.equal(flags('rate_over_label', J_RATE), 0, 'fixture: 2 pt under a 2 pt max is not flagged');
  const untouched = proofRaw(J_OPEN);

  // The catalog is corrected after the sprays.
  correct(P_A, `rei_hours = 48, phi_days = 30, signal_word = 'Danger'`);
  correct(P_BLANK, `rei_hours = 24`);
  correct(P_NULLSRC, `rei_hours = 6`);
  correct(P_RATE, `max_label_rate = 1`);
  correct(P_REI, `rei_hours = 12`);

  // ── BEFORE the candidate: every past-work reader follows the correction ──
  let p = proof(J_SPRAYED);
  assert.deepEqual(pick(p['[PROVER] Herb A']), [48, 30, 'Danger'], 'BEFORE: the sprayed job\'s proof follows the corrected catalog');
  assert.equal(p['[PROVER] No REI'].rei_hours, 24, 'BEFORE: a kept blank REI is filled by the correction');
  refresh();
  assert.equal(flags('rate_over_label', J_RATE), 1, 'BEFORE: an old job is flagged over a max lowered after it was sprayed');
  assert.equal(flags('rei_not_cleared', J_CUR), 0, 'BEFORE: the REI flag clears because the prior product\'s REI was lowered');
  console.log('[label-readers] BEFORE: proof and watchdog follow a correction made after the spray');

  // ── Apply the candidate as one message (the live apply path) ──
  const applied = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), { allowFailure: true });
  assert.equal(applied.status, 0, `the candidate applies: ${out(applied)}`);
  const again = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), { allowFailure: true });
  assert.notEqual(again.status, 0, 'a second apply stops at the preflight');
  assert.match(out(again), /JOB_LABEL_READERS_PREFLIGHT/);

  // ── Case 1: kept values on the proof; an unsprayed job reads the corrected catalog ──
  p = proof(J_SPRAYED);
  assert.deepEqual(pick(p['[PROVER] Herb A']), [12, 7, 'Caution'], 'AFTER: the sprayed job\'s proof shows the label it was sprayed under');
  assert.deepEqual(pick(proof(J_OPEN)['[PROVER] Herb A']), [48, 30, 'Danger'], 'AFTER: an unsprayed job shows the corrected label');
  // ── Case 2: the job line's own value still wins ──
  assert.deepEqual(pick(proof(J_LINE)['[PROVER] Herb A']).slice(0, 2), [36, 21], 'AFTER: the line override still wins');
  assert.equal(proof(J_LINE)['[PROVER] Herb A'].signal_word, 'Caution', 'AFTER: signal word comes from the kept label');
  // ── Case 3: a kept blank stays blank ──
  assert.equal(p['[PROVER] No REI'].rei_hours, null, 'AFTER: a kept blank REI is not filled by the catalog');
  // ── Case 4: label_source NULL → catalog ──
  assert.equal(p['[PROVER] Not Kept'].rei_hours, 6, 'AFTER: a row without a kept label reads the catalog');
  // ── Case 6: a job with no correction-sensitive change is identical ──
  correct(P_A, `rei_hours = 12, phi_days = 7, signal_word = 'Caution'`);
  const unsprayedNow = proofRaw(J_OPEN);
  assert.deepEqual(unsprayedNow, untouched, 'AFTER: an unsprayed job\'s proof JSON is identical to before when the catalog matches');
  correct(P_A, `rei_hours = 48, phi_days = 30, signal_word = 'Danger'`);
  console.log('[label-readers] AFTER: the proof shows kept values; lines win; blanks stay; unkept rows and open jobs read the catalog');

  // ── Case 5: watchdog ──
  refresh();
  assert.equal(flags('rate_over_label', J_RATE), 0, 'AFTER: the old job is judged by the max it kept, not the lowered one');
  assert.equal(flags('rei_not_cleared', J_CUR), 1, 'AFTER: the REI window uses the prior job\'s kept REI');
  console.log('[label-readers] AFTER: watchdog judges old jobs by their kept max rate and REI');

  // ── Access: grants and definer unchanged; anon still cannot call either function ──
  for (const fn of ['public.get_job_proof_data(uuid,uuid)', 'public.refresh_watchdog_flags(uuid,numeric,numeric)']) {
    assert.equal(scalar(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE');`), 'f', `anon cannot execute ${fn}`);
    assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${fn}', 'EXECUTE');`), 't', `signed-in users keep ${fn}`);
  }
  console.log('[label-readers] ACCESS: grants unchanged');

  console.log('JOB_LABEL_READERS_PROOF_PASS');
} finally {
  if (!KEEP) removeContainer();
}
