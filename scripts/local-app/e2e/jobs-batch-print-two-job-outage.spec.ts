import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

const fakeToken = 'pk.test-not-a-real-token';
const staticMapPath = /^\/styles\/v1\/[^/]+\/[^/]+\/static\//;
const fixturePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAABqElEQVR4nO2aoU7DQBzGv305heIBppbwCjjsULMoTN9gE30KBLzBDAoLBiwORUA2VJDqBQWWkIamW9vRS693/Uh/6rIsd/3t3/7bfrfJy+sd+uTwYJoPPj6zPuYnxCHEIcQxxWg2Pepjgc3mC34EANw8rt3OfnYSoWcMPFIucpolTub0KgDg4vYyH8SLVe0XbMV8C1RNdrAVCybQUSz99RmcQBuxsoz8fYAQhz4XS7Ok6RptT7xYlS/osQKhIcQhxCHEIaSIt1uQnkCVUSA0hDiEOPS8XpfHobjSgsYKDABCHEIc4zmHysmv46b3dysmAeP1cs71p0xtC/oReH97hjKEOIQ4pqedH29bTKb6kauNAlf5837qo8X7p2t04/T4HE6Zbf+sw81GZw31Xz9cFeNovizGZsgHOugdGtsDbcJ3BVwd9/+5DxBqRPNlsHQ6zZJyA3GCXgV2GAVCQ4hDiEPP6zlvRIQ4hDiEOIQ4hPKDEIIIuG1EhDgm1MJFEdbdXnHCCJTP46hyOlkpGT+hiFV8FNkohUyn27Pn/5qDy4VQx56QT74LfQPoro0wnHV52wAAAABJRU5ErkJggg==',
  'base64',
);
const evidencePath = resolve('scripts/local-app/.state/job2-print-evidence.md');
const overviewNotice = 'Overview map picture unavailable. Retry or check field boundaries.';
const fieldNotice = 'Map picture unavailable for this stop';
const imageOperators = new Set([
  OPS.paintImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObject,
  OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup, OPS.paintSolidColorImageMask,
]);

type Run = 'A-healthy' | 'B-outage';
type Hazard = { kind: string; name: string; label: string; lat: number; lng: number };
type Field = { id: string; name: string; lat: number; lng: number; sortOrder: number; hazards: Hazard[] };

function makeField(
  name: string, lat: number, lng: number, sortOrder: number,
  markers: Array<Pick<Hazard, 'kind' | 'name' | 'label'>>,
): Field {
  return {
    id: randomUUID(), name, lat, lng, sortOrder,
    // The first field has two distinct points closer than one printed pin width.
    hazards: markers.map((marker, index) => ({
      ...marker, lat: lat + 0.000123 + index * 0.000012, lng: lng - 0.000234,
    })),
  };
}

function makeFixture() {
  const runId = randomUUID().slice(0, 8);
  const prefix = `JOB-PROOF-${runId}`;
  const jobs = [
    {
      id: randomUUID(), number: `${prefix}-Z`, date: 'CURRENT_DATE', customerId: randomUUID(), farm: `Invented Wren Farm ${runId}`,
      fields: [
        makeField('Wren West', 40, -89, 10, [
          { kind: 'tower', name: 'Tower', label: 'Survey Post' },
          { kind: 'waterway', name: 'Waterway', label: 'Drain Stake' },
        ]),
        makeField('Wren East', 40.002, -88.997, 20, [
          { kind: 'power_line', name: 'Power line', label: 'Low Span' },
        ]),
      ],
    },
    {
      id: randomUUID(), number: `${prefix}-A`, date: 'CURRENT_DATE - 1', customerId: randomUUID(), farm: `Invented Finch Farm ${runId}`,
      fields: [
        makeField('Finch West', 40.013, -89.015, 5, [
          { kind: 'oil_well', name: 'Oil well', label: 'Pump Pad' },
        ]),
        makeField('Finch East', 40.015, -89.012, 15, [
          { kind: 'tree_line', name: 'Tree line', label: 'Willow Edge' },
        ]),
      ],
    },
  ];
  return { prefix, jobs };
}

