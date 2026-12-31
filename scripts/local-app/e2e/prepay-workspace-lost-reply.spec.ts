import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// #4309, #4796: a prepay batch saved while its reply was lost is finished, not repeated, and a late reply never changes another
// customer's page. An admin and Office use the screen; a sales rep has no Prepay page. Invented data; the rows stay.
type Role = 'TEST' | 'OFFICE' | 'REP';

async function signIn(browser: Browser, baseURL: string, role: Role): Promise<Page> {
  const page = await (await browser.newContext({ baseURL })).newPage();
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.waitForLoadState('networkidle');
  return page;
}

test('a prepay save whose reply was lost is applied once, and stays with its customer', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(240_000);
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';`);

  const seed = (name: string) => {
    const [farm, invoice, credit] = Array.from({ length: 3 }, () => randomUUID());
    const tag = `${name}-${farm.slice(0, 6).toUpperCase()}`;
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name, is_active, prepay_balance_cents) VALUES ('${farm}', 'Invented ${tag}', true, 50000);
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id, posted_by, posted_at)
        VALUES ('${invoice}', 'INV-${tag}', '${farm}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 30000, '${admin}', '${admin}', '${admin}', now());
      INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, source_type)
        VALUES ('${credit}', '${farm}', '2027', 50000, 50000, 'check', '${admin}', 'check');
      COMMIT;`);
    // Records, invoice balance, credit balance, customer balance.
    const state = () => localSql(`SELECT (SELECT count(*) FROM public.prepay_applications WHERE prepay_credit_id = '${credit}') || ' | '
      || (SELECT balance_cents FROM public.invoices WHERE id = '${invoice}') || ' | ' || (SELECT balance_cents FROM public.prepay_credits WHERE id = '${credit}')
      || ' | ' || (SELECT prepay_balance_cents FROM public.customers WHERE id = '${farm}');`);
    return { farm, name: `Invented ${tag}`, number: `INV-${tag}`, state };
  };

  for (const role of ['TEST', 'OFFICE'] as const) {
    const [first, second] = [seed('FIRST'), seed('SECOND')];
    const page = await signIn(browser, baseURL!, role);
    const stage = async (number: string, amount: string, on = page) => {
      await on.getByRole('button', { name: 'Apply', exact: true }).click();
      await on.getByLabel(`Amount for ${number}`).fill(amount);
      await on.getByRole('button', { name: 'Stage Allocations' }).click();
    };
    const save = page.getByRole('button', { name: 'Save Allocations' });
    const finish = page.getByRole('button', { name: 'Finish this save' });
    const customer = page.getByLabel('Customer', { exact: true });

    const keys: string[] = [];
    let mode: 'lose the reply' | 'lose the request' | 'hold the reply' | 'normal' = 'lose the reply';
    let release = () => {};
    await page.route('**/rest/v1/rpc/batch_apply_prepayments', async (route) => {
      keys.push(route.request().postDataJSON().p_idempotency_key);
      if (mode === 'normal') return route.continue();
      if (mode === 'lose the request') return route.abort('connectionreset');
      // Ready before the database commits, so a release can never come too early.
      const held = new Promise<void>((done) => { release = done; });
      const response = await route.fetch();
      if (mode === 'lose the reply') return route.abort('connectionreset');
      await held;
      return route.fulfill({ response });
    });

    // The database applies the prepay, but its reply never arrives. Enough is left for a second one to go through.
    await page.goto(`/prepay?customer=${first.farm}`);
    await stage(first.number, '40.00');
    await save.click();
    await expect(finish).toBeVisible();
    expect(first.state()).toBe('1 | 26000 | 46000 | 46000');

    // Another tab of the page and back, then a reload: the save is still there and nothing else can be staged.
    await page.getByRole('tab', { name: 'Prepay Credits' }).click();
    await page.getByRole('tab', { name: 'Apply to Invoices' }).click();
    await expect(finish).toBeVisible();
    await page.reload();
    await expect(finish).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath(`${role}-after-reload.png`), fullPage: true });
    await page.goto(`/prepay?customer=${second.farm}`);
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: `Open ${first.name}` }).click();
    mode = 'normal';
    await finish.click();
    await expect(page.getByText(`Already recorded for ${first.name}: $40.00 across 1 allocation(s)`, { exact: false }).first()).toBeVisible();
    await expect(finish).toHaveCount(0);
    expect(keys).toHaveLength(1); // the database already held it, so nothing was sent again
    expect(first.state()).toBe('1 | 26000 | 46000 | 46000');

    // This time the request never reaches the database: finishing it applies it, once.
    mode = 'lose the request';
    await stage(first.number, '20.00');
    await save.click();
    await expect(finish).toBeVisible();
    expect(first.state()).toBe('1 | 26000 | 46000 | 46000');
    await page.reload();
    mode = 'normal';
    await finish.click();
    await expect(page.getByText(`Applied $20.00 across 1 allocation(s) for ${first.name}`).first()).toBeVisible();
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(first.state()).toBe('2 | 24000 | 44000 | 44000');

    // A slow save: everything is locked, and its late reply does not change the customer opened meanwhile.
    mode = 'hold the reply';
    await stage(first.number, '10.00');
    await save.click();
    await expect.poll(() => first.state()).toBe('3 | 23000 | 43000 | 43000');
    await expect(customer).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reset' })).toBeDisabled();
    await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, `/prepay?customer=${second.farm}`);
    await expect(page.getByText(second.number).first()).toBeVisible();
    await expect(page.getByText(/still being saved/)).toBeVisible();
    // A second real tab offers that running save, but only one tab sends at a time.
    const waiting = await page.context().newPage();
    await waiting.goto(`/prepay?customer=${first.farm}`);
    await waiting.getByRole('button', { name: 'Finish this save' }).click();
    await expect(waiting.getByText(/another CRX tab is still saving prepay/).first()).toBeVisible();
    await waiting.screenshot({ path: test.info().outputPath(`${role}-other-tab-waits.png`), fullPage: true });
    await waiting.close();
    expect(first.state()).toBe('3 | 23000 | 43000 | 43000');
    release();
    await expect(page.getByText(`Applied $10.00 across 1 allocation(s) for ${first.name}`).first()).toBeVisible();
    await expect(customer).toBeEnabled();
    await expect(page.getByText(second.number).first()).toBeVisible();
    await expect(page.getByText(first.number)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath(`${role}-other-customer.png`), fullPage: true });
    mode = 'normal';
    await stage(second.number, '5.00');
    await save.click();
    await expect(page.getByText(`Applied $5.00 across 1 allocation(s) for ${second.name}`).first()).toBeVisible();
    expect(second.state()).toBe('1 | 29500 | 49500 | 49500');
    expect(first.state()).toBe('3 | 23000 | 43000 | 43000');

    // Two real browser tabs. The other one finishes the save this one lost, and this one stops offering it.
    const other = await page.context().newPage();
    mode = 'lose the reply';
    await stage(second.number, '7.00');
    await save.click();
    await expect(finish).toBeVisible();
    await other.goto(`/prepay?customer=${second.farm}`);
    await other.getByRole('button', { name: 'Finish this save' }).click();
    await expect(other.getByText(`Already recorded for ${second.name}: $7.00 across 1 allocation(s)`, { exact: false }).first()).toBeVisible();
    await expect(finish).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
    expect(second.state()).toBe('2 | 28800 | 48800 | 48800');

    // The same amount staged in both: when the other tab saves it, this one no longer offers to.
    mode = 'normal';
    await stage(second.number, '3.00');
    await expect(save).toBeEnabled();
    await stage(second.number, '3.00', other);
    await other.getByRole('button', { name: 'Save Allocations' }).click();
    await expect(other.getByText(`Applied $3.00 across 1 allocation(s) for ${second.name}`).first()).toBeVisible();
    await expect(save).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
    expect(second.state()).toBe('3 | 28500 | 48500 | 48500');
    await page.context().close();
  }

  const rep = await signIn(browser, baseURL!, 'REP');
  await rep.goto('/prepay');
  await rep.waitForLoadState('networkidle');
  await expect(rep.getByLabel('Customer', { exact: true })).toHaveCount(0);
  await expect(rep.getByRole('button', { name: 'Save Allocations' })).toHaveCount(0);
  await rep.context().close();
});
