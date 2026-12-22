import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';

async function enterCheck(page: Page, number = '', note = '') {
  await page.getByRole('combobox', { name: 'Customer' }).fill('Test Payment Farm');
  await page.getByRole('option', { name: /Test Payment Farm/ }).click();
  await page.getByLabel('Check Amount', { exact: true }).fill('25');
  if (note) await page.getByLabel('Notes').fill(note);
  if (number) await page.getByLabel('Check #', { exact: true }).fill(number);
  await page.getByRole('button', { name: /Apply Payment/ }).click();
  await page.getByRole('button', { name: /^Continue/ }).click();
}

test('reopens a payment after the server saves but confirmation is lost', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the walkthrough payment fixtures.');
  test.setTimeout(150_000);
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/payments');
  const keys: string[] = [];
  const receipts: string[] = [];
  await page.context().route('**/rpc/allocate_payment*', async (route) => {
    keys.push(route.request().postDataJSON().p_idempotency_key);
    const response = await route.fetch();
    if (response.ok()) {
      const result = await response.json();
      expect(result.prepay_created_cents).toBe(2500);
      receipts.push(result.allocation_set_id);
    }
    if ([1, 2, 5].includes(keys.length)) {
      await route.fulfill({ status: 200, json: null });
    } else {
      if (keys.length === 3) {
        const background = await page.context().newPage();
        await background.bringToFront();
        await route.fulfill({ response });
        await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
        await background.close();
      } else await route.fulfill({ response });
    }
  });
  const stale = await page.context().newPage();
  await stale.goto('/payments');
  await expect(stale.getByRole('combobox', { name: 'Customer' })).toBeVisible();
  let otherSends = 0;
  await stale.route('**/rpc/allocate_payment*', route => { otherSends++; return route.abort(); });
  // Also open before the payment, but it first tries to send only after the payment is resolved and no lock is held.
  const late = await page.context().newPage();
  await late.route('**/rpc/allocate_payment*', route => { otherSends++; return route.abort(); });
  await late.goto('/payments');
  await expect(late.getByRole('combobox', { name: 'Customer' })).toBeVisible();
  const note = 'Walkthrough ' + Date.now();
  await enterCheck(page, '', note);
  await expect(page.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
  await enterCheck(stale, '', note);
  await expect(stale.getByText(/Another Payments tab/)).toBeVisible();
  expect(otherSends).toBe(0);
  const observer = await page.context().newPage();
  await observer.goto('/payments');
  await observer.getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(observer.getByText(/Another Payments tab/)).toBeVisible();
  await observer.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Check the previous payment' })).toBeVisible();
  await expect(page.getByText(/Test Payment Farm.*25\.00/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Apply Payment/ })).toHaveCount(0);
  await expect(stale.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
  expect(otherSends).toBe(0);
  const history = page.waitForEvent('popup');
  const list = page.context().waitForEvent('response', response => response.url().includes('/rest/v1/allocation_sets?'));
  await page.getByRole('link', { name: 'Payment History' }).click();
  const records = await history;
  await expect(records.getByText(/Test Payment Farm/).first()).toBeVisible();
  await expect(records.getByText('$25.00', { exact: true }).first()).toBeVisible();
  const rows = await (await list).json();
  const matches = rows.filter((row: { notes: string }) => row.notes === note);
  expect(matches).toHaveLength(1);
  expect(matches[0].id).toBe(receipts[0]);
  await records.close();
  // The wait is timed on the page itself, so moving the clock would not satisfy it.
  await page.waitForTimeout(15_500);
  await page.getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveValue('');
  expect(keys).toHaveLength(1);
  await enterCheck(late, '', note);
  await expect(late.getByText(/handled in another Payments tab/)).toBeVisible();
  await expect(late.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
  expect(otherSends).toBe(0);
  await late.close();
  await expect(stale.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
  await stale.reload();
  await expect(stale.getByRole('combobox', { name: 'Customer' })).toHaveValue('');
  expect(otherSends).toBe(0);
  await stale.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  const number = String(Date.now());
  await enterCheck(page, number);
  await page.getByRole('button', { name: /Apply Payment/ }).click();
  await page.getByRole('button', { name: /^Continue/ }).click();
  await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
  expect(receipts[1]).toBe(receipts[2]);
  const reopened = await page.context().newPage();
  await reopened.goto('/payments');
  await expect(reopened.getByText('Payment already saved')).toBeVisible();
  await reopened.getByRole('button', { name: 'Continue' }).click();
  await expect(reopened.getByText(/Another Payments tab/)).toBeVisible();
  await page.close();
  page = reopened;
  await page.reload();
  await expect(page.getByText('Payment already saved')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await enterCheck(page, number);
  await page.getByRole('button', { name: 'Record Anyway' }).click();
  await page.getByRole('button', { name: 'Confirm Record Anyway' }).click();
  await expect(page.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
  await page.reload();
  await expect(page.getByText(/You chose Record Anyway/)).toBeVisible();
  // The wait is timed on the page itself, so moving the clock would not satisfy it.
  await page.waitForTimeout(15_500);
  await page.getByRole('button', { name: /I checked the outcome/ }).click();
  await expect(page.getByRole('combobox', { name: 'Customer' })).toBeVisible();
  expect(keys).toHaveLength(5);
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[1]).toBe(keys[2]);
  expect(keys[3]).toBe(keys[4]);
  expect(new Set(receipts).size).toBe(3);
});
