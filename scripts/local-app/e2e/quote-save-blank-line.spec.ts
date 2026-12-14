// #3815 (Mason, 2026-12-13): Save draft lists a line that has typed values but no product, instead of
// saving the rest and silently dropping what was typed on it.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const farm = `Blank Line Farm ${run}`;
const product = { id: randomUUID(), name: `Blank Line Product ${run}` };

test.beforeAll(() => {
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_per_acre, rate_unit, is_active)
      VALUES ('${product.id}', '${product.name}', 'liquid', 'Gal', 'Gal', 2, 'Gal', true);
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET tier1_price = 10.00, current_cost = 6.00 WHERE id = '${product.id}';
    COMMIT;`);
});

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('Save draft lists a typed line with no product instead of dropping it', async ({ page }) => {
  let saveRequests = 0;
  page.on('request', (request) => { if (request.url().endsWith('/rpc/save_quote')) saveRequests += 1; });
  await signIn(page);
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(`^${farm}`) }).click();
  await expect(async () => {
    await page.getByRole('button', { name: 'Add one' }).click({ timeout: 1000 });
    await expect(page.getByRole('button', { name: 'Select product', exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole('button', { name: 'Select product', exact: true }).click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(product.name);
  await page.getByRole('dialog', { name: 'Select Product' }).getByRole('button', { name: new RegExp(product.name) }).click();
  await page.getByLabel('Actual rate').fill('2');
  await page.getByLabel('Acres', { exact: true }).fill('40');

  // A second line with a typed price and acres but no product.
  const section1 = page.getByRole('group', { name: 'Section 1', exact: true });
  await section1.getByRole('button', { name: 'Add product', exact: true }).click();
  await page.getByLabel('Price per unit').last().fill('8');
  await page.getByLabel('Acres', { exact: true }).last().fill('12');

  await page.getByRole('button', { name: 'Save draft', exact: true }).first().click();
  const problems = page.getByRole('region', { name: 'Problems to fix before saving' });
  await expect(problems.getByRole('listitem')).toHaveText([
    'A line in "Section 1" has no product. Pick a product or remove the line.',
  ]);
  await expect(page.getByRole('button', { name: 'Select product', exact: true })).toBeFocused();
  await test.info().attach('typed-line-without-product', { body: await page.screenshot(), contentType: 'image/png' });
  expect(saveRequests).toBe(0);

  // Following the prompt keeps what was typed: picking the product does not replace the typed price.
  await page.getByRole('button', { name: 'Select product', exact: true }).click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(product.name);
  await page.getByRole('dialog', { name: 'Select Product' }).getByRole('button', { name: new RegExp(product.name) }).click();
  await expect(page.getByLabel('Price per unit').last()).toHaveValue('8');
  await expect(page.getByLabel('Acres', { exact: true }).last()).toHaveValue('12');
  await expect(problems).toHaveCount(0);
  await test.info().attach('typed-price-kept', { body: await page.screenshot(), contentType: 'image/png' });
});
