import { randomUUID } from 'node:crypto';
import { expect as baseExpect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// Add, Release and Delete on the Inventory page on a bad connection: proof cases B1 to B13 of
// docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md. Every case ends by reading the database. Invented records only.
test.use({ video: 'on' });
// Several local copies often share this computer.
const expect = baseExpect.configure({ timeout: 20_000 });

const ADD = '**/rpc/manual_inventory_add';
const RELEASE = '**/rpc/release_inventory_hold';
const DELETE = '**/rpc/retire_inventory_item';
const LOOKUP = '**/rpc/get_request_status';
const ADD_UNCLEAR = /We can't tell yet whether this inventory record saved/;
const LIMIT = { timeout: 60_000 };

async function signIn(page: Page, who: 'TEST' | 'OFFICE' = 'TEST') {
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${who}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${who}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

const idOf = (who: 'TEST' | 'OFFICE') =>
  localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${who}_EMAIL`]!.replaceAll("'", "''")}';`);

/** One invented product, with a stock row and a hold when asked for. */
function item({ stock, held }: { stock?: number; held?: number } = {}) {
  const [product, row, hold] = [randomUUID(), randomUUID(), randomUUID()];
  const name = `Invented Stock Item ${product.slice(0, 8)}`;
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
      VALUES ('${product}', '${name}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);
    ${stock === undefined ? '' : `INSERT INTO public.inventory (id, product_id, location, quantity_available, unit_size) VALUES ('${row}', '${product}', 'Main Warehouse', ${stock}, 'Gal');`}
    ${held === undefined ? '' : `INSERT INTO public.inventory_holds (id, product_id, quantity, hold_type, created_by) VALUES ('${hold}', '${product}', ${held}, 'manual', '${idOf('TEST')}');`}
    COMMIT;`);
  return { product, row, hold, name };
}
type Item = ReturnType<typeof item>;

/** Every stock row of the product, then how many stock movements were recorded for it. */
const stockOf = ({ product }: Item) => localSql(`SELECT concat_ws('|',
  coalesce((SELECT string_agg(concat_ws(' ', location, quantity_available::float8, unit_size, reorder_point::float8), ',' ORDER BY location) FROM public.inventory WHERE product_id = '${product}'), 'none'),
  (SELECT count(*) FROM public.inventory_transactions WHERE product_id = '${product}'));`);
/** Whether the hold still counts, and how many releases were logged. */
const holdOf = ({ hold }: Item) => localSql(`SELECT concat_ws('|', is_active::text, (SELECT count(*) FROM public.activity_feed
  WHERE event_type = 'inventory_hold_released' AND related_entity_id = '${hold}')) FROM public.inventory_holds WHERE id = '${hold}';`);
const ADDED = 'Main Warehouse 12.5 Gal 4|1';
const HELD = 'true|0';
const RELEASED = 'false|1';

const openPage = async (page: Page, { product }: Item) => {
  await page.goto(`/inventory?product=${product}`);
  await expect(page.getByRole('button', { name: 'Add', exact: true }).or(page.getByRole('button', { name: 'Add Inventory' })).first()).toBeVisible();
};
const addWindow = (page: Page) => page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search products...') });
const quantity = (page: Page) => addWindow(page).getByLabel('Initial Quantity');
const addButton = (page: Page) => addWindow(page).getByRole('button', { name: /^(Add Inventory|Try again|Adding\.\.\.)$/ });
async function openAdd(page: Page) {
  await page.getByRole('button', { name: /^Add( Inventory)?$/ }).first().click();
  await expect(quantity(page)).toBeVisible();
}
async function fillAdd(page: Page, { name }: Item, qty = '12.5') {
  await addWindow(page).getByPlaceholder('Search products...').fill(name);
  await addWindow(page).getByRole('button', { name: new RegExp(name) }).click();
  await quantity(page).fill(qty);
  await addWindow(page).getByLabel('Reorder Point (optional)').fill('4');
}
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast-viewport]').getByText(text).first();
const lines = (page: Page) => page.getByTestId('stock-action-line');
const line = (page: Page, { name }: Item) => lines(page).filter({ hasText: name });
const release = (page: Page, { name }: Item) =>
  page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Release', exact: true }).click();
async function confirmDelete(page: Page, { name }: Item) {
  await page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Delete Inventory Item' }).click();
  await expect(page.getByText(new RegExp(`delete this inventory item: ${name}, 20 Gal, Main Warehouse`))).toBeVisible();
  await page.getByRole('button', { name: 'Delete Item', exact: true }).click();
}

/** The server does the work, but its reply never arrives. */
const loseReply = async (route: Route) => { await route.fetch(); await route.abort(); };
const drop = (route: Route) => route.abort();
const isRead = (column: 'id' | 'quantity_available') => (url: URL) =>
  url.pathname.endsWith('/rest/v1/inventory') && url.searchParams.get('select') === column;
/** Counts what the page sends to one function. */
function sentTo(page: Page, rpc: string) {
  const sent: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith(rpc.slice(2))) sent.push(request.postData() ?? ''); });
  return sent;
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test.beforeEach(async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  test.setTimeout(180_000);
  await signIn(page);
});

test('B1 saved, reply lost: each of the three finds out by itself, with one effect', async ({ page }) => {
  const added = item();
  await openPage(page, added);
  await page.route(ADD, loseReply);
  await openAdd(page);
  await fillAdd(page, added);
  await addButton(page).click();
  await expect(toast(page, 'Inventory record added')).toBeVisible();
  await expect(addWindow(page)).toHaveCount(0);
  expect(stockOf(added)).toBe(ADDED);

  const stocked = item({ stock: 20, held: 3 });
  await openPage(page, stocked);
  await page.route(RELEASE, loseReply);
  await release(page, stocked);
  await expect(toast(page, /^Hold released/)).toBeVisible();
  expect(holdOf(stocked)).toBe(RELEASED);

  await page.route(DELETE, loseReply);
  await confirmDelete(page, stocked);
  await expect(toast(page, /^Inventory item deleted/)).toBeVisible();
  expect(stockOf(stocked)).toMatch(/^none\|/);
  await expect(lines(page)).toHaveCount(0);
  await shot(page, 'b1-settled');
});

test('B2 connection down: nothing typed is lost, and Try again makes one effect', async ({ page, context }) => {
  const added = item();
  await openPage(page, added);
  await openAdd(page);
  await fillAdd(page, added);
  await context.setOffline(true);
  await addButton(page).click();
  await expect(page.getByText(ADD_UNCLEAR)).toBeVisible(LIMIT);
  await expect(quantity(page)).toBeDisabled();
  await expect(quantity(page)).toHaveValue('12.5');
  await expect(addButton(page)).toBeFocused();
  expect(stockOf(added)).toBe('none|0');
  await shot(page, 'b2-add-cannot-tell');
  await context.setOffline(false);
  await addButton(page).click();
  await expect(toast(page, 'Inventory record added')).toBeVisible();
  expect(stockOf(added)).toBe(ADDED);

  const stocked = item({ stock: 20, held: 3 });
  await openPage(page, stocked);
  await context.setOffline(true);
  await release(page, stocked);
  await expect(line(page, stocked)).toContainText("We can't tell yet whether this hold was released", LIMIT);
  await shot(page, 'b2-release-cannot-tell');
  await context.setOffline(false);
  await line(page, stocked).getByRole('button', { name: /^Try again/ }).click();
  await expect(toast(page, /^Hold released/)).toBeVisible();
  expect(holdOf(stocked)).toBe(RELEASED);

  await context.setOffline(true);
  await confirmDelete(page, stocked);
  await expect(line(page, stocked)).toContainText("We can't tell yet whether this inventory item was deleted", LIMIT);
  expect(stockOf(stocked)).toMatch(/^Main Warehouse 20 Gal/);
  await context.setOffline(false);
  await line(page, stocked).getByRole('button', { name: /^Try again/ }).click();
  await expect(toast(page, /^Inventory item deleted/)).toBeVisible();
  expect(stockOf(stocked)).toMatch(/^none\|/);
});

test('B3 a double click, or Enter twice, sends one request', async ({ page }) => {
  const sent = sentTo(page, ADD);
  const [first, second] = [item(), item()];
  await openPage(page, first);
  await openAdd(page);
  await fillAdd(page, first);
  await addButton(page).dblclick();
  await expect(toast(page, 'Inventory record added')).toBeVisible();
  await expect(addWindow(page)).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(stockOf(first)).toBe(ADDED);

  await openAdd(page);
  await fillAdd(page, second);
  await addButton(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(addWindow(page)).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(stockOf(second)).toBe(ADDED);

  const releases = sentTo(page, RELEASE);
  const held = item({ held: 3 });
  await openPage(page, held);
  await page.getByRole('row').filter({ hasText: held.name }).getByRole('button', { name: 'Release', exact: true }).dblclick();
  await expect(toast(page, /^Hold released/)).toBeVisible();
  expect(releases).toHaveLength(1);
  expect(holdOf(held)).toBe(RELEASED);
});

test('B4 the server refuses: the reason shows, and it adds once put right', async ({ page }) => {
  const taken = item({ stock: 20 });
  await openPage(page, taken);
  await openAdd(page);
  await fillAdd(page, taken);
  await addButton(page).click();
  await expect(toast(page, /already exists/i)).toBeVisible();
  await expect(quantity(page)).toBeEnabled();
  await expect(quantity(page)).toHaveValue('12.5');
  await shot(page, 'b4-refused');
  expect(stockOf(taken)).toBe('Main Warehouse 20 Gal 0|0');
  const free = item();
  // The list of products was read when the window opened.
  await addWindow(page).getByRole('button', { name: 'Cancel' }).click();
  await openAdd(page);
  await fillAdd(page, free);
  await addButton(page).click();
  await expect(toast(page, 'Inventory record added')).toBeVisible();
  expect(stockOf(free)).toBe(ADDED);

  // After a try with no answer, a refusal cannot say that nothing was added.
  const unsure = item();
  await openPage(page, unsure);
  await openAdd(page);
  await fillAdd(page, unsure);
  await page.route(ADD, drop);
  await page.route(LOOKUP, drop);
  await addButton(page).click();
  await expect(page.getByText(ADD_UNCLEAR)).toBeVisible(LIMIT);
  localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, unit_size) VALUES ('${unsure.product}', 'Main Warehouse', 1, 'Gal');`);
  await page.unroute(ADD);
  await addButton(page).click();
  await expect(toast(page, /^This try was refused:.*already exists/i)).toBeVisible(LIMIT);
  await expect(addWindow(page).getByText(/may have gone through/)).toBeVisible();
  await shot(page, 'b4-refused-after-unclear');
  expect(stockOf(unsure)).toMatch(/^Main Warehouse 1 Gal 0\|/);
});

