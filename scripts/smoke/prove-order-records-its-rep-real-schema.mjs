#!/usr/bin/env node
/**
 * Real-schema proof for 20270125173000_order_records_its_rep.sql (week 4 item 5, revised rule 19 Nov).
 *
 * Builds the production baseline plus every post-baseline migration EXCEPT the candidate (it will be restamped after
 * staging's newest, so it is applied last) in a network-disabled PostgreSQL container (scripts/smoke/undo-paths/harness.mjs),
 * seeds an admin, two sales reps, a driver, three customers and two priced products, then runs every smoke chain that
 * touches salesman_id twice:
 *   BEFORE  on the schema without the candidate;
 *   AFTER   inside one transaction that applies the candidate and is rolled back (the container is left as found).
 * It passes when the candidate's own smoke fails before and passes after, and every chain that passed before still
 * passes after (the 18 Nov run found 3 that didn't: save-quote-customer-row-version, bill-split-payers-read,
 * chem-sale-bill-split-invoices). It also checks the file refuses autocommit and a second apply.
 *
 * Run: node scripts/smoke/prove-order-records-its-rep-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a container this script built: UNDO_PATHS_CONTAINER=crx-undo-paths-<...> ORDER_REP_PROOF_REUSE=1
 * Prints ORDER_RECORDS_ITS_REP_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, replay, removeContainer, seedUsers, seed, USERS, ROOT, NAME, docker, psql, id } from './undo-paths/harness.mjs';

const CANDIDATE = '20270125173000_order_records_its_rep.sql';
const OWN_SMOKE = 'smoke-order-records-its-rep.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
// ORDER_REP_PROOF_CANDIDATE=<file>: run another version of the candidate (e.g. the 18 Nov one, to see it fail).
const candidate = lf(process.env.ORDER_REP_PROOF_CANDIDATE || path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reuse = process.env.ORDER_REP_PROOF_REUSE === '1';
if (reuse && !/^crx-undo-paths-/.test(process.env.UNDO_PATHS_CONTAINER || '')) {
  throw new Error('ORDER_REP_PROOF_REUSE needs UNDO_PATHS_CONTAINER naming a throwaway proof container (crx-undo-paths-*)');
}

const SMOKE_DIR = path.join(ROOT, 'scripts', 'smoke');
const specs = JSON.parse(readFileSync(path.join(SMOKE_DIR, 'smoke-specs.json'), 'utf8')).specs;
const chains = [...new Set(Object.values(specs).map((s) => s.chain).filter(Boolean))]
  .filter((c) => c === OWN_SMOKE || /salesman_id/.test(lf(path.join(SMOKE_DIR, c))))
  .sort();

const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const run = (sql) => docker(PSQL, { input: sql, allowFailure: true });
// PASS only when psql stopped on an error and that first ERROR line is the chain's own pass marker.
const outcome = (r) => {
  const m = /^(?:psql:[^\n]*?)?ERROR:\s+([^\n]*)/m.exec(`${r.stderr}\n${r.stdout}`);
  if (r.status !== 0 && m && m[1].startsWith('SMOKE_PASS_ROLLBACK')) return 'PASS';
  return `FAIL ${m ? m[1].slice(0, 400) : '(no error: the chain did not raise)'}`;
};
// Fixture ids and random suffixes differ run to run; anything else in a failure must be the same before and after.
const same = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>').replace(/\b[0-9a-f]{8}\b/g, '<hex>');
// The Bill Split chain fails on staging without this file in sections S to AL (S sends quantities under 0.01, which
// completion now refuses; AA bills a "bag" line on a Gal product); the rest of it must pass before and after.
const CHEM = 'smoke-chem-sale-bill-split-invoices.sql';
const CHEM_TRIM = `${CHEM} (without S..AL)`;
const chemTrim = () => {
  const t = lf(path.join(SMOKE_DIR, CHEM));
  const a = t.indexOf('  -- S: a delivery too small to share.'); const b = t.indexOf('  -- AM: only a draft switches');
  assert.ok(a > 0 && b > a, `${CHEM} no longer has the S and AM markers`);
  return t.slice(0, a) + t.slice(b);
};

const REP2 = id('a5');
const CUSTOMERS = [id('b1'), id('b2'), id('b3')];
const PRODUCTS = [[id('c1'), '999999-99981'], [id('c2'), '999999-99982']];

function seedAll() {
  if (docker([...PSQL, '-A', '-t'], { input: `SELECT count(*) FROM public.profiles WHERE id = '${USERS.admin}';` }).stdout.trim() === '0') seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${REP2}', 'orep-rep2@example.invalid', '{"full_name":"[OREP] Rep Two","role":"sales_rep"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;`);
  seed('orep', CUSTOMERS.map((c, i) => `INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${c}', '[OREP] Farm ${i + 1}', '[OREP]-${i + 1}');`).join('\n'));
  // Priced products, written with triggers off as the whole-item prover does (an unpriced insert is refused now).
  if (docker([...PSQL, '-A', '-t'], { input: `SELECT count(*) FROM public.products WHERE id = '${PRODUCTS[0][0]}';` }).stdout.trim() === '0') {
    psql(`SET session_replication_role = replica;
      INSERT INTO public.products (id, product_name, sku, epa_registration, product_form, inventory_unit, unit_size, rate_unit,
          container_unit, rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
        ${PRODUCTS.map(([p, epa], i) => `('${p}', '[OREP] product ${i + 1}', '[OREP]-P${i + 1}', '${epa}', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 20, 40, 40, 40, 1, true)`).join(', ')};
      INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES
        ${PRODUCTS.map(([p]) => `('${p}', 'Main Warehouse', 'Gal', 1000, 0, 0)`).join(', ')};
      SET session_replication_role = origin;`, { user: 'supabase_admin' });
  }
}

function runAll(withCandidate) {
  const out = {};
  for (const c of [...chains, CHEM_TRIM]) {
    const smoke = c === CHEM_TRIM ? chemTrim() : lf(path.join(SMOKE_DIR, c));
    out[c] = outcome(run(withCandidate ? `BEGIN;\n${candidate}\n${smoke}\nROLLBACK;\n` : smoke));
  }
  return out;
}

// --- A copy of the database (template) where the candidate is applied for real, for the backfill and the race ---
const DB = 'orep_proof';
const PDB = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', DB, '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const runDb = (sql) => docker(PDB, { input: sql, allowFailure: true });
const valDb = (sql) => { const r = docker([...PDB, '-A', '-t'], { input: sql }); return r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''; };
const asAdmin = `SELECT set_config('request.jwt.claims', '{"sub":"${USERS.admin}","role":"authenticated"}', true);
  SELECT set_config('request.jwt.claim.sub', '${USERS.admin}', true);`;
const tag = Date.now().toString(36);
// A plain one-customer sale with one line and a confirmed delivery of 10 (committed), as the admin.
const plainSale = (n, { salesman = null, quote = null, customer = CUSTOMERS[0] } = {}) => `
  INSERT INTO orders (id, order_number, customer_id, order_date, status, salesman_id, quote_id)
    VALUES ('${id(n)}', 'OREP-${tag}-${n}', '${customer}', CURRENT_DATE, 'confirmed', ${salesman ? `'${salesman}'` : 'NULL'}, ${quote ? `'${quote}'` : 'NULL'});
  SELECT set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (id, order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit, total_units_needed,
      total_price, quantity_delivered, quantity_remaining)
    VALUES ('${id(`${n}1`)}', '${id(n)}', '${PRODUCTS[0][0]}', '[OREP] line', 'Gal', 21, 20, 10, 210, 0, 10);
  SELECT set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by)
    VALUES ('${id(`${n}2`)}', 'OREP-${tag}-${n}', '${id(n)}', '${customer}', 'scheduled', CURRENT_DATE, '${USERS.admin}');
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
    VALUES ('${id(`${n}2`)}', '${id(`${n}1`)}', '${PRODUCTS[0][0]}', 10, 'Gal');
  SELECT confirm_delivery('${id(`${n}2`)}', '${USERS.admin}', 'orep-confirm-${tag}-${n}');`;
const complete = (n) => `SELECT complete_delivery('${id(`${n}2`)}', 'No proof — recorded by office', '${USERS.admin}', NULL, NULL, NULL,
    'orep-complete-${tag}-${n}', NULL, 'no_proof', 'Order rep proof');`;
const draftOf = (n) => `(SELECT i.id FROM invoices i WHERE i.order_id = '${id(n)}' AND i.status = 'draft' AND i.deleted_at IS NULL)`;
const commit = (label, sql) => { const r = runDb(`BEGIN;\n${asAdmin}\n${sql}\nCOMMIT;\n`); assert.equal(r.status, 0, `${label}: ${r.stderr}`); };

function backfill() {
  // Legacy rows written before the file, then the file applied for real: what the live apply will do.
  const Q = (n, createdBy, salesman = null, customer = CUSTOMERS[0]) => `INSERT INTO quotes (id, quote_number, customer_id, created_by, salesman_id)
    VALUES ('${id(n)}', 'OREP-Q-${tag}-${n}', '${customer}', '${createdBy}', ${salesman ? `'${salesman}'` : 'NULL'});`;
  commit('legacy quotes', `${Q('d1', USERS.rep)} ${Q('d3', USERS.rep)} ${Q('d4', USERS.rep)} ${Q('d5', USERS.rep, null, CUSTOMERS[1])} ${Q('d6', USERS.admin)}`);
  commit('legacy open sale', `${plainSale('e1', { quote: id('d1') })} ${complete('e1')}`);
  commit('legacy cancelled sale', `${plainSale('e3', { quote: id('d3') })} UPDATE orders SET status = 'cancelled' WHERE id = '${id('e3')}';`);
  commit('legacy billed sale', `${plainSale('e4', { quote: id('d4') })} ${complete('e4')}`);
  commit('legacy billed sale post', `SELECT post_invoice(${draftOf('e4')}, _invoice_post_version(${draftOf('e4')}), 'orep-post-${tag}');`);
  commit('legacy other-customer link', `${plainSale('e5', { quote: id('d5') })}`);
  commit('legacy over-draw', `INSERT INTO orders (id, order_number, quote_id, customer_id, order_date, status, salesman_id)
      VALUES ('${id('e6')}', 'OREP-B-${tag}', '${id('d6')}', '${CUSTOMERS[0]}', CURRENT_DATE, 'confirmed', '${USERS.rep}');
    INSERT INTO orders (id, order_number, customer_id, order_date, status, program_notes)
      VALUES ('${id('e7')}', 'OREP-X-${tag}', '${CUSTOMERS[0]}', CURRENT_DATE, 'confirmed',
              'Taken over booking OREP-Q-${tag}-d6 (booking order OREP-B-${tag})');`);
  const rep = (n) => valDb(`SELECT COALESCE(salesman_id::text, 'blank') FROM orders WHERE id = '${id(n)}';`);
  assert.deepEqual([rep('e1'), rep('e3'), rep('e4'), rep('e5'), rep('e7')], ['blank', 'blank', 'blank', 'blank', 'blank'], 'legacy rows as written');
  const applied = runDb(`BEGIN;\n${candidate}\nCOMMIT;\n`);
  assert.equal(applied.status, 0, `apply: ${applied.stderr}`);
  const draftRep = valDb(`SELECT COALESCE(salesman_id::text, 'blank') FROM invoices WHERE id = ${draftOf('e1')};`);
  // Checked after the race, so one run shows both.
  return () => {
    assert.deepEqual({ open: rep('e1'), draft: draftRep, cancelled: rep('e3'), billed: rep('e4'), otherCustomer: rep('e5'), overdraw: rep('e7') },
      { open: USERS.rep, draft: USERS.rep, cancelled: 'blank', billed: 'blank', otherCustomer: 'blank', overdraw: USERS.rep }, 'backfill');
    console.log('[order-rep] backfill: an open sale + its draft and an over-draw take the rep; cancelled, billed and other-customer links stay blank');
  };
}

// Two-session race (Sol HIGH, Taha 30 Nov): a rep change while a new draft is created and then saved.
function session(sql, delayMs) {
  return new Promise((resolve) => setTimeout(() => {
    const child = spawn('docker', PDB, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(sql);
  }, delayMs));
}
async function race() {
  commit('race sale', plainSale('f1', { salesman: USERS.rep }));
  // Test-only pause: the rep change waits 3 s right after it has locked the sale (its audit row), as a slow step would.
  commit('race pause', `CREATE FUNCTION public.orep_pause() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.description = 'Sales rep set' AND NEW.entity_id = '${id('f1')}' THEN PERFORM pg_sleep(3); END IF; RETURN NEW; END $$;
    CREATE TRIGGER orep_pause BEFORE INSERT ON public.financial_audit_log FOR EACH ROW EXECUTE FUNCTION public.orep_pause();`);
  const save = `SELECT save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
         'season', i.season, 'salesman_id', '${USERS.rep}', 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
         'header_notes', 'saved during a rep change', 'footer_notes', i.footer_notes) FROM invoices i WHERE i.id = ${draftOf('f1')}),
      (SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
         'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents,
         'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents, 'sort_order', it.sort_order, 'unit_size', it.unit_size,
         'notes', it.notes, 'charge_type', it.charge_type, 'vendor', it.vendor) ORDER BY it.sort_order)
         FROM invoice_items it WHERE it.invoice_id = ${draftOf('f1')}),
      'orep-race-save-${tag}');`;
  const [t1, t2, t3] = await Promise.all([
    // T1 drafts the sale's invoice and holds it uncommitted for 2 s (the rep change can't see it yet).
    session(`BEGIN;\n${asAdmin}\n${complete('f1')}\nSELECT pg_sleep(2);\nCOMMIT;\n`, 0),
    // T2 changes the sale's rep: its invoice scan misses T1's draft, it waits for the sale, then pauses holding it.
    session(`BEGIN;\n${asAdmin}\nSET LOCAL ROLE authenticated;\nSELECT set_order_salesman('${id('f1')}', '${REP2}', 'orep-race-set-${tag}');\nCOMMIT;\n`, 700),
    // T3 saves the new draft while T2 holds the sale: it holds the draft and waits for the sale.
    session(`BEGIN;\n${asAdmin}\n${save}\nCOMMIT;\n`, 3300),
  ]);
  commit('race pause off', 'DROP TRIGGER orep_pause ON public.financial_audit_log; DROP FUNCTION public.orep_pause();');
  const errors = [['draft', t1], ['rep change', t2], ['save', t3]].filter(([, r]) => r.code !== 0).map(([k, r]) => `${k}: ${r.out.trim()}`);
  assert.deepEqual(errors, [], 'no session may fail (a deadlock aborts one)');
  const final = { sale: valDb(`SELECT salesman_id FROM orders WHERE id = '${id('f1')}';`), draft: valDb(`SELECT salesman_id FROM invoices WHERE id = ${draftOf('f1')};`) };
  assert.deepEqual(final, { sale: REP2, draft: REP2 }, 'the saved draft must end on the new rep');
  console.log('[order-rep] race: draft + rep change + save of the new draft: no deadlock, sale and draft both on the new rep');
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    // Every later file too, as if the candidate were already restamped after them: mark it done, replay, unmark.
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
      VALUES ('${CANDIDATE.slice(0, 14)}', '${CANDIDATE.slice(0, -4)}', ARRAY[]::text[]);`);
    replay();
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${CANDIDATE.slice(0, -4)}';`);
  }
  assert.equal(docker([...PSQL, '-A', '-t'], { input: "SELECT to_regprocedure('public.set_order_salesman(uuid,uuid,text)') IS NULL;" }).stdout.trim(), 't',
    'the container must not have the candidate applied');
  seedAll();
  // The over-draw note the trigger reads is draw-down's own wording: pin it to the function that writes it.
  assert.equal(docker([...PSQL, '-A', '-t'], { input: `SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND prosrc LIKE '%''Taken over booking '' || v_quote.quote_number || '' (booking order '' || v_order_number || '')''%';` }).stdout.trim() !== '0', true,
    'draw-down no longer writes the over-draw note the trigger reads');
  console.log(`[order-rep] ${chains.length} chains touch salesman_id`);

  // The file refuses autocommit and a second apply (checked on the real file only).
  if (!process.env.ORDER_REP_PROOF_CANDIDATE) {
  const auto = run(candidate.replace(/^SET LOCAL lock_timeout[^\n]*\n/m, ''));
  assert.match(`${auto.stderr}`, /ORDER_REP_NOT_IN_TRANSACTION/, 'autocommit must be refused');
  assert.equal(docker([...PSQL, '-A', '-t'], { input: "SELECT to_regprocedure('public._quote_rep_20270125(uuid,uuid)') IS NULL;" }).stdout.trim(), 't',
    'a refused autocommit apply must leave nothing behind');
  // (the first apply's temp table goes at its commit; dropping it stands in for that here, the transaction is rolled back)
  const twice = run(`BEGIN;\n${candidate}\nDROP TABLE pg_temp.order_records_its_rep_tx;\n${candidate}\nROLLBACK;\n`);
  assert.match(`${twice.stderr}`, /ORDER_REP_PREFLIGHT: already applied/, 'a second apply must be refused');
  }

  // ORDER_REP_PROOF_ONLY_DB=1: only the backfill and the race (e.g. to see an older candidate deadlock).
  let summary = 'smoke chains skipped (ORDER_REP_PROOF_ONLY_DB)';
  if (process.env.ORDER_REP_PROOF_ONLY_DB !== '1') {
  const before = runAll(false);
  const after = runAll(true);
  const rows = [...chains, CHEM_TRIM].map((c) => [c, before[c], after[c]]);
  for (const [c, b, a] of rows) console.log(`${b === 'PASS' ? 'PASS' : 'FAIL'} -> ${a === 'PASS' ? 'PASS' : 'FAIL'}  ${c}${a === 'PASS' ? '' : `\n    after: ${a}`}${b === 'PASS' || b === a ? '' : `\n    before: ${b}`}`);
  assert.notEqual(before[OWN_SMOKE], 'PASS', 'the candidate smoke must fail without the candidate');
  assert.equal(after[OWN_SMOKE], 'PASS', `the candidate smoke must pass with it: ${after[OWN_SMOKE]}`);
  const regressed = rows.filter(([, b, a]) => same(b) !== same(a) && a !== 'PASS');
  assert.deepEqual(regressed.map(([c, b, a]) => `${c}: before ${b} / after ${a}`), [], 'every chain must pass, or fail exactly as it did before');
  assert.equal(before[CHEM_TRIM], 'PASS', `${CHEM_TRIM} must pass without the candidate: ${before[CHEM_TRIM]}`);
  summary = `after: ${rows.filter(([, , x]) => x === 'PASS').length}/${rows.length} pass; before: ${rows.filter(([, x]) => x === 'PASS').length}/${rows.length}; every other chain fails exactly as before`;
  }

  // The file applied for real on a copy of this database: the backfill, then the two-session race.
  // A template copy needs no other session on the source: stop this throwaway container's pg_cron and pg_net workers
  // first (CREATE DATABASE waits a few seconds for them to go; they start again on their own).
  psql(`DROP DATABASE IF EXISTS ${DB};
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postgres' AND pid <> pg_backend_pid();
    CREATE DATABASE ${DB} TEMPLATE postgres OWNER postgres;`, { user: 'supabase_admin' });
  try {
    const checkBackfill = backfill();
    let raceError = null;
    try { await race(); } catch (e) { raceError = e; console.log(`[order-rep] RACE FAILED: ${e.message}`); }
    try { checkBackfill(); } catch (e) { console.log(`[order-rep] BACKFILL FAILED: ${e.message}`); throw raceError ?? e; }
    if (raceError) throw raceError;
  } finally {
    psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE);`, { user: 'supabase_admin', allowFailure: true });
  }
  console.log(`[order-rep] ${summary}`);
  console.log('ORDER_RECORDS_ITS_REP_PROOF_PASS');
} finally {
  if (!reuse && process.env.ORDER_REP_PROOF_KEEP !== '1') removeContainer();
  else console.log(`[order-rep] container kept: ${NAME}`);
}
