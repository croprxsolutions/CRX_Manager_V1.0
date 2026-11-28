import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

async function signIn(page: Page) {
  await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); });
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('link', { name: 'Load-Out Board', exact: true })).toBeVisible({ timeout: 30_000 });
}

test('Load-Out links exact products, opens their POs, and preselects a bill for admins', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const [stock, missing, other, po, secondPo, otherPo, order, customer, vendor] = Array.from({ length: 9 }, randomUUID);
  const tag = stock.slice(0, 8);
  const stockName = `Invented link stock ${tag}`;
  const missingName = `Invented link missing ${tag}`;
  const vendorName = `Invented link vendor ${tag}`;
  const poNumber = `LINK-PO-${tag}`;
  const secondNumber = `LINK-ALT-${tag}`;
  const otherNumber = `LINK-OTHER-${tag}`;
  const billNumber = `LINK-BILL-${tag}`;
  const email = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}' AND role = 'admin' AND is_active;`);
  expect(actor).toMatch(/^[a-z0-9-]{36}$/);

  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.vendors (id, name) VALUES ('${vendor}', '${vendorName}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size) VALUES
      ('${stock}', '${stockName}', 'liquid', 'Gal', 'Gal'),
      ('${missing}', '${missingName}', 'liquid', 'Gal', 'Gal'),
      ('${other}', 'Invented unrelated ${tag}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size)
      VALUES ('${stock}', 'Main Warehouse', 1, 0, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', 'Invented link farm ${tag}', true);
    INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${order}', 'LINK-ORDER-${tag}', '${customer}', 'confirmed');
    INSERT INTO public.order_items (order_id, product_id, product_name, total_units_needed, quantity_remaining, price_per_unit) VALUES
      ('${order}', '${stock}', '${stockName}', 5, 5, 12), ('${order}', '${missing}', '${missingName}', 3, 3, 12);
    INSERT INTO public.purchase_orders (id, po_number, vendor, status, created_by, expected_delivery_date, total_cost) VALUES
      ('${po}', '${poNumber}', '${vendorName}', 'partially_received', '${actor}', current_date + 3, 16),
      ('${secondPo}', '${secondNumber}', '${vendorName}', 'submitted', '${actor}', current_date + 4, 8),
      ('${otherPo}', '${otherNumber}', '${vendorName}', 'submitted', '${actor}', current_date + 2, 8);
    INSERT INTO public.purchase_order_items (purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost, unit_size) VALUES
      ('${po}', '${stock}', '${stockName}', 4, 2, 4, 'Gal'),
      ('${secondPo}', '${stock}', '${stockName}', 2, 0, 4, 'Gal'),
      ('${otherPo}', '${other}', 'Invented unrelated ${tag}', 2, 0, 4, 'Gal');
    COMMIT;`);

  try {
    await signIn(page);
    await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    const inbound = page.getByRole('link', { name: `Short now · PO inbound: view purchase orders for ${stockName}` });
    await inbound.press('Enter');
    await expect(page).toHaveURL(new RegExp(`inboundProduct=${stock}$`));
    await expect(page.getByText(`Inbound for ${stockName}`, { exact: true })).toBeVisible();
    for (const number of [poNumber, secondNumber]) await expect(page.getByRole('link', { name: number, exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: otherNumber, exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('inbound-by-product.png') });
    await page.setViewportSize({ width: 820, height: 1000 });
    await expect(page.getByRole('link', { name: poNumber, exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('inbound-tablet.png') });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page.getByRole('link', { name: poNumber, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show all inbound' }).click();
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search', exact: true }).fill(stockName);
    await inbound.press('Enter');
    await page.getByRole('button', { name: 'Show all inbound' }).click();
    await expect(page.getByRole('textbox', { name: 'Search inbound' })).toHaveValue('');
    await expect(page.getByRole('link', { name: otherNumber, exact: true })).toBeVisible();
    await page.getByRole('link', { name: poNumber, exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/purchase-orders/${po}$`));
    await page.getByRole('link', { name: 'Create vendor bill', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(`${poNumber} — ${vendorName}`);
    await expect(page.getByRole('combobox').filter({ has: page.getByRole('option', { name: vendorName, exact: true }) })).toHaveValue(vendor);
    await expect(page.getByLabel('Subtotal ($) *')).toHaveValue('');
    expect(localSql(`SELECT count(*) FROM public.vendor_bills WHERE purchase_order_id = '${po}';`)).toBe('0');
    await page.getByLabel('Bill Number *').fill(billNumber);
    await page.getByLabel('Subtotal ($) *').fill('4');
    await page.getByRole('button', { name: 'Create Bill', exact: true }).click();
    await expect(page).toHaveURL(/\/accounts-payable\/bills\/[0-9a-f-]+$/);
    expect(localSql(`SELECT concat_ws('|', purchase_order_id, vendor_id, subtotal_cents) FROM public.vendor_bills WHERE bill_number='${billNumber}';`))
      .toBe(`${po}|${vendor}|400`);
    await page.goto(`/purchase-orders/${po}`);
    await expect(page.getByRole('link', { name: `Bill #${billNumber}` })).toBeVisible();
    await page.screenshot({ path: info.outputPath('po-linked-bill.png') });

    await page.goto(`/accounts-payable/bills/new?purchaseOrder=${randomUUID()}`);
    await expect(page.getByRole('alert').filter({ hasText: 'The purchase order could not be linked' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create Bill', exact: true })).toBeDisabled();
    const poPicker = page.getByRole('combobox', { name: 'Link to Purchase Order' });
    await poPicker.fill(poNumber);
    await page.getByRole('option', { name: `${poNumber} — ${vendorName}` }).click();
    await expect(poPicker).toHaveValue(`${poNumber} — ${vendorName}`);
    await expect(page.getByRole('button', { name: 'Create Bill', exact: true })).toBeEnabled();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/to-ship');
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    await expect(page.getByRole('link', { name: `Unknown: check inventory for ${missingName}` })).toBeVisible();
    await page.screenshot({ path: info.outputPath('unknown-stock-phone.png') });
    await page.getByRole('link', { name: `Unknown: check inventory for ${missingName}` }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/inventory\\?product=${missing}$`));
    await page.screenshot({ path: info.outputPath('unknown-inventory-phone.png') });

    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET role='sales_rep' WHERE id='${actor}'; COMMIT;`);
    const rep = await browser.newContext({ baseURL: new URL(page.url()).origin,
      proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' } });
    try {
      const repPage = await rep.newPage();
      await signIn(repPage);
      await repPage.goto(`/purchase-orders/${po}`);
      await expect(repPage.getByRole('heading', { name: poNumber, exact: true })).toBeVisible();
      await expect(repPage.getByRole('link', { name: 'Create vendor bill', exact: true })).toHaveCount(0);
      await expect(repPage.getByRole('link', { name: `Bill #${billNumber}` })).toHaveCount(0);
    } finally {
      await rep.close();
    }
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET role='admin' WHERE id='${actor}';
      DELETE FROM public.vendor_bills WHERE bill_number='${billNumber}';
      DELETE FROM public.order_items WHERE order_id='${order}';
      DELETE FROM public.orders WHERE id='${order}';
      DELETE FROM public.customers WHERE id='${customer}';
      DELETE FROM public.purchase_order_items WHERE purchase_order_id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.purchase_orders WHERE id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.inventory WHERE product_id='${stock}';
      DELETE FROM public.vendors WHERE id='${vendor}';
      COMMIT;`);
    deleteLocalProducts([stock, missing, other]);
  }
});
