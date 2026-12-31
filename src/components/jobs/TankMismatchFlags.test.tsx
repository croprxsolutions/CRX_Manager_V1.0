import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const rpc = vi.fn();
const toast = vi.fn();
vi.mock('../../lib/db', () => ({
  supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) },
  assertRpcResult: (data: unknown) => data,
  sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

import TankMismatchFlags, { type TankFlag } from './TankMismatchFlags';

const flag = (over: Partial<TankFlag> = {}): TankFlag => ({
  load_id: 'L1', held_gallons: 100, carried_in_gallons: 0, leftover_gallons: 0, used_gallons: 100, sprayed_gallons: 115,
  percent_over: 15, unrated: false, state_hash: 'h1', confirmed_at: '2026-12-01T15:00:00Z', vehicle_id: 'v1',
  accepted: false, accepted_at: null, ...over,
});
const panel = (isAdmin: boolean, workVersion = 0) => (
  <TankMismatchFlags jobId="J1" actorId="u1" isAdmin={isAdmin} workVersion={workVersion}
    vehicles={[{ id: 'v1', vehicle_name: 'Sprayer 3' } as never]} />
);
const show = (isAdmin: boolean) => render(panel(isAdmin));

describe('TankMismatchFlags', () => {
  beforeEach(() => { rpc.mockReset(); toast.mockReset(); });

  it('lists a flag with its numbers; a non-admin sees no Accept button', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null });
    show(false);
    expect(await screen.findByText(/Sprayed 15% more than left the tank/)).toBeInTheDocument();
    expect(screen.getByText(/Sprayer 3/)).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith('get_field_job_tank_flags', { p_job_id: 'J1' });
    expect(screen.queryByRole('button', { name: /^Accept mismatch for / })).not.toBeInTheDocument();
  });

  it('reads the list again after a pass is saved, and holds Accept until the new numbers are in', async () => {
    let answer: (reply: unknown) => void = () => {};
    rpc.mockResolvedValueOnce({ data: [flag()], error: null }).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { rerender } = show(true);
    expect(await screen.findByRole('button', { name: /^Accept mismatch for / })).toBeEnabled();
    rerender(panel(true, 1));
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['get_field_job_tank_flags', 'get_field_job_tank_flags']);
    expect(screen.getByRole('button', { name: /^Accept mismatch for / })).toBeDisabled();
    answer({ data: [flag({ percent_over: 22, state_hash: 'h2' })], error: null });
    expect(await screen.findByText(/Sprayed 22% more/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Accept mismatch for / })).toBeEnabled();
  });

  it('an open acceptance closes when the list is read again', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null }).mockReturnValueOnce(new Promise(() => {}));
    const { rerender } = show(true);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept mismatch for / }));
    expect(await screen.findByRole('button', { name: 'Accept mismatch' })).toBeEnabled();
    rerender(panel(true, 1));
    await waitFor(() => expect(screen.queryByText('Accept this tank mismatch?')).not.toBeInTheDocument());
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['get_field_job_tank_flags', 'get_field_job_tank_flags']);
  });

  it('a list that could not load can be tried again', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_AUTH: Sign in again.' } }).mockResolvedValueOnce({ data: [flag()], error: null });
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Sprayed 15% more/)).toBeInTheDocument();
  });

  it('shows nothing when the job has no flags', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    const { container } = show(true);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing on a job that is not a batch job (the reader refuses those)', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.' } });
    const { container } = show(true);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('an admin accepts the exact state shown, with a retry key, after confirming, then reloads', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: [flag({ accepted: true, accepted_at: '2026-12-02T15:00:00Z' })], error: null });
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept mismatch for / }));
    expect(rpc).toHaveBeenCalledTimes(1); // asks first
    expect(screen.getByText(/^Sprayer 3 · mixed .*: used 100 gal, sprayed 115 gal\./)).toBeInTheDocument(); // names the tank
    await screen.findByText('Accept this tank mismatch?');
    fireEvent.click(screen.getByRole('button', { name: 'Accept mismatch' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
    expect(rpc.mock.calls[1][0]).toBe('accept_field_tank_mismatch');
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_job_id: 'J1', p_load_id: 'L1', p_state_hash: 'h1' });
    expect(rpc.mock.calls[1][1].p_idempotency_key).toEqual(expect.any(String));
    expect(toast).toHaveBeenCalledWith('success', 'Tank mismatch accepted.');
    expect(await screen.findByText(/^Accepted/)).toBeInTheDocument();
  });

  it('a retry after an unclear failure replays the same key; a success without success:true is not reported as accepted', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } })
      .mockResolvedValueOnce({ data: [flag()], error: null })
      .mockResolvedValueOnce({ data: { success: false }, error: null })
      .mockResolvedValueOnce({ data: [flag()], error: null });
    show(true);
    for (let round = 0; round < 2; round += 1) {
      fireEvent.click(await screen.findByRole('button', { name: /^Accept mismatch for / }));
      await screen.findByText('Accept this tank mismatch?');
      fireEvent.click(screen.getByRole('button', { name: 'Accept mismatch' }));
      await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3 + round * 2));
    }
    const keys = rpc.mock.calls.filter((c) => c[0] === 'accept_field_tank_mismatch').map((c) => c[1].p_idempotency_key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(toast).toHaveBeenCalledWith('error', 'The acceptance was not recorded. Reload the job and try again.');
  });

  it('a changed tank shows the database reason and reloads', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FIELD_TANK_STATE_CHANGED: This tank changed after you opened it.' } })
      .mockResolvedValueOnce({ data: [flag({ state_hash: 'h2' })], error: null });
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept mismatch for / }));
    await screen.findByText('Accept this tank mismatch?');
    fireEvent.click(screen.getByRole('button', { name: 'Accept mismatch' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This tank changed after you opened it.'));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
  });

  it('when the list cannot be read after an acceptance, the old rows go and it can be tried again', async () => {
    rpc.mockResolvedValueOnce({ data: [flag()], error: null }).mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_AUTH: Sign in again.' } }).mockResolvedValueOnce({ data: [flag({ accepted: true })], error: null });
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept mismatch for / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept mismatch' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again.');
    expect(screen.queryByRole('button', { name: /^Accept mismatch for / })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^Accepted/)).toBeInTheDocument();
  });

  it('says why the list could not load, in the database words', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_OFFICE_ONLY: Only the office can view tank flags.' } });
    show(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Tank flags could not load: Only the office can view tank flags.');
  });
});
