import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// Mason, 2026-12-22: a sales rep edits, takes or cancels a delivery only on their own order or one with no rep.
// Any rep may still move its date. Every save is checked in the database.
const run = randomUUID().slice(0, 8);
const id = { customer: randomUUID(), product: randomUUID() };
const stops = { own: randomUUID(), open: randomUUID(), other: randomUUID() };
type Stop = keyof typeof stops;
const orders = { own: randomUUID(), open: randomUUID(), other: randomUUID() };
const numberOf = (stop: Stop) => `SYN-REP-${run}-${stop}`;
const NOTE = /on another sales rep's order\. That rep or an admin can edit or cancel it\. You can still move its date/;
const sqlText = (value: string) => value.replaceAll("'", "''");
const saved = (stop: Stop, column: 'status' | 'delivery_notes' | 'scheduled_date') =>
  localSql(`SELECT ${column} FROM public.deliveries WHERE id = '${stops[stop]}'`);
const setRep = (stop: Stop, rep: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.orders SET salesman_id = '${rep}' WHERE id = '${orders[stop]}'; COMMIT;`);
let admin = '';
let rep = '';

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/login/);
}
const signInRep = (page: Page) => signIn(page, process.env.LOCAL_REP_EMAIL!, process.env.LOCAL_REP_PASSWORD!);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openStop(page: Page, stop: Stop) {
  await page.goto(`/deliveries/${stops[stop]}`);
  await expect(page.getByText(`${numberOf(stop)}-ORDER`).first()).toBeVisible();
}
async function expectChangeButtons(page: Page, count: 0 | 1) {
  for (const name of ['Edit', 'Take Delivery', 'Cancel']) await expect(button(page, name)).toHaveCount(count);
}
const pick = (page: Page, stop: Stop) => page.getByRole('checkbox', { name: `Select ${numberOf(stop)}` });
async function openList(page: Page) {
  await page.goto('/deliveries');
  await page.getByLabel('Search deliveries').fill(`SYN-REP-${run}`);
  await expect(pick(page, 'other')).toBeVisible();
}

test.describe.serial('Deliveries follow the order\'s sales rep', () => {
  test.beforeAll(() => {
    test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
    admin = localSql(`SELECT id FROM public.profiles WHERE email = '${sqlText(process.env.LOCAL_TEST_EMAIL!)}' AND role = 'admin'`);
    rep = localSql(`SELECT id FROM public.profiles WHERE email = '${sqlText(process.env.LOCAL_REP_EMAIL!)}' AND role = 'sales_rep'`);
    expect(admin).toMatch(/^[0-9a-f-]{36}$/);
    expect(rep).toMatch(/^[0-9a-f-]{36}$/);
    // The other order names the admin: to this rep, that is somebody else.
    const named: Record<Stop, string> = { own: `'${rep}'`, open: 'NULL', other: `'${admin}'` };
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers(id,farm_name,is_active) VALUES ('${id.customer}','Synthetic rep farm ${run}',true);
      INSERT INTO public.products(id,product_name,product_form,inventory_unit,unit_size) VALUES ('${id.product}','Synthetic rep product ${run}','liquid','Gal','Gal');
      ${(Object.keys(stops) as Stop[]).map((stop) => {
        const line = randomUUID();
        return `
      INSERT INTO public.orders(id,order_number,customer_id,order_date,status,booking_draw,salesman_id) VALUES ('${orders[stop]}','${numberOf(stop)}-ORDER','${id.customer}',CURRENT_DATE,'confirmed',false,${named[stop]});
      INSERT INTO public.order_items(id,order_id,product_id,product_name,unit_size,price_per_unit,total_units_needed,quantity_remaining,total_price) VALUES ('${line}','${orders[stop]}','${id.product}','Synthetic rep product ${run}','Gal',2,20,20,40);
      INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,created_by,status,scheduled_date,delivery_notes,priority) VALUES ('${stops[stop]}','${numberOf(stop)}','${orders[stop]}','${id.customer}','${admin}','scheduled',CURRENT_DATE,'note 1','normal');
      INSERT INTO public.delivery_items(id,delivery_id,order_item_id,product_id,quantity,unit_size) VALUES ('${randomUUID()}','${stops[stop]}','${line}','${id.product}',4,'Gal');`;
      }).join('')}
      COMMIT;`);
  });

  test.afterAll(() => {
    if (!IS_SCREEN_WALK || !rep) return;
    const inStops = `IN ('${Object.values(stops).join("','")}')`;
    const inOrders = `IN ('${Object.values(orders).join("','")}')`;
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.activity_feed WHERE customer_id = '${id.customer}' OR related_entity_id ${inStops} OR related_entity_id ${inOrders};
      DELETE FROM public.delivery_brand_events WHERE delivery_id ${inStops};
      DELETE FROM public.delivery_items WHERE delivery_id ${inStops};
      DELETE FROM public.deliveries WHERE id ${inStops};
      DELETE FROM public.order_items WHERE order_id ${inOrders};
      DELETE FROM public.orders WHERE id ${inOrders};
      DELETE FROM public.products WHERE id = '${id.product}';
      DELETE FROM public.customers WHERE id = '${id.customer}';
      COMMIT;`);
  });

  test('a rep edits their own and no-rep deliveries; another rep\'s shows who can change it, on a computer and a phone', async ({ page }) => {
    test.setTimeout(120_000);
    await signInRep(page);
    for (const stop of ['own', 'open'] as const) {
      await openStop(page, stop);
      await expectChangeButtons(page, 1);
      await expect(page.getByText(NOTE)).toHaveCount(0);
      await button(page, 'Edit').click();
      await page.getByLabel('Delivery Notes').fill('note 2');
      await button(page, 'Save Changes').click();
      await expect(page.getByText('Delivery updated', { exact: true })).toBeVisible();
      expect(saved(stop, 'delivery_notes')).toBe('note 2');
    }
    await openStop(page, 'other');
    await expect(page.getByText(NOTE)).toBeVisible();
    await expectChangeButtons(page, 0);
    await expect(page.getByRole('button', { name: /Start Delivery/ }).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('other-reps-delivery.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await openStop(page, 'other');
    await expect(page.getByText(NOTE)).toBeVisible();
    await expectChangeButtons(page, 0);
    await page.screenshot({ path: test.info().outputPath('other-reps-delivery-phone.png') });
  });

  test('a form opened before the order moved to another rep is refused and keeps what was typed', async ({ page }) => {
    test.setTimeout(120_000);
    await signInRep(page);
    await openStop(page, 'own');
    await button(page, 'Edit').click();
    await page.getByLabel('Delivery Notes').fill('typed before the change');
    setRep('own', admin);
    try {
      await button(page, 'Save Changes').click();
      await expect(page.getByText(/^Nothing was saved\. This delivery is on another sales rep's order/)).toBeVisible();
      await expect(page.getByLabel('Delivery Notes')).toHaveValue('typed before the change');
      expect(saved('own', 'delivery_notes')).toBe('note 2');
    } finally {
      setRep('own', rep);
    }
  });

  test('a rep moves another rep\'s date, but a bulk cancel that includes it cancels nothing and names it', async ({ page }) => {
    test.setTimeout(120_000);
    const later = localSql(`SELECT (CURRENT_DATE + 3)::text`);
    await signInRep(page);
    await openList(page);
    await pick(page, 'other').check();
    await button(page, 'Reschedule 1').click();
    await page.locator('input[type="date"]').last().fill(later);
    await button(page, 'Reschedule').click();
    await expect.poll(() => saved('other', 'scheduled_date')).toBe(later);

    await openList(page);
    await pick(page, 'own').check();
    await pick(page, 'other').check();
    await button(page, 'Cancel 2 Selected').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('customer asked');
    await dialog.getByRole('button', { name: /^Cancel (2 )?Deliver/i }).click();
    await expect(page.getByText(`Nothing was cancelled. On another sales rep's order: ${numberOf('other')}.`)).toBeVisible();
    await expect(dialog.getByRole('textbox')).toHaveValue('customer asked');
    await page.screenshot({ path: test.info().outputPath('bulk-cancel-refused.png') });
    expect(saved('own', 'status')).toBe('scheduled');
    expect(saved('other', 'status')).toBe('scheduled');
  });

  test('an admin still edits and cancels a delivery on any order', async ({ page }) => {
    test.setTimeout(120_000);
    setRep('other', rep);
    await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await openStop(page, 'other');
    await expectChangeButtons(page, 1);
    await button(page, 'Cancel').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('customer asked');
    await dialog.getByRole('button', { name: /^Cancel Delivery/i }).click();
    await expect.poll(() => saved('other', 'status')).toBe('cancelled');
  });
});
