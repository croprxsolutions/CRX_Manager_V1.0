#!/usr/bin/env node
/**
 * Real-schema proof for 20270411100000_office_reads_invoice_post_version.sql (M8 follow-up, nightly B18).
 * Written first: on staging's schema an Office user reads a NULL post version, so every post it makes from a screen is
 * refused INVOICE_CHANGED_SINCE_LOADED. This script asserts that before applying the file.
 *
 * Builds the production baseline plus every post-baseline migration before the file in a network-disabled PostgreSQL
 * container (scripts/smoke/undo-paths/harness.mjs), seeds admin, rep, a second rep, driver, applicator and an office
 * user (given the role in Settings by the admin), and charge drafts. Every case runs signed in, in its own rolled-back
 * transaction, exactly as the screens do: read invoice_postable_version from invoices_postable as the signed-in role,
 * send 'withheld' when it is NULL (src/lib/invoicePostVersion.ts), then post.
 *   Office: posts one invoice, a batch, and a split group (refused before, posted after); a field application
 *     invoice is still refused, now by M8's own rule (OFFICE_FIELD_INVOICE_REFUSED) instead of "reload it".
 *   Sales rep: posts their own invoice; another rep's invoice or group stays INVOICE_SCOPE_DENIED.
 *   Driver and applicator: no version, INSUFFICIENT_ROLE. Admin: unchanged.
 *   Cost: Office's version is the admin's (a hash, no figures); cost columns stay unreadable; invoices_postable has
 *     no cost, margin or profit column.
 *   No other cell moves: admin, rep, rep 2, driver and applicator get the same outcome before and after.
 *   Rollback: the reverse puts the old body back (B18 returns), refuses when not applied; the file re-applies; a
 *     second apply and an autocommit apply are refused.
 *
 * Run: node scripts/smoke/prove-office-reads-invoice-post-version-real-schema.mjs   (needs Docker; never touches live)
 * Prints OFFICE_POST_VERSION_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container;
 * UNDO_PATHS_CONTAINER=<name> OFFICE_POST_VERSION_REUSE=1 reuses one built up to (not including) the file.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, seed, attempt, asUser, signIn, id, USERS, ROOT, NAME, docker, psql, scalar } from './undo-paths/harness.mjs';

const CANDIDATE = '20270411100000_office_reads_invoice_post_version.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'office-reads-invoice-post-version-reverse.sql'));
// stdin as an explicit file action (-f -), so -1 wraps the whole file in one transaction.
const runAsync = (sql, flags = []) => new Promise((resolve) => {
  const c = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', '-'], { cwd: ROOT });
  let stderr = ''; c.stderr.on('data', (d) => { stderr += d; }); c.stdout.on('data', () => {});
  c.on('close', (status) => resolve({ status, stderr })); c.stdin.end(sql);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Sol r2 HIGH: another session changes the function after this file's checks and before its replacement. The file
 * (paused 3 s after its checks) races `ALTER FUNCTION ... SET work_mem` sent 1 s in. The other session's change must
 * never be wiped unseen: it either stays, or that session fails loudly. Returns 'lost' or 'safe: <how>'.
 */
