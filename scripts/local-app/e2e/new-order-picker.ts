import type { Page } from '@playwright/test';

/** Adds one product to New Order through its picker (kept open for several picks), then closes it with Done. */
export async function addNewOrderProduct(page: Page, productName: string) {
  // The empty order shows two Add products buttons (card header and empty state); both open the picker.
  await page.getByRole('button', { name: 'Add products', exact: true }).first().click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('textbox', { name: 'Search products' }).fill(productName);
  await picker.getByRole('button').filter({ hasText: productName }).first().click();
  await picker.getByRole('button', { name: 'Done', exact: true }).click();
}
