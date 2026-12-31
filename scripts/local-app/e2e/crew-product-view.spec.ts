import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// 20270504190000: a driver's and an applicator's screens name every product through products_crew, never ask for the
// products table, and no reply carries a selling price. With step 2 (products_office_read) applied, the table itself answers only
// admin, Office and sales reps. Invented data, removed afterwards.
const PRICES = ['4321.17', '3987.13', '3765.19', '87.61', '76.53', '65.47', '459123'];
const PRICE_KEYS = ['tier1_price', 'tier2_price', 'tier3_price', 'tier1_price_per_acre', 'tier2_price_per_acre', 'tier3_price_per_acre', 'msrp_cents'];
type Role = 'TEST' | 'REP' | 'OFFICE' | 'DRIVER' | 'APPLICATOR';
type Reply = { path: string; select: string; status: number; text: string };

async function signIn(browser: Browser, baseURL: string, role: Role) {
  const page = await (await browser.newContext({ baseURL })).newPage();
  const replies: Reply[] = [];
  const pending: Array<Promise<void>> = [];
  let auth: { origin: string; headers: Record<string, string> } | undefined;
  // Read here before the page gets it, so a navigation never discards a reply unscanned.
  await page.route(/\/rest\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const { apikey, authorization } = route.request().headers();
    if (authorization?.startsWith('Bearer ')) auth = { origin: url.origin, headers: { apikey, authorization } };
    const work = (async () => {
      const response = await route.fetch().catch(() => null);
      if (!response) { replies.push({ path: url.pathname, select: '', status: 599, text: 'no reply' }); await route.abort().catch(() => undefined); return; }
      const body = await response.body();
      replies.push({ path: url.pathname, select: url.searchParams.get('select') ?? '', status: response.status(), text: body.toString('utf8') });
      await route.fulfill({ response, body }).catch(() => undefined);
    })();
    pending.push(work);
    await work;
  });
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  const settle = async () => { await page.waitForLoadState('networkidle'); while (pending.length) await Promise.all(pending.splice(0)); };
  await settle();
  return { page, replies, settle, auth: () => auth! };
}

