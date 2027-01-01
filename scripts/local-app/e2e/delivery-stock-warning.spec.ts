import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// 2027 season simulation: a visible SKU found nothing in New Order, and New Delivery held an order's own
// reservation against its own load. Real screens, real queries, invented data, as an admin and as a sales rep.
const run = randomUUID().slice(0, 8);
const sku = `BULK-${run.toUpperCase()}`;
const customer = randomUUID();
// Each case: on hand, reserved, and what every order is owed. `legacy` = this order never recorded its reservation.
const cases = {
  own: { onHand: 114, reserved: 80, ours: 80, others: 0 },
  deficit: { onHand: 41.5, reserved: 45, ours: 45, others: 0 },
  shared: { onHand: 114, reserved: 130, ours: 80, others: 50 },
  legacy: { onHand: 90, reserved: 50, ours: 50, others: 50 },
};
type Case = keyof typeof cases;
const names = Object.keys(cases) as Case[];
const ids = Object.fromEntries(names.map((n) => [n, { product: randomUUID(), order: randomUUID(), other: randomUUID() }])) as Record<Case, { product: string; order: string; other: string }>;
const productName = (n: Case) => `Invented Stock ${n} ${run}`;

const signIn = async (page: Page, role: 'TEST' | 'REP') => {
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
};
const quantity = (page: Page) => page.getByRole('spinbutton').first();
async function openCase(page: Page, n: Case) {
  await page.goto(`/deliveries/new?order=${ids[n].order}`);
  await expect(quantity(page)).toHaveValue(String(cases[n].ours));
  await expect(page.getByText('Checking stock…')).toHaveCount(0);
  await expect(page.getByText(/Stock could not be checked/)).toHaveCount(0);
}
const figures = () => localSql(`SELECT string_agg(quantity_available::float8 || '/' || quantity_prebooked::float8, ',' ORDER BY product_id)
  FROM public.inventory WHERE product_id IN (${names.map((n) => `'${ids[n].product}'`).join(',')})`);

test.describe.serial('SKU search and the delivery stock warning', () => {
  test.beforeAll(() => {
    test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
    const order = (id: string, n: Case, owed: number, tag: string) => `
      INSERT INTO public.orders (id,order_number,customer_id,status,booking_draw,salesman_id) VALUES ('${id}','INV-${run}-${n}-${tag}','${customer}','confirmed',false,
        (SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!}'));
      INSERT INTO public.order_items (order_id,product_id,product_name,unit_size,total_units_needed,quantity_delivered,quantity_remaining,price_per_unit,cost_per_unit)
        VALUES ('${id}','${ids[n].product}','${productName(n)}','Gal',${owed},0,${owed},10,1);`;
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id,farm_name,assigned_tier,is_active) VALUES ('${customer}','Invented Stock Farm ${run}',1,true);
      ${names.map((n) => `
      INSERT INTO public.products (id,product_name,sku,product_form,unit_size,inventory_unit,is_active)
        VALUES ('${ids[n].product}','${productName(n)}','${n === 'own' ? sku : `JUG-${run}-${n}`}','liquid','Gal','Gal',true);
      INSERT INTO public.inventory (product_id,location,quantity_available,quantity_prebooked) VALUES ('${ids[n].product}','Main Warehouse',${cases[n].onHand},${cases[n].reserved});
      ${order(ids[n].order, n, cases[n].ours, 'A')}${cases[n].others ? order(ids[n].other, n, cases[n].others, 'B') : ''}`).join('')}
      COMMIT;`);
  });

  test.afterAll(() => {
    if (!IS_SCREEN_WALK) return;
    const orders = `SELECT id FROM public.orders WHERE customer_id = '${customer}'`;
    const products = names.map((n) => `'${ids[n].product}'`).join(',');
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.activity_feed WHERE customer_id = '${customer}';
      DELETE FROM public.idempotency_keys WHERE operation = 'create_delivery_with_items' AND result->>'delivery_id' IN (SELECT id::text FROM public.deliveries WHERE customer_id = '${customer}');
      DELETE FROM public.delivery_items WHERE delivery_id IN (SELECT id FROM public.deliveries WHERE customer_id = '${customer}');
      DELETE FROM public.deliveries WHERE customer_id = '${customer}';
      DELETE FROM public.order_items WHERE order_id IN (${orders});
      DELETE FROM public.orders WHERE customer_id = '${customer}';
      DELETE FROM public.inventory WHERE product_id IN (${products});
      DELETE FROM public.products WHERE id IN (${products});
      DELETE FROM public.customers WHERE id = '${customer}';
      COMMIT;`);
  });

  for (const role of ['TEST', 'REP'] as const) {
    const who = role === 'TEST' ? 'admin' : 'sales rep';
    test(`${who}: New Order finds a product by its SKU`, async ({ page }) => {
      await signIn(page, role);
      await page.goto(`/orders/new?customer_id=${customer}`);
      const search = page.getByPlaceholder('Search products...');
      await expect(async () => {
        await page.getByRole('button', { name: /select product/i }).click({ timeout: 2_000 });
        await expect(search).toBeVisible({ timeout: 1_000 });
      }).toPass();
      for (const typed of [sku, `  ${sku.toLowerCase()} `, productName('own')]) {
        await search.fill(typed);
        await expect(page.getByRole('button', { name: new RegExp(productName('own')) })).toHaveCount(1);
        await expect(page.getByRole('button', { name: new RegExp(productName('deficit')) })).toHaveCount(0);
      }
      await search.fill(sku);
      await page.screenshot({ path: test.info().outputPath(`sku-${role}.png`) });
      await page.getByRole('button', { name: new RegExp(productName('own')) }).click();
      await expect(page.getByRole('button', { name: new RegExp(productName('own')) })).toBeVisible();
    });

    test(`${who}: the stock warning counts other orders, not this one's own reservation`, async ({ page }) => {
      await signIn(page, role);
      await openCase(page, 'own');
      await quantity(page).fill('60');
      await expect(page.getByText('Low Inventory Warning')).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`own-${role}.png`), fullPage: true });

      await openCase(page, 'deficit');
      await expect(page.getByText(/this load is short 3\.5\. It needs 45, with 41\.5 available/)).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`deficit-${role}.png`), fullPage: true });
      await quantity(page).fill('40');
      await expect(page.getByText(/this load is covered, but the whole order is short 3\.5/)).toBeVisible();

      await openCase(page, 'shared');
      await expect(page.getByText(/this load is short 16\. It needs 80, with 64 available for this order: 114 on hand, 50 owed to other orders/)).toBeVisible();
      await openCase(page, 'legacy');
      await expect(page.getByText(/this load is short 10\. It needs 50, with 40 available/)).toBeVisible();
    });
  }

  test('a short load still schedules, stock does not move, and the next load counts it', async ({ page }) => {
    await signIn(page, 'TEST');
    const before = figures();
    await openCase(page, 'deficit');
    await quantity(page).fill('40');
    await page.getByRole('button', { name: 'Schedule Delivery', exact: true }).click();
    await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/i);
    expect(figures()).toBe(before);
    await page.goto(`/deliveries/new?order=${ids.deficit.order}`);
    await expect(quantity(page)).toHaveValue('5');
    await expect(page.getByText(/loads together are short 3\.5\. They need 45 \(5 on this load, 40 on other open loads\)/)).toBeVisible();
  });
});
