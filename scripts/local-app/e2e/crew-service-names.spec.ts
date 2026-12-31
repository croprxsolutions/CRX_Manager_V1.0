import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { expect, test, type Browser } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// 20270505000000: an applicator's screens name the application service through application_services_crew, no crew reply
// carries a service rate, a recipe price or a return credit, and office screens still price. With step 2 (service_recipe_office_read) applied,
// the tables themselves answer only office roles. Invented data, removed afterwards.
const AMOUNTS = ['431719', '287641', '398713', '876553'];
const KEYS = ['default_rate_per_acre_cents', 'cost_per_acre_cents', 'price_per_unit_cents', 'total_credit_cents', 'unit_price_cents'];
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
  const get = async (path: string) => {
    const reply = await page.request.get(`${auth!.origin}/rest/v1/${path}`, { headers: auth!.headers });
    return `${reply.status()} ${await reply.text()}`;
  };
  return { page, replies, settle, get };
}

// The page and the phone ask every job for batch work entries; a job without batch stock is refused, as before.
const isFailure = (r: Reply) => r.status >= 400
  && !(/\/rpc\/get_field_job_(work|tank_flags)$/.test(r.path) && r.text.includes('FIELD_WORK_BATCH_ONLY'));

function scanCrew(who: string, replies: Reply[]) {
  const priced = 'application_services|blend_recipe_items|returns|return_items';
  expect(replies.filter((r) => new RegExp(`/rest/v1/(${priced})$`).test(r.path) || new RegExp(`(^|[,(:\\s])(${priced})(!\\w+)*\\s*\\(`).test(r.select))
    .map((r) => `${who} ${r.path}?${r.select}`)).toEqual([]);
  expect(replies.filter(isFailure).map((r) => `${who} ${r.status} ${r.path} ${r.text.slice(0, 160)}`)).toEqual([]);
  // An amount counts where a value stands, so a random id that happens to hold its digits does not.
  // Checked in cents and in dollars.
  const amounts = AMOUNTS.flatMap((n) => [`${n}\\b`, `${n.slice(0, -2)}\\.${n.slice(-2)}\\b`]);
  for (const text of [...amounts.map((n) => `[:,[]\\s*"?${n}`), ...KEYS]) expect(replies.filter((r) => new RegExp(text).test(r.text)).map((r) => `${who} ${r.path}: ${text}`)).toEqual([]);
}

// Each page must really open: a redirect or an error page would make the scan pass on nothing.
async function visit(s: Awaited<ReturnType<typeof signIn>>, pages: Record<string, string | RegExp>) {
  for (const [route, heading] of Object.entries(pages)) {
    await s.page.goto(route);
    await expect(s.page.getByRole('heading', { name: heading }).first()).toBeVisible();
    expect(new URL(s.page.url()).pathname).toBe(route);
    await s.settle();
  }
}

