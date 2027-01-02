import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// A job field with no billing split is paid by the field's owner (docs/plans/2026-12-29-job-field-payer-CONTRACT.md).
// Smith's job, Jones's field, in a real browser: what the page shows and saves, and what both billing paths then bill, in
// cents. Each pays their own price for the chemical, not the job's: Smith is price tier 1, $15.00, and pays $5.00 an acre; Jones is
// tier 2, $12.34, and pays $6.13. Invented data, local database only.
const FLAG = 'per_line_split_billing_enabled';
const ACTOR = `(SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}')`;
/** Today in Iowa, as the app counts days: the database's own current_date is tomorrow there from 6 pm on. */
const TODAY = `(now() AT TIME ZONE 'America/Chicago')::date`;
test.describe.configure({ timeout: 180_000 });

const asUser = (sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims', json_build_object('sub', ${ACTOR}, 'role', 'authenticated')::text, true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub', ${ACTOR}::text, true) \\g /dev/null
  ${sql}
  COMMIT;`);
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const settingOf = (key: string) => localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key='${key}';`);
const setSetting = (key: string, value: string) => localSql(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${key}', ${value})
  ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);
const restoreSetting = (key: string, before: string) => (before === ''
  ? localSql(`DELETE FROM public.app_settings WHERE setting_key='${key}';`) : setSetting(key, before));

/**
 * A fresh copy with tank billing has no field billing start date, and without one no invoice can be made. Set by the
 * admin's own action, as the season specs do; a date already there stays, and a database without tank billing has no such setting.
 */
function ensureBillingStart() {
  const shown = localSql("SELECT updated_at FROM public.app_settings WHERE setting_key = 'field_billing_start_date' AND setting_value = '';");
  if (shown) asUser(`SET LOCAL ROLE authenticated; SELECT public.set_field_billing_start_date('2026-12-05', '${shown}', '${randomUUID()}') \\g /dev/null`);
  expect(localSql("SELECT count(*) FROM public.app_settings WHERE setting_key = 'field_billing_start_date' AND setting_value = '';")).toBe('0');
}

let flagBefore = '';
test.beforeAll(() => { flagBefore = settingOf(FLAG); setSetting(FLAG, `'true'`); ensureBillingStart(); });
test.afterAll(() => { restoreSetting(FLAG, flagBefore); });

/** What Field Setup stores: a split from `from` on, and the daily copy the app makes of it. Smith's percent; Jones pays the rest. */
const fieldSplit = (field: string, smith: string, jones: string, percent: number, from: string) => `WITH v AS (
      INSERT INTO public.field_billing_split_versions (field_id, version_number, effective_from)
      SELECT '${field}', COALESCE(max(version_number), 0) + 1, ${from} FROM public.field_billing_split_versions WHERE field_id = '${field}' RETURNING id)
    INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct)
      SELECT v.id, p.c::uuid, p.pct * 1000000, p.pct * 1000000 FROM v, (VALUES ('${smith}', ${percent}), ('${jones}', ${100 - percent})) AS p(c, pct);
    SELECT public._refresh_field_billing_defaults_copy_20270303('${field}') \\g /dev/null
    `;

