/**
 * Cases for prove-field-before-stock-switch-real-schema.mjs (run through that file, never alone).
 * Every fixture is invented. Rules B1-B7 are docs/plans/2026-12-24-field-before-stock-switch-CONTRACT.md.
 * Each rule's scenario runs three times on fresh rows: before the migration, after it, and after its reverse.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The commit a proof ran on. "clean" only when git answered both questions.
export function checkout(dir) {
  const git = (...a) => { const x = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); return x.status === 0 ? x.stdout.trim() : null; };
  const [head, changes] = [git('rev-parse', 'HEAD'), git('status', '--porcelain')];
  if (!head || changes === null) return 'commit=UNKNOWN (git did not answer)';
  return `commit=${head}${changes ? ' WITH UNCOMMITTED CHANGES' : ' clean'}`;
}

export async function prove({ H, say, CASES, CANDIDATE }) {
  const { attempt, applyAsOneMessage, docker, id, NAME, psql, ROOT, scalar: val, USERS } = H;
  const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
  const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
  const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
  let seq = 0x9000;
  const nid = () => id((seq++).toString(16));
  const MAIN = 'Main Warehouse';
  const { admin: ADMIN, rep: REP, applicator: APP, driver: DRIVER } = USERS;
  const TUE = '2026-11-17'; const WED = '2026-11-18'; const THU = '2026-11-19';
  const at = (day) => `${day}T09:00:00-06:00`;

  function same(number, name, expected, observed) {
    CASES.push({ number, name, expected, observed, pass: expected === observed });
    say(`CASE ${number.padEnd(9)} ${expected === observed ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  }
  const rpc = (actor, expression, { commit = true, setup = '' } = {}) =>
    attempt(actor, `${setup}SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; RESET ROLE; v:=r::text;`, { commit });
  const code = (raw) => (raw.startsWith('ok|') ? 'ok' : raw.split(':')[0].split('|').at(-1));
  function call(actor, expression, label, setup = '') {
    const raw = rpc(actor, expression, { setup });
    assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
    return JSON.parse(raw.slice(3));
  }
  // Fixture writes no screen makes: triggers off for this transaction only.
  const asFixture = (sql) => psql(`BEGIN; SET LOCAL session_replication_role=replica; ${sql} COMMIT;`);
  const batchSwitch = (on) => psql(`UPDATE public.app_settings SET setting_value='${on}' WHERE setting_key='field_batch_stock_enabled';`);
  const container = (input) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input, allowFailure: true });

  // --- People, payers, rig -----------------------------------------------------------------------------------------
  const P1 = nid(); const P2 = nid(); const INACTIVE_ADMIN = nid(); const DENIED_REP = nid(); const OFFICE = nid(); const V = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${INACTIVE_ADMIN}','sg-inactive@example.invalid','{"full_name":"[SG] Inactive Admin","role":"admin"}'::jsonb),
      ('${DENIED_REP}','sg-denied@example.invalid','{"full_name":"[SG] Jobs Denied Rep","role":"sales_rep"}'::jsonb),
      ('${OFFICE}','sg-office@example.invalid','{"full_name":"[SG] Office","role":"office"}'::jsonb);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${V}','[SG] Rig','ground','active');`);
  asFixture(`UPDATE public.profiles SET is_active=false WHERE id='${INACTIVE_ADMIN}';
    UPDATE public.profiles SET role='office' WHERE id='${OFFICE}';
    UPDATE public.profiles SET denied_pages=ARRAY['jobs','lot-trace'] WHERE id='${DENIED_REP}';
    INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${P1}','[SG] Grower',true,1),('${P2}','[SG] Landlord',true,1);`);

  // --- Rows --------------------------------------------------------------------------------------------------------
  function mkService(rate) {
    const s = nid();
    asFixture(`INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,cost_per_acre_cents,is_active,bills_customer)
      VALUES ('${s}',${q(`[SG] Service ${s.slice(-4)}`)},${rate},500,true,true);`);
    return s;
  }
  function mkProduct({ max = null } = {}) {
    const p = nid();
    asFixture(`INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,
        tier3_price,is_active,is_rup,epa_registration,max_label_rate,max_label_rate_unit)
      VALUES ('${p}',${q(`[SG] Product ${p.slice(-4)}`)},'liquid','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,${q(`EPA-${p.slice(-4)}`)},
        ${max ?? 'NULL'},${max === null ? 'NULL' : "'gal/ac'"});`);
    psql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${p}','${MAIN}',1000,0,0) ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;`);
    return p;
  }
  const stock = (p) => Number(val(`SELECT quantity_available FROM public.inventory WHERE product_id='${p}' AND location='${MAIN}';`));
  // split: [[day it starts, customer who pays all]]
  function mkField(acres, { owner = P1, split = [], name = null } = {}) {
    const f = nid();
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${f}','${owner}',${q(name ?? `[SG] Field ${f.slice(-4)}`)},${acres},true,'IA');
      ${split.map(([from, who], n) => { const v = nid(); return `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',${n + 1},'${from}');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${v}','${who}',100000000,100000000);`; }).join('\n')}`);
    return f;
  }
  const GROWERS = val('SELECT id::text FROM public.vendors WHERE is_customer_source LIMIT 1;');
  let jobNo = 1;
  function mkJob({ fields, product, rate = 1, carrier = 10, service = null, supplied = false }) {
    const job = nid(); const line = nid();
    psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,application_service_id)
        VALUES ('${job}','SG-${String(jobNo++).padStart(3, '0')}','${P1}','${TUE}','scheduled','${APP}','${V}',${fields.reduce((s, f) => s + f.acres, 0)},${carrier ?? 'NULL'},'${ADMIN}',2027,${service ? `'${service}'` : 'NULL'});
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ${fields.map((f, i) => `('${job}','${f.id}',${f.acres},${i})`).join(',')};
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ('${line}','${job}','${product}',${rate * fields.reduce((s, f) => s + f.acres, 0)},'gal',${rate || 'NULL'},${rate ? "'gal'" : 'NULL'},${supplied ? `true,'${GROWERS}',0,0` : 'false,NULL,500,1250'},0,'${MAIN}');`);
    assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), 'batch');
    return { job, line, product, fields: fields.map((f) => f.id) };
  }
  const input = (J, amount) => ({ product_id: J.product, amount, unit: 'gal', job_id: J.job, job_chemical_id: J.line });
  function tank(J, amount, { finished = 200, leftover = 0, disposition = 'ran_dry' } = {}) {
    const load = nid();
    call(ADMIN, `public.confirm_field_load('${load}'::uuid,'${V}'::uuid,'[UNDO] Applicator',${finished},0,${leftover},'${disposition}',ARRAY['${J.job}'::uuid],
      ${q(JSON.stringify([input(J, amount)]))}::jsonb,'confirm-${load}')`, `confirm ${load}`);
    return load;
  }
  const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
  function passExpr(J, field, load, acres, { day = TUE, notes = null, left = null, rate = null, record = null, second = null } = {}) {
    const body = { applicator_id: APP, vehicle_id: V, start_at: at(day), end_at: at(day), field_id: field, extra_field_note: null, applied_acres: acres, notes,
      crew_member_ids: [], acres_left: left, resume_note: null, rup_values: [], start_weather: null, end_weather: null, ...(rate ? { carrier_rate_gpa: rate } : {}),
      segments: (acres ? (second ? [load, second] : [load]) : []).map((l) => ({ load_id: l, sprayed_revision_id: revision(l), observed_revision_id: revision(l), applied_acres: acres / (second ? 2 : 1) })) };
    return `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${record ? `'${record}'::uuid` : 'NULL'},
      ${record ? `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')` : 'NULL'},NULL,'pass-${nid()}')`;
  }
  const pass = (J, field, load, acres, opts = {}) => call(ADMIN, passExpr(J, field, load, acres, opts), 'pass').record_id;
  const closeExpr = (J) => `public.close_field_job('${J.job}'::uuid,'close-${nid()}')`;
  const start = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'proof correction','start-${nid()}')`, 'start').correction_id;
  const finishExpr = (J, correction) => `public.finish_field_job_correction('${J.job}'::uuid,'${correction}'::uuid,'finish-${nid()}')`;
  const fixExpr = (J, load, amount, key = `fix-${nid()}`) => `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'proof tank fix',${q(JSON.stringify([input(J, amount)]))}::jsonb,'${key}')`;
  // The same tank corrected again and again, in one session.
  const many = (J, load, times) => call(ADMIN, `pg_temp.many('${load}'::uuid,${q(JSON.stringify(input(J, 9)))}::jsonb)`, `${times} corrections`,
    `CREATE FUNCTION pg_temp.many(p_load uuid,p_input jsonb) RETURNS jsonb LANGUAGE plpgsql AS $many$ BEGIN FOR i IN 1..${times} LOOP
      PERFORM public.correct_field_load(p_load,(SELECT current_revision_id FROM public.field_loads WHERE id=p_load),'proof '||i,jsonb_build_array(p_input),'many-'||p_load||'-'||i);
    END LOOP; RETURN '{}'::jsonb; END $many$;`);
  const removeExpr = (record) => `public.review_field_work_pass('${record}'::uuid,'removed','proof removal',(SELECT entry_version FROM public.job_applied_records WHERE id='${record}'),'review-${nid()}')`;
  const ready = (J) => call(ADMIN, `public.field_job_billing_ready('${J.job}'::uuid)`, 'ready').reasons.map((r) => r.code).join('+') || 'ready';
  // One field, one tank, sprayed and closed.
  function closedJob({ acres = 10, service = null, split = [] } = {}) {
    const J = mkJob({ fields: [{ id: mkField(acres, { split }), acres }], product: mkProduct(), service });
    const load = tank(J, acres);
    const record = pass(J, J.fields[0], load, acres);
    call(ADMIN, closeExpr(J), 'close');
    return { J, load, record };
  }

  // --- save_job, as the job screen sends it: the job as stored, with one change --------------------------------------
  function saveExpr(job, { set = {}, fields = (x) => x, lines = (x) => x, shares = null, actor = ADMIN, key = `save-${nid()}` } = {}) {
    const j = JSON.parse(val(`SELECT to_jsonb(j) FROM public.jobs j WHERE id='${job}';`));
    const read = (table, cols) => JSON.parse(val(`SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT ${cols} FROM public.${table} WHERE job_id='${job}' ORDER BY id) x;`));
    const batch = j.stock_path === 'batch';
    const payload = { customer_id: j.customer_id, job_date: j.job_date, applicator_id: j.applicator_id, vehicle_id: j.vehicle_id, application_service_id: j.application_service_id,
      notes: j.notes, total_acres: j.total_acres, total_cost_cents: j.total_cost_cents, total_price_cents: j.total_price_cents,
      field_shares: shares ?? read('job_field_shares', 'field_id,customer_id,split_pct,is_primary'), ...(batch ? { chemicals_source_aware: true } : {}), ...set };
    const chems = lines(read('job_chemicals', `id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,warehouse,customer_supplied,sort_order${batch ? ',source_vendor_id' : ''}`));
    return `public.save_job('${job}'::uuid,${q(JSON.stringify(payload))}::jsonb||jsonb_build_object('expected_version',public.job_edit_version('${job}'::uuid)),
      ${q(JSON.stringify(fields(read('job_fields', 'field_id,acres_to_treat,sort_order'))))}::jsonb,${q(JSON.stringify(chems))}::jsonb,'${actor}'::uuid,'${key}')`;
  }
  const oneLine = (change) => ({ lines: (x) => x.map((l) => ({ ...l, ...change })) });

  // ---------------------------------------------------------------------------------------------------------------
  // The rules. Each returns one line of text; EXPECT holds what it must be before and after.
  // ---------------------------------------------------------------------------------------------------------------
  const LOCK = 'JOB_COMPLETED_CHEMICALS_LOCKED';
  const rules = {
    'B1a|Completed batch job, one thing changed on the job save': () => {
      const { J } = closedJob({ service: mkService(875) });
      const other = mkService(1200); const extra = mkField(5);
      const half = (x) => x.map((f) => ({ ...f, acres_to_treat: 5 }));
      const changes = { price: oneLine({ price_per_unit_cents: 100 }), 'rate and acres, same quantity': { ...oneLine({ rate_per_acre: 2 }), fields: half }, 'rate unit': oneLine({ rate_per_acre: 4, rate_unit: 'qt' }),
        'rate and quantity': oneLine({ rate_per_acre: 3, quantity: 30 }),
        customer: { set: { customer_id: P2 } }, season: { set: { job_date: '2027-11-17' } }, service: { set: { application_service_id: other } }, 'no service': { set: { application_service_id: null } },
        'half on another field': { fields: (x) => [...half(x), { field_id: extra, acres_to_treat: 5, sort_order: 1 }] },
        split: { shares: [{ field_id: J.fields[0], customer_id: P2, split_pct: 100, is_primary: true }] }, notes: { set: { notes: 'called the grower' } }, date: { set: { job_date: WED } } };
      return Object.entries(changes).map(([name, c]) => `${name} ${code(rpc(ADMIN, saveExpr(J.job, c), { commit: false })).replace(LOCK, 'locked')}`).join(', ');
    },
    'B1b|The same by a rep, and while the job is being corrected': () => {
      const { J } = closedJob(); const price = oneLine({ price_per_unit_cents: 100 });
      const rep = code(rpc(REP, saveExpr(J.job, { ...price, actor: REP }), { commit: false }));
      const repNotes = code(rpc(REP, saveExpr(J.job, { set: { notes: 'x' }, actor: REP }), { commit: false }));
      start(J);
      return `rep price ${rep}, rep notes ${repNotes}, in correction price ${code(rpc(ADMIN, saveExpr(J.job, price), { commit: false }))}, notes ${code(rpc(ADMIN, saveExpr(J.job, { set: { notes: 'x' } }), { commit: false }))}`;
    },
    'B1c|A field added to a completed job, and whether the job is still ready to bill': () => {
      const { J } = closedJob(); const first = ready(J); const extra = mkField(5);
      const saved = code(rpc(ADMIN, saveExpr(J.job, { fields: (x) => [{ ...x[0], acres_to_treat: 5 }, { field_id: extra, acres_to_treat: 5, sort_order: 1 }] })));
      const billing = ready(J); const start2 = start(J);
      return `${first}; add ${saved}, ${billing}; then a correction finishes ${code(rpc(ADMIN, finishExpr(J, start2)))}`;
    },
    'B1d|An open batch job, a retry of a save after the job closed, and an invoiced batch job': () => {
      const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct() });
      const save = saveExpr(J.job, oneLine({ price_per_unit_cents: 1500 }));
      const frozen = save.replace(`public.job_edit_version('${J.job}'::uuid)`, `${q(val(`SELECT public._job_edit_version('${J.job}'::uuid);`))}::jsonb`);
      const open = code(rpc(ADMIN, frozen)); pass(J, J.fields[0], tank(J, 10), 10); call(ADMIN, closeExpr(J), 'close');
      const again = rpc(ADMIN, frozen);
      asFixture(`UPDATE public.jobs SET status='invoiced' WHERE id='${J.job}';`);
      const invoiced = rpc(ADMIN, saveExpr(J.job, oneLine({ price_per_unit_cents: 100 })));
      const notes = rpc(ADMIN, saveExpr(J.job, { set: { notes: 'called the grower' } }), { commit: false });
      return `open ${open}, retry ${code(again)} replayed ${JSON.parse(again.slice(3)).replayed}, invoiced ${invoiced.startsWith('ok|') ? 'SAVED' : 'refused'}, invoiced notes only ${notes.startsWith('ok|') ? 'SAVED' : 'refused'}, price kept ${val(`SELECT price_per_unit_cents FROM public.job_chemicals WHERE job_id='${J.job}';`)}`;
    },
    'B1e|An invoiced batch job with no planned fields, lines or split; a rate moved by less than a hair; and the Primary payer switched': () => {
      const { J } = closedJob(); asFixture(`UPDATE public.jobs SET status='invoiced' WHERE id='${J.job}'; DELETE FROM public.job_chemicals WHERE job_id='${J.job}';
        DELETE FROM public.job_field_shares WHERE job_id='${J.job}'; DELETE FROM public.job_fields WHERE job_id='${J.job}';`);
      const invoiced = code(rpc(ADMIN, saveExpr(J.job, { set: { customer_id: P2 } }), { commit: false }));
      const x = closedJob(); asFixture(`UPDATE public.job_chemicals SET rate_per_acre=0.50000024996,quantity=5 WHERE job_id='${x.J.job}';`);
      const rate = (n) => code(rpc(ADMIN, saveExpr(x.J.job, { ...oneLine({ rate_per_acre: n }), set: { notes: 'called' } }), { commit: false }));
      const y = closedJob(); const shares = (first) => [P1, P2].map((c) => ({ field_id: y.J.fields[0], customer_id: c, split_pct: 50, is_primary: c === first }));
      asFixture(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${y.J.job}','${y.J.fields[0]}','${P1}',50,true),('${y.J.job}','${y.J.fields[0]}','${P2}',50,false);`);
      const primary = (c) => code(rpc(ADMIN, saveExpr(y.J.job, { shares: shares(c), set: { notes: 'called' } }), { commit: false }));
      return `invoiced customer ${invoiced}; same rate ${rate(0.50000024996)}, nearly the same ${rate(0.50000025004)}; same Primary ${primary(P1)}, other Primary ${primary(P2)}`;
    },
    'B2a|A sprayed tank of a closed job corrected to no product': () => {
      const p = mkProduct(); const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }, { id: mkField(10), acres: 10 }], product: p });
      const a = tank(J, 10); const b = tank(J, 10); const first = pass(J, J.fields[0], a, 10); pass(J, J.fields[1], b, 10); call(ADMIN, closeExpr(J), 'close');
      const c = start(J); const [was, rev] = [stock(p), revision(a)]; const key = `fix-${nid()}`;
      const fix = fixExpr(J, a, 0, key); const zero = code(rpc(ADMIN, fix));
      const moved = `stock +${stock(p) - was}, tank ${revision(a) === rev ? 'unchanged' : 'changed'}`;
      const done = code(rpc(ADMIN, finishExpr(J, c)));
      if (zero === 'ok') return `${zero}, ${moved}, finish ${done}`;
      const c2 = start(J); call(ADMIN, removeExpr(first), 'remove'); call(ADMIN, closeAcres(J, J.fields[0], 10), 'acres');
      const now = code(rpc(ADMIN, fix)); const again = code(rpc(ADMIN, fix));
      return `${zero}, ${moved}, finish ${done}; pass removed: ${now}, retry ${again}, stock +${stock(p) - was}, finish ${code(rpc(ADMIN, finishExpr(J, c2)))}`;
    },
    'B2b|Upstream tank to no product: the closed job sprayed only its leftover, or had product of its own': () => {
      const run = (own) => {
        const p = mkProduct(); const up = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p }); const J = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p });
        const a = tank(up, 10, { finished: 100, leftover: 50, disposition: 'carried' }); pass(up, up.fields[0], a, 5);
        const b = tank(J, own || 1, { finished: 50 }); if (!own) { call(ADMIN, fixExpr(J, b, 0), 'empty its own product while open');
          call(ADMIN, `public.record_field_load_leftover('${b}'::uuid,'${revision(b)}'::uuid,0,'ran_dry','left-${nid()}')`, 'leftover'); }
        pass(J, J.fields[0], b, 5); call(ADMIN, closeExpr(J), 'close'); const c = start(J); const was = stock(p);
        const zero = code(rpc(ADMIN, fixExpr(up, a, 0)));
        return `${zero} stock +${stock(p) - was} finish ${code(rpc(ADMIN, finishExpr(J, c)))}`;
      };
      return `leftover only ${run(0)}; own product ${run(5)}`;
    },
    'B2c|Still allowed: a closed job\'s tank nothing was sprayed from, a smaller amount, and an open job\'s tank': () => {
      const p = mkProduct(); const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: p });
      const a = tank(J, 10); const spare = tank(J, 10); pass(J, J.fields[0], a, 10); call(ADMIN, closeExpr(J), 'close'); const c = start(J);
      const unused = code(rpc(ADMIN, fixExpr(J, spare, 0))); const less = code(rpc(ADMIN, fixExpr(J, a, 8))); const done = code(rpc(ADMIN, finishExpr(J, c)));
      const O = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct() }); const o = tank(O, 10); pass(O, O.fields[0], o, 10);
      return `unused ${unused}, smaller ${less}, finish ${done}, open ${code(rpc(ADMIN, fixExpr(O, o, 0)))}`;
    },
    'B2d|The 100th and the 101st correction of a tank a closed job sprayed': () => {
      const run = (before) => { const { J, load, record } = closedJob(); const c = start(J); many(J, load, before); return { J, load, record, c }; };
      const a = run(99); const last = code(rpc(ADMIN, fixExpr(a.J, a.load, 8))); const filed = code(rpc(ADMIN, finishExpr(a.J, a.c)));
      const { J, load, record, c } = run(100); const was = stock(J.product); const zero = code(rpc(ADMIN, fixExpr(J, load, 0))); const moved = stock(J.product) - was;
      const done = code(rpc(ADMIN, finishExpr(J, c))); const out = `100th ${last}, finish ${filed}; 101st to no product ${zero}, stock +${moved}, finish ${done}`;
      if (zero === 'ok') return out;
      const c2 = start(J); const eight = () => code(rpc(ADMIN, fixExpr(J, load, 8))); const smaller = eight();
      pass(J, J.fields[0], load, 10, { record });
      return `${out}; 101st smaller ${smaller}; pass saved on the current mix: smaller ${eight()}, finish ${code(rpc(ADMIN, finishExpr(J, c2)))}`;
    },
    'B2e|A tank with 100, then 101 carried-in tanks behind it': () => {
      const p = mkProduct(); const up = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: p }); const J = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p });
      const spare = tank(up, 5, { finished: 50, leftover: 1, disposition: 'to_tote' }); const chain = Array.from({ length: 100 }, () => nid());
      call(ADMIN, `pg_temp.chain('{${chain}}'::uuid[],${q(JSON.stringify([input(up, 5)]))}::jsonb)`, '100 tanks', `CREATE FUNCTION pg_temp.chain(p_loads uuid[],p_inputs jsonb) RETURNS jsonb LANGUAGE plpgsql AS $chain$ DECLARE v uuid; BEGIN FOREACH v IN ARRAY p_loads LOOP
          PERFORM public.confirm_field_load(v,'${V}'::uuid,'[UNDO] Applicator',50,0,1,'carried',ARRAY['${up.job}'::uuid],p_inputs,'chain-'||v);
        END LOOP; RETURN '{}'::jsonb; END $chain$;`);
      const load = tank(J, 5, { finished: 50 });
      // Tanks confirmed in one transaction share a time, so the order they were carried in is set here.
      const carriedFrom = (to, from) => `UPDATE public.field_loads SET carried_in_from_load_id=${from ? `'${from}'` : 'NULL'},carried_in_gallons=${from ? 1 : 0} WHERE id='${to}';`;
      asFixture([...chain, load].map((to, n) => carriedFrom(to, chain[n - 1])).join('\n'));
      const record = pass(J, J.fields[0], load, 5); call(ADMIN, closeExpr(J), 'close'); const c = start(J);
      const at100 = code(rpc(ADMIN, fixExpr(J, load, 4))); const filed = code(rpc(ADMIN, finishExpr(J, c))); const c2 = start(J);
      asFixture(carriedFrom(chain[0], spare)); const was = stock(p);
      const fixed = code(rpc(ADMIN, fixExpr(J, load, 3))); const out = `100 behind it: fixed ${at100}, finish ${filed}; 101: fixed ${fixed}, stock +${stock(p) - was}, finish ${code(rpc(ADMIN, finishExpr(J, c2)))}`;
      if (fixed === 'ok') return out;
      pass(J, J.fields[0], load, 5, { record }); const saved = code(rpc(ADMIN, fixExpr(J, load, 3))); call(ADMIN, removeExpr(record), 'remove');
      return `${out}; pass saved again: ${saved}; pass removed: ${code(rpc(ADMIN, fixExpr(J, load, 3)))}`;
    },
    'B2f|A filed pass edited to no acres, then its tank, or the tank its tank was carried from, corrected to no product': () => {
      const own = (extra) => {
        const { J, load, record } = closedJob(); const c = start(J); pass(J, J.fields[0], load, 0, { record }); if (extra) many(J, load, 101); const was = stock(J.product);
        const zero = code(rpc(ADMIN, fixExpr(J, load, 0))); const moved = stock(J.product) - was; const done = code(rpc(ADMIN, finishExpr(J, c)));
        if (zero === 'ok') return `${zero} stock +${moved} finish ${done}`;
        const less = code(rpc(ADMIN, fixExpr(J, load, 7), { commit: false })); call(ADMIN, removeExpr(record), 'remove');
        return `${zero} stock +${moved} finish ${done}, smaller ${less}; pass removed: ${code(rpc(ADMIN, fixExpr(J, load, 0)))}`;
      };
      const carried = (amount) => {
        const p = mkProduct(); const up = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p }); const J = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p });
        const a = tank(up, 10, { finished: 100, leftover: 50, disposition: 'carried' }); pass(up, up.fields[0], a, 5); const b = tank(J, amount || 1, { finished: 50 });
        if (!amount) { call(ADMIN, fixExpr(J, b, 0), 'empty while open'); call(ADMIN, `public.record_field_load_leftover('${b}'::uuid,'${revision(b)}'::uuid,0,'ran_dry','left-${nid()}')`, 'leftover'); }
        const record = pass(J, J.fields[0], b, 5); call(ADMIN, closeExpr(J), 'close'); start(J); pass(J, J.fields[0], b, 0, { record });
        return code(rpc(ADMIN, fixExpr(up, a, 0), { commit: false }));
      };
      return `its tank ${own(false)} | after 101 corrections ${own(true)} | carried from, nothing else in it ${carried(0)}, product of its own ${carried(5)}`;
    },
    'B2g|A pass on two tanks, one carried into the other, edited to no acres; and a pass that was never filed': () => {
      const p = mkProduct(); const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: p }); const a = tank(J, 10, { finished: 100, leftover: 50, disposition: 'carried' }); const b = tank(J, 5, { finished: 50 });
      const record = pass(J, J.fields[0], a, 10, { second: b }); call(ADMIN, closeExpr(J), 'close'); start(J); pass(J, J.fields[0], a, 0, { record });
      const was = stock(p); const first = code(rpc(ADMIN, fixExpr(J, a, 0), { commit: false })); const second = code(rpc(ADMIN, fixExpr(J, b, 0), { commit: false })); const less = code(rpc(ADMIN, fixExpr(J, a, 8), { commit: false }));
      call(ADMIN, removeExpr(record), 'remove'); const gone = code(rpc(ADMIN, fixExpr(J, a, 0)));
      const K = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct() }); const [wrong, right] = [tank(K, 10), tank(K, 10)]; const never = pass(K, K.fields[0], wrong, 10); call(ADMIN, removeExpr(never), 'remove');
      pass(K, K.fields[0], right, 10); call(ADMIN, closeExpr(K), 'close'); const c = start(K);
      call(ADMIN, `public.review_field_work_pass('${never}'::uuid,'clear',NULL,(SELECT entry_version FROM public.job_applied_records WHERE id='${never}'),'review-${nid()}')`, 'restore'); pass(K, K.fields[0], wrong, 0, { record: never });
      return `the tank carried from ${first}, the other, which keeps what was carried in ${second}, smaller ${less}; pass removed: ${gone}, stock +${stock(p) - was} | never filed: ${code(rpc(ADMIN, fixExpr(K, wrong, 0)))}, finish ${code(rpc(ADMIN, finishExpr(K, c)))}`;
    },
    'B3|"Usage changed" on a finished correction': () => {
      const run = (edit) => { const x = closedJob({ split: [['2026-01-01', P1], [WED, P2]] }); const c = start(x.J); edit(x); return call(ADMIN, finishExpr(x.J, c), 'finish').usage_changed; };
      return `other payer ${run((x) => pass(x.J, x.J.fields[0], x.load, 10, { day: WED, record: x.record }))}, notes only ${run((x) => pass(x.J, x.J.fields[0], x.load, 10, { notes: 'dusty', record: x.record }))}, nothing ${
        run(() => {})}, fewer acres ${run((x) => { call(ADMIN, closeAcres(x.J, x.J.fields[0], 0), 'c'); pass(x.J, x.J.fields[0], x.load, 9, { record: x.record }); })}`;
    },
    'B3b|"Usage changed" when only one input of the bill moves': () => {
      const corrected = (J, edit) => { const c = start(J); edit(); return call(ADMIN, finishExpr(J, c), 'finish').usage_changed; };
      const dated = [['2026-01-01', P1], [WED, P2]];
      // Two passes on one field, on days with other payers, from tanks holding other amounts; the office bills what was used.
      const swap = (one, two, move) => {
        const J = mkJob({ fields: [{ id: mkField(20, { split: dated }), acres: 20 }], product: mkProduct() }); const f = J.fields[0];
        const [a, b] = [tank(J, one, { finished: 100 }), tank(J, two, { finished: 100 })];
        const [x, y] = [pass(J, f, a, 10), pass(J, f, b, 10, { day: WED })]; call(ADMIN, closeExpr(J), 'close'); decide(J, 'actual');
        return corrected(J, () => { if (move) { pass(J, f, a, 10, { day: WED, record: x }); pass(J, f, b, 10, { day: TUE, record: y }); } });
      };
      // Two equal fields from one tank, sprayed on days with other payers; the days are swapped, so each payer has the other field.
      const fields = () => {
        const J = mkJob({ fields: [10, 10].map((acres) => ({ id: mkField(acres, { split: dated }), acres })), product: mkProduct() }); const load = tank(J, 20); const [f, g] = J.fields;
        const [x, y] = [pass(J, f, load, 10), pass(J, g, load, 10, { day: WED })]; call(ADMIN, closeExpr(J), 'close');
        return corrected(J, () => { pass(J, f, load, 10, { day: WED, record: x }); pass(J, g, load, 10, { day: TUE, record: y }); });
      };
      const day = (first, from, to) => {
        const J = mkJob({ fields: [{ id: mkField(20), acres: 20 }], product: mkProduct() }); const load = tank(J, 20); if (first) pass(J, J.fields[0], load, 10);
        const y = pass(J, J.fields[0], load, first ? 10 : 20, { day: from }); call(ADMIN, closeExpr(J), 'close');
        return corrected(J, () => pass(J, J.fields[0], load, first ? 10 : 20, { day: to, record: y }));
      };
      const sliver = () => {
        const f = mkField(20); const J = mkJob({ fields: [{ id: f, acres: 20 }], product: mkProduct() }); const load = tank(J, 20);
        [['2026-01-01', 50000000], [THU, 50000001]].forEach(([from, share], n) => { const v = nid(); asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',${n + 1},'${from}');
          INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${v}','${P1}',${share},${share}),('${v}','${P2}',${100000000 - share},${100000000 - share});`); });
        pass(J, f, load, 10); const y = pass(J, f, load, 10, { day: WED }); call(ADMIN, closeExpr(J), 'close');
        return corrected(J, () => pass(J, f, load, 10, { day: THU, record: y }));
      };
      // The grower's own product, no planned rate, on a job that bills its service.
      const grower = (to) => {
        const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct(), service: mkService(875), rate: 0, supplied: true }); const load = tank(J, 4); pass(J, J.fields[0], load, 10); call(ADMIN, closeExpr(J), 'close');
        return corrected(J, () => { if (to) call(ADMIN, fixExpr(J, load, to), 'fix'); });
      };
      return `tanks swapped ${swap(5, 25, true)}, by a hair ${swap(10.00001, 10.00009, true)}, not swapped ${swap(5, 25, false)}; fields swapped ${fields()}; first day ${day(false, TUE, WED)}, a later day ${
        day(true, WED, THU)}; sliver of a split ${sliver()}; grower's own 4 to 5 ${grower(5)}, left at 4 ${grower(0)}`;
    },
    'B4|Acres left after the office closed some, for the office, the crew and the mixer': () => {
      const make = (acres, sprayed, left) => { const J = mkJob({ fields: [{ id: mkField(acres), acres }], product: mkProduct() }); const load = tank(J, sprayed); return { J, f: J.fields[0], load, sprayed, left, record: pass(J, J.fields[0], load, sprayed, { left }) }; };
      const state = (x) => { const read = (who) => { const w = call(who, `public.get_field_job_work('${x.J.job}'::uuid)`, 'work'); return `${w.fields[0].closed_acres} closed ${w.fields[0].acres_left} left${w.close_blockers.includes('Reported acres remain open.') ? ' open' : ''}`; };
        const [office, crew] = [read(ADMIN), read(APP)]; const mixer = val(`SELECT set_config('request.jwt.claims','{"sub":"${APP}","role":"authenticated"}',false); SELECT acres_left FROM public.get_mixable_jobs() WHERE job_id='${x.J.job}';`).split('\n').at(-1);
        return `${office}${crew === office ? '' : ` (crew ${crew})`}, mixer ${Number(mixer)} ${code(rpc(ADMIN, closeExpr(x.J), { commit: false }))}`; };
      const again = (x, notes) => pass(x.J, x.f, x.load, x.sprayed, { left: x.left, notes, record: x.record }); const shut = (x) => call(ADMIN, closeAcres(x.J, x.f, 5), 'close acres');
      const a = make(15, 10, 5); shut(a); const closed = state(a); again(a, 'south wind'); const saved = state(a); shut(a); const twice = state(a);
      const b = make(15, 10, 0); shut(b); again(b, 'south wind');
      return `5 closed: ${closed}; pass saved again: ${saved}; closed again: ${twice}; nothing reported left, pass saved again: ${state(b)}`;
    },
    'B5|Label comparison of a pass with no rate': () => {
      const p = mkProduct({ max: 0.5 }); const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }, { id: mkField(10), acres: 10 }], product: p, carrier: null });
      const load = tank(J, 20); pass(J, J.fields[0], load, 10); const rated = pass(J, J.fields[1], load, 10, { rate: 10 });
      const u = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage');
      return `not compared ${u.label_unchecked.map((x) => (x.record_id === rated ? 'rated' : 'no rate')).join('+') || 'none'}, over ${u.label_over.map((x) => (x.record_id === rated ? 'rated' : 'no rate')).join('+') || 'none'}`;
    },
    'B5b|Label comparison of a product carried in from a tank it was entered on in a unit with no stock amount': () => {
      const run = (own) => { const p = mkProduct({ max: own ? 1.5 : 5 }); const up = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: p }); const J = mkJob({ fields: [{ id: mkField(5), acres: 5 }], product: own ? p : mkProduct() });
      const a = tank(up, 10, { finished: 100, leftover: 50, disposition: 'carried' }); pass(up, up.fields[0], a, 5); const b = tank(J, own || 5, { finished: 50 }); pass(J, J.fields[0], b, 5);
      const list = () => { const u = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage'); return `${u.label_unchecked.filter((x) => x.product_id === p).length} not compared, ${u.label_over.filter((x) => x.product_id === p).length} over`; };
      const known = list(); asFixture(`UPDATE public.field_load_inputs SET input_unit='lb',stock_amount=NULL,conversion_missing=true WHERE load_id='${a}';`);
      return `gallons ${known}; pounds of a liquid ${list()}`; };
      return `carried only: ${run(0)} | on top of its own over the maximum: ${run(20)}`;
    },
    'B6|A lot save sent twice': () => {
      const run = (then) => {
        const x = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x.record}';`); const save = lotExpr(rec, x.J.product, 'LOT-6');
        const first = code(rpc(ADMIN, save)); then(x); const again = code(rpc(ADMIN, save));
        return `${first}/${again} (${val(`SELECT count(*) FROM public.application_record_lots WHERE application_record_id='${rec}';`)} lot)`;
      };
      const day = (x) => pass(x.J, x.J.fields[0], x.load, 10, { day: WED, record: x.record });
      return `at once ${run(() => {})}, during a correction ${run((x) => { start(x.J); day(x); })}, after a correction that kept the record ${run((x) => { call(ADMIN, finishExpr(x.J, start(x.J)), 'finish'); })
        }, after one that filed it again ${run((x) => { const c = start(x.J); day(x); call(ADMIN, finishExpr(x.J, c), 'finish'); })}`;
    },
    'B6b|A repeated lot save whose receipt is cleared while it is being answered': () => {
      const x = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x.record}';`); const save = lotExpr(rec, x.J.product, 'LOT-6B');
      call(ADMIN, save, 'lots'); const c = start(x.J); pass(x.J, x.J.fields[0], x.load, 10, { day: WED, record: x.record }); call(ADMIN, finishExpr(x.J, c), 'finish');
      // The receipt is read, then another session's cleanup removes it: the check answers and the row is gone.
      return code(attempt(ADMIN, `ALTER FUNCTION public.check_idempotency_intent(text,text,uuid,text) RENAME TO check_idempotency_intent_real;
        CREATE FUNCTION public.check_idempotency_intent(p_key text,p_operation text,p_actor uuid,p_fingerprint text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $gone$
          DECLARE v jsonb; BEGIN v:=public.check_idempotency_intent_real(p_key,p_operation,p_actor,p_fingerprint); DELETE FROM public.idempotency_keys WHERE idempotency_key=p_key; RETURN v; END $gone$;
        SET LOCAL ROLE authenticated; SELECT ${save} INTO r; RESET ROLE; v:=r::text;`, { commit: false }));
    },
    'B6c|A lot save repeated after a correction the clock puts before it, and one made after a correction': () => {
      const x = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x.record}';`); const save = lotExpr(rec, x.J.product, 'LOT-6C'); call(ADMIN, save, 'lots');
      const c = start(x.J); pass(x.J, x.J.fields[0], x.load, 10, { day: WED, record: x.record }); call(ADMIN, finishExpr(x.J, c), 'finish');
      asFixture(`UPDATE public.application_record_history SET archived_at=archived_at-interval '1 day' WHERE application_record_id='${rec}';`);
      const back = code(rpc(ADMIN, save)); const later = lotExpr(rec, x.J.product, 'LOT-6D'); const once = code(rpc(ADMIN, later)); return `clock set back ${back}; made after it ${once}/${code(rpc(ADMIN, later))}`;
    },
    'B7|Field names in the lot search': () => {
      const p = mkProduct(); const tag = nid().slice(-4); const North = `North ${tag}`; const lot = `LOT-${tag}`;
      const [a, twin, plain] = [mkField(10, { name: North }), mkField(10, { name: North }), mkField(10, { name: `Plain ${tag}` })];
      asFixture(`UPDATE public.fields SET legal_description='NW 1-1-1',county='Polk' WHERE id='${a}'; UPDATE public.fields SET fsa_farm_number='77' WHERE id='${twin}';`);
      const J = mkJob({ fields: [a, twin, plain].map((f) => ({ id: f, acres: 10 })), product: p }); const load = tank(J, 30, { finished: 300 });
      const records = J.fields.map((f) => pass(J, f, load, 10)); call(ADMIN, closeExpr(J), 'close');
      const recordOf = (r) => val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${r}';`);
      records.forEach((r) => call(ADMIN, lotExpr(recordOf(r), p, lot), 'lot'));
      const trace = () => JSON.parse(val(`SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',false); SELECT jsonb_agg((CASE WHEN x.lot_cleared THEN 'old ' ELSE '' END)||x.field_names ORDER BY x.lot_cleared,x.field_names) FROM public.get_lot_application_trace('${lot}') x;`).split('\n').at(-1)).join(' ; ').replaceAll(tag, '#');
      const first = trace(); const c = start(J); pass(J, a, load, 10, { day: WED, record: records[0] }); call(ADMIN, finishExpr(J, c), 'finish');
      asFixture(`UPDATE public.fields SET field_name='Creek ${tag}' WHERE id='${a}';`);
      return `${first} | renamed: ${trace()}`;
    },
    'B7b|Lot search: fields alike in every detail, a name stored with a space, and a field renamed before its record was archived': () => {
      const tag = nid().slice(-4); const lot = `LOT-${tag}`; const p = mkProduct(); const name = (n) => `${n} ${tag}`;
      const [late, early, east, spaced, renamed] = [name('Same'), name('Same'), name('East'), name('Spaced'), name('First')].map((n) => mkField(10, { name: n }));
      asFixture(`UPDATE public.fields SET created_at='2026-01-02' WHERE id='${late}'; UPDATE public.fields SET created_at='2026-01-01' WHERE id='${early}'; UPDATE public.fields SET field_name=field_name||' ' WHERE id='${spaced}';`);
      const ids = [late, early, east, spaced, renamed]; const J = mkJob({ fields: ids.map((id) => ({ id, acres: 10 })), product: p }); const load = tank(J, 50, { finished: 500 });
      const records = ids.map((f) => pass(J, f, load, 10)); call(ADMIN, closeExpr(J), 'close');
      records.forEach((x) => call(ADMIN, lotExpr(val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x}';`), p, lot), 'lot'));
      asFixture(`UPDATE public.fields SET field_name='${name('Second')}' WHERE id='${renamed}';`);
      const c = start(J); pass(J, renamed, load, 10, { day: WED, record: records[4] }); pass(J, spaced, load, 10, { day: WED, record: records[3] }); call(ADMIN, finishExpr(J, c), 'finish');
      const rows = JSON.parse(val(`SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',false); SELECT jsonb_object_agg(CASE x.id ${ids.map((f, n) => `WHEN '${f}' THEN '${['set up second', 'set up first', 'east', 'spaced', 'renamed'][n]}'`).join(' ')} END,x.names) FROM (
        SELECT COALESCE((SELECT f.field_id FROM public.application_record_fields f WHERE NOT t.lot_cleared AND f.application_record_id=t.application_record_id LIMIT 1),
          (SELECT (h.fields->0->>'field_id')::uuid FROM public.application_record_history h WHERE t.lot_cleared AND h.application_record_id=t.application_record_id LIMIT 1)) AS id,t.field_names AS names
          FROM public.get_lot_application_trace('${lot}') t) x;`).split('\n').at(-1));
      return Object.entries(rows).map(([k, v]) => `${k}: [${v.replaceAll(tag, '#')}]`).sort().join(', ');
    },
    'B7c|Lot search: one of two same-named fields was sold after its lot was archived': () => {
      const tag = nid().slice(-4); const lot = `LOT-${tag}`; const p = mkProduct(); const [a, b] = [1, 2].map(() => mkField(10, { name: `Twin ${tag}` }));
      const J = mkJob({ fields: [a, b].map((id) => ({ id, acres: 10 })), product: p }); const load = tank(J, 20); const records = [a, b].map((f) => pass(J, f, load, 10)); call(ADMIN, closeExpr(J), 'close');
      records.forEach((x) => call(ADMIN, lotExpr(val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x}';`), p, lot), 'lot'));
      const c = start(J); pass(J, a, load, 10, { day: WED, record: records[0] }); call(ADMIN, finishExpr(J, c), 'finish');
      const trace = () => JSON.parse(val(`SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',false); SELECT jsonb_agg((CASE WHEN x.lot_cleared THEN 'old ' ELSE '' END)||x.field_names ORDER BY x.lot_cleared) FROM public.get_lot_application_trace('${lot}') x;`).split('\n').at(-1)).join(' ; ').replaceAll(tag, '#');
      asFixture(`UPDATE public.fields SET customer_id='${P2}' WHERE id='${a}';`); const one = trace(); asFixture(`UPDATE public.fields SET customer_id='${P2}' WHERE id='${b}';`);
      return `one sold: ${one} | both sold: ${trace()}`;
    },
    'B7d|Lot search: both records moved to other fields and both fields sold; and one county name in two states': () => {
      const tag = nid().slice(-4); const lot = `LOT-${tag}`; const p = mkProduct(); const [a, b, c, d] = ['Twin', 'Twin', 'East', 'West'].map((n) => mkField(10, { name: `${n} ${tag}` }));
      const J = mkJob({ fields: [a, b, c, d].map((f) => ({ id: f, acres: 10 })), product: p }); const load = tank(J, 20); const records = [a, b].map((f) => pass(J, f, load, 10)); [c, d].forEach((f) => call(ADMIN, closeAcres(J, f, 10), 'acres')); call(ADMIN, closeExpr(J), 'close');
      records.forEach((x) => call(ADMIN, lotExpr(val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${x}';`), p, lot), 'lot'));
      const fix = start(J); [c, d].forEach((f, n) => pass(J, f, load, 10, { record: records[n] })); [a, b].forEach((f) => call(ADMIN, closeAcres(J, f, 10), 'acres')); call(ADMIN, finishExpr(J, fix), 'finish');
      const trace = () => JSON.parse(val(`SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',false); SELECT jsonb_agg((CASE WHEN x.lot_cleared THEN 'old ' ELSE '' END)||x.field_names ORDER BY x.field_names) FROM public.get_lot_application_trace('${lot}') x;`).split('\n').at(-1)).join(' ; ').replaceAll(tag, '#');
      asFixture(`UPDATE public.fields SET customer_id='${P2}' WHERE id IN ('${a}','${b}');`); const sold = trace();
      asFixture(`UPDATE public.fields SET county='Lake' WHERE id IN ('${a}','${b}'); UPDATE public.fields SET state='IL' WHERE id='${b}';`);
      return `both moved and sold: ${sold} | two states: ${trace()}`;
    },
    // The real billing actions. Stock follows the tanks alone: no invoice moves it, and each bill is the preview of that moment.
    'B8a|Two payers, one tank: billed, tank fixed while invoiced, sent back, billed for what was used, sent back, tank put back, billed again': () => {
      const [f, g] = [mkField(10), mkField(10, { split: [['2026-01-01', P2]] })]; const J = mkJob({ fields: [f, g].map((id_) => ({ id: id_, acres: 10 })), product: mkProduct(), service: mkService(875) });
      const load = tank(J, 20); pass(J, f, load, 10); pass(J, g, load, 10); call(ADMIN, closeExpr(J), 'close');
      const B = billing(J); const steps = [];
      const old = B.preview().state; steps.push(`billed ${B.make()}`);
      steps.push(`price ${code(rpc(ADMIN, saveExpr(J.job, oneLine({ price_per_unit_cents: 1 })))) === 'ok' ? 'SAVED' : 'refused'}, tank ${code(rpc(ADMIN, fixExpr(J, load, 24)))}, second bill ${code(rpc(ADMIN, B.makeExpr(old)))}`);
      let c = start(J); call(ADMIN, fixExpr(J, load, 24), 'fix'); steps.push(`fixed to 24, marked ${call(ADMIN, finishExpr(J, c), 'finish').usage_changed}, ${B.live()}`);
      steps.push(`back ${B.back()}, not decided ${ready(J)}`); decide(J, 'actual');
      steps.push(`old review ${code(rpc(ADMIN, B.makeExpr(old)))}, billed ${B.make()}`);
      steps.push(`back ${B.back()}`); c = start(J); call(ADMIN, fixExpr(J, load, 20), 'fix'); steps.push(`put back, marked ${call(ADMIN, finishExpr(J, c), 'finish').usage_changed}, billed ${B.make()}`);
      return steps.join('; ');
    },
    'B8b|Sent back while a correction is open; then the pass moves to a day another customer pays; then the tank is emptied': () => {
      const { J, load, record } = closedJob({ split: [['2026-01-01', P1], [WED, P2]] }); const B = billing(J); const steps = [`billed ${B.make()}`];
      let c = start(J); steps.push(`back ${B.back()}, nothing changed, marked ${call(ADMIN, finishExpr(J, c), 'finish').usage_changed}, billed ${B.make()}`);
      c = start(J); pass(J, J.fields[0], load, 10, { day: WED, record }); steps.push(`moved, marked ${call(ADMIN, finishExpr(J, c), 'finish').usage_changed}, ${B.live()}; back ${B.back()}, billed ${B.make()}`);
      steps.push(`price after a bill ${code(rpc(ADMIN, saveExpr(J.job, oneLine({ price_per_unit_cents: 1 })), { commit: false })) === 'ok' ? 'SAVED' : 'refused'}, after it is sent back ${B.back()} ${code(rpc(ADMIN, saveExpr(J.job, oneLine({ price_per_unit_cents: 1 })), { commit: false }))}`);
      start(J); steps.push(`emptied ${code(rpc(ADMIN, fixExpr(J, load, 0)))}, stock ${stock(J.product)}`);
      return steps.join('; ');
    },
  };
  function decide(J, choice) {
    const line = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage').products.find((l) => l.product_id === J.product);
    if (line.flagged) call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${J.product}'::uuid,'${choice}',${q(line.state)},NULL,NULL,'decide-${nid()}')`, 'decide');
  }
  // One job's bills, as the office makes them. Every answer names the stock left, and that the ledger's rows add up to what the tanks took.
  function billing(J) {
    const preview = () => call(ADMIN, `public.preview_field_job_invoices('${J.job}'::uuid)`, 'preview');
    const makeExpr = (state) => `public.invoice_field_job('${J.job}'::uuid,'${state}',NULL,'make-${nid()}')`;
    const left = () => { const now = stock(J.product); const moved = Number(val(`SELECT COALESCE(sum(CASE WHEN from_location='${MAIN}' THEN -quantity WHEN to_location='${MAIN}' THEN quantity END),0) FROM public.inventory_transactions WHERE product_id='${J.product}';`));
      return `stock ${now}${1000 + moved === now ? '' : ` BUT ITS LEDGER SAYS ${1000 + moved}`}`; };
    const live = () => `${val(`SELECT COALESCE(string_agg(CASE i.customer_id WHEN '${P1}' THEN 'grower ' WHEN '${P2}' THEN 'landlord ' END||i.total_amount_cents,' + ' ORDER BY i.customer_id),'none') FROM public.invoices i
      WHERE i.job_id='${J.job}' AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL;`)}, ${left()}`;
    const make = () => { const p = preview(); const made = call(ADMIN, makeExpr(p.state), 'make'); const lines = Number(val(`SELECT sum(ii.extended_cents) FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id='${J.job}' AND i.status='unposted';`));
      return `${live()}${made.total_cents === p.total_cents && lines === p.total_cents ? '' : ` BUT THE PREVIEW SAID ${p.total_cents}`}`; };
    const back = () => { const { set } = call(ADMIN, `public.get_field_job_invoices('${J.job}'::uuid)`, 'look');
      call(ADMIN, `public.return_field_job_invoices('${J.job}'::uuid,'${set.invoice_group_id}'::uuid,'${set.group_state}','wrong amount','back-${nid()}')`, 'back'); return live(); };
    return { preview, makeExpr, make, back, live };
  }
  function closeAcres(J, field, acres) { return `public.close_field_remaining_acres('${J.job}'::uuid,'${field}'::uuid,${acres},'office closed them','acres-${nid()}')`; }
  // Everything the editor sends is fixed when it is built, so sending it twice is one save and its retry.
  function lotExpr(rec, product, lot) {
    const version = call(ADMIN, `public.get_application_record_lot_state('${rec}'::uuid)`, 'lot state').version;
    return `public.set_application_record_lots('${rec}'::uuid,${q(JSON.stringify([{ product_id: product, lot_number: lot, quantity_from_lot: 1, unit: 'gal' }]))}::jsonb,NULL,'{}'::jsonb,'lots-${nid()}',${q(version)})`;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // An ordinary job (switch off): save, edit, start, complete, edit, invoice. Every row it leaves, with ids, times and
  // run-only names replaced by their order of appearance, must be the same text before and after.
  // ---------------------------------------------------------------------------------------------------------------
  function ordinary() {
    batchSwitch('false');
    const product = mkProduct(); const service = mkService(875); const f1 = mkField(12.5); const f2 = mkField(7.25);
    const steps = [];
    const step = (name, raw) => { steps.push(`${name} ${code(raw)}`); return raw; };
    const created = step('save', rpc(ADMIN, `public.save_job(NULL,${q(JSON.stringify({ customer_id: P1, job_date: TUE, applicator_id: APP, vehicle_id: V, application_service_id: service, notes: 'ordinary', total_acres: 19.75,
      total_cost_cents: 0, total_price_cents: 0, field_shares: [{ field_id: f1, customer_id: P1, split_pct: 60, is_primary: true }, { field_id: f1, customer_id: P2, split_pct: 40, is_primary: false }, { field_id: f2, customer_id: P1, split_pct: 100, is_primary: true }] }))}::jsonb,
      ${q(JSON.stringify([{ field_id: f1, acres_to_treat: 12.5, sort_order: 0 }, { field_id: f2, acres_to_treat: 7.25, sort_order: 1 }]))}::jsonb,
      ${q(JSON.stringify([{ product_id: product, quantity: 19.75, unit: 'gal', rate_per_acre: 1, rate_unit: 'gal', cost_per_unit_cents: 500, price_per_unit_cents: 1337, warehouse: MAIN, customer_supplied: false, sort_order: 0 }]))}::jsonb,
      '${ADMIN}'::uuid,'ord-${nid()}')`));
    const job = JSON.parse(created.slice(3)).job_id;
    step('edit', rpc(ADMIN, saveExpr(job, { set: { notes: 'edited' }, ...oneLine({ price_per_unit_cents: 1338 }) })));
    step('start', rpc(ADMIN, `public.start_job('${job}'::uuid,'${ADMIN}'::uuid,'ord-${nid()}')`));
    step('complete', rpc(ADMIN, `public.complete_job('${job}'::uuid,'{}'::jsonb,'${ADMIN}'::uuid,'ord-${nid()}')`));
    step('done notes', rpc(ADMIN, saveExpr(job, { set: { notes: 'after' } })));
    step('done quantity', rpc(ADMIN, saveExpr(job, oneLine({ rate_per_acre: 2, quantity: 39.5 }))));
    step('done price', rpc(ADMIN, saveExpr(job, oneLine({ price_per_unit_cents: 1400 }))));
    step('done acres', rpc(ADMIN, saveExpr(job, { fields: (x) => x.map((f) => ({ ...f, acres_to_treat: f.field_id === f1 ? 13.5 : 6.25 })) })));
    asFixture(`INSERT INTO public.application_record_lots(application_record_id,product_id,lot_number,quantity_from_lot,unit) SELECT id,'${product}','ORD-${job}',1,'gal' FROM public.application_records WHERE source_id='${job}' LIMIT 1;`);
    asFixture(`UPDATE public.fields SET field_name=(SELECT field_name FROM public.fields WHERE id='${f1}') WHERE id='${f2}';`);
    const trace = val(`SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',false); SELECT jsonb_agg(x.field_names) FROM public.get_lot_application_trace('ORD-${job}') x;`).split('\n').at(-1);
    step('invoice', rpc(ADMIN, `public.transfer_job_to_invoice('${job}'::uuid,'${ADMIN}'::uuid,'ord-${nid()}')`));
    step('invoiced edit', rpc(ADMIN, saveExpr(job, oneLine({ price_per_unit_cents: 1 }))));
    const rows = (table, where) => val(`SELECT COALESCE(jsonb_agg(x.r ORDER BY x.k),'[]'::jsonb) FROM (SELECT to_jsonb(t) AS r, concat_ws('|',to_jsonb(t)->>'sort_order',to_jsonb(t)->>'split_pct',to_jsonb(t)->>'extended_cents',to_jsonb(t)->>'transaction_type',to_jsonb(t)->>'customer_id') AS k FROM public.${table} t WHERE ${where}) x;`);
    const inv = `SELECT id FROM public.invoices WHERE job_id='${job}'`;
    const all = [rows('jobs', `id='${job}'`), rows('job_fields', `job_id='${job}'`), rows('job_field_shares', `job_id='${job}'`), rows('job_chemicals', `job_id='${job}'`),
      rows('application_records', `source_id='${job}'`), rows('application_record_fields', `application_record_id IN (SELECT id FROM public.application_records WHERE source_id='${job}')`),
      rows('inventory', `product_id='${product}'`), rows('inventory_transactions', `product_id='${product}'`), rows('invoices', `job_id='${job}'`), rows('invoice_items', `invoice_id IN (${inv})`),
      rows('invoice_shares', `invoice_id IN (${inv})`), rows('commissions', `job_id='${job}'`), trace].join('\n');
    const ids = new Map();
    const plain = all.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => { if (!ids.has(u)) ids.set(u, `u${ids.size}`); return ids.get(u); })
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(\+\d{2}:\d{2}|Z)?/g, 'time').replace(/"(job_number|invoice_number|record_number)": "[^"]*"/g, '"$1": "no"')
      .replace(/(\[SG\] (?:Product|Service|Field)) [0-9a-f]{4}/g, '$1').replace(/EPA-[0-9a-f]{4}/g, 'EPA').replace(/(JOB|INV|APP|AR|Job #?|#)-?\d[\d-]*/g, 'no');
    const money = val(`SELECT string_agg(i.total_amount_cents::text,'+' ORDER BY i.total_amount_cents) FROM public.invoices i WHERE i.job_id='${job}';`);
    batchSwitch('true');
    return { steps: steps.join(', '), plain, summary: `${all.split('\n').length} tables, ${plain.length} characters, invoice cents ${money}, sha256 ${createHash('sha256').update(plain).digest('hex').slice(0, 16)}` };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Who may call what: the same answers before and after.
  // ---------------------------------------------------------------------------------------------------------------
  function roles() {
    // The closed job is not being corrected (lots and notes save); the other one is (its tank and its acres may be fixed).
    const { J, record } = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${record}';`); const lots = lotExpr(rec, J.product, 'LOT-WHO');
    const { J: K, load } = closedJob(); start(K);
    const calls = { save_job: (a) => saveExpr(J.job, { set: { notes: 'x' }, actor: a }), correct_field_load: () => fixExpr(K, load, 9),
      get_field_job_work: () => `public.get_field_job_work('${J.job}'::uuid)`, get_mixable_jobs: () => '(SELECT to_jsonb(count(*)) FROM public.get_mixable_jobs())', set_application_record_lots: () => lots,
      get_lot_application_trace: () => `(SELECT to_jsonb(count(*)) FROM public.get_lot_application_trace('none'))` };
    const people = { admin: ADMIN, rep: REP, 'denied rep': DENIED_REP, 'inactive admin': INACTIVE_ADMIN, driver: DRIVER, applicator: APP, office: OFFICE };
    return Object.entries(calls).map(([fn, expr]) => {
      const each = Object.entries(people).map(([who, uid]) => `${who} ${code(rpc(uid, expr(uid), { commit: false }))}`);
      const anon = container(`BEGIN; SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET LOCAL ROLE anon; SELECT ${expr(ADMIN).replace(/public\.job_edit_version\([^)]*\)/, "'{}'::jsonb")}; ROLLBACK;`);
      return `${fn}: ${each.join(', ')}, anon ${/permission denied for function/.test(anon.stderr) ? 'no permission' : `REACHED ${anon.stderr.slice(0, 80)}`}`;
    }).join(' ; ');
  }

  // --- Two real sessions: the first holds its locks for a moment, the second must wait ---------------------------------
  function sessions(name) {
    const session = (n, statement, hold, { between = '', then = null, raw = null } = {}) => {
      const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = ''; child.stderr.setEncoding('utf8'); child.stderr.on('data', (x) => { err += x; });
      const ask = (s) => `DO $race$ DECLARE r jsonb; BEGIN SET LOCAL ROLE authenticated; SELECT ${s} INTO r; RESET ROLE; RAISE NOTICE 'RACE|ok|'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RACE|error|%',SQLERRM; END $race$;`;
      child.stdin.end(raw ? `${raw} DO $race$ BEGIN RAISE NOTICE 'RACE|ok|'; END $race$;` : `BEGIN; SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',true); SELECT set_config('application_name','sg-${name}-${n}',false);
        ${ask(statement)} ${between} ${then ? ask(then) : ''}
        ${hold ? 'SELECT pg_sleep(4);' : ''} COMMIT;`);
      return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', () => resolve([...err.matchAll(/RACE\|([^\r\n]*)/g)].map((m) => code(m[1])).join(' ') || code(err))); });
    };
    const seen = async (n, what) => { for (let i = 0; i < 400; i += 1) {
      if (val(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='sg-${name}-${n}' AND ${what});`) === 't') return true;
      await new Promise((r) => { setTimeout(r, 20); }); } return false; };
    return { session, seen };
  }
  async function race(name, first, second) {
    const { session, seen } = sessions(name);
    const a = session(1, first, true); assert.ok(await seen(1, "wait_event='PgSleep'"), `${name}: the first session did not reach its hold`);
    const b = session(2, second, false); const waited = await seen(2, "wait_event_type='Lock'");
    const [x, y] = await Promise.all([a, b]);
    return `first ${x}, second waited ${waited} then ${y}`;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Run: before, apply, after, races, undo, after the undo, apply again.
  // ---------------------------------------------------------------------------------------------------------------
  const EXPECT_ROLES = 'save_job: admin, rep; correct_field_load: admin; get_field_job_work: admin, rep, applicator; get_mixable_jobs: admin, rep, applicator; set_application_record_lots: admin, rep, denied rep; get_lot_application_trace: admin, rep';
  const EXPECT = {
    B1e: ['invoiced customer ok; same rate ok, nearly the same ok; same Primary ok, other Primary ok', `invoiced customer ${LOCK}; same rate ok, nearly the same ${LOCK}; same Primary ok, other Primary ${LOCK}`],
    B2d: ['100th ok, finish ok; 101st to no product ok, stock +9, finish FIELD_JOB_CLOSE_HISTORY_TOO_LONG',
      '100th ok, finish ok; 101st to no product FIELD_LOAD_CORRECTION_LIMIT, stock +0, finish ok; 101st smaller FIELD_LOAD_CORRECTION_LIMIT; pass saved on the current mix: smaller ok, finish ok'],
    B2e: ['100 behind it: fixed ok, finish ok; 101: fixed ok, stock +1, finish FIELD_JOB_CLOSE_HISTORY_TOO_LONG', '100 behind it: fixed ok, finish ok; 101: fixed FIELD_LOAD_CORRECTION_CARRY_LIMIT, stock +0, finish FIELD_JOB_CLOSE_HISTORY_TOO_LONG; pass saved again: FIELD_LOAD_CORRECTION_CARRY_LIMIT; pass removed: ok'],
    B2f: ['its tank ok stock +10 finish FIELD_CORRECTION_ZERO_ACRES | after 101 corrections ok stock +9 finish FIELD_CORRECTION_ZERO_ACRES | carried from, nothing else in it ok, product of its own ok',
      'its tank FIELD_LOAD_CORRECTION_EMPTY stock +0 finish FIELD_CORRECTION_ZERO_ACRES, smaller ok; pass removed: ok | after 101 corrections FIELD_LOAD_CORRECTION_EMPTY stock +0 finish FIELD_CORRECTION_ZERO_ACRES, smaller ok; pass removed: ok | carried from, nothing else in it FIELD_LOAD_CORRECTION_EMPTY, product of its own FIELD_LOAD_CORRECTION_EMPTY'],
    B2g: ['the tank carried from ok, the other, which keeps what was carried in ok, smaller ok; pass removed: ok, stock +10 | never filed: ok, finish ok',
      'the tank carried from FIELD_LOAD_CORRECTION_EMPTY, the other, which keeps what was carried in ok, smaller ok; pass removed: ok, stock +10 | never filed: ok, finish ok'],
    B3b: ["tanks swapped false, by a hair false, not swapped false; fields swapped false; first day false, a later day false; sliver of a split false; grower's own 4 to 5 false, left at 4 false",
      "tanks swapped true, by a hair true, not swapped false; fields swapped true; first day true, a later day true; sliver of a split true; grower's own 4 to 5 true, left at 4 false"],
    B4: ['5 closed: 5 closed 0 left, mixer 0 ok; pass saved again: 5 closed 0 left open, mixer 0 FIELD_JOB_CLOSE_ACRES_LEFT; closed again: 5 closed 0 left, mixer 0 ok; nothing reported left, pass saved again: 5 closed 0 left, mixer 0 ok',
      '5 closed: 5 closed 0 left, mixer 0 ok; pass saved again: 0 closed 5 left open, mixer 5 FIELD_JOB_CLOSE_ACRES_LEFT; closed again: 5 closed 0 left, mixer 0 ok; nothing reported left, pass saved again: 5 closed 0 left, mixer 0 ok'],
    B7c: ['one sold: Twin # ; old Twin # | both sold: Twin # ; old Twin #',
      'one sold: Twin # (IA, 10 ac field, no. 2 in setup order) ; old Twin # (IA, 10 ac field, no. 1 in setup order) | both sold: Twin # (IA, 10 ac field, no. 2 in setup order) ; old Twin # (IA, 10 ac field, no. 1 in setup order)'],
    B7d: ['both moved and sold: old Twin # ; old Twin # | two states: old Twin # ; old Twin #',
      'both moved and sold: old Twin # (IA, 10 ac field, no. 1 in setup order) ; old Twin # (IA, 10 ac field, no. 2 in setup order) | two states: old Twin # (Lake County, IA, 10 ac field) ; old Twin # (Lake County, IL, 10 ac field)'],
    B5b: ['carried only: gallons 0 not compared, 0 over; pounds of a liquid 0 not compared, 0 over | on top of its own over the maximum: gallons 0 not compared, 1 over; pounds of a liquid 0 not compared, 1 over',
      'carried only: gallons 0 not compared, 0 over; pounds of a liquid 1 not compared, 0 over | on top of its own over the maximum: gallons 0 not compared, 1 over; pounds of a liquid 1 not compared, 1 over'],
    B6b: ['ok', 'APPLICATION_RECORD_LOTS_STALE'],
    B6c: ['clock set back ok; made after it ok/ok', 'clock set back APPLICATION_RECORD_LOTS_STALE; made after it ok/ok'],
    B7b: ['east: [East #], renamed: [Second #], set up first: [Same #], set up second: [Same #], spaced: [Spaced # ]',
      'east: [East #], renamed: [Second #], set up first: [Same # (IA, 10 ac field, no. 1 in setup order)], set up second: [Same # (IA, 10 ac field, no. 2 in setup order)], spaced: [Spaced #]'],
    B1a: ['price ok, rate and acres, same quantity ok, rate unit ok, rate and quantity locked, customer ok, season ok, service ok, no service ok, half on another field ok, split ok, notes ok, date ok',
      'price locked, rate and acres, same quantity locked, rate unit locked, rate and quantity locked, customer locked, season locked, service locked, no service locked, half on another field locked, split locked, notes ok, date ok'],
    B1b: ['rep price ok, rep notes ok, in correction price ok, notes ok', `rep price ${LOCK}, rep notes ok, in correction price ${LOCK}, notes ok`],
    B1c: ['ready; add ok, ready; then a correction finishes FIELD_JOB_CLOSE_MISSING_FIELD', `ready; add ${LOCK}, ready; then a correction finishes ok`],
    B1d: ['open ok, retry ok replayed true, invoiced refused, invoiced notes only refused, price kept 1500', null],
    B2a: ['ok, stock +10, tank changed, finish FIELD_JOB_CLOSE_PRODUCTS_EMPTY',
      'FIELD_LOAD_CORRECTION_EMPTY, stock +0, tank unchanged, finish ok; pass removed: ok, retry ok, stock +10, finish ok'],
    B2b: ['leftover only ok stock +10 finish FIELD_JOB_CLOSE_PRODUCTS_EMPTY; own product ok stock +10 finish ok', 'leftover only FIELD_LOAD_CORRECTION_EMPTY stock +0 finish ok; own product ok stock +10 finish ok'],
    B2c: ['unused ok, smaller ok, finish ok, open ok', null],
    B3: ['other payer false, notes only false, nothing false, fewer acres true', 'other payer true, notes only false, nothing false, fewer acres true'],
    B5: ['not compared none, over rated', 'not compared no rate, over rated'],
    B6: ['at once ok/ok (1 lot), during a correction ok/ok (1 lot), after a correction that kept the record ok/ok (1 lot), after one that filed it again ok/ok (0 lot)',
      'at once ok/ok (1 lot), during a correction ok/ok (1 lot), after a correction that kept the record ok/ok (1 lot), after one that filed it again ok/APPLICATION_RECORD_LOTS_STALE (0 lot)'],
    B8a: ['billed grower 21250 + landlord 21250, stock 980; price refused, tank FIELD_LOAD_CORRECTION_NEEDED, second bill FIELD_BILLING_INVOICED; fixed to 24, marked true, grower 21250 + landlord 21250, stock 976; back none, stock 976, not decided DECISION_NEEDED; '
      + 'old review FIELD_BILLING_CHANGED, billed grower 23750 + landlord 23750, stock 976; back none, stock 976; put back, marked true, billed grower 21250 + landlord 21250, stock 980', null],
    B8b: ['billed grower 12500, stock 990; back none, stock 990, nothing changed, marked false, billed grower 12500, stock 990; moved, marked false, grower 12500, stock 990; back none, stock 990, billed landlord 12500, stock 990; price after a bill refused, after it is sent back none, stock 990 ok; emptied ok, stock 1000',
      `billed grower 12500, stock 990; back none, stock 990, nothing changed, marked false, billed grower 12500, stock 990; moved, marked true, grower 12500, stock 990; back none, stock 990, billed landlord 12500, stock 990; price after a bill refused, after it is sent back none, stock 990 ${LOCK}; emptied FIELD_LOAD_CORRECTION_EMPTY, stock 990`],
    B7: ['North # ; North # ; Plain # | renamed: North # ; Plain # ; old Creek #',
      'North # (FSA farm 77, IA, 10 ac field) ; North # (NW 1-1-1, Polk County, IA, 10 ac field) ; Plain # | renamed: North # ; Plain # ; old North # (now Creek #; NW 1-1-1, Polk County, IA, 10 ac field)'],
  };
  // A scenario that stops part way is a failed case, not the end of the run.
  const attemptText = (scenario) => { try { return scenario(); } catch (e) { return `STOPPED ${String(e.message).slice(0, 300)}`; } };
  function runRules(phase, column) {
    for (const [key, scenario] of Object.entries(rules)) {
      const [number, name] = key.split('|');
      same(`${number}.${phase}`, name, EXPECT[number][column] ?? EXPECT[number][0], attemptText(scenario));
    }
  }

  batchSwitch('true');
  asFixture("UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';");
  // Rows that live through the apply: a correction opened before it and one finished before it.
  const split = [['2026-01-01', P1], [WED, P2]];
  const openAcross = closedJob({ split }); const openFix = start(openAcross.J);
  const doneAcross = closedJob({ split }); const doneFix = start(doneAcross.J);
  pass(doneAcross.J, doneAcross.J.fields[0], doneAcross.load, 10, { day: WED, record: doneAcross.record });
  call(ADMIN, finishExpr(doneAcross.J, doneFix), 'finish');
  const answer = (fix) => val(`SELECT public._field_job_correction_result('${fix}'::uuid)->>'usage_changed';`);
  runRules('before', 0);
  const ordinaryBefore = ordinary(); const rolesBefore = roles();

  const applied = applyAsOneMessage(file, { allowFailure: true });
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${createHash('sha256').update(lf(file)).digest('hex')} ${checkout(ROOT)}`);
  const again = applyAsOneMessage(file, { allowFailure: true });
  same('APPLY', 'A second apply is refused and changes nothing', 'already applied', again.stderr.match(/already applied/)?.[0] ?? `status ${again.status}`);

  runRules('after', 1);
  const ordinaryAfter = ordinary();
  say(`ORDINARY before: ${ordinaryBefore.summary}`); say(`ORDINARY after:  ${ordinaryAfter.summary}`);
  same('ORD.steps', 'An ordinary job: every step answers the same', ordinaryBefore.steps, ordinaryAfter.steps);
  same('ORD.what', 'and those steps are the ones expected', 'save ok, edit ok, start ok, complete ok, done notes ok, done quantity JOB_COMPLETED_CHEMICALS_LOCKED, done price ok, done acres ok, invoice ok, invoiced edit refused', ordinaryAfter.steps.replace(/invoiced edit (?!ok).*$/, 'invoiced edit refused'));
  same('ORD.rows', 'and every row and cent it leaves is the same', ordinaryBefore.summary, ordinaryAfter.plain === ordinaryBefore.plain ? ordinaryAfter.summary : `DIFFERENT ${ordinaryAfter.summary}`);
  const rolesAfter = roles();
  same('ROLES', 'Every role gets the same answer from every replaced function', rolesBefore, rolesAfter);
  same('ROLES.ok', 'and who is let through, by function', EXPECT_ROLES, rolesAfter.split(' ; ').map((x) => `${x.split(':')[0]}: ${[...x.matchAll(/([a-z][a-z ]*) ok(?=,|$)/g)].map((m) => m[1].trim()).join(', ')}`).join('; '));
  same('HELPERS', 'No API role can run a helper', 'authenticated 0, service_role 0, anon 0', ['authenticated', 'service_role', 'anon'].map((r) => `${r} ${val(`SELECT count(*) FROM pg_proc p WHERE p.proname IN
    ('_field_job_billed_plan','_field_trace_name','_field_job_field_acres','_field_job_billable_changed','_field_job_label_check') AND has_function_privilege('${r}',p.oid,'EXECUTE');`)}`).join(', '));

  const smoke = container(lf(path.join(ROOT, 'scripts', 'smoke', 'smoke-field-before-stock-switch.sql')));
  same('SMOKE', 'The smoke chain', 'SMOKE_PASS_ROLLBACK', smoke.stderr.match(/SMOKE_PASS_ROLLBACK/)?.[0] ?? smoke.stderr.slice(0, 400).replaceAll('\n', ' '));

  // Rows from before the apply.
  pass(openAcross.J, openAcross.J.fields[0], openAcross.load, 10, { day: WED, record: openAcross.record });
  const openDone = call(ADMIN, finishExpr(openAcross.J, openFix), 'finish').usage_changed;
  same('OLD', 'A correction opened before the apply compares as it did, one finished before keeps its answer', 'open false, finished false', `open ${openDone}, finished ${answer(doneFix)}`);

  // Races.
  const O = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct() }); pass(O, O.fields[0], tank(O, 10), 10);
  same('RACE.save', 'A price typed while the job is being closed', 'first ok, second waited true then JOB_CHANGED_SINCE_LOADED',
    await race('save', closeExpr(O), saveExpr(O.job, oneLine({ price_per_unit_cents: 1 })).replace(`public.job_edit_version('${O.job}'::uuid)`, `${q(val(`SELECT public._job_edit_version('${O.job}'::uuid);`))}::jsonb`)));
  const R = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${R.record}';`); const lots = lotExpr(rec, R.J.product, 'LOT-R'); call(ADMIN, lots, 'lots');
  const rFix = start(R.J); pass(R.J, R.J.fields[0], R.load, 10, { day: WED, record: R.record });
  same('RACE.lots', 'A lot save repeated while the correction is being finished', 'first ok, second waited true then APPLICATION_RECORD_LOTS_STALE', await race('lots', finishExpr(R.J, rFix), lots));
  const F = closedJob(); start(F.J);
  same('RACE.tank', 'A tank emptied while its pass is being removed', 'first ok, second waited true then ok', await race('tank', removeExpr(F.record), fixExpr(F.J, F.load, 0)));
  // Undo, with an open and a finished correction from after the apply.
  const U = closedJob({ split }); const uFix = start(U.J);
  const K = closedJob({ split }); const kFix = start(K.J); pass(K.J, K.J.fields[0], K.load, 10, { day: WED, record: K.record }); call(ADMIN, finishExpr(K.J, kFix), 'finish');
  const reverse = () => container(lf(path.join(ROOT, 'scripts', 'smoke', 'field-before-stock-switch-reverse.sql')));
  // A correction being started in another session when the undo begins: the undo waits for it, then takes its added entry out too.
  const W = closedJob({ split }); const undoing = sessions('undo'); const starting = undoing.session(1, `public.start_field_job_correction('${W.J.job}'::uuid,'proof correction','start-${nid()}')`, true);
  assert.ok(await undoing.seen(1, "wait_event='PgSleep'"), 'undo: the first session did not reach its hold');
  const undone = reverse(); assert.equal(undone.status, 0, `reverse failed: ${undone.stderr.slice(0, 600)}`);
  const started = await starting; const wFix = val(`SELECT id FROM public.field_job_corrections WHERE job_id='${W.J.job}' AND closed_at IS NULL;`);
  same('RACE.undo', 'A correction started while the undo begins, then finished with nothing changed', 'start ok, usage changed false', `start ${started}, usage changed ${call(ADMIN, finishExpr(W.J, wFix), 'finish').usage_changed}`);
  const second = reverse();
  same('UNDO', 'The reverse runs once; an open correction then compares as before, a finished one keeps its answer', 'once, open false, finished true',
    `${second.stderr.includes('not applied here') ? 'once' : `twice ${second.stderr.slice(0, 80)}`}, open ${call(ADMIN, finishExpr(U.J, uFix), 'finish').usage_changed}, finished ${answer(kFix)}`);
  runRules('undone', 0);
  const ordinaryUndone = ordinary();
  same('ORD.undone', 'An ordinary job after the undo', ordinaryBefore.summary, ordinaryUndone.summary);
  const reapplied = applyAsOneMessage(file, { allowFailure: true });
  same('REAPPLY', 'It applies again after the undo', '0', String(reapplied.status));
  // The other order: the undo has taken its lock and rewritten the functions, not yet committed, when a session that has already started
  // one correction starts another. Its insert waits for the undo before it reads the lists, so it keeps the earlier list.
  const Y = closedJob({ split }); const Z = closedJob({ split }); const late = sessions('late');
  const startOf = (J) => `public.start_field_job_correction('${J.job}'::uuid,'proof correction','start-${nid()}')`;
  const text = lf(path.join(ROOT, 'scripts', 'smoke', 'field-before-stock-switch-reverse.sql')).replace(/\nCOMMIT;\s*$/, "\nSELECT pg_sleep(4);\nCOMMIT;\n"); assert.ok(text.includes('pg_sleep(4)'), 'the undo has no last COMMIT');
  // Started through a client that is already connected and warm.
  const warm = late.session(2, startOf(Y.J), false, { between: "SELECT pg_sleep(3); COMMIT; BEGIN; SELECT set_config('request.jwt.claims','{\"sub\":\"" + ADMIN + "\",\"role\":\"authenticated\"}',true);", then: startOf(Z.J) });
  assert.ok(await late.seen(2, "wait_event='PgSleep'"), 'late: the warm session did not reach its pause');
  await new Promise((r) => { setTimeout(r, 1200); });
  const last = late.session(1, null, false, { raw: `SELECT set_config('application_name','sg-late-1',false);${text}` });
  const waited = await late.seen(2, "wait_event_type='Lock'"); const [lastDone, both] = [await last, await warm];
  const kept = val(`SELECT count(*) FROM public.field_job_corrections c WHERE c.job_id IN ('${Y.J.job}','${Z.J.job}') AND c.field_acres_before::text LIKE '%billed_from%';`);
  const ends = [Y, Z].map((x) => call(ADMIN, finishExpr(x.J, val(`SELECT id FROM public.field_job_corrections WHERE job_id='${x.J.job}' AND closed_at IS NULL;`)), 'finish').usage_changed);
  same('RACE.late', 'A correction started before the undo begins and one started while it holds its lock, by one session', 'undo ok, starts ok ok, second waited true, kept lists 0, usage changed false,false', `undo ${lastDone}, starts ${both}, second waited ${waited}, kept lists ${kept}, usage changed ${ends}`);
}
