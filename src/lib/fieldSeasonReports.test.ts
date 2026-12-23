import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_PAYER } from './fieldSeasonAcresChecks';
import { loadBlendReport, loadSeasonAcresReport, type BlendReportRow, type SeasonAcresRow } from './fieldSeasonReportsApi';
import {
  blendAmountText, blendGrowersText, blendSourceText, blendWorkText, exactAcres, exactTotalAcres, fieldText, groupAcres, serviceKey, serviceText,
  tankProductsText, totalAcresText,
} from './fieldSeasonReportFormatting';

const rpc = vi.hoisted(() => vi.fn());
/** Rows each table read returns. Filters are recorded, not run: the browser test runs them against a real database. */
const tables = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, error: null as { message: string } | null, filters: [] as unknown[][] }));
vi.mock('./db', async (importOriginal) => {
  const from = (table: string) => {
    const query: unknown = new Proxy({}, {
      get: (_, step: string) => (step === 'then'
        ? (done: (result: unknown) => void) => done({ data: tables.error ? null : tables.rows[table] ?? [], error: tables.error, count: (tables.rows[table] ?? []).length })
        : (...args: unknown[]) => { tables.filters.push([table, step, ...args]); return query; }),
    });
    return query;
  };
  return { ...(await importOriginal<typeof import('./db')>()), supabaseUntyped: { rpc, from } };
});

