import { expect, test, type Locator, type Page } from '@playwright/test';

// #3874, #4055, #4048: the real screens in a real browser, with invented data and no reachable backend. A pasted
// "(100)" matters here because a number box drops the parentheses before React sees them; jsdom does not.
const API = 'http://127.0.0.1:54331';
const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '66666666-6666-4666-8666-666666666666';
const CREDIT_ID = '77777777-7777-4777-8777-777777777777';
const SHOTS = 'output/playwright/payment-entry-results';
const REFUSAL = 'Enter a positive amount, such as $125.00.';

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access_token = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: ACTOR_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600 })}.isolated`;
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'isolated-refresh', user: { id: ACTOR_ID, aud: 'authenticated', role: 'authenticated', email: 'signed-amounts@example.invalid', app_metadata: {}, user_metadata: {}, identities: [], created_at: '2026-11-01T00:00:00Z' } };
}
const customer = { id: CUSTOMER_ID, farm_name: 'Proof Farm', account_number: 'A-1', prepay_balance_cents: 50000, is_active: true, payment_terms: 'Net 30' };
const invoice = { id: INVOICE_ID, invoice_number: 'INV-PROOF', invoice_type: 'chemical_sale', status: 'posted', customer_id: CUSTOMER_ID, invoice_date: '2026-10-01', due_date: '2026-10-31', payment_terms: 'Net 30', total_amount_cents: 100000, paid_amount_cents: 0, balance_cents: 100000, discount_earned_cents: 0, created_at: '2026-10-01T00:00:00Z', customer };
const credit = { id: CREDIT_ID, customer_id: CUSTOMER_ID, reference_number: 'CHK-1', bucket_label: 'Seed', original_amount_cents: 50000, balance_cents: 50000, created_at: '2026-10-01T00:00:00Z' };
const tables: Record<string, unknown> = {
  profiles: { id: ACTOR_ID, email: 'signed-amounts@example.invalid', full_name: 'Proof Admin', role: 'admin', is_active: true, denied_pages: [] },
  customers: customer, invoices: invoice, invoices_postable: invoice, prepay_credits: credit,
};

async function open(page: Page, path: string) {
  const money: { name: string; body: Record<string, unknown> }[] = [];
  await page.routeWebSocket(`${API.replace('http', 'ws')}/realtime/v1/websocket**`, (socket) => socket.onMessage(() => undefined));
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const one = request.headers().accept?.includes('vnd.pgrst.object');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'content-range': '0-0/1' }, body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    if (url.pathname === '/auth/v1/token') return json(session());
    const rpc = url.pathname.split('/rpc/')[1];
    if (rpc && ['allocate_payment', 'apply_write_off', 'batch_apply_prepayments'].includes(rpc)) {
      money.push({ name: rpc, body: request.postDataJSON() });
      return json(rpc === 'apply_write_off' ? 'wo-1' : { success: true, allocation_set_id: 'set-1', total_allocated_cents: 1, prepay_created_cents: 0, invoices_paid: 0 });
    }
    const row = tables[url.pathname.slice('/rest/v1/'.length)];
    if (row) return json(one ? row : [row]);
    return json(one ? null : []);
  });
  await page.goto('/');
  await page.getByLabel('Email').fill('signed-amounts@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('isolated-proof-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/login/);
  const news = page.getByRole('button', { name: 'Got it' });
  await page.addLocatorHandler(news, () => news.click());
  await page.goto(path);
  return money;
}

async function paste(page: Page, box: Locator, text: string) {
  await box.fill('');
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await box.press('ControlOrMeta+v');
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'], actionTimeout: 10_000 });

for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'phone', width: 375, height: 812 }]) {
  test(`Record Payment refuses typed and pasted negatives, then records the corrected amount (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const money = await open(page, `/invoices/${INVOICE_ID}`);
    await page.getByRole('button', { name: /Record Payment/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Record Payment' });
    const amount = dialog.getByLabel('Amount ($)');
    for (const bad of ['-100', '−100', '(100)']) {
      await paste(page, amount, bad);
      await expect(amount).toHaveValue(bad);
      await dialog.getByRole('button', { name: /Record Payment/ }).click();
      await expect(page.getByText(REFUSAL).first()).toBeVisible();
    }
    expect(money).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/signed-payment-${viewport.name}.png` });

    await amount.fill('');
    await amount.pressSequentially('100.01');
    await dialog.getByRole('button', { name: /Record Payment/ }).click();
    await expect.poll(() => money.length).toBe(1);
    expect(money[0].body.p_total_cents).toBe(10001);
  });
}

test('Write Off refuses a pasted negative, then writes off the corrected amount', async ({ page }) => {
  const money = await open(page, `/invoices/${INVOICE_ID}`);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Write off/ }).click();
  const amount = page.getByLabel('Write-Off Amount ($)');
  await page.getByPlaceholder(/Uncollectible/).fill('Proof reason');
  await paste(page, amount, '(25)');
  await expect(amount).toHaveValue('(25)');
  await page.getByRole('button', { name: /Apply Write-Off/ }).click();
  await expect(page.getByText(REFUSAL)).toBeVisible();
  expect(money).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/signed-write-off.png` });

  await amount.fill('25');
  await page.getByRole('button', { name: /Apply Write-Off/ }).click();
  await expect.poll(() => money.length).toBe(1);
  expect(money[0].body.p_amount_cents).toBe(2500);
});

test('Stage Allocations refuses a negative row and an unfinished one, then stages the exact amount', async ({ page }) => {
  const money = await open(page, `/prepay?tab=workspace&customer=${CUSTOMER_ID}`);
  await page.getByRole('button', { name: /^Apply/ }).first().click();
  const amount = page.getByLabel('Amount for INV-PROOF');
  for (const bad of ['-25', '5-']) {
    await amount.fill('');
    await amount.pressSequentially(bad);
    await expect(amount).toHaveValue(bad);
    await page.getByRole('button', { name: /Stage Allocations/ }).click();
    await expect(page.getByText(`INV-PROOF: ${REFUSAL}`).first()).toBeVisible();
  }
  await page.screenshot({ path: `${SHOTS}/signed-stage-allocations.png` });
  await amount.fill('25.10');
  await page.getByRole('button', { name: /Stage Allocations/ }).click();
  await page.getByRole('button', { name: /Save Allocations/ }).click();
  await expect.poll(() => money.length).toBe(1);
  expect(money[0].body.p_allocations).toEqual([expect.objectContaining({ invoice_id: INVOICE_ID, amount_cents: 2510 })]);
});
