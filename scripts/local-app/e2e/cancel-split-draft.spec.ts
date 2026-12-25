import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';

// #4430: Cancel draft on a saved, unposted split invoice, through the real page and the real local database functions.
// Invented farms, fields and jobs stay in the throwaway local database.
const CANCEL = '**/rest/v1/rpc/cancel_field_app_split_draft*';
const FLAG = 'per_line_split_billing_enabled';
let flagBefore = '';
test.describe.configure({ timeout: 90_000 });

test.beforeAll(() => {
  flagBefore = localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key='${FLAG}';`);
  localSql(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${FLAG}', 'true')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value='true';`);
});
test.afterAll(() => {
  localSql(flagBefore === ''
    ? `DELETE FROM public.app_settings WHERE setting_key='${FLAG}';`
    : `UPDATE public.app_settings SET setting_value=${flagBefore} WHERE setting_key='${FLAG}';`);
});
// The server allows five invoice deletes a minute for one person; each test starts with a clean count.
test.beforeEach(() => { localSql(`DELETE FROM public.rate_limits WHERE action_name = 'delete_invoices'; DELETE FROM public.rate_limit_log WHERE operation = 'delete_invoices';`); });

async function signIn(page: Page, email = process.env.LOCAL_TEST_EMAIL!) {
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

/** Calls a database function as the person signed in on this page. */
const rpc = (page: Page, name: string, args: Record<string, unknown>) => page.evaluate(async ([name, args]) => {
  const { supabaseUntyped } = await import(/* @vite-ignore */ '/src/lib/db.ts');
  // eslint-disable-next-line local-rules/require-assert-rpc-result -- the raw reply is what each test checks
  const { data, error } = await supabaseUntyped.rpc(name as string, args as Record<string, unknown>);
  return { data: data as unknown, error: error?.message ?? null };
}, [name, args] as const);

/** The server refuses to delete one invoice of a split, so one is removed underneath, as before that rule. */
async function removeOne(page: Page, s: Split) {
  const direct = await rpc(page, 'delete_invoices', { p_invoice_ids: [s.ids[0]], p_performed_by: s.actor, p_idempotency_key: randomUUID() });
  expect(direct.error).toMatch(/SPLIT_DRAFT_USE_CANCEL/);
  localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.invoices SET deleted_at = now() WHERE id = '${s.ids[0]}'; COMMIT;`);
}

interface Split { set: string; group: string; ids: string[]; field: string; actor: string; job: string | null; payers: string[] }

/** A completed job on this field, with a commission recipient. */
function seedJob(fieldId: string, recipient: string) {
  const job = randomUUID();
  localSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, commission_split)
      SELECT '${job}', 'INVENTED-${job.slice(0, 8)}', customer_id, (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', 100,
        '{"splits":[{"recipient":"","recipient_user_id":"${recipient}","percentage":100}]}'::jsonb FROM public.fields WHERE id = '${fieldId}';
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${job}', '${fieldId}', 100);
    UPDATE public.jobs SET status = 'in_progress' WHERE id = '${job}';
    UPDATE public.jobs SET status = 'completed' WHERE id = '${job}';`);
  return job;
}

const saveArgs = (field: string, actor: string, job: string | null, key: string) => ({
  p_billing_set_id: null, p_source_job_id: job,
  p_invoice: { invoice_date: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }), salesman_id: actor },
  p_fields: [{ field_id: field, applied_acres: 100 }],
  p_lines: [{ line_kind: 'flat_fee', description: 'Invented fee', source_flat_cents: 10001 }],
  p_performed_by: actor, p_application_service_id: null, p_idempotency_key: key,
});

