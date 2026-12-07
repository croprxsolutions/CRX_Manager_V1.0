import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql, startLocalSql } from './local-db';

const rpcPath = '**/rest/v1/rpc/get_load_out_snapshot';
const allClearText = 'No projected shortages or reorder alerts. This includes stock on open purchase orders.';

async function signIn(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: 'Office Cockpit', exact: true })).toBeVisible({ timeout: 30_000 });
}

function localActor() {
  const email = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  return actor;
}

function asLocalCaller(role: 'admin' | 'sales_rep' | 'driver', active: boolean, sql: string, repeatable = true, denied = false) {
  const actor = localActor();
  return localSql(`BEGIN ISOLATION LEVEL ${repeatable ? 'REPEATABLE READ' : 'READ COMMITTED'};
    SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = '${role}', is_active = ${active},
      denied_pages = ${denied ? "ARRAY['to-ship']" : 'ARRAY[]::text[]'} WHERE id = '${actor}';
    SET LOCAL session_replication_role = origin;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${actor}', true);
    ${sql};
    ROLLBACK;`).split('\n').at(-1);
}

test('a shipment cannot mix stock and demand and missing coverage stays Unknown', async ({ page }) => {
  test.setTimeout(120_000);
  const [product, missing, inboundOnly, zero, reorder, fraction, multi, retired, booked, customer, order, deletedOrder, line, secondLine, purchaseOrder] =
    Array.from({ length: 15 }, randomUUID);
  const tag = product.slice(0, 8);
  const name = 'Invented snapshot stock ' + tag;
  const missingName = 'Invented missing stock ' + tag;
  const inboundOnlyName = 'Invented inbound only ' + tag;
  const zeroName = 'Invented zero stock ' + tag;
  const reorderName = 'Invented reorder only ' + tag;
  const fractionName = 'Invented fractional coverage ' + tag;
  const multiName = 'Invented multi-location stock ' + tag;
  const retiredName = 'Invented retired stock ' + tag;
  const bookedName = 'Invented already reserved stock ' + tag;
  const multiOrderName = 'Original order label ' + tag;
  const writerLabel = 'loadout-proof-' + tag;
  const products = [product, missing, inboundOnly, zero, reorder, fraction, multi, retired, booked];
  const actor = localActor();
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size) VALUES
      ('${product}', '${name}', 'liquid', 'Gal', 'Gal'),
      ('${missing}', '${missingName}', 'liquid', 'Gal', 'Gal'),
      ('${inboundOnly}', '${inboundOnlyName}', 'liquid', 'Gal', 'Gal'),
      ('${zero}', '${zeroName}', 'liquid', 'Gal', 'Gal'),
      ('${reorder}', '${reorderName}', 'liquid', 'Gal', 'Gal'),
      ('${fraction}', '${fractionName}', 'liquid', 'Gal', 'Gal'),
      ('${multi}', '${multiName}', 'liquid', 'Gal', 'Gal'),
      ('${booked}', '${bookedName}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, is_active)
      VALUES ('${retired}', '${retiredName}', 'liquid', 'Gal', 'Gal', false);
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size) VALUES
      ('${product}', 'Main Warehouse', 6, 0, 0, 'Gal'),
      ('${product}', 'North Barn', 4, 0, 0, 'Gal'),
      ('${zero}', 'Main Warehouse', 0, 0, 0, 'Gal'),
      ('${reorder}', 'Main Warehouse', 2, 0, 10, 'Gal'),
      ('${retired}', 'Main Warehouse', 5, 0, 10, 'Gal'),
      ('${fraction}', 'Main Warehouse', 16777216.06, 16777216, 0, 'Gal'),
      ('${multi}', 'Main Warehouse', 5, 0, 0, 'Gal'),
      ('${multi}', 'North Barn', 5, 0, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', 'Invented Snapshot Farm', true);
    INSERT INTO public.orders (id, order_number, customer_id, status)
      VALUES ('${order}', 'SNAP-${tag}', '${customer}', 'confirmed');
    INSERT INTO public.purchase_orders (id, po_number, vendor, status, created_by)
      VALUES ('${purchaseOrder}', 'SNAP-PO-${tag}', 'Invented Snapshot Supplier', 'submitted', '${actor}');
    INSERT INTO public.purchase_order_items (purchase_order_id, product_id, quantity_ordered, quantity_received, unit_cost, unit_size)
      VALUES ('${purchaseOrder}', '${inboundOnly}', 20, 0, 8, 'Gal'),
             ('${purchaseOrder}', '${multi}', 25, 0, 0.1, 'Gal');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size,
      total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit) VALUES
      ('${line}', '${order}', '${product}', '${name}', 'Gal', 10, 0, 10, 12, 8),
      ('${secondLine}', '${order}', '${product}', '${name}', 'Gal', 5, 0, 5, 12, 8),
      (gen_random_uuid(), '${order}', '${missing}', '${missingName}', 'Gal', 12, 0, 12, 12, 8),
      (gen_random_uuid(), '${order}', '${inboundOnly}', '${inboundOnlyName}', 'Gal', 6, 0, 6, 12, 8),
      (gen_random_uuid(), '${order}', '${zero}', '${zeroName}', 'Gal', 3, 0, 3, 12, 8),
      (gen_random_uuid(), '${order}', '${fraction}', '${fractionName}', 'Gal', 0.06, 0, 0.06, 8.25, 8),
      (gen_random_uuid(), '${order}', '${multi}', '${multiOrderName}', 'Gal', 50, 0, 50, 0.29, 0.1);
    COMMIT;`);
  try {
    const snapshotScope = `WITH board AS MATERIALIZED (SELECT public.get_load_out_snapshot() AS payload)
      SELECT concat_ws('|',
        (SELECT count(*) FROM jsonb_array_elements(board.payload->'lines') line WHERE line->>'order_id' = '${order}'),
        (SELECT count(*) FROM public.order_items WHERE order_id = '${order}'),
        NOT jsonb_path_exists(board.payload, '$.positions[*].current_cost'),
        NOT jsonb_path_exists(board.payload, '$.lines[*].cost_per_unit'),
        EXISTS (SELECT 1 FROM jsonb_array_elements(board.payload->'positions') p
          WHERE p->>'product_id' = '${inboundOnly}' AND p->>'status' = 'unknown' AND p->>'inbound' = '20' AND p->>'free_now' IS NULL)
      ) FROM board`;
    expect(asLocalCaller('admin', true, snapshotScope)).toBe('7|7|t|t|t');
    expect(asLocalCaller('admin', true, snapshotScope, true, true)).toBe('7|7|t|t|t');
    expect(() => asLocalCaller('sales_rep', true, snapshotScope, true, true)).toThrow('Load-Out Page Access');
    expect(localSql("SELECT has_function_privilege('service_role', 'public.get_load_out_snapshot()', 'EXECUTE')")).toBe('f');
    expect(asLocalCaller('sales_rep', true, snapshotScope)).toBe('7|7|t|t|t');
    expect(asLocalCaller('admin', true, `SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(public.get_inventory_position()) stock
      WHERE stock->>'product_id' = '${inboundOnly}' AND stock->>'inventory_id' IS NULL
    )`)).toBe('t');
    expect(asLocalCaller('driver', true, 'SELECT 1')).toBe('1');
    expect(() => asLocalCaller('driver', true, 'SELECT public.get_load_out_snapshot()')).toThrow('Load-Out requires an active');
    expect(() => asLocalCaller('sales_rep', false, 'SELECT public.get_load_out_snapshot()')).toThrow('Load-Out requires an active');
    expect(() => asLocalCaller('admin', true, 'SELECT public.get_load_out_snapshot()', false)).toThrow('Load-Out requires a repeatable-read transaction');
    expect(localSql("SELECT has_function_privilege('anon', 'public.get_load_out_snapshot()', 'EXECUTE');")).toBe('f');
    await signIn(page);
    const writer = startLocalSql();
    const writerClosed = once(writer, 'close');
    let writerError = '';
    writer.stderr.on('data', chunk => { writerError += String(chunk); });
    writer.stdin.on('error', error => { writerError += error.message; });
    try {
      writer.stdin.write(`SET application_name = '${writerLabel}'; BEGIN; SET LOCAL lock_timeout = '10s';
        LOCK TABLE public.order_items IN ACCESS EXCLUSIVE MODE;\n`);
      await expect.poll(() => localSql(`SELECT EXISTS (
        SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE a.application_name = '${writerLabel}' AND l.relation = 'public.order_items'::regclass
          AND l.mode = 'AccessExclusiveLock' AND l.granted
      );`), { timeout: 15_000 }).toBe('t');

      const snapshot = page.waitForResponse(response => response.url().includes('/rpc/get_load_out_snapshot') && response.ok());
      await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
      await expect.poll(() => localSql(`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity a
        JOIN pg_locks l ON l.pid = a.pid AND l.relation = 'public.order_items'::regclass AND NOT l.granted
        JOIN pg_stat_activity writer ON writer.pid = ANY(pg_blocking_pids(a.pid))
        WHERE a.query LIKE '%get_load_out_snapshot%' AND writer.application_name = '${writerLabel}'
      );`), { timeout: 15_000 }).toBe('t');

      writer.stdin.end(`SET LOCAL session_replication_role = replica;
        UPDATE public.inventory SET quantity_available = CASE WHEN location = 'North Barn' THEN 2 ELSE 0 END WHERE product_id = '${product}';
        UPDATE public.order_items SET quantity_delivered = 8, quantity_remaining = 2 WHERE id = '${line}';
        COMMIT;\n`);
      expect((await writerClosed)[0], writerError).toBe(0);
      const first = await (await snapshot).json();
      const firstStock = first.positions.find((row: { product_id: string }) => row.product_id === product);
      const firstLines = first.lines.filter((row: { product_id: string }) => row.product_id === product);
      expect(firstStock).toMatchObject({ free_now: 10, owed: 15, short_by: 5 });
      expect(firstLines.map((row: { quantity_remaining: number }) => row.quantity_remaining).sort((a: number, b: number) => a - b))
        .toEqual([5, 10]);
      expect(first.positions.find((row: { product_id: string }) => row.product_id === missing))
        .toMatchObject({ free_now: null, owed: 12, short_by: null, status: 'unknown' });
    } finally {
      if (!writer.stdin.destroyed && !writer.stdin.writableEnded) writer.stdin.end('ROLLBACK;\n');
      await writerClosed;
    }

    const knownCard = page.getByRole('group', { name, exact: true });
    await expect(knownCard.getByText('Short 5', { exact: true })).toBeVisible();
    const fractionalCard = page.getByRole('group', { name: fractionName });
    await expect(fractionalCard.getByText('Ready to ship', { exact: true })).toBeVisible();
    await expect(fractionalCard.getByText('$1 to ship', { exact: true })).toBeVisible();
    const multiCard = page.getByRole('group', { name: multiOrderName });
    await expect(multiCard.getByText('Short 15', { exact: true })).toBeVisible();
    await expect(multiCard.getByText('$15 to ship', { exact: true })).toBeVisible();
    const search = page.getByRole('textbox', { name: 'Search', exact: true });
    for (const productName of [multiOrderName, multiName]) {
      await search.fill(productName);
      await expect(multiCard).toBeVisible();
      await expect(knownCard).toHaveCount(0);
    }
    await search.clear();
    const fresh = page.waitForResponse(response => response.url().includes('/rpc/get_load_out_snapshot') && response.ok());
    await page.reload();
    const second = await (await fresh).json();
    const secondStock = second.positions.find((row: { product_id: string }) => row.product_id === product);
    const secondLines = second.lines.filter((row: { product_id: string }) => row.product_id === product);
    expect(secondStock).toMatchObject({ free_now: 2, owed: 7, short_by: 5 });
    expect(secondLines.map((row: { quantity_remaining: number }) => row.quantity_remaining).sort()).toEqual([2, 5]);
    await expect(knownCard.getByText('Short 5', { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('load-out-after-shipment.png') });

    await page.getByRole('button', { name: 'By customer', exact: true }).click();
    for (const productName of [missingName, inboundOnlyName]) {
      const line = page.getByRole('row').filter({ hasText: productName });
      await expect(line.getByText('Stock unknown', { exact: true })).toBeVisible();
    }

    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    const missingRow = page.getByRole('row').filter({ hasText: missingName });
    await expect(missingRow.getByRole('link', { name: `Unknown: check inventory for ${missingName}` })).toBeVisible();
    await expect(missingRow.getByRole('cell', { name: '12', exact: true })).toBeVisible();
    await expect(missingRow.getByRole('button', { name: 'Reorder' })).toHaveCount(0);
    const inboundOnlyRow = page.getByRole('row').filter({ hasText: inboundOnlyName });
    await expect(inboundOnlyRow.getByRole('link', { name: `Unknown: check inventory for ${inboundOnlyName}` })).toBeVisible();
    await expect(inboundOnlyRow.getByRole('cell', { name: '6', exact: true })).toBeVisible();
    await expect(inboundOnlyRow.getByRole('cell', { name: '20', exact: true })).toBeVisible();
    const zeroRow = page.getByRole('row').filter({ hasText: zeroName });
    await expect(zeroRow.getByRole('cell', { name: '0', exact: true })).toBeVisible();
    await expect(zeroRow.getByRole('button', { name: 'Reorder' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: reorderName })).toBeVisible();
    const retiredRow = page.getByRole('row').filter({ hasText: retiredName });
    await expect(retiredRow).toHaveCount(0);
    await expect(page.getByText(allClearText, { exact: true })).toHaveCount(0);

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.order_items SET quantity_delivered = total_units_needed, quantity_remaining = 0
        WHERE order_id = '${order}' AND product_id IN ('${product}', '${zero}', '${multi}');
      UPDATE public.inventory SET quantity_available = CASE WHEN product_id = '${zero}' THEN 0 ELSE 50 END, reorder_point = 0
        WHERE product_id IN ('${product}', '${zero}', '${reorder}');
      COMMIT;`);
    await page.reload();
    await expect(missingRow.getByRole('link', { name: `Unknown: check inventory for ${missingName}` })).toBeVisible();
    await expect(inboundOnlyRow.getByRole('link', { name: `Unknown: check inventory for ${inboundOnlyName}` })).toBeVisible();
    await expect(zeroRow).toHaveCount(0);
    await expect(page.getByText(allClearText, { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('load-out-unknown-stock.png') });

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.inventory SET quantity_available = -2 WHERE product_id = '${zero}';
      COMMIT;`);
    const negativePosition = asLocalCaller('admin', true, `SELECT concat_ws('|', p->>'owed', p->>'short_by',
      p->>'status', p->>'low_stock', p->>'net')
      FROM jsonb_array_elements(public.get_load_out_snapshot()->'positions') p WHERE p->>'product_id' = '${zero}'`);
    expect(negativePosition).toBe('0|0|ready|low|-2');
    await page.reload();
    await expect(zeroRow.getByRole('cell', { name: 'Low', exact: true })).toBeVisible();
    await expect(zeroRow.getByRole('cell', { name: '-2', exact: true })).toBeVisible();
    await expect(zeroRow.getByRole('button', { name: 'Reorder' })).toHaveCount(0);

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.order_items SET quantity_remaining = 0, quantity_delivered = total_units_needed
        WHERE order_id = '${order}';
      UPDATE public.order_items SET quantity_remaining = 0.1, quantity_delivered = total_units_needed - 0.1 WHERE id = '${line}';
      UPDATE public.order_items SET quantity_remaining = 0.2, quantity_delivered = total_units_needed - 0.2 WHERE id = '${secondLine}';
      UPDATE public.inventory SET quantity_available = CASE WHEN location = 'Main Warehouse' THEN 0.3 ELSE 0 END
        WHERE product_id = '${product}';
      COMMIT;`);
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Search low stock' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    await page.getByRole('button', { name: 'By product', exact: true }).click();
    await expect(knownCard.getByText('Ready to ship', { exact: true })).toBeVisible();

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.order_items (order_id, product_id, product_name, unit_size,
        total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ('${order}', '${retired}', '${retiredName}', 'Gal', 6, 0, 6, 12, 8);
      COMMIT;`);
    const retiredShortage = asLocalCaller('sales_rep', true, `SELECT concat_ws('|', p->>'free_now', p->>'owed',
      p->>'short_by', p->>'low_stock')
      FROM jsonb_array_elements(public.get_load_out_snapshot()->'positions') p WHERE p->>'product_id' = '${retired}'`);
    expect(retiredShortage).toBe('5|6|1|short');
    await page.reload();
    const retiredCard = page.getByRole('group', { name: retiredName, exact: true });
    await expect(retiredCard.getByText('Short 1', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Low stock', exact: true }).click();
    await expect(retiredRow.getByRole('cell', { name: 'Short · retired', exact: true })).toBeVisible();
    await expect(retiredRow.getByRole('button', { name: 'Reorder' })).toHaveCount(0);

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, reorder_point, unit_size)
        VALUES ('${booked}', 'Main Warehouse', 100, 60, 0, 'Gal');
      INSERT INTO public.orders (id, order_number, customer_id, status, deleted_at)
        VALUES ('${deletedOrder}', 'SNAP-DELETED-${tag}', '${customer}', 'confirmed', now());
      INSERT INTO public.order_items (order_id, product_id, product_name, unit_size,
        total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit) VALUES
        ('${order}', '${booked}', '${bookedName}', 'Gal', 60, 0, 60, 12, 8),
        ('${deletedOrder}', '${booked}', '${bookedName}', 'Gal', 80, 0, 80, 12, 8);
      COMMIT;`);
    const reservedCoverage = asLocalCaller('sales_rep', true, `WITH board AS (SELECT public.get_load_out_snapshot() AS payload)
      SELECT concat_ws('|', p->>'free_now', p->>'owed', p->>'short_by', p->>'status',
        p->>'low_stock' IS NULL,
        NOT EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'lines') l WHERE l->>'order_id' = '${deletedOrder}'))
      FROM board CROSS JOIN LATERAL jsonb_array_elements(payload->'positions') p WHERE p->>'product_id' = '${booked}'`);
    expect(reservedCoverage).toBe('40|60|0|ready|t|t');
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Search low stock' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: bookedName })).toHaveCount(0);
    await page.getByRole('button', { name: 'To-Ship', exact: true }).click();
    const bookedCard = page.getByRole('group', { name: bookedName, exact: true });
    await expect(bookedCard.getByText('Ready to ship', { exact: true })).toBeVisible();
    await expect(bookedCard).toContainText('60 owed');
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.order_items WHERE order_id IN ('${order}', '${deletedOrder}');
      DELETE FROM public.orders WHERE id IN ('${order}', '${deletedOrder}');
      DELETE FROM public.customers WHERE id = '${customer}';
      DELETE FROM public.purchase_order_items WHERE purchase_order_id = '${purchaseOrder}';
      DELETE FROM public.purchase_orders WHERE id = '${purchaseOrder}';
      DELETE FROM public.inventory WHERE product_id IN (${products.map(id => `'${id}'`).join(', ')});
      COMMIT;`);
    deleteLocalProducts(products);
  }
});

test('a failed snapshot retries as one read and keeps Inbound usable', async ({ page }) => {
  await signIn(page);
  let reads = 0;
  let response: 'error' | 'invalid' | 'reorder' | 'empty' = 'error';
  let releaseInvalidResponse!: () => void;
  const invalidResponseReady = new Promise<void>(resolve => { releaseInvalidResponse = resolve; });
  const position = {
    product_id: randomUUID(), product_name: 'Invented reorder with no open orders',
    free_now: 2, inbound: 0, net: 2, reorder_point: 3, owed: 0, short_by: 0, status: 'ready', low_stock: 'low',
  };
  const queues = [
    { section: 'Inbound', table: 'purchase_order_items', statusParam: 'purchase_order.status', search: 'Search inbound', error: 'Inbound purchase orders could not be loaded', recover: false },
    { section: 'Deliveries', table: 'deliveries', statusParam: 'status', search: 'Search deliveries', error: 'Open deliveries could not be loaded', recover: false },
  ];
  for (const queue of queues) {
    await page.route(url => url.pathname.endsWith(`/rest/v1/${queue.table}`) && url.searchParams.has(queue.statusParam), route =>
      queue.recover ? route.fulfill({ headers: { 'content-range': '*/0' }, json: [] })
        : route.fulfill({ status: 500, json: { message: 'Injected local queue read failure' } }));
  }
  await page.route(rpcPath, async route => {
    reads += 1;
    if (response === 'error') return route.fulfill({ status: 500, json: { message: 'Injected local snapshot read failure' } });
    if (response === 'invalid') {
      await invalidResponseReady;
      return route.fulfill({ json: {
        positions: [{ ...position, owed: 1, free_now: 1, net: 1, reorder_point: 0, status: 'ready', low_stock: null }],
        lines: [{ id: randomUUID(), order_id: randomUUID(), order_number: 'SYNTHETIC', order_date: '2026-11-27',
          customer_id: randomUUID(), customer_name: 'Invented customer', tier: 1, product_id: position.product_id,
          product_name: position.product_name, unit_size: null, quantity_remaining: 12, value_cents: '1200' }],
      } });
    }
    return route.fulfill({ json: { positions: response === 'reorder' ? [position] : [], lines: [] } });
  });
  await page.getByRole('link', { name: 'Load-Out Board', exact: true }).click();
  const failure = page.getByRole('alert').filter({ hasText: 'Open orders and stock could not be checked' });
  await expect(failure).toBeVisible();
  const initialReads = reads;
  await expect(page.getByText('Nothing left to ship', { exact: true })).toHaveCount(0);
  for (const queue of queues) {
    await page.getByRole('button', { name: queue.section, exact: true }).click();
    const retry = page.getByRole('alert').filter({ hasText: queue.error }).getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible();
    queue.recover = true;
    await retry.press('Enter');
    await expect(page.getByRole('textbox', { name: queue.search, exact: true })).toBeVisible();
    expect(reads).toBe(initialReads);
  }
  const lowStock = page.getByRole('button', { name: 'Low stock', exact: true });
  await lowStock.click();
  await expect(failure).toBeVisible();
  await expect(page.getByText(allClearText, { exact: true })).toHaveCount(0);
  expect(reads).toBe(initialReads);
  response = 'invalid';
  try {
    await failure.getByRole('button', { name: 'Try again' }).press('Enter');
    await expect.poll(() => reads).toBe(initialReads + 1);
    await expect(page.getByRole('status', { name: 'Checking low stock' })).toBeVisible();
    await expect(failure).toHaveCount(0);
  } finally {
    releaseInvalidResponse();
  }
  await expect(failure).toBeVisible();
  await expect(page.getByText(allClearText, { exact: true })).toHaveCount(0);
  response = 'reorder';
  await failure.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(page.getByRole('textbox', { name: 'Search low stock' })).toBeVisible();
  await expect(lowStock).toBeFocused();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: position.product_name })).toBeVisible();
  expect(reads).toBe(initialReads + 2);
  response = 'empty';
  await page.reload();
  await expect(page.getByText(allClearText, { exact: true })).toBeVisible();
});
