import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Proof, with invented data: a quote line shows the product's MSRP for staff only, and Customer view hides it.
const run = Date.now();
const productId = randomUUID();
const customerId = randomUUID();
const productName = `MSRP Quote ${run} (invented)`;
const farm = `MSRP Quote Farm ${run}`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('a quote line shows MSRP to staff and hides it in Customer view', async ({ page }) => {
  test.setTimeout(120_000);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active, msrp_cents)
      VALUES ('${productId}', '${productName}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true, 1250);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    COMMIT;`);

  await signIn(page);
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(farm, 'i') }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(productName);
  await page.getByRole('button', { name: productName }).last().click();

  const hint = page.getByText('MSRP $12.50 / Gal', { exact: true });
  await expect(hint.first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('1-staff-view.png'), fullPage: true });

  await page.getByRole('button', { name: /more actions/i }).first().click();
  await page.getByRole('menuitem', { name: /customer view/i }).click();
  await expect(page.getByText(productName).first()).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('2-customer-view.png'), fullPage: true });
});
