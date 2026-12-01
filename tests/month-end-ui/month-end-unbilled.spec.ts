import { expect, test, type Page } from '@playwright/test';
import { releaseNotes } from '../../src/releaseNotes';

// M7 gap 21: the real Month-End screen in a real browser at the six widths of the approved mockup
// (vault Plans/m7-mockup). Every API request is answered by the fixture below with invented data.
const API = 'http://127.0.0.1:54341';
const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
const SHOTS = 'output/playwright/month-end-results';

function encoded(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access_token = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: ACTOR_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600 })}.isolated`;
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'isolated-refresh', user: { id: ACTOR_ID, aud: 'authenticated', role: 'authenticated', email: 'month-end@example.invalid', email_confirmed_at: '2026-11-01T00:00:00Z', confirmed_at: '2026-11-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' } };
}
const profile = { id: ACTOR_ID, email: 'month-end@example.invalid', full_name: 'Month-End Proof Admin', role: 'admin', is_active: true, denied_pages: [] };
// The mockup's figures (synthetic).
const summary = {
  invoices: { posted_count: 38, total_amount_cents: 8421540, total_cost_cents: 6190211, draft_count: 0, voided_count: 1 },
  payments: { count: 21, total_cents: 5743000 },
  orders: { count: 44, total_cents: 9188000 },
  deliveries: { count: 41, completed_count: 41 },
  applications: { count: 6, total_acres: 1240 },
  commissions: { earned_cents: 128450, paid_count: 0, basis: 'billed_share' },
  ar_balance_cents: 2678540,
  review_token: 'proof-token',
};
const unbilled = {
  deliveries: [
    { delivery_id: 'd1', delivery_number: 'D-10482', farm_name: 'Synthetic Farm A', completed_on: '2026-10-14', delivered_qty: 10, unbilled_qty: 10, unit: 'Gal', unbilled_cents: 124000, nothing_billed: true },
    { delivery_id: 'd2', delivery_number: 'D-10497', farm_name: 'Synthetic Farm Brookside Partners', completed_on: '2026-10-20', delivered_qty: 10, unbilled_qty: 4, unit: 'Gal', unbilled_cents: 16000, nothing_billed: false },
    { delivery_id: 'd3', delivery_number: 'D-10511', farm_name: 'Synthetic Farm C', completed_on: '2026-10-29', delivered_qty: 5, unbilled_qty: 5, unit: 'Gal', unbilled_cents: 38000, nothing_billed: true },
  ],
  rush_orders: [
    { order_id: 'o1', order_number: 'ORD-2291', farm_name: 'Synthetic Farm D', order_date: '2026-10-09' },
    { order_id: 'o2', order_number: 'ORD-2307', farm_name: 'Synthetic Farm E', order_date: '2026-10-23' },
  ],
};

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
    if (url.pathname === '/auth/v1/token') return json(session());
    if (url.pathname === '/auth/v1/user') return json(session().user);
    if (url.pathname === '/rest/v1/profiles') return json(wantsOne ? profile : [profile]);
    if (url.pathname.endsWith('/rpc/get_monthly_summary')) return json(summary);
    if (url.pathname.endsWith('/rpc/get_month_end_unbilled')) return json(unbilled);
    if (url.pathname.endsWith('/rpc/get_prepay_balance_check')) {
      return json(Array.from({ length: 12 }, (_, i) => ({ customer_id: `c${i}`, farm_name: `Synthetic ${i}`, stored_cents: 0, credits_cents: 0, expected_cents: 0, difference_cents: 0, ok: true })));
    }
    return json(wantsOne ? null : []);
  });
  return pageErrors;
}

async function openOctober(page: Page) {
  // The release-notes pop-up shows once per version per user; it is not part of this screen, so mark it seen.
  await page.addInitScript(([key, version]) => localStorage.setItem(key, version), [`crx.whatsNew.seen.${ACTOR_ID}`, releaseNotes.version]);
  await page.goto('/');
  await page.getByLabel('Email').fill('month-end@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('isolated-proof-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/month-end');
  await page.getByLabel('Month to review').selectOption('9');
  await page.getByLabel('Year to review').selectOption('2026');
  await expect(page.getByText('3 October deliveries not fully billed')).toBeVisible();
}

for (const [name, width, height] of [['desktop-1440', 1440, 900], ['ipad-1180', 1180, 820], ['ipad-820', 820, 1180], ['phone-430', 430, 932], ['phone-390', 390, 844], ['phone-360', 360, 780]] as const) {
  test(`Month-End lists unbilled October work for review (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const pageErrors = await isolate(page);
    await openOctober(page);
    await expect(page.getByText('Needs review (3)')).toBeVisible();
    await expect(page.getByRole('link', { name: /Delivery D-10497, Synthetic Farm Brookside Partners, Oct 20, 4 of 10 gal not billed, \$160\.00/ })).toBeVisible();
    await expect(page.getByText('Current AR (today)')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const header = page.getByRole('button', { name: 'Roll the Month', exact: true });
    const foot = page.getByRole('button', { name: 'Roll the Month: close October 2026' });
    await expect(header).toBeDisabled();
    await expect(foot).toBeDisabled();
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
    // Tick all three reviews: the rows stay put and both close buttons turn on.
    for (const box of await page.getByRole('checkbox', { name: /I have reviewed/ }).all()) await box.check();
    await expect(header).toBeEnabled();
    await expect(foot).toBeEnabled();
    await expect(page.getByText('Needs review (3)')).toBeVisible();
    await expect(page.getByText('3 deliveries ($1,780.00) and 2 rush orders stay unbilled.')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/${name}-reviewed.png`, fullPage: true });
    expect(pageErrors).toEqual([]);
  });
}
