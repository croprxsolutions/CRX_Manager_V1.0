import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// The blend ticket's own page asks for a rate's unit before it saves, and never fills in an older blank one.
// The invented rows stay in this checkout's own practice database: an invoice and its audit are never deleted.
test('a blend ticket page asks for the rate unit, then bills the unit picked', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(100_000);
  const admin = localSql("SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;");
  const [customer, field, first, second, ticket] = Array.from({ length: 5 }, () => randomUUID());
  const tag = customer.slice(0, 8);
  const chemA = `Invented Chem A ${tag}`;
  const chemB = `Invented Chem B ${tag}`;
  const product = (id: string, name: string) => `('${id}', '${name}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'fl oz', 20, 40, 40, 40, true)`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Farm ${tag}', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Invented Field ${tag}', 10);
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, rate_unit, current_cost,
      tier1_price, tier2_price, tier3_price, is_active) VALUES ${product(first, chemA)}, ${product(second, chemB)};
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status,
      ticket_date, total_acres, source, notes)
      VALUES ('${ticket}', 'Invented Blend ${tag}', '${admin}', '${customer}', 'completed', 'approved', 'unbilled', current_date, 10, 'manual', '');
    INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, sequence_order)
      VALUES ('${ticket}', '${first}', '${chemA}', 20, 'Pt', 2, 1);
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, planned_acres, actual_acres, sort_order)
      VALUES ('${ticket}', '${field}', '${customer}', 10, 10, 1);
    COMMIT;`);
  const storedLine = () => localSql(`SELECT product_name || ' | ' || rate_per_acre || ' | ' || coalesce(rate_per_acre_unit, 'no unit')
    FROM public.blend_ticket_products WHERE blend_ticket_id = '${ticket}';`);
  const rateUnit = (name: string) => page.getByRole('combobox', { name: `Rate unit per acre for ${name}` });
  const save = page.getByRole('button', { name: 'Save Changes' });
  // The save's own full words: the invoice refusal starts the same way and may still be on screen.
  const asked = (name: string) => page.getByText(`Pick the rate unit (per acre) for: ${name}. The invoice is worked out from the rate and its unit.`).first();

  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/blend-tickets/${ticket}`);

  // An older line opens as it was saved, and is asked for only at save.
  await expect(rateUnit(chemA)).toHaveValue('');
  await expect(asked(chemA)).toHaveCount(0);

  // Invoicing it without saving first is refused too, and nothing is made.
  const invoice = page.getByRole('button', { name: 'Create Invoice' });
  const createInvoice = async (remindsToFile: boolean) => {
    await expect(invoice).toBeEnabled();
    await invoice.click();
    await expect(page.getByRole('alertdialog')).toContainText('This will create a draft invoice');
    await expect(page.getByRole('alertdialog').getByText(/This ticket has no application record\./)).toHaveCount(remindsToFile ? 1 : 0);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Create Invoice' }).click();
  };
  await createInvoice(false);
  await expect(page.getByText(`Nothing was invoiced. Pick the rate unit (per acre) for: ${chemA}.`).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('ticket-invoice-refused.png') });
  expect(localSql(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${ticket}';`)).toBe('0');

  await save.click();
  await expect(asked(chemA)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('ticket-page-asks-rate-unit.png'), fullPage: true });
  expect(storedLine()).toBe(`${chemA} | 2 | no unit`);

  await rateUnit(chemA).selectOption('Pt');
  await save.click();
  await expect.poll(storedLine).toBe(`${chemA} | 2 | Pt`);

  // The picked unit belongs to the first product, so another product asks again.
  await expect(save).toBeEnabled();
  const picker = page.locator(`input[value*="${chemA}"]`);
  await picker.fill(chemB);
  await page.getByRole('option', { name: new RegExp(chemB) }).click();
  await expect(rateUnit(chemB)).toHaveValue('');
  await save.click();
  await expect(asked(chemB)).toBeVisible();
  expect(storedLine()).toBe(`${chemA} | 2 | Pt`);
  await rateUnit(chemB).selectOption('Pt');
  await save.click();
  await expect.poll(storedLine).toBe(`${chemB} | 2 | Pt`);

  await createInvoice(true);
  await expect.poll(() => localSql(`SELECT string_agg(x.quantity::numeric(12,2) || ' ' || x.extended_cents, ', ') || ' = ' || i.total_amount_cents
    FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE i.blend_ticket_id = '${ticket}' GROUP BY i.id;`))
    .toBe('2.50 10000 = 10000');
});
