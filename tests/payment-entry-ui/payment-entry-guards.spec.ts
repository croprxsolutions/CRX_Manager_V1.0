import { expect, test, type Page } from '@playwright/test';

// The real app in a real browser. The fake allocate_payment below keeps what each call saved and refuses as the
// database does: a reused retry key first, then a receipt with the same number and amount (Record Anyway sends back
// the refusal's token), then an out-of-date list of open invoices.
const API = 'http://127.0.0.1:54331';
const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '66666666-6666-4666-8666-666666666666';
const SHOTS = 'output/playwright/payment-entry-results';

function encoded(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function session() {
  const now = Math.floor(Date.now() / 1000);
  const access_token = `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: ACTOR_ID, role: 'authenticated', aud: 'authenticated', exp: now + 3600 })}.isolated`;
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'isolated-refresh', user: { id: ACTOR_ID, aud: 'authenticated', role: 'authenticated', email: 'payment-entry@example.invalid', email_confirmed_at: '2026-11-01T00:00:00Z', confirmed_at: '2026-11-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' } };
}
const profile = { id: ACTOR_ID, email: 'payment-entry@example.invalid', full_name: 'Payment Proof Admin', role: 'admin', is_active: true, denied_pages: [] };
const customer = { id: CUSTOMER_ID, farm_name: 'Proof Farm', account_number: 'A-1', prepay_balance_cents: 0, is_active: true, payment_terms: 'Net 30' };
const invoice = { id: INVOICE_ID, invoice_number: 'INV-PROOF', invoice_type: 'chemical_sale', status: 'posted', customer_id: CUSTOMER_ID, invoice_date: '2026-10-01', due_date: '2026-10-31', payment_terms: 'Net 30', total_amount_cents: 100000, paid_amount_cents: 0, balance_cents: 100000, created_at: '2026-10-01T00:00:00Z', customer };

interface PaymentRequest {
  p_customer_id: string;
  p_total_cents: number;
  p_payment_method: string;
  p_reference_number?: string;
  p_check_number?: string;
  p_payment_date?: string;
  p_notes?: string;
  p_allocations: { invoice_id: string; amount_cents: number }[];
  p_expected_open_invoices?: { invoice_id: string; balance_cents: number }[];
  p_performed_by: string;
  p_idempotency_key: string;
  p_confirm_duplicate_token?: string;
}
interface Saved { id: string; customer_id: string; total_payment_cents: number; payment_method: string; reference_number: string | null; check_number: string | null; payment_date: string }

const EARLIER: Saved = { id: '99999999-9999-4999-8999-999999999999', customer_id: CUSTOMER_ID, total_payment_cents: 100000, payment_method: 'check', reference_number: '1234', check_number: null, payment_date: '2026-10-05' };

const chicagoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const sameNumber = (value: string | null | undefined) => (value ?? '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

function fakeAllocatePayment(payments: Saved[], owed: typeof invoice) {
  const receipts = new Map<string, { asked: string; reply: unknown }>();
  const warnings = new Map<string, string>();
  const refuse = (message: string, details?: string) => ({ status: 400, body: { code: 'P0001', message, details: details ?? null, hint: null } });

  return (sent: PaymentRequest): { status: number; body: unknown } => {
    const { p_confirm_duplicate_token: token, p_expected_open_invoices: openInvoices, p_idempotency_key: key, ...request } = sent;
    const asked = JSON.stringify(request);
    const receipt = receipts.get(key);
    if (receipt) {
      return receipt.asked === asked ? { status: 200, body: receipt.reply }
        : refuse(`IDEMPOTENCY_ARGUMENT_MISMATCH: key ${key} was already used for different allocate_payment arguments`);
    }

    const day = sent.p_payment_date ?? chicagoToday();
    // These tests pay by check only, so the database's other rule (reference alone) is not imitated.
    const entries = [{ field: 'check_number', number: sent.p_check_number }, { field: 'reference', number: sent.p_reference_number }]
      .filter((entry) => sameNumber(entry.number) !== '');
    const matches = payments.flatMap((p) => {
      const numbers = [p.check_number, p.reference_number].map(sameNumber);
      const hit = entries.find((entry) => numbers.includes(sameNumber(entry.number)));
      if (!hit || p.customer_id !== sent.p_customer_id || p.total_payment_cents !== sent.p_total_cents || p.payment_method !== sent.p_payment_method) return [];
      return [{ id: p.id, kind: 'payment', payment_date: p.payment_date, total_cents: p.total_payment_cents, matched_number: sameNumber(hit.number), shown_number: p.check_number ?? p.reference_number, shown_differs: false }];
    });
    // The token confirms only the exact request and matches it was issued for.
    const warned = JSON.stringify([key, day, { ...request, p_payment_date: undefined }, openInvoices, matches]);
    if (matches.length > 0 && (!token || warnings.get(token) !== warned)) {
      const fresh = `token-${warnings.size + 1}`;
      warnings.set(fresh, warned);
      return refuse('DUPLICATE_CHECK_RECEIPT: this customer already has a receipt with the same check number and amount.', JSON.stringify({
        effective_payment_date: day, match_count: matches.length, matches, entered: entries, match_token: fresh,
      }));
    }

    const nowOpen = owed.balance_cents > 0 ? [{ invoice_id: owed.id, balance_cents: owed.balance_cents }] : [];
    if (openInvoices && JSON.stringify(openInvoices) !== JSON.stringify(nowOpen)) {
      return refuse('STALE_INVOICE_LIST: this customer\'s open invoices changed after the payment was allocated; nothing was saved');
    }

    const id = crypto.randomUUID();
    const allocated = sent.p_allocations.reduce((sum, a) => sum + a.amount_cents, 0);
    payments.push({ id, customer_id: sent.p_customer_id, total_payment_cents: sent.p_total_cents, payment_method: sent.p_payment_method, reference_number: sent.p_reference_number ?? null, check_number: sent.p_check_number ?? null, payment_date: day });
    owed.paid_amount_cents += allocated;
    owed.balance_cents -= allocated;
    if (owed.balance_cents === 0) owed.status = 'paid';
    const reply = { success: true, allocation_set_id: id, total_allocated_cents: allocated, prepay_created_cents: sent.p_total_cents - allocated, invoices_paid: sent.p_allocations.length };
    receipts.set(key, { asked, reply });
    return { status: 200, body: reply };
  };
}

async function isolate(page: Page) {
  let releaseSave = () => {};
  const saveReleased = new Promise<void>((release) => { releaseSave = release; });
  const owed = { ...invoice };
  const state = {
    payments: [] as Saved[],
    calls: [] as PaymentRequest[],
    loseNextResponse: false,
    holdNextSave: false,
    releaseSave,
    pageErrors: [] as string[],
  };
  const allocatePayment = fakeAllocatePayment(state.payments, owed);
  page.on('pageerror', (error) => state.pageErrors.push(error.message));
  await page.routeWebSocket(`${API.replace('http', 'ws')}/realtime/v1/websocket**`, (socket) => socket.onMessage(() => undefined));
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const wantsOne = request.headers().accept?.includes('vnd.pgrst.object');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/1' }, body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    if (url.pathname === '/auth/v1/token') return json(session());
    if (url.pathname === '/rest/v1/profiles') return json(profile);
    if (url.pathname === '/rest/v1/customers') return json(wantsOne ? customer : [customer]);
    if (['invoices', 'invoices_postable'].includes(url.pathname.slice('/rest/v1/'.length))) return json(wantsOne ? owed : owed.balance_cents > 0 ? [owed] : []);
    if (url.pathname.endsWith('/rpc/allocate_payment')) {
      const sent = request.postDataJSON() as PaymentRequest;
      state.calls.push(sent);
      if (state.holdNextSave) {
        state.holdNextSave = false;
        await saveReleased;
      }
      const { status, body } = allocatePayment(sent);
      if (state.loseNextResponse) { state.loseNextResponse = false; return route.abort('connectionreset'); }
      return json(body, status);
    }
    return json(wantsOne ? null : []);
  });
  return state;
}

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Email').fill('payment-entry@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('isolated-proof-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/login/);
  // The release notes open over the first page; close them whenever they get in the way.
  const news = page.getByRole('button', { name: 'Got it' });
  await page.addLocatorHandler(news, () => news.click());
}

const applyPayment = (page: Page) => page.getByRole('button', { name: 'Apply Payment' });
const duplicateWarning = (page: Page) => page.getByRole('alertdialog', { name: 'Possible Duplicate Payment' });

async function openPayments(page: Page) {
  await page.goto('/payments');
  await page.getByLabel('Customer', { exact: true }).fill('Proof');
  await page.getByRole('option', { name: /Proof Farm/ }).click();
}

async function enterCheck(page: Page, amount: string, checkNumber: string) {
  await page.getByLabel('Check Amount').fill(amount);
  await page.getByLabel('Check #').fill(checkNumber);
  await page.getByRole('button', { name: 'Auto-Allocate' }).click();
  await applyPayment(page).click();
}

