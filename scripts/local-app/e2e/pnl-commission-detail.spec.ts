/**
 * Reports > Financial > P&L: cents everywhere, and what makes up Commissions (contract: docs/plans/2027-01-01-pnl-commission-detail-CONTRACT.md, which comes with the database step).
 * Invented sales on the local test copy, made through the app's own database functions. Needs 20270509130000.
 * Every amount is worked out by hand; `base` is what the copy already held, so the walk can run again on the same copy.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { businessDay, pnlCommissionFixture } from './pnl-commission-fixture';

const usd = (cents: number) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
const spoken = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const DETAIL = '**/rest/v1/rpc/get_pnl_commission_detail';

async function signIn(page: Page, email: string, password: string) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
async function openPnl(page: Page, start: string, end: string) {
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Financial', exact: true }).click();
  await page.getByLabel('Start Date').fill(start);
  await page.getByLabel('End Date').fill(end);
  await expect(openers(page).first()).toBeEnabled();
}
const openers = (page: Page) => page.getByRole('button', { name: /Commissions.*View details/ });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Commissions' });
const tile = (page: Page, label: string) => dialog(page).getByText(label, { exact: true }).locator('..');
async function expectTotals(page: Page, [earned, adjustments]: number[]) {
  await expect(tile(page, 'Commissions earned')).toContainText(usd(earned));
  await expect(tile(page, 'Return adjustments')).toContainText(usd(adjustments));
  await expect(tile(page, 'Net commission')).toContainText(usd(earned + adjustments));
}
const noSidewaysScroll = async (page: Page, at: string) =>
  expect(await page.evaluate(() => (document.documentElement.scrollWidth <= document.documentElement.clientWidth ? [] : ['the page', ...Array.from(document.querySelectorAll('main *'))
    .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 4).map((el) => `${el.tagName}.${el.className}`)])), `no sideways scroll ${at}`).toEqual([]);
const entryRows = (page: Page) => dialog(page).getByRole('table').getByRole('row').filter({ hasNot: page.getByRole('columnheader') });
/** Leaves only this rep's entries, so a copy with more than a page of older ones cannot hide them. */
async function onlyRep(page: Page, repName: string) {
  const search = dialog(page).getByPlaceholder('Search rep, order, job or invoice');
  if (await search.count() > 0) await search.fill(repName);
}
/** Asked again while the table is being swapped for the phone list, when the target is briefly gone. */
const tall = (target: Locator, at: string) => expect.poll(async () => (await target.boundingBox())?.height ?? 0, `touch height ${at}`).toBeGreaterThanOrEqual(44);

