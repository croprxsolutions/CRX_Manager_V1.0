/**
 * Cases for prove-field-tank-rates-real-schema.mjs (run through that file, never alone). Every fixture is invented.
 * Numbers follow docs/plans/2026-12-26-field-tank-rates-CONTRACT.md. Statements are sent to psql in batches, each call still in
 * its own transaction as its own signed-in caller.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function prove({ H, HERE, say, CASES, CANDIDATE }) {
  const { applyAsOneMessage, claims, docker, id, NAME, USERS } = H;
  const { admin: ADMIN, applicator: APP, rep: REP } = USERS;
  const file = (...p) => path.join(HERE, ...p);
  const text = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
  const FILE = file('supabase', 'migrations', CANDIDATE);
  const REVERSE = file('scripts', 'smoke', 'field-tank-rates-reverse.sql');
  const SMOKE = file('scripts', 'smoke', 'smoke-field-tank-rates.sql');
  const DAY = '2026-11-20';
  const MAIN = 'Main Warehouse';
  let seq = 0x9000;
  const nid = () => id((seq++).toString(16));
  const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
  const n = (x) => (x === null || x === undefined ? 'none' : String(Number(Number(x).toFixed(4))));

  const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
  /** Runs statements in one psql session; answers what they printed as `OUT|<key>|<value>`. */
  function run(sql) {
    const r = docker(psqlArgs, { input: sql });
    return Object.fromEntries(r.stdout.split(/\r?\n/).filter((l) => l.startsWith('OUT|')).map((l) => [l.split('|')[1], l.split('|').slice(2).join('|')]));
  }
  const tryRun = (sql) => { const r = docker(psqlArgs, { input: sql, allowFailure: true }); return r.status === 0 ? 'ok' : (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr); };
  /** One call in its own transaction, as that signed-in person. */
  const as = (actor, sql) => `BEGIN; ${claims(actor)} SET LOCAL ROLE authenticated; ${sql}; COMMIT;\n`;

  function check(number, name, expected, observed) {
    const pass = String(expected) === String(observed);
    CASES.push({ number, pass });
    say(`CASE ${String(number).padEnd(5)} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected}${pass ? '' : ` | observed=${observed}`}`);
  }

  const CUSTOMER = nid();
  const VENDOR = run(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[TR] Proof Farm',true,1); COMMIT;
    INSERT INTO public.warehouses(name,is_active) SELECT '${MAIN}',true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name='${MAIN}');
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    SELECT 'OUT|vendor|'||id FROM public.vendors WHERE is_customer_source LIMIT 1;`).vendor;
  assert.ok(VENDOR, 'the Customer source vendor is there');

  /**
   * Writes the SQL of one invented job on its own rig. Products: { max, maxUnit, rateUnit, form }. Tanks: gallons, what is in it
   * ({ p: product number, amount, unit, own }), leftover and where it went (null: not recorded). Passes: acres and [tank, acres] parts.
   */
  function world() {
    const w = { sql: '', products: [], jobs: [], loads: [], passes: [] };
    w.rig = nid();
    w.sql += `INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${w.rig}','[TR] Rig ${w.rig.slice(-4)}','ground','active');\n`;
    w.product = ({ max = null, maxUnit = max === null ? null : 'gal', form = 'liquid', rateUnit = 'gal' } = {}) => {
      const p = nid();
      w.products.push(p);
      w.rateUnit = rateUnit;
      w.sql += `BEGIN; SET LOCAL session_replication_role=replica;
        INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration,max_label_rate,max_label_rate_unit)
          VALUES ('${p}','[TR] Product ${w.products.length} ${p.slice(-4)}','${form}','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,'EPA-${p.slice(-4)}',${max ?? 'NULL'},${maxUnit ? q(maxUnit) : 'NULL'}); COMMIT;
        INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${p}','${MAIN}',1000,0,0)
          ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;\n`;
      return p;
    };
    /** `lines`: [product, own]; each is planned at 0.2 a acre. */
    w.job = ({ fields, gpa = 6.5, lines }) => {
      const j = { job: nid(), fields: fields.map(() => nid()), lines: lines.map(() => nid()) };
      w.jobs.push(j);
      const total = fields.reduce((s, a) => s + a, 0);
      w.sql += `BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
          ${fields.map((a, i) => `('${j.fields[i]}','${CUSTOMER}','[TR] Field ${j.fields[i].slice(-4)}',${a},true,'IA')`).join(',')}; COMMIT;
        INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
          VALUES ('${j.job}','TR-${j.job.slice(-4)}','${CUSTOMER}','${DAY}','scheduled','${APP}','${w.rig}',${total},${gpa ?? 'NULL'},'${ADMIN}',2026);
        INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ${fields.map((a, i) => `('${j.job}','${j.fields[i]}',${a},${i})`).join(',')};
        INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
          ${lines.map(([p, own], i) => `('${j.lines[i]}','${j.job}','${p}',1,'gal',0.2,'${w.rateUnit}',${Boolean(own)},${own ? `'${VENDOR}'` : 'NULL'},500,${own ? 'NULL' : 1250},${i},'${MAIN}')`).join(',')};\n`;
      return j;
    };
    /** `rows`: [job, line number, product, amount, unit]. */
    w.tank = (gallons, jobs, rows, leftover = 0, went = 'ran_dry') => {
      const load = nid();
      w.loads.push(load);
      const body = rows.map(([j, l, p, amount, unit = 'gal']) => ({ product_id: p, amount, unit, job_id: j.job, job_chemical_id: j.lines[l] }));
      w.sql += as(ADMIN, `SELECT public.confirm_field_load('${load}'::uuid,'${w.rig}'::uuid,'[UNDO] Applicator',${gallons},0,${leftover ?? 'NULL'},${went ? q(went) : 'NULL'},
        ARRAY[${jobs.map((j) => `'${j.job}'::uuid`).join(',')}],${q(JSON.stringify(body))}::jsonb,'mix-${load}') IS NOT NULL`);
      return load;
    };
    /** `edit`: the number of the pass it saves again, at `gpa`. */
    w.pass = (j, field, parts, { gpa = null, edit = null } = {}) => {
      const key = nid();
      const at = w.passes.length;
      const saved = edit === null ? 'NULL,NULL' : `(SELECT id FROM tr_pass WHERE rig='${w.rig}' AND no=${edit}),(SELECT entry_version FROM public.job_applied_records WHERE id=(SELECT id FROM tr_pass WHERE rig='${w.rig}' AND no=${edit}))`;
      const segs = parts.map(([load, acres], i) => `jsonb_build_object('load_id','${load}','sprayed_revision_id',:'rev${i}','observed_revision_id',:'rev${i}','applied_acres','${acres}')`).join(',');
      w.sql += parts.map(([load], i) => `SELECT current_revision_id AS rev${i} FROM public.field_loads WHERE id='${load}' \\gset\n`).join('')
        + `BEGIN; ${claims(edit === null ? APP : ADMIN)} SET LOCAL ROLE authenticated; SELECT public.save_field_work_pass('${j.job}'::uuid,jsonb_build_object('applicator_id','${APP}','vehicle_id','${w.rig}','field_id','${j.fields[field]}',
          'start_at','${DAY}T${String(9 + at).padStart(2, '0')}:00:00-06:00','end_at','${DAY}T${String(9 + at).padStart(2, '0')}:30:00-06:00','crew_member_ids','[]'::jsonb,'rup_values','[]'::jsonb,
          ${gpa === null ? '' : `'carrier_rate_gpa','${gpa}',`}'segments',jsonb_build_array(${segs})),${saved},NULL,'pass-${key}')->>'record_id' AS saved \\gset\nCOMMIT;\n`
        + (edit === null ? `INSERT INTO tr_pass VALUES ('${w.rig}',${at},:'saved');\n` : '');
      if (edit === null) w.passes.push(j);
      return at;
    };
    w.remove = (no) => { w.sql += `SELECT id AS pid, entry_version AS pver FROM public.job_applied_records WHERE id=(SELECT id FROM tr_pass WHERE rig='${w.rig}' AND no=${no}) \\gset\n`
      + as(ADMIN, `SELECT public.review_field_work_pass(:'pid'::uuid,'removed','proof',:pver,'remove-${nid()}') IS NOT NULL`); };
    w.close = (j) => { w.sql += as(ADMIN, `SELECT public.close_field_job('${j.job}'::uuid,'close-${j.job}') IS NOT NULL`); };
    return w;
  }

  /** Each case builds a fresh job, and says what the office is told after the migration. `over` is the label list, the same before and after. */
  const one = (over = {}, { gallons = 400, amount = 8, acres = 40, gpa = 6.5, leftover = 0, went = 'ran_dry', unit = 'gal', close = true } = {}) => () => {
    const w = world(); const p = w.product(over); const j = w.job({ fields: [acres], gpa, lines: [[p]] });
    w.pass(j, 0, [[w.tank(gallons, [j], [[j, 0, p, amount, unit]], leftover, went), acres]]);
    if (close) w.close(j);
    return w;
  };
  const twoTanks = (max, inFirst, inSecond) => () => {
    const w = world(); const p = w.product({ max }); const j = w.job({ fields: [60], lines: [[p]] });
    const first = w.tank(400, [j], [[j, 0, p, inFirst]]); const second = w.tank(130, [j], [[j, 0, p, inSecond]]);
    w.pass(j, 0, [[first, 40], [second, 20]]); w.close(j);
    return w;
  };
  // The label check as 20270502010000 wrote it leaves out a pass with no gallons per acre; the later body lists it as not compared.
  const firstLabelBody = run(`SELECT 'OUT|l|'||md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid='public._field_job_label_check(uuid)'::regprocedure;`).l === '5e441dcf34c7db61bb72fa7b42ac9aa5';
  say(`LABEL_CHECK_BODY ${firstLabelBody ? '20270502010000' : 'a later one'}`);
  const SCENARIOS = {
    A: ['400 gal with 8 gal runs dry on 40 ac at 6.5 gal/ac, label maximum 0.15: only the higher rate is over', one({ max: 0.15 }),
      'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    B: ['the same with a label maximum of 0.10: both are over', one({ max: 0.1 }),
      'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.1 gal', 'P1 0.13 of 0.1'],
    C: ['a gap of exactly 5%', one({ max: 0.2 }, { gpa: 10, acres: 38 }), 'nothing', 'none'],
    D: ['a gap just over 5% (5.25%)', one({ max: 0.2 }, { gpa: 10, acres: 37.9 }),
      'P1 record 0.2, tank 0.2, whole 0.2111 gal; label 0.2 to 0.2111 of 0.2 gal, ONLY IF WHOLE', 'none'],
    E: ['100 gal of it went in a tote: the higher rate is exactly the maximum, so not over', one({ max: 0.15 }, { leftover: 100, went: 'to_tote' }),
      'P1 record 0.13, tank 0.13, whole 0.15 gal; label 0.13 to 0.15 of 0.15 gal', 'none'],
    F: ['100 gal carried to the next tank, which holds 300 gal more with 6 gal: carried mix counts', () => {
      const w = world(); const p = w.product({ max: 0.15 }); const j = w.job({ fields: [40, 40], lines: [[p]] });
      const first = w.tank(400, [j], [[j, 0, p, 8]], 100, 'carried'); const second = w.tank(300, [j], [[j, 0, p, 6]]);
      w.pass(j, 0, [[first, 40]]); w.pass(j, 1, [[second, 40]]); w.close(j);
      return w;
    }, 'P1 record 0.13, tank 0.13, whole 0.15 gal; label 0.13 to 0.15 of 0.15 gal | P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    G: ['two jobs share the tank, 20 ac each: each job is told of its own pass', () => {
      const w = world(); const p = w.product({ max: 0.15 }); const [j, k] = [w.job({ fields: [20], lines: [[p]] }), w.job({ fields: [20], lines: [[p]] })];
      const load = w.tank(400, [j, k], [[j, 0, p, 8]]);
      w.pass(j, 0, [[load, 20]]); w.pass(k, 0, [[load, 20]]); w.close(j); w.close(k);
      return w;
    }, 'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE // P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none // none'],
    H: ['one pass used two tanks and only the first is not accounted for', twoTanks(0.15, 8, 1.3),
      'P1 record 0.1083, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    I: ['the same, the other tank the stronger one: its rate is not raised (0.14 x 400/260 would read as over)', twoTanks(0.15, 4, 2.8),
      'P1 record 0.09, tank 0.065, whole 0.1 gal; label 0.065 to 0.1 of 0.15 gal', 'none'],
    J: ['the same, the other tank already over: the pass is over as recorded, so not "only"', twoTanks(0.15, 8, 3.6),
      'P1 record 0.1467, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal', 'P1 0.18 of 0.15'],
    K: ['no gallons per acre on the pass', one({ max: 0.15 }, { gpa: null, close: false }), 'nothing', firstLabelBody ? 'none' : 'none, 1 not compared'],
    L: ['leftover not recorded', one({ max: 0.15 }, { leftover: null, went: null, close: false }), 'nothing', 'none'],
    M: ['no label maximum', one(), 'P1 record 0.13, tank 0.13, whole 0.2 gal; no label maximum', 'none'],
    N: ['a label maximum in a unit that cannot be compared', one({ max: 0.15, maxUnit: 'lb' }),
      'P1 record 0.13, tank 0.13, whole 0.2 gal; label none to none of 0.15 lb', 'none, 1 not compared'],
    O: ['the record prints fl oz, the label is in gal', one({ max: 0.15, rateUnit: 'fl oz' }),
      'P1 record 16.64, tank 16.64, whole 25.6 fl oz; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    P: ['5 gal ours and 3 gal the grower\'s own of one product: one line, as on the record', () => {
      const w = world(); const p = w.product({ max: 0.15 }); const j = w.job({ fields: [40], lines: [[p], [p, true]] });
      w.pass(j, 0, [[w.tank(400, [j], [[j, 0, p, 5], [j, 1, p, 3]]), 40]]); w.close(j);
      return w;
    }, 'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    Q: ['two passes, one removed: only the kept one counts, and it is the one told of', () => {
      const w = world(); const p = w.product({ max: 0.15 }); const j = w.job({ fields: [40, 20], lines: [[p]] });
      const load = w.tank(400, [j], [[j, 0, p, 8]]);
      w.pass(j, 0, [[load, 40]]); w.remove(w.pass(j, 1, [[load, 20]]));
      return w;
    }, 'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE', 'none'],
    R: ['two passes at 5 and 8 gal/ac: each is raised by the same share (400 of 260)', () => {
      const w = world(); const p = w.product({ max: 0.15 }); const j = w.job({ fields: [20, 20], lines: [[p]] });
      const load = w.tank(400, [j], [[j, 0, p, 8]]);
      w.pass(j, 0, [[load, 20]], { gpa: 5 }); w.pass(j, 1, [[load, 20]], { gpa: 8 }); w.close(j);
      return w;
    }, 'P1 record 0.1, tank 0.1, whole 0.1538 gal; label 0.1 to 0.1538 of 0.15 gal, ONLY IF WHOLE | P1 record 0.16, tank 0.16, whole 0.2462 gal; label 0.16 to 0.2462 of 0.15 gal', 'P1 0.16 of 0.15'],
    S: ['two products in the tank: each by its own label', () => {
      const w = world(); const [p, r] = [w.product({ max: 0.15 }), w.product({ max: 1 })]; const j = w.job({ fields: [40], lines: [[p], [r]] });
      w.pass(j, 0, [[w.tank(400, [j], [[j, 0, p, 8], [j, 1, r, 16]]), 40]]); w.close(j);
      return w;
    }, 'P1 record 0.13, tank 0.13, whole 0.2 gal; label 0.13 to 0.2 of 0.15 gal, ONLY IF WHOLE | P2 record 0.26, tank 0.26, whole 0.4 gal; label 0.26 to 0.4 of 1 gal', 'none'],
  };

  const name = (w, p) => `P${w.products.indexOf(p) + 1}`;
  const told = (w, u) => (u.tank_rates === undefined ? 'no such list' : u.tank_rates.map((r) => {
    assert.ok(w.loads.includes(r.load_id) && u.flags.some((f) => f.code === 'TANK_UNACCOUNTED' && f.load_id === r.load_id), 'only a flagged tank of this job');
    return `${name(w, r.product_id)} record ${n(r.record_rate)}, tank ${n(r.tank_rate)}, whole ${n(r.whole_tank_rate)} ${r.rate_unit}; ${r.max_rate === null ? 'no label maximum'
      : `label ${n(r.label_rate)} to ${n(r.label_whole_tank_rate)} of ${n(r.max_rate)} ${r.max_rate_unit}`}${r.over_only_if_whole ? ', ONLY IF WHOLE' : ''}`;
  }).sort().join(' | ') || 'nothing');
  const labels = (w, u) => `${u.label_over.map((x) => `${name(w, x.product_id)} ${n(x.rate)} of ${n(x.max_rate)}`).join(', ') || 'none'}${u.label_unchecked.length ? `, ${u.label_unchecked.length} not compared` : ''}`;
  const usageSql = (key, job, actor = ADMIN) => as(actor, `SELECT 'OUT|${key}|'||public.get_field_job_usage('${job}'::uuid)::text`);
  /** What a job left behind, without its ids: status, the filed records, the bill and the stock and holds of its products. */
  const outcomeSql = (key, w) => w.jobs.map((j, i) => `SELECT 'OUT|${key}${i}|'||jsonb_build_object('status',(SELECT status FROM public.jobs WHERE id='${j.job}'),
      'records',(SELECT jsonb_agg(jsonb_build_object('acres',ar.total_acres,'products',(SELECT jsonb_agg((e-'product_id'-'product_name'-'epa_registration')||jsonb_build_object('source_vendor_id',e->>'source_vendor_id' IS NOT NULL) ORDER BY e->>'product_name') FROM jsonb_array_elements(ar.product_data) e)) ORDER BY ar.total_acres,ar.product_data::jsonb #>> '{0,quantity}')
        FROM public.application_records ar JOIN public.job_applied_records r ON r.id=ar.job_applied_record_id WHERE r.job_id='${j.job}'),
      'bill',(SELECT jsonb_agg(jsonb_build_object('planned',u.planned,'actual',u.actual,'billable',u.billable,'flagged',u.flagged,'own',u.customer_supplied) ORDER BY u.product_name,u.customer_supplied) FROM public._field_job_usage_lines('${j.job}'::uuid) u),
      'ready',public._field_job_ready_reasons('${j.job}'::uuid)::text ~ 'DECISION_NEEDED',
      'stock',(SELECT jsonb_agg(quantity_available ORDER BY product_id) FROM public.inventory WHERE product_id IN (${w.products.map(q).join(',')}) AND location='${MAIN}'),
      'ledger',(SELECT jsonb_agg(jsonb_build_array(t.transaction_type,t.quantity) ORDER BY t.product_id,t.quantity) FROM public.inventory_transactions t WHERE t.product_id IN (${w.products.map(q).join(',')})),
      'holds',(SELECT count(*) FROM public.inventory_holds h WHERE h.source_id='${j.job}'))::text;\n`).join('');

  /** Builds every case at once, then reads what the office is told and what each job left behind. */
  function runAll() {
    const built = Object.entries(SCENARIOS).map(([key, [title, build, after, over]]) => ({ key, title, after, over, w: build() }));
    run(`CREATE TABLE IF NOT EXISTS public.tr_pass(rig uuid, no int, id uuid);\n${built.map((b) => b.w.sql).join('')}`);
    readAll(built);
    return built;
  }
  function readAll(built) {
    const got = run(built.map((b) => b.w.jobs.map((j, i) => usageSql(`${b.key}u${i}`, j.job)).join('') + outcomeSql(`${b.key}o`, b.w)).join(''));
    for (const b of built) {
      b.usage = b.w.jobs.map((_, i) => JSON.parse(got[`${b.key}u${i}`]));
      b.told = b.usage.map((u) => told(b.w, u)).join(' // ');
      b.labels = b.usage.map((u) => labels(b.w, u)).join(' // ');
      b.outcome = b.w.jobs.map((_, i) => got[`${b.key}o${i}`]).join(' // ');
    }
  }
  /** Everything stored in every public table. */
  const TABLES = run(`SELECT 'OUT|t|'||string_agg(format('SELECT %L AS t, md5(COALESCE(string_agg(md5(x::text),'''' ORDER BY md5(x::text)),'''')) AS h FROM public.%I x',c.relname,c.relname),' UNION ALL ')
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND c.relname<>'tr_pass';`).t;
  const dataState = () => run(`SELECT 'OUT|h|'||md5(string_agg(t||h,'#' ORDER BY t))||' in '||count(*)||' tables' FROM (${TABLES}) d;`).h;
  const functionState = () => run(`SELECT 'OUT|f|'||(SELECT md5(string_agg(concat_ws('|',pg_get_functiondef(p.oid),p.proowner,p.proacl::text,obj_description(p.oid,'pg_proc')),'#' ORDER BY p.oid::regprocedure::text))
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f')||' '||(SELECT md5(string_agg(version||name,'#' ORDER BY version)) FROM supabase_migrations.schema_migrations);`).f;
  const PREVIEW = run(`SELECT 'OUT|p|'||(to_regprocedure('public.preview_field_job_invoices(uuid)') IS NOT NULL);`).p === 'true';
  /** The bill preview of the closed jobs as the office sees it, or its refusal; "billable" lines where this checkout has no preview. */
  const previews = (built) => {
    const answers = built.flatMap((b) => b.w.jobs.map((j) => (PREVIEW
    ? docker(psqlArgs, { input: as(ADMIN, `SELECT public.preview_field_job_invoices('${j.job}'::uuid)::text`), allowFailure: true })
    : docker(psqlArgs, { input: as(ADMIN, `SELECT public.field_job_billing_ready('${j.job}'::uuid)::text`), allowFailure: true }))).map((r) => r.stdout + (/ERROR:[^\n]*/.exec(r.stderr)?.[0] ?? '')));
    return `${createHash('md5').update(answers.join('#')).digest('hex')}, ${answers.filter((x) => !x.includes('ERROR:')).length} of ${answers.length} answered`;
  };

  say('--- BEFORE the migration ---');
  const first = runAll();
  for (const b of first) check(`${b.key}a`, b.title, `no such list; label ${b.over}`, `${b.told.split(' // ')[0]}; label ${b.labels}`);
  // A label note saved before the migration, on the pass that is over as recorded.
  const noted = first.find((b) => b.key === 'B');
  const noteCase = one({ max: 0.1 }, { close: false })();
  run(noteCase.sql);
  const noteJob = noteCase.jobs[0].job;
  const noteState = JSON.parse(run(usageSql('n', noteJob)).n).label_over[0].state;
  run(as(ADMIN, `SELECT public.save_field_job_label_note('${noteJob}'::uuid,'${noteCase.products[0]}'::uuid,${q(noteState)},'agronomist agreed','note-1') IS NOT NULL`));
  const noteLine = () => { const u = JSON.parse(run(usageSql('n', noteJob)).n); return `covered ${u.label_over[0].covered}, same state ${u.label_over[0].state === noteState}`; };
  assert.ok(noted && noteLine() === 'covered true, same state true', 'the note covers the pass');

  const [dataBefore, functionsBefore, previewBefore] = [dataState(), functionState(), previews(first)];
  const apart = docker(psqlArgs, { input: text(FILE), allowFailure: true });
  check('X1', 'run one statement at a time the migration is refused and changes nothing', 'refused, as before', `${apart.status === 0 ? 'APPLIED' : 'refused'}, ${functionState() === functionsBefore ? 'as before' : 'CHANGED'}`);
  applyAsOneMessage(FILE);
  const functionsAfter = functionState();
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${createHash('sha256').update(text(FILE)).digest('hex')}`);

  say('--- AFTER the migration, the same jobs ---');
  const was = first.map((b) => ({ usage: b.usage, outcome: b.outcome }));
  readAll(first);
  for (const b of first) check(`${b.key}b`, b.title, `${b.after}; label ${b.over}`, `${b.told}; label ${b.labels}`);
  const rest = (usage) => JSON.stringify(usage.map(({ tank_rates: _new, ...u }) => u));
  check('Y1', 'every other thing the office reads about those jobs is the same, and so is what each left behind', 'same, same',
    `${first.every((b, i) => rest(b.usage) === rest(was[i].usage)) ? 'same' : 'DIFFERENT'}, ${first.every((b, i) => b.outcome === was[i].outcome) ? 'same' : 'DIFFERENT'}`);
  check('Y2', `not one stored row changed in the apply or the reads: spray records, stock, holds, bills`, dataBefore, dataState());
  check('Y3', PREVIEW ? 'the bill preview is the same' : 'the ready-to-bill answer and the billed amounts are the same (this checkout has no preview)', previewBefore, previews(first));
  check('Y4', 'a label note saved before still covers its pass', 'covered true, same state true', noteLine());

  say('--- AFTER the migration, the same work done again on fresh jobs ---');
  const second = runAll();
  check('Z1', 'each is told the same', first.map((b) => b.told).join('\n'), second.map((b) => b.told).join('\n'));
  const differs = second.filter((b, i) => b.outcome !== was[i].outcome).map((b) => b.key).join(',');
  check('Z2', 'mixing, spraying and closing them files the same records and amounts, and bills, draws and holds the same', 'same', differs ? `DIFFERENT ${differs}` : 'same');
  check('Z3', 'the warning stops no close: every closed case is completed', 'completed only', [...new Set(second.filter((b) => !['K', 'L', 'Q'].includes(b.key)).flatMap((b) => b.outcome.split(' // ').map((o) => JSON.parse(o).status)))].join() + ' only');

  const example = JSON.parse(second.find((b) => b.key === 'A').outcome);
  check('Z4', "the example's record says 5.2 gal at 0.13, all 8 gal came out of stock, and the actual amount is 8", '5.2 at 0.13, stock 992, actual 8',
    `${n(example.records[0].products[0].quantity)} at ${n(example.records[0].products[0].rate_per_acre)}, stock ${n(example.stock[0])}, actual ${n(example.bill[0].actual)}`);

  // The office finds out it was 10 gal/ac, corrects the closed job and saves the pass again.
  const fix = second.find((b) => b.key === 'A');
  const recordA = () => run(`SELECT 'OUT|r|'||string_agg(trim_scale(round((e->>'quantity')::numeric,6))||' at '||trim_scale(round((e->>'rate_per_acre')::numeric,6)),',') FROM public.application_records ar JOIN public.job_applied_records r ON r.id=ar.job_applied_record_id,
    jsonb_array_elements(ar.product_data) e WHERE r.job_id='${fix.w.jobs[0].job}';`).r;
  const recordBefore = recordA();
  const at = fix.w.sql.length;
  fix.w.sql += as(ADMIN, `SELECT public.start_field_job_correction('${fix.w.jobs[0].job}'::uuid,'it was 10','start-a') IS NOT NULL`);
  fix.w.pass(fix.w.jobs[0], 0, [[fix.w.loads[0], 40]], { gpa: 10, edit: 0 });
  fix.w.sql += `SELECT id AS cid FROM public.field_job_corrections WHERE job_id='${fix.w.jobs[0].job}' \\gset\n`
    + as(ADMIN, `SELECT public.finish_field_job_correction('${fix.w.jobs[0].job}'::uuid,:'cid'::uuid,'finish-a') IS NOT NULL`);
  run(fix.w.sql.slice(at));
  readAll([fix]);
  check('T1', 'the pass saved again at 10 gal/ac: the warning is gone, the record goes from 5.2 to 8 gal and the label list has the 0.2',
    '5.2 at 0.13 to 8 at 0.2; nothing; label P1 0.2 of 0.15', `${recordBefore} to ${recordA()}; ${fix.told}; label ${fix.labels}`);

  // Cost of the extra reading, on the example job (shown, not a pass or fail).
  const timed = (sql) => Number(/Execution Time: ([\d.]+)/.exec(docker(psqlArgs, { input: `BEGIN; ${claims(ADMIN)} ${sql}; ROLLBACK;` }).stdout)?.[1]);
  const jobA = first[0].w.jobs[0].job;
  say(`TIMING get_field_job_usage ${timed(`EXPLAIN ANALYZE SELECT public.get_field_job_usage('${jobA}'::uuid)`)} ms, of which the new list ${timed(`EXPLAIN ANALYZE SELECT * FROM public._field_job_tank_rates('${jobA}'::uuid)`)} ms`);

  // Who may read it.
  const job = first[0].w.jobs[0].job;
  const anon = (role, sql) => tryRun(`BEGIN; SELECT set_config('request.jwt.claims','{"role":"${role}"}',true); SET LOCAL ROLE ${role}; ${sql}; ROLLBACK;`);
  const read = `SELECT public.get_field_job_usage('${job}'::uuid)`;
  const own = `SELECT * FROM public._field_job_tank_rates('${job}'::uuid)`;
  check('W1', 'only the office reads it: a rep may; an applicator, a signed-out caller and the server role may not', 'ok | FIELD_WORK_OFFICE_ONLY | permission denied | permission denied',
    [tryRun(as(REP, read)), tryRun(as(APP, read)), anon('anon', read), anon('service_role', read)].map((r) => r.replace(/:.*| for function.*/, '')).join(' | '));
  check('W2', 'no login runs the private part', 'permission denied x3', `${[...new Set([tryRun(as(ADMIN, own)), anon('anon', own), anon('service_role', own)].map((r) => r.replace(/ for function.*/, '')))].join(', ')} x3`);

  const smoke = () => (/SMOKE_[A-Z]+[^\n]*/.exec(docker(psqlArgs, { input: text(SMOKE), allowFailure: true }).stderr) ?? ['no answer'])[0].trim();
  const beforeSmoke = dataState();
  check('S1', 'the rolled-back smoke passes and writes nothing', 'SMOKE_PASS_ROLLBACK field tank rates: S1 ok, S2 ok, data same', `${smoke()}, data ${dataState() === beforeSmoke ? 'same' : 'CHANGED'}`);

  // The smoke against a helper that finds nothing, both rolled back.
  const helper = text(FILE).slice(text(FILE).indexOf('CREATE FUNCTION public._field_job_tank_rates('));
  const empty = helper.slice(0, helper.indexOf('$function$;') + 11).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION').replace('WHERE n.rate IS NOT NULL', 'WHERE false');
  assert.ok(empty.includes('WHERE false'), 'the helper to break is there');
  check('S2', 'the smoke fails when the rates disappear', 'SMOKE_FAIL: S2', (/SMOKE_[A-Z]+: S2|SMOKE_PASS[^\n]*/.exec(docker(psqlArgs, { input: `BEGIN;\n${empty}\n${text(SMOKE)}`, allowFailure: true }).stderr) ?? ['no answer'])[0]);

  say('--- UNDO ---');
  const undo = () => { const r = docker(psqlArgs, { input: text(REVERSE), allowFailure: true }); return r.status === 0 ? 'undone' : (/FIELD_TANK_RATES_REVERSE: ([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr).trim(); };
  run("INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ('20270601000000','20270601000000_later',ARRAY[]::text[]);");
  check('U1', 'refused while a later migration is in the ledger', 'later migrations are applied: 20270601000000_later. Undo them first, newest first., as it was', `${undo()}, ${run("DELETE FROM supabase_migrations.schema_migrations WHERE version='20270601000000';") && functionState() === functionsAfter ? 'as it was' : 'CHANGED'}`);
  const kept = dataState();
  check('U2', 'the undo puts back every function and the ledger exactly, and no row changes', 'undone, as before, data same', `${undo()}, ${functionState() === functionsBefore ? 'as before' : 'NOT AS BEFORE'}, data ${dataState() === kept ? 'same' : 'CHANGED'}`);
  readAll(first);
  check('U3', 'the office reads what it read before', 'same', first.every((b, i) => JSON.stringify(b.usage) === JSON.stringify(was[i].usage)) ? 'same' : 'DIFFERENT');
  check('U4', 'the smoke then says the migration is not applied; a second undo is refused', 'SMOKE_PREREQ, 20270504220000 is not in the ledger, so it is not applied here or what came later is unknown', `${smoke().slice(0, 12)}, ${undo()}`);
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  check('U5', 'the migration goes on again as the first time', 'applied, same', `${again.status === 0 ? 'applied' : again.stderr}, ${functionState() === functionsAfter ? 'same' : 'DIFFERENT'}`);
  check('U6', 'applying it twice is refused', 'already applied', /already applied/.exec(applyAsOneMessage(FILE, { allowFailure: true }).stderr)?.[0] ?? 'ran');
}
