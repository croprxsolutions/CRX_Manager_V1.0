import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #2743 (Mason, 2026-11-30: "Yes, approvable"), walked on the local test copy with invented data as the admin: an
// approved, unbilled blend ticket bills a product whose list price ($8.00) is above $0 but below its cost ($10.00).
// 1. One line: the below-cost window lists it; approving with a reason saves the invoice and logs the approval.
// 2. A ticket with a product the job's sent quote prices at $0 AND the below-cost product: Go back on the second
//    window, then a fresh click starts over at the $0 window; three windows lead to one invoice, both lines logged
//    with the third reason.
const run = Date.now();
const customerId = randomUUID();
const fieldId = randomUUID();
const below = { id: randomUUID(), name: `Blend Below Cost ${run} (invented)` };
const free = { id: randomUUID(), name: `Blend Quoted Free ${run} (invented)` };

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

const approvalDialog = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Approve a below-cost price?' });

async function createInvoice(page: Page) {
  await page.getByRole('button', { name: 'Create Invoice', exact: true }).click();
  await expect(page.getByText('Create Invoice from Blend Ticket')).toBeVisible();
  await page.getByRole('button', { name: 'Create Invoice', exact: true }).last().click();
}

async function approve(page: Page, reason: string) {
  const dialog = approvalDialog(page);
  // The dialog clears its reason on open, then moves focus inside itself: typing before that could be wiped.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement)), { timeout: 10_000 }).toBe(true);
  await dialog.getByLabel('Approval reason (required)').fill(reason);
  await dialog.getByRole('button', { name: 'Approve and Retry' }).click();
}

function seedTicket(admin: string, products: Array<{ id: string; name: string }>, jobId: string | null): string {
  const ticketId = randomUUID();
  localSql(`BEGIN;
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status, field_id,
      total_acres, ticket_date, job_id)
      VALUES ('${ticketId}', 'BT-2743-${run}-${products.length}', '${admin}', '${customerId}', 'completed', 'approved', 'unbilled',
        '${fieldId}', 10, current_date, ${jobId ? `'${jobId}'` : 'NULL'});
    ${products.map((p, i) => `INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit,
      sequence_order, rate_per_acre, rate_per_acre_unit) VALUES ('${ticketId}', '${p.id}', '${p.name}', 10, 'Gal', ${i + 1}, 1, 'Gal');`).join('\n')}
    COMMIT;`);
  return ticketId;
}