type Job = ReturnType<typeof makeFixture>['jobs'][number];
type RecordCheck = (label: string, passed: boolean, evidence: string) => void;

function seedJobs(jobs: Job[]) {
  localSql(`BEGIN;
    ${jobs.map((job) => `
      INSERT INTO public.customers (id, farm_name)
      VALUES ('${job.customerId}', '${job.farm}');
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres)
      VALUES ('${job.id}', '${job.number}', '${job.customerId}', ${job.date}, 'scheduled', 20);
      INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied)
      VALUES ('${job.id}', 'c0ca1000-0000-4000-8000-000000000002', 5, 'Gal', 0.25, 'Gal', true);
      ${[...job.fields].reverse().map((field) => {
        const { id, name, lng, lat, sortOrder, hazards } = field;
        const west = lng - 0.001;
        const east = lng + 0.001;
        const south = lat - 0.001;
        const north = lat + 0.001;
        // The map RPC supports the legacy boundary and centroid columns for a single polygon.
        const ring = `${west} ${south}, ${east} ${south}, ${east} ${north}, ${west} ${north}, ${west} ${south}`;
        return `
          INSERT INTO public.fields (id, customer_id, field_name, total_acres, boundary, centroid)
          VALUES ('${id}', '${job.customerId}', '${name}', 10,
            extensions.ST_GeogFromText('SRID=4326;POLYGON((${ring}))'),
            extensions.ST_GeogFromText('SRID=4326;POINT(${lng} ${lat})'));
          INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order)
          VALUES ('${job.id}', '${id}', 10, ${sortOrder});
          INSERT INTO public.field_obstacles (field_id, kind, label, point_geojson) VALUES
          ${hazards.map((hazard) => `('${id}', '${hazard.kind}', '${hazard.label}',
            '${JSON.stringify({ type: 'Point', coordinates: [hazard.lng, hazard.lat] })}'::jsonb)`).join(', ')};`;
      }).join('\n')}
    `).join('\n')}
    COMMIT;`);
}

function removeJobs(jobs: Job[]) {
  localSql(`BEGIN;
    DELETE FROM public.jobs WHERE id IN (${jobs.map((job) => `'${job.id}'`).join(', ')});
    DELETE FROM public.fields WHERE id IN (${jobs.flatMap((job) => job.fields.map((field) => `'${field.id}'`)).join(', ')});
    DELETE FROM public.customers WHERE id IN (${jobs.map((job) => `'${job.customerId}'`).join(', ')});
    COMMIT;`);
}

async function signIn(page: Page) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); },
  );
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

async function printSelectedJobs(page: Page, fixture: ReturnType<typeof makeFixture>, screenshot: string) {
  await page.goto('/jobs');
  const filter = page.getByRole('textbox', { name: 'Filter by job number' });
  await filter.fill(fixture.prefix);
  const filteredJobs = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/rest/v1/jobs') && url.searchParams.get('job_number') === `ilike.%${fixture.prefix}%`;
  });
  await filter.press('Enter');
  expect((await filteredJobs).ok(), 'Office Jobs list filter response').toBe(true);
  const table = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Job #' }) });
  const jobButtons = table.getByRole('button', { name: new RegExp(`^${fixture.prefix}-[AZ]$`) });
  await expect(jobButtons).toHaveText(fixture.jobs.map((job) => job.number));
  // Check the boxes in reverse so click order cannot accidentally satisfy the list-order check.
  for (const job of [...fixture.jobs].reverse()) {
    await table.locator('tbody tr').filter({ has: page.getByRole('button', { name: job.number, exact: true }) })
      .getByRole('checkbox').check();
  }
  await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Applicator Sheets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Print Applicator Field Sheet' });
  const print = dialog.getByRole('button', { name: 'Print', exact: true });
  await expect(print).toBeEnabled();
  await dialog.getByLabel('Sheet format').selectOption('original');
  await dialog.getByLabel('Map pages').selectOption('both');
  await dialog.getByLabel('Extra blank application-info sections').selectOption('0');
  // Disable the banner so a company logo cannot count as map imagery.
  for (const label of [
    'Show previous applications on these fields', 'Show billing-split table',
    'Show company banner/header', 'Print safety sheet',
  ]) {
    await dialog.getByLabel(label, { exact: false }).selectOption('no');
  }
  await page.screenshot({ path: screenshot, fullPage: true });
  await print.click();
  await expect(dialog).toBeHidden({ timeout: 65_000 });
}

