import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';

// #2912: a split save commits but its reply is lost. The real local save function runs every time; only the reply is
// dropped. Invented farms, fields, jobs and people stay in the throwaway local database.
const SAVE = '**/rest/v1/rpc/save_field_app_split_invoice*';
const FLAG = 'per_line_split_billing_enabled';
let flagBefore = '';
test.describe.configure({ timeout: 150_000 });
test.beforeAll(() => {
  flagBefore = localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key='${FLAG}';`);
  localSql(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${FLAG}', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value='true';`);
});
test.afterAll(() => {
  localSql(flagBefore === '' ? `DELETE FROM public.app_settings WHERE setting_key='${FLAG}';`
    : `UPDATE public.app_settings SET setting_value=${flagBefore} WHERE setting_key='${FLAG}';`);
});
test.beforeEach(() => { localSql(`DELETE FROM public.rate_limits WHERE action_name = 'delete_invoices'; DELETE FROM public.rate_limit_log WHERE operation = 'delete_invoices';`); });

async function signIn(page: Page, email = process.env.LOCAL_TEST_EMAIL!) {
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

/** An invented field split 50/50 between two invented farms. */
const seedField = (page: Page, name: string) => page.evaluate(async (name) => {
  const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
  const payers: string[] = [];
  for (const n of [1, 2]) {
    const { data, error } = await supabase.from('customers').insert({ farm_name: `Farm ${n} ${name} (invented)` }).select('id').single();
    if (error || !data) throw new Error(error?.message ?? 'no customer');
    payers.push(data.id);
  }
  const { data: f, error } = await supabase.from('fields').insert({ customer_id: payers[0], field_name: `${name} (invented)` }).select('id').single();
  if (error || !f) throw new Error(error?.message ?? 'no field');
  const r = await supabase.rpc('set_field_billing_split', {
    p_field_id: f.id, p_effective_from: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }), p_reason: 'invented', p_idempotency_key: `seed-${name}`,
    p_payers: payers.map((customer_id) => ({ customer_id, product_share_micro_pct: 50_000_000, application_share_micro_pct: 50_000_000 })),
  });
  if (r.error) throw new Error(r.error.message);
  return f.id as string;
}, name);
function seedJob(fieldId: string, number: string) {
  const job = randomUUID();
  localSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres)
      SELECT '${job}', '${number}', customer_id, (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', 100 FROM public.fields WHERE id = '${fieldId}';
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${job}', '${fieldId}', 100);
    UPDATE public.jobs SET status = 'in_progress' WHERE id = '${job}'; UPDATE public.jobs SET status = 'completed' WHERE id = '${job}';`);
}
function seedRep() {
  const email = `${randomUUID()}@fixture.example.test`;
  localSql(`INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at, confirmation_token, recovery_token,
      email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT gen_random_uuid(), instance_id, '${email}', encrypted_password, aud, role, now(), '', '', '', '', '{"role":"sales_rep"}'::jsonb, now(), now()
    FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';`);
  return email;
}

/** Everything a save could touch for this test's invented farms: one row per billing set, each job, and what is owed. */
const books = (tag: string) => {
  const farms = `(SELECT id FROM customers WHERE farm_name LIKE '%${tag}%')`;
  const row = (sql: string) => localSql(sql).split(/\r?\n/).filter(Boolean);
  return {
    sets: row(`SELECT coalesce(j.job_number, 'no job') || '|' || l.lines || '|' || i.states FROM field_app_billing_sets s LEFT JOIN jobs j ON j.id = s.source_job_id
      JOIN LATERAL (SELECT string_agg(description, ',' ORDER BY sort_order) AS lines FROM field_app_billing_lines WHERE billing_set_id = s.id) l ON true
      JOIN LATERAL (SELECT string_agg(CASE WHEN deleted_at IS NULL THEN status ELSE 'cancelled' END || ':' || total_amount_cents, ',' ORDER BY total_amount_cents) AS states,
        bool_or(customer_id IN ${farms}) AS mine FROM invoices WHERE field_app_billing_set_id = s.id) i ON i.mine ORDER BY s.created_at;`),
    jobs: row(`SELECT job_number || ':' || status FROM jobs WHERE customer_id IN ${farms} ORDER BY job_number;`),
    owed: localSql(`SELECT coalesce(sum(balance_cents), 0) FROM invoices WHERE customer_id IN ${farms} AND status IN ('posted', 'overdue') AND deleted_at IS NULL;`),
    stamp: localSql(`SELECT md5(string_agg(to_jsonb(i)::text, '' ORDER BY id)) FROM invoices i WHERE customer_id IN ${farms};`),
  };
};

