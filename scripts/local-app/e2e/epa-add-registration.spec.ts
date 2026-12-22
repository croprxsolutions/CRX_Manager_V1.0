import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { deleteLocalProducts, localSql } from './local-db';

// Issue 3436: an admin adds the one missing EPA registration from the product's lookup panel; a sales rep cannot.
// The invented registration and its event stay in this isolated test database (the event log is append-only).

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test('an admin adds a missing EPA registration; a sales rep gets no form and the database refuses them', async ({ page, browser }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(180_000);
  const parent = randomUUID();
  const product = randomUUID();
  const number = `${randomInt(900_000, 1_000_000)}-${randomInt(10000, 90000)}`;
  const name = `Invented Add Registration ${product.slice(0, 8)}`;
  const email = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  expect(localSql(`SELECT count(*) FROM public.epa_registrations WHERE epa_registration = '${number}';`)).toBe('0');
  localSql(`BEGIN;
    INSERT INTO public.product_parents (id, name, product_form, formulation_type, category, generic_epa_registration, created_by, updated_by)
      VALUES ('${parent}', '${name} family', 'liquid', 'SL', 'Herbicide', '${number}', '${actor}', '${actor}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit)
      VALUES ('${product}', '${name}', 'liquid', 'Gal');
    INSERT INTO public.product_parent_members (product_id, parent_id, added_by) VALUES ('${product}', '${parent}', '${actor}');
    COMMIT;`);

  try {
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await page.goto(`/products/${product}`);
    const panel = page.getByTestId('epa-lookup-panel');
    const row = panel.getByRole('listitem').filter({ hasText: `EPA ${number}` });
    // No Add button until the lookup itself says the number is missing.
    await expect(row.getByRole('button', { name: 'Add registration' })).toHaveCount(0);
    await row.getByRole('button', { name: 'Run lookup' }).click();
    await expect(row.getByRole('alert')).toContainText('has not been added');
    const add = row.getByRole('button', { name: 'Add registration' });
    await expect(add).toBeEnabled();
    await add.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Add EPA registration ${number}`);
    // A blank reason is refused before anything is sent.
    await dialog.getByRole('button', { name: 'Add registration' }).click();
    await expect(dialog.getByText('Say why you are adding this registration.')).toBeVisible();
    expect(localSql(`SELECT count(*) FROM public.epa_registrations WHERE epa_registration = '${number}';`)).toBe('0');
    await dialog.getByLabel(/Why are you adding it/).fill('Invented proof: new product label');
    await page.screenshot({ path: test.info().outputPath('epa-add-form.png') });
    await dialog.getByRole('button', { name: 'Add registration' }).click();
    await expect(row.getByText('Registration added.')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('epa-added.png') });

    // Saved with the safe default answer, one `created` event, and nothing else written.
    expect(localSql(`SELECT rup_status || '|' || registration_status || '|' || registration_version FROM public.epa_registrations WHERE epa_registration = '${number}';`)).toBe('unknown|unknown|1');
    expect(localSql(`SELECT event_type || '|' || reason FROM public.epa_registration_events WHERE epa_registration = '${number}';`)).toBe('created|Invented proof: new product label');

    // The refusal is gone and the lookup can start for this number (the Edge Function is not run here).
    await expect(row.getByRole('alert')).toHaveCount(0);
    const started = page.waitForResponse((response) => response.url().endsWith('/rpc/start_epa_lookup'));
    await row.getByRole('button', { name: 'Run lookup' }).click();
    expect((await started).ok()).toBe(true);
    expect(localSql(`SELECT count(*) FROM public.epa_lookups WHERE parent_id = '${parent}';`)).toBe('1');

    // A sales rep: no lookup panel, and the database refuses the call itself.
    const repContext = await browser.newContext({ baseURL: page.url().split('/products')[0] });
    const rep = await repContext.newPage();
    try {
      await rep.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
      let apikey = '';
      let api = '';
      rep.on('request', (request) => {
        const at = request.url().indexOf('/rest/v1/');
        if (!apikey && at > 0 && request.headers().apikey) { apikey = request.headers().apikey; api = request.url().slice(0, at); }
      });
      await signIn(rep, process.env.LOCAL_REP_EMAIL!, process.env.LOCAL_REP_PASSWORD!);
      await rep.goto(`/products/${product}`);
      await expect(rep.getByTestId('epa-lookup-panel')).toHaveCount(0);
      await rep.screenshot({ path: test.info().outputPath('epa-rep-no-panel.png') });
      const other = `${randomInt(900_000, 1_000_000)}-${randomInt(10000, 90000)}`;
      const refused = await rep.evaluate(async ({ key, base, number: n }) => {
        const tokenKey = Object.keys(localStorage).find((k) => /auth-token/.test(k));
        const token = JSON.parse(localStorage.getItem(tokenKey!)!).access_token as string;
        const response = await fetch(`${base}/rest/v1/rpc/set_epa_registration`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: key, authorization: `Bearer ${token}` },
          body: JSON.stringify({
            p_epa_registration: n, p_expected_version: null, p_changes: { rup_status: 'unknown' }, p_reason: 'rep must be refused',
            p_label_draft_id: null, p_idempotency_key: `rep-refusal:${n}`,
          }),
        });
        return { status: response.status, body: await response.text() };
      }, { key: apikey, base: api, number: other });
      expect(apikey).not.toBe('');
      expect(refused.status, JSON.stringify(refused)).toBeGreaterThanOrEqual(400);
      expect(refused.body, JSON.stringify(refused)).toContain('ADMIN_REQUIRED');
      expect(localSql(`SELECT count(*) FROM public.epa_registrations WHERE epa_registration = '${other}';`)).toBe('0');
    } finally {
      await repContext.close();
    }
  } finally {
    try {
      localSql(`BEGIN;
        DELETE FROM public.product_parent_members WHERE product_id = '${product}';
        DELETE FROM public.product_size_net_weight_state WHERE product_id = '${product}';
        COMMIT;`);
      deleteLocalProducts([product]);
    } catch (error) {
      expect.soft(error, 'Invented EPA fixture cleanup').toBeUndefined();
    }
  }
});
