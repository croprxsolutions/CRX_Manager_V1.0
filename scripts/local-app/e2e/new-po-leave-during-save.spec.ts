import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// #3900: leaving New PO once a save has been sent. Invented products and orders in the isolated walkthrough
// database only; replies are held, refused or dropped in the browser so each moment can be seen.
const SAVE = '**/rpc/save_purchase_order';
const SUBMIT = '**/rpc/submit_purchase_order';

async function fillForm(page: Page, tag: string) {
  await page.getByRole('button', { name: 'Select Product' }).click();
  await page.getByPlaceholder('Search by name, SKU, or vendor...').fill(`Leave ${tag}`);
  await page.getByRole('button', { name: new RegExp(`Leave ${tag}`) }).last().click();
  await page.getByPlaceholder('Enter or select vendor...').fill(`Vendor ${tag}`);
  await page.getByRole('spinbutton').first().fill('4');
  const cost = page.getByLabel(/unit cost/i).first();
  if (await cost.count()) await cost.fill('12.50');
}

async function openForm(page: Page) {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  test.setTimeout(120_000);
  const tag = randomUUID().slice(0, 8);
  localSql(`INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${randomUUID()}', 'Leave ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);`);
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  // Arrive through the list, so browser Back has a page of the app to return to.
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: /new po|new purchase order/i }).first().click();
  await expect(page).toHaveURL(/\/purchase-orders\/new/);
  await fillForm(page, tag);
  return {
    refill: () => fillForm(page, tag),
    vendor: `Vendor ${tag}`,
    orders: () => localSql(`SELECT count(*) || '|' || coalesce(string_agg(status || ' ' || total_cost_cents, ','), '')
      FROM public.purchase_orders WHERE vendor = 'Vendor ${tag}';`),
  };
}

/** Holds each matching request until told how it should end. */
async function hold(page: Page, url: string) {
  const held: Route[] = [];
  let sent = 0;
  await page.route(url, (route) => { sent++; held.push(route); });
  return {
    sent: () => sent,
    waiting: () => expect.poll(() => held.length).toBe(1),
    finish: () => held.shift()!.continue(),
    refuse: () => held.shift()!.fulfill({ status: 403, json: { code: '42501', message: 'Invented refusal', details: null, hint: null } }),
    /** The server does the work, but its reply never reaches the browser. */
    loseReply: async () => { const route = held.shift()!; await route.fetch(); await route.abort('connectionreset'); },
  };
}

const dialog = (page: Page) => page.getByRole('alertdialog');
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
const press = (page: Page, name: string) => dialog(page).getByRole('button', { name }).click();

