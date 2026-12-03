import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

const tag = randomUUID().slice(0, 8);
const farm = randomUUID();
const hazardJob = randomUUID();
const controlJob = randomUUID();
const hazardName = `Invented washout ${tag}`;
const passiveWindowMs = 10_000;
const refreshWindowMs = 12_000;
const evidenceName = 'job1-reassign-evidence.md';
const tile = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAABqElEQVR4nO2aoU7DQBzGv305heIBppbwCjjsULMoTN9gE30KBLzBDAoLBiwORUA2VJDqBQWWkIamW9vRS693/Uh/6rIsd/3t3/7bfrfJy+sd+uTwYJoPPj6zPuYnxCHEIcQxxWg2Pepjgc3mC34EANw8rt3OfnYSoWcMPFIucpolTub0KgDg4vYyH8SLVe0XbMV8C1RNdrAVCybQUSz99RmcQBuxsoz8fYAQhz4XS7Ok6RptT7xYlS/osQKhIcQhxCHEIaSIt1uQnkCVUSA0hDiEOPS8XpfHobjSgsYKDABCHEIc4zmHysmv46b3dysmAeP1cs71p0xtC/oReH97hjKEOIQ4pqedH29bTKb6kauNAlf5837qo8X7p2t04/T4HE6Zbf+sw81GZw31Xz9cFeNovizGZsgHOugdGtsDbcJ3BVwd9/+5DxBqRPNlsHQ6zZJyA3GCXgV2GAVCQ4hDiEPP6zlvRIQ4hDiEOIQ4hPKDEIIIuG1EhDgm1MJFEdbdXnHCCJTP46hyOlkpGT+hiFV8FNkohUyn27Pn/5qDy4VQx56QT74LfQPoro0wnHV52wAAAABJRU5ErkJggg==',
  'base64',
);

function applicator(letter: string) {
  return {
    id: randomUUID(),
    name: `Invented Applicator ${letter} ${tag}`,
    email: `reassign-${letter.toLowerCase()}-${tag}@fixture.example.test`,
    password: randomUUID(),
  };
}

function location(name: string, job: string, longitude: number) {
  return { id: randomUUID(), jobFieldId: randomUUID(), name: `${name} ${tag}`, job, longitude };
}

const a = applicator('A');
const b = applicator('B');
const hazard = location('Hazard Field', hazardJob, -89);
const aControl = location('A Control Field', controlJob, -90.3);
const bControl = location('B Control Field', controlJob, -87.7);
const locations = [hazard, aControl, bControl];
const jobs = `'${hazardJob}', '${controlJob}'`;
const crew = `'${a.id}', '${b.id}'`;
let fixturesCommitted = false;

function seed(officeId: string) {
  const users = [a, b].map(user => `('${user.id}'::uuid, '${user.email}', '${user.password}', '${user.name}')`).join(',\n');
  const profileRows = [a, b].map(user => `('${user.id}', '${user.email}', '${user.name}', 'applicator', true)`).join(',\n');
  const directoryRows = [a, b].map(user => `('${user.id}', '${user.name}', 'applicator', true)`).join(',\n');
  const fieldRows = locations.map(({ id, name, longitude }) => {
    const west = longitude - 0.002, east = longitude + 0.002;
    const ring = `${west} 39.999, ${east} 39.999, ${east} 40.001, ${west} 40.001, ${west} 39.999`;
    return `('${id}', '${farm}', '${name}', 20,
      extensions.ST_GeogFromText('SRID=4326;POINT(${longitude} 40)'),
      extensions.ST_GeogFromText('SRID=4326;POLYGON((${ring}))'),
      extensions.ST_GeomFromText('MULTIPOLYGON(((${ring})))', 4326))`;
  }).join(',\n');
  const jobFields = locations.map(loc => `('${loc.jobFieldId}', '${loc.job}', '${loc.id}', 20)`).join(',\n');

  // The notice proof seeds profiles and the directory directly. Add confirmed GoTrue email
  // users and identities here so these two applicators can sign in as themselves.
  localSql(`\\set VERBOSITY terse
    BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
      reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    SELECT fixture.id, office.instance_id, 'authenticated', 'authenticated', fixture.email,
      extensions.crypt(fixture.password, extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
      '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('full_name', fixture.name), now(), now()
    FROM (VALUES ${users}) AS fixture(id, email, password, name)
    CROSS JOIN auth.users office WHERE office.id = '${officeId}';
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
    SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
      'email', now(), now() FROM auth.users WHERE id IN (${crew});
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ${profileRows};
    INSERT INTO public.profile_public_directory (id, full_name, role, is_active) VALUES ${directoryRows};
    INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'Invented Reassignment Farm ${tag}');
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres) VALUES
      ('${hazardJob}', 'Reassign-H-${tag}', '${farm}', (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', 20),
      ('${controlJob}', 'Reassign-C-${tag}', '${farm}', (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', 40);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, centroid, boundary, boundary_geom)
      VALUES ${fieldRows};
    INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat) VALUES ${jobFields};
    INSERT INTO public.field_obstacles (field_id, kind, label, point_geojson, created_by)
      VALUES ('${hazard.id}', 'washout', '${hazardName}', '{"type":"Point","coordinates":[-89,40]}', '${officeId}');
    COMMIT;`);
  fixturesCommitted = true;
}

