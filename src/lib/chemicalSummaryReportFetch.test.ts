import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockIn, mockFetchReport } = vi.hoisted(() => ({ mockIn: vi.fn(), mockFetchReport: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: () => ({ select: () => ({ in: mockIn }) }) } }));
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
  mockIn.mockImplementation(async (_column: string, ids: string[]) => ({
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
    mockIn.mockResolvedValue({ data: [{ id: 'part', job_number: 'JOB-part', status, applied_acres: '15.00' }], error: null });
    const { jobs, excluded } = await fetchChemicalSummaryData(['part']);
    expect(jobs).toEqual([]);
    expect(excluded[0].reason).toBe('Not finished, no filed application yet. Complete the job to count it here');
  });

  it('sums nothing when the job statuses cannot be read', async () => {
    mockIn.mockResolvedValue({ data: null, error: new Error('offline') });
    const { jobs, excluded } = await fetchChemicalSummaryData(['completed']);
    expect(jobs).toEqual([]);
    expect(excluded).toHaveLength(1);
    expect(mockFetchReport).not.toHaveBeenCalled();
  });
});
