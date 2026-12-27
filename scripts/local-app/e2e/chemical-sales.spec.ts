import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, test, type Page, type Download } from '@playwright/test';
import { localSql } from './local-db';

const run = randomUUID().replaceAll('-', '').slice(0, 12);
const productId = randomUUID();
const adminCustomerId = randomUUID();
const repCustomerId = randomUUID();
const otherRepCustomerId = randomUUID();
const productName = `Local Sales Gauntlet ${run}`;
const adminFarm = `Local Gauntlet Admin ${run}`;
const repFarm = `Local Gauntlet Rep ${run}`;
const otherFarm = `Local Gauntlet Other Rep ${run}`;
let unitPriceCents = 0;
const orderQuantity = 2;

type FixtureIds = { adminId: string; repId: string; otherRepId: string };
let ids: FixtureIds;

function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function fixtureSql() {
  const adminEmail = process.env.LOCAL_TEST_EMAIL;
  const repEmail = process.env.LOCAL_REP_EMAIL;
  const otherRepEmail = process.env.LOCAL_OTHER_REP_EMAIL;
  if (!adminEmail || !repEmail || !otherRepEmail) {
    throw new Error('Chemical sales gauntlet requires the isolated local admin and two sales-rep accounts.');
  }
  const idQuery = `SELECT
    (SELECT id FROM auth.users WHERE lower(email) = lower(${sqlText(adminEmail)})) AS admin_id,
    (SELECT id FROM auth.users WHERE lower(email) = lower(${sqlText(repEmail)})) AS rep_id,
    (SELECT id FROM auth.users WHERE lower(email) = lower(${sqlText(otherRepEmail)})) AS other_rep_id`;
  const product = `INSERT INTO public.products
    (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
     container_size, unit_size, is_active)
    VALUES (${sqlText(productId)}::uuid, ${sqlText(productName)}, 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug',
     1, 'Gal', true);
    INSERT INTO public.inventory (product_id, location, quantity_available, unit_size)
      VALUES (${sqlText(productId)}::uuid, 'Main Warehouse', 50, 'Gal');`;
  const customers = `INSERT INTO public.customers (id, farm_name, contact_name, email, assigned_tier, assigned_sales_rep, default_commission_split)
    VALUES
      (${sqlText(adminCustomerId)}::uuid, ${sqlText(adminFarm)}, 'Local Admin Contact', NULL, 1, NULL, '{"splits":[]}'),
      (${sqlText(repCustomerId)}::uuid, ${sqlText(repFarm)}, 'Local Rep Contact', NULL, 1, (SELECT id FROM auth.users WHERE lower(email) = lower(${sqlText(repEmail)})), '{"splits":[]}'),
      (${sqlText(otherRepCustomerId)}::uuid, ${sqlText(otherFarm)}, 'Local Other Rep Contact', NULL, 1, (SELECT id FROM auth.users WHERE lower(email) = lower(${sqlText(otherRepEmail)})), '{"splits":[]}');`;
  return { idQuery, product, customers };
}

async function login(page: Page, email: string, password: string) {
  if (!email || !password) throw new Error('Required generated local test login is missing.');
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 20_000 });
}

async function addLine(page: Page, farm: string) {
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(farm, 'i') }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  const productPicker = page.getByPlaceholder(/search by name, SKU, category, or vendor/i);
  await productPicker.fill(productName);
  await page.getByRole('button', { name: new RegExp(productName, 'i') }).last().click();
  await page.getByRole('spinbutton', { name: 'Quantity', exact: true }).fill(String(orderQuantity));
}

async function saveDraft(page: Page): Promise<void> {
  const saved = page.waitForResponse((response) => response.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: /^Save draft$/i }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]+/i, { timeout: 15_000 });
  const quoteId = page.url().split('/').at(-1)!;
  await expect.poll(() => localSql(`SELECT count(*) FROM quotes WHERE id=${sqlText(quoteId)}::uuid AND status='draft'`)).toBe('1');
}

async function pdfText(download: Download, name: string): Promise<string> {
  const output = test.info().outputPath(`${name}.pdf`);
  await download.saveAs(output);
  const loading = getDocument({ data: new Uint8Array(readFileSync(output)) });
  const pdf = await loading.promise;
  const text = (await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
    const content = await (await pdf.getPage(index + 1)).getTextContent();
    return content.items.map((item) => 'str' in item ? item.str : '').join(' ');
  }))).join(' ');
  await loading.destroy();
  return text;
}

async function checkPdf(download: Download, name: string) {
  const text = await pdfText(download, name);
  expect(text.toLowerCase()).toContain(adminFarm.toLowerCase());
  expect(text).toContain(productName);
  expect(text).toContain((unitPriceCents * orderQuantity / 100).toFixed(2));
}

