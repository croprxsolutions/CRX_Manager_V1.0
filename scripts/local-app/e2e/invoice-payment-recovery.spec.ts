import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';

const A = 'c0ca1000-0000-4000-8000-000000000011';
const B = 'c0ca1000-0000-4000-8000-000000000012';

async function openInvoice(page: Page, id: string, number: string) {
  await page.goto('/invoices/' + id);
  await expect(page.getByText(number).first()).toBeVisible();
}
/** Moves inside the app, so the page keeps its memory, as a link would. */
async function moveTo(page: Page, id: string, number: string) {
  await page.evaluate(path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, '/invoices/' + id);
  await expect(page.getByText(number).first()).toBeVisible();
}
const form = (page: Page) => page.getByRole('dialog', { name: 'Record Payment' });
const notice = (page: Page) => page.getByRole('dialog', { name: 'Check the previous payment' });
const record = (page: Page) => page.getByRole('button', { name: 'Record payment', exact: true }).click();
async function enter(page: Page, note: string) {
  await record(page);
  await form(page).getByLabel('Amount ($)').fill('10');
  await form(page).getByLabel('Notes (optional)').fill(note);
  await form(page).getByRole('button', { name: 'Record Payment' }).click();
}
/** The saved receipts with this note, as Payment History reads them from the database. */
async function saved(page: Page, note: string) {
  const history = await page.context().newPage();
  const list = history.waitForResponse(response => response.url().includes('/rest/v1/allocation_sets?'));
  await history.goto('/payment-history');
  const rows = await (await list).json();
  await history.close();
  return rows.filter((row: { notes: string }) => row.notes === note);
}

test('an invoice payment whose confirmation is lost is checked before another is entered', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the walkthrough payment fixtures.');
  test.setTimeout(180_000);
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  const sent: Array<{ key: string; allocations: unknown }> = [];
  const receipts: string[] = [];
  // The database saves every payment; these replies never reach the page.
  const loseReplies = new Set([1, 3, 5]);
  await page.context().route('**/rpc/allocate_payment*', async route => {
    const body = route.request().postDataJSON();
    sent.push({ key: body.p_idempotency_key, allocations: body.p_allocations });
    const lost = loseReplies.has(sent.length);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    receipts.push((await response.json()).allocation_set_id);
    await (lost ? route.fulfill({ status: 200, json: null }) : route.fulfill({ response }));
  });

  // Lost on A: B has the same farm, and the same amount must not go out again there.
  const first = 'Lost on A ' + Date.now();
  await openInvoice(page, A, 'TEST-PAY-1');
  await enter(page, first);
  await expect(form(page).getByText(/not confirmed and may already be saved/)).toBeVisible();
  await expect(form(page).getByLabel('Amount ($)')).toBeDisabled();
  await moveTo(page, B, 'TEST-PAY-2');
  await page.setViewportSize({ width: 390, height: 844 });
  await record(page);
  await expect(notice(page).getByText(/Test Payment Farm.*10\.00.*TEST-PAY-1/)).toBeVisible();
  await expect(notice(page).getByText(/Confirmation was lost/)).toBeFocused();
  await expect(form(page)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('notice-phone.png') });

  // The Payments screen shows the same warning.
  const payments = await page.context().newPage();
  await payments.goto('/payments');
  await expect(payments.getByRole('heading', { name: 'Check the previous payment' })).toBeVisible();
  await expect(payments.getByText(/TEST-PAY-1/)).toBeVisible();
  await payments.close();
  expect(sent).toHaveLength(1);
  expect(await saved(page, first)).toHaveLength(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: test.info().outputPath('notice-desktop.png') });
  // The wait is timed on the page itself, so moving the clock would not satisfy it.
  await page.waitForTimeout(15_500);
  await notice(page).getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(notice(page)).toHaveCount(0);
  const second = 'New on B ' + Date.now();
  await enter(page, second);
  await expect(page.getByText(/Payment of \$10\.00 recorded/).first()).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1].key).not.toBe(sent[0].key);
  expect(sent[1].allocations).toEqual([{ invoice_id: B, amount_cents: 1000 }]);
  expect(await saved(page, second)).toHaveLength(1);

  // Lost, form closed, tried again on the same invoice: the same payment, saved once. Another tab cannot clear it meanwhile.
  const third = 'Retried on A ' + Date.now();
  await openInvoice(page, A, 'TEST-PAY-1');
  await enter(page, third);
  await expect(form(page).getByText(/not confirmed and may already be saved/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('locked-form.png') });
  await form(page).getByRole('button', { name: 'Cancel' }).click();
  const other = await page.context().newPage();
  await openInvoice(other, B, 'TEST-PAY-2');
  await record(other);
  await notice(other).getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(notice(other).getByText(/another tab is handling/)).toBeVisible();
  await page.bringToFront();
  await record(page);
  await expect(form(page).getByLabel('Amount ($)')).toHaveValue('10');
  await form(page).getByRole('button', { name: 'Record Payment' }).click();
  await expect(form(page)).toHaveCount(0);
  expect(sent).toHaveLength(4);
  expect(sent[3]).toEqual(sent[2]);
  expect(receipts[3]).toBe(receipts[2]);
  expect(await saved(page, third)).toHaveLength(1);
  // It is settled, so the other tab's Continue closes its warning and reloads that invoice.
  await notice(other).getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(notice(other)).toHaveCount(0);
  await record(other);
  await expect(form(other)).toBeVisible();
  await other.close();

  // Lost, then a full reload of the page.
  const fourth = 'Reloaded on A ' + Date.now();
  await page.waitForLoadState('networkidle');
  await enter(page, fourth);
  await expect(form(page).getByText(/not confirmed and may already be saved/)).toBeVisible();
  await page.reload();
  await record(page);
  await expect(notice(page).getByText(/TEST-PAY-1/)).toBeVisible();
  expect(sent).toHaveLength(5);
  expect(await saved(page, fourth)).toHaveLength(1);
  await page.waitForTimeout(15_500);
  await notice(page).getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(notice(page)).toHaveCount(0);
  await record(page);
  await expect(form(page).getByLabel('Amount ($)')).toBeEnabled();
  expect(sent).toHaveLength(5);
});
