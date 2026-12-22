import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { API_URL, APP_URL, IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// #2929: the Quick Delivery line, total and confirmation show what create_quick_delivery saves.
// Each case is a list of [tier price, quantity] lines, sent through the real screen to the real function.
const cases: [string, string][][] = [
  [['5.50', '1.13']], // the reported pair: exact 621.5 cents
  [['5.50', '1.63']], // exact 896.5
  [['25.75', '1.14']], // exact 2935.5
  [['1234.50', '2.01']], // exact 248134.5
  [['123.50', '1024.09']], // exact 12647511.5
  [['5.50', '1.1299']], // just under the half cent
  [['10.00', '2.5']],
  [['0.01', '1.5']],
  [['3.33', '1.333333']],
  [['1234.50', '100000.13']], // large, exact half cent
  [['5.50', '1.13'], ['25.75', '1.14'], ['3.33', '1.333333']], // rounded per line, then added
];

const cents = (text: string | null) => Number((text ?? '').replace(/[^0-9]/g, ''));

test('Quick Delivery previews the exact amount the database saves', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  expect(IS_SCREEN_WALK, 'Run only in a checkout-owned screen-walk lane').toBe(true);
  expect(baseURL).toBe(APP_URL);
  const customer = randomUUID();
  const suffix = customer.slice(0, 8);
  const farm = `Invented Quick 2929 Farm ${suffix}`;
  const products = cases.flatMap((lines, c) => lines.map(([price], l) => ({ id: randomUUID(), name: `Invented 2929 ${suffix} C${c}L${l}.`, price })));
  const productIds = products.map((p) => `'${p.id}'`).join(',');
  const table: Record<string, unknown>[] = [];

  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id,farm_name,credit_limit_cents,assigned_tier) VALUES ('${customer}','${farm}',0,1);
      INSERT INTO public.products (id,product_name,product_form,inventory_unit,unit_size,rate_unit,container_unit,
        current_cost,tier1_price,tier2_price,tier3_price,is_active)
      VALUES ${products.map((p) => `('${p.id}','${p.name}','liquid','Gal','Gal','Gal','Gal',0.01,${p.price},${p.price},${p.price},true)`).join(',')};
      COMMIT;`);

    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    for (const [c, lines] of cases.entries()) {
      await page.goto('/deliveries');
      await page.getByRole('button', { name: /quick delivery/i }).first().click();
      await page.getByPlaceholder(/search by farm name/i).fill(farm);
      await page.getByRole('dialog').locator('button', { hasText: farm }).click();
      const preview: number[] = [];
      for (const [l, [, qty]] of lines.entries()) {
        const name = `Invented 2929 ${suffix} C${c}L${l}.`;
        await page.getByRole('button', { name: /add product/i }).click();
        await page.getByPlaceholder('Search products...').fill(name);
        await page.getByRole('button', { name: new RegExp(name) }).click();
        const row = page.getByRole('row').filter({ hasText: name });
        await row.getByRole('spinbutton').fill(qty);
        preview.push(cents(await row.getByRole('cell').nth(4).textContent()));
      }
      const total = cents(await page.getByRole('row').filter({ hasText: 'Total:' }).getByRole('cell').nth(1).textContent());
      await page.getByRole('button', { name: /create quick delivery/i }).click();
      const confirmation = page.getByText(/Create delivery for/);
      const confirmed = cents((await confirmation.textContent())!.match(/totaling (\$[\d,.]+\d)/)![1]);
      const reply = page.waitForResponse((r) => r.url().startsWith(API_URL) && r.url().endsWith('/rpc/create_quick_delivery'));
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      const response = await reply;
      expect(response.ok(), await response.text()).toBe(true);
      const { order_id, invoice_id } = await response.json() as { order_id: string; invoice_id: string };

      const saved = JSON.parse(localSql(`SELECT jsonb_build_object(
        'lines', (SELECT jsonb_agg(extended_cents ORDER BY sort_order) FROM public.invoice_items WHERE invoice_id='${invoice_id}'),
        'invoice', (SELECT total_amount_cents FROM public.invoices WHERE id='${invoice_id}'),
        'order', (SELECT (total_price*100)::bigint FROM public.orders WHERE id='${order_id}'))`));
      table.push({ lines, preview, total, confirmed, saved });
      expect.soft(preview, `line amounts for ${JSON.stringify(lines)}`).toEqual(saved.lines);
      expect.soft([total, confirmed], `totals for ${JSON.stringify(lines)}`).toEqual([saved.invoice, saved.order]);
    }
  } finally {
    writeFileSync(test.info().outputPath('preview-vs-saved.txt'), table.map((r) => JSON.stringify(r)).join('\n'));
    const orders = `SELECT id FROM public.orders WHERE customer_id='${customer}'`;
    const deliveries = `SELECT id FROM public.deliveries WHERE customer_id='${customer}'`;
    const invoices = `SELECT id FROM public.invoices WHERE customer_id='${customer}'`;
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.notifications WHERE related_entity_id IN (${orders} UNION ${deliveries} UNION ${invoices});
      DELETE FROM public.financial_audit_log WHERE entity_id IN (${orders} UNION ${deliveries} UNION ${invoices});
      DELETE FROM public.idempotency_keys WHERE operation='create_quick_delivery' AND result->>'order_id' IN (SELECT id::text FROM public.orders WHERE customer_id='${customer}');
      DELETE FROM public.activity_feed WHERE customer_id='${customer}';
      DELETE FROM public.commissions WHERE customer_id='${customer}';
      DELETE FROM public.inventory_transactions WHERE product_id IN (${productIds});
      DELETE FROM public.inventory WHERE product_id IN (${productIds});
      DELETE FROM public.invoice_items WHERE invoice_id IN (${invoices});
      DELETE FROM public.invoices WHERE customer_id='${customer}';
      DELETE FROM public.delivery_items WHERE delivery_id IN (${deliveries});
      DELETE FROM public.deliveries WHERE customer_id='${customer}';
      DELETE FROM public.order_items WHERE order_id IN (${orders});
      DELETE FROM public.orders WHERE customer_id='${customer}';
      DELETE FROM public.customers WHERE id='${customer}';
      DELETE FROM public.products WHERE id IN (${productIds});
      COMMIT;`);
  }
});
