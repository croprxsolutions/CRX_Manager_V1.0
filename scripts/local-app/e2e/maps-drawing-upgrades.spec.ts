import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Like maps-step1: only the public USDA picture host may leave this computer; Mapbox is faked.
test.use({ proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1,basemap.nationalmap.gov' } });

const fakeToken = process.env.CRX_MAP_SWAP_FAKE_MAPBOX_TOKEN ?? '';
const proofDir = resolve(process.cwd(), 'scripts/local-app/.state/screen-walk/proofs/maps-drawing-upgrades');
const fixturePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
// An invented spot in open farmland (not a real customer location).
const fakeFix = { latitude: 40.0, longitude: -89.0 };

async function openFieldSetup(page: Page) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  if (fakeToken) {
    await page.route('https://api.mapbox.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: fixturePng }));
  }
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); },
  );
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/fields/new');
  await expect(page.getByRole('heading', { name: 'New Field' })).toBeVisible();
  await page.locator('.maplibregl-map').evaluate((map) => window.scrollBy(0, map.getBoundingClientRect().top - 120));
  const canvas = page.locator('canvas.maplibregl-canvas').first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('map canvas has no bounds');
  return box;
}

async function shot(page: Page, lane: string, name: string) {
  mkdirSync(proofDir, { recursive: true });
  await page.screenshot({ path: resolve(proofDir, `${fakeToken ? 'mapbox-fixture' : 'usda-keyless'}-${lane}-${name}.png`) });
}

