import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: mockFrom } }));

import { fieldsAsFiled, filedDayOfFields, readFiledSprayDay, readFiledSprayDays, readSprayedFigures, sprayedFields, sprayedProducts, sprayedQuantity } from './sprayRecordFigures';
import { buildApplicatorSheetData, type BuildSheetInput } from './applicatorSheetData';
import { buildChemicalSummaryReportData } from './chemicalSummaryReportData';

const answer = (rows: unknown[], appliedAcres = 80, endedUnsprayed: string | null = null, status = 'completed',
  corrections: { closed_at: string | null }[] = []) => mockFrom.mockImplementation((table: string) => {
  if (table === 'application_records') return {
    select: () => ({ eq: () => ({ eq: () => ({ order: () => ({
      range: async () => ({ data: rows, error: null, count: rows.length }),
    }) }) }) }),
  };
  return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
    data: { stock_path: 'batch', status, applied_acres: appliedAcres, field_ended_unsprayed_at: endedUnsprayed, field_job_corrections: corrections }, error: null,
  }) }) }) };
});
const SPRAYED = {
  id: 'ar-1', created_at: '2026-06-26T15:00:00Z', sprayed_revision: 1, planned_acres: '100', job_applied_record_id: null,
  application_record_fields: [{ field_id: 'f1', acres: '80.00' }],
};

beforeEach(() => { vi.clearAllMocks(); });

describe('sprayedQuantity', () => {
  const on = (plannedAcres: number, sprayedAcres: number) => ({ fieldAcres: new Map(), plannedAcres, sprayedAcres });
  it('MONEY: rounds a tie as the database does, not as binary numbers fall', () => {
    // 0.0003 x 0.5 / 3 is exactly 0.00005, which billing records as 0.0001.
    expect(sprayedQuantity(on(3, 0.5), 0.0003)).toBe(0.0001);
    expect(sprayedQuantity(on(75, 60), 18.75)).toBe(15);
    expect(sprayedQuantity(on(3, 1), 10)).toBe(3.3333);
    expect(sprayedQuantity(on(0.3, 0.1 + 0.2), 7)).toBe(7);
    expect(sprayedQuantity(on(75, 0), 18.75)).toBe(0);
  });
});

describe('the day a job was sprayed', () => {
  const PLANNED = '2026-06-01';
  /** Answers the completion-record read, then the read of the passes. */
  const filedDays = (completion: { data: unknown; error?: unknown }, passes: { data: unknown; error?: unknown } = { data: [] }) => {
    mockFrom.mockImplementation(() => {
      let answered = completion;
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'is', 'order', 'limit']) chain[method] = () => chain;
      chain.not = () => { answered = passes; return chain; };
      const reply = async () => ({ error: null, count: Array.isArray(answered.data) ? answered.data.length : null, ...answered });
      chain.maybeSingle = reply;
      chain.range = reply;
      return chain;
    });
  };
  const pass = (id: string, date: string, field_id: string | null, acres: number | string) =>
    ({ id, application_date: date, application_record_fields: [{ field_id, acres }] });

  it('is the filed day for an ordinary job, for every field, without reading passes', async () => {
    filedDays({ data: { application_date: '2026-06-03' } }, { data: null, error: { message: 'must not be read' } });
    const filed = await readFiledSprayDays('job-1');
    expect(filed.day).toBe('2026-06-03');
    expect(filedDayOfFields(filed, ['f1'])).toBe('2026-06-03');
  });

  it('gives an ordinary job its filed acres, and leaves off a field filed at 0', async () => {
    filedDays({ data: { application_date: '2026-06-03', application_record_fields: [{ field_id: 'f1', acres: '30' }, { field_id: 'f2', acres: 0 }] } });
    const filed = await readFiledSprayDays('job-1');
    expect(fieldsAsFiled(filed, [{ field_id: 'f1', acres: 80 }, { field_id: 'f2', acres: 40 }])).toEqual([{ field_id: 'f1', acres: 30 }]);
  });

  it('leaves the fields as they are when the record does not say the acres', async () => {
    const fields = [{ field_id: 'f1', acres: 80 }];
    filedDays({ data: { application_date: '2026-06-03', application_record_fields: [] } });
    expect(fieldsAsFiled(await readFiledSprayDays('job-1'), fields)).toEqual(fields);
    filedDays({ data: null }, { data: [pass('a', '2026-06-05', 'f1', 10)] });
    expect(fieldsAsFiled(await readFiledSprayDays('job-1'), fields)).toEqual(fields);
  });

  it('is the last day with acres for a field-work job, and each field has its own last day', async () => {
    filedDays({ data: null }, { data: [
      pass('a', '2026-06-05', 'f2', '10.5'), pass('b', '2026-06-03', 'f1', 20), pass('c', '2026-06-04', 'f1', 5), pass('d', '2026-06-09', 'f1', 0),
    ] });
    const filed = await readFiledSprayDays('job-1');
    expect(filed.day).toBe('2026-06-05');
    expect(filedDayOfFields(filed, ['f1'])).toBe('2026-06-04');
    expect(filedDayOfFields(filed, ['f1', 'f2'])).toBe('2026-06-05');
    expect(filedDayOfFields(filed, ['unknown'])).toBe('2026-06-05');
  });

  it('still counts a pass whose field was deleted', async () => {
    filedDays({ data: null }, { data: [pass('a', '2026-06-03', 'f1', 20), pass('b', '2026-06-04', null, 5)] });
    expect(await readFiledSprayDay('job-1')).toBe('2026-06-04');
  });

  it('is unknown with nothing filed, so the caller keeps its own fallback', async () => {
    filedDays({ data: null });
    const filed = await readFiledSprayDays('job-1');
    expect(filedDayOfFields(filed, ['f1']) ?? PLANNED).toBe(PLANNED);
  });

  it('fails when either read fails', async () => {
    filedDays({ data: null, error: { message: 'down' } });
    await expect(readFiledSprayDay('job-1')).rejects.toMatchObject({ message: 'down' });
    filedDays({ data: null }, { data: null, error: { message: 'down' } });
    await expect(readFiledSprayDay('job-1')).rejects.toMatchObject({ message: 'down' });
  });
});

