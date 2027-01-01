/**
 * Cases for prove-field-billing-preview-real-schema.mjs (run through that file, never alone).
 * Every fixture is invented. Expected cents and quantities are docs/plans/field-application/SCENARIOS.md, printed by
 * scenarios-calc.py; case names carry the scenario (S1...) or proof number from CONTRACT-field-billing.md.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// afterApply, extra and beforeReverse let a later migration's prover (prove-field-billing-before-invoices-real-schema.mjs) run these
// cases with that migration on top, and add its own cases before the reverse. extra may answer 'stop' to end there. fixturesOnly
// skips this file's own cases and goes straight to extra. Without them nothing changes.
export async function prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, afterApply, extra, beforeReverse, fixturesOnly, ownServiceAcres = false }) {
  const { attempt, applyAsOneMessage, docker, id, NAME, psql, scalar, USERS } = H;
  const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
  let seq = 0x7000;
  const nid = () => id((seq++).toString(16));
  const MAIN = 'Main Warehouse';
  const APP = USERS.applicator;
  const ADMIN = USERS.admin;
  const REP = USERS.rep;
  const TUE = '2026-11-17';
  const WED = '2026-11-18';
  const THU = '2026-11-19';
  const at = (day, hour = '09') => `${day}T${hour}:00:00-06:00`;

  function caseResult(number, name, expected, observed, pass) {
    CASES.push({ number, name, expected: String(expected), observed: String(observed), pass: Boolean(pass) });
    say(`CASE ${String(number).padEnd(5)} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  }
  const same = (number, name, expected, observed) => caseResult(number, name, expected, observed, expected === observed);
  const asUser = (statement) => `SET LOCAL ROLE authenticated; ${statement} RESET ROLE;`;
  const rpc = (actor, expression, { commit = true } = {}) =>
    attempt(actor, `${asUser(`SELECT ${expression} INTO r;`)} v:=r::text;`, { commit });
  function okJson(raw, label) {
    assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
    return JSON.parse(raw.slice(3));
  }
  const call = (actor, expression, label) => okJson(rpc(actor, expression), label);
  const code = (raw) => (raw.startsWith('ok|') ? 'ok' : raw.split(':')[0].split('|').at(-1));
  const val = (sql) => scalar(sql);
  // Fixture writes no screen makes (a changed stock unit, an old quote): triggers off for this transaction only.
  const asFixture = (sql) => psql(`BEGIN; SET LOCAL session_replication_role=replica; ${sql} COMMIT;`);
  function attemptAnon(statement) {
    return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
      input: `BEGIN; SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET LOCAL ROLE anon; ${statement}; ROLLBACK;`, allowFailure: true,
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Candidate apply: the exact text that was hashed, as one message. A price stored before it gets its unit filled.
  // ---------------------------------------------------------------------------------------------------------------
  const copyDir = mkdtempSync(path.join(tmpdir(), 'fbill-'));
  const hashedCopy = path.join(copyDir, CANDIDATE);
  let applied; let reapply;
  try {
    writeFileSync(hashedCopy, SQL);
    // As if new functions went to a reporting login by default (0b).
    psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO metabase_ro;');
    applied = applyAsOneMessage(hashedCopy, { allowFailure: true });
    if (applied.status === 0) reapply = applyAsOneMessage(hashedCopy, { allowFailure: true });
  } finally { rmSync(copyDir, { recursive: true, force: true }); }
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${HASH}`);
  caseResult('0a', 'a second apply is refused by the preflight and changes nothing', 'FIELD_BILLING_PREFLIGHT already applied',
    (reapply.stderr.match(/FIELD_BILLING_PREFLIGHT[^\n]*/) ?? ['applied?'])[0], reapply.status !== 0 && reapply.stderr.includes('already applied'));
  psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM metabase_ro;');
  const runners = val(`SELECT string_agg(DISTINCT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END||' '||(p.proname ~ '^_')::text, ', ' ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END||' '||(p.proname ~ '^_')::text)
    FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE p.pronamespace='public'::regnamespace
     AND a.grantee<>p.proowner AND (p.proname ~ '^_field_job_' OR p.proname IN ('preview_field_job_invoices','choose_field_job_billing','confirm_field_job_zero_price','decide_field_job_product'));`);
  caseResult('0b', 'Only signed-in users may run the four office actions, and nobody the private functions, also where new functions go to a reporting login by default', 'authenticated false', runners, runners === 'authenticated false');
  if (afterApply) await afterApply();

  // ---------------------------------------------------------------------------------------------------------------
  // Fixtures. P2 has the lowest customer id, then P3, then P1 (the job's customer), so a tie by id shows.
  // ---------------------------------------------------------------------------------------------------------------
  const P2 = nid(); const P3 = nid(); const P1 = nid();
  const PAYERS = [P1, P2, P3];
  const INACTIVE_ADMIN = nid(); const DENIED_REP = nid(); const REP2 = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${INACTIVE_ADMIN}','fbill-inactive@example.invalid','{"full_name":"[FB] Inactive Admin","role":"admin"}'::jsonb),
      ('${DENIED_REP}','fbill-denied@example.invalid','{"full_name":"[FB] Jobs Denied Rep","role":"sales_rep"}'::jsonb),
      ('${REP2}','fbill-rep2@example.invalid','{"full_name":"[FB] Rep Two","role":"sales_rep"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET is_active=false WHERE id='${INACTIVE_ADMIN}';
      UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${DENIED_REP}';
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES
        ('${P1}','[FB] P1 Grower',true,1),('${P2}','[FB] P2 Landlord',true,1),('${P3}','[FB] P3 Landlord',true,1);
    COMMIT;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  const VENDOR_CS = val(`SELECT id::text FROM public.vendors WHERE is_customer_source LIMIT 1;`);
  assert.ok(VENDOR_CS, 'the grower-supplied source vendor exists');
  const VENDOR = nid();
  asFixture(`INSERT INTO public.vendors(id,name) VALUES ('${VENDOR}','[FB] Vendor V');`);

  function mkService({ rate = 875, bills = true } = {}) {
    const s = nid();
    asFixture(`INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,cost_per_acre_cents,is_active,bills_customer)
      VALUES ('${s}',${q(`[FB] Service ${s.slice(-4)}`)},${rate},500,true,${bills});`);
    return s;
  }
  // price is the list price in dollars; history [[day, old, new]] dates list-price changes.
  function mkProduct({ price = 12.5, cost = 5, history = [], unit = 'Gal' } = {}) {
    const p = nid();
    asFixture(`INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,
        tier3_price,is_active,is_rup,epa_registration)
      VALUES ('${p}',${q(`[FB] Product ${p.slice(-4)}`)},'liquid','${unit}','${unit}','gal',${cost},${price},${price},${price},true,false,
        ${q(`EPA-${p.slice(-4)}`)});
      ${history.map(([day, from, to]) => `INSERT INTO public.cost_history(product_id,changed_by,change_source,changed_at,old_tier1_price,old_tier2_price,old_tier3_price,
        new_tier1_price,new_tier2_price,new_tier3_price) VALUES ('${p}','${ADMIN}','product_page','${at(day, '12')}',${from},${from},${from},${to},${to},${to});`).join('')}`);
    psql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${p}','${MAIN}',100000,0,0) ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=100000;`);
    return p;
  }
  // The job screen refuses a blank price on a product with no list price, so the list price goes after the job is saved.
  const dropListPrice = (p) => asFixture(`UPDATE public.products SET tier1_price=NULL,tier2_price=NULL,tier3_price=NULL WHERE id='${p}';`);
  const V = nid();
  psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${V}','[FB] Rig','ground','active');`);

  // Splits: [{ from, shares: { customer: pct | [productPct, applicationPct] } }]; none = the field's owner pays.
  const SOLE = [{ from: '2026-01-01', shares: { [P1]: 100 } }];
  const HALF = [{ from: '2026-01-01', shares: { [P1]: 50, [P2]: 50 } }];
  const THIRDS = [{ from: '2026-01-01', shares: { [P1]: 33.333334, [P2]: 33.333333, [P3]: 33.333333 } }];
  const micro = (pct) => Math.round(pct * 1e6);
  // fields: [{ acres (planned), owner = P1, split }]; recipe: [{ product, rate, rateUnit, price (cents), priceUnit, cs, vendor }];
  // shares: the split saved on the job, [{ field: index, customer, pct }].
  let jobNo = 1;
  function mkJob({ fields, recipe, service = null, shares = [], customer = P1, createdBy = ADMIN }) {
    const job = nid();
    const fieldIds = fields.map(() => nid());
    const lines = recipe.map(() => nid());
    const versions = fields.flatMap((f, i) => (f.split ?? []).map((v, n) => ({ id: nid(), field: fieldIds[i], n: n + 1, ...v })));
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
        ${fields.map((f, i) => `('${fieldIds[i]}','${f.owner ?? P1}',${q(`[FB] Field ${'ABCDEFGH'[i]} ${fieldIds[i].slice(-4)}`)},${f.acres},true,'IA')`).join(',')};
      ${versions.map((v) => `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v.id}','${v.field}',${v.n},'${v.from}');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
        ${Object.entries(v.shares).map(([c, s]) => `('${v.id}','${c}',${micro([s].flat()[0])},${micro([s].flat().at(-1))})`).join(',')};`).join('\n')}`);
    psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,
          application_service_id)
        VALUES ('${job}',${q(`FB-${String(jobNo++).padStart(3, '0')}`)},'${customer}','${TUE}','scheduled','${APP}','${V}',
          ${fields.reduce((s, f) => s + f.acres, 0)},10,'${createdBy}',2026,${service ? `'${service}'` : 'NULL'});
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES
        ${fields.map((f, i) => `('${job}','${fieldIds[i]}',${f.acres},${i})`).join(',')};
      ${recipe.length ? `INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,
          cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
        ${recipe.map((r, i) => `('${lines[i]}','${job}','${r.product}',1,'${r.priceUnit ?? 'gal'}',${r.rate},'${r.rateUnit ?? 'gal'}',${r.cs ? 'true' : 'false'},
          ${r.cs ? `'${VENDOR_CS}'` : r.vendor ? `'${r.vendor}'` : 'NULL'},${r.cost ?? 500},${r.cs ? 'NULL' : r.price === undefined ? 1250 : (r.price ?? 'NULL')},${i},'${MAIN}')`).join(',')};` : ''}`);
    if (shares.length) {
      asFixture(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES
        ${shares.map((s) => `('${job}','${fieldIds[s.field]}','${s.customer}',${s.pct})`).join(',')};`);
    }
    return { job, fields: fieldIds, lines, recipe };
  }
  // One tank. inputs: [{ product, amount, line }] on job J.
  function tank(J, inputs, { acres, actor = ADMIN } = {}) {
    const load = nid();
    const body = inputs.map((x) => ({ product_id: x.product, amount: x.amount, unit: 'gal', job_id: J.job, ...(x.line ? { job_chemical_id: x.line } : {}) }));
    call(actor, `public.confirm_field_load('${load}'::uuid,'${V}'::uuid,'[UNDO] Applicator',${acres * 10 + 100},0,0,'ran_dry',ARRAY['${J.job}'::uuid],
      ${q(JSON.stringify(body))}::jsonb,${q(`confirm-${load}`)})`, `confirm ${load}`);
    return load;
  }
  const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
  function saveExpr(J, field, segments, { day = TUE, record = null } = {}) {
    const body = { applicator_id: APP, vehicle_id: V, start_at: at(day), end_at: at(day), field_id: field, extra_field_note: null,
      applied_acres: segments.reduce((s, x) => s + x[1] * 10000, 0) / 10000, notes: null, crew_member_ids: [], acres_left: null, resume_note: null, rup_values: [],
      start_weather: null, end_weather: null,
      segments: segments.map(([load, a]) => { const r = revision(load); return { load_id: load, sprayed_revision_id: r, observed_revision_id: r, applied_acres: a }; }) };
    return `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${record ? `'${record}'::uuid` : 'NULL'},
      ${record ? `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')` : 'NULL'},NULL,${q(`pass-${nid()}`)})`;
  }
  const pass = (J, field, segments, opts = {}) => call(opts.actor ?? APP, saveExpr(J, field, segments, opts), `pass ${J.job}`).record_id;
  const close = (J) => call(ADMIN, `public.close_field_job('${J.job}'::uuid,${q(`close-${J.job}`)})`, `close ${J.job}`);
  // Sprays every field from one tank and closes. inputs default to each recipe line at its planned amount.
  function spray(J, acres, { inputs = null, day = TUE } = {}) {
    const total = acres.reduce((s, a) => s + a, 0);
    const load = tank(J, inputs ?? J.recipe.map((r, i) => ({ product: r.product, amount: Number((r.rate * total / (r.rateUnit === 'fl oz' ? 128 : 1)).toFixed(6)), line: J.lines[i] })), { acres: total });
    const passes = acres.map((a, i) => pass(J, J.fields[i], [[load, a]], { day }));
    close(J);
    return { load, passes };
  }
  const usage = (J, actor = ADMIN) => call(actor, `public.get_field_job_usage('${J.job}'::uuid)`, `usage ${J.job}`);
  const usageLine = (J, product, cs = false) => usage(J).products.find((p) => p.product_id === product && p.customer_supplied === cs);
  function decide(J, product, choice, quantity = null) {
    return call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${product}'::uuid,${q(choice)},${q(usageLine(J, product).state)},
      ${quantity ?? 'NULL'},${choice === 'typed' ? "'measured at the shop'" : 'NULL'},${q(`decide-${nid()}`)})`, `decide ${choice}`);
  }
  const previewExpr = (J) => `public.preview_field_job_invoices('${J.job}'::uuid)`;
  // Every complete preview must add up, whatever the case checks (proof 18).
  const badSums = [];
  let summed = 0;
  function preview(J, actor = ADMIN) {
    const p = call(actor, previewExpr(J), `preview ${J.job}`);
    if (p.complete) {
      summed += 1;
      const sum = (xs) => xs.reduce((s, x) => s + x, 0);
      const units = (x) => Math.round(Number(x) * 10000);
      for (const l of p.lines) {
        const parts = p.payers.flatMap((y) => y.lines.filter((x) => x.kind === l.kind && x.product_id === l.product_id && x.customer_supplied === l.customer_supplied));
        if (l.amount_cents !== 0 && sum(parts.map((x) => x.amount_cents)) !== l.amount_cents) badSums.push(`${p.job_number} ${l.name} cents`);
        // Only a payer who owes a cent on under 0.0001 may add 0.0001 (R5), and only a priced line of 0 cents has no payer (R4).
        const over = sum(parts.map((x) => units(x.quantity))) - units(l.quantity);
        const lifted = l.unit_price_cents > 0 ? parts.filter((x) => units(x.quantity) === 1).length : 0;
        if (parts.length ? over < 0 || over > lifted : units(l.quantity) > 0 && !(l.unit_price_cents > 0 && l.amount_cents === 0)) badSums.push(`${p.job_number} ${l.name} units`);
      }
      if (sum(p.payers.map((y) => y.total_cents)) !== p.total_cents) badSums.push(`${p.job_number} payers`);
      if (sum(p.lines.map((l) => l.amount_cents)) !== p.total_cents) badSums.push(`${p.job_number} lines`);
    }
    return p;
  }
  // "total: P1 (qty)/P2 (qty)/P3 (qty)" for one line, as the scenario tables print it.
  function lineText(p, product) {
    const is = (x) => (product === 'service' ? x.kind === 'service' : x.product_id === product && !x.customer_supplied);
    const l = p.lines.find(is);
    if (!l) return 'no line';
    return `${Number(l.quantity)}=${l.amount_cents}: ${PAYERS.map((c) => {
      const x = p.payers.find((y) => y.customer_id === c)?.lines.find(is);
      return x ? `${x.amount_cents}(${Number(x.quantity)})` : '-';
    }).join('/')}`;
  }
  const totals = (p) => `${p.total_cents}: ${PAYERS.map((c) => p.payers.find((y) => y.customer_id === c)?.total_cents ?? '-').join('/')}`;
  const table = (p, ...products) => `${products.map((x) => lineText(p, x)).join(' | ')} | ${totals(p)}`;
  const codes = (p) => p.reasons.map((r) => r.code + (r.why ? `[${r.why.join('+')}]` : '')).join(',') || '(ready)';
  const priceOf = (p, product) => p.prices.find((x) => x.product_id === product);
  const chooseExpr = (J, state, kind, target, value, reason = null, key = `choose-${nid()}`, source = null) =>
    `public.choose_field_job_billing('${J.job}'::uuid,${q(state)},${q(kind)},${target ? `'${target}'::uuid` : 'NULL'},${q(value)},${reason ? q(reason) : 'NULL'},${q(key)}${source ? `,${q(source)}` : ''})`;
  // The screen's click: the first listed price at that amount. With a reason, the amount was typed.
  const listed = (p, product, cents) => { const o = priceOf(p, product).options.filter((x) => String(x.price_cents) === cents).sort((a, b) => a.source.localeCompare(b.source))[0];
    return o ? (o.quote_id ?? o.source) : null; };
  const choose = (J, kind, target, value, reason = null, actor = ADMIN) => {
    const p = preview(J, actor);
    return call(actor, chooseExpr(J, p.state, kind, target, value, reason, undefined, kind === 'price' && !reason ? listed(p, target, value) : null), `choose ${kind} ${value}`);
  };

  // ---------------------------------------------------------------------------------------------------------------
  // The scenario tables. X's list price is not its job price, so a wrong price source shows.
  // ---------------------------------------------------------------------------------------------------------------
  const X = mkProduct({ price: 55.55 });
  const Y = mkProduct({ price: 23.19 });
  const SVC = mkService();
  const XLINE = { product: X, rate: 32, rateUnit: 'fl oz', price: 4137 };
  const YLINE = { product: Y, rate: 24, rateUnit: 'fl oz', price: 2319 };
  const std = ({ a = 51, b = 110, c = 71, splitB = HALF, splitC = THIRDS, recipe = [XLINE], service = SVC, shares = [] } = {}) =>
    mkJob({ fields: [{ acres: a, split: SOLE }, { acres: b, split: splitB }, { acres: c, split: splitC }], recipe, service, shares });
  const tools = { H, say, same, caseResult, call, rpc, code, val, asFixture, nid, q, USERS, P1, P2, P3, SOLE, HALF, THIRDS, mkProduct, mkService, mkJob, dropListPrice, tank, pass, close, spray, decide,
    usage, usageLine, preview, previewExpr, choose, chooseExpr, codes, totals, table, priceOf, X, Y, SVC, XLINE, YLINE, std, ADMIN, REP, REP2, APP, DENIED_REP, INACTIVE_ADMIN, revision, saveExpr, raceInOrder,
    attemptAnon, V, TUE, WED, THU };
  if (fixturesOnly) { await extra(tools); return; }
  const xIn = (J, amount) => ({ inputs: [{ product: X, amount, line: J.lines[0] }] });
  // With 20270505120000 on top a payer's service quantity is their own application acres, not the acres the cent rounding moved.
  const svc = (text) => (ownServiceAcres ? text.replace(/(^|\| )(228|227\.7|218|289)=[^|]*/g, (line) => line.replace(/\(([\d.]+)\)/g, (_, acres) => `(${Math.round(Number(acres) * 1000) / 1000})`)) : text);
  const SVC_STD = svc('228=199500: 111127(127.0002)/68249(77.9999)/20124(22.9999)');
  const X_STD = '57=235809: 131351(31.7502)/80671(19.4999)/23787(5.7499)';
  const S1_TABLE = `${X_STD} | ${SVC_STD} | 435309: 242478/148920/43911`;

  const J1 = std();
  spray(J1, [49, 110, 69], xIn(J1, 58));
  const p1 = preview(J1);
  same('S1', 'Standard job: planned 51/110/71, sprayed 49/110/69, 58 gal tank', `${S1_TABLE} ready`, `${table(p1, X, 'service')} ${p1.ready ? 'ready' : codes(p1)}`);
  const p3 = p1.payers.find((y) => y.customer_id === P3);
  same(8, 'A payer with a share on one field only sees that field, on their invoice only', '1 field, C, 69 ac x 1/3 = 23; lines product,service; gets an invoice',
    `${p3.fields.length} field, ${p3.fields[0].field_name.split(' ')[2]}, 69 ac x 1/3 = ${Number(p3.fields[0].acres)}; lines ${p3.lines.map((l) => l.kind).join(',')}; gets ${p3.gets_invoice ? 'an' : 'NO'} invoice`);

  const J2 = std();
  spray(J2, [49, 110, 68.7], xIn(J2, 58));
  same('S2', 'Decimal acres (68.7)', svc('56.925=235499: 131247(31.7252)/80568(19.4749)/23684(5.7249) | 227.7=199238: 111039(126.9002)/68162(77.8999)/20037(22.8999) | 434737: 242286/148730/43721'),
    table(preview(J2), X, 'service'));

  const J3 = std({ splitB: [{ from: '2026-01-01', shares: { [P1]: [50, 100], [P2]: [50, 0] } }],
    splitC: [{ from: '2026-01-01', shares: { [P1]: [33.333334, 50], [P2]: [33.333333, 50], [P3]: [33.333333, 0] } }] });
  spray(J3, [49, 110, 69], xIn(J3, 58));
  same('S3', 'Product and application split differently', `${X_STD} | 228=199500: 169313(193.5)/30187(34.5)/- | 435309: 300664/110858/23787`, table(preview(J3), X, 'service'));

  // S4: the mix changed between loads; the tank that sprayed each field decides who pays for it.
  const J4 = std();
  const L4a = tank(J4, [{ product: X, amount: 12.25, line: J4.lines[0] }], { acres: 49 });
  const L4b = tank(J4, [{ product: Y, amount: 33.5625 }], { acres: 179 });
  pass(J4, J4.fields[0], [[L4a, 49]]); pass(J4, J4.fields[1], [[L4b, 110]]); pass(J4, J4.fields[2], [[L4b, 69]]);
  close(J4);
  const p4open = preview(J4);
  decide(J4, X, 'planned'); decide(J4, Y, 'actual');
  const p4planned = lineText(preview(J4), X);
  decide(J4, X, 'actual');
  same('S4', 'Mix changed between loads: waits for both picks; X planned bills all payers as S1; X actual bills only field A',
    `DECISION_NEEDED,DECISION_NEEDED complete false | ${X_STD} | 12.25=50678: 50678(12.25)/-/- | 33.5625=77831: 33916(14.6252)/33915(14.6249)/10000(4.3124) | ${SVC_STD} | 328009: 195721/102164/30124`,
    `${codes(p4open)} complete ${p4open.complete} | ${p4planned} | ${table(preview(J4), X, Y, 'service')}`);

  const J4b = std();
  const L4c = tank(J4b, [{ product: X, amount: 22.25, line: J4b.lines[0] }], { acres: 89 });
  const L4d = tank(J4b, [{ product: Y, amount: 26.0625 }], { acres: 139 });
  pass(J4b, J4b.fields[0], [[L4c, 49]]); pass(J4b, J4b.fields[1], [[L4c, 40], [L4d, 70]]); pass(J4b, J4b.fields[2], [[L4d, 69]]);
  close(J4b);
  decide(J4b, X, 'actual'); decide(J4b, Y, 'actual');
  same('S4b', 'One field from two loads: products by what each tank put there, its acres billed once',
    `22.25=92048: 71364(17.25)/20684(5)/- | 26.0625=60439: 25220(10.8752)/25219(10.8749)/10000(4.3124) | ${SVC_STD} | 351987: 207711/114152/30124`,
    table(preview(J4b), X, Y, 'service'));

  const J5 = std();
  spray(J5, [49, 110, 69], xIn(J5, 62));
  const p5open = preview(J5);
  decide(J5, X, 'planned'); const p5planned = table(preview(J5), X, 'service');
  decide(J5, X, 'typed', 60); const p5typed = lineText(preview(J5), X).split(':')[0];
  decide(J5, X, 'actual');
  same('S5', 'Tank 8.77% over: waits; planned = S1; typed 60; actual 62',
    `DECISION_NEEDED X amount null | ${S1_TABLE} | 60=248220 | 62=256494: 142873(34.5352)/87747(21.2105)/25874(6.2543) | ${SVC_STD} | 455994: 254000/155996/45998`,
    `${codes(p5open)} X amount ${p5open.lines.find((l) => l.product_id === X).amount_cents} | ${p5planned} | ${p5typed} | ${table(preview(J5), X, 'service')}`);

  const J6 = std({ splitB: SOLE });
  spray(J6, [49, 110, 69], xIn(J6, 58));
  same('S6', 'Field B all P1', svc('57=235809: 188235(45.5002)/23787(5.7499)/23787(5.7499) | 228=199500: 159252(182.0002)/20124(22.9999)/20124(22.9999) | 435309: 347487/43911/43911'),
    table(preview(J6), X, 'service'));

  const J7 = std({ splitB: [...HALF, { from: THU, shares: { [P1]: 100 } }] });
  const L7 = tank(J7, [{ product: X, amount: 58, line: J7.lines[0] }], { acres: 228 });
  pass(J7, J7.fields[0], [[L7, 49]]); pass(J7, J7.fields[1], [[L7, 60]]); pass(J7, J7.fields[1], [[L7, 50]], { day: THU }); pass(J7, J7.fields[2], [[L7, 69]]);
  close(J7);
  same('S7', 'The split changed mid-job: each pass uses its own day\'s split',
    svc('57=235809: 157207(38.0002)/54815(13.2499)/23787(5.7499) | 228=199500: 133002(152.0002)/46374(52.9999)/20124(22.9999) | 435309: 290209/101189/43911'),
    table(preview(J7), X, 'service'));

  const J9 = std({ splitC: HALF });
  spray(J9, [49, 110, 69], xIn(J9, 58));
  same('S9', 'P3 no longer on field C: no P3 at all', '57=235809: 143244(34.625)/92565(22.375)/- | 228=199500: 121188(138.5)/78312(89.5)/- | 435309: 264432/170877/-',
    table(preview(J9), X, 'service'));

  const J24 = std();
  spray(J24, [49, 100, 69], xIn(J24, 58));
  decide(J24, X, 'actual'); const p24actual = lineText(preview(J24), X).split(':')[0];
  decide(J24, X, 'planned');
  same('S24', 'Field B 100 ac: 6.42% over; actual 58 gal, planned 54.5; P3 the same as S1',
    svc('58=239946 | 54.5=225467: 126180(30.5002)/75500(18.2499)/23787(5.7499) | 218=190750: 106752(122.0002)/63874(72.9999)/20124(22.9999) | 416217: 232932/139374/43911'),
    `${p24actual} | ${table(preview(J24), X, 'service')}`);

  const J26 = std();
  spray(J26, [110, 110, 69], xIn(J26, 58));
  decide(J26, X, 'planned');
  same('S26', 'Field A 110 ac', svc('72.25=298898: 194440(47.0002)/80671(19.4999)/23787(5.7499) | 289=252875: 164502(188.0002)/68249(77.9999)/20124(22.9999) | 551773: 358942/148920/43911'),
    table(preview(J26), X, 'service'));

  const S32_TABLE = `${X_STD} | 42.75=99137: 55222(23.8127)/33915(14.6249)/10000(4.3124) | no line | 334946: 186573/114586/33787`;
  const J32a = std({ recipe: [XLINE, YLINE], service: null });
  spray(J32a, [49, 110, 69]);
  const J32b = std({ recipe: [XLINE, YLINE], service: mkService({ bills: false }) });
  spray(J32b, [49, 110, 69]);
  same('S32', 'No service, and a service that does not bill the customer: products only', `${S32_TABLE} || ${S32_TABLE} ready`,
    `${table(preview(J32a), X, Y, 'service')} || ${table(preview(J32b), X, Y, 'service')} ${preview(J32b).ready ? 'ready' : 'NOT READY'}`);

  // ---------------------------------------------------------------------------------------------------------------
  // S30, proof 18: the extra cent, ties, no share for the job's customer, a payer under a cent.
  // ---------------------------------------------------------------------------------------------------------------
  const oneGal = (fields, price = 1001) => mkJob({ fields, recipe: [{ product: X, rate: 1 / fields.length, price }] });
  const J30a = oneGal([{ acres: 1, split: SOLE }, { acres: 1, split: SOLE }]); spray(J30a, [1, 1]);
  const J30b = oneGal([{ acres: 1, split: HALF }]); spray(J30b, [1]);
  same('S30', '1 gal at 10.01: two fields one payer = one 10.01; 50/50 = grower 5.01, other 5.00', '1=1001: 1001(1)/-/- || 1=1001: 501(0.5)/500(0.5)/-',
    `${lineText(preview(J30a), X)} || ${lineText(preview(J30b), X)}`);
  const TIE = [{ from: '2026-01-01', shares: { [P3]: 50, [P2]: 50 } }];
  const SIXTY = [{ from: '2026-01-01', shares: { [P3]: 60, [P2]: 40 } }];
  const J18a = oneGal([{ acres: 1, split: TIE }]); spray(J18a, [1]);
  const J18b = oneGal([{ acres: 1, split: SIXTY }]); spray(J18b, [1]);
  const J18c = oneGal([{ acres: 1, split: HALF }], 1); spray(J18c, [1]);
  const J18d = oneGal([{ acres: 1, split: HALF }], 1000000); spray(J18d, [1], { inputs: [{ product: X, amount: 2, line: J18d.lines[0] }] });
  decide(J18d, X, 'typed', 0.0001);
  const J18e = oneGal([{ acres: 1, split: SOLE }], 4137); spray(J18e, [1], { inputs: [{ product: X, amount: 2, line: J18e.lines[0] }] });
  decide(J18e, X, 'typed', 0.0001);
  const p18c = preview(J18c); const p18e = preview(J18e);
  same(18, 'Tie: lowest customer id takes the cent; no share for the job\'s customer: largest share does; a payer under a cent has no line and no invoice; a payer owing a cent shows 0.0001; a line of 0 cents is not made',
    '1=1001: -/501(0.5)/500(0.5) || 1=1001: -/400(0.4)/601(0.6) || 1=1: 1(1)/-/- P2 invoice false || 0.0001=100: 50(0.0001)/50(0.0001)/- || no payer lines, NOTHING_TO_BILL',
    `${lineText(preview(J18a), X)} || ${lineText(preview(J18b), X)} || ${lineText(p18c, X)} P2 invoice ${p18c.payers.find((y) => y.customer_id === P2).gets_invoice} || ${lineText(preview(J18d), X)} || ${p18e.payers.flatMap((y) => y.lines).length === 0 ? 'no payer lines' : 'LINES'}, ${codes(p18e)}`);

  // Two fields, two owners, tanks mixed at different strengths: actual follows the tank, not the acres.
  const JM = mkJob({ fields: [{ acres: 10 }, { acres: 10, owner: P2 }], recipe: [] });
  const LM1 = tank(JM, [{ product: X, amount: 5 }], { acres: 10 }); const LM2 = tank(JM, [{ product: X, amount: 2.5 }], { acres: 10 });
  pass(JM, JM.fields[0], [[LM1, 10]]); pass(JM, JM.fields[1], [[LM2, 10]]); close(JM);
  decide(JM, X, 'actual');
  const pM = preview(JM);
  const qtyBy = (p, product) => PAYERS.map((c) => Number(p.payers.find((y) => y.customer_id === c)?.lines.find((l) => l.product_id === product)?.quantity ?? 0)).join('/');
  asFixture(`UPDATE public.field_load_inputs SET stock_amount=NULL, conversion_missing=true WHERE revision_id='${revision(LM2)}';`);
  const pMlapsed = preview(JM);
  decide(JM, X, 'typed', 10);
  const pMunknown = preview(JM);
  same('17a', 'A tank mixed twice as strong: its field\'s owner (no split saved) pays for what it held. An unknown tank amount asks again, then is shared by acres',
    '5/2.5/0 tank | DECISION_NEEDED amount null | 5/5/0 acres',
    `${qtyBy(pM, X)} ${pM.lines[0].shared_by} | ${codes(pMlapsed)} amount ${pMlapsed.lines[0].amount_cents} | ${qtyBy(pMunknown, X)} ${pMunknown.lines[0].shared_by}`);

  // ---------------------------------------------------------------------------------------------------------------
  // S8: price day, blank and $0 job prices, a substitute, the season rate.
  // ---------------------------------------------------------------------------------------------------------------
  const Y8 = mkProduct({ price: 26, history: [[WED, 23.19, 26]] });
  const W8 = mkProduct({ price: 15, history: [[WED, 12.5, 15]] });
  const U8 = mkProduct({ price: 9, history: [[WED, 8, 9]] });
  const Z8 = mkProduct({ price: 11, history: [[WED, 10, 11]] });
  const N8 = mkProduct();
  const SVC8 = mkService({ rate: 900 });
  asFixture(`INSERT INTO public.customer_application_rates(customer_id,application_service_id,season,rate_per_acre_cents) VALUES ('${P1}','${SVC8}',2026,800);`);
  const J8 = mkJob({ fields: [{ acres: 10 }, { acres: 10 }], service: SVC8, recipe: [{ product: X, rate: 1, price: 4137 }, { product: Y8, rate: 1, price: 2319 },
    { product: W8, rate: 1, price: null }, { product: U8, rate: 1, price: 0 }, { product: N8, rate: 1, price: null }] });
  dropListPrice(N8);
  const in8 = [X, Y8, W8, U8, N8].map((product, i) => ({ product, amount: 10, line: J8.lines[i] }));
  const L8a = tank(J8, in8, { acres: 10 }); const L8b = tank(J8, [...in8, { product: Z8, amount: 10 }], { acres: 10 });
  pass(J8, J8.fields[0], [[L8a, 10]]); pass(J8, J8.fields[1], [[L8b, 10]], { day: THU }); close(J8);
  decide(J8, Z8, 'actual');
  const p8 = preview(J8);
  const priceText = (p, product) => { const l = p.lines.find((x) => x.product_id === product); return `${l.unit_price_cents} ${l.price_source}`; };
  same('S8', 'Job price on both days; blank and $0 lines at Tuesday\'s list; a substitute first sprayed Thursday at Thursday\'s; no price anywhere asks; season rate',
    '4137 job, 2319 job, 1250 spray_day, 800 spray_day, 1100 spray_day, null null | ZERO_PRICE complete false | service 800',
    `${[X, Y8, W8, U8, Z8, N8].map((x) => priceText(p8, x)).join(', ')} | ${codes(p8)} complete ${p8.complete} | service ${p8.service.rate_cents}`);

  // Two job prices, and a job price in a unit nobody can convert.
  const J8b = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X, rate: 1, price: 4137 }, { product: X, rate: 1, price: 4000 }, { product: Y, rate: 1, price: 500, priceUnit: 'bag' },
    { product: W8, rate: 1, price: 100, priceUnit: 'qt' }] });
  spray(J8b, [10], { inputs: [{ product: X, amount: 20, line: J8b.lines[0] }, { product: Y, amount: 10, line: J8b.lines[2] }, { product: W8, amount: 10, line: J8b.lines[3] }] });
  const p8b = preview(J8b);
  same('8b', 'Two different job prices ask; a job price per bag for a gallon product asks; a price per quart is read per gallon',
    'PRICE_PICK_NEEDED[two_job_prices],PRICE_PICK_NEEDED[job_unit] | X options 4000/4137/5555 | W 400 job',
    `${p8b.reasons.map((r) => `${r.code}[${(r.why ?? []).join('+')}]`).sort((a, b) => b.localeCompare(a)).join(',')} | X options ${priceOf(p8b, X).options.map((o) => o.price_cents).sort().join('/')} | W ${priceText(p8b, W8)}`);

  // Priced per gallon, stocked by the fluid ounce: a whole-cent price converts; a fraction of a cent is never rounded away.
  const O8 = mkProduct({ price: 0.06, cost: 0.05, unit: 'fl oz' }); const Q8 = mkProduct({ price: 0.06, cost: 0.05, unit: 'fl oz' });
  const J8c = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: O8, rate: 1, price: 589 }, { product: Q8, rate: 1, price: 640 }] });
  spray(J8c, [10]);
  const p8c = preview(J8c);
  same('8c', 'A gallon price that is a fraction of a cent per fluid ounce asks; one that is whole cents converts exactly', 'PRICE_PICK_NEEDED[job_unit] amount null | 1280=6400 5 job',
    `${codes(p8c)} amount ${p8c.lines.find((l) => l.product_id === O8).amount_cents} | ${lineText(p8c, Q8).split(':')[0]} ${priceText(p8c, Q8)}`);

  // A tank shared over three equal fields is a division: 2.5 gal comes back a hair under 2.5, and 2502.5 cents still rounds up.
  const JR4 = mkJob({ fields: [{ acres: 1 }, { acres: 1 }, { acres: 1 }], recipe: [{ product: X, rate: 1, price: 1001 }] });
  spray(JR4, [1, 1, 1], { inputs: [{ product: X, amount: 2.5, line: JR4.lines[0] }] });
  decide(JR4, X, 'actual');
  const under = val(`SELECT u.billable*1001 < 2502.5 FROM public._field_job_usage_lines('${JR4.job}') u;`);
  same('R4', 'An exact half cent that a division leaves a hair short still rounds up, once', 'raw product under the half true | 2.5=2503',
    `raw product under the half ${under === 't'} | ${lineText(preview(JR4), X).split(':')[0]}`);

  // The same on a large quantity: three 50-acre fields share 33751.75 fl oz at 1.02, exactly 3442678.5 cents.
  const O4 = mkProduct({ price: 1.02, cost: 0.5, unit: 'fl oz' });
  const JR4b = mkJob({ fields: [{ acres: 50 }, { acres: 50 }, { acres: 50 }], recipe: [{ product: O4, rate: 1, price: 102, priceUnit: 'fl oz' }] });
  spray(JR4b, [50, 50, 50], { inputs: [{ product: O4, amount: 263.685546875, line: JR4b.lines[0] }] });
  decide(JR4b, O4, 'actual');
  same('R4b', 'A large shared quantity never loses a cent to division', '33751.75=3442679', lineText(preview(JR4b), O4).split(':')[0]);

  // Two jobs on one tank: a third of 2.5 gal is 5/6, which never ends in decimals, and at 30.03 is exactly 2502.5 cents.
  const JR4c = mkJob({ fields: [{ acres: 1 }], recipe: [{ product: X, rate: 1, price: 3003 }] });
  const JR4d = mkJob({ fields: [{ acres: 2 }], recipe: [{ product: X, rate: 1, price: 3003 }] });
  const both4 = nid();
  call(ADMIN, `public.confirm_field_load('${both4}'::uuid,'${V}'::uuid,'[UNDO] Applicator',130,0,0,'ran_dry',ARRAY['${JR4c.job}'::uuid,'${JR4d.job}'::uuid],
    ${q(JSON.stringify([{ product_id: X, amount: 2.5, unit: 'gal', job_id: JR4c.job, job_chemical_id: JR4c.lines[0] }]))}::jsonb,${q(`confirm-${both4}`)})`, 'two-job tank');
  pass(JR4c, JR4c.fields[0], [[both4, 1]]); pass(JR4d, JR4d.fields[0], [[both4, 2]]); close(JR4c);
  decide(JR4c, X, 'actual');
  same('R4c', 'An exact half cent on a share that never ends in decimals rounds up too', '0.8333=2503', lineText(preview(JR4c), X).split(':')[0]);

  // A payer whose service share comes to no cents has a product-only bill, so it prints their product acres.
  const JR7 = mkJob({ fields: [{ acres: 10, split: [{ from: '2026-01-01', shares: { [P1]: [50, 99.9999], [P2]: [50, 0.0001] } }] }], service: SVC, recipe: [{ product: X, rate: 1, price: 1000 }] });
  spray(JR7, [10]);
  const p2r7 = preview(JR7).payers.find((y) => y.customer_id === P2);
  same('R7', 'A payer with no service line prints product-share acres', 'product 5 ac', `${p2r7.lines.map((l) => l.kind).join(',')} ${Number(p2r7.fields[0].acres)} ac`);

  // P2 shares only the product on the first field and only the application on the second.
  const JR7b = (service) => {
    const J = mkJob({ fields: [{ acres: 10, split: [{ from: '2026-01-01', shares: { [P1]: [50, 100], [P2]: [50, 0] } }] },
      { acres: 10, split: [{ from: '2026-01-01', shares: { [P1]: [100, 50], [P2]: [0, 50] } }] }], ...(service ? { service } : {}), recipe: [{ product: X, rate: 1, price: 1000 }] });
    spray(J, [10, 10]);
    const payer = preview(J).payers.find((y) => y.customer_id === P2);
    return `${payer.lines.map((l) => l.kind).join(',')} on ${payer.fields.length} field(s)`;
  };
  same('R7b', 'A payer\'s bill lists only the fields where one of its lines has a share of theirs', 'product on 1 field(s) | product,service on 2 field(s)', `${JR7b(null)} | ${JR7b(SVC)}`);

  // P2 shares both fields. Only the first field's product bills; the second field's own product is decided at zero.
  const Y7c = mkProduct();
  const JR7c = mkJob({ fields: [{ acres: 10, split: HALF }, { acres: 10, split: HALF }], recipe: [{ product: X, rate: 1, price: 1000 }] });
  const tank7c = [X, Y7c].map((product) => tank(JR7c, [{ product, amount: 10, ...(product === X ? { line: JR7c.lines[0] } : {}) }], { acres: 10 }));
  tank7c.forEach((load, i) => pass(JR7c, JR7c.fields[i], [[load, 10]])); close(JR7c);
  decide(JR7c, X, 'actual'); decide(JR7c, Y7c, 'typed', 0);
  const p7c = preview(JR7c);
  same('R7c', 'A field whose only product bills nothing is on no payer\'s bill', 'P1 first field 10=5000 | P2 first field 10=5000',
    [P1, P2].map((c, i) => { const y = p7c.payers.find((x) => x.customer_id === c);
      return `P${i + 1} ${y.fields.map((f) => (f.field_id === JR7c.fields[0] ? 'first field' : 'SECOND')).join('+')} ${y.lines.map((l) => `${Number(l.quantity) * 2}=${l.amount_cents}`).join(',')}`; }).join(' | '));

  // The job's customer is changed after spraying: the first customer's tier price and season rate are never used.
  const J8d = mkJob({ fields: [{ acres: 10 }], service: SVC8, recipe: [{ product: X, rate: 1, price: 4137 }, { product: W8, rate: 1, price: null }] });
  spray(J8d, [10]);
  const p8d = preview(J8d);
  asFixture(`UPDATE public.jobs SET customer_id='${P2}' WHERE id='${J8d.job}';`);
  const p8d2 = preview(J8d);
  choose(J8d, 'price', X, '4137');
  same('8d', 'The job\'s customer changed after spraying: every price and the rate ask again; the job screen\'s price is one click',
    '(ready) 1250 spray_day 800 | PRICE_PICK_NEEDED[customer_changed],PRICE_PICK_NEEDED[customer_changed],SERVICE_RATE_NEEDED complete false | 4137 job',
    `${codes(p8d)} ${priceText(p8d, W8)} ${p8d.service.rate_cents} | ${codes(p8d2)} complete ${p8d2.complete} | ${priceText(preview(J8d), X)}`);

  // The customer changes, then a correction puts a never-priced product in the tank. 2.5 prices it at the first customer's
  // tier, so it must be marked as the first customer's price and ask.
  const P4 = nid();
  asFixture(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${P4}','[FB] P4 Tier Two',true,2);`);
  const lateProduct = (customerKnown, newCustomer = P4) => {
  const X8e = mkProduct(); const N8e = mkProduct({ price: 20 });
  asFixture(`UPDATE public.products SET tier2_price=15.00 WHERE id='${N8e}';`);
  const J8e = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X8e, rate: 1, price: 1000 }] });
  const { load: L8e } = spray(J8e, [10]);
  if (!customerKnown) asFixture(`UPDATE public.field_job_price_snapshots SET customer_id=NULL WHERE job_id='${J8e.job}';`);
  asFixture(`UPDATE public.jobs SET customer_id='${newCustomer}' WHERE id='${J8e.job}';`);
  const c8e = call(ADMIN, `public.start_field_job_correction('${J8e.job}'::uuid,'wrong product','start-${nid()}')`, 'start 8e');
  call(ADMIN, `public.correct_field_load('${L8e}'::uuid,'${revision(L8e)}'::uuid,'wrong product',${q(JSON.stringify([{ product_id: X8e, amount: 10, unit: 'gal', job_id: J8e.job, job_chemical_id: J8e.lines[0] }, { product_id: N8e, amount: 10, unit: 'gal', job_id: J8e.job }]))}::jsonb,'fix-${nid()}')`, 'fix 8e');
  decide(J8e, N8e, 'actual');
  call(ADMIN, `public.finish_field_job_correction('${J8e.job}'::uuid,'${c8e.correction_id}'::uuid,'finish-${nid()}')`, 'finish 8e');
  const snap8e = val(`SELECT customer_tier||' '||unit_price_cents||' '||COALESCE((customer_id='${P1}')::text,'unknown') FROM public.field_job_price_snapshots WHERE job_id='${J8e.job}' AND product_id='${N8e}';`);
  const asked8e = codes(preview(J8e));
  // Put the blanked customer back, so P6 below still judges only what the triggers wrote.
  if (!customerKnown) asFixture(`UPDATE public.field_job_price_snapshots SET customer_id='${P1}' WHERE job_id='${J8e.job}';`);
  return `${snap8e} | ${asked8e}`;
  };
  same('8e', 'A product first priced in a correction after the customer changed carries the first customer\'s tier: marked so, and it asks; not known on a job priced before this release, it still asks; so it does when both customers are on one tier',
    '1 2000 true | PRICE_PICK_NEEDED[customer_changed],PRICE_PICK_NEEDED[customer_changed] || 1 2000 unknown | PRICE_PICK_NEEDED[customer_changed],PRICE_PICK_NEEDED[customer_changed] || 1 2000 true | PRICE_PICK_NEEDED[customer_changed],PRICE_PICK_NEEDED[customer_changed]',
    `${lateProduct(true)} || ${lateProduct(false)} || ${lateProduct(true, P2)}`);

  // The same, watched while the correction is open: the tank fix prices at the new customer's tier, Finish re-prices a sprayed product
  // for the first customer. A product only in an unsprayed tank is never re-priced, so it stays the new customer's, also on one tier.
  const tierLabel = (sprayedTank, newCustomer) => {
    const X = mkProduct(); const N = mkProduct({ price: 20 });
    asFixture(`UPDATE public.products SET tier2_price=15.00 WHERE id='${N}';`);
    const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X, rate: 1, price: 1000 }] });
    const used = tank(J, [{ product: X, amount: 10, line: J.lines[0] }], { acres: 10 });
    const spare = tank(J, [{ product: X, amount: 5, line: J.lines[0] }], { acres: 5 });
    pass(J, J.fields[0], [[used, 10]]); close(J);
    asFixture(`UPDATE public.jobs SET customer_id='${newCustomer}' WHERE id='${J.job}';`);
    const id = call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'wrong product','start-${nid()}')`, 'start 8f').correction_id;
    const [load, amount] = sprayedTank ? [used, 10] : [spare, 5];
    call(ADMIN, `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'wrong product',${q(JSON.stringify([{ product_id: X, amount, unit: 'gal', job_id: J.job, job_chemical_id: J.lines[0] }, { product_id: N, amount, unit: 'gal', job_id: J.job }]))}::jsonb,'fix-${nid()}')`, 'fix 8f');
    const row = () => val(`SELECT customer_tier||' '||unit_price_cents||' '||CASE customer_id WHEN '${P1}' THEN 'first' WHEN '${newCustomer}' THEN 'new' ELSE 'OTHER' END FROM public.field_job_price_snapshots WHERE job_id='${J.job}' AND product_id='${N}';`);
    const open = row();
    if (sprayedTank) decide(J, N, 'actual');
    call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${id}'::uuid,'finish-${nid()}')`, 'finish 8f');
    return `${open} -> ${row()}`;
  };
  same('8f', 'A price stored in a correction after the customer changed always names the customer whose tier it was read at, before and after Finish',
    'sprayed 2 1500 new -> 1 2000 first | unsprayed 2 1500 new -> 2 1500 new | one tier: sprayed 1 2000 new -> 1 2000 first | unsprayed 1 2000 new -> 1 2000 new',
    `sprayed ${tierLabel(true, P4)} | unsprayed ${tierLabel(false, P4)} | one tier: sprayed ${tierLabel(true, P2)} | unsprayed ${tierLabel(false, P2)}`);

  // ---------------------------------------------------------------------------------------------------------------
  // S10: a vendor label is a normal sale; the Customer vendor bills $0; all-$0 payers get no invoice.
  // ---------------------------------------------------------------------------------------------------------------
  const Z10 = mkProduct(); const G10 = mkProduct();
  const J10 = mkJob({ fields: [{ acres: 10 }, { acres: 10, owner: P2 }], recipe: [{ product: Z10, rate: 1, price: 2000, vendor: VENDOR }, { product: G10, rate: 1, cs: true }] });
  const L10a = tank(J10, [{ product: Z10, amount: 20, line: J10.lines[0] }], { acres: 10 }); const L10b = tank(J10, [{ product: G10, amount: 20, line: J10.lines[1] }], { acres: 10 });
  pass(J10, J10.fields[0], [[L10a, 10]]); pass(J10, J10.fields[1], [[L10b, 10]]); close(J10);
  const p10planned = preview(J10);
  // Flag Z so it bills what the tanks held: field 2's owner then has only the $0 line.
  const c10 = call(ADMIN, `public.start_field_job_correction('${J10.job}'::uuid,'tank read again','start-${nid()}')`, 'start 10');
  const p10open = codes(preview(J10));
  call(ADMIN, `public.correct_field_load('${L10a}'::uuid,'${revision(L10a)}'::uuid,'tank read again',${q(JSON.stringify([{ product_id: Z10, amount: 10, unit: 'gal', job_id: J10.job, job_chemical_id: J10.lines[0] }]))}::jsonb,'fix-${nid()}')`, 'fix 10');
  decide(J10, Z10, 'actual');
  call(ADMIN, `public.finish_field_job_correction('${J10.job}'::uuid,'${c10.correction_id}'::uuid,'finish-${nid()}')`, 'finish 10');
  const p10 = preview(J10);
  const g10 = p10.lines.find((l) => l.product_id === G10);
  same('S10', 'Vendor label = an ordinary sale; customer-supplied shows its amount at $0; a payer whose every line is $0 gets no invoice; an open correction is named',
    'Z 20=40000 both payers | open: CORRECTION_OPEN | G 20 gal 0c customer_supplied | P1 20000 true | P2 0 false, 1 line',
    `Z ${lineText(p10planned, Z10).split(':')[0]} ${p10planned.payers.every((y) => y.total_cents > 0) ? 'both payers' : 'ONE PAYER'} | open: ${p10open} | G ${Number(g10.quantity)} gal ${g10.amount_cents}c ${g10.price_source} | ${[P1, P2].map((c, i) => { const y = p10.payers.find((x) => x.customer_id === c); return `P${i + 1} ${y.total_cents} ${y.gets_invoice}${i ? `, ${y.lines.length} line` : ''}`; }).join(' | ')}`);

  // ---------------------------------------------------------------------------------------------------------------
  // S36, S38, proof 7: quotes. Then how picks are saved.
  // ---------------------------------------------------------------------------------------------------------------
  let quoteNo = 1;
  function mkQuote({ customer = P1, product = X, price = 41.37, status = 'draft', created = '2026-11-01', expires = null, chosen = null, sent = false, deleted = false, unit = 'Gal', priceUnit = unit }) {
    const quote = nid();
    asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at,expires_at,chosen_expiry_date,sent_at,deleted_at)
        VALUES ('${quote}','FBQ-${String(quoteNo++).padStart(3, '0')}','${customer}','${ADMIN}','${status}','${at(created)}',${expires ? q(expires) : 'NULL'},${chosen ? q(chosen) : 'NULL'},
          ${sent ? q(at(created)) : 'NULL'},${deleted ? 'now()' : 'NULL'});
      INSERT INTO public.quote_items(quote_id,section_id,product_id,price_per_unit,unit_size,price_unit) VALUES ('${quote}','${nid()}','${product}',${price},'${unit}',${priceUnit === null ? 'NULL' : q(priceUnit)});`);
    return quote;
  }
  // Each quote case has its own product, so quotes never leak into another case. J36: 57 gal at 40.00.
  function quoted(quotes, price = 4000) {
    const product = mkProduct({ price: 55.55 });
    quotes.forEach((x) => mkQuote({ ...x, product }));
    const J = std({ recipe: [{ product, rate: 32, rateUnit: 'fl oz', price }], service: null });
    spray(J, [49, 110, 69]);
    return { J, product };
  }
  const quoteCases = [
    ['a draft at another price', [{}], 'PRICE_PICK_NEEDED[quote] 4000,4137,5555'],
    ['a sent one at another price', [{ sent: true, status: 'sent' }], 'PRICE_PICK_NEEDED[quote] 4000,4137,5555'],
    ['the same price', [{ price: 40 }], '(ready) 4000,4000,5555'],
    ['the same price written per quart', [{ price: 10, unit: 'qt' }], '(ready) 4000,4000,5555'],
    ['declined, cancelled or deleted', [{ status: 'declined' }, { status: 'cancelled' }, { deleted: true }], '(ready) 4000,5555'],
    ['expired before the spray day', [{ expires: '2026-11-16' }, { chosen: '2026-11-16' }], '(ready) 4000,5555'],
    ['expires on the spray day, and is marked expired since', [{ expires: TUE, status: 'expired' }], 'PRICE_PICK_NEEDED[quote] 4000,4137,5555'],
    ['written the day after', [{ created: WED }], '(ready) 4000,5555'],
    ['written on the spray day', [{ created: TUE }], 'PRICE_PICK_NEEDED[quote] 4000,4137,5555'],
    ['another customer\'s quote', [{ customer: P2 }], '(ready) 4000,5555'],
    ['two quotes, one the same', [{ price: 40 }, {}], 'PRICE_PICK_NEEDED[quote] 4000,4000,4137,5555'],
  ];
  const quoteSeen = quoteCases.map(([, quotes]) => {
    const { J, product } = quoted(quotes); const p = preview(J);
    return `${codes(p)} ${priceOf(p, product).options.map((o) => o.price_cents).sort().join(',')}`;
  });
  quoteCases.forEach(([name, , expected], i) => same(`7.${i + 1}`, `Quote: ${name}`, expected, quoteSeen[i]));

  // A quote line holds its unit twice. Either can be the old label, so when they disagree nobody guesses which one the price is per.
  const twoUnits = ([unit, priceUnit]) => { const { J, product } = quoted([{ price: 40, unit, priceUnit }]); const p = preview(J);
    const o = priceOf(p, product).options.find((x) => x.source === 'quote');
    const click = rpc(ADMIN, chooseExpr(J, p.state, 'price', product, '4000', null, undefined, o.quote_id), { commit: false });
    return `${codes(p)} ${o.listed_cents} per ${o.listed_unit} = ${o.price_cents} ${click.startsWith('ok|') ? 'ok' : code(click)}`; };
  same('7.13', 'Quote: a line whose two saved units disagree is listed with no price to click and asks, whichever one is old; the same unit spelled another way, or only one unit, is used',
    'PRICE_PICK_NEEDED[quote] 4000 per Qt or Gal = null FIELD_BILLING_TARGET_INVALID | PRICE_PICK_NEEDED[quote] 4000 per Gal or Qt = null FIELD_BILLING_TARGET_INVALID | (ready) 4000 per Gal = 4000 ok | (ready) 4000 per Gal = 4000 ok',
    [['Qt', 'Gal'], ['Gal', 'Qt'], ['Gal', 'gallon'], ['Gal', null]].map(twoUnits).join(' | '));

  // A quote whose price is a fraction of a cent per stock unit, on a job with no price at all, is a quote to settle, not "free?".
  const noPriceQuoted = (quotePrice) => {
    const product = mkProduct({ price: 0.06, cost: 0.05, unit: 'fl oz' });
    mkQuote({ product, price: quotePrice, unit: 'gal' });
    const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product, rate: 1, price: null }] }); dropListPrice(product); spray(J, [10]);
    const zeroTry = code(rpc(ADMIN, `public.confirm_field_job_zero_price('${J.job}'::uuid,'${product}'::uuid,${q(usageLine(J, product).state)},'free',${q(`zero-${nid()}`)})`, { commit: false }));
    return `${codes(preview(J))} ${zeroTry}`;
  };
  same('7.12', 'Quote: a price that is a fraction of a cent per stock unit, on a job with no price, asks for a pick and stops the $0 button; a $0 quote asks about $0',
    'PRICE_PICK_NEEDED[quote] FIELD_USAGE_PRICE_NOT_ZERO | ZERO_PRICE ok', `${noPriceQuoted(5.89)} | ${noPriceQuoted(0)}`);

  // The screen says which listed price was clicked, so two at one amount are told apart.
  const S41 = quoted([{ price: 40 }, {}, {}]);
  const [q41a, q41b, q41c] = priceOf(preview(S41.J), S41.product).options.filter((o) => o.source === 'quote').sort((a, b) => a.quote_number.localeCompare(b.quote_number));
  const click = (cents, source) => { const r = rpc(ADMIN, chooseExpr(S41.J, preview(S41.J).state, 'price', S41.product, cents, null, undefined, source));
    return r.startsWith('ok|') ? `${JSON.parse(r.slice(3)).source} ${priceOf(preview(S41.J), S41.product).source_quote_number ?? '-'}` : code(r); };
  const clicks = [click('4137', q41c.quote_id), click('4137', q41b.quote_id), click('4000', q41a.quote_id), click('4000', 'job'), click('4137', 'job'), click('4137', null), click('auto', 'job')];
  same('P11', 'A clicked price is recorded as that one, also when another is the same amount; a source not listed at that amount is refused; the same amount typed needs a reason',
    `quote ${q41c.quote_number} | quote ${q41b.quote_number} | quote ${q41a.quote_number} | job - | FIELD_BILLING_TARGET_INVALID | FIELD_BILLING_REASON_REQUIRED | FIELD_BILLING_INVALID`, clicks.join(' | '));

  const S36 = quoted([{}]);
  const J36 = S36.J; const X36 = S36.product;
  const p36 = preview(J36, REP);
  const o36 = priceOf(p36, X36).options.find((o) => o.source === 'quote');
  const notListed = code(rpc(REP, chooseExpr(J36, p36.state, 'price', X36, '3900')));
  const pick36 = choose(J36, 'price', X36, '4000', null, REP);
  const p36b = preview(J36, REP);
  same('S36', 'Billing waits and lists the unsent quote; a typed price needs a reason; a rep picks the job\'s price: 57 x 40.00; who picked is kept',
    'amount null, quote sent false 4137 | FIELD_BILLING_REASON_REQUIRED | source job | 57=228000 ready by [UNDO] Rep',
    `amount ${p36.lines[0].amount_cents}, quote sent ${o36.quote_was_sent} ${o36.price_cents} | ${notListed} | source ${pick36.source} | ${lineText(p36b, X36).split(':')[0]} ${codes(p36b) === '(ready)' ? 'ready' : codes(p36b)} by ${priceOf(p36b, X36).pick.by_name}`);
  asFixture(`UPDATE public.quote_items SET price_per_unit=42 WHERE product_id='${X36}';`);
  const stale38 = code(rpc(REP, chooseExpr(J36, p36b.state, 'price', X36, 'auto')));
  const p38 = preview(J36, REP);
  same('S38', 'A quote price changed under the preview: the old screen is refused; the pick stands beside the new quote price', 'FIELD_BILLING_CHANGED | 4000 job, quote 4200, ready true',
    `${stale38} | ${priceText(p38, X36)}, quote ${priceOf(p38, X36).options.find((o) => o.source === 'quote').price_cents}, ready ${p38.ready}`);

  // Retry, same key other words, expired receipt, back to automatic, append-only.
  const key36 = `keep-${nid()}`;
  const expr36 = chooseExpr(J36, p38.state, 'price', X36, '4200', null, key36, listed(p38, X36, '4200'));
  const first36 = call(ADMIN, expr36, 'pick quote');
  const again36 = call(ADMIN, expr36, 'retry');
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key36}';`);
  const expired36 = call(ADMIN, expr36, 'retry after the receipt expired');
  const reused36 = code(rpc(ADMIN, chooseExpr(J36, p38.state, 'price', X36, '4000', null, key36)));
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key36}';`);
  const reused36b = code(rpc(ADMIN, chooseExpr(J36, p38.state, 'price', X36, '4000', null, key36)));
  const quoteNoKept = priceOf(preview(J36), X36).source_quote_number;
  choose(J36, 'price', X36, 'auto');
  const auto36 = codes(preview(J36));
  const rows36 = val(`SELECT count(*)||' '||string_agg(choice||':'||COALESCE(value_cents::text,'-'),',' ORDER BY decided_at) FROM public.field_job_billing_choices WHERE job_id='${J36.job}';`);
  const appendOnly = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: `UPDATE public.field_job_billing_choices SET value_cents=1 WHERE job_id='${J36.job}' AND choice='amount';`, allowFailure: true });
  same('P1', 'A retry returns the first pick, also after its receipt expired; the same key with another price is refused; "auto" asks again; rows are never changed',
    'same same | IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED | from FBQ | PRICE_PICK_NEEDED[quote] | 3 amount:4000,amount:4200,auto:- | update refused',
    `${again36.choice_id === first36.choice_id ? 'same' : 'NEW'} ${expired36.choice_id === first36.choice_id ? 'same' : 'NEW'} | ${reused36.replace(/_MISMATCH$|_CONFLICT$/, '')} ${reused36b} | from ${String(quoteNoKept).slice(0, 3)} | ${auto36} | ${rows36} | update ${appendOnly.status ? 'refused' : 'ALLOWED'}`);

  // The table itself, not only the function, refuses a typed amount or a $0 with no reason.
  const rawPick = (source, cents, reason) => {
    const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { allowFailure: true, input: `BEGIN;
      INSERT INTO public.field_job_billing_choices(job_id,kind,product_id,choice,value_cents,source,customer_id,reason,decided_by,idempotency_key,request_fingerprint)
      SELECT j.id,'price','${X36}','amount',${cents},'${source}',j.customer_id,${reason},'${ADMIN}',gen_random_uuid()::text,'raw' FROM public.jobs j WHERE j.id='${J36.job}';
      ROLLBACK;` });
    return r.status ? (/field_job_billing_choices_reason"/.test(r.stderr) ? 'refused' : r.stderr.slice(0, 160)) : 'accepted';
  };
  same('P1b', 'The table refuses a typed amount, or a $0, stored with no reason; with a reason, or a quote price, it takes it',
    'refused refused refused | accepted accepted',
    `${rawPick('typed', 4000, 'NULL')} ${rawPick('quote', 0, 'NULL')} ${rawPick('typed', 4000, "'  '")} | ${rawPick('typed', 4000, "'agreed'")} ${rawPick('quote', 4000, 'NULL')}`);

  const invalid = [
    ['no state', chooseExpr(J36, '', 'price', X36, '4000')], ['bad kind', chooseExpr(J36, 's', 'discount', X36, '4000')],
    ['negative', chooseExpr(J36, 's', 'price', X36, '-1')], ['half a cent', chooseExpr(J36, 's', 'price', X36, '10.5')],
    ['split as amount', chooseExpr(J36, 's', 'split', J36.fields[0], '50')], ['service with a target', chooseExpr(J36, 's', 'service_rate', X36, '50')],
    ['reason of dots', chooseExpr(J36, preview(J36).state, 'price', X36, '1', ' .. ')], ['long reason', chooseExpr(J36, 's', 'price', X36, '1', 'r'.repeat(501))],
    ['no key', chooseExpr(J36, 's', 'price', X36, '4000', null, ' ')],
    ['product not on the job', chooseExpr(J36, preview(J36).state, 'price', Z10, '4000')], ['no service', chooseExpr(J36, preview(J36).state, 'service_rate', null, '50', 'r')],
    ['no job split', chooseExpr(J36, preview(J36).state, 'split', J36.fields[0], 'job_split')],
  ].map(([name, e]) => `${name}:${code(rpc(ADMIN, e))}`).join(', ');
  same('P2', 'Bad requests are refused', 'no state:FIELD_BILLING_INVALID, bad kind:FIELD_BILLING_INVALID, negative:FIELD_BILLING_VALUE_INVALID, half a cent:FIELD_BILLING_VALUE_INVALID, split as amount:FIELD_BILLING_VALUE_INVALID, service with a target:FIELD_BILLING_INVALID, reason of dots:FIELD_BILLING_REASON_REQUIRED, long reason:FIELD_BILLING_INVALID, no key:FIELD_WORK_IDEMPOTENCY, product not on the job:FIELD_BILLING_TARGET_INVALID, no service:FIELD_BILLING_TARGET_INVALID, no job split:FIELD_BILLING_TARGET_INVALID', invalid);

  // A pick lapses when the price day moves (a correction), and says so.
  const S37 = quoted([{}]);
  choose(S37.J, 'price', S37.product, '4137');
  asFixture(`UPDATE public.field_job_price_snapshots SET captured_on='${WED}' WHERE job_id='${S37.J.job}';`);
  const lapsed = priceOf(preview(S37.J), S37.product);
  same('P3', 'A pick made for another price day lapses and the preview says so', 'pick_needed lapsed true pick null', `${lapsed.status} lapsed ${lapsed.pick_lapsed} pick ${lapsed.pick}`);

  // ---------------------------------------------------------------------------------------------------------------
  // The job's own split (R6) and the service rate (R3).
  // ---------------------------------------------------------------------------------------------------------------
  const JS = std({ shares: [{ field: 0, customer: P1, pct: 100 }, { field: 1, customer: P1, pct: 100 }, { field: 2, customer: P1, pct: 50 }, { field: 2, customer: P2, pct: 40 }] });
  spray(JS, [49, 110, 69], xIn(JS, 58));
  const ps = preview(JS);
  const splitText = (p) => p.splits.map((s) => `${s.field_name.split(' ')[2]} ${s.using} usable ${s.can_use_job_split}${s.pick_lapsed ? ' LAPSED' : ''}`).join('; ');
  const other = ps.splits[0].payer_totals_other.map((x) => x.total_cents).join('/');
  const not100 = code(rpc(ADMIN, chooseExpr(JS, ps.state, 'split', JS.fields[2], 'job_split')));
  choose(JS, 'split', JS.fields[1], 'job_split', null, REP);
  const psPicked = preview(JS);
  asFixture(`UPDATE public.job_field_shares SET customer_id='${P3}' WHERE job_id='${JS.job}' AND field_id='${JS.fields[1]}';`);
  const psLapsed = preview(JS);
  same('R6', 'Field Setup pays unless the office picks the job\'s split; only fields that differ are listed, with both sets of dollars; 90% cannot be picked; a changed job split drops the pick',
    `${S1_TABLE} ready | B field_setup usable true; C field_setup usable false | other 347487/43911/43911 | FIELD_BILLING_SPLIT_NOT_100 | 435309: 347487/43911/43911 B job_split usable true; C field_setup usable false | 435309: 242478/148920/43911 B field_setup usable true LAPSED; C field_setup usable false`,
    `${table(ps, X, 'service')} ${codes(ps) === '(ready)' ? 'ready' : codes(ps)} | ${splitText(ps)} | other ${other} | ${not100} | ${totals(psPicked)} ${splitText(psPicked)} | ${totals(psLapsed)} ${splitText(psLapsed)}`);

  // Field Setup is changed to match a split already picked: the pick still decides, so it stays on show and can be taken back.
  const JS2 = std({ shares: [{ field: 1, customer: P1, pct: 100 }] }); spray(JS2, [49, 110, 69], xIn(JS2, 58));
  choose(JS2, 'split', JS2.fields[1], 'job_split');
  asFixture(`DELETE FROM public.field_billing_split_payers WHERE version_id IN (SELECT id FROM public.field_billing_split_versions WHERE field_id='${JS2.fields[1]}') AND customer_id='${P2}';
    UPDATE public.field_billing_split_payers SET product_share_micro_pct=100000000, application_share_micro_pct=100000000
     WHERE version_id IN (SELECT id FROM public.field_billing_split_versions WHERE field_id='${JS2.fields[1]}');`);
  // The same split saved again in Field Setup with a later date is a new version: a screen from before it is refused.
  const state6c = preview(JS2).state; const v6c = nid();
  asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v6c}','${JS2.fields[1]}',2,'2026-06-01');
    INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${v6c}','${P1}',100000000,100000000);`);
  same('R6c', 'A new Field Setup version refuses the old screen, also while the job\'s split is picked and the split is the same', 'FIELD_BILLING_CHANGED',
    code(rpc(ADMIN, chooseExpr(JS2, state6c, 'split', JS2.fields[1], 'auto'))));
  const kept6b = preview(JS2).splits.map((x) => `${x.using} differs ${x.differs} pick ${x.pick ? 'shown' : 'HIDDEN'}`).join(';');
  choose(JS2, 'split', JS2.fields[1], 'auto');
  same('R6b', 'A picked job split stays listed when Field Setup later matches it, until it is taken back', 'job_split differs false pick shown | 0 listed',
    `${kept6b} | ${preview(JS2).splits.length} listed`);

  // On a field whose job split differs: 20270505030000 refuses the pick where it changes nothing.
  const state6d = preview(JS).state; choose(JS, 'split', JS.fields[1], 'job_split'); choose(JS, 'split', JS.fields[1], 'auto');
  same('R6d', 'A pick made and taken back still refuses the screen from before both', 'FIELD_BILLING_CHANGED', code(rpc(ADMIN, chooseExpr(JS, state6d, 'split', JS.fields[1], 'job_split'))));

  const JR = std({ service: mkService({ rate: 0 }) });
  spray(JR, [49, 110, 69], xIn(JR, 58));
  const pr0 = preview(JR);
  const rateNoReason = code(rpc(ADMIN, chooseExpr(JR, pr0.state, 'service_rate', null, '875')));
  choose(JR, 'service_rate', null, '875', 'agreed by phone');
  const pr1 = preview(JR);
  choose(JR, 'service_rate', null, '499', 'below our cost');
  const prLow = preview(JR); const prLowRep = preview(JR, REP);
  const svcLine = (p) => p.lines.find((l) => l.kind === 'service');
  const svcCost = prLow.costs.find((c) => c.kind === 'service');
  same('R9', 'A service rate below the service\'s cost is marked; at or above it is not; only an admin gets the cost', 'above false, below true, cost 500 | rep below true costs hidden',
    `above ${svcLine(pr1).below_cost}, below ${svcLine(prLow).below_cost}, cost ${svcCost.unit_cost_cents} | rep below ${svcLine(prLowRep).below_cost} costs ${'costs' in prLowRep ? 'SHOWN' : 'hidden'}`);
  asFixture(`UPDATE public.job_applied_records SET spray_date='${WED}', application_date='${WED}' WHERE job_id='${JR.job}';`);
  const prDay = preview(JR);
  same('R3b', 'A corrected first spray day keeps the office\'s service rate', `${WED} 499 lapsed false`, `${prDay.first_spray_day} ${prDay.service.rate_cents} lapsed ${prDay.service.pick_lapsed}`);
  asFixture(`UPDATE public.jobs SET application_service_id='${SVC}' WHERE id='${JR.job}';`);
  const pr2 = preview(JR);
  same('R3', 'A $0 service rate asks, never bills $0; a typed rate needs a reason and bills as S1; changing the service drops it',
    `SERVICE_RATE_NEEDED amount null | FIELD_BILLING_REASON_REQUIRED | ${S1_TABLE} | lapsed true SERVICE_RATE_NEEDED`,
    `${codes(pr0)} amount ${pr0.lines.find((l) => l.kind === 'service').amount_cents} | ${rateNoReason} | ${table(pr1, X, 'service')} | lapsed ${pr2.service.pick_lapsed} ${codes(pr2)}`);

  // ---------------------------------------------------------------------------------------------------------------
  // Proof 17: never a silent $0.
  // ---------------------------------------------------------------------------------------------------------------
  // Partly customer-supplied: CRX product in field A's tank, the grower's own in field B's. B's owner is P2.
  const X17 = mkProduct();
  const J17 = mkJob({ fields: [{ acres: 10 }, { acres: 10, owner: P2 }], recipe: [{ product: X17, rate: 1, price: 1000 }, { product: X17, rate: 0, cs: true }] });
  const L17a = tank(J17, [{ product: X17, amount: 10, line: J17.lines[0] }], { acres: 10 }); const L17b = tank(J17, [{ product: X17, amount: 10, line: J17.lines[1] }], { acres: 10 });
  pass(J17, J17.fields[0], [[L17a, 10]]); pass(J17, J17.fields[1], [[L17b, 10]]); close(J17);
  const open17 = codes(preview(J17));
  decide(J17, X17, 'actual');
  const p17 = preview(J17);
  const cs17 = p17.lines.find((l) => l.product_id === X17 && l.customer_supplied);
  same('17b', 'Partly customer-supplied in a different field\'s tank: asks; actual bills CRX\'s 10 gal to field A only; the grower\'s 10 gal shows at $0',
    'DECISION_NEEDED | 10=10000: 10000(10)/-/- | 10 gal 0c shared by tank', `${open17} | ${lineText(p17, X17)} | ${Number(cs17.quantity)} gal ${cs17.amount_cents}c shared by ${cs17.shared_by}`);

  const J17c = mkJob({ fields: [{ acres: 20 }], recipe: [{ product: X17, rate: 1, price: 1000 }] });
  spray(J17c, [20], { inputs: [{ product: X17, amount: 21, line: J17c.lines[0] }] });
  const p17c = preview(J17c);
  same('17c', 'Exactly 5% over is not flagged and bills the planned 20', '20=20000 (ready)', `${lineText(p17c, X17).split(':')[0]} ${codes(p17c)}`);

  const U17 = mkProduct();
  const J17d = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: U17, rate: 1, price: 1000 }] }); spray(J17d, [10]);
  asFixture(`UPDATE public.products SET inventory_unit='Qt' WHERE id='${U17}';`);
  const p17d = preview(J17d);
  const unitPick = code(rpc(ADMIN, chooseExpr(J17d, p17d.state, 'price', U17, '1000', 'r')));
  asFixture(`UPDATE public.products SET inventory_unit='Gal' WHERE id='${U17}';`);
  same('17d', 'The stock unit changed after spraying: billing stops and no price can be picked; putting it back clears it', 'UNIT_CHANGED,amount null | FIELD_BILLING_UNIT_CHANGED | (ready)',
    `${codes(p17d)},amount ${p17d.lines[0].amount_cents} | ${unitPick} | ${codes(preview(J17d))}`);

  const C17 = mkProduct();
  const J17e = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: C17, rate: 1, price: 1000 }] }); spray(J17e, [10]);
  const costs17 = [];
  for (const cost of ['0', 'NULL']) { asFixture(`UPDATE public.products SET current_cost=${cost} WHERE id='${C17}';`); costs17.push(codes(preview(J17e))); }
  asFixture(`UPDATE public.products SET current_cost=12.00 WHERE id='${C17}';`);
  // The job screen's price is not judged for a rep until it is saved under a name, on an open job or a closed one.
  const O17 = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: C17, rate: 1, price: 1000 }] });
  pass(O17, O17.fields[0], [[tank(O17, [{ product: C17, amount: 10, line: O17.lines[0] }], { acres: 10 }), 10]]);
  const unsaved17 = [preview(O17, REP), preview(J17e, REP), preview(J17e)];
  same('17l', 'The job screen\'s price is not checked against cost for a rep until it is saved; an admin sees it in the costs', 'null null null | admin costs true',
    `${unsaved17.map((p) => String(p.lines[0].below_cost)).join(' ')} | admin costs ${unsaved17[2].costs[0].below_cost}`);
  choose(J17e, 'price', C17, '1000', null, REP);
  const admin17 = preview(J17e); const rep17 = preview(J17e, REP);
  // The fingerprint moves when a cost does, and never holds the cost: with the version put back, it is the same again.
  asFixture(`UPDATE public.products SET current_cost=11.00 WHERE id='${C17}';`);
  const hidden17 = preview(J17e).state === admin17.state;
  asFixture(`UPDATE public.products SET pricing_version=pricing_version+1 WHERE id='${C17}';`);
  const moved17 = preview(J17e).state !== admin17.state;
  const costSetter = (val(`SELECT bool_or(p.prosrc ~ 'OLD.current_cost IS DISTINCT FROM NEW.current_cost') FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.products'::regclass AND p.prosrc ~ 'NEW.pricing_version := OLD.pricing_version . 1';`)) === 't';
  same('17h', 'The screen fingerprint holds no cost, and moves with the version every cost change raises', 'no cost in it true, moves true, version follows cost true',
    `no cost in it ${hidden17}, moves ${moved17}, version follows cost ${costSetter}`);
  same('17e', 'A $0 or blank catalog cost asks. Below cost shows to both; the cost only to an admin', 'COST_MISSING COST_MISSING | (ready) below true costs 12000 | rep below true costs hidden, no cost anywhere',
    `${costs17.join(' ')} | ${codes(admin17)} below ${admin17.lines[0].below_cost} costs ${admin17.costs[0].cost_cents} | rep below ${rep17.lines[0].below_cost} costs ${'costs' in rep17 ? 'SHOWN' : 'hidden'}, ${/"[a-z_]*cost_cents"|1200\b/.test(JSON.stringify(rep17)) ? 'COST FOUND' : 'no cost anywhere'}`);

  // The $0 button, now one answer with the price: stale and unexplained refused.
  const F17 = mkProduct();
  const J17f = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: F17, rate: 1, price: null }] }); dropListPrice(F17); spray(J17f, [10]);
  const state17 = usageLine(J17f, F17).state;
  const zero = (state, reason, key) => `public.confirm_field_job_zero_price('${J17f.job}'::uuid,'${F17}'::uuid,${q(state)},${reason ? q(reason) : 'NULL'},${q(key)})`;
  const z1 = code(rpc(ADMIN, zero(state17, null, 'z1'))); const z2 = code(rpc(ADMIN, zero('old', 'free sample', 'z2')));
  const z3 = call(REP, zero(state17, 'free sample', 'z3'), 'zero'); psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='z3';`); const z4 = call(REP, zero(state17, 'free sample', 'z3'), 'zero retry');
  const p17f = preview(J17f); const l17f = usageLine(J17f, F17);
  same('17f', 'A product with no price anywhere: the $0 button needs a reason and a fresh screen, saves one office price of $0, and shows as confirmed',
    'FIELD_USAGE_REASON_REQUIRED FIELD_USAGE_CHANGED | qty 10, retry same | price 0 typed, confirmed true, NOTHING_TO_BILL',
    `${z1} ${z2} | qty ${Number(z3.quantity)}, retry ${z4.decision_id === z3.decision_id ? 'same' : 'NEW'} | price ${priceText(p17f, F17)}, confirmed ${l17f.zero_price_confirmed}, ${codes(p17f)}`);

  // A $0 price is for the quantity the office saw: a new quantity asks again, from the button and from a typed $0 alike.
  const recut = (J, product, amount) => {
    const load = val(`SELECT lj.load_id::text FROM public.field_load_jobs lj WHERE lj.job_id='${J.job}' LIMIT 1;`);
    const c = call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'tank read again','start-${nid()}')`, 'start recut');
    call(ADMIN, `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'tank read again',${q(JSON.stringify([{ product_id: product, amount, unit: 'gal', job_id: J.job, job_chemical_id: J.lines[0] }]))}::jsonb,'fix-${nid()}')`, 'fix recut');
    decide(J, product, 'actual');
    call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${c.correction_id}'::uuid,'finish-${nid()}')`, 'finish recut');
  };
  recut(J17f, F17, 20);
  const p17i = preview(J17f);
  choose(J17f, 'price', F17, '0', 'free sample, both cases');
  const p17i2 = codes(preview(J17f));
  recut(J17f, F17, 30);
  same('17i', 'A $0 price asks again when the billed quantity changes', 'ZERO_PRICE complete false amount null, price no_price lapsed true | NOTHING_TO_BILL | ZERO_PRICE',
    `${codes(p17i)} complete ${p17i.complete} amount ${p17i.lines[0].amount_cents}, price ${priceOf(p17i, F17).status} lapsed ${priceOf(p17i, F17).pick_lapsed} | ${p17i2} | ${codes(preview(J17f))}`);

  // A product with a price, given free for 10 gal; then 20 gal are billed. The price is a choice again, and the $0 button is not one.
  const P17w = mkProduct(); const J17w = mkJob({ fields: [{ acres: 10 }], service: SVC, recipe: [{ product: P17w, rate: 1, price: 1000 }] }); spray(J17w, [10]);
  choose(J17w, 'price', P17w, '0', 'first job free');
  const free17w = preview(J17w); recut(J17w, P17w, 20); const p17w = preview(J17w);
  const button17w = code(rpc(ADMIN, `public.confirm_field_job_zero_price('${J17w.job}'::uuid,'${P17w}'::uuid,${q(usageLine(J17w, P17w).state)},'free',${q(`z-${nid()}`)})`));
  const options17w = priceOf(p17w, P17w).options.map((o) => `${o.source} ${o.price_cents}`).join('/');
  choose(J17w, 'price', P17w, '1000');
  same('17w', 'A $0 given on a product that has a price lapses with its quantity: the office picks again with the price in view, and the $0 button cannot renew it',
    '(ready) 0 | PRICE_PICK_NEEDED[free_lapsed] amount null, job 1000/spray_day 1250 | FIELD_USAGE_PRICE_NOT_ZERO | 20=20000 (ready)',
    `${codes(free17w)} ${free17w.lines.find((l) => l.product_id === P17w).amount_cents} | ${codes(p17w)} amount ${p17w.lines.find((l) => l.product_id === P17w).amount_cents}, ${options17w} | ${button17w} | ${lineText(preview(J17w), P17w).split(':')[0]} ${codes(preview(J17w))}`);

  // What is already known is asked at once: a missing cost shows beside an undecided quantity.
  const C17x = mkProduct(); const J17x = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: C17x, rate: 1, price: 1000 }] });
  spray(J17x, [10], { inputs: [{ product: C17x, amount: 20, line: J17x.lines[0] }] });
  asFixture(`UPDATE public.products SET current_cost=NULL WHERE id='${C17x}';`);
  same('17x', 'A missing cost is named while the quantity is still undecided, and a $0 price waits for the quantity', 'DECISION_NEEDED,COST_MISSING FIELD_BILLING_QUANTITY_FIRST',
    `${codes(preview(J17x))} ${code(rpc(ADMIN, chooseExpr(J17x, preview(J17x).state, 'price', C17x, '0', 'free')))}`);

  // An impossible amount is an answer, not a crash.
  const B17 = mkProduct(); const J17j = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: B17, rate: 1, price: 1000 }] });
  spray(J17j, [10], { inputs: [{ product: B17, amount: 20, line: J17j.lines[0] }] });
  decide(J17j, B17, 'typed', 999999); choose(J17j, 'price', B17, '9999999999', 'slipped keys');
  const p17j = preview(J17j);
  // An invoice line holds eight digits before the decimal.
  choose(J17j, 'price', B17, '100', 'by phone');
  const sized17j = ['99999999', '100000000'].map((n) => { decide(J17j, B17, 'typed', n); const s = preview(J17j); return `${n} ${codes(s)} ${s.lines[0].amount_cents}`; }).join(' | ');
  same('17j', 'An amount too large to be real never bills and never breaks the preview', 'AMOUNT_NOT_SETTLED ready false amount null | 99999999 (ready) 9999999900 | 100000000 AMOUNT_NOT_SETTLED null',
    `${codes(p17j)} ready ${p17j.ready} amount ${p17j.lines[0].amount_cents} | ${sized17j}`);

  // The grower's own product, not planned, in a tank whose amount is unknown: its line has no quantity to print.
  const G17 = mkProduct(); const J17k = mkJob({ fields: [{ acres: 10 }], recipe: [XLINE, { product: G17, rate: 0, cs: true }] });
  const { load: L17k } = spray(J17k, [10], { inputs: [{ product: X, amount: 10 * XLINE.rate, line: J17k.lines[0] }, { product: G17, amount: 5, line: J17k.lines[1] }] });
  decide(J17k, X, 'planned');
  const known17k = codes(preview(J17k));
  asFixture(`UPDATE public.field_load_inputs SET stock_amount=NULL, conversion_missing=true WHERE revision_id='${revision(L17k)}' AND product_id='${G17}';`);
  const p17k = preview(J17k);
  same('17k', 'A customer-supplied product with an unknown tank amount is named and stops the bill, in the preview and in 2.5\'s ready check', '(ready) | AMOUNT_NOT_SETTLED named true complete false | AMOUNT_NOT_SETTLED',
    `${known17k} | ${codes(p17k)} named ${p17k.reasons[0].product_id === G17} complete ${p17k.complete} | ${call(ADMIN, `public.field_job_billing_ready('${J17k.job}'::uuid)`, 'ready 17k').reasons.map((r) => r.code).join(',')}`);

  // A trace of the grower's own product still prints a quantity.
  const G17s = mkProduct(); const J17s = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X, rate: 1, price: 1000 }, { product: G17s, rate: 0, cs: true }] });
  spray(J17s, [10], { inputs: [{ product: X, amount: 10, line: J17s.lines[0] }, { product: G17s, amount: 0.00003, line: J17s.lines[1] }] });
  const p17s = preview(J17s);
  same('17s', 'A customer-supplied amount too small to print shows 0.0001 on the payer\'s bill', '(ready) 0.0001',
    `${codes(p17s)} ${Number(p17s.payers[0].lines.find((l) => l.product_id === G17s)?.quantity ?? 0)}`);

  // An amount decided in another stock unit is asked again, also when the numbers happen to be the same.
  const D17t = mkProduct(); const J17t = mkJob({ fields: [{ acres: 10 }], recipe: [] });
  pass(J17t, J17t.fields[0], [[tank(J17t, [{ product: D17t, amount: 10 }], { acres: 10 }), 10]]); close(J17t); decide(J17t, D17t, 'typed', 8);
  const before17t = codes(preview(J17t));
  asFixture(`UPDATE public.products SET inventory_unit='Qt' WHERE id='${D17t}'; UPDATE public.field_job_price_snapshots SET price_unit='Qt' WHERE job_id='${J17t.job}';
    UPDATE public.field_load_inputs SET stock_unit='Qt' WHERE product_id='${D17t}';`);
  same('17t', 'A typed amount decided in gallons is not read as quarts', '(ready) | DECISION_NEEDED', `${before17t} | ${codes(preview(J17t))}`);

  // The unit an earlier price is given by this file: its own tank's, not today's catalog unit.
  const backfill = SQL.match(/^UPDATE public\.field_job_price_snapshots s SET price_unit[\s\S]*?;$/m)[0];
  const U17u = mkProduct(); const J17u = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: U17u, rate: 1, price: 1000 }] }); spray(J17u, [10]);
  asFixture(`UPDATE public.field_job_price_snapshots SET price_unit=NULL WHERE job_id='${J17u.job}'; UPDATE public.products SET inventory_unit='Qt' WHERE id='${U17u}';`);
  asFixture(backfill.replace(/;$/, ` AND s.job_id='${J17u.job}';`));
  const filled17u = val(`SELECT price_unit FROM public.field_job_price_snapshots WHERE job_id='${J17u.job}';`);
  asFixture(`UPDATE public.products SET inventory_unit='Gal' WHERE id='${U17u}';`);
  same('17u', 'A price stored before this release takes the unit its tank was recorded in', 'Gal', filled17u);

  // Unsettled amounts are named beside other reasons, and only when their own question is not already there.
  const G17m = mkProduct(); const J17m = mkJob({ fields: [{ acres: 10 }], service: mkService({ rate: 0 }), recipe: [XLINE, { product: G17m, rate: 0, cs: true }] });
  const { load: L17m } = spray(J17m, [10], { inputs: [{ product: X, amount: 20 * XLINE.rate / 128, line: J17m.lines[0] }, { product: G17m, amount: 5, line: J17m.lines[1] }] });
  asFixture(`UPDATE public.field_load_inputs SET stock_amount=NULL, conversion_missing=true WHERE revision_id='${revision(L17m)}' AND product_id='${G17m}';`);
  const p17m = preview(J17m);
  same('17m', 'An unknown customer-supplied amount is named together with the other reasons; a product already asking is not named twice',
    'DECISION_NEEDED,SERVICE_RATE_NEEDED,AMOUNT_NOT_SETTLED named true', `${codes(p17m)} named ${p17m.reasons.at(-1).product_id === G17m}`);

  // A tank amount is in the stock unit of its day: another unit now, in this tank or one carried into it, is never printed as if it were.
  const unitTo = (p, unit) => asFixture(`UPDATE public.products SET inventory_unit='${unit}' WHERE id='${p}';`);
  const csText = (J, p) => { const v = preview(J); const l = v.lines.find((x) => x.product_id === p); return `${codes(v)} ${l.quantity === null ? 'null' : Number(l.quantity)}`; };
  const G17n = mkProduct(); const X17n = mkProduct();
  const J17n = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X17n, rate: 1, price: 1000 }, { product: G17n, rate: 0, cs: true }] });
  const { load: L17n } = spray(J17n, [10], { inputs: [{ product: X17n, amount: 10, line: J17n.lines[0] }, { product: G17n, amount: 5, line: J17n.lines[1] }] });
  const J17n2 = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: X, rate: 1, price: 1000 }] });
  const { load: L17n2 } = spray(J17n2, [10]);
  asFixture(`UPDATE public.field_loads SET carried_in_from_load_id='${L17n}', carried_in_gallons=20 WHERE id='${L17n2}';
    INSERT INTO public.job_chemicals(job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,cost_per_unit_cents,sort_order,warehouse)
      VALUES ('${J17n2.job}','${G17n}',1,'gal',0,'gal',true,'${VENDOR_CS}',500,2,'${MAIN}');`);
  // A new revision of the tank that was carried in refuses the old screen, also at the same amounts.
  const before17z = preview(J17n2); const state17n = before17z.state;
  const bill17z = (p) => JSON.stringify([p.total_cents, p.lines, p.payers]);
  const newRevision = nid(); const oldRevision = revision(L17n);
  const copyRow = (table, where, change) => `INSERT INTO public.${table} SELECT (jsonb_populate_record(t, ${change})).* FROM public.${table} t WHERE ${where};`;
  asFixture(`${copyRow('field_load_revisions', `t.id='${oldRevision}'`, `jsonb_build_object('id','${newRevision}','revision_number',t.revision_number+1)`)}
    ${copyRow('field_load_inputs', `t.revision_id='${oldRevision}'`, `jsonb_build_object('id',gen_random_uuid(),'revision_id','${newRevision}')`)}
    UPDATE public.field_loads SET current_revision_id='${newRevision}' WHERE id='${L17n}';`);
  const after17z = preview(J17n2);
  same('17z', 'A new revision of a tank carried into this job\'s tank moves the fingerprint, with the bill unchanged', 'moved true, same bill true',
    `moved ${after17z.state !== state17n}, same bill ${after17z.total_cents > 0 && bill17z(after17z) === bill17z(before17z)}`);
  const before17n = csText(J17n, G17n); const carried17n = Number(preview(J17n2).lines.find((l) => l.product_id === G17n).quantity) > 0;
  unitTo(G17n, 'Qt'); const after17n = csText(J17n, G17n); const carriedAfter = preview(J17n2);
  unitTo(G17n, 'Gal'); const back17n = csText(J17n, G17n);
  // A CRX product priced after the unit changed: its stored price agrees with the new unit, but its tank does not.
  unitTo(X17n, 'Qt'); asFixture(`UPDATE public.field_job_price_snapshots SET price_unit='Qt' WHERE job_id='${J17n.job}' AND product_id='${X17n}';`);
  const crx17n = codes(preview(J17n));
  same('17n', 'A tank amount recorded in another stock unit is not printed: the customer\'s product is named, here and in a tank it was carried into; CRX\'s waits',
    '(ready) 5 | AMOUNT_NOT_SETTLED null | (ready) 5 | carried true then named true | UNIT_CHANGED',
    `${before17n} | ${after17n} | ${back17n} | carried ${carried17n} then named ${carriedAfter.reasons.some((r) => r.code === 'AMOUNT_NOT_SETTLED' && r.product_id === G17n)} | ${crx17n}`);

  // The $0 button is tied to the day, customer and unit the office saw, and a key used before this release never makes a new $0.
  const F17o = mkProduct(); const J17o = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: F17o, rate: 1, price: null }] }); dropListPrice(F17o); spray(J17o, [10]);
  const state17o = usageLine(J17o, F17o).state;
  const zero17o = (reason, key) => `public.confirm_field_job_zero_price('${J17o.job}'::uuid,'${F17o}'::uuid,${q(state17o)},${q(reason)},${q(key)})`;
  const zeroAfter = (change, undo) => { asFixture(change); const r = code(rpc(ADMIN, zero17o('free', `z-${nid()}`), { commit: false })); asFixture(undo); return r; };
  const dayTo = (d) => `UPDATE public.field_job_price_snapshots SET captured_on='${d}' WHERE job_id='${J17o.job}';`;
  const customerTo = (c) => `UPDATE public.jobs SET customer_id='${c}' WHERE id='${J17o.job}';`;
  const everyUnitTo = (u) => `UPDATE public.products SET inventory_unit='${u}' WHERE id='${F17o}'; UPDATE public.field_job_price_snapshots SET price_unit='${u}' WHERE job_id='${J17o.job}';
    UPDATE public.field_load_inputs SET stock_unit='${u}' WHERE product_id='${F17o}'; UPDATE public.job_chemicals SET rate_unit='${u}' WHERE product_id='${F17o}';`;
  const stale17o = [zeroAfter(dayTo(WED), dayTo(TUE)), zeroAfter(customerTo(P2), customerTo(P1)), zeroAfter(everyUnitTo('Qt'), everyUnitTo('Gal'))].join(' ');
  same('17o', 'A $0 confirmed from a screen before the spray day, the customer or the stock unit changed is refused; unchanged, it is taken',
    'FIELD_USAGE_CHANGED FIELD_USAGE_CHANGED FIELD_USAGE_CHANGED | ok', `${stale17o} | ${code(rpc(ADMIN, zero17o('free', `z-${nid()}`), { commit: false }))}`);
  psql(`INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,quantity,unit,reason,decided_by,idempotency_key,request_fingerprint)
    VALUES ('${J17o.job}','${F17o}','zero_price',10,'Gal','free','${ADMIN}','old-zero',public._replay_fingerprint_20261015(jsonb_build_object('actor_id','${ADMIN}'::uuid,
      'job_id','${J17o.job}'::uuid,'product_id','${F17o}'::uuid,'state',${q(state17o)},'reason','free')));`);
  const oldId = val(`SELECT id::text FROM public.field_job_billing_decisions WHERE idempotency_key='old-zero';`);
  const late17o = call(ADMIN, zero17o('free', 'old-zero'), 'late retry'); const reused17o = code(rpc(ADMIN, zero17o('other words', 'old-zero')));
  same('17p', 'A late retry of a $0 confirmed before this release returns that first result and saves no new $0; the same key with other words is refused',
    'first result, 0 picks, ZERO_PRICE | IDEMPOTENCY_KEY_REUSED',
    `${late17o.decision_id === oldId ? 'first result' : 'NEW'}, ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${J17o.job}';`)} picks, ${codes(preview(J17o))} | ${reused17o}`);

  // 2.5 took a reason of any length, or of dots; the retry of one still gets its result.
  const oldReasons = [['x'.repeat(501), 'old-long'], ['...', 'old-dots']].map(([reason, key]) => {
    psql(`INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,quantity,unit,reason,decided_by,idempotency_key,request_fingerprint)
      SELECT job_id,product_id,kind,quantity,unit,'${reason}',decided_by,'${key}',public._replay_fingerprint_20261015(jsonb_build_object('actor_id','${ADMIN}'::uuid,
        'job_id','${J17o.job}'::uuid,'product_id','${F17o}'::uuid,'state',${q(state17o)},'reason','${reason}')) FROM public.field_job_billing_decisions WHERE idempotency_key='old-zero';`);
    return `${code(rpc(ADMIN, zero17o(reason, key)))} ${code(rpc(ADMIN, zero17o(reason, `new-${key}`)))}`;
  });
  same('17v', 'A retry of a $0 confirmed before this release with a long or wordless reason gets its result; a new one is refused',
    'ok FIELD_USAGE_INVALID | ok FIELD_USAGE_REASON_REQUIRED', oldReasons.join(' | '));
  const quantityKey = val(`SELECT idempotency_key FROM public.field_job_billing_decisions WHERE kind='quantity' AND decided_by='${ADMIN}' ORDER BY decided_at LIMIT 1;`);
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${quantityKey}';`);
  const chooseOld = ['old-zero', quantityKey].map((key) => code(rpc(ADMIN, chooseExpr(J17o, preview(J17o).state, 'price', F17o, '700', 'phone price', key)))).join(' ');
  // The latest pick is part of what the button saw: a price put back to automatic, or the same $0 from someone else, refuses it.
  choose(J17o, 'price', F17o, '700', 'phone price', REP); choose(J17o, 'price', F17o, 'auto', null, REP);
  const afterReset = code(rpc(ADMIN, zero17o('free', `z-${nid()}`)));
  const zeroNow = (state, reason, actor) => code(rpc(actor, `public.confirm_field_job_zero_price('${J17o.job}'::uuid,'${F17o}'::uuid,${q(state)},${q(reason)},${q(`z-${nid()}`)})`));
  const seen17q = usageLine(J17o, F17o).state;
  same('17q', 'A key kept from a quantity decision, or from a $0 before this release, cannot save another action; the $0 button is refused after a reset to automatic, and to a second person confirming the same $0',
    'IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED | FIELD_USAGE_CHANGED | ok FIELD_USAGE_CHANGED', `${chooseOld} | ${afterReset} | ${zeroNow(seen17q, 'free', ADMIN)} ${zeroNow(seen17q, 'sample', REP)}`);

  // A quote that lists the product at $0 can be the pick, with a reason, and is recorded as that quote.
  const Q17r = mkProduct(); const quote17r = mkQuote({ product: Q17r, price: 0 });
  const J17r = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: Q17r, rate: 1, price: 1000 }] }); spray(J17r, [10]);
  const free17r = (reason) => rpc(ADMIN, chooseExpr(J17r, preview(J17r).state, 'price', Q17r, '0', reason, undefined, quote17r));
  same('17r', 'A quote at $0 is picked with a reason and recorded as that quote', 'FIELD_BILLING_REASON_REQUIRED | ok 0 quote NOTHING_TO_BILL',
    `${code(free17r(null))} | ${code(free17r('promised free'))} ${priceText(preview(J17r), Q17r)} ${codes(preview(J17r))}`);

  // A product marked as costing nothing (water) bills $0 with nothing asked.
  const H17 = mkProduct({ price: 0, cost: 0 });
  asFixture(`UPDATE public.products SET no_cost_item=true,no_cost_item_reason='water',no_cost_item_marked_by='${ADMIN}',no_cost_item_marked_at=now() WHERE id='${H17}';`);
  const J17g = mkJob({ fields: [{ acres: 10 }], recipe: [XLINE, { product: H17, rate: 1, price: 0, cost: 0 }] });
  spray(J17g, [10]);
  const p17g = preview(J17g);
  const rep17g = preview(J17g, REP);
  same('17g', 'A no-cost item (water) shows at $0 and asks nothing; only an admin is told it carries the no-cost mark', '(ready) 0 null 10 gal on the bill | admin mark true, rep 0 with no mark',
    `${codes(p17g)} ${priceText(p17g, H17)} ${Number(p17g.payers[0].lines.find((l) => l.product_id === H17).quantity)} gal on the bill | admin mark ${p17g.costs.find((c) => c.product_id === H17).no_cost_item}, rep ${rep17g.lines.find((l) => l.product_id === H17).unit_price_cents} with ${/no_c(harge|ost)/.test(JSON.stringify(rep17g)) ? 'THE MARK' : 'no mark'}`);

  // What a rep can save tells nothing the $0 price does not: $0 and "auto" answer alike for water and for an ordinary product.
  const answers17y = [[J17g, H17], [J17w, P17w]].map(([J, p]) => [['0', 'free'], ['auto', null]].map(([value, reason]) => {
    const r = rpc(REP, chooseExpr(J, preview(J, REP).state, 'price', p, value, reason));
    return `${code(r)} ${r.startsWith('ok|') ? JSON.parse(r.slice(3)).source : ''}`; }).join(','));
  const above17y = rpc(REP, chooseExpr(J17g, preview(J17g, REP).state, 'price', H17, '100', 'r'));
  same('17y', 'A rep\'s $0 or automatic pick is answered alike with and without the no-cost mark; only a price above $0 is refused, in the accepted words',
    'alike ok typed,ok null | always given at $0 | still (ready) 0', `${answers17y[0] === answers17y[1] ? 'alike' : 'DIFFERENT'} ${answers17y[0]} | ${/always given at \$0/.test(above17y) ? 'always given at $0' : above17y.slice(0, 120)} | still ${codes(preview(J17g))} ${preview(J17g).lines.find((l) => l.product_id === H17).unit_price_cents}`);

  // ---------------------------------------------------------------------------------------------------------------
  // Proof 12: who may call. Then invoiced, open and unsprayed jobs, and two people at once.
  // ---------------------------------------------------------------------------------------------------------------
  const roleExprs = [previewExpr(J1), chooseExpr(J1, p1.state, 'price', X, '4000', 'r'), zero(state17, 'r', 'z-role')];
  const allowed = []; const refusals = new Set();
  for (const [who, uid] of [['applicator', APP], ['driver', USERS.driver], ['jobs-denied rep', DENIED_REP], ['inactive admin', INACTIVE_ADMIN]]) {
    roleExprs.forEach((e, i) => { const r = rpc(uid, e, { commit: false }); if (r.startsWith('ok|')) allowed.push(`${who}:${i}`); else refusals.add(code(r)); });
  }
  roleExprs.forEach((e, i) => { const r = attemptAnon(`SELECT ${e}`); if (r.status === 0 || !/permission denied/.test(r.stderr)) allowed.push(`anon:${i}`); });
  const tableRead = ['SELECT count(*)::int INTO n FROM public.field_job_billing_choices;', `DELETE FROM public.field_job_billing_choices;`]
    .map((s) => code(attempt(ADMIN, `${asUser(s)} v:='x';`))).join('/');
  const helpers = attempt(ADMIN, `${asUser(`SELECT public._field_job_billing_answer('${J1.job}') INTO r;`)} v:=r::text;`);
  same(12, 'Applicator, driver, Jobs-denied rep, inactive admin and signed-out callers are refused everywhere; nobody reads the table or a private function directly; any rep may preview',
    'none allowed by FIELD_WORK_OFFICE_ONLY | denied denied | rep2 ok', `${allowed.join(',') || 'none'} allowed by ${[...refusals].sort().join(',')} | ${tableRead.split('/').every((x) => /permission denied/.test(x)) ? 'denied' : tableRead} ${/permission denied/.test(helpers) ? 'denied' : helpers.slice(0, 40)} | rep2 ${code(rpc(REP2, previewExpr(J1)))}`);

  const JO = std(); const LO = tank(JO, [{ product: X, amount: 58, line: JO.lines[0] }], { acres: 228 }); pass(JO, JO.fields[0], [[LO, 49]]);
  const po = preview(JO);
  const openPick = code(rpc(ADMIN, chooseExpr(JO, po.state, 'price', X, '4137')));
  const before = preview(J2);
  asFixture(`UPDATE public.jobs SET status='invoiced' WHERE id='${J2.job}';`);
  const pi = preview(J2);
  const invoicedPick = code(rpc(ADMIN, chooseExpr(J2, pi.state, 'price', X, '4137')));
  same('P4', 'An open job previews what is sprayed so far but takes no pick; an invoiced job takes none either', 'NOT_CLOSED FIELD_USAGE_JOB_NOT_CLOSED | ALREADY_INVOICED FIELD_BILLING_INVOICED same bill',
    `${codes(po).split(',')[0]} ${openPick} | ${codes(pi)} ${invoicedPick} ${totals(pi) === totals(before) ? 'same bill' : 'DIFFERENT'}`);

  const S40 = quoted([{}]);
  const st40 = preview(S40.J).state;
  const race = await raceInOrder(`SELECT ${chooseExpr(S40.J, st40, 'price', S40.product, '4000', null, undefined, 'job')} INTO r;`, ADMIN,
    `SELECT ${chooseExpr(S40.J, st40, 'price', S40.product, '4137')} INTO r;`, REP, 'two-picks');
  const [r1, r2] = race.results.map((r) => r.stderr.match(/RACE_RESULT\|([^\r\n]*)/)?.[1] ?? `exit:${r.code} ${r.stderr.slice(0, 200)}`);
  same('P5', 'Two people pick at once: the second waits, then is told it changed; one pick is kept', 'ok | waited true FIELD_BILLING_CHANGED | 1',
    `${r1.slice(0, 2)} | waited ${race.waited} ${r2.split('|')[1]?.split(':')[0]} | ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${S40.J.job}';`)}`);

  const units = val(`SELECT count(*) FILTER (WHERE s.price_unit IS DISTINCT FROM p.inventory_unit OR s.customer_id IS NULL)||' of '||(count(*)>0)::text
    FROM public.field_job_price_snapshots s JOIN public.products p ON p.id=s.product_id;`);
  same('P6', 'Every stored spray-day price carries its stock unit and customer', '0 of true', units);

  // More races: the $0 button against a price pick, a caller switched off while waiting, a pick against a correction.
  const said = (race) => race.results.map((r) => (r.stderr.match(/RACE_RESULT\|([^\r\n]*)/)?.[1] ?? `exit:${r.code} ${r.stderr.slice(0, 200)}`)).map((r) => (r.startsWith('ok|') ? 'ok' : r.split(':')[0].split('|')[1]));
  const RZ9 = mkProduct(); const JZ9 = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: RZ9, rate: 1, price: null }] }); dropListPrice(RZ9); spray(JZ9, [10]);
  asFixture(`UPDATE public.field_job_price_snapshots SET unit_price_cents=NULL WHERE job_id='${JZ9.job}';`);
  const race9 = await raceInOrder(`SELECT ${chooseExpr(JZ9, preview(JZ9).state, 'price', RZ9, '700', 'phone price')} INTO r;`, ADMIN,
    `SELECT public.confirm_field_job_zero_price('${JZ9.job}'::uuid,'${RZ9}'::uuid,${q(usageLine(JZ9, RZ9).state)},'free','race-${nid()}') INTO r;`, REP, 'pick-zero');
  const SZ9 = quoted([{}]);
  const race9b = await raceInOrder(`RESET ROLE; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET is_active=false WHERE id='${REP2}'; r:='{}';`, ADMIN,
    `SELECT ${chooseExpr(SZ9.J, preview(SZ9.J).state, 'price', SZ9.product, '4000', null, undefined, 'job')} INTO r;`, REP2, 'switched-off');
  asFixture(`UPDATE public.profiles SET is_active=true WHERE id='${REP2}';`);
  const race9c = await raceInOrder(`SELECT public.start_field_job_correction('${SZ9.J.job}'::uuid,'tank read again','start-${nid()}') INTO r;`, ADMIN,
    `SELECT ${chooseExpr(SZ9.J, preview(SZ9.J).state, 'price', SZ9.product, '4000', null, undefined, 'job')} INTO r;`, REP, 'pick-correction');
  same('P9', 'A price pick beats the $0 button, a caller switched off while waiting is refused, and a pick loses to a correction',
    'true ok/FIELD_USAGE_PRICE_NOT_ZERO | true ok/FIELD_WORK_OFFICE_ONLY | true ok/FIELD_BILLING_CHANGED | 1 pick kept',
    `${[race9, race9b, race9c].map((r) => `${r.waited} ${said(r).join('/')}`).join(' | ')} | ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id IN ('${JZ9.job}','${SZ9.J.job}');`)} pick kept`);

  // One key is one person's one action.
  const key10 = `shared-${nid()}`; const S10b = quoted([{}]); const st10 = preview(S10b.J).state;
  call(ADMIN, chooseExpr(S10b.J, st10, 'price', S10b.product, '4000', null, key10, 'job'), 'first use');
  const other10 = rpc(REP, chooseExpr(S10b.J, st10, 'price', S10b.product, '4000', null, key10));
  const writer10 = rpc(ADMIN, `public.confirm_field_job_zero_price('${S10b.J.job}'::uuid,'${S10b.product}'::uuid,'s','free',${q(key10)})`);
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key10}';`);
  const late10 = rpc(REP, chooseExpr(S10b.J, preview(S10b.J).state, 'price', S10b.product, '4000', null, key10, 'job'));
  same('P10', 'Another person, or the other action, cannot reuse a key, also after its receipt expired', 'refused refused refused 1',
    `${[other10, writer10, late10].map((r) => (/IDEMPOTENCY/.test(r) && !r.startsWith('ok|') ? 'refused' : r.slice(0, 120))).join(' ')} ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${S10b.J.job}';`)}`);

  // A quantity's key as well, whichever of the two actions used it first, on any job.
  const forget = (key) => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key}';`);
  const decideExpr = (J, product, choice, state, key) => `public.decide_field_job_product('${J.job}'::uuid,'${product}'::uuid,${q(choice)},${q(state)},NULL,NULL,${q(key)})`;
  const zeroExpr = (J, product, state, key) => `public.confirm_field_job_zero_price('${J.job}'::uuid,'${product}'::uuid,${q(state)},'free',${q(key)})`;
  const offPlan = (price = 1000) => { const product = mkProduct(); const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product, rate: 1, price }] });
    if (price === null) dropListPrice(product);
    spray(J, [10], { inputs: [{ product, amount: price === null ? 10 : 12, line: J.lines[0] }] }); return { J, product, state: usageLine(J, product).state }; };
  const O12 = offPlan(); const Z12 = offPlan(null); const Q12 = offPlan();
  const priceKey = `price-${nid()}`; const zeroKey = `zero-${nid()}`; const qtyKey = `qty-${nid()}`;
  call(ADMIN, chooseExpr(O12.J, preview(O12.J).state, 'price', O12.product, '900', 'agreed', priceKey), 'price first');
  call(ADMIN, zeroExpr(Z12.J, Z12.product, Z12.state, zeroKey), 'zero first');
  const live12 = code(rpc(ADMIN, decideExpr(O12.J, O12.product, 'actual', usageLine(O12.J, O12.product).state, priceKey)));
  forget(priceKey); forget(zeroKey);
  const late12 = [priceKey, zeroKey].map((key) => code(rpc(ADMIN, decideExpr(O12.J, O12.product, 'actual', usageLine(O12.J, O12.product).state, key)))).join(' ');
  same('P12', 'A key a price pick or a $0 used cannot save a quantity, also after its receipt expired', 'IDEMPOTENCY_CROSS_OP_KEY_REUSE | IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED | 0 quantities',
    `${live12} | ${late12} | ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE job_id='${O12.J.job}';`)} quantities`);
  const qty12 = call(ADMIN, decideExpr(Q12.J, Q12.product, 'actual', Q12.state, qtyKey), 'quantity first');
  forget(qtyKey);
  const own12 = call(ADMIN, decideExpr(Q12.J, Q12.product, 'actual', Q12.state, qtyKey), 'late retry of a quantity');
  const seen12 = usageLine(Q12.J, Q12.product).state;
  const wrong12 = [
    rpc(ADMIN, decideExpr(Q12.J, Q12.product, 'planned', seen12, qtyKey)), rpc(REP, decideExpr(Q12.J, Q12.product, 'actual', seen12, qtyKey)),
    rpc(ADMIN, chooseExpr(Q12.J, preview(Q12.J).state, 'price', Q12.product, '900', 'agreed', qtyKey)), rpc(ADMIN, zeroExpr(Z12.J, Z12.product, usageLine(Z12.J, Z12.product).state, qtyKey)),
  ].map(code).join(' ');
  same('P13', 'After its receipt expired, a quantity\'s own retry returns the first result; its key is refused for another choice, another person, a price and a $0',
    'first result | IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED | 1 quantity, 0 picks',
    `${own12.decision_id === qty12.decision_id ? 'first result' : 'NEW'} | ${wrong12} | ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE job_id='${Q12.J.job}';`)} quantity, ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${Q12.J.job}';`)} picks`);
  // Outside READ COMMITTED a caller who waited for the lock would still see the older picks and an already finished correction as open.
  const RRO = offPlan(); const RRZ = offPlan(null);
  const savesRR = () => [chooseExpr(RRO.J, preview(RRO.J).state, 'price', RRO.product, '900', 'agreed'), decideExpr(RRO.J, RRO.product, 'actual', RRO.state, `rr-${nid()}`), zeroExpr(RRZ.J, RRZ.product, RRZ.state, `rr-${nid()}`)];
  const strictRR = savesRR().map((x) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { allowFailure: true,
    input: `BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',true), set_config('request.jwt.claim.sub','${ADMIN}',true); SET LOCAL ROLE authenticated; SELECT ${x}; ROLLBACK;` }))
    .map((x) => (x.status === 0 ? 'SAVED' : x.stderr.match(/ERROR:\s+(\w+)/)?.[1] ?? 'failed')).join(' ');
  const normalRR = savesRR().map((x) => code(rpc(ADMIN, x, { commit: false }))).join(' ');
  same('P17', 'A price, a quantity and a $0 are saved only at READ COMMITTED, where the checks after the lock see what was saved meanwhile',
    `${Array(3).fill('FIELD_BILLING_READ_COMMITTED').join(' ')} | ok ok ok`, `${strictRR} | ${normalRR}`);
  // 2.5 let two people each keep a quantity under one key. The second one's live receipt does not stop the first one's retry.
  const T13 = offPlan(); const key13 = `two-people-${nid()}`;
  const print13 = (who) => `public._replay_fingerprint_20261015(jsonb_build_object('actor_id','${who}'::uuid,'job_id','${T13.J.job}'::uuid,'product_id','${T13.product}'::uuid,
    'choice','actual','state',${q(T13.state)},'quantity',NULL::numeric,'reason',NULL::text))`;
  psql([ADMIN, REP2].map((who) => `INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,choice,quantity,unit,planned_basis,actual_basis,decided_by,idempotency_key,request_fingerprint)
    VALUES ('${T13.J.job}','${T13.product}','quantity','actual',12,'Gal',10,12,'${who}','${key13}',${print13(who)});`).join('\n')
    + `INSERT INTO public.idempotency_keys(idempotency_key,operation,result,request_actor_id,request_fingerprint) VALUES ('${key13}','decide_field_job_product','{}','${REP2}',${print13(REP2)});`);
  const mine13 = val(`SELECT id::text FROM public.field_job_billing_decisions WHERE idempotency_key='${key13}' AND decided_by='${ADMIN}';`);
  const retry13 = call(ADMIN, decideExpr(T13.J, T13.product, 'actual', T13.state, key13), 'first person retry');
  asFixture(`UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${REP2}';`);
  const denied13 = rpc(REP2, decideExpr(T13.J, T13.product, 'actual', T13.state, key13));
  asFixture(`UPDATE public.profiles SET denied_pages='{}' WHERE id='${REP2}';`);
  same('P13b', 'Two people who each kept a quantity under one key before this release: the first one\'s retry gets their own result; a retry by someone who lost Jobs access is refused',
    'own result | refused | 2 quantities', `${retry13.decision_id === mine13 ? 'own result' : 'OTHER'} | ${denied13.startsWith('ok|') ? 'ANSWERED' : 'refused'} | ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE idempotency_key='${key13}';`)} quantities`);
  const A14 = offPlan(); const B14 = offPlan(); const key14 = `both-${nid()}`;
  const race14 = await raceInOrder(`SELECT ${chooseExpr(A14.J, preview(A14.J).state, 'price', A14.product, '900', 'agreed', key14)} INTO r;`, ADMIN,
    `SELECT ${decideExpr(B14.J, B14.product, 'actual', B14.state, key14)} INTO r;`, ADMIN, 'one-key');
  same('P14', 'One key sent at once for a price on one job and a quantity on another: the second waits and is refused', 'true ok/IDEMPOTENCY_CROSS_OP_KEY_REUSE | 0 quantities',
    `${race14.waited} ${said(race14).join('/')} | ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE job_id='${B14.J.job}';`)} quantities`);

  // The job screen saves a blank price as $0, so a $0 on a job line does not say anyone set it: neither can be saved as the job's price.
  const zeroLines = (...prices) => {
    const product = mkProduct(); const J = mkJob({ fields: [{ acres: 10 }], recipe: prices.map(() => ({ product, rate: 1, price: null })) });
    dropListPrice(product); spray(J, [10]);
    prices.forEach((price, i) => asFixture(`UPDATE public.job_chemicals SET price_per_unit_cents=${price ?? 'NULL'} WHERE id='${J.lines[i]}';`));
    const lists = priceOf(preview(J), product).options.filter((o) => o.source === 'job').map((o) => String(o.listed_cents)).sort().join(',');
    const take = (source, reason) => { const r = rpc(ADMIN, chooseExpr(J, preview(J).state, 'price', product, '0', reason, undefined, source)); return r.startsWith('ok|') ? JSON.parse(r.slice(3)).source : code(r); };
    const before = codes(preview(J));
    const tries = [take('job', null), take('job', 'free'), take(null, null), take(null, 'free')].join(' ');
    return `${lists} ${before} ${tries} -> ${preview(J).lines.find((l) => l.product_id === product).unit_price_cents}`;
  };
  same('P15', 'A blank or $0 job price is listed with no amount and is never recorded as the job\'s price: that $0 is typed, with a reason',
    Array(3).fill('null ZERO_PRICE FIELD_BILLING_TARGET_INVALID FIELD_BILLING_TARGET_INVALID FIELD_BILLING_REASON_REQUIRED typed -> 0').join(' | '),
    [zeroLines(null), zeroLines(0), zeroLines(0, null)].join(' | '));

  // A correction that changes only a $0 price says so, on the finish answer and in the job's list of corrections.
  const startFix = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'price check','start-${nid()}')`, 'start fix').correction_id;
  const finishFix = (J, id) => call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${id}'::uuid,'finish-${nid()}')`, 'finish fix').usage_changed;
  const Z16 = offPlan(null); const fix16 = startFix(Z16.J);
  asFixture(`UPDATE public.jobs SET status='invoiced' WHERE id='${Z16.J.job}';`);
  call(ADMIN, zeroExpr(Z16.J, Z16.product, usageLine(Z16.J, Z16.product).state, `z-${nid()}`), 'zero in a correction');
  const zeroFix = finishFix(Z16.J, fix16); const listed16 = usage(Z16.J).corrections[0].usage_changed;
  same('P16', 'On an invoiced job, a correction that only confirms a $0 price shows "Usage changed"; the next one, with no change, does not', 'true, listed true | next false',
    `${zeroFix}, listed ${listed16} | next ${finishFix(Z16.J, startFix(Z16.J))}`);
  const mixed16 = (b, a) => val(`SELECT public._field_job_billable_changed('[{"product_id":"p","billable":1${b}}]','[{"product_id":"p","billable":1${a}}]','[]','[]');`);
  const mark16 = (v) => `,"zero_price_confirmed":${v}`;
  same('P16b', 'The $0 is compared only when both lists hold it, so a correction opened before this file shows no false change', 'f f | t t f',
    `${mixed16('', mark16(true))} ${mixed16(mark16(true), '')} | ${mixed16(mark16(false), mark16(true))} ${mixed16(mark16(true), mark16(false))} ${mixed16(mark16(true), mark16(true))}`);

  // A large job: the preview answers within three seconds.
  const big = mkJob({ fields: Array.from({ length: 30 }, () => ({ acres: 20, split: HALF })), recipe: Array.from({ length: 12 }, () => ({ product: mkProduct(), rate: 1, price: 1000 })) });
  spray(big, Array(30).fill(20));
  const t0 = Date.now(); const pBig = preview(big); const ms = Date.now() - t0;
  say(`large job preview: ${ms} ms, ${pBig.lines.length} lines`);
  same('P8', '30 fields and 12 products preview within three seconds', '7200000 true (ready)', `${pBig.total_cents} ${ms < 3000} ${codes(pBig)}`);
  // The slowest case: every field has a job split that differs, so each one's other answer is worked out as well.
  asFixture(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) SELECT DISTINCT '${big.job}'::uuid, f.field_id, '${P1}'::uuid, 100
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.job_id='${big.job}' ON CONFLICT DO NOTHING;`);
  const t1 = Date.now(); const pSplits = preview(big); const msSplits = Date.now() - t1;
  say(`large job preview with 30 job splits: ${msSplits} ms`);
  same('P8b', 'The same job with a different split saved for all 30 fields previews within five seconds (the server stops a call at 8)', '7200000 true 30 splits', `${pSplits.total_cents} ${msSplits < 5000} ${pSplits.splits.filter((x) => x.differs).length} splits`);
  same('P7', 'Every complete preview adds up: payer lines to the line, lines and payers to the total', 'none wrong', badSums.length ? `${badSums.length} wrong of ${summed}: ${badSums.slice(0, 5).join('; ')}` : 'none wrong');
  say(`previews checked for sums: ${summed}`);
  if (extra && await extra({ ...tools, big }) === 'stop') return;

  // ---------------------------------------------------------------------------------------------------------------
  // Reverse: the 2.5 bodies return (md5 checked inside), the picks stay, a $0 price is asked again.
  // ---------------------------------------------------------------------------------------------------------------
  const kept = val('SELECT count(*) FROM public.field_job_billing_choices;');
  const runReverse = () => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(REVERSE, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
  if (beforeReverse) await beforeReverse(runReverse);
  const rev = runReverse();
  const left = val(`SELECT count(*) FROM pg_proc WHERE proname IN ('preview_field_job_invoices','choose_field_job_billing','_field_job_invoice_lines','_field_job_prices');`);
  const readyAfter = (J) => call(ADMIN, `public.field_job_billing_ready('${J.job}'::uuid)`, 'ready after reverse').reasons.map((r) => r.code).join(',') || '(ready)';
  const rev2 = runReverse();
  same('REV3', 'After the reverse a quantity is still saved through 2.5\'s own function', 'ok 1',
    `${code(rpc(ADMIN, decideExpr(B14.J, B14.product, 'actual', usageLine(B14.J, B14.product).state, `after-${nid()}`)))} ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE job_id='${B14.J.job}';`)}`);
  same('REV2', 'Reverse names how many products have a $0 from before the preview and a later office price, because that old $0 counts again', 'warned about 1',
    `warned about ${rev.stderr.match(/FIELD_BILLING_REVERSE: (\d+) product/)?.[1] ?? 'none'}`);
  same('REV', 'Reverse: runs once, keeps every pick, 2.5\'s ready check works again and asks about the $0 product',
    `0, 0 functions left, ${kept} picks kept | S1 (ready), $0 ZERO_PRICE | again refused`,
    `${rev.status}${rev.status ? ` ${(rev.stderr.match(/ERROR[^\n]*/) ?? [''])[0].slice(0, 160)}` : ''}, ${left} functions left, ${val('SELECT count(*) FROM public.field_job_billing_choices;')} picks kept | S1 ${readyAfter(J1)}, $0 ${readyAfter(J17f)} | again ${rev2.stderr.includes('not applied here') ? 'refused' : 'RAN'}`);

  // ---------------------------------------------------------------------------------------------------------------
  // Race helpers (two real sessions).
  // ---------------------------------------------------------------------------------------------------------------
  function startSql(uid, statement, name, holdMs) {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (x) => { stdout += x; }); child.stderr.on('data', (x) => { stderr += x; });
    child.stdin.end(`BEGIN;
      SELECT set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true);
      SELECT set_config('request.jwt.claim.sub','${uid}',true);
      SELECT set_config('application_name',${q(name)},true);
      DO $race$ DECLARE r jsonb; BEGIN SET LOCAL ROLE authenticated;
        ${statement}
        RESET ROLE; RAISE NOTICE 'RACE_RESULT|ok|%',COALESCE(r::text,'<null>');
      EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RACE_RESULT|error|%',SQLERRM; END $race$;
      ${holdMs ? `SELECT pg_sleep(${holdMs / 1000});` : ''}
      COMMIT;`);
    return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (exit) => resolve({ code: exit, stdout, stderr })); });
  }
  async function waitFor(name, predicate, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    do {
      if (val(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name=${q(name)} AND state='active' AND ${predicate});`) === 't') return true;
      await new Promise((resolve) => { setTimeout(resolve, 15); });
    } while (Date.now() < deadline);
    return false;
  }
  async function raceInOrder(first, firstUid, second, secondUid, name) {
    const a = startSql(firstUid, first, `fbill-${name}-1`, 8000);
    assert.ok(await waitFor(`fbill-${name}-1`, "wait_event='PgSleep'"), `${name}: the first call did not reach its hold`);
    const b = startSql(secondUid, second, `fbill-${name}-2`, 0);
    const waited = await waitFor(`fbill-${name}-2`, "wait_event_type='Lock'");
    return { results: await Promise.all([a, b]), waited };
  }
}