const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();

async function inspectPdf(path: string) {
  const bytes = readFileSync(path);
  const imageObjects = [...bytes.toString('latin1').matchAll(/\/Subtype\s*\/Image\b/g)].length;
  const loading = getDocument({ data: new Uint8Array(bytes) });
  try {
    const pdf = await loading.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const { fnArray } = await page.getOperatorList();
      const text = normalize(content.items.map((item) => 'str' in item ? item.str : '').join(' '));
      pages.push({ number, text, paintsImage: fnArray.some((operator) => imageOperators.has(operator)) });
    }
    return { text: pages.map((page) => page.text).join('\n'), pages, imageObjects };
  } finally {
    await loading.destroy();
  }
}

function readRows(text: string, start: string, end: string, fields: Field[]) {
  const startAt = text.indexOf(start);
  if (startAt < 0) return [];
  const endAt = text.indexOf(end, startAt + start.length);
  if (endAt < 0) return [];
  const section = text.slice(startAt + start.length, endAt);
  const rowStart = new RegExp(`(?:^|\\s)(\\d+) (${fields.map((field) => field.name).join('|')})(?=\\s|$)`, 'g');
  const rows = [...section.matchAll(rowStart)];
  return rows.map((row, index) => ({
    stop: Number(row[1]), field: row[2],
    detail: normalize(section.slice(row.index + row[0].length, rows[index + 1]?.index)),
  }));
}

