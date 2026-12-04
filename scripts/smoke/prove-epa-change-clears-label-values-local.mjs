#!/usr/bin/env node
// Run with Docker: node scripts/smoke/prove-epa-change-clears-label-values-local.mjs
// Builds a disposable crx-screen- database from the checked-in baseline and migrations,
// applies the candidate, and removes the database and all fixtures on exit.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const localUrl = (value) => URL.canParse(value) && localHosts.has(new URL(value).hostname);
for (const key of ['PGHOST', 'PGHOSTADDR', 'LOCAL_DB_HOST']) {
  if (process.env[key] && !localHosts.has(process.env[key])) throw new Error(`Refusing non-local ${key}.`);
}
for (const key of ['SUPABASE_URL', 'LOCAL_SUPABASE_URL', 'VITE_SUPABASE_URL', 'DATABASE_URL', 'LOCAL_DATABASE_URL']) {
  if (process.env[key] && !localUrl(process.env[key])) {
    throw new Error(`Refusing non-local ${key}.`);
  }
}
function localDocker(endpoint) {
  return /^unix:\/\/\//.test(endpoint) || /^npipe:\/\/\/\/\.\/pipe\//i.test(endpoint)
    || (endpoint.startsWith('tcp://') && localUrl(endpoint));
}
if (process.env.DOCKER_HOST && !localDocker(process.env.DOCKER_HOST)) {
  throw new Error('Refusing non-local DOCKER_HOST.');
}

for (const name of [process.env.LOCAL_DB_CONTAINER, process.env.UNDO_PATHS_CONTAINER]) {
  if (name && !/^crx-screen-[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) {
    throw new Error('Refusing a Docker container name without the crx-screen- prefix.');
  }
}
process.env.UNDO_PATHS_CONTAINER = process.env.LOCAL_DB_CONTAINER || process.env.UNDO_PATHS_CONTAINER
  || `crx-screen-epa-${process.pid}-${Date.now().toString(36)}`;

const { buildContainer, removeContainer, seedUsers, claims, psql, scalar, docker, USERS, id, NAME, ROOT } =
  await import('./undo-paths/harness.mjs');
const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).stdout.trim();
if (!localDocker(endpoint)) throw new Error('Refusing a non-local Docker context.');

const migrationDir = path.join(ROOT, 'supabase', 'migrations');
const candidates = readdirSync(migrationDir).filter((file) => /^\d{14}_epa_change_clears_label_values\.sql$/.test(file));
assert.equal(candidates.length, 1, 'Expected one EPA label-values candidate migration.');
const [candidate] = candidates;
const A = '524-475';
const B = '100-497-37686';
const legacyA = '524 - 475';
const parent = id('e208');
const message = /save the new EPA number first, then review a fresh draft from that label/;
const stored = { rei_hours: 12, phi_days: 7, max_label_rate: 2, max_label_rate_unit: 'pt',
  rei_not_applicable: false, phi_not_applicable: false, signal_word: 'Caution' };
const empty = { rei_hours: null, phi_days: null, max_label_rate: null, max_label_rate_unit: null,
  rei_not_applicable: false, phi_not_applicable: false, signal_word: null };

function as(uid, sql) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${claims(uid)}\nSET LOCAL ROLE authenticated;\n${sql}\nCOMMIT;`, allowFailure: true });
}
const output = (result) => `${result.stdout}\n${result.stderr}`;
const lastLine = (result) => result.stdout.trim().split(/\r?\n/).at(-1);
function admin(sql) {
  const result = as(USERS.admin, sql);
  assert.equal(result.status, 0, output(result));
  return lastLine(result);
}
function refused(uid, sql, expected = message) {
  const result = as(uid, sql);
  assert.notEqual(result.status, 0, 'Expected the request to raise.');
  assert.match(output(result), expected);
}
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value) => `${literal(JSON.stringify(value))}::jsonb`;
const productState = (product) => scalar(`SELECT to_jsonb(p) FROM public.products p WHERE id = '${product}';`);
const draftState = (draft) => scalar(`SELECT to_jsonb(d) FROM public.product_label_drafts d WHERE id = '${draft}';`);
const historyCount = (product) => scalar(`SELECT count(*) FROM public.product_change_history WHERE product_id = '${product}';`);
const receipts = (key) => scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = ${literal(key)};`);
const coverage = () => JSON.parse(admin('SELECT public.get_label_coverage_report();'));

