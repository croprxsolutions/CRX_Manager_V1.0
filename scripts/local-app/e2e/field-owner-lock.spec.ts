/**
 * A job stays with the farm that owned the field when it was started (docs/plans/2026-12-29-field-owner-locks-at-start-CONTRACT.md).
 * Invented data on the local test copy. The copy runs no email service and every email request is caught here, so none is sent.
 * Needs 20270508180000. The walk sets the two settings it needs and puts the switch back.
 * Smith's job on Jones's field, no split anywhere. The job is started, then the field is sold to West. The window before spraying, the
 * window after it and the bill all keep to Jones: once on an ordinary job, once on a tank job. Then West is picked by hand for the
 * whole field on a planned job: the page says what the start does, shows Jones again after the save, the crew's printed notice is
 * for Jones alone, and the started job is Jones's.
 * Last, Complete Job on a job nobody started: it starts, Jones is written as the payer, and the acres typed are the ones filed.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Download, type Page } from '@playwright/test';
import { localSql } from './local-db';

const login = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
let actor = '';
let startRole = '';
let batchSwitch = '';

const owner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const asUser = (sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const setRole = (role: string) => owner(`UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';`);
const setSwitch = (value: string) => localSql(`UPDATE public.app_settings SET setting_value = '${value}' WHERE setting_key = 'field_batch_stock_enabled';`);
const day = (days: number) => localSql(`SELECT ((now() AT TIME ZONE 'America/Chicago')::date + ${days})::text;`);

/** Smith's scheduled 10-acre job on Jones's field, 1 gal/acre at $10.00, with no split saved on it, as made from a quote. */
function makeJob(kind: 'ordinary' | 'tank') {
  const tag = randomUUID().slice(0, 8);
  const farm = (name: string) => ({ id: randomUUID(), name: `Invented ${name} ${tag}`, email: `lock-${name.toLowerCase()}-${tag}@fixture.example.test` });
  const c = { kind, job: randomUUID(), number: `LOCK-${kind[0].toUpperCase()}-${tag}`, field: randomUUID(), smith: farm('Smith'), jones: farm('Jones'), west: farm('West'),
    product: randomUUID(), rig: randomUUID(), line: randomUUID(), crew: randomUUID(), mixer: `Invented Mixer ${tag}` };
  owner(`INSERT INTO public.customers (id, farm_name, is_active, assigned_tier, email) VALUES
      ${[c.smith, c.jones, c.west].map((f) => `('${f.id}', '${f.name}', true, 1, '${f.email}')`).join(', ')};
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${c.field}', '${c.jones.id}', 'Invented Field ${tag}', 10, true, 'IA');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup)
      VALUES ('${c.product}', 'Invented Lock Product ${tag}', 'liquid', 'Gal', 'Gal', 'gal', 5, 10, 10, 10, true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${c.rig}', 'Invented Lock Rig ${tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name, created_by) VALUES ('${c.crew}', 'Invented Lock Crew ${tag}', '${actor}');
    INSERT INTO public.ground_crew_members (crew_id, name, is_active) VALUES ('${c.crew}', '${c.mixer}', true);`);
  setSwitch(String(kind === 'tank'));
  localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${c.product}', 'Main Warehouse', 1000, 0, 0);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
      VALUES ('${c.job}', '${c.number}', '${c.smith.id}', '${day(0)}', 'scheduled', '${actor}', '${c.rig}', 10, 10, '${actor}', public.compute_season('${day(0)}'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${c.job}', '${c.field}', 10, 0);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${c.line}', '${c.job}', '${c.product}', 10, 'gal', 1, 'gal', false, 500, 1000, 0, 'Main Warehouse');`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${c.job}';`)).toBe(kind === 'tank' ? 'batch' : 'at_completion');
  return c;
}
type Case = ReturnType<typeof makeJob>;
const loads = new Map<string, string>();

