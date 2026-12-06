#!/usr/bin/env node
/**
 * Real-schema proof for 20270417140000_office_calls_and_returned_unbilled.sql (audit 3 Dec: #2778 MED, #2782 MED).
 * Written first: on staging's schema it asserts both defects before applying the file.
 *
 * Builds the production baseline plus every post-baseline migration before the file in a network-disabled PostgreSQL
 * container (scripts/smoke/undo-paths/harness.mjs), seeds admin, rep, driver, applicator and an office user, a farm and
 * a product. Every case runs signed in, in its own rolled-back transaction; the app's calls run as `authenticated`.
 *   #2778 Log call: Office logs a call (and a follow-up) on a customer page and reads it back in the call history;
 *     a driver and an applicator (crew) are still refused INTERACTION_ACCESS_DENIED; admin and rep unchanged. Office
 *     still cannot write customer_interactions directly (insert refused, update changes nothing).
 *   #2782 Unbilled: 5 gal delivered, the draft deleted (grower refused the load), all 5 returned, received and credited
 *     ($0): Bill the rest refuses UNBILLED_ALL_RETURNED (before and after), the dashboard Unbilled list
 *     (get_dashboard_action_items) and Month-End (get_month_end_unbilled) list it before, not after. Control: 2 of 5
 *     returned stays listed for the 3 unreturned on both, Bill the rest drafts the 3, and then it is off both.
 *   Sol HIGH 1 and 2 on this file (Taha, 4 Dec: fix both): a stale Create Invoice on a delivery recorded as billed
 *     outside CRX, and on a fully returned Bill Split delivery, is refused by Bill the rest itself before an invoice
 *     number is drawn (DELIVERY_BILLED_OUTSIDE_CRX, UNBILLED_ALL_RETURNED). Office may log calls only (a visit is
 *     refused).
 *   Apply: refused under autocommit and on a second run; refused when a pinned body drifted. Rollback: the reverse
 *     brings both defects back, refuses a second run; the file re-applies.
 *
 * Run: node scripts/smoke/prove-office-calls-and-returned-unbilled-real-schema.mjs   (needs Docker; never touches live)
 * Prints OFFICE_CALLS_RETURNED_UNBILLED_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container;
 * UNDO_PATHS_CONTAINER=<name> OFFICE_CALLS_REUSE=1 reuses one built up to (not including) the file, users seeded.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, attempt, asUser, id, USERS, ROOT, NAME, docker, psql, scalar } from './undo-paths/harness.mjs';

const CANDIDATE = '20270417140000_office_calls_and_returned_unbilled.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'office-calls-and-returned-unbilled-reverse.sql'));
const run = (sql, flags = []) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', '-'], { input: sql, allowFailure: true });
const lastError = (r) => (/ERROR:[^\n]*/.exec(r.stderr)?.[0] ?? r.stderr.trim().split('\n').at(-1) ?? '');

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('2778a5');
const FARM = id('2782c1');
const PRODUCT = id('2782f1');
const PAYER = id('2782c2');
const RUN = randomUUID().slice(0, 8);

function seedAll() {
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${ADMIN}';`) === '0') seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'office-2778@example.invalid', '{"full_name":"[2778] Office","role":"driver"}'::jsonb) ON CONFLICT DO NOTHING;`);
  // Mason gives the role in Settings -> Users (admin_update_profile as the signed-in admin).
  if (scalar(`SELECT role FROM public.profiles WHERE id = '${OFFICE}';`) !== 'office') {
    const role = attempt(ADMIN, asUser(`v := public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 'p2778-role-${RUN}')::text;`), { commit: true });
    assert.match(role, /^ok\|.*"success" ?: ?true/, `the admin assigns the office role: ${role}`);
  }
  assert.equal(scalar(`SELECT role || ':' || is_active FROM public.profiles WHERE id = '${OFFICE}';`), 'office:true');
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, assigned_sales_rep) VALUES ('${FARM}', '[2782] Farm', true, '${REP}'),
      ('${PAYER}', '[2782] Landlord', true, '${REP}') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${PRODUCT}', '[2782] Herbicide', 'P2782-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true)
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT '${PRODUCT}', 'Main Warehouse', 'gal', 100000, 0, 0
       WHERE NOT EXISTS (SELECT 1 FROM public.inventory WHERE product_id = '${PRODUCT}');
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

