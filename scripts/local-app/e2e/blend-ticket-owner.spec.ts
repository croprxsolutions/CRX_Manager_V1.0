import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { API_URL, IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

/** Blend tickets are changed by their own rep or an admin (20270501200000). Invented data only. */
test('a sales rep changes only their own and shared blend tickets, and an admin any', async ({ page, browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(180_000);
  const [rep, otherRep, farm, own, shared, theirs, raced, unsaved] = Array.from({ length: 8 }, () => randomUUID());
  const tag = own.slice(0, 8);
  const email = (id: string) => `${id}@fixture.example.test`;
  const seededEmail = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${seededEmail}' AND role = 'admin';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);

  const user = (id: string, name: string) => `INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT '${id}', instance_id, '${email(id)}', encrypted_password, aud, role, now(), '', '', '', '',
      '{"role":"sales_rep"}'::jsonb, now(), now() FROM auth.users WHERE id = '${admin}';
    UPDATE public.profiles SET full_name = '${name}', role = 'sales_rep' WHERE id = '${id}';`;
  const ticket = (id: string, number: string, enteredBy: string) =>
    `('${id}', '${number}-${tag}', '${enteredBy}', '${farm}', 'completed', 'unreviewed', 'manual', current_date, 25)`;
  const ids = [own, shared, theirs, raced].map((id) => `'${id}'`).join(',');
  localSql(`BEGIN; SET LOCAL request.jwt.claim.sub = '${admin}';
    ${user(rep, 'Invented Rep One')} ${user(otherRep, 'Invented Rep Two')}
    -- The lane makes its admin with triggers off, so the staff directory the screens read still has the signup role.
    UPDATE public.profiles SET role = role WHERE id = '${admin}';
    INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'Invented Ticket Farm ${tag}');
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, source, ticket_date, total_acres) VALUES
      ${ticket(own, 'OWN', rep)}, ${ticket(shared, 'SHARED', admin)}, ${ticket(theirs, 'THEIRS', otherRep)}, ${ticket(raced, 'RACED', rep)};
    COMMIT;`);
  const saved = (id: string) => localSql(`SELECT review_status || ' ' || coalesce(notes, '') || ' ' || (deleted_at IS NOT NULL) FROM public.blend_tickets WHERE id = '${id}';`);

  /** Signs in on the page and returns the headers the app then sends, for calls to the real Storage service. */
  const signIn = async (target: Page, address: string) => {
    await target.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    const signedIn = target.waitForRequest(async request => {
      const headers = await request.allHeaders();
      return request.url().startsWith(`${API_URL}/rest/v1/`) && !!headers.apikey && !!headers.authorization && headers.authorization !== `Bearer ${headers.apikey}`;
    });
    await target.goto('/login');
    await target.locator('#email').fill(address);
    await target.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await target.getByRole('button', { name: /sign in/i }).click();
    await expect(target).not.toHaveURL(/login/);
    const { apikey, authorization } = await (await signedIn).allHeaders();
    return { apikey, authorization };
  };
  type Headers = Awaited<ReturnType<typeof signIn>>;
  const bucket = `${API_URL}/storage/v1/object/blend-ticket-images`;
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  /** Uploads, or replaces, the first photo of a ticket. */
  const putPhoto = async (headers: Headers, folder: string) => (await fetch(`${bucket}/${folder}/1.png`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'image/png', 'x-upsert': 'true' }, body: new Uint8Array(pixel),
  })).ok;
  const removePhotos = async (headers: Headers, folders: string[]) => {
    await fetch(bucket, { method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: folders.map(folder => `${folder}/1.png`) }) });
  };
  const photos = (folder: string) => localSql(`SELECT count(*) FROM storage.objects WHERE bucket_id = 'blend-ticket-images' AND name LIKE '${folder}/%';`);
  const open = async (target: Page, id: string, number: string) => {
    await target.goto(`/blend-tickets/${id}`);
    await expect(target.getByRole('heading', { name: `${number}-${tag}`, exact: true })).toBeVisible();
  };
  const approve = async (target: Page) => {
    await target.getByRole('button', { name: 'Approve', exact: true }).click();
    await target.getByRole('alertdialog').getByRole('button', { name: 'Approve', exact: true }).click();
  };

  const adminContext = await browser.newContext({ baseURL });
  let adminHeaders: Headers | undefined;
  try {
    const repHeaders = await signIn(page, email(rep));

    // Photos through the real Storage service: the first call uploads, the second replaces.
    // A rep does both before the ticket exists; once it does, whoever's it is, only an admin.
    expect(await putPhoto(repHeaders, unsaved), 'upload').toBe(true);
    expect(await putPhoto(repHeaders, unsaved), 'replace').toBe(true);
    await removePhotos(repHeaders, [unsaved]);
    expect(photos(unsaved)).toBe('0');
    for (const folder of [own, shared, theirs]) {
      expect(await putPhoto(repHeaders, folder)).toBe(false);
      expect(photos(folder)).toBe('0');
    }

    // Another rep's ticket: readable, named, nothing to press.
    await open(page, theirs, 'THEIRS');
    await expect(page.getByText('This blend ticket belongs to Invented Rep Two. You can look at it, but only they or an admin can change it.')).toBeVisible();
    for (const name of ['Approve', 'Reject', 'Save Changes']) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    await expect(page.getByPlaceholder('Add notes...')).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath('rep-view-only.png'), fullPage: true });

    // Their own: saves, and the note is there after a reload.
    await open(page, own, 'OWN');
    await expect(page.getByText(/This blend ticket belongs to/)).toHaveCount(0);
    await page.getByPlaceholder('Add notes...').fill('Saved by its own rep');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => saved(own)).toBe('unreviewed Saved by its own rep false');
    await open(page, own, 'OWN');
    await expect(page.getByPlaceholder('Add notes...')).toHaveValue('Saved by its own rep');

    // One an admin entered, naming nobody: any rep may review it.
    await open(page, shared, 'SHARED');
    await approve(page);
    await expect.poll(() => saved(shared)).toBe('approved  false');

    // The ticket goes to another rep while it is open: refused in plain words, nothing changed.
    await open(page, raced, 'RACED');
    localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.blend_tickets SET salesman_id = '${otherRep}' WHERE id = '${raced}'; COMMIT;`);
    await approve(page);
    await expect(page.getByText('This blend ticket belongs to another sales rep, so nothing was changed. Only they or an admin can change it').first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('rep-refused.png') });
    expect(saved(raced)).toBe('unreviewed  false');

    // The list: another rep's ticket is not counted, and Delete is off with the reason.
    await page.goto('/blend-tickets');
    await page.getByRole('checkbox', { name: `Select ticket OWN-${tag}` }).check();
    await page.getByRole('checkbox', { name: `Select ticket THEIRS-${tag}` }).check();
    await expect(page.getByRole('button', { name: 'Batch Approve (1)' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Delete Tickets' })).toBeDisabled();
    await expect(page.getByText(/1 selected ticket belongs to another sales rep/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('rep-list.png') });
    await page.getByRole('checkbox', { name: `Select ticket THEIRS-${tag}` }).uncheck();
    await expect(page.getByRole('button', { name: 'Delete Tickets' })).toBeEnabled();

    // An admin reviews the other rep's ticket.
    const adminPage = await adminContext.newPage();
    adminHeaders = await signIn(adminPage, process.env.LOCAL_TEST_EMAIL!);
    for (const step of ['upload', 'replace']) expect(await putPhoto(adminHeaders, own), step).toBe(true);
    expect(await putPhoto(repHeaders, own)).toBe(false);
    await removePhotos(repHeaders, [own]);
    expect(photos(own)).toBe('1');
    await open(adminPage, theirs, 'THEIRS');
    await approve(adminPage);
    await expect.poll(() => saved(theirs)).toBe('approved  false');
    const all = [own, shared, theirs, raced, unsaved];
    await removePhotos(adminHeaders, all);
    expect(all.map(photos)).toEqual(['0', '0', '0', '0', '0']);
  } finally {
    if (adminHeaders) await removePhotos(adminHeaders, [own, shared, theirs, raced, unsaved]);
    await adminContext.close();
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.activity_feed WHERE related_entity_type = 'blend_ticket' AND related_entity_id IN (${ids});
      DELETE FROM public.blend_tickets WHERE id IN (${ids});
      DELETE FROM public.customers WHERE id = '${farm}';
      DELETE FROM public.profiles WHERE id IN ('${rep}', '${otherRep}');
      DELETE FROM auth.users WHERE id IN ('${rep}', '${otherRep}');
      COMMIT;`);
  }
});