function scanCrew(who: string, replies: Reply[]) {
  expect(replies.filter((r) => /\/rest\/v1\/products$/.test(r.path) || /(^|[,(:\s])products(!\w+)?\s*\(/.test(r.select)).map((r) => `${who} ${r.path}?${r.select}`)).toEqual([]);
  // The phone page asks every job for batch work entries; a job without batch stock is refused, as before.
  expect(replies.filter((r) => r.status >= 400 && !r.text.includes('FIELD_WORK_BATCH_ONLY')).map((r) => `${who} ${r.status} ${r.path} ${r.text.slice(0, 160)}`)).toEqual([]);
  for (const text of [...PRICES, ...PRICE_KEYS]) expect(replies.filter((r) => r.text.includes(text)).map((r) => `${who} ${r.path}: ${text}`)).toEqual([]);
}

test('crew screens name products and read no price; office screens still price', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(300_000);
  const id = Object.fromEntries(['customer', 'product', 'retired', 'family', 'order', 'line', 'field', 'job', 'chem', 'jobField', 'open', 'todo', 'done', 'i1', 'i2', 'i3']
    .map((name) => [name, randomUUID()]));
  const tag = id.product.slice(0, 6).toUpperCase();
  const name = `Invented Crew Product ${tag}`;
  const retired = `Invented Retired Product ${tag}`;
  const who = (role: Role) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const [admin, driver, applicator] = [who('TEST'), who('DRIVER'), who('APPLICATOR')];
  const today = "(now() AT TIME ZONE 'America/Chicago')::date";
  const product = (key: string, label: string, active: boolean) => `INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit, rate_per_acre,
      tier1_price, tier2_price, tier3_price, tier1_price_per_acre, tier2_price_per_acre, tier3_price_per_acre, msrp_cents, pricing_version, is_active, is_rup, epa_registration, signal_word, rei_hours, phi_days, product_family_id)
    VALUES ('${id[key]}', '${label}', 'CPV-${key}-${tag}', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 4321.17, 3987.13, 3765.19, 87.61, 76.53, 65.47, 459123, 1, ${active}, true, '100-1', 'Caution', 12, 7, '${id.family}');`;
  const delivery = (key: string, status: string) => `INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver, status, scheduled_date)
    VALUES ('${id[key]}', 'CPV-${key}-${tag}', '${id.order}', '${id.customer}', '${admin}', '${driver}', '${status}', ${today});`;
  const item = (key: string, on: string) => `INSERT INTO public.delivery_items (id, delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
    VALUES ('${id[key]}', '${id[on]}', '${id.line}', '${id.product}', 2, ${on === 'done' ? 1 : 0}, 'Gal');`;
  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${id.customer}', 'Invented Crew Farm ${tag}', true);
      INSERT INTO public.product_families (id, name) VALUES ('${id.family}', 'Invented Family ${tag}');
      ${product('product', name, true)} ${product('retired', retired, false)}
      INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${id.order}', 'CPV-${tag}', '${id.customer}', 'confirmed');
      INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit, total_price, profit, net_margin)
        VALUES ('${id.line}', '${id.order}', '${id.product}', '${name}', 'Gal', 6, 0, 6, 10, 6, 60, 24, 40);
      ${delivery('open', 'in_progress')} ${delivery('todo', 'scheduled')} ${delivery('done', 'completed')}
      ${item('i1', 'open')} ${item('i2', 'todo')} ${item('i3', 'done')}
      INSERT INTO public.delivery_remainders (original_delivery_id, order_item_id, order_id, customer_id, product_id, quantity_remaining, status)
        VALUES ('${id.done}', '${id.line}', '${id.order}', '${id.customer}', '${id.product}', 1, 'pending');
      INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id.field}', '${id.customer}', 'Invented Crew Field ${tag}', 40, true);
      INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, applicator_id, total_acres, created_by)
        VALUES ('${id.job}', 'CPVJ-${tag}', '${id.customer}', 'scheduled', ${today}, '${applicator}', 40, '${admin}');
      INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat, sort_order) VALUES ('${id.jobField}', '${id.job}', '${id.field}', 40, 0);
      INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, sort_order)
        VALUES ('${id.chem}', '${id.job}', '${id.product}', 40, 'gal', 1, 'gal', 0), (gen_random_uuid(), '${id.job}', '${id.retired}', 40, 'gal', 1, 'gal', 1);
      INSERT INTO public.product_rate_events (event_type, product_id, reason, changed_by, after_values)
        VALUES ('corrected', '${id.product}', 'CPV-${tag}', '${admin}', '{"tier1_price_per_acre": 87.61}');
      INSERT INTO public.product_parent_events (parent_id, event_type, reason, changed_by, affected)
        VALUES (gen_random_uuid(), 'rates_set', 'CPV-${tag}', '${admin}', '[{"tier1_price_per_acre": 87.61}]');
      COMMIT;`);

    const d = await signIn(browser, baseURL!, 'DRIVER');
    const shot = (page: Page, file: string) => page.screenshot({ path: test.info().outputPath(`${file}.png`), fullPage: true });
    await d.page.goto(`/my-route/${id.open}`);
    await expect(d.page.getByText(name).first()).toBeVisible();
    await d.settle(); await shot(d.page, 'driver-stop');
    await d.page.goto(`/deliveries/${id.todo}`);
    await expect(d.page.getByText(name).first()).toBeVisible();
    // The restricted-use check ran and found the product restricted.
    await expect(d.page.getByText(new RegExp(`RUP products \\(${name}\\) require a valid applicator license`)).first()).toBeVisible();
    await d.settle(); await shot(d.page, 'driver-delivery');
    await d.page.goto(`/deliveries/${id.done}`);
    await expect(d.page.getByText(name).first()).toBeVisible();
    await d.settle();
    await d.page.goto('/deliveries');
    await expect(d.page.getByText(`CPV-todo-${tag}`).first()).toBeVisible();
    await d.settle();
    scanCrew('driver', d.replies);
    expect(d.replies.some((r) => r.select.includes('products_crew(') && r.text.includes(name))).toBe(true);

    const a = await signIn(browser, baseURL!, 'APPLICATOR');
    await a.page.goto('/jobs');
    await expect(a.page.getByText(`CPVJ-${tag}`).first()).toBeVisible();
    await a.settle();
    await a.page.goto(`/jobs/${id.job}`);
    await expect(a.page.getByText(`CPVJ-${tag}`).first()).toBeVisible();
    await a.settle(); await shot(a.page, 'applicator-job');
    // Both products reach the job page by name, the retired one too, with their packaging family in the picker list.
    const jobPage = a.replies.filter((r) => r.path.endsWith('/job_chemicals_crew')).map((r) => r.text).join();
    expect(jobPage).toContain(name); expect(jobPage).toContain(retired);
    expect(a.replies.some((r) => r.path.endsWith('/products_crew') && r.text.includes(`Invented Family ${tag}`))).toBe(true);
    // Field View reads a job's chemicals only once its card is opened.
    await a.page.goto('/field');
    await a.page.locator('button[aria-expanded="false"]').filter({ hasText: `CPVJ-${tag}` }).first().click();
    await expect(a.page.getByText(name).first()).toBeVisible(); await expect(a.page.getByText(retired).first()).toBeVisible();
    await a.settle(); await shot(a.page, 'applicator-field-view');
    for (const route of ['/mixer', '/dispatch', '/application-records', '/applicator-phone']) { await a.page.goto(route); await a.settle(); }
    const weights = await a.page.request.post(`${a.auth().origin}/rest/v1/rpc/get_loader_worksheet_weights`, { headers: a.auth().headers, data: { p_job_ids: [id.job] } });
    const worksheet = await weights.text();
    // The reads behind the applicator's prints (chemical report, safety sheet, loader worksheet), as those files send them.
    for (const [path, wanted] of [
      [`job_chemicals_crew?select=id,product_id,quantity,unit,rate_per_acre,rate_unit,rei_hours,phi_days,sort_order,product:products_crew(product_name)&job_id=eq.${id.job}`, retired],
      [`products_crew?select=id,rei_hours,phi_days,epa_registration,product_form,signal_word&id=in.(${id.product},${id.retired})`, 'Caution'],
      [`job_chemicals_crew?select=id,job_id,product_id,quantity,unit,product:products_crew(product_name)&job_id=in.(${id.job})&order=id`, name],
    ]) {
      const reply = await a.page.request.get(`${a.auth().origin}/rest/v1/${path}`, { headers: a.auth().headers });
      const text = await reply.text();
      expect(`${reply.status()} ${text}`).toContain(wanted);
      a.replies.push({ path, select: '', status: reply.status(), text });
    }
    expect(worksheet).toContain(name); expect(worksheet).toContain(retired);
    scanCrew('applicator', [...a.replies, { path: 'get_loader_worksheet_weights', select: '', status: weights.status(), text: worksheet }]);

    const restricted = localSql(`SELECT qual LIKE '%is_office%' FROM pg_policies WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'products_select';`) === 't';
    const direct = async (s: { page: Page; auth: () => { origin: string; headers: Record<string, string> } }) => {
      const reply = await s.page.request.get(`${s.auth().origin}/rest/v1/products?select=product_name,tier1_price&id=eq.${id.product}`, { headers: s.auth().headers });
      return JSON.stringify(await reply.json());
    };
    // With step 2's file in this checkout, its rule must be installed: never skip its checks quietly.
    expect(restricted).toBe(readdirSync(new URL('../../../supabase/migrations/', import.meta.url)).some((f) => f.endsWith('_products_office_read.sql')));
    if (restricted) for (const s of [d, a]) expect(await direct(s)).toBe('[]');
    // The rate and family history keeps per-acre prices, so it closes with the table. Each has a row here; the office reads it below.
    const history = async (s: { page: Page; auth: () => { origin: string; headers: Record<string, string> } }, table: string) => {
      const reply = await s.page.request.get(`${s.auth().origin}/rest/v1/${table}?select=reason&reason=eq.CPV-${tag}`, { headers: s.auth().headers });
      return `${reply.status()} ${await reply.text()}`;
    };
    if (restricted) for (const s of [d, a]) for (const table of ['product_rate_events', 'product_parent_events']) expect(await history(s, table)).toBe('200 []');
    for (const role of ['REP', 'OFFICE', 'TEST'] as const) {
      const s = await signIn(browser, baseURL!, role);
      for (const table of ['product_rate_events', 'product_parent_events']) expect(await history(s, table)).toBe(`200 [{"reason":"CPV-${tag}"}]`);
      expect(await direct(s)).toBe(JSON.stringify([{ product_name: name, tier1_price: 4321.17 }]));
      if (role !== 'OFFICE') {
        await s.page.goto(`/products/${id.product}`);
        await expect(s.page.getByText(name).first()).toBeVisible();
        await s.settle();
        expect(s.replies.some((r) => r.text.includes('4321.17'))).toBe(true);
        // Remaining items (office roles only) name the product through the view as well.
        await s.page.goto(`/deliveries/${id.done}`);
        await expect(s.page.locator('#delivery-remaining').getByText(name).first()).toBeVisible();
        // So does Mark Delivered (office roles only).
        await s.page.goto('/deliveries');
        await s.page.getByRole('button', { name: `Mark delivery CPV-todo-${tag} delivered`, exact: true }).first().click();
        await expect(s.page.getByRole('dialog').getByText(name).first()).toBeVisible();
        await shot(s.page, `${role}-mark-delivered`);
        // When a line comes back with no product, an admin cannot record it without proof either.
        if (role === 'TEST') {
          await s.page.route(/\/rest\/v1\/delivery_items/, async (route) => {
            const response = await route.fetch();
            const rows = await response.json() as Array<Record<string, unknown>>;
            await route.fulfill({ response, json: rows.map((row) => ({ ...row, product: null })) });
          });
          await s.page.goto('/deliveries');
          await s.page.getByRole('button', { name: `Mark delivery CPV-todo-${tag} delivered`, exact: true }).first().click();
          const dialog = s.page.getByRole('dialog');
          await dialog.getByLabel(/Record without proof/).check();
          await dialog.getByLabel(/Why is there no proof/).fill('Invented reason for the local proof');
          await dialog.getByRole('button', { name: 'Mark Delivered' }).click();
          await expect(s.page.getByText('The products on this delivery are not loaded').first()).toBeVisible();
          expect(localSql(`SELECT status FROM public.deliveries WHERE id = '${id.todo}';`)).toBe('scheduled');
        }
      }
      await s.page.context().close();
    }
    await d.page.context().close(); await a.page.context().close();
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.product_rate_events WHERE reason = 'CPV-${tag}'; DELETE FROM public.product_parent_events WHERE reason = 'CPV-${tag}';
      DELETE FROM public.job_chemicals WHERE job_id = '${id.job}'; DELETE FROM public.job_fields WHERE job_id = '${id.job}'; DELETE FROM public.jobs WHERE id = '${id.job}';
      DELETE FROM public.fields WHERE id = '${id.field}'; DELETE FROM public.delivery_remainders WHERE order_id = '${id.order}';
      DELETE FROM public.delivery_items WHERE order_item_id = '${id.line}'; DELETE FROM public.deliveries WHERE order_id = '${id.order}';
      DELETE FROM public.order_items WHERE order_id = '${id.order}'; DELETE FROM public.orders WHERE id = '${id.order}';
      DELETE FROM public.products WHERE id IN ('${id.product}', '${id.retired}'); DELETE FROM public.product_families WHERE id = '${id.family}';
      DELETE FROM public.customers WHERE id = '${id.customer}'; COMMIT;`);
  }
});
