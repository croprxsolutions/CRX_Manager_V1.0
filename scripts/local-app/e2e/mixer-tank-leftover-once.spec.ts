import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { localSql } from './local-db';

// After a tank is corrected the tablet asks for its leftover until it is recorded, then no more, also after a reload. A leftover
// the next tank has already taken can be recorded again as it is. Invented data only; the local office login does the work.
const tag = randomUUID().slice(0, 6);
const id = (name: string) => `md5('mixer-left-${tag}-${name}')::uuid`;
const [loadA, loadB, loadC] = [randomUUID(), randomUUID(), randomUUID()];
const email = process.env.LOCAL_TEST_EMAIL!;
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });

function asOffice(sql: string) {
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}'`);
  return localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${actor}","role":"authenticated"}', true) \\g /dev/null
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;`);
}
/** 300 finished gallons with 10 gal of herbicide; the leftover is gallons and what became of it, or not recorded. */
const confirm = (load: string, rig: string, job: string, leftover: string) => asOffice(`SELECT public.confirm_field_load('${load}', ${id(rig)}, 'Pat ${tag}', 300, 290, ${leftover}, ARRAY[${id(job)}],
  jsonb_build_array(jsonb_build_object('product_id', ${id('herbicide')}, 'amount', 10, 'unit', 'gal', 'job_id', ${id(job)}, 'job_chemical_id', ${id(`line-${job}`)})), 'confirm-${load}') \\g /dev/null`);
const leftoverOf = (load: string) => localSql(`SELECT leftover_disposition || ' ' || trim_scale(leftover_gallons) || (CASE WHEN leftover_recorded_revision_id = current_revision_id THEN ', up to date' ELSE ', out of date' END)
  FROM public.field_loads WHERE id = '${load}'`);
const again = (page: Page) => page.getByRole('button', { name: 'Record leftover again' });

async function openTank(page: Page, load: string) {
  await page.goto(`/mixer?load=${load}`);
  await expect(page.getByRole('button', { name: 'Correct load' })).toBeVisible({ timeout: 20_000 });
}
async function correctTo(page: Page, amount: string) {
  await page.getByRole('button', { name: 'Correct load' }).click();
  await page.getByLabel('Reason for the correction').fill('Scale ticket');
  await page.getByLabel('Tank amount').fill(amount);
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Load corrected. Stock was adjusted to match.').first()).toBeVisible({ timeout: 20_000 });
}

test("a corrected tank's leftover is asked for once", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 820, height: 1180 });
  const job = (key: string, rig: string) => `(${id(key)}, 'LEFT-${tag}-${key}', ${id('cust')}, 'scheduled', current_date, ${id(rig)}, 40, 'batch')`;
  const each = (row: (key: string) => string) => ['a', 'b', 'c'].map(row).join(', ');
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, account_number) VALUES (${id('cust')}, 'Invented Leftover Farm ${tag}', 'LEFT-${tag}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (${id('f1')}, ${id('cust')}, 'North 40 ${tag}', 40);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit) VALUES (${id('herbicide')}, 'Herbicide ${tag}', 'liquid', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available) VALUES (${id('herbicide')}, 'Main Warehouse', 100);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES (${id('rig1')}, 'Left Rig 1 ${tag}', 'ground', 'active'), (${id('rig2')}, 'Left Rig 2 ${tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name) VALUES (${id('crew')}, 'Left Crew ${tag}');
    INSERT INTO public.ground_crew_members (crew_id, name) VALUES (${id('crew')}, 'Pat ${tag}');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, vehicle_id, total_acres, stock_path) VALUES ${job('a', 'rig1')}, ${job('b', 'rig2')}, ${job('c', 'rig2')};
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${each((key) => `(${id(key)}, ${id('f1')}, 40, 0)`)};
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, sort_order, warehouse, customer_supplied) VALUES
      ${each((key) => `(${id(`line-${key}`)}, ${id(key)}, ${id('herbicide')}, 1, 'gal', 0.25, 'gal/ac', 0, 'Main Warehouse', false)`)};
    COMMIT;`);
  confirm(loadA, 'rig1', 'a', "20, 'to_tote'");
  confirm(loadB, 'rig2', 'b', "50, 'carried'");

  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  // 1. Corrected: asked, also after a reload. Recorded: not asked, also after a reload.
  await openTank(page, loadA);
  await expect(again(page)).toHaveCount(0);
  await correctTo(page, '11');
  await expect(again(page)).toBeVisible();
  await openTank(page, loadA);
  await expect(again(page)).toBeVisible();
  await shot(page, info, '01-asked-after-a-correction');
  await again(page).click();
  await page.getByRole('button', { name: 'To a tote' }).click();
  await page.getByLabel('Gallons left').fill('20');
  await page.getByRole('button', { name: 'Save leftover' }).click();
  await expect(page.getByText('Leftover saved.').first()).toBeVisible({ timeout: 20_000 });
  expect(leftoverOf(loadA)).toBe('to_tote 20, up to date');
  await page.reload();
  await openTank(page, loadA);
  await expect(page.getByText(/^Leftover:/)).toContainText('20 gal');
  await expect(again(page)).toHaveCount(0);
  await shot(page, info, '02-not-asked-after-a-reload');

  // 2. Corrected, and then the next tank on the rig takes the carried leftover. The same gallons can be recorded; others cannot.
  await openTank(page, loadB);
  await correctTo(page, '12');
  confirm(loadC, 'rig2', 'c', "0, 'ran_dry'");
  const taken = () => localSql(`SELECT trim_scale(carried_in_gallons) FROM public.field_loads WHERE id = '${loadC}'`);
  expect(taken()).toBe('50');
  await openTank(page, loadB);
  await again(page).click();
  await page.getByRole('button', { name: 'Carried to next load' }).click();
  await page.getByLabel('Gallons left').fill('40');
  await page.getByRole('button', { name: 'Save leftover' }).click();
  await expect(page.getByText(/The next tank already took this leftover, so it cannot change\. Enter it the same as shown on this tank/).first()).toBeVisible({ timeout: 20_000 });
  expect(leftoverOf(loadB)).toBe('carried 50, out of date');
  await page.getByLabel('Gallons left').fill('50');
  await page.getByRole('button', { name: 'Save leftover' }).click();
  await expect(page.getByText('Leftover saved.').first()).toBeVisible({ timeout: 20_000 });
  expect(leftoverOf(loadB)).toBe('carried 50, up to date');
  expect(taken()).toBe('50');
  await openTank(page, loadB);
  await expect(again(page)).toHaveCount(0);
  await shot(page, info, '03-taken-leftover-recorded');
});