const save = (page: Page) => page.getByRole('button', { name: /(Re-save|Save) Draft/ });
const stopNote = (page: Page) => page.getByRole('alert').filter({ hasText: /earlier Save/ });
const savedToast = (page: Page) => page.getByText('Draft split invoice saved.');
const fee = async (page: Page, text: string, dollars: string) => {
  await page.getByLabel('Description', { exact: true }).fill(text);
  await page.getByLabel('Amount ($)').fill(dollars);
};
/** The split belongs to its source job: after another job is chosen, or none, it has to be resolved again. */
async function resolveSplit(page: Page) {
  await page.getByRole('button', { name: 'Resolve default split' }).click();
  await expect(page.getByText(/Default split resolved for 2 customers/).first()).toBeVisible();
  await expect(page.getByText(/the default split is out of date/)).toHaveCount(0);
}
async function pickField(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Add a field' }).fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Applied acres').fill('100');
  await resolveSplit(page);
}
async function pickJob(page: Page, number: string) {
  await page.getByRole('combobox', { name: 'Source job' }).fill(number);
  await page.getByRole('option', { name: new RegExp(number) }).click();
}
async function fillSplit(page: Page, field: string, job?: string) {
  await page.goto('/split-billing/new');
  if (job) await pickJob(page, job);
  await pickField(page, field);
  await page.getByRole('button', { name: 'Flat fee' }).click();
  await fee(page, 'First', '100.01');
}
/** The server finishes the save numbered `at`, then its reply is dropped. Counts every request. */
async function loseReply(page: Page, at = 1) {
  const seen = { count: 0 };
  await page.unroute(SAVE);
  await page.route(SAVE, async (route: Route) => {
    seen.count += 1;
    if (seen.count !== at) { await route.continue(); return; }
    expect((await route.fetch()).status()).toBe(200);
    await route.abort('connectionreset');
  });
  return seen;
}
async function lostSave(page: Page) {
  const seen = await loseReply(page);
  await save(page).click();
  await expect(page.getByRole('alert').filter({ hasText: /may have gone through/ })).toBeVisible();
  await expect(save(page)).toBeEnabled();
  expect(seen.count).toBe(1);
}
async function pressAndStop(page: Page, text: RegExp) {
  await save(page).click();
  await expect(stopNote(page)).toContainText(text);
  await expect(save(page)).toBeEnabled();
  await expect(savedToast(page)).toHaveCount(0);
}
async function post(page: Page) {
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Post' }).click();
  await expect(page.getByText(/^Invoice group posted \(/)).toBeVisible();
}
async function cancelDraft(page: Page) {
  await page.getByRole('button', { name: 'Cancel draft', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Lost save');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel draft' }).click();
  await expect(page.getByRole('heading', { name: 'Split Billing — Cancelled' })).toBeVisible();
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
const newTag = () => `T${randomUUID().slice(0, 8)}`;

test('no job, unchanged retry: the first draft is the answer; a double click sends one save', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  await seedField(page, tag);
  await fillSplit(page, tag);
  await lostSave(page);
  const before = books(tag);
  expect(before).toMatchObject({ sets: ['no job|First|draft:5000,draft:5001'], owed: '0' });
  const seen = await loseReply(page, 0);
  await save(page).dblclick();
  await expect(savedToast(page)).toBeVisible();
  expect(seen.count).toBe(1);
  expect(books(tag)).toEqual(before);
  await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeEnabled();
});

test('no job, then changed lines, other customers, or a job: never overwritten; an admin cancels it, Save starts a new split, posted once', async ({ page, context }) => {
  const tag = newTag();
  await signIn(page);
  const fieldId = await seedField(page, `${tag}a`);
  await seedField(page, `${tag}b`);
  seedJob(fieldId, `J-${tag}`);
  await fillSplit(page, `${tag}a`);
  await lostSave(page);
  const before = books(tag);
  const numbers = localSql(`SELECT string_agg(invoice_number, ', ' ORDER BY invoice_number) FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE farm_name LIKE '%${tag}%';`);

  await fee(page, 'Corrected', '250.03');
  await pressAndStop(page, /Do not post it. Open that split and use Cancel draft.*press Save here to start a new split/);
  await expect(stopNote(page)).toContainText(numbers);
  await shot(page, 'no-job');
  await page.getByRole('button', { name: 'Remove field' }).click();
  await pickField(page, `${tag}b`);
  await pressAndStop(page, /Do not post it/);
  await page.getByRole('button', { name: 'Remove field' }).click();
  await pickField(page, `${tag}a`);
  await pickJob(page, `J-${tag}`);
  await resolveSplit(page);
  await pressAndStop(page, /Do not post it/);
  expect(books(tag)).toEqual(before);

  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Open that split in a new tab' }).click();
  await cancelDraft(await popup);
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Corrected');
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  const leftover = 'no job|First|cancelled:5000,cancelled:5001';
  expect(books(tag)).toMatchObject({ sets: [leftover, `J-${tag}|Corrected|draft:12501,draft:12502`], jobs: [`J-${tag}:invoiced`], owed: '0' });
  await post(page);
  expect(books(tag)).toMatchObject({ sets: [leftover, `J-${tag}|Corrected|posted:12501,posted:12502`], owed: '25003' });
});

test('a sales rep sees the steps, has no Cancel draft, and can start again once an admin has cancelled', async ({ page, browser }) => {
  const tag = newTag();
  await signIn(page);
  await seedField(page, tag);
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } });
  const rep = await context.newPage();
  await signIn(rep, seedRep());
  await fillSplit(rep, tag);
  await lostSave(rep);
  await fee(rep, 'Corrected', '250.03');
  await pressAndStop(rep, /Ask an admin to open that split and use Cancel draft/);
  await shot(rep, 'rep-phone');
  expect(await rep.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const popup = context.waitForEvent('page');
  await rep.getByRole('link', { name: 'Open that split in a new tab' }).click();
  const theirs = await popup;
  await expect(theirs.getByRole('heading', { name: 'Split Billing — Saved Draft' })).toBeVisible();
  await expect(theirs.getByRole('button', { name: 'Post', exact: true })).toBeEnabled();
  await expect(theirs.getByRole('button', { name: 'Cancel draft' })).toHaveCount(0);
  await page.goto(new URL(theirs.url()).pathname);
  await cancelDraft(page);
  await save(rep).click();
  await expect(savedToast(rep)).toBeVisible();
  expect(books(tag).sets).toEqual(['no job|First|cancelled:5000,cancelled:5001', 'no job|Corrected|draft:12501,draft:12502']);
  await context.close();
});

