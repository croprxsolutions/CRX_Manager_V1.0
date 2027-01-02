import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// A recipe's rate unit is asked for, and a service switched off before the invoice still bills its fee.
// The invented rows stay in this checkout's own practice database: an invoice and its audit are never deleted.
test('a recipe ticket asks for its rate unit, then bills it with a switched-off service fee', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(100_000);
  const admin = localSql("SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;");
  const [customer, field, product, recipe, service, otherOff] = Array.from({ length: 6 }, () => randomUUID());
  const tag = customer.slice(0, 8);
  const chem = `Invented Chem ${tag}`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Farm ${tag}', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Invented Field ${tag}', 10);
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, rate_unit, current_cost,
      tier1_price, tier2_price, tier3_price, is_active)
      VALUES ('${product}', '${chem}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'fl oz', 20, 40, 40, 40, true);
    INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES ('${recipe}', 'Recipe ${tag}', 'generic', '${admin}');
    INSERT INTO public.blend_recipe_items (recipe_id, product_id, product_name, quantity, unit, rate_per_acre, sort_order)
      VALUES ('${recipe}', '${product}', '${chem}', 20, 'pt', 2, 0);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, created_by) VALUES
      ('${service}', 'Invented Spraying ${tag}', 900, 300, true, '${admin}'),
      ('${otherOff}', 'Invented Old Service ${tag}', 900, 300, false, '${admin}');
    COMMIT;`);

  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/blend-tickets');
  await page.getByRole('button', { name: 'Create Manual' }).first().click();

  await page.getByPlaceholder('Select Customer').fill(tag);
  await page.getByRole('option', { name: `Invented Farm ${tag}` }).click();
  await page.getByLabel('Total Acres').fill('10');
  await page.locator('select').filter({ hasText: '-- Choose a recipe --' }).selectOption(recipe);
  const rateUnit = page.getByRole('combobox', { name: `Rate unit per acre for ${chem}` });
  await expect(rateUnit).toHaveValue('');
  await page.getByRole('button', { name: 'Create Ticket' }).click();
  // Shown in the form, and as a pop-up that is in view from the button.
  const asked = page.getByText(`Pick the rate unit (per acre) for: ${chem}.`);
  await expect(asked).toHaveCount(2);
  await expect(asked.last()).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('rate-unit-asked.png'), fullPage: true });
  expect(localSql(`SELECT count(*) FROM public.blend_tickets WHERE customer_id = '${customer}';`)).toBe('0');

  await rateUnit.selectOption('Pt');
  await page.getByRole('button', { name: 'Create Ticket' }).click();
  await expect.poll(() => localSql(`SELECT p.rate_per_acre || ' ' || p.rate_per_acre_unit FROM public.blend_ticket_products p
    JOIN public.blend_tickets t ON t.id = p.blend_ticket_id WHERE t.customer_id = '${customer}';`)).toBe('2 Pt');

  const ticket = localSql(`SELECT id FROM public.blend_tickets WHERE customer_id = '${customer}';`);
  localSql(`BEGIN;
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, planned_acres, actual_acres, sort_order)
      VALUES ('${ticket}', '${field}', '${customer}', 10, 10, 1);
    UPDATE public.blend_tickets SET application_service_id = '${service}', review_status = 'approved' WHERE id = '${ticket}';
    UPDATE public.application_services SET is_active = false WHERE id = '${service}';
    COMMIT;`);

  await page.goto(`/blend-tickets/${ticket}`);
  const picker = page.getByRole('combobox', { name: 'Application Service' });
  await expect(picker.locator('option:checked')).toHaveText(`Invented Spraying ${tag} (switched off)`);
  await expect(picker.locator('option', { hasText: `Invented Old Service ${tag}` })).toHaveCount(0);
  await picker.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('switched-off-service-named.png') });

  await page.getByRole('button', { name: 'Create Invoice' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Create Invoice' }).click();
  await expect.poll(() => localSql(`SELECT string_agg(x.quantity::numeric(12,2) || ' ' || x.extended_cents, ', ' ORDER BY x.sort_order)
    || ' = ' || i.total_amount_cents FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id
    WHERE i.blend_ticket_id = '${ticket}' GROUP BY i.id;`)).toBe('2.50 10000, 10.00 9000 = 19000');
});