test.afterEach(() => {
  if (!fixturesCommitted) return;
  localSql(`BEGIN;
    DELETE FROM public.notifications WHERE related_entity_type = 'job' AND related_entity_id IN (${jobs});
    DELETE FROM public.job_location_dispatches WHERE job_id IN (${jobs});
    DELETE FROM public.job_fields WHERE job_id IN (${jobs});
    DELETE FROM public.jobs WHERE id IN (${jobs});
    DELETE FROM public.field_obstacles WHERE field_id = '${hazard.id}';
    DELETE FROM public.fields WHERE id IN (${locations.map(loc => `'${loc.id}'`).join(', ')});
    DELETE FROM public.activity_feed WHERE customer_id = '${farm}';
    DELETE FROM public.customers WHERE id = '${farm}';
    DELETE FROM public.profile_public_directory WHERE id IN (${crew});
    DELETE FROM public.profiles WHERE id IN (${crew});
    DELETE FROM auth.users WHERE id IN (${crew});
    COMMIT;`);
});

async function signIn(page: Page, login: { id: string; email: string; password: string }, role: string) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
    async dialog => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); },
  );
  try {
    await page.goto('/login');
    await page.locator('#email').fill(login.email);
    await page.locator('#password').fill(login.password);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname.endsWith('/auth/v1/token')),
      page.getByRole('button', { name: /sign in/i }).click(),
    ]);
    if (!response.ok()) return `Local sign-in failed for ${role} (HTTP ${response.status()}).`;
    const { user } = await response.json();
    await expect(page).not.toHaveURL(/login/);
    if (user?.id === login.id) return;
  } catch {
    // Avoid surfacing a Playwright fill log containing a fixture password.
  }
  return `Local sign-in did not establish the expected account for ${role}.`;
}

async function openMyDayMap(page: Page) {
  const map = page.getByRole('button', { name: 'Map', exact: true });
  await expect(page.getByRole('heading', { name: 'My Day', exact: true })).toBeVisible();
  await map.click();
  await expect(map).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
}

function fieldLabel(page: Page, name: string) {
  return page.locator('.maplibregl-map .maplibregl-marker').getByText(name, { exact: false });
}

function fieldPanel(page: Page, name: string) {
  return page.getByRole('heading', { name, exact: true });
}

function hazardPin(page: Page) {
  return page.locator('.maplibregl-map').getByRole('button', { name: `Washout: ${hazardName}`, exact: true });
}

function hazardPopup(page: Page) {
  return page.locator('.maplibregl-popup').getByText(hazardName, { exact: true });
}

function hazardBoundary(page: Page, controlId: string) {
  return page.evaluate(({ hazardId, longitude, controlId }) => {
    // The polygon has no DOM node. Read the MapLibre instance from react-map-gl's
    // context on its child container so this proof needs no app-only test hook.
    type MapChild = HTMLElement & Record<string, {
      return?: { memoizedProps?: { value?: { map?: { getMap(): MapLibreMap } } } };
    }>;
    const child = document.querySelector<MapChild>('.maplibregl-map > [mapboxgl-children]');
    const fiberKey = child && Object.keys(child).find(key => key.startsWith('__reactFiber$'));
    const map = child && fiberKey && child[fiberKey]?.return?.memoizedProps?.value?.map?.getMap();
    const layers = ['field-boundaries-fill', 'field-boundaries-outline'];
    if (!map || !layers.every(id => map.getLayer(id))) return null;

    // An offscreen fixture or a map still loading must never count as absence.
    const { x, y } = map.project([longitude, 40]);
    const { clientWidth, clientHeight } = map.getCanvas();
    if (x <= 0 || x >= clientWidth || y <= 0 || y >= clientHeight) return null;
    const features = map.queryRenderedFeatures({ layers });
    if (!features.some(feature => feature.properties?.id === controlId)) return null;
    return Number(features.some(feature => feature.properties?.id === hazardId));
  }, { hazardId: hazard.id, longitude: hazard.longitude, controlId });
}

