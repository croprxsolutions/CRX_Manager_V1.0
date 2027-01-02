import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Jobs from './Jobs';

const { toast, stamp, generate, choose } = vi.hoisted(() => ({ toast: vi.fn(), stamp: vi.fn(), generate: vi.fn(), choose: vi.fn() }));

vi.mock('../contexts/AuthContext', () => {
  const auth = { role: 'applicator', profile: { id: 'user-1', role: 'applicator' } };
  return { useAuth: () => auth };
});
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../lib/printStamp', () => ({ stampJobPrinted: stamp }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/chemicalApplicationReportPdf', () => ({ generateChemicalApplicationReportPdf: generate }));
vi.mock('../hooks/useReportFarmChoice', () => ({ useReportFarmChoice: () => ({ choose, dialog: <p>The farm question</p> }) }));
vi.mock('../lib/chemicalApplicationReportFetch', () => ({
  fetchChemicalApplicationReportData: vi.fn(async () => ({ job_number: 'JOB-001', products: [{}], fields: [{}] })),
  fetchApplicatorSheetData: vi.fn(),
}));
vi.mock('../lib/loaderWorksheetFetch', () => ({ fetchLoaderWorksheetData: vi.fn(async () => [{}]) }));
vi.mock('../lib/loaderWorksheetPdf', () => ({ generateLoaderWorksheetPdf: vi.fn(), generateLoaderWorksheetBatchPdf: vi.fn() }));
vi.mock('../lib/db', () => {
  const job = {
    id: 'job-1', job_number: 'JOB-001', status: 'completed', job_date: '2026-07-11', total_acres: 40, remaining_acres: 0,
    customer: { farm_name: 'Acme Acres', account_number: '1001', phone: null }, vehicle: null,
    job_fields: [{ crop: 'Corn', field: { field_name: 'North 40', crop_type: 'Corn', county: null, state: null } }],
    job_tag_assignments: [], batch: null, job_location_dispatches: [],
    applicator_id: null, created_by: null, updated_by: null, last_printed_by: null,
  };
  const chain = (table: string) => {
    const value: Record<string, unknown> = {};
    for (const method of ['select', 'is', 'eq', 'in', 'gte', 'lte', 'ilike', 'or', 'order', 'limit', 'range']) value[method] = () => value;
    value.maybeSingle = () => Promise.resolve({ data: null, error: null });
    value.then = (resolve: (result: unknown) => unknown) => {
      const data = table === 'jobs_crew' ? [job] : [];
      return resolve({ data, error: null, count: data.length });
    };
    return value;
  };
  return {
    supabase: { from: chain, rpc: vi.fn().mockResolvedValue({ data: [], error: null }) },
    checkMutationResult: vi.fn(),
    assertRpcResult: <T,>(data: T) => data,
  };
});

const RETRY = { name: 'Mark job JOB-001 as Printed' };

async function printReport() {
  render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Print chemical application report for job JOB-001' }))[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  choose.mockImplementation(async (sheet: unknown) => sheet);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
});

describe('Chemical Application Report whose Printed update fails', () => {
  it('confirms the download, shows the failed update, and retries only the update', async () => {
    stamp.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    await printReport();

    const retry = await screen.findByRole('button', RETRY);
    expect(toast).toHaveBeenCalledWith('warning', expect.stringMatching(/^Downloaded, but job JOB-001 could not be marked Printed/));
    expect(toast).not.toHaveBeenCalledWith('success', expect.anything());

    // A retry that fails keeps the notice.
    fireEvent.click(retry);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('still not marked Printed')));
    await waitFor(() => expect(screen.getByRole('button', RETRY)).toBeEnabled());

    fireEvent.click(screen.getByRole('button', RETRY));
    await waitFor(() => expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument());
    expect(stamp).toHaveBeenCalledTimes(3);
    // Every attempt reuses the first key, so a lost reply cannot overwrite a later print.
    const key = stamp.mock.calls[0][1];
    expect(key).toEqual(expect.any(String));
    expect(stamp.mock.calls).toEqual([['job-1', key], ['job-1', key], ['job-1', key]]);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('clears the notice when a later print marks the job Printed', async () => {
    stamp.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    await printReport();
    await screen.findByRole('button', RETRY);
    fireEvent.click(screen.getAllByRole('button', { name: 'Print loader worksheet for job JOB-001' })[0]);
    await waitFor(() => expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument());
    expect(stamp).toHaveBeenCalledTimes(2);
  });

  it('shows no notice when another print stamped the job before the failure arrived', async () => {
    let fail: (reason: Error) => void = () => {};
    stamp.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; })).mockResolvedValue(undefined);
    await printReport();
    await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getAllByRole('button', { name: 'Print loader worksheet for job JOB-001' })[0]);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Loader worksheet generated'));
    fail(new Error('timeout'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Chemical application report generated'));
    expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument();
  });

  it('shows no new notice when a retry stamped the job before a second failure arrived', async () => {
    let fail: (reason: Error) => void = () => {};
    stamp.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
      .mockResolvedValue(undefined);
    await printReport();
    const retry = await screen.findByRole('button', RETRY);
    fireEvent.click(screen.getAllByRole('button', { name: 'Print chemical application report for job JOB-001' })[0]);
    await waitFor(() => expect(stamp).toHaveBeenCalledTimes(2));
    fireEvent.click(retry);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Job JOB-001 marked Printed'));
    fail(new Error('timeout'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Chemical application report generated'));
    expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument();
  });

  it('says so when a loader worksheet could not be marked, and retries only the mark (#4329)', async () => {
    stamp.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Print loader worksheet for job JOB-001' }))[0]);
    const retry = await screen.findByRole('button', RETRY);
    expect(screen.getByText(/The loader worksheet for job JOB-001 downloaded/)).toBeInTheDocument();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('job JOB-001 could not be marked Printed')));
    expect(toast).not.toHaveBeenCalledWith('success', expect.anything());
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument());
    expect(stamp.mock.calls[1]).toEqual(stamp.mock.calls[0]);
  });

  it('prints the farm that was picked, and neither prints nor marks the job when the question was closed', async () => {
    stamp.mockResolvedValue(undefined);
    choose.mockResolvedValueOnce(null);
    await printReport();
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(1));
    expect(screen.getByText('The farm question')).toBeInTheDocument();
    const button = screen.getAllByRole('button', { name: 'Print chemical application report for job JOB-001' })[0];
    await waitFor(() => expect(button).toBeEnabled());
    expect(generate).not.toHaveBeenCalled();
    expect(stamp).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    const part = { job_number: 'JOB-001', oneFarmOfSeveral: true };
    choose.mockResolvedValueOnce(part);
    fireEvent.click(button);
    await waitFor(() => expect(generate).toHaveBeenCalledWith(part));
  });

  it('shows only the success message when the update works', async () => {
    stamp.mockResolvedValue(undefined);
    await printReport();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Chemical application report generated'));
    expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument();
  });
});