async function race(fileText) {
  assert.equal(fileText.split('END $preflight$;').length - 1, 1, 'one preflight block to pause after');
  const paused = fileText.replace('END $preflight$;', 'END $preflight$;\nSELECT pg_sleep(3);');
  const a = runAsync(paused, ['-1']);
  await sleep(1000);
  const b = await runAsync("ALTER FUNCTION public.invoice_postable_version(public.invoices_postable) SET work_mem = '64kB';");
  const ra = await a;
  const kept = scalar(`SELECT COALESCE(array_to_string(proconfig, ','), '') LIKE '%work_mem%' FROM pg_proc WHERE oid = 'public.invoice_postable_version(public.invoices_postable)'::regprocedure;`) === 't';
  console.log(`[race] file ${ra.status === 0 ? 'applied' : `refused: ${ra.stderr.trim().split('\n').at(-1)}`}; other session ${b.status === 0 ? 'committed' : `failed: ${b.stderr.trim().split('\n').at(-1)}`}; its change ${kept ? 'kept' : 'gone'}`);
  if (kept) assert.equal(run("ALTER FUNCTION public.invoice_postable_version(public.invoices_postable) RESET work_mem;").status, 0);
  return b.status === 0 && !kept ? 'lost' : `safe: ${b.status === 0 ? 'kept' : 'other session failed loudly'}`;
}
const run = (sql, flags = []) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', '-'], { input: sql, allowFailure: true });

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('b18a5'); const REP2 = id('b18a6');
const RUN = randomUUID().slice(0, 8);
const C = randomUUID(); const G = randomUUID(); const FD = randomUUID();
const IDS = {};
const ref = (n) => { assert.ok(IDS[n], `fixture id ${n} not read`); return `'${IDS[n]}'::uuid`; };
const line = (desc, cents) => `jsonb_build_object('description', '${desc}', 'quantity', 1, 'unit_price_cents', ${cents}, 'charge_type', 'service')`;
const LEAKS = /(cost|margin|profit)/i;

function seedAll() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'b18-office@example.invalid', '{"full_name":"[B18] Office","role":"driver"}'::jsonb),
    ('${REP2}', 'b18-rep2@example.invalid', '{"full_name":"[B18] Rep 2","role":"sales_rep"}'::jsonb) ON CONFLICT DO NOTHING;`);
  // Mason gives the role in Settings -> Users (admin_update_profile as the signed-in admin).
  const role = attempt(ADMIN, asUser(`v := public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 'b18-role-${RUN}')::text;`), { commit: true });
  assert.match(role, /^ok\|.*"success" ?: ?true/, `the admin assigns the office role: ${role}`);
  assert.equal(scalar(`SELECT string_agg(role || ':' || is_active, ',' ORDER BY role) FROM public.profiles WHERE id IN ('${OFFICE}', '${REP2}');`), 'office:true,sales_rep:true');
  seed(`b18-drafts-${RUN}`, `INSERT INTO public.customers (id, farm_name, is_active, assigned_sales_rep) VALUES ('${C}', '[B18] Farm', true, '${REP}');
    DO $s$ DECLARE u uuid; BEGIN
      SET LOCAL ROLE authenticated;
      ${['own', 'other', 'g1', 'g2'].map((n, i) => `u := public.save_invoice(jsonb_build_object('customer_id', '${C}', 'invoice_type', 'misc_charge',
        'invoice_date', current_date::text, 'status', 'draft'), jsonb_build_array(${line(`[B18] ${n}`, 50000 + i * 100)}), 'b18-${n}-${RUN}');
      RESET ROLE; INSERT INTO undo_paths.ids VALUES ('b18-${n}-${RUN}', u); SET LOCAL ROLE authenticated;`).join('\n      ')}
      RESET ROLE;
    END $s$;`);
  for (const n of ['own', 'other', 'g1', 'g2']) IDS[n] = scalar(`SELECT id FROM undo_paths.ids WHERE name = 'b18-${n}-${RUN}';`);
  // Whose name each draft is under, and the split group (a group is normally drafted by a split; the fixture joins two
  // drafts directly, past the triggers). A field application draft, as in M8's proof.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.invoices SET salesman_id = '${REP}' WHERE id = '${IDS.own}';
    UPDATE public.invoices SET salesman_id = '${REP2}' WHERE id IN ('${IDS.other}', '${IDS.g1}', '${IDS.g2}');
    UPDATE public.invoices SET invoice_group_id = '${G}' WHERE id IN ('${IDS.g1}', '${IDS.g2}');
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id)
      VALUES ('${FD}', 'B18-FIELD-${RUN}', '${C}', 'field_application', 'draft', current_date, 5000, '${ADMIN}', '${REP}');
    COMMIT;`, { user: 'supabase_admin' });
}

