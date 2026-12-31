import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// 20270504090000 (Mason, 2026-12-08): only an admin or Office settles an opening balance. Every role signs in, on
// invented data. The rows stay: the local app's payments and invoices are never deleted.
type Role = 'TEST' | 'REP' | 'OFFICE' | 'DRIVER' | 'APPLICATOR';
type Auth = { origin: string; headers: Record<string, string> };

async function signIn(browser: Browser, baseURL: string, role: Role): Promise<{ page: Page; auth: () => Auth }> {
  const page = await (await browser.newContext({ baseURL })).newPage();
  let seen: Auth | undefined;
  page.on('request', (request) => {
    const { apikey, authorization } = request.headers();
    if (/\/rest\/v1\//.test(request.url()) && authorization?.startsWith('Bearer ')) seen = { origin: request.url().split('/rest/v1/')[0], headers: { apikey, authorization } };
  });
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.waitForLoadState('networkidle');
  return { page, auth: () => seen! };
}

test('a sales rep is sent to the office for an opening balance; Office and admin record it; crews cannot', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(240_000);
  const [farm, normal] = [randomUUID(), randomUUID()];
  const tag = farm.slice(0, 6).toUpperCase();
  const who = (role: Role) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const [admin, rep] = [who('TEST'), who('REP')];
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, assigned_sales_rep, default_commission_split) VALUES ('${farm}', 'Invented Opening Farm ${tag}', true, '${rep}',
      jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient_user_id', '${rep}', 'percentage', 100))));
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id, posted_by, posted_at)
      VALUES ('${normal}', 'NORMAL-${tag}', '${farm}', 'misc_charge', 'posted', CURRENT_DATE - 1, CURRENT_DATE + 29, 5000, '${admin}', '${rep}', '${admin}', now());
    COMMIT;`);
  const opening = localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${admin}","role":"authenticated"}', true) \\gset
    SET LOCAL ROLE authenticated;
    SELECT public.record_opening_balance('${farm}', 'owed', 30000, (now() AT TIME ZONE 'America/Chicago')::date, NULL, NULL, 'obo-${farm}') ->> 'invoice_id'; COMMIT;`).split(/\s+/).at(-1)!;
  expect(opening).toMatch(/^[0-9a-f-]{36}$/);
  const number = localSql(`SELECT invoice_number FROM public.invoices WHERE id = '${opening}';`);
  const paid = (id: string) => localSql(`SELECT paid_amount_cents FROM public.invoices WHERE id = '${id}';`);

  const chooseFarm = async (page: Page, amount: string, check: string) => {
    await page.goto('/payments');
    await page.getByRole('combobox', { name: 'Customer' }).fill(`Invented Opening Farm ${tag}`);
    await page.getByRole('option', { name: new RegExp(tag) }).click();
    await expect(page.getByText(number).first()).toBeVisible();
    await page.getByLabel('Check Amount', { exact: true }).fill(amount);
    await page.getByLabel('Check #', { exact: true }).fill(check);
  };
  // The database itself, asked with the signed-in user's own token.
  const payDirectly = async (page: Page, { origin, headers }: Auth, role: Role) => {
    const reply = await page.request.post(`${origin}/rest/v1/rpc/allocate_payment`, { headers, data: {
      p_customer_id: farm, p_total_cents: 1000, p_allocations: [{ invoice_id: opening, amount_cents: 1000 }], p_payment_method: 'check',
      p_check_number: `D-${role}-${tag}`, p_performed_by: who(role), p_idempotency_key: `direct-${role}-${farm}`,
      p_expected_open_invoices: JSON.parse(localSql(`SELECT jsonb_agg(jsonb_build_object('invoice_id', id, 'balance_cents', balance_cents)) FROM public.invoices WHERE customer_id = '${farm}' AND balance_cents > 0;`)),
    } });
    return `${reply.ok()} ${await reply.text()}`;
  };

  const { page: repPage, auth: repAuth } = await signIn(browser, baseURL!, 'REP');
  await chooseFarm(repPage, '50', `R-${tag}`);
  await expect(repPage.getByText('Send this payment to the office')).toBeVisible();
  await expect(repPage.getByLabel(`Allocate to ${number}`)).toHaveCount(0);
  await expect(repPage.getByRole('note')).toContainText('opening balance of $300.00');
  await repPage.getByRole('button', { name: 'Auto-Allocate' }).click();
  await expect(repPage.getByLabel(`Allocate to NORMAL-${tag}`)).toHaveValue('50.00');
  await repPage.screenshot({ path: test.info().outputPath('rep-record-payment.png'), fullPage: true });
  await repPage.getByRole('button', { name: /Apply Payment/ }).click();
  const ask = repPage.getByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
  await expect(ask).toContainText('send the whole payment to the office');
  await repPage.screenshot({ path: test.info().outputPath('rep-asked-before-saving.png') });
  await ask.getByRole('button', { name: 'Record payment' }).click();
  await expect(repPage.getByText('Payment Applied Successfully')).toBeVisible();
  expect([paid(normal), paid(opening)]).toEqual(['5000', '0']);
  expect(await payDirectly(repPage, repAuth(), 'REP')).toMatch(/^false .*OPENING_BALANCE_OFFICE_ONLY/);
  // The own rep can still open the invoice (unchanged), with no way to settle it.
  await repPage.goto(`/invoices/${opening}`);
  await expect(repPage.getByText(number).first()).toBeVisible();
  await expect(repPage.getByRole('button', { name: 'Print…' })).toBeVisible();
  await expect(repPage.getByRole('button', { name: /Record payment|Apply credit/i })).toHaveCount(0);
  await repPage.screenshot({ path: test.info().outputPath('rep-opens-invoice.png') });

  for (const [role, total] of [['OFFICE', '10000'], ['TEST', '20000']] as const) {
    const { page } = await signIn(browser, baseURL!, role);
    await chooseFarm(page, '100', `${role}-${tag}`);
    await expect(page.getByRole('note')).toHaveCount(0);
    await page.getByRole('button', { name: 'Auto-Allocate' }).click();
    await expect(page.getByLabel(`Allocate to ${number}`)).toHaveValue('100.00');
    await page.getByRole('button', { name: /Apply Payment/ }).click();
    await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
    expect(paid(opening)).toBe(total);
    await page.context().close();
  }

  for (const role of ['DRIVER', 'APPLICATOR'] as const) {
    const { page, auth } = await signIn(browser, baseURL!, role);
    await page.goto('/payments');
    await expect(page.getByRole('combobox', { name: 'Customer' })).toHaveCount(0);
    expect(await payDirectly(page, auth(), role)).toMatch(/^false .*Not authorized/);
    await page.context().close();
  }
  expect(paid(opening)).toBe('20000');
  await repPage.context().close();
});