// T2.6 full flow: one invented customer and eight invented products with fixed, distinct tier-1 prices (integer cents).
// The first four lines change quantity on revise; the last two (revisedQty null) are dropped. Every quantity is 2 or
// more, so a line total never equals its own unit price on a PDF. Echo and Hotel have no manufacturer and Golf's is on a
// dropped line only. The T1.5 step proves: the Manufacturer header is present, each maker on the order prints, and the
// dropped line's maker does not (makers are checked as a set; blank cells are not checked per row).
const flowCustomerId = randomUUID();
const flowFarm = `ZZ Fake Flow Farms ${run}`;
const flowProducts = [
  { key: 'Alpha', priceCents: 1234, costCents: 800, qty: 2, revisedQty: 5, manufacturer: 'ZZ Chem Co' },
  { key: 'Bravo', priceCents: 2345, costCents: 1500, qty: 3, revisedQty: 2, manufacturer: 'ZZ Chem Co' },
  { key: 'Charlie', priceCents: 789, costCents: 500, qty: 2, revisedQty: 6, manufacturer: 'ZZ Agri Labs' },
  { key: 'Delta', priceCents: 1567, costCents: 1000, qty: 4, revisedQty: 2, manufacturer: 'ZZ Crop Works' },
  { key: 'Echo', priceCents: 999, costCents: 600, qty: 2, revisedQty: 2, manufacturer: null },
  { key: 'Foxtrot', priceCents: 3125, costCents: 2000, qty: 2, revisedQty: 2, manufacturer: 'ZZ Agri Labs' },
  { key: 'Golf', priceCents: 456, costCents: 300, qty: 5, revisedQty: null, manufacturer: 'ZZ Gone Maker' },
  { key: 'Hotel', priceCents: 1803, costCents: 1200, qty: 3, revisedQty: null, manufacturer: null },
// Short names (6 run characters) so a name fits the order PDF's narrower Product column without wrapping.
].map((p) => ({ ...p, id: randomUUID(), name: `ZZ Fake ${p.key} ${run.slice(0, 6)}` }));
type FlowLine = { id: string; name: string; priceCents: number; qty: number };
const quotedLines: FlowLine[] = flowProducts;
const revisedLines: FlowLine[] = flowProducts.flatMap((p) => p.revisedQty === null ? [] : [{ ...p, qty: p.revisedQty }]);
// The order and invoice reads sort by product id; uuid order in PostgreSQL is the order of its lowercase hex text.
const byId = (lines: FlowLine[]) => [...lines].sort((a, b) => (a.id < b.id ? -1 : 1));
const linesCents = (lines: FlowLine[]) => lines.reduce((sum, line) => sum + line.priceCents * line.qty, 0);
// 2*1234 + 3*2345 + 2*789 + 4*1567 + 2*999 + 2*3125 + 5*456 + 3*1803 = 33286 ($332.86).
const quotedTotalCents = linesCents(quotedLines);
// 5*1234 + 2*2345 + 6*789 + 2*1567 + 2*999 + 2*3125 = 26976 ($269.76); 5+2+6+2+2+2 = 19 units delivered and billed.
const revisedTotalCents = linesCents(revisedLines);
// Every amount stays under $1,000, so toFixed(2) matches the PDFs' "$x.xx" without a thousands comma.
const dollars = (cents: number) => (cents / 100).toFixed(2);

function flowFixtureSql() {
  const ids = flowProducts.map((p) => `${sqlText(p.id)}::uuid`).join(', ');
  // Products start pricing-free; cost and price are set as the database owner with triggers lifted,
  // as quote-building-passes.spec.ts and below-cost-retry-binding.spec.ts do.
  return `BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active)
      VALUES ${flowProducts.map((p) => `(${sqlText(p.id)}::uuid, ${sqlText(p.name)}, 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true)`).join(', ')};
    INSERT INTO public.inventory (product_id, location, quantity_available, unit_size)
      VALUES ${flowProducts.map((p) => `(${sqlText(p.id)}::uuid, 'Main Warehouse', 50, 'Gal')`).join(', ')};
    INSERT INTO public.customers (id, farm_name, contact_name, email, assigned_tier, assigned_sales_rep, default_commission_split)
      VALUES (${sqlText(flowCustomerId)}::uuid, ${sqlText(flowFarm)}, 'Invented Flow Contact', NULL, 1, NULL, '{"splits":[]}');
    SET LOCAL session_replication_role = replica;
    ${flowProducts.map((p) => `UPDATE public.products SET tier1_price = ${dollars(p.priceCents)}, current_cost = ${dollars(p.costCents)}, manufacturer = ${p.manufacturer ? sqlText(p.manufacturer) : 'NULL'} WHERE id = ${sqlText(p.id)}::uuid;`).join('\n    ')}
    SET LOCAL session_replication_role = origin;
    -- The local database persists between runs: a stale OFF from a by-hand walk-through would hide the column; a fresh stack has no row and this changes nothing.
    UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'print_manufacturer_on_orders' AND setting_value = 'false';
    COMMIT;
    SELECT count(*) FROM public.products WHERE id IN (${ids}) AND round(tier1_price * 100) > round(current_cost * 100);`;
}

type StoredLine = { p: string; q: number; u: number; t: number };
const expectLines = (stored: StoredLine[], lines: FlowLine[]) => expect(stored).toEqual(
  lines.map((line) => ({ p: line.id, q: line.qty, u: line.priceCents, t: line.priceCents * line.qty })));
const quoteLines = (quoteId: string): StoredLine[] => JSON.parse(localSql(`SELECT coalesce(json_agg(json_build_object(
    'p', i.product_id, 'q', i.total_units_needed, 'u', round(i.price_per_unit * 100), 't', round(i.total_price * 100))
    ORDER BY s.sort_order, i.sort_order, i.id), '[]')
  FROM public.quote_items i JOIN public.quote_sections s ON s.id = i.section_id WHERE i.quote_id = ${sqlText(quoteId)}::uuid`));
const quoteQuantities = (page: Page) => page.getByRole('spinbutton', { name: 'Quantity' })
  .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));

async function addFlowLine(page: Page, line: FlowLine, first: boolean) {
  await page.getByRole('button', { name: first ? 'Add one' : 'Add product', exact: true }).last().click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(line.name);
  await page.getByRole('dialog', { name: 'Select Product' }).getByRole('button', { name: new RegExp(line.name) }).click();
  await page.getByRole('spinbutton', { name: 'Quantity' }).last().fill(String(line.qty));
}