// ---- #2778: Log call, the arguments LogInteractionModal sends -----------------------------------------------------
const logCall = (tag, followUp = false, type = 'call') => `public.log_customer_interaction('${FARM}', '${type}', 'outbound', now(),
  'Called about the balance', NULL, NULL, 'connected', ${followUp ? "'Call back Friday'" : 'NULL'}, NULL, NULL, NULL,
  'p2778-${tag}-${RUN}')`;
function logCallAs(uid, tag) {
  return attempt(uid, `${asUser(`r := ${logCall(tag)};`)}
    ${asUser(`SELECT count(*) INTO n FROM public.customer_interactions WHERE id = (r->>'interaction_id')::uuid;`)}
    v := 'saved, reads back ' || n || ', by ' || (SELECT created_by = '${uid}' AND source = 'rep' FROM public.customer_interactions
          WHERE id = (r->>'interaction_id')::uuid);`);
}
function officeCases() {
  const out = {};
  for (const [who, uid] of [['admin', ADMIN], ['rep', REP], ['driver', DRIVER], ['applicator', APPLICATOR], ['office', OFFICE]]) {
    out[who] = logCallAs(uid, who);
  }
  out.followUp = attempt(OFFICE, `${asUser(`r := ${logCall('fu', true)};`)}
    v := 'note ' || (SELECT title || '/' || (created_by = '${OFFICE}')::text FROM public.team_notes WHERE id = (r->>'follow_up_note_id')::uuid);`);
  // Taha, 4 Dec: Office logs calls only.
  out.officeVisit = attempt(OFFICE, `${asUser(`r := ${logCall('visit', false, 'visit')};`)} v := 'saved';`);
  out.insert = attempt(OFFICE, `BEGIN ${asUser(`INSERT INTO public.customer_interactions (customer_id, interaction_type, source, occurred_at, summary, created_by)
      VALUES ('${FARM}', 'call', 'rep', now(), 'direct', '${OFFICE}');`)} v := 'inserted'; EXCEPTION WHEN OTHERS THEN v := 'refused: ' || SQLERRM; END;`);
  out.update = attempt(OFFICE, `u := (${logCall('upd')} ->> 'interaction_id')::uuid;
    ${asUser(`UPDATE public.customer_interactions SET summary = 'edited' WHERE id = u;`)}
    v := 'summary ' || (SELECT summary FROM public.customer_interactions WHERE id = u);`);
  return out;
}