async function expectField(page: Page, name: string) {
  await expect(fieldPanel(page, name)).toBeVisible();
  await expect(fieldLabel(page, name)).toBeVisible();
}

async function expectControlField(page: Page, name: string) {
  await expectField(page, name);
  const panel = fieldPanel(page, name).locator('xpath=ancestor::section[1]');
  await expect(panel.getByText('None recorded.', { exact: true })).toBeVisible();
}

async function expectNoField(page: Page, name: string) {
  await expect(fieldPanel(page, name)).toHaveCount(0);
  await expect(fieldLabel(page, name)).toHaveCount(0);
}

async function inspectHazard(page: Page, controlId: string) {
  await expectField(page, hazard.name);
  await expect.poll(() => hazardBoundary(page, controlId), { message: 'The transferred field boundary must be rendered' }).toBe(1);
  await hazardPin(page).click();
  await expect(hazardPopup(page)).toBeVisible();
  await expect(page.locator('.maplibregl-popup').getByText('Washout', { exact: true })).toBeVisible();
}

async function hazardState(page: Page) {
  const [panel, label, pin, popup, boundary] = await Promise.all([
    fieldPanel(page, hazard.name).count(), fieldLabel(page, hazard.name).count(),
    hazardPin(page).count(), hazardPopup(page).count(),
    hazardBoundary(page, aControl.id),
  ]);
  return { panel, label, pin, popup, boundary };
}

const absent = { panel: 0, label: 0, pin: 0, popup: 0, boundary: 0 };
const allAbsent = (state: Awaited<ReturnType<typeof hazardState>>) => Object.values(state).every(count => count === 0);