function checkProduct(product, epa, values) {
  const row = JSON.parse(productState(product));
  assert.equal(row.epa_registration, epa);
  assert.deepEqual(Object.fromEntries(Object.keys(stored).map((field) => [field, row[field]])), values);
}
function update(product, assignments) {
  assert.equal(admin(`UPDATE public.products SET ${assignments} WHERE id = '${product}' RETURNING id;`), product);
}
function rowFor(product, changes) {
  const fingerprint = admin(`SELECT r->>'setup_fingerprint'
    FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
    WHERE r->>'product_id' = '${product}';`);
  assert.match(fingerprint, /^[0-9a-f]{32}$/);
  return { product_id: product, setup_fingerprint: fingerprint, changes };
}
const workbook = (rows, key) => `SELECT public.apply_product_setup(${json(rows)}, '${USERS.admin}', ${literal(key)});`;
const createDraft = (product, epa, rei, key) => admin(`SELECT public.create_label_draft(p_product_id => '${product}',
  p_epa_registration => ${epa === null ? 'NULL' : literal(epa)}, p_rei_hours => ${rei ?? 'NULL'},
  p_idempotency_key => ${literal(key)});`);
const commit = (draft, key, decision = 'accepted', edited = '', forceOverwrite = true) => `SELECT public.commit_label_draft(
  p_draft_id => '${draft}', p_decision => '${decision}', p_force_overwrite => ${forceOverwrite},
  p_idempotency_key => ${literal(key)}${edited});`;

