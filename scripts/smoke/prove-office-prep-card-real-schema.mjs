#!/usr/bin/env node
/**
 * Real-schema proof for 20270420210000_office_reads_customer_prep_card.sql (Mason, 8 Dec: Office opens the Prep card).
 * Written first: on staging's schema an Office user is refused PURCHASE_INTELLIGENCE_ACCESS_DENIED by both reads the
 * card makes (get_customer_prep_card and get_customer_purchase_summary). This script asserts that before applying the file.
 *
 * Builds the production baseline plus every post-baseline migration before the file in a network-disabled PostgreSQL
 * container (scripts/smoke/undo-paths/harness.mjs), seeds admin, sales rep, driver, applicator, an office user (given the
 * role in Settings by the admin) and an inactive office user, one customer with a primary contact, a posted invoice and a
 * product line. Every case runs signed in as `authenticated`, as the screen's RPC calls do, in a rolled-back transaction.
 *   Before: admin and rep read both; driver, applicator, office and inactive office are refused.
 *   After:  office reads both, with the same payload shape as admin; no cost, margin or profit key anywhere in it;
 *           admin's payload is byte-identical to before; every other role's outcome is unchanged (driver, applicator,
 *           inactive office, and an office user whose role is changed away are still refused).
 *   Safety: autocommit apply refused; a second apply refused; a drifted body refused; owner, SECURITY DEFINER, STABLE,
 *           search_path and EXECUTE grants (authenticated, service_role) are kept.
 *
 * Run: node scripts/smoke/prove-office-prep-card-real-schema.mjs   (needs Docker; never touches live)
 * Prints OFFICE_PREP_CARD_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container;
 * UNDO_PATHS_CONTAINER=crx-undo-paths-<x> OFFICE_PREP_CARD_REUSE=1 reuses one built up to (not including) the file.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, attempt, asUser, signIn, id, USERS, ROOT, NAME, docker, psql, scalar, applyAsOneMessage } from './undo-paths/harness.mjs';

const CANDIDATE = '20270420210000_office_reads_customer_prep_card.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const run = (sql, flags = []) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', '-'], { input: sql, allowFailure: true });
const RUN = randomUUID().slice(0, 8);
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('c1a1'); const OFFICE_OFF = id('c1a2'); const OFFICE_GONE = id('c1a3');
const C = randomUUID(); const P = randomUUID(); const INV = randomUUID();
const SIGS = ['public.get_customer_prep_card(uuid)', 'public.get_customer_purchase_summary(uuid,text)'];
const DENIED = /PURCHASE_INTELLIGENCE_ACCESS_DENIED/;

function seedAll() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'pc-office@example.invalid', '{"full_name":"[PC] Office","role":"driver"}'::jsonb),
    ('${OFFICE_OFF}', 'pc-office-off@example.invalid', '{"full_name":"[PC] Office off","role":"driver"}'::jsonb),
    ('${OFFICE_GONE}', 'pc-office-gone@example.invalid', '{"full_name":"[PC] Office gone","role":"driver"}'::jsonb) ON CONFLICT DO NOTHING;`);
  for (const [u, k] of [[OFFICE, 'a'], [OFFICE_OFF, 'b'], [OFFICE_GONE, 'c']]) {
    const role = attempt(ADMIN, asUser(`v := public.admin_update_profile('${u}', 'office', NULL, NULL, NULL, NULL, 'pc-role-${k}-${RUN}')::text;`), { commit: true });
    assert.match(role, /^ok\|.*"success" ?: ?true/, `the admin assigns the office role: ${role}`);
  }
  psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET is_active = false WHERE id = '${OFFICE_OFF}'; COMMIT;`, { user: 'supabase_admin' });
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, assigned_sales_rep, credit_limit_cents) VALUES ('${C}', '[PC] Farm ${RUN}', true, '${REP}', 500000);
    INSERT INTO public.customer_contacts (customer_id, name, is_primary, is_active, phone_display, phone_e164) VALUES ('${C}', '[PC] Contact', true, true, '(555) 010-0000', '+15550100000');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, is_active) VALUES ('${P}', '[PC] Product ${RUN}', 'liquid', 'Gal', true);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, season, created_by, salesman_id, posted_at)
      VALUES ('${INV}', 'PC-${RUN}', '${C}', 'chemical_sale', 'posted', current_date, 123400, public.current_season(), '${ADMIN}', '${REP}', now());
    INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents)
      VALUES ('${INV}', '${P}', '[PC] line', 2, 61700, 123400);
    COMMIT;`, { user: 'supabase_admin' });
}

const ACTORS = [['admin', ADMIN], ['rep', REP], ['driver', DRIVER], ['applicator', APPLICATOR], ['office', OFFICE], ['office_inactive', OFFICE_OFF]];
const READS = {
  card: (a) => `${signIn(a)} BEGIN ${asUser(`r := public.get_customer_prep_card('${C}');`)} v := 'ok ' || r::text; EXCEPTION WHEN OTHERS THEN v := 'refused ' || SQLERRM; END;`,
  summary: (a) => `${signIn(a)} BEGIN ${asUser(`r := public.get_customer_purchase_summary('${C}', NULL);`)} v := 'ok ' || r::text; EXCEPTION WHEN OTHERS THEN v := 'refused ' || SQLERRM; END;`,
};
function probeAll(label) {
  const out = {};
  for (const [name, body] of Object.entries(READS)) {
    for (const [who, uid] of ACTORS) {
      const res = attempt(uid, body(uid));
      assert.match(res, /^ok\|/, `${label} ${name}/${who}: probe itself failed: ${res}`);
      out[`${name}/${who}`] = res.slice(3);
    }
  }
  console.log(`[${label}]`);
  for (const [k, v] of Object.entries(out)) console.log(`  ${k.padEnd(24)} ${v.slice(0, 90)}`);
  return out;
}
const allowed = (s) => s.startsWith('ok ');
const refusedByRole = (s) => s.startsWith('refused ') && DENIED.test(s);
function expect(out, officeAllowed, label) {
  const bad = [];
  for (const name of Object.keys(READS)) {
    for (const who of ['admin', 'rep']) if (!allowed(out[`${name}/${who}`])) bad.push(`${name}/${who}: expected a read, got ${out[`${name}/${who}`].slice(0, 100)}`);
    for (const who of ['driver', 'applicator', 'office_inactive']) if (!refusedByRole(out[`${name}/${who}`])) bad.push(`${name}/${who}: expected PURCHASE_INTELLIGENCE_ACCESS_DENIED, got ${out[`${name}/${who}`].slice(0, 100)}`);
    const o = out[`${name}/office`];
    if (officeAllowed ? !allowed(o) : !refusedByRole(o)) bad.push(`${name}/office: expected ${officeAllowed ? 'a read' : 'PURCHASE_INTELLIGENCE_ACCESS_DENIED'}, got ${o.slice(0, 100)}`);
  }
  assert.deepEqual(bad, [], `${label}:\n  ${bad.join('\n  ')}`);
}
const payload = (s) => JSON.parse(s.slice(3));
const keys = (v) => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
const meta = () => SIGS.map((s) => scalar(`SELECT p.prosecdef::text || '|' || p.provolatile::text || '|' || p.proowner::regrole::text || '|' || COALESCE(array_to_string(p.proconfig, ','), '') || '|'
  || COALESCE((SELECT string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text) FROM aclexplode(p.proacl) a), '') FROM pg_proc p WHERE p.oid = '${s}'::regprocedure;`));
const bodyMd5 = () => SIGS.map((s) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${s}'::regprocedure;`));

const reuse = process.env.OFFICE_PREP_CARD_REUSE === '1';
if (reuse && !/^crx-undo-paths-/.test(process.env.UNDO_PATHS_CONTAINER || '')) {
  throw new Error('OFFICE_PREP_CARD_REUSE needs UNDO_PATHS_CONTAINER naming a throwaway proof container (crx-undo-paths-*)');
}

async function main() {
  if (!reuse) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  seedAll();
  const bodiesBefore = bodyMd5(); const metaBefore = meta();

  const before = probeAll('Before');
  expect(before, false, 'before the change (Office must be refused)');
  console.log('[before] reproduced: Office is refused by both reads the Prep card makes');
  const adminCard = before['card/admin']; const adminSummary = before['summary/admin'];

  // Any drift must be refused with nothing changed: a setting on either function, the one setting a lock must never hide
  // (search_path, on the second), and the helper both reads trust (is_office).
  for (const [what, drift, undo] of [
    ['a setting on the card', `ALTER FUNCTION ${SIGS[0]} SET work_mem = '64kB';`, `ALTER FUNCTION ${SIGS[0]} RESET work_mem;`],
    ['search_path on the summary', `ALTER FUNCTION ${SIGS[1]} SET search_path = pg_catalog, public, pg_temp;`, `ALTER FUNCTION ${SIGS[1]} SET search_path = public, pg_temp;`],
    ['is_office()', `ALTER FUNCTION public.is_office() SET work_mem = '64kB';`, `ALTER FUNCTION public.is_office() RESET work_mem;`],
  ]) {
    assert.equal(run(drift).status, 0);
    const refused = run(lf(FILE), ['-1']);
    assert.notEqual(refused.status, 0, `drift in ${what} must be refused`);
    assert.match(refused.stderr, /OFFICE_PREP_CARD_PREFLIGHT: /, `drift in ${what} names the preflight`);
    assert.equal(run(undo).status, 0);
    assert.deepEqual(bodyMd5(), bodiesBefore, `a refused apply (${what}) changes nothing`);
  }

  assert.match(run(lf(FILE)).stderr, /OFFICE_PREP_CARD_PREFLIGHT: run this file as one transaction/, 'autocommit apply must refuse');
  const applied = applyAsOneMessage(FILE, { allowFailure: true });
  assert.equal(applied.status, 0, `the file must apply:\n${applied.stderr}`);
  const second = applyAsOneMessage(FILE, { allowFailure: true });
  assert.notEqual(second.status, 0, 'a second apply must refuse');
  assert.match(second.stderr, /OFFICE_PREP_CARD_PREFLIGHT: /, 'second apply names the preflight');
  assert.notDeepEqual(bodyMd5(), bodiesBefore, 'both bodies changed');
  assert.deepEqual(meta(), metaBefore, 'owner, SECURITY DEFINER, volatility, search_path and grants are kept');

  const after = probeAll('After');
  expect(after, true, 'after the change');
  assert.equal(after['card/admin'], adminCard, 'admin card payload is unchanged');
  assert.equal(after['summary/admin'], adminSummary, 'admin summary payload is unchanged');
  for (const k of Object.keys(after)) if (!k.endsWith('/office')) assert.equal(after[k].replace(/\s+/g, ' '), before[k].replace(/\s+/g, ' '), `${k} unchanged`);

  const card = payload(after['card/office']); const summary = payload(after['summary/office']);
  assert.equal(card.farm_name, `[PC] Farm ${RUN}`);
  assert.equal(card.balance_credit.open_ar_cents, 123400);
  assert.equal(card.balance_credit.credit_limit_cents, 500000);
  assert.equal(card.contacts[0].name, '[PC] Contact');
  assert.deepEqual(summary.top_products.map((p) => [p.product_name, p.total_revenue_cents]), [[`[PC] Product ${RUN}`, 123400]], 'top products by revenue');
  assert.deepEqual(card, payload(after['card/admin']), 'Office reads exactly what admin reads');
  const leak = [...keys(card), ...keys(summary)].filter((k) => /cost|margin|profit/i.test(k));
  assert.deepEqual(leak, [], `no cost, margin or profit key: ${leak.join(',')}`);

  // Role change takes effect at once: an office user moved to driver is refused again.
  const moved = attempt(ADMIN, asUser(`v := public.admin_update_profile('${OFFICE_GONE}', 'driver', NULL, NULL, NULL, NULL, 'pc-role-gone-${RUN}')::text;`), { commit: true });
  assert.match(moved, /^ok\|.*"success" ?: ?true/, `the admin moves the role: ${moved}`);
  assert.match(attempt(OFFICE_GONE, READS.card(OFFICE_GONE)), /^ok\|refused .*PURCHASE_INTELLIGENCE_ACCESS_DENIED/, 'a former office user is refused');
  assert.match(attempt(OFFICE_GONE, READS.summary(OFFICE_GONE)), /^ok\|refused .*PURCHASE_INTELLIGENCE_ACCESS_DENIED/, 'a former office user is refused (summary)');
  console.log('OFFICE_PREP_CARD_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1' && !reuse) removeContainer(); }
