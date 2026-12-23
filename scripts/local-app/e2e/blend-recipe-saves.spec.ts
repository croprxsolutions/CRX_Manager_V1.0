import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// Invented recipes only: each test makes its own product and recipe in the isolated walkthrough database (#3139).
async function openRecipes(page: Page) {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  test.setTimeout(120_000);
  const [recipe, product] = [randomUUID(), randomUUID()];
  const tag = recipe.slice(0, 8);
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';`);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${product}', 'Alpha ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);
    INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES ('${recipe}', 'Recipe ${tag}', 'generic', '${admin}');
    INSERT INTO public.blend_recipe_items (recipe_id, product_id, product_name, quantity, unit, rate_per_acre, sort_order)
    VALUES ('${recipe}', '${product}', 'Alpha ${tag}', 2, 'Gal', 1, 0);
    COMMIT;`);
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/recipes');
  const row = page.getByRole('button', { name: new RegExp(`^\\w+ ${tag}`) });
  await expect(row).toBeVisible();
  const dialog = page.getByRole('dialog');
  return {
    row, dialog,
    name: dialog.getByPlaceholder(/Corn Pre-Emerge/),
    rate: dialog.getByPlaceholder('Rate/ac'),
    save: dialog.getByRole('button', { name: 'Save Changes' }),
    tag,
    saved: () => localSql(`SELECT concat_ws('|', r.name, i.rate_per_acre::float8) FROM public.blend_recipes r
      JOIN public.blend_recipe_items i ON i.recipe_id = r.id WHERE r.id = '${recipe}';`),
  };
}

/** Holds matching requests until released, so the screen can be checked while one is pending. */
async function hold(page: Page, url: string) {
  const held: Route[] = [];
  let holding = true;
  await page.route(url, async (route) => {
    if (holding) held.push(route);
    else await route.continue();
  });
  return {
    held,
    release: async () => { holding = false; await Promise.all(held.splice(0).map((route) => route.continue())); },
    fail: async () => { await Promise.all(held.splice(0).map((route) => route.abort())); },
  };
}

test('The recipe editor locks while saving, stays locked with the typing when the save is lost, and Try again saves what it shows', async ({ page }) => {
  const { row, dialog, name, rate, save, saved, tag } = await openRecipes(page);
  await row.click();
  await expect(rate).toHaveValue('1');
  await name.fill(`Renamed ${tag}`);
  await rate.fill('3');

  const request = await hold(page, '**/rpc/save_blend_recipe');
  await save.click();
  await expect.poll(() => request.held.length).toBe(1);
  await expect(name).toBeDisabled();
  await expect(rate).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('saving.png') });

  await page.keyboard.press('Tab');
  await request.fail();
  // Nobody knows yet whether it saved: the same request can be sent again, but not a different one.
  const again = dialog.getByRole('button', { name: 'Try again' });
  await expect(again).toBeFocused({ timeout: 20_000 });
  await expect(name).toBeDisabled();
  await expect(name).toHaveValue(`Renamed ${tag}`);
  await expect(rate).toHaveValue('3');
  expect(saved()).toBe(`Recipe ${tag}|1`);

  await request.release();
  await again.click();
  await expect(dialog).toHaveCount(0);
  expect(saved()).toBe(`Renamed ${tag}|3`);
  await page.reload();
  await row.click();
  await expect(name).toHaveValue(`Renamed ${tag}`);
  await expect(rate).toHaveValue('3');
});

test('A save whose reply is lost still shows the saved details when the recipe is reopened', async ({ page }) => {
  const { row, dialog, name, rate, save, saved, tag } = await openRecipes(page);
  await row.click();
  await expect(rate).toHaveValue('1');
  await name.fill(`Renamed ${tag}`);
  await rate.fill('3');
  // The save reaches the database, but its reply never reaches the screen.
  await page.route('**/rpc/save_blend_recipe', async (route) => { await route.fetch(); await route.abort(); });
  await save.click();
  // The screen asks the server, hears that it saved, and closes by itself.
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  expect(saved()).toBe(`Renamed ${tag}|3`);
  await row.click();
  await expect(name).toHaveValue(`Renamed ${tag}`);
  await expect(rate).toHaveValue('3');
});

test('A recipe says its products are loading, and a lost read closes it with a message', async ({ page }) => {
  const { row, dialog, name, rate } = await openRecipes(page);
  const read = await hold(page, '**/rest/v1/blend_recipe_items?*');
  await row.click();
  await expect(dialog.getByRole('status').filter({ hasText: /Loading this recipe’s products/ })).toBeVisible();
  await expect(name).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('loading.png') });
  await expect.poll(() => read.held.length).toBeGreaterThan(0);
  // The client may retry a lost read, so keep failing it until the screen gives up.
  await expect.poll(async () => { await read.fail(); return dialog.count(); }, { timeout: 30_000 }).toBe(0);
  await expect(page.getByText(/Failed to load recipe items/).first()).toBeVisible();

  await read.release();
  await row.click();
  await expect(rate).toHaveValue('1');
  await expect(name).toBeEnabled();
});
