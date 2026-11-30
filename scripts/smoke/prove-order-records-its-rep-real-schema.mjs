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
const outcome = (r) => {
  const text = `${r.stderr}\n${r.stdout}`;
  if (/SMOKE_PASS_ROLLBACK/.test(text)) return 'PASS';
  const m = /ERROR:\s+([^\n]*)/.exec(text);
  return `FAIL ${m ? m[1].slice(0, 400) : '(no error: the chain did not raise)'}`;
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
  for (const c of chains) {
    const smoke = lf(path.join(SMOKE_DIR, c));
    out[c] = outcome(run(withCandidate ? `BEGIN;\n${candidate}\n${smoke}\nROLLBACK;\n` : smoke));
  }
  return out;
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
  seedAll();
  assert.equal(docker([...PSQL, '-A', '-t'], { input: "SELECT to_regprocedure('public.set_order_salesman(uuid,uuid,text)') IS NULL;" }).stdout.trim(), 't',
    'the container must not have the candidate applied');
  console.log(`[order-rep] ${chains.length} chains touch salesman_id`);

  // The file refuses autocommit and a second apply (checked on the real file only).
  if (!process.env.ORDER_REP_PROOF_CANDIDATE) {
  const auto = run(candidate.replace(/^SET LOCAL lock_timeout[^\n]*\n/m, ''));
  assert.match(`${auto.stderr}`, /ORDER_REP_NOT_IN_TRANSACTION/, 'autocommit must be refused');
  assert.equal(docker([...PSQL, '-A', '-t'], { input: "SELECT to_regprocedure('public._quote_rep_20270125(uuid)') IS NULL;" }).stdout.trim(), 't',
    'a refused autocommit apply must leave nothing behind');
  // (the first apply's temp table goes at its commit; dropping it stands in for that here, the transaction is rolled back)
  const twice = run(`BEGIN;\n${candidate}\nDROP TABLE pg_temp.order_records_its_rep_tx;\n${candidate}\nROLLBACK;\n`);
  assert.match(`${twice.stderr}`, /ORDER_REP_PREFLIGHT: already applied/, 'a second apply must be refused');
  }

  const before = runAll(false);
  const after = runAll(true);
  const rows = chains.map((c) => [c, before[c], after[c]]);
  for (const [c, b, a] of rows) console.log(`${b === 'PASS' ? 'PASS' : 'FAIL'} -> ${a === 'PASS' ? 'PASS' : 'FAIL'}  ${c}${a === 'PASS' ? '' : `\n    after: ${a}`}${b === 'PASS' || b === a ? '' : `\n    before: ${b}`}`);
  assert.notEqual(before[OWN_SMOKE], 'PASS', 'the candidate smoke must fail without the candidate');
  assert.equal(after[OWN_SMOKE], 'PASS', `the candidate smoke must pass with it: ${after[OWN_SMOKE]}`);
  const regressed = rows.filter(([, b, a]) => b === 'PASS' && a !== 'PASS');
  assert.deepEqual(regressed.map(([c, , a]) => `${c}: ${a}`), [], 'chains that passed before must still pass');
  const pass = rows.filter(([, , a]) => a === 'PASS').length;
  console.log(`[order-rep] after: ${pass}/${rows.length} pass; before: ${rows.filter(([, b]) => b === 'PASS').length}/${rows.length}; 0 regressions`);
  console.log('ORDER_RECORDS_ITS_REP_PROOF_PASS');
} finally {
  if (!reuse && process.env.ORDER_REP_PROOF_KEEP !== '1') removeContainer();
  else console.log(`[order-rep] container kept: ${NAME}`);
}