/** Saves a real split draft as the person signed in: this many payers, with or without a job. */
async function makeSplit(page: Page, payerCount: number, withJob = false): Promise<Split> {
  const tag = randomUUID().slice(0, 8);
  const seeded = await page.evaluate(async ([tag, payerCount]) => {
    const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const { data: auth } = await supabase.auth.getUser();
    const payers: string[] = [];
    for (let i = 0; i < Number(payerCount); i += 1) {
      const { data, error } = await supabase.from('customers').insert({ farm_name: `Farm ${i + 1} ${tag} (invented)` }).select('id').single();
      if (error || !data) throw new Error(error?.message ?? 'no customer');
      payers.push(data.id);
    }
    const { data: f, error } = await supabase.from('fields').insert({ customer_id: payers[0], field_name: `Field ${tag} (invented)` }).select('id').single();
    if (error || !f) throw new Error(error?.message ?? 'no field');
    const base = Math.floor(100_000_000 / payers.length);
    const share = (i: number) => (i === 0 ? 100_000_000 - base * (payers.length - 1) : base);
    const r = await supabase.rpc('set_field_billing_split', {
      p_field_id: f.id, p_effective_from: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }), p_reason: 'invented', p_idempotency_key: `seed-${tag}`,
      p_payers: payers.map((customer_id, i) => ({ customer_id, product_share_micro_pct: share(i), application_share_micro_pct: share(i) })),
    });
    if (r.error) throw new Error(r.error.message);
    return { field: f.id as string, payers, actor: auth.user!.id };
  }, [tag, String(payerCount)] as const);
  const job = withJob ? seedJob(seeded.field, seeded.actor) : null;
  const saved = await rpc(page, 'save_field_app_split_invoice', saveArgs(seeded.field, seeded.actor, job, `save-${tag}`));
  expect(saved.error).toBeNull();
  const data = saved.data as { billing_set_id: string; invoice_group_id: string; invoice_ids: string[] };
  expect(data.invoice_ids).toHaveLength(payerCount);
  if (job) localSql(`UPDATE public.commissions SET commission_amount = 12.34 WHERE job_id = '${job}' AND deleted_at IS NULL;`);
  return { set: data.billing_set_id, group: data.invoice_group_id, ids: data.invoice_ids, ...seeded, job };
}

const list = (ids: string[]) => ids.map((id) => `'${id}'`).join(',');
/** What this split left in every place the cancel could touch. */
const books = (s: Split) => {
  const one = (sql: string) => localSql(sql);
  return {
    invoices: one(`SELECT string_agg(status || ':' || (deleted_at IS NOT NULL), ',' ORDER BY id) FROM invoices WHERE field_app_billing_set_id = '${s.set}';`),
    cents: one(`SELECT sum(total_amount_cents) FROM invoices WHERE field_app_billing_set_id = '${s.set}';`),
    set: one(`SELECT md5(to_jsonb(b)::text) FROM field_app_billing_sets b WHERE id = '${s.set}';`),
    lines: one(`SELECT md5(string_agg(to_jsonb(l)::text, '' ORDER BY id)) FROM field_app_billing_lines l WHERE billing_set_id = '${s.set}';`),
    job: s.job ? one(`SELECT status || ':' || (invoice_id IS NOT NULL) FROM jobs WHERE id = '${s.job}';`) : '',
    commissions: s.job ? one(`SELECT string_agg(status || ':' || commission_amount::numeric(12,2), ',' ORDER BY id) FROM commissions WHERE job_id = '${s.job}';`) : '',
    audits: one(`SELECT count(*) FROM financial_audit_log WHERE operation_type = 'invoice_deleted' AND entity_id IN (${list(s.ids)});`),
    // Counts only entries kept on the invoice's own customer and naming that invoice.
    reasons: one(`SELECT string_agg(reason || ' x' || n, '|') FROM (SELECT split_part(a.description, 'Reason: ', 2) AS reason, count(*) AS n
      FROM activity_feed a JOIN invoices i ON i.id = a.related_entity_id AND i.customer_id = a.customer_id AND position(i.invoice_number IN a.description) > 0
      WHERE a.event_type = 'field_app_split_draft_cancelled' AND i.id IN (${list(s.ids)}) GROUP BY 1) t;`),
    customers: one(`SELECT md5(string_agg(to_jsonb(c)::text, '' ORDER BY id)) FROM customers c WHERE id IN (${list(s.payers)});`),
    owed: one(`SELECT coalesce(sum(balance_cents), 0) FROM invoices WHERE customer_id IN (${list(s.payers)}) AND status IN ('posted', 'overdue') AND deleted_at IS NULL;`),
  };
};
const all = (n: number, state: string) => Array(n).fill(state).join(',');

