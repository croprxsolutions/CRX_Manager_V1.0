import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Ground crew drafts and a lost member reply (#3859). Invented crews and members only.
const email = process.env.LOCAL_TEST_EMAIL!;

/** Saves the next matching write for real, then holds its reply until released or drops it. */
async function onNextWrite(page: Page, table: string, method: string, outcome: 'hold' | 'lose') {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let done = false;
  await page.route((url) => url.pathname.endsWith(`/rest/v1/${table}`), async (route) => {
    if (done || route.request().method() !== method) return route.fallback();
    done = true;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (outcome === 'lose') return route.abort('connectionreset');
    await held;
    await route.fulfill({ response });
  });
  return release;
}

test('crew drafts survive a slow save and a lost reply never adds a member twice (#3859)', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  const [team, next, renamed, member] = [`Team ${tag}`, `Next ${tag}`, `North ${tag}`, `Ann ${tag}`];
  const copies = () => localSql(`SELECT count(*) FROM public.ground_crew_members WHERE name='${member}';`).trim();
  try {
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/jobs');
    await page.getByRole('button', { name: 'Crews', exact: true }).click();

    // Create: the next name typed during the save stays.
    const newCrew = page.getByLabel('New crew name');
    const releaseCreate = await onNextWrite(page, 'ground_crews', 'POST', 'hold');
    await newCrew.fill(team);
    await newCrew.press('Enter');
    await newCrew.fill(next);
    releaseCreate();
    const row = page.getByLabel(`Crew name for ${team}`);
    await expect(row).toBeVisible();
    await expect(newCrew).toHaveValue(next);

    // Rename: text typed during the save stays, and the crew list shows the saved name.
    const releaseRename = await onNextWrite(page, 'ground_crews', 'PATCH', 'hold');
    await row.fill(renamed);
    await row.locator('..').getByRole('button', { name: 'Save' }).click();
    await row.fill(`${renamed} East`);
    releaseRename();
    const renamedRow = page.getByLabel(`Crew name for ${renamed}`);
    await expect(renamedRow).toHaveValue(`${renamed} East`);

    // Member: the save lands, the reply and the check after it are lost, and Add is pressed again.
    await renamedRow.locator('..').getByRole('button', { name: 'Members' }).click();
    await expect(page.getByText('No members yet.')).toBeVisible();
    const memberBox = page.getByLabel('New member name');
    await onNextWrite(page, 'ground_crew_members', 'POST', 'lose');
    const blockList = (url: URL) => url.pathname.endsWith('/rest/v1/ground_crew_members');
    await page.route(blockList, (route) => (route.request().method() === 'GET' ? route.abort() : route.fallback()));
    await memberBox.fill(member);
    await memberBox.press('Enter');
    await expect(page.getByText(new RegExp(`Could not confirm that ${member} was added`))).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('member-unconfirmed.png') });
    expect(copies()).toBe('1');
    const add = page.getByRole('button', { name: 'Add', exact: true });
    await expect(add).toBeEnabled({ timeout: 20_000 });
    await expect(memberBox).toHaveValue(member);
    await expect(page.getByText(/This list could not be refreshed/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('member-list-stale.png') });
    await page.unroute(blockList);
    await add.click();
    await expect(page.getByText(new RegExp(`${member} was already added to ${renamed}`))).toBeVisible();
    await expect(page.getByText(member, { exact: true })).toHaveCount(1);
    await expect(page.getByText(/This list could not be refreshed/)).toHaveCount(0);
    await expect(memberBox).toHaveValue('');
    expect(copies()).toBe('1');
    await page.screenshot({ path: test.info().outputPath('member-settled.png') });
  } finally {
    localSql(`DELETE FROM public.ground_crews WHERE name IN ('${team}','${next}','${renamed}');`);
  }
});
