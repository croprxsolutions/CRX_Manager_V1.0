import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// The safe-save trial on a bad connection: proof cases B1 to B9 of
// docs/plans/2026-12-22-safe-save-trial-CONTRACT.md, on both screens. Invented records only.
test.use({ video: 'on' });

// A busy computer can take longer than the usual 5 seconds to get a save to the database.
const SLOW = { timeout: 30_000 };
const LOOKUP = '**/rpc/get_request_status';
const LOST = /We can't tell yet whether this (recipe|delivery) saved/;
const MAYBE = /may have gone through, but we couldn't confirm it/;

async function signIn(page: Page, who: 'TEST' | 'REP' = 'TEST') {
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${who}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${who}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

const idOf = (who: 'TEST' | 'REP') =>
  localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${who}_EMAIL`]!.replaceAll("'", "''")}';`);

/** One screen of the trial: how to open it, fill it, save it, and read back everything that was saved. */
interface Screen {
  rpc: string;
  open: () => Promise<void>;
  /** Types the record; `text` is the part that varies. */
  fill: (text: string) => Promise<void>;
  /** A field that shows whether the form is locked and still holds `text`. */
  field: () => ReturnType<Page['getByRole']>;
  save: () => ReturnType<Page['getByRole']>;
  /** Leaves inside the app while the save runs, so the page's code is still there when the reply lands, and comes back. */
  leaveAndReturn: () => Promise<void>;
  /** The screen after a confirmed save. */
  done: () => Promise<void>;
  anyway: string;
  /** Every saved record with its line, oldest first. */
  records: () => string[];
  expected: (text: string) => string;
  /** Makes the server refuse this save, and puts it right again. */
  refuse: () => void;
  refusal: RegExp;
  allow: () => void;
}

function recipes(page: Page): Screen {
  const product = randomUUID();
  const tag = product.slice(0, 8);
  const dialog = page.getByRole('dialog', { name: 'New Recipe' });
  localSql(`INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${product}', 'Invented Safe Product ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);`);
  return {
    rpc: '**/rpc/save_blend_recipe',
    open: async () => {
      await page.goto('/deliveries');
      await expect(page.getByRole('heading', { name: /deliver/i }).first()).toBeVisible();
      await page.evaluate(() => { window.history.pushState(null, '', '/recipes'); window.dispatchEvent(new PopStateEvent('popstate')); });
      await page.getByRole('button', { name: 'New Recipe' }).first().click();
      await expect(dialog).toBeVisible();
    },
    fill: async (text) => {
      await dialog.getByPlaceholder(/Corn Pre-Emerge/).fill(`Invented Safe Recipe ${tag} ${text}`);
      await dialog.getByRole('button', { name: 'Add Product' }).click();
      await dialog.getByLabel('Product 1', { exact: true }).selectOption(product);
      await dialog.getByPlaceholder('Qty').fill('2.5');
      await dialog.getByLabel(/^Unit for Invented/).selectOption('Gal');
      await dialog.getByPlaceholder('Rate/ac').fill('0.75');
      await dialog.getByPlaceholder('$/unit').fill('12.34');
    },
    field: () => dialog.getByPlaceholder(/Corn Pre-Emerge/),
    save: () => dialog.getByRole('button', { name: /^(Create Recipe|Try again)$/ }),
    leaveAndReturn: async () => {
      // The editor cannot be closed while its save runs, so this is the browser's own Back and Forward.
      await page.goBack();
      await expect(page).toHaveURL(/\/deliveries$/);
      await page.goForward();
      await page.getByRole('button', { name: 'New Recipe' }).first().click();
      await expect(dialog).toBeVisible();
    },
    done: async () => {
      await expect(page.getByText('Recipe created').first()).toBeVisible();
      await expect(dialog).toHaveCount(0);
    },
    anyway: 'Save anyway',
    records: () => localSql(`SELECT concat_ws('|', r.name, i.quantity::float8, i.unit, i.rate_per_acre::float8, i.price_per_unit_cents)
      FROM public.blend_recipes r JOIN public.blend_recipe_items i ON i.recipe_id = r.id
      WHERE i.product_id = '${product}' ORDER BY r.created_at;`).split('\n').filter(Boolean),
    expected: (text) => `Invented Safe Recipe ${tag} ${text}|2.5|Gal|0.75|1234`,
    refusal: /does not exist or has been removed/,
    // A product that no longer exists: the recipe line cannot be saved.
    refuse: () => { localSql(`SET session_replication_role = replica; UPDATE public.products SET id = gen_random_uuid(), sku = '${tag}' WHERE id = '${product}';`); },
    allow: () => { localSql(`SET session_replication_role = replica; UPDATE public.products SET id = '${product}' WHERE sku = '${tag}';`); },
  };
}