// The first tap only arms the button, so a double tap cannot record a second payment.
async function recordAnyway(page: Page, state: { calls: PaymentRequest[] }) {
  await expect(duplicateWarning(page)).toBeVisible();
  const before = state.calls.length;
  await duplicateWarning(page).getByRole('button', { name: 'Record Anyway', exact: true }).click();
  const confirm = duplicateWarning(page).getByRole('button', { name: 'Confirm Record Anyway' });
  await expect(confirm).toBeVisible();
  expect(state.calls).toHaveLength(before);
  await confirm.click();
  await expect.poll(() => state.calls.length).toBe(before + 1);
  const [refused, resent] = state.calls.slice(-2);
  expect(resent.p_confirm_duplicate_token).toBeTruthy();
  expect(resent.p_idempotency_key).toBe(refused.p_idempotency_key);
}

async function openInvoice(page: Page) {
  await page.goto(`/invoices/${INVOICE_ID}`);
  const open = page.getByRole('button', { name: 'Record payment', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Record Payment' });
  await open.click();
  return { open, dialog, reference: dialog.getByLabel('Reference # (optional)'), record: dialog.getByRole('button', { name: 'Record Payment' }) };
}

for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'phone', width: 375, height: 812 }]) {
  test(`Payments page warns on a check already recorded (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const state = await isolate(page);
    await signIn(page);

    await openPayments(page);
    await enterCheck(page, '500.00', '1234');
    await page.getByRole('button', { name: 'Next Check (Same Customer)' }).click();
    expect(state.payments).toMatchObject([{ total_payment_cents: 50000, check_number: '1234', reference_number: null }]);

    await enterCheck(page, '500.00', '#1234');
    await expect(duplicateWarning(page)).toContainText(/You entered check number #1234\. This customer already has a receipt with this check number and amount: 1\. A \$500\.00 payment dated/);
    await page.screenshot({ path: `${SHOTS}/duplicate-warning-${viewport.name}.png` });
    expect(state.payments).toHaveLength(1);

    await duplicateWarning(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(duplicateWarning(page)).toBeHidden();
    await expect(page.getByLabel('Check #')).toHaveValue('#1234');
    expect(state.calls).toHaveLength(2);

    await applyPayment(page).click();
    await recordAnyway(page, state);
    await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
    expect(state.payments).toHaveLength(2);
    expect(state.pageErrors).toEqual([]);
  });
}

test('Payments page: a lost reply then an edited retry never saves a second payment', async ({ page }) => {
  const state = await isolate(page);
  await signIn(page);
  await openPayments(page);
  state.loseNextResponse = true;
  await enterCheck(page, '500.00', '1234');
  await expect(page.getByText(/The \$500\.00 payment may already be saved/)).toBeVisible();

  // A different amount is another payment, so it is not sent at all.
  await enterCheck(page, '400.00', '1234');
  await expect(page.getByText(/Finish checking the earlier payment first/)).toBeVisible();
  expect(state.calls).toHaveLength(1);

  // A different check number is sent, and the database refuses the reused retry key.
  await enterCheck(page, '500.00', '5678');
  await expect(page.getByText(/an earlier attempt at this payment may have saved\. Check Payment History/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/retry-refused-payments.png` });
  expect(state.calls).toHaveLength(2);
  expect(state.payments).toHaveLength(1);
  expect(state.pageErrors).toEqual([]);
});

test('Payments page: a lost reply then an unchanged retry keeps one payment', async ({ page }) => {
  const state = await isolate(page);
  await signIn(page);
  await openPayments(page);
  state.loseNextResponse = true;
  await enterCheck(page, '500.00', '1234');
  await expect(page.getByText(/The \$500\.00 payment may already be saved/)).toBeVisible();

  // The first attempt did save: the same retry key gets its receipt back, with no duplicate warning.
  await applyPayment(page).click();
  await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
  expect(state.calls).toHaveLength(2);
  expect(state.calls[1]).toEqual(state.calls[0]);
  expect(state.payments).toHaveLength(1);
  expect(state.pageErrors).toEqual([]);
});

