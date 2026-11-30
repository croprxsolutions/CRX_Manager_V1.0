#!/usr/bin/env node
/**
 * Real-schema proof for 20270323140000_booking_confidence_switch_on (Mason's rules, 2026-11-20).
 * Builds the production baseline plus every replayable migration before the candidate (Docker, no
 * network), makes bookings through the screens' RPCs (save_quote, create_quote_version,
 * create_job_from_quote_section, draw_down_quote), then checks them before the candidate, after it
 * and after the rollback text (scripts/smoke/booking-confidence-switch-on-reverse.sql).
 *   switch-on (rule 7)  sent + Planned -> Firm (tagged); sent, not Planned -> Maybe (tagged);
 *                       revised + Planned -> Firm; draft + Planned stays blank; a level chosen
 *                       before is kept; a fully drawn section stays blank; Likely -> Maybe (logged).
 *   holds (D3, C2, 6)   a Firm section of a sent booking holds; a Firm draft holds nothing until
 *                       Send; Firm -> Maybe releases at once; Maybe -> Firm holds at once; a job
 *                       draw comes off its own section; an order draw comes off Maybe first.
 *   log and rules       each change is logged (who, from, to); any rep may change a level via
 *                       Revise (Q1), not anything else, not on a draft; a direct write is refused (no write grant);
 *                       Likely is refused; a duplicate starts blank; the sweep raises no orphan.
 * drop list (Sol 45)  the read-only script lists exactly the holds that drop; the candidate
 *                       refuses them with no approval row, and with a stale one (the list changed after
 *                       the approval); applies once the approval migration (from the template) records
 *                       the list's md5; a re-apply is refused.
 *   rollback            levels, bodies, CHECK and the old hold rule come back.
 *
 * Run: node scripts/smoke/prove-booking-confidence-switch-on-real-schema.mjs   (needs Docker)
 * Prints BOOKING_CONFIDENCE_PROOF_PASS on success. CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=<a kept
 * container built without the candidate> skips the build (and keeps the container).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-bconf-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270323140000_booking_confidence_switch_on.sql';
// BCONF_CANDIDATE_PATH: prove another copy of the file (a red run of an earlier text).
const CANDIDATE_PATH = process.env.BCONF_CANDIDATE_PATH || path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'booking-confidence-switch-on-reverse.sql');
const DROPS = path.join(ROOT, 'scripts', 'smoke', 'booking-confidence-hold-drops.sql');
const APPROVAL = path.join(ROOT, 'scripts', 'smoke', 'booking-confidence-drops-approval.template.sql');
/** The approval migration made from the template, as main adds it after the owner's "I approve". */
const approvalMigration = (md5, databaseId) => readFileSync(APPROVAL, 'utf8').replace('{{LIST_MD5}}', md5)
  .replace('{{DATABASE_ID}}', databaseId).replace('{{ENVIRONMENT}}', 'local')
  .replace('{{APPROVED_BY}}', "Prover O''Owner").replace('{{APPROVED_ON}}', '2026-11-30');
const OLD_MD5 = {
  'public._sync_planned_holds(uuid,uuid)': 'ba04c6179bf34fc89e8df12ba7cda9cf',
  'public._save_quote_below_cost_impl_20260810(uuid,jsonb,jsonb,uuid,text)': '5cda965f99ff0c584c7419b65eb58264',
  'public.save_quote(uuid,jsonb,jsonb,uuid,text)': '0d3d7e3ed2da614079e054ff081de316',
  'public.run_data_integrity_sweep()': '62a1cd5598d0bab5b41a03dea1c2a2c6',
};
const { admin: ADMIN, rep: REP } = USERS;
const REP2 = '7c7a0000-0000-4000-8000-0000000000b2';
const RUN = Date.now().toString(36);
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const as = (uid) => `BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;`;

function stage(name, text) {
  const local = path.join(tmpdir(), `bconf-${RUN}-${name}`);
  writeFileSync(local, text);
  docker(['cp', local, `${NAME}:/tmp/bconf-${RUN}-${name}`]);
  unlinkSync(local);
  return `/tmp/bconf-${RUN}-${name}`;
}
function applyText(name, text) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', stage(name, text)], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
const md5Of = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const applied = () => scalar("SELECT to_regclass('public.quote_section_confidence_changes') IS NOT NULL;") === 't';

