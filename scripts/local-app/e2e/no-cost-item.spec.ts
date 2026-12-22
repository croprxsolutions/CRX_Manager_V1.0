import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// No-cost items (20270501100000), walked with invented data exactly as the office will do it: add a new product, price
// it at $0 through the reviewed change, mark it, then quote it at $0. An older $0 product only says to add a new one.
const run = Date.now();
const customerId = randomUUID();
const oldId = randomUUID();
const farm = `No Cost Farm ${run}`;
const water = `No Cost Water ${run} (invented)`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

test('a new $0 product is marked a no-cost item and saves on a quote at $0', async ({ page }) => {
  test.setTimeout(180_000);
  // The older product: the database owner sets what an existing $0 product looks like after the change.
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active)
      VALUES ('${oldId}', 'Old Water ${run} (invented)', 'Other', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET current_cost = 0, tier1_price = 0, tier2_price = 0, tier3_price = 0, no_cost_eligible = false
      WHERE id = '${oldId}';
    COMMIT;`);

  await signIn(page);
  await page.goto(`/products/${oldId}`);
  await expect(page.getByText(/Only a newly added product can be a\s+no-cost item/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Mark as no-cost item' })).toHaveCount(0);
  await shot(page, '1-old-product');

  // Add the new product and price it at $0 on screen.
  await page.goto('/products/new');
  await page.getByLabel(/product name/i).fill(water);
  await page.locator('.border-t').filter({ hasText: 'Product Form' }).locator('select').selectOption('liquid');
  await page.locator('.border-t').filter({ hasText: 'Inventory Unit' }).locator('select').selectOption('Gal');
  await page.getByRole('button', { name: 'Create Product' }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/);
  const productId = page.url().split('/').at(-1)!;
  await page.getByLabel('Pricing mode').selectOption('price_driven');
  for (const tier of [1, 2, 3]) await page.getByLabel(`Tier ${tier} price`).fill('0');
  await page.getByRole('button', { name: 'Update cost' }).click();
  await page.getByLabel('New Cost').fill('0');
  await page.getByRole('button', { name: 'Review Cost Change' }).click();
  const source = page.getByLabel('Source', { exact: true });
  await expect(source).toBeVisible();
  await source.selectOption({ index: 1 });
  await page.getByLabel('Source detail').fill('Invented walkthrough');
  await page.getByLabel('Reason for the change').fill('Water is free');
  await shot(page, '2-price-review-reason');
  await page.getByRole('button', { name: /preview/i }).last().click();
  const apply = page.getByRole('button', { name: 'Apply approved changes' });
  await expect(apply).toBeVisible({ timeout: 20_000 });
  await shot(page, '3-price-preview');
  const preview = page.getByRole('dialog').filter({ has: apply });
  for (const box of await preview.getByRole('checkbox').all()) await box.check();
  for (const box of await preview.getByRole('textbox').all()) await box.fill('Water is free');
  await apply.click();

  // Mark it: blank is refused on screen, a reason saves, and the locks survive a reload.
  await page.getByRole('button', { name: 'Mark as no-cost item' }).click({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Mark permanently' }).click();
  await expect(page.getByText('Reason is required.')).toBeVisible();
  await page.getByPlaceholder('Why does it have no cost?').fill('!!!');
  await page.getByRole('button', { name: 'Mark permanently' }).click();
  await expect(page.getByText(/Nothing was saved\./).first()).toBeVisible({ timeout: 15_000 });
  await shot(page, '4-unreadable-reason-refused');
  await page.getByPlaceholder('Why does it have no cost?').fill('Water is free to customers');
  await page.getByRole('button', { name: 'Mark permanently' }).click();
  await expect(page.getByText('No-cost item.', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.getByText('No-cost item.', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Reason: Water is free to customers/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update cost' })).toHaveCount(0);
  await expect(page.getByLabel('Tier 1 price')).toBeDisabled();
  await expect(page.getByLabel(/^MSRP per/)).toBeDisabled();
  await shot(page, '5-marked');

  // Quote it at $0, the save that failed on 2026-12-20.
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(farm, 'i') }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(water);
  await page.getByRole('button', { name: water }).last().click();
  await page.getByLabel('Quantity', { exact: true }).fill('100');
  await page.getByLabel('Quantity', { exact: true }).blur();
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}/i, { timeout: 20_000 });
  const line = () => localSql(`SELECT total_units_needed::float8 || '|' || price_per_unit::float8 || '|' || cost_at_quote_cents || '|' || total_price::float8
    FROM public.quote_items WHERE product_id = '${productId}'`);
  expect(line()).toBe('100|0|0|0');
  await page.reload();
  // The quote screen shows a stated $0 price as its grey 0.00.
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue(/^100(\.0+)?$/, { timeout: 20_000 });
  await expect(page.getByLabel('Price per unit', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Price per unit', { exact: true })).toHaveAttribute('placeholder', '0.00');
  await shot(page, '6-quote-saved');

  // A price on it is refused in plain words and nothing changes.
  await page.getByLabel('Price per unit', { exact: true }).fill('0.50');
  await page.getByLabel('Price per unit', { exact: true }).blur();
  const refusal = page.waitForResponse((response) => response.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const answer = await refusal;
  expect(answer.ok()).toBe(false);
  expect(await answer.text()).toContain('PRICE_FIXED_AT_ZERO');
  await expect(page.getByText(`Nothing was saved. ${water} is always given at $0. Set its price to $0.00, then save again.`)).toBeVisible({ timeout: 20_000 });
  await shot(page, '7-price-refused');
  expect(line()).toBe('100|0|0|0');
});