test('crew screens name the service and read no price; office screens still price', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(300_000);
  const id = Object.fromEntries(['customer', 'product', 'field', 'job', 'jobField', 'otherJob', 'service', 'retired', 'recipe', 'line', 'return', 'returnLine', 'delivery', 'order']
    .map((name) => [name, randomUUID()]));
  const tag = id.service.slice(0, 6).toUpperCase();
  const service = `Invented Service ${tag}`;
  const recipe = `Invented Recipe ${tag}`;
  const who = (role: Role) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const [admin, driver, applicator] = [who('TEST'), who('DRIVER'), who('APPLICATOR')];
  const today = "(now() AT TIME ZONE 'America/Chicago')::date";
  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order)
        VALUES ('${id.service}', '${service}', 431719, 287641, true, 1), ('${id.retired}', 'Invented Retired Service ${tag}', 431719, 287641, false, 2);
      INSERT INTO public.customers (id, farm_name, is_active, default_application_service_id) VALUES ('${id.customer}', 'Invented Service Farm ${tag}', true, '${id.service}');
      INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, is_active) VALUES ('${id.product}', 'Invented Mix Product ${tag}', 'CSN-${tag}', 'liquid', 'Gal', 'Gal', true);
      INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES ('${id.recipe}', '${recipe}', 'generic', '${admin}');
      INSERT INTO public.blend_recipe_items (id, recipe_id, product_id, product_name, quantity, unit, rate_per_acre, price_per_unit_cents, sort_order)
        VALUES ('${id.line}', '${id.recipe}', '${id.product}', 'Invented Mix Product ${tag}', 40, 'Gal', 1, 398713, 0);
      INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id.field}', '${id.customer}', 'Invented Service Field ${tag}', 40, true);
      INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, applicator_id, total_acres, created_by, application_service_id)
        VALUES ('${id.job}', 'CSNJ-${tag}', '${id.customer}', 'scheduled', ${today}, '${applicator}', 40, '${admin}', '${id.service}'),
          ('${id.otherJob}', 'CSNO-${tag}', '${id.customer}', 'scheduled', ${today}, '${applicator}', 40, '${admin}', '${id.retired}');
      INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat, sort_order) VALUES ('${id.jobField}', '${id.job}', '${id.field}', 40, 0);
      INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${id.order}', 'CSN-${tag}', '${id.customer}', 'confirmed');
      INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver, status, scheduled_date)
        VALUES ('${id.delivery}', 'CSN-D-${tag}', '${id.order}', '${id.customer}', '${admin}', '${driver}', 'scheduled', ${today});
      INSERT INTO public.returns (id, return_number, order_id, customer_id, status, reason, requested_by, total_credit_cents)
        VALUES ('${id.return}', 'CSN-R-${tag}', '${id.order}', '${id.customer}', 'requested', 'other', '${applicator}', 876553);
      INSERT INTO public.return_items (id, return_id, order_item_id, product_id, product_name, quantity, unit, unit_price_cents, extended_cents)
        VALUES ('${id.returnLine}', '${id.return}', gen_random_uuid(), '${id.product}', 'Invented Mix Product ${tag}', 1, 'Gal', 876553, 876553);
      COMMIT;`);

    const restricted = localSql(`SELECT qual LIKE '%is_office%' FROM pg_policies WHERE schemaname = 'public' AND tablename = 'application_services' AND policyname = 'application_services_select';`) === 't';
    // With step 2's file in this checkout, its rules must be installed: never skip its checks quietly.
    expect(restricted).toBe(readdirSync(new URL('../../../supabase/migrations/', import.meta.url)).some((f) => f.endsWith('_service_recipe_office_read.sql')));
    const direct = {
      services: `application_services?select=name,default_rate_per_acre_cents&id=eq.${id.service}`,
      recipe: `blend_recipe_items?select=price_per_unit_cents&id=eq.${id.line}`,
      returns: `returns?select=total_credit_cents&id=eq.${id.return}`,
      returnLines: `return_items?select=unit_price_cents&id=eq.${id.returnLine}`,
    };

    const a = await signIn(browser, baseURL!, 'APPLICATOR');
    await a.page.goto('/jobs');
    await expect(a.page.getByText(`CSNJ-${tag}`).first()).toBeVisible();
    await a.settle();
    // The Type filter offers the active service and not the retired one.
    const list = a.replies.filter((r) => r.path.endsWith('/application_services_crew')).map((r) => r.text).join();
    expect(list).toContain(service); expect(list).not.toContain('Invented Retired Service');
    // Choosing it keeps this job and drops the one with another service.
    await expect(a.page.getByText(`CSNO-${tag}`).first()).toBeVisible();
    await a.page.getByRole('button', { name: 'More', exact: true }).click();
    await a.page.getByText('All Types', { exact: true }).click();
    await a.page.getByLabel(service, { exact: true }).check();
    await a.page.getByRole('button', { name: 'Search *', exact: true }).click();
    await a.settle();
    await expect(a.page.getByText(`CSNJ-${tag}`).first()).toBeVisible();
    await expect(a.page.getByText(`CSNO-${tag}`)).toHaveCount(0);
    await a.page.goto(`/jobs/${id.job}`);
    await expect(a.page.getByText('Application Service', { exact: true })).toBeVisible();
    await expect(a.page.getByText(service, { exact: true })).toBeVisible();
    await a.settle();
    await a.page.screenshot({ path: test.info().outputPath('applicator-job.png'), fullPage: true });
    await visit(a, { '/field': 'My Day', '/mixer': 'Mixer Tablet', '/dispatch': /^(Job Map|Job List|Dispatch Jobs|Dispatched List)$/,
      '/application-records': 'Application Records', '/applicator-phone': 'My field work' });
    scanCrew('applicator', a.replies);

    const d = await signIn(browser, baseURL!, 'DRIVER');
    await d.page.goto('/deliveries');
    await expect(d.page.getByText(`CSN-D-${tag}`).first()).toBeVisible();
    await d.settle();
    const farm = `Invented Service Farm ${tag}`;
    await visit(d, { [`/deliveries/${id.delivery}`]: farm, '/my-route': 'My Route', [`/my-route/${id.delivery}`]: farm });
    scanCrew('driver', d.replies);

    for (const s of [a, d]) {
      expect(await s.get(`application_services_crew?select=*&id=eq.${id.service}`)).toBe(`200 ${JSON.stringify([{ id: id.service, name: service, is_active: true, sort_order: 1 }])}`);
      expect(await s.get(`application_services_crew?select=default_rate_per_acre_cents`)).toMatch(/^400 /);
      if (restricted) for (const path of Object.values(direct)) expect(await s.get(path)).toBe('200 []');
      await s.page.context().close();
    }

    for (const role of ['REP', 'OFFICE', 'TEST'] as const) {
      const s = await signIn(browser, baseURL!, role);
      expect(await s.get(direct.services)).toBe(`200 ${JSON.stringify([{ name: service, default_rate_per_acre_cents: 431719 }])}`);
      expect(await s.get(direct.recipe)).toBe('200 [{"price_per_unit_cents":398713}]');
      // Office does not read returns today, and still does not.
      expect(await s.get(direct.returns)).toBe(role === 'OFFICE' ? '200 []' : '200 [{"total_credit_cents":876553}]');
      expect(await s.get(direct.returnLines)).toBe(role === 'OFFICE' ? '200 []' : '200 [{"unit_price_cents":876553}]');
      // The customer page's service picker prices the service for every office role.
      await s.page.goto(`/customers/${id.customer}`);
      await expect(s.page.locator('option', { hasText: `${service} ($4,317.19/ac default)` }).first()).toBeAttached();
      await s.settle();
      if (role !== 'OFFICE') {
        await s.page.goto('/jobs');
        await expect(s.page.getByText(`CSNJ-${tag}`).first()).toBeVisible();
        await s.settle();
        expect(s.replies.some((r) => r.path.endsWith('/application_services_crew') && r.text.includes(service))).toBe(true);
        await s.page.goto(`/jobs/${id.job}`);
        await expect(s.page.locator('option', { hasText: `${service} ($4,317.19/ac default)` }).first()).toBeAttached();
        await s.settle();
        // Loading a recipe still brings its saved price.
        await s.page.getByRole('button', { name: 'Select Recipe' }).click();
        await s.page.getByLabel('Select recipe', { exact: true }).selectOption({ label: recipe });
        await s.page.getByRole('button', { name: 'Load Recipe' }).click();
        await expect(s.page.getByText(/Loaded 1 product from recipe/)).toBeVisible();
        expect(s.replies.some((r) => r.path.endsWith('/blend_recipe_items') && r.text.includes('398713'))).toBe(true);
        await s.page.screenshot({ path: test.info().outputPath(`${role}-job-recipe.png`), fullPage: true });
      }
      expect(s.replies.filter(isFailure).map((r) => `${role} ${r.status} ${r.path} ${r.text.slice(0, 160)}`)).toEqual([]);
      await s.page.context().close();
    }
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.return_items WHERE id = '${id.returnLine}'; DELETE FROM public.returns WHERE id = '${id.return}';
      DELETE FROM public.deliveries WHERE id = '${id.delivery}'; DELETE FROM public.orders WHERE id = '${id.order}';
      DELETE FROM public.job_fields WHERE job_id = '${id.job}'; DELETE FROM public.jobs WHERE id IN ('${id.job}', '${id.otherJob}'); DELETE FROM public.fields WHERE id = '${id.field}';
      DELETE FROM public.blend_recipe_items WHERE id = '${id.line}'; DELETE FROM public.blend_recipes WHERE id = '${id.recipe}';
      DELETE FROM public.products WHERE id = '${id.product}'; DELETE FROM public.customers WHERE id = '${id.customer}';
      DELETE FROM public.application_services WHERE id IN ('${id.service}', '${id.retired}'); COMMIT;`);
  }
});
