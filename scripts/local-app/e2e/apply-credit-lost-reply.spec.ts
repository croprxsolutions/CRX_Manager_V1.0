import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// #4342: a credit saved while its reply was lost is finished, not repeated, after a reload, and a late list of credit
// memos never opens on another invoice. An admin and a sales rep use the screen; Office is refused. Invented data; the rows stay.
type Role = 'TEST' | 'REP' | 'OFFICE';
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

test('a credit whose reply was lost is applied once, and its window stays with its invoice', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(240_000);
  const who = (role: Role) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const [admin, rep, office] = [who('TEST'), who('REP'), who('OFFICE')];

  const seed = () => {
    const [farm, first, second, memo] = Array.from({ length: 4 }, () => randomUUID());
    const tag = farm.slice(0, 6).toUpperCase();
    const row = (id: string, number: string, type: string, cents: number) => `('${id}', '${number}-${tag}', '${farm}', '${type}', 'posted',
      CURRENT_DATE - 1, CURRENT_DATE + 29, ${cents}, '${admin}', '${rep}', '${admin}', now())`;
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${farm}', 'Invented Credit Farm ${tag}', true);
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id, posted_by, posted_at)
        VALUES ${row(first, 'FIRST', 'misc_charge', 30000)}, ${row(second, 'SECOND', 'misc_charge', 5000)}, ${row(memo, 'CREDIT', 'credit_memo', -10000)};
      COMMIT;`);
    return { first, second, memo, tag };
  };
  const applied = (id: string) => localSql(`SELECT count(*) || ' for ' || COALESCE(sum(amount_cents), 0) FROM public.credit_memo_applications WHERE target_invoice_id = '${id}';`);
  const heading = (page: Page, number: string) => expect(page.getByRole('heading', { name: new RegExp(number) }).first()).toBeVisible();
  const openCredit = async (page: Page) => {
    const main = page.getByRole('button', { name: 'Apply credit…' });
    const more = page.getByRole('button', { name: 'More actions' });
    await expect(main.or(more).first()).toBeVisible();
    if (await main.count()) return main.click();
    await more.click();
    await page.getByRole('menuitem', { name: 'Apply credit…' }).click();
  };

  for (const role of ['TEST', 'REP'] as const) {
    const { first, second, tag } = seed();
    const { page } = await signIn(browser, baseURL!, role);
    const dialog = page.getByRole('dialog', { name: 'Apply a credit memo?' });
    const amount = dialog.getByLabel('Amount to apply ($)');

    // The database saves the credit, but its reply never reaches the browser.
    const keys: string[] = [];
    let reaches = true;
    await page.route('**/rest/v1/rpc/apply_credit_memo_to_invoice', async (route) => {
      keys.push(route.request().postDataJSON().p_idempotency_key);
      if (keys.length === 3) return route.continue();
      if (reaches) await route.fetch();
      return route.abort('connectionreset');
    });
    await page.goto(`/invoices/${first}`);
    await heading(page, `FIRST-${tag}`);
    await openCredit(page);
    await amount.fill('40.00');
    await dialog.getByRole('button', { name: 'Apply Credit' }).click();
    await expect(dialog.getByText(/previous response was not confirmed/)).toBeVisible();
    expect(applied(first)).toBe('1 for 4000');

    await page.reload();
    await heading(page, `FIRST-${tag}`);
    await openCredit(page);
    await expect(amount).toBeDisabled();
    await expect(amount).toHaveValue('40.00');
    await page.screenshot({ path: test.info().outputPath(`${role}-after-reload.png`) });
    await dialog.getByRole('button', { name: 'Apply Credit' }).click();
    await expect(page.getByText('A $40.00 credit was already applied to this invoice', { exact: false }).first()).toBeVisible();
    expect(keys).toHaveLength(1); // the database already held it, so nothing was sent again
    expect(applied(first)).toBe('1 for 4000');

    // The credit list is slow, and the person moves to another invoice before it arrives.
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    let asked = false;
    await page.route(/\/rest\/v1\/invoices\?.*invoice_type=eq\.credit_memo/, async (route) => { asked = true; await held; await route.continue(); });
    await openCredit(page);
    await expect.poll(() => asked).toBe(true);
    await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, `/invoices/${second}`);
    await heading(page, `SECOND-${tag}`);
    const late = page.waitForResponse(/invoice_type=eq\.credit_memo/);
    release();
    await (await late).finished();
    await page.waitForTimeout(500);
    await expect(dialog).toHaveCount(0);
    await openCredit(page);
    await expect(amount).toHaveValue('50.00'); // this invoice's balance; the late list belonged to one that would show 60.00
    expect(applied(second)).toBe('0 for 0');

    // This time the request never reaches the database: finishing it sends the same request, and it is applied once.
    reaches = false;
    await amount.fill('20.00');
    await dialog.getByRole('button', { name: 'Apply Credit' }).click();
    await expect(dialog.getByText(/previous response was not confirmed/)).toBeVisible();
    expect(applied(second)).toBe('0 for 0');
    await page.reload();
    await heading(page, `SECOND-${tag}`);
    await openCredit(page);
    await expect(amount).toHaveValue('20.00');
    await dialog.getByRole('button', { name: 'Apply Credit' }).click();
    await expect(page.getByText('Applied $20.00 credit to this invoice').first()).toBeVisible();
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[1]);
    expect(applied(second)).toBe('1 for 2000');
    await page.context().close();
  }

  const { first, memo, tag } = seed();
  const { page, auth } = await signIn(browser, baseURL!, 'OFFICE');
  await page.goto(`/invoices/${first}`);
  await heading(page, `FIRST-${tag}`);
  await expect(page.getByRole('button', { name: 'Print…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply credit…' })).toHaveCount(0);
  const more = page.getByRole('button', { name: 'More actions' });
  if (await more.count()) {
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Apply credit…' })).toHaveCount(0);
  }
  const { origin, headers } = auth();
  const reply = await page.request.post(`${origin}/rest/v1/rpc/apply_credit_memo_to_invoice`, { headers, data: {
    p_credit_memo_id: memo, p_target_invoice_id: first, p_amount_cents: 1000, p_performed_by: office, p_idempotency_key: `office-${first}`,
  } });
  expect(reply.ok()).toBe(false);
  expect(await reply.text()).toContain('INSUFFICIENT_ROLE');
  expect(applied(first)).toBe('0 for 0');
  await page.context().close();
});