// The version as read, tagged before any post changes it: NULL, the invoice's current version, or something else.
const verTag = `CASE WHEN t IS NULL THEN 'NULL' WHEN t = public._invoice_post_version(u) THEN 'current' ELSE 'other:' || t END`;
// The screen's read: the computed field on the view, as the signed-in role, in one query with the row.
const readVer = (inv) => `SET LOCAL ROLE authenticated; t := (SELECT public.invoice_postable_version(i) FROM public.invoices_postable i WHERE i.id = ${inv}); RESET ROLE; f0 := ${verTag};`;
const status = (inv) => `(SELECT status FROM public.invoices WHERE id = ${inv})`;
const call = (stmt) => `BEGIN ${asUser(stmt)} v := 'posted'; EXCEPTION WHEN OTHERS THEN v := 'refused ' || SQLERRM; END;`;
const key = (a, k) => `'b18-${k}-${a.slice(-4)}-${RUN}'`;
// One invoice through post_invoice, the version sent as requirePostVersion would ('withheld' for NULL).
const postOne = (name, inv) => (a) => `${signIn(a)} u := ${inv()}; ${readVer('u')}
  ${call(`PERFORM public.post_invoice(u, COALESCE(t, 'withheld'), ${key(a, name)});`)}
  v := 'version=' || f0 || ' ' || v || ' status=' || ${status('u')};`;
const CASES = [
  ['own', postOne('own', () => ref('own'))],
  ['other', postOne('other', () => ref('other'))],
  ['field', postOne('field', () => `'${FD}'::uuid`)],
  ['batch', (a) => `${signIn(a)} u := ${ref('own')}; ${readVer('u')}
    ${call(`PERFORM public.batch_post_invoices(jsonb_build_array(jsonb_build_object('invoice_id', u, 'expected_version', COALESCE(t, 'withheld'))), ${key(a, 'batch')});`)}
    v := 'version=' || f0 || ' ' || v || ' status=' || ${status('u')};`],
  // The group map as requireGroupVersions builds it: every member the screen loaded, NULL sent as 'withheld'.
  ['group', (a) => `${signIn(a)} u := ${ref('g1')};
    SET LOCAL ROLE authenticated; r := (SELECT jsonb_object_agg(i.id, COALESCE(public.invoice_postable_version(i), 'withheld'))
      FROM public.invoices_postable i WHERE i.invoice_group_id = '${G}' AND i.deleted_at IS NULL); RESET ROLE;
    t := CASE WHEN r IS NULL THEN NULL WHEN r::text LIKE '%withheld%' THEN NULL ELSE r ->> u::text END; f0 := ${verTag};
    ${call(`PERFORM public.post_invoice_group('${G}', '${a}', COALESCE(r, '{}'::jsonb), ${key(a, 'group')});`)}
    v := 'version=' || f0 || ' ' || v || ' status=' || (SELECT string_agg(status, ',') FROM public.invoices WHERE invoice_group_id = '${G}');`],
  // The group's scope check on its own: every member's real version is sent, whoever cannot read them (Sol r1 MED 5).
  ['group_versions', (a) => `${signIn(a)} r := (SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM public.invoices WHERE invoice_group_id = '${G}');
    ${call(`PERFORM public.post_invoice_group('${G}', '${a}', r, ${key(a, 'gver')});`)}
    v := v || ' status=' || (SELECT string_agg(status, ',') FROM public.invoices WHERE invoice_group_id = '${G}');`],
];
const ACTORS = [['admin', ADMIN], ['rep', REP], ['rep2', REP2], ['driver', DRIVER], ['applicator', APPLICATOR], ['office', OFFICE]];

function probeAll(label) {
  const out = {};
  for (const [name, body] of CASES) {
    for (const [who, uid] of ACTORS) {
      const res = attempt(uid, body(uid));
      assert.match(res, /^ok\|/, `${label} ${name}/${who}: probe itself failed: ${res}`);
      out[`${name}/${who}`] = res.slice(3).replace(/\s+/g, ' ');
    }
  }
  console.log(`[${label}]`);
  for (const [k, v] of Object.entries(out)) console.log(`  ${k.padEnd(18)} ${v.slice(0, 170)}`);
  return out;
}

