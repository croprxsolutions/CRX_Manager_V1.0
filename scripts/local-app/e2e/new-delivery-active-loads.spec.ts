import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #4020: 10 ordered, 2 delivered, 4 on another load. New Delivery offers 4, the server accepts 4, then 0 is left.
test('New Delivery offers only what the order\'s other open loads leave', async ({ page }) => {
  const [customer, product, order, item, otherLoad] = Array.from({ length: 5 }, randomUUID);
  const tag = order.slice(0, 8);
  const productName = `Invented Active Load Product ${tag}`;
  const line = (p: Page) => p.locator('div.bg-gray-50').filter({ has: p.getByText(productName, { exact: true }) });

  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id,farm_name,assigned_tier) VALUES ('${customer}','Invented Active Load Farm ${tag}',1);
      INSERT INTO public.products (id,product_name,product_form,unit_size,inventory_unit)
        VALUES ('${product}','${productName}','liquid','Gal','Gal');
      INSERT INTO public.orders (id,order_number,customer_id,status,booking_draw)
        VALUES ('${order}','INVENTED-ORDER-${tag}','${customer}','partially_fulfilled',false);
      INSERT INTO public.order_items (id,order_id,product_id,product_name,unit_size,total_units_needed,quantity_delivered,quantity_remaining,price_per_unit,cost_per_unit)
        VALUES ('${item}','${order}','${product}','${productName}','Gal',10,2,8,10,1);
      INSERT INTO public.deliveries (id,delivery_number,order_id,customer_id,status,scheduled_date,created_by)
        VALUES ('${otherLoad}','INVENTED-DEL-${tag}','${order}','${customer}','scheduled',current_date,
          (SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!}'));
      INSERT INTO public.delivery_items (delivery_id,order_item_id,product_id,quantity,unit_size)
        VALUES ('${otherLoad}','${item}','${product}',4,'Gal');
      COMMIT;`);

    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    await page.goto(`/deliveries/new?order=${order}`);
    const quantity = line(page).getByRole('spinbutton');
    await expect(quantity).toHaveValue('4');
    await expect(line(page)).toContainText('Remaining: 4 Gal (4 already on other open deliveries)');
    await quantity.fill('8');
    await expect(quantity).toHaveValue('4');
    await page.screenshot({ path: test.info().outputPath('four-left.png'), fullPage: true });

    const saved = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/create_delivery_with_items'));
    await page.getByRole('button', { name: 'Schedule Delivery', exact: true }).click();
    await page.getByRole('button', { name: 'Create Delivery', exact: true }).click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/i);
    expect(localSql(`SELECT sum(di.quantity) FROM public.delivery_items di JOIN public.deliveries d ON d.id = di.delivery_id
      WHERE d.order_id = '${order}' AND d.status = 'scheduled';`)).toBe('8');

    await page.goto(`/deliveries/new?order=${order}`);
    await expect(line(page).getByRole('spinbutton')).toHaveValue('0');
    await expect(line(page)).toContainText('Remaining: 0 Gal (8 already on other open deliveries)');
    await page.screenshot({ path: test.info().outputPath('none-left.png'), fullPage: true });
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.activity_feed WHERE customer_id = '${customer}';
      DELETE FROM public.idempotency_keys WHERE operation = 'create_delivery_with_items'
        AND result->>'delivery_id' IN (SELECT id::text FROM public.deliveries WHERE order_id = '${order}');
      DELETE FROM public.delivery_items WHERE delivery_id IN (SELECT id FROM public.deliveries WHERE order_id = '${order}');
      DELETE FROM public.deliveries WHERE order_id = '${order}';
      DELETE FROM public.order_items WHERE order_id = '${order}';
      DELETE FROM public.orders WHERE id = '${order}';
      DELETE FROM public.products WHERE id = '${product}';
      DELETE FROM public.customers WHERE id = '${customer}';
      COMMIT;`);
  }
});
