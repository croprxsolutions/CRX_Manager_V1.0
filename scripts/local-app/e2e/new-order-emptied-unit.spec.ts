// Mason, 2026-12-30: 10 jugs of 2.5 gal with the Unit size box emptied were saved as 10 gallons, with no message.
// The box takes its unit back and the real database refuses it; with the unit and quantity put right, the order saves.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';
import { addNewOrderProduct } from './new-order-picker';

const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const productId = randomUUID();
const farm = `Emptied Unit Farm ${run}`;
const productName = `Emptied Unit Jug ${run}`;

test.beforeAll(() => {
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, credit_limit_cents, assigned_tier) VALUES ('${customerId}', '${farm}', 1000000, 1);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active)
      VALUES ('${productId}', '${productName}', 'liquid', 'Gal', '2.5 gal', 'Gal', 'Gal', 1, 30, 30, 30, true);
    COMMIT;`);
});

test('an emptied unit size comes back and is refused, never saved as another amount', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto(`/orders/new?customer_id=${customerId}`);
  await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue(farm);
  await addNewOrderProduct(page, productName);
  const quantity = page.getByRole('spinbutton', { name: 'Quantity' });
  const unitSize = page.getByRole('textbox', { name: 'Unit size' });
  const create = page.getByRole('button', { name: 'Create Order', exact: true }).filter({ visible: true });
  await expect(unitSize).toHaveValue('2.5 gal');
  await quantity.fill('10');
  // Emptied and pressed at once: leaving the box puts its unit back, and the database refuses that unit.
  await unitSize.fill('');
  await create.click();
  await expect(unitSize).toHaveValue('2.5 gal');
  await expect(page.getByText(/is in "2\.5 gal" but the product is stocked in "Gal"/)).toBeVisible();
  const saved = () => String(localSql(`SELECT string_agg(i.total_units_needed::float8 || '|' || i.unit_size, ',')
    FROM public.order_items i JOIN public.orders o ON o.id = i.order_id WHERE o.customer_id = '${customerId}'`)).trim();
  expect(saved()).toBe('');

  await unitSize.fill('Gal');
  await expect(page.getByText('Check the quantity: the unit size was 2.5 gal, now Gal.')).toBeVisible();
  await quantity.fill('25');
  await expect(page.getByText(/Check the quantity/)).toHaveCount(0);
  await create.click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}/);
  expect(saved()).toBe('25|Gal');
});