function checkPacket(run: Run, job: Job, other: Job, pdf: Awaited<ReturnType<typeof inspectPdf>>, record: RecordCheck) {
  const text = normalize(pdf.text);
  const tag = `${run} ${job.number}`;
  const fields = [...job.fields, ...other.fields];
  const route = readRows(text, 'Fields / Locations (route order)', 'Directions to each field', fields);
  const expectedStops = job.fields.map((field, index) => `${index + 1} ${field.name}`);
  const observedStops = route.map((row) => `${row.stop} ${row.field}`);
  const jobHeading = pdf.pages[0]?.text.includes(`Job ${job.number}`) ?? false;
  record(`${tag} job identity`, jobHeading && !text.includes(other.number),
    jobHeading ? `First page identifies ${job.number}` : 'Expected job header missing');
  record(`${tag} field order and numbering`, JSON.stringify(observedStops) === JSON.stringify(expectedStops),
    observedStops.join(' → ') || 'No matching route rows');

  const hazardRows = readRows(text, 'Stop Field Field hazards', 'Tank Mix / Chemicals', fields);
  const outage = run === 'B-outage';
  const expectedHazardRows = job.fields.reduce((count, field) => count + field.hazards.length, 0)
    + (outage ? job.fields.length : 0);
  record(`${tag} hazard table row count`, hazardRows.length === expectedHazardRows,
    `${hazardRows.length} rows for ${expectedHazardRows} expected hazards and stop notices`);
  for (const [index, field] of job.fields.entries()) {
    const rows = hazardRows.filter((row) => row.field === field.name && row.stop === index + 1);
    const fallbackRows: string[] = [];
    for (const hazard of field.hazards) {
      const matchingRows = rows.filter((row) => row.detail.includes(hazard.label) && row.detail.includes(hazard.name));
      const detail = matchingRows[0]?.detail ?? '';
      const appearsOnce = text.split(hazard.label).length === 2;
      const hasPin = /\bPin [A-Z]\b/.test(detail);
      record(`${tag} ${field.name} — ${hazard.label}`, matchingRows.length === 1 && appearsOnce,
        detail || 'Hazard missing from expected stop row');
      if (outage || detail.includes('No pin on this map')) {
        const coordinates = `Lat: ${hazard.lat.toFixed(6)}, Lng: ${hazard.lng.toFixed(6)}`;
        record(`${tag} coordinates for ${hazard.label}`, detail.includes(coordinates) && !hasPin, detail || 'No matching hazard row');
        fallbackRows.push(hazard.label);
      } else {
        record(`${tag} pin reference for ${hazard.label}`, hasPin, detail || 'No matching hazard row');
      }
    }
    const notices = rows.filter((row) => row.detail.includes(fieldNotice));
    if (outage) {
      record(`${tag} outage notice at stop ${index + 1}`, notices.length === 1,
        notices.map((row) => row.detail).join(', ') || 'No notice in the expected stop row');
    } else {
      const expectedFallbacks = field.hazards.length > 1 ? 1 : 0;
      record(`${tag} ${field.name} missing-pin fallback`, fallbackRows.length === expectedFallbacks,
        `Hazards with no pin on this map: ${fallbackRows.join(', ') || 'none'}`);
    }
  }
  const foreignLabels = other.fields.flatMap((field) => field.hazards.map((hazard) => hazard.label))
    .filter((label) => text.includes(label));
  record(`${tag} hazards belong only to this job`, foreignLabels.length === 0,
    foreignLabels.length ? `Foreign hazards: ${foreignLabels.join(', ')}` : 'Zero hazard labels from the other job');

  if (outage) {
    record(`${tag} overview outage notice`, text.includes(overviewNotice),
      text.includes(overviewNotice) ? overviewNotice : 'Overview outage notice missing');
  } else {
    record(`${tag} healthy map notices`, !text.includes('Overview map picture unavailable') && !text.includes(fieldNotice),
      text.includes('picture unavailable') ? 'An unavailable-picture notice printed' : 'No unavailable-picture notices');
  }

  const imagePages = pdf.pages.filter((page) => page.paintsImage);
  const mapPageOrder = imagePages.map(({ text: pageText }) => {
    if (pageText.includes('Job Field Map') && pageText.includes('Overview')) return 'Overview';
    const [, stop] = /Job Field Map[\s—–-]+Stop (\d+)/.exec(pageText) ?? [];
    const field = job.fields.find(({ name }) => pageText.includes(name));
    return stop && field ? `${stop} ${field.name}` : 'Unidentified image page';
  });
  const expectedImageOrder = outage ? [] : ['Overview', ...expectedStops];
  record(`${tag} embedded map imagery`,
    (outage ? pdf.imageObjects === 0 : pdf.imageObjects > 0)
      && JSON.stringify(mapPageOrder) === JSON.stringify(expectedImageOrder),
    `${pdf.imageObjects} image objects; image pages: ${mapPageOrder.join(' → ') || 'none'}`);
}

