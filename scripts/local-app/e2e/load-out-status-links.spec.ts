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

async function changeBillPoInPlace(page: Page, poId: string) {
  await page.evaluate(nextPo => {
    const url = new URL(window.location.href);
    url.searchParams.set('purchaseOrder', nextPo);
    const state = { ...window.history.state, idx: window.history.state.idx + 1 };
    window.history.pushState(state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  }, poId);
}

test('Load-Out links exact products, opens their POs, and preselects a bill for admins', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const [stock, missing, other, po, secondPo, otherPo, order, customer, vendor, secondVendor, repId] = Array.from({ length: 11 }, randomUUID);
  const tag = stock.slice(0, 8);
  const stockName = `Invented link stock ${tag}`;
  const similarName = `${stockName} extra`;
  const missingName = `Invented link missing ${tag}`;
  const vendorName = `Invented link vendor ${tag}`;
  const printedVendorName = `Invented former vendor ${tag}`;
  const secondVendorName = `Invented due-on-receipt vendor ${tag}`;
  const extraVendorIds = Array.from({ length: 1000 }, randomUUID).map(id => `'${id}'`).join(',');
  const poNumber = `LINK-PO-${tag}`;
  const secondNumber = `LINK-ALT-${tag}`;
  const otherNumber = `LINK-OTHER-${tag}`;
  const billNumber = `LINK-BILL-${tag}`;
  const lateBillNumber = `${billNumber}-LATE`;
  const originalPoLabel = `${poNumber} — ${printedVendorName}`;
  const repEmail = `rep-${repId}@fixture.example.test`;
  const email = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}' AND role = 'admin' AND is_active;`);
  expect(actor).toMatch(/^[a-z0-9-]{36}$/);

  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
      SELECT '${repId}', instance_id, '${repEmail}', encrypted_password, aud, role, now(), '', '', '', '', now(), now()
      FROM auth.users WHERE id = '${actor}';
    INSERT INTO public.profiles (id, email, full_name, role, is_active)
      VALUES ('${repId}', '${repEmail}', 'Invented Load-Out Rep', 'sales_rep', true);
    INSERT INTO public.vendors (id, name, default_payment_terms, default_payment_terms_days)
      VALUES ('${vendor}', '${vendorName}', 'Net 45', 45),
             ('${secondVendor}', '${secondVendorName}', 'Due on Receipt', 0);
    INSERT INTO public.vendors (id, name)
      SELECT id, 'A Load-Out fixture ${tag} ' || n FROM unnest(ARRAY[${extraVendorIds}]::uuid[]) WITH ORDINALITY AS fixture(id, n);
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
      ('${secondPo}', '${secondNumber}', '${secondVendorName}', NULL, 'submitted', '${actor}', current_date + 4, 8),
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
    const createFromPo = page.getByRole('link', { name: 'Create vendor bill', exact: true });
    await expect(createFromPo).toBeVisible();
    const poRead = (url: URL) => url.pathname.endsWith('/rest/v1/purchase_orders') && url.searchParams.get('id') === `eq.${po}`
      && url.searchParams.get('select') === 'id,po_number,vendor,vendor_id,status';
    let releasePendingRead!: () => void;
    const pendingRead = new Promise<void>(resolve => { releasePendingRead = resolve; });
    await page.route(poRead, async route => { await pendingRead; await route.continue(); });
    const dueDays = page.getByLabel('Days Until Due');
    try {
      await createFromPo.click();
      await expect(dueDays).toBeDisabled();
    } finally {
      releasePendingRead();
    }
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);
    await page.unroute(poRead);
    await expect(dueDays).toBeEnabled();
    await expect(dueDays).toHaveValue('45');
    await expect(page.getByRole('combobox').filter({ has: page.getByRole('option', { name: vendorName, exact: true }) })).toHaveValue(vendor);
    await expect(page.getByLabel('Subtotal ($) *')).toHaveValue('');
    await page.getByLabel('Subtotal ($) *').fill('12');
    await changeBillPoInPlace(page, secondPo);
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(`${secondNumber} — ${secondVendorName}`);
    await expect(dueDays).toHaveValue('0');
    await expect(page.getByLabel('Subtotal ($) *')).toHaveValue('');
    await page.goBack();
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);
    await expect(page.getByLabel('Subtotal ($) *')).toHaveValue('');
    expect(localSql(`SELECT count(*) FROM public.vendor_bills WHERE purchase_order_id = '${po}';`)).toBe('0');
    await page.getByLabel('Bill Number *').fill(billNumber);
    await page.getByLabel('Subtotal ($) *').fill('4');
    await dueDays.fill('10');
    await page.route('**/rest/v1/rpc/create_vendor_bill', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await page.getByRole('button', { name: 'Create Bill', exact: true }).click();
    const retryBill = page.getByRole('button', { name: 'Retry Exact Bill', exact: true });
    await expect(retryBill).toBeEnabled();
    expect(localSql(`SELECT count(*) FROM public.vendor_bills WHERE bill_number='${billNumber}';`)).toBe('1');
    await changeBillPoInPlace(page, secondPo);
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);
    await expect(page.getByLabel('Subtotal ($) *')).toHaveValue('4.00');
    await expect(dueDays).toHaveValue('10');
    await retryBill.click();
    await expect(page).toHaveURL(/\/accounts-payable\/bills\/[0-9a-f-]+$/);
    expect(localSql(`SELECT concat_ws('|', purchase_order_id, vendor_id, subtotal_cents, due_date - bill_date)
      FROM public.vendor_bills WHERE bill_number='${billNumber}';`)).toBe(`${po}|${vendor}|400|10`);

    await page.goto(`/accounts-payable/bills/new?purchaseOrder=${po}`);
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);
    await page.getByLabel('Bill Number *').fill(lateBillNumber);
    await page.getByLabel('Subtotal ($) *').fill('1');
    let finishResponse!: () => void;
    const holdResponse = new Promise<void>(resolve => { finishResponse = resolve; });
    let signalSaved!: (ok: boolean) => void;
    const savedOnServer = new Promise<boolean>(resolve => { signalSaved = resolve; });
    await page.route('**/rest/v1/rpc/create_vendor_bill', async route => {
      const response = await route.fetch();
      signalSaved(response.ok());
      await holdResponse;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await page.getByRole('button', { name: 'Create Bill', exact: true }).click();
      expect(await savedOnServer).toBe(true);
      await changeBillPoInPlace(page, secondPo);
      await expect(retryBill).toBeDisabled();
      await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
      await expect(page).toHaveURL(/\/to-ship/);
      await page.goBack();
      await expect(retryBill).toBeDisabled();
      finishResponse();
      await expect(page.getByText('The earlier vendor bill was saved. Open it from Vendor Bills.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^(Retry Exact Bill|Create Bill)$/ })).toBeEnabled();
      await expect(page).toHaveURL(new RegExp(`purchaseOrder=${secondPo}$`));
      // A peer tab's write to the shared retry record makes this form re-read it.
      await page.evaluate(key => window.dispatchEvent(new StorageEvent('storage', { key, storageArea: window.localStorage })),
        `crx:uncertain-mutation:v4:${JSON.stringify(['create_vendor_bill', actor])}`);
      // The form stays on the settled save (never the requested PO with the old figures); its exact retry opens that
      // bill instead of creating a second one.
      await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);
      await expect(page.getByLabel('Bill Number *')).toHaveValue(lateBillNumber);
      await page.getByRole('button', { name: /^(Retry Exact Bill|Create Bill)$/ }).click();
      await expect(page).toHaveURL(/\/accounts-payable\/bills\/[0-9a-f-]+$/);
      expect(localSql(`SELECT count(*) FROM public.vendor_bills WHERE bill_number='${lateBillNumber}';`)).toBe('1');
    } finally {
      finishResponse();
    }

    await page.goto(`/purchase-orders/${po}`);
    await expect(page.getByRole('link', { name: `Bill #${billNumber}`, exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: `Bill #${lateBillNumber}`, exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('po-linked-bill.png') });

    const failedRead = { status: 400, json: { message: 'Invented read failure' }, headers: { 'access-control-allow-origin': '*' } };
    const vendorsRead = (url: URL) => url.pathname.endsWith('/rest/v1/vendors');
    await page.route(vendorsRead, route => route.fulfill(failedRead));
    await page.route(poRead, route => route.fulfill(failedRead));
    await page.getByRole('link', { name: 'Create vendor bill', exact: true }).click();
    const createBill = page.getByRole('button', { name: 'Create Bill', exact: true });
    await expect(page.getByText('Vendors could not be loaded.')).toBeVisible();
    await expect(createBill).toBeDisabled();
    await page.unroute(vendorsRead);
    await page.getByRole('button', { name: 'Retry vendors', exact: true }).press('Enter');
    await expect(page.getByText('The purchase order could not be loaded.')).toBeVisible();
    await expect(createBill).toBeDisabled();
    await page.unroute(poRead);
    await page.getByRole('button', { name: 'Retry purchase order', exact: true }).press('Enter');
    await expect(page.getByRole('combobox', { name: 'Link to Purchase Order' })).toHaveValue(originalPoLabel);

    await page.goto(`/accounts-payable/bills/new?purchaseOrder=${randomUUID()}`);
    await expect(page.getByRole('alert').filter({ hasText: 'The purchase order could not be linked' })).toBeVisible();
    await page.goto('/accounts-payable/bills/new?purchaseOrder=abc');
    await expect(page.getByRole('alert').filter({ hasText: 'The purchase order could not be linked' })).toBeVisible();
    await page.goto('/accounts-payable/bills/new?purchaseOrder=');
    await expect(page.getByRole('alert').filter({ hasText: 'The purchase order could not be linked' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry purchase order' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create Bill', exact: true })).toBeDisabled();
    const poPicker = page.getByRole('combobox', { name: 'Link to Purchase Order' });
    await poPicker.fill(poNumber);
    await page.getByRole('option', { name: originalPoLabel }).click();
    await expect(poPicker).toHaveValue(originalPoLabel);
    await expect(page.getByRole('button', { name: 'Create Bill', exact: true })).toBeEnabled();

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

    const rep = await browser.newContext({ baseURL: new URL(page.url()).origin,
      proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' } });
    try {
      const repPage = await rep.newPage();
      await signIn(repPage, repEmail);
      await repPage.goto(`/purchase-orders/${po}`);
      await expect(repPage.getByRole('heading', { name: poNumber, exact: true })).toBeVisible();
      await expect(repPage.getByRole('link', { name: 'Create vendor bill', exact: true })).toHaveCount(0);
      await expect(repPage.getByRole('heading', { name: 'Vendor bills', exact: true })).toHaveCount(0);
      await expect(repPage.getByRole('link', { name: `Bill #${billNumber}` })).toHaveCount(0);
      await repPage.goto(`/accounts-payable/bills/new?purchaseOrder=${po}`);
      await expect(repPage).not.toHaveURL(/\/accounts-payable\//);
      await expect(repPage.getByRole('button', { name: 'Create Bill', exact: true })).toHaveCount(0);
    } finally {
      await rep.close();
    }
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM auth.sessions WHERE user_id='${repId}';
      DELETE FROM auth.refresh_tokens WHERE user_id='${repId}';
      DELETE FROM public.profiles WHERE id='${repId}';
      DELETE FROM auth.users WHERE id='${repId}';
      DELETE FROM public.idempotency_keys WHERE operation='create_vendor_bill' AND result->>'bill_id' IN
        (SELECT id::text FROM public.vendor_bills WHERE bill_number IN ('${billNumber}', '${lateBillNumber}'));
      DELETE FROM public.financial_audit_log WHERE entity_type='vendor_bill' AND entity_id IN
        (SELECT id FROM public.vendor_bills WHERE bill_number IN ('${billNumber}', '${lateBillNumber}'));
      DELETE FROM public.notifications WHERE notification_type='vendor_bill_drift' AND related_entity_id='${po}';
      DELETE FROM public.vendor_bills WHERE bill_number IN ('${billNumber}', '${lateBillNumber}');
      DELETE FROM public.order_items WHERE order_id='${order}';
      DELETE FROM public.orders WHERE id='${order}';
      DELETE FROM public.customers WHERE id='${customer}';
      DELETE FROM public.purchase_order_items WHERE purchase_order_id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.purchase_orders WHERE id IN ('${po}', '${secondPo}', '${otherPo}');
      DELETE FROM public.inventory WHERE product_id='${stock}';
      DELETE FROM public.vendors WHERE id IN ('${vendor}', '${secondVendor}', ${extraVendorIds});
      COMMIT;`);
    deleteLocalProducts([stock, missing, other]);
  }
});