/** The first tank starts a tank job; the Start button an ordinary one. */
function start(c: Case) {
  if (c.kind === 'tank') {
    const load = randomUUID();
    const inputs = JSON.stringify([{ product_id: c.product, amount: 10, unit: 'gal', job_id: c.job, job_chemical_id: c.line }]);
    asUser(`SELECT public.confirm_field_load('${load}'::uuid, '${c.rig}'::uuid, '${c.mixer}', 100, 90, NULL, NULL, ARRAY['${c.job}'::uuid], '${inputs}'::jsonb, 'confirm-${load}') \\g /dev/null`);
    loads.set(c.job, load);
  } else {
    asUser(`SELECT public.start_job('${c.job}'::uuid, '${actor}'::uuid, 'start-${c.job}') \\g /dev/null`);
  }
  expect(localSql(`SELECT status FROM public.jobs WHERE id = '${c.job}';`)).toBe('in_progress');
}
/** Field Setup gives the field to another farm, with every rule on the table running. */
function sell(c: Case) {
  localSql(`UPDATE public.fields SET customer_id = '${c.west.id}' WHERE id = '${c.field}';`);
}
/** Sprays the ten acres and closes the job. */
function finish(c: Case) {
  if (c.kind === 'tank') {
    const load = loads.get(c.job)!;
    const revision = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`);
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const body = JSON.stringify({ field_id: c.field, applicator_id: actor, vehicle_id: c.rig, carrier_rate_gpa: 10, start_at: at(0.5), end_at: at(0.25),
      segments: [{ load_id: load, sprayed_revision_id: revision, observed_revision_id: revision, applied_acres: 10 }] });
    const gauge = JSON.stringify({ load_id: load, observed_revision_id: revision, leftover_gallons: 0, disposition: 'ran_dry' });
    // The crew saves its own pass; the office closes the job.
    setRole('applicator');
    asUser(`SELECT public.save_field_work_pass('${c.job}'::uuid, '${body}'::jsonb, NULL, NULL, '${gauge}'::jsonb, 'pass-${c.job}') \\g /dev/null`);
    setRole('admin');
    asUser(`SELECT public.close_field_job('${c.job}'::uuid, 'close-${c.job}') \\g /dev/null`);
  } else {
    asUser(`SELECT public.complete_job('${c.job}'::uuid, '{"field_acres":[{"field_id":"${c.field}","acres_applied":"10"}],"sprayed_on":"${day(0)}"}'::jsonb, '${actor}'::uuid, 'complete-${c.job}') \\g /dev/null`);
  }
}
const bills = (c: Case) => localSql(`SELECT coalesce(string_agg(cu.farm_name || ' ' || i.total_amount_cents, ', ' ORDER BY cu.farm_name), 'none') FROM public.invoices i
  JOIN public.customers cu ON cu.id = i.customer_id WHERE i.job_id = '${c.job}' AND i.deleted_at IS NULL AND i.status <> 'cancelled';`);
/** The payers and cents of a tank job's billing preview, once it is ready to bill. */
const tankBill = (c: Case) => asUser(`SELECT CASE WHEN (p->>'ready')::boolean THEN (SELECT string_agg(cu.farm_name || ' ' || (y->>'total_cents'), ', ' ORDER BY cu.farm_name)
  FROM jsonb_array_elements(p->'payers') y JOIN public.customers cu ON cu.id = (y->>'customer_id')::uuid) ELSE 'not ready: ' || (p->>'reasons') END FROM public.preview_field_job_invoices('${c.job}'::uuid) p;`);

/** A fresh copy has no field billing start date, and without one no invoice can be made. A date already there stays. */
function ensureBillingStart() {
  const shown = localSql("SELECT updated_at FROM public.app_settings WHERE setting_key = 'field_billing_start_date' AND setting_value = '';");
  if (shown) asUser(`SELECT public.set_field_billing_start_date('2026-12-05', '${shown}', '${randomUUID()}') \\g /dev/null`);
}
async function openApp(page: Page) {
  const caught: unknown[] = [];
  await page.route('**/functions/v1/send-email', async (route) => {
    if (route.request().method() === 'POST') caught.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
  });
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  return caught;
}
/** Opens the window of one notice, checks that it names Jones and not West, and closes it without sending. */
async function told(page: Page, c: Case, button: string, says: string) {
  await page.goto(`/jobs/${c.job}`);
  await page.getByRole('button', { name: button }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(`This emails 1 farm ${says} job ${c.number}`);
  await expect(ask).toContainText(c.jones.name);
  await expect(ask).not.toContainText(c.west.name);
  await page.screenshot({ path: test.info().outputPath(`${c.kind}-${button.split(' ')[1].toLowerCase()}.png`) });
  await ask.getByRole('button', { name: 'Cancel' }).click();
}

/** Who a printed worker protection notice is made out to, read from the file itself. */
const madeOutTo = async (file: Download) => /operator: ([^)]*)\)/.exec((await readFile(await file.path())).toString('latin1'))?.[1] ?? 'nobody';

test.beforeAll(() => {
  [actor, startRole] = localSql(`SELECT id || '|' || role FROM public.profiles WHERE email = '${login}';`).split('|');
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`);
  expect(batchSwitch).not.toBe('');
  setRole('admin');
  ensureBillingStart();
});
test.afterAll(() => {
  if (startRole) setRole(startRole);
  if (batchSwitch) setSwitch(batchSwitch);
});

