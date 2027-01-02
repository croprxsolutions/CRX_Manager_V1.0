import { randomUUID } from 'node:crypto';
import { expect, test as base, type Browser, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Proof for the timed profile re-check in AuthContext (3 minutes while a tab is visible and online).
// The browser clock is faked on the rep's page only, so no waiting and no production setting is involved.
const RECHECK_MS = 3 * 60 * 1000;

const test = base.extend<{ user: { id: string; name: string; email: string; password: string } }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument
  user: async ({}, runWithUser) => {
    const id = randomUUID();
    const name = `Invented Recheck Rep ${id.slice(0, 8)}`;
    const email = `recheck-${id}@fixture.example.test`;
    const password = randomUUID();
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
        reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      SELECT '${id}', instance_id, 'authenticated', 'authenticated', '${email}',
        extensions.crypt('${password}', extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
        '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('full_name', '${name}'), now(), now()
      FROM auth.users ORDER BY created_at LIMIT 1;
      INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
      SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
        'email', now(), now() FROM auth.users WHERE id = '${id}';
      INSERT INTO public.profiles (id, email, full_name, role, is_active, denied_pages)
        VALUES ('${id}', '${email}', '${name}', 'sales_rep', true, '{}');
      INSERT INTO public.profile_public_directory (id, full_name, role, is_active)
        VALUES ('${id}', '${name}', 'sales_rep', true);
      COMMIT;`);
    try {
      await runWithUser({ id, name, email, password });
    } finally {
      localSql(`BEGIN;
        DELETE FROM public.profile_public_directory WHERE id = '${id}';
        DELETE FROM public.profiles WHERE id = '${id}';
        DELETE FROM auth.users WHERE id = '${id}';
        COMMIT;`);
    }
  },
});

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

/** A rep tab whose clock is faked: time only moves when the test jumps it. */
async function openRepTab(browser: Browser, baseURL: string | undefined, user: { email: string; password: string }) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.clock.install();
  await signIn(page, user.email, user.password);
  return { context, page };
}

function countProfileReads(page: Page, userId: string) {
  const reads = { count: 0 };
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/rest/v1/profiles') && url.search.includes(`id=eq.${userId}`)) reads.count++;
  });
  return reads;
}

test('a half-filled form survives several quiet profile re-checks', async ({ browser, baseURL, user }) => {
  test.setTimeout(120_000);
  const { context, page } = await openRepTab(browser, baseURL, user);
  try {
    await page.goto('/rebates');
    await page.getByRole('button', { name: 'Claims', exact: true }).click();
    await page.getByRole('button', { name: 'New Claim', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Rebate Claim' });
    await dialog.getByLabel('Quantity *').fill('2.25');
    await dialog.getByLabel('Claim Amount ($) *').fill('32.17');

    const reads = countProfileReads(page, user.id);
    for (let round = 1; round <= 4; round++) {
      await page.clock.fastForward(RECHECK_MS + 1000);
      await expect.poll(() => reads.count).toBe(round);
      await page.waitForLoadState('networkidle');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('Quantity *')).toHaveValue('2.25');
      await expect(dialog.getByLabel('Claim Amount ($) *')).toHaveValue('32.17');
    }
  } finally {
    await context.close();
  }
});

test('an admin turning Rebates off closes the page on a focused tab without a click', async ({ browser, baseURL, page, user }) => {
  test.setTimeout(120_000);
  await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
  const { context, page: rep } = await openRepTab(browser, baseURL, user);
  try {
    await rep.goto('/rebates');
    await expect(rep.getByRole('heading', { name: /rebates/i }).first()).toBeVisible();

    // The admin changes Page Access in Settings.
    await page.goto('/settings');
    await page.getByRole('button', { name: `Edit ${user.name}`, exact: true }).filter({ visible: true }).click();
    const editor = page.getByRole('dialog', { name: /Edit\s*User/ });
    await editor.getByRole('checkbox', { name: 'Rebates', exact: true }).uncheck();
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Confirm User Changes' });
    await expect(confirm).toContainText('access to 1 page.');
    await confirm.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('User updated successfully')).toBeVisible();
    expect(localSql(`SELECT denied_pages::text FROM public.profiles WHERE id = '${user.id}';`)).toContain('rebates');

    // Before the interval the rep's tab still shows the page; after it, the page closes by itself.
    await rep.clock.fastForward(RECHECK_MS / 2);
    await expect(rep).toHaveURL(/\/rebates/);
    await rep.clock.fastForward(RECHECK_MS / 2 + 1000);
    await expect(rep).not.toHaveURL(/\/rebates/);
    await expect(rep.getByRole('link', { name: 'Rebates', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