test('real Dispatch reassignment moves a mapped field and its washout between crew accounts', async ({ page: office, browser }, info) => {
  test.setTimeout(180_000);
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');

  const checks = [
    ['Fixtures and three signed-in accounts', 'NOT RUN', ''],
    ['Dispatch initial assignments', 'NOT RUN', ''],
    ['A sees the hazard and both crew maps respect their assignments', 'NOT RUN', ''],
    ['Reassign the hazard field to B in Dispatch', 'NOT RUN', ''],
    ['Observe A’s existing tab without refreshing', 'NOT RUN', ''],
    ['Determine the first step that removes the field and hazard from A', 'NOT RUN', ''],
    ['B sees the same hazard and neither crew sees the other control field', 'NOT RUN', ''],
  ];
  const artifacts: string[] = [];
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const note = info.outputPath(evidenceName);
  function writeNote() {
    mkdirSync(dirname(note), { recursive: true });
    const content = [
      '# Dispatch-to-crew reassignment proof', '', `Checkout \`${commit}\``, '',
      `Synthetic field **${hazard.name}** and **${hazardName}**. The office used the generated local admin login.`,
      'The browser stayed in the checkout-specific lane with local raster fixtures and live updates disabled.',
      '', '| Check | Status | Observed evidence |', '| --- | --- | --- |',
      ...checks.map(row => `| ${row.join(' | ')} |`),
      '', '## Run artifacts', '', ...artifacts.map(file => `- \`${relative(process.cwd(), file).replaceAll('\\', '/')}\``), '',
    ].join('\n');
    writeFileSync(note, content);
  }

  async function check(index: number, run: () => Promise<string>) {
    const row = checks[index];
    try {
      row[2] = await test.step(row[0], run);
      row[1] = 'PASS';
    } catch (error) {
      row[1] = 'FAIL';
      row[2] ||= 'See this step in the Playwright report.';
      throw error;
    }
  }

  async function capture(page: Page, name: string, pdf = false) {
    const screenshot = info.outputPath(`${name}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    artifacts.push(screenshot);
    if (pdf) {
      const print = info.outputPath(`${name}.pdf`);
      await page.emulateMedia({ media: 'screen' });
      try {
        await page.pdf({ path: print, printBackground: true, landscape: true });
        artifacts.push(print);
      } finally {
        await page.emulateMedia({ media: null });
      }
    }
  }

  const crewA = await browser.newContext({ serviceWorkers: 'block' });
  const crewB = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const pageA = await crewA.newPage();
    const pageB = await crewB.newPage();
    await check(0, async () => {
      const email = process.env.LOCAL_TEST_EMAIL;
      const password = process.env.LOCAL_TEST_PASSWORD;
      if (!email || !password) throw new Error('The generated local office credentials are missing.');
      const officeId = localSql(`SELECT id FROM public.profiles
        WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin' AND is_active;`);
      expect(officeId, 'The walkthrough’s office profile must be an active admin').toMatch(/^[0-9a-f-]{36}$/);
      try {
        seed(officeId);
      } catch (error) {
        const message = String(error).replaceAll(a.password, '[redacted]').replaceAll(b.password, '[redacted]');
        throw new Error(`Local fixture seed failed. ${message}`);
      }
      for (const context of [crewA, crewB]) {
        await context.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
        for (const route of [
          'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/**',
          'https://api.mapbox.com/styles/v1/mapbox/**',
        ]) {
          await context.route(route, request => request.fulfill({
            status: 200, contentType: 'image/png', body: tile,
            headers: { 'access-control-allow-origin': '*' },
          }));
        }
      }
      for (const [page, login, role] of [
        [office, { id: officeId, email, password }, 'office'],
        [pageA, a, 'applicator A'],
        [pageB, b, 'applicator B'],
      ] as const) {
        const error = await signIn(page, login, role);
        if (error) {
          checks[0][2] = error;
          throw new Error(error);
        }
      }
      return 'Seeded two jobs with three mapped fields and one washout. Each browser signed in as its expected, distinct user.';
    });

    const dispatchedCard = (name: string) => office.locator('div.rounded-xl.bg-slate-900.p-4')
      .filter({ has: office.getByText(name, { exact: true }) });
    await check(1, async () => {
      await office.goto('/dispatch');
      await office.getByRole('button', { name: 'Dispatch Jobs', exact: true }).click();
      await office.getByRole('button', { name: 'Start Dispatch', exact: true }).click();
      const wizard = office.getByRole('dialog', { name: 'Dispatch Jobs wizard' });
      for (const loc of locations) await wizard.getByRole('checkbox', { name: new RegExp(loc.name) }).check();
      await wizard.getByRole('button', { name: 'Next: Assign' }).click();
      for (const [loc, assignee] of [[hazard, a], [aControl, a], [bControl, b]] as const) {
        const row = wizard.locator('div.rounded-xl.bg-slate-900.p-3')
          .filter({ has: office.getByText(loc.name, { exact: true }) });
        await row.getByRole('combobox').selectOption(`applicator:${assignee.id}`);
      }
      await wizard.getByRole('button', { name: 'Next: Finish' }).click();
      await wizard.getByRole('button', { name: 'Finish Dispatching' }).click();
      await expect(office.getByText('Dispatched 3 locations', { exact: true })).toBeVisible();
      await office.getByRole('button', { name: 'View Dispatched List', exact: true }).click();
      for (const [loc, assignee] of [[hazard, a], [aControl, a], [bControl, b]] as const) {
        await expect(dispatchedCard(loc.name).getByText(assignee.name, { exact: true })).toBeVisible();
      }
      await capture(office, '01-initial-dispatch');
      return 'Dispatch confirmed three locations. The dispatched list showed the hazard field and A’s control under A, and B’s control under B.';
    });

    await check(2, async () => {
      await pageB.goto('/field');
      await openMyDayMap(pageB);
      await expectControlField(pageB, bControl.name);
      await expectNoField(pageB, aControl.name);
      await expectNoField(pageB, hazard.name);
      await expect(hazardPin(pageB)).toHaveCount(0);
      await capture(pageB, '02-b-before-transfer');

      await pageA.goto('/field');
      await openMyDayMap(pageA);
      await expectControlField(pageA, aControl.name);
      await expectNoField(pageA, bControl.name);
      await inspectHazard(pageA, aControl.id);
      await capture(pageA, '03-a-before-transfer', true);
      return 'A’s map rendered the field boundary, and its pin opened the named Washout popup. B had only its own control field, and A could not see B’s control.';
    });

    let aNavigations = 0;
    pageA.on('framenavigated', frame => { if (frame === pageA.mainFrame()) aNavigations += 1; });
    const assignmentResponses: number[] = [];
    pageA.on('response', response => {
      if (new URL(response.url()).pathname.endsWith('/rpc/get_dispatched_list')) {
        assignmentResponses.push(response.status());
      }
    });
    const unsolicitedResumes: string[] = [];
    await pageA.exposeFunction('recordProofResume', (event: string) => { unsolicitedResumes.push(event); });
    await pageA.evaluate(() => {
      const report = (window as Window & { recordProofResume?: (event: string) => Promise<void> }).recordProofResume;
      if (!report) throw new Error('Could not track A’s resume events.');
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void report('visibilitychange');
      });
      window.addEventListener('online', () => { void report('online'); });
    });

    await check(3, async () => {
      const card = dispatchedCard(hazard.name);
      await card.getByRole('button', { name: 'Reassign', exact: true }).click();
      await card.getByRole('combobox').selectOption(`applicator:${b.id}`);
      await card.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(card.getByText(b.name, { exact: true })).toBeVisible();
      const stored = localSql(`SELECT applicator_id FROM public.job_location_dispatches
        WHERE job_field_id = '${hazard.jobFieldId}' AND dispatch_status = 'dispatched';`);
      expect(stored, 'Saved assignee of the same job location').toBe(b.id);
      return 'Reassign and Save updated the same Dispatch card to B. The local database confirmed B as the saved assignee.';
    });

    let passiveState: Awaited<ReturnType<typeof hazardState>> = absent;
    await check(4, async () => {
      // Observation window for unsolicited removal. No action targets A during this time.
      await new Promise(resolve => setTimeout(resolve, passiveWindowMs));
      passiveState = await hazardState(pageA);
      checks[4][2] = `After ${passiveWindowMs / 1000}s, map elements: ${JSON.stringify(passiveState)}. Assignment read HTTP statuses: ${JSON.stringify(assignmentResponses)}.`;
      expect(aNavigations, 'A must stay on the original document during passive observation').toBe(0);
      expect(unsolicitedResumes, 'An automatic resume would invalidate the passive observation').toEqual([]);
      await capture(pageA, '04-a-after-passive-wait');
      return checks[4][2];
    });

    await check(5, async () => {
      let removedAt = 'during the passive wait';
      if (!allAbsent(passiveState)) {
        expect(unsolicitedResumes, 'The visibility signal must be the first resume event').toEqual([]);
        const readsBeforeResume = assignmentResponses.length;
        // Run the same handler as returning to the visible online tab, without a navigation.
        const resume = await pageA.evaluate(() => {
          if (document.visibilityState !== 'visible' || !navigator.onLine) return false;
          document.dispatchEvent(new Event('visibilitychange'));
          return true;
        });
        expect(resume, 'The resume signal requires a visible, online My Day tab').toBe(true);
        const deadline = Date.now() + refreshWindowMs;
        let afterResume = await hazardState(pageA);
        while (!allAbsent(afterResume) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 200));
          afterResume = await hazardState(pageA);
        }
        expect(aNavigations, 'Handling visibility change must keep A on the same document').toBe(0);
        checks[5][2] = `After visibility resume, map elements: ${JSON.stringify(afterResume)}. Assignment read HTTP statuses: ${JSON.stringify(assignmentResponses.slice(readsBeforeResume))}.`;
        await capture(pageA, '06-a-after-visibility-resume');
        expect(afterResume.boundary, 'A’s original map must stop rendering the transferred boundary on resume').toBe(0);
        // Credit the resume only if it triggered a fresh assignment read (not a stray poll).
        expect(assignmentResponses.length, 'The visibility resume must trigger a new assignment read').toBeGreaterThan(readsBeforeResume);
        removedAt = 'after a visible-tab visibilitychange event in the original tab';
        if (!allAbsent(afterResume)) {
          removedAt = 'after a full reload and reopening Map';
          await pageA.reload();
          await openMyDayMap(pageA);
        }
      }
      await expectControlField(pageA, aControl.name);
      await expect.poll(() => hazardState(pageA), { message: 'A still has a visible part of the transferred field or hazard' })
        .toEqual(absent);
      await expectNoField(pageA, bControl.name);
      await expect(pageA.getByRole('button', { name: 'Reload map', exact: true })).toHaveCount(0);
      await capture(pageA, '07-a-revoked', true);
      await capture(office, '05-office-reassigned');
      return [checks[5][2], `Field panel, boundary polygon, boundary label, pin and popup were all absent ${removedAt}. A’s control field remained visible.`].filter(Boolean).join(' ');
    });

    await check(6, async () => {
      // Fresh read for the recipient. The original B session was already checked before transfer.
      await pageB.reload();
      await openMyDayMap(pageB);
      await expectControlField(pageB, bControl.name);
      await expectNoField(pageB, aControl.name);
      await inspectHazard(pageB, bControl.id);
      await expectNoField(pageA, bControl.name);
      await capture(pageB, '08-b-received-same-hazard', true);
      return 'B’s existing account saw the transferred boundary and opened the same uniquely named Washout popup. Each account still saw only its own control.';
    });
  } finally {
    await Promise.allSettled([crewA.close(), crewB.close()]);
    writeNote();
  }
});
