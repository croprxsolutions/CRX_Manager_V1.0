import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

const productId = randomUUID();

test.afterEach(() => {
  const fixtureExists = localSql(`SELECT EXISTS(SELECT 1 FROM public.products WHERE id = '${productId}');`);
  if (fixtureExists !== 't') return;
  localSql(`DELETE FROM public.inventory WHERE product_id = '${productId}';`);
  deleteLocalProducts([productId]);
});

async function signIn(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('Low Stock checks inventory with no open orders and recovers after a failed read', async ({ page }) => {
  const productName = 'Invented Low Stock ' + productId.slice(0, 8);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size)
    VALUES ('${productId}', '${productName}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size)
    VALUES ('${productId}', 'Main Warehouse', 2, 0, 10, 'Gal');
    COMMIT;`);

  await signIn(page);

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
  const inventoryRpc = '**/rest/v1/rpc/get_inventory_position';
  const inventoryReply = Promise.withResolvers<void>();
  const inventoryRequested = Promise.withResolvers<void>();
  let failInventory = false;
  let inventoryIsEmpty = false;
  await page.route(inventoryRpc, async route => {
    inventoryRequested.resolve();
    await inventoryReply.promise;
    if (failInventory) return route.fulfill({
      status: 503,
      json: { message: 'Injected local inventory service failure' },
    });
    if (inventoryIsEmpty) return route.fulfill({ status: 200, json: [] });
    return route.continue();
  });
  const lowStockTab = page.getByRole('button', { name: 'Low stock', exact: true });
  try {
    await page.goto('/to-ship');
    await inventoryRequested.promise;
    await expect(page.getByText('Nothing left to ship', { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('empty-orders-while-stock-pending.png') });
    await lowStockTab.click();
    await expect(page.getByRole('status', { name: 'Checking low stock' })).toBeVisible();
    await expect(allClear).toHaveCount(0);
  } finally {
    inventoryReply.resolve();
  }
  await expect(stockRow).toBeVisible();
  await expect(stockRow.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(stockRow.getByRole('cell', { name: '10', exact: true })).toBeVisible();
  expect(emptyOrderReads).toBeGreaterThan(0);
  await expect(allClear).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('zero-orders-low-stock.png') });

  failInventory = true;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  const failure = page.getByRole('alert').filter({ hasText: 'Inventory could not be checked for low stock' });
  await expect(failure).toBeVisible();
  await expect(allClear).toHaveCount(0);
  await expect(stockRow).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('inventory-error-phone.png') });

  const retry = failure.getByRole('button', { name: 'Try again' });
  failInventory = false;
  await retry.focus();
  await retry.press('Enter');
  await expect(lowStockTab).toBeFocused();
  await expect(lowStockTab).toHaveAttribute('aria-pressed', 'true');
  await expect(stockRow).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(allClear).toHaveCount(0);
  await expect(lowStockTab).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Deliveries', exact: true })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('inventory-recovered-phone.png') });

  const search = page.getByRole('textbox', { name: 'Search low stock' });
  await search.fill('Does not match any item');
  await expect(page.getByText('No low-stock products match your search.', { exact: true })).toBeVisible();
  await expect(allClear).toHaveCount(0);

  inventoryIsEmpty = true;
  await page.reload();
  await expect(allClear).toBeVisible();
  await expect(failure).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('successful-empty-stock.png') });
  await search.fill('Fertilizer');
  await expect(page.getByText('No low-stock products match your search.', { exact: true })).toBeVisible();
  await expect(allClear).toHaveCount(0);
});

for (const failingRead of ['orders', 'order lines'] as const) {
  test(`Load-Out keeps other results usable when ${failingRead} fails and recovers current demand`, async ({ page }) => {
    await signIn(page);
    const orderId = randomUUID();
    const orderNumber = 'INVENTED-LOAD-OUT';
    const order = {
      id: orderId, order_number: orderNumber, order_date: '2026-11-20', customer_id: randomUUID(),
      customer: { farm_name: 'Invented Load-Out Farm', assigned_tier: 1 },
    };
    const orderItem = {
      id: randomUUID(), order_id: orderId, product_id: randomUUID(), product_name: 'Invented Demand',
      unit_size: 'Gal', price_per_unit: 8, quantity_remaining: 5,
    };
    let refresh = false;
    let recover = false;
    let shipped = false;
    let inboundRetried = false;
    let demandReads = 0;
    let stockReads = 0;
    const releaseDemand = Promise.withResolvers<void>();
    const releaseInbound = Promise.withResolvers<void>();
    const unavailable = { status: 500, json: { message: 'Injected local demand read failure' } };
    await page.route('**/rest/v1/orders?*', async route => {
      const select = new URL(route.request().url()).searchParams.get('select');
      if (!select?.includes('customer:customers(farm_name,assigned_tier)')) return route.continue();
      demandReads += 1;
      if (shipped) return route.fulfill({ status: 200, json: [], headers: { 'content-range': '*/0' } });
      if (refresh && !recover && failingRead === 'orders') {
        await releaseDemand.promise;
        return route.fulfill(unavailable);
      }
      return route.fulfill({
        status: 200,
        json: [order],
        headers: { 'content-range': '0-0/1' },
      });
    });
    await page.route('**/rest/v1/order_items?*', async route => {
      const url = new URL(route.request().url());
      if (!url.searchParams.get('order_id')?.includes(orderId)) return route.continue();
      if (refresh && !recover && failingRead === 'order lines') {
        await releaseDemand.promise;
        return route.fulfill({ status: 200, json: { invalid: 'Expected a list of order lines' } });
      }
      return route.fulfill({
        status: 200,
        json: [{ ...orderItem, quantity_remaining: recover ? 3 : 5 }],
        headers: { 'content-range': '0-0/1' },
      });
    });
    const deliveryNumber = 'INVENTED-DELIVERY';
    const delivery = {
      id: randomUUID(), delivery_number: deliveryNumber, scheduled_date: '2026-11-27',
      status: 'scheduled', assigned_driver: null, customer: order.customer, order: { order_number: orderNumber },
    };
    await page.route('**/rest/v1/deliveries?*', route => {
      const select = new URL(route.request().url()).searchParams.get('select');
      if (!select?.includes('order:orders(order_number)')) return route.continue();
      return route.fulfill({ status: 200, json: [delivery], headers: { 'content-range': '0-0/1' } });
    });
    const inboundProduct = 'Invented inbound product';
    const inbound = {
      id: randomUUID(), po_number: 'INVENTED-PO', vendor: 'Invented supplier', expected_delivery_date: '2026-11-27',
      items: [{ id: randomUUID(), product_name: inboundProduct, quantity_ordered: 10, quantity_received: 3, unit_size: 'Gal' }],
    };
    await page.route('**/rest/v1/purchase_orders?*', async route => {
      const select = new URL(route.request().url()).searchParams.get('select');
      if (!select?.includes('items:purchase_order_items(')) return route.continue();
      if (refresh) {
        await releaseInbound.promise;
        if (!inboundRetried) return route.fulfill(unavailable);
      }
      return route.fulfill({ status: 200, json: [inbound], headers: { 'content-range': '0-0/1' } });
    });
    const releaseStock = Promise.withResolvers<void>();
    await page.route('**/rest/v1/rpc/get_inventory_position', async route => {
      stockReads += 1;
      if (!refresh) {
        await releaseStock.promise;
        return route.fulfill(unavailable);
      }
      return route.fulfill({
        status: 200,
        json: [{
          product_id: orderItem.product_id, product_name: orderItem.product_name, quantity_available: 2,
          quantity_prebooked: 0, quantity_on_order: 0, net_position: 2, reorder_point: 10,
        }],
      });
    });

    const oldOrder = page.getByRole('button', { name: orderNumber, exact: true });
    try {
      await page.goto('/to-ship');
      await expect(oldOrder).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: 'Checking stock availability' })).toBeVisible();
    } finally {
      releaseStock.resolve();
    }
    await expect(page.getByRole('alert').filter({ hasText: 'Stock availability is unknown' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Short only' })).toBeDisabled();
    await expect(oldOrder).toBeVisible();
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    const stockFailure = page.getByRole('alert').filter({ hasText: 'Inventory could not be checked for low stock' });
    await expect(stockFailure).toBeVisible();
    const demandReadsBeforeInventoryRetry = demandReads;
    refresh = true;
    shipped = true;
    await stockFailure.getByRole('button', { name: 'Try again' }).click();
    const reorderRow = page.getByRole('row').filter({ hasText: orderItem.product_name });
    await expect(reorderRow).toBeVisible();
    const toShipTab = page.getByRole('button', { name: 'To-Ship', exact: true });
    await toShipTab.click();
    await expect(page.getByText('Nothing left to ship', { exact: true })).toBeVisible();
    await expect(oldOrder).toHaveCount(0);
    expect(demandReads).toBeGreaterThan(demandReadsBeforeInventoryRetry);
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    shipped = false;
    try {
      await page.reload();
      await expect(page.getByRole('status').filter({ hasText: 'Checking order demand' })).toBeVisible();
      await expect(reorderRow).toBeVisible();
    } finally {
      releaseDemand.resolve();
    }
    const demandFailure = page.getByRole('alert').filter({ hasText: `Open ${failingRead} could not be loaded` });
    await expect(demandFailure).toBeVisible();
    await expect(demandFailure).toContainText('Showing inventory reorder points only.');
    await expect(reorderRow).toBeVisible();
    const inboundLoading = page.getByRole('status', { name: 'Loading inbound purchase orders' });
    try {
      await page.getByRole('button', { name: 'Deliveries', exact: true }).click();
      await expect(page.getByRole('button', { name: deliveryNumber, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Inbound', exact: true }).click();
      await expect(inboundLoading).toBeVisible();
    } finally {
      releaseInbound.resolve();
    }
    const inboundFailure = page.getByRole('alert').filter({ hasText: 'Inbound purchase orders could not be loaded' });
    await expect(inboundFailure).toBeVisible();
    const stockReadsBeforeInboundRetry = stockReads;
    const demandReadsBeforeInboundRetry = demandReads;
    inboundRetried = true;
    await inboundFailure.getByRole('button', { name: 'Try again' }).press('Enter');
    await expect(page.getByRole('row').filter({ hasText: inboundProduct })).toBeVisible();
    expect(stockReads).toBe(stockReadsBeforeInboundRetry);
    expect(demandReads).toBe(demandReadsBeforeInboundRetry);
    await toShipTab.click();
    await expect(demandFailure).toBeVisible();
    await expect(oldOrder).toHaveCount(0);
    await expect(page.getByText('Dollars to ship', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Nothing left to ship', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('stale-demand-hidden.png') });

    const stockReadsBeforeDemandRetry = stockReads;
    recover = true;
    await demandFailure.getByRole('button', { name: 'Try again' }).press('Enter');
    const recoveredOrder = page.getByRole('row').filter({ has: oldOrder });
    await expect(recoveredOrder.getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect(recoveredOrder.getByRole('cell', { name: '5', exact: true })).toHaveCount(0);
    await expect(toShipTab).toBeFocused();
    expect(stockReads).toBeGreaterThan(stockReadsBeforeDemandRetry);
  });
}

test('a failed orders read cannot show a Load-Out toast after leaving the page', async ({ page }) => {
  await signIn(page);
  const orderRequested = Promise.withResolvers<void>();
  const releaseOrders = Promise.withResolvers<void>();
  const isLoadOutOrders = (url: string) =>
    new URL(url).searchParams.get('select')?.includes('customer:customers(farm_name,assigned_tier)');
  await page.route('**/rest/v1/orders?*', async route => {
    if (!isLoadOutOrders(route.request().url())) return route.continue();
    orderRequested.resolve();
    await releaseOrders.promise;
    await route.fulfill({ status: 500, json: { message: 'Injected late local orders failure' } });
  });
  try {
    await page.goto('/to-ship');
    await orderRequested.promise;
    const ordersCancelled = page.waitForEvent('requestfailed', request => Boolean(isLoadOutOrders(request.url())));
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Today', exact: true }).click();
    await expect(page).toHaveURL(/\/office-cockpit$/);
    await page.evaluate(() => {
      const oldOrderErrors: string[] = [];
      const observer = new MutationObserver(() => {
        if (/Failed to load open orders|Open orders could not be loaded/.test(document.body.textContent ?? '')) {
          oldOrderErrors.push('stale toast');
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      Reflect.set(window, 'loadOutToastProbe', () => {
        observer.disconnect();
        return oldOrderErrors;
      });
    });
    await ordersCancelled;
    releaseOrders.resolve();
    // Observe briefly after cancellation so a deferred toast cannot escape the check.
    const oldOrderErrors = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
      return Reflect.get(window, 'loadOutToastProbe')();
    });
    expect(oldOrderErrors).toEqual([]);
  } finally {
    releaseOrders.resolve();
  }
});
