import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ reply: { data: [] as unknown[] | null, error: null as unknown }, from: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: db.from } }));

import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import { buildApplicatorSheetData, type BuildSheetInput, type FiledBatchPass, type RawSheetField, type RawSheetProduct } from './applicatorSheetData';
import { buildChemicalApplicationReportData } from './chemicalApplicationReportData';
import { farmPartOfSheet, readReportFarms, type ReportFarm } from './reportFarms';
import { sprayedFields } from './sprayRecordFigures';

const field = (field_id: string, acres: number, extra: Partial<RawSheetField> = {}): RawSheetField => ({
  field_id, field_name: `Field ${field_id}`, county: 'Adams', state: 'IN', acres, crop: `Crop ${field_id}`, pest: null, sort_order: Number(field_id), ...extra,
});
const product = (extra: Partial<RawSheetProduct> = {}): RawSheetProduct => ({
  product_name: 'Invented Herbicide', product_id: 'p1', rate_per_acre: 2, rate_unit: 'pt/ac', unit: 'pt', total_quantity: 200,
  product_form: 'liquid', rei_hours: 12, phi_days: 30, epa_registration: '987-654', ...extra,
});
const sheet = (extra: Partial<BuildSheetInput> = {}) => buildApplicatorSheetData({
  job_number: 'JOB-1',
  customers: [{ customer_name: 'Alder Farm', account_number: '1' }, { customer_name: 'Birch Farm', account_number: '2' }],
  billingSplits: [{ customerName: 'Birch Farm', acres: 25, percentOfJob: 25, phone: '555' }],
  scheduled_date: '2026-06-01', scheduled_time: null, applicator_name: 'Sam', vehicle_name: null, loader_comment: 'Gate at Birch',
  fields: [field('1', 60), field('2', 25), field('3', 15)], products: [product()], ...extra,
});
const farm = (name: string, ...ids: string[]): ReportFarm => ({ id: name, name, account_number: `${name}-acct`, fieldIds: new Set(ids) });
const alder = farm('Alder Farm', '1', '3');
const birch = farm('Birch Farm', '2');

const owner = (id: string, customer_id: string, farm_name: string | null) => ({ id, customer_id, customer: farm_name && { farm_name, account_number: `${customer_id}-acct` } });

beforeEach(() => {
  db.reply = { data: [], error: null };
  db.from.mockReset().mockImplementation(() => {
    const query = buildInMemoryQuery((db.reply.data ?? []) as never[]);
    const failed = Promise.resolve({ ...db.reply, count: null });
    if (db.reply.error) query.then = failed.then.bind(failed) as typeof query.then;
    return query;
  });
});

