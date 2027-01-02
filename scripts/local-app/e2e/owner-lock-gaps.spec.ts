/**
 * Who pays when the app is not sure, or has an old answer (docs/plans/2027-01-01-owner-lock-gaps-CONTRACT.md). Invented data on the local
 * test copy. Needs 20270510110000. The walk sets the tank stock switch and the role it needs, and puts both back.
 * 1. An ordinary job from before the owner lock, completed with no split anywhere: the page says so, the office picks Jones, changes it to
 *    Smith, and the invoice goes to Smith.
 * 2. Field Setup goes from 70/30 to 50/50 today and the page still shows 70/30, as it does just after midnight: the save stores 50/50.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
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
const setSwitch = (value: string) => localSql(`UPDATE public.app_settings SET setting_value = '${value}' WHERE setting_key = 'field_batch_stock_enabled';`);
const TODAY = localSql("SELECT (now() AT TIME ZONE 'America/Chicago')::date::text;");

/** Smith's scheduled ordinary 10-acre job on Jones's field, 1 gal/acre at $10.00, with no split saved on it. */
function makeJob() {
  const tag = randomUUID().slice(0, 8);
  const farm = (name: string) => ({ id: randomUUID(), name: `Invented ${name} ${tag}` });
  const c = { job: randomUUID(), number: `GAPS-${tag}`, field: randomUUID(), fieldName: `Invented Field ${tag}`, smith: farm('Smith'), jones: farm('Jones'), west: farm('West'), product: randomUUID(), rig: randomUUID() };
  owner(`INSERT INTO public.customers (id, farm_name, is_active, assigned_tier) VALUES ${[c.smith, c.jones, c.west].map((f) => `('${f.id}', '${f.name}', true, 1)`).join(', ')};
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${c.field}', '${c.jones.id}', '${c.fieldName}', 10, true, 'IA');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup)
      VALUES ('${c.product}', 'Invented Gaps Product ${tag}', 'liquid', 'Gal', 'Gal', 'gal', 5, 10, 10, 10, true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${c.rig}', 'Invented Gaps Rig ${tag}', 'ground', 'active');`);
  setSwitch('false');
  localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${c.product}', 'Main Warehouse', 1000, 0, 0);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
      VALUES ('${c.job}', '${c.number}', '${c.smith.id}', '${TODAY}', 'scheduled', '${actor}', '${c.rig}', 10, 10, '${actor}', public.compute_season('${TODAY}'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${c.job}', '${c.field}', 10, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${c.job}', '${c.product}', 10, 'gal', 1, 'gal', false, 500, 1000, 0, 'Main Warehouse');`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${c.job}';`)).toBe('at_completion');
  return c;
}
type Case = ReturnType<typeof makeJob>;
const saved = (c: Case) => localSql(`SELECT coalesce(string_agg(cu.farm_name || ' ' || trim_scale(s.split_pct), ', ' ORDER BY cu.farm_name), 'none') FROM public.job_field_shares s
  JOIN public.customers cu ON cu.id = s.customer_id WHERE s.job_id = '${c.job}';`);

async function openJob(page: Page, c: Case) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/jobs/${c.job}`);
}

test.beforeAll(() => {
  [actor, startRole] = localSql(`SELECT id || '|' || role FROM public.profiles WHERE email = '${login}';`).split('|');
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`);
  owner(`UPDATE public.profiles SET role = 'admin' WHERE id = '${actor}';`);
});
test.afterAll(() => {
  if (startRole) owner(`UPDATE public.profiles SET role = '${startRole}' WHERE id = '${actor}';`);
  if (batchSwitch) setSwitch(batchSwitch);
});

test('a completed job with no payer anywhere: the office picks the farm, changes it, and makes the invoice', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  asUser(`SELECT public.start_job('${c.job}'::uuid, '${actor}'::uuid, 'start-${c.job}') \\g /dev/null`);
  asUser(`SELECT public.complete_job('${c.job}'::uuid, '{"field_acres":[{"field_id":"${c.field}","acres_applied":"10"}],"sprayed_on":"${TODAY}"}'::jsonb, '${actor}'::uuid, 'complete-${c.job}') \\g /dev/null`);
  // As a job started before the owner lock: nobody was saved, and the field was sold before anybody looked.
  owner(`DELETE FROM public.job_field_shares WHERE job_id = '${c.job}'; UPDATE public.job_field_owners SET owner_id = '${c.west.id}' WHERE job_id = '${c.job}'; UPDATE public.fields SET customer_id = '${c.west.id}' WHERE id = '${c.field}';`);
  await openJob(page, c);
  await expect(page.getByText(`No one is set up to pay for ${c.fieldName}, and the app has no sure record of who owned it when this job started.`)).toBeVisible();
  const payer = page.getByPlaceholder('Select customer...').last();
  const press = page.getByRole('button', { name: 'Save payer' });
  const pick = async (name: string) => { await payer.fill(name); await page.getByRole('listbox').getByText(name).click(); await press.click(); };
  await expect(payer).toHaveValue('');
  await expect(press).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('asks-who-pays.png'), fullPage: true });
  await pick(c.jones.name);
  await expect.poll(() => saved(c), { timeout: 20_000 }).toBe(`${c.jones.name} 100`);
  await expect(page.getByText(`This farm was picked by hand for ${c.fieldName}. You can change it until the job is invoiced.`)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('picked.png'), fullPage: true });
  await pick(c.smith.name);
  await expect.poll(() => saved(c), { timeout: 20_000 }).toBe(`${c.smith.name} 100`);
  await page.getByRole('button', { name: 'Transfer to Invoice' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer to Invoice' }).click();
  await expect.poll(() => localSql(`SELECT coalesce(string_agg(cu.farm_name || ' ' || i.total_amount_cents, ', '), 'none') FROM public.invoices i
    JOIN public.customers cu ON cu.id = i.customer_id WHERE i.job_id = '${c.job}' AND i.deleted_at IS NULL;`), { timeout: 20_000 }).toBe(`${c.smith.name} 10000`); // 10 gal at $10.00
});

test("a Field Setup split that begins today is saved, also while the page still shows yesterday's", async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  const version = (number: number, from: string, jones: number) => { const id = randomUUID(); return `INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES ('${id}', '${c.field}', ${number}, ${from});
    INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct)
      VALUES ('${id}', '${c.jones.id}', ${jones}000000, ${jones}000000), ('${id}', '${c.smith.id}', ${100 - jones}000000, ${100 - jones}000000);`; };
  owner(version(1, "'2026-01-01'", 70));
  localSql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${c.field}') \\g /dev/null`);
  owner(version(2, `'${TODAY}'`, 50));
  await openJob(page, c);
  const percents = page.getByPlaceholder('%');
  await expect.poll(async () => (await percents.evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value))).sort()).toEqual(['30', '70']);
  await page.getByRole('button', { name: 'Save Changes' }).first().click();
  await expect.poll(() => saved(c), { timeout: 20_000 }).toBe(`${c.jones.name} 50, ${c.smith.name} 50`);
  await expect.poll(async () => (await percents.evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value))).sort(), { timeout: 20_000 }).toEqual(['50', '50']);
  await page.screenshot({ path: test.info().outputPath('split-of-today.png'), fullPage: true });
});
