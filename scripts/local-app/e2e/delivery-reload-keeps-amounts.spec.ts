import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Taha's finding (2027-01-01): 40 of 45 typed, the page reloaded, and the app saved and billed 45.
test('a short delivery stays short when the page reloads, on both delivery screens', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}' AND role = 'admin'`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const id = { customer: randomUUID(), product: randomUUID(), order: randomUUID(), orderLine: randomUUID(), delivery: randomUUID(), line: randomUUID() };
  const number = `SYN-RELOAD-${id.delivery.slice(0, 8)}`;
  const productName = `Synthetic reload product ${id.product.slice(0, 8)}`;
  const invoices = `SELECT id FROM public.invoices WHERE delivery_id = '${id.delivery}'`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active) VALUES ('${id.customer}','Synthetic reload farm',true);
    INSERT INTO public.products(id,product_name,sku,product_form,inventory_unit,unit_size,rate_unit,container_unit,rate_per_acre,current_cost,tier1_price,tier2_price,tier3_price,pricing_version,is_active)
      VALUES ('${id.product}','${productName}','${number}','liquid','Gal','Gal','Gal','Gal',1,6,10,10,10,1,true);
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,unit_size) VALUES ('${id.product}','Main Warehouse',100,45,'Gal');
    INSERT INTO public.orders(id,order_number,customer_id,status) VALUES ('${id.order}','${number}-ORDER','${id.customer}','confirmed');
    INSERT INTO public.order_items(id,order_id,product_id,product_name,unit_size,total_units_needed,quantity_delivered,quantity_remaining,price_per_unit,cost_per_unit,total_price,profit,net_margin)
      VALUES ('${id.orderLine}','${id.order}','${id.product}','${productName}','Gal',45,0,45,10,6,450,180,40);
    INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,created_by,assigned_driver,status,scheduled_date)
      VALUES ('${id.delivery}','${number}','${id.order}','${id.customer}','${actor}','${actor}','in_progress',(now() AT TIME ZONE 'America/Chicago')::date);
    INSERT INTO public.delivery_items(id,delivery_id,order_item_id,product_id,quantity,quantity_delivered,unit_size)
      VALUES ('${id.line}','${id.delivery}','${id.orderLine}','${id.product}',45,0,'Gal');
    COMMIT;`);
  const kept = page.getByText(/The amounts and issue you entered were kept/);
  const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

  try {
    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    await page.goto(`/my-route/${id.delivery}`);
    const stopAmount = page.getByLabel(`Delivered quantity for ${productName}`);
    await stopAmount.fill('40');
    await page.reload();
    await expect(stopAmount).toHaveValue('40', { timeout: 20_000 });
    await expect(kept).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with Partial' })).toBeVisible();
    await shot('my-route-after-reload');

    // The same delivery on the full page shows the same amount, and a reload there keeps it too.
    await page.goto(`/deliveries/${id.delivery}`);
    const section = page.locator('#delivery-complete');
    await expect(section.locator('input[type="number"]')).toHaveValue('40', { timeout: 20_000 });
    await section.locator('input[type="number"]').fill('38');
    await page.reload();
    await expect(section.locator('input[type="number"]')).toHaveValue('38', { timeout: 20_000 });
    await section.scrollIntoViewIfNeeded();
    await shot('delivery-page-after-reload');

    // A second tab on the same delivery: a change there reaches this one, each key typed in turn, and both settle on it.
    const other = await page.context().newPage();
    await other.goto(`/my-route/${id.delivery}`);
    const otherAmount = other.getByLabel(`Delivered quantity for ${productName}`);
    await expect(otherAmount).toHaveValue('38', { timeout: 20_000 });
    await otherAmount.fill('');
    await otherAmount.pressSequentially('36');
    await expect(section.locator('input[type="number"]')).toHaveValue('36');
    await expect(page.getByText(/changed in another tab/).first()).toBeVisible();
    await section.locator('input[type="number"]').fill('38');
    await expect(otherAmount).toHaveValue('38');
    await other.close();
    await expect(section.locator('input[type="number"]')).toHaveValue('38');

    await section.getByText('Record without proof (admin only)').click();
    await section.locator('#no-proof-reason').fill('Invented customer confirmed the delivery by phone.');
    await section.getByRole('button', { name: 'Complete (Partial)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Complete/ }).click();
    await expect.poll(() => localSql(`SELECT status FROM public.deliveries WHERE id = '${id.delivery}'`), { timeout: 30_000 }).toBe('completed');
    expect(Number(localSql(`SELECT quantity_delivered FROM public.delivery_items WHERE id = '${id.line}'`))).toBe(38);
    expect(Number(localSql(`SELECT sum(quantity) FROM public.invoice_items WHERE invoice_id IN (${invoices})`))).toBe(38);
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('crx_delivery_entry_')))).toEqual([]);
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.notifications WHERE related_entity_id IN ('${id.delivery}','${id.order}');
      DELETE FROM public.activity_feed WHERE customer_id = '${id.customer}' OR related_entity_id IN ('${id.delivery}','${id.order}');
      DELETE FROM public.financial_audit_log WHERE entity_id IN ('${id.delivery}','${id.order}') OR entity_id IN (${invoices});
      DELETE FROM public.invoice_items WHERE invoice_id IN (${invoices});
      DELETE FROM public.invoices WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_completion_notice_claims WHERE completion_seq IN (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}');
      DELETE FROM public.delivery_completion_notice_events WHERE completion_seq IN (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}');
      DELETE FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.idempotency_keys WHERE result ->> 'delivery_id' = '${id.delivery}';
      DELETE FROM public.inventory_transactions WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_remainders WHERE original_delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_receipt_queue WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_items WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.deliveries WHERE id = '${id.delivery}';
      DELETE FROM public.order_items WHERE order_id = '${id.order}';
      DELETE FROM public.orders WHERE id = '${id.order}';
      DELETE FROM public.inventory WHERE product_id = '${id.product}';
      DELETE FROM public.products WHERE id = '${id.product}';
      DELETE FROM public.customers WHERE id = '${id.customer}';
      COMMIT;`);
  }
});
