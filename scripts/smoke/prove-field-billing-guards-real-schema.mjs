#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270507090000_billing_guards.sql.
 * Contract: docs/plans/2026-12-29-billing-guards-CONTRACT.md.
 *
 *   node scripts/smoke/prove-field-billing-guards-real-schema.mjs
 *
 * Each run has its own container, crx-proof-billing-guards-<process>-<time> (network off), removed at the end; set
 * KEEP_CONTAINER=1 to keep it for a look. Every probe runs before the apply (the gap shows) and after it. Invented
 * data only.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A name no other run has, so no run can reset or remove another's database.
process.env.UNDO_PATHS_CONTAINER = `crx-proof-billing-guards-${process.pid}-${Date.now().toString(36)}`;
delete process.env.FIELDBILL_CONTAINER;
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, removeContainer, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const migration = (name) => path.join(ROOT, 'supabase', 'migrations', name);
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
const MINE = '20270507090000_billing_guards.sql';
const LIST = '20270507080000_field_billing_list_and_double_bill.sql';
// The migrations between the preview, which prove() applies, and this one, in order.
const BETWEEN = readdirSync(migration('')).filter((x) => x.endsWith('.sql') && x > path.basename(CANDIDATE) && x < MINE).sort();
// Read once: what is hashed is what every apply runs, whatever happens to the file meanwhile.
const MINE_SQL = readFileSync(migration(MINE), 'utf8').replaceAll('\r\n', '\n');
const MINE_HASH = createHash('sha256').update(MINE_SQL, 'utf8').digest('hex');
const MINE_DIR = mkdtempSync(path.join(tmpdir(), 'bguards-'));
const MINE_COPY = path.join(MINE_DIR, MINE);
writeFileSync(MINE_COPY, MINE_SQL);
// A folder per run, named as its container, so no run overwrites another's evidence.
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', 'billing-guards', NAME);

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/(BILLING_GUARDS|FIELD)_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 200)])[0].trim());
const applyMine = () => errorOf(applyAsOneMessage(MINE_COPY, { allowFailure: true }));
const short = (text) => text.replace(/^BILLING_GUARDS_(PREFLIGHT|REVERSE): /, '');
const runFile = (file) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
function applyFirst(file) {
  const r = applyAsOneMessage(file, { allowFailure: true });
  if (r.status !== 0) throw new Error(`${path.basename(file)} failed:\n${r.stderr}`);
}