const openButton = (page: Page) => page.getByRole('button', { name: 'Cancel draft', exact: true });
const postButton = (page: Page) => page.getByRole('button', { name: 'Post', exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
async function openSplit(page: Page, s: Split) {
  await page.goto(`/split-billing/${s.set}`);
  await expect(page.getByRole('heading', { name: 'Split Billing — Saved Draft' })).toBeVisible();
  await expect(postButton(page)).toBeEnabled();
}
async function fillReason(page: Page, reason: string) {
  await openButton(page).click();
  await dialog(page).getByLabel('Reason').fill(reason);
}
const submit = (page: Page) => dialog(page).getByRole('button', { name: 'Cancel draft' });
async function expectCancelled(page: Page) {
  await expect(page.getByRole('heading', { name: 'Split Billing — Cancelled' })).toBeVisible();
  await expect(page.getByText(/This split was cancelled, so there is nothing to post/)).toBeVisible();
  for (const name of [/^Post/, /Save Draft/, /Cancel draft/]) await expect(page.getByRole('button', { name })).toHaveCount(0);
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
/** The second window: posts the split the way its own page does. */
async function postElsewhere(page: Page, s: Split) {
  const versions = await page.evaluate(async (set) => {
    const { supabaseUntyped } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const { data } = await supabaseUntyped.from('invoices_postable').select('id, invoice_postable_version').eq('field_app_billing_set_id', set);
    return Object.fromEntries((data as Array<{ id: string; invoice_postable_version: string }>).map((r) => [r.id, r.invoice_postable_version]));
  }, s.set);
  const posted = await rpc(page, 'post_invoice_group', {
    p_invoice_group_id: s.group, p_performed_by: s.actor, p_expected_versions: versions, p_idempotency_key: randomUUID(),
  });
  expect(posted.error).toBeNull();
}

test('a three-payer split with no job: every invoice is cancelled once on a double click', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 3);
  const before = books(s);
  expect(before).toMatchObject({ invoices: all(3, 'draft:false'), cents: '10001', audits: '0', reasons: '' });
  await openSplit(page, s);
  await shot(page, 'desktop-1-draft');
  await openButton(page).click();
  await submit(page).click();
  await expect(dialog(page).getByText('Reason is required.')).toBeVisible();
  await dialog(page).getByLabel('Reason').fill('Wrong field');
  await expect(dialog(page).getByText(/job/)).toHaveCount(0);
  await shot(page, 'desktop-2-dialog');
  let calls = 0;
  await page.route(CANCEL, async (route) => { calls += 1; await route.continue(); });
  await submit(page).dblclick();
  await expect(page.getByText(/^Split draft cancelled \(/)).toBeVisible();
  await expectCancelled(page);
  await expect(page.getByRole('heading', { name: 'Split Billing — Cancelled' })).toBeFocused();
  await shot(page, 'desktop-3-cancelled');
  expect(calls).toBe(1);
  expect(books(s)).toEqual({ ...before, invoices: all(3, 'draft:true'), audits: '3', reasons: 'Wrong field x3' });
  await page.reload();
  await expectCancelled(page);

  // Each customer's own page shows the reason with that customer's invoice, and no other customer's.
  for (const [i, payer] of s.payers.entries()) {
    const own = localSql(`SELECT invoice_number FROM invoices WHERE customer_id = '${payer}';`);
    await page.goto(`/customers/${payer}`);
    await page.getByRole('button', { name: /^Timeline/, expanded: false }).click();
    const entries = page.getByText(/^Split draft .* cancelled\. Reason: /);
    await expect(entries).toHaveText([`Split draft ${own} cancelled. Reason: Wrong field`]);
    if (i === 0) { await entries.scrollIntoViewIfNeeded(); await shot(page, 'desktop-6-customer-timeline'); }
  }
});

test('a split with a job: the job and its commissions are released, and it can be billed again only as a regular invoice', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2, true);
  const before = books(s);
  expect(before).toMatchObject({ job: 'invoiced:true', commissions: all(2, 'pending:12.34') });
  await openSplit(page, s);
  await fillReason(page, 'Job billed too early');
  await expect(dialog(page).getByText(/The job goes back to completed.*can never go on a split again/)).toBeVisible();
  await shot(page, 'desktop-4-dialog-job');
  await submit(page).click();
  await expectCancelled(page);
  expect(books(s)).toEqual({
    ...before, invoices: all(2, 'draft:true'), audits: '2', reasons: 'Job billed too early x2', job: 'completed:false', commissions: all(2, 'cancelled:0.00'),
  });
  // What the dialog promises about the job, from the server itself.
  const again = await rpc(page, 'save_field_app_split_invoice', saveArgs(s.field, s.actor, s.job, randomUUID()));
  expect(again.error).toContain('SPLIT_JOB_ALREADY_BILLED');
  const regular = await rpc(page, 'transfer_job_to_invoice', { p_job_id: s.job, p_performed_by: s.actor, p_idempotency_key: randomUUID() });
  expect(regular.error).toBeNull();
  expect(books(s).job).toBe('invoiced:true');
});

