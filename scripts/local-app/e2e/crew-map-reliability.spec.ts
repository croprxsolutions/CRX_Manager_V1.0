import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const tile = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKklEQVR4nO3MQREAAAwCIPsXtI4h9ttBANKjCAQCgUAgEAgEAoFAIPgeDHZMcMQihvw0AAAAAElFTkSuQmCC',
  'base64',
);
const dispatchRead = /\/rest\/v1\/rpc\/get_dispatched_list(?:\?|$)/;

async function signIn(page: Page, email: string, password: string) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); },
  );
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('My Day loads fields on the first Map open and recovers from a stalled assignment check', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  // The local stack omits Realtime. Serve invented imagery entirely within the browser.
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.route(
    /^https:\/\/(basemap\.nationalmap\.gov\/.*\/tile\/|api\.mapbox\.com\/styles\/v1\/mapbox\/)/,
    (route) => route.fulfill({ contentType: 'image/png', body: tile, headers: { 'access-control-allow-origin': '*' } }),
  );

  const [crew, customer, job, field, jobField] = Array.from({ length: 5 }, () => randomUUID());
  const tag = job.slice(0, 8);
  const email = `crew-map-${tag}@fixture.example.test`;
  const password = randomUUID();
  const crewName = `Invented Applicator ${tag}`;
  const jobNumber = `Crew-map-${tag}`;
  const fieldName = `Invented Crew Map Field ${tag}`;
  const ring = '-89.002 39.999, -88.998 39.999, -88.998 40.001, -89.002 40.001, -89.002 39.999';

  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
      reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    SELECT '${crew}', instance_id, 'authenticated', 'authenticated', '${email}',
      extensions.crypt('${password}', extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
      '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('full_name', '${crewName}'), now(), now()
    FROM auth.users ORDER BY created_at LIMIT 1;
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
    SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
      'email', now(), now() FROM auth.users WHERE id = '${crew}';
    INSERT INTO public.profiles (id, email, full_name, role, is_active)
      VALUES ('${crew}', '${email}', '${crewName}', 'applicator', true);
    INSERT INTO public.profile_public_directory (id, full_name, role, is_active)
      VALUES ('${crew}', '${crewName}', 'applicator', true);
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', 'Invented Crew Map Farm ${tag}');
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres)
      VALUES ('${job}', '${jobNumber}', '${customer}', (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', 20);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, centroid, boundary, boundary_geom)
      VALUES ('${field}', '${customer}', '${fieldName}', 20,
        extensions.ST_GeogFromText('SRID=4326;POINT(-89 40)'),
        extensions.ST_GeogFromText('SRID=4326;POLYGON((${ring}))'),
        extensions.ST_GeomFromText('MULTIPOLYGON(((${ring})))', 4326));
    INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat)
      VALUES ('${jobField}', '${job}', '${field}', 20);
    INSERT INTO public.job_location_dispatches (job_id, job_field_id, applicator_id, dispatch_status)
      VALUES ('${job}', '${jobField}', '${crew}', 'dispatched');
    COMMIT;`);
  try {
    await signIn(page, email, password);
    await page.goto('/field');
    await expect(page.getByText(jobNumber, { exact: true })).toBeVisible();
    const map = page.getByRole('button', { name: 'Map', exact: true });
    const [recheck] = await Promise.all([
      page.waitForResponse((response) => dispatchRead.test(response.url()) && response.request().method() === 'POST'),
      map.click(),
    ]);
    expect(recheck.ok()).toBe(true);
    await expect(map).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await expect(page.locator('.maplibregl-marker').getByText(fieldName)).toBeVisible();
    const panel = page.getByRole('heading', { name: fieldName, exact: true }).locator('xpath=ancestor::section[1]');
    const addMarker = panel.getByRole('button', { name: 'Add marker' });
    await expect(addMarker).toBeEnabled();

    // Leave exactly one request unanswered, then let the Retry make a normal request.
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await page.route(dispatchRead, () => {}, { times: 1 });
    await map.click();
    await expect(page.getByText('Checking assigned fields…', { exact: true })).toBeVisible();
    await expect(page.getByText(/Couldn't check all assigned fields/)).toBeVisible({ timeout: 20_000 });
    await expect(addMarker).toBeHidden();
    const retry = page.getByRole('button', { name: 'Reload map' });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(page.getByText(/Couldn't check all assigned fields/)).toBeHidden();
    await expect(addMarker).toBeEnabled();
    await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(1);
  } finally {
    localSql(`BEGIN;
      DELETE FROM public.job_location_dispatches WHERE job_field_id = '${jobField}';
      DELETE FROM public.job_fields WHERE id = '${jobField}';
      DELETE FROM public.jobs WHERE id = '${job}';
      DELETE FROM public.fields WHERE id = '${field}';
      DELETE FROM public.customers WHERE id = '${customer}';
      DELETE FROM public.profile_public_directory WHERE id = '${crew}';
      DELETE FROM public.profiles WHERE id = '${crew}';
      DELETE FROM auth.users WHERE id = '${crew}';
      COMMIT;`);
  }
});
