/**
 * The farms, the fields and the jobs of the owner lock proofs, worked through the real functions: made, saved from the page, sold,
 * started, sprayed, closed and billed (run through those files, never alone). `x`: what field-billing-preview-proof-cases.mjs gives.
 */
import assert from 'node:assert/strict';

export function ownerLockWorld(x, { H, say }) {
  const { psql, docker, NAME } = H;
  const runSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });
  const { same, call, rpc, val, asFixture, nid, q, mkProduct, tank, revision, preview, codes, choose, attemptAnon, raceInOrder, V, ADMIN, REP, APP, P1: SMITH, P2: JONES, P3: WEST } = x;
  const EAST = nid(); const DAY = '2026-11-17';
  asFixture(`UPDATE public.customers SET farm_name='Smith', email='smith@example.invalid' WHERE id='${SMITH}';
    UPDATE public.customers SET farm_name='Jones', email='jones@example.invalid' WHERE id='${JONES}';
    UPDATE public.customers SET farm_name='West', email='west@example.invalid' WHERE id='${WEST}';
    INSERT INTO public.customers(id,farm_name,email,is_active,assigned_tier) VALUES ('${EAST}','East','east@example.invalid',true,1);
    UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';`);
  const FARMS = { [SMITH]: 'Smith', [JONES]: 'Jones', [WEST]: 'West', [EAST]: 'East' };
  const names = (ids) => [...new Set(ids)].map((c) => FARMS[c] ?? 'UNKNOWN').sort().join('+') || 'nobody';
  const refusal = (raw) => raw.replace(/^[^|]*\|/, '').match(/^[A-Z_]+/)?.[0] ?? raw;

  // --- Making and working jobs, through the real functions ------------------------------------------------------------------
  // At every level what the jobs themselves say, $10: these cases are about who pays. Each farm's own price has cases of its own (M1 to M7).
  const PRODUCT = mkProduct({ price: 10 });
  const batchSwitch = (on) => psql(`UPDATE public.app_settings SET setting_value='${on}' WHERE setting_key='field_batch_stock_enabled';`);
  let no = 0;
  function field(owner, split = null, acres = 20) {
    const f = nid(); const v = nid();
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${f}','${owner}','[OL] Field ${f.slice(-4)}',${acres},true,'IA');
      ${split ? `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',1,'2026-01-01');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
        ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};` : ''}`);
    if (split) psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`);
    return f;
  }
  /** A split added in Field Setup to a field that has none, from a day on. */
  function addSplit(f, split, from) {
    const v = nid();
    asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',1,${from}); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
      ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};`);
    psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`);
  }
  /** Smith's scheduled job with nothing saved about who pays, as a job made from a quote has it. Written directly: no quote is made here. */
  function quoted(kind, fields, product = PRODUCT) {
    const job = nid(); const line = nid(); no += 1;
    batchSwitch(kind === 'tank');
    psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,created_by,total_acres,carrier_rate_gpa,season) VALUES ('${job}','OL-${no}','${SMITH}','${DAY}','scheduled','${APP}','${V}','${ADMIN}',${fields.length * 20},10,public.compute_season('${DAY}'));
      ${fields.map((f, i) => `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${f}',20,${i});`).join('')}
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse,customer_supplied) VALUES ('${line}','${job}','${product}',${fields.length * 20},'gal',1,'gal',500,1000,0,'Main Warehouse',false);`);
    batchSwitch(true);
    assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), kind === 'tank' ? 'batch' : 'at_completion');
    return { job, kind, fields, lines: [line], product };
  }
  const rows = (job, table, cols) => JSON.parse(val(`SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT ${cols} FROM public.${table} WHERE job_id='${job}' ORDER BY id) x;`));
  /** What the page's own read says the job takes for each field, as "field farm"; or why it does not say. */
  const askPage = (J, uid = ADMIN) => { const raw = rpc(uid, `public.get_job_page_payers('${J.job}'::uuid)`, { commit: false }); return raw.startsWith('ok|') ? JSON.parse(raw.slice(3).replace('<null>', 'null')) : refusal(raw); };
  /**
   * The rows the page has when it opens the job with these fields on it (fetchJobDetailShares and readFieldPayers): the saved splits, but
   * on a planned job not one farm for a whole field; for the rest Field Setup's split, else the owner, on a started job the locked one.
   */
  function pageShows(J, fields = J.fields) {
    const kept = rows(J.job, 'job_field_shares', 'field_id,customer_id,split_pct,is_primary'); const now = status(J); const answer = askPage(J);
    assert.equal(answer.started, now !== 'scheduled'); const farm = Object.fromEntries(answer.fields.map((x2) => [x2.field_id, x2.customer_id]));
    return fields.flatMap((f) => {
      const own = kept.filter((s) => s.field_id === f);
      const oneFarm = now === 'scheduled' && own.length === 1 && Math.round(Number(own[0].split_pct) * 100) === 10000;
      if ((own.length && !oneFarm) || !['scheduled', 'in_progress'].includes(now)) return own;
      const setup = JSON.parse(val(`SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id',field_id,'customer_id',customer_id,'split_pct',split_pct,'is_primary',is_primary)),'[]') FROM public.field_billing_defaults WHERE field_id='${f}';`));
      return setup.length ? setup : [{ field_id: f, customer_id: (now === 'in_progress' && farm[f]) || val(`SELECT customer_id FROM public.fields WHERE id='${f}';`), split_pct: 100, is_primary: true }];
    });
  }
  /** The job page's save: the job as it is stored, with the splits the page shows, or those given, and, when asked, other fields. */
  function pageSave(J, shares = null, fields = J.fields, loaded = null) {
    const j = JSON.parse(val(`SELECT to_jsonb(j) FROM public.jobs j WHERE id='${J.job}';`)); const batch = J.kind === 'tank';
    const payload = { customer_id: j.customer_id, job_date: j.job_date, applicator_id: j.applicator_id, vehicle_id: j.vehicle_id, total_acres: fields.length * 20,
      total_cost_cents: j.total_cost_cents, total_price_cents: j.total_price_cents, field_shares: shares ?? pageShows(J, fields), ...(batch ? { chemicals_source_aware: true } : {}) };
    const lines = rows(J.job, 'job_chemicals', `id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,warehouse,customer_supplied,sort_order${batch ? ',source_vendor_id' : ''}`).map((l) => ({ ...l, quantity: fields.length * 20 }));
    J.sent = `public.save_job('${J.job}'::uuid,${q(JSON.stringify(payload))}::jsonb||jsonb_build_object('expected_version',${loaded ? `${q(loaded)}::jsonb` : `public.job_edit_version('${J.job}'::uuid)`}),
      ${q(JSON.stringify(fields.map((f, i) => ({ field_id: f, acres_to_treat: 20, sort_order: i }))))}::jsonb,${q(JSON.stringify(lines))}::jsonb,'${ADMIN}'::uuid,'save-${nid()}')`;
    call(ADMIN, J.sent, 'save');
    J.fields = fields;
    return J;
  }
  const whole = (J, customer, i = 0) => ({ field_id: J.fields[i], customer_id: customer, split_pct: 100, is_primary: true });
  /** Saved from the page, which fills in the owner at 100% where nothing is set. */
  const saved = (kind, fields) => { const J = quoted(kind, fields); return pageSave(J, J.fields.map((f, i) => whole(J, val(`SELECT customer_id FROM public.fields WHERE id='${f}';`), i))); };
  const sell = (f, to, actor = ADMIN) => { const r = rpc(actor, `to_jsonb(public._ol_sell('${f}','${to}'))`); assert.ok(r.startsWith('ok|'), r); };
  // An owner change as the signed-in office person makes it, under their own rights and every rule on the table.
  psql(`CREATE FUNCTION public._ol_sell(f uuid, c uuid, acres numeric DEFAULT NULL) RETURNS text LANGUAGE sql AS $$ UPDATE public.fields SET customer_id=c, total_acres=COALESCE(acres,total_acres) WHERE id=f RETURNING 'sold' $$; GRANT EXECUTE ON FUNCTION public._ol_sell(uuid,uuid,numeric) TO authenticated;`);
  const version = (record) => `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')`;
  /** A tank with just what these acres take, so the bill has nothing left over to ask about. */
  const mix = (J, acres) => { J.load = tank(J, [{ product: J.product, amount: acres, line: J.lines[0] }], { acres }); J.unsprayed = acres; };
  let minute = 360;
  function entry(J, f, acres, { left = null, by = ADMIN, edit = null } = {}) {
    if (acres > 0) { if (!(J.unsprayed >= acres)) mix(J, acres); J.unsprayed -= acres; }
    const r = acres > 0 ? revision(J.load) : null; minute += 1;
    const start = `${DAY}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00-06:00`;
    const body = { applicator_id: APP, vehicle_id: V, start_at: start, end_at: start, field_id: f, extra_field_note: f === null ? 'the corner by the creek' : null, applied_acres: acres, notes: null, crew_member_ids: [], acres_left: left,
      resume_note: null, rup_values: [], start_weather: null, end_weather: null, segments: acres > 0 ? [{ load_id: J.load, sprayed_revision_id: r, observed_revision_id: r, applied_acres: acres }] : [] };
    return call(by, `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${edit ? `'${edit}'::uuid,${version(edit)},NULL` : 'NULL,NULL,NULL'},'entry-${nid()}')`, 'entry').record_id;
  }
  const done = (J, on) => call(ADMIN, `public.set_field_job_done('${J.job}'::uuid,${on},'done-${nid()}')`, 'done');
  const startExpr = (J, actor = ADMIN) => `public.start_job('${J.job}'::uuid,'${actor}'::uuid,'start-${nid()}')`;
  const START = {
    'Start button': (J) => call(ADMIN, startExpr(J), 'start'),
    load: (J) => mix(J, J.fields.length * 20),
    pass: (J) => entry(J, J.fields[0], 0, { left: 20 }),
    'Job done': (J) => { done(J, true); done(J, false); },
  };
  const status = (J) => val(`SELECT status FROM public.jobs WHERE id='${J.job}';`);

  // --- Who is billed and told -----------------------------------------------------------------------------------------------
  const farmsOf = (raw) => (raw.startsWith('ok|') ? names(JSON.parse(raw.slice(3)).farms.map((f) => f.customer_id)) : refusal(raw));
  const before = (J) => farmsOf(rpc(ADMIN, `public.preview_job_pre_notice('${J.job}'::uuid)`, { commit: false }));
  const after = (J) => farmsOf(rpc(ADMIN, `public.preview_job_post_notice('${J.job}'::uuid)`, { commit: false }));
  const proof = (J, f = J.fields[0]) => names(Object.keys(FARMS).filter((c) => call(ADMIN, `public.get_job_proof_data('${J.job}'::uuid,'${c}'::uuid)`, 'proof').fields.some((x2) => x2.field_id === f && Number(x2.acres) > 0)));
  const invoices = (J) => val(`SELECT COALESCE(string_agg(c.farm_name||' '||i.total_amount_cents,'+' ORDER BY c.farm_name),'nobody') FROM public.invoices i JOIN public.customers c ON c.id=i.customer_id WHERE i.job_id='${J.job}' AND i.deleted_at IS NULL AND i.status<>'cancelled';`);
  /** Sprays what is planned and closes the job. */
  function finish(J, acres = J.fields.map((f) => [f, 20])) {
    if (J.kind === 'tank') {
      acres.forEach(([f, a]) => entry(J, f, a));
      J.fields.filter((f) => !acres.some(([g]) => g === f)).forEach((f) => call(ADMIN, `public.close_field_remaining_acres('${J.job}'::uuid,'${f}'::uuid,20,'too wet','rest-${nid()}')`, 'rest'));
      call(ADMIN, `public.close_field_job('${J.job}'::uuid,'close-${nid()}')`, 'close');
    } else {
      call(ADMIN, `public.complete_job('${J.job}'::uuid,${q(JSON.stringify({ sprayed_on: DAY, field_acres: J.fields.map((f) => ({ field_id: f, acres_applied: 20 })) }))}::jsonb,'${ADMIN}'::uuid,'done-${nid()}')`, 'complete');
    }
    return J;
  }
  // A tank job's invoices come with their own migration. Until then its bill is read from the billing preview, which has the same farms and cents.
  const BILLS = val("SELECT to_regprocedure('public.invoice_field_job(uuid,text,text,text)') IS NOT NULL;") === 't';
  if (!BILLS) say('NOTE tank bills are read from the billing preview, and a tank job billed before the apply is not run: this database has no invoice_field_job yet');
  /** The bill itself, through the button of that kind of job: farm and cents. */
  function bill(J) {
    if (J.kind === 'tank' && !BILLS) {
      const p = preview(J);
      return p.ready ? p.payers.filter((y) => y.total_cents > 0).map((y) => `${names([y.customer_id])} ${y.total_cents}`).sort().join('+') || 'nobody' : codes(p);
    }
    const raw = rpc(ADMIN, J.kind === 'tank' ? `public.invoice_field_job('${J.job}'::uuid,'${preview(J).state}',NULL,'bill-${nid()}')` : `public.transfer_job_to_invoice('${J.job}'::uuid,'${ADMIN}'::uuid,'bill-${nid()}')`);
    return raw.startsWith('ok|') ? invoices(J) : J.kind === 'tank' ? codes(preview(J)) : refusal(raw);
  }
  /** The office's answer when the amount used is not the amount planned: bill what was used, or what was planned. */
  const amount = (J, choice) => { const line = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage').products.find((p) => p.product_id === PRODUCT);
    call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${PRODUCT}'::uuid,'${choice}',${q(line.state)},NULL,NULL,'amount-${nid()}')`, 'amount'); };
  const shares = (J, i = 0) => val(`SELECT COALESCE(string_agg(c.farm_name||' '||trim_scale(s.split_pct),'+' ORDER BY c.farm_name),'none') FROM public.job_field_shares s JOIN public.customers c ON c.id=s.customer_id WHERE s.job_id='${J.job}' AND s.field_id='${J.fields[i]}';`);
  const lock = (J, f = J.fields[0]) => val(`SELECT COALESCE((SELECT c.farm_name FROM public.job_field_owners o JOIN public.customers c ON c.id=o.owner_id WHERE o.job_id='${J.job}' AND o.field_id='${f}'),'none');`);

  /** Made once the jobs are there: every reader's answer for every job, every function with its grants, and the rows of the tables a job touches. */
  function readers() {
    // What each reader answers for each job: who is told before and after, the bill, who it is billed to, and each farm's proof.
    psql(`CREATE FUNCTION public._ol_answers() RETURNS TABLE(job uuid, what text, said text) LANGUAGE plpgsql AS $$
      DECLARE x uuid; BEGIN
        FOR x IN SELECT j.id FROM public.jobs j LOOP FOREACH what IN ARRAY ARRAY['before','after','bill','billed to','stored under','split billing','proof'] LOOP
          job := x;
          BEGIN
            said := CASE what WHEN 'before' THEN public.preview_job_pre_notice(x)::text WHEN 'after' THEN public.preview_job_post_notice(x)::text WHEN 'bill' THEN public.preview_field_job_invoices(x)::text
              WHEN 'billed to' THEN (SELECT string_agg(b::text,',' ORDER BY b::text) FROM public.get_job_billed_customers(x) b)
              WHEN 'stored under' THEN (SELECT string_agg(COALESCE(public._field_work_extra_payer(x,k.field_id,'${DAY}')::text,'-')||public._field_work_extra_eligible(x,k.field_id,'${DAY}'),',' ORDER BY k.field_id) FROM public.job_fields k WHERE k.job_id=x)
              WHEN 'split billing' THEN (SELECT string_agg(k.field_id||public.resolve_line_split_vector(ARRAY[k.field_id],x,jsonb_build_object(k.field_id::text,20))::text,',' ORDER BY k.field_id) FROM public.job_fields k WHERE k.job_id=x)
              ELSE (SELECT string_agg(c.farm_name||(public.get_job_proof_data(x,c.id)->'fields')::text,',' ORDER BY c.id) FROM public.customers c WHERE c.id IN ('${SMITH}','${JONES}','${WEST}','${EAST}')) END;
          EXCEPTION WHEN OTHERS THEN said := SQLERRM; END;
          RETURN NEXT; END LOOP; END LOOP; END $$;`);
    const answers = () => {
      const r = runSql(`BEGIN; ${H.claims(ADMIN)}
        SELECT 'ANSWERS'||COALESCE(jsonb_object_agg(a.job||' '||a.what, md5(COALESCE(a.said,'-')))::text,'{}') FROM public._ol_answers() a; COMMIT;`);
      assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.match(/ANSWERS(\{.*\})/)[1]);
    };
    const state = () => val(`SELECT md5(string_agg(p.oid::regprocedure||md5(replace(p.prosrc,chr(13),''))||coalesce(p.proacl::text,'-')||p.provolatile::text||p.prosecdef||p.proconfig::text||coalesce(obj_description(p.oid,'pg_proc'),'-'),'|' ORDER BY p.oid::regprocedure::text))
      ||' '||(SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname NOT LIKE '\\_ol\\_%';`);
    const TABLES = ['jobs', 'job_fields', 'job_field_shares', 'job_applied_records', 'job_applied_record_fields', 'fields', 'field_billing_defaults', 'invoices', 'invoice_items', 'job_notifications', 'activity_feed', 'inventory'];
    const data = () => val(`SELECT md5(concat_ws('|',${TABLES.map((t) => `(SELECT md5(coalesce(string_agg(md5(t::text),'' ORDER BY md5(t::text)),'')) FROM public.${t} t)`).join(',')}));`);
    return { answers, state, data };
  }

  return { same, call, rpc, val, asFixture, nid, q, mkProduct, tank, revision, preview, codes, choose, attemptAnon, raceInOrder, V, ADMIN, REP, APP, SMITH, JONES, WEST, EAST, DAY, FARMS, names, refusal, PRODUCT, batchSwitch, field, addSplit, quoted, rows, askPage, pageShows, pageSave, whole, saved, sell, version, mix, entry, done, startExpr, START, status, farmsOf, before, after, proof, invoices, finish, BILLS, bill, amount, shares, lock, readers, runSql };
}
