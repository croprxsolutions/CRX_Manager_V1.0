// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRead, mockFetchReport, server } = vi.hoisted(() => ({
  mockRead: vi.fn(), mockFetchReport: vi.fn(), server: { maxIds: 200, rowCap: 1000 },
}));
// Like the real server: a too-long id list is refused and a page is cut at the row cap.
vi.mock('./db', () => ({
  supabase: { from: () => ({ select: () => ({ in: (_column: string, ids: string[]) => {
    let from = 0;
    let size = Infinity;
    const query = {
      order: () => query,
      range: (first: number, last: number) => { from = first; size = last - first + 1; return query; },
      then: (resolve: (result: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve().then(() => {
        if (ids.length > server.maxIds) return { data: null, error: { message: 'URI too long' }, count: null };
        const { data, error } = mockRead(ids);
        return { data: data?.slice(from, from + Math.min(size, server.rowCap)) ?? null, error, count: data?.length ?? null };
      }).then(resolve, reject),
    };
    return query;
  } }) }) },
}));
vi.mock('./chemicalApplicationReportFetch', () => ({ fetchChemicalApplicationReportData: mockFetchReport }));

import { fetchChemicalSummaryData } from './chemicalSummaryReportFetch';
import { buildChemicalSummaryReportData, chemicalSummaryCsvRows } from './chemicalSummaryReportData';
import { buildApplicatorSheetData } from './applicatorSheetData';

const QUANTITY: Record<string, number> = { scheduled: 200, in_progress: 90, cancelled: 50, completed: 64, invoiced: 10 };
const report = (id: string) => buildApplicatorSheetData({
  job_number: `JOB-${id}`, customers: [{ customer_name: 'Acme', account_number: 'A1' }],
  scheduled_date: '2026-06-25', scheduled_time: null, applicator_name: null, vehicle_name: null,
  fields: [], loader_comment: null,
  products: [{ product_name: 'Test Blend', unit: 'gal', total_quantity: QUANTITY[id], product_form: 'liquid',
    rate_per_acre: null, rate_unit: null, rei_hours: null, phi_days: null, epa_registration: null }],
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(server, { maxIds: 200, rowCap: 1000 });
  mockRead.mockImplementation((ids: string[]) => ({
    data: ids.filter((id) => id in QUANTITY).map((id) => ({ id, job_number: `JOB-${id}`, status: id, applied_acres: 0 })), error: null,
  }));
  mockFetchReport.mockImplementation(async (id: string) => report(id));
});

describe('fetchChemicalSummaryData', () => {
  it('totals 64 gal, not 264, for a finished job selected with a 200 gal plan', async () => {
    const { jobs, excluded } = await fetchChemicalSummaryData(['scheduled', 'completed']);
    const summary = buildChemicalSummaryReportData(jobs, excluded);
    expect(chemicalSummaryCsvRows(summary).map((row) => [row.unit, row.total_quantity, row.gl_lb_equiv])).toEqual([
      ['gal', '64', '64 gal'],
      ['', '', ''],
      ['JOB-scheduled', '', expect.stringMatching(/^Scheduled, not applied yet/)],
    ]);
    // The caller stamps included_jobs Printed, so the plan is never stamped.
    expect(summary.included_jobs.map((job) => job.job_id)).toEqual(['completed']);
    expect(summary.excluded_jobs).toEqual([
      { job_id: 'scheduled', job_number: 'JOB-scheduled', reason: expect.stringMatching(/^Scheduled, not applied yet\..*Projected Use Report/) },
    ]);
  });

  it('sums only completed and invoiced jobs and names every other job as excluded', async () => {
    const { jobs, excluded } = await fetchChemicalSummaryData([...Object.keys(QUANTITY), 'gone']);
    expect(jobs.map((job) => job.job_id)).toEqual(['completed', 'invoiced']);
    expect(excluded.map((job) => [job.job_id, job.reason])).toEqual([
      ['scheduled', expect.stringMatching(/^Scheduled, not applied yet/)],
      ['in_progress', expect.stringMatching(/^Not finished, no filed application yet/)],
      ['cancelled', 'Cancelled job, not counted as applied'],
      ['gone', 'Job no longer exists'],
    ]);
  });

  it.each(['in_progress', 'scheduled'])('does not call a partly sprayed %s job planned', async (status) => {
    mockRead.mockReturnValue({ data: [{ id: 'part', job_number: 'JOB-part', status, applied_acres: '15.00' }], error: null });
    const { jobs, excluded } = await fetchChemicalSummaryData(['part']);
    expect(jobs).toEqual([]);
    expect(excluded[0].reason).toBe('Not finished, no filed application yet. Complete the job to count it here');
  });

  it('sums nothing when the job statuses cannot be read', async () => {
    mockRead.mockReturnValue({ data: null, error: new Error('offline') });
    const { jobs, excluded } = await fetchChemicalSummaryData(['completed']);
    expect(jobs).toEqual([]);
    expect(excluded).toHaveLength(1);
    expect(mockFetchReport).not.toHaveBeenCalled();
  });

  it.each([
    ['reopened', { data: [{ id: 'completed', job_number: 'JOB-completed', status: 'scheduled', applied_acres: 0 }], error: null }, /^Status changed while/],
    ['unreadable', { data: null, error: new Error('offline') }, /./],
  ])('leaves out a job whose status is %s after its quantities load', async (_name, second, reason) => {
    mockFetchReport.mockImplementation(async (id: string) => { mockRead.mockReturnValue(second); return report(id); });
    const { jobs, excluded } = await fetchChemicalSummaryData(['completed']);
    expect(jobs).toEqual([]);
    expect(excluded).toEqual([{ job_id: 'completed', job_number: 'JOB-completed', reason: expect.stringMatching(reason) }]);
  });

  describe('with 1,250 finished jobs selected', () => {
    const ids = Array.from({ length: 1250 }, (_, i) => `job-${String(i).padStart(4, '0')}`);
    const finished = (selected: string[]) => ({
      data: selected.map((id) => ({ id, job_number: id, status: 'completed', applied_acres: 40 })), error: null,
    });
    beforeEach(() => {
      mockRead.mockImplementation(finished);
      mockFetchReport.mockImplementation(async () => report('completed'));
    });

    it.each([
      ['the server refuses a long id list', { maxIds: 200, rowCap: 1000 }],
      ['the server cuts a long answer short', { maxIds: Infinity, rowCap: 1000 }],
      ['one chunk of ids needs more than one page', { maxIds: 200, rowCap: 120 }],
    ])('totals every job when %s', async (_name, limits) => {
      Object.assign(server, limits);
      const { jobs, excluded } = await fetchChemicalSummaryData(ids);
      expect(excluded).toEqual([]);
      expect(jobs.map((job) => job.job_id)).toEqual(ids);
    });

    it('sums nothing when a later part of the statuses cannot be read', async () => {
      mockRead.mockImplementation((selected: string[]) => (
        selected.includes(ids[1249]) ? { data: null, error: new Error('offline') } : finished(selected)));
      const { jobs, excluded } = await fetchChemicalSummaryData(ids);
      expect(jobs).toEqual([]);
      expect(excluded).toHaveLength(1250);
      expect(excluded.some((job) => job.reason === 'Job no longer exists')).toBe(false);
      expect(mockFetchReport).not.toHaveBeenCalled();
    });
  });
});