// Office's side of every case, as the bug left it and as it must be after the fix.
const OFFICE_BEFORE = {
  own: /^version=NULL refused INVOICE_CHANGED_SINCE_LOADED.* status=draft$/,
  other: /^version=NULL refused INVOICE_CHANGED_SINCE_LOADED.* status=draft$/,
  field: /^version=NULL refused INVOICE_CHANGED_SINCE_LOADED.* status=draft$/,
  batch: /^version=NULL .*status=draft$/,
  group: /^version=NULL refused INVOICE_CHANGED_SINCE_LOADED.* status=draft,draft$/,
  group_versions: /^posted status=posted,posted$/,  // M8 already let office post with the right versions
};
const OFFICE_AFTER = {
  own: /^version=current posted status=posted$/,
  other: /^version=current posted status=posted$/,
  field: /^version=current refused OFFICE_FIELD_INVOICE_REFUSED.* status=draft$/,
  batch: /^version=current posted status=posted$/,
  group: /^version=current posted status=posted,posted$/,
  group_versions: /^posted status=posted,posted$/,
};
// Every other role, before and after alike.
const OTHERS = {
  'own/admin': /^version=current posted status=posted$/, 'other/admin': /^version=current posted status=posted$/,
  'group/admin': /^version=current posted status=posted,posted$/, 'batch/admin': /^version=current posted status=posted$/,
  'own/rep': /^version=current posted status=posted$/, 'other/rep': /^version=NULL refused INVOICE_SCOPE_DENIED status=draft$/,
  // Rep 2's group is not in the rep's list at all (row rules), so the screen has no versions to send ...
  'group/rep': /^version=NULL refused (INVOICE_SCOPE_DENIED|INVOICE_VERSION_REQUIRED).* status=draft,draft$/,
  // ... and with every member's real version the group post still refuses the rep by name.
  'group_versions/rep': /^refused INVOICE_SCOPE_DENIED status=draft,draft$/,
  'group_versions/admin': /^posted status=posted,posted$/, 'group_versions/rep2': /^posted status=posted,posted$/,
  'other/rep2': /^version=current posted status=posted$/, 'group/rep2': /^version=current posted status=posted,posted$/,
  'own/rep2': /^version=NULL refused INVOICE_SCOPE_DENIED status=draft$/,
};
// Crew roles: no version and a role refusal; nothing posted.
for (const [n] of CASES) for (const w of ['driver', 'applicator']) OTHERS[`${n}/${w}`] = /^(version=NULL )?refused .*(INSUFFICIENT_ROLE|not authorized|permission denied|role).* status=draft(,draft)?$/i;

function check(out, officeWant, label) {
  const failures = [];
  for (const [k, re] of Object.entries(OTHERS)) if (!re.test(out[k])) failures.push(`${k}: expected ${re}, got ${out[k]}`);
  for (const [n, re] of Object.entries(officeWant)) if (!re.test(out[`${n}/office`])) failures.push(`${n}/office: expected ${re}, got ${out[`${n}/office`]}`);
  assert.deepEqual(failures, [], `${label}:\n  ${failures.join('\n  ')}`);
}
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.endsWith('/office')));

// Office never reads cost: the cost columns stay refused, the view has none, and Office's version is the admin's.
function costChecks() {
  const res = attempt(OFFICE, `${signIn(OFFICE)}
    BEGIN ${asUser(`n := (SELECT count(*) FROM (SELECT total_cost_cents FROM public.invoices LIMIT 1) x);`)} f1 := 'readable'; EXCEPTION WHEN insufficient_privilege THEN f1 := 'refused'; END;
    BEGIN ${asUser(`n := (SELECT count(*) FROM (SELECT cost_cents FROM public.invoice_items LIMIT 1) x);`)} f2 := 'readable'; EXCEPTION WHEN insufficient_privilege THEN f2 := 'refused'; END;
    u := ${ref('own')}; ${readVer('u')} r := to_jsonb(t);
    ${signIn(ADMIN)} ${readVer('u')}
    v := f1 || ' ' || f2 || ' same=' || (r = to_jsonb(t) AND t IS NOT NULL)::text;`);
  assert.equal(res, 'ok|refused refused same=true', `office cost checks: ${res}`);
  const cols = scalar(`SELECT COALESCE(string_agg(column_name, ','), '') FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invoices_postable' AND column_name ~* '(cost|margin|profit)';`);
  assert.equal(cols, '', `invoices_postable must carry no cost column: ${cols}`);
  assert.ok(!LEAKS.test(scalar(`SELECT pg_get_functiondef('public.invoice_postable_version(public.invoices_postable)'::regprocedure);`).replace(/total_cost_cents/g, '')),
    'the version function returns no cost value');
}