test('same job: changed lines go onto the first draft, also after a second lost reply, and it is posted once', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  seedJob(await seedField(page, tag), `J-${tag}`);
  await fillSplit(page, tag, `J-${tag}`);
  await lostSave(page);
  await fee(page, 'Second', '250.03');
  await loseReply(page, 3); // the refusal and the receipt are answered; the corrected save's reply is lost
  await save(page).click();
  await expect(page.getByRole('alert').filter({ hasText: /may have gone through/ })).toBeVisible();
  expect(books(tag).sets).toEqual([`J-${tag}|Second|draft:12501,draft:12502`]);
  await fee(page, 'Third', '300.05');
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  expect(books(tag)).toMatchObject({ sets: [`J-${tag}|Third|draft:15002,draft:15003`], jobs: [`J-${tag}:invoiced`], owed: '0' });
  await post(page);
  expect(books(tag)).toMatchObject({ sets: [`J-${tag}|Third|posted:15002,posted:15003`], owed: '30005' });
});

for (const change of ['edited', 'posted', 'cancelled', 'voided'] as const) {
  test(`same job, the first draft ${change} meanwhile: nothing is written`, async ({ page, context }) => {
    const tag = newTag();
    await signIn(page);
    seedJob(await seedField(page, tag), `J-${tag}`);
    await fillSplit(page, tag, `J-${tag}`);
    await lostSave(page);
    const mine = `customer_id IN (SELECT id FROM customers WHERE farm_name LIKE '%${tag}%')`;
    if (change === 'edited') localSql(`UPDATE invoices SET header_notes = 'Changed elsewhere' WHERE id = (SELECT id FROM invoices WHERE ${mine} LIMIT 1);`);
    else {
      const other = await context.newPage();
      await other.goto(`/split-billing/${localSql(`SELECT DISTINCT field_app_billing_set_id FROM invoices WHERE ${mine};`)}`);
      if (change === 'cancelled') await cancelDraft(other);
      else await post(other);
      if (change === 'voided') {
        for (const id of localSql(`SELECT id FROM invoices WHERE ${mine};`).split(/\r?\n/)) {
          await other.goto(`/field-invoices/${id}`);
          await other.getByRole('button', { name: 'More actions' }).click();
          await other.getByRole('menuitem', { name: /^Void invoice/ }).click();
          await other.getByRole('dialog').getByRole('textbox').fill('Invented');
          await other.getByRole('dialog').getByRole('button', { name: /Void/ }).click();
          await expect.poll(() => localSql(`SELECT status FROM invoices WHERE id = '${id}';`)).toBe('voided');
        }
      }
      await other.close();
    }
    const before = books(tag);
    await fee(page, 'Corrected', '250.03');
    const text = { edited: /changed since.*Open that split to check it.*regular field invoice/, posted: /posted since. Do not bill/, cancelled: /cancelled or voided since/, voided: /cancelled or voided since.*Bill it as a regular field invoice/ }[change];
    await pressAndStop(page, text);
    await pressAndStop(page, text);
    expect(books(tag)).toEqual(before);
    await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Corrected');
  });
}

