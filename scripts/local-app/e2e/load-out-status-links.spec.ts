import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

async function signIn(page: Page, email = process.env.LOCAL_TEST_EMAIL!) {
  await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); });
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('link', { name: 'Load-Out Board', exact: true })).toBeVisible({ timeout: 30_000 });
}

test('Load-Out links exact products to their inbound POs and inventory', async ({ page }, info) => {
  test.setTimeout(120_000);
  const [stock, missing, other, po, secondPo, otherPo, order, customer, vendor] = Array.from({ length: 9 }, randomUUID);
  const tag = stock.slice(0, 8);
  const stockName = `Invented link stock ${tag}`;
  const similarName = `${stockName} extra`;
  const missingName = `Invented link missing ${tag}`;
  const vendorName = `Invented link vendor ${tag}`;
  const printedVendorName = `Invented former vendor ${tag}`;
  const poNumber = `LINK-PO-${tag}`;
  const secondNumber = `LINK-ALT-${tag}`;
  const otherNumber = `LINK-OTHER-${tag}`;
  const email = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}' AND role = 'admin' AND is_active;`);
  expect(actor).toMatch(/^[a-z0-9-]{36}$/);

  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.vendors (id, name, default_payment_terms, default_payment_terms_days)
      VALUES ('${vendor}', '${vendorName}', 'Net 45', 45);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size) VALUES
      ('${stock}', '${stockName}', 'liquid', 'Gal', 'Gal'),
      ('${missing}', '${missingName}', 'liquid', 'Gal', 'Gal'),
      ('${other}', '${similarName}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size)
      VALUES ('${stock}', 'Main Warehouse', 1, 0, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', 'Invented link farm ${tag}', true);
    INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${order}', 'LINK-ORDER-${tag}', '${customer}', 'confirmed');
    INSERT INTO public.order_items (order_id, product_id, product_name, total_units_needed, quantity_remaining, price_per_unit) VALUES
      ('${order}', '${stock}', '${stockName}', 5, 5, 12), ('${order}', '${missing}', '${missingName}', 3, 3, 12);
    INSERT INTO public.purchase_orders (id, po_number, vendor, vendor_id, status, created_by, expected_delivery_date, total_cost) VALUES
      ('${po}', '${poNumber}', '${printedVendorName}', '${vendor}', 'partially_received', '${actor}', current_date + 3, 16),
      ('${secondPo}', '${secondNumber}', '${vendorName}', NULL, 'submitted', '${actor}', current_date + 4, 8),
      ('${otherPo}', '${otherNumber}', '${vendorName}', NULL, 'submitted', '${actor}', current_date + 2, 8);
    INSERT INTO public.purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost, unit_size) VALUES
      ('${po}', '${stock}', '${stockName}', 4, 2, 4, 'Gal'),
      ('${secondPo}', '${stock}', '${stockName}', 2, 0, 4, 'Gal'),
      ('${otherPo}', '${other}', '${similarName}', 2, 0, 4, 'Gal');
    COMMIT;`);

  try {
    await signIn(page);
    await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    const inbound = page.getByRole('link', { name: `Short now · PO inbound: view purchase orders for ${stockName}` });
    const scopedInbound = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/rest/v1/purchase_order_items') && url.searchParams.get('product_id') === `eq.${stock}`;
    });
    await inbound.press('Enter');
    expect((await scopedInbound).ok()).toBe(true);
    await expect(page).toHaveURL(new RegExp(`inboundProduct=${stock}$`));
    await expect(page.getByText(`Inbound for ${stockName}`, { exact: true })).toBeVisible();
    for (const number of [poNumber, secondNumber]) await expect(page.getByRole('link', { name: number, exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: otherNumber, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    await page.reload();
    await page.goBack();
    await expect(page.getByText(`Inbound for ${stockName}`, { exact: true })).toBeVisible();
    await page.goBack();
    await expect(inbound).toBeVisible();
    await inbound.press('Enter');
    await page.screenshot({ path: info.outputPath('inbound-by-product.png') });
    await page.setViewportSize({ width: 820, height: 1000 });
    await expect(page.getByRole('link', { name: poNumber, exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('inbound-tablet.png') });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page.getByRole('link', { name: poNumber, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show all inbound' }).press('Enter');
    await expect(page.getByRole('textbox', { name: 'Search inbound' })).toBeFocused();
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search', exact: true }).fill(stockName);
    await inbound.press('Enter');
    await page.getByRole('button', { name: 'Show all inbound' }).click();
    await expect(page.getByRole('textbox', { name: 'Search inbound' })).toHaveValue('');
    await expect(page.getByRole('link', { name: otherNumber, exact: true })).toBeVisible();
    await page.getByRole('link', { name: poNumber, exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/purchase-orders/${po}$`));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/to-ship');
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    await expect(page.getByRole('link', { name: `Unknown: check inventory for ${missingName}` })).toBeVisible();
    await page.screenshot({ path: info.outputPath('unknown-stock-phone.png') });
    await page.getByRole('link', { name: `Unknown: check inventory for ${missingName}` }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/inventory\\?product=${missing}$`));
    await expect(page.getByRole('status').filter({ hasText: 'Showing one product' })).toBeVisible();
    await expect(page.getByText('No inventory records', { exact: true }).filter({ visible: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('unknown-inventory-phone.png') });
    await page.getByRole('button', { name: 'Show all', exact: true }).click();
    await expect(page.getByText(stockName, { exact: true }).filter({ visible: true })).toBeVisible();

  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.order_items WHERE order_id='${order}';
      DELETE FROM public.orders WHERE id='${order}';
      DELETE FROM public.customers WHERE id='${customer}';
      DELETE FROM public.purchase_order_items WHERE purchase_order_id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.purchase_orders WHERE id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.inventory WHERE product_id='${stock}';
      DELETE FROM public.vendors WHERE id = '${vendor}';
      COMMIT;`);
    deleteLocalProducts([stock, missing, other]);
  }
});