test('Payments page: the form locks while the payment is being saved', async ({ page }) => {
  const state = await isolate(page);
  await signIn(page);
  await openPayments(page);
  state.holdNextSave = true;
  await enterCheck(page, '500.00', '1234');
  await expect.poll(() => state.calls.length).toBe(1);
  for (const label of ['Check Amount', 'Method', 'Check #', 'Notes', 'Allocate to INV-PROOF']) {
    await expect(page.getByLabel(label)).toBeDisabled();
  }
  await expect(page.getByLabel('Customer', { exact: true })).toBeDisabled();
  await expect(applyPayment(page)).toBeDisabled();

  state.releaseSave();
  await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
  expect(state.calls).toHaveLength(1);
  expect(state.payments).toMatchObject([{ total_payment_cents: 50000, check_number: '1234' }]);
});

test('Invoice page: the form locks while saving, and closing it turns a duplicate warning into a message', async ({ page }) => {
  const state = await isolate(page);
  state.payments.push(EARLIER);
  await signIn(page);
  const { dialog, reference, record } = await openInvoice(page);
  await reference.fill('1234');
  state.holdNextSave = true;
  await record.click();
  await expect.poll(() => state.calls.length).toBe(1);
  await expect(dialog.getByLabel('Amount ($)')).toBeDisabled();
  await expect(reference).toBeDisabled();
  await expect(record).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  state.releaseSave();
  await expect(page.getByText(/The payment you closed was not saved\. That customer already has a receipt with this check number and amount/)).toBeVisible();
  await expect(duplicateWarning(page)).toBeHidden();
  expect(state.payments).toEqual([EARLIER]);
  expect(state.pageErrors).toEqual([]);
});

test('Invoice page: warns, Cancel keeps the form, Record Anyway saves', async ({ page }) => {
  const state = await isolate(page);
  state.payments.push(EARLIER);
  await signIn(page);
  const { dialog, reference, record } = await openInvoice(page);
  await reference.fill('1234');
  await record.click();

  await expect(duplicateWarning(page)).toContainText(/You entered reference number 1234\..*1\. A \$1,000\.00 payment dated 10\/5\/2026/);
  await expect(dialog).toBeHidden();
  await page.screenshot({ path: `${SHOTS}/duplicate-warning-invoice.png` });

  await duplicateWarning(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(reference).toHaveValue('1234');
  expect(state.calls).toHaveLength(1);
  expect(state.payments).toEqual([EARLIER]);

  await record.click();
  await recordAnyway(page, state);
  await expect(page.getByText('Payment of $1,000.00 recorded')).toBeVisible();
  await expect(duplicateWarning(page)).toBeHidden();
  await expect(dialog).toBeHidden();
  expect(state.payments).toHaveLength(2);
  expect(state.pageErrors).toEqual([]);
});

test('Invoice page: a lost reply locks the form, and reloading says to check Payment History', async ({ page }) => {
  const state = await isolate(page);
  await signIn(page);
  const { open, dialog, reference, record } = await openInvoice(page);
  // Part of the balance, so the invoice is still open after the reload.
  await dialog.getByLabel('Amount ($)').fill('400.00');
  await reference.fill('1234');
  state.loseNextResponse = true;
  await record.click();
  await expect(dialog.getByText(/was not confirmed and may already be saved/)).toBeVisible();
  await expect(dialog.getByLabel('Amount ($)')).toBeDisabled();
  await expect(reference).toBeDisabled();

  await page.reload();
  await open.click();
  const notice = page.getByRole('dialog', { name: 'Check the previous payment' });
  await expect(notice).toContainText(/Proof Farm #A-1 · \$400\.00 · invoice INV-PROOF/);
  await expect(notice.getByRole('link', { name: 'Payment History' })).toBeVisible();
  await expect(record).toBeHidden();
  await page.screenshot({ path: `${SHOTS}/lost-reply-invoice.png` });
  expect(state.calls).toHaveLength(1);
  expect(state.payments).toHaveLength(1);
  expect(state.pageErrors).toEqual([]);
});

test('Invoice page: closing the form during a lost save, then saving again, keeps one payment', async ({ page }) => {
  const state = await isolate(page);
  await signIn(page);
  state.holdNextSave = true;
  state.loseNextResponse = true;
  const { open, dialog, record } = await openInvoice(page);
  await record.click();
  await expect.poll(() => state.calls.length).toBe(1);

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeDisabled();

  state.releaseSave();
  await expect(open).toBeEnabled();
  await open.click();
  await record.click();
  await expect(page.getByText('Payment of $1,000.00 recorded')).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(state.calls).toHaveLength(2);
  expect(state.calls[1]).toEqual(state.calls[0]);
  expect(state.payments).toHaveLength(1);
  expect(state.pageErrors).toEqual([]);
});
