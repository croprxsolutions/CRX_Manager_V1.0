import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { localSql } from './local-db';
import { API_URL, STATE_FOLDER, assertLocalState } from '../target.mjs';

const id = (name: string) => "md5('invented-completion-notice-" + name + "')::uuid";
const delivery = id('delivery');
const order = id('order');
const product = id('product');
const customer = id('customer');
const invoiceIds = 'SELECT id FROM public.invoices WHERE delivery_id = ' + delivery;
const signatureBucketUrl = API_URL + '/storage/v1/object/delivery-signatures';
let deliveryId: string;
let adminId: string;
let driverId: string | undefined;
let seeded = false;
const noticeKeys: string[] = [];

function localServiceHeaders() {
  const raw = readFileSync(new URL('../' + STATE_FOLDER + '/local.env', import.meta.url), 'utf8');
  const state = Object.fromEntries(raw.split(/\r?\n/).filter(line => line.includes('=')).map(line => {
    const equals = line.indexOf('=');
    return [line.slice(0, equals), line.slice(equals + 1)];
  }));
  assertLocalState(state);
  return { Authorization: 'Bearer ' + state.LOCAL_SERVICE_KEY, apikey: state.LOCAL_SERVICE_KEY,
    'Content-Type': 'application/json' };
}

async function createDriver() {
  const email = 'completion-notice-driver-' + randomUUID() + '@fixture.example.test';
  const password = randomUUID();
  const response = await fetch(API_URL + '/auth/v1/admin/users', {
    method: 'POST',
    headers: localServiceHeaders(),
    body: JSON.stringify({ email, password, email_confirm: true,
      user_metadata: { role: 'driver', full_name: 'Invented Completion Notice Driver' } }),
  });
  expect(response.ok).toBe(true);
  const user = await response.json();
  expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
  driverId = user.id;
  // Match the walkthrough's fixture activation after creating a real local Auth user.
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = 'driver', is_active = true WHERE id = '${driverId}';
    UPDATE auth.users SET banned_until = NULL WHERE id = '${driverId}';
    COMMIT;`);
  return { email, password };
}

function seedDelivery(status: 'scheduled' | 'in_progress' = 'in_progress') {
  adminId = localSql("SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1");
  expect(adminId).toMatch(/^[0-9a-f-]{36}$/);
  expect(localSql('SELECT count(*) FROM public.deliveries WHERE id = ' + delivery)).toBe('0');
  expect(localSql("SELECT to_regprocedure('public.notify_saved_delivery_completion(uuid,text,text)') IS NOT NULL")).toBe('t');
  localSql(`
    BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active) VALUES (${customer},'Invented Delivery Notice Farm',true);
    INSERT INTO public.products(id,product_name,sku,product_form,inventory_unit,unit_size,rate_unit,container_unit,
      rate_per_acre,current_cost,tier1_price,tier2_price,tier3_price,pricing_version,is_active)
      VALUES (${product},'Invented Completion Notice Product','INVENTED-NOTICE-01','liquid','Gal','Gal','Gal','Gal',1,6,10,10,10,1,true);
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,unit_size)
      VALUES (${product},'Main Warehouse',20,2,'Gal');
    INSERT INTO public.orders(id,order_number,customer_id,status)
      VALUES (${order},'INVENTED-NOTICE-ORDER',${customer},'confirmed');
    INSERT INTO public.order_items(id,order_id,product_id,product_name,unit_size,total_units_needed,quantity_delivered,
      quantity_remaining,price_per_unit,cost_per_unit,total_price,profit,net_margin)
    VALUES (${id('order-line')},${order},${product},'Invented Completion Notice Product','Gal',2,0,2,10,6,20,8,40);
    INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,created_by,assigned_driver,status,scheduled_date)
      VALUES (${delivery},'INVENTED-NOTICE-DELIVERY',${order},${customer},'${driverId ?? adminId}',
        ${driverId ? "'" + driverId + "'" : 'NULL'},'${status}',(now() AT TIME ZONE 'America/Chicago')::date);
    INSERT INTO public.delivery_items(id,delivery_id,order_item_id,product_id,quantity,quantity_delivered,unit_size)
      VALUES (${id('line')},${delivery},${id('order-line')},${product},2,0,'Gal');
    COMMIT;`);
  deliveryId = localSql('SELECT ' + delivery);
  seeded = true;
}

test.afterEach(async () => {
  if (!seeded) return;
  const names = localSql(`SELECT name FROM storage.objects
    WHERE bucket_id = 'delivery-signatures' AND name LIKE 'signatures/${deliveryId}/%';`);
  if (!names) return;

  // Storage removes the file bytes and metadata together.
  const prefixes = names.split(/\r?\n/);
  const response = await fetch(signatureBucketUrl, {
    method: 'DELETE',
    headers: localServiceHeaders(),
    body: JSON.stringify({ prefixes }),
  });
  expect(response.ok, `Delete local delivery signatures via Storage: ${await response.text()}`).toBe(true);
});

test.afterEach(() => {
  if (!seeded) return;
  expect(localSql(`SELECT count(*) FROM storage.objects
    WHERE bucket_id = 'delivery-signatures' AND name LIKE 'signatures/${deliveryId}/%';`),
  'Storage cleanup should leave no signature rows for the fixture delivery').toBe('0');
});

test.afterEach(() => {
  if (seeded) localSql(`
    BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.notifications WHERE related_entity_id IN (${delivery}, ${order});
    DELETE FROM public.failed_notifications WHERE entity_id = ${delivery};
    DELETE FROM public.activity_feed WHERE customer_id = ${customer} OR related_entity_id IN (${delivery}, ${order});
    DELETE FROM public.financial_audit_log WHERE entity_id IN (${delivery}, ${order}) OR entity_id IN (${invoiceIds});
    DELETE FROM public.invoice_items WHERE invoice_id IN (${invoiceIds});
    DELETE FROM public.invoices WHERE delivery_id = ${delivery};
    DELETE FROM public.delivery_completion_notice_claims WHERE completion_seq IN
      (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = ${delivery});
    DELETE FROM public.delivery_completion_notice_events WHERE completion_seq IN
      (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = ${delivery});
    DELETE FROM public.delivery_brand_events WHERE delivery_id = ${delivery};
    DELETE FROM public.idempotency_keys WHERE operation IN ('complete_delivery','start_and_complete_delivery','notify_saved_delivery_completion')
      AND (result ->> 'delivery_id' = '${deliveryId}' OR idempotency_key IN
        (SELECT unnest(string_to_array('${noticeKeys.join(',')}', ','))));
    DELETE FROM public.inventory_transactions WHERE delivery_id = ${delivery};
    DELETE FROM public.delivery_remainders WHERE original_delivery_id = ${delivery};
    DELETE FROM public.delivery_receipt_queue WHERE delivery_id = ${delivery};
    DELETE FROM public.delivery_items WHERE delivery_id = ${delivery};
    DELETE FROM public.deliveries WHERE id = ${delivery};
    DELETE FROM public.order_items WHERE order_id = ${order};
    DELETE FROM public.orders WHERE id = ${order};
    DELETE FROM public.inventory WHERE product_id = ${product};
    DELETE FROM public.products WHERE id = ${product};
    DELETE FROM public.customers WHERE id = ${customer};
    COMMIT;`);
  if (driverId) localSql(`DELETE FROM auth.users WHERE id = '${driverId}';`);
  driverId = undefined;
  noticeKeys.length = 0;
  seeded = false;
});

async function signIn(page: Page, email = process.env.LOCAL_TEST_EMAIL!, password = process.env.LOCAL_TEST_PASSWORD!) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('A committed delivery and its alerts recover after both replies are lost', async ({ page }) => {
  test.setTimeout(120_000);
  seedDelivery();
  const signatureName = `signatures/${deliveryId}/x.png`;
  const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const uploaded = await fetch(`${signatureBucketUrl}/${signatureName}`, {
    method: 'POST',
    headers: { ...localServiceHeaders(), 'Content-Type': 'image/png' },
    body: new Uint8Array(onePixelPng),
  });
  expect(uploaded.ok, 'Upload a local signature for the cleanup hook').toBe(true);
  expect(localSql(`SELECT count(*) FROM storage.objects
    WHERE bucket_id = 'delivery-signatures' AND name = '${signatureName}';`)).toBe('1');
  await signIn(page);

  const saveKeys: string[] = [];
  let directWrites = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/rest/v1/notifications')) directWrites++;
  });
  await page.route('**/rest/v1/rpc/complete_delivery', async route => {
    const payload = route.request().postDataJSON();
    saveKeys.push(payload.p_idempotency_key);
    expect(payload.p_record_completion_notice).toBe(true);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (saveKeys.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  await page.route('**/rest/v1/rpc/notify_saved_delivery_completion', async route => {
    const payload = route.request().postDataJSON();
    expect(payload.p_idempotency_key).toMatch(/^[a-zA-Z0-9_:-]+$/);
    noticeKeys.push(payload.p_idempotency_key);
    expect(payload.p_completion_key).toBe(saveKeys[0]);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    expect(await response.json()).toEqual({ status: 'sent' });
    if (noticeKeys.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response });
  });

  await page.goto('/deliveries/' + deliveryId);
  const section = page.locator('#delivery-complete');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await section.getByText('Record without proof (admin only)').click();
  await section.locator('#no-proof-reason').fill('Invented customer confirmed the delivery by phone.');
  await section.getByRole('button', { name: 'Complete Delivery', exact: true }).click();
  const [retried] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname.endsWith('/rpc/notify_saved_delivery_completion'), { timeout: 30_000 }),
    page.getByRole('alertdialog').getByRole('button', { name: 'Complete Delivery', exact: true }).click(),
  ]);

  expect(retried.ok()).toBe(true);
  expect(await retried.json()).toEqual({ status: 'sent' });
  expect(noticeKeys).toHaveLength(2);
  expect(saveKeys).toEqual([saveKeys[0], saveKeys[0]]);
  expect(noticeKeys).toEqual([noticeKeys[0], noticeKeys[0]]);
  expect(directWrites).toBe(0);
  await page.reload();
  await expect(page.getByText(/^completed$/i).first()).toBeVisible();
  expect(localSql("SELECT status FROM public.deliveries WHERE id = " + delivery)).toBe('completed');
  // Poll in case the row lands just after the reply; the count must settle at exactly one.
  await expect.poll(() => localSql(`
    SELECT count(*) FROM public.notifications WHERE related_entity_id = ${delivery}
      AND user_id = '${adminId}' AND created_by = '${adminId}' AND notification_type = 'delivery_completed';`)).toBe('1');
  expect(localSql("SELECT count(*) FROM public.invoices WHERE delivery_id = " + delivery)).toBe('1');
  await page.screenshot({ path: test.info().outputPath('completed-after-retry.png'), fullPage: true });
});

async function trackNotificationRequests(page: Page) {
  let directWrites = 0;
  await page.route('**/rest/v1/notifications**', async route => {
    if (route.request().method() === 'POST') directWrites++;
    await route.continue();
  });
  await page.route('**/rest/v1/rpc/notify_saved_delivery_completion', async route => {
    if (route.request().method() === 'POST') {
      const key: string = route.request().postDataJSON().p_idempotency_key;
      expect(key).toMatch(/^[a-zA-Z0-9_:-]+$/);
      noticeKeys.push(key);
    }
    await route.continue();
  });
  return () => directWrites;
}

test('Deliveries list sends one alert using its saved list receipt', async ({ page }) => {
  test.setTimeout(120_000);
  seedDelivery('scheduled');
  await signIn(page);
  const directWrites = await trackNotificationRequests(page);
  await page.goto('/deliveries');
  await page.getByRole('button', { name: 'Mark delivery INVENTED-NOTICE-DELIVERY delivered', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Mark Delivered' }) });
  await dialog.getByText('Record without proof (admin only)').click();
  await dialog.locator('#complete-no-proof-reason').fill('Invented customer confirmed the list delivery by phone.');
  await dialog.getByRole('button', { name: 'Mark Delivered' }).click();
  const save = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/rpc/start_and_complete_delivery'));
  const send = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname.endsWith('/rpc/notify_saved_delivery_completion'), { timeout: 30_000 });
  await page.getByRole('alertdialog').getByRole('button', { name: 'Record Without Proof' }).click();

  const [saved, sent] = await Promise.all([save, send]);
  expect(saved.postDataJSON().p_record_completion_notice).toBe(true);
  expect(sent.request().postDataJSON().p_completion_key).toBe(saved.postDataJSON().p_idempotency_key);
  expect(sent.ok()).toBe(true);
  expect(await sent.json()).toEqual({ status: 'sent' });
  expect(localSql(`
    SELECT count(*) FROM public.notifications WHERE related_entity_id = ${delivery}
      AND created_by = '${adminId}' AND user_id = '${adminId}' AND notification_type = 'delivery_completed';`)).toBe('1');
  expect(localSql(`SELECT count(*) FROM public.notifications WHERE related_entity_id = ${delivery}
    AND notification_type = 'delivery_remainder';`)).toBe('0');
  expect(directWrites()).toBe(0);
  await page.goto('/deliveries/' + deliveryId);
  await expect(page.getByText(/^completed$/i).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('list-completion-reopened.png'), fullPage: true });
});

test('Field Stop records a partial delivery and keeps notices limited to the assigned driver', async ({ page }) => {
  test.setTimeout(120_000);
  const driver = await createDriver();
  seedDelivery();
  await signIn(page, driver.email, driver.password);
  const directWrites = await trackNotificationRequests(page);
  await page.goto('/my-route/' + deliveryId);
  const quantity = page.getByRole('spinbutton', { name: /Delivered quantity for Invented Completion Notice Product/ });
  await expect(quantity).toBeVisible({ timeout: 30_000 });
  await quantity.fill('1');
  await page.getByRole('button', { name: /Continue with Partial/ }).click();
  await page.getByLabel('Signed by (name)').fill('Invented Route Customer');
  const canvas = page.locator('canvas').first();
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Signature canvas is hidden');
  await page.mouse.move(box.x + box.width * 0.10, box.y + box.height * 0.50);
  await page.mouse.down();
  for (let index = 1; index <= 14; index++) {
    const y = index % 2 ? 0.20 : 0.80;
    await page.mouse.move(box.x + box.width * (0.10 + index * 0.05), box.y + box.height * y, { steps: 4 });
  }
  await page.mouse.up();
  await page.getByRole('button', { name: 'Continue to Review' }).click();
  const save = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/rpc/complete_delivery'));
  const send = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/rpc/notify_saved_delivery_completion'));
  await page.getByRole('button', { name: 'Complete Delivery' }).click();

  const [saved, sent] = await Promise.all([save, send]);
  expect(saved.postDataJSON().p_record_completion_notice).toBe(true);
  expect(saved.postDataJSON().p_lines_seen).toEqual([expect.objectContaining({ quantity: 2, delivered: 1 })]);
  expect(sent.postDataJSON().p_completion_key).toBe(saved.postDataJSON().p_idempotency_key);
  await expect(page.getByRole('button', { name: /Next Stop/i })).toBeVisible({ timeout: 30_000 });
  for (const type of ['delivery_completed', 'delivery_remainder']) {
    expect(localSql(`
      SELECT count(*) FROM public.notifications WHERE related_entity_id = ${delivery}
        AND created_by = '${driverId}' AND user_id = '${driverId}' AND notification_type = '${type}';`), type).toBe('1');
  }
  expect(localSql(`
    SELECT count(*) FROM public.notifications WHERE related_entity_id = ${delivery} AND user_id <> '${driverId}'
      AND notification_type IN ('delivery_completed','delivery_remainder');`)).toBe('0');
  expect(directWrites()).toBe(0);
  expect(localSql('SELECT quantity_delivered FROM public.delivery_items WHERE delivery_id = ' + delivery)).toBe('1');
  await page.screenshot({ path: test.info().outputPath('field-partial-completion.png'), fullPage: true });
});

test('A cached screen still saves deliveries when the database sender is disabled', async ({ page }) => {
  test.setTimeout(120_000);
  seedDelivery();
  const signature = 'public.notify_saved_delivery_completion(uuid,text,text)';
  const original = localSql("SELECT pg_get_functiondef('" + signature + "'::regprocedure)");
  const disable = readFileSync(new URL('../../smoke/delivery-completion-notice-disable.sql', import.meta.url), 'utf8');
  localSql('BEGIN;\n' + disable + '\nCOMMIT;');
  try {
    await signIn(page);
    const directWrites = await trackNotificationRequests(page);
    await page.goto('/deliveries/' + deliveryId);
    const section = page.locator('#delivery-complete');
    await expect(section).toBeVisible({ timeout: 30_000 });
    await section.getByText('Record without proof (admin only)').click();
    await section.locator('#no-proof-reason').fill('Invented customer confirmed the delivery during rollback.');
    await section.getByRole('button', { name: 'Complete Delivery', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Complete Delivery', exact: true }).click();

    await expect.poll(() => localSql(`
      SELECT count(*) FROM public.failed_notifications WHERE entity_id = ${delivery}
        AND notification_type = 'delivery_completed' AND error_message LIKE 'DELIVERY_COMPLETION_NOTICE_DISABLED:%';`),
    { timeout: 30_000 }).toBe('1');
    expect(noticeKeys).toHaveLength(1);
    expect(directWrites()).toBe(0);
    expect(localSql('SELECT status FROM public.deliveries WHERE id = ' + delivery)).toBe('completed');
    expect(localSql('SELECT count(*) FROM public.invoices WHERE delivery_id = ' + delivery)).toBe('1');
    expect(localSql("SELECT count(*) FROM public.notifications WHERE notification_type = 'delivery_completed' AND related_entity_id = " + delivery)).toBe('0');
    await page.reload();
    await expect(page.getByText(/^completed$/i).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('cached-app-completion-with-sender-disabled.png'), fullPage: true });
  } finally {
    localSql(original + ';');
  }
});
