import { expect, test, type Page } from '@playwright/test';
import { releaseNotes } from '../../src/releaseNotes';

// Order rep screens (week 4 item 5, design approved 18 Nov) on #2771's set_order_salesman: New Order's Sales rep and
// the sale page's rep line + Change dialog, in a real browser at the six widths. Every API request is answered by the
// fixture below with invented data. Run: npx playwright test -c playwright.order-rep.config.ts
const API = 'http://127.0.0.1:54343';
const ADMIN_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const ORDER_ID = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const SHOTS = 'output/playwright/order-rep-shots';

function encoded(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access_token = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: ADMIN_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600 })}.isolated`;
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'isolated-refresh', user: { id: ADMIN_ID, aud: 'authenticated', role: 'authenticated', email: 'rep-admin@example.invalid', email_confirmed_at: '2026-11-01T00:00:00Z', confirmed_at: '2026-11-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' } };
}
const profile = { id: ADMIN_ID, email: 'rep-admin@example.invalid', full_name: 'Synthetic Office Admin', role: 'admin', is_active: true, denied_pages: [] };
const reps = [{ id: 'rep-1', full_name: 'Synthetic Rep Northfield' }, { id: 'rep-2', full_name: 'Synthetic Rep Two' }];
const customer = { id: 'cust-1', farm_name: 'Synthetic Prairie Wind Farms', account_number: 'SYN-1', city: 'Testville', state: 'IA', is_active: true, assigned_tier: 1, assigned_sales_rep: 'rep-1', email: null };
const order = { id: ORDER_ID, order_number: 'ORD-SYN-0042', quote_id: null, customer_id: customer.id, status: 'confirmed', commission_split: null, total_price: 1250, order_date: '2026-11-20', notes: '', created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', season: 2027, salesman_id: 'rep-1', deleted_at: null, order_name: 'North 80 burndown', customer_po_number: '4471-B', is_planned: false, program_notes: null, booking_draw: false, pricing_status: null, needs_split_billing: false, row_version: 7, sales_tax: false };
const NEW_ID = 'cccccccc-cccc-4ccc-8ccc-000000000099';
const product = { id: 'prod-1', product_name: 'Synthetic Burndown', is_active: true, tier1_price: 0, unit_size: 'gal', inventory_unit: 'Gal', product_form: 'liquid' };
const draft = { id: 'inv-1', invoice_number: 'CS-SYN-0001', order_id: ORDER_ID, customer_id: customer.id, invoice_type: 'chemical_sale', status: 'draft', invoice_date: '2026-11-21', due_date: null, total_amount_cents: 125000, balance_cents: 125000, paid_amount_cents: 0, deleted_at: null };

async function isolate(page: Page, opts: { invoices?: unknown[] } = {}) {
  // Each test starts from the same sale (Sol r1 LOW: no state carried between tests).
  Object.assign(order, { salesman_id: 'rep-1', row_version: 7 });
  const pageErrors: string[] = [];
  const repCalls: Record<string, unknown>[] = [];
  // New Order's create requests: the rep goes in the create itself (20270416020000).
  const createCalls: Record<string, unknown>[] = [];
  let newSaleRep: string | null = null;
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.routeWebSocket(`${API.replace('http', 'ws')}/realtime/v1/websocket**`, (socket) => socket.onMessage(() => undefined));
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const wantsOne = request.headers().accept?.includes('vnd.pgrst.object');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/1' }, body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    const table = url.pathname.replace('/rest/v1/', '');
    if (url.pathname === '/auth/v1/token') return json(session());
    if (url.pathname === '/auth/v1/user') return json(session().user);
    // New Order's direct save goes through the credit-notice wrapper since #2790; each call records its endpoint.
    if (table === 'rpc/create_direct_order' || table === 'rpc/create_direct_order_with_credit_notice' || table === 'rpc/create_rush_order') {
      const body = request.postDataJSON() as Record<string, unknown>;
      createCalls.push({ ...body, endpoint: table });
      newSaleRep = (body.p_salesman_id as string | undefined) ?? null;
      return json({ order_id: NEW_ID, order_number: 'ORD-SYN-NEW', warnings: [] });
    }
    if (table === 'rpc/get_admin_cost_fields') return json({});
    if (table === 'rpc/check_customer_credit_limit') return json({ exceeded: false });
    if (table === 'products') return json([product]);
    if (table === 'orders' && url.search.includes(NEW_ID)) {
      const sale = { ...order, id: NEW_ID, salesman_id: newSaleRep, row_version: 2 };
      return json(wantsOne ? sale : [sale]);
    }
    if (table === 'rpc/set_order_salesman') {
      const body = request.postDataJSON() as Record<string, unknown>;
      repCalls.push(body);
      if (body.p_order_id === NEW_ID) return json({ order_id: NEW_ID, salesman_id: body.p_salesman_id, changed: true, row_version: 2 });
      order.salesman_id = body.p_salesman_id as string;
      order.row_version += 1;
      return json({ order_id: ORDER_ID, salesman_id: body.p_salesman_id, changed: true, row_version: order.row_version });
    }
    if (table === 'profiles') return json(wantsOne ? profile : [profile]);
    if (table === 'profile_public_view') return json(reps);
    if (table === 'customers') return json(wantsOne ? customer : [customer]);
    if (table === 'orders') return json(wantsOne ? order : [order]);
    if (table === 'invoices' || table === 'invoices_postable') return json(opts.invoices ?? []);
    if (table === 'app_settings') return json(wantsOne ? { setting_value: '6.25' } : []);
    return json(wantsOne ? null : []);
  });
  return { pageErrors, repCalls, createCalls };
}

async function signIn(page: Page) {
  await page.addInitScript(([key, version]) => localStorage.setItem(key, version), [`crx.whatsNew.seen.${ADMIN_ID}`, releaseNotes.version]);
  await page.goto('/');
  await page.getByLabel('Email').fill('rep-admin@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('isolated-proof-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/login/);
}

const noSideways = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [name, width, height] of [['desktop-1440', 1440, 900], ['ipad-1180', 1180, 820], ['ipad-820', 820, 1180], ['phone-430', 430, 932], ['phone-390', 390, 844], ['phone-360', 360, 780]] as const) {
  test(`New Order: an admin's Sales rep starts with the customer's rep (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { pageErrors } = await isolate(page);
    await signIn(page);
    await page.goto(`/orders/new?customer_id=${customer.id}`);
    const picker = page.getByRole('button', { name: /Sales rep/ });
    await expect(picker).toContainText('Synthetic Rep Northfield');
    await expect(page.getByText("From Synthetic Prairie Wind Farms's assigned rep.")).toBeVisible();
    const pickerBox = (await picker.boundingBox())!;
    expect(pickerBox.height).toBeGreaterThanOrEqual(width < 768 ? 44 : 40);
    if (width < 768) {
      // One column on phones, right after Customer.
      const customerBox = (await page.locator('label[for="new-order-customer"]').boundingBox())!;
      expect(pickerBox.y).toBeGreaterThan(customerBox.y);
      expect(pickerBox.y - customerBox.y).toBeLessThan(140);
    }
    await noSideways(page, width);
    await page.screenshot({ path: `${SHOTS}/new-order-${name}.png`, fullPage: true });
    expect(pageErrors).toEqual([]);
  });

  test(`Sale page: an admin changes the rep with the loaded row_version (${name})`, async ({ page }) => {
    order.salesman_id = 'rep-1';
    order.row_version = 7;
    await page.setViewportSize({ width, height });
    const { pageErrors, repCalls } = await isolate(page);
    await signIn(page);
    await page.goto(`/orders/${ORDER_ID}`);
    await expect(page.getByText('Sales rep:', { exact: false }).first()).toContainText('Synthetic Rep Northfield');
    const change = page.getByRole('button', { name: 'Change', exact: true });
    if (width < 768) expect((await change.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noSideways(page, width);
    await page.screenshot({ path: `${SHOTS}/sale-${name}.png` });
    await change.click();
    const dialog = page.getByRole('alertdialog', { name: 'Change sales rep' });
    await expect(dialog).toContainText('Was Synthetic Rep Northfield.');
    await dialog.getByRole('button', { name: /Sales rep/ }).click();
    await page.getByRole('option', { name: 'Synthetic Rep Two' }).click();
    await noSideways(page, width);
    await page.screenshot({ path: `${SHOTS}/sale-dialog-${name}.png` });
    await dialog.getByRole('button', { name: 'Change rep' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Sales rep:', { exact: false }).first()).toContainText('Synthetic Rep Two');
    expect(repCalls).toEqual([expect.objectContaining({ p_order_id: ORDER_ID, p_salesman_id: 'rep-2', p_expected_row_version: 7 })]);
    expect(pageErrors).toEqual([]);
  });

  test(`Sale page: an open draft says to void it first (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { pageErrors, repCalls } = await isolate(page, { invoices: [draft] });
    await signIn(page);
    await page.goto(`/orders/${ORDER_ID}`);
    await page.getByRole('button', { name: 'Change', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Change sales rep' });
    await expect(dialog.getByRole('alert')).toHaveText("Void this sale's draft invoices first, then change the rep.");
    await expect(dialog.getByRole('button', { name: 'Change rep' })).toBeDisabled();
    await noSideways(page, width);
    await page.screenshot({ path: `${SHOTS}/sale-drafts-${name}.png` });
    expect(repCalls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

// The create paths send the picked rep in the create itself (direct and rush), with no second call, and the sale page
// shows it. A rep picked by hand survives a reload in the draft (Sol r2 MED 6).
const draftItem = { _key: 'k1', product_id: product.id, product_name: product.product_name, quantity: 2, price_per_unit: 0, price_override: null, unit_cost: 0, unit_size: 'gal', notes: null, profit: 0, net_margin: 0, total_price: 0 };
for (const [label, priceLater, saved, want, shown] of [
  ['direct, the customer\'s rep', false, {}, 'rep-1', 'Synthetic Rep Northfield'],
  ['rush, the customer\'s rep', true, {}, 'rep-1', 'Synthetic Rep Northfield'],
  ['direct, a hand pick restored from the draft', false, { salesRepId: 'rep-2', salesRepFilled: 'rep-1' }, 'rep-2', 'Synthetic Rep Two'],
] as const) {
  test(`New Order (${label}): Create Order saves the rep with the sale`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { pageErrors, repCalls, createCalls } = await isolate(page);
    await signIn(page);
    await page.evaluate((data) => localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data })),
      { customerId: customer.id, orderName: '', orderDate: '2026-12-01', customerPoNumber: '', notes: '', items: [draftItem], priceLater, ...saved });
    await page.goto('/orders/new');
    await expect(page.getByRole('button', { name: /Sales rep/ })).toContainText(shown);
    if (want === 'rep-2') await expect(page.getByText("Use the customer's rep, Synthetic Rep Northfield?")).toBeVisible();
    await page.getByRole('button', { name: 'Create Order' }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${NEW_ID}$`));
    const endpoint = priceLater ? 'rpc/create_rush_order' : 'rpc/create_direct_order_with_credit_notice';
    expect(createCalls).toEqual([expect.objectContaining({ endpoint, p_salesman_id: want })]);
    expect(repCalls).toEqual([]);
    await expect(page.getByText('Sales rep:', { exact: false }).first()).toContainText(shown);
    expect(pageErrors).toEqual([]);
  });
}
