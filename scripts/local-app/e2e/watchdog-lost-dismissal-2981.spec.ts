import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #2981 proof: a dismissal whose reply is lost after the server saved it is recognized, not duplicated. Invented data only.
const flagId = 'b2a98100-0000-4000-8000-000000002981';
const message = 'BH2 lost-reply flag (invented)';
let created = false;

test.afterAll(() => {
  if (!created) return; // never delete a flag this run did not insert
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.watchdog_flag_dismissals WHERE flag_id = '${flagId}';
    DELETE FROM public.watchdog_flags WHERE id = '${flagId}';
    COMMIT;`);
});

test('#2981 a saved dismissal with a lost reply is confirmed once, with no error', async ({ page }) => {
  localSql(`INSERT INTO public.watchdog_flags (id, flag_type, severity, entity_type, entity_id, message)
    VALUES ('${flagId}', 'acre_divergence', 'warning', 'job', gen_random_uuid(), '${message}');`);
  created = true;
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto('/watchdog');
  const row = page.locator('li, tr, [role="listitem"], div').filter({ hasText: message }).filter({ has: page.getByRole('button', { name: 'Dismiss' }) }).last();
  await row.getByRole('button', { name: 'Dismiss' }).click();

  // The server saves the dismissal, then the reply is dropped on the way back.
  await page.route('**/rest/v1/rpc/dismiss_watchdog_flag', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await row.getByRole('button', { name: 'Looks fine' }).click();

  await expect(page.getByText(message)).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText('Could not dismiss this flag')).toHaveCount(0);
  expect(localSql(`SELECT count(*) FROM public.watchdog_flag_dismissals WHERE flag_id = '${flagId}';`)).toBe('1');
  await page.getByLabel('Show dismissed').check();
  await expect(page.getByText(message)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('bh2-2981-dismissed-once.png') });
});
