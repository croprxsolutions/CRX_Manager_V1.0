import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #2921, #2922, #2923: a delivery edit changes only what was changed, really empties what was emptied, and an older
// form is refused. Every check is made after a reload or straight from the database.
test('a delivery edit keeps tote numbers, clears fields, and refuses an older tab', async ({ page, context }) => {
  // Five steps, each with full page loads: the 30-second default runs out on a busy computer.
  test.setTimeout(120_000);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}' AND role = 'admin'`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const id = { customer: randomUUID(), product: randomUUID(), order: randomUUID(), orderLine: randomUUID(), delivery: randomUUID(), line: randomUUID(), address: randomUUID() };
  const number = `SYN-EDIT-${id.delivery.slice(0, 8)}`;
  const productName = `Synthetic edit product ${id.product.slice(0, 8)}`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active) VALUES ('${id.customer}','Synthetic edit farm',true);
    INSERT INTO public.customer_addresses(id,customer_id,label,address_line,city,state) VALUES ('${id.address}','${id.customer}','North shed','1 Test Road','Testville','IA');
    INSERT INTO public.products(id,product_name,product_form,inventory_unit,unit_size) VALUES ('${id.product}','${productName}','liquid','Gal','Gal');
    INSERT INTO public.orders(id,order_number,customer_id,order_date,status,booking_draw,salesman_id) VALUES ('${id.order}','${number}-ORDER','${id.customer}',CURRENT_DATE,'confirmed',false,'${actor}');
    INSERT INTO public.order_items(id,order_id,product_id,product_name,unit_size,price_per_unit,total_units_needed,quantity_remaining,total_price) VALUES ('${id.orderLine}','${id.order}','${id.product}','${productName}','Gal',2,20,20,40);
    INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,created_by,status,scheduled_date,scheduled_time,delivery_window_start,delivery_window_end,delivery_address_id,delivery_notes,priority)
      VALUES ('${id.delivery}','${number}','${id.order}','${id.customer}','${actor}','scheduled',CURRENT_DATE,'07:00','08:00','10:00','${id.address}','gate code 1','normal');
    INSERT INTO public.delivery_items(id,delivery_id,order_item_id,product_id,quantity,unit_size,tote_number,notes) VALUES ('${id.line}','${id.delivery}','${id.orderLine}','${id.product}',4,'Gal','T-9001','rinse first');
    COMMIT;`);
  const line = () => localSql(`SELECT id || '|' || trim_scale(quantity) || '|' || coalesce(tote_number,'-') || '|' || coalesce(notes,'-') FROM public.delivery_items WHERE delivery_id = '${id.delivery}'`);
  const stop = () => localSql(`SELECT coalesce(delivery_address_id::text,'-') || '|' || coalesce(scheduled_time,'-') || '|' || coalesce(delivery_window_start,'-') || '|' || coalesce(delivery_window_end,'-') || '|' || coalesce(delivery_notes,'-') FROM public.deliveries WHERE id = '${id.delivery}'`);
  const openEdit = async (p: Page) => {
    await p.goto(`/deliveries/${id.delivery}`);
    await expect(p.getByText('T-9001').first()).toBeVisible();
    await p.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(p.getByRole('button', { name: 'Save Changes' })).toBeVisible();
  };
  const save = (p: Page) => p.getByRole('button', { name: 'Save Changes' }).click();

  try {
    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    // 1. Only the notes change: the line is untouched, its id included.
    await openEdit(page);
    await page.getByLabel('Delivery Notes').fill('gate code 2');
    await save(page);
    await expect(page.getByText('Delivery updated', { exact: true })).toBeVisible();
    expect(line()).toBe(`${id.line}|4|T-9001|rinse first`);

    // 2. The quantity changes: the tote number and the line note stay.
    await openEdit(page);
    await page.getByRole('spinbutton').fill('6');
    await save(page);
    await expect(page.getByText('Delivery and items updated')).toBeVisible();
    expect(line()).toMatch(/\|6\|T-9001\|rinse first$/);

    // 3. A window needs both times or neither.
    await openEdit(page);
    await page.getByLabel('Delivery Window End').fill('');
    await save(page);
    await expect(page.getByText(/Set both delivery window times, or clear both/)).toBeVisible();

    // 4. "Use farm address" and the emptied fields are really empty after a reload.
    await page.getByLabel('Delivery Window Start').fill('');
    await page.getByLabel('Scheduled Time').fill('');
    await page.getByLabel('Delivery Notes').fill('');
    await page.locator('select').filter({ has: page.getByRole('option', { name: /Use farm address/ }) }).selectOption('');
    await save(page);
    await expect(page.getByRole('button', { name: 'Save Changes' })).toBeHidden();
    expect(stop()).toBe('-|-|-|-|-');
    await page.reload();
    await expect(page.getByText('T-9001').first()).toBeVisible();
    await expect(page.getByText('North shed')).toHaveCount(0);
    await expect(page.getByText('gate code 2')).toHaveCount(0);

    // 5. An older tab: another tab saves a new load first, so the older form is refused and shows the current load.
    await openEdit(page);
    const other = await context.newPage();
    await openEdit(other);
    await other.getByRole('spinbutton').fill('3');
    await save(other);
    await expect(other.getByText('Delivery and items updated')).toBeVisible();
    await page.getByRole('spinbutton').fill('9');
    await save(page);
    await expect(page.getByText(/Your latest changes were not saved\. This delivery changed after you opened this form/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('older-tab-refused.png'), fullPage: true });
    await expect(page.getByRole('button', { name: 'Save Changes' })).toBeHidden();
    expect(line()).toMatch(/\|3\|T-9001\|rinse first$/);
  } finally {
    // The local database volume persists, so remove this run's synthetic rows.
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.activity_feed WHERE customer_id = '${id.customer}' OR related_entity_id IN ('${id.delivery}','${id.order}');
      DELETE FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_items WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.deliveries WHERE id = '${id.delivery}';
      DELETE FROM public.order_items WHERE order_id = '${id.order}';
      DELETE FROM public.orders WHERE id = '${id.order}';
      DELETE FROM public.customer_addresses WHERE id = '${id.address}';
      DELETE FROM public.products WHERE id = '${id.product}';
      DELETE FROM public.customers WHERE id = '${id.customer}';
      COMMIT;`);
  }
});
