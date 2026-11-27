import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

const productId = randomUUID();

test.afterEach(() => {
  const fixtureExists = localSql(`SELECT EXISTS(SELECT 1 FROM public.products WHERE id = '${productId}');`);
  if (fixtureExists !== 't') return;
  localSql(`DELETE FROM public.inventory WHERE product_id = '${productId}';`);
  deleteLocalProducts([productId]);
});

test('Low Stock checks inventory with no open orders and recovers after a failed read', async ({ page }) => {
  const productName = 'Invented Low Stock ' + productId.slice(0, 8);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size)
    VALUES ('${productId}', '${productName}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size)
    VALUES ('${productId}', 'Main Warehouse', 2, 0, 10, 'Gal');
    COMMIT;`);

  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  const allClear = page.getByText('No low-stock products. Inventory is keeping up with demand.', { exact: true });
  const stockRow = page.getByRole('row').filter({ hasText: productName });
  let emptyOrderReads = 0;
  await page.route('**/rest/v1/orders?*', route => {
    const url = new URL(route.request().url());
    const isLoadOutOrders = url.searchParams.get('select')?.includes('customer:customers(farm_name,assigned_tier)');
    if (!isLoadOutOrders) return route.continue();
    emptyOrderReads += 1;
    return route.fulfill({ status: 200, json: [], headers: { 'content-range': '*/0' } });
  });
  await page.goto('/to-ship');
  await page.getByRole('button', { name: 'Low stock', exact: true }).click();
  await expect(stockRow).toBeVisible();
  await expect(stockRow.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(stockRow.getByRole('cell', { name: '10', exact: true })).toBeVisible();
  expect(emptyOrderReads).toBeGreaterThan(0);
  await expect(allClear).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('zero-orders-low-stock.png') });

  const inventoryRpc = '**/rest/v1/rpc/get_inventory_position';
  await page.route(inventoryRpc, route => route.fulfill({
    status: 503,
    json: { message: 'Injected local inventory service failure' },
  }), { times: 1 });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  const failure = page.getByRole('alert').filter({ hasText: 'Inventory could not be checked for low stock' });
  await expect(failure).toBeVisible();
  await expect(allClear).toHaveCount(0);
  await expect(stockRow).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('inventory-error-phone.png') });

  const retry = failure.getByRole('button', { name: 'Try again' });
  await retry.focus();
  await retry.press('Enter');
  await expect(stockRow).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(allClear).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('inventory-recovered-phone.png') });

  const search = page.getByRole('textbox', { name: 'Search low stock' });
  await search.fill('Does not match any item');
  await expect(page.getByText('No low-stock products match your search.', { exact: true })).toBeVisible();
  await expect(allClear).toHaveCount(0);

  await page.route(inventoryRpc, route => route.fulfill({ status: 200, json: [] }), { times: 1 });
  await page.reload();
  await expect(allClear).toBeVisible();
  await expect(failure).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('successful-empty-stock.png') });
});
