import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { login } from './utils/auth';
import { TEST_CUSTOMER_A } from './fixtures/e2e-constants';

/**
 * Customer Transaction Review: deep functional tests (read-only).
 * Page: /customer-transactions (admin and office)
 *
 * CTD1 to CTD4 use the real customer search and the real report read. The shared test customer may have
 * no transactions, so CTD5 to CTD10 answer the report read with an invented ledger to check exact figures.
 */
const FARM = TEST_CUSTOMER_A.farm_name;
const REPORT_READ = '**/rest/v1/rpc/get_customer_transaction_review*';

// Balance = the one before + debit - credit: $500.00, less $125.25, plus $40.10.
const LEDGER = [
  { transaction_date: '2026-03-02', transaction_type: 'Invoice', reference_number: 'E2E-INV-1', description: 'Chemical', debit_cents: 50000, credit_cents: 0, running_balance_cents: 50000 },
  { transaction_date: '2026-03-10', transaction_type: 'Payment', reference_number: 'E2E-PAY-1', description: 'Check', debit_cents: 0, credit_cents: 12525, running_balance_cents: 37475 },
  { transaction_date: '2026-04-01', transaction_type: 'Invoice', reference_number: 'E2E-INV-2', description: 'Delivery', debit_cents: 4010, credit_cents: 0, running_balance_cents: 41485 },
];
const TOTALS = { 'Total Debits': '$540.10', 'Total Credits': '$125.25', 'Ending Balance': '$414.85' };

const customerBox = (page: Page) => page.getByRole('combobox', { name: 'Select customer', exact: true });
const figure = (page: Page, label: string) => page.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
const exportButton = (page: Page, name: 'CSV' | 'PDF') => page.getByRole('button', { name, exact: true });

async function pickCustomer(page: Page) {
  await customerBox(page).fill(FARM);
  await page.getByRole('option', { name: FARM }).first().click();
  await expect(customerBox(page)).toHaveValue(FARM);
  await expect(page).toHaveURL(/[?&]customer=[0-9a-f-]{36}/i);
}

/** Picks the customer and the 2026 dates, checks the page asked for exactly those, and returns the reply. */
async function loadReport(page: Page) {
  await pickCustomer(page);
  const read = page.waitForResponse((response) =>
    response.url().includes('/rpc/get_customer_transaction_review') && response.request().method() === 'POST');
  await page.getByLabel('Report start date').fill('2026-01-01');
  await page.getByLabel('Report end date').fill('2026-12-31');
  const response = await read;
  expect(response.request().postDataJSON()).toEqual({
    p_customer_id: new URL(page.url()).searchParams.get('customer'),
    p_start_date: '2026-01-01',
    p_end_date: '2026-12-31',
  });
  return response;
}

async function loadLedger(page: Page) {
  await page.route(REPORT_READ, (route) => route.fulfill({
    status: 200,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-range',
      'content-range': `0-${LEDGER.length - 1}/${LEDGER.length}`,
    },
    json: LEDGER,
  }));
  await loadReport(page);
  await expect(page.locator('table tbody tr')).toHaveCount(LEDGER.length);
}

test.describe('Customer Transactions Deep (CTD1–CTD11)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/customer-transactions');
    await expect(page.getByRole('heading', { name: 'Customer Transaction Review' })).toBeVisible();
  });

  test('CTD1: Page loads with heading', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'Customer Transaction Review' })).toHaveCount(1);
  });

  test('CTD2: Customer search box has its label and placeholder', async ({ page }) => {
    await expect(customerBox(page)).toBeEnabled();
    await expect(customerBox(page)).toHaveAttribute('placeholder', 'Search customers...');
    await expect(customerBox(page)).toHaveValue('');
  });

  test('CTD3: Typing in the search box finds and picks a customer', async ({ page }) => {
    await pickCustomer(page);
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  test('CTD4: Selecting customer + date range loads transactions', async ({ page }) => {
    const response = await loadReport(page);
    expect(response.ok(), await response.text()).toBe(true);
    const rows = await response.json() as typeof LEDGER;
    if (rows.length === 0) {
      await expect(page.getByText('No transactions', { exact: true })).toBeVisible();
      await expect(page.getByText('Total Debits')).toHaveCount(0);
    } else {
      const debits = rows.reduce((sum, row) => sum + row.debit_cents, 0);
      await expect(figure(page, 'Total Debits')).toHaveText((debits / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
    }
    await expect(page.getByText('Select a customer and date range')).toHaveCount(0);
    await expect(page.getByText('This list could not be loaded')).toHaveCount(0);
  });

  test('CTD5 and CTD6: Summary cards show the exact debits, credits and ending balance', async ({ page }) => {
    await loadLedger(page);
    for (const [label, amount] of Object.entries(TOTALS)) await expect(figure(page, label)).toHaveText(amount);
  });

  test('CTD7: Balance column shows the running balance on every row', async ({ page }) => {
    await loadLedger(page);
    const columns = await page.locator('table thead th').allInnerTexts();
    const balance = columns.findIndex((name) => name.trim() === 'Balance');
    expect(balance).toBeGreaterThanOrEqual(0);
    await expect(page.locator(`table tbody tr td:nth-child(${balance + 1})`)).toHaveText(['$500.00', '$374.75', '$414.85']);
  });

  test('CTD8: Debits are red, credits are green styling', async ({ page }) => {
    await loadLedger(page);
    const row = (reference: string) => page.locator('table tbody tr').filter({ hasText: reference });
    await expect(row('E2E-INV-2').getByText('$40.10', { exact: true })).toHaveClass(/text-red-600/);
    await expect(row('E2E-PAY-1').getByText('$125.25', { exact: true })).toHaveClass(/text-crx-green/);
  });

  test('CTD9: CSV export downloads the rows on screen', async ({ page }) => {
    await expect(exportButton(page, 'CSV')).toHaveCount(0);
    await loadLedger(page);
    const download = page.waitForEvent('download');
    await exportButton(page, 'CSV').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^transactions_.*\.csv$/);
    const lines = readFileSync(await file.path(), 'utf8').trim().split(/\r?\n/);
    expect(lines).toHaveLength(LEDGER.length + 1);
    for (const [index, amounts] of [['500.00', '0.00', '500.00'], ['0.00', '125.25', '374.75'], ['40.10', '0.00', '414.85']].entries()) {
      expect(lines[index + 1].replaceAll('"', '').split(',').slice(-3)).toEqual(amounts);
    }
  });

  test('CTD10: PDF export downloads a PDF', async ({ page }) => {
    await expect(exportButton(page, 'PDF')).toHaveCount(0);
    await loadLedger(page);
    const download = page.waitForEvent('download');
    await exportButton(page, 'PDF').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
    expect(readFileSync(await file.path()).subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('CTD11: Empty state shows prompt before customer selection', async ({ page }) => {
    await expect(page.getByText('Select a customer and date range')).toBeVisible();
    await expect(page.getByText('Total Debits')).toHaveCount(0);
  });
});