async function markPresented(page: Page) {
  await page.getByRole('button', { name: 'Preview & send', exact: true }).click();
  await page.getByRole('dialog', { name: 'Preview and send' }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
  await page.getByRole('alertdialog', { name: /1 section just quoting/i }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Preview and send' })).toBeHidden({ timeout: 20_000 });
}

async function quotePdf(page: Page, name: string): Promise<string> {
  const pdf = page.waitForEvent('download');
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Download PDF', exact: true }).click();
  const download = await pdf;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  return pdfText(download, name);
}

/** The farm, every line's product and line total, and the grand total are on the PDF; dropped products are not. */
function expectPdfLines(text: string, lines: FlowLine[], totalCents: number, absent: FlowLine[] = []) {
  expect(text.toLowerCase()).toContain(flowFarm.toLowerCase());
  for (const line of lines) {
    expect(text).toContain(line.name);
    expect(text).toContain(dollars(line.priceCents * line.qty));
  }
  expect(text).toContain(dollars(totalCents));
  for (const line of absent) expect(text).not.toContain(line.name);
}

test.describe.serial('chemical sales quote to invoice gauntlet (local invented records only)', () => {
  test.setTimeout(180_000);
  test.beforeAll(() => {
    const { idQuery, product, customers } = fixtureSql();
    const [adminId, repId, otherRepId] = localSql(idQuery).split('|');
    if (![adminId, repId, otherRepId].every((id) => /^[0-9a-f-]{36}$/i.test(id ?? ''))) {
      throw new Error('The isolated profile is missing one of its generated admin or sales-rep accounts.');
    }
    ids = { adminId, repId, otherRepId };
    localSql(`BEGIN; ${product} ${customers}
      SELECT set_config('request.jwt.claims', '{"sub":"${adminId}","role":"authenticated"}', true);
      SELECT set_config('request.jwt.claim.sub', '${adminId}', true);
      DO $pricing$ DECLARE plan jsonb; BEGIN
        plan := public.preview_product_pricing_changes('product_page', NULL,
          jsonb_build_array(jsonb_build_object('product_id', '${productId}',
            'row_version', (SELECT pricing_version FROM products WHERE id='${productId}'),
            'pricing_mode', 'margin_driven', 'new_cost', '8.00',
            'tier1_margin_percent', '35.18', 'tier2_margin_percent', '35.18', 'tier3_margin_percent', '35.18',
            'change_reason', 'Invented chemical sales fixture')),
          '${adminId}', 'sales-fixture-preview-${run}');
        PERFORM public.apply_product_pricing_change_set((plan->>'change_set_id')::uuid,
          plan->>'request_fingerprint', '${adminId}', 'sales-fixture-apply-${run}');
      END $pricing$;
      COMMIT;`);
    unitPriceCents = Number(localSql(`SELECT round(tier1_price * 100)::bigint::text FROM public.products WHERE id='${productId}'`));
    expect(unitPriceCents).toBe(1234);
  });

  test('admin quote, presentation version, order, signed delivery, draft/post lifecycle and cancellation', async ({ page }) => {
    await login(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await page.goto('/quotes/new');
    await addLine(page, adminFarm);
    await saveDraft(page);
    const quoteUrl = page.url();
    const quoteId = quoteUrl.split('/').at(-1)!;

    await page.reload();
    await expect(page.getByRole('button', { name: new RegExp(productName) })).toBeVisible();
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Download PDF', exact: true }).click();
    const downloadedPdf = await pdf;
    expect(downloadedPdf.suggestedFilename()).toMatch(/\.pdf$/i);
    await checkPdf(downloadedPdf, 'quote');

    await page.getByRole('button', { name: 'Preview & send', exact: true }).click();
    await page.getByRole('dialog', { name: 'Preview and send' }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
    await page.getByRole('alertdialog', { name: /1 section just quoting/i }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
    await expect(page.getByText(/marked as presented/i)).toBeVisible({ timeout: 20_000 });
    const sentFacts = localSql(`SELECT q.status || '|' || count(v.id)::text || '|' || coalesce(max(v.version_number),0)::text
      FROM public.quotes q LEFT JOIN public.quote_versions v ON v.quote_id=q.id
      WHERE q.id=${sqlText(quoteId)}::uuid GROUP BY q.id, q.status`);
    expect(sentFacts.split('|')).toEqual(['sent', '1', '1']);

    await page.getByRole('button', { name: 'Draw from booking', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Whole booking', exact: true }).click();
    const converted = page.waitForResponse((response) => response.url().endsWith('/rpc/convert_quote_to_order'));
    await page.getByRole('button', { name: /^Create order$/i }).last().click();
    const convertedResponse = await converted;
    expect(convertedResponse.ok(), await convertedResponse.text()).toBe(true);
    const conversionRequest = convertedResponse.request().postDataJSON();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+/i, { timeout: 25_000 });
    const orderId = page.url().split('/').at(-1)!;
    const orderBefore = localSql(`SELECT id::text FROM public.orders WHERE id=${sqlText(orderId)}::uuid`);
    expect(orderBefore).toBe(orderId);
    const replay = await page.evaluate(async (args) => {
      const path = '/src/lib/db.ts';
      const { supabase } = await import(/* @vite-ignore */ path);
      return supabase.rpc('convert_quote_to_order', args);
    }, conversionRequest);
    expect(replay.error).toBeNull();
    expect(replay.data.order_id).toBe(orderId);
    expect(localSql(`SELECT count(*) FROM orders WHERE quote_id=${sqlText(quoteId)}::uuid`)).toBe('1');

    await page.getByRole('button', { name: /^Schedule delivery$/i }).click();
    await expect(page).toHaveURL(/\/deliveries\/new\?/i, { timeout: 15_000 });
    await expect(page.getByRole('spinbutton').first()).toHaveValue(String(orderQuantity));
    const scheduled = page.waitForResponse((response) => response.url().endsWith('/rpc/create_delivery_with_items'));
    await page.getByRole('button', { name: /^Schedule delivery$/i }).last().click();
    const scheduledResponse = await scheduled;
    expect(scheduledResponse.ok(), await scheduledResponse.text()).toBe(true);
    await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]+/i, { timeout: 20_000 });
    const deliveryId = localSql(`SELECT id::text FROM public.deliveries WHERE order_id=${sqlText(orderId)}::uuid ORDER BY created_at DESC LIMIT 1`);
    expect(deliveryId).toMatch(/^[0-9a-f-]{36}$/i);
    await page.goto(`/deliveries/${deliveryId}`);
    await page.getByRole('button', { name: /^Start delivery$/i }).first().click();
    await page.getByRole('button', { name: /^Start delivery$/i }).last().click();
    const stockBefore = Number(localSql(`SELECT sum(quantity_available) FROM inventory WHERE product_id='${productId}'`));
    await expect(page.getByText('Customer signature', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Signed by (name)').fill('Invented Local Recipient');
    await page.getByLabel('Email delivery receipt to customer').uncheck();
    const canvas = page.locator('canvas').last();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Signature canvas was not visible on the local delivery.');
    await page.mouse.move(box.x + 10, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.25, { steps: 5 });
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.65, { steps: 5 });
    await page.mouse.up();
    await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
    await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
    await expect(page.getByText(/completed/i).first()).toBeVisible({ timeout: 25_000 });

    const deliveryFacts = localSql(`SELECT d.status || '|' || coalesce(d.signed_by,'') || '|' ||
      (d.signature_url IS NOT NULL)::text || '|' || coalesce(sum(di.quantity),0)::text
      FROM public.deliveries d JOIN public.delivery_items di ON di.delivery_id=d.id
      WHERE d.id=${sqlText(deliveryId)}::uuid GROUP BY d.id`);
    const [deliveryStatus, signedBy, signatureStored, deliveredQty] = deliveryFacts.split('|');
    expect([deliveryStatus, signedBy, signatureStored]).toEqual(['completed', 'Invented Local Recipient', 'true']);
    expect(Number(deliveredQty)).toBe(orderQuantity);
    expect(Number(localSql(`SELECT sum(quantity_available) FROM inventory WHERE product_id='${productId}'`))).toBe(stockBefore - orderQuantity);
    const invoiceId = localSql(`SELECT id::text FROM public.invoices WHERE order_id=${sqlText(orderId)}::uuid AND status='draft' ORDER BY created_at DESC LIMIT 1`);
    expect(invoiceId).toMatch(/^[0-9a-f-]{36}$/i);

    await page.goto(`/invoices/${invoiceId}`);
    await expect(page.getByText(productName).first()).toBeVisible();
    await page.getByRole('button', { name: /^Save changes$/i }).click();
    await page.reload();
    await expect(page.getByText(productName).first()).toBeVisible();
    const secondTab = await page.context().newPage();
    await secondTab.goto(`/invoices/${invoiceId}`);
    await expect(secondTab.getByText(productName).first()).toBeVisible();
    await secondTab.locator('textarea').first().fill(`Another tab changed this draft ${run}`);
    const changedDraft = secondTab.waitForResponse((response) => response.url().endsWith('/rpc/save_invoice'));
    await secondTab.getByRole('button', { name: /^Save changes$/i }).click();
    const changedResponse = await changedDraft;
    expect(changedResponse.ok(), await changedResponse.text()).toBe(true);
    await secondTab.close();
    const stalePost = page.waitForResponse((response) => response.url().endsWith('/rpc/post_invoice'));
    await page.getByRole('button', { name: /^Post invoice…$/i }).click();
    await page.getByRole('button', { name: /^(Post invoice|Post anyway)$/i }).last().click();
    const staleResponse = await stalePost;
    expect(staleResponse.ok()).toBe(false);
    expect(await staleResponse.text()).toContain('INVOICE_CHANGED_SINCE_LOADED');
    expect(localSql(`SELECT status FROM invoices WHERE id='${invoiceId}'`)).toBe('draft');
    await page.reload();
    await expect(page.getByText(productName).first()).toBeVisible();
    const posting = page.waitForResponse((response) => response.url().endsWith('/rpc/post_invoice'));
    await page.getByRole('button', { name: /^Post invoice…$/i }).click();
    await page.getByRole('button', { name: /^(Post invoice|Post anyway)$/i }).last().click();
    const postedResponse = await posting;
    expect(postedResponse.ok(), await postedResponse.text()).toBe(true);
    await expect(page.getByText(/posted/i).first()).toBeVisible({ timeout: 20_000 });
    const expectedTotal = unitPriceCents * orderQuantity;
    const posted = localSql(`SELECT i.status || '|' || i.total_amount_cents::text || '|' || i.balance_cents::text || '|' ||
      (SELECT sum(ii.quantity)::text FROM public.invoice_items ii WHERE ii.invoice_id=i.id)
      FROM public.invoices i WHERE i.id=${sqlText(invoiceId)}::uuid`);
    const [postedStatus, totalCents, balanceCents, billedQty] = posted.split('|');
    expect([postedStatus, totalCents, balanceCents]).toEqual(['posted', String(expectedTotal), String(expectedTotal)]);
    expect(Number(billedQty)).toBe(orderQuantity);
    const postedSnapshot = () => localSql(`SELECT json_build_object('posted_at', posted_at, 'total', total_amount_cents,
      'balance', balance_cents, 'audit', (SELECT count(*) FROM financial_audit_log WHERE entity_id='${invoiceId}'))::text
      FROM invoices WHERE id='${invoiceId}'`);
    const beforePostRetry = postedSnapshot();
    const postRetry = await page.evaluate(async (args) => {
      const path = '/src/lib/db.ts';
      const { supabase } = await import(/* @vite-ignore */ path);
      return supabase.rpc('post_invoice', args);
    }, postedResponse.request().postDataJSON());
    expect(postRetry.error).toBeNull();
    expect(postedSnapshot()).toBe(beforePostRetry);
    await page.getByRole('button', { name: /^Print…$/i }).click();
    const invoicePdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
    await checkPdf(await invoicePdf, 'invoice');

    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Unpost…', exact: true }).click();
    await page.getByRole('button', { name: 'Unpost Invoice', exact: true }).last().click();
    await expect.poll(() => localSql(`SELECT status FROM public.invoices WHERE id=${sqlText(invoiceId)}::uuid`)).toBe('unposted');
    await page.getByRole('button', { name: /^Post invoice…$/i }).click();
    await page.getByRole('button', { name: /^(Post invoice|Post anyway)$/i }).last().click();
    await expect.poll(() => localSql(`SELECT status FROM public.invoices WHERE id=${sqlText(invoiceId)}::uuid`)).toBe('posted');
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Void invoice…', exact: true }).click();
    await page.getByLabel('Reason for voiding').fill(`Local gauntlet ${run}: void and repost lifecycle`);
    await page.getByRole('button', { name: /^Void invoice$/i }).last().click();
    await expect.poll(() => localSql(`SELECT status FROM public.invoices WHERE id=${sqlText(invoiceId)}::uuid`)).toBe('voided');

    // A second delivery produces an independent draft. Voiding the completed delivery must cancel it.
    await page.goto('/quotes/new');
    await addLine(page, adminFarm);
    await saveDraft(page);
    const draftInvoiceQuoteId = page.url().split('/').at(-1)!;
    await page.getByRole('button', { name: 'Preview & send', exact: true }).click();
    await page.getByRole('dialog', { name: 'Preview and send' }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
    await page.getByRole('alertdialog', { name: /1 section just quoting/i }).getByRole('button', { name: 'Mark as presented', exact: true }).click();
    await expect(page.getByText(/marked as presented/i)).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Draw from booking', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Whole booking', exact: true }).click();
    await page.getByRole('button', { name: /^Create order$/i }).last().click();
    await page.getByRole('button', { name: 'Create order anyway', exact: true }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+/i, { timeout: 25_000 });
    const draftOrderId = page.url().split('/').at(-1)!;
    await page.getByRole('button', { name: /^Schedule delivery$/i }).click();
    await expect(page.getByRole('spinbutton').first()).toHaveValue(String(orderQuantity));
    await page.getByRole('button', { name: /^Schedule delivery$/i }).last().click();
    await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]+/i, { timeout: 20_000 });
    const draftDeliveryId = localSql(`SELECT id::text FROM public.deliveries WHERE order_id=${sqlText(draftOrderId)}::uuid ORDER BY created_at DESC LIMIT 1`);
    await page.goto(`/deliveries/${draftDeliveryId}`);
    await page.getByRole('button', { name: /^Start delivery$/i }).first().click();
    await page.getByRole('button', { name: /^Start delivery$/i }).last().click();
    await page.getByLabel('Record without proof (admin only)').check();
    await page.getByLabel('Why is there no proof? (required)').fill(`Local sales cancellation fixture ${run}`);
    await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
    await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
    await expect.poll(() => localSql(`SELECT count(*)::text FROM public.invoices WHERE order_id=${sqlText(draftOrderId)}::uuid AND status='draft'`)).toBe('1');
    const autoDraftInvoiceId = localSql(`SELECT id::text FROM public.invoices WHERE order_id=${sqlText(draftOrderId)}::uuid AND status='draft' ORDER BY created_at DESC LIMIT 1`);
    await page.getByRole('button', { name: 'Void Delivery', exact: true }).click();
    await page.getByPlaceholder('Enter reason for voiding this delivery...').fill(`Cancel auto-draft from local quote ${draftInvoiceQuoteId}`);
    await page.getByRole('button', { name: 'Void Delivery', exact: true }).last().click();
    await expect.poll(() => localSql(`SELECT status FROM public.invoices WHERE id=${sqlText(autoDraftInvoiceId)}::uuid`)).toBe('cancelled');
  });

  test('sales rep can create own quote and cannot save another rep’s quote edits', async ({ browser }) => {
    const repContext = await browser.newContext({
      baseURL: process.env.LOCAL_APP_URL ?? 'http://127.0.0.1:5209',
      proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' },
    });
    const repPage = await repContext.newPage();
    await login(repPage, process.env.LOCAL_REP_EMAIL!, process.env.LOCAL_REP_PASSWORD!);
    await repPage.goto('/quotes/new');
    await addLine(repPage, repFarm);
    await saveDraft(repPage);
    const repQuoteId = repPage.url().split('/').at(-1)!;
    expect(localSql(`SELECT created_by::text FROM public.quotes WHERE id=${sqlText(repQuoteId)}::uuid`).toLowerCase()).toBe(ids.repId.toLowerCase());

    const otherContext = await browser.newContext({
      baseURL: process.env.LOCAL_APP_URL ?? 'http://127.0.0.1:5209',
      proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' },
    });
    const otherPage = await otherContext.newPage();
    await login(otherPage, process.env.LOCAL_OTHER_REP_EMAIL!, process.env.LOCAL_OTHER_REP_PASSWORD!);
    await otherPage.goto('/quotes/new');
    await addLine(otherPage, otherFarm);
    await saveDraft(otherPage);
    const otherQuoteId = otherPage.url().split('/').at(-1)!;

    await repPage.goto(`/quotes/${otherQuoteId}`);
    await expect(repPage.getByRole('button', { name: new RegExp(productName) })).toBeVisible();
    const before = localSql(`SELECT row_version::text || '|' || coalesce(header_notes,'') FROM quotes WHERE id='${otherQuoteId}'`);
    const notes = repPage.getByPlaceholder('Notes visible at the top of the quote...');
    await expect(notes).toBeDisabled();
    await expect(repPage.getByRole('button', { name: /^Save draft$/i })).toHaveCount(0);
    expect(localSql(`SELECT row_version::text || '|' || coalesce(header_notes,'') FROM quotes WHERE id='${otherQuoteId}'`)).toBe(before);
    expect(localSql(`SELECT created_by::text FROM public.quotes WHERE id=${sqlText(otherQuoteId)}::uuid`).toLowerCase()).toBe(ids.otherRepId.toLowerCase());
    await Promise.all([repContext.close(), otherContext.close()]);
  });

  test.describe('T2.6 one sale end to end', () => {
    test.beforeAll(() => {
      expect(localSql(flowFixtureSql())).toBe(String(flowProducts.length));
    });

    test('quote, present, revise, order, signed delivery, posted invoice and statement agree to the cent', async ({ page }) => {
      test.setTimeout(480_000);
      let quoteId = '';
      let orderId = '';
      let invoiceId = '';
      const dropped: FlowLine[] = flowProducts.filter((p) => p.revisedQty === null);

      await test.step('1. Quote with 8 lines: saved, reopened, PDF', async () => {
        await login(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
        await page.goto('/quotes/new');
        await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(flowFarm);
        await page.getByRole('option', { name: new RegExp(flowFarm, 'i') }).click();
        for (const [index, line] of quotedLines.entries()) await addFlowLine(page, line, index === 0);
        await saveDraft(page);
        quoteId = page.url().split('/').at(-1)!;
        expectLines(quoteLines(quoteId), quotedLines);
        expect(localSql(`SELECT round(total_price * 100)::bigint::text FROM public.quotes WHERE id=${sqlText(quoteId)}::uuid`)).toBe(String(quotedTotalCents));

        await page.reload();
        for (const line of quotedLines) await expect(page.getByRole('button', { name: line.name, exact: true })).toBeVisible();
        await expect.poll(() => quoteQuantities(page)).toEqual(quotedLines.map((line) => String(line.qty)));
        expectPdfLines(await quotePdf(page, 'flow-quote'), quotedLines, quotedTotalCents);
      });

      await test.step('2. Presented: version 1 and its PDF', async () => {
        await markPresented(page);
        await expect.poll(() => localSql(`SELECT q.status || '|' || count(v.id)::text FROM public.quotes q
          LEFT JOIN public.quote_versions v ON v.quote_id=q.id WHERE q.id=${sqlText(quoteId)}::uuid GROUP BY q.id, q.status`), { timeout: 20_000 }).toBe('sent|1');
        expectLines(quoteLines(quoteId), quotedLines);
        expectPdfLines(await quotePdf(page, 'flow-presented'), quotedLines, quotedTotalCents);
      });

      await test.step('3. Revise: 4 quantities changed, 2 lines dropped, presented again', async () => {
        await page.getByRole('button', { name: 'Revise quote', exact: true }).click();
        await page.getByRole('alertdialog', { name: /1 section just quoting/i }).getByRole('button', { name: 'Revise', exact: true }).click();
        await expect.poll(() => localSql(`SELECT status FROM public.quotes WHERE id=${sqlText(quoteId)}::uuid`)).toBe('revised');
        await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
        const quantities = page.getByRole('spinbutton', { name: 'Quantity' });
        for (const [index, p] of flowProducts.entries()) {
          if (p.revisedQty !== null && p.revisedQty !== p.qty) await quantities.nth(index).fill(String(p.revisedQty));
        }
        // Remove from the bottom up, so the line numbers in the menu names do not shift.
        for (let n = flowProducts.length; n > revisedLines.length; n -= 1) {
          await page.getByRole('button', { name: new RegExp(`^Actions for line ${n} in `) }).click();
          await page.getByRole('menu').getByRole('menuitem', { name: /^Remove line/ }).click();
          await page.getByRole('alertdialog', { name: 'Remove this line?' }).getByRole('button', { name: 'Remove line', exact: true }).click();
        }
        await expect(quantities).toHaveCount(revisedLines.length);
        const saved = page.waitForResponse((response) => response.url().endsWith('/rpc/save_quote'));
        await page.getByRole('button', { name: 'Save changes', exact: true }).click();
        const savedResponse = await saved;
        expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
        await expect.poll(() => quoteLines(quoteId).length).toBe(revisedLines.length);
        expectLines(quoteLines(quoteId), revisedLines);
        expect(localSql(`SELECT status || '|' || round(total_price * 100)::bigint::text FROM public.quotes WHERE id=${sqlText(quoteId)}::uuid`))
          .toBe(`revised|${revisedTotalCents}`);

        await page.reload();
        await expect.poll(() => quoteQuantities(page)).toEqual(revisedLines.map((line) => String(line.qty)));
        for (const line of dropped) await expect(page.getByRole('button', { name: line.name, exact: true })).toHaveCount(0);
        await markPresented(page);
        await expect.poll(() => localSql(`SELECT q.status || '|' || count(v.id)::text FROM public.quotes q
          LEFT JOIN public.quote_versions v ON v.quote_id=q.id WHERE q.id=${sqlText(quoteId)}::uuid GROUP BY q.id, q.status`), { timeout: 20_000 }).toBe('sent|2');
        expectPdfLines(await quotePdf(page, 'flow-revised'), revisedLines, revisedTotalCents, dropped);
      });

      await test.step.skip('T1.1 Firm/Maybe per line (PR #4674)', async () => {});

      await test.step('5. Order: the whole revised quote, today', async () => {
        await page.getByRole('button', { name: 'Draw from booking', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Whole booking', exact: true }).click();
        const converted = page.waitForResponse((response) => response.url().endsWith('/rpc/convert_quote_to_order'));
        await page.getByRole('button', { name: /^Create order$/i }).last().click();
        const convertedResponse = await converted;
        expect(convertedResponse.ok(), await convertedResponse.text()).toBe(true);
        await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+/i, { timeout: 25_000 });
        orderId = page.url().split('/').at(-1)!;
        expect(localSql(`SELECT count(*) FROM public.orders WHERE quote_id=${sqlText(quoteId)}::uuid`)).toBe('1');
        const orderLines: StoredLine[] = JSON.parse(localSql(`SELECT coalesce(json_agg(json_build_object('p', product_id,
            'q', total_units_needed, 'u', round(price_per_unit * 100), 't', round(total_price * 100)) ORDER BY product_id), '[]')
          FROM public.order_items WHERE order_id=${sqlText(orderId)}::uuid`));
        expectLines(orderLines, byId(revisedLines));
        const orderNumber = localSql(`SELECT order_number FROM public.orders WHERE id=${sqlText(orderId)}::uuid`);
        expect(localSql(`SELECT round(total_price * 100)::bigint::text FROM public.orders WHERE id=${sqlText(orderId)}::uuid`)).toBe(String(revisedTotalCents));

        // Reopened: each line and the products total on screen, to the cent.
        await page.reload();
        for (const line of revisedLines) {
          const row = page.getByRole('row').filter({ hasText: line.name });
          await expect(row).toContainText(dollars(line.priceCents));
          await expect(row).toContainText(dollars(line.priceCents * line.qty));
        }
        for (const line of dropped) await expect(page.getByText(line.name)).toHaveCount(0);
        await expect(page.getByRole('row').filter({ hasText: 'Products total' })).toContainText(dollars(revisedTotalCents));

        // Order summary PDF (Print menu). T1.5: the fixture keeps the Manufacturer column on.
        const summaryPdf = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Print', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Order summary PDF', exact: true }).click();
        const summary = await summaryPdf;
        expect(summary.suggestedFilename()).toBe(`${orderNumber}_summary.pdf`);
        const text = await pdfText(summary, 'flow-order-summary');
        expect(text).toContain(orderNumber);
        expectPdfLines(text, revisedLines, revisedTotalCents, dropped);
        await test.step('T1.5 manufacturer column on order PDFs (PR #4682)', async () => {
          expect(text).toContain('Manufacturer');
          const makers = new Set(flowProducts.flatMap((p) => (p.revisedQty !== null && p.manufacturer ? [p.manufacturer] : [])));
          for (const maker of makers) expect(text).toContain(maker);
          // Golf's maker is on a dropped line only.
          expect(text).not.toContain('ZZ Gone Maker');
        });
      });

      await test.step.skip('T1.2 order from chosen lines', async () => {});

      await test.step('6. Signed delivery, then the posted invoice bills what was delivered', async () => {
        await page.getByRole('button', { name: /^Schedule delivery$/i }).click();
        await expect(page).toHaveURL(/\/deliveries\/new\?/i, { timeout: 15_000 });
        await expect(page.getByRole('spinbutton').first()).toBeVisible();
        const scheduled = page.waitForResponse((response) => response.url().endsWith('/rpc/create_delivery_with_items'));
        await page.getByRole('button', { name: /^Schedule delivery$/i }).last().click();
        const scheduledResponse = await scheduled;
        expect(scheduledResponse.ok(), await scheduledResponse.text()).toBe(true);
        await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]+/i, { timeout: 20_000 });
        const deliveryId = localSql(`SELECT id::text FROM public.deliveries WHERE order_id=${sqlText(orderId)}::uuid ORDER BY created_at DESC LIMIT 1`);
        expect(deliveryId).toMatch(/^[0-9a-f-]{36}$/i);
        const productList = revisedLines.map((line) => `${sqlText(line.id)}::uuid`).join(', ');
        const stock = () => Number(localSql(`SELECT sum(quantity_available) FROM public.inventory WHERE product_id IN (${productList})`));
        const deliveredQty = revisedLines.reduce((sum, line) => sum + line.qty, 0);
        await page.goto(`/deliveries/${deliveryId}`);
        await page.getByRole('button', { name: /^Start delivery$/i }).first().click();
        await page.getByRole('button', { name: /^Start delivery$/i }).last().click();
        const stockBefore = stock();
        await expect(page.getByText('Customer signature', { exact: true })).toBeVisible({ timeout: 15_000 });
        await page.getByLabel('Signed by (name)').fill('Invented Flow Recipient');
        await page.getByLabel('Email delivery receipt to customer').uncheck();
        const canvas = page.locator('canvas').last();
        const box = await canvas.boundingBox();
        if (!box) throw new Error('Signature canvas was not visible on the local delivery.');
        await page.mouse.move(box.x + 10, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.25, { steps: 5 });
        await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.65, { steps: 5 });
        await page.mouse.up();
        await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
        await page.getByRole('button', { name: /^Complete delivery$/i }).last().click();
        await expect(page.getByText(/completed/i).first()).toBeVisible({ timeout: 25_000 });
        const deliveryFacts = localSql(`SELECT d.status || '|' || coalesce(d.signed_by,'') || '|' || (d.signature_url IS NOT NULL)::text
            || '|' || count(di.id)::text || '|' || coalesce(sum(di.quantity),0)::text
          FROM public.deliveries d JOIN public.delivery_items di ON di.delivery_id=d.id WHERE d.id=${sqlText(deliveryId)}::uuid GROUP BY d.id`);
        const [deliveryStatus, signedBy, signatureStored, deliveryLines, deliveredSum] = deliveryFacts.split('|');
        expect([deliveryStatus, signedBy, signatureStored, deliveryLines]).toEqual(['completed', 'Invented Flow Recipient', 'true', String(revisedLines.length)]);
        expect(Number(deliveredSum)).toBe(deliveredQty);
        expect(stock()).toBe(stockBefore - deliveredQty);

        await expect.poll(() => localSql(`SELECT count(*)::text FROM public.invoices WHERE order_id=${sqlText(orderId)}::uuid AND status='draft'`), { timeout: 20_000 }).toBe('1');
        invoiceId = localSql(`SELECT id::text FROM public.invoices WHERE order_id=${sqlText(orderId)}::uuid AND status='draft' ORDER BY created_at DESC LIMIT 1`);
        await page.goto(`/invoices/${invoiceId}`);
        for (const line of revisedLines) await expect(page.getByText(line.name).first()).toBeVisible();
        // "Invoice total" is on the Amount due card and, only when the lines add up to it, under the lines
        // (InvoiceDetail.tsx). Both must be there and both must equal the revised total.
        const invoiceTotals = page.getByText('Invoice total', { exact: true }).locator('..');
        await expect(invoiceTotals).toContainText([dollars(revisedTotalCents), dollars(revisedTotalCents)]);
        const posting = page.waitForResponse((response) => response.url().endsWith('/rpc/post_invoice'));
        await page.getByRole('button', { name: /^Post invoice…$/i }).click();
        await page.getByRole('button', { name: /^(Post invoice|Post anyway)$/i }).last().click();
        const postedResponse = await posting;
        expect(postedResponse.ok(), await postedResponse.text()).toBe(true);
        await expect(page.getByText(/posted/i).first()).toBeVisible({ timeout: 20_000 });
        expect(localSql(`SELECT status || '|' || total_amount_cents::text || '|' || balance_cents::text FROM public.invoices WHERE id=${sqlText(invoiceId)}::uuid`))
          .toBe(`posted|${revisedTotalCents}|${revisedTotalCents}`);
        const invoiceLines: StoredLine[] = JSON.parse(localSql(`SELECT coalesce(json_agg(json_build_object('p', product_id,
            'q', quantity, 'u', unit_price_cents, 't', extended_cents) ORDER BY product_id), '[]')
          FROM public.invoice_items WHERE invoice_id=${sqlText(invoiceId)}::uuid`));
        expectLines(invoiceLines, byId(revisedLines));

        await page.getByRole('button', { name: /^Print…$/i }).click();
        const invoicePdf = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
        expectPdfLines(await pdfText(await invoicePdf, 'flow-invoice'), revisedLines, revisedTotalCents, dropped);
      });

      await test.step('7. Statement from AR Aging: PDF downloads and its figures equal the invoice', async () => {
        const invoiceNumber = localSql(`SELECT invoice_number FROM public.invoices WHERE id=${sqlText(invoiceId)}::uuid`);
        await page.goto('/ar-aging');
        await page.getByPlaceholder('Search customers...').fill(flowFarm);
        const row = page.getByRole('row').filter({ hasText: flowFarm });
        await row.getByRole('button', { name: 'Print Statement', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Statement' });
        const statementRead = page.waitForResponse((response) => response.url().endsWith('/rpc/get_detailed_statement_data'));
        const statementPdf = page.waitForEvent('download');
        await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click();
        const statementResponse = await statementRead;
        expect(statementResponse.ok(), await statementResponse.text()).toBe(true);
        const statement = await statementResponse.json() as {
          customer: { id: string }; outstanding_balance_cents: number; amount_due_cents: number;
          aging: Record<string, number>; transactions: Array<{ invoice_number: string; total_amount_cents: number; balance_cents: number }>;
        };
        expect(statement.customer.id).toBe(flowCustomerId);
        expect(statement.transactions.map((tx) => [tx.invoice_number, tx.total_amount_cents, tx.balance_cents]))
          .toEqual([[invoiceNumber, revisedTotalCents, revisedTotalCents]]);
        expect(statement.outstanding_balance_cents).toBe(revisedTotalCents);
        expect(statement.amount_due_cents).toBe(revisedTotalCents);
        expect(Object.values(statement.aging).reduce((sum, cents) => sum + cents, 0)).toBe(revisedTotalCents);
        const download = await statementPdf;
        expect(download.suggestedFilename()).toMatch(/^statement_.*\.pdf$/i);
        const text = await pdfText(download, 'flow-statement');
        expect(text.toLowerCase()).toContain(flowFarm.toLowerCase());
        expect(text).toContain(invoiceNumber);
        expect(text).toContain(dollars(revisedTotalCents));
      });

      await test.step.skip('T1.3 + T2.4 check tied to the order / held deposit on the statement', async () => {});
      await test.step.skip('T2.2 finance-charge preview (on hold)', async () => {});
    });
  });
});