test('the P&L shows cents, and Commissions opens to the entries that make it up', async ({ page }) => {
  test.setTimeout(240_000);
  const today = businessDay();
  const start = `${today.slice(0, 7)}-01`;
  const fixture = pnlCommissionFixture(process.env.LOCAL_TEST_EMAIL!);
  const base = fixture.figures(start, today);
  const plus = (earned: number, adjustments: number) => [base[0] + earned, base[1] + adjustments];
  const net = (cents: number) => usd(base[2] + cents);

  // $19.00 and $166.40 earned; $2.38 and $12.00 taken back.
  const first = fixture.sell('a', 20, 7.91);
  const second = fixture.sell('b', 83.2, 8.96);
  fixture.giveBack(first, 'a1', 2.5);
  const memo = fixture.giveBack(second, 'b1', 6);

  await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
  await openPnl(page, start, today);
  await expect(openers(page)).toHaveCount(2);
  await expect(page.getByText(net(17102), { exact: true })).toHaveCount(2);
  for (const row of await page.getByRole('table').getByRole('row').all()) {
    const cells = await row.getByRole('cell').allTextContents();
    if (cells.length) expect(cells[1]).toMatch(/^-?\$[\d,]+\.\d{2}$/);
  }

  // By keyboard from the card, and back.
  await openers(page).first().focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toContainText(`${spoken(start)} to ${spoken(today)}`);
  await expectTotals(page, plus(18540, -1438));
  await onlyRep(page, fixture.repName);
  const mine = entryRows(page).filter({ hasText: fixture.repName });
  const [o1, o2, i1, i2] = [fixture.orderNumber(first), fixture.orderNumber(second), fixture.invoiceNumber(first), fixture.invoiceNumber(second)];
  const seen = async () => (await mine.allTextContents()).map((t) => t.replaceAll(' (opens in a new tab)', '')).sort();
  const row = (label: string, order: string, invoice: string, cents: number) => `${spoken(today)}${fixture.repName}${label}${order}${invoice}${usd(cents)}`;
  const listed = [row('Earned', o1, i1, 1900), row('Earned', o2, i2, 16640), row('Taken back', o1, '-', -238), row('Taken back', o2, '-', -1200)];
  expect(await seen()).toEqual([...listed].sort());
  for (let i = 0; i < 25; i += 1) {  // focus never leaves the dialog
    await page.keyboard.press('Tab');
    expect(await dialog(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(openers(page).first()).toBeFocused();

  // By mouse from the table, at every width.
  for (const width of [1440, 1180, 820, 430, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await noSidewaysScroll(page, `P&L at ${width}`);
    await tall(openers(page).nth(1), `table button at ${width}`);
    await page.screenshot({ path: test.info().outputPath(`pnl-${width}.png`), fullPage: true });
    await openers(page).nth(1).click();
    await expectTotals(page, plus(18540, -1438));
    await onlyRep(page, fixture.repName);
    await expect(dialog(page).getByText(fixture.repName).first()).toBeVisible();
    const search = dialog(page).getByPlaceholder('Search rep, order, job or invoice');
    if (width < 768 && await search.count() > 0) await tall(search, `search at ${width}`);
    if (width <= 1180) await tall(dialog(page).getByRole('link', { name: new RegExp(o1) }).first(), `order link at ${width}`);
    await noSidewaysScroll(page, `detail at ${width}`);
    expect(await dialog(page).locator('[data-modal-body]').evaluate((el) => el.scrollWidth <= el.clientWidth), `detail fits at ${width}`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`detail-${width}.png`) });
    await dialog(page).getByRole('button', { name: 'Close' }).click();
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Another $17.36 comes back while the P&L is open: the detail brings the P&L with it.
  fixture.giveBack(second, 'b2', 8.68);
  await openers(page).first().click();
  await expectTotals(page, plus(18540, -3174));
  await expect(dialog(page)).toContainText('The P&L has been updated to match this detail.');
  await page.keyboard.press('Escape');
  await expect(page.getByText(net(15366), { exact: true })).toHaveCount(2);

  // The $12.00 credit is voided: given back, with the original still listed. A reload reads the same.
  fixture.voidCredit(memo, 'b1');
  await openPnl(page, start, today);
  await expect(page.getByText(net(16566), { exact: true })).toHaveCount(2);
  await openers(page).nth(1).click();
  await expectTotals(page, plus(18540, -1974));
  await onlyRep(page, fixture.repName);
  expect(await seen()).toEqual([...listed, row('Taken back', o2, '-', -1736), row('Given back', o2, '-', 1200)].sort());
  await page.screenshot({ path: test.info().outputPath('detail-given-back.png') });

  // The order opens on its own, and the report is still there.
  const [orderPage] = await Promise.all([page.waitForEvent('popup'), dialog(page).getByRole('link', { name: new RegExp(o1) }).first().click()]);
  await expect(orderPage).toHaveURL(new RegExp(`/orders/${first}$`));
  await orderPage.close();
  await expectTotals(page, plus(18540, -1974));
});

test('an old sale returned now, an empty period, a failed and a late answer', async ({ page }) => {
  test.setTimeout(180_000);
  const today = businessDay();
  const start = `${today.slice(0, 7)}-01`;
  const oldStart = businessDay(`date_trunc('month', now() AT TIME ZONE 'America/Chicago') - interval '1 month'`);
  const oldEnd = businessDay(`date_trunc('month', now() AT TIME ZONE 'America/Chicago') - interval '1 day'`);
  const fixture = pnlCommissionFixture(process.env.LOCAL_TEST_EMAIL!);
  const before = [fixture.figures(oldStart, oldEnd), fixture.figures(start, today)];
  const order = fixture.sell('old', 83.2, 8.96, `${oldStart.slice(0, 7)}-05`);
  fixture.giveBack(order, 'old', 6);

  await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
  await openPnl(page, oldStart, oldEnd);
  await openers(page).first().click();
  await expectTotals(page, [before[0][0] + 16640, before[0][1]]);
  await onlyRep(page, fixture.repName);
  await expect(entryRows(page).filter({ hasText: fixture.repName })).toHaveCount(1);
  await page.keyboard.press('Escape');

  await openPnl(page, start, today);
  await openers(page).first().click();
  await expectTotals(page, [before[1][0], before[1][1] - 1200]);
  await onlyRep(page, fixture.repName);
  const mine = entryRows(page).filter({ hasText: fixture.repName });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText('Taken back');
  await page.keyboard.press('Escape');

  // Nothing in 2001.
  await openPnl(page, '2001-01-01', '2001-01-31');
  await openers(page).first().click();
  await expect(dialog(page)).toContainText('No commission activity in these dates');
  await expectTotals(page, [0, 0]);
  await page.keyboard.press('Escape');

  // The connection drops, then comes back.
  await openPnl(page, start, today);
  const shown = usd(before[1][2] - 1200);
  await expect(page.getByText(shown, { exact: true })).toHaveCount(2);
  await page.route(DETAIL, (route) => route.abort());
  await openers(page).first().click();
  await expect(dialog(page)).toContainText('The commission detail could not be loaded');
  await expect(dialog(page)).not.toContainText('$');
  await page.screenshot({ path: test.info().outputPath('detail-failed.png') });
  await page.unroute(DETAIL);
  await dialog(page).getByRole('button', { name: 'Try again' }).click();
  await expectTotals(page, [before[1][0], before[1][1] - 1200]);
  await page.keyboard.press('Escape');

  // An answer for these dates arrives after the window was closed and the dates were changed.
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route(DETAIL, async (route) => { const answer = await route.fetch(); await held; await route.fulfill({ response: answer }).catch(() => {}); });
  await openers(page).first().click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('Start Date').fill('2001-01-01');
  await page.getByLabel('End Date').fill('2001-01-31');
  await expect(openers(page).first()).toBeEnabled();
  const arrived = page.waitForEvent('requestfinished', (r) => r.url().includes('get_pnl_commission_detail'));
  release();
  await arrived;
  await page.unroute(DETAIL);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText('$0.00', { exact: true })).toHaveCount(10);
});

test('figures in the millions fit every width', async ({ page }) => {
  await page.route('**/rest/v1/rpc/get_bottom_line_pnl', (route) => route.fulfill({ json: [
    ['Revenue', 1234567.89, 100], ['Cost of Goods Sold', 1000000.01, 81], ['Gross Profit', 234567.88, 19], ['Commissions', 4375.73, 0.4], ['Net Profit', -1230192.16, -99.6],
  ].map(([line_item, amount, pct_of_revenue]) => ({ line_item, amount, pct_of_revenue })) }));
  await signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
  await openPnl(page, '2001-01-01', '2001-01-31');
  for (const width of [1440, 1180, 820, 430, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByText('-$1,230,192.16', { exact: true })).toHaveCount(2);
    await noSidewaysScroll(page, `millions at ${width}`);
    for (const shown of await page.getByText(/^-?\$[\d,]+\.\d{2}$/).all()) {
      expect((await shown.boundingBox())!.height, `${await shown.textContent()} is on one line at ${width}`).toBeLessThan(32);
    }
    // nothing inside the P&L scrolls sideways either
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('main *')).filter((el) => el.textContent?.includes('1,230,192.16')
      && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline').map((el) => `${el.tagName}.${el.className}`)), `millions fit at ${width}`).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`millions-${width}.png`), fullPage: true });
  }
});

test('a sales rep sees no P&L and is refused its commission detail', async ({ page }) => {
  await signIn(page, process.env.LOCAL_REP_EMAIL!, process.env.LOCAL_REP_PASSWORD!);
  // The same call the admin's page makes, with this person's sign-in.
  const request = page.waitForRequest((r) => r.url().includes('/rest/v1/') && !!r.headers().authorization);
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Financial', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Customer Balance' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'P&L', exact: true })).toHaveCount(0);
  const { authorization, apikey } = (await request).headers();
  const url = `${(await request).url().split('/rest/v1/')[0]}/rest/v1/rpc/get_pnl_commission_detail`;
  const data = { p_start_date: '2026-01-01', p_end_date: '2027-12-31' };
  const refused = await page.request.post(url, { headers: { authorization, apikey }, data });
  expect(refused.ok()).toBe(false);
  expect(await refused.text()).toContain('requires admin role');
  const signedOut = await page.request.post(url, { headers: { apikey }, data });
  expect(signedOut.ok()).toBe(false);
  expect(await signedOut.text()).not.toContain('net_cents');
});
