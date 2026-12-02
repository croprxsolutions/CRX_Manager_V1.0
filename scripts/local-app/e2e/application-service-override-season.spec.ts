import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

test('the override leave prompt uses the season from when the form opened', async ({ page }) => {
  const serviceId = randomUUID();
  const servicePath = `/application-services/${serviceId}`;
  const beforeRollover = new Date('2026-09-30T23:59:00-05:00');
  const afterRollover = new Date('2026-10-01T00:01:00-05:00');
  const vehicleId = randomUUID();
  const vehicleName = 'Invented rollover proof vehicle';
  const { promise: vehicleReadGate, resolve: releaseVehicleRead } = Promise.withResolvers<void>();

  localSql(`INSERT INTO public.application_services (id, name) VALUES ('${serviceId}', 'Invented rollover proof service');`);
  try {
    await page.addLocatorHandler(page.getByRole('dialog', { name: /what's new/i }), async dialog => {
      await dialog.getByRole('button', { name: 'Got it' }).click();
    });
    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page).not.toHaveURL(/login/);

    // Let a pending vehicle read rerender the detail page after midnight without editing the form.
    await page.route(url => url.pathname.endsWith('/rest/v1/vehicles')
      && url.searchParams.get('select')?.replaceAll(' ', '') === 'id,vehicle_name', async route => {
      await vehicleReadGate;
      await route.fulfill({ json: [{ id: vehicleId, vehicle_name: vehicleName }] });
    });

    const season = page.locator('label').filter({ hasText: /^Season$/ }).locator('..').getByRole('spinbutton');
    const back = page.getByRole('button', { name: 'Back to application services' });
    const leavePrompt = page.getByRole('alertdialog', { name: 'Leave without saving?' });

    await page.clock.setFixedTime(beforeRollover);
    await page.goto(servicePath);
    await expect(season).toHaveValue('2026');
    await page.clock.setFixedTime(afterRollover);
    releaseVehicleRead();
    await expect(page.getByRole('option', { name: vehicleName })).toHaveCount(1);
    await back.click();
    await expect(page).toHaveURL(/\/application-services$/);
    await expect(leavePrompt).toHaveCount(0);

    await page.clock.setFixedTime(beforeRollover);
    await page.goto(servicePath);
    await expect(season).toHaveValue('2026');
    await page.clock.setFixedTime(afterRollover);
    await season.fill('2027');
    await back.click();
    await expect(leavePrompt).toBeVisible();
    await leavePrompt.getByRole('button', { name: 'Keep editing' }).click();
    await expect(season).toHaveValue('2027');
  } finally {
    releaseVehicleRead();
    localSql(`DELETE FROM public.application_services WHERE id = '${serviceId}';`);
  }
});