test('phone width: the button, dialog and cancelled page fit', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await openSplit(page, s);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  expect((await openButton(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, 'phone-1-draft');
  await fillReason(page, 'Wrong acres');
  await shot(page, 'phone-2-dialog');
  await submit(page).click();
  await expectCancelled(page);
  expect(await fits()).toBe(true);
  await shot(page, 'phone-3-cancelled');
});

test('a lost reply says it may have gone through, and pressing again finishes without cancelling twice', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  const keys: string[] = [];
  await page.route(CANCEL, async (route: Route) => {
    keys.push((route.request().postDataJSON() as { p_idempotency_key: string }).p_idempotency_key);
    if (keys.length === 2) { await route.fulfill({ status: 400, json: { code: 'P0001', message: 'Invented wait' } }); return; }
    if (keys.length > 2) { await route.continue(); return; }
    expect((await route.fetch()).status()).toBe(200);
    await route.abort('connectionreset');
  });
  await fillReason(page, 'Lost reply');
  await submit(page).click();
  const warning = dialog(page).getByText(/don.t know yet if .* were cancelled.*Press Cancel draft again/);
  await expect(warning).toBeVisible();
  await shot(page, 'desktop-7-lost-reply');
  await expect(dialog(page).getByLabel('Reason')).toHaveValue('Lost reply');
  expect(books(s)).toMatchObject({ invoices: all(2, 'draft:true'), audits: '2', reasons: 'Lost reply x2' });
  // A second press the server turns away for another reason must not say that nothing was cancelled, and the warning outlives the toast.
  await submit(page).click();
  await expect(page.getByRole('alert').filter({ hasText: /Invented wait.*don.t know yet/ })).toBeVisible();
  await expect(page.getByText(/(nothing was|not) cancelled/i)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 15_000 });
  await expect(warning).toBeVisible();
  await dialog(page).getByLabel('Reason').fill('Another reason');
  await submit(page).click();
  await expect(page.getByText(/^Split draft cancelled \(.*first one you entered: .Lost reply/)).toBeVisible();
  await expectCancelled(page);
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  expect(books(s)).toMatchObject({ audits: '2', reasons: 'Lost reply x2' });
});

test('a request that never arrived is finished by pressing again', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  await page.route(CANCEL, (route) => route.abort('connectionrefused'), { times: 1 });
  await fillReason(page, 'Never arrived');
  await submit(page).click();
  await expect(dialog(page).getByText(/don.t know yet/)).toBeVisible();
  expect(books(s).invoices).toBe(all(2, 'draft:false'));
  await submit(page).click();
  await expectCancelled(page);
  expect(books(s)).toMatchObject({ invoices: all(2, 'draft:true'), audits: '2', reasons: 'Never arrived x2' });
});

