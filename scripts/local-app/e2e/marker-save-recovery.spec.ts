import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';

// Field marker save recovery: #2653 (refused save frees the slot), #2623 (discard a pending save
// whose receipt cannot be checked) and #2625 (a confirmed edit shows even when the next read drops).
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

async function clickMap(page: Page) {
  const box = await page.locator('canvas.maplibregl-canvas').first().boundingBox();
  if (!box) throw new Error('The field map was not visible.');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

function markerCount(fieldId: string) {
  return Number(localSql(`SELECT count(*) FROM public.field_obstacles WHERE field_id = '${fieldId}';`).trim());
}

test('Field marker saves recover from refusals, lost receipts and dropped reads', async ({ page }) => {
  const customerId = randomUUID();
  const fieldId = randomUUID();
  const fieldName = `Invented Recovery Field ${fieldId.slice(0, 8)}`;
  const note = 'Invented culvert';

  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name) VALUES ('${customerId}', 'Invented Marker Recovery Farm ${customerId.slice(0, 8)}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${fieldId}', '${customerId}', '${fieldName}', 10);
    INSERT INTO public.field_obstacles (field_id, kind, label, point_geojson)
      VALUES ('${fieldId}', 'washout', '${note}', '{"type":"Point","coordinates":[-89,40]}');
    COMMIT;`);
  try {
    await page.route('https://basemap.nationalmap.gov/**/MapServer/tile/**', (route) => route.fulfill({
      contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: fixturePng,
    }));
    await signIn(page);
    await page.goto(`/fields/${fieldId}`);
    const markers = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Field markers' }) });
    const editor = page.getByRole('form', { name: 'Field marker editor' });
    const addMarker = markers.getByRole('button', { name: 'Add marker' });
    await expect(addMarker).toBeEnabled();

    await test.step('#2653: a note the database refuses is rejected and frees the slot', async () => {
      await addMarker.click();
      await clickMap(page);
      await editor.getByLabel('Note (optional)').fill('Bad \u0000 byte');
      await editor.getByRole('button', { name: 'Save marker' }).click();
      await expect(page.getByText(/The marker was rejected/)).toBeVisible();
      await expect(editor).toBeHidden();
      await expect(addMarker).toBeEnabled();
      // The freed slot accepts a fresh marker at once, without signing out.
      await addMarker.click();
      await expect(page.getByText(/previous marker save/)).toBeHidden();
      await expect(editor.getByRole('button', { name: 'Save marker' })).toBeVisible();
      await editor.getByRole('button', { name: 'Cancel' }).click();
      expect(markerCount(fieldId)).toBe(1);
    });

    await test.step('#2623: a pending save whose receipt cannot be checked can be discarded', async () => {
      const offline = (route: Route) => route.abort('internetdisconnected');
      await page.route('**/rest/v1/field_obstacles**', offline);
      await addMarker.click();
      await clickMap(page);
      await editor.getByRole('button', { name: 'Save marker' }).click();
      await expect(page.getByText('The save could not be confirmed', { exact: false })).toBeVisible();
      await editor.getByRole('button', { name: 'Keep for later' }).click();

      await page.route('**/rest/v1/rpc/get_field_marker_create_result**', offline);
      await addMarker.click();
      await expect(page.getByText(/A previous marker save could not be checked/)).toBeVisible();
      const dialog = page.getByRole('alertdialog', { name: 'Discard pending save?' });
      // Cancel only closes the dialog; it must not submit the editor (which would retry the save).
      await editor.getByRole('button', { name: 'Discard pending save' }).click();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText(/A previous marker save could not be checked/)).toBeVisible();
      await expect(editor.getByRole('button', { name: 'Retry save' })).toBeEnabled();
      await editor.getByRole('button', { name: 'Discard pending save' }).click();
      await expect(dialog).toContainText('no tab can send it again');
      await dialog.getByRole('button', { name: 'Discard pending save' }).click();
      await expect(page.getByText(/^Pending save discarded/)).toBeVisible();
      await page.unroute('**/rest/v1/rpc/get_field_marker_create_result**', offline);
      await page.unroute('**/rest/v1/field_obstacles**', offline);

      // Nothing was saved, and Add marker opens a fresh draft instead of the discarded one.
      expect(markerCount(fieldId)).toBe(1);
      await addMarker.click();
      await expect(editor.getByRole('button', { name: 'Save marker' })).toBeVisible();
      await editor.getByRole('button', { name: 'Cancel' }).click();
    });

    await test.step('#2625: a confirmed edit shows at once even when the follow-up read drops', async () => {
      const edited = 'Invented culvert, moved';
      await markers.getByRole('listitem').filter({ hasText: note }).getByRole('button', { name: 'Edit' }).click();
      await editor.getByLabel('Note (optional)').fill(edited);
      await page.route('**/rest/v1/rpc/get_field_marker_read**', (route) => route.abort('internetdisconnected'));
      await editor.getByRole('button', { name: 'Save marker' }).click();
      await expect(page.getByText('Marker updated.')).toBeVisible();
      await expect(markers.getByRole('listitem').filter({ hasText: edited })).toBeVisible();
      expect(localSql(`SELECT label FROM public.field_obstacles WHERE field_id = '${fieldId}';`).trim()).toBe(edited);
    });
  } finally {
    localSql(`BEGIN;
      DELETE FROM public.field_obstacles WHERE field_id = '${fieldId}';
      DELETE FROM public.fields WHERE id = '${fieldId}';
      DELETE FROM public.customers WHERE id = '${customerId}';
      COMMIT;`);
  }
});
