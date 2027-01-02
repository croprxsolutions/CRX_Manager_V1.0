import { expect, test } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';

for (const secondTab of [false, true]) {
  test('payment range and sign-out from ' + (secondTab ? 'another tab' : 'the payment tab'), async ({ page }) => {
    test.skip(!IS_SCREEN_WALK, 'Requires the walkthrough payment fixtures.');
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    let sends = 0;
    await page.route('**/rpc/allocate_payment*', route => { sends++; return route.abort(); });
    await page.goto('/login');
    await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
    await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/payments');
    await page.getByRole('combobox', { name: 'Customer' }).fill('Test Payment Farm');
    await page.getByRole('option', { name: /Test Payment Farm/ }).click();
    const row = page.getByLabel('Allocate to TEST-PAY-1', { exact: true });
    const check = page.getByLabel('Check Amount', { exact: true });
    const apply = page.getByRole('button', { name: /Apply Payment/ });
    // The range contract's two screen widths. Ends on desktop, where the sidebar's Sign out is on screen.
    for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      await row.fill('25');
      await check.fill('10000000000');
      await expect(page.getByText('Enter $9,999,999,999.99 or less.')).toBeVisible();
      await expect(apply).toHaveCount(0);
      await check.fill('9999999999.99');
      await expect(apply).toBeEnabled();
      await expect(row).toHaveValue('25.00');
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      await check.fill('');
      await row.fill('10000000000');
      await expect(row).toHaveAttribute('aria-invalid', 'true');
    }
    const tab = secondTab ? await page.context().newPage() : page;
    if (secondTab) await tab.goto('/payments');
    const signOut = tab.getByRole('button', { name: /^Sign out$/i }).filter({ visible: true });
    const prompt = tab.getByRole('alertdialog', { name: 'Sign out of CRX?' });
    await signOut.click();
    await prompt.getByRole('button', { name: 'Keep working' }).click();
    await expect(row).toHaveValue('10000000000');
    await signOut.click();
    await prompt.getByRole('button', { name: /^Sign out$/i }).click();
    await expect(tab).toHaveURL(/login/, { timeout: 30_000 });
    await expect(page).toHaveURL(/login/, { timeout: 30_000 });
    await expect(row).toHaveCount(0);
    expect(sends).toBe(0);
  });
}