for (const kind of ['ordinary', 'tank'] as const) {
  test(`${kind} job: sold after the start, both notices and the bill keep the first owner`, async ({ page }) => {
    test.setTimeout(180_000);
    const c = makeJob(kind);
    const caught = await openApp(page);
    start(c);
    sell(c);
    await told(page, c, 'Send Pre-Notification', 'with acres still to spray on');
    finish(c);
    await told(page, c, 'Send Post-Notification', 'sprayed on');
    // The office's worker protection notice of the finished job: one for the farm that pays, one for the farm that owns the field now.
    const notices: Download[] = [];
    page.on('download', (file) => notices.push(file));
    await page.getByRole('button', { name: 'WPS Notice' }).click();
    await expect.poll(() => notices.length, { timeout: 20_000 }).toBe(2);
    expect((await Promise.all(notices.map(madeOutTo))).sort()).toEqual([c.jones.name, c.west.name]);
    await page.getByRole('alertdialog', { name: 'Did every WPS file arrive?' }).getByRole('button', { name: 'Not all' }).click();
    if (kind === 'ordinary') {
      await page.getByRole('button', { name: 'Transfer to Invoice' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer to Invoice' }).click();
      await expect.poll(() => bills(c), { timeout: 20_000 }).toBe(`${c.jones.name} 10000`); // 10 gal at $10.00
    } else {
      // What the billing preview of a tank job says; its invoice button has its own walk.
      expect(tankBill(c)).toBe(`${c.jones.name} 10000`);
    }
    expect(caught).toHaveLength(0);
  });
}

test('a farm picked by hand for the whole field gives way to the owner when the job starts', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob('ordinary');
  const saved = () => localSql(`SELECT coalesce(string_agg(cu.farm_name || ' ' || trim_scale(s.split_pct), ', '), 'none') FROM public.job_field_shares s
    JOIN public.customers cu ON cu.id = s.customer_id WHERE s.job_id = '${c.job}';`);
  const caught = await openApp(page);
  await page.goto(`/jobs/${c.job}`);
  const payer = page.getByPlaceholder('Select customer...').last();
  await expect(payer).toHaveValue(c.jones.name);
  await payer.fill(c.west.name);
  await page.getByRole('listbox').getByText(c.west.name).click();
  await expect(page.getByText('To have another farm pay for all of it, set that up in Field Setup.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('picked-by-hand.png') });
  await page.getByRole('button', { name: 'Save Changes' }).first().click();
  await expect.poll(saved, { timeout: 20_000 }).toBe(`${c.west.name} 100`);
  // The worker protection notice the crew member prints now goes to the owner, not to the farm picked. A crew member sees the names of
  // the job's customer and of its payers only, so the job is Jones's for this step.
  const jobOf = (farm: string) => owner(`UPDATE public.jobs SET customer_id = '${farm}' WHERE id = '${c.job}';`);
  const files: Download[] = [];
  page.on('download', (file) => files.push(file));
  jobOf(c.jones.id);
  setRole('applicator');
  try {
    await page.reload();
    await page.getByRole('button', { name: 'WPS Notice' }).click();
    await expect.poll(() => localSql(`SELECT printed_at IS NOT NULL FROM public.jobs WHERE id = '${c.job}';`), { timeout: 20_000 }).toBe('t');
    await expect(page.getByRole('alertdialog', { name: 'Did every WPS file arrive?' })).toHaveCount(0);
    expect(await Promise.all(files.map(madeOutTo))).toEqual([c.jones.name]);
    await page.screenshot({ path: test.info().outputPath('crew-wps.png') });
  } finally { setRole('admin'); }
  jobOf(c.smith.id);
  await page.reload();
  await expect(payer).toHaveValue(c.jones.name);
  await page.getByRole('button', { name: 'Start Job' }).first().click();
  await expect.poll(() => localSql(`SELECT status FROM public.jobs WHERE id = '${c.job}';`), { timeout: 20_000 }).toBe('in_progress');
  expect(saved()).toBe(`${c.jones.name} 100`);
  sell(c);
  await page.reload();
  await expect(payer).toHaveValue(c.jones.name);
  expect(caught).toHaveLength(0);
});

test('Complete Job on a job nobody started files the acres typed, for the owner', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob('ordinary');
  await openApp(page);
  await page.goto(`/jobs/${c.job}`);
  await page.getByRole('button', { name: 'Complete Job' }).first().click();
  const form = page.getByRole('dialog', { name: 'Complete Job' });
  await form.getByLabel(/Invented Field/).fill('8');
  await form.getByRole('button', { name: 'Complete Job' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /Complete/ }).click();
  await expect.poll(() => localSql(`SELECT j.status || ' ' || coalesce((SELECT string_agg(trim_scale(f.acres)::text, ',') FROM public.application_records r
    JOIN public.application_record_fields f ON f.application_record_id = r.id WHERE r.source_type = 'job' AND r.source_id = j.id), 'none') || ' '
    || coalesce((SELECT string_agg(cu.farm_name || ' ' || trim_scale(s.split_pct) || ' ' || s.is_primary, ',') FROM public.job_field_shares s JOIN public.customers cu ON cu.id = s.customer_id
      WHERE s.job_id = j.id AND s.field_id = '${c.field}'), 'none')
    FROM public.jobs j WHERE j.id = '${c.job}';`), { timeout: 20_000 }).toBe(`completed 8 ${c.jones.name} 100 true`);
});