test('two selected office jobs preserve stops and hazards during a Mapbox static image outage', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(210_000);
  const fixture = makeFixture();
  const checks: string[] = [];
  const artifacts: string[] = [];
  const hosts = new Set<string>();
  const requestCounts: Record<Run, number> = { 'A-healthy': 0, 'B-outage': 0 };
  let activeRun: Run = 'A-healthy';
  let seeded = false;
  let stage = 'local fixture setup';
  let interruption = '';
  const record: RecordCheck = (label, passed, evidence) => {
    checks.push(`| ${label} | ${passed ? 'PASS' : 'FAIL'} | ${evidence.replaceAll('|', '\\|')} |`);
    expect.soft(passed, `${label}: ${evidence}`).toBe(true);
  };
  const noteArtifact = (path: string) => {
    artifacts.push(relative(process.cwd(), path).replaceAll('\\', '/'));
  };

  try {
    expect(process.env.CRX_MAP_SWAP_FAKE_MAPBOX_TOKEN === fakeToken,
      'Set the fixed fake Mapbox token documented in scripts/local-app/README.md').toBe(true);
    seedJobs(fixture.jobs);
    seeded = true;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol === 'http:' || url.protocol === 'https:') hosts.add(url.hostname);
    });
    await page.route('https://api.mapbox.com/**', async (route) => {
      const isStatic = staticMapPath.test(new URL(route.request().url()).pathname);
      const run = activeRun;
      if (isStatic && run === 'B-outage') {
        await route.abort('failed');
      } else {
        await route.fulfill({
          status: 200, contentType: 'image/png', body: fixturePng, headers: { 'access-control-allow-origin': '*' },
        });
      }
      if (isStatic) requestCounts[run] += 1;
    });
    stage = 'office sign-in';
    await signIn(page);

    const packets: Array<{ run: Run; index: number; path: string }> = [];
    for (const run of ['A-healthy', 'B-outage'] as const) {
      activeRun = run;
      stage = `${run} Jobs list batch print`;
      const downloads: Download[] = [];
      const onDownload = (download: Download) => { downloads.push(download); };
      const screenshot = test.info().outputPath(`${run}-print-options.png`);
      page.on('download', onDownload);
      try {
        await printSelectedJobs(page, fixture, screenshot);
        await expect.poll(() => downloads.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
      } catch (error) {
        const message = error instanceof Error ? error.message.split(/\r?\n/, 1)[0] : 'Unknown browser error';
        record(`${run} batch print completion`, false, message.replace(/\b(?:https?|wss?):\/\/[^\s'")]+/gi, '[URL]'));
      } finally {
        page.off('download', onDownload);
        if (existsSync(screenshot)) noteArtifact(screenshot);
        for (const [index, download] of downloads.entries()) {
          const path = test.info().outputPath(`${run}-${index + 1}.pdf`);
          await download.saveAs(path);
          noteArtifact(path);
          packets.push({ run, index, path });
        }
      }
      const actualOrder = downloads.map((download) => download.suggestedFilename());
      const expectedOrder = fixture.jobs.map((job) => `applicator-sheet-original-${job.number}.pdf`);
      record(`${run} batch download count and job order`, JSON.stringify(actualOrder) === JSON.stringify(expectedOrder),
        actualOrder.join(' → ') || 'No downloads');
      record(`${run} Mapbox static imagery routes`, requestCounts[run] === 6,
        `${requestCounts[run]} static requests ${run === 'A-healthy' ? 'served the local PNG' : 'blocked'}`);
    }
    const unexpectedHosts = [...hosts].filter((host) => host !== '127.0.0.1' && host !== 'api.mapbox.com');
    record('Browser request hosts', hosts.has('127.0.0.1') && hosts.has('api.mapbox.com') && unexpectedHosts.length === 0,
      [...hosts].sort().join(', '));

    for (const { run, index, path } of packets) {
      const job = fixture.jobs[index];
      if (!job) continue;
      stage = `${run} PDF extraction for ${job.number}`;
      const pdf = await inspectPdf(path);
      const extractedText = test.info().outputPath(`${run}-${index + 1}-text.txt`);
      writeFileSync(extractedText, pdf.text + '\n');
      noteArtifact(extractedText);
      checkPacket(run, job, fixture.jobs[1 - index], pdf, record);
    }
  } catch (error) {
    interruption = stage;
    throw error;
  } finally {
    try {
      if (seeded) removeJobs(fixture.jobs);
    } catch (error) {
      checks.push('| Synthetic fixture cleanup | FAIL | See the local SQL error in the Playwright output. |');
      // A soft assertion fails the test without throwing from finally (no-unsafe-finally).
      expect.soft(error, 'Synthetic fixture cleanup').toBeUndefined();
    } finally {
      const evidence = [
        '# Two-job Mapbox outage batch print',
        '',
        'The Jobs list prints one Original Applicator Report per selected job. A is the healthy batch and B is the outage batch.',
        '',
        ...artifacts.map((path) => `- \`${path}\``),
        '',
        '| Check | Result | Observed evidence |',
        '| --- | --- | --- |',
        ...checks,
        ...(interruption ? [`| ${interruption} | FAIL | See the Playwright error for the interrupted step. Later checks were not run. |`] : []),
        '',
      ].join('\n');
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, evidence);
      writeFileSync(test.info().outputPath('job2-print-evidence.md'), evidence);
    }
  }
});