test('ordinary edits keep the usual warning', async ({ page }) => {
  const { orders } = await openForm(page);
  await page.goBack();
  await expect(dialog(page)).toContainText('The changes you made on this page will be lost.');
  await expect(dialog(page).getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await shot(page, 'ordinary');
  await press(page, 'Keep editing');
  await expect(page.getByRole('spinbutton').first()).toHaveValue('4');
  await page.goBack();
  await press(page, 'Discard changes');
  await expect(page).toHaveURL(/\/purchase-orders$/);
  expect(orders()).toBe('0|');
});

test('leaving while a draft save is pending still creates one order, and staff stay where they went', async ({ page }) => {
  const { vendor, orders } = await openForm(page);
  const save = await hold(page, SAVE);
  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await save.waiting();
  await page.goBack();
  await expect(dialog(page)).toContainText('Leaving will not cancel it: it may still be saved. Look for it in Purchase Orders');
  await expect(dialog(page)).not.toContainText(/lost|discard/i);
  await shot(page, 'pending');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'pending-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  await press(page, 'Leave page');
  await expect(page).toHaveURL(/\/purchase-orders$/);
  expect(orders()).toBe('0|');
  await save.finish();
  await expect(page.getByText('Draft created').first()).toBeVisible();
  await expect(page).toHaveURL(/\/purchase-orders$/);
  expect(orders()).toBe('1|draft 5000');
  expect(save.sent()).toBe(1);
  await page.reload();
  await expect(page.getByText(vendor).first()).toBeVisible();
});

for (const choice of ['Leave page', 'View order'] as const) {
  test(`a save finishing under the warning waits for the choice: ${choice}`, async ({ page }) => {
    const { orders } = await openForm(page);
    const save = await hold(page, SAVE);
    const submit = await hold(page, SUBMIT);
    await page.getByRole('button', { name: 'Submit PO' }).click();
    await save.waiting();
    await page.goBack();
    await expect(dialog(page)).toContainText('it may still be saved and submitted');
    await save.finish();
    await submit.waiting();
    await expect(dialog(page)).toContainText('is saved, and its submission has already been sent');
    await submit.finish();
    await expect(dialog(page)).toContainText('Purchase order submitted');
    await expect(page).toHaveURL(/\/purchase-orders\/new/);
    await expect(dialog(page).getByRole('button', { name: 'View order' })).toBeFocused();
    await shot(page, 'finished');
    await press(page, choice);
    await expect(page).toHaveURL(choice === 'Leave page' ? /\/purchase-orders$/ : /\/purchase-orders\/[0-9a-f-]{36}$/);
    await expect(dialog(page)).toHaveCount(0);
    expect(orders()).toBe('1|submitted 5000');
    expect([save.sent(), submit.sent()]).toEqual([1, 1]);
  });
}

test('a refusal under the warning keeps the entries and says nothing was created', async ({ page }) => {
  const { orders } = await openForm(page);
  const save = await hold(page, SAVE);
  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await save.waiting();
  await expect(page.getByRole('spinbutton').first()).toBeDisabled();
  await page.goBack();
  await expect(dialog(page)).toContainText('has already been sent');
  await save.refuse();
  await expect(dialog(page)).toContainText('The save was refused and no order was created. If you leave, what you entered will be lost.');
  await shot(page, 'refused');
  await press(page, 'Keep editing');
  await expect(page.getByRole('spinbutton').first()).toHaveValue('4');
  await expect(page.getByRole('spinbutton').first()).toBeEnabled();
  expect(orders()).toBe('0|');
});

test('a lost reply says the result is unknown, and staying to retry makes no second order', async ({ page }) => {
  const { orders } = await openForm(page);
  const save = await hold(page, SAVE);
  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await save.waiting();
  await page.goBack();
  await expect(dialog(page)).toContainText('has already been sent');
  await save.loseReply();
  await expect(dialog(page)).toContainText('We could not confirm whether this purchase order was saved. It may already be in Purchase Orders.');
  await shot(page, 'unknown');
  expect(orders()).toBe('1|draft 5000');
  await press(page, 'Stay on this page');
  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await save.waiting();
  await save.finish();
  await expect(page).toHaveURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
  expect(orders()).toBe('1|draft 5000');
});

test('closing the tab while a submission is pending asks first', async ({ page }) => {
  await openForm(page);
  const submit = await hold(page, SUBMIT);
  await page.getByRole('button', { name: 'Submit PO' }).click();
  await submit.waiting();
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const prompt = await asked;
  expect(prompt.type()).toBe('beforeunload');
  await prompt.dismiss();
  await submit.finish();
  await expect(page).toHaveURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
});

test('signing out while a save is pending says it may still finish, and it does', async ({ page }) => {
  const { orders } = await openForm(page);
  const save = await hold(page, SAVE);
  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await save.waiting();
  await page.getByRole('button', { name: /sign out/i }).first().click();
  await expect(dialog(page).or(page.getByRole('dialog'))).toContainText('Saves already sent may still finish.');
  await shot(page, 'sign-out');
  await dialog(page).or(page.getByRole('dialog')).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/login/);
  await expect(dialog(page)).toHaveCount(0);
  await save.finish();
  await expect.poll(orders).toBe('1|draft 5000');
  await expect(page).toHaveURL(/login/);
});

// The router asks the leave guard about this plain "#" link but cannot hold it. A second press repeats the
// same address, which only a real browser shows.
for (const presses of [1, 2]) {
  for (const action of ['Save as Draft', 'Submit PO'] as const) {
    test(`"Skip to main content" pressed ${presses}x: ${action} still opens the order`, async ({ page }) => {
      const { refill, orders } = await openForm(page);
      const skip = async () => {
        await page.getByRole('link', { name: 'Skip to main content' }).focus();
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/purchase-orders\/new#main-content$/);
      };
      await skip();
      // The first press counts as a new entry, so the form starts again (as before #3900).
      await expect(page.getByRole('spinbutton').first()).toHaveValue('');
      await refill();
      if (presses === 2) {
        await skip();
        await expect(page.getByRole('spinbutton').first()).toHaveValue('4');
      }
      await page.getByRole('button', { name: action }).click();
      await expect(page).toHaveURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
      await expect(dialog(page)).toHaveCount(0);
      expect(orders()).toBe(action === 'Submit PO' ? '1|submitted 5000' : '1|draft 5000');
    });
  }
}