/** Smith's scheduled 40-acre job on Jones's field, 1 Gal/acre at $15.00, with no split saved on it. */
function seedJob(split: 'none' | 'half') {
  const tag = randomUUID().slice(0, 8);
  const id = { job: randomUUID(), smith: randomUUID(), jones: randomUUID(), field: randomUUID(), product: randomUUID(), service: randomUUID() };
  asOwner(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id.smith}', 'Smith ${tag} (invented)', 1, true), ('${id.jones}', 'Jones ${tag} (invented)', 2, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id.field}', '${id.jones}', 'North ${tag}', 40, true);
    ${split === 'half' ? fieldSplit(id.field, id.smith, id.jones, 50, `${TODAY} - 90`) : ''}
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${id.product}', 'Invented Payer Chem ${tag}', 'liquid', 'Gal', 'Gal', 'Gal', 5, 15, 12.34, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${id.product}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active) VALUES ('${id.service}', 'Payer spray ${tag}', 500, 200, true);
    -- Jones's rate in every season these tests touch: sprayed yesterday, scheduled today, moved three days on (October 1 starts a season).
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, season, rate_per_acre_cents)
      SELECT DISTINCT '${id.jones}'::uuid, '${id.service}'::uuid, public.compute_season(${TODAY} + d), 613 FROM unnest(ARRAY[-1, 0, 3]) d;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, application_service_id, season, created_by)
      VALUES ('${id.job}', 'PAY-${tag}', '${id.smith}', ${TODAY}, 'scheduled', 40, 'at_completion', '${id.service}', public.compute_season(${TODAY}), ${ACTOR});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${id.job}', '${id.field}', 40, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${id.job}', '${id.product}', 40, 'Gal', 1, 'Gal', 1500, 500, 0, false);`);
  return { ...id, tag, field_id: id.field, field: `North ${tag}` };
}
type Job = ReturnType<typeof seedJob>;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
async function openJob(page: Page, job: string) {
  await page.goto(`/jobs/${job}`);
  await expect(page.getByText('Customer Shares')).toBeVisible({ timeout: 30_000 });
}
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save Changes' });
const ownerNote = (j: Job) => `No billing split is set. If nothing changes before the job starts, it bills Jones ${j.tag} (invented) 100% for ${j.field}.`;
const notRead = (j: Job) => `We couldn't load the billing split for ${j.field}. Your changes are still here. Try again before saving.`;
/** Changes only the job's date, as the office does. */
async function moveDate(page: Page, days: number) {
  const date = localSql(`SELECT (${TODAY} + ${days})::text;`);
  await page.getByLabel('Job Date').fill(date);
  return date;
}
async function save(page: Page) {
  const answer = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'));
  await saveButton(page).click();
  return (await answer).ok();
}
const stored = (j: Job) => localSql(`SELECT coalesce(string_agg(split_part(c.farm_name, ' ', 1) || ' ' || s.split_pct::float8, ', ' ORDER BY c.farm_name DESC), 'none')
  FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id WHERE s.job_id = '${j.job}';`);

function complete(j: Job) {
  asUser(`UPDATE public.jobs SET status = 'in_progress' WHERE id = '${j.job}';
    SELECT public.complete_job('${j.job}', jsonb_build_object('acres_confirmed', true, 'expected_job_updated_at', (SELECT updated_at FROM public.jobs WHERE id = '${j.job}'),
      'sprayed_on', ${TODAY}, 'field_acres', '[{"field_id":"${j.field_id}","acres_applied":"40"}]'::jsonb), ${ACTOR}, 'done-${j.job}') \\g /dev/null`);
}
/** payer | gallons | cents per gallon | chemical cents | fee cents | total cents, for every live invoice of the two farms */
const bills = (j: Job) => localSql(`SELECT coalesce(string_agg(concat_ws('|', split_part(c.farm_name, ' ', 1),
    (SELECT sum(x.quantity)::float8 FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT max(x.unit_price_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT sum(x.extended_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT sum(x.extended_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NULL), i.total_amount_cents), ' ; ' ORDER BY c.farm_name DESC), 'none')
  FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id WHERE i.customer_id IN ('${j.smith}', '${j.jones}') AND i.deleted_at IS NULL AND i.status <> 'cancelled';`);