const reuse = process.env.OFFICE_POST_VERSION_REUSE === '1';
if (reuse && !/^crx-undo-paths-/.test(process.env.UNDO_PATHS_CONTAINER || '')) {
  throw new Error('OFFICE_POST_VERSION_REUSE needs UNDO_PATHS_CONTAINER naming a throwaway proof container (crx-undo-paths-*)');
}

async function main() {
  if (!reuse) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  seedAll();
  // ---------- BEFORE (red: B18) ----------
  const before = probeAll('Before');
  check(before, OFFICE_BEFORE, 'before the fix (B18 must reproduce)');
  console.log('[before] B18 reproduced: Office reads NULL and every post is refused INVOICE_CHANGED_SINCE_LOADED');

  // ---------- APPLY ----------
  assert.match(run(candidate).stderr, /OFFICE_POST_VERSION_PREFLIGHT: run this file as one transaction/, 'autocommit apply must refuse');
  const applied = run(candidate, ['-1']);
  assert.equal(applied.status, 0, `the file must apply:\n${applied.stderr}`);
  assert.match(run(candidate, ['-1']).stderr, /OFFICE_POST_VERSION_PREFLIGHT: invoice_postable_version is not the reviewed/, 'a second apply must refuse');

  // ---------- AFTER (green) ----------
  const after = probeAll('After');
  check(after, OFFICE_AFTER, 'after the fix');
  assert.deepEqual(strip(after), strip(before), 'no other role\'s outcome moved');
  costChecks();

  // ---------- ROLLBACK ----------
  assert.match(run(reverse).stderr, /OFFICE_POST_VERSION_REVERSE: run this file as one transaction/, 'autocommit reverse must refuse');
  const back = run(reverse, ['-1']);
  assert.equal(back.status, 0, `the reverse must apply:\n${back.stderr}`);
  const reversed = probeAll('After the reverse');
  check(reversed, OFFICE_BEFORE, 'after the reverse (B18 returns)');
  assert.match(run(reverse, ['-1']).stderr, /OFFICE_POST_VERSION_REVERSE: invoice_postable_version is not the 20270411100000/, 'reverse refuses when not applied');
  // The check-to-replace race (Sol r2 HIGH), on the old definition: the file locks before it checks.
  const raced = await race(candidate);
  assert.match(raced, /^safe: /, `a concurrent change was replaced unseen: ${raced}`);
  if (scalar(`SELECT prosrc LIKE '%''office''%' FROM pg_proc WHERE oid = 'public.invoice_postable_version(public.invoices_postable)'::regprocedure;`) === 't') {
    assert.equal(run(reverse, ['-1']).status, 0, 'back to the old definition after the race');
  }
  // One session, apply then reverse (each its own transaction): the temporary fingerprint helper is re-created, not
  // duplicated (Sol r1 LOW 7).
  const oneSession = run(`BEGIN;\n${candidate}\nCOMMIT;\nBEGIN;\n${reverse}\nCOMMIT;\n`);
  assert.equal(oneSession.status, 0, `apply then reverse in one session must work:\n${oneSession.stderr}`);
  const again = run(candidate, ['-1']);
  assert.equal(again.status, 0, `the file must re-apply after the reverse:\n${again.stderr}`);
  if (reuse) assert.equal(run(reverse, ['-1']).status, 0, 'leave a reused container as found');
  console.log('OFFICE_POST_VERSION_PROOF_PASS');
}

try { await main(); } finally { if (!reuse && process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
