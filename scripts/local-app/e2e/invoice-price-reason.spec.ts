import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Decisions 8 + 15 screen, walked on the local test copy with invented data, at the six widths of the approved design
// (desktop 1440, iPad 1180 and 820, phones 430, 390, 360): an order-linked draft line shows "Booked at $40.00"; a
// changed price asks why once its box is left; Save with an empty reason is stopped on the screen; a rep's price under
// the kept cost is refused by the database and the line keeps a red "Needs an admin" note.
const run = Date.now();
const ids = {
  herb: randomUUID(), oil: randomUUID(), customer: randomUUID(), quote: randomUUID(), section: randomUUID(), quoteItem: randomUUID(),
  order: randomUUID(), herbLine: randomUUID(), oilLine: randomUUID(), delivery: randomUUID(), invoice: randomUUID(),
};
const herbName = `Atrazine ${run} (invented)`;
const oilName = `Crop oil ${run} (invented)`;
const WIDTHS = [[1440, 900], [1180, 820], [820, 1180], [430, 932], [390, 844], [360, 780]] as const;
const sql = (s: string) => s.replaceAll("'", "''");

async function signIn(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
const me = () => localSql(`SELECT id::text FROM auth.users WHERE email = '${sql(process.env.LOCAL_TEST_EMAIL!)}'`);
const roleNow = () => localSql(`SELECT role FROM public.profiles WHERE id = '${me()}'`);
const setRole = (role: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET role = '${sql(role)}' WHERE id = '${me()}'; COMMIT;`);
// Removes this run's fixtures (owner, triggers lifted), so repeated runs leave nothing behind.
const cleanUp = () => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  DELETE FROM public.invoice_items WHERE invoice_id = '${ids.invoice}';
  DELETE FROM public.financial_audit_log WHERE entity_id = '${ids.invoice}';
  DELETE FROM public.invoices WHERE id = '${ids.invoice}';
  DELETE FROM public.delivery_items WHERE delivery_id = '${ids.delivery}';
  DELETE FROM public.deliveries WHERE id = '${ids.delivery}';
  DELETE FROM public.order_items WHERE order_id = '${ids.order}';
  DELETE FROM public.orders WHERE id = '${ids.order}';
  DELETE FROM public.quote_items WHERE quote_id = '${ids.quote}';
  DELETE FROM public.quote_sections WHERE quote_id = '${ids.quote}';
  DELETE FROM public.quotes WHERE id = '${ids.quote}';
  DELETE FROM public.customers WHERE id = '${ids.customer}';
  DELETE FROM public.product_change_history WHERE product_id IN ('${ids.herb}', '${ids.oil}');
  DELETE FROM public.products WHERE id IN ('${ids.herb}', '${ids.oil}');
  COMMIT;`);

// A booking line (Herbicide 10 gal at $40.00, kept cost $36.47) and a plain sale line (Crop oil 5 gal at $15.00),
// delivered, on a draft invoice; Herbicide's catalog cost has since risen to $41.47. Seeded as the database owner with
// triggers lifted, like app.mjs seed.
function seed() {
  const user = me();
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active, current_cost, tier1_price)
      VALUES ('${ids.herb}', '${herbName}', 'Herbicide', 'liquid', 'Gal', 'gal', true, 41.47, 45.00),
             ('${ids.oil}', '${oilName}', 'Adjuvant', 'liquid', 'Gal', 'gal', true, 9.00, 15.00);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${ids.customer}', 'Price Reason Farm ${run}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status)
      VALUES ('${ids.quote}', 'Q-D815-${run}', '${ids.customer}', '${user}', '${user}', 'accepted');
    INSERT INTO public.quote_sections (id, quote_id, section_name) VALUES ('${ids.section}', '${ids.quote}', 'Products');
    INSERT INTO public.quote_items (id, quote_id, section_id, product_id, price_per_unit, current_cost, total_units_needed, unit_size)
      VALUES ('${ids.quoteItem}', '${ids.quote}', '${ids.section}', '${ids.herb}', 40, 36.47, 10, 'gal');
    INSERT INTO public.orders (id, order_number, quote_id, customer_id, status, salesman_id, order_date)
      VALUES ('${ids.order}', 'SO-D815-${run}', '${ids.quote}', '${ids.customer}', 'fulfilled', '${user}', CURRENT_DATE);
    INSERT INTO public.order_items (id, order_id, product_id, quote_item_id, product_name, price_per_unit, cost_per_unit, cost_at_time_cents,
        total_units_needed, unit_size, total_price, quantity_delivered, quantity_remaining, sort_order)
      VALUES ('${ids.herbLine}', '${ids.order}', '${ids.herb}', '${ids.quoteItem}', '${herbName}', 40, 36.47, 3647, 10, 'gal', 400, 10, 0, 0),
             ('${ids.oilLine}', '${ids.order}', '${ids.oil}', NULL, '${oilName}', 15, 9.00, 900, 5, 'gal', 75, 5, 0, 1);
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, scheduled_date, completed_at)
      VALUES ('${ids.delivery}', 'DL-D815-${run}', '${ids.order}', '${ids.customer}', '${user}', 'completed', CURRENT_DATE, now());
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      VALUES ('${ids.delivery}', '${ids.herbLine}', '${ids.herb}', 10, 10, 'gal'), ('${ids.delivery}', '${ids.oilLine}', '${ids.oil}', 5, 5, 'gal');
    INSERT INTO public.invoices (id, invoice_number, order_id, delivery_id, customer_id, invoice_type, status, salesman_id, created_by,
        invoice_date, total_amount_cents, balance_cents)
      VALUES ('${ids.invoice}', 'INV-D815-${run}', '${ids.order}', '${ids.delivery}', '${ids.customer}', 'chemical_sale', 'draft', '${user}', '${user}',
        CURRENT_DATE, 47500, 47500);
    INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, unit_size)
      VALUES ('${ids.invoice}', '${ids.herbLine}', '${ids.herb}', '${herbName}', 10, 4000, 40000, 3647, 0, 'gal'),
             ('${ids.invoice}', '${ids.oilLine}', '${ids.oil}', '${oilName}', 5, 1500, 7500, 900, 1, 'gal');
    COMMIT;`);
}

async function priceBox(page: Page, name: string, value: string) {
  const box = page.getByRole('textbox', { name: `Unit price for ${name}` });
  await box.fill(value);
  await box.blur();
}

test('a draft price change shows the booked price, asks why, and keeps a rep under cost for an admin (decisions 8 + 15)', async ({ page }) => {
  test.setTimeout(600_000);
  const originalRole = roleNow();
  seed();
  await signIn(page);
  const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
  try {
    for (const [width, height] of WIDTHS) {
      await page.setViewportSize({ width, height });
      // A: the booked and ordered prices; a raise and a change on the sale line ask why.
      setRole('admin');
      await page.goto(`/invoices/${ids.invoice}`);
      await expect(page.getByText('Booked at $40.00')).toBeVisible();
      await expect(page.getByText('Ordered at $15.00')).toBeVisible();
      await priceBox(page, herbName, '42.00');
      await priceBox(page, oilName, '16.00');
      await page.getByRole('textbox', { name: 'Why $42.00, not the booked $40.00?' }).fill('Volume price, 10+ gal');
      await expect(page.getByRole('textbox', { name: 'Why $16.00, not the ordered $15.00?' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await shot(`A-editing-${width}`);
      // B: Save with the second box empty is stopped on the screen; nothing is sent.
      await page.getByRole('button', { name: 'Save changes' }).click();
      const empty = page.getByRole('textbox', { name: 'Why $16.00, not the ordered $15.00?' });
      await expect(empty).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByText('Add a reason to save this price.')).toBeVisible();
      await shot(`B-reason-missing-${width}`);
      expect(localSql(`SELECT unit_price_cents::text FROM public.invoice_items WHERE invoice_id = '${ids.invoice}' AND product_id = '${ids.herb}'`)).toBe('4000');

      // C: as a rep, $35.00 (under the kept $36.47) is refused by the database; the line keeps "Needs an admin".
      setRole('sales_rep');
      await page.goto(`/invoices/${ids.invoice}`);
      await priceBox(page, herbName, '35.00');
      await page.getByRole('textbox', { name: 'Why $35.00, not the booked $40.00?' }).fill("Matching a competitor's quote");
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(page.getByText('Needs an admin')).toBeVisible({ timeout: 20_000 });
      await shot(`C-needs-admin-${width}`);
      expect(localSql(`SELECT unit_price_cents::text FROM public.invoice_items WHERE invoice_id = '${ids.invoice}' AND product_id = '${ids.herb}'`)).toBe('4000');
    }
  } finally {
    setRole(originalRole);
    cleanUp();
  }
});
