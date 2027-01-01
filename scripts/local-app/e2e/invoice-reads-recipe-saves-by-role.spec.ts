import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { API_URL, IS_SCREEN_WALK, STATE_FOLDER, assertLocalState } from '../target.mjs';
import { localSql } from './local-db';

// 20270505040000 and 20270505050000: a driver completes a delivery and opens it afterwards with no invoice amount in any reply,
// office screens show the invoice as before, and a sales rep still deletes their own recipe. Invented data, removed afterwards.
// 2 x $431.17 = $862.34, at a cost of $297.31 each.
const TOTAL = '86234', SHOWN = '$862.34';
type Role = 'TEST' | 'REP' | 'OFFICE' | 'DRIVER';
type Reply = { path: string; status: number; text: string };

async function signIn(browser: Browser, baseURL: string, role: Role) {
  const page = await (await browser.newContext({ baseURL })).newPage();
  const replies: Reply[] = [];
  const pending: Array<Promise<void>> = [];
  // Read here before the page gets it, so a navigation never discards a reply unscanned.
  await page.route(/\/rest\/v1\//, async (route) => {
    const { pathname } = new URL(route.request().url());
    const work = (async () => {
      const response = await route.fetch().catch(() => null);
      if (!response) { replies.push({ path: pathname, status: 599, text: 'no reply' }); await route.abort().catch(() => undefined); return; }
      const body = await response.body();
      replies.push({ path: pathname, status: response.status(), text: body.toString('utf8') });
      await route.fulfill({ response, body }).catch(() => undefined);
    })();
    pending.push(work);
    await work;
  });
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  const settle = async () => { await page.waitForLoadState('networkidle'); while (pending.length) await Promise.all(pending.splice(0)); };
  await settle();
  return { page, replies, settle };
}

async function sign(page: Page) {
  await page.getByLabel('Signed by (name)').fill('Invented Customer');
  const canvas = page.locator('canvas').first();
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.5);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) await page.mouse.move(box.x + box.width * (0.1 + i * 0.05), box.y + box.height * (i % 2 ? 0.2 : 0.8), { steps: 4 });
  await page.mouse.up();
}

