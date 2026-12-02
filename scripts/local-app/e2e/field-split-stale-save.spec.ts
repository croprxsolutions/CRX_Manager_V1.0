import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Two tabs on the same field: the second tab's save of the who-pays split is refused once with what changed,
// and "Save mine anyway" then saves. The invented farms and field stay in the throwaway local database.
async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

// Creates two farms and a field billed 50/50 through the same RPC the screen uses.
async function seedField(page: Page, tag: string) {
  return page.evaluate(async (tag) => {
    const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const farm = async (name: string) => {
      const { data, error } = await supabase.from('customers').insert({ farm_name: name }).select('id').single();
      if (error || !data) throw new Error(error?.message ?? 'no customer');
      return data.id as string;
    };
    const a = await farm(`Alpha ${tag} (invented)`);
    const b = await farm(`Bravo ${tag} (invented)`);
    const { data: f, error } = await supabase.from('fields').insert({ customer_id: a, field_name: `Split ${tag} (invented)` }).select('id').single();
    if (error || !f) throw new Error(error?.message ?? 'no field');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    const r = await supabase.rpc('set_field_billing_split', {
      p_field_id: f.id, p_effective_from: today, p_reason: 'walkthrough seed', p_idempotency_key: `walk-seed-${tag}`,
      p_payers: [a, b].map((c) => ({ customer_id: c, product_share_micro_pct: 50_000_000, application_share_micro_pct: 50_000_000 })),
    });
    if (r.error) throw new Error(r.error.message);
    return { fieldId: f.id as string, a: `Alpha ${tag} (invented)`, b: `Bravo ${tag} (invented)` };
  }, tag);
}

async function setShares(page: Page, farms: string[], pct: string[]) {
  for (const [i, farm] of farms.entries()) {
    await page.getByLabel(`Product share for ${farm}`).fill(pct[i]);
    await page.getByLabel(`Application share for ${farm}`).fill(pct[i]);
  }
}

// Newest saved version number and its product shares, read as the database owner.
const newest = (fieldId: string) => localSql(`SELECT v.version_number || ':' || string_agg((p.product_share_micro_pct/1000000)::text, ',' ORDER BY p.product_share_micro_pct DESC)
  FROM field_billing_split_versions v JOIN field_billing_split_payers p ON p.version_id = v.id
  WHERE v.field_id = '${fieldId}' AND v.version_number = (SELECT max(version_number) FROM field_billing_split_versions WHERE field_id = '${fieldId}')
  GROUP BY v.version_number;`);

for (const [name, blockScreenCheck] of [['the screen check finds the newer split', false], ['the database refuses when the screen check cannot read', true]] as const) {
  test(`stale who-pays save is refused once, then confirmed: ${name}`, async ({ browser }) => {
    const context = await browser.newContext();
    const consoleErrors: string[] = [];
    const tab1 = await context.newPage();
    const tab2 = await context.newPage();
    for (const p of [tab1, tab2]) p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await signIn(tab1);
    const { fieldId, a, b } = await seedField(tab1, `${Date.now()}${blockScreenCheck ? 'b' : 'a'}`);

    await tab1.goto(`/fields/${fieldId}`);
    await tab2.goto(`/fields/${fieldId}`);
    for (const p of [tab1, tab2]) await p.getByRole('button', { name: 'Got it' }).click({ timeout: 8000 }).catch(() => {}); // the What's new notice
    await expect(tab1.getByLabel(`Product share for ${a}`)).toHaveValue('50.00');
    await expect(tab2.getByLabel(`Product share for ${a}`)).toHaveValue('50.00');

    // A normal single-tab save is not refused.
    await setShares(tab1, [a, b], ['60', '40']);
    await tab1.getByRole('button', { name: /Save Changes/ }).click();
    await expect(tab1.getByText('Field updated').first()).toBeVisible();
    expect(await newest(fieldId)).toBe('2:60,40');

    // Tab 2 still shows 50/50 and saves a different split: refused once, nothing written.
    // The screen's own pre-save read cannot load: every split read fails until the save reaches the database, which must still refuse.
    let saveReachedDatabase = false;
    tab2.on('response', (r) => { if (r.url().includes('/rpc/set_field_billing_split')) saveReachedDatabase = true; });
    await tab2.route('**/rest/v1/field_billing_split_versions*', (r) => (blockScreenCheck && !saveReachedDatabase ? r.abort() : r.continue()));
    const refusal = tab2.waitForResponse((r) => r.url().includes('/rpc/set_field_billing_split') && r.status() >= 400, { timeout: blockScreenCheck ? 40000 : 1500 }).catch(() => null);
    await setShares(tab2, [a, b], ['70', '30']);
    await tab2.getByRole('button', { name: /Save Changes/ }).click();
    await expect(tab2.getByText(/A newer billing split \(version 2\) was saved by .* after you opened this field/)).toBeVisible({ timeout: 40000 }); // the failed pre-save read is retried first
    expect(await newest(fieldId)).toBe('2:60,40');
    const refused = await refusal;
    expect(refused !== null).toBe(blockScreenCheck);
    if (refused) expect(await refused.text()).toMatch(/FIELD_SPLIT_CHANGED_SINCE_LOADED/);

    // Confirming saves tab 2's split on top.
    await tab2.getByRole('button', { name: 'Save mine anyway' }).click();
    await expect(tab2.getByText('Field updated').first()).toBeVisible();
    expect(await newest(fieldId)).toBe('3:70,30');

    // Reload shows the saved split.
    await tab2.reload();
    await expect(tab2.getByLabel(`Product share for ${a}`)).toHaveValue('70.00');
    // The local test copy has no realtime service and no outside network: those errors (and the 400 of the refused save) are expected, anything else is not.
    // The refused save's own 400 and the deliberately aborted reads are allowed only in the test that causes them.
    const allowed = blockScreenCheck
      ? /realtime\/v1\/websocket|ERR_PROXY_CONNECTION_FAILED|status of 400|net::ERR_FAILED/
      : /realtime\/v1\/websocket|ERR_PROXY_CONNECTION_FAILED/;
    const unexpected = consoleErrors.filter((e) => !allowed.test(e));
    expect(unexpected).toEqual([]);
    await context.close();
  });
}