// ---- #2782: the audit's steps, through the app's calls --------------------------------------------------------------
// 5 gal ordered and delivered, the draft deleted, p_returned returned, received and credited. Returns
// "return <status> listed <dash>/<month>/<unbilled qty> bill <Bill the rest outcome> seq+<invoice numbers drawn>
// then <dash>/<month>". `split`: a Bill Split sale (half to a landlord, order_shares). `outside`: recorded as billed
// outside CRX before the stale Create Invoice click.
function unbilledCase(tag, returned, { split = false, outside = false } = {}) {
  const t = `${tag}-${RUN}`;

  return attempt(ADMIN, `
    INSERT INTO public.orders (order_number, customer_id, order_date, status, salesman_id)
      VALUES ('P2782-${t}', '${FARM}', CURRENT_DATE, 'confirmed', '${ADMIN}') RETURNING id INTO u;
    PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES (u, '${PRODUCT}', '[2782] line', 'gal', 46.80, 24, 5, 234.00, 0, 5);
    PERFORM set_config('app.crx_below_cost_operation', '', true);
    ${split === true ? `INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
      VALUES (u, '${FARM}', '[2782] Farm', 50, 11700, true, 0), (u, '${PAYER}', '[2782] Landlord', 50, 11700, false, 1);` : ''}
    INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
      VALUES ('P2782-${t}', u, '${FARM}', 'scheduled', CURRENT_DATE, '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
      SELECT d.id, oi.id, oi.product_id, 5, 'gal' FROM public.deliveries d JOIN public.order_items oi ON oi.order_id = d.order_id
       WHERE d.order_id = u;
    t := (SELECT id::text FROM public.deliveries WHERE order_id = u);
    ${asUser(`PERFORM public.confirm_delivery(t::uuid, '${ADMIN}', 'p2782-cf-${t}');`)}
    ${asUser(`PERFORM public.complete_delivery(t::uuid, 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
      'p2782-cp-${t}', NULL, 'no_proof', 'Rolled-back proof; #2782');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    -- the grower refused the load: the automatic draft is deleted
    ${asUser(`PERFORM public.delete_invoices(ARRAY(SELECT id FROM public.invoices WHERE order_id = u AND invoice_type <> 'credit_memo'),
      '${ADMIN}', 'p2782-del-${t}');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    ${returned === 0 ? "f0 := 'none';" : `${asUser(`r := public.create_return(jsonb_build_object('customer_id', '${FARM}', 'order_id', u, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${returned}, 'condition', 'unopened', 'restock', false))
         FROM public.order_items oi WHERE oi.order_id = u), 'p2782-rt-${t}');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    ${asUser(`PERFORM public.approve_return((r->>'return_id')::uuid, '${ADMIN}', 'p2782-ap-${t}');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    ${asUser(`PERFORM public.receive_return((r->>'return_id')::uuid, '${ADMIN}', 'p2782-rc-${t}');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    ${asUser(`PERFORM public.issue_return_credit((r->>'return_id')::uuid, '${ADMIN}', 'p2782-ic-${t}');`)}
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    f0 := (SELECT status || '/' || COALESCE(total_credit_cents, 0) FROM public.returns WHERE id = (r->>'return_id')::uuid);`}
    ${split === 'after-return' ? `-- fixture: the sale becomes a Bill Split after the return (a split payer cannot return unbilled units)
    INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
      VALUES (u, '${FARM}', '[2782] Farm', 50, 11700, true, 0), (u, '${PAYER}', '[2782] Landlord', 50, 11700, false, 1);` : ''}
    ${outside ? `INSERT INTO public.delivery_external_billings (delivery_id, reason, recorded_by) VALUES (t::uuid, '[2782] billed in Chem Man', '${ADMIN}');` : ''}
    ${asUser(`r2 := public.get_dashboard_action_items(1000);`)}
    ${asUser(`r3 := public.get_month_end_unbilled(CURRENT_DATE - 1, CURRENT_DATE + 1);`)}
    f1 := (r2->'unbilled_deliveries') @> jsonb_build_array(jsonb_build_object('id', t))
          || '/' || ((r3->'deliveries') @> jsonb_build_array(jsonb_build_object('delivery_id', t)))
          || '/' || COALESCE((SELECT x->>'unbilled_qty' FROM jsonb_array_elements(r3->'deliveries') x WHERE x->>'delivery_id' = t), '-');
    n := (SELECT last_value FROM public.cs_invoice_number_seq);
    BEGIN
      ${asUser(`r := public.create_invoice_for_unbilled_delivery(t::uuid, '${ADMIN}', 'p2782-bill-${t}');`)}
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      f2 := 'drafted ' || (r->>'total_cents');
    EXCEPTION WHEN OTHERS THEN f2 := split_part(SQLERRM, ':', 1);
    END;
    f2 := f2 || ' seq+' || ((SELECT last_value FROM public.cs_invoice_number_seq) - n);
    ${asUser(`r2 := public.get_dashboard_action_items(1000);`)}
    ${asUser(`r3 := public.get_month_end_unbilled(CURRENT_DATE - 1, CURRENT_DATE + 1);`)}
    v := 'return ' || f0 || ' listed ' || f1 || ' bill ' || f2 || ' then '
      || ((r2->'unbilled_deliveries') @> jsonb_build_array(jsonb_build_object('id', t)))
      || '/' || ((r3->'deliveries') @> jsonb_build_array(jsonb_build_object('delivery_id', t)));`);
}

const BEFORE = {
  admin: /^ok\|saved, reads back 1, by true$/,
  rep: /^ok\|saved, reads back 1, by true$/,
  driver: /^P0001\|INTERACTION_ACCESS_DENIED$/,
  applicator: /^P0001\|INTERACTION_ACCESS_DENIED$/,
  office: /^P0001\|INTERACTION_ACCESS_DENIED$/,  // #2778: the save fails, the note is lost
  followUp: /^P0001\|INTERACTION_ACCESS_DENIED$/,
  insert: /^ok\|refused: new row violates row-level security policy/,
  update: /^P0001\|INTERACTION_ACCESS_DENIED$/,
  officeVisit: /^P0001\|INTERACTION_ACCESS_DENIED$/,
  full: /^ok\|return credited\/0 listed true\/true\/5(\.0+)? bill UNBILLED_ALL_RETURNED seq\+0 then true\/true$/,  // #2782: stuck (Month-End counts all 5 unbilled)
  part: /^ok\|return credited\/0 listed true\/true\/3(\.0+)? bill drafted 14040 seq\+1 then false\/false$/,
  // Sol HIGH 2: a fully returned Bill Split delivery reached the split writer (refused only by the order cap, after
  // drawing an invoice number).
  splitFull: /^ok\|return credited\/0 listed true\/true\/5(\.0+)? bill ORDER_INVOICE_EXCEEDS_DELIVERED seq\+1 then true\/true$/,
  // Sol HIGH 1: a delivery recorded as billed outside CRX was refused only by the invoices trigger, after drawing an
  // invoice number (a gap in the numbering).
  outside: /^ok\|return none listed false\/false\/- bill DELIVERY_BILLED_OUTSIDE_CRX seq\+1 then false\/false$/,
};
const AFTER = {
  ...BEFORE,
  office: /^ok\|saved, reads back 1, by true$/,
  followUp: /^ok\|note Call back Friday\/true$/,
  update: /^ok\|summary Called about the balance$/,
  full: /^ok\|return credited\/0 listed false\/false\/- bill UNBILLED_ALL_RETURNED seq\+0 then false\/false$/,
  splitFull: /^ok\|return credited\/0 listed false\/false\/- bill UNBILLED_ALL_RETURNED seq\+0 then false\/false$/,
  outside: /^ok\|return none listed false\/false\/- bill DELIVERY_BILLED_OUTSIDE_CRX seq\+0 then false\/false$/,
};

function cases(label) {
  const out = { ...officeCases(), full: unbilledCase(`full-${label}`, 5), part: unbilledCase(`part-${label}`, 2),
    splitFull: unbilledCase(`splitfull-${label}`, 5, { split: 'after-return' }), outside: unbilledCase(`outside-${label}`, 0, { outside: true }) };
  console.log(`[${label}]`, JSON.stringify(out, null, 1));
  return out;
}
function check(out, want, label) {
  const bad = Object.entries(want).filter(([k, re]) => !re.test(out[k])).map(([k, re]) => `${k}: want ${re}, got ${out[k]}`);
  assert.deepEqual(bad, [], `${label}:\n${bad.join('\n')}`);
}

const reuse = process.env.OFFICE_CALLS_REUSE === '1';
try {
  if (!reuse) buildContainer({ stopBefore: CANDIDATE });
  seedAll();
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version >= '${CANDIDATE.slice(0, 14)}';`), '0', 'the file is not applied yet');

  check(cases('before'), BEFORE, 'BEFORE (staging schema): both defects present, the controls hold');

  // Autocommit (no -1): the one-transaction guard stops it before any change.
  const auto = run(candidate);
  assert.notEqual(auto.status, 0, 'an autocommit apply must fail');
  assert.match(lastError(auto), /OFFICE_CALLS_UNBILLED_PREFLIGHT: run this file as one transaction/);
  assert.equal(scalar("SELECT to_regprocedure('public._deliveries_all_returned_unbilled_20270416()') IS NULL;"), 't', 'autocommit changed nothing');

  // A drifted pinned body is refused.
  assert.equal(run("ALTER FUNCTION public.get_month_end_unbilled(date, date) SET work_mem = '64kB';").status, 0);
  const drift = run(candidate, ['-1']);
  assert.notEqual(drift.status, 0, 'a drifted body must be refused');
  assert.match(lastError(drift), /OFFICE_CALLS_UNBILLED_PREFLIGHT: .*get_month_end_unbilled/);
  assert.equal(run('ALTER FUNCTION public.get_month_end_unbilled(date, date) RESET work_mem;').status, 0);

  const apply = run(candidate, ['-1']);
  assert.equal(apply.status, 0, `the file applies: ${apply.stderr}`);
  check(cases('after'), AFTER, 'AFTER: Office logs calls, a fully returned delivery is off the Unbilled lists');

  const again = run(candidate, ['-1']);
  assert.notEqual(again.status, 0, 'a second apply must be refused');
  assert.match(lastError(again), /OFFICE_CALLS_UNBILLED_PREFLIGHT/);

  const back = run(reverse, ['-1']);
  assert.equal(back.status, 0, `the reverse applies: ${back.stderr}`);
  check(cases('reversed'), BEFORE, 'REVERSED: both defects back exactly as before');
  const backAgain = run(reverse, ['-1']);
  assert.notEqual(backAgain.status, 0, 'a second reverse must be refused');
  assert.match(lastError(backAgain), /OFFICE_CALLS_UNBILLED_REVERSE_PREFLIGHT/);

  const reapply = run(candidate, ['-1']);
  assert.equal(reapply.status, 0, `the file re-applies after its reverse: ${reapply.stderr}`);
  check(cases('re-applied'), AFTER, 'RE-APPLIED');
  console.log('OFFICE_CALLS_RETURNED_UNBILLED_PROOF_PASS');
} finally {
  if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1' && !reuse) removeContainer();
}