async function removeSignatures(deliveryId: string) {
  const names = localSql(`SELECT name FROM storage.objects WHERE bucket_id = 'delivery-signatures' AND name LIKE 'signatures/${deliveryId}/%';`);
  if (!names) return;
  const state = Object.fromEntries(readFileSync(new URL('../' + STATE_FOLDER + '/local.env', import.meta.url), 'utf8').split(/\r?\n/)
    .filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  assertLocalState(state);
  const removed = await fetch(API_URL + '/storage/v1/object/delivery-signatures', { method: 'DELETE', body: JSON.stringify({ prefixes: names.split(/\r?\n/) }),
    headers: { Authorization: 'Bearer ' + state.LOCAL_SERVICE_KEY, apikey: state.LOCAL_SERVICE_KEY, 'Content-Type': 'application/json' } });
  expect(removed.ok).toBe(true);
}

test('a driver completes a delivery and sees no amount; office screens still show the invoice; a rep still deletes their recipe', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(240_000);
  const id = Object.fromEntries(['customer', 'product', 'order', 'orderLine', 'delivery', 'line', 'recipe', 'recipeLine'].map((name) => [name, randomUUID()]));
  const tag = id.delivery.slice(0, 6).toUpperCase();
  const farm = `Invented Role Farm ${tag}`, recipe = `Invented Role Recipe ${tag}`;
  const who = (role: Role) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const started = localSql('SELECT clock_timestamp();');
  const [admin, rep, driver] = [who('TEST'), who('REP'), who('DRIVER')];
  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${id.customer}', '${farm}', true);
      INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
        VALUES ('${id.product}', 'Invented Role Product ${tag}', 'IRR-${tag}', 'liquid', 'Gal', 'Gal', 297.31, 431.17, 431.17, 431.17, 1, true);
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES ('${id.product}', 'Main Warehouse', 20, 2, 'Gal');
      INSERT INTO public.orders (id, order_number, customer_id, status, salesman_id) VALUES ('${id.order}', 'IRR-${tag}', '${id.customer}', 'confirmed', '${rep}');
      INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit, total_price, profit, net_margin)
        VALUES ('${id.orderLine}', '${id.order}', '${id.product}', 'Invented Role Product ${tag}', 'Gal', 2, 0, 2, 431.17, 297.31, 862.34, 267.72, 31.05);
      INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver, status, scheduled_date)
        VALUES ('${id.delivery}', 'IRR-D-${tag}', '${id.order}', '${id.customer}', '${admin}', '${driver}', 'in_progress', (now() AT TIME ZONE 'America/Chicago')::date);
      INSERT INTO public.delivery_items (id, delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES ('${id.line}', '${id.delivery}', '${id.orderLine}', '${id.product}', 2, 0, 'Gal');
      INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES ('${id.recipe}', '${recipe}', 'generic', '${rep}');
      INSERT INTO public.blend_recipe_items (id, recipe_id, product_id, product_name, quantity, unit, sort_order) VALUES ('${id.recipeLine}', '${id.recipe}', '${id.product}', 'Invented Role Product ${tag}', 2, 'Gal', 0);
      COMMIT;`);

    const d = await signIn(browser, baseURL!, 'DRIVER');
    await d.page.goto(`/my-route/${id.delivery}`);
    await d.page.getByRole('button', { name: /All Full/ }).click({ timeout: 30_000 });
    await sign(d.page);
    await d.page.getByRole('button', { name: 'Continue to Review' }).click();
    await d.page.getByRole('button', { name: 'Complete Delivery' }).click();
    await expect(d.page.getByRole('button', { name: /Next Stop/i })).toBeVisible({ timeout: 30_000 });
    await d.settle();
    const number = localSql(`SELECT invoice_number || '|' || total_amount_cents || '|' || (salesman_id = '${rep}') FROM public.invoices WHERE delivery_id = '${id.delivery}';`).split('|');
    expect(number.slice(1)).toEqual([TOTAL, 'true']);
    // The done step names the invoice; the reply behind it holds no amount.
    await expect(d.page.getByText(new RegExp(number[0])).first()).toBeVisible();
    const done = d.replies.filter((r) => r.path.endsWith('/rpc/complete_delivery'));
    expect(done).toHaveLength(1);
    expect(done[0].text).toContain(number[0]);
    expect(done[0].text).not.toContain('total_cents');
    await d.page.screenshot({ path: test.info().outputPath('driver-done.png'), fullPage: true });

    await d.page.goto(`/deliveries/${id.delivery}`);
    await expect(d.page.getByRole('heading', { name: farm }).first()).toBeVisible();
    await d.settle();
    await d.page.screenshot({ path: test.info().outputPath('driver-delivery.png'), fullPage: true });
    expect(await d.page.locator('body').innerText()).not.toMatch(/\$\s?\d/);
    const invoiceReads = d.replies.filter((r) => /\/rest\/v1\/invoices$/.test(r.path));
    expect(invoiceReads.length).toBeGreaterThan(0);
    expect(invoiceReads.map((r) => `${r.status} ${r.text}`).filter((r) => r !== '200 []')).toEqual([]);
    expect(d.replies.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.path} ${r.text.slice(0, 160)}`)).toEqual([]);
    expect(d.replies.filter((r) => new RegExp(`(?<![\\d.])(862\\.34|431\\.17|297\\.31|594\\.62|267\\.72)(?!\\d)|(?<![\\w.])(${TOTAL}|43117|29731|59462|26772)\\b`).test(r.text)).map((r) => r.path)).toEqual([]);
    await d.page.context().close();

    for (const role of ['REP', 'OFFICE', 'TEST'] as const) {
      const s = await signIn(browser, baseURL!, role);
      await s.page.goto(`/deliveries/${id.delivery}`);
      await expect(s.page.getByText(number[0]).first()).toBeVisible({ timeout: 30_000 });
      await expect(s.page.getByText(SHOWN).first()).toBeVisible();
      await s.settle();
      await s.page.screenshot({ path: test.info().outputPath(`${role}-delivery.png`), fullPage: true });
      if (role === 'REP') {
        await s.page.goto('/recipes');
        const row = s.page.locator('tr', { hasText: recipe }).first();
        await expect(row).toBeVisible();
        await row.getByTitle('Delete').click();
        await s.page.getByRole('alertdialog').getByRole('button', { name: 'Delete Recipe' }).click();
        await expect.poll(() => localSql(`SELECT deleted_at IS NOT NULL FROM public.blend_recipes WHERE id = '${id.recipe}';`)).toBe('t');
        await s.settle();
      }
      expect(s.replies.filter((r) => r.status >= 400).map((r) => `${role} ${r.status} ${r.path} ${r.text.slice(0, 160)}`)).toEqual([]);
      await s.page.context().close();
    }
  } finally {
    // A failed file removal is reported only after the rows are gone.
    const signatureError = await removeSignatures(id.delivery).then(() => null, (error: unknown) => error);
    const invoices = `SELECT id FROM public.invoices WHERE delivery_id = '${id.delivery}'`;
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.notifications WHERE related_entity_id IN ('${id.delivery}', '${id.order}');
      DELETE FROM public.failed_notifications WHERE entity_id = '${id.delivery}';
      DELETE FROM public.activity_feed WHERE customer_id = '${id.customer}' OR related_entity_id IN ('${id.delivery}', '${id.order}', '${id.recipe}');
      DELETE FROM public.financial_audit_log WHERE entity_id IN ('${id.delivery}', '${id.order}') OR entity_id IN (${invoices});
      DELETE FROM public.invoice_items WHERE invoice_id IN (${invoices});
      DELETE FROM public.invoices WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_completion_notice_claims WHERE completion_seq IN (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}');
      DELETE FROM public.delivery_completion_notice_events WHERE completion_seq IN (SELECT seq FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}');
      DELETE FROM public.delivery_brand_events WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.idempotency_keys WHERE operation IN ('complete_delivery', 'notify_saved_delivery_completion') AND request_actor_id = '${driver}' AND created_at >= '${started}';
      DELETE FROM public.inventory_transactions WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_receipt_queue WHERE delivery_id = '${id.delivery}';
      DELETE FROM public.delivery_items WHERE delivery_id = '${id.delivery}'; DELETE FROM public.deliveries WHERE id = '${id.delivery}';
      DELETE FROM public.order_items WHERE order_id = '${id.order}'; DELETE FROM public.orders WHERE id = '${id.order}';
      DELETE FROM public.blend_recipe_items WHERE recipe_id = '${id.recipe}'; DELETE FROM public.blend_recipes WHERE id = '${id.recipe}';
      DELETE FROM public.inventory WHERE product_id = '${id.product}'; DELETE FROM public.products WHERE id = '${id.product}';
      DELETE FROM public.customers WHERE id = '${id.customer}'; COMMIT;`);
    expect.soft(signatureError, 'the signature file is removed').toBeNull();
  }
});
