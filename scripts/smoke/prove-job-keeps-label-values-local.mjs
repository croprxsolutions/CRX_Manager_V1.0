#!/usr/bin/env node
/**
 * Local proof for #2952 part 2 PR A (20270430090000_job_keeps_label_values): a sprayed or finished job's kept-EPA row
 * also keeps the label values (REI, PHI, not-applicable flags, max label rate + unit, signal word) its product had
 * when the row was written, and a later product correction leaves them alone. PR A changes no reader, so nothing
 * anyone sees changes. Builds the checked-in baseline plus every migration before the candidate (shared undo-paths
 * harness, local Docker, no network), then runs contract proof cases 1-10
 * (docs/plans/2026-12-22-epa-job-label-snapshot-CONTRACT.md).
 *
 * Run: node scripts/smoke/prove-job-keeps-label-values-local.mjs   (needs Docker; KEEP_CONTAINER=1 keeps the database)
 * Prints JOB_KEEPS_LABEL_VALUES_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-screen-keeplabel-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, psql, scalar, docker, USERS, id, NAME, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270430090000_job_keeps_label_values.sql';
const KEEP = process.env.KEEP_CONTAINER === '1';
const CUST = id('f1'); const FIELD = id('f2');
const P_A = id('f3'); const P_B = id('f4'); const P_LATE = id('f5'); const P_OLD = id('f6'); const P_MOVED = id('f7');
const P_GONE = id('f8'); const P_LEG2 = id('f9');
const J_PRE = id('fa'); const J_NEW = id('fb'); const J_OPEN = id('fc'); const J_LEGACY = id('fd'); const J_NEXT = id('fe');
const J_EPA_CHANGED = id('ff'); const J_REAL = id('100'); const J_FIN = id('101');

const as = (uid, sql) => `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
  SET LOCAL ROLE authenticated; ${sql} COMMIT;`;
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const out = (r) => `${r.stdout}${r.stderr}`;
// Exactly what FieldApplicationInvoice sends ({ p_job_id }), compared parsed with products sorted by name.
const proof = (uid, job) => {
  const p = JSON.parse(scalar(as(uid, `SELECT public.get_job_proof_data(p_job_id => '${job}')::text;`)));
  p.products.sort((a, b) => a.product_name.localeCompare(b.product_name));
  return p;
};
const VALUES = ['rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable', 'max_label_rate', 'max_label_rate_unit', 'signal_word'];
const kept = (uid, job, product) => JSON.parse(scalar(as(uid, `SELECT coalesce((SELECT row_to_json(k)::text FROM (
  SELECT epa_registration, not_recorded, rei_hours, phi_days, rei_not_applicable, phi_not_applicable,
         max_label_rate::text AS max_label_rate, max_label_rate_unit, signal_word, label_source,
         label_recorded_at IS NOT NULL AS has_time
    FROM public.job_product_epa WHERE job_id = '${job}' AND product_id = '${product}') k), 'null');`)));
const vals = (k) => VALUES.map((c) => k[c]);
// A label correction as the catalog lands it (replica: only the product row changes).
const correct = (product, sets) => psql(`SET session_replication_role = replica; UPDATE public.products SET ${sets} WHERE id = '${product}';`);
// Label A: REI 12, PHI 7, max 2 pt, Caution. Correction: REI 48, PHI 30, max 1 qt, Danger.
const LABEL_A = [12, 7, false, false, '2', 'pt', 'Caution'];

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();

  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] Keep Farm', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${FIELD}', '${CUST}', '[PROVER] Keep Field', 80);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, category, epa_registration, is_active,
                                 rei_hours, phi_days, max_label_rate, max_label_rate_unit, signal_word) VALUES
      ('${P_A}', '[PROVER] Herb A', 'KEEP-A', 'liquid', 'Gal', 'Herbicide', '100-1', true, 12, 7, 2, 'pt', 'Caution'),
      ('${P_B}', '[PROVER] Herb B', 'KEEP-B', 'liquid', 'Gal', 'Herbicide', '200-1', true, 4, 0, NULL, NULL, 'Caution'),
      ('${P_LATE}', '[PROVER] Late Add', 'KEEP-L', 'liquid', 'Gal', 'Herbicide', '300-1', true, 24, 14, 3, 'pt', 'Warning'),
      ('${P_OLD}', '[PROVER] Legacy', 'KEEP-O', 'liquid', 'Gal', 'Herbicide', '400-1', true, NULL, NULL, NULL, NULL, 'Caution'),
      ('${P_MOVED}', '[PROVER] Epa Moved', 'KEEP-M', 'liquid', 'Gal', 'Herbicide', '500-1', true, 8, 3, 1, 'qt', 'Caution'),
      ('${P_GONE}', '[PROVER] Deleted', 'KEEP-G', 'liquid', 'Gal', 'Herbicide', '600-1', true, 6, 6, NULL, NULL, NULL),
      ('${P_LEG2}', '[PROVER] Legacy Add', 'KEEP-2', 'liquid', 'Gal', 'Herbicide', '700-1', true, 10, 20, NULL, NULL, 'Danger');
    UPDATE public.products SET rei_not_applicable = true, phi_not_applicable = true WHERE id = '${P_OLD}';
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, created_by, applicator_id, completed_at) VALUES
      ('${J_PRE}', 'KEEP-PRE', '${CUST}', 'completed', current_date - 3, '${USERS.admin}', '${USERS.applicator}', now()),
      ('${J_NEW}', 'KEEP-NEW', '${CUST}', 'completed', current_date - 2, '${USERS.admin}', '${USERS.applicator}', now()),
      ('${J_OPEN}', 'KEEP-OPEN', '${CUST}', 'scheduled', current_date, '${USERS.admin}', '${USERS.applicator}', NULL),
      ('${J_LEGACY}', 'KEEP-LEGACY', '${CUST}', 'completed', current_date - 30, '${USERS.admin}', '${USERS.applicator}', now()),
      ('${J_NEXT}', 'KEEP-NEXT', '${CUST}', 'completed', current_date - 1, '${USERS.admin}', '${USERS.applicator}', now()),
      ('${J_EPA_CHANGED}', 'KEEP-EPA', '${CUST}', 'completed', current_date - 9, '${USERS.admin}', '${USERS.applicator}', now());
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES
      ('${J_PRE}', '${FIELD}', 80, 0), ('${J_NEW}', '${FIELD}', 80, 0), ('${J_OPEN}', '${FIELD}', 80, 0),
      ('${J_LEGACY}', '${FIELD}', 80, 0), ('${J_NEXT}', '${FIELD}', 80, 0), ('${J_EPA_CHANGED}', '${FIELD}', 80, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied, sort_order) VALUES
      ('${J_PRE}', '${P_A}', 10, 'Gal', 1.5, 'pt', 0, true, 0),
      ('${J_PRE}', '${P_GONE}', 10, 'Gal', 1, 'pt', 0, true, 1),
      ('${J_NEW}', '${P_A}', 10, 'Gal', 1.5, 'pt', 0, true, 0),
      ('${J_NEW}', '${P_B}', 10, 'Gal', 1, 'pt', 0, true, 1),
      ('${J_OPEN}', '${P_A}', 10, 'Gal', 1.5, 'pt', 0, true, 0),
      ('${J_LEGACY}', '${P_OLD}', 10, 'Gal', 1, 'pt', 0, true, 0),
      ('${J_NEXT}', '${P_B}', 10, 'Gal', 1, 'pt', 0, true, 0),
      ('${J_EPA_CHANGED}', '${P_MOVED}', 10, 'Gal', 1, 'pt', 0, true, 0);
    -- A job sprayed before KI-195 kept numbers: its backfill rows (20261204120000 section 4).
    INSERT INTO public.job_epa_sprayed (job_id, not_recorded) VALUES ('${J_LEGACY}', true);
    INSERT INTO public.job_product_epa (job_id, product_id, epa_registration, not_recorded) VALUES ('${J_LEGACY}', '${P_OLD}', NULL, true);
    SET session_replication_role = origin;
    SELECT public._job_epa_freeze('${J_PRE}');
    SELECT public._job_epa_freeze('${J_EPA_CHANGED}');`);
  // Before apply: J_EPA_CHANGED's product is corrected to another EPA (its job keeps 500-1); P_GONE is deleted.
  correct(P_MOVED, `epa_registration = '500-9', rei_hours = 16`);
  psql(`SET session_replication_role = replica; DELETE FROM public.job_chemicals WHERE product_id = '${P_GONE}';
    DELETE FROM public.products WHERE id = '${P_GONE}';`);

  // ── Case 10, BEFORE: no kept label exists, so a correction moves the sprayed job's proof ──
  assert.equal(scalar(`SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.job_product_epa'::regclass AND attname = 'rei_hours';`), '0');
  correct(P_A, `rei_hours = 48`);
  assert.equal(proof(USERS.admin, J_PRE).products[0].rei_hours, 48, 'BEFORE: a correction moves the sprayed job\'s proof (nothing kept)');
  correct(P_A, `rei_hours = 12`);
  console.log('[keep-label] BEFORE: nothing kept; a correction reaches the sprayed job');

  // ── Cases 9, 6, 7: apply, cutover ──
  const before = { pre: proof(USERS.admin, J_PRE), legacy: proof(USERS.admin, J_LEGACY), open: proof(USERS.admin, J_OPEN),
    moved: proof(USERS.admin, J_EPA_CHANGED) };
  const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
  const applied = applyAsOneMessage(file, { allowFailure: true });
  assert.equal(applied.status, 0, `the candidate applies as one message: ${out(applied)}`);
  const again = applyAsOneMessage(file, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(out(again), /JOB_KEEPS_LABEL_VALUES_PREFLIGHT/, 'a second apply stops at the preflight');
  for (const [name, job] of [['pre', J_PRE], ['legacy', J_LEGACY], ['open', J_OPEN], ['moved', J_EPA_CHANGED]]) {
    assert.deepEqual(proof(USERS.admin, job), before[name], `CUTOVER: the ${name} job's customer proof is unchanged`);
  }
  const pre = kept(USERS.admin, J_PRE, P_A);
  assert.deepEqual([...vals(pre), pre.label_source, pre.has_time], [...LABEL_A, 'cutover', true], 'CUTOVER: matching EPA → cutover');
  const legacy = kept(USERS.admin, J_LEGACY, P_OLD);
  assert.deepEqual([legacy.epa_registration, legacy.not_recorded, ...vals(legacy), legacy.label_source],
    [null, true, null, null, true, true, null, null, 'Caution', 'cutover'], 'CUTOVER: a Not recorded row keeps NULL EPA, gets values and flags');
  const moved = kept(USERS.admin, J_EPA_CHANGED, P_MOVED);
  assert.deepEqual([moved.epa_registration, moved.rei_hours, moved.label_source], ['500-1', 16, 'cutover_epa_differs'],
    'CUTOVER: a product whose EPA changed since the spray is copied but marked');
  const gone = kept(USERS.admin, J_PRE, P_GONE);
  assert.deepEqual([gone.epa_registration, gone.rei_hours, gone.label_source, gone.has_time], ['600-1', null, null, false],
    'CUTOVER: a deleted product keeps its EPA row and no label values');
  console.log('[keep-label] CUTOVER: one-message apply; rows filled (cutover / cutover_epa_differs / none); proofs unchanged; re-apply refused');

  // ── Cases 1, 2: a spray after apply keeps the label; a correction leaves it alone ──
  psql(`SELECT public._job_epa_freeze('${J_NEW}');`);
  const fresh = kept(USERS.admin, J_NEW, P_A);
  assert.deepEqual([fresh.epa_registration, ...vals(fresh), fresh.label_source, fresh.has_time],
    ['100-1', ...LABEL_A, 'captured', true], 'a spray keeps the number and label values of the moment');
  assert.deepEqual(vals(kept(USERS.admin, J_NEW, P_B)), [4, 0, false, false, null, null, 'Caution'], 'kept NULLs stay NULL');
  correct(P_A, `epa_registration = '100-9', rei_hours = 48, phi_days = 30, max_label_rate = 1, max_label_rate_unit = 'qt', signal_word = 'Danger'`);
  correct(P_B, `max_label_rate = 5, max_label_rate_unit = 'pt'`);
  assert.deepEqual(vals(kept(USERS.admin, J_NEW, P_A)), LABEL_A, 'a correction leaves the kept values alone');
  assert.deepEqual(vals(kept(USERS.admin, J_PRE, P_A)), LABEL_A, 'and the cutover copy too');
  assert.deepEqual(vals(kept(USERS.admin, J_NEW, P_B)).slice(4, 6), [null, null], 'a kept NULL max pair is not filled by a later value');
  console.log('[keep-label] AFTER: a spray captures label A; correcting the product changes no kept value');

  // ── Case 1 through the real recording triggers: a spray record saved, and a job finished ──
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, created_by, applicator_id) VALUES
      ('${J_REAL}', 'KEEP-REAL', '${CUST}', 'scheduled', current_date, '${USERS.admin}', '${USERS.applicator}'),
      ('${J_FIN}', 'KEEP-FIN', '${CUST}', 'in_progress', current_date, '${USERS.admin}', '${USERS.applicator}');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${J_REAL}', '${FIELD}', 80, 0), ('${J_FIN}', '${FIELD}', 80, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied, sort_order) VALUES
      ('${J_REAL}', '${P_A}', 10, 'Gal', 1, 'pt', 0, true, 0), ('${J_FIN}', '${P_A}', 10, 'Gal', 1, 'pt', 0, true, 0);`);
  const sprayed = run(`INSERT INTO public.job_applied_records (job_id, application_date) VALUES ('${J_REAL}', current_date);`);
  assert.equal(sprayed.status, 0, `a spray record saves: ${out(sprayed)}`);
  const finished = run(`UPDATE public.jobs SET status = 'completed', completed_at = now() WHERE id = '${J_FIN}';`);
  assert.equal(finished.status, 0, `the job finishes: ${out(finished)}`);
  for (const job of [J_REAL, J_FIN]) {
    const k = kept(USERS.admin, job, P_A);
    assert.deepEqual([k.epa_registration, k.rei_hours, k.phi_days, k.max_label_rate, k.max_label_rate_unit, k.signal_word, k.label_source],
      ['100-9', 48, 30, '1', 'qt', 'Danger', 'captured'], `${job === J_REAL ? 'a saved spray record' : 'finishing the job'} keeps the label of that moment`);
  }
  console.log('[keep-label] AFTER: the spray-record and finish triggers keep the label of the moment');

  // ── Case 3: a product added to a sprayed job, through the real line trigger ──
  const added = run(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied, sort_order)
    VALUES ('${J_NEW}', '${P_LATE}', 5, 'Gal', 1, 'pt', 0, true, 2);`);
  assert.equal(added.status, 0, `adding a line to the sprayed job: ${out(added)}`);
  correct(P_LATE, `rei_hours = 72, phi_days = 60, signal_word = 'Danger'`);
  const late = kept(USERS.admin, J_NEW, P_LATE);
  assert.deepEqual([late.epa_registration, ...vals(late), late.label_source], ['300-1', 24, 14, false, false, '3', 'pt', 'Warning', 'captured'],
    'a late-added product keeps its add-time label');

  // ── Case 4: a product added to a legacy (Not recorded) job ──
  const legAdd = run(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied, sort_order)
    VALUES ('${J_LEGACY}', '${P_LEG2}', 5, 'Gal', 1, 'pt', 0, true, 1);`);
  assert.equal(legAdd.status, 0, `adding a line to the legacy job: ${out(legAdd)}`);
  const leg2 = kept(USERS.admin, J_LEGACY, P_LEG2);
  assert.deepEqual([leg2.epa_registration, leg2.not_recorded, leg2.rei_hours, leg2.signal_word, leg2.label_source],
    [null, true, 10, 'Danger', 'captured'], 'a product added to a Not recorded job keeps values and stays Not recorded');
  console.log('[keep-label] AFTER: late-added products keep add-time values; Not recorded stays Not recorded');

  // ── Case 5: the trigger's values win over anything an insert supplies ──
  psql(`INSERT INTO public.job_epa_sprayed (job_id) VALUES ('${J_NEXT}') ON CONFLICT DO NOTHING;
    INSERT INTO public.job_product_epa (job_id, product_id, epa_registration, not_recorded, rei_hours, signal_word, label_source, label_recorded_at)
    VALUES ('${J_NEXT}', '${P_B}', '200-1', false, 999, 'Forged', 'cutover', '2000-01-01') ON CONFLICT DO NOTHING;`);
  const nx = kept(USERS.admin, J_NEXT, P_B);
  assert.deepEqual([nx.rei_hours, nx.signal_word, nx.label_source, nx.max_label_rate], [4, 'Caution', 'captured', '5'],
    'supplied values and provenance are overwritten by the product read');
  // Once kept, kept: even the owner cannot change a kept value or its provenance.
  for (const set of [`rei_hours = 1`, `signal_word = 'Danger'`, `label_source = 'cutover'`, `max_label_rate_unit = 'qt'`]) {
    const r = run(`UPDATE public.job_product_epa SET ${set} WHERE job_id = '${J_NEXT}' AND product_id = '${P_B}';`);
    assert.match(out(r), /JOB_KEPT_LABEL_IS_FINAL/, `the owner cannot change a kept row: ${set}`);
  }
  assert.deepEqual(vals(kept(USERS.admin, J_NEXT, P_B)), [4, 0, false, false, '5', 'pt', 'Caution'], 'the kept row is untouched');
  // A row with no kept values (the deleted product's) may be filled, within the provenance and products rules.
  const badSource = run(`UPDATE public.job_product_epa SET label_source = 'guess', label_recorded_at = now() WHERE product_id = '${P_GONE}';`);
  assert.match(out(badSource), /job_product_epa_label_source_check/, 'provenance accepts only the three values');
  const halfSource = run(`UPDATE public.job_product_epa SET label_source = 'cutover' WHERE product_id = '${P_GONE}';`);
  assert.match(out(halfSource), /job_product_epa_label_source_when/, 'provenance and its time are set together');
  const badFlag = run(`UPDATE public.job_product_epa SET rei_hours = 12, rei_not_applicable = true WHERE product_id = '${P_GONE}';`);
  assert.match(out(badFlag), /job_product_epa_rei_not_applicable_blank/, 'a kept REI cannot also be "not applicable"');
  const badWord = run(`UPDATE public.job_product_epa SET signal_word = 'Caution!' WHERE product_id = '${P_GONE}';`);
  assert.match(out(badWord), /job_product_epa_signal_word_check/, 'the signal word keeps the products rule');
  console.log('[keep-label] AFTER: insert-supplied values are overwritten; kept rows are final; provenance and value rules hold');

  // ── Case 7 (after): still nothing visible changes once values are kept ──
  assert.equal(proof(USERS.admin, J_NEW).products.find((x) => x.product_name === '[PROVER] Herb A').rei_hours, 48,
    'PR A changes no reader: the proof still reads the product (readers move in PR B)');

  // ── Case 8: access ──
  for (const stmt of [
    `INSERT INTO public.job_product_epa (job_id, product_id) VALUES ('${J_OPEN}', '${P_A}');`,
    `UPDATE public.job_product_epa SET rei_hours = 1 WHERE job_id = '${J_NEW}';`,
    `DELETE FROM public.job_product_epa WHERE job_id = '${J_NEW}';`,
  ]) {
    const r = run(as(USERS.admin, stmt));
    assert.notEqual(r.status, 0, `an admin cannot write job_product_epa directly: ${stmt}`);
    assert.match(out(r), /permission denied/);
  }
  for (const who of ['applicator', 'rep']) {
    const k = kept(USERS[who], J_NEW, P_A);
    assert.deepEqual([k.rei_hours, k.label_source], [12, 'captured'], `the job's ${who} reads the kept values`);
  }
  const anon = run(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.job_product_epa; COMMIT;`);
  assert.notEqual(anon.status, 0, 'anon cannot read job_product_epa');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(scalar(`SELECT has_function_privilege('${role}', 'public._trg_job_product_epa_keep_label()', 'EXECUTE');`), 'f',
      `${role} cannot execute the trigger function`);
  }
  console.log('[keep-label] ACCESS: no app writes; applicator and rep read; anon nothing; trigger not executable');

  console.log('JOB_KEEPS_LABEL_VALUES_PROOF_PASS');
} finally {
  if (!KEEP) removeContainer();
}
