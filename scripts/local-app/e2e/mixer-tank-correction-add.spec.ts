import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { localSql } from './local-db';

// #4649: a tank correction puts on a product that was left off, against the local database. Covers the tank, the stock
// ledger, a save whose reply is lost, a refused save, a tank someone else changed, a water-only tank, the leftover carried
// to the next tank, the office's correction of a closed job, and the question asked when the tank has the product already. Invented data only; the local office login does the work.
const tag = randomUUID().slice(0, 6);
const id = (name: string) => `md5('mixer-add-${tag}-${name}')::uuid`;
const loadA = randomUUID();
const loadB = randomUUID();
const email = process.env.LOCAL_TEST_EMAIL!;
const NOT_PLANNED = 'Add a product that was not planned';
const CORRECT = '**/rest/v1/rpc/correct_field_load';

const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
const row = (page: Page, product: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Remove ${product} ${tag}` }) });
const missed = (page: Page, product: string) => page.getByRole('group', { name: 'On the plan: tap one that was left off' }).getByRole('button', { name: new RegExp(`${product} ${tag}`) });
/** Every ledger row of these products, oldest first: product, a draw (-) or a credit (+), amount, warehouse. */
const stock = (load: string) => localSql(`SELECT coalesce(string_agg(replace(p.product_name, ' ${tag}', '') || ' ' || CASE WHEN t.from_location IS NULL THEN '+' ELSE '-' END
    || t.quantity::numeric(10,3) || ' ' || replace(coalesce(t.from_location, t.to_location), ' ${tag}', ''), '; ' ORDER BY r.revision_number, p.product_name, t.from_location NULLS LAST), '')
  FROM public.inventory_transactions t JOIN public.products p ON p.id = t.product_id JOIN public.field_load_revisions r ON r.id = t.field_load_revision_id
  WHERE t.field_load_id = '${load}'`);
const onHand = (product: string, place = 'Main Warehouse') => localSql(`SELECT quantity_available::numeric(10,3) FROM public.inventory WHERE product_id = ${id(product)} AND location = '${place}'`);
const contents = (load: string) => localSql(`SELECT string_agg(replace(i.product_name, ' ${tag}', '') || ' ' || i.input_amount::numeric(10,3) || ' ' || i.input_unit || ' = '
    || coalesce(i.stock_amount::numeric(10,3)::text, 'none') || CASE WHEN i.source_customer_supplied THEN ' customer' ELSE '' END || CASE WHEN i.originating_job_chemical_id IS NULL THEN ' unplanned' ELSE '' END,
    '; ' ORDER BY i.product_name, i.stock_location) FROM public.field_load_inputs i JOIN public.field_loads l ON l.current_revision_id = i.revision_id WHERE l.id = '${load}'`);
/** How every row of the tank as it is now is filed: product, amount, supplier, job, rate, warehouse. */
const filed = (load: string) => localSql(`SELECT replace(string_agg(concat_ws(' | ', i.product_name, i.input_amount::numeric(10,3), CASE WHEN i.source_customer_supplied THEN 'customer' ELSE coalesce(i.source_vendor_name, 'crx') END,
    coalesce(right(j.job_number, 1), 'no job'), coalesce(trim_scale(i.rate_per_acre) || ' ' || i.rate_unit, 'no rate'), i.stock_location), E'\\n' ORDER BY i.product_name, j.job_number), ' ${tag}', '')
  FROM public.field_load_inputs i JOIN public.field_loads l ON l.current_revision_id = i.revision_id LEFT JOIN public.jobs j ON j.id = i.originating_job_id WHERE l.id = '${load}'`).split('\n').map((row) => row.trim());
const revisions = (load: string) => localSql(`SELECT count(*) FROM public.field_load_revisions WHERE load_id = '${load}'`);

function asOffice(sql: string) {
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email}'`);
  return localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${actor}","role":"authenticated"}', true) \\g /dev/null
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;`);
}

async function correct(page: Page, load: string, reason: string) {
  await page.goto(`/mixer?load=${load}`);
  await page.getByRole('button', { name: 'Correct load' }).click();
  await expect(page.getByRole('button', { name: NOT_PLANNED })).toBeEnabled({ timeout: 20_000 });
  await page.getByLabel('Reason for the correction').fill(reason);
}
const saveCorrection = (page: Page) => page.getByRole('button', { name: 'Save correction' }).click();
const saved = (page: Page) => expect(page.getByText('Load corrected. Stock was adjusted to match.').first()).toBeVisible({ timeout: 20_000 });
async function pickProduct(page: Page, at: ReturnType<typeof row>, product: string) {
  await at.getByRole('combobox', { name: 'Product' }).fill(`${product} ${tag}`);
  await page.getByRole('option', { name: `${product} ${tag}` }).click();
}

const question = (page: Page) => page.getByRole('alertdialog');

test('a tank correction adds a product that was left off', async ({ page }, info) => {
  test.setTimeout(420_000); // A long walk: on a busy computer four minutes ran out near its end.
  await page.setViewportSize({ width: 820, height: 1180 });
  const product = (name: string) => `(${id(name.toLowerCase())}, '${name} ${tag}', 'liquid', 'Gal')`;
  const line = (n: string, jobKey: string, p: string, rate: number, order: number, customer = false, vendor = '') =>
    `(${id(n)}, ${id(jobKey)}, ${id(p)}, 1, 'gal', ${rate}, 'gal/ac', ${order}, 'Main Warehouse', ${customer}, ${customer ? '(SELECT id FROM public.vendors WHERE is_customer_source LIMIT 1)' : vendor ? id(vendor) : 'NULL'})`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.vendors (id, name) VALUES (${id('va')}, 'Vendor A ${tag}'), (${id('vb')}, 'Vendor B ${tag}');
    INSERT INTO public.customers (id, farm_name, account_number) VALUES (${id('cust')}, 'Invented Add Farm ${tag}', 'ADD-${tag}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (${id('f1')}, ${id('cust')}, 'North 40 ${tag}', 40);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit) VALUES ${['Herbicide', 'Booster', 'Adjuvant', 'Dye', 'Foam'].map(product).join(', ')};
    INSERT INTO public.warehouses (id, name, is_active) VALUES (${id('shed')}, 'Shed ${tag}', true);
    INSERT INTO public.inventory (product_id, location, quantity_available) VALUES (${id('herbicide')}, 'Main Warehouse', 100), (${id('booster')}, 'Main Warehouse', 100),
      (${id('dye')}, 'Main Warehouse', 100), (${id('adjuvant')}, 'Main Warehouse', 100), (${id('foam')}, 'Shed ${tag}', 100);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES (${id('rig')}, 'Add Rig ${tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name) VALUES (${id('crew')}, 'Add Crew ${tag}');
    INSERT INTO public.ground_crew_members (crew_id, name) VALUES (${id('crew')}, 'Pat ${tag}');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, vehicle_id, total_acres, stock_path) VALUES
      (${id('j1')}, 'ADD-${tag}-1', ${id('cust')}, 'scheduled', current_date, ${id('rig')}, 40, 'batch'), (${id('j2')}, 'ADD-${tag}-2', ${id('cust')}, 'scheduled', current_date, NULL, 40, 'batch'),
      (${id('j3')}, 'ADD-${tag}-3', ${id('cust')}, 'scheduled', current_date, NULL, 40, 'batch');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (${id('j1')}, ${id('f1')}, 40, 0), (${id('j2')}, ${id('f1')}, 40, 0), (${id('j3')}, ${id('f1')}, 40, 0);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, sort_order, warehouse, customer_supplied, source_vendor_id) VALUES
      ${[line('l1', 'j1', 'herbicide', 0.25, 0), line('l2', 'j1', 'booster', 0.125, 1, false, 'va'), line('l3', 'j1', 'adjuvant', 0.1, 2, true),
    line('m1', 'j2', 'herbicide', 0.25, 0), line('m2', 'j2', 'adjuvant', 0.1, 1, true), line('n1', 'j3', 'booster', 0.2, 0, false, 'vb')].join(', ')};
    COMMIT;`);
  // Every tank is saved with the herbicide only: 10 gal in 300 finished gallons.
  const confirm = (load: string, jobKey: string, lineKey: string) => `SELECT public.confirm_field_load('${load}', ${id('rig')}, 'Pat ${tag}', 300, 290, NULL, NULL, ARRAY[${id(jobKey)}],
    jsonb_build_array(jsonb_build_object('product_id', ${id('herbicide')}, 'amount', 10, 'unit', 'gal', 'job_id', ${id(jobKey)}, 'job_chemical_id', ${id(lineKey)})), 'confirm-${load}') \\g /dev/null`;
  asOffice(confirm(loadA, 'j1', 'l1'));
  expect(stock(loadA)).toBe('Herbicide -10.000 Main Warehouse');

  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  // 1. Two planned products and one unplanned were left off. The first save reaches the database but its reply is lost.
  await correct(page, loadA, 'Three products were left off');
  await missed(page, 'Booster').click();
  await row(page, 'Booster').getByLabel('Tank amount').fill('5');
  await missed(page, 'Adjuvant').click();
  await expect(row(page, 'Adjuvant').getByText(/Source: \(customer\)/)).toBeVisible();
  await row(page, 'Adjuvant').getByLabel('Tank amount').fill('4');
  await page.getByRole('button', { name: NOT_PLANNED }).click();
  const blank = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Remove this product' }) });
  await blank.getByLabel('Tank amount').fill('64');
  await saveCorrection(page);
  await expect(page.getByText('Row 4: pick a product.')).toBeVisible();
  await expect(page.getByText('Row 4: enter the unit (for example gal or fl oz).')).toBeVisible();
  await pickProduct(page, blank, 'Dye');
  await row(page, 'Dye').getByLabel('Unit').fill('fl oz');
  await shot(page, info, '01-three-added-portrait');
  const boxes = await page.locator('section[aria-labelledby="correct-heading"]').locator('button, input, textarea').evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).map((e) => Math.round(e.getBoundingClientRect().height)));
  expect(Math.min(...boxes)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1180, height: 820 });
  await shot(page, info, '02-three-added-landscape');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, info, '03-three-added-phone');
  await page.setViewportSize({ width: 820, height: 1180 });

  const keys: string[] = [];
  await page.route(CORRECT, async (route) => {
    keys.push((route.request().postDataJSON() as { p_idempotency_key: string }).p_idempotency_key);
    if (keys.length > 1) return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    return route.abort('connectionreset');
  });
  await saveCorrection(page);
  await expect(page.getByText('The correction may not have been saved. Tap Save correction again; it will not be counted twice.')).toBeVisible({ timeout: 20_000 });
  expect(revisions(loadA)).toBe('2');
  await expect(row(page, 'Booster').getByLabel('Tank amount')).toHaveValue('5');
  await expect(row(page, 'Dye').getByLabel('Unit')).toHaveValue('fl oz');
  await expect(page.getByLabel('Reason for the correction')).toHaveValue('Three products were left off');
  await shot(page, info, '04-lost-reply-keeps-rows');
  await saveCorrection(page);
  await saved(page);
  await page.unroute(CORRECT);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  // One correction, one draw for each CRX product, none for the customer's own; the herbicide did not move again.
  expect(revisions(loadA)).toBe('2');
  expect(stock(loadA)).toBe('Herbicide -10.000 Main Warehouse; Booster -5.000 Main Warehouse; Dye -0.500 Main Warehouse');
  expect(contents(loadA)).toBe('Adjuvant 4.000 gal = 4.000 customer; Booster 5.000 gal = 5.000; Dye 64.000 fl oz = 0.500 unplanned; Herbicide 10.000 gal = 10.000');
  // Each row keeps its own supplier, job and rate.
  expect(filed(loadA)).toEqual([
    'Adjuvant | 4.000 | customer | 1 | 0.1 gal/ac | Main Warehouse', 'Booster | 5.000 | Vendor A | 1 | 0.125 gal/ac | Main Warehouse',
    'Dye | 64.000 | crx | no job | no rate | Main Warehouse', 'Herbicide | 10.000 | crx | 1 | 0.25 gal/ac | Main Warehouse',
  ]);
  expect([onHand('booster'), onHand('dye'), onHand('adjuvant')]).toEqual(['95.000', '99.500', '100.000']);
  await shot(page, info, '05-tank-after-correction');

  // 2. Leftover 30 of 300 gal is carried: the next tank's carried-in mix holds a tenth of every product, added ones too.
  await page.getByRole('button', { name: 'Carried to next load' }).click();
  await page.getByLabel('Gallons left').fill('30');
  await page.getByRole('button', { name: 'Save leftover' }).click();
  await expect(page.getByText('Leftover: Carried to next load, 30 gal')).toBeVisible({ timeout: 20_000 });
  const next = randomUUID();
  asOffice(confirm(next, 'j1', 'l1'));
  await page.goto(`/mixer?load=${next}`);
  await expect(page.getByText('30 gal carried in')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Carried-in mix \(estimate\)/)).toContainText(`Adjuvant ${tag} (customer's own): 0.4 Gal, Booster ${tag}: 0.5 Gal, Dye ${tag}: 0.05 Gal, Herbicide ${tag}: 1 Gal`);
  await shot(page, info, '06-next-tank-carried-in');

  // 3. Dye is on the tank already, so picking it asks first; "Go to that row" adds nothing. Foam is not; the shed it came
  //    from closes before the save, so the database refuses it; what was typed stays and saves once the shed is open again.
  await correct(page, loadA, 'Foam came from the shed');
  await page.getByRole('button', { name: NOT_PLANNED }).click();
  await pickProduct(page, blank, 'Dye');
  await expect(question(page)).toContainText('Already on this tank: 64 fl oz. Add more, or fix that row?');
  await shot(page, info, '07-already-on-this-tank-portrait');
  const taps = await question(page).getByRole('button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  expect(Math.min(...taps)).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, info, '07b-already-on-this-tank-phone');
  await page.setViewportSize({ width: 820, height: 1180 });
  await question(page).getByRole('button', { name: 'Go to that row' }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(row(page, 'Dye').getByLabel('Tank amount')).toBeFocused();
  await expect(blank).toHaveCount(0);
  await page.getByRole('button', { name: NOT_PLANNED }).click();
  await pickProduct(page, blank, 'Foam');
  await row(page, 'Foam').getByLabel('Tank amount').fill('3');
  await row(page, 'Foam').getByLabel('Unit').fill('gal');
  await row(page, 'Foam').getByRole('button', { name: /Warehouse/ }).click();
  await page.getByRole('option', { name: `Shed ${tag}` }).click();
  localSql(`UPDATE public.warehouses SET is_active = false WHERE id = ${id('shed')}`);
  await saveCorrection(page);
  await expect(page.getByText('Pick an active warehouse for every product. Nothing was saved.')).toBeVisible({ timeout: 20_000 });
  expect(revisions(loadA)).toBe('2');
  await expect(row(page, 'Foam').getByLabel('Tank amount')).toHaveValue('3');
  localSql(`UPDATE public.warehouses SET is_active = true WHERE id = ${id('shed')}`);
  await saveCorrection(page);
  await saved(page);
  expect(stock(loadA)).toMatch(/; Foam -3\.000 Shed$/);
  await correct(page, loadA, 'Shed foam was 2');
  const typed = row(page, 'Foam').getByLabel('Tank amount');
  await typed.fill('2');
  // 4. The office changed this tank to 4 gal meanwhile: the correction is refused, the tank is shown as it is now, and what was typed stays beside it.
  asOffice(`SELECT public.correct_field_load('${loadA}', (SELECT current_revision_id FROM public.field_loads WHERE id = '${loadA}'), 'Office', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'product_id', x->'product_id', 'amount', CASE WHEN x->>'product_id' = ${id('foam')}::text THEN '4'::jsonb ELSE x->'amount' END, 'unit', x->'unit', 'warehouse_id', x->'warehouse_id', 'job_id', x->'originating_job_id', 'job_chemical_id', x->'originating_job_chemical_id',
      'rate_per_acre', x->'rate_per_acre', 'rate_unit', x->'rate_unit'))) FROM jsonb_array_elements(public.get_field_load('${loadA}')->'revisions'->-1->'inputs') x), 'office-${tag}') \\g /dev/null`);
  await saveCorrection(page);
  const beside = page.getByRole('region', { name: 'What you typed' });
  await expect(beside.getByText('This tank may have changed. Check it against what you typed, and correct it again if something is missing.')).toBeVisible({ timeout: 20_000 });
  await expect(beside.getByText(`Foam ${tag} · 2 gal · Not on the plan · CRX stock · Shed ${tag}`)).toBeVisible();
  await expect(beside.getByText('Reason: Shed foam was 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save correction' })).toHaveCount(0);
  await expect(page.getByText(`4 gal · Shed ${tag}`)).toBeVisible();
  await expect(page.getByText(`3 gal · Shed ${tag}`)).toHaveCount(0);
  await shot(page, info, '07c-what-was-typed-beside-the-tank');
  expect(onHand('foam', `Shed ${tag}`)).toBe('96.000');
  await page.getByRole('button', { name: 'Correct load' }).click();
  await expect(page.getByRole('button', { name: NOT_PLANNED })).toBeEnabled({ timeout: 20_000 });
  await page.getByLabel('Reason for the correction').fill('Shed foam was 2');
  await typed.fill('2');
  await saveCorrection(page);
  await saved(page);
  await expect(beside).toHaveCount(0);
  expect(onHand('foam', `Shed ${tag}`)).toBe('98.000');
  expect(onHand('booster')).toBe('95.000');
  expect(filed(loadA)).toEqual([
    'Adjuvant | 4.000 | customer | 1 | 0.1 gal/ac | Main Warehouse', 'Booster | 5.000 | Vendor A | 1 | 0.125 gal/ac | Main Warehouse',
    'Dye | 64.000 | crx | no job | no rate | Main Warehouse', 'Foam | 2.000 | crx | no job | no rate | Shed', 'Herbicide | 10.000 | crx | 1 | 0.25 gal/ac | Main Warehouse',
  ]);
  // The later tank already took that leftover: its share follows the correction, a tenth of each product.
  expect(asOffice(`SELECT string_agg(trim_scale((m->>'amount')::numeric)::text, ' ' ORDER BY m->>'product_name') FROM jsonb_array_elements(public.get_field_load('${next}')->'carried_in_mix') m
    WHERE m->>'product_id' IN (${id('booster')}::text, ${id('foam')}::text);`)).toBe('0.5 0.2');

  // 5. A tank corrected to water only, then fixed by adding what went in.
  asOffice(confirm(loadB, 'j2', 'm1'));
  await correct(page, loadB, 'Wrong product logged');
  await row(page, 'Herbicide').getByLabel('Tank amount').fill('0');
  await saveCorrection(page);
  await saved(page);
  expect(stock(loadB)).toBe('Herbicide -10.000 Main Warehouse; Herbicide +10.000 Main Warehouse');
  await correct(page, loadB, 'Booster went in');
  await page.getByRole('button', { name: NOT_PLANNED }).click();
  await pickProduct(page, blank, 'Booster');
  await row(page, 'Booster').getByLabel('Tank amount').fill('6');
  await row(page, 'Booster').getByLabel('Unit').fill('gal');
  await shot(page, info, '08-water-only-tank');
  await saveCorrection(page);
  await saved(page);
  expect(stock(loadB)).toBe('Herbicide -10.000 Main Warehouse; Herbicide +10.000 Main Warehouse; Booster -6.000 Main Warehouse');

  // 5b. A save whose reply is lost, then Cancel: the tank is read again and shown with what was typed beside it; the next correction starts from it.
  await correct(page, loadB, 'Booster was 7');
  await row(page, 'Booster').getByLabel('Tank amount').fill('7');
  await page.route(CORRECT, async (route) => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort('connectionreset');
  }, { times: 1 });
  await saveCorrection(page);
  await expect(page.getByText(/The correction may not have been saved/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Cancel correction' }).click();
  await expect(page.getByText('7 gal · Main Warehouse')).toBeVisible({ timeout: 20_000 });
  await expect(beside.getByText('Reason: Booster was 7')).toBeVisible();
  const before = Number(revisions(loadB));
  await page.getByRole('button', { name: 'Correct load' }).click();
  await expect(page.getByRole('button', { name: NOT_PLANNED })).toBeEnabled({ timeout: 20_000 });
  await row(page, 'Booster').getByLabel('Tank amount').fill('6');
  await page.getByLabel('Reason for the correction').fill('No, 6');
  await saveCorrection(page);
  await saved(page);
  expect(Number(revisions(loadB))).toBe(before + 1);
  expect(stock(loadB)).toMatch(/; Booster -6\.000 Main Warehouse; Booster -1\.000 Main Warehouse; Booster \+1\.000 Main Warehouse$/);

  // 6. The job closed and the office opened a correction on it: the planned product still shows with its own source.
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.jobs SET status = 'completed', completed_at = now() WHERE id = ${id('j2')};
    INSERT INTO public.field_job_corrections (job_id, reason, opened_by, had_invoice, billable_before, start_key, start_fingerprint)
      SELECT ${id('j2')}, 'Invented', id, false, '[]', 'start-${tag}', 'invented' FROM public.profiles WHERE email = '${email}'; COMMIT;`);
  await correct(page, loadB, 'Adjuvant went in');
  await expect(missed(page, 'Adjuvant')).toContainText('Source: (customer)');
  await missed(page, 'Adjuvant').click();
  await row(page, 'Adjuvant').getByLabel('Tank amount').fill('4');
  await shot(page, info, '09-closed-job-correction');
  await saveCorrection(page);
  await saved(page);
  const whole = contents(loadB);
  expect(whole).toBe('Adjuvant 4.000 gal = 4.000 customer; Booster 6.000 gal = 6.000 unplanned; Herbicide 0.000 gal = 0.000');
  expect(onHand('adjuvant')).toBe('100.000');

  // 6b. Foam stood in for the grower's adjuvant, then it turns out it was the adjuvant after all: the row gets its planned line
  //     and source back, also on this closed job, and the foam comes back into stock.
  const foam = Number(onHand('foam'));
  await correct(page, loadB, 'Foam was used instead');
  await pickProduct(page, row(page, 'Adjuvant'), 'Foam');
  await saveCorrection(page);
  await saved(page);
  expect(Number(onHand('foam'))).toBe(foam - 4);
  await correct(page, loadB, 'It was the adjuvant');
  await pickProduct(page, row(page, 'Foam'), 'Adjuvant');
  await expect(row(page, 'Adjuvant').getByText(/Source: \(customer\)/)).toBeVisible();
  await saveCorrection(page);
  await saved(page);
  expect(contents(loadB)).toBe(whole);
  expect(Number(onHand('foam'))).toBe(foam);
  expect(onHand('adjuvant')).toBe('100.000');

  // 7. A tank for two jobs has the first job's booster from Vendor A. The second job's was left off: its button keeps
  //    Vendor B, that job and its rate, now and in the next correction.
  const loadC = randomUUID();
  asOffice(`SELECT public.confirm_field_load('${loadC}', ${id('rig')}, 'Pat ${tag}', 300, 290, NULL, NULL, ARRAY[${id('j1')}, ${id('j3')}],
    jsonb_build_array(jsonb_build_object('product_id', ${id('booster')}, 'amount', 5, 'unit', 'gal', 'job_id', ${id('j1')}, 'job_chemical_id', ${id('l2')})), 'confirm-${loadC}') \\g /dev/null`);
  await correct(page, loadC, 'The other booster was left off');
  await expect(missed(page, 'Booster')).toContainText(`ADD-${tag}-3 · Invented Add Farm ${tag} · Source: Vendor B ${tag}`);
  await expect(missed(page, 'Booster')).toContainText('Already on this tank');
  await missed(page, 'Booster').click();
  await expect(question(page)).toContainText('Already on this tank: 5 gal. Add more, or fix that row?');
  await question(page).getByRole('button', { name: 'Add more' }).click();
  await expect(row(page, 'Booster').last().getByLabel('Tank amount')).toBeFocused();
  await row(page, 'Booster').last().getByLabel('Tank amount').fill('8');
  await shot(page, info, '10-two-jobs-two-suppliers');
  await saveCorrection(page);
  await saved(page);
  const both = (amount: number) => ['Booster | 5.000 | Vendor A | 1 | 0.125 gal/ac | Main Warehouse', `Booster | ${amount}.000 | Vendor B | 3 | 0.2 gal/ac | Main Warehouse`];
  expect(filed(loadC)).toEqual(both(8));
  await correct(page, loadC, 'It was 9');
  await row(page, 'Booster').filter({ hasText: `ADD-${tag}-3` }).getByLabel('Tank amount').fill('9');
  await saveCorrection(page);
  await saved(page);
  expect(filed(loadC)).toEqual(both(9));

  // 7b. A row left for one already there keeps what was typed. Once put on, its box still names the product after a planned row
  //     of that product is taken off, and it is saved as shown.
  await correct(page, loadC, 'Vendor A was a mistake');
  await page.getByRole('button', { name: NOT_PLANNED }).click();
  await blank.getByLabel('Tank amount').fill('3');
  await blank.getByLabel('Unit').fill('gal');
  await pickProduct(page, blank, 'Foam');
  await pickProduct(page, row(page, 'Foam'), 'Booster');
  await expect(question(page)).toContainText(`the Foam ${tag} row you were changing comes off and is not saved. It waits under "Removed just now".`);
  await shot(page, info, '10a-what-becomes-of-the-row');
  await question(page).getByRole('button', { name: /^Go to row 1/ }).click();
  await expect(row(page, 'Foam')).toHaveCount(0);
  await expect(blank).toHaveCount(0);
  await shot(page, info, '10b-typed-row-kept');
  await page.getByRole('group', { name: 'Removed just now: tap to put it back' }).getByRole('button', { name: /3 gal/ }).click();
  await pickProduct(page, row(page, 'Foam'), 'Booster');
  await question(page).getByRole('button', { name: 'Add more' }).click();
  await row(page, 'Booster').filter({ hasText: `ADD-${tag}-1` }).getByRole('button', { name: `Remove Booster ${tag}` }).click();
  await expect(row(page, 'Booster')).toHaveCount(2);
  await expect(row(page, 'Booster').last().getByRole('combobox', { name: 'Product' })).toHaveValue(`Booster ${tag}`);
  await shot(page, info, '10c-row-still-names-its-product');
  await saveCorrection(page);
  await saved(page);
  expect(filed(loadC).sort()).toEqual(['Booster | 3.000 | crx | no job | no rate | Main Warehouse', both(9)[1]]);

  // 8. The grower's jug was logged as 7 gal of CRX stock. Its planned button asks first, so 7 more is not added on top by
  //    mistake: the wrong row goes to 0, the planned line is added, and the CRX stock comes back.
  const loadD = randomUUID();
  asOffice(`SELECT public.confirm_field_load('${loadD}', ${id('rig')}, 'Pat ${tag}', 300, 290, NULL, NULL, ARRAY[${id('j1')}],
    jsonb_build_array(jsonb_build_object('product_id', ${id('adjuvant')}, 'amount', 7, 'unit', 'gal'), jsonb_build_object('product_id', ${id('foam')}, 'amount', 2, 'unit', 'gal', 'warehouse_id', ${id('shed')})), 'confirm-${loadD}') \\g /dev/null`);
  expect(onHand('adjuvant')).toBe('93.000');
  await correct(page, loadD, "It was the grower's own");
  await missed(page, 'Adjuvant').click();
  await expect(question(page)).toContainText('Already on this tank: 7 gal. Add more, or fix that row?');
  await question(page).getByRole('button', { name: 'Go to that row' }).click();
  await expect(row(page, 'Adjuvant').getByLabel('Tank amount')).toBeFocused();
  await row(page, 'Adjuvant').getByLabel('Tank amount').fill('0');
  await missed(page, 'Adjuvant').click();
  await expect(question(page)).toHaveCount(0);
  await row(page, 'Adjuvant').last().getByLabel('Tank amount').fill('7');
  await saveCorrection(page);
  await saved(page);
  expect(filed(loadD).sort()).toEqual(['Adjuvant | 0.000 | crx | no job | no rate | Main Warehouse', 'Adjuvant | 7.000 | customer | 1 | 0.1 gal/ac | Main Warehouse', 'Foam | 2.000 | crx | no job | no rate | Shed']);
  expect(onHand('adjuvant')).toBe('100.000');

  // 9. Its shed has closed. Another 3 gal of dye went in twice from one warehouse: "Add more" saves both rows, and the foam
  //    row keeps its closed shed. The next correction still knows the rows apart.
  localSql(`UPDATE public.warehouses SET is_active = false WHERE id = ${id('shed')}`);
  const dye = Number(onHand('dye'));
  await correct(page, loadD, 'Dye went in twice');
  await expect(row(page, 'Foam').getByRole('button', { name: /Warehouse/ })).toContainText(`Shed ${tag} (closed)`);
  for (const amount of ['7', '3']) {
    await page.getByRole('button', { name: NOT_PLANNED }).click();
    await pickProduct(page, blank, 'Dye');
    if (amount === '3') await question(page).getByRole('button', { name: 'Add more' }).click();
    await row(page, 'Dye').last().getByLabel('Tank amount').fill(amount);
    await row(page, 'Dye').last().getByLabel('Unit').fill('gal');
  }
  await shot(page, info, '11-two-rows-of-one-product');
  await saveCorrection(page);
  await saved(page);
  expect(Number(onHand('dye'))).toBe(dye - 10);
  await correct(page, loadD, 'The 3 was 4');
  const small = row(page, 'Dye').filter({ has: page.locator('input[value="3"]') });
  await small.getByLabel('Tank amount').fill('4');
  await saveCorrection(page);
  await saved(page);
  expect(Number(onHand('dye'))).toBe(dye - 11);
  expect(filed(loadD).filter((r) => !r.startsWith('Adjuvant')).sort()).toEqual(['Dye | 4.000 | crx | no job | no rate | Main Warehouse', 'Dye | 7.000 | crx | no job | no rate | Main Warehouse', 'Foam | 2.000 | crx | no job | no rate | Shed']);
  localSql(`UPDATE public.warehouses SET is_active = true WHERE id = ${id('shed')}`);
});
