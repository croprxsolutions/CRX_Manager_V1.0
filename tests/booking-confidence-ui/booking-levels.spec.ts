import { expect, test, type Page } from '@playwright/test';
import { releaseNotes } from '../../src/releaseNotes';

// Booking confidence switch-on: the real booking screen in a real browser at the six widths of the
// approved mockup v3 (vault Plans/booking-confidence-mockup). Every API request is answered by the
// fixture below with invented data. Run: npx playwright test -c playwright.booking-confidence.config.ts
const API = 'http://127.0.0.1:54342';
const ACTOR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const QUOTE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const SHOTS = 'output/playwright/booking-confidence-results';

function encoded(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access_token = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: ACTOR_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600 })}.isolated`;
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'isolated-refresh', user: { id: ACTOR_ID, aud: 'authenticated', role: 'authenticated', email: 'levels@example.invalid', email_confirmed_at: '2026-11-01T00:00:00Z', confirmed_at: '2026-11-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' } };
}
const profile = { id: ACTOR_ID, email: 'levels@example.invalid', full_name: 'Levels Proof Rep', role: 'sales_rep', is_active: true, denied_pages: [] };
const customer = { id: 'cust-1', farm_name: 'Synthetic North Farm', assigned_tier: 1, is_active: true, email: null };
const products = [
  { id: 'prod-1', product_name: 'Synthetic Burndown', is_active: true, current_cost: 6, tier1_price: 9, unit_size: 'gal', inventory_unit: 'Gal', product_form: 'liquid' },
  { id: 'prod-2', product_name: 'Synthetic Residual', is_active: true, current_cost: 10, tier1_price: 15, unit_size: 'gal', inventory_unit: 'Gal', product_form: 'liquid' },
];
const quote = { id: QUOTE_ID, quote_number: 'Q-LEVELS-1', customer_id: customer.id, customer, created_by: ACTOR_ID, salesman_id: ACTOR_ID, tier: 1, valid_days: 30, header_notes: '', footer_notes: '', status: 'revised', is_planned: true, commission_split: { splits: [] }, row_version: 7, created_at: new Date().toISOString(), expires_at: '2027-09-15', total_price: 8325 };
const sections = [
  { id: 'sec-1', quote_id: QUOTE_ID, section_name: 'North 80 burndown', sort_order: 0, section_notes: null, section_header_notes: null, needed_by_date: '2027-04-01', field_id: null, timing: 'pre_plant', confidence: 'firm', confidence_set_at_switch_on: true },
  { id: 'sec-2', quote_id: QUOTE_ID, section_name: 'South 40 in-season', sort_order: 1, section_notes: null, section_header_notes: null, needed_by_date: '2027-06-10', field_id: null, timing: 'in_season', confidence: 'maybe', confidence_set_at_switch_on: false },
  { id: 'sec-3', quote_id: QUOTE_ID, section_name: 'Home place late summer', sort_order: 2, section_notes: null, section_header_notes: null, needed_by_date: null, field_id: null, timing: 'late_summer', confidence: null, confidence_set_at_switch_on: false },
];
const item = (id: string, section: string, product: (typeof products)[number], qty: number, sort = 0) => ({
  id, quote_id: QUOTE_ID, section_id: section, product_id: product.id, product, sort_order: sort, calc_mode: 'units_direct', total_units_needed: qty,
  price_per_unit: product.tier1_price, price_override: null, current_cost: product.current_cost, suggested_rate: null, actual_rate: null, rate_unit: null,
  oz_per_acre: null, price_per_acre: null, acres: null, unit_size: 'gal', profit: (product.tier1_price - product.current_cost) * qty,
  total_price: product.tier1_price * qty, net_margin: 33, notes: null, price_unit: null });
const items = [item('it-1', 'sec-1', products[0], 400), item('it-2', 'sec-1', products[1], 80, 1), item('it-3', 'sec-2', products[1], 60), item('it-4', 'sec-3', products[0], 50)];
const holds = [
  { product_id: 'prod-1', quantity: 400, expires_at: '2027-04-15' },
  { product_id: 'prod-2', quantity: 80, expires_at: '2027-04-15' },
];

async function isolate(page: Page) {
  const pageErrors: string[] = [];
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
    if (table === 'profiles') return json(wantsOne ? profile : [profile]);
    if (table === 'quotes') return json(wantsOne ? quote : [quote]);
    if (table === 'quote_sections') return json(sections);
    if (table === 'quote_items') return json(items);
    if (table === 'customers') return json(wantsOne ? customer : [customer]);
    if (table === 'products') return json(products);
    if (table === 'inventory_holds') return json(holds);
    return json(wantsOne ? null : []);
  });
  return pageErrors;
}

async function openBooking(page: Page) {
  await page.addInitScript(([key, version]) => localStorage.setItem(key, version), [`crx.whatsNew.seen.${ACTOR_ID}`, releaseNotes.version]);
  await page.goto('/');
  await page.getByLabel('Email').fill('levels@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('isolated-proof-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/quotes/${QUOTE_ID}`);
  await expect(page.getByRole('radio', { name: 'Firm' }).first()).toBeChecked();
}

for (const [name, width, height] of [['desktop-1440', 1440, 900], ['ipad-1180', 1180, 820], ['ipad-820', 820, 1180], ['phone-430', 430, 932], ['phone-390', 390, 844], ['phone-360', 360, 780]] as const) {
  test(`booking sections show Firm / Maybe / Just quoting (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const pageErrors = await isolate(page);
    await openBooking(page);
    const groups = page.getByRole('radiogroup', { name: 'Confidence' });
    await expect(groups).toHaveCount(3);
    await expect(page.getByRole('radio', { name: 'Likely' })).toHaveCount(0);
    await expect(groups.nth(1).getByRole('radio', { name: 'Maybe' })).toBeChecked();
    await expect(groups.nth(2).getByRole('radio', { name: 'Just quoting' })).toBeChecked();
    await expect(page.getByText('Set at switch-on.')).toBeVisible();
    await expect(page.getByText('Held for this booking: 400 Gal')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const group of await groups.all()) {
      const box = (await group.boundingBox())!;
      // Capped like the mockup (about 360px) beside the other fields; full width on a phone.
      if (width >= 640) expect(box.width).toBeLessThanOrEqual(361);
      for (const option of await group.locator('label').all()) {
        const optionBox = (await option.boundingBox())!;
        expect(optionBox.height).toBeGreaterThanOrEqual(width < 768 ? 44 : 40);
        // One line: a label that wrapped would be taller than its control.
        expect(await option.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
    // Mark reviewed hides the tag; the level stays Firm.
    await page.getByRole('button', { name: /Mark reviewed/ }).click();
    await expect(page.getByText('Set at switch-on.')).toHaveCount(0);
    await expect(groups.first().getByRole('radio', { name: 'Firm' })).toBeChecked();
    expect(pageErrors).toEqual([]);
  });
}
