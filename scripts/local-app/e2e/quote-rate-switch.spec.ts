import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// PR 8 (B7, Mason 2026-12-08): switching a line's product loads the new product's default rate,
// never the old typed one; with no default the rate is blank, and a note says what happened.
const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const farm = `Rate Switch Farm ${run}`;
const products = [
  { id: randomUUID(), name: `Rate A ${run}`, rate: '32', unit: 'fl oz' },
  { id: randomUUID(), name: `Rate B ${run}`, rate: '1', unit: 'Gal' },
  { id: randomUUID(), name: `Rate C ${run}`, rate: 'NULL', unit: null },
];

function seed() {
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_per_acre, rate_unit, is_active)
      VALUES ${products.map((p) => `('${p.id}', '${p.name}', 'liquid', 'Gal', 'Gal', ${p.rate}, ${p.unit ? `'${p.unit}'` : 'NULL'}, true)`).join(', ')};
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET tier1_price = 7.25, current_cost = 2.25
      WHERE id IN (${products.map((p) => `'${p.id}'`).join(', ')});
    SET LOCAL session_replication_role = origin;
    COMMIT;`);
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function choose(page: Page, name: string, opener: ReturnType<Page['getByRole']>) {
  await opener.click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(name);
  await page.getByRole('dialog', { name: 'Select Product' }).getByRole('button', { name: new RegExp(name) }).click();
}

function stored(quoteId: string) {
  return JSON.parse(localSql(`SELECT coalesce(json_agg(row_to_json(l)), '[]') FROM (
    SELECT i.product_id, i.actual_rate, i.rate_unit, i.acres, i.total_units_needed, i.total_price
    FROM public.quote_items i WHERE i.quote_id = '${quoteId}' ORDER BY i.sort_order) l`));
}

test.beforeAll(seed);
test.beforeEach(async ({ page }) => signIn(page));

test('a switched product loads its own rate or asks for one, and Save refuses a blank rate', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(`^${farm}`) }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await choose(page, products[0].name, page.getByRole('button', { name: 'Select product', exact: true }));
  const rate = page.getByLabel('Actual rate', { exact: true });
  await expect(rate).toHaveValue('32');
  await page.getByLabel('Acres', { exact: true }).fill('80');
  const saved = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/i);
  const quoteId = page.url().split('/').at(-1)!;
  const before = stored(quoteId);
  expect(before).toEqual([expect.objectContaining({ product_id: products[0].id, actual_rate: 32, rate_unit: 'fl oz', acres: 80 })]);

  // A to B: B's own default rate, and the note says so.
  await choose(page, products[1].name, page.getByRole('button', { name: products[0].name, exact: true }));
  await expect(rate).toHaveValue('1');
  const changed = page.getByText('Rate changed from 32 fl oz to 1 Gal', { exact: true });
  await expect(changed).toBeVisible();
  await test.info().attach('switch-to-default-rate', { body: await page.screenshot(), contentType: 'image/png' });

  // Customer view hides the note.
  await page.getByRole('button', { name: 'More actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Customer view (hide costs)' }).click();
  await expect(changed).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Leave customer view' }).click();
  await expect(changed).toBeVisible();

  // B to C (no default): the rate is blank, never B's or A's, and Save refuses it.
  await choose(page, products[2].name, page.getByRole('button', { name: products[1].name, exact: true }));
  await expect(rate).toHaveValue('');
  await expect(page.getByText('Enter a rate for this product', { exact: true })).toBeVisible();
  await test.info().attach('switch-to-no-default', { body: await page.screenshot(), contentType: 'image/png' });
  let saveCalled = false;
  page.on('request', (r) => { if (r.url().endsWith('/rpc/save_quote')) saveCalled = true; });
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const confirm = page.getByRole('button', { name: "Yes, they're right" });
  if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.click();
  await expect(page.getByText(`"${products[2].name}" in "Section 1" has acres but no rate. Both are required.`)).toBeVisible();
  expect(saveCalled).toBe(false);
  expect(stored(quoteId)).toEqual(before);

  // Typing a rate clears the note, and Save stores what the rep typed.
  await rate.fill('2');
  await expect(page.getByText('Enter a rate for this product', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Rate unit' }).click();
  await page.getByRole('option', { name: 'Gal', exact: true }).click();
  const resaved = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: /^Save (draft|changes)$/ }).first().click();
  if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.click();
  expect((await resaved).ok()).toBe(true);
  await expect.poll(() => stored(quoteId)).toEqual([expect.objectContaining({
    product_id: products[2].id, actual_rate: 2, rate_unit: 'Gal', acres: 80, total_units_needed: 160, total_price: 1160,
  })]);
  await test.info().attach('stored', { body: JSON.stringify({ before, after: stored(quoteId) }, null, 2), contentType: 'application/json' });
});
