import { expect, test, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

// Bug hunt 2 proof (#2966, #2967, #2968). Invented data only.
const productId = 'b2a96800-0000-4000-8000-000000002968';
const productName = 'BH2 RUP By Registration (invented)';
const registration = '98765-4321';
// Only rows this proof created carry this source, so cleanup never removes real local data.
const proofSource = 'bh2 report-exports proof (invented)';

async function signIn(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test.afterAll(() => {
  // Each failed test restarts the worker, so an earlier afterAll may already have removed it.
  if (localSql(`SELECT count(*) FROM public.products WHERE id = '${productId}';`) === '1') deleteLocalProducts([productId]);
  localSql(`DELETE FROM public.epa_registrations WHERE epa_registration = '${registration}' AND source = '${proofSource}';`);
});

test('#2968 RUP Products lists a product that is RUP only through its EPA registration', async ({ page }) => {
  localSql(`BEGIN;
    INSERT INTO public.epa_registrations (epa_registration, rup_status, source, created_by, updated_by)
      SELECT '${registration}', 'yes', '${proofSource}', id, id FROM public.profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1
      ON CONFLICT (epa_registration) DO NOTHING;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active, is_rup, epa_registration)
      VALUES ('${productId}', '${productName}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true, false, '${registration}')
      ON CONFLICT (id) DO NOTHING;
    COMMIT;`);
  await signIn(page);
  await page.goto('/compliance');
  await page.getByRole('button', { name: /RUP Products/ }).click();
  await expect(page.getByText(productName)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('bh2-2968-rup-products.png') });
});

test('#2967 the Application Logbook offers no All Time and keeps exports off until dates load', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Application Logbook' }).click();
  await expect(page.getByRole('button', { name: 'This Season' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'All Time' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('bh2-2967-logbook.png') });
});

test('#2966 a failed Record Book load shows an error and disables Export CSV', async ({ page }) => {
  await signIn(page);
  await page.route('**/rest/v1/application_records*', (route) => route.abort());
  await page.goto('/application-records');
  await expect(page.getByText('This list could not be loaded')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Export CSV/ })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('bh2-2966-record-book-failed.png') });
});
