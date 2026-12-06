import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

test('real Load-Out read holds 2,000 orders and 6,000 lines', async ({ page }, info) => {
  test.setTimeout(180_000);
  expect(localSql(`SELECT count(*) FROM pg_attribute
    WHERE attrelid = 'public.orders'::regclass AND attname IN ('customer_id', 'order_date') AND attnotnull AND NOT attisdropped;`)).toBe('2');
  const [customer, exact, short, missing] = Array.from({ length: 4 }, randomUUID);
  const prefix = `LOADPROOF-${customer.slice(0, 8)}`;
  const exactName = `${prefix} exact coverage`;
  const shortName = `${prefix} shortage`;
  const missingName = `${prefix} missing`;
  const products = [exact, short, missing];
  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size) VALUES
        ('${exact}', '${exactName}', 'liquid', 'Gal', 'Gal'),
        ('${short}', '${shortName}', 'liquid', 'Gal', 'Gal'),
        ('${missing}', '${missingName}', 'liquid', 'Gal', 'Gal');
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size) VALUES
        ('${exact}', 'Main Warehouse', 100100, 0, 0, 'Gal'),
        ('${short}', 'Main Warehouse', 4997, 0, 0, 'Gal');
      INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', '${prefix} farm', true);
      WITH orders AS (
        INSERT INTO public.orders (order_number, customer_id, status)
        SELECT '${prefix}-' || n, '${customer}', 'confirmed' FROM generate_series(1, 2000) AS n
        RETURNING id, order_number
      ), demand AS (
        SELECT id, CASE WHEN n = 2000 AND line = 3 THEN '${missing}' WHEN n <= 1000 AND line = 1 THEN '${exact}' ELSE '${short}' END AS product,
          CASE WHEN n = 2000 AND line = 3 THEN 0.04 WHEN n <= 1000 AND line = 1 THEN 100.1 ELSE 1 END AS qty
        FROM orders CROSS JOIN generate_series(1, 3) AS line
        CROSS JOIN LATERAL (SELECT split_part(order_number, '-', 3)::integer AS n) AS numbered
      )
      INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, total_units_needed, quantity_remaining, price_per_unit)
      SELECT d.id, p.id, p.product_name, 'Gal', d.qty, d.qty, 12 FROM demand d JOIN public.products p ON p.id = d.product::uuid;
      -- This fixture grows an almost empty database in one transaction. Give the planner current row estimates.
      ANALYZE public.orders;
      ANALYZE public.order_items;
      COMMIT;`);

    await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
      async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); });
    await page.goto('/login');
    await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
    await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page.getByRole('heading', { name: 'Office Cockpit', exact: true })).toBeVisible({ timeout: 30_000 });

    const read = page.waitForResponse(r => r.url().includes('/rpc/get_load_out_snapshot') && r.request().method() === 'POST');
    const start = performance.now();
    await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
    const reply = await read;
    const body = await reply.body();
    expect(reply.status(), reply.ok() ? undefined : body.toString()).toBe(200);
    const finished = performance.now();
    const payload = JSON.parse(body.toString()) as { lines: { id: string; order_id: string; product_id: string; quantity_remaining: number }[] };
    const lines = payload.lines.filter(line => products.includes(line.product_id));
    expect(lines).toHaveLength(6000);
    expect(new Set(lines.map(line => line.id)).size).toBe(6000);
    expect(new Set(lines.map(line => line.order_id)).size).toBe(2000);
    expect(lines.filter(line => line.product_id === exact)).toHaveLength(1000);
    expect(lines.filter(line => line.product_id === short)).toHaveLength(4999);
    expect(lines.filter(line => line.product_id === missing)).toHaveLength(1);
    const card = (name: string) => page.getByRole('group', { name, exact: true });
    await expect(card(exactName).getByText('Ready to ship', { exact: true })).toBeVisible();
    await expect(card(shortName).getByText('Short 2', { exact: true })).toBeVisible();
    await expect(card(missingName).getByText('Stock unknown', { exact: true })).toBeVisible();
    const rendered = performance.now();

    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    const reorderBadge = page.getByRole('row').filter({ hasText: shortName })
      .getByRole('cell', { name: 'Reorder', exact: true })
      .filter({ hasNot: page.getByRole('button', { name: 'Reorder', exact: true }) });
    await expect(reorderBadge).toBeVisible();
    const unknownRow = page.getByRole('row').filter({ hasText: missingName });
    await expect(unknownRow.getByText('Unknown', { exact: true })).toBeVisible();
    await expect(unknownRow.getByRole('cell', { name: '0.04', exact: true })).toBeVisible();
    const exactListedInLowStock = await page.getByRole('row').filter({ hasText: exactName }).count() > 0;
    const metrics = {
      orders: 2000, lines: lines.length, rawBytes: body.length,
      apiMs: Math.round(reply.request().timing().responseEnd - reply.request().timing().requestStart),
      navigationToResponseMs: Math.round(finished - start), navigationToVerifiedRenderMs: Math.round(rendered - start),
      exactCoverageStatus: 'Ready to ship', exactListedInLowStock,
    };
    writeFileSync(info.outputPath('load-out-backlog-metrics.json'), JSON.stringify(metrics, null, 2));
    await page.screenshot({ path: info.outputPath('load-out-backlog-low-stock.png') });
    expect(exactListedInLowStock).toBe(false);
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.order_items WHERE order_id IN (SELECT id FROM public.orders WHERE customer_id = '${customer}');
      DELETE FROM public.orders WHERE customer_id = '${customer}';
      DELETE FROM public.customers WHERE id = '${customer}';
      DELETE FROM public.inventory WHERE product_id IN (${products.map(id => `'${id}'`).join(', ')});
      COMMIT;`);
    deleteLocalProducts(products);
  }
});
