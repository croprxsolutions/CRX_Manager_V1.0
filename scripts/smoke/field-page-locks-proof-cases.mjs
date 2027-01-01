/**
 * Cases for prove-field-page-locks-real-schema.mjs (run through that file, never alone).
 * Every fixture is invented. The rules are in docs/plans/2026-12-29-page-off-means-off-CONTRACT.md.
 * Each probe signs one person in with one page list, runs one save as the API role, and rolls everything back, so the same
 * rows serve every probe before the migration, after it and after its undo.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

function checkout(dir) {
  const git = (...a) => { const x = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); return x.status === 0 ? x.stdout.trim() : null; };
  const [head, changes] = [git('rev-parse', 'HEAD'), git('status', '--porcelain')];
  if (!head || changes === null) return 'commit=UNKNOWN (git did not answer)';
  return `commit=${head}${changes ? ' WITH UNCOMMITTED CHANGES' : ' clean'}`;
}

export async function prove({ H, say, CASES, CANDIDATE }) {
  const { attempt, applyAsOneMessage, docker, id, NAME, psql, ROOT, scalar: val, USERS } = H;
  const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
  const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
  const smoke = (name) => path.join(ROOT, 'scripts', 'smoke', name);
  const asFixture = (sql) => psql(`BEGIN; SET LOCAL session_replication_role=replica; ${sql} COMMIT;`);
  const container = (input) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input, allowFailure: true });
  const undo = () => container(lf(smoke('field-page-locks-reverse.sql')));
  const { admin: ADMIN, rep: REP, applicator: APP, driver: DRIVER } = USERS;
  let seq = 0x7000;
  const nid = () => id((seq++).toString(16));
  function same(name, expected, observed) {
    const pass = expected === observed;
    CASES.push({ name, expected, observed, pass });
    say(`CASE ${String(CASES.length).padStart(3)} ${pass ? 'PASS' : 'FAIL'} | ${name} | ${pass ? observed : `expected=${expected} | observed=${observed}`}`);
  }
  say(`CHECKOUT ${checkout(ROOT)}`);

  // --- Rows ----------------------------------------------------------------------------------------------------------
  const IDLE_REP = nid(); const IDLE_ADMIN = nid(); const OFFICE = nid(); const OTHER_APP = nid();
  const CUST = nid(); const FIELD = nid(); const PRODUCT = nid(); const RECORD = nid();
  const AHEAD = nid(); const DONE = nid(); const UNSPRAYED = nid(); const DELIVERY = nid();
  const TAG = nid(); const TAG2 = nid(); const SHEET_A = nid(); const SHEET_B = nid(); const MINE = nid(); const THEIRS = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${IDLE_REP}','pl-idle-rep@example.invalid','{"full_name":"[PL] Idle Rep","role":"sales_rep"}'::jsonb),
      ('${IDLE_ADMIN}','pl-idle-admin@example.invalid','{"full_name":"[PL] Idle Admin","role":"admin"}'::jsonb),
      ('${OFFICE}','pl-office@example.invalid','{"full_name":"[PL] Office","role":"office"}'::jsonb),
      ('${OTHER_APP}','pl-other-app@example.invalid','{"full_name":"[PL] Other Applicator","role":"applicator"}'::jsonb);`);
  asFixture(`UPDATE public.profiles SET is_active=false WHERE id IN ('${IDLE_REP}','${IDLE_ADMIN}');
    UPDATE public.profiles SET role='office' WHERE id='${OFFICE}';
    INSERT INTO public.customers(id,farm_name,email,is_active,assigned_tier) VALUES ('${CUST}','[PL] Grower','pl-grower@example.invalid',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${FIELD}','${CUST}','[PL] Field',10,true,'IA');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit) VALUES ('${PRODUCT}','[PL] Product','liquid','Gal','Gal');
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,total_acres,created_by,season) VALUES
      ('${AHEAD}','PL-001','${CUST}',current_date,'scheduled','${APP}',10,'${ADMIN}',2027),
      ('${DONE}','PL-002','${CUST}',current_date,'completed','${APP}',10,'${ADMIN}',2027),
      ('${UNSPRAYED}','PL-003','${CUST}',current_date,'completed','${APP}',10,'${ADMIN}',2027);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${AHEAD}','${FIELD}',10,0),('${UNSPRAYED}','${FIELD}',10,0);
    INSERT INTO public.application_records(id,record_number,source_type,source_id,customer_id,application_date,product_data,created_by) VALUES
      ('${RECORD}','PL-REC-1','blend_ticket',gen_random_uuid(),'${CUST}',current_date,jsonb_build_array(jsonb_build_object('product_id','${PRODUCT}')),'${ADMIN}');
    INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,assigned_driver,created_by) VALUES ('${DELIVERY}','PL-DEL-1',gen_random_uuid(),'${CUST}','${DRIVER}','${ADMIN}');
    INSERT INTO public.job_tags(id,name) VALUES ('${TAG}','[PL] Tag'),('${TAG2}','[PL] Tag two');
    INSERT INTO public.job_tag_assignments(job_id,tag_id) VALUES ('${AHEAD}','${TAG}');
    INSERT INTO public.job_loader_worksheets(id,job_id,capacity_gal,is_selected,created_by) VALUES ('${SHEET_A}','${AHEAD}',1000,true,'${ADMIN}'),('${SHEET_B}','${AHEAD}',500,false,'${ADMIN}');
    INSERT INTO public.job_attachments(id,job_id,storage_path,file_name,uploaded_by) VALUES
      ('${MINE}','${AHEAD}','${AHEAD}/mine.pdf','mine.pdf','${APP}'),('${THEIRS}','${AHEAD}','${AHEAD}/theirs.pdf','theirs.pdf','${ADMIN}');`);
  // A completed job whose spray record lists its field at 0 acres: nobody to tell (20270504130000).
  asFixture(`WITH r AS (INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,application_date,product_data,created_by)
      VALUES ('PL-REC-0','job','${UNSPRAYED}','${CUST}',current_date,'[]'::jsonb,'${ADMIN}') RETURNING id)
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres) SELECT id,'${FIELD}',0 FROM r;`);
  // What the platform gives file storage; the build has only the table. Then live's own photo rules (applied 2026-10-15), which the
  // older build skips because their file pins live's buckets.
  const photoRules = lf(path.join(ROOT, 'supabase', 'migrations', '20261015230000_staff_photo_storage_access.sql'));
  const cut = photoRules.slice(photoRules.indexOf('-- delivery-photos ---'), photoRules.indexOf('-- team_note_attachments rows:'));
  assert.ok(cut.includes('staff_photos_delivery_select') && cut.includes('Users can delete own team note attachments'), 'the photo rules were not found in their migration');
  // A newer test database already holds them (#4500): all or none, never a mix.
  const names = [...cut.matchAll(/CREATE POLICY\s+("[^"]+"|\w+)/g)].map((m) => m[1].replaceAll('"', ''));
  const rulesHeld = Number(val(`SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname IN (${names.map((n) => `'${n}'`).join(',')});`));
  assert.ok(names.length > 0 && [0, names.length].includes(rulesHeld), `the test database holds ${rulesHeld} of the ${names.length} photo rules`);
  say(`PHOTO_RULES ${names.length}, ${rulesHeld ? 'already in the test database' : 'added here'}`);
  const BUCKETS = ['delivery-photos', 'receiving-photos', 'team-note-attachments', 'document-uploads', 'blend-ticket-images', 'delivery-signatures', 'supplier-price-evidence', 'customer-documents'];
  // A path each bucket's own rules accept for this person.
  const inBucket = (bucket, who, name) => (bucket === 'delivery-signatures' ? `signatures/${DELIVERY}/${`${who}${name}`.replace(/[^0-9a-f]/g, '').padStart(32, '0').slice(-32)}.png`
    : ['document-uploads', 'supplier-price-evidence'].includes(bucket) ? `${who}/${name}.jpg`
      : bucket === 'customer-documents' ? `${CUST}/${name}-${who}.pdf`
        : `kept/${bucket === 'team-note-attachments' ? who : DELIVERY}/${name}-${who}.jpg`);
  psql('GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role; GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated, service_role;', { user: 'supabase_admin' });
  const photo = container(`${rulesHeld ? '' : cut}
    INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('job-attachments','${AHEAD}/mine.pdf','${APP}'),('job-attachments','${AHEAD}/theirs.pdf','${ADMIN}'),
    ${BUCKETS.flatMap((b) => [ADMIN, REP, APP, DRIVER].map((u) => `('${b}','${inBucket(b, u, 'a')}','${u}')`)).join(',')};`);
  assert.equal(photo.status, 0, `storage fixtures failed: ${photo.stderr.slice(0, 600)}`);

  // --- One signed-in save ----------------------------------------------------------------------------------------------
  const TABLES = ['public.job_tags', 'public.job_tag_assignments', 'public.job_loader_worksheets', 'public.job_loader_worksheet_weights', 'public.job_attachments',
    'public.job_notifications', 'public.application_record_lots', 'public.idempotency_keys', 'public.activity_feed', 'storage.objects'];
  const snapshot = (into) => `SELECT md5(${TABLES.map((t) => `coalesce((SELECT string_agg(md5(x::text),'' ORDER BY md5(x::text)) FROM ${t} x),'')`).join("||'|'||")}) INTO ${into};`;
  const list = (pages) => (pages === null ? 'NULL' : `ARRAY[${pages.map((p) => `'${p}'`).join(',')}]::text[]`);
  const pagesOff = (who, pages) => `SET LOCAL session_replication_role=replica;
    UPDATE public.profiles SET denied_pages=${list(pages)} WHERE id='${who}'; SET LOCAL session_replication_role=origin;`;
  /** Signed in, or one of the API's other two roles, whose claims name nobody. */
  const as = (role) => `${role === 'authenticated' ? '' : `PERFORM set_config('request.jwt.claims', '{"role":"${role}"}', true);`} SET LOCAL ROLE ${role};`;
  /** "saved N" (rows) or "refused: why", and whether anything stored changed. */
  function save(who, pages, statement, { before = '', role = 'authenticated' } = {}) {
    const raw = attempt(who, `${before}${pagesOff(who, pages)} ${snapshot('f0')}
      BEGIN ${as(role)} ${statement}; GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE; t := 'saved ' || n;
      EXCEPTION WHEN OTHERS THEN t := 'refused: ' || SQLERRM; END;
      ${snapshot('f1')} v := t || CASE WHEN f0 = f1 THEN ', nothing changed' ELSE ', stored' END;`);
    assert.ok(raw.startsWith('ok|'), raw);
    return raw.slice(3).replace(/violates row-level security policy.*?(, (nothing|stored))/, 'violates row-level security$1');
  }
  const OK = (n = 1) => `saved ${n}, stored`;
  const OFF = (pages) => `refused: PAGE_ACCESS_DENIED: ${pages}, nothing changed`;
  const key = (name) => `'pl-${name}-${CASES.length}'`;

  // --- What each item saves --------------------------------------------------------------------------------------------
  const ITEMS = {
    'tag: create': "INSERT INTO public.job_tags(name) VALUES ('[PL] New')",
    'tag: rename': `UPDATE public.job_tags SET name='[PL] Renamed' WHERE id='${TAG}'`,
    'tag: delete': `DELETE FROM public.job_tags WHERE id='${TAG2}'`,
    'tag on a job: add': `INSERT INTO public.job_tag_assignments(job_id,tag_id) VALUES ('${AHEAD}','${TAG2}') ON CONFLICT DO NOTHING`,
    'tag on a job: remove': `DELETE FROM public.job_tag_assignments WHERE job_id='${AHEAD}' AND tag_id='${TAG}'`,
    'worksheet: add': `INSERT INTO public.job_loader_worksheets(job_id,capacity_gal) VALUES ('${AHEAD}',750)`,
    'worksheet: change': `UPDATE public.job_loader_worksheets SET capacity_gal=900 WHERE id='${SHEET_A}'`,
    'worksheet: delete': `DELETE FROM public.job_loader_worksheets WHERE id='${SHEET_B}'`,
    // The first of the screen's two requests. The second, and what is left when the page goes off between them, is in HALVES.
    'worksheet: select, first request (clear the old one)': `UPDATE public.job_loader_worksheets SET is_selected=false WHERE job_id='${AHEAD}' AND id<>'${SHEET_B}'`,
  };
  const attach = (who, own) => ({
    'attachment: upload, the file': `INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('job-attachments','${AHEAD}/new.pdf','${who}')`,
    'attachment: upload, the row': `INSERT INTO public.job_attachments(job_id,storage_path,file_name,uploaded_by) VALUES ('${AHEAD}','${AHEAD}/new.pdf','new.pdf','${who}')`,
    'attachment: delete, the file': `DELETE FROM storage.objects WHERE bucket_id='job-attachments' AND name='${AHEAD}/${own}.pdf'`,
    'attachment: delete, the row': `DELETE FROM public.job_attachments WHERE storage_path='${AHEAD}/${own}.pdf'`,
  });
  const lotsRun = (who, k) => `PERFORM public.set_application_record_lots('${RECORD}','[{"product_id":"${PRODUCT}","lot_number":"PL-1"}]'::jsonb,'${who}','{}'::jsonb,${k},t2)`;
  // The version is what the editor read when it opened; its reader is not callable by the API role, so read it as the owner first.
  const version = `t2 := public._application_record_lots_version('${RECORD}');`;
  const pre = (k) => `PERFORM public.record_job_pre_notifications('${AHEAD}','Soon','We plan to spray',NULL,${k})`;
  const post = (k, job = DONE) => `PERFORM public.record_job_post_notifications('${job}','Done','We sprayed',NULL,${k})`;
  // A notice recorded by an admin, waiting to be marked sent.
  const waiting = (kind) => `u := gen_random_uuid(); INSERT INTO public.job_notifications(id,job_id,notification_type,customer_id,recipient_email,status) VALUES (u,'${kind === 'pre' ? AHEAD : DONE}','${kind}','${CUST}','pl-grower@example.invalid','failed');`;
  const confirm = (k) => `PERFORM public.confirm_job_notification_sent(u,'Sent','Sent text',NULL,${k})`;
  const JOBS = ['jobs']; const ALL = ['jobs', 'application-records', 'field-invoices'];

  // --- Saves the screens send as two requests --------------------------------------------------------------------------------
  // [who, first request, second request, what is stored then, stored when both saved, stored when the page went off in between,
  // the screen's clean-up after a refused second request]. The state left behind is stated here, not hidden.
  const files = (name) => `(SELECT count(*) FROM storage.objects WHERE name='${AHEAD}/${name}.pdf') || ' file, ' || (SELECT count(*) FROM public.job_attachments WHERE storage_path='${AHEAD}/${name}.pdf') || ' row'`;
  const HALVES = {
    'selecting a worksheet: rep': [REP, ITEMS['worksheet: select, first request (clear the old one)'], `UPDATE public.job_loader_worksheets SET is_selected=true WHERE id='${SHEET_B}'`,
      `(SELECT string_agg(CASE id WHEN '${SHEET_A}' THEN 'old' ELSE 'new' END || CASE WHEN is_selected THEN ' selected' ELSE ' not selected' END, ', ' ORDER BY capacity_gal DESC) FROM public.job_loader_worksheets)`,
      'old not selected, new selected', 'old not selected, new not selected'],
    ...Object.fromEntries([['rep', REP, 'theirs'], ['assigned applicator', APP, 'mine']].flatMap(([label, who, own]) => {
      const a = attach(who, own);
      return [
        [`uploading an attachment: ${label}`, [who, a['attachment: upload, the file'], a['attachment: upload, the row'], files('new'), '1 file, 1 row', '1 file, 0 row',
          `DELETE FROM storage.objects WHERE bucket_id='job-attachments' AND name='${AHEAD}/new.pdf'`]],
        [`deleting an attachment: ${label}`, [who, a['attachment: delete, the file'], a['attachment: delete, the row'], files(own), '0 file, 0 row', '0 file, 1 row']],
      ];
    })),
    'the bulk tag window, one added and one removed: rep': [REP, ITEMS['tag on a job: add'], ITEMS['tag on a job: remove'],
      `(SELECT string_agg(t.name, ', ' ORDER BY t.name) FROM public.job_tag_assignments a JOIN public.job_tags t ON t.id=a.tag_id WHERE a.job_id='${AHEAD}')`,
      '[PL] Tag two', '[PL] Tag, [PL] Tag two'],
    'recording a notice, then marking it sent: rep': [REP, pre("'pl-half-pre'"),
      `PERFORM public.confirm_job_notification_sent((SELECT id FROM public.job_notifications WHERE job_id='${AHEAD}'),'Sent','Sent text',NULL,'pl-half-sent')`,
      `(SELECT 'notice marked ' || status::text FROM public.job_notifications WHERE job_id='${AHEAD}')`, 'notice marked sent', 'notice marked failed'],
  };
  /** Both requests in one go, with the person's page list set to `between` after the first one was saved. */
  function twoRequests([who, first, second, state, , , cleanUp], between) {
    const request = (sql, into) => `BEGIN SET LOCAL ROLE authenticated; ${sql}; GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE; ${into} := 'saved ' || n;
      EXCEPTION WHEN OTHERS THEN ${into} := 'refused: ' || SQLERRM; END;`;
    const raw = attempt(who, `${pagesOff(who, [])} ${request(first, 't')} ${pagesOff(who, between)} ${request(second, 't2')}
      ${cleanUp ? `IF t2 LIKE 'refused%' THEN ${request(cleanUp, 'f0')} t2 := t2 || ', clean-up ' || f0; END IF;` : ''}
      v := t || ' | ' || t2 || ' | ' || ${state};`);
    assert.ok(raw.startsWith('ok|'), raw);
    return raw.slice(3);
  }

  // Changing these three in place: no rule lets anyone do it today. A later rule might, so each has its page rule already.
  const IN_PLACE = {
    'a tag link': ['public.job_tag_assignments', `UPDATE public.job_tag_assignments SET tag_id='${TAG2}' WHERE job_id='${AHEAD}'`],
    'an attachment row': ['public.job_attachments', `UPDATE public.job_attachments SET file_name='x' WHERE id='${THEIRS}'`],
    'an attachment file': ['storage.objects', `UPDATE storage.objects SET metadata='{"pl":1}'::jsonb WHERE bucket_id='job-attachments' AND name='${AHEAD}/theirs.pdf'`],
  };
  const opened = (table) => ({ before: `CREATE POLICY pl_opened ON ${table} FOR UPDATE TO authenticated USING (true) WITH CHECK (true);` });

  // --- The matrix, run at three moments ----------------------------------------------------------------------------------
  function matrix(when, on) {
    const refused = (pages) => (on ? OFF(pages) : OK());
    say(`--- ${when}`);
    for (const [name, sql] of Object.entries(ITEMS)) {
      same(`${when}: ${name}: admin, page listed as off`, OK(), save(ADMIN, ALL, sql));
      same(`${when}: ${name}: rep, page on`, OK(), save(REP, [], sql));
      same(`${when}: ${name}: rep, page off`, refused('jobs'), save(REP, JOBS, sql));
    }
    for (const [name, two] of Object.entries(HALVES)) {
      const [, , , , both, half, cleanUp] = two;
      same(`${when}: ${name}, page on throughout`, `saved 1 | saved 1 | ${both}`, twoRequests(two, []));
      same(`${when}: ${name}, page off between the two requests${on ? ' LEAVES IT HALF DONE' : ''}`,
        on ? `saved 1 | refused: PAGE_ACCESS_DENIED: jobs${cleanUp ? ', clean-up saved 0' : ''} | ${half}` : `saved 1 | saved 1 | ${both}`, twoRequests(two, JOBS));
    }
    for (const [who, label, own] of [[ADMIN, 'admin, page listed as off', 'theirs'], [REP, 'rep, page on', 'theirs'], [REP, 'rep, page off', 'theirs'], [APP, 'assigned applicator, page on', 'mine'], [APP, 'assigned applicator, page off', 'mine']]) {
      const off = label.endsWith('page off');
      for (const [name, sql] of Object.entries(attach(who, own))) {
        // Storage answers yes or no: a refused upload is an error, a refused delete removes nothing.
        const no = name.endsWith('the row') ? OFF('jobs') : name.includes('upload') ? 'refused: new row violates row-level security, nothing changed' : 'saved 0, nothing changed';
        same(`${when}: ${name}: ${label}`, off && on ? no : OK(), save(who, label.includes('listed') ? ALL : off ? JOBS : [], sql));
      }
    }
    const theirs = attach(APP, 'theirs');
    same(`${when}: applicator, page on: someone else's attachment stays refused`, 'saved 0, nothing changed', save(APP, [], theirs['attachment: delete, the row']));
    same(`${when}: applicator, page on: someone else's file stays refused`, 'saved 0, nothing changed', save(APP, [], theirs['attachment: delete, the file']));
    const other = attach(OTHER_APP, 'mine');
    same(`${when}: an applicator not on the job stays refused, page on`, 'refused: new row violates row-level security, nothing changed', save(OTHER_APP, [], other['attachment: upload, the row']));
    same(`${when}: applicator, page on: tags stay refused`, 'refused: new row violates row-level security, nothing changed', save(APP, [], ITEMS['tag: create']));
    same(`${when}: office, page on: worksheets stay refused`, 'refused: new row violates row-level security, nothing changed', save(OFFICE, [], ITEMS['worksheet: add']));
    for (const [name, [table, sql]] of Object.entries(IN_PLACE)) {
      for (const [who, label] of [[ADMIN, 'admin'], [REP, 'rep'], [APP, 'assigned applicator']]) {
        same(`${when}: ${name} cannot be changed in place: ${label}, page on`, 'saved 0, nothing changed', save(who, [], sql));
      }
      same(`${when}: ${name} cannot be changed in place: rep, page off`, 'saved 0, nothing changed', save(REP, JOBS, sql));
      const no = table === 'storage.objects' ? 'saved 0, nothing changed' : OFF('jobs');
      same(`${when}: ${name}, if a later rule opened it: admin, page listed as off`, OK(), save(ADMIN, ALL, sql, opened(table)));
      same(`${when}: ${name}, if a later rule opened it: rep, page on`, OK(), save(REP, [], sql, opened(table)));
      same(`${when}: ${name}, if a later rule opened it: rep, page off`, on ? no : OK(), save(REP, JOBS, sql, opened(table)));
    }
    // The other half of that rule: a file from another bucket cannot be moved into this one, and that bucket is left alone.
    const elsewhere = (set) => `UPDATE storage.objects SET ${set} WHERE bucket_id='document-uploads' AND name='${inBucket('document-uploads', REP, 'a')}'`;
    same(`${when}: a file moved into the attachments, if a later rule opened it: rep, page off`, on ? 'refused: new row violates row-level security, nothing changed' : OK(),
      save(REP, JOBS, elsewhere("bucket_id='job-attachments'"), opened('storage.objects')));
    same(`${when}: a file changed in another bucket, if a later rule opened it: rep, page off`, OK(), save(REP, JOBS, elsewhere(`metadata='{"pl":1}'::jsonb`), opened('storage.objects')));

    // Lots: Record Book.
    const lotsCase = (who, pages) => save(who, pages, lotsRun(who, key('lots')), { before: version });
    same(`${when}: lots: admin, page listed as off`, OK(), lotsCase(ADMIN, ALL));
    same(`${when}: lots: rep, page on, Job Schedule off`, OK(), lotsCase(REP, JOBS));
    same(`${when}: lots: rep, page off`, refused('application-records'), lotsCase(REP, ['application-records']));
    same(`${when}: lots: applicator keeps their own refusal, page on`, 'refused: INSUFFICIENT_ROLE: admin or sales role required to set application record lots, nothing changed', lotsCase(APP, []));

    // Notice before spraying, and marking it sent: Job Schedule.
    for (const [name, run, options] of [['notice before: record', (k) => pre(k), {}], ['notice before: mark sent', confirm, { before: waiting('pre') }], ['notice before: mark sent, no key', () => confirm('NULL'), { before: waiting('pre') }]]) {
      same(`${when}: ${name}: admin, page listed as off`, OK(), save(ADMIN, ALL, run(key('pre')), options));
      same(`${when}: ${name}: rep, page on`, OK(), save(REP, ['field-invoices'], run(key('pre')), options));
      same(`${when}: ${name}: rep, page off`, refused('jobs'), save(REP, JOBS, run(key('pre')), options));
    }
    // Notice after spraying: Job Schedule or Field Invoices.
    for (const [name, run, options] of [['notice after: record', (k) => post(k), {}], ['notice after: mark sent', confirm, { before: waiting('post') }]]) {
      same(`${when}: ${name}: admin, both listed as off`, OK(), save(ADMIN, ALL, run(key('post')), options));
      same(`${when}: ${name}: rep, both on`, OK(), save(REP, [], run(key('post')), options));
      same(`${when}: ${name}: rep, Job Schedule off, Field Invoices on`, OK(), save(REP, JOBS, run(key('post')), options));
      same(`${when}: ${name}: rep, Job Schedule on, Field Invoices off`, OK(), save(REP, ['field-invoices'], run(key('post')), options));
      same(`${when}: ${name}: rep, both off`, refused('jobs, field-invoices'), save(REP, ['jobs', 'field-invoices'], run(key('post')), options));
    }
    same(`${when}: notice after: nobody sprayed still means nobody told (20270504130000)`, true, save(REP, [], post(key('none'), UNSPRAYED)).startsWith('refused: NO_RECIPIENTS'));
    same(`${when}: a notice that does not exist is still answered as missing`, true, save(REP, [], `PERFORM public.confirm_job_notification_sent(gen_random_uuid(),NULL,NULL,NULL,${key('gone')})`).startsWith('refused: NOTIFICATION_NOT_FOUND'));

    // Marking a notice sent answers a person without the role the same way whichever notice they name, page on or off.
    const gone = "PERFORM public.confirm_job_notification_sent(gen_random_uuid(),NULL,NULL,NULL,";
    for (const [who, label, pages] of [[APP, 'applicator, Job Schedule off', JOBS], [APP, 'applicator, nothing off', []], [OFFICE, 'office, all off', ALL], [DRIVER, 'driver, Job Schedule off', JOBS], [IDLE_REP, 'inactive rep, Job Schedule off', JOBS]]) {
      for (const [withKey, k] of [['with a key', key('norole')], ['without a key', 'NULL']]) {
        const answers = [save(who, pages, confirm(k), { before: waiting('pre') }), save(who, pages, confirm(k), { before: waiting('post') }), save(who, pages, `${gone}${k})`)];
        same(`${when}: mark sent: ${label}, ${withKey}: before, after and missing notice answered alike`, 'refused: INSUFFICIENT_ROLE: admin or sales_rep required, nothing changed', [...new Set(answers)].join(' / '));
      }
    }
    for (const [withKey, k] of [['with a key', key('actor')], ['without a key', 'NULL']]) {
      same(`${when}: mark sent in someone else's name, page off, ${withKey}`, 'refused: ACTOR_MISMATCH, nothing changed',
        save(REP, JOBS, `PERFORM public.confirm_job_notification_sent(u,NULL,NULL,'${ADMIN}',${k})`, { before: waiting('pre') }));
      same(`${when}: mark sent, nobody signed in, ${withKey}`, 'refused: AUTH_REQUIRED, nothing changed',
        save(REP, JOBS, confirm(k), { before: `${waiting('pre')} PERFORM set_config('request.jwt.claims','{}',true), set_config('request.jwt.claim.sub','',true);` }));
    }

    // A retry with the same key after the page went off.
    const retry = (first, pages, options = {}) => save(REP, pages, first, { before: `${options.before ?? ''}${pagesOff(REP, [])} SET LOCAL ROLE authenticated; ${first}; RESET ROLE;` });
    const replay = 'saved 1, nothing changed';
    same(`${when}: retry of a saved lot entry, page now off`, on ? OFF('application-records') : replay, retry(lotsRun(REP, "'pl-retry-lots'"), ['application-records'], { before: version }));
    same(`${when}: retry of a saved lot entry, page still on`, replay, retry(lotsRun(REP, "'pl-retry-lots'"), [], { before: version }));
    same(`${when}: retry of the notice before, page now off`, on ? OFF('jobs') : replay, retry(pre("'pl-retry-pre'"), JOBS));
    same(`${when}: retry of the notice after, both now off`, on ? OFF('jobs, field-invoices') : replay, retry(post("'pl-retry-post'"), ['jobs', 'field-invoices']));
    same(`${when}: retry of the notice after, Field Invoices still on`, replay, retry(post("'pl-retry-post'"), JOBS));

    // The older worksheet on the job itself: the instructions go with the job save, the tank and the rate with edit_jobs.
    // Both already follow Job Schedule. With the page on, the new values must really be on the job afterwards.
    const payload = `jsonb_build_object('customer_id','${CUST}','job_date',current_date,'applicator_id','${APP}','total_acres',10,'loader_comment','[PL] New note')`;
    const OLDER = {
      'instructions': [`PERFORM public.save_job('${AHEAD}',${payload},'[{"field_id":"${FIELD}","acres_to_treat":10}]'::jsonb,'[]'::jsonb,'${REP}',${key('job')})`, 'INSUFFICIENT_ROLE', 'note [PL] New note, tank none, rate none'],
      'tank and carrier rate': [`PERFORM public.edit_jobs(ARRAY['${AHEAD}']::uuid[],'{"loader_tank_capacity":800,"carrier_rate_gpa":15}'::jsonb,NULL,'${REP}',${key('edit')})`,
        'INSUFFICIENT_ROLE: edit_jobs requires an active admin, or a sales rep with the Job Schedule page', 'note none, tank 800, rate 15'],
    };
    for (const [name, [sql, refusal, saved]] of Object.entries(OLDER)) {
      const job = (pages) => attempt(REP, `${pagesOff(REP, pages)} BEGIN SET LOCAL ROLE authenticated; ${sql}; RESET ROLE; t := 'saved'; EXCEPTION WHEN OTHERS THEN t := 'refused: ' || SQLERRM; END;
        v := t || ' | ' || (SELECT 'note ' || coalesce(loader_comment,'none') || ', tank ' || coalesce(trim_scale(loader_tank_capacity)::text,'none') || ', rate ' || coalesce(trim_scale(carrier_rate_gpa)::text,'none') FROM public.jobs WHERE id='${AHEAD}');`);
      same(`${when}: older worksheet on the job, ${name}: rep, page off`, `ok|refused: ${refusal} | note none, tank none, rate none`, job(JOBS));
      same(`${when}: older worksheet on the job, ${name}: rep, page on`, `ok|saved | ${saved}`, job([]));
    }

    // Page lists: empty, missing, unrelated, another name for the page; inactive people.
    const add = ITEMS['tag: create'];
    same(`${when}: rep with unrelated pages off`, OK(), save(REP, ['reports', 'dispatch', 'customers'], add));
    same(`${when}: rep with Season Reports, the other name for Job Schedule, off`, refused('jobs'), save(REP, ['field-season-reports'], add));
    if (nullable) same(`${when}: rep with no list at all`, OK(), save(REP, null, add));
    const idle = 'refused: new row violates row-level security, nothing changed';
    same(`${when}: inactive rep, nothing off`, idle, save(IDLE_REP, [], add));
    same(`${when}: inactive admin`, idle, save(IDLE_ADMIN, [], add));
    same(`${when}: inactive rep, notice before`, 'refused: INSUFFICIENT_ROLE: admin or sales_rep required, nothing changed', save(IDLE_REP, [], pre(key('idle'))));
    same(`${when}: inactive admin, lots`, 'refused: INSUFFICIENT_ROLE: admin or sales role required to set application record lots, nothing changed', lotsCase(IDLE_ADMIN, []));

    // Reading does not follow the switch.
    for (const [who, label] of [[REP, 'rep'], [APP, 'assigned applicator']]) {
      const read = attempt(who, `${pagesOff(who, ALL)} SET LOCAL ROLE authenticated;
        v := (SELECT count(*) FROM public.job_attachments) || ' rows, ' || (SELECT count(*) FROM storage.objects WHERE bucket_id='job-attachments') || ' files, '
          || (SELECT count(*) FROM public.job_loader_worksheets) || ' worksheets, ' || (SELECT count(*) FROM public.job_tag_assignments) || ' tag links'; RESET ROLE;`);
      same(`${when}: ${label} with every page off still reads them`, 'ok|2 rows, 2 files, 2 worksheets, 1 tag links', read);
    }
  }

  /** Every other bucket: what each person may add, change, remove and read, every page of theirs off in each of the four. */
  function otherBuckets() {
    const out = {};
    const people = { admin: [ADMIN], rep: [REP], applicator: [APP], driver: [DRIVER], office: [OFFICE], 'not signed in': [OFFICE, 'anon'], 'the service key': [OFFICE, 'service_role'] };
    for (const bucket of BUCKETS) for (const [label, [who, role = 'authenticated']] of Object.entries(people)) {
      out[`${bucket} ${label}`] = [
        save(who, ALL, `INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('${bucket}','${inBucket(bucket, who, 'b')}','${who}')`, { role }),
        save(who, ALL, `UPDATE storage.objects SET metadata='{"pl":1}'::jsonb WHERE bucket_id='${bucket}'`, { role }),
        save(who, ALL, `DELETE FROM storage.objects WHERE bucket_id='${bucket}'`, { role }),
        attempt(who, `${pagesOff(who, ALL)} ${as(role)} v := 'reads ' || (SELECT count(*) FROM storage.objects WHERE bucket_id='${bucket}'); RESET ROLE;
          v := v || ' with off: ' || (SELECT array_to_string(denied_pages,'+') FROM public.profiles WHERE id='${who}');`)].join(' / ');
    }
    return out;
  }

  /** Every function, rule, table grant and trigger of the app and of file storage, less what the migration adds or writes. */
  const MADE = "'my_page_is_on','require_my_page'";
  const WRITTEN = "'set_application_record_lots','confirm_job_notification_sent','record_job_pre_notifications','record_job_post_notifications'";
  const catalog = (everything) => JSON.parse(val(`SELECT json_build_object(
    'functions', (SELECT md5(string_agg(concat_ws('|',p.oid::regprocedure::text,md5(replace(p.prosrc,chr(13),'')),p.proacl::text,p.proowner,p.prosecdef,p.proconfig::text,p.provolatile,p.proargnames::text,pg_get_expr(p.proargdefaults,0),p.prorettype), chr(10) ORDER BY p.oid::regprocedure::text))
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname NOT IN (${MADE}${everything ? '' : `,${WRITTEN}`})),
    'four', (SELECT md5(string_agg(concat_ws('|',p.oid::regprocedure::text,p.proacl::text,p.proowner,p.prosecdef,p.proconfig::text,p.provolatile,p.proargnames::text,pg_get_expr(p.proargdefaults,0),p.prorettype,obj_description(p.oid)), chr(10) ORDER BY p.oid::regprocedure::text))
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN (${WRITTEN})),
    'migration', (SELECT md5(string_agg(x.line, chr(10) ORDER BY x.line)) FROM (
      SELECT concat_ws('|',p.oid::regprocedure::text,md5(p.prosrc),p.proacl::text,p.proowner,p.prosecdef,p.proconfig::text,p.provolatile,p.proargnames::text,pg_get_expr(p.proargdefaults,0),p.prorettype,obj_description(p.oid)) AS line
        FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN (${MADE},${WRITTEN})
      UNION ALL SELECT w::text FROM pg_policies w WHERE w.policyname ~ '^job_.*_page_(insert|update|delete)$') x),
    'rules', (SELECT md5(string_agg(w::text, chr(10) ORDER BY w::text)) FROM pg_policies w WHERE w.schemaname IN ('public','storage') AND w.policyname !~ '^job_.*_page_(insert|update|delete)$'),
    'tables', (SELECT md5(string_agg(concat_ws('|',c.oid::regclass::text,c.relacl::text,c.relrowsecurity,c.relforcerowsecurity), chr(10) ORDER BY c.oid::regclass::text)) FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace,'storage'::regnamespace) AND c.relkind IN ('r','v')),
    'triggers', (SELECT md5(string_agg(pg_get_triggerdef(t.oid), chr(10) ORDER BY t.oid)) FROM pg_trigger t WHERE NOT t.tgisinternal));`));

  const nullable = val("SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name='denied_pages';") === 'YES';
  say(`profiles.denied_pages may be missing: ${nullable}`);
  // Everyone who can write these tables without going through the four functions.
  const writers = val(`SELECT coalesce(string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text),'none') FROM pg_proc p
    WHERE p.pronamespace='public'::regnamespace AND (has_function_privilege('authenticated',p.oid,'EXECUTE') OR has_function_privilege('anon',p.oid,'EXECUTE'))
      AND p.prosrc ~* '(insert\\s+into|update|delete\\s+from)\\s+(only\\s+)?(public\\.)?(job_tags|job_tag_assignments|job_loader_worksheets|job_loader_worksheet_weights|job_attachments|job_notifications|application_record_lots)\\M';`);
  // Filing a blend ticket's own record and reversing a record: both keep their own rules (see the contract). A new name here needs its own answer.
  same('Only these functions people can call write these tables themselves', 'create_application_record_from_blend_ticket(uuid,uuid,text), reverse_application_record(uuid,text,uuid)', writers);
  const direct = val(`SELECT string_agg(c.relname || '=' || (SELECT coalesce(string_agg(x.p, '+' ORDER BY x.p),'none') FROM unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) x(p) WHERE has_table_privilege('authenticated',c.oid,x.p)), ', ' ORDER BY c.relname)
    FROM pg_class c WHERE c.oid IN ('public.job_loader_worksheet_weights'::regclass,'public.job_notifications'::regclass,'public.application_record_lots'::regclass);`);
  const openRules = val("SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN ('job_loader_worksheet_weights','job_notifications','application_record_lots') AND cmd <> 'SELECT';");
  same('The three tables without a new rule: the grants people hold, and no rule that lets anyone use them', 'application_record_lots=DELETE+INSERT+UPDATE, job_loader_worksheet_weights=none, job_notifications=DELETE+INSERT+UPDATE; rules 0', `${direct}; rules ${openRules}`);
  const inner = () => val(`SELECT count(*) FROM pg_proc p WHERE p.proname IN ('_set_application_record_lots_replay_impl_20261015','_confirm_job_notification_sent_replay_impl_20261015','_record_job_pre_notifications_replay_impl_20261015','_record_job_post_notifications_replay_impl_20261015')
    AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE');`);
  same('The four inner save functions can be called by nobody signed in', '4', inner());

  const start = { rest: catalog(false), all: catalog(true) };
  const buckets = otherBuckets();
  /** A job attachment added with no person behind the request: by nobody, and by the service key. */
  const noPerson = () => ['anon', 'service_role'].map((role) => save(OFFICE, ALL, `INSERT INTO storage.objects(bucket_id,name) VALUES ('job-attachments','${AHEAD}/nobody.pdf')`, { role })).join(' / ');
  const noPersonBefore = noPerson();
  same('Before: a job attachment from nobody is refused, from the service key it is saved', `refused: new row violates row-level security, nothing changed / ${OK()}`, noPersonBefore);
  matrix('BEFORE', false);
  const runSmoke = () => container(lf(smoke('smoke-field-page-locks.sql'))).stderr;
  same('SMOKE: says the migration is missing before it is applied', true, /SMOKE_PREREQ: 20270506200000/.test(runSmoke()));

  // --- Apply -------------------------------------------------------------------------------------------------------------
  // It starts only from the reviewed lot save, and changes nothing when it refuses.
  const lotsDef = val("SELECT encode(convert_to(pg_get_functiondef('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)'::regprocedure),'UTF8'),'hex');");
  const original = Buffer.from(lotsDef, 'hex').toString('utf8');
  psql(`${original.replace('BEGIN\n', 'BEGIN\n  -- another body\n')};`);
  const wrongBody = applyAsOneMessage(file, { allowFailure: true });
  same('APPLY: refused over another lot-save body, nothing added', 'refused, no functions', `${/PAGE_LOCKS_PREFLIGHT: a function is not the reviewed body: public.set_application_record_lots/.test(wrongBody.stderr) ? 'refused' : 'NOT REFUSED'}, ${val("SELECT CASE WHEN to_regprocedure('public.my_page_is_on(text[])') IS NULL THEN 'no functions' ELSE 'functions' END;")}`);
  psql(`${original};`);
  // A login that new functions are given to by default, as a reporting login is. A kept container has it from the run before.
  if (val("SELECT count(*) FROM pg_roles WHERE rolname='proof_reporting';") === '0') psql('CREATE ROLE proof_reporting NOLOGIN;');
  psql('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO proof_reporting;');
  const apply = () => { const r = applyAsOneMessage(file, { allowFailure: true }); assert.equal(r.status, 0, `apply failed: ${r.stderr.slice(0, 900)}`); };
  apply();
  same('APPLY: a second apply is refused', true, /PAGE_LOCKS_PREFLIGHT: this migration was already applied/.test(applyAsOneMessage(file, { allowFailure: true }).stderr));
  // Printed for the pins in the undo.
  for (const sig of ['my_page_is_on(text[])', 'require_my_page(text[])', 'set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'confirm_job_notification_sent(uuid,text,text,uuid,text)', 'record_job_pre_notifications(uuid,text,text,uuid,text)', 'record_job_post_notifications(uuid,text,text,uuid,text)']) {
    say(`BODY ${sig} ${val(`SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc WHERE oid='public.${sig}'::regprocedure;`)}`);
  }

  const applied = catalog(false);
  for (const part of ['functions', 'four', 'rules', 'tables', 'triggers']) {
    same(`APPLY: ${part === 'four' ? "the four functions' arguments, defaults, answer type, owner, grants, settings and comments" : `every other ${part.slice(0, -1)}`} unchanged`, start.rest[part], applied[part]);
  }
  same('APPLY: that comparison sees what the migration wrote', true, applied.migration !== start.rest.migration);
  matrix('AFTER', true);
  const after = otherBuckets();
  for (const [name, before] of Object.entries(buckets)) same(`Other files unchanged, every page off: ${name}`, before, after[name]);
  same('The same after it: nobody is refused, the service key saves', noPersonBefore, noPerson());
  same('The assigned driver may still add a delivery photo', true, after['delivery-photos driver'].startsWith(OK()));
  same('An admin may still change blend ticket images in place', true, /^[^/]+ \/ saved [1-9]\d*, stored \//.test(after['blend-ticket-images admin']));
  same('Every one of those reads had every page off', true, Object.values(after).every((v) => v.endsWith(` with off: ${ALL.join('+')}`)));
  same('The inner save functions stay closed', '4', inner());

  // The two new functions.
  const ask = (who, pages, asked) => attempt(who, `${pagesOff(who, pages)} SET LOCAL ROLE authenticated; v := public.my_page_is_on(${asked})::text; RESET ROLE;`);
  same('my_page_is_on: an unknown page is an error, not a yes', 'P0001|PAGE_ACCESS_UNKNOWN_PAGE: job', ask(REP, [], "ARRAY['job']"));
  same('my_page_is_on: no page is an error', 'P0001|PAGE_ACCESS_UNKNOWN_PAGE: none', ask(REP, [], 'NULL::text[]'));
  same('my_page_is_on: an empty question is an error', true, ask(REP, [], 'ARRAY[]::text[]').startsWith('P0001|PAGE_ACCESS_UNKNOWN_PAGE'));
  same('my_page_is_on: a missing name inside is an error', true, ask(REP, [], "ARRAY['jobs',NULL]").startsWith('P0001|PAGE_ACCESS_UNKNOWN_PAGE'));
  same('my_page_is_on: an active admin, all off', 'ok|true', ask(ADMIN, ALL, "ARRAY['jobs']"));
  same('my_page_is_on: an inactive admin', 'ok|false', ask(IDLE_ADMIN, [], "ARRAY['jobs']"));
  same('my_page_is_on: nobody signed in', 'ok|false', ask(nid(), [], "ARRAY['jobs']"));
  same('The new functions are for signed-in people only', '2 signed-in, 0 anon, 0 service', val(`SELECT count(*) FILTER (WHERE has_function_privilege('authenticated',oid,'EXECUTE')) || ' signed-in, ' || count(*) FILTER (WHERE has_function_privilege('anon',oid,'EXECUTE')) || ' anon, ' || count(*) FILTER (WHERE has_function_privilege('service_role',oid,'EXECUTE')) || ' service' FROM pg_proc WHERE proname IN (${MADE});`));

  same('A login that gets every new function by default cannot run them', '2 functions, extra logins: none', val(`SELECT count(DISTINCT p.oid) || ' functions, extra logins: ' || COALESCE(string_agg(DISTINCT x.login, ', ') FILTER (WHERE x.login IS NOT NULL), 'none')
    FROM pg_proc p LEFT JOIN LATERAL (SELECT a.grantee::regrole::text AS login FROM aclexplode(p.proacl) a WHERE a.grantee NOT IN (p.proowner,'authenticated'::regrole)) x ON true WHERE p.proname IN (${MADE});`));

  // Cost: the page is read once for the whole statement.
  const calls = attempt(REP, `INSERT INTO public.job_tags(name) SELECT '[PL] many ' || g FROM generate_series(1,200) g; SET LOCAL track_functions='all';
    SET LOCAL ROLE authenticated; DELETE FROM public.job_tags WHERE name LIKE '[PL] many%'; GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE;
    v := n || ' rows, ' || pg_stat_get_xact_function_calls('public.my_page_is_on(text[])'::regprocedure) || ' page read(s)';`);
  same('Cost: deleting 200 tags reads the page once', 'ok|200 rows, 1 page read(s)', calls);

  // A page switched off while a save is running waits for that save.
  const WAITING = nid();
  const lotsVersion = val(`SELECT public._application_record_lots_version('${RECORD}');`);
  for (const [what, statement, first = ''] of [
    ['a notice before spraying', `public.record_job_pre_notifications('${AHEAD}','Soon','We plan to spray',NULL,'pl-held')`],
    ['a notice after spraying', `public.record_job_post_notifications('${DONE}','Done','We sprayed',NULL,'pl-held')`],
    ['marking a notice sent', `public.confirm_job_notification_sent('${WAITING}','Sent','Sent text',NULL,'pl-held')`,
      `INSERT INTO public.job_notifications(id,job_id,notification_type,customer_id,recipient_email,status) VALUES ('${WAITING}','${AHEAD}','pre','${CUST}','pl-grower@example.invalid','failed');`],
    ['a lot number', `public.set_application_record_lots('${RECORD}','[{"product_id":"${PRODUCT}","lot_number":"PL-1"}]'::jsonb,'${REP}','{}'::jsonb,'pl-held','${lotsVersion}')`],
  ]) {
    const running = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let said = ''; let failed = '';
    running.stdout.on('data', (d) => { said += d; }); running.stderr.on('data', (d) => { failed += d; });
    const ended = new Promise((resolve) => { running.on('close', resolve); });
    running.stdin.end(`BEGIN; ${H.claims(REP)} ${first} SET LOCAL ROLE authenticated; SELECT ${statement};
      RESET ROLE; SELECT 'SAVED_AND_WAITING'; SELECT pg_sleep(4); ROLLBACK;`);
    for (let i = 0; i < 100 && !said.includes('SAVED_AND_WAITING'); i += 1) await new Promise((r) => { setTimeout(r, 100); });
    assert.ok(said.includes('SAVED_AND_WAITING'), `the held save did not run (${what}): ${failed}`);
    const held = container(`SET lock_timeout='500ms'; UPDATE public.profiles SET denied_pages=denied_pages WHERE id='${REP}';`);
    same(`A page change waits while this is being saved: ${what}`, true, /lock timeout/.test(held.stderr));
    await ended;
  }

  // --- Undo, forward again -------------------------------------------------------------------------------------------------
  const olderFirst = container(lf(smoke('field-before-stock-switch-reverse.sql')));
  same('ORDER: 20270505070000 cannot be undone before this one', true, /FIELD_BEFORE_SWITCH_REVERSE: a function is not the body/.test(olderFirst.stderr));
  psql("CREATE FUNCTION public.pl_later() RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS 'SELECT public.my_page_is_on(ARRAY[''jobs''])';");
  same('UNDO: refused while a later function uses the page check', true, /PAGE_LOCKS_REVERSE: later functions or rules use these two functions: pl_later\(\)/.test(undo().stderr));
  // Postgres prints a rule with or without "public." by search path. Getting as far as this refusal means every rule matched.
  same('UNDO: reads the rules the same way under another search path', true,
    /PAGE_LOCKS_REVERSE: later functions or rules use these two functions: public\.pl_later\(\)/.test(container(`SET search_path TO pg_catalog;\n${lf(smoke('field-page-locks-reverse.sql'))}`).stderr));
  psql('DROP FUNCTION public.pl_later();');
  // A later migration that changed one of the fifteen rules under its own name.
  const PAGE = "(SELECT public.require_my_page(ARRAY['jobs']))";
  const FILE = "bucket_id IS DISTINCT FROM 'job-attachments' OR (SELECT public.my_page_is_on(ARRAY['jobs']))";
  for (const [what, rule, change, back] of [
    ['tightened', 'public.job_tags job_tags_page_insert', `ALTER POLICY job_tags_page_insert ON public.job_tags WITH CHECK (${PAGE} AND name <> 'x')`, `ALTER POLICY job_tags_page_insert ON public.job_tags WITH CHECK (${PAGE})`],
    ['replaced by one that does not ask about the page', 'public.job_attachments job_attachments_page_update', 'ALTER POLICY job_attachments_page_update ON public.job_attachments USING (true) WITH CHECK (true)', `ALTER POLICY job_attachments_page_update ON public.job_attachments USING (${PAGE}) WITH CHECK (${PAGE})`],
    ['given to other people', 'public.job_loader_worksheets job_loader_worksheets_page_delete', 'ALTER POLICY job_loader_worksheets_page_delete ON public.job_loader_worksheets TO PUBLIC', 'ALTER POLICY job_loader_worksheets_page_delete ON public.job_loader_worksheets TO authenticated'],
    ['tightened on one side only', 'storage.objects job_attachments_objects_page_update', 'ALTER POLICY job_attachments_objects_page_update ON storage.objects WITH CHECK (false)', `ALTER POLICY job_attachments_objects_page_update ON storage.objects WITH CHECK (${FILE})`],
    ['taken away', 'public.job_tag_assignments job_tag_assignments_page_update', 'DROP POLICY job_tag_assignments_page_update ON public.job_tag_assignments', `CREATE POLICY job_tag_assignments_page_update ON public.job_tag_assignments AS RESTRICTIVE FOR UPDATE TO authenticated USING (${PAGE}) WITH CHECK (${PAGE})`],
  ]) {
    psql(`${change};`);
    const said = undo().stderr;
    same(`UNDO: refused when a page rule was ${what}, and that rule stays`, true, said.includes(`PAGE_LOCKS_REVERSE: a page rule is not the one 20270506200000 wrote: ${rule}. Reverse`)
      && val("SELECT count(*) FROM pg_policies WHERE policyname ~ '^job_.*_page_(insert|update|delete)$';") === (what === 'taken away' ? '14' : '15'));
    psql(`${back};`);
  }
  const mine = Buffer.from(val("SELECT encode(convert_to(pg_get_functiondef('public.record_job_pre_notifications(uuid,text,text,uuid,text)'::regprocedure),'UTF8'),'hex');"), 'hex').toString('utf8');
  psql(`${mine.replace('BEGIN\n', 'BEGIN\n  -- a later body\n')};`);
  same('UNDO: refused over a later body', true, /PAGE_LOCKS_REVERSE: a function is not the body 20270506200000 wrote: public.record_job_pre_notifications/.test(undo().stderr));
  psql(`${mine};`);
  const undone = undo();
  assert.equal(undone.status, 0, `undo failed: ${undone.stderr.slice(0, 900)}`);
  same('UNDO: a second run is refused', true, /PAGE_LOCKS_REVERSE: 20270506200000 is not applied here/.test(undo().stderr));
  same('UNDO: every function, rule, grant and trigger is as before the migration', JSON.stringify(start.all), JSON.stringify(catalog(true)));
  same('UNDO: nothing of the migration is left', '0 rules, 0 functions, 0 in the ledger', val(`SELECT (SELECT count(*) FROM pg_policies WHERE policyname ~ '^job_.*_page_(insert|update|delete)$') || ' rules, ' || (SELECT count(*) FROM pg_proc WHERE proname IN (${MADE})) || ' functions, ' || (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name LIKE '20270506200000%') || ' in the ledger';`));
  matrix('UNDONE', false);
  apply();
  same('FORWARD AGAIN: rep, page off, tag', OFF('jobs'), save(REP, JOBS, ITEMS['tag: create']));
  same('FORWARD AGAIN: rep, page off, lots', OFF('application-records'), save(REP, ['application-records'], lotsRun(REP, key('again')), { before: version }));
  same('FORWARD AGAIN: the two new functions, the four written again and the page rules are the first ones', applied.migration, catalog(false).migration);
  same('FORWARD AGAIN: everything else is as the first time', JSON.stringify(applied), JSON.stringify(catalog(false)));

  const smoked = runSmoke();
  same('SMOKE: smoke-field-page-locks.sql', 'SMOKE_PASS_ROLLBACK', /SMOKE_PASS_ROLLBACK/.test(smoked) ? 'SMOKE_PASS_ROLLBACK' : smoked.slice(0, 400));

  // Newest first, down to the migration this one starts from: every migration this checkout has. Each one's undo file names it in its
  // first line, so a migration without exactly one such file fails here.
  const undoFiles = readdirSync(path.join(ROOT, 'scripts', 'smoke')).filter((f) => f.endsWith('-reverse.sql'))
    .map((name) => ({ name, first: lf(smoke(name)).split('\n', 1)[0] }));
  const chain = val("SELECT string_agg(left(name,14),',' ORDER BY left(name,14) DESC) FROM supabase_migrations.schema_migrations WHERE left(name,14) BETWEEN '20270505070000' AND '20270506200000';").split(',');
  const steps = chain.map((stamp) => {
    const files = undoFiles.filter((f) => f.first.includes(stamp));
    if (files.length !== 1) return `${stamp}: ${files.length} undo files name it in their first line`;
    const text = lf(smoke(files[0].name));
    const r = container(/^BEGIN;$/m.test(text) ? text : `BEGIN;\n${text}\nCOMMIT;`);
    if (r.status !== 0) return `${stamp}: ${r.stderr.slice(0, 300)}`;
    // Some undo files leave their own row in the list of applied migrations as a second step, and the next undo is refused until it is gone.
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE left(name,14)='${stamp}';`);
    return `${stamp} done`;
  });
  same('ORDER: undone newest first, down to 20270505070000', chain.map((stamp) => `${stamp} done`).join(', '), steps.join(', '));
  same('ORDER: from the first to the last', '20270506200000 20270505070000', `${chain[0]} ${chain.at(-1)}`);
}
