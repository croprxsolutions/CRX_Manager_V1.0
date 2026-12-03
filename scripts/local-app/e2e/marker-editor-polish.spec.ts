import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const fixturePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function signIn(page: Page) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); },
  );
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('Field Setup allows adding on the keyless USDA map and identifies the marker before deletion', async ({ page }) => {
  const customerId = randomUUID();
  const fieldId = randomUUID();
  const fieldName = `Invented Prairie Field ${fieldId.slice(0, 8)}`;
  const note = 'Washout beside the invented lane';

  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name) VALUES ('${customerId}', 'Invented Marker Walk Farm ${customerId.slice(0, 8)}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${fieldId}', '${customerId}', '${fieldName}', 10);
    INSERT INTO public.field_obstacles (field_id, kind, label, point_geojson)
      VALUES ('${fieldId}', 'washout', '${note}', '{"type":"Point","coordinates":[-89,40]}');
    COMMIT;`);
  try {
    await page.route('https://basemap.nationalmap.gov/**/MapServer/tile/**', (route) => route.fulfill({
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: fixturePng,
    }));
    await signIn(page);
    await page.goto(`/fields/${fieldId}`);
    await expect(page.getByRole('button', { name: 'USDA aerial', exact: true })).toBeVisible();
    const markers = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Field markers' }) });

    const marker = markers.getByRole('listitem').filter({ hasText: note });
    await marker.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Delete field marker?' });
    await expect(dialog).toContainText(`Delete Washout “${note}” from ${fieldName}?`);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(marker).toBeVisible();

    await test.step('Add marker is enabled after the USDA map loads', async () => {
      await expect(markers.getByRole('button', { name: 'Add marker' })).toBeEnabled();
    });
  } finally {
    localSql(`BEGIN;
      DELETE FROM public.field_obstacles WHERE field_id = '${fieldId}';
      DELETE FROM public.fields WHERE id = '${fieldId}';
      DELETE FROM public.customers WHERE id = '${customerId}';
      COMMIT;`);
  }
});
