/** The Applied Info editor asks "This is Rep A's job. Go ahead anyway?" before it saves or removes an entry (Mason, 2026-12-25). */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OtherRepWarningContext, useOtherRepWarning } from '../../hooks/useOtherRepWarning';
import OtherRepNotice from './OtherRepNotice';
import AppliedRecordsManager from './AppliedRecordsManager';

const { read, rpc, remove, toast } = vi.hoisted(() => ({ read: vi.fn(), rpc: vi.fn(), remove: vi.fn(), toast: vi.fn() }));

vi.mock('../../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'rep-b', role: 'sales_rep' } }) }));
vi.mock('../../lib/weatherCapture', () => ({ fetchWeatherForDateTime: vi.fn() }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./GroundCrewsManager', () => ({ default: () => null }));
vi.mock('../../lib/db', () => ({
  assertRpcResult: (data: unknown) => data,
  checkMutationResult: vi.fn(),
  supabase: {
    rpc,
    from: (table: string) => {
      const rows = table === 'job_applied_records' ? [{ id: 'first', applicator_id: 'crew-1', application_date: '2026-12-01', notes: 'First pass', applied_acres: 10 }] : [];
      const reply = Promise.resolve({ data: rows, error: null });
      const query = { select: () => query, eq: () => query, order: () => query, delete: () => { remove(); return query; }, then: reply.then.bind(reply) };
      return query;
    },
  },
}));

function Page() {
  const warning = useOtherRepWarning(['job-1']);
  return (
    <OtherRepWarningContext value={warning}>
      <OtherRepNotice warning={warning} />
      <AppliedRecordsManager jobId="job-1" applicators={[]} vehicles={[]} jobVehicleId={null} jobFields={[]} totalAcres={40}
        fieldCentroid={null} canEdit performedBy={null} />
    </OtherRepWarningContext>
  );
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const question = () => screen.queryByText("This is Rep A's job. Go ahead anyway?");

describe("Applied Info on another rep's job", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    read.mockResolvedValue({ jobIds: ['job-1'], names: ['Rep A'] });
    rpc.mockResolvedValue({ data: { record_id: 'first' }, error: null });
    await act(async () => { render(<Page />); });
  });

  it('asks before an entry is saved; Go back sends nothing and keeps the form as typed', async () => {
    await press('Edit entry');
    fireEvent.change(screen.getByDisplayValue('First pass'), { target: { value: 'Typed by Rep B' } });
    await press('Save Entry');
    expect(question()).toBeVisible();
    await press('Go back');
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Typed by Rep B')).toBeVisible();
    await press('Save Entry');
    await press('Go ahead');
    await waitFor(() => expect(rpc).toHaveBeenCalledOnce());
    expect(rpc.mock.calls[0][1].p_record).toMatchObject({ id: 'first', notes: 'Typed by Rep B' });
  });

  it('asks before an entry is removed, once per visit', async () => {
    await press('Delete entry');
    await press('Remove');
    expect(question()).toBeVisible();
    expect(remove).not.toHaveBeenCalled();
    await press('Go ahead');
    await waitFor(() => expect(remove).toHaveBeenCalledOnce());
    await press('Edit entry');
    await press('Save Entry');
    await waitFor(() => expect(rpc).toHaveBeenCalledOnce());
    expect(question()).toBeNull();
  });

  it('Escape closes the question only, not the form under it', async () => {
    await press('Edit entry');
    await press('Save Entry');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(within(document.body).getByRole('button', { name: 'Save Entry' })).toBeVisible();
    expect(rpc).not.toHaveBeenCalled();
  });
});
