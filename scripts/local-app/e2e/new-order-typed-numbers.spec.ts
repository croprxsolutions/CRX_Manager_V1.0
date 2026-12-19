// Mason's QA, 2026-12-16: 0.09 typed one key at a time became $9 on the quote screen; New Order's boxes had the same fault.
// Typed key by key on purpose: setting the whole value at once misses it. Browser proof on the local test database.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const productId = randomUUID();
const farm = `Typed Order Farm ${run}`;
const productName = `Typed Order Product ${run}`;

test.beforeAll(() => {
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, credit_limit_cents, assigned_tier) VALUES ('${customerId}', '${farm}', 1000000, 1);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active)
      VALUES ('${productId}', '${productName}', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 0.01, 30, 30, 30, true);
    COMMIT;`);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`a price and a quantity under 1 are kept as typed and saved (${viewport.width} px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto(`/orders/new?customer_id=${customerId}`);
    await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue(farm);
    await page.getByRole('button', { name: /select product/i }).click();
    await page.getByPlaceholder('Search products...').fill(productName);
    await page.getByRole('button', { name: new RegExp(productName) }).click();

    const quantity = page.getByRole('spinbutton', { name: 'Quantity' });
    const price = page.getByRole('spinbutton', { name: 'Price per unit' });
    await expect(price).toHaveValue('30');
    for (const [box, text] of [[quantity, '0.05'], [price, '0.09']] as const) {
      await box.click();
      await box.press('ControlOrMeta+a');
      await box.pressSequentially(text);
      await expect(box).toHaveValue(text);
      await box.blur();
      await expect(box).toHaveValue(text);
    }
    // Retyped and corrected: 100 units at $0.09 is $9.00.
    await quantity.click();
    await quantity.press('ControlOrMeta+a');
    await quantity.pressSequentially('1000');
    await quantity.press('Backspace');
    await quantity.blur();
    await page.getByRole('button', { name: 'Create Order', exact: true }).filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}/);

    const id = new URL(page.url()).pathname.split('/').pop()!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const saved = localSql(`SELECT total_units_needed::float8 || '|' || price_per_unit::float8 FROM public.order_items WHERE order_id = '${id}'`);
    expect(String(saved).trim()).toBe('100|0.09');
  });
}
