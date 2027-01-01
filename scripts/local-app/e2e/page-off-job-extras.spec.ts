import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { asOwner, makeField, makePeople, makeWorld, retirePeople, schedule, windows, type Person, type Role, type Windows } from './field-season-people';
import { localSql } from './local-db';

// Page off means off (20270506160000): an admin switches Job Schedule off for a sales rep who still has a job open. What the rep then
// tries to save is refused with the reason, and nothing is stored or taken away. Invented data on the local copy.
const run = randomUUID().slice(0, 4).toUpperCase();
const SAYS = 'You do not have access to this page. Ask an administrator if you need access';
let people: Record<Role, Person>;
let w: Windows;

test.beforeAll(() => { people = makePeople(run); });
test.afterAll(() => { if (people) retirePeople(people); });
test.beforeEach(({ browser, baseURL }) => { test.setTimeout(300_000); w = windows(browser, people, baseURL!); });
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) for (const [role, page] of w.open) await page.screenshot({ path: info.outputPath(`failed-${role}.png`), fullPage: true }).catch(() => undefined);
  await w.close();
});

const pagesOff = (who: Person, pages: string) => asOwner(`UPDATE public.profiles SET denied_pages=${pages} WHERE id='${who.id}';`);
const attach = (page: Page, name: string) => page.getByLabel('Attach log files').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('invented log') });

test('with Job Schedule off, an open job takes no file and no worksheet and loses none; back on, it does again', async () => {
  const farm = makeWorld(run, people.admin);
  const north = makeField(farm, 'North', 20);
  const rep = await w.as('rep');
  const job = await schedule(rep, farm, { fields: [[north, 20]], gpa: 10, applicator: people.applicator, lines: [{ product: farm.weed, rate: '0.15' }] });
  const stored = () => localSql(`SELECT (SELECT count(*) FROM public.job_attachments WHERE job_id='${job.id}') || ' listed, '
    || (SELECT count(*) FROM storage.objects WHERE bucket_id='job-attachments' AND name LIKE '${job.id}/%') || ' files, '
    || (SELECT count(*) FROM public.job_loader_worksheets WHERE job_id='${job.id}') || ' worksheets';`);
  const files = rep.locator('#job-logs');
  const loader = rep.locator('#job-loader');

  await attach(rep, 'before.txt');
  await expect(files.getByText('before.txt')).toBeVisible();
  await loader.getByRole('button', { name: /Add new worksheet|Save as worksheet/ }).first().click();
  await loader.getByLabel('Tank capacity (gal)').fill('100');
  await loader.getByRole('button', { name: 'Save worksheet' }).click();
  await expect(rep.getByText('Loader worksheet saved')).toBeVisible();
  expect(stored()).toBe('1 listed, 1 files, 1 worksheets');

  const before = localSql(`SELECT quote_nullable(denied_pages) FROM public.profiles WHERE id='${people.rep.id}';`);
  pagesOff(people.rep, "ARRAY['jobs']");
  try {
    await attach(rep, 'during.txt');
    await expect(rep.getByText(`Upload failed for "during.txt". ${SAYS}`)).toBeVisible();
    await rep.screenshot({ path: test.info().outputPath('1-upload-refused.png'), animations: 'disabled' });
    await expect(files.getByText('during.txt')).toHaveCount(0);

    await files.getByRole('button', { name: 'Delete before.txt' }).click();
    await rep.getByRole('alertdialog').getByRole('button', { name: /Delete/ }).click();
    await expect(rep.getByText(SAYS, { exact: true }).first()).toBeVisible();
    await expect(files.getByText('before.txt')).toBeVisible();

    await loader.getByRole('button', { name: /^Delete loader worksheet/ }).click();
    await rep.getByRole('button', { name: 'Delete worksheet' }).click();
    await expect(rep.getByText('Loader worksheet deleted')).toHaveCount(0);
    await rep.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(loader.getByRole('button', { name: /^Delete loader worksheet/ })).toBeVisible();
    expect(stored()).toBe('1 listed, 1 files, 1 worksheets');

    // The screen itself is gone too, once it is opened again.
    await rep.goto(`/jobs/${job.id}`);
    await expect(rep).not.toHaveURL(new RegExp(job.id));
  } finally {
    pagesOff(people.rep, before);
  }

  await rep.goto(`/jobs/${job.id}`);
  await attach(rep, 'after.txt');
  await expect(files.getByText('after.txt')).toBeVisible();
  expect(stored()).toBe('2 listed, 2 files, 1 worksheets');
});