/** Create Invoice, from the job page. */
async function createInvoice(page: Page, j: Job) {
  complete(j);
  await openJob(page, j.job);
  await page.getByRole('button', { name: 'Transfer to Invoice' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer to Invoice' }).click();
  await expect.poll(() => bills(j)).not.toBe('none');
  return bills(j);
}
/** Split Billing, with the same call its editor makes. */
function splitBilling(j: Job) {
  complete(j);
  const lines = [{ line_kind: 'service', application_service_id: j.service, description: 'Spraying', source_acres: 40 },
    { line_kind: 'chemical', product_id: j.product, description: 'Chemical', source_quantity: 40, rate_unit: 'Gal' }];
  asUser(`SELECT public.save_field_app_split_invoice(NULL, '${j.job}', jsonb_build_object('invoice_date', ${TODAY}),
    '[{"field_id":"${j.field_id}","applied_acres":40}]'::jsonb, '${JSON.stringify(lines)}'::jsonb, ${ACTOR}, NULL, 'split-${j.job}') \\g /dev/null`);
  return bills(j);
}

test('a date-only save stores the owner, and both billing paths bill the owner', async ({ page }) => {
  await signIn(page);
  for (const path of ['create', 'split'] as const) {
    const j = seedJob('none');
    await openJob(page, j.job);
    await expect(page.getByText(ownerNote(j))).toBeVisible();
    const date = await moveDate(page, 3);
    expect(await save(page)).toBe(true);
    await expect.poll(() => stored(j)).toBe('Jones 100');
    expect(localSql(`SELECT job_date FROM public.jobs WHERE id = '${j.job}';`)).toBe(date);
    await expect(page.getByText(ownerNote(j))).toHaveCount(0);
    // 40 Gal at Jones's own $12.34, not the job's $15.00; 40 acres at Jones's $6.13.
    expect(path === 'create' ? await createInvoice(page, j) : splitBilling(j)).toBe('Jones|40|1234|49360|24520|73880');
  }
});

test('a failed read refuses the save, and Try again keeps the date and saves the real split', async ({ page }) => {
  await signIn(page);
  for (const path of ['create', 'split'] as const) {
    const j = seedJob('half');
    let cut = true;
    await page.route(/\/rest\/v1\/fields\?.*billing_defaults/, (route) => (cut ? route.abort('connectionreset') : route.continue()));
    await openJob(page, j.job);
    await expect(page.getByRole('alert').getByText(notRead(j))).toBeVisible({ timeout: 30_000 });
    const date = await moveDate(page, 3);
    const sent: string[] = [];
    page.on('request', (r) => { if (r.url().endsWith('/rpc/save_job')) sent.push(r.url()); });
    await saveButton(page).click();
    await expect(page.getByText(notRead(j))).toHaveCount(2); // the bar and the message
    expect(sent).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath(`not-read-phone-${path}.png`) });
    await page.setViewportSize({ width: 1440, height: 900 });
    cut = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Total: 100.0%')).toBeVisible();
    expect(await save(page)).toBe(true);
    await expect.poll(() => stored(j)).toBe('Smith 50, Jones 50');
    expect(localSql(`SELECT job_date FROM public.jobs WHERE id = '${j.job}';`)).toBe(date);
    expect(path === 'create' ? await createInvoice(page, j) : splitBilling(j)).toBe('Smith|20|1500|30000|10000|40000 ; Jones|20|1234|24680|12260|36940');
    await page.unroute(/\/rest\/v1\/fields\?.*billing_defaults/);
  }
});

test('two tabs: a split saved in one makes the other reload before it can save', async ({ page, context }) => {
  const j = seedJob('none');
  await signIn(page);
  await openJob(page, j.job);
  const second = await context.newPage();
  await openJob(second, j.job);
  await second.getByPlaceholder('%').fill('60');
  await second.getByRole('button', { name: 'Add customer share' }).click();
  await second.getByPlaceholder('Select customer...').last().fill(`Smith ${j.tag}`);
  // The open list only: Smith is also a choice in the job's own Customer box.
  await second.getByRole('listbox').getByRole('option', { name: new RegExp(`Smith ${j.tag}`) }).click();
  await second.getByPlaceholder('%').last().fill('40');
  expect(await save(second)).toBe(true);
  await moveDate(page, 3);
  // Refused because the job changed, not for any other reason, and the page says so.
  const refusal = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'));
  await saveButton(page).click();
  const answer = await refusal;
  expect(answer.ok()).toBe(false);
  expect(await answer.text()).toContain('JOB_CHANGED_SINCE_LOADED');
  await expect(page.getByText(/^This job changed after you opened it\. Nothing was saved\./)).toBeVisible();
  expect(stored(j)).toBe('Smith 40, Jones 60');
});