// A completed job whose sent quote prices `free` at $0 (the version the customer was sent, so the price lock passes).
function seedQuotedJob(admin: string): string {
  const jobId = randomUUID(), quoteId = randomUUID(), sectionId = randomUUID(), itemId = randomUUID();
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.quotes (id, quote_number, customer_id, status, created_at, created_by)
      VALUES ('${quoteId}', 'Q-2743-${run}', '${customerId}', 'sent', now() - interval '2 days', '${admin}');
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order, field_id) VALUES ('${sectionId}', '${quoteId}', 'Invented', 0, '${fieldId}');
    INSERT INTO public.quote_items (id, quote_id, section_id, product_id, price_per_unit, unit_size, sort_order)
      VALUES ('${itemId}', '${quoteId}', '${sectionId}', '${free.id}', 0, 'Gal', 1);
    INSERT INTO public.quote_versions (quote_id, version_number, snapshot_data, restore_trusted_at, sent_by)
      VALUES ('${quoteId}', 1, jsonb_build_object('quote', jsonb_build_object('customer_id', '${customerId}'), 'sections',
        jsonb_build_array(jsonb_build_object('field_id', '${fieldId}', 'items', jsonb_build_array(jsonb_build_object('quote_item_id', '${itemId}',
        'product_id', '${free.id}', 'price_per_unit', 0, 'unit_size', 'Gal'))))), now(), '${admin}');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, total_acres, total_cost_cents, total_price_cents, quote_id, quote_section_id)
      VALUES ('${jobId}', 'J-2743-${run}', '${customerId}', 'completed', current_date, 10, 0, 0, '${quoteId}', '${sectionId}');
    COMMIT;`);
  return jobId;
}

const approvals = (ticketId: string) => localSql(`SELECT COALESCE(string_agg(a.reason || '|' || a.unit_price_cents || '|' || a.locked_unit_cost_cents
    || '|' || trim_scale(a.quantity), ',' ORDER BY a.unit_price_cents), '-')
  FROM public.below_cost_approvals a JOIN public.invoices i ON i.id = a.entity_id
 WHERE a.entity_type = 'invoice' AND i.blend_ticket_id = '${ticketId}';`);

test('an admin approves blend lines priced below cost (#2743)', async ({ page }) => {
  test.setTimeout(240_000);
  const admin = localSql(`SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;`);
  // Products start pricing-free; cost and price are set as the database owner with triggers lifted, like app.mjs seed.
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, rate_unit, is_active) VALUES
      ('${below.id}', '${below.name}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', 'Gal', true),
      ('${free.id}', '${free.name}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', 'Gal', true);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', 'Blend Below Cost Farm ${run}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${fieldId}', '${customerId}', 'Invented North ${run}', 10);
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET current_cost = 10.00, tier1_price = 8.00, tier2_price = 8.00, tier3_price = 8.00 WHERE id = '${below.id}';
    UPDATE public.products SET current_cost = 10.00, tier1_price = 12.00, tier2_price = 12.00, tier3_price = 12.00 WHERE id = '${free.id}';
    COMMIT;`);

  const sent: Array<{ reason: string | null; zero: unknown }> = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/rpc/create_invoice_from_blend_ticket')) {
      const body = request.postDataJSON() ?? {};
      sent.push({ reason: body.p_below_cost_reason ?? null, zero: body.p_approved_zero_lines ?? null });
    }
  });
  await signIn(page);

  // 1. One below-cost line.
  const single = seedTicket(admin, [below], null);
  await page.goto(`/blend-tickets/${single}`);
  await createInvoice(page);
  await expect(approvalDialog(page)).toBeVisible({ timeout: 20_000 });
  await expect(approvalDialog(page).getByText(below.name)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('1-single-window.png'), fullPage: true });
  await approve(page, 'walkthrough single');
  await expect(page).toHaveURL(/\/invoices\//, { timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('2-single-invoice.png'), fullPage: true });
  expect(localSql(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${single}';`)).toBe('1');
  expect(localSql(`SELECT x.unit_price_cents || '/' || trim_scale(x.quantity) FROM public.invoice_items x JOIN public.invoices i ON i.id = x.invoice_id
     WHERE i.blend_ticket_id = '${single}' AND x.product_id = '${below.id}';`)).toBe('800/10');
  expect(approvals(single)).toBe('walkthrough single|800|1000|10');
  expect(sent.map((s) => s.reason)).toEqual([null, expect.stringMatching(/^walkthrough single \[shown:[0-9a-f]{32}\]$/)]);
  expect(sent[1].zero).toEqual([]);
  console.log('CASE 1 sent:', JSON.stringify(sent));

  // 2. Mixed: $0 quoted product + below-cost product.
  sent.length = 0;
  const mixed = seedTicket(admin, [free, below], seedQuotedJob(admin));
  await page.goto(`/blend-tickets/${mixed}`);
  await createInvoice(page);
  await expect(approvalDialog(page).getByText(free.name)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('3-mixed-window-1-zero.png'), fullPage: true });
  await approve(page, 'walkthrough zero');
  await expect(approvalDialog(page).getByText(below.name)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('4-mixed-window-2-priced.png'), fullPage: true });
  // Go back, then a fresh click: the remembered $0 list belongs to the click that was abandoned.
  await approvalDialog(page).getByRole('button', { name: 'Go back' }).click();
  await expect(approvalDialog(page)).toHaveCount(0);
  expect(localSql(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${mixed}';`)).toBe('0');
  const abandoned = sent.length;
  await createInvoice(page);
  await expect(approvalDialog(page).getByText(free.name)).toBeVisible({ timeout: 20_000 });
  expect(sent[abandoned]).toEqual({ reason: null, zero: null });
  await approve(page, 'walkthrough zero again');
  await expect(approvalDialog(page).getByText(below.name)).toBeVisible({ timeout: 20_000 });
  await approve(page, 'walkthrough second');
  await expect(approvalDialog(page).getByText(free.name)).toBeVisible({ timeout: 20_000 });
  await expect(approvalDialog(page).getByText(below.name)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('5-mixed-window-3-all.png'), fullPage: true });
  await approve(page, 'walkthrough all lines');
  await expect(page).toHaveURL(/\/invoices\//, { timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('6-mixed-invoice.png'), fullPage: true });
  expect(localSql(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${mixed}';`)).toBe('1');
  expect(approvals(mixed)).toBe('walkthrough all lines|0|1000|10,walkthrough all lines|800|1000|10');
  const fresh = sent.slice(abandoned);
  console.log('CASE 2 sent (fresh click):', JSON.stringify(fresh));
  expect(fresh.map((s) => s.reason)).toEqual([
    null,
    'walkthrough zero again',
    expect.stringMatching(/^walkthrough second \[shown:[0-9a-f]{32}\]$/),
    expect.stringMatching(/^walkthrough all lines \[shown:[0-9a-f]{32}\]$/),
  ]);
  for (const s of fresh.slice(1)) expect((s.zero as unknown[]).length).toBe(1);
});