function checkReportHistory(product, blankProduct) {
  const customer = id('e209');
  const completed = id('e210');
  const scheduled = id('e211');
  psql(`BEGIN;
    ${claims(USERS.admin)}
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[EPA PROOF] Farm');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, created_by) VALUES
      ('${completed}', 'EPA-PROOF-COMPLETED', '${customer}', 'completed', current_date, '${USERS.admin}'),
      ('${scheduled}', 'EPA-PROOF-SCHEDULED', '${customer}', 'scheduled', current_date, '${USERS.admin}');
    INSERT INTO public.job_chemicals
      (job_id, product_id, quantity, unit, price_per_unit_cents, customer_supplied, sort_order, rei_hours, phi_days)
    VALUES ('${completed}', '${product}', 0, 'Gal', 0, true, 0, NULL, NULL),
           ('${completed}', '${product}', 0, 'Gal', 0, true, 1, 0, 3),
           ('${completed}', '${product}', 0, 'Gal', 0, true, 2, 8, NULL),
           ('${completed}', '${blankProduct}', 0, 'Gal', 0, true, 3, NULL, NULL),
           ('${scheduled}', '${product}', 0, 'Gal', 0, true, 0, NULL, NULL);
    COMMIT;`);
  assert.equal(scalar(`SELECT count(*) FROM public.job_epa_sprayed WHERE job_id = '${completed}';`), '1');
  assert.equal(scalar(`SELECT count(*) FROM public.job_epa_sprayed WHERE job_id = '${scheduled}';`), '0');
  assert.equal(admin(`SELECT epa_registration FROM public.job_product_epa
    WHERE job_id = '${completed}' AND product_id = '${product}' AND NOT not_recorded;`), legacyA);
  assert.equal(admin(`SELECT count(*) FROM public.job_product_epa WHERE job_id = '${scheduled}';`), '0');

  // Mirror the report's one first change per kept product, then apply line overrides independently.
  const epaKey = (column) => `NULLIF(upper(regexp_replace(COALESCE(${column}, ''), '\\s', '', 'g')), '')`;
  const lines = (job, pid = product) => JSON.parse(admin(`SELECT jsonb_agg(
      jsonb_build_object('overrideRei', c.rei_hours, 'overridePhi', c.phi_days,
                         'labelRei', CASE WHEN h.id IS NOT NULL THEN h.rei_hours ELSE p.rei_hours END,
                         'labelPhi', CASE WHEN h.id IS NOT NULL THEN h.phi_days ELSE p.phi_days END,
                         'signalWord', CASE WHEN h.id IS NOT NULL THEN h.signal_word ELSE p.signal_word END) ORDER BY c.sort_order)
    FROM public.job_chemicals c JOIN public.products p ON p.id = c.product_id
    LEFT JOIN public.job_product_epa k ON k.job_id = c.job_id AND k.product_id = c.product_id AND NOT k.not_recorded
    LEFT JOIN LATERAL (
      SELECT id, epa_registration, rei_hours, phi_days, signal_word FROM public.product_label_value_history
      WHERE product_id = k.product_id AND recorded_at > k.recorded_at ORDER BY recorded_at, id LIMIT 1
    ) h ON ${epaKey('h.epa_registration')} IS NOT DISTINCT FROM ${epaKey('k.epa_registration')}
    WHERE c.job_id = '${job}' AND c.product_id = '${pid}';`));
  const report = (rows) => rows.map((c) => [c.overrideRei ?? c.labelRei ?? null, c.overridePhi ?? c.labelPhi ?? null]);
  const overrides = (rows) => rows.map((c) => [c.overrideRei, c.overridePhi]);
  const historyRows = (uid) => as(uid, `SELECT COALESCE(jsonb_agg(jsonb_build_array(epa_registration, rei_hours, phi_days)
    ORDER BY recorded_at, id), '[]'::jsonb) FROM public.product_label_value_history WHERE product_id = '${product}';`);
  const proofSql = `SELECT public.get_job_proof_data('${completed}', '${customer}');`;
  const proofValues = () => JSON.parse(admin(proofSql)).products.map((p) => [p.rei_hours, p.phi_days, p.signal_word]);
  const before = lines(completed);
  assert.deepEqual(overrides(before), [[null, null], [0, 3], [8, null]]);
  assert.deepEqual(report(before), [[12, 7], [0, 3], [8, 7]]);

  update(product, `epa_registration = '${A}'`);
  checkProduct(product, A, stored);
  const spellingHistory = historyRows(USERS.admin);
  assert.equal(spellingHistory.status, 0, output(spellingHistory));
  assert.deepEqual(JSON.parse(lastLine(spellingHistory)), []);

  update(product, `epa_registration = '${B}'`);
  checkProduct(product, B, empty);
  assert.deepEqual(report(lines(completed)), report(before), 'legacy spelling still matches the first real change');
  assert.deepEqual(report(lines(scheduled)), [[null, null]]);
  assert.deepEqual(overrides(lines(scheduled)), [[null, null]]);

  update(product, "rei_hours = 24, phi_days = 14, signal_word = 'Warning'");
  update(blankProduct, `epa_registration = '${B}'`);
  update(blankProduct, "rei_hours = 24, phi_days = 14, signal_word = 'Warning'");
  assert.deepEqual(report(lines(completed, blankProduct)), [[null, null]], 'blank A intervals stay blank after B is filled');
  assert.equal(lines(completed, blankProduct)[0].signalWord, 'Caution');
  const expectedProof = [[12, 7, 'Caution'], [0, 3, 'Caution'], [8, 7, 'Caution'], [null, null, 'Caution']];
  assert.deepEqual(proofValues(), expectedProof);
  refused(USERS.applicator, proofSql, /INSUFFICIENT_ROLE/);
  refused(USERS.rep, `SELECT * FROM public._job_product_label_at_spray('${completed}', '${product}');`, /permission denied for function/);
  update(blankProduct, "epa_registration = '1-2', rei_hours = 48, phi_days = 21, signal_word = 'Danger'");
  assert.deepEqual(proofValues(), expectedProof, 'the first change remains authoritative after B changes again');
  update(product, `epa_registration = '${A}'`);
  update(product, 'rei_hours = 48, phi_days = 21');
  assert.deepEqual(report(lines(completed)), report(before), 'A -> B -> A uses the first A intervals');
  assert.deepEqual(report(lines(scheduled)), [[48, 21]], 'unsprayed report uses the current product');
  update(product, `epa_registration = '${B}'`);
  assert.deepEqual(report(lines(completed)), report(before), 'a later matching A row cannot replace the first A row');
  assert.deepEqual(overrides(lines(completed)), overrides(before));

  const repHistory = historyRows(USERS.rep);
  assert.equal(repHistory.status, 0, output(repHistory));
  assert.deepEqual(JSON.parse(lastLine(repHistory)), [[A, 12, 7], [B, 24, 14], [A, 48, 21]]);
  const insert = `INSERT INTO public.product_label_value_history (product_id, rei_hours) VALUES ('${product}', 99);`;
  const denied = /permission denied for table product_label_value_history/i;
  refused(USERS.rep, insert, denied);
  refused(USERS.rep, `UPDATE public.product_label_value_history SET rei_hours = 99 WHERE product_id = '${product}';`, denied);
  refused(USERS.rep, `DELETE FROM public.product_label_value_history WHERE product_id = '${product}';`, denied);
  refused(USERS.admin, insert, denied);
  assert.equal(lastLine(historyRows(USERS.rep)), lastLine(repHistory));
  psql(`BEGIN; ${claims(USERS.admin)} UPDATE public.profiles SET is_active = false WHERE id = '${USERS.rep}'; COMMIT;`);
  const inactiveHistory = historyRows(USERS.rep);
  assert.equal(inactiveHistory.status, 0, output(inactiveHistory));
  assert.deepEqual(JSON.parse(lastLine(inactiveHistory)), []);
  refused(USERS.rep, proofSql, /INSUFFICIENT_ROLE/);
}

