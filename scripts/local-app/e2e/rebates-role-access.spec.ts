import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { formatExactCents } from '../../../src/lib/money';
import { localSql } from './local-db';

test('sales rep can save a pending claim for a billed customer unless Rebates is hidden', async ({ page }) => {
  test.setTimeout(120_000);
  const email = process.env.LOCAL_TEST_EMAIL!;
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  const previousDeniedPages = localSql(`SELECT quote_nullable(denied_pages::text) FROM public.profiles WHERE id = '${actor}';`);

  const programId = randomUUID();
  const customerId = randomUUID();
  const otherActor = randomUUID();
  const primaryId = randomUUID();
  const orderId = randomUUID();
  const suffix = programId.slice(0, 8);
  const program = `Invented Rebate Program ${suffix}`;
  const farm = `Invented Other Customer ${suffix}`;
  const existingClaim = `INVENTED-${suffix}`;
  const orderNumber = `INVENTED-REBATE-${suffix}`;
  const existingPending = BigInt(localSql(`SELECT COALESCE(SUM(claim_amount_cents), 0)
    FROM public.rebate_claims WHERE status IN ('pending', 'submitted');`));

  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, email) VALUES ('${otherActor}', '${otherActor}@fixture.example.test');
      INSERT INTO public.profiles (id, email, full_name, role, is_active)
        VALUES ('${otherActor}', '${otherActor}@fixture.example.test', 'Invented Other Rep', 'sales_rep', true);
      UPDATE public.profiles SET role = 'sales_rep', denied_pages = '{}' WHERE id = '${actor}';
      INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES
        ('${customerId}', '${farm}', '${otherActor}'), ('${primaryId}', 'Invented Primary Customer ${suffix}', '${actor}');
      INSERT INTO public.orders (id, order_number, customer_id, status)
        VALUES ('${orderId}', '${orderNumber}', '${primaryId}', 'confirmed');
      INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents)
        VALUES ('${orderId}', '${customerId}', '${farm}', 40, 4000);
      SET LOCAL session_replication_role = origin;
      INSERT INTO public.rebate_programs (id, program_name, manufacturer, season, start_date, end_date)
        VALUES ('${programId}', '${program}', 'Invented Manufacturer', EXTRACT(YEAR FROM CURRENT_DATE)::int, CURRENT_DATE - 7, CURRENT_DATE + 7);
      INSERT INTO public.rebate_claims (program_id, customer_id, claim_number, quantity, claim_amount_cents, created_by)
        VALUES ('${programId}', '${customerId}', '${existingClaim}', 3, 4521, '${otherActor}');
      COMMIT;`);

    await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
      async dialog => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    const rebateRequests: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (/\/rest\/v1\/rebate_(programs|claims)$/.test(path)) rebateRequests.push(path);
    });
    await page.goto('/rebates');
    await expect(page.getByText(program, { exact: true })).toBeVisible();
    const pendingTotal = page.getByText('Pending Claims', { exact: true }).locator('../..');
    await expect(pendingTotal.getByText(formatExactCents(existingPending + 4521n), { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /add program|edit program|delete program/i })).toHaveCount(0);
    await page.getByRole('button', { name: 'Claims', exact: true }).click();
    const otherClaim = page.getByRole('row').filter({ hasText: existingClaim });
    await expect(otherClaim.getByRole('cell', { name: farm })).toBeVisible();
    await expect(otherClaim.getByRole('cell', { name: '$45.21' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Actions', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'New Claim', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Rebate Claim' });
    await dialog.locator('select').filter({ has: page.getByRole('option', { name: 'Select program...' }) }).selectOption(programId);
    await dialog.locator('select').filter({ has: page.getByRole('option', { name: farm, exact: true }) }).selectOption(customerId);
    await dialog.locator('select').filter({ has: page.getByRole('option', { name: orderNumber, exact: true }) }).selectOption(orderId);
    await dialog.getByLabel('Quantity *').fill('2');
    const amount = dialog.getByLabel('Claim Amount ($) *');
    const submit = dialog.getByRole('button', { name: 'Create Claim', exact: true });
    for (const value of ['-32.17', '0']) {
      await amount.fill(value);
      await submit.click();
      await expect(dialog).toBeVisible();
    }
    await expect(page.getByText(/Claim amount must be more than \$0\.00/).last()).toBeVisible();
    await amount.fill('32.17');
    await dialog.getByLabel('Quantity *').fill('2.125');
    await submit.click();
    await expect(page.getByText(/up to two decimal places/)).toBeVisible();
    await dialog.getByLabel('Quantity *').fill('2.25');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/rpc/create_rebate_claim'));
    await submit.click();
    expect((await saved).ok()).toBe(true);
    await expect(dialog).toBeHidden();

    const claimNumber = localSql(`SELECT claim_number FROM public.rebate_claims WHERE program_id = '${programId}'
      AND created_by = '${actor}' AND status = 'pending' AND claim_amount_cents = 3217 AND quantity = 2.25
      AND customer_id = '${customerId}' AND order_id = '${orderId}';`);
    expect(claimNumber).toMatch(/^RC-\d{4}-\d+$/);
    await page.reload();
    await page.getByRole('button', { name: 'Claims', exact: true }).click();
    const newClaim = page.getByRole('row').filter({ hasText: claimNumber });
    await expect(newClaim.getByRole('cell', { name: '$32.17' })).toBeVisible();
    await expect(newClaim.getByText('pending', { exact: true })).toBeVisible();
    await expect(newClaim.getByRole('button', { name: /submit|approve|delete|mark paid/i })).toHaveCount(0);
    expect(rebateRequests.some(path => path.endsWith('/rebate_programs'))).toBe(true);
    expect(rebateRequests.some(path => path.endsWith('/rebate_claims'))).toBe(true);

    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET denied_pages = ARRAY['rebates'] WHERE id = '${actor}';
      COMMIT;`);
    rebateRequests.length = 0;
    await page.goto('/rebates');
    await expect(page).toHaveURL(url => url.pathname === '/');
    await expect(page.getByRole('link', { name: 'Rebates', exact: true })).toHaveCount(0);
    expect(rebateRequests).toEqual([]);
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.idempotency_keys WHERE operation = 'create_rebate_claim'
        AND result->>'claim_id' IN (SELECT id::text FROM public.rebate_claims WHERE program_id = '${programId}');
      DELETE FROM public.activity_feed WHERE performed_by = '${actor}'
        AND event_type = 'rebate_claim_created'
        AND description IN (SELECT 'Rebate claim ' || claim_number || ' created'
          FROM public.rebate_claims WHERE program_id = '${programId}');
      DELETE FROM public.rebate_claims WHERE program_id = '${programId}';
      DELETE FROM public.rebate_programs WHERE id = '${programId}';
      DELETE FROM public.order_shares WHERE order_id = '${orderId}';
      DELETE FROM public.orders WHERE id = '${orderId}';
      DELETE FROM public.customers WHERE id IN ('${customerId}', '${primaryId}');
      UPDATE public.profiles SET role = 'admin', denied_pages = ${previousDeniedPages}::text[] WHERE id = '${actor}';
      DELETE FROM public.profiles WHERE id = '${otherActor}';
      DELETE FROM auth.users WHERE id = '${otherActor}';
      COMMIT;`);
  }
});