for (const lane of [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
]) {
  test.describe(`${lane.name} drawing upgrades`, () => {
    test.use({ viewport: lane.viewport, geolocation: fakeFix, permissions: ['geolocation'] });

    test('undo corner, measure and Follow me', async ({ page }) => {
      test.setTimeout(120_000);
      const consoleErrors: string[] = [];
      page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200)); });
      await openFieldSetup(page);
      await page.waitForTimeout(2000); // let the first camera move and picture fallback settle
      // Tap clear of the on-map controls (search, locate row, picture switch, zoom, drawing panel).
      const phone = lane.name === 'phone';
      const d = phone ? 30 : 60;
      // Offsets from an anchor read fresh each time, so a small page scroll never shifts a tap.
      const at = async (dx: number, dy: number) => {
        const box = await page.locator('canvas.maplibregl-canvas').first().boundingBox();
        if (!box) throw new Error('map canvas has no bounds');
        return { x: box.x + box.width * (phone ? 0.62 : 0.5) + dx, y: box.y + box.height * (phone ? 0.36 : 0.35) + dy };
      };
      const tap = async (dx: number, dy: number) => {
        const { x, y } = await at(dx, dy);
        await page.mouse.move(x, y);
        await page.mouse.click(x, y);
        const rest = await at(0, d / 2);
        await page.mouse.move(rest.x, rest.y); // a real pointer moves after a tap
      };
      // Undo corner: removes only the last committed corner, down to zero.
      await page.getByRole('button', { name: /^(draw field boundary|redraw boundary)$/i }).click();
      const undo = page.getByRole('button', { name: 'Undo last corner' });
      await expect(undo).toBeDisabled();
      await tap(-d, -d);
      await expect(page.getByText(/^1 corner placed/), consoleErrors.join(' | ')).toBeVisible();
      await tap(d, -d);
      await tap(d, d);
      await expect(page.getByText('3 corners placed')).toBeVisible();
      await shot(page, lane.name, '1-three-corners');
      await undo.click();
      await expect(page.getByText(/^2 corners placed/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Done' })).toBeDisabled();
      await shot(page, lane.name, '2-after-undo');
      await undo.click();
      await undo.click();
      await expect(page.getByText(/^0 corners placed/)).toBeVisible();
      await expect(undo).toBeDisabled();
      // Drawing still works after undoing everything.
      const corners = [[-d, -d], [d, -d], [d, d], [-d, d]];
      for (const [index, [x, y]] of corners.entries()) {
        await tap(x, y);
        await expect(page.getByText(`${index + 1} ${index === 0 ? 'corner' : 'corners'} placed`)).toBeVisible();
      }
      await page.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('button', { name: 'Redraw boundary' })).toBeVisible();
      await shot(page, lane.name, '3-boundary-done');

      // Measure: two taps, feet, never saved; drawing is locked while it is on.
      const measure = page.getByRole('button', { name: 'Measure distance' });
      await measure.click();
      await expect(measure).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText('Tap two points to measure')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Redraw boundary' })).toBeDisabled();
      // On a phone the boundary panel and the measure chip cover the lower map, so tap above them.
      const measureY = phone ? -d * 1.6 : d * 1.6;
      await tap(-d * 1.5, measureY);
      await expect(page.getByText('Tap the second point'), consoleErrors.join(' | ')).toBeVisible();
      await tap(d * 1.5, measureY);
      await expect(page.getByText(/^Distance: [\d,]+ ft/)).toBeVisible();
      await expect(page.getByText('4 corners placed')).toHaveCount(0); // taps did not add boundary corners
      await shot(page, lane.name, '4-measure');
      await page.getByRole('button', { name: 'Done measuring' }).click();
      await expect(page.getByText(/^Distance:/)).toHaveCount(0);
      await expect(measure).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByRole('button', { name: 'Redraw boundary' })).toBeEnabled();

      // Follow me: off by default, follows the fix, pauses on pan and while measuring.
      await expect(page.getByRole('button', { name: 'Follow me' })).toHaveAttribute('aria-pressed', 'false');
      const storageBefore = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      await page.getByRole('button', { name: 'Follow me' }).click();
      await expect(page.getByText(/^Following you · ±\d+ m$/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Stop following' })).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(1200); // let the ease to the fix finish
      await shot(page, lane.name, '5-following');
      const storageAfter = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      expect(storageAfter, 'Follow me must not store anything').toBe(storageBefore);

      // Start the pan on open map, never inside the drawn boundary (that would drag the shape).
      const centre = await at(phone ? 88 : 100, phone ? -22 : 0);
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.down();
      await page.mouse.move(centre.x - 80, centre.y, { steps: 6 });
      await page.mouse.up();
      await expect(page.getByRole('button', { name: /paused, tap to resume/i })).toBeVisible();
      await expect(page.getByText('Follow me paused. Tap it to resume.')).toBeVisible();
      await shot(page, lane.name, '6-paused-on-pan');

      await page.getByRole('button', { name: /paused, tap to resume/i }).click();
      await expect(page.getByText(/^Following you · ±\d+ m$/)).toBeVisible();
      await measure.click();
      await expect(page.getByText('Follow me paused. Tap it to resume.')).toBeVisible();
      await measure.click();
      await page.getByRole('button', { name: /paused, tap to resume/i }).click();
      await expect(page.getByText(/^Following you · ±\d+ m$/)).toBeVisible();
      // Picking the saved boundary to edit it pauses following (Draw blocks the pan event then).
      // shortcut: desktop only; on the 390px phone the drawing panel and notices leave no reliable
      // spot of the boundary to tap. LocateMe.test.tsx covers the Draw events on every width.
      if (!phone) {
        await tap(0, 0);
        await expect(page.getByText('Follow me paused. Tap it to resume.')).toBeVisible();
        await page.getByRole('button', { name: /paused, tap to resume/i }).click();
        await expect(page.getByText(/^Following you · ±\d+ m$/)).toBeVisible();
      }
      await page.getByRole('button', { name: 'Stop following' }).click();
      await expect(page.getByRole('button', { name: 'Follow me' })).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByText(/^Following you/)).toHaveCount(0);
    });
  });

  test.describe(`${lane.name} Follow me without permission`, () => {
    test.use({ viewport: lane.viewport, permissions: [] });

    test('denied location turns Follow me off with a plain message', async ({ page }) => {
      await openFieldSetup(page);
      await page.getByRole('button', { name: 'Follow me' }).click();
      await expect(page.getByText('Location is off for this site. Turn it on in your phone or browser settings.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Follow me' })).toHaveAttribute('aria-pressed', 'false');
      await shot(page, lane.name, '7-denied');
    });
  });
}