for (const late of ['the answer', 'the row check'] as const) {
  test(`B5 (#4334) window closed and reopened for another product: ${late} arriving late never closes or clears the new form`, async ({ page }) => {
    const [first, second] = [item(), item()];
    await openPage(page, first);
    const held: Route[] = [];
    let released = false;
    const hold = (route: Route) => { if (released) return route.continue(); held.push(route); };
    if (late === 'the answer') {
      await page.route(ADD, loseReply);
      await page.route(LOOKUP, hold);
    } else {
      await page.route(isRead('id'), hold);
    }
    await openAdd(page);
    await fillAdd(page, first);
    await addButton(page).click();
    await expect.poll(() => held.length, LIMIT).toBe(1);
    await addWindow(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(addWindow(page)).toHaveCount(0);
    await page.unroute(ADD);
    await openAdd(page);
    // Whether the last add is still there is not known yet, so the new form waits for that.
    if (late === 'the row check') await expect(quantity(page)).toBeDisabled();
    else await fillAdd(page, second, '7');

    released = true;
    for (const route of held.splice(0)) await route.continue();
    // Closed while the page was still asking: the new form's own check brings the news. Closed later: a message does.
    if (late === 'the answer') await expect(addWindow(page).getByText(/The last inventory record you added went through/)).toBeVisible(LIMIT);
    else await expect(toast(page, new RegExp(`Inventory record added: ${first.name}`))).toBeVisible(LIMIT);
    await expect(quantity(page)).toBeEnabled();
    if (late === 'the row check') await fillAdd(page, second, '7');
    await expect(quantity(page)).toHaveValue('7');
    await expect(addWindow(page).getByPlaceholder('Search products...')).toHaveValue(second.name);
    await shot(page, 'b5-new-form-untouched');
    expect(stockOf(first)).toBe(ADDED);
    expect(stockOf(second)).toBe('none|0');
  });
}

for (const since of ['deleted', 'deleted, after a reload that did not wait', 'deleted, and the check is slow', 'deleted and put back', 'deleted, and the check fails'] as const) {
  test(`B6 added, reply lost, page reloaded, row ${since}: the same Add brings no stock back`, async ({ page }) => {
    const added = item();
    await openPage(page, added);
    await openAdd(page);
    await fillAdd(page, added);
    await page.route(ADD, loseReply);
    await page.route(LOOKUP, drop);
    await addButton(page).click();
    if (since === 'deleted, after a reload that did not wait') await expect.poll(() => stockOf(added), LIMIT).toBe(ADDED);
    else await expect(page.getByText(ADD_UNCLEAR)).toBeVisible(LIMIT);
    expect(stockOf(added)).toBe(ADDED);
    // Lookups stay cut off until the reload, so the page cannot learn the answer before it.
    await openPage(page, added);
    await page.unroute(ADD);
    await page.unroute(LOOKUP);
    localSql(`DELETE FROM public.inventory WHERE product_id = '${added.product}';`);
    if (since === 'deleted and put back') {
      localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, unit_size) VALUES ('${added.product}', 'Main Warehouse', 1, 'Gal');`);
    }
    await openAdd(page);
    await expect(addWindow(page).getByText(/went through/)).toBeVisible(LIMIT);
    await fillAdd(page, added);
    if (since === 'deleted, and the check is slow') {
      await page.route(isRead('id'), async (route) => { await new Promise((done) => setTimeout(done, 3_000)); await route.continue(); });
    }
    if (since === 'deleted, and the check fails') await page.route(isRead('id'), drop);
    await addButton(page).click();

    if (since === 'deleted, and the check fails') {
      // The add did happen, and a failed read is no proof that the row is gone.
      await expect(toast(page, 'Inventory record added')).toBeVisible(LIMIT);
      expect(stockOf(added)).toMatch(/^none\|/);
      return;
    }
    await expect(addWindow(page).getByText(/someone has deleted it since/)).toBeVisible(LIMIT);
    await shot(page, 'b6-deleted-since');
    await expect(quantity(page)).toHaveValue('12.5');
    if (since === 'deleted and put back') {
      expect(stockOf(added)).toMatch(/^Main Warehouse 1 Gal 0\|/);
      await addButton(page).click();
      await expect(toast(page, /already exists/i)).toBeVisible();
      expect(stockOf(added)).toMatch(/^Main Warehouse 1 Gal 0\|/);
      return;
    }
    expect(stockOf(added)).toMatch(/^none\|/);
    await addButton(page).click();
    await expect(toast(page, 'Inventory record added')).toBeVisible();
    expect(stockOf(added)).toMatch(/^Main Warehouse 12\.5 Gal 4\|/);
  });
}

test('B7 one release loses its reply while another settles and the panel is collapsed: both end up released once', async ({ page }) => {
  // The third keeps the holds panel on the page.
  const [first, second] = [item({ held: 3 }), item({ held: 5 }), item({ held: 2 })];
  await openPage(page, first);
  const lookups: Route[] = [];
  await page.route(RELEASE, (route) => ((route.request().postData() ?? '').includes(first.hold) ? loseReply(route) : route.continue()));
  await page.route(LOOKUP, (route) => { lookups.push(route); });
  await release(page, first);
  await expect.poll(() => lookups.length, LIMIT).toBe(1);
  await release(page, second);
  await expect(toast(page, new RegExp(`^Hold released: ${second.name}`))).toBeVisible();
  // The list has read the holds again, and the first one is no longer in it.
  await expect(page.getByRole('row').filter({ hasText: first.name }).getByRole('button', { name: /^(Release|See top of page)$/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Active Holds/ }).click();
  await expect(line(page, first)).toBeVisible();
  await shot(page, 'b7-line-survives');
  await lookups[0].continue();
  await expect(toast(page, new RegExp(`^Hold released: ${first.name}`))).toBeVisible(LIMIT);
  await expect(lines(page)).toHaveCount(0);
  expect([holdOf(first), holdOf(second)]).toEqual([RELEASED, RELEASED]);
});

test('B8 two tabs release the same hold: one releases it, the other is told so', async ({ page, context }) => {
  for (const loseSecond of [false, true]) {
    const held = item({ held: 3 });
    const other = await context.newPage();
    await openPage(page, held);
    await openPage(other, held);
    await release(page, held);
    await expect(toast(page, new RegExp(`^Hold released: ${held.name}`))).toBeVisible();
    if (loseSecond) await other.route(RELEASE, loseReply);
    await release(other, held);
    if (loseSecond) {
      await expect(line(other, held)).toContainText("We can't tell yet", LIMIT);
      await other.unroute(RELEASE);
      await line(other, held).getByRole('button', { name: /^Try again/ }).click();
    }
    await expect(toast(other, new RegExp(`^That hold was already released: ${held.name}`))).toBeVisible(LIMIT);
    await shot(other, `b8-already-released-${loseSecond}`);
    expect(holdOf(held)).toBe(RELEASED);
    await other.close();
  }
});

test('B9 another person on the same tab sees no line and no form, and shares no request', async ({ page }) => {
  const office = idOf('OFFICE');
  const held = item({ held: 3 });
  const added = item();
  await openPage(page, held);
  await page.route(LOOKUP, drop);
  await page.route(ADD, drop);
  await page.route(RELEASE, drop);
  await openAdd(page);
  await fillAdd(page, added);
  await addButton(page).click();
  await expect(page.getByText(ADD_UNCLEAR)).toBeVisible(LIMIT);
  await addWindow(page).getByRole('button', { name: 'Cancel' }).click();
  const firstKeys = sentTo(page, RELEASE);
  await release(page, held);
  await expect(line(page, held)).toContainText("We can't tell yet", LIMIT);
  // Only an admin has these buttons, so the second person is one for this case.
  localSql(`SET session_replication_role = replica; UPDATE public.profiles SET role = 'admin' WHERE id = '${office}';`);
  try {
    await page.getByRole('button', { name: /^sign out$/i }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^sign out$/i }).click();
    await expect(page).toHaveURL(/login/);
    await page.unroute(LOOKUP);
    await page.unroute(ADD);
    await page.unroute(RELEASE);
    await signIn(page, 'OFFICE');
    await openPage(page, held);
    await expect(lines(page)).toHaveCount(0);
    await openAdd(page);
    await expect(quantity(page)).toHaveValue('');
    await expect(page.getByText(/gone through|went through/)).toHaveCount(0);
    await fillAdd(page, added);
    await addButton(page).click();
    await expect(toast(page, 'Inventory record added')).toBeVisible();
    await release(page, held);
    await expect(toast(page, /^Hold released/)).toBeVisible();
    const keys = firstKeys.map((body) => JSON.parse(body).p_idempotency_key as string);
    expect(new Set(keys).size).toBe(2);
    expect(keys[1]).toContain(office);
    expect(stockOf(added)).toBe(ADDED);
    expect(holdOf(held)).toBe(RELEASED);
  } finally {
    localSql(`SET session_replication_role = replica; UPDATE public.profiles SET role = 'office' WHERE id = '${office}';`);
  }
});

test('B10 slower than 30 seconds: one effect, whether it lands during the check or after it', async ({ page }) => {
  const held: Route[] = [];
  await page.route(ADD, (route) => { held.push(route); });
  const during = item();
  await openPage(page, during);
  await openAdd(page);
  await fillAdd(page, during);
  await addButton(page).click();
  await expect(page.getByText(/No reply yet/)).toBeVisible(LIMIT);
  await held.shift()!.fetch();
  await expect(toast(page, 'Inventory record added')).toBeVisible(LIMIT);
  expect(stockOf(during)).toBe(ADDED);

  const after = item();
  await openPage(page, after);
  await openAdd(page);
  await fillAdd(page, after);
  await addButton(page).click();
  await expect(page.getByText(ADD_UNCLEAR)).toBeVisible(LIMIT);
  expect(stockOf(after)).toBe('none|0');
  await held.shift()!.fetch();
  expect(stockOf(after)).toBe(ADDED);
  await page.unroute(ADD);
  await addButton(page).click();
  await expect(toast(page, 'Inventory record added')).toBeVisible();
  expect(stockOf(after)).toBe(ADDED);
});

test('B11 an unclear delete reads the stock before it repeats', async ({ page }) => {
  const sent = sentTo(page, DELETE);
  await page.route(LOOKUP, drop);
  const tryAgain = (one: Item) => line(page, one).getByRole('button', { name: /^Try again/ }).click();
  const unclear = async (one: Item, how: (route: Route) => Promise<void>) => {
    await page.route(DELETE, how);
    await openPage(page, one);
    await confirmDelete(page, one);
    await expect(line(page, one)).toContainText("We can't tell yet", LIMIT);
    await page.unroute(DELETE);
    sent.length = 0;
  };

  const changed = item({ stock: 20 });
  await unclear(changed, drop);
  localSql(`SET session_replication_role = replica; UPDATE public.inventory SET quantity_available = 45 WHERE id = '${changed.row}';`);
  await tryAgain(changed);
  await expect(toast(page, /the quantity has changed since you confirmed the delete, so it was not sent again/)).toBeVisible();
  await shot(page, 'b11-quantity-changed');
  expect(sent).toHaveLength(0);
  expect(stockOf(changed)).toMatch(/^Main Warehouse 45 Gal/);

  const gone = item({ stock: 20 });
  await unclear(gone, loseReply);
  expect(stockOf(gone)).toMatch(/^none\|/);
  await tryAgain(gone);
  await expect(toast(page, new RegExp(`^Inventory item deleted: ${gone.name}`))).toBeVisible();

  const unread = item({ stock: 20 });
  await unclear(unread, drop);
  await page.route(isRead('quantity_available'), drop);
  await tryAgain(unread);
  await expect(toast(page, /could not be checked, so nothing was sent/)).toBeVisible(LIMIT);
  expect(sent).toHaveLength(0);
  expect(stockOf(unread)).toMatch(/^Main Warehouse 20 Gal/);
  await page.unroute(isRead('quantity_available'));
  await expect(line(page, unread)).toBeVisible();
});

test('B12 an empty reply, or one that names no record, is looked up and never sticks', async ({ page }) => {
  for (const body of ['null', '{}']) {
    const empty = async (route: Route) => { await route.fetch(); await route.fulfill({ status: 200, contentType: 'application/json', body }); };
    const added = item();
    await openPage(page, added);
    await page.route(ADD, empty);
    await openAdd(page);
    await fillAdd(page, added);
    await addButton(page).click();
    await expect(toast(page, 'Inventory record added')).toBeVisible(LIMIT);
    expect(stockOf(added)).toBe(ADDED);
    await page.unroute(ADD);

    const held = item({ held: 3 });
    await openPage(page, held);
    await page.route(RELEASE, empty);
    await page.route(LOOKUP, drop);
    await release(page, held);
    await expect(line(page, held)).toContainText("We can't tell yet", LIMIT);
    await page.unroute(RELEASE);
    await page.unroute(LOOKUP);
    await line(page, held).getByRole('button', { name: /^Try again/ }).click();
    await expect(toast(page, new RegExp(`^Hold released: ${held.name}`))).toBeVisible();
    expect(holdOf(held)).toBe(RELEASED);
  }
});

test('B13 an unclear release dismissed and pressed again: the new line reports only its own outcome', async ({ page }) => {
  const held = item({ held: 3 });
  await openPage(page, held);
  const sent = sentTo(page, RELEASE);
  await page.route(RELEASE, drop);
  await page.route(LOOKUP, drop);
  await release(page, held);
  await expect(line(page, held)).toContainText("We can't tell yet", LIMIT);
  await line(page, held).getByRole('button', { name: /^Dismiss/ }).click();
  await expect(lines(page)).toHaveCount(0);
  await page.unroute(RELEASE);
  await page.unroute(LOOKUP);
  await release(page, held);
  await expect(toast(page, new RegExp(`^Hold released: ${held.name}`))).toBeVisible();
  await expect(lines(page)).toHaveCount(0);
  expect(holdOf(held)).toBe(RELEASED);
  expect(new Set(sent).size).toBe(2);
});

test('an unclear release that did go through: the list it points at no longer shows the hold', async ({ page }) => {
  const held = item({ held: 3 });
  await openPage(page, held);
  await page.route(RELEASE, loseReply);
  await page.route(LOOKUP, drop);
  await release(page, held);
  await expect(line(page, held)).toContainText('Or check Active Holds', LIMIT);
  await expect(page.getByRole('row').filter({ hasText: held.name })
    .getByRole('button', { name: /^(Release|See top of page)$/ })).toHaveCount(0);
  await line(page, held).getByRole('button', { name: /^Dismiss/ }).click();
  await expect(lines(page)).toHaveCount(0);
  expect(holdOf(held)).toBe(RELEASED);
});

test('the page on a phone: an unclear release stays readable and usable', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const held = item({ held: 3 });
  await openPage(page, held);
  await page.route(RELEASE, drop);
  await page.route(LOOKUP, drop);
  await release(page, held);
  await expect(line(page, held)).toContainText("We can't tell yet", LIMIT);
  await line(page, held).scrollIntoViewIfNeeded();
  await expect(line(page, held).getByRole('button', { name: /^Try again/ })).toBeInViewport();
  await shot(page, 'phone-cannot-tell');
  expect(holdOf(held)).toBe(HELD);
});
