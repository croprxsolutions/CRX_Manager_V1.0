import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

/**
 * What staff see before they collect, post or apply money for the payers of one sale: the credits beside the balance,
 * every payer a split Post bills, where leftover money came from, and that a prepay label is only a note. Invented data only.
 */
test('the money already on file, a split Post and a prepay credit are named before anything is saved', async ({ page }, info) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(150_000);
  const [payerA, payerB, checkFarm, labelFarm, group, splitA, splitB, owedB, memoB, owedCheck, owedLabel, chemical, parts] = Array.from({ length: 13 }, () => randomUUID());
  const tag = group.slice(0, 8);
  const farms = [payerA, payerB, checkFarm, labelFarm].map((id) => `'${id}'`).join(',');
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}' AND role = 'admin';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);
  const invoice = (id: string, number: string, farm: string, type: string, status: string, cents: number, groupId: string | null) => `
    ('${id}', '${number}-${tag}', '${farm}', '${type}', '${status}', (now() AT TIME ZONE 'America/Chicago')::date, (now() AT TIME ZONE 'America/Chicago')::date + 30, ${cents}, '${admin}', '${admin}',
     ${groupId ? `'${groupId}'` : 'NULL'}, ${status === 'posted' ? `'${admin}', now()` : 'NULL, NULL'})`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, prepay_balance_cents) VALUES
      ('${payerA}', 'Invented Payer A ${tag}', true, 0), ('${payerB}', 'Invented Payer B ${tag}', true, 0),
      ('${checkFarm}', 'Invented Check Farm ${tag}', true, 0), ('${labelFarm}', 'Invented Label Farm ${tag}', true, 5000);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents,
      created_by, salesman_id, invoice_group_id, posted_by, posted_at) VALUES
      ${invoice(splitA, 'SPLIT1', payerA, 'chemical_sale', 'draft', 10000, group)}, ${invoice(splitB, 'SPLIT2', payerB, 'chemical_sale', 'draft', 6328, group)},
      ${invoice(owedB, 'OWED', payerB, 'chemical_sale', 'posted', 4708, null)}, ${invoice(memoB, 'MEMO', payerB, 'credit_memo', 'posted', -1978, null)},
      ${invoice(owedCheck, 'CHECK', checkFarm, 'chemical_sale', 'posted', 16380, null)}, ${invoice(owedLabel, 'LABEL', labelFarm, 'chemical_sale', 'posted', 9000, null)};
    INSERT INTO public.invoice_items (invoice_id, charge_type, description, quantity, unit_price_cents, extended_cents, sort_order) VALUES
      ('${splitA}', 'freight', 'Invented freight', 1, 10000, 10000, 0), ('${splitB}', 'freight', 'Invented freight', 1, 6328, 6328, 0);
    INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, source_type, source_reference, reference_number, bucket_label) VALUES
      ('${chemical}', '${labelFarm}', 2027, 3500, 3500, 'check', '${admin}', 'check', 'CK-${tag}', 'CK-${tag}', 'Chemical'),
      ('${parts}', '${labelFarm}', 2027, 1500, 1500, 'check', '${admin}', 'check', 'CK-${tag}', 'CK-${tag}', 'Parts/Service');
    COMMIT;`);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
  const pickPayer = async (name: string) => {
    await page.goto('/payments');
    await page.getByRole('combobox', { name: 'Customer' }).fill(name);
    await page.getByRole('option', { name: new RegExp(name) }).click();
  };
  try {
    await page.goto('/login');
    await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    // 1. The credit memo shows beside the balance before collection, and the customer's card calls its figures by name.
    await pickPayer(`Invented Payer B ${tag}`);
    const account = page.getByRole('region', { name: 'Account balance' });
    await expect(account).toContainText('Open invoices:$47.08');
    await expect(account).toContainText('Unapplied prepay:$0.00');
    await expect(account).toContainText('Open credit memos:$19.78');
    await expect(account).toContainText('Net account balance:$27.30');
    await shot('payment-entry-credit');
    await page.goto(`/customers/${payerB}`);
    await expect(page.getByText('AR after credit memos $27.30')).toBeVisible();
    await expect(page.getByText('No credit limit')).toBeVisible();
    await shot('customer-card');

    // 2. A split Post names both payers and totals before it posts both.
    await page.goto(`/invoices/${splitA}`);
    await page.getByRole('button', { name: 'Post invoice…' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Post all 2 invoices in this split?' });
    await expect(confirm).toContainText(`Invented Payer A ${tag} $100.00 (SPLIT1-${tag}); Invented Payer B ${tag} $63.28 (SPLIT2-${tag}). Total $163.28.`);
    await shot('split-post-confirm');
    const statuses = () => localSql(`SELECT string_agg(status, ',' ORDER BY invoice_number) FROM public.invoices WHERE invoice_group_id = '${group}';`);
    expect(statuses()).toBe('draft,draft');
    const reply = page.waitForResponse((r) => r.url().includes('/rpc/post_invoice_group'));
    await confirm.getByRole('button', { name: 'Post all 2 invoices' }).click();
    expect(await (await reply).text()).toContain('posted_invoice_ids');
    await expect.poll(statuses).toBe('posted,posted');

    // 3. A $180.00 check on a $163.80 invoice leaves $16.20, named by its own check number where it is applied.
    await pickPayer(`Invented Check Farm ${tag}`);
    await page.getByText(`CHECK-${tag}`).waitFor();
    await expect(account).toHaveCount(0);
    await page.getByLabel('Check Amount').fill('180.00');
    await page.getByLabel('Check #').fill(`SIM-${tag}`);
    await page.getByRole('button', { name: /Pay full balance/ }).click();
    await page.getByRole('button', { name: /Apply Payment/ }).click();
    await expect(page.getByText('Payment Applied Successfully')).toBeVisible();
    await page.goto(`/prepay?tab=workspace&customer=${checkFarm}`);
    await expect(page.getByText(new RegExp(`^Left over from check #SIM-${tag}, received \\d`))).toBeVisible();
    await expect(page.getByText('$16.20 remaining')).toBeVisible();
    await shot('prepay-origin');

    // 4. The label is explained before staging; $35.00 on one label leaves the other's $15.00, and Reset saves nothing.
    await page.goto(`/prepay?tab=workspace&customer=${labelFarm}`);
    await expect(page.getByText(/are notes about what the money is for/)).toBeVisible();
    await page.getByRole('button', { name: 'Apply', exact: true }).last().click();
    await expect(page.getByText(/“Parts\/Service” is only a note|“Chemical” is only a note/)).toBeVisible();
    await shot('prepay-label-note');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('.bg-gray-50', { hasText: 'Chemical' }).getByRole('button', { name: 'Apply' }).click();
    await page.getByLabel(`Amount for LABEL-${tag}`).fill('35.00');
    await page.getByRole('button', { name: /Stage Allocations/ }).click();
    await expect(page.getByText('(-$35.00 staged)')).toBeVisible();
    await expect(page.getByText('$15.00 remaining')).toBeVisible();
    await shot('prepay-staged');
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByText('$50.00 remaining')).toBeVisible();
    expect(localSql(`SELECT string_agg(balance_cents::text, ',' ORDER BY balance_cents) FROM public.prepay_credits WHERE customer_id = '${labelFarm}';`)).toBe('1500,3500');
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.financial_audit_log WHERE entity_id IN (${farms})
        OR entity_id IN (SELECT id FROM public.invoices WHERE customer_id IN (${farms}))
        OR entity_id IN (SELECT id FROM public.allocation_sets WHERE customer_id IN (${farms}))
        OR entity_id IN (SELECT id FROM public.prepay_credits WHERE customer_id IN (${farms}));
      DELETE FROM public.invoice_line_allocations WHERE invoice_id IN (SELECT id FROM public.invoices WHERE customer_id IN (${farms}));
      DELETE FROM public.prepay_credits WHERE customer_id IN (${farms});
      DELETE FROM public.allocation_sets WHERE customer_id IN (${farms});
      DELETE FROM public.activity_feed WHERE customer_id IN (${farms});
      DELETE FROM public.invoice_items WHERE invoice_id IN (SELECT id FROM public.invoices WHERE customer_id IN (${farms}));
      DELETE FROM public.invoices WHERE customer_id IN (${farms});
      DELETE FROM public.customers WHERE id IN (${farms});
      COMMIT;`);
  }
});