async function cases(x) {
  const { same, call, rpc, code, val, asFixture, nid, SOLE, mkProduct, mkJob, spray, preview, ADMIN, REP, APP, INACTIVE_ADMIN } = x;
  const early = short(applyMine());
  for (const file of BETWEEN.filter((x) => x >= LIST)) applyFirst(migration(file));
  asFixture("UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';");

  // ── What the check flags: one completed job 5% off its field acres, sprayed at twice the suggested rate. ──
  const product = mkProduct();
  asFixture(`UPDATE public.products SET rate_per_acre=1, rate_unit='gal', max_label_rate=NULL WHERE id='${product}';`);
  const J = mkJob({ fields: [{ acres: 100, split: SOLE }], recipe: [{ product, rate: 2, price: 1000 }] });
  asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion', applied_acres=105 WHERE id='${J.job}';`);
  const flags = () => val(`SELECT COALESCE(string_agg(flag_type||' '||COALESCE(detail->>'threshold_pct', detail->>'fallback_multiple'), ', ' ORDER BY flag_type), 'none')
    FROM public.watchdog_flags WHERE job_id='${J.job}';`);
  const sweep = (actor, args = '') => code(rpc(actor, `public.refresh_watchdog_flags(${args})`));
  const scoped = (acres, multiple) => `'${J.job}'::uuid, ${acres}, ${multiple}`;
  // Each caller's request, then what everyone is left seeing.
  const after = (actor, args) => `${sweep(actor, args)}: ${flags()}`;
  const probes = () => [
    after(ADMIN), after(REP, scoped(1, 1.5)), after(REP, scoped(50, 50)), after(REP, `NULL::uuid, 50, 50`), after(REP, scoped('NULL', -1)),
    after(REP, scoped(10, 3)), after(REP, `'${J.job}'::uuid`), after(ADMIN, scoped(1, 1.5)), after(REP, `'${J.job}'::uuid`),
    after(ADMIN, scoped(50, 50)), sweep(ADMIN, scoped('NULL', 3)),
  ];
  const STANDARD = 'ok: none';
  same('B1', 'Before: a sales rep\'s limits decide which warnings everyone is left with, and a bad limit is an error',
    `${STANDARD} | ok: acre_divergence 1, rate_over_label 1.5 | ok: none | ok: none | INVALID_THRESHOLD: none | ok: none | ok: none | ok: acre_divergence 1, rate_over_label 1.5 | ok: none | ok: none | INVALID_THRESHOLD`,
    probes().join(' | '));

  // ── The history line, before. ──
  const write = (actor, kind) => H.attempt(actor,
    `${H.asUser(`INSERT INTO public.activity_feed(event_type,description,performed_by) VALUES ('${kind}','[FB] by hand','${actor}');`)} v:='written';`);
  const said = (raw) => (raw === 'ok|written' ? 'written' : raw.startsWith('42501|') ? 'refused' : raw);
  const KINDS = ['job_invoiced', 'Job Invoiced', 'JOB-INVOICED', 'jobinvoiced'];
  const OTHERS = ['job_updated', 'job_created', 'label_rate_override', 'job_applied_record_added', 'job_post_notification_sent', 'jobs_mass_edited', 'invoice_emailed'];
  const RESERVED = ['job_invoices_sent_back', 'field_billing_start_date_set', 'field_app_split_draft_cancelled', 'job_assigned', 'po_received', 'duplicate_check_recorded_anyway'];
  const lines = (kinds) => kinds.flatMap((k) => [ADMIN, REP].map((a) => said(write(a, k)))).join(' ');
  const all = (word, n) => Array(n * 2).fill(word).join(' ');
  same('B2', 'Before: an admin or a rep can write the job invoiced line by hand, in any spelling', all('written', KINDS.length), lines(KINDS));
  const othersBefore = lines(OTHERS); const reservedBefore = lines(RESERVED);

  // ── Refusals of the apply. ──
  const body = (from, to) => psql(`DO $$BEGIN EXECUTE replace(pg_get_functiondef('public.refresh_watchdog_flags(uuid,numeric,numeric,text)'::regprocedure),'${from}','${to}'); END$$;`);
  body('must be > 0', 'must be over 0'); const drifted = short(applyMine()); body('must be over 0', 'must be > 0');
  psql('REVOKE EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) FROM service_role;'); const regrant = short(applyMine()); psql('GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid,numeric,numeric,text) TO service_role;');
  const feedRule = () => val("SELECT pg_get_expr(polwithcheck,polrelid) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass AND polname='activity_insert';");
  const ruleBefore = feedRule();
  asFixture(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${ruleBefore} OR event_type = 'job_invoiced');`); const rewritten = short(applyMine()); asFixture(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${ruleBefore});`);
  // A caller-run writer with either kind of body: quoted text, or a parsed SQL body that leaves prosrc empty.
  // The last one spells the kind another way the rule reserves.
  const [invoker, parsed, spelled] = ["AS $$ SELECT 'job_invoiced'::text $$", "BEGIN ATOMIC SELECT 'job_invoiced'::text; END", "AS $$ SELECT 'Job - Invoiced'::text $$"].map((body) => {
    psql(`CREATE FUNCTION public.by_hand_writer() RETURNS text LANGUAGE sql ${body};`); const r = short(applyMine()); psql('DROP FUNCTION public.by_hand_writer();'); return r; });
  const sweepFn = 'public.refresh_watchdog_flags(uuid,numeric,numeric,text)';
  psql(`ALTER FUNCTION ${sweepFn} STRICT;`); const strict = short(applyMine()); psql(`ALTER FUNCTION ${sweepFn} CALLED ON NULL INPUT;`);
  psql('ALTER TABLE public.activity_feed DISABLE ROW LEVEL SECURITY;'); const unenforced = short(applyMine()); psql('ALTER TABLE public.activity_feed ENABLE ROW LEVEL SECURITY;');
  const impl = () => val("SELECT md5(replace(prosrc,chr(13),''))||' '||(SELECT string_agg(a::text,' ' ORDER BY a::text COLLATE \"C\") FROM unnest(proacl) a) FROM pg_proc WHERE oid='public.refresh_watchdog_flags(uuid,numeric,numeric,text)'::regprocedure;");
  const signature = () => val("SELECT pg_get_function_arguments(oid)||' -> '||pg_get_function_result(oid) FROM pg_proc WHERE oid='public.refresh_watchdog_flags(uuid,numeric,numeric,text)'::regprocedure;");
  const sweepBefore = impl(); const signatureBefore = signature();
  const applied = applyMine();
  const STOPPED = 'a writer of the job invoiced line would be refused: by_hand_writer()';
  same('A1', 'Refused without the step before it, over another sweep body or grant, another feed rule, a writer the rule would stop (either kind of body, any spelling), a STRICT sweep, or with row security off; applies once',
    `apply 20270507080000 (field billing list and double bill) first | refresh_watchdog_flags is not the body, setting or grants 20270507080000 wrote | same | the activity feed's insert rule is not the one 20270505090000 wrote. Find out what changed it first. | ${STOPPED} | ${STOPPED} | ${STOPPED} | same | row security is off on activity_feed, so its rules are not enforced. Find out who turned it off first. | applied | this migration was already applied`,
    `${early} | ${drifted} | ${regrant === drifted ? 'same' : regrant} | ${rewritten} | ${invoker} | ${parsed} | ${spelled} | ${strict === drifted ? 'same' : strict} | ${unenforced} | ${applied} | ${short(applyMine())}`);

  // ── After. ──
  const NOTHING = 'ok: none'; const ADMIN_OWN = 'ok: acre_divergence 1, rate_over_label 1.5';
  same('S2a', 'After: a sales rep gets the standard limits whatever they send, without an error; an admin still chooses, and a bad limit of theirs is still refused',
    [STANDARD, NOTHING, NOTHING, NOTHING, NOTHING, NOTHING, NOTHING, ADMIN_OWN, NOTHING, NOTHING, 'INVALID_THRESHOLD'].join(' | '), probes().join(' | '));
  // A job the standard limits flag: the rep cannot clear it either.
  asFixture(`UPDATE public.jobs SET applied_acres=150 WHERE id='${J.job}'; UPDATE public.job_chemicals SET rate_per_acre=4 WHERE job_id='${J.job}';`);
  const BOTH = 'ok: acre_divergence 10, rate_over_label 3';
  // The job changes before each all-jobs check, so one that was skipped would leave the old warnings.
  const acres = (n) => asFixture(`UPDATE public.jobs SET applied_acres=${n} WHERE id='${J.job}';`);
  const standing = [after(ADMIN), after(REP, scoped(99, 99))];
  acres(105); standing.push(after(REP, `NULL::uuid, 99, 99`));
  acres(150); standing.push(after(REP, `NULL::uuid, 99, 99`), after(REP, `'${J.job}'::uuid, p_idempotency_key => 'bg-key-1'`));
  same('S2b', 'After: the standard warnings stay whatever a rep sends, for one job or all, and a rep\'s all-jobs check does run',
    [BOTH, BOTH, 'ok: rate_over_label 3', BOTH, BOTH].join(' | '), standing.join(' | '));
  // A second run of the check would give the warnings new ids, and after the job changes would drop one.
  const rows = () => val(`SELECT string_agg(id::text||' '||flag_type, ', ' ORDER BY flag_type) FROM public.watchdog_flags WHERE job_id='${J.job}';`);
  const firstAnswer = JSON.stringify(call(REP, `public.refresh_watchdog_flags('${J.job}'::uuid, p_idempotency_key => 'bg-key-2')`, 'first'));
  const firstRows = rows();
  asFixture(`UPDATE public.jobs SET applied_acres=100 WHERE id='${J.job}';`);
  const againAnswer = JSON.stringify(call(REP, `public.refresh_watchdog_flags('${J.job}'::uuid, 99, 99, 'bg-key-2')`, 'again'));
  same('S2c', 'After: the retry key returns the first answer and runs nothing again, the same rep sending other limits included; a new call does run',
    'same answer, same rows | ok: rate_over_label 3',
    `${againAnswer === firstAnswer ? 'same answer' : againAnswer}, ${rows() === firstRows ? 'same rows' : rows()} | ${after(REP, `'${J.job}'::uuid`)}`);
  same('S2d', 'Who may run it is unchanged, the private body is closed to signed-in users, and the answer and arguments are the same',
    'WATCHDOG_ACCESS_DENIED WATCHDOG_ACCESS_DENIED permission denied | 42501 | same | flags_deleted,flags_total,scope',
    `${sweep(APP)} ${sweep(INACTIVE_ADMIN)} ${x.attemptAnon('SELECT public.refresh_watchdog_flags()').stderr.match(/permission denied/)?.[0]} | ${rpc(ADMIN, 'public._refresh_watchdog_flags_impl_20270503()').split('|')[0]} | ${signature() === signatureBefore ? 'same' : signature()} | ${Object.keys(call(ADMIN, 'public.refresh_watchdog_flags()', 'all')).sort().join()}`);

  // ── The history line, after. ──
  same('S1a', 'After: nobody signed in can write the job invoiced line by hand, in any spelling', all('refused', KINDS.length), lines(KINDS));
  same('S1b', 'Every other line a screen writes is as before, and the kinds reserved before stay reserved', `${all('written', OTHERS.length)} same | ${all('refused', RESERVED.length)} same`,
    `${lines(OTHERS)} ${lines(OTHERS) === othersBefore ? 'same' : 'changed'} | ${lines(RESERVED)} ${lines(RESERVED) === reservedBefore ? 'same' : 'changed'}`);
  const fed = (job) => val(`SELECT count(*) FROM public.activity_feed WHERE event_type='job_invoiced' AND related_entity_id='${job}';`);
  const billed = mkJob({ fields: [{ acres: 12, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }] });
  spray(billed, [12], { day: '2026-11-17' });
  call(ADMIN, `public.invoice_field_job('${billed.job}'::uuid,'${preview(billed).state}',NULL,'bg-make-${nid()}')`, 'bill');
  same('S1c', 'Field billing still writes its own line', '1', fed(billed.job));
  const writers = val("SELECT string_agg(p.proname||CASE WHEN p.prosecdef AND p.proowner='postgres'::regrole THEN '' ELSE ' NOT OWNER-RUN' END, ', ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND (p.prosrc || ' ' || COALESCE(pg_get_function_sqlbody(p.oid), '')) ~* '''[^a-z'']*j[^a-z'']*o[^a-z'']*b[^a-z'']*i[^a-z'']*n[^a-z'']*v[^a-z'']*o[^a-z'']*i[^a-z'']*c[^a-z'']*e[^a-z'']*d[^a-z'']*''';");
  say(`WRITERS ${writers}`);
  same('S1d', 'Every database function that names the line runs as its owner', 'all', writers.includes('NOT OWNER-RUN') ? writers : 'all');

  const smoke = runFile(smokeFile('smoke-billing-guards.sql'));
  same('K1', 'The smoke chain passes and saves nothing', 'SMOKE_PASS_ROLLBACK', (`${smoke.stdout}${smoke.stderr}`.match(/SMOKE_\w+[^\n]*/g) ?? [smoke.stderr.slice(0, 300)]).at(-1));

  // ── The undo. ──
  const undo = () => short(errorOf(runFile(smokeFile('billing-guards-reverse.sql'))));
  const ledger = 'supabase_migrations.schema_migrations';
  psql(`INSERT INTO ${ledger}(version,name) VALUES ('20990101000000','20990101000000_later');`); const later = undo(); psql(`DELETE FROM ${ledger} WHERE version='20990101000000';`);
  const first = errorOf(runFile(smokeFile('field-billing-list-and-double-bill-reverse.sql')));
  const undone = undo();
  same('U1', 'The undo waits for a later migration, the step before waits for this one, and undone the sweep, its grants and the feed rule are exactly as before; it applies again',
    'later migrations are applied: 20990101000000_later. Undo them first, newest first. | waits | applied | same same same | 20270507090000 is not in the ledger, so what came later is unknown | applied',
    `${later} | ${/later migrations are applied: [^.]*20270507090000_billing_guards/.test(first) ? 'waits' : first} | ${undone} | ${impl() === sweepBefore ? 'same' : impl()} ${feedRule() === ruleBefore ? 'same' : feedRule()} ${signature() === signatureBefore ? 'same' : signature()} | ${undo()} | ${applyMine()}`);
  return 'stop';
}

try {
  prepareDatabase();
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true,
    afterApply: () => { for (const file of BETWEEN.filter((x) => x < LIST)) applyFirst(migration(file)); },
    extra: cases });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
  mkdirSync(PROOF_DIR, { recursive: true });
  writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
  say(`PROOF_OUTPUT ${PROOF_DIR}`);
  writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
  process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
} finally {
  rmSync(MINE_DIR, { recursive: true, force: true });
  // Only this run's own container: removeContainer does nothing unless this process created it.
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
  else say(`CONTAINER_KEPT ${NAME}`);
}