function deliveries(page: Page): Screen {
  const [customer, product, order, item] = Array.from({ length: 4 }, randomUUID);
  const tag = order.slice(0, 8);
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep) VALUES ('${customer}', 'Invented Safe Farm ${tag}', 1, '${idOf('REP')}');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit) VALUES ('${product}', 'Invented Safe Product ${tag}', 'liquid', 'Gal', 'Gal');
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${order}', 'INVENTED-SAFE-${tag}', '${customer}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ('${item}', '${order}', '${product}', 'Invented Safe Product ${tag}', 'Gal', 100, 100, 10, 1);
    COMMIT;`);
  const notes = page.getByRole('textbox', { name: 'Delivery Notes (optional)' });
  return {
    rpc: '**/rpc/create_delivery_with_items',
    open: async () => {
      await page.goto(`/deliveries/new?order=${order}`);
      await expect(page.getByText(`Invented Safe Product ${tag}`, { exact: true })).toBeVisible();
    },
    fill: async (text) => {
      await page.getByRole('spinbutton').fill('7');
      await page.getByPlaceholder('Tote #').fill('T-42');
      await page.getByLabel('Scheduled Date').fill('2027-01-15');
      await notes.fill(text);
    },
    field: () => notes,
    save: () => page.getByRole('button', { name: /^(Schedule Delivery|Try again)$/ }),
    leaveAndReturn: async () => {
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: /leave|discard/i }).click();
      await expect(page).toHaveURL(/\/deliveries$/);
      // The address changes first: until the list is up, the old form is still there and would ask again.
      await expect(page.getByRole('heading', { name: 'Deliveries', exact: true })).toBeVisible();
      await page.goBack();
      await expect(page.getByText(`Invented Safe Product ${tag}`, { exact: true })).toBeVisible();
    },
    done: async () => { await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/i); },
    anyway: 'Schedule anyway',
    records: () => localSql(`SELECT concat_ws('|', d.delivery_notes, d.scheduled_date, i.quantity::float8, i.unit_size, i.tote_number)
      FROM public.deliveries d JOIN public.delivery_items i ON i.delivery_id = d.id
      WHERE d.order_id = '${order}' ORDER BY d.created_at;`).split('\n').filter(Boolean),
    expected: (text) => `${text}|2027-01-15|7|Gal|T-42`,
    refusal: /quantity|remaining/i,
    // The order now has less left than the form shows: over the quantity cap.
    refuse: () => { localSql(`SET session_replication_role = replica; UPDATE public.order_items SET total_units_needed = 3, quantity_remaining = 3 WHERE id = '${item}';`); },
    allow: () => { localSql(`SET session_replication_role = replica; UPDATE public.order_items SET total_units_needed = 100, quantity_remaining = 100 WHERE id = '${item}';`); },
  };
}

/** The server does the work, but its reply never arrives. */
const loseReply = async (route: Route) => { await route.fetch(); await route.abort(); };
const drop = (route: Route) => route.abort();
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

for (const [name, make] of [['Blend Recipes', recipes], ['New Delivery', deliveries]] as const) {
  test.describe(name, () => {
    test.beforeEach(async ({ page }) => {
      test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
      test.setTimeout(150_000);
      await signIn(page);
    });

    test('B1 saved, reply lost: the screen finds out by itself and there is one record', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('one');
      await page.route(s.rpc, loseReply);
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('one')]);
      await shot(page, 'b1-saved');
    });

    test('B2 connection down: nothing typed is lost, and Try again saves it once', async ({ page, context }) => {
      const s = make(page);
      await s.open();
      await s.fill('two');
      await context.setOffline(true);
      // New Delivery first reads the order's other deliveries, and with no connection it stops there, unlocked.
      if (name === 'New Delivery') {
        await s.save().click();
        await expect(page.getByText('Failed to check for existing deliveries').first()).toBeVisible({ timeout: 30_000 });
        await expect(s.field()).toBeEnabled();
        await context.setOffline(false);
        await page.route(s.rpc, drop);
        await page.route(LOOKUP, drop);
      }
      await s.save().click();
      await expect(page.getByText(LOST)).toBeVisible({ timeout: 40_000 });
      await expect(s.save()).toHaveText('Try again');
      await expect(s.field()).toBeDisabled();
      await expect(s.field()).toHaveValue(/two$/);
      expect(s.records()).toEqual([]);
      await shot(page, 'b2-cannot-tell');
      await s.save().click();
      await expect(page.getByText(LOST)).toBeHidden();
      await expect(page.getByText(LOST)).toBeVisible({ timeout: 40_000 });

      await context.setOffline(false);
      await page.unroute(s.rpc);
      await page.unroute(LOOKUP);
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('two')]);
      await shot(page, 'b2-saved-after-try-again');
    });

    test('B3 a double click sends one request', async ({ page }) => {
      const s = make(page);
      let sent = 0;
      page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith(s.rpc.slice(2))) sent += 1; });
      await s.open();
      await s.fill('three');
      await s.save().dblclick();
      await s.done();
      expect(sent).toBe(1);
      expect(s.records()).toEqual([s.expected('three')]);
    });

    test('B4 the server refuses: the reason shows, the form unlocks, and it saves once put right', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('four');
      s.refuse();
      const answered = page.waitForResponse(s.rpc);
      await s.save().click();
      expect((await answered).ok()).toBe(false);
      await expect(page.locator('[data-toast-viewport]').getByRole('alert').filter({ hasText: s.refusal })).toBeVisible();
      await expect(s.field()).toBeEnabled();
      await expect(s.field()).toHaveValue(/four$/);
      await expect(page.getByText(LOST)).toHaveCount(0);
      await page.waitForTimeout(500); // the message fades in
      await shot(page, 'b4-refused');
      expect(s.records()).toEqual([]);
      s.allow();
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('four')]);
    });

    test('B5 reply lost, then a reload: it says what happened, and the same content makes no second record', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('five');
      await page.route(LOOKUP, drop);
      await page.route(s.rpc, loseReply);
      await s.save().click();
      await expect.poll(s.records, SLOW).toEqual([s.expected('five')]);
      await page.unroute(s.rpc);
      await s.open();
      await expect(page.getByText(MAYBE)).toBeInViewport();
      await shot(page, 'b5-may-have-gone-through');

      // Other content asks first, and "no" saves nothing.
      await s.fill('five-b');
      await s.save().click();
      const question = page.getByRole('button', { name: s.anyway });
      await expect(question).toBeVisible();
      await shot(page, 'b5-asks-first');
      await page.getByRole('alertdialog').or(page.getByRole('dialog').filter({ has: question })).last()
        .getByRole('button', { name: 'Cancel' }).click();
      expect(s.records()).toEqual([s.expected('five')]);

      await page.unroute(LOOKUP);
      await s.open();
      await expect(page.getByText(/went through/)).toBeInViewport();
      await shot(page, 'b5-went-through');
      await s.fill('five');
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('five')]);
    });

    test('B6 a reply that lands after leaving and coming back changes nothing on screen', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('late');
      const held: Route[] = [];
      await page.route(s.rpc, (route) => { held.push(route); });
      await s.save().click();
      await expect.poll(() => held.length, SLOW).toBe(1);
      await s.leaveAndReturn();
      await expect(page.getByText(MAYBE)).toBeVisible();
      await s.fill('other');
      const url = page.url();
      // The first page's own request now gets its real answer, inside its 30 seconds.
      const landed = page.waitForResponse(s.rpc);
      await held[0].fulfill({ response: await held[0].fetch() });
      expect((await landed).ok()).toBe(true);
      await page.waitForTimeout(1_000);
      expect(s.records()).toEqual([s.expected('late')]);
      expect(page.url()).toBe(url);
      await expect(s.field()).toHaveValue(/other$/);
      await expect(s.save()).toBeEnabled();
      await expect(page.getByText(/Recipe created|scheduled$/)).toHaveCount(0);
      await shot(page, 'b6-late-reply');
    });

    test('B8 a save slower than 30 seconds: Try again returns that same record', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('slow');
      const held: Route[] = [];
      await page.route(s.rpc, (route) => { held.push(route); });
      await s.save().click();
      await expect(page.getByText(LOST)).toBeVisible({ timeout: 60_000 });
      expect(s.records()).toEqual([]);
      // The slow request reaches the server only now.
      await held[0].fetch();
      expect(s.records()).toEqual([s.expected('slow')]);
      await page.unroute(s.rpc);
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('slow')]);
    });

    test('B7 another person on the same tab sees no notice and shares no request', async ({ page }) => {
      const s = make(page);
      await s.open();
      await s.fill('seven');
      await page.route(LOOKUP, drop);
      await page.route(s.rpc, drop);
      await s.save().click();
      await expect(page.getByText(LOST)).toBeVisible({ timeout: 40_000 });
      await page.unroute(LOOKUP);
      await page.unroute(s.rpc);
      await page.goto('/');
      await page.getByRole('button', { name: /^sign out$/i }).first().click();
      await page.getByRole('alertdialog').getByRole('button', { name: /^sign out$/i }).click();
      await expect(page).toHaveURL(/login/);
      await signIn(page, 'REP');
      await s.open();
      await expect(s.save()).toBeEnabled();
      await expect(page.getByText(/gone through|went through/)).toHaveCount(0);
      await s.fill('seven');
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('seven')]);
      expect(localSql(`SELECT count(*) FROM public.idempotency_keys WHERE operation = '${s.rpc.slice(7)}'
        AND idempotency_key LIKE '%:${idOf('REP')}:%' AND created_at > now() - interval '1 minute';`)).toBe('1');
    });

    test('B9 with tab storage blocked, an open form still recovers', async ({ page }) => {
      await page.addInitScript(() => {
        const blocked = (key: string) => key.startsWith('crx:safe-save');
        for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
          const real = Storage.prototype[method] as (...args: string[]) => string | null;
          Storage.prototype[method] = function (this: Storage, ...args: string[]) {
            if (blocked(args[0])) throw new DOMException('blocked', 'SecurityError');
            return real.apply(this, args);
          } as never;
        }
      });
      const s = make(page);
      await s.open();
      await s.fill('nine');
      await page.route(LOOKUP, drop);
      await page.route(s.rpc, loseReply);
      await s.save().click();
      await expect(page.getByText(LOST)).toBeVisible({ timeout: 40_000 });
      await page.unroute(s.rpc);
      await page.unroute(LOOKUP);
      await s.save().click();
      await s.done();
      expect(s.records()).toEqual([s.expected('nine')]);
    });
  });
}
