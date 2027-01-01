import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql as sql } from './local-db';

// The over-label warning compares units of one kind: a rate in ounces against a label maximum in pounds
// (dry) or quarts (liquid). It stays a warning, so the job still saves.
const run = randomUUID().slice(0, 8);
const customer = randomUUID();
const farmField = randomUUID();
const fieldName = `Invented Label Unit Field ${run}`;
const dry = { id: randomUUID(), name: `Invented Label Dry ${run}`, form: 'dry', stock: 'Lb', rateUnit: 'Dry oz', max: 2, maxUnit: 'lb/A' };
const liquid = { id: randomUUID(), name: `Invented Label Liquid ${run}`, form: 'liquid', stock: 'Gal', rateUnit: 'oz', max: 1, maxUnit: 'qt/A' };
const products = [dry, liquid];

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test.beforeAll(() => {
  // No saved mode means the app's default, 'warn'.
  expect(sql("SELECT setting_value FROM public.app_settings WHERE setting_key = 'label_rate_guardrail_mode';")).toMatch(/^(warn)?$/);
  sql(`INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Label Unit Farm ${run}', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${farmField}', '${customer}', '${fieldName}', 10);
    BEGIN; SET LOCAL session_replication_role = replica; -- the price guard admits only the pricing screens' path
    ${products.map((p) => `INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, current_cost, max_label_rate, max_label_rate_unit)
      VALUES ('${p.id}', '${p.name}', '${p.form}', '${p.stock}', '${p.stock}', 6, ${p.max}, '${p.maxUnit}');`).join('\n')}
    COMMIT;`);
});

test.afterAll(() => {
  const jobs = `SELECT id FROM public.jobs WHERE customer_id = '${customer}'`;
  const ids = products.map((p) => `'${p.id}'`).join(',');
  // Invented test rows only, in the local test database.
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.idempotency_keys WHERE (result->>'job_id')::uuid IN (${jobs});
    DELETE FROM public.activity_feed WHERE customer_id = '${customer}' OR related_entity_id IN (${jobs});
    DELETE FROM public.inventory_holds WHERE product_id IN (${ids});
    DELETE FROM public.job_chemicals WHERE job_id IN (${jobs});
    DELETE FROM public.job_field_shares WHERE job_id IN (${jobs});
    DELETE FROM public.job_fields WHERE job_id IN (${jobs});
    DELETE FROM public.jobs WHERE customer_id = '${customer}';
    DELETE FROM public.product_change_history WHERE product_id IN (${ids});
    DELETE FROM public.products WHERE id IN (${ids});
    DELETE FROM public.fields WHERE id = '${farmField}';
    DELETE FROM public.customers WHERE id = '${customer}';
    COMMIT;`);
});

test('the job screen warns over the label maximum across units, stays quiet under it, and still saves', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.goto(`/jobs/new?customer_id=${customer}`);
  await page.getByRole('button', { name: 'Add Field' }).click();
  await page.getByPlaceholder('Select field...').fill(fieldName);
  await page.getByRole('option', { name: fieldName }).click();
  await page.locator('div:has(> label:text-is("Acres")) input').first().fill('10');

  const row = (i: number) => page.locator('#job-chemicals div.space-y-3 > div.border.rounded-lg').nth(i);
  const box = (i: number, label: string) => row(i).locator(`div:has(> label:text-is("${label}")) input`);
  const addChemical = async (i: number, p: { name: string; rateUnit: string }, rate: string) => {
    await page.getByRole('button', { name: 'Add Chemical' }).click();
    await row(i).getByPlaceholder('Select product...').fill(p.name);
    await page.getByRole('option', { name: new RegExp(p.name) }).first().click();
    await row(i).locator('div:has(> label:text-is("Rate Unit")) select').selectOption(p.rateUnit);
    await row(i).locator('div:has(> label:text-is("Unit")) select').selectOption(p.rateUnit);
    await box(i, 'Rate/ac').fill(rate);
    const price = row(i).locator('div:has(> label:text-matches("^Price [$]/")) input');
    await expect(async () => {
      await price.fill('1.00');
      await expect(price).toHaveValue('1.00', { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
  };
  for (const [i, p] of products.entries()) await addChemical(i, p, '40');
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath('job-over-label.png') });
  await expect(row(0)).toContainText('Over label rate (40 Dry oz > 2 lb/A)');
  await expect(row(1)).toContainText('Over label rate (40 oz > 1 qt/A)');

  // Exactly at the maximum (32 oz = 2 lb = 1 qt) and below it: checked, no warning.
  for (const rate of ['32', '12']) {
    for (const i of [0, 1]) {
      await box(i, 'Rate/ac').fill(rate);
      await expect(row(i)).not.toContainText('Over label rate');
      await expect(row(i)).not.toContainText('rate not checked');
    }
  }
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath('job-within-label.png') });

  // The same product on a second line: 24 oz and 1.5 pt are each under 1 qt, and 1.5 qt together.
  await box(1, 'Rate/ac').fill('24');
  await addChemical(2, { name: products[1].name, rateUnit: 'Pt' }, '1.5');
  for (const i of [1, 2]) await expect(row(i)).toContainText("Over label rate (1.5 qt/A with this product's other lines > 1 qt/A)");
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath('job-split-lines.png') });

  await box(0, 'Rate/ac').fill('40');
  await expect(row(0)).toContainText('Over label rate');
  const saved = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'));
  await page.getByRole('button', { name: /Save Job/ }).click();
  expect((await saved).ok()).toBe(true);
  expect(sql(`SELECT string_agg(c.rate_per_acre::float8 || ' ' || c.rate_unit, ', ' ORDER BY c.sort_order)
    FROM public.job_chemicals c JOIN public.jobs j ON j.id = c.job_id WHERE j.customer_id = '${customer}';`)).toBe('40 Dry oz, 24 oz, 1.5 Pt');
});

test('the field invoice warns the same way', async ({ page }) => {
  await signIn(page);
  await page.goto('/invoices/field-app/new');
  await page.getByRole('button', { name: /Chemical/ }).first().click();
  for (const p of products) {
    await page.getByRole('button', { name: 'Add Chemical' }).click();
    await page.getByPlaceholder('Search product...').last().fill(p.name);
    await page.getByRole('button', { name: new RegExp(p.name) }).last().click();
    const line = page.locator('tr').filter({ hasText: p.name });
    await line.locator('select').first().selectOption(p.rateUnit);
    await line.locator('input[type="number"]').first().fill('40');
  }
  await page.screenshot({ path: test.info().outputPath('invoice-over-label.png'), fullPage: true });
  await expect(page.getByText('Over label rate (40 Dry oz > 2 lb/A)')).toBeVisible();
  await expect(page.getByText('Over label rate (40 oz > 1 qt/A)')).toBeVisible();
  for (const p of products) await page.locator('tr').filter({ hasText: p.name }).locator('input[type="number"]').first().fill('32');
  await expect(page.getByText(/Over label rate|rate not checked/)).toHaveCount(0);
});
