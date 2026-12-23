import { expect, test, type Locator, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';

// #4419: "Skip to main content", used from the keyboard, moves focus and keeps what staff typed.
// Each form is opened from another page of the app, which is when a new address entry used to clear it.
// Nothing is saved; the one product is the seeded, invented one.
const TEXT = 'Invented entry';
const PRODUCT = '/products/c0ca1000-0000-4000-8000-000000000002';

const fromNewMenu = (item: string) => async (page: Page) => {
  await page.goto('/customers');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
const forms: Array<{ name: string; from: RegExp; open: (page: Page) => Promise<void>; field: (page: Page) => Locator; note?: (page: Page) => Locator }> = [
  { name: 'New Purchase Order', from: /\/customers$/, open: fromNewMenu('PO'), field: (page) => page.getByPlaceholder('Enter or select vendor...') },
  { name: 'New Quote', from: /\/customers$/, open: fromNewMenu('Quote/Booking'), field: (page) => page.getByPlaceholder('Notes visible at the top of the quote...') },
  { name: 'New field invoice', from: /\/customers$/, open: fromNewMenu('Field App Invoice'), field: (page) => page.getByPlaceholder('Customer PO #') },
  {
    name: 'New product started from another', from: /\/products\/c0ca1000-/,
    open: async (page) => {
      await page.goto(PRODUCT);
      await page.getByRole('button', { name: 'New product', exact: true }).click();
      // Both pages have a Product Name box; wait for the new one.
      await expect(page.getByRole('heading', { name: 'New Product', exact: true })).toBeVisible();
    },
    field: (page) => page.getByLabel(/^Product Name/i),
    note: (page) => page.getByText(/^New product started from /),
  },
];

const focusedName = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim());

async function skipByKeyboard(page: Page) {
  for (let i = 0; i < 200 && await focusedName(page) !== 'Skip to main content'; i++) await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Enter');
}

/** What the browser itself tells assistive technology is focused. */
async function focusedInAccessibilityTree(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  await cdp.detach();
  return nodes.filter((node) => node.role?.value !== 'RootWebArea'
    && node.properties?.some((property) => property.name === 'focused' && property.value.value)).map((node) => node.role?.value);
}

for (const size of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  for (const form of forms) {
    test(`${form.name} at ${size.width}px keeps its entries, and Back still warns`, async ({ page }) => {
      test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
      test.setTimeout(120_000);
      await page.goto('/login');
      await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
      await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
      await page.getByRole('button', { name: /sign in/i }).click();
      await expect(page).not.toHaveURL(/login/);
      await form.open(page);
      await page.setViewportSize(size);
      const field = form.field(page);
      await field.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.type(TEXT);
      await expect(field).toHaveValue(TEXT);
      const address = page.url();
      const entry = () => page.evaluate(() => JSON.stringify([window.history.length, window.history.state]));
      const before = await entry();

      const main = page.getByRole('main');
      for (let time = 1; time <= 2; time++) {
        await skipByKeyboard(page);
        await expect(main).toBeFocused();
        await expect(field).toHaveValue(TEXT);
        if (form.note) await expect(form.note(page)).toBeVisible();
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        expect(page.url()).toBe(address);
        expect(await entry()).toBe(before);
      }
      expect(await focusedInAccessibilityTree(page)).toEqual(['main']);
      // The content starts below the sticky top bar, not behind it.
      const headerBottom = await page.locator('header').first().evaluate((el) => el.getBoundingClientRect().bottom);
      expect(await main.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(headerBottom - 1);
      await page.screenshot({ path: test.info().outputPath('focused.png') });

      await page.keyboard.press('Tab');
      expect(await main.evaluate((el) => document.activeElement === [...el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
        .find((control) => control.tabIndex >= 0 && !control.matches(':disabled') && control.checkVisibility({ visibilityProperty: true })))).toBe(true);
      await expect(main).not.toHaveAttribute('tabindex');

      await page.goBack();
      await page.getByRole('alertdialog').getByRole('button', { name: /discard|leave/i }).click();
      await expect(page).toHaveURL(form.from);
    });
  }
}