describe('readSprayedFigures', () => {
  it('reads the sprayed acres and scales each line as billing does, numbers given as text included', async () => {
    answer([SPRAYED]);
    const figures = (await readSprayedFigures('job-1'))!;
    expect(figures.fieldAcres.get('f1')).toBe(80);
    // Scaled from the plan, so a job saved again after completion (new line ids) still prints 160, not 200.
    expect(sprayedQuantity(figures, 200)).toBe(160);
    expect(sprayedQuantity(figures, 1)).toBe(0.8);
    expect(sprayedQuantity(figures, null)).toBeNull();
    expect(sprayedQuantity(null, 200)).toBe(200);
  });

  it('rounds to 4 places like _job_sprayed_qty, and keeps the plan when nothing was cut', async () => {
    answer([{ ...SPRAYED, planned_acres: '3', application_record_fields: [{ field_id: 'f1', acres: '2' }] }]);
    expect(sprayedQuantity((await readSprayedFigures('job-1'))!, 1)).toBe(0.6667);
    answer([{ ...SPRAYED, planned_acres: '80' }]);
    expect(sprayedQuantity((await readSprayedFigures('job-1'))!, 200)).toBe(200);
  });

  it('refuses a crew print of a finished job whose record it cannot see, never printing the plan', async () => {
    answer([]);
    await expect(readSprayedFigures('job-1', { office: false, finished: true })).rejects.toThrow(/not available to you/);
    answer([], 0, null, 'scheduled');
    await expect(readSprayedFigures('job-1')).resolves.toBeNull();
  });

  const filed = (id: string, acres: number, quantity: number, rate: number, unit = 'Gal') => ({
    ...SPRAYED, id, job_applied_record_id: id,
    record_number: id, application_date: '2026-12-10', application_time: '07:30:00', applicator_name: 'Filed Applicator',
    job_applied_record: { job_applied_record_fields: [{ field_id: 'f1', extra_field: false }] },
    application_record_fields: [{ field_id: 'f1', acres }],
    product_data: [{ product_id: 'p1', product_name: 'Herbicide', unit, rate_unit: `${unit}/ac`,
      quantity, rate_per_acre: rate, epa_registration: '123-4' }],
  });

  it('adds batch passes by matching unit and rate, and preserves recorded rates and EPA number', async () => {
    answer([filed('a', 10, 5, 0.5), filed('b', 20, 10, 0.5), filed('c', 40, 40, 1), filed('d', 10, 10, 1, 'Lb')]);
    const figures = await readSprayedFigures('job-1', { office: false, finished: true });
    expect(figures?.fieldAcres.get('f1')).toBe(80);
    expect(sprayedProducts(figures, [])).toMatchObject([
      { total_quantity: 15, unit: 'Gal', rate_per_acre: 0.5, epa_registration: '123-4' },
      { total_quantity: 40, unit: 'Gal', rate_per_acre: 1 },
      { total_quantity: 10, unit: 'Lb', rate_per_acre: 1 },
    ]);
  });

  it('keeps the saved crop when the same field has both an extra pass and a planned pass', async () => {
    const extra = {
      ...filed('extra', 30, 15, 0.5),
      job_applied_record: { job_applied_record_fields: [{ field_id: 'f1', extra_field: true }] },
    };
    const fields = [{ field_id: 'f1', field_name: 'North', acres: 80, crop: 'Wheat',
      county: null, state: null, pest: null, sort_order: 0 }];

    answer([extra], 30);
    expect(sprayedFields(await readSprayedFigures('batch'), fields)).toMatchObject([{ acres: 30, crop: null }]);

    answer([extra, filed('planned', 50, 25, 0.5)]);
    expect(sprayedFields(await readSprayedFigures('batch'), fields)).toMatchObject([{ acres: 80, crop: 'Wheat' }]);
  });

  it('refuses every print while a Field 2.5 correction is open on the job', async () => {
    answer([filed('a', 80, 5, 0.0625)]);
    await expect(readSprayedFigures('batch')).resolves.toBeTruthy();
    // The mark comes on the records themselves, whichever of them carries it.
    answer([filed('a', 40, 5, 0.125), { ...filed('b', 40, 5, 0.125), being_corrected: true }]);
    await expect(readSprayedFigures('batch')).rejects.toThrow(/correction is open/);
    await expect(readSprayedFigures('batch', { office: false, finished: true })).rejects.toThrow(/correction is open/);
  });

  it('reads a job with no filed record together with its corrections, so an emptied job is not "ended unsprayed" mid-correction', async () => {
    answer([], 0, '2026-12-10T12:00:00Z', 'completed', [{ closed_at: '2026-12-11T12:00:00Z' }, { closed_at: null }]);
    await expect(readSprayedFigures('batch')).rejects.toThrow(/correction is open/);
    answer([], 0, '2026-12-10T12:00:00Z', 'completed', [{ closed_at: '2026-12-11T12:00:00Z' }]);
    await expect(readSprayedFigures('batch')).resolves.toMatchObject({ sprayedAcres: 0 });
  });

  it('reads a Field 2.5 mixed line as CRX stock and customer-supplied parts, never all CRX', async () => {
    const pass = filed('a', 80, 5, 0.0625);
    const [line] = pass.product_data;
    answer([{ ...pass, product_data: [
      { ...line, quantity: 10, rate_per_acre: 0.125, customer_supplied: false, mixed_sources: true, crx_quantity: 4, customer_quantity: 6 },
    ] }]);
    const figures = await readSprayedFigures('batch');
    expect(figures?.batch?.passes[0].products).toMatchObject([
      { source: 'mixed', quantity: 10, split: { crx: 4, customer: 6 } },
    ]);
    answer([{ ...pass, product_data: [{ ...line, customer_supplied: false, mixed_sources: true }] }]);
    await expect(readSprayedFigures('batch')).rejects.toThrow();
  });

  it('preserves each filed source and combines matching products in the cross-job summary', async () => {
    const pass = filed('a', 80, 5, 0.0625);
    const [line] = pass.product_data;
    answer([{ ...pass, product_data: [
      { ...line, quantity: 2, rate_per_acre: 0.025, customer_supplied: true },
      { ...line, quantity: 3, rate_per_acre: 0.0375, customer_supplied: false },
    ] }]);
    const figures = await readSprayedFigures('batch');
    expect(figures?.batch?.passes[0].products).toMatchObject([
      { source: 'customer', quantity: 2, rate: 0.025 },
      { source: 'crx', quantity: 3, rate: 0.0375 },
    ]);
    const products = sprayedProducts(figures, []);
    const plan: BuildSheetInput = { job_number: 'JOB', customers: [], scheduled_date: '2026-12-10', scheduled_time: null,
      applicator_name: null, vehicle_name: null, loader_comment: null, fields: [], products };
    const batch = buildApplicatorSheetData({ ...plan, filedPasses: figures?.batch?.passes });
    const ordinary = buildApplicatorSheetData({ ...plan, products: [{ ...products[0], total_quantity: 10 }] });
    const replacement = buildApplicatorSheetData({ ...plan, filedPasses: [], products: [
      { ...products[0], total_quantity: 2, epa_registration: '123-5' },
    ] });
    const summary = buildChemicalSummaryReportData([
      { job_id: 'ordinary', data: ordinary }, { job_id: 'batch', data: batch }, { job_id: 'replacement', data: replacement },
    ]);
    expect(summary.rows.map(({ product_name, total_quantity, job_count }) => [product_name, total_quantity, job_count])).toEqual([
      ['Herbicide (123-4)', 15, 2], ['Herbicide (123-5)', 2, 1],
    ]);
  });

  it('refuses a batch print when crew can see only their own part of the job', async () => {
    answer([filed('a', 60, 30, 0.5)], 80);
    await expect(readSprayedFigures('job-1', { office: false, finished: true })).rejects.toThrow(/incomplete or unavailable/);
  });

  it('prints zero for a batch explicitly ended unsprayed and refuses missing filed passes otherwise', async () => {
    answer([], 0, '2026-12-10T17:00:00Z');
    await expect(readSprayedFigures('job-1')).resolves.toMatchObject({ sprayedAcres: 0, batch: { products: [] } });
    answer([], 80);
    await expect(readSprayedFigures('job-1', { finished: true })).rejects.toThrow(/incomplete or unavailable/);
  });

  it('a crew print of a job finished before KI-185 (a record with no sprayed figures) prints the plan', async () => {
    answer([{ ...SPRAYED, sprayed_revision: null }]);
    await expect(readSprayedFigures('job-1', { office: false, finished: true })).resolves.toBeNull();
  });
});