test('Field Setup changed after the save: the job says so, keeps its split until the button and Save, then bills the new one', async ({ page }) => {
  const j = seedJob('half');
  await signIn(page);
  await openJob(page, j.job);
  await moveDate(page, 0);
  expect(await save(page)).toBe(true);
  await expect.poll(() => stored(j)).toBe('Smith 50, Jones 50');
  await expect(page.getByText(/^Field Setup now says/)).toHaveCount(0);
  const fieldSetup = (smith: number) => asOwner(fieldSplit(j.field_id, j.smith, j.jones, smith, TODAY));
  fieldSetup(40);
  await openJob(page, j.job);
  const line = page.getByText(/^Field Setup now says .*(Smith .*40%.*Jones .*60%|Jones .*60%.*Smith .*40%)/);
  await expect(line).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await line.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('field-setup-changed-phone.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Changed again while the page is open: the button uses what Field Setup says when it is pressed.
  fieldSetup(25);
  await page.getByRole('button', { name: "Use the field's split" }).click();
  await expect(page.getByText(/^Field Setup now says/)).toHaveCount(0);
  expect(stored(j)).toBe('Smith 50, Jones 50');
  expect(await save(page)).toBe(true);
  await expect.poll(() => stored(j)).toBe('Smith 25, Jones 75');
  expect(await createInvoice(page, j)).toBe('Smith|10|1500|15000|5000|20000 ; Jones|30|1234|37020|18390|55410');
});

test('Field Setup changed: a completed job only says so, and a tank job says nothing', async ({ page }) => {
  /** Jones alone is saved and Field Setup has no split; then the job goes on, and after that Field Setup says 50/50. */
  const changed = (goOn: (j: Job) => void) => {
    const j = seedJob('none');
    asOwner(`INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${j.job}', '${j.field_id}', '${j.jones}', 100, true);`);
    goOn(j);
    asOwner(fieldSplit(j.field_id, j.smith, j.jones, 50, TODAY));
    return j;
  };
  await signIn(page);
  const done = changed(complete);
  await openJob(page, done.job);
  await expect(page.getByText(/^Field Setup now says .* This job is completed, so its split can't be changed here\.$/)).toBeVisible();
  await expect(page.getByRole('button', { name: "Use the field's split" })).toHaveCount(0);
  const tank = changed((j) => asOwner(`UPDATE public.jobs SET stock_path = 'batch' WHERE id = '${j.job}';`));
  await openJob(page, tank.job);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/^Field Setup now says/)).toHaveCount(0);
});

test("Tab and Enter through the Field and payer boxes keep another customer's field and an inactive payer", async ({ page }) => {
  const j = seedJob('none');
  const old = randomUUID();
  asOwner(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${old}', 'Olden ${j.tag} (invented)', 1, false);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${j.job}', '${j.field_id}', '${old}', 70, true), ('${j.job}', '${j.field_id}', '${j.smith}', 30, false);
    UPDATE public.job_fields SET crop = 'Corn', planted_acres = 38 WHERE job_id = '${j.job}';`);
  /** Everything the job bills from, as stored: customer, fields in order, payers and chemicals. */
  const kept = () => localSql(`SELECT jsonb_build_object('customer', (SELECT customer_id FROM public.jobs WHERE id = '${j.job}'),
    'fields', (SELECT jsonb_agg(jsonb_build_array(field_id, acres_to_treat, planted_acres, crop, sort_order) ORDER BY sort_order) FROM public.job_fields WHERE job_id = '${j.job}'),
    'payers', (SELECT jsonb_agg(jsonb_build_array(field_id, customer_id, split_pct, is_primary) ORDER BY split_pct) FROM public.job_field_shares WHERE job_id = '${j.job}'),
    'chemicals', (SELECT jsonb_agg(jsonb_build_array(product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents) ORDER BY sort_order) FROM public.job_chemicals WHERE job_id = '${j.job}'));`);
  const before = kept();
  const field = page.getByPlaceholder('Select field...');
  const payers = page.getByPlaceholder('Select customer...');
  const expectNames = async () => {
    await expect(field).toHaveValue(`${j.field} (Jones ${j.tag} (invented))`);
    expect((await payers.evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value))).sort())
      .toEqual([`Olden ${j.tag} (invented) (inactive)`, `Smith ${j.tag} (invented)`]);
  };
  await signIn(page);
  await openJob(page, j.job);
  await expect(payers).toHaveCount(2);
  await expect(payers.first()).not.toHaveValue(/not loaded/);
  await expectNames();
  for (const box of [field, payers.first(), payers.last()]) {
    await box.focus();
    await page.keyboard.press('Tab');
    await box.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
  }
  await expectNames();
  const date = await moveDate(page, 3);
  expect(await save(page)).toBe(true);
  await expect.poll(() => localSql(`SELECT job_date FROM public.jobs WHERE id = '${j.job}';`)).toBe(date);
  expect(kept()).toBe(before);
  await openJob(page, j.job);
  await expect(payers).toHaveCount(2);
  await expectNames();
});

// Needs Make invoice for tank jobs; skipped on a database without it.
test('a tank job bills the split of the day it was sprayed; the saved copy is only offered', async ({ page }) => {
  test.skip(localSql(`SELECT to_regprocedure('public.invoice_field_job(uuid,text,text,text)') IS NULL;`) === 't', 'tank billing is not on this branch');
  const j = seedJob('none');
  const actor = localSql(`SELECT ${ACTOR};`);
  const role = localSql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  const batch = settingOf('field_batch_stock_enabled');
  const id = { rig: randomUUID(), crew: randomUUID(), load: randomUUID(), line: '', before: randomUUID(), now: randomUUID() };
  const setRole = (to: string) => asOwner(`UPDATE public.profiles SET role = '${to}' WHERE id = '${actor}';`);
  try {
    setSetting('field_batch_stock_enabled', `'true'`);
    // Jones alone paid until yesterday, the spray day. Field Setup says 50/50 from today.
    asOwner(`INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES
        ('${id.before}', '${j.field_id}', 1, ${TODAY} - 90), ('${id.now}', '${j.field_id}', 2, ${TODAY});
      INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) VALUES
        ('${id.before}', '${j.jones}', 100000000, 100000000), ('${id.now}', '${j.smith}', 50000000, 50000000), ('${id.now}', '${j.jones}', 50000000, 50000000);
      SELECT public._refresh_field_billing_defaults_copy_20270303('${j.field_id}') \\g /dev/null
      INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${id.rig}', 'Payer Rig ${j.tag}', 'ground', 'active');
      INSERT INTO public.ground_crews (id, name, created_by) VALUES ('${id.crew}', 'Payer Crew ${j.tag}', '${actor}');
      INSERT INTO public.ground_crew_members (crew_id, name, is_active) VALUES ('${id.crew}', 'Payer Mixer ${j.tag}', true);
      UPDATE public.jobs SET stock_path = 'batch', applicator_id = '${actor}', vehicle_id = '${id.rig}', carrier_rate_gpa = 5 WHERE id = '${j.job}';`);
    await signIn(page);
    await openJob(page, j.job);
    await moveDate(page, 0);
    expect(await save(page)).toBe(true);
    await expect.poll(() => stored(j)).toBe('Smith 50, Jones 50');

    id.line = localSql(`SELECT id FROM public.job_chemicals WHERE job_id = '${j.job}';`);
    const inputs = JSON.stringify([{ product_id: j.product, amount: 40, unit: 'gal', job_id: j.job, job_chemical_id: id.line }]);
    asUser(`SELECT public.confirm_field_load('${id.load}'::uuid, '${id.rig}'::uuid, 'Payer Mixer ${j.tag}', 200, 160, NULL, NULL,
      ARRAY['${j.job}'::uuid], '${inputs}'::jsonb, 'load-${id.load}') \\g /dev/null`);
    const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id = '${id.load}';`);
    const day = localSql(`SELECT (${TODAY} - 1)::text;`);
    const pass = JSON.stringify({ field_id: j.field_id, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 5, start_at: `${day}T15:00:00Z`, end_at: `${day}T16:00:00Z`,
      segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: 40 }] });
    const gauge = JSON.stringify({ load_id: id.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' });
    setRole('applicator');
    asUser(`SELECT public.save_field_work_pass('${j.job}'::uuid, '${pass}'::jsonb, NULL, NULL, '${gauge}'::jsonb, 'pass-${j.job}') \\g /dev/null
      SELECT public.set_field_job_done('${j.job}'::uuid, true, 'done-${j.job}') \\g /dev/null`);
    setRole(role);
    asUser(`SELECT public.close_field_job('${j.job}'::uuid, 'close-${j.job}') \\g /dev/null`);

    await page.goto(`/jobs/${j.job}?tab=billing`);
    const panel = page.locator('#job-billing');
    await expect(panel).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
    // All Jones, at Jones's own price and spray rate: 40 gal at $12.34 and 40 acres at $6.13, 49,360 + 24,520 cents.
    await expect(panel.getByRole('listitem').filter({ hasText: `Jones ${j.tag}` }).first()).toContainText('$738.80');
    await expect(panel.getByRole('listitem').filter({ hasText: `Smith ${j.tag}` })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: `Use the job's split on ${j.field}` })).toBeVisible();
    await panel.getByRole('button', { name: 'Make invoice', exact: true }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm.getByText('$738.80').first()).toBeVisible();
    await confirm.getByRole('button', { name: 'Make invoice', exact: true }).click();
    await expect(page.getByText(/^Invoice \S+ made\.$/)).toBeVisible();
    expect(bills(j)).toBe('Jones|40|1234|49360|24520|73880');
  } finally {
    setRole(role);
    restoreSetting('field_batch_stock_enabled', batch);
  }
});
