import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

test('Order Detail recovers a lost cancellation response without another alert', async ({ page }, testInfo) => {
  test.setTimeout(120_000); // a cold local reload after the retry can outlast the 30s default
  const email = process.env.LOCAL_TEST_EMAIL!;
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  const [customer, product, order, secondAdmin] = Array.from({ length: 4 }, randomUUID);
  const tag = order.slice(0, 8);
  const farm = `Invented Cancellation Farm ${tag}`;
  const orderNumber = `INVENTED-CANCEL-${tag}`;
  const productName = `Invented Cancellation Product ${tag}`;
  const directNotificationInserts: string[] = [];
  const retryKeys: string[] = [];
  const cleanupErrors: unknown[] = [];

  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, email) VALUES ('${secondAdmin}', '${secondAdmin}@fixture.example.test');
      INSERT INTO public.profiles (id, email, full_name, role, is_active)
        VALUES ('${secondAdmin}', '${secondAdmin}@fixture.example.test', 'Invented Cancellation Admin', 'admin', true);
      INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', '${farm}', 1);
      INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit)
        VALUES ('${product}', '${productName}', 'liquid', 'Gal', 'Gal');
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order, unit_size)
        VALUES ('${product}', 'Main Warehouse', 20, 9, 0, 'Gal');
      INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${order}', '${orderNumber}', '${customer}', 'confirmed');
      INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, total_units_needed, quantity_remaining, price_per_unit, cost_per_unit)
        VALUES ('${order}', '${product}', '${productName}', 'Gal', 9, 9, 10, 1);
      COMMIT;`);
    const expectedRecipients = localSql("SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY id;").split(/\r?\n/);
    expect(expectedRecipients).toEqual(expect.arrayContaining([actor, secondAdmin]));

    await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
      async dialog => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/rest/v1/notifications')) {
        directNotificationInserts.push(request.method());
      }
    });
    await page.route('**/rpc/cancel_order_with_notice', async route => {
      const request = route.request().postDataJSON();
      retryKeys.push(request.p_idempotency_key);
      if (retryKeys.length !== 1) {
        await route.continue();
        return;
      }
      const saved = await route.fetch();
      expect(saved.ok(), await saved.text()).toBe(true);
      await route.abort('failed');
    });
    await page.goto(`/orders/${order}`);
    await expect(page.getByRole('table').getByText(productName, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Cancel order…', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel Order', exact: true }).click();
    await expect.poll(() => localSql(`SELECT status FROM public.orders WHERE id = '${order}';`)).toBe('cancelled');
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Cancel order…', exact: true }).click();
    const persisted = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/rpc/cancel_order_with_notice'));
    await page.getByRole('button', { name: 'Cancel Order', exact: true }).click();
    const response = await persisted;
    expect(response.ok(), await response.text()).toBe(true);
    expect(retryKeys).toHaveLength(2);
    expect(retryKeys[0]).toMatch(/^cancel_order_with_notice:/);
    expect(retryKeys[1]).toBe(retryKeys[0]);
    await expect.poll(() => localSql(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${order}'
       AND event_type = 'order_status_changed' AND performed_by = '${actor}'
       AND description = 'Order ${orderNumber} status changed to cancelled';`)).toBe('1');
    expect(localSql(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${order}'
       AND event_type = 'order_status_changed' AND performed_by = '${actor}'
       AND description = 'Order ${orderNumber} status changed from confirmed to cancelled';`)).toBe('1');
    await page.reload();
    await expect(page.getByText(/^cancelled$/i).first()).toBeVisible();

    const notices = JSON.parse(localSql(`SELECT coalesce(jsonb_agg(
      jsonb_build_object('recipient', user_id, 'title', title, 'message', message, 'sender', created_by) ORDER BY user_id), '[]')
      FROM public.notifications WHERE related_entity_id = '${order}' AND related_entity_type = 'order'
        AND notification_type = 'order_status';`));
    expect(notices).toEqual(expectedRecipients.map(recipient => ({
      recipient, title: 'Order cancelled', message: `Order ${orderNumber} for ${farm} is now cancelled`, sender: actor,
    })));
    expect(directNotificationInserts).toEqual([]);
    const releases = JSON.parse(localSql(`SELECT COALESCE(json_agg(quantity), '[]')
      FROM public.inventory_transactions
      WHERE product_id = '${product}' AND transaction_type = 'cancelled_order_release';`));
    expect(releases, 'Cancellation releases the fixture product’s nine units exactly once').toEqual([-9]);
  } finally {
    try {
      localSql(`BEGIN;
        SET LOCAL session_replication_role = replica;
        DELETE FROM public.activity_feed WHERE related_entity_id = '${order}';
        DELETE FROM public.idempotency_keys WHERE result->'request'->>'order_id' = '${order}';
        DELETE FROM public.notifications WHERE related_entity_id = '${order}' AND related_entity_type = 'order';
        DELETE FROM public.inventory_transactions WHERE product_id = '${product}';
        DELETE FROM public.order_items WHERE order_id = '${order}';
        DELETE FROM public.orders WHERE id = '${order}';
        DELETE FROM public.inventory WHERE product_id = '${product}';
        DELETE FROM public.products WHERE id = '${product}';
        DELETE FROM public.customers WHERE id = '${customer}';
        DELETE FROM public.profiles WHERE id = '${secondAdmin}';
        DELETE FROM auth.users WHERE id = '${secondAdmin}';
        COMMIT;`);
      expect(localSql(`SELECT count(*) FROM public.inventory_transactions WHERE product_id = '${product}';`),
        'Cancellation cleanup should remove every transaction for the fixture product').toBe('0');
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
      testInfo.annotations.push({ type: 'cleanup failure', description: String(cleanupError) });
    }
  }
  // An error in the test body skips this throw and remains the reported failure.
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
});