describe('readReportFarms', () => {
  it('lists each farm with its own fields, and only then calls the job shared', async () => {
    db.reply.data = [owner('3', 'a', 'Alder Farm'), owner('2', 'b', 'Birch Farm'), owner('1', 'a', 'Alder Farm')];
    expect(await readReportFarms(sheet())).toEqual({ shared: true, unnamed: false, farms: [
      { id: 'a', name: 'Alder Farm', account_number: 'a-acct', fieldIds: new Set(['1', '3']) },
      { id: 'b', name: 'Birch Farm', account_number: 'b-acct', fieldIds: new Set(['2']) },
    ] });
    db.reply.data = ['1', '2', '3'].map((id) => owner(id, 'a', 'Alder Farm'));
    expect((await readReportFarms(sheet())).shared).toBe(false);
  });

  it('still calls a job shared when this person may not read the other farm or its field', async () => {
    db.reply.data = [owner('1', 'a', 'Alder Farm'), owner('3', 'a', 'Alder Farm'), owner('2', 'b', null)];
    const alone = { shared: true, unnamed: true, farms: [{ name: 'Alder Farm' }] };
    expect(await readReportFarms(sheet())).toMatchObject(alone);
    db.reply.data.pop();
    expect(await readReportFarms(sheet())).toMatchObject(alone);
  });

  it('stops when no owner comes back at all, which the row rules give without an error', async () => {
    await expect(readReportFarms(sheet())).rejects.toThrow('Nothing was printed');
  });

  it('stops when the owners cannot be read, and reads nothing for a job of one field', async () => {
    db.reply = { data: null, error: new Error('offline') };
    await expect(readReportFarms(sheet())).rejects.toThrow('offline');
    db.from.mockClear();
    expect(await readReportFarms(sheet({ fields: [field('1', 60)] }))).toEqual({ shared: false, farms: [], unnamed: false });
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('farmPartOfSheet', () => {
  it('holds nothing of the other farm, and the parts add up to the job', () => {
    const parts = [alder, birch].map((one) => buildChemicalApplicationReportData(farmPartOfSheet(sheet(), one)));
    expect(parts[0]).toMatchObject({ customers: [{ customer_name: 'Alder Farm', account_number: 'Alder Farm-acct' }], total_acres: 75, crops_summary: 'Crop 1, Crop 3', oneFarmOfSeveral: true });
    expect(parts[0].fields.map((f) => [f.field_name, f.acres])).toEqual([['Field 1', 60], ['Field 3', 15]]);
    expect(parts.map((part) => [part.chemicals[0].total_applied_display, part.chemicals[0].gl_lb_display])).toEqual([['150 pt', '18.75 gal'], ['50 pt', '6.25 gal']]);
    expect(parts[0].chemicals[0]).toMatchObject({ rate_per_acre_display: '2 pt/ac', rei_display: '12 hr', phi_display: '30 d', epa_registration: '987-654' });
    expect(JSON.stringify(farmPartOfSheet(sheet(), alder))).not.toMatch(/Birch|Field 2|Crop 2/);
    expect(JSON.stringify(farmPartOfSheet(sheet(), birch))).not.toMatch(/Alder|Field 1|Field 3/);
  });

  it('works out a part from the rate too, and keeps the filed day and applicator', () => {
    const data = sheet({ products: [product({ total_quantity: null })], filedApplication: { date: '2026-06-03', time: '07:15', applicatorName: 'Kim' } });
    const report = buildChemicalApplicationReportData(farmPartOfSheet(data, birch));
    expect(report.chemicals[0].total_applied_display).toBe('50 pt');
    expect(report).toMatchObject({ application_date: '2026-06-03', scheduled_time: '07:15', applicator_name: 'Kim' });
  });

  it('shows no amount when nobody entered acres for a field, never the whole job\'s and never one from the rate', () => {
    for (const one of [alder, birch]) {
      const part = farmPartOfSheet(sheet({ fields: [field('1', 60), field('2', 0), field('3', 15)] }), one);
      expect(buildChemicalApplicationReportData(part).chemicals[0]).toMatchObject({ rate_per_acre_display: '2 pt/ac', total_applied_display: '—', gl_lb_display: '—' });
    }
  });

  it('shows no amount when the job lost a field since its record was filed: the totals still hold that field', () => {
    const data = { fields: [field('1', 60), field('3', 15)], products: [product({ total_quantity: 200 })] };
    expect(farmPartOfSheet(sheet({ ...data, filedAcres: 100 }), alder).products[0].total_applied).toBeNull();
    expect(farmPartOfSheet(sheet({ ...data, filedAcres: 75 }), alder).products[0].total_applied).toBe(200);
  });

  it('gives a field that was planned and not sprayed no part: the other farm got all of it', () => {
    const fields = sprayedFields({ fieldAcres: new Map([['1', 60], ['2', 0], ['3', 15]]), plannedAcres: 100, sprayedAcres: 75 },
      [field('1', 60), field('2', 25), field('3', 15)]);
    const data = sheet({ fields, products: [product({ total_quantity: 150 })] });
    expect(farmPartOfSheet(data, alder).products[0].total_applied).toBe(150);
    expect(farmPartOfSheet(data, birch).products[0].total_applied).toBe(0);
    // Nothing sprayed at all is a 0 too, as on the whole job's report.
    const none = sprayedFields({ fieldAcres: new Map([['1', 0], ['2', 0], ['3', 0]]), plannedAcres: 100, sprayedAcres: 0 }, [field('1', 60), field('2', 25), field('3', 15)]);
    expect(farmPartOfSheet(sheet({ fields: none, products: [product({ total_quantity: 0 })] }), alder).products[0].total_applied).toBe(0);
    // A field put on the job after the record was filed: nothing says it was not sprayed.
    const later = sprayedFields({ fieldAcres: new Map([['1', 60], ['3', 15], ['9', 0]]), plannedAcres: 75, sprayedAcres: 75 }, [field('1', 60), field('2', 25), field('3', 15)]);
    expect(farmPartOfSheet(sheet({ fields: later, filedAcres: 75 }), birch).products[0].total_applied).toBeNull();
    // Without planned acres, the 0 on file says only that nobody entered them.
    const blank = sprayedFields({ fieldAcres: new Map([['1', 60], ['2', 0], ['3', 15]]), plannedAcres: 75, sprayedAcres: 75 },
      [field('1', 60), field('2', 0), field('3', 15)]);
    expect(farmPartOfSheet(sheet({ fields: blank }), alder).products[0].total_applied).toBeNull();
  });

  it('adds up a field-work job from the farm\'s own filed passes, not by acres', () => {
    const line = (quantity: number, rate: number) => ({ productId: 'p1', name: 'Invented Herbicide', registration: '987-654', quantity, unit: 'pt', rate, rateUnit: 'pt/ac', source: 'crx' as const, vendor: null });
    const pass = (fieldId: string, acres: number, products: FiledBatchPass['products']): FiledBatchPass => ({ recordNumber: `AR-${fieldId}`, fieldId, fieldName: `Field ${fieldId}`, acres, date: '2026-06-03', time: null, applicatorName: 'Kim', products });
    const filedPasses = [pass('1', 60, [line(60, 1), line(60, 1)]), pass('2', 25, [line(25, 1)]), pass('3', 15, [line(30, 2)])];
    const data = sheet({ filedPasses, products: [product({ total_quantity: 175 })] });
    const part = farmPartOfSheet(data, alder);
    expect(part.filedPasses?.map((p) => p.fieldName)).toEqual(['Field 1', 'Field 3']);
    // Two sources on one pass are one full dose, as on the whole job's report.
    expect(part.products.map((p) => [p.total_applied, p.rate_per_acre, p.epa_registration])).toEqual([[150, 2, '987-654']]);
    expect(farmPartOfSheet(data, birch).products.map((p) => [p.total_applied, p.rate_per_acre])).toEqual([[25, 1]]);
  });
});