let product;
function seed() {
  product = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[BC ${RUN}] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing; COMMIT;`);
  if (scalar(`SELECT count(*) FROM auth.users WHERE id = '${REP2}';`) === '0') {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${REP2}', 'bconf-rep2@example.invalid', '{"full_name":"[BC] Rep Two","role":"sales_rep"}'::jsonb);`);
  }
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${REP2}';`), 'sales_rep');
}

/** One signed-in RPC call; returns its JSON row or the error. */
function rpc(uid, call) {
  const r = psql(`${as(uid)} SELECT ${call}; COMMIT;`, { allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  // The RPC's own row is the last JSON line (set_config prints the claims first).
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  return { ok: r.status === 0, out, json: r.status === 0 && row ? JSON.parse(row) : null };
}
function must(res, what) { assert.ok(res.ok, `${what} failed:\n${res.out}`); return res.json; }

/** The booking as the screen would send it back (section and line ids kept). */
function current(q) {
  return JSON.parse(scalar(`SELECT jsonb_build_object(
      'quote', jsonb_build_object('quote_number', quote_number, 'status', status, 'tier', tier,
        'commission_split', commission_split, 'customer_id', customer_id, 'is_planned', is_planned,
        'valid_days', valid_days, 'row_version_expected', row_version, 'section_ids_v1', true),
      'sections', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'section_name', s.section_name,
          'sort_order', s.sort_order, 'needed_by_date', s.needed_by_date, 'confidence', s.confidence,
          'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id,
              'sort_order', i.sort_order, 'calc_mode', i.calc_mode, 'total_units_needed', i.total_units_needed,
              'unit_size', i.unit_size) ORDER BY i.sort_order, i.id) FROM public.quote_items i WHERE i.section_id = s.id), '[]'::jsonb))
          ORDER BY s.sort_order, s.id) FROM public.quote_sections s WHERE s.quote_id = q.id), '[]'::jsonb))
    FROM public.quotes q WHERE q.id = '${q}';`));
}
let keyN = 0;
const key = (t) => `bconf-${RUN}-${t}-${(keyN += 1)}`;
/** Save the booking as `uid`, with section changes ({name: {confidence, section_name, ...}}) and a status. */
function resave(uid, q, { status, change = {}, drop = [] } = {}) {
  const b = current(q);
  if (status) b.quote.status = status;
  b.sections = b.sections.filter((s) => !drop.includes(s.section_name));
  for (const s of b.sections) Object.assign(s, change[s.section_name] ?? {});
  return rpc(uid, `public.save_quote('${q}', ${lit(b.quote)}, ${lit(b.sections)}, '${uid}', '${key('save')}')`);
}
function send(uid, q) {
  must(rpc(uid, `public.create_quote_version('${q}', '${uid}', 'presented', '${key('send')}',
    (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), 'send');
  assert.equal(status(q), 'sent');
}
const status = (q) => scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`);

/** A booking made on the screen: sections [{name, conf, needed, qty}], then sent or revised. */
function book(tag, { planned = true, state = 'sent', sections }) {
  const farm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', '[BC ${RUN}] ${tag} Farm');`);
  const quote = { quote_number: `QBC-${RUN}-${tag}`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: farm, is_planned: planned, section_ids_v1: true };
  const secs = sections.map((s, i) => ({ section_name: s.name, sort_order: i, needed_by_date: s.needed,
    ...(s.conf ? { confidence: s.conf } : {}),
    items: [{ product_id: product, sort_order: 0, calc_mode: 'units_direct', total_units_needed: s.qty, unit_size: 'gal' }] }));
  const saved = must(rpc(REP, `public.save_quote(NULL, ${lit(quote)}, ${lit(secs)}, '${REP}', '${key(tag)}')`), `create ${tag}`);
  const q = saved.quote_id;
  if (state !== 'draft') send(REP, q);
  if (state === 'revised') { must(resave(REP, q, { status: 'revised' }), `revise ${tag}`); assert.equal(status(q), 'revised'); }
  return q;
}
const section = (q, name) => scalar(`SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${name}';`);
const holds = (q, type = 'crop_program') => scalar(`SELECT COALESCE(trim_scale(SUM(h.quantity)), 0) FROM public.inventory_holds h
  WHERE h.is_active AND h.hold_type = '${type}' AND (h.source_id = '${q}' OR (h.hold_type = 'job'
    AND h.source_id IN (SELECT id FROM public.jobs WHERE quote_id = '${q}')));`);
const level = (q, name) => scalar(`SELECT COALESCE(confidence, '') || '|' || confidence_set_at_switch_on
  FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${name}';`);
const levelOnly = (q, name) => scalar(`SELECT COALESCE(confidence, '') FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${name}';`);
const logRows = (q) => scalar(`SELECT COALESCE(string_agg(section_name || ':' || COALESCE(from_level, '-') || '>' || COALESCE(to_level, '-')
    || ':' || source || ':' || COALESCE(changed_by::text, 'system'), ',' ORDER BY id), '')
  FROM public.quote_section_confidence_changes WHERE quote_id = '${q}';`);
/** Active booking holds per (booking, product) for this run's bookings. */
function holdMap(ids) {
  const out = scalar(`SELECT COALESCE(string_agg(h.source_id || ':' || h.product_id || '=' || trim_scale(SUM_Q), ',' ORDER BY h.source_id), '')
    FROM (SELECT source_id, product_id, SUM(quantity) AS SUM_Q FROM public.inventory_holds
           WHERE is_active AND hold_type = 'crop_program' AND source_id IN ('${ids.join("','")}') GROUP BY 1, 2) h;`);
  return Object.fromEntries(out.split(',').filter(Boolean).map((x) => x.split('=')));
}
function dropScript() {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
    '-f', stage('drops.sql', readFileSync(DROPS, 'utf8'))], { allowFailure: true });
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.split(/\r?\n/).filter((l) => l.includes('|')).map((l) => l.split('|'));
  const last = rows.pop();
  assert.equal(last[0], 'DROP_LIST_MD5');
  return { rows, count: Number(last[1]), md5: last[2], databaseId: last[3] };
}

try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  for (const [sig, m] of Object.entries(OLD_MD5)) assert.equal(md5Of(sig), m, `${sig} must start as the pinned body`);
  assert.equal(applied(), false, 'the database must start without the candidate');
  seed();

  // ---- BEFORE: today's bookings and holds.
  const A = (conf, qty = 100, needed = '2027-06-01') => [{ name: 'A', conf, needed, qty }];
  const F = {
    sentPlanned: book('sent-planned', { sections: A() }),
    sentUnplanned: book('sent-unplanned', { planned: false, sections: A() }),
    revisedPlanned: book('revised-planned', { state: 'revised', sections: A() }),
    draftPlanned: book('draft-planned', { state: 'draft', sections: A() }),
    keptMaybe: book('kept-maybe', { sections: A('maybe') }),
    keptFirm: book('kept-firm', { sections: A('firm') }),
    drawn: book('drawn', { sections: A() }),
    likely: book('likely', { planned: false, sections: A('likely') }),
    likelyDraft: book('likely-draft', { state: 'draft', sections: A('likely') }),
    job: book('job', { sections: [{ name: 'A', needed: '2027-06-01', qty: 100 }, { name: 'B', conf: 'maybe', needed: '2027-05-01', qty: 50 }] }),
    // An early blank line and a later Firm one; an order took 100. Rule 9 takes it off the blank line first.
    drawOrder: book('draw-order', { planned: false, sections: [{ name: 'A', needed: '2027-05-01', qty: 100 },
      { name: 'B', conf: 'firm', needed: '2027-06-01', qty: 100 }] }),
  };
  // Fully drawn: an order took all 100 (the booking ledger records no section).
  psql(`INSERT INTO public.quote_product_draws (quote_id, product_id, quantity_drawn) VALUES ('${F.drawn}', '${product}', 100);
    SELECT public._sync_planned_holds('${F.drawn}', '${REP}');`);
  psql(`INSERT INTO public.quote_product_draws (quote_id, product_id, quantity_drawn) VALUES ('${F.drawOrder}', '${product}', 100);
    SELECT public._sync_planned_holds('${F.drawOrder}', '${REP}');`);
  // A spray job from section A takes its 100; B (Maybe, needed earlier) is untouched.
  must(rpc(ADMIN, `public.create_job_from_quote_section('${F.job}', '${section(F.job, 'A')}', '${ADMIN}', '${key('job')}')`), 'schedule job');
  const ids = Object.values(F);
  const expectBefore = { sentPlanned: '100', sentUnplanned: '0', revisedPlanned: '100', draftPlanned: '100', keptMaybe: '100',
    keptFirm: '100', drawn: '0', likely: '0', likelyDraft: '100', job: '50', drawOrder: '0' };
  for (const [k, v] of Object.entries(expectBefore)) assert.equal(holds(F[k]), v, `BEFORE ${k} booking hold`);
  assert.equal(holds(F.job, 'job'), '100', 'BEFORE the job holds its own 100');
  // Today a draft Planned booking holds, Maybe holds, and Likely is accepted; another rep cannot change a level.
  const other = resave(REP2, F.sentUnplanned, { status: 'revised', change: { A: { confidence: 'firm' } } });
  assert.ok(!other.ok && /QUOTE_PRICE_ONLY_FOR_OTHER_REPS/.test(other.out), `BEFORE another rep's level change: ${other.out}`);
  console.log('[bconf] BEFORE: a draft Planned booking holds 100; a Planned Maybe section holds 100; Likely saves; the job booking holds 50 + job 100; another rep cannot change a level');

  // ---- The drop list, then the candidate's gate.
  const before = holdMap(ids);
  const versionBefore = scalar(`SELECT row_version FROM public.quotes WHERE id = '${F.sentPlanned}';`);
  const versionKept = scalar(`SELECT row_version FROM public.quotes WHERE id = '${F.keptFirm}';`);
  const list = dropScript();
  const prefix = `QBC-${RUN}-`;
  const mine = list.rows.filter((r) => r[1].startsWith(prefix)).map((r) => `${r[1].slice(prefix.length)}:${r[3]}>${r[4]}`).sort();
  assert.deepEqual(mine, ['draft-planned:100>0', 'job:50>0', 'kept-maybe:100>0', 'likely-draft:100>0'],
    `the drop list must hold the draft Planned, the draft Likely, the kept Maybe and the job booking, nothing else:\n${list.rows.join('\n')}`);
  console.log(`[bconf] drop list: ${list.count} row(s), md5 ${list.md5}; this run: ${mine.join(', ')}`);

  const text = readFileSync(CANDIDATE_PATH, 'utf8');
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-f', stage('auto.sql', text)], { allowFailure: true });
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}${auto.stderr}`, /apply this file as one transaction/);
  assert.equal(applied(), false);
  const refused = applyText('cand.sql', text);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, new RegExp(`HOLD_DROPS_NEED_APPROVAL: ${list.count} booking hold\\(s\\) would drop \\(list md5 ${list.md5}\\)`));
  assert.equal(applied(), false);
  assert.equal(holds(F.draftPlanned), '100', 'a refused apply changes nothing');
  // The owner approves this list (its own migration); then one more draft Planned booking holds stock,
  // so the list the switch-on would drop is no longer the approved one: a stale approval is refused.
  // An approval of this very list for ANOTHER database does not count here.
  const elsewhere = applyText('approval-0.sql', approvalMigration(list.md5, '1'));
  assert.equal(elsewhere.status, 0, elsewhere.output);
  const otherDb = applyText('cand-other-db.sql', text);
  assert.match(otherDb.output, /HOLD_DROPS_NEED_APPROVAL/);
  assert.equal(applied(), false);
  assert.ok(list.databaseId && list.databaseId !== '1');
  const approved = applyText('approval-1.sql', approvalMigration(list.md5, list.databaseId));
  assert.equal(approved.status, 0, approved.output);
  const late = book('late-draft', { state: 'draft', sections: A() });
  assert.equal(holds(late), '100');
  const stale = applyText('cand-stale.sql', text);
  assert.notEqual(stale.status, 0);
  const relist = dropScript();
  assert.notEqual(relist.md5, list.md5);
  assert.match(stale.output, new RegExp(`HOLD_DROPS_NEED_APPROVAL: ${relist.count} booking hold\\(s\\) would drop \\(list md5 ${relist.md5}\\)`));
  assert.equal(applied(), false);
  assert.equal(holds(F.draftPlanned), '100', 'a refused apply changes nothing');
  // The owner approves the new list (a second approval migration); the switch-on applies.
  const approved2 = applyText('approval-2.sql', approvalMigration(relist.md5, relist.databaseId));
  assert.equal(approved2.status, 0, approved2.output);
  // Only the newest approval counts: re-approving the first list makes the second one stale again.
  assert.equal(applyText('approval-3.sql', approvalMigration(list.md5, list.databaseId)).status, 0);
  assert.match(applyText('cand-old-approval.sql', text).output, /HOLD_DROPS_NEED_APPROVAL/);
  assert.equal(applied(), false);
  assert.equal(applyText('approval-4.sql', approvalMigration(relist.md5, relist.databaseId)).status, 0);
  const ok = applyText('cand-ok.sql', text);
  assert.equal(ok.status, 0, ok.output);
  assert.equal(applied(), true);
  assert.equal(holds(late), '0', 'the approved drop happened');
  for (const role of ['authenticated', 'anon', 'service_role']) {
    assert.equal(scalar(`SELECT has_table_privilege('${role}', 'public.booking_confidence_switch_on_approval', 'INSERT,UPDATE,DELETE');`), 'f', role);
  }
  const again = applyText('cand-again.sql', text);
  assert.notEqual(again.status, 0);
  assert.match(again.output, /BOOKING_CONFIDENCE_PREFLIGHT: the switch-on has already run here/);
  console.log('[bconf] candidate: refused in autocommit, refused with no approval, with another database approval, with a stale approval (the list changed) and when an older list was re-approved later; applied once the newest approval matched; no API role can write approvals; a re-apply refused');

  // ---- AFTER: rule 7.
  const expectLevels = { sentPlanned: 'firm|true', sentUnplanned: 'maybe|true', revisedPlanned: 'firm|true', draftPlanned: '|false',
    keptMaybe: 'maybe|false', keptFirm: 'firm|false', drawn: '|false', likely: 'maybe|false', likelyDraft: 'maybe|false' };
  for (const [k, v] of Object.entries(expectLevels)) assert.equal(level(F[k], 'A'), v, `AFTER ${k} level|tag`);
  // The job drew all of A, so A owes nothing and stays blank (the job holds its own 100).
  assert.deepEqual([level(F.job, 'A'), level(F.job, 'B')], ['|false', 'maybe|false']);
  // Switch-on judges what is owed in the holds' own draw order: the order's 100 came off blank A, so A stays blank.
  assert.deepEqual([level(F.drawOrder, 'A'), level(F.drawOrder, 'B')], ['|false', 'firm|false']);
  assert.equal(logRows(F.sentPlanned), 'A:->firm:switch_on:system');
  assert.equal(logRows(F.sentUnplanned), 'A:->maybe:switch_on:system');
  assert.equal(logRows(F.likely), 'A:likely>maybe:likely_to_maybe:system');
  assert.equal(logRows(F.likelyDraft), 'A:likely>maybe:likely_to_maybe:system');
  assert.equal(logRows(F.draftPlanned), '');
  assert.equal(logRows(F.keptFirm), '');
  assert.equal(logRows(F.drawn), '');
  // A booking the switch-on marked moves its version (an open page must reload); an untouched one does not.
  assert.notEqual(scalar(`SELECT row_version FROM public.quotes WHERE id = '${F.sentPlanned}';`), versionBefore);
  assert.equal(scalar(`SELECT row_version FROM public.quotes WHERE id = '${F.keptFirm}';`), versionKept);
  console.log('[bconf] AFTER switch-on: sent+Planned and revised+Planned Firm, sent Maybe (tagged, logged); drafts, chosen levels and the drawn section kept; Likely -> Maybe');

  // Holds follow Firm.
  const expectAfter = { sentPlanned: '100', sentUnplanned: '0', revisedPlanned: '100', draftPlanned: '0', keptMaybe: '0',
    keptFirm: '100', drawn: '0', likely: '0', likelyDraft: '0', job: '0', drawOrder: '100' };
  for (const [k, v] of Object.entries(expectAfter)) assert.equal(holds(F[k]), v, `AFTER ${k} booking hold`);
  assert.equal(holds(F.job, 'job'), '100', 'AFTER the job still holds its own 100 (A is drawn by it; B is Maybe)');
  const after = holdMap(ids);
  const actual = Object.entries(before).filter(([k, v]) => Number(after[k] ?? 0) < Number(v)).length;
  assert.equal(actual, mine.length, 'the script listed exactly the holds that dropped');
  console.log('[bconf] AFTER holds: only Firm sections of sent or revised bookings hold; the drops are the listed ones');

  // A Firm draft holds nothing until Send; Firm -> Maybe releases at once; Maybe -> Firm holds at once.
  const n1 = book('new', { planned: false, state: 'draft', sections: A('firm') });
  assert.equal(holds(n1), '0', 'a Firm draft holds nothing');
  send(REP, n1);
  assert.equal(holds(n1), '100', 'Send makes the Firm hold');
  must(resave(REP, n1, { status: 'revised', change: { A: { confidence: 'maybe' } } }), 'Firm -> Maybe');
  assert.equal(holds(n1), '0', 'Firm -> Maybe releases at once');
  must(resave(REP, n1, { change: { A: { confidence: 'firm' } } }), 'Maybe -> Firm');
  assert.equal(holds(n1), '100', 'Maybe -> Firm holds at once');
  assert.equal(logRows(n1), `A:->firm:save:${REP},A:firm>maybe:save:${REP},A:maybe>firm:save:${REP}`);
  console.log('[bconf] AFTER hold sync: Firm draft 0, sent 100, Firm->Maybe 0, Maybe->Firm 100; each change logged with the rep');

  // The tag stays until the level changes or the rep marks it reviewed.
  must(resave(REP, F.sentPlanned, { status: 'revised' }), 'unchanged save');
  assert.equal(level(F.sentPlanned, 'A'), 'firm|true');
  must(resave(REP, F.sentPlanned, { change: { A: { confidence_reviewed: true } } }), 'reviewed');
  assert.equal(level(F.sentPlanned, 'A'), 'firm|false');
  assert.equal(logRows(F.sentPlanned), 'A:->firm:switch_on:system');
  assert.equal(holds(F.sentPlanned), '100');

  // Another rep cannot clear the switch-on tag without Revise.
  const tagNoRevise = resave(REP2, F.sentUnplanned, { change: { A: { confidence_reviewed: true } } });
  assert.ok(!tagNoRevise.ok && /CONFIDENCE_VIA_REVISE/.test(tagNoRevise.out), tagNoRevise.out);
  assert.deepEqual([level(F.sentUnplanned, 'A'), status(F.sentUnplanned)], ['maybe|true', 'sent']);
  // Q1: any rep may change a level via Revise, logged as that rep; nothing else, and not on a draft.
  must(resave(REP2, F.sentUnplanned, { status: 'revised', change: { A: { confidence: 'firm' } } }), "another rep's level change");
  assert.equal(levelOnly(F.sentUnplanned, 'A'), 'firm');
  assert.equal(holds(F.sentUnplanned), '100');
  assert.match(logRows(F.sentUnplanned), new RegExp(`A:maybe>firm:save:${REP2}$`));
  const rename = resave(REP2, F.sentUnplanned, { change: { A: { section_name: 'A2' } } });
  assert.ok(!rename.ok && /QUOTE_PRICE_ONLY_FOR_OTHER_REPS/.test(rename.out), rename.out);
  const draftOther = resave(REP2, F.draftPlanned, { change: { A: { confidence: 'firm' } } });
  assert.ok(!draftOther.ok && /NOT_QUOTE_OWNER/.test(draftOther.out), draftOther.out);
  const noRevise = resave(REP2, F.keptFirm, { change: { A: { confidence: 'maybe' } } });
  assert.ok(!noRevise.ok && /CONFIDENCE_VIA_REVISE/.test(noRevise.out), noRevise.out);
  assert.deepEqual([levelOnly(F.keptFirm, 'A'), status(F.keptFirm), holds(F.keptFirm)], ['firm', 'sent', '100']);
  console.log("[bconf] AFTER any rep: another rep's Revise changes the level (logged as them); a rename is refused; a draft stays owner-only");

  // A direct write, Likely, and a duplicate.
  const direct = psql(`${as(REP)} UPDATE public.quote_sections SET confidence = 'maybe' WHERE id = '${section(n1, 'A')}'; COMMIT;`, { allowFailure: true });
  assert.ok(direct.status !== 0 && /permission denied for table quote_sections/.test(direct.stderr), direct.stderr);
  assert.equal(levelOnly(n1, 'A'), 'firm');
  const likely = resave(REP, n1, { change: { A: { confidence: 'likely' } } });
  assert.ok(!likely.ok && /CONFIDENCE_INVALID/.test(likely.out), likely.out);
  const dup = must(rpc(REP, `public.duplicate_quote('${n1}', '${REP}', '${key('dup')}')`), 'duplicate');
  const dupId = dup.quote_id ?? dup.new_quote_id ?? dup.id;
  assert.ok(dupId, JSON.stringify(dup));
  assert.equal(scalar(`SELECT count(*) FILTER (WHERE confidence IS NOT NULL) || '/' || count(*) FROM public.quote_sections WHERE quote_id = '${dupId}';`), '0/1');
  console.log('[bconf] AFTER: a direct level write and Likely are refused; a duplicate starts blank');

  // An order draw comes off Maybe first (rule 9); the Firm hold follows at once.
  const n2 = book('draws', { planned: false, sections: [{ name: 'A', conf: 'firm', needed: '2027-06-01', qty: 100 },
    { name: 'B', conf: 'maybe', needed: '2027-05-01', qty: 50 }] });
  assert.equal(holds(n2), '100');
  const draw = (qty) => must(rpc(REP, `public.draw_down_quote('${n2}', '[{"product_id": "${product}", "quantity": ${qty}}]'::jsonb,
    '${REP}', '${key('draw')}', NULL, (SELECT row_version FROM public.quotes WHERE id = '${n2}'))`), `draw ${qty}`);
  draw(50);
  assert.equal(holds(n2), '100', 'a 50 order draw comes off the Maybe 50 first');
  draw(80);
  assert.equal(holds(n2), '20', 'the next 80 comes off Firm: 20 left held');
  console.log('[bconf] AFTER draws: 50 off Maybe (Firm still holds 100), then 80 more (Firm holds 20)');

  // A removed section is logged; a deleted booking releases its hold at once.
  const n3 = book('remove', { planned: false, sections: [{ name: 'A', conf: 'firm', needed: '2027-06-01', qty: 100 },
    { name: 'B', conf: 'firm', needed: '2027-05-01', qty: 50 }] });
  assert.equal(holds(n3), '150');
  must(resave(REP, n3, { status: 'revised', drop: ['B'] }), 'remove section B');
  assert.match(logRows(n3), new RegExp(`B:firm>-:save:${REP}$`));
  assert.equal(holds(n3), '100', 'the removed Firm section releases its hold');
  psql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${F.keptFirm}';`);
  assert.equal(holds(F.keptFirm), '0', 'a deleted booking holds nothing');
  console.log('[bconf] AFTER: a removed section is logged as going blank; a deleted booking releases its hold');

  // The sweep raises no orphan for a Firm hold on a booking without the Planned switch.
  psql('SELECT public.run_data_integrity_sweep();');
  assert.equal(scalar(`SELECT count(*) FROM public.integrity_alerts a JOIN public.inventory_holds h ON h.id = a.entity_id
    WHERE a.alert_type = 'orphan_quote_hold' AND a.resolved_at IS NULL AND h.source_id IN ('${n1}', '${n2}', '${F.sentUnplanned}');`), '0');
  console.log('[bconf] AFTER sweep: no orphan alert for Firm holds on bookings without the Planned switch');

  // ---- ROLLBACK.
  const reversed = applyText('reverse.sql', readFileSync(REVERSE, 'utf8'));
  assert.equal(reversed.status, 0, reversed.output);
  for (const [sig, m] of Object.entries(OLD_MD5)) assert.equal(md5Of(sig), m, `ROLLBACK ${sig}`);
  assert.equal(applied(), false);
  assert.equal(scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'quote_sections' AND column_name = 'confidence_set_at_switch_on';"), '0');
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname IN ('_booking_line_remaining', '_sync_booking_holds_on_status', '_sync_booking_holds_on_draw');"), '0');
  const expectRolled = { sentPlanned: '', sentUnplanned: 'firm', revisedPlanned: '', draftPlanned: '', keptMaybe: 'maybe', keptFirm: 'firm',
    drawn: '', likely: 'likely', likelyDraft: 'likely' };
  for (const [k, v] of Object.entries(expectRolled)) assert.equal(levelOnly(F[k], 'A'), v, `ROLLBACK ${k} level`);
  assert.deepEqual([levelOnly(F.job, 'A'), levelOnly(n1, 'A')], ['', 'firm']);
  const expectOld = { sentPlanned: '100', revisedPlanned: '100', draftPlanned: '100', keptMaybe: '100', likelyDraft: '100', job: '50', likely: '0' };
  for (const [k, v] of Object.entries(expectOld)) assert.equal(holds(F[k]), v, `ROLLBACK ${k} booking hold`);
  assert.equal(holds(n1), '0', 'ROLLBACK: a booking without the Planned switch holds nothing again');
  console.log('[bconf] ROLLBACK: old bodies and CHECK back; switch-on levels undone (a level a rep changed since is kept); Likely back; Planned holds back, drafts included');
  console.log('BOOKING_CONFIDENCE_PROOF_PASS');
} finally {
  if (!REUSE) removeContainer();
}
