#!/usr/bin/env node
/**
 * Real-schema proof for 20270503150000_split_billing_leaves_off_unsprayed_fields.sql (#3269; Mason, 2026-12-25: "Leave Jones off").
 * Builds the production baseline plus every later migration before the candidate, Cancel draft (20270502120000) and the date
 * sprayed (20270502210000) among them, in a network-disabled PostgreSQL container, then:
 *   BEFORE (red): two growers, one field filed at 0 acres: leaving it off is refused, and 40 acres typed for it are billed.
 *   REFUSALS:     statement by statement, a changed body, no Cancel draft yet, and a draft saved before that holds the field at 0
 *                 acres, until an admin cancels it: nothing changes.
 *   APPLY:        it applies once, as one message with its ledger row; a second apply is refused.
 *   AFTER:        the smoke passes; jobs with every field above 0, or with no acres on record, are billed to the cent as before.
 *   PHONE JOB:    no planned acres, no product, completed on the phone with no acres sent: billed to the cent as before.
 *   CHANGED JOB:  a field without a row on the record, a sprayed field taken off the job, chemicals changed, nothing sprayed: refused.
 *   ORDER:        the field at 0 acres is named before grower-share and payer checks, after role, ownership and already billed.
 *   WITH 20270502120000: saving a draft again, the answer to a repeated save, posting, Cancel draft and what follows it.
 *   REVERSE:      refused, it leaves the change in place, whether or not psql stops on errors; run, the earlier body is back.
 *
 * Run: node scripts/smoke/prove-split-billing-leaves-off-unsprayed-fields-real-schema.mjs   (needs Docker; never touches live)
 * Prints SPLIT_BILLING_UNSPRAYED_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyAsOneMessage, asUser, attempt, buildContainer, docker, id, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } from './undo-paths/harness.mjs';

const CANDIDATE = '20270503150000_split_billing_leaves_off_unsprayed_fields.sql';
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const MIGRATION = read(`supabase/migrations/${CANDIDATE}`);
const REVERSE = read('scripts/smoke/split-billing-leaves-off-unsprayed-fields-reverse.sql');
// The read-only queries of the release order are run from the migration record itself.
const QUERIES = [...read(`docs/reference/migrations.d/${CANDIDATE.replace('.sql', '.md')}`).matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]);
const SMOKE = read('scripts/smoke/smoke-split-billing-leaves-off-unsprayed-fields.sql');
const BEFORE = '64acc9fc21ce7d251c34cefde4ac3ff9', AFTER = 'c4ec2bd16bedda2a38026a3ca5530772';
const IMPL = 'public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)';

/** Runs the undo file as it is meant to be run: psql -f, no -1. With `carryOn` psql does not stop on errors. */
const undo = (text, carryOn = false) => applyFile(text, 'undo.sql', { oneTransaction: false, carryOn });
function applyFile(text, name, { oneTransaction = true, carryOn = false } = {}) {
  const host = path.join(tmpdir(), `suf-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/suf-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', `ON_ERROR_STOP=${carryOn ? 0 : 1}`,
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/suf-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const runSmoke = (text) => (/ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
  { input: text, allowFailure: true }).stderr)?.[1] ?? '(no error raised)').trim();
/** Only the jobs this change must not touch: every field above 0, and no acres on record. */
const UNCHANGED = SMOKE.replace('ORDER BY no LOOP', 'WHERE no > 2 ORDER BY no LOOP');
const body = () => scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${IMPL}'::regprocedure;`);
const access = () => scalar(`SELECT proacl::text || proowner::regrole || prosecdef || proconfig::text FROM pg_proc WHERE oid = '${IMPL}'::regprocedure;`);

const SMITH = id('c1'), JONES = id('c2'), SMITHS = id('f1'), JONESS = id('f2'), NO_ACRES = [id('f3'), id('f4')], PRODUCT = id('e1');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
let n = 0;
/** Smith's field sprayed 30 acres; Jones's 40-acre field filed at `jones` acres. */
function job(jones = '0') {
  n += 1;
  const j = id((0xd000 + n).toString(16));
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path)
      VALUES ('${j}', 'SUF-${n}', '${SMITH}', ${TODAY}, 'in_progress', '${USERS.admin}', 80, 'at_completion');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${j}', '${SMITHS}', 40, 0), ('${j}', '${JONESS}', 40, 1);`);
  const filed = JSON.stringify([{ field_id: SMITHS, acres_applied: '30' }, { field_id: JONESS, acres_applied: jones }]);
  ok(attempt(USERS.admin, asUser(`r := public.complete_job('${j}', jsonb_build_object('sprayed_on', ${TODAY}, 'field_acres', '${filed}'::jsonb), '${USERS.admin}', 'suf-c-${j}');`), { commit: true }));
  return j;
}
/** A spray job with no planned acres and no product, completed on the phone from a card that lists no fields: it sends no acres. */
function phoneJob() {
  n += 1;
  const j = id((0xd000 + n).toString(16));
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, applicator_id)
      VALUES ('${j}', 'SUF-${n}', '${SMITH}', ${TODAY}, 'in_progress', '${USERS.admin}', NULL, 'at_completion', '${USERS.applicator}');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${NO_ACRES.map((x, i) => `('${j}', '${x}', NULL, ${i})`).join(', ')};`);
  ok(attempt(USERS.applicator, asUser(`r := public.complete_job('${j}', '{"field_acres":[]}'::jsonb, '${USERS.applicator}', 'suf-c-${j}');`), { commit: true }));
  // The record has its two fields at 0 acres, and says it kept no acres: that is what lets the split bill it.
  assert.equal(scalar(`SELECT concat_ws('/', count(*), sum(arf.acres), count(ar.sprayed_revision), count(ar.planned_acres)) FROM public.application_records ar JOIN public.application_record_fields arf ON arf.application_record_id = ar.id WHERE ar.source_id = '${j}';`), '2/0/0/0');
  return j;
}
const PHONE = { [NO_ACRES[0]]: 30, [NO_ACRES[1]]: 40 };
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const BOTH = { [SMITHS]: 30, [JONESS]: 40 }, ONE = { [SMITHS]: 30 };
/** A split save as the page sends it, committed. Returns the answer, or `refused: <message>`. */
function save(j, acres, key, { set = null, uid = USERS.rep, cents = 10001, commit = true } = {}) {
  const fields = JSON.stringify(Object.entries(acres).map(([field_id, applied_acres]) => ({ field_id, applied_acres })));
  const lines = JSON.stringify([{ line_kind: 'flat_fee', description: 'Invented fee', source_flat_cents: cents }]);
  const raw = attempt(uid, `${asUser(`r := public.save_field_app_split_invoice(${set ? `'${set}'` : 'NULL'}, '${j}', jsonb_build_object('invoice_date', ${TODAY}, 'salesman_id', '${USERS.rep}'), '${fields}'::jsonb, '${lines}'::jsonb, '${uid}', NULL, '${key}');`)} v := r::text;`, { commit });
  return raw.startsWith('ok|') ? JSON.parse(raw.slice(3)) : `refused: ${raw.slice(raw.indexOf('|') + 1)}`;
}
const billed = (j) => scalar(`SELECT coalesce(string_agg(c.farm_name || ' ' || i.total_amount_cents || ' ' || i.status, ', ' ORDER BY c.farm_name), 'nobody')
  FROM public.invoices i JOIN public.field_app_billing_sets s ON s.id = i.field_app_billing_set_id JOIN public.customers c ON c.id = i.customer_id WHERE s.source_job_id = '${j}' AND i.deleted_at IS NULL;`);
const jobStatus = (j) => scalar(`SELECT status FROM public.jobs WHERE id = '${j}';`);
const versions = (set) => scalar(`SELECT jsonb_object_agg(id::text, public._invoice_post_version(id))::text FROM public.invoices WHERE field_app_billing_set_id = '${set}' AND deleted_at IS NULL AND invoice_group_id IS NOT NULL;`);
/** An admin cancels a draft split, as the page does. Returns how many invoices were cancelled. */
const cancelDraft = (set, key) => JSON.parse(ok(attempt(USERS.admin, `${asUser(`r := public.cancel_field_app_split_draft('${set}', '${versions(set)}'::jsonb, 'proof', '${USERS.admin}', '${key}');`)} v := r::text;`, { commit: true }))).cancelled_count;

/** An admin voids every invoice of a posted split. */
const voidPosted = (set) => {
  for (const [i, inv] of Object.keys(JSON.parse(versions(set))).entries()) {
    ok(attempt(USERS.admin, `${asUser(`r := to_jsonb(public.void_invoice('${inv}', 'proof', 'suf-v${i}'));`)}`, { commit: true }));
  }
};

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${SMITH}', 'Smith', 1, true), ('${JONES}', 'Jones', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${SMITHS}', '${SMITH}', 'Home quarter', 40, true), ('${JONESS}', '${JONES}', 'Creek field', 40, true),
      ('${NO_ACRES[0]}', '${SMITH}', 'New ground', NULL, true), ('${NO_ACRES[1]}', '${JONES}', 'Old ground', NULL, true);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', 'Invented product', 'liquid', 'Gal', 'Gal', 'Gal', 5, 15, 15, 15, 1, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${SMITHS}', '${SMITH}', 100, true), ('${JONESS}', '${JONES}', 100, true),
      ('${NO_ACRES[0]}', '${SMITH}', 100, true), ('${NO_ACRES[1]}', '${JONES}', 100, true);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname IN ('cancel_field_app_split_draft', '_field_invoice_date_sprayed_20270502');"), '2');
  assert.equal(body(), BEFORE);
  const wasAccess = access();

  // ── Before ────────────────────────────────────────────────────────────────
  const old = job();
  assert.match(save(old, ONE, 'suf-b1'), /^refused: SPLIT_JOB_FIELDS_INCOMPLETE/);
  assert.match(save(old, { ...ONE, [JONESS]: 0 }, 'suf-b2'), /^refused: SPLIT_ZERO_ACRES/);
  assert.equal(typeof save(old, BOTH, 'suf-b3', { commit: false }), 'object');
  console.log('[before] Jones filed at 0 acres: leaving the field off is refused, 0 acres is refused, and 40 typed acres are billed');
  assert.match(runSmoke(SMOKE), /SMOKE_FAIL: job 1, refusal 1: accepted/);
  assert.notEqual(UNCHANGED, SMOKE);
  assert.equal(runSmoke(UNCHANGED), 'SMOKE_PASS_ROLLBACK');
  console.log('[before] the amounts of a job with every field above 0, and of one with no acres on record, are as the smoke expects');

  const phoneBefore = phoneJob(), phoneSet = save(phoneBefore, PHONE, 'suf-ph1').billing_set_id;
  const phoneBilled = billed(phoneBefore);
  assert.equal(phoneBilled, 'Jones 5715 draft, Smith 4286 draft');
  // Two splits the earlier body takes, with the field at 0 acres in them. The second is posted.
  const early = [job(), job()], earlySets = early.map((j, i) => save(j, BOTH, `suf-e${i}`).billing_set_id);
  assert.equal(billed(early[0]), 'Jones 5715 draft, Smith 4286 draft');
  const group = scalar(`SELECT invoice_group_id FROM public.field_app_billing_sets WHERE id = '${earlySets[1]}';`);
  ok(attempt(USERS.rep, asUser(`r := to_jsonb(public.post_invoice_group('${group}', '${USERS.rep}', '${versions(earlySets[1])}'::jsonb, 'suf-ep'));`), { commit: true }));
  assert.equal(billed(early[1]), 'Jones 5715 posted, Smith 4286 posted');

  // ── Refusals and apply ────────────────────────────────────────────────────
  assert.equal(QUERIES.length, 3);
  // The phone job's draft is not counted: its record kept no acres. The posted split is: it could be unposted and posted again.
  for (const left of [2, 1]) {
    assert.equal(scalar(QUERIES[0]), String(left));
    // Two invoices each: the whole split is cleared, not only the grower at 0 acres.
    assert.equal(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'], { input: QUERIES[1] }).stdout.trim().split('\n').length, left * 2);
    assert.match(applyFile(MIGRATION, 'drafts.sql').out, new RegExp(`PREFLIGHT: ${left} split\\(s\\) not voided or cancelled hold a field`));
    assert.throws(() => applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)), new RegExp(`${left} split\\(s\\) not voided`));
    assert.equal(body(), BEFORE);
    assert.equal(scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20270503150000';"), '0');
    if (left === 2) voidPosted(earlySets[1]);
    else cancelDraft(earlySets[0], 'suf-ec1');
  }
  assert.equal(scalar(QUERIES[0]), '0');
  assert.match(scalar(QUERIES[2].replace('<time the apply finished>', 'now')), /^\d+$/);
  console.log('[splits before] a posted and a draft split holding the field at 0 acres are counted, and the file does not apply; after a void and Cancel draft it does');
  assert.match(applyFile(MIGRATION, 'auto.sql', { oneTransaction: false }).out, /SPLIT_UNSPRAYED_NOT_IN_TRANSACTION/);
  for (const [from, to, why] of [[BEFORE, '0'.repeat(32), /PREFLIGHT: public\._save_field_app_split_invoice_impl\(.*is not the reviewed/], [AFTER, '0'.repeat(32), /POSTFLIGHT: the split save/],
    ["'public.cancel_field_app_split_draft(", "'public.not_there_yet(", /PREFLIGHT: public\.not_there_yet\(.*is not the reviewed/]]) {
    assert.ok(MIGRATION.includes(from), from);
    assert.match(applyFile(MIGRATION.replace(from, to), 'drift.sql').out, why);
  }
  const DROP_TRIGGER = 'DROP TRIGGER ab_field_invoice_date_sprayed ON public.invoices;';
  // Never fires, and never fires for a field invoice: the word 'public.' stands in a value, not in a name.
  const withCondition = (when) => `${DROP_TRIGGER} CREATE TRIGGER ab_field_invoice_date_sprayed BEFORE INSERT OR UPDATE OF application_date, job_id ON public.invoices
    FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION public._field_invoice_date_sprayed_20270502();`;
  const otherConditions = ['false', "NEW.invoice_type = 'public.field_application' AND NEW.job_id IS NOT NULL AND NEW.status IN ('draft', 'unposted')"].map(withCondition);
  for (const change of ['ALTER TABLE public.invoices DISABLE TRIGGER ab_field_invoice_date_sprayed;', DROP_TRIGGER, ...otherConditions]) {
    assert.match(applyFile(`${change}\n${MIGRATION}`, 'trigger.sql').out, /PREFLIGHT: the trigger that dates an invoice by the day sprayed is missing, off or not the reviewed one/, change);
  }
  // The undo is a transaction of its own: refused, it changes nothing, also when psql goes on after an error.
  for (const carryOn of [false, true]) assert.match(undo(REVERSE, carryOn).out, /SPLIT_UNSPRAYED_REVERSE_PREFLIGHT/);
  assert.equal(body(), BEFORE);
  applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(body(), AFTER);
  assert.equal(access(), wasAccess);
  assert.match(applyFile(MIGRATION, 'again.sql').out, /PREFLIGHT/);
  console.log('[apply] applied once, owner, grants and settings unchanged; statement by statement, a changed body, no Cancel draft, the date trigger off, gone or with another condition, a second apply and an early undo are refused');

  // ── After ─────────────────────────────────────────────────────────────────
  assert.equal(runSmoke(SMOKE), 'SMOKE_PASS_ROLLBACK');
  assert.equal(runSmoke(UNCHANGED), 'SMOKE_PASS_ROLLBACK');
  console.log('[after] SMOKE_PASS_ROLLBACK; the two unchanged jobs give the same cents as before');

  // The phone job, saved again and saved new.
  assert.equal(save(phoneBefore, PHONE, 'suf-ph2', { set: phoneSet }).billing_set_id, phoneSet);
  assert.equal(billed(phoneBefore), phoneBilled);
  const phoneAfter = phoneJob();
  assert.match(save(phoneAfter, { [NO_ACRES[0]]: 30 }, 'suf-ph3'), /^refused: SPLIT_JOB_FIELDS_INCOMPLETE: this job also has Old ground \(Jones\)\./);
  save(phoneAfter, PHONE, 'suf-ph4');
  assert.equal(billed(phoneAfter), phoneBilled);
  console.log(`[phone job] no planned acres, no product, no acres sent: ${phoneBilled} before and after`);

  // A job that no longer matches its record. Each change is made as the older rows were, under the app's own locks.
  const changed = (sql, filed) => { const j = job(filed); psql(`SET session_replication_role = replica; ${sql(j)}`); return j; };
  const refusedAs = {
    'a field with no row on the record': [changed((j) => `INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${j}', '${NO_ACRES[0]}', 10, 2);`), ONE, /^refused: JOB_CHANGED_AFTER_COMPLETION/],
    'a sprayed field taken off the job': [changed((j) => `DELETE FROM public.job_fields WHERE job_id = '${j}' AND field_id = '${JONESS}';`, '10'), ONE, /^refused: JOB_CHANGED_AFTER_COMPLETION/],
    'a chemical added': [changed((j) => `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES ('${j}', '${PRODUCT}', 5, 'Gal', 1500, 500, 0, false);`), ONE, /^refused: JOB_CHANGED_AFTER_COMPLETION/],
    'planned acres, nothing sprayed': [changed((j) => `UPDATE public.application_record_fields SET acres = 0 WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_id = '${j}');`), BOTH, /^refused: NOTHING_SPRAYED/],
  };
  for (const [what, [j, acres, why]] of Object.entries(refusedAs)) {
    assert.match(save(j, acres, `suf-ch-${j}`), why, what);
    assert.equal(billed(j), 'nobody', what);
    assert.equal(jobStatus(j), 'completed', what);
  }
  console.log(`[changed job] refused, nothing saved: ${Object.keys(refusedAs).join('; ')}`);

  const typed = save(old, BOTH, 'suf-a0');
  assert.equal(typed, "refused: SPLIT_FIELD_NOT_SPRAYED: this job's spray record has 0 acres for Creek field (Jones), so it is not billed. Remove it from the split, then save again. Nothing was saved.");
  assert.match(save(old, { [JONESS]: 40 }, 'suf-a0b'), /^refused: SPLIT_FIELD_NOT_SPRAYED/);
  assert.equal(billed(old), 'nobody');
  assert.equal(jobStatus(old), 'completed');
  // The page keeps its key after a refusal: the corrected request goes through under the same one.
  const first = save(old, ONE, 'suf-a0');
  assert.equal(billed(old), 'Smith 10001 draft');
  assert.equal(jobStatus(old), 'invoiced');
  console.log(`[Smith and Jones] ${typed}\n[Smith and Jones] without Jones: billed ${billed(old)}`);

  // 20270502120000's paths on a split that leaves a field off.
  assert.deepEqual(save(old, ONE, 'suf-a0'), first);
  assert.match(save(old, ONE, 'suf-a0', { cents: 20003 }), /^refused: .*IDEMPOTENCY/);
  assert.equal(save(old, ONE, 'suf-a1', { set: first.billing_set_id, cents: 20003 }).billing_set_id, first.billing_set_id);
  assert.equal(billed(old), 'Smith 20003 draft');
  assert.match(save(old, BOTH, 'suf-a2', { set: first.billing_set_id }), /^refused: SPLIT_FIELD_NOT_SPRAYED/);
  assert.equal(billed(old), 'Smith 20003 draft');
  console.log('[lost reply, save again] a repeated save returns its first answer, a changed one under that key is refused, and the draft can be saved again');
  // What is said first: a grower's own price on the field, which the split does not take, is not in the way of the field's name.
  // Only an older row can hold such a price, so the check that refuses new ones is off while this row is in place.
  const noPrice = scalar("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'field_billing_defaults_no_per_acre_price';");
  const order = job();
  psql(`ALTER TABLE public.field_billing_defaults DROP CONSTRAINT field_billing_defaults_no_per_acre_price; SET session_replication_role = replica; UPDATE public.field_billing_defaults SET price_override_cents = 500 WHERE field_id = '${JONESS}';`);
  assert.match(save(order, BOTH, 'suf-o1'), /^refused: SPLIT_FIELD_NOT_SPRAYED: .*Creek field/);
  save(order, ONE, 'suf-o2');
  assert.equal(billed(order), 'Smith 10001 draft');
  psql(`SET session_replication_role = replica; UPDATE public.field_billing_defaults SET price_override_cents = NULL WHERE field_id = '${JONESS}'; ALTER TABLE public.field_billing_defaults ADD CONSTRAINT field_billing_defaults_no_per_acre_price ${noPrice};`);
  assert.match(save(old, BOTH, 'suf-o3', { uid: USERS.applicator }), /^refused: Not authorized/);
  assert.match(save(old, BOTH, 'suf-o4'), /^refused: SPLIT_JOB_ALREADY_BILLED/);
  psql(`SET session_replication_role = replica; UPDATE public.invoices SET salesman_id = '${USERS.admin}' WHERE field_app_billing_set_id = '${first.billing_set_id}';`);
  assert.match(save(old, BOTH, 'suf-o5', { set: first.billing_set_id }), /^refused: SPLIT_SET_NOT_OWNED/);
  psql(`SET session_replication_role = replica; UPDATE public.invoices SET salesman_id = '${USERS.rep}' WHERE field_app_billing_set_id = '${first.billing_set_id}';`);
  console.log('[order] the field at 0 acres is named before the grower-share refusal, and after role, ownership and already billed');
  assert.equal(cancelDraft(first.billing_set_id, 'suf-x1'), 1);
  assert.equal(billed(old), 'nobody');
  assert.equal(jobStatus(old), 'completed');
  assert.match(save(old, ONE, 'suf-a3', { set: first.billing_set_id }), /^refused: SPLIT_DRAFT_CLOSED/);
  assert.match(save(old, ONE, 'suf-a4'), /^refused: SPLIT_JOB_ALREADY_BILLED/);
  console.log('[cancel] an admin cancels the draft, the job is open to bill as a regular field invoice, and the split stays closed');

  const posted = job(), p = save(posted, ONE, 'suf-p1');
  ok(attempt(USERS.rep, asUser(`r := to_jsonb(public.post_invoice_group('${p.invoice_group_id}', '${USERS.rep}', '${versions(p.billing_set_id)}'::jsonb, 'suf-p2'));`), { commit: true }));
  assert.equal(billed(posted), 'Smith 10001 posted');
  const sprayed = job('10');
  assert.match(save(sprayed, ONE, 'suf-q1'), /^refused: SPLIT_JOB_FIELDS_INCOMPLETE: this job also has Creek field \(Jones\)\./);
  save(sprayed, { ...ONE, [JONESS]: 10 }, 'suf-q2');
  assert.equal(billed(sprayed), 'Jones 2500 draft, Smith 7501 draft');
  console.log(`[post] ${billed(posted)}; with Jones at 10 acres, leaving Jones off is refused and both are billed: ${billed(sprayed)}`);

  // ── Reverse ───────────────────────────────────────────────────────────────
  const drifted = REVERSE.replace(AFTER, '0'.repeat(32));
  assert.notEqual(drifted, REVERSE);
  for (const [text, why] of [[drifted, /REVERSE_PREFLIGHT/], [REVERSE.replace(BEFORE, '0'.repeat(32)), /REVERSE_POSTFLIGHT/]]) {
    for (const carryOn of [false, true]) assert.match(undo(text, carryOn).out, why);
    assert.equal(body(), AFTER);
    assert.equal(access(), wasAccess);
  }
  const rows = billed(posted);
  const rev = undo(REVERSE);
  assert.equal(rev.status, 0, rev.out);
  assert.equal(body(), BEFORE);
  assert.equal(access(), wasAccess);
  assert.equal(billed(posted), rows);
  assert.match(runSmoke(SMOKE), /SMOKE_FAIL: job 1, refusal 1: accepted/);
  assert.match(undo(REVERSE, true).out, /SPLIT_UNSPRAYED_REVERSE_PREFLIGHT/);
  assert.equal(body(), BEFORE);
  console.log('[reverse] the earlier body, owner and grants are back, no invoice changed, a second undo is refused');

  console.log('\nSPLIT_BILLING_UNSPRAYED_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