function checkLabelHistory(product, before, expected) {
  const changes = JSON.parse(scalar(`SELECT jsonb_agg(
      jsonb_build_array(field_name, old_value, new_value, changed_by) ORDER BY field_name)
    FROM (SELECT field_name, old_value, new_value, changed_by
          FROM public.product_change_history WHERE product_id = '${product}'
          ORDER BY id OFFSET ${before}) AS changes;`));
  assert.deepEqual(changes, expected.map((change) => [...change, USERS.admin]));
}

function checkDraftRefusal(product, draft, key, sql = commit(draft, key), expected = message) {
  const before = [draftState(draft), productState(product), historyCount(product)];
  assert.equal(JSON.parse(before[0]).status, 'pending');
  refused(USERS.admin, sql, expected);
  assert.deepEqual([draftState(draft), productState(product), historyCount(product)], before);
  assert.equal(receipts(key), '0');
}

try {
  buildContainer({ stopBefore: candidate });
  const sql = readFileSync(path.join(migrationDir, candidate), 'utf8').replaceAll('\r\n', '\n');
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/epa-label-values.sql'], { input: sql });
  const apply = (singleTransaction) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres',
    '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...(singleTransaction ? ['-1'] : []), '-f', '/tmp/epa-label-values.sql'],
  { allowFailure: true });
  const outside = apply(false);
  assert.notEqual(outside.status, 0);
  assert.match(output(outside), /EPA_LABEL_VALUES_NOT_IN_TRANSACTION/);
  const applied = apply(true);
  assert.equal(applied.status, 0, output(applied));
  const repeated = apply(true);
  assert.notEqual(repeated.status, 0);
  assert.match(output(repeated), /EPA_LABEL_VALUES_PREFLIGHT/);

  seedUsers();
  assert.equal(admin('SELECT public.is_admin();'), 't');
  const rep = as(USERS.rep, 'SELECT public.is_admin();');
  assert.equal(rep.status, 0, output(rep));
  assert.equal(lastLine(rep), 'f');
  const productIds = JSON.parse(admin(`WITH inserted AS (INSERT INTO public.products (
      product_name, sku, product_form, inventory_unit, category, epa_registration,
      is_active, rei_hours, phi_days, max_label_rate, max_label_rate_unit, rei_not_applicable, phi_not_applicable, signal_word
    ) VALUES ${[A, A, A, A, A, A, B, A, A, A].map((epa, index) => {
      const intervals = index === 1 || index === 9 ? "NULL, NULL, 2, 'pt', true, true" : "12, 7, 2, 'pt', false, false";
      return `('[EPA PROOF] Product ${index}', 'EPA-PROOF-${index}', 'liquid', 'Gal', 'Herbicide',
        '${epa}', true, ${intervals}, 'Caution')`;
    }).join(', ')} RETURNING id, sku) SELECT jsonb_agg(id ORDER BY sku) FROM inserted;`));
  assert.equal(productIds.length, 10);
  const [direct, flags, spelling, setup, draftProduct, changedSize, sameSize, detail, history, blankHistory] = productIds;
  const storedFlags = { ...stored, rei_hours: null, phi_days: null, rei_not_applicable: true, phi_not_applicable: true };
  checkProduct(direct, A, stored);
  checkProduct(flags, A, storedFlags);

  const repBefore = productState(direct);
  const deniedUpdate = as(USERS.rep, `WITH changed AS (
    UPDATE public.products SET epa_registration = '${B}' WHERE id = '${direct}' RETURNING id
  ) SELECT count(*) FROM changed;`);
  if (deniedUpdate.status === 0) assert.equal(lastLine(deniedUpdate), '0');
  else assert.match(output(deniedUpdate), /permission denied|row-level security/i);
  assert.equal(productState(direct), repBefore);

  const beforeCoverage = coverage();
  update(direct, `epa_registration = '${B}'`);
  checkProduct(direct, B, empty);
  const afterCoverage = coverage();
  for (const field of ['rei_hours', 'phi_days', 'max_label_rate', 'signal_word']) {
    assert.equal(afterCoverage[field], beforeCoverage[field] - 1, `${field} loses one covered product`);
  }
  assert.equal(afterCoverage.total_active_products, beforeCoverage.total_active_products);

  update(flags, `epa_registration = '${B}', rei_hours = 99, signal_word = 'Warning'`);
  checkProduct(flags, B, { ...empty, rei_hours: 99, signal_word: 'Warning' });
  assert.deepEqual(JSON.parse(admin(`SELECT jsonb_agg(jsonb_build_array(epa_registration, rei_hours, phi_days,
    rei_not_applicable, phi_not_applicable, signal_word)) FROM public.product_label_value_history WHERE product_id = '${flags}';`)),
  [[A, null, null, true, true, 'Caution']]);
  update(detail, `epa_registration = '${B}', rei_hours = 24`);
  checkProduct(detail, B, { ...empty, rei_hours: 24 });
  update(detail, `epa_registration = '${A}', phi_not_applicable = true, max_label_rate = 3, max_label_rate_unit = 'qt'`);
  checkProduct(detail, A, { ...empty, phi_not_applicable: true, max_label_rate: 3, max_label_rate_unit: 'qt' });
  update(detail, `epa_registration = '${B}', max_label_rate = 4`);
  checkProduct(detail, B, { ...empty, max_label_rate: 4, max_label_rate_unit: 'qt' });
  update(detail, `epa_registration = '${A}', max_label_rate_unit = 'pt'`);
  checkProduct(detail, A, { ...empty, max_label_rate: 4, max_label_rate_unit: 'pt' });
  update(detail, `epa_registration = '${B}'`);
  checkProduct(detail, B, empty);
  const historyClears = JSON.parse(scalar(`SELECT jsonb_object_agg(field_name, old_value)
    FROM public.product_change_history
    WHERE product_id = '${direct}' AND change_type = 'updated' AND changed_by = '${USERS.admin}' AND new_value IS NULL;`));
  assert.deepEqual(historyClears, { rei_hours: '12', phi_days: '7', max_label_rate: '2', max_label_rate_unit: 'pt', signal_word: 'Caution' });
  assert.equal(scalar(`SELECT count(*) FROM public.product_change_history WHERE product_id = '${flags}'
    AND changed_by = '${USERS.admin}' AND field_name IN ('rei_not_applicable', 'phi_not_applicable')
    AND old_value = 'true' AND new_value = 'false';`), '2');

  // Seed legacy formatting. The actual spelling correction is a normal admin save.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.products SET epa_registration = ' ${legacyA} ' WHERE id IN ('${spelling}', '${history}'); COMMIT;`);
  update(spelling, `epa_registration = '${A}'`);
  checkProduct(spelling, A, stored);
  assert.equal(admin(`SELECT count(*) FROM public.product_label_value_history WHERE product_id = '${spelling}';`), '0');
  update(spelling, 'epa_registration = NULL');
  checkProduct(spelling, null, empty);
  console.log('[EPA] Admin direct edits, sales-rep denial, insert, coverage and product history passed.');

  // Seed a legacy member already on B. The correction itself goes through the public RPC.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.product_parents
      (id, name, product_form, category, generic_epa_registration, created_by, updated_by)
    VALUES ('${parent}', '[EPA PROOF] Parent', 'liquid', 'Herbicide', '${A}', '${USERS.admin}', '${USERS.admin}');
    INSERT INTO public.product_parent_members (product_id, parent_id, size_role, added_by) VALUES
      ('${changedSize}', '${parent}', 'package', '${USERS.admin}'),
      ('${sameSize}', '${parent}', 'bulk', '${USERS.admin}');
    COMMIT;`);
  const version = scalar(`SELECT parent_version FROM public.product_parents WHERE id = '${parent}';`);
  const parentReceipt = JSON.parse(admin(`SELECT public.correct_product_parent_identity('${parent}', ${version},
    ${json({ generic_epa_registration: B })}, 'incorrect EPA on parent', 'synthetic product label', 'epa-proof-parent');`));
  assert.equal(parentReceipt.sizes.length, 2);
  checkProduct(changedSize, B, empty);
  checkProduct(sameSize, B, stored);
  console.log('[EPA] Parent correction cleared the changed member and kept the other member’s label values.');

  const setupBefore = [productState(setup), historyCount(setup), productState(direct), historyCount(direct)];
  const goodRow = rowFor(direct, { notes: 'Would be saved only if the full batch succeeded.' });
  refused(USERS.rep, `SELECT public.apply_product_setup(${json([goodRow])}, '${USERS.rep}', 'epa-proof-workbook-rep');`,
    /ADMIN_REQUIRED/);
  for (const [field, value] of Object.entries({ ...stored, rei_not_applicable: true, phi_not_applicable: true })) {
    const key = `epa-proof-workbook-${field}`;
    const badRow = rowFor(setup, { epa_registration: B, [field]: value });
    const expected = field.endsWith('_not_applicable')
      ? /PRODUCT_SETUP_ROW_SHAPE_INVALID/
      : /PRODUCT_SETUP_ROW_REFUSED: \[EPA PROOF\] Product 3: save the new EPA number first, then review a fresh draft from that label/;
    refused(USERS.admin, workbook([goodRow, badRow], key), expected);
    assert.deepEqual([productState(setup), historyCount(setup), productState(direct), historyCount(direct)], setupBefore);
    assert.equal(receipts(key), '0');
  }
  const setupOnly = workbook([rowFor(setup, { epa_registration: B })], 'epa-proof-workbook-only');
  assert.equal(JSON.parse(admin(setupOnly)).changed_count, 1);
  checkProduct(setup, B, empty);
  const setupSame = workbook([rowFor(setup, { epa_registration: B, rei_hours: 24 })], 'epa-proof-workbook-same');
  assert.equal(JSON.parse(admin(setupSame)).changed_count, 1);
  checkProduct(setup, B, { ...empty, rei_hours: 24 });
  update(setup, "max_label_rate = 2, max_label_rate_unit = 'pt'");
  const setupBlank = workbook([rowFor(setup, { epa_registration: A, rei_hours: null, max_label_rate: null, max_label_rate_unit: null })],
    'epa-proof-workbook-blank');
  assert.equal(JSON.parse(admin(setupBlank)).changed_count, 1);
  checkProduct(setup, A, empty);
  console.log('[EPA] Workbook EPA-only, same-EPA and blank saves, mixed-label refusals and flag shape checks passed.');

  const stale = createDraft(draftProduct, null, 24, 'epa-proof-create-stale');
  assert.equal(scalar(`SELECT product_epa_registration FROM public.label_draft_targets WHERE draft_id = '${stale}';`), A);
  update(draftProduct, `epa_registration = '${B}'`);
  checkDraftRefusal(draftProduct, stale, 'epa-proof-stale');
  checkDraftRefusal(draftProduct, stale, 'epa-proof-stale');
  checkDraftRefusal(draftProduct, stale, 'epa-proof-edited-stale',
    commit(stale, 'epa-proof-edited-stale', 'edited', `, p_epa_registration => '${B}', p_rei_hours => 24`));

  update(draftProduct, `epa_registration = '${A}'`);
  checkProduct(draftProduct, A, empty);
  const manualDifferentEpa = createDraft(draftProduct, null, null, 'epa-proof-create-manual-different-epa');
  assert.equal(scalar(`SELECT product_epa_registration FROM public.label_draft_targets WHERE draft_id = '${manualDifferentEpa}';`), A);
  const skippedEpaKey = 'epa-proof-manual-skipped-epa';
  checkDraftRefusal(draftProduct, manualDifferentEpa, skippedEpaKey,
    commit(manualDifferentEpa, skippedEpaKey, 'edited', `, p_epa_registration => '${B}', p_rei_hours => 12`, false));
  update(draftProduct, "rei_hours = 12, phi_days = 7, max_label_rate = 2, max_label_rate_unit = 'pt', signal_word = 'Caution'");
  const mixed = createDraft(draftProduct, B, 24, 'epa-proof-create-mixed');
  checkDraftRefusal(draftProduct, mixed, 'epa-proof-mixed');
  const only = createDraft(draftProduct, B, null, 'epa-proof-create-only');
  const onlyCommit = commit(only, 'epa-proof-draft-only');
  refused(USERS.rep, onlyCommit, /PERMISSION_DENIED: admin role required/);
  const beforeOnly = historyCount(draftProduct);
  const receipt = JSON.parse(admin(onlyCommit));
  assert.deepEqual(receipt.applied, ['epa_registration']);
  assert.equal(JSON.parse(draftState(only)).status, 'accepted');
  checkProduct(draftProduct, B, empty);
  assert.deepEqual(JSON.parse(admin(onlyCommit)), receipt);
  checkLabelHistory(draftProduct, beforeOnly, [
    ['epa_registration', A, B],
    ['max_label_rate', '2', null],
    ['max_label_rate_unit', 'pt', null],
    ['phi_days', '7', null],
    ['rei_hours', '12', null],
    ['signal_word', 'Caution', null],
  ]);

  const fresh = createDraft(draftProduct, null, 24, 'epa-proof-create-fresh');
  const beforeFresh = historyCount(draftProduct);
  assert.deepEqual(JSON.parse(admin(commit(fresh, 'epa-proof-fresh'))).applied, ['rei_hours']);
  checkProduct(draftProduct, B, { ...empty, rei_hours: 24 });
  checkLabelHistory(draftProduct, beforeFresh, [['rei_hours', null, '24']]);

  const sameEpa = createDraft(draftProduct, B, 36, 'epa-proof-create-same');
  const beforeSame = historyCount(draftProduct);
  assert.deepEqual(JSON.parse(admin(commit(sameEpa, 'epa-proof-same'))).applied, ['rei_hours', 'epa_registration']);
  assert.equal(JSON.parse(draftState(sameEpa)).status, 'accepted');
  checkProduct(draftProduct, B, { ...empty, rei_hours: 36 });
  checkLabelHistory(draftProduct, beforeSame, [['rei_hours', '24', '36']]);

  update(draftProduct, 'epa_registration = NULL');
  const unidentified = createDraft(draftProduct, null, 24, 'epa-proof-create-unidentified');
  checkDraftRefusal(draftProduct, unidentified, 'epa-proof-unidentified');
  const valueLess = createDraft(draftProduct, null, null, 'epa-proof-create-value-less');
  checkDraftRefusal(draftProduct, valueLess, 'epa-proof-value-less', commit(valueLess, 'epa-proof-value-less'),
    /NO_VALUES_TO_APPLY: accepted decision has no values to write/);

  // With no stored EPA, a non-forced commit would apply the proposed EPA and skip the filled REI.
  update(draftProduct, 'rei_hours = 12');
  checkProduct(draftProduct, null, { ...empty, rei_hours: 12 });
  const skipped = createDraft(draftProduct, B, 24, 'epa-proof-create-skipped');
  const skippedKey = 'epa-proof-skipped';
  checkDraftRefusal(draftProduct, skipped, skippedKey, commit(skipped, skippedKey, 'accepted', '', false));
  const manual = createDraft(draftProduct, null, null, 'epa-proof-create-manual');
  const firstEpa = commit(manual, 'epa-proof-first-epa', 'edited', `, p_epa_registration => '${B}'`, false);
  assert.deepEqual(JSON.parse(admin(firstEpa)).applied, ['epa_registration']);
  assert.equal(JSON.parse(draftState(manual)).status, 'edited');
  checkProduct(draftProduct, B, empty);
  console.log('[EPA] Label Review stale, mixed, skipped, EPA-only, first EPA, fresh, same-EPA, unidentified, empty, replay and admin history cases passed.');

  checkReportHistory(history, blankHistory);
  console.log('[EPA] Completed report and customer proof across EPA corrections, blank intervals, overrides, unsprayed reports, spelling changes and history grants passed.');
} finally {
  removeContainer();
}
console.log('EPA_CHANGE_CLEARS_LABEL_VALUES_PROOF_PASS');