test('a request that never arrived, then one invoice removed and the other edited elsewhere: the edited draft is kept', async ({ page, context }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  await page.route(CANCEL, (route) => route.abort('connectionrefused'), { times: 1 });
  await fillReason(page, 'Old view');
  await submit(page).click();
  await expect(dialog(page).getByText(/don.t know yet/)).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await removeOne(other, s);
  localSql(`UPDATE public.invoices SET header_notes = 'edited elsewhere' WHERE id = '${s.ids[1]}';`);
  await submit(page).click();
  await expect(page.getByText(/Some invoices in this split were cancelled, deleted or voided, so it can.t be posted/)).toBeVisible();
  expect(localSql(`SELECT deleted_at IS NULL FROM invoices WHERE id = '${s.ids[1]}';`)).toMatch(/^t(rue)?$/);
  expect(books(s)).toMatchObject({ audits: '0', reasons: '' });
});

test('a lost reply that lands after leaving the page names the split and where to look', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await page.goto('/field-invoices');
  await openSplit(page, s);
  let drop!: () => void;
  const left = new Promise<void>((resolve) => { drop = resolve; });
  await page.route(CANCEL, async (route) => { await route.fetch(); await left; await route.abort('connectionreset'); });
  await fillReason(page, 'Left early');
  const sent = page.waitForRequest(CANCEL);
  await submit(page).click();
  await sent;
  await page.evaluate(() => { window.history.pushState({}, '', '/field-invoices'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(dialog(page)).toHaveCount(0);
  drop();
  const numbers = localSql(`SELECT string_agg(invoice_number, '|') FROM invoices WHERE field_app_billing_set_id = '${s.set}';`).split('|');
  const note = page.getByRole('alert').filter({ hasText: 'Look on Field Invoices' });
  for (const number of numbers) await expect(note).toContainText(number);
  await expect(note).not.toContainText(/Press|this page/);
});

test('posted in another window while the dialog is open: nothing is cancelled and the page shows Posted', async ({ page, context }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  await fillReason(page, 'Too late');
  const other = await context.newPage();
  await other.goto('/');
  await postElsewhere(other, s);
  const posted = books(s);
  await submit(page).click();
  await expect(page.getByText(/was posted after you opened it. Nothing was cancelled/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Split Billing — Posted' })).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
  expect(books(s)).toEqual(posted);
  expect(posted).toMatchObject({ invoices: all(2, 'posted:false'), owed: '10001' });
});

test('a Post answered after moving to another split leaves that split alone', async ({ page }) => {
  await signIn(page);
  const first = await makeSplit(page, 2);
  const second = await makeSplit(page, 2);
  await openSplit(page, first);
  let release!: () => void;
  const moved = new Promise<void>((resolve) => { release = resolve; });
  const POST = '**/rest/v1/rpc/post_invoice_group*';
  await page.route(POST, async (route) => { const response = await route.fetch(); await moved; await route.fulfill({ response }); });
  await postButton(page).click();
  const sent = page.waitForRequest(POST);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Post', exact: true }).click();
  await sent;
  await page.evaluate((set) => { window.history.pushState({}, '', `/split-billing/${set}`); window.dispatchEvent(new PopStateEvent('popstate')); }, second.set);
  const number = localSql(`SELECT min(invoice_number) FROM invoices WHERE field_app_billing_set_id = '${second.set}';`);
  await expect(page.getByText(number).first()).toBeVisible();
  release();
  await expect(page.getByText(/^Invoice group posted \(/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Split Billing — Saved Draft' })).toBeVisible();
  await expect(page.getByText(number).first()).toBeVisible();
  await expect(postButton(page)).toBeEnabled();
  expect(books(first).invoices).toBe(all(2, 'posted:false'));
  expect(books(second).invoices).toBe(all(2, 'draft:false'));
});

test('changed or cancelled in another window: nothing more is cancelled', async ({ page, context }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  await fillReason(page, 'Stale');
  localSql(`UPDATE public.invoices SET header_notes = 'edited elsewhere' WHERE id = '${s.ids[0]}';`);
  await submit(page).click();
  await expect(page.getByText(/changed after you opened it. Nothing was cancelled/)).toBeVisible();
  expect(books(s)).toMatchObject({ invoices: all(2, 'draft:false'), audits: '0', reasons: '' });

  await expect(postButton(page)).toBeEnabled();
  await fillReason(page, 'Mine');
  const other = await context.newPage();
  await openSplit(other, s);
  await fillReason(other, 'Theirs');
  await submit(other).click();
  await expectCancelled(other);
  await submit(page).click();
  await expect(page.getByText(/^Split .* has no open draft left/)).toBeVisible();
  await expectCancelled(page);
  expect(books(s)).toMatchObject({ audits: '2', reasons: 'Theirs x2' });
});

test('a split with one invoice already removed cannot be posted, and Cancel draft takes the rest', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 3);
  await removeOne(page, s);
  await page.goto(`/split-billing/${s.set}`);
  await expect(page.getByText(/Some invoices in this split were cancelled, deleted or voided, so it can.t be posted/)).toBeVisible();
  await expect(postButton(page)).toBeDisabled();
  await fillReason(page, 'The rest');
  await submit(page).click();
  await expect(page.getByText(/^Split draft cancelled \(/)).toBeVisible();
  await expectCancelled(page);
  expect(books(s)).toMatchObject({ invoices: all(3, 'draft:true'), audits: '2', reasons: 'The rest x2' });
});

function seedPerson(role: 'sales_rep' | 'office') {
  const id = randomUUID();
  const email = `${id}@fixture.example.test`;
  localSql(`INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT '${id}', instance_id, '${email}', encrypted_password, aud, role, now(), '', '', '', '',
      '{"role":"sales_rep"}'::jsonb, now(), now() FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';
    BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = '${role}' WHERE id = '${id}'; COMMIT;`);
  expect(localSql(`SELECT role FROM public.profiles WHERE id = '${id}' AND is_active;`)).toBe(role);
  return { id, email };
}

/** A rep types a one-fee split into the real New page and saves it. */
async function repSavesSplit(admin: Page, rep: Page, repId: string, withJob: boolean): Promise<Split> {
  const base = await makeSplit(admin, 2);
  const job = withJob ? seedJob(base.field, repId) : null;
  const fieldName = localSql(`SELECT field_name FROM fields WHERE id = '${base.field}';`);
  const pick = async (box: string, text: string) => {
    await rep.getByRole('combobox', { name: box }).fill(text);
    await rep.getByRole('option', { name: new RegExp(text) }).click();
  };
  await rep.goto('/split-billing/new');
  if (job) await pick('Source job', `INVENTED-${job.slice(0, 8)}`);
  await pick('Add a field', fieldName.replace(/ \(invented\)$/, ''));
  await rep.getByRole('button', { name: 'Add', exact: true }).click();
  await rep.getByLabel('Applied acres').fill('100');
  await rep.getByRole('button', { name: 'Resolve default split' }).click();
  await expect(rep.getByText('Resolve the default split first')).toHaveCount(0);
  await rep.getByRole('button', { name: 'Flat fee' }).click();
  await rep.getByLabel('Description', { exact: true }).fill('Invented fee');
  await rep.getByLabel('Amount ($)').fill('100.01');
  const reply = rep.waitForResponse(SAVE);
  await rep.getByRole('button', { name: 'Save Draft' }).click();
  const saved = await (await reply).json() as { billing_set_id: string; invoice_group_id: string; invoice_ids: string[] };
  expect(saved).toMatchObject({ billing_set_id: expect.any(String) });
  await expect(postButton(rep)).toBeEnabled();
  return { ...base, set: saved.billing_set_id, group: saved.invoice_group_id, ids: saved.invoice_ids, actor: repId, job };
}
const SAVE = '**/rest/v1/rpc/save_field_app_split_invoice*';
const resave = (page: Page) => page.getByRole('button', { name: 'Re-save Draft' });

for (const withJob of [false, true]) {
  test(`a rep's page left open cannot bring back a split an admin cancelled (${withJob ? 'with' : 'no'} job)`, async ({ page, browser }) => {
    await signIn(page);
    const person = seedPerson('sales_rep');
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
    const rep = await context.newPage();
    await signIn(rep, person.email);
    const s = await repSavesSplit(page, rep, person.id, withJob);

    // An ordinary re-save still works, on the same invoices.
    await rep.getByLabel('Amount ($)').fill('200.02');
    await expect(postButton(rep)).toBeDisabled();
    await resave(rep).click();
    await expect(postButton(rep)).toBeEnabled();
    expect(books(s)).toMatchObject({ invoices: all(2, 'draft:false'), cents: '20002' });
    expect(localSql(`SELECT count(*) FROM invoices WHERE id IN (${list(s.ids)}) AND deleted_at IS NULL;`)).toBe('2');

    await openSplit(page, s);
    await fillReason(page, 'Do not bill');
    await submit(page).click();
    await expectCancelled(page);
    const cancelled = books(s);
    expect(cancelled.invoices).toBe(all(2, 'draft:true'));

    let saves = 0;
    await rep.route(SAVE, async (route) => { saves += 1; await route.continue(); });
    await rep.getByLabel('Amount ($)').fill('300.03');
    await resave(rep).click();
    const note = rep.getByRole('alert').filter({ hasText: 'Nothing was saved' });
    await expect(note).toContainText(withJob ? 'bill it as a regular field invoice' : 'start a new split');
    for (const number of localSql(`SELECT string_agg(invoice_number, '|') FROM invoices WHERE id IN (${list(s.ids)});`).split('|')) await expect(note).toContainText(number);
    await expect(rep.getByLabel('Amount ($)')).toHaveValue('300.03');
    await expect(postButton(rep)).toBeDisabled();
    await shot(rep, `desktop-8-resave-refused${withJob ? '-job' : ''}`);
    expect(saves).toBe(1);
    expect(books(s)).toEqual(cancelled);
    await context.close();
  });
}

test('a refused re-save whose details cannot be read shows the server message and keeps what was typed', async ({ page, context }) => {
  await signIn(page);
  const s = await repSavesSplit(page, page, localSql(`SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';`), false);
  const other = await context.newPage();
  await openSplit(other, s);
  await fillReason(other, 'Elsewhere');
  await submit(other).click();
  await expectCancelled(other);
  const cancelled = books(s);
  await page.route('**/rest/v1/invoices_postable*', (route) => route.fulfill({ status: 400, json: { message: 'invented read failure' } }));
  await page.getByLabel('Amount ($)').fill('200.02');
  await resave(page).click();
  await expect(page.getByText(/Nothing was saved\. An invoice in this split was cancelled, deleted, voided or posted/)).toBeVisible();
  await expect(page.getByLabel('Amount ($)')).toHaveValue('200.02');
  expect(books(s)).toEqual(cancelled);
});

test('a new split started from the menu after a cancel is a new one, not the cancelled one', async ({ page }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  await openSplit(page, s);
  await fillReason(page, 'Start over');
  await submit(page).click();
  await expectCancelled(page);
  await page.evaluate(() => { window.history.pushState({}, '', '/split-billing/new'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByRole('heading', { name: 'Split Billing — New' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save Draft', exact: true })).toBeVisible();
  await expect(resave(page)).toHaveCount(0);
});

test('a sales rep can open the split but gets no button, an office user cannot open it, and the server refuses both', async ({ page, browser }) => {
  await signIn(page);
  const s = await makeSplit(page, 2);
  for (const role of ['sales_rep', 'office'] as const) {
    const person = seedPerson(role);
    localSql(`UPDATE public.invoices SET salesman_id = '${person.id}' WHERE id IN (${list(s.ids)});`);
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
    const theirs = await context.newPage();
    await signIn(theirs, person.email);
    if (role === 'sales_rep') {
      await openSplit(theirs, s);
      await shot(theirs, 'desktop-5-sales-rep');
    } else {
      await theirs.goto(`/split-billing/${s.set}`);
      await expect(theirs).not.toHaveURL(/split-billing/);
    }
    await expect(openButton(theirs)).toHaveCount(0);
    const versions = Object.fromEntries(s.ids.map((id) => [id, localSql(`SELECT public._invoice_post_version('${id}');`)]));
    const refused = await rpc(theirs, 'cancel_field_app_split_draft', {
      p_billing_set_id: s.set, p_expected_versions: versions, p_reason: 'Not mine', p_performed_by: person.id, p_idempotency_key: randomUUID(),
    });
    expect(refused.error).toMatch(/admin/i);
    await context.close();
  }
  expect(books(s)).toMatchObject({ invoices: all(2, 'draft:false'), audits: '0' });
});