const acresRow = (over: Partial<SeasonAcresRow> = {}): SeasonAcresRow => ({
  record_id: 'r1', record_field_id: 'f1', application_date: '2026-10-05', job_id: 'j1', job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One', field_id: 'north', field_name: 'North', note: null,
  acres: 40, products: [{ product_name: 'Herbicide A', quantity: 6, unit: 'gal', customer_supplied: false }],
  application_service_id: 's1', application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null, billed_by_crx: true, ...over,
});
const blendRow = (over: Partial<BlendReportRow> = {}): BlendReportRow => ({
  load_id: 'l1', load_date: '2026-10-05', vehicle_name: 'Rig 1', jobs: [{ job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One' }],
  work: [{ spray_date: '2026-10-05', job_number: 'JOB-1', field_name: 'North', acres: 40 }], product_name: 'Herbicide A', amount: 10, unit: 'gal',
  sourced_from: 'CRX stock', customer_supplied: false, ...over,
});

const sprayedField = (id: string, extra_field = false) => ({ id, extra_field });
beforeEach(() => { rpc.mockReset(); Object.assign(tables, { rows: { job_applied_record_fields: [sprayedField('f1')] }, error: null, filters: [] }); });

describe('reading the reports', () => {
  it('calls the live functions with their real arguments and returns their rows', async () => {
    rpc.mockResolvedValueOnce({ data: { season: 2027, rows: [acresRow()] }, error: null });
    expect(await loadSeasonAcresReport(2027)).toEqual({ denied: false, rows: [acresRow()], readAt: expect.any(Date), uncounted: [] });
    expect(rpc).toHaveBeenLastCalledWith('get_field_season_acres_report', { p_season: 2027 });
    rpc.mockResolvedValueOnce({ data: { season: 2027, rows: [blendRow()] }, error: null });
    expect(await loadBlendReport(2027, '2026-10-01', null)).toEqual({ denied: false, rows: [blendRow()], readAt: expect.any(Date) });
    expect(rpc).toHaveBeenLastCalledWith('get_field_blend_report', { p_season: 2027, p_from: '2026-10-01', p_to: null });
  });

  it('fails the whole report rather than dropping a row it cannot read', async () => {
    const bad = [{ ...acresRow(), acres: '40' }, { ...acresRow(), application_date: null }, { ...acresRow(), products: null },
      { ...acresRow(), products: [{ ...acresRow().products[0], customer_supplied: 'false' }] },
      { ...acresRow(), products: [{ ...acresRow().products[0], mixed_sources: true }] }, { ...acresRow(), grower_name: undefined }];
    for (const row of bad) {
      rpc.mockResolvedValueOnce({ data: { rows: [acresRow(), row] }, error: null });
      await expect(loadSeasonAcresReport(2027)).rejects.toThrow('cannot read');
    }
    for (const data of [[], {}, { rows: [{ ...blendRow(), work: undefined }] }, { rows: [{ ...blendRow(), customer_supplied: null }] }]) {
      rpc.mockResolvedValueOnce({ data, error: null });
      await expect(loadBlendReport(2027, null, null)).rejects.toThrow('cannot read');
    }
  });

  it('reports a refused login as denied, and any other error as a failure', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    expect(await loadSeasonAcresReport(2027)).toEqual({ denied: true, rows: [], readAt: expect.any(Date), uncounted: [] });
    expect(await loadBlendReport(2027, null, null)).toEqual({ denied: true, rows: [], readAt: expect.any(Date) });
    rpc.mockResolvedValue({ data: null, error: { message: 'connection lost' } });
    await expect(loadSeasonAcresReport(2027)).rejects.toMatchObject({ message: 'connection lost' });
    await expect(loadBlendReport(2027, null, null)).rejects.toMatchObject({ message: 'connection lost' });
  });
});

describe('what the season acres function leaves out', () => {
  const job = (id: string, vendor: string | null = null) => ({ id, job_number: `JOB-${id}`, application_service_id: 's1', application_service_vendor_id: vendor,
    application_services: { name: 'Ground' } });
  const record = (source_id: string, ...fields: [string, number][]) => ({ id: `rec-${source_id}`, source_id, total_acres: 12, field_id: null, fields: null,
    application_record_fields: fields.map(([field_id, acres]) => ({ field_id, acres, fields: { field_name: field_id } })) });
  const load = (rows: SeasonAcresRow[]) => { rpc.mockResolvedValueOnce({ data: { rows }, error: null }); return loadSeasonAcresReport(2027); };
  const sprayed = [sprayedField('f1')];

  it('lists fields of finished jobs whose Complete Job acres have no crew entry, in full or in part', async () => {
    tables.rows = { job_applied_record_fields: sprayed, jobs: ['j1', 'j3', 'j4', 'j5'].map((id) => job(id)),
      application_records: [record('j1', ['north', 40]), record('j3', ['north', 30], ['south', 5]), record('j4')] };
    const { uncounted } = await load([acresRow({ acres: 24 }), acresRow({ acres: 16, grower_id: 'g2' }), acresRow({ job_id: 'j3', acres: 10 })]);
    // j1 is fully counted across its split; j4's record has no field lines; j5 has no Complete Job record.
    expect(uncounted.map((u) => [u.job_number, u.field_name, u.acres])).toEqual([['JOB-j3', 'north', 20], ['JOB-j3', 'south', 5], ['JOB-j4', null, 12]]);
    expect(tables.filters).toContainEqual(['jobs', 'or', 'season.eq.2027,and(season.is.null,job_date.gte.2026-10-01,job_date.lte.2027-09-30)']);
    expect(tables.filters).toContainEqual(['application_records', 'is', 'job_applied_record_id', null]);
  });

  it('does not let a second pass on one field hide a field nobody logged', async () => {
    tables.rows = { job_applied_record_fields: sprayed, jobs: [job('j1')], application_records: [record('j1', ['north', 50], ['south', 50])] };
    const { uncounted } = await load([acresRow({ acres: 50 }), acresRow({ record_id: 'r2', acres: 50 })]);
    expect(uncounted.map((u) => [u.field_name, u.acres])).toEqual([['south', 50]]);
  });

  it('keeps a missing 0.005 acres, names an older record\'s one field, and says when acres may be on a line with no field', async () => {
    tables.rows = { job_applied_record_fields: sprayed, jobs: [job('j1'), job('j2')],
      application_records: [record('j1', ['north', 20.005]), { ...record('j2'), field_id: 'west', fields: { field_name: 'west' } }] };
    const { uncounted } = await load([acresRow({ acres: 20 }), acresRow({ job_id: 'j2', record_field_id: null, field_id: null, acres: 12 })]);
    expect(uncounted.map((u) => [u.field_name, u.acres, u.maybeCounted])).toEqual([['north', 0.005, false], ['west', 12, true]]);
  });

  it('names no grower for a field the crew added, and keeps it one line with all its acres after the office splits it', async () => {
    tables.rows = { job_applied_record_fields: [sprayedField('f1'), sprayedField('f2', true)] };
    const { rows } = await load([acresRow(), acresRow({ record_field_id: 'f2', acres: 24 }), acresRow({ record_field_id: 'f2', acres: 16, grower_id: 'g3' })]);
    expect(rows.map((r) => [r.grower_id, r.grower_name, r.acres])).toEqual([['g1', 'Grower One', 40], ['check-payer', CHECK_PAYER, 40]]);
  });

  it('reads finished jobs before the report, so a crew entry saved in between is not listed as missing', async () => {
    tables.rows = { job_applied_record_fields: sprayed, jobs: [job('j1')], application_records: [record('j1', ['north', 40])] };
    rpc.mockImplementationOnce(async () => {
      expect(tables.filters.map(([table]) => table)).toEqual(expect.arrayContaining(['jobs', 'application_records']));
      return { data: { rows: [acresRow()] }, error: null };
    });
    expect((await loadSeasonAcresReport(2027)).uncounted).toEqual([]);
  });

  it('names an archived outside company, and fails rather than leave it out', async () => {
    tables.rows = { jobs: [job('j1', 'v1')], application_records: [record('j1', ['north', 40])] };
    rpc.mockResolvedValueOnce({ data: { rows: [] }, error: null }).mockResolvedValueOnce({ data: [{ id: 'v1', name: 'Air Co', archived: true }], error: null });
    expect((await loadSeasonAcresReport(2027)).uncounted[0].outside_vendor_name).toBe('Air Co');
    rpc.mockResolvedValueOnce({ data: { rows: [] }, error: null }).mockResolvedValueOnce({ data: [], error: null });
    await expect(loadSeasonAcresReport(2027)).rejects.toThrow('applicator names');
  });

  it('fails when a pass was corrected between the two reads, or a read fails', async () => {
    tables.rows = {};
    await expect(load([acresRow()])).rejects.toThrow('changed while the report was loading');
    tables.error = { message: 'connection lost' };
    await expect(load([acresRow()])).rejects.toMatchObject({ message: 'connection lost' });
  });
});

describe('season acres text and totals', () => {
  it('adds split shares exactly', () => {
    const thirds = [acresRow({ acres: 33.333333 }), acresRow({ acres: 33.333333 }), acresRow({ acres: 33.333334 })];
    expect(totalAcresText(thirds)).toBe('100.00');
    expect(exactTotalAcres(thirds)).toBe('100');
    expect(exactTotalAcres([acresRow({ acres: 0.1 }), acresRow({ acres: 0.2 })])).toBe('0.3');
    expect(exactAcres(33.333333)).toBe('33.333333');
  });

  it('keeps each custom applicator on its own total, even under one service or one name', () => {
    const rows = [
      acresRow(),
      acresRow({ outside_vendor_id: 'v1', outside_vendor_name: 'Air Co', acres: 10 }),
      acresRow({ outside_vendor_id: 'v2', outside_vendor_name: 'Air Co', acres: 5, job_number: 'JOB-2' }),
      acresRow({ application_service_id: null, application_service_name: null, acres: 1 }),
    ];
    const totals = groupAcres(rows, serviceKey, serviceText).map((t) => [t.label, totalAcresText(t.rows)]);
    expect(totals).toEqual([
      ['Ground', '40.00'], ['Ground · Air Co (job JOB-1)', '10.00'], ['Ground · Air Co (job JOB-2)', '5.00'], ['No service picked', '1.00'],
    ]);
    const sameJob = [acresRow({ grower_id: 'aaaa' }), acresRow({ grower_id: 'bbbb' })];
    expect(groupAcres(sameJob, (r) => r.grower_id, (r) => r.grower_name).map((t) => t.label)).toEqual(['Grower One (job JOB-1) (AAAA)', 'Grower One (job JOB-1) (BBBB)']);
  });

  it('says so when a tank, an amount or a field is missing', () => {
    expect(tankProductsText(acresRow({ products: [] }))).toBe('No tank record');
    expect(tankProductsText(acresRow({ products: [
      { product_name: 'A', quantity: null, unit: null, customer_supplied: null }, { product_name: 'B', quantity: 1234.5, unit: 'gal', customer_supplied: true },
    ] }))).toBe('A amount not known, B 1,234.5 gal (customer supplied)');
    const mixed = { product_name: 'C', quantity: 10, unit: 'gal', customer_supplied: false, mixed_sources: true, customer_quantity: 6 };
    expect(tankProductsText(acresRow({ products: [mixed, { ...mixed, quantity: null, customer_quantity: null }] })))
      .toBe('C 10 gal (6 gal of it customer supplied), C amount not known (part customer supplied)');
    expect(fieldText(acresRow({ field_name: null, note: 'Moved the rig' }))).toBe('No field recorded · Moved the rig');
  });
});

describe('blend text', () => {
  it('names the source, each grower once, and work or its absence', () => {
    expect(blendAmountText(blendRow({ amount: 10.12345 }))).toBe('10.1235 gal');
    expect(blendSourceText(blendRow({ customer_supplied: true, sourced_from: '(customer)' }))).toBe('Customer supplied');
    expect(blendSourceText(blendRow({ sourced_from: 'Supply Co' }))).toBe('Supply Co');
    expect(blendGrowersText(blendRow({ jobs: [...blendRow().jobs, { job_number: 'JOB-2', grower_id: 'g1', grower_name: 'Grower One' }] }))).toBe('Grower One');
    expect(blendWorkText(blendRow())).toBe('North 10/05/2026, 40.00 ac');
    expect(blendWorkText(blendRow({ work: [] }))).toBe('No spraying logged');
    const shared = blendRow({ jobs: [...blendRow().jobs, { job_number: 'JOB-2', grower_id: 'g2', grower_name: 'Grower Two' }] });
    expect(blendWorkText({ ...shared, work: [...shared.work, { ...shared.work[0], job_number: 'JOB-2', acres: 10 }] }))
      .toBe('JOB-1 North 10/05/2026, 40.00 ac; JOB-2 North 10/05/2026, 10.00 ac');
  });
});