for (const job of [false, true]) for (const change of ['one invoice deleted', 'posted and unposted'] as const) {
  test(`${job ? 'same job' : 'no job'}, unchanged retry after ${change}: never "saved", and nothing goes over the draft`, async ({ page }) => {
    const tag = newTag();
    await signIn(page);
    const fieldId = await seedField(page, tag);
    if (job) seedJob(fieldId, `J-${tag}`);
    await fillSplit(page, tag, job ? `J-${tag}` : undefined);
    await lostSave(page);
    // The server lets nobody take one invoice out of a split any more (#4430), so an older removal is written underneath.
    if (change === 'one invoice deleted') localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE invoices SET deleted_at = now(), updated_at = now() WHERE id = (SELECT id FROM invoices WHERE customer_id IN (SELECT id FROM customers WHERE farm_name LIKE '%${tag}%') LIMIT 1); COMMIT;`);
    else {
      const errors = await page.evaluate(async (tag) => {
        const { supabase, supabaseUntyped: db } = await import(/* @vite-ignore */ '/src/lib/db.ts');
        const actor = (await supabase.auth.getUser()).data.user!.id;
        const { data: farms } = await db.from('customers').select('id').like('farm_name', `%${tag}%`);
        const { data } = await db.from('invoices_postable').select('id, invoice_group_id, invoice_postable_version').in('customer_id', (farms as Array<{ id: string }>).map((f) => f.id));
        const rows = data as Array<{ id: string; invoice_group_id: string; invoice_postable_version: string }>;
        const run = async (name: string, args: Record<string, unknown>) => (await db.rpc(name, { ...args, p_performed_by: actor, p_idempotency_key: crypto.randomUUID() })).error?.message ?? null;
        const group = { p_invoice_group_id: rows[0].invoice_group_id };
        return [await run('post_invoice_group', { ...group, p_expected_versions: Object.fromEntries(rows.map((r) => [r.id, r.invoice_postable_version])) }),
          await run('unpost_invoice_group', group)];
      }, tag);
      expect(errors.filter(Boolean)).toEqual([]);
    }
    const before = books(tag);
    await pressAndStop(page, /It has been changed since|and has been changed since/);
    await fee(page, 'Corrected', '250.03');
    await pressAndStop(page, /It has been changed since|and has been changed since/);
    expect(books(tag)).toEqual(before);
  });
}

test('no job, a lost re-save of a draft an admin then cancelled: Save starts a new split', async ({ page, context }) => {
  const tag = newTag();
  await signIn(page);
  await seedField(page, tag);
  await fillSplit(page, tag);
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  await expect(savedToast(page)).toHaveCount(0, { timeout: 15_000 });
  await fee(page, 'Second', '200.02');
  await lostSave(page);
  await fee(page, 'Third', '300.05');
  await pressAndStop(page, /Do not post it/);
  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Open that split in a new tab' }).click();
  await cancelDraft(await popup);
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  expect(books(tag)).toMatchObject({ sets: ['no job|Second|cancelled:10001,cancelled:10001', 'no job|Third|draft:15002,draft:15003'], owed: '0' });
});

for (const arrived of [true, false]) for (const changed of [false, true]) {
  test(`no job, a lost re-save that ${arrived ? 'arrived' : 'never arrived'}, then cancelled: one press starts a new split ${changed ? 'with the changed line' : 'as it was'}`, async ({ page, context }) => {
    const tag = newTag();
    await signIn(page);
    await seedField(page, tag);
    await fillSplit(page, tag);
    await save(page).click();
    await expect(savedToast(page)).toBeVisible();
    await expect(savedToast(page)).toHaveCount(0, { timeout: 15_000 });
    await fee(page, 'Second', '200.02');
    if (arrived) await lostSave(page);
    else {
      await page.route(SAVE, (route) => route.abort('connectionreset'), { times: 1 });
      await save(page).click();
      await expect(page.getByRole('alert').filter({ hasText: /may have gone through/ })).toBeVisible();
    }
    const admin = await context.newPage();
    await admin.goto(`/split-billing/${localSql(`SELECT DISTINCT field_app_billing_set_id FROM invoices WHERE customer_id IN (SELECT id FROM customers WHERE farm_name LIKE '%${tag}%');`)}`);
    await cancelDraft(admin);
    await admin.close();
    if (changed) await fee(page, 'Third', '300.05');
    await save(page).click();
    await expect(savedToast(page)).toBeVisible();
    await expect(stopNote(page)).toHaveCount(0);
    expect(books(tag)).toMatchObject({ sets: [arrived ? 'no job|Second|cancelled:10001,cancelled:10001' : 'no job|First|cancelled:5000,cancelled:5001',
      changed ? 'no job|Third|draft:15002,draft:15003' : 'no job|Second|draft:10001,draft:10001'], owed: '0' });
  });
}

test('a different job: nothing is written, the first job can be chosen again, and each job is billed once', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  const fieldId = await seedField(page, tag);
  seedJob(fieldId, `J1-${tag}`);
  seedJob(fieldId, `J2-${tag}`);
  await fillSplit(page, tag, `J1-${tag}`);
  await lostSave(page);
  const before = books(tag);
  await pickJob(page, `J2-${tag}`);
  await resolveSplit(page);
  await pressAndStop(page, new RegExp(`go back to J1-${tag}.*To bill J2-${tag}.*Don.t cancel the first split.*could never go on a split again`));
  await shot(page, 'other-job');
  await page.getByRole('button', { name: 'Clear source job' }).click();
  await resolveSplit(page);
  await pressAndStop(page, /To bill work without a job/);
  expect(books(tag)).toEqual(before);
  await page.getByRole('button', { name: new RegExp(`Go back to J1-${tag}`) }).click();
  await expect(page.getByRole('combobox', { name: 'Source job' })).toHaveValue(new RegExp(`J1-${tag}`));
  await resolveSplit(page);
  await fee(page, 'Right for J1', '120.02');
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  await fillSplit(page, tag, `J2-${tag}`);
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  expect(books(tag)).toMatchObject({
    sets: [`J1-${tag}|Right for J1|draft:6001,draft:6001`, `J2-${tag}|First|draft:5000,draft:5001`], jobs: [`J1-${tag}:invoiced`, `J2-${tag}:invoiced`],
  });
});

test('the receipt request and the draft check failing write nothing, and Save then works', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  seedJob(await seedField(page, tag), `J-${tag}`);
  await fillSplit(page, tag, `J-${tag}`);
  await lostSave(page);
  const before = books(tag);
  await fee(page, 'Corrected', '250.03');
  await loseReply(page, 2);
  await pressAndStop(page, /could not be checked/);
  const lines = '**/rest/v1/field_app_billing_lines*';
  await page.route(lines, (route) => route.fulfill({ status: 400, json: { message: 'invented read failure' } }));
  await pressAndStop(page, /could not be checked/);
  expect(books(tag)).toEqual(before);
  await page.unroute(lines);
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  expect(books(tag).sets).toEqual([`J-${tag}|Corrected|draft:12501,draft:12502`]);
});

test('an earlier save stays unsettled through a refusal; a first request that never arrived leaves one split, the corrected one', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  await seedField(page, tag);
  await fillSplit(page, tag);
  await page.route(SAVE, (route) => route.abort('connectionrefused'), { times: 1 });
  await save(page).click();
  await expect(page.getByRole('alert').filter({ hasText: /may have gone through/ })).toBeVisible();
  expect(books(tag).sets).toEqual([]);
  await page.route(SAVE, (route) => route.fulfill({ status: 400, json: { code: 'P0001', message: 'invented refusal' } }), { times: 1 });
  await save(page).click();
  await expect(page.getByRole('alert').filter({ hasText: /invented refusal|could not|error/i }).first()).toBeVisible();
  await expect(save(page)).toBeEnabled();
  await expect(page.getByRole('alert').filter({ hasText: /may have gone through/ })).toBeVisible();
  await fee(page, 'Corrected', '250.03');
  await save(page).click();
  await expect(savedToast(page)).toBeVisible();
  expect(books(tag).sets).toEqual(['no job|Corrected|draft:12501,draft:12502']);
});

test('leaving during a save shows one note that stays, and nothing later', async ({ page }) => {
  const tag = newTag();
  await signIn(page);
  await seedField(page, tag);
  await fillSplit(page, tag);
  let answer!: () => void;
  const left = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(SAVE, async (route) => { const response = await route.fetch(); await left; await route.fulfill({ response }); });
  await save(page).click();
  await expect.poll(() => books(tag).sets.length).toBe(1);
  await page.getByRole('button', { name: 'Back' }).click();
  const note = page.getByText(/You left a split invoice before its Save was answered/);
  await expect(note).toBeVisible();
  answer();
  await page.waitForTimeout(6_000);
  await expect(note).toHaveCount(1);
  await expect(savedToast(page)).toHaveCount(0);
  expect(books(tag)).toMatchObject({ sets: ['no job|First|draft:5000,draft:5001'], owed: '0' });
});
