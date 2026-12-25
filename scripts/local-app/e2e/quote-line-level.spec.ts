// T1.1 (Mason, 2026-12-20): a grower commits to some products of a sent booking now and may need the rest in
// season. The booking's rep sets those lines Firm, one tap each, with no re-send: the quote stays sent, the
// Firm lines hold stock, the list label reads Booked, and the levels survive a reload. At 1280, 820 and 390.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const farm = `ZZ Line Level Farm ${run} (fake)`;
const products = [1, 2, 3, 4].map((n) => ({ id: randomUUID(), name: `ZZ Line Level Product ${n} ${run}` }));
let rep = '';

const sqlText = (value: string) => value.replaceAll("'", "''");

async function signInRep(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_REP_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_REP_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** A sent booking of the rep's: one Maybe section, 10 gal of each product. */
function sentBooking(tag: string): string {
  const quoteId = randomUUID();
  const sectionId = randomUUID();
  localSql(`BEGIN;
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, sent_at, season)
      VALUES ('${quoteId}', 'ZZ-${run}-${tag}', '${customerId}', '${rep}', '${rep}', 'sent', now(), '2027');
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order, confidence, needed_by_date)
      VALUES ('${sectionId}', '${quoteId}', 'Pre-plant', 0, 'maybe', current_date + 30);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, total_units_needed, unit_size, total_price, calc_mode)
      SELECT '${quoteId}', '${sectionId}', p.id, p.n, 10, 10, 'Gal', 100, 'units_direct'
        FROM unnest(ARRAY['${products.map((p) => p.id).join("','")}']::uuid[]) WITH ORDINALITY AS p(id, n);
    COMMIT;`);
  return quoteId;
}

const levelGroup = (page: Page, n: number) =>
  page.getByRole('group', { name: `Level for line ${n}, ${products[n - 1].name}` });

test.describe.serial('Firm / Maybe per line without a re-send (T1.1)', () => {
  test.beforeAll(() => {
    test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
    rep = localSql(`SELECT id FROM public.profiles WHERE email = '${sqlText(process.env.LOCAL_REP_EMAIL!)}' AND role = 'sales_rep';`);
    expect(rep).toMatch(/^[0-9a-f-]{36}$/);
    localSql(`BEGIN;
      INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split, assigned_sales_rep)
        VALUES ('${customerId}', '${sqlText(farm)}', 'Invented Contact', 1, '{"splits":[]}', '${rep}');
      ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
      INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, is_active, tier1_price, current_cost)
        SELECT (p->>'id')::uuid, p->>'name', 'liquid', 'Gal', 'Gal', true, 10, 6
          FROM jsonb_array_elements('${sqlText(JSON.stringify(products))}'::jsonb) p;
      ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
        SELECT (p->>'id')::uuid, 'Main Warehouse', 100, 0, 'Gal' FROM jsonb_array_elements('${sqlText(JSON.stringify(products))}'::jsonb) p;
      COMMIT;`);
  });

  for (const width of [1280, 820, 390]) {
    test(`${width}px: two of four lines set Firm, still sent, holds only those, kept on reload`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: 900 });
      const quoteId = sentBooking(String(width));
      await signInRep(page);
      await page.goto(`/quotes/${quoteId}`);
      await expect(levelGroup(page, 1).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');

      for (const n of [1, 2]) {
        await levelGroup(page, n).getByRole('button', { name: 'Firm' }).click();
        await expect(levelGroup(page, n).getByRole('button', { name: 'Firm' })).toHaveAttribute('aria-pressed', 'true');
      }
      await expect.poll(() => localSql(`SELECT string_agg(confidence, ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${quoteId}';`))
        .toBe('firm,firm');
      expect(localSql(`SELECT status || ':' || (SELECT count(*) FROM public.quote_versions v WHERE v.quote_id = q.id) FROM public.quotes q WHERE id = '${quoteId}';`))
        .toBe('sent:0');
      expect(localSql(`SELECT count(*) FROM public.inventory_holds WHERE source_id = '${quoteId}' AND is_active
        AND product_id IN ('${products[0].id}', '${products[1].id}');`)).toBe('2');
      expect(localSql(`SELECT count(*) FROM public.inventory_holds WHERE source_id = '${quoteId}' AND is_active;`)).toBe('2');

      await page.reload();
      await expect(levelGroup(page, 1).getByRole('button', { name: 'Firm' })).toHaveAttribute('aria-pressed', 'true');
      await expect(levelGroup(page, 3).getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText('Booked', { exact: true }).first()).toBeVisible();
      await levelGroup(page, 1).scrollIntoViewIfNeeded();
      await test.info().attach(`line-levels-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    });
  }
});
