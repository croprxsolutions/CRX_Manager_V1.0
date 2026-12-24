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

export async function prove({ H, say, CASES, CANDIDATE }) {
  const { attempt, applyAsOneMessage, docker, id, NAME, psql, ROOT, scalar: val, USERS } = H;
  const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
  const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
  const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
  let seq = 0x9000;
  const nid = () => id((seq++).toString(16));
  const MAIN = 'Main Warehouse';
  const { admin: ADMIN, rep: REP, applicator: APP, driver: DRIVER } = USERS;
  const TUE = '2026-11-17'; const WED = '2026-11-18';
  const at = (day) => `${day}T09:00:00-06:00`;

  function same(number, name, expected, observed) {
    CASES.push({ number, name, expected, observed, pass: expected === observed });
    say(`CASE ${number.padEnd(9)} ${expected === observed ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  }
  const rpc = (actor, expression, { commit = true } = {}) =>
    attempt(actor, `SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; RESET ROLE; v:=r::text;`, { commit });
  const code = (raw) => (raw.startsWith('ok|') ? 'ok' : raw.split(':')[0].split('|').at(-1));
  function call(actor, expression, label) {
    const raw = rpc(actor, expression);
    assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
    return JSON.parse(raw.slice(3));
  }
  // Fixture writes no screen makes: triggers off for this transaction only.
  const asFixture = (sql) => psql(`BEGIN; SET LOCAL session_replication_role=replica; ${sql} COMMIT;`);
  const batchSwitch = (on) => psql(`UPDATE public.app_settings SET setting_value='${on}' WHERE setting_key='field_batch_stock_enabled';`);
  const container = (input) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input, allowFailure: true });

  // --- People, payers, rig -----------------------------------------------------------------------------------------
  const P1 = nid(); const P2 = nid(); const INACTIVE_ADMIN = nid(); const DENIED_REP = nid(); const V = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${INACTIVE_ADMIN}','sg-inactive@example.invalid','{"full_name":"[SG] Inactive Admin","role":"admin"}'::jsonb),
      ('${DENIED_REP}','sg-denied@example.invalid','{"full_name":"[SG] Jobs Denied Rep","role":"sales_rep"}'::jsonb);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${V}','[SG] Rig','ground','active');`);
  asFixture(`UPDATE public.profiles SET is_active=false WHERE id='${INACTIVE_ADMIN}';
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
  let jobNo = 1;
  function mkJob({ fields, product, rate = 1, carrier = 10, service = null }) {
    const job = nid(); const line = nid();
    psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,application_service_id)
        VALUES ('${job}','SG-${String(jobNo++).padStart(3, '0')}','${P1}','${TUE}','scheduled','${APP}','${V}',${fields.reduce((s, f) => s + f.acres, 0)},${carrier ?? 'NULL'},'${ADMIN}',2027,${service ? `'${service}'` : 'NULL'});
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ${fields.map((f, i) => `('${job}','${f.id}',${f.acres},${i})`).join(',')};
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ('${line}','${job}','${product}',${rate * fields.reduce((s, f) => s + f.acres, 0)},'gal',${rate},'gal',false,500,1250,0,'${MAIN}');`);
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
  function passExpr(J, field, load, acres, { day = TUE, notes = null, left = null, rate = null, record = null } = {}) {
    const r = revision(load);
    const body = { applicator_id: APP, vehicle_id: V, start_at: at(day), end_at: at(day), field_id: field, extra_field_note: null, applied_acres: acres, notes,
      crew_member_ids: [], acres_left: left, resume_note: null, rup_values: [], start_weather: null, end_weather: null, ...(rate ? { carrier_rate_gpa: rate } : {}),
      segments: [{ load_id: load, sprayed_revision_id: r, observed_revision_id: r, applied_acres: acres }] };
    return `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${record ? `'${record}'::uuid` : 'NULL'},
      ${record ? `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')` : 'NULL'},NULL,'pass-${nid()}')`;
  }
  const pass = (J, field, load, acres, opts = {}) => call(ADMIN, passExpr(J, field, load, acres, opts), 'pass').record_id;
  const closeExpr = (J) => `public.close_field_job('${J.job}'::uuid,'close-${nid()}')`;
  const start = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'proof correction','start-${nid()}')`, 'start').correction_id;
  const finishExpr = (J, correction) => `public.finish_field_job_correction('${J.job}'::uuid,'${correction}'::uuid,'finish-${nid()}')`;
  const fixExpr = (J, load, amount, key = `fix-${nid()}`) => `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'proof tank fix',${q(JSON.stringify([input(J, amount)]))}::jsonb,'${key}')`;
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
      return `open ${open}, retry ${code(again)} replayed ${JSON.parse(again.slice(3)).replayed}, invoiced ${invoiced.startsWith('ok|') ? 'SAVED' : 'refused'}, price kept ${val(`SELECT price_per_unit_cents FROM public.job_chemicals WHERE job_id='${J.job}';`)}`;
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
    'B3|"Usage changed" on a finished correction': () => {
      const run = (edit) => { const x = closedJob({ split: [['2026-01-01', P1], [WED, P2]] }); const c = start(x.J); edit(x); return call(ADMIN, finishExpr(x.J, c), 'finish').usage_changed; };
      return `other payer ${run((x) => pass(x.J, x.J.fields[0], x.load, 10, { day: WED, record: x.record }))}, notes only ${run((x) => pass(x.J, x.J.fields[0], x.load, 10, { notes: 'dusty', record: x.record }))}, nothing ${
        run(() => {})}, fewer acres ${run((x) => { call(ADMIN, closeAcres(x.J, x.J.fields[0], 0), 'c'); pass(x.J, x.J.fields[0], x.load, 9, { record: x.record }); })}`;
    },
    'B4|Acres the office closed, after the pass is saved again': () => {
      const J = mkJob({ fields: [{ id: mkField(20), acres: 20 }], product: mkProduct() }); const load = tank(J, 10); const f = J.fields[0];
      const record = pass(J, f, load, 10, { left: 5 });
      const state = () => { const shown = call(ADMIN, `public.get_field_job_work('${J.job}'::uuid)`, 'work').close_blockers.includes('Reported acres remain open.');
        const closes = code(rpc(ADMIN, closeExpr(J), { commit: false })); return `${shown ? 'open' : 'closed'}/${closes === 'ok' ? 'closes' : closes}`; };
      const out = [`reported ${state()}`]; call(ADMIN, closeAcres(J, f, 5), 'close acres'); out.push(`closed ${state()}`);
      pass(J, f, load, 10, { left: 5, notes: 'south wind', record }); out.push(`notes ${state()}`);
      pass(J, f, load, 10, { left: 6, record }); out.push(`6 left ${state()}`); call(ADMIN, closeAcres(J, f, 6), 'close acres');
      pass(J, f, load, 9, { left: 6, record }); out.push(`9 sprayed ${state()}`); call(ADMIN, closeAcres(J, f, 6), 'close acres');
      pass(J, f, load, 1, { left: 4, day: WED }); out.push(`newer pass ${state()}`);
      return out.join(', ');
    },
    'B5|Label comparison of a pass with no rate': () => {
      const p = mkProduct({ max: 0.5 }); const J = mkJob({ fields: [{ id: mkField(10), acres: 10 }, { id: mkField(10), acres: 10 }], product: p, carrier: null });
      const load = tank(J, 20); pass(J, J.fields[0], load, 10); const rated = pass(J, J.fields[1], load, 10, { rate: 10 });
      const u = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage');
      return `not compared ${u.label_unchecked.map((x) => (x.record_id === rated ? 'rated' : 'no rate')).join('+') || 'none'}, over ${u.label_over.map((x) => (x.record_id === rated ? 'rated' : 'no rate')).join('+') || 'none'}`;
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
  };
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
    const { J, load, record } = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${record}';`);
    const calls = { save_job: (a) => saveExpr(J.job, { set: { notes: 'x' }, actor: a }), correct_field_load: () => fixExpr(J, load, 9), close_field_remaining_acres: () => closeAcres(J, J.fields[0], 0),
      get_field_job_work: () => `public.get_field_job_work('${J.job}'::uuid)`, set_application_record_lots: () => `public.set_application_record_lots('${rec}'::uuid,'[]'::jsonb,NULL,'{}'::jsonb,'r-${nid()}',NULL)`,
      get_lot_application_trace: () => `(SELECT to_jsonb(count(*)) FROM public.get_lot_application_trace('none'))` };
    const people = { admin: ADMIN, rep: REP, 'denied rep': DENIED_REP, 'inactive admin': INACTIVE_ADMIN, driver: DRIVER, applicator: APP };
    return Object.entries(calls).map(([fn, expr]) => {
      const each = Object.entries(people).map(([who, uid]) => `${who} ${code(rpc(uid, expr(uid), { commit: false }))}`);
      const anon = container(`BEGIN; SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET LOCAL ROLE anon; SELECT ${expr(ADMIN).replace(/public\.job_edit_version\([^)]*\)/, "'{}'::jsonb")}; ROLLBACK;`);
      return `${fn}: ${each.join(', ')}, anon ${/permission denied for function/.test(anon.stderr) ? 'no permission' : `REACHED ${anon.stderr.slice(0, 80)}`}`;
    }).join(' ; ');
  }

  // --- Two real sessions: the first holds its locks for a moment, the second must wait ---------------------------------
  async function race(name, first, second) {
    const session = (n, statement, hold) => {
      const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = ''; child.stderr.setEncoding('utf8'); child.stderr.on('data', (x) => { err += x; });
      child.stdin.end(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',true); SELECT set_config('application_name','sg-${name}-${n}',true);
        DO $race$ DECLARE r jsonb; BEGIN SET LOCAL ROLE authenticated; SELECT ${statement} INTO r; RESET ROLE; RAISE NOTICE 'RACE|ok|'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RACE|error|%',SQLERRM; END $race$;
        ${hold ? 'SELECT pg_sleep(4);' : ''} COMMIT;`);
      return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', () => resolve(code((err.match(/RACE\|([^\r\n]*)/)?.[1] ?? err).replace(/\|$/, '|')))); });
    };
    const seen = async (n, what) => { for (let i = 0; i < 400; i += 1) {
      if (val(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='sg-${name}-${n}' AND ${what});`) === 't') return true;
      await new Promise((r) => { setTimeout(r, 20); }); } return false; };
    const a = session(1, first, true); assert.ok(await seen(1, "wait_event='PgSleep'"), `${name}: the first session did not reach its hold`);
    const b = session(2, second, false); const waited = await seen(2, "wait_event_type='Lock'");
    const [x, y] = await Promise.all([a, b]);
    return `first ${x}, second waited ${waited} then ${y}`;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Run: before, apply, after, races, undo, after the undo, apply again.
  // ---------------------------------------------------------------------------------------------------------------
  const EXPECT = {
    B1a: ['price ok, rate and acres, same quantity ok, rate unit ok, rate and quantity locked, customer ok, season ok, service ok, no service ok, half on another field ok, split ok, notes ok, date ok',
      'price locked, rate and acres, same quantity locked, rate unit locked, rate and quantity locked, customer locked, season locked, service locked, no service locked, half on another field locked, split locked, notes ok, date ok'],
    B1b: ['rep price ok, rep notes ok, in correction price ok, notes ok', `rep price ${LOCK}, rep notes ok, in correction price ${LOCK}, notes ok`],
    B1c: ['ready; add ok, ready; then a correction finishes FIELD_JOB_CLOSE_MISSING_FIELD', `ready; add ${LOCK}, ready; then a correction finishes ok`],
    B1d: ['open ok, retry ok replayed true, invoiced refused, price kept 1500', null],
    B2a: ['ok, stock +10, tank changed, finish FIELD_JOB_CLOSE_PRODUCTS_EMPTY',
      'FIELD_LOAD_CORRECTION_EMPTY, stock +0, tank unchanged, finish ok; pass removed: ok, retry ok, stock +10, finish ok'],
    B2b: ['leftover only ok stock +10 finish FIELD_JOB_CLOSE_PRODUCTS_EMPTY; own product ok stock +10 finish ok', 'leftover only FIELD_LOAD_CORRECTION_EMPTY stock +0 finish ok; own product ok stock +10 finish ok'],
    B2c: ['unused ok, smaller ok, finish ok, open ok', null],
    B3: ['other payer false, notes only false, nothing false, fewer acres true', 'other payer true, notes only false, nothing false, fewer acres true'],
    B4: ['reported open/FIELD_JOB_CLOSE_ACRES_LEFT, closed closed/closes, notes open/FIELD_JOB_CLOSE_ACRES_LEFT, 6 left open/FIELD_JOB_CLOSE_ACRES_LEFT, 9 sprayed open/FIELD_JOB_CLOSE_ACRES_LEFT, newer pass open/FIELD_JOB_CLOSE_ACRES_LEFT',
      'reported open/FIELD_JOB_CLOSE_ACRES_LEFT, closed closed/closes, notes closed/closes, 6 left open/FIELD_JOB_CLOSE_ACRES_LEFT, 9 sprayed open/FIELD_JOB_CLOSE_ACRES_LEFT, newer pass open/FIELD_JOB_CLOSE_ACRES_LEFT'],
    B5: ['not compared none, over rated', 'not compared no rate, over rated'],
    B6: ['at once ok/ok (1 lot), during a correction ok/ok (1 lot), after a correction that kept the record ok/ok (1 lot), after one that filed it again ok/ok (0 lot)',
      'at once ok/ok (1 lot), during a correction ok/ok (1 lot), after a correction that kept the record ok/ok (1 lot), after one that filed it again ok/APPLICATION_RECORD_LOTS_STALE (0 lot)'],
    B7: ['North # ; North # ; Plain # | renamed: North # ; Plain # ; old Creek #',
      'North # (FSA farm 77, 10 ac field) ; North # (NW 1-1-1, Polk County, 10 ac field) ; Plain # | renamed: North # ; Plain # ; old North # (now Creek #; NW 1-1-1, Polk County, 10 ac field)'],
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
  // Rows that live through the apply: a correction opened before it, one finished before it, and a closure saved before it.
  const split = [['2026-01-01', P1], [WED, P2]];
  const openAcross = closedJob({ split }); const openFix = start(openAcross.J);
  const doneAcross = closedJob({ split }); const doneFix = start(doneAcross.J);
  pass(doneAcross.J, doneAcross.J.fields[0], doneAcross.load, 10, { day: WED, record: doneAcross.record });
  call(ADMIN, finishExpr(doneAcross.J, doneFix), 'finish');
  const answer = (fix) => val(`SELECT public._field_job_correction_result('${fix}'::uuid)->>'usage_changed';`);
  const oldAcres = mkJob({ fields: [{ id: mkField(20), acres: 20 }], product: mkProduct() }); const oldLoad = tank(oldAcres, 10);
  const oldPass = pass(oldAcres, oldAcres.fields[0], oldLoad, 10, { left: 5 }); call(ADMIN, closeAcres(oldAcres, oldAcres.fields[0], 5), 'old closure');
  const shut = (J) => code(rpc(ADMIN, closeExpr(J), { commit: false }));

  runRules('before', 0);
  const ordinaryBefore = ordinary(); const rolesBefore = roles();

  const applied = applyAsOneMessage(file, { allowFailure: true });
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${createHash('sha256').update(lf(file)).digest('hex')} commit=${git('rev-parse', 'HEAD')}${git('status', '--porcelain') ? ' WITH UNCOMMITTED CHANGES' : ' clean'}`);
  const again = applyAsOneMessage(file, { allowFailure: true });
  same('APPLY', 'A second apply is refused and changes nothing', 'already applied', again.stderr.match(/already applied/)?.[0] ?? `status ${again.status}`);

  runRules('after', 1);
  const ordinaryAfter = ordinary();
  say(`ORDINARY before: ${ordinaryBefore.summary}`); say(`ORDINARY after:  ${ordinaryAfter.summary}`);
  same('ORD.steps', 'An ordinary job: every step answers the same', ordinaryBefore.steps, ordinaryAfter.steps);
  same('ORD.what', 'and those steps are the ones expected', 'save ok, edit ok, start ok, complete ok, done notes ok, done quantity JOB_COMPLETED_CHEMICALS_LOCKED, done price ok, done acres ok, invoice ok, invoiced edit refused', ordinaryAfter.steps.replace(/invoiced edit (?!ok).*$/, 'invoiced edit refused'));
  same('ORD.rows', 'and every row and cent it leaves is the same', ordinaryBefore.summary, ordinaryAfter.plain === ordinaryBefore.plain ? ordinaryAfter.summary : `DIFFERENT ${ordinaryAfter.summary}`);
  same('ROLES', 'Every role gets the same answer from every replaced function', rolesBefore, roles());
  same('HELPERS', 'No API role can run a helper', 'authenticated 0, service_role 0, anon 0', ['authenticated', 'service_role', 'anon'].map((r) => `${r} ${val(`SELECT count(*) FROM pg_proc p WHERE p.proname IN
    ('_field_job_billed_plan','_field_work_latest_reports','_field_work_acres_open','_field_trace_name','_field_job_field_acres','_field_job_billable_changed','_field_job_close_checks','_field_job_label_check') AND has_function_privilege('${r}',p.oid,'EXECUTE');`)}`).join(', '));

  const smoke = container(lf(path.join(ROOT, 'scripts', 'smoke', 'smoke-field-before-stock-switch.sql')));
  same('SMOKE', 'The smoke chain', 'SMOKE_PASS_ROLLBACK', smoke.stderr.match(/SMOKE_PASS_ROLLBACK/)?.[0] ?? smoke.stderr.slice(0, 400).replaceAll('\n', ' '));

  // Rows from before the apply.
  pass(openAcross.J, openAcross.J.fields[0], openAcross.load, 10, { day: WED, record: openAcross.record });
  const openDone = call(ADMIN, finishExpr(openAcross.J, openFix), 'finish').usage_changed;
  const early = shut(oldAcres); pass(oldAcres, oldAcres.fields[0], oldLoad, 10, { left: 5, notes: 'again', record: oldPass });
  same('OLD', 'A correction opened before the apply compares as it did, one finished before keeps its answer, an old closure keeps the older rule until closed again',
    'open false, finished false, closure ok then FIELD_JOB_CLOSE_ACRES_LEFT then ok', `open ${openDone}, finished ${answer(doneFix)}, closure ${early} then ${shut(oldAcres)} then ${(call(ADMIN, closeAcres(oldAcres, oldAcres.fields[0], 5), 'x'), shut(oldAcres))}`);

  // Races.
  const O = mkJob({ fields: [{ id: mkField(10), acres: 10 }], product: mkProduct() }); pass(O, O.fields[0], tank(O, 10), 10);
  same('RACE.save', 'A price typed while the job is being closed', 'first ok, second waited true then JOB_CHANGED_SINCE_LOADED',
    await race('save', closeExpr(O), saveExpr(O.job, oneLine({ price_per_unit_cents: 1 })).replace(`public.job_edit_version('${O.job}'::uuid)`, `${q(val(`SELECT public._job_edit_version('${O.job}'::uuid);`))}::jsonb`)));
  const R = closedJob(); const rec = val(`SELECT id FROM public.application_records WHERE job_applied_record_id='${R.record}';`); const lots = lotExpr(rec, R.J.product, 'LOT-R'); call(ADMIN, lots, 'lots');
  const rFix = start(R.J); pass(R.J, R.J.fields[0], R.load, 10, { day: WED, record: R.record });
  same('RACE.lots', 'A lot save repeated while the correction is being finished', 'first ok, second waited true then APPLICATION_RECORD_LOTS_STALE', await race('lots', finishExpr(R.J, rFix), lots));
  const F = closedJob(); start(F.J);
  same('RACE.tank', 'A tank emptied while its pass is being removed', 'first ok, second waited true then ok', await race('tank', removeExpr(F.record), fixExpr(F.J, F.load, 0)));
  const A = mkJob({ fields: [{ id: mkField(20), acres: 20 }], product: mkProduct() }); const aLoad = tank(A, 10); const aPass = pass(A, A.fields[0], aLoad, 10, { left: 5 });
  const acreRace = await race('acres', passExpr(A, A.fields[0], aLoad, 10, { left: 4, record: aPass }), closeAcres(A, A.fields[0], 5));
  same('RACE.acres', 'Acres closed while the pass is saved with another report: the closure keeps the report it waited for', 'first ok, second waited true then ok; kept 4 left',
    `${acreRace}; kept ${val(`SELECT settled_report->>'acres_left' FROM public.field_job_acre_closures WHERE job_id='${A.job}';`)} left`);

  // Undo, with an open and a finished correction from after the apply.
  const U = closedJob({ split }); const uFix = start(U.J);
  const K = closedJob({ split }); const kFix = start(K.J); pass(K.J, K.J.fields[0], K.load, 10, { day: WED, record: K.record }); call(ADMIN, finishExpr(K.J, kFix), 'finish');
  const reverse = () => container(lf(path.join(ROOT, 'scripts', 'smoke', 'field-before-stock-switch-reverse.sql')));
  const undone = reverse(); assert.equal(undone.status, 0, `reverse failed: ${undone.stderr.slice(0, 600)}`);
  const second = reverse();
  same('UNDO', 'The reverse runs once; an open correction then compares as before, a finished one keeps its answer', 'once, open false, finished true',
    `${second.stderr.includes('not applied here') ? 'once' : `twice ${second.stderr.slice(0, 80)}`}, open ${call(ADMIN, finishExpr(U.J, uFix), 'finish').usage_changed}, finished ${answer(kFix)}`);
  runRules('undone', 0);
  const ordinaryUndone = ordinary();
  same('ORD.undone', 'An ordinary job after the undo', ordinaryBefore.summary, ordinaryUndone.summary);
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${CANDIDATE.slice(0, 14)}';`);
  const reapplied = applyAsOneMessage(file, { allowFailure: true });
  same('REAPPLY', 'It applies again after the undo', '0', String(reapplied.status));
}
