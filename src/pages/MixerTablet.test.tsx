import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MixableJob, RecipeLine } from '../components/field-app/mixerTabletApi';

const api = vi.hoisted(() => ({
  loadMixableJobs: vi.fn(), loadRecipe: vi.fn(), loadFieldLoad: vi.fn(), confirmLoad: vi.fn(), correctLoad: vi.fn(), loadJobLoads: vi.fn(),
  loadRigCarryIn: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ profile: { id: 'u1' } }));
vi.mock('../components/field-app/mixerTabletApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadMixableJobs: api.loadMixableJobs,
  loadRecipe: api.loadRecipe,
  loadFieldLoad: api.loadFieldLoad,
  confirmLoad: api.confirmLoad,
  correctLoad: api.correctLoad,
  loadJobLoads: api.loadJobLoads,
  loadRigCarryIn: async (rig: string) => (await api.loadRigCarryIn(rig)) ?? { reason: 'NO_EARLIER_LOAD', gallons: 0, leftover_is_current: null, products: [] },
  loadRigs: async () => [{ id: 'r1', name: 'Rig 1' }, { id: 'r2', name: 'Rig 2' }],
  loadWarehouses: async () => [{ id: 'w-main', name: 'Main Warehouse' }],
  loadProducts: async () => [],
  loadMixerNames: async () => ['Sam'],
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

import MixerTablet from './MixerTablet';

const job = (id: string, acres: number): MixableJob => ({
  job_id: id, job_number: id.toUpperCase(), customer_name: 'Acme', field_names: ['North'], rig_id: null, rig_name: null,
  planned_acres: 80, acres_sprayed_to_date: 0, acres_left: acres, latest_mix: [], rig_last_load: null, carried_leftover_gallons: null,
});
const line = (jobId: string): RecipeLine => ({
  id: `line-${jobId}`, job_id: jobId, product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 1, rate_unit: 'gal/ac', unit: 'gal',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null,
});

async function pickAndMix(ids: string[]) {
  render(<MemoryRouter><MixerTablet /></MemoryRouter>);
  for (const id of ids) fireEvent.click(await screen.findByLabelText(`Mix for ${id.toUpperCase()}`));
  fireEvent.click(screen.getByRole('button', { name: /mix a load/i }));
}

describe('MixerTablet start of a tank', () => {
  it('a closed job ends the wait even when another job never answers (Luna MED)', async () => {
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40), job('j-2', 40)]);
    api.loadRecipe.mockImplementation(([id]: string[]) => (id === 'j-1' ? new Promise(() => {}) : Promise.reject(new Error('JOB_NOT_MIXABLE: closed'))));
    await pickAndMix(['j-1', 'j-2']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.any(String)));
  });

  describe('what a rig carries in', () => {
    const onRig = (id: string, rig: string) => ({ ...job(id, 40), rig_id: rig });
    const carriedIn = 'Already in this rig: 60 gal carried in from its last load.';
    const left = { r1: 0, r2: 0 };
    beforeEach(() => {
      Object.assign(left, { r1: 0, r2: 0 });
      api.loadRigCarryIn.mockImplementation(async (rig: keyof typeof left) => (left[rig]
        ? { reason: 'CARRIED', gallons: left[rig], leftover_is_current: true, products: [{ product_name: 'Dicamba', customer_supplied: false, amount: 1.5, unit: 'Gal' }] }
        : { reason: 'NOTHING_CARRIED', gallons: 0, leftover_is_current: null, products: [] }));
    });

    it('is as it is when the rig is picked, not when the list was read, also for a rig with no open job at all', async () => {
      api.loadMixableJobs.mockResolvedValue([onRig('j-1', 'r1')]);
      api.loadRecipe.mockResolvedValue([line('j-1')]);
      await pickAndMix(['j-1']);
      await screen.findByText("No carry-in is recorded from this rig's last load.");
      expect(screen.queryByText(carriedIn)).toBeNull();
      // The applicator records 60 gallons left in Rig 2 while the form is on screen.
      left.r2 = 60;
      fireEvent.click(screen.getByRole('button', { name: 'Rig 1 Rig' }));
      fireEvent.click(await screen.findByRole('option', { name: 'Rig 2' }));
      expect(await screen.findByText(carriedIn)).toBeVisible();
      expect(screen.getByText('Dicamba:', { exact: false })).toHaveTextContent('Dicamba: 1.5 Gal');
    });

    it('is brought up to date on an open form when the jobs are read again', async () => {
      const button = await openTank();
      await screen.findByText("No carry-in is recorded from this rig's last load.");
      expect(screen.queryByText(carriedIn)).toBeNull();
      left.r1 = 60;
      api.loadMixableJobs.mockResolvedValue([onRig('j-1', 'r1')]);
      api.loadRecipe.mockRejectedValueOnce(new Error('network'));
      api.loadFieldLoad.mockRejectedValue(new Error('FIELD_LOAD_NOT_FOUND'));
      const id = localStorage.getItem('crx-mixer-unsettled-load:u1');
      fireEvent.click(button);
      expect(await screen.findByText(carriedIn)).toBeVisible();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(api.confirmLoad).not.toHaveBeenCalled();
      expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
      expect(localStorage.getItem('crx-mixer-unsettled-load:u1')).toBe(id);
    });

    it.each([
      ['fails', () => Promise.reject(new Error('network'))],
      ['never answers', () => new Promise<never>(() => {})],
    ])('is read again when the job list is read again and that read %s: the old gallons never stay', async (_how, listRead) => {
      left.r1 = 60;
      const button = await openTank();
      expect(await screen.findByText(carriedIn)).toBeVisible();
      left.r1 = 0; // Another tablet took them.
      api.loadMixableJobs.mockImplementation(listRead);
      api.loadRecipe.mockRejectedValueOnce(new Error('network'));
      api.loadFieldLoad.mockRejectedValue(new Error('FIELD_LOAD_NOT_FOUND'));
      fireEvent.click(button);
      expect(await screen.findByText("No carry-in is recorded from this rig's last load.")).toBeVisible();
      expect(screen.queryByText(carriedIn)).toBeNull();
    });

    it('a rig Confirm refuses as not in use is cleared, also when nothing can be read after it, and what was typed stays', async () => {
      const button = await openTank();
      api.confirmLoad.mockRejectedValue(Object.assign(new Error('FIELD_LOAD_RIG_INVALID: select an active rig'), { code: 'P0001' }));
      api.loadMixableJobs.mockRejectedValue(new Error('network'));
      api.loadRigCarryIn.mockRejectedValue(new Error('network'));
      api.loadFieldLoad.mockRejectedValue(Object.assign(new Error('FIELD_LOAD_NOT_FOUND'), { code: 'P0001' }));
      fireEvent.click(button);
      expect(await screen.findByText('The rig you picked is no longer in use. Pick the rig this tank is on.')).toBeVisible();
      expect(toast).toHaveBeenCalledWith('error', 'Pick an active rig. Nothing was saved.');
      expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
    });

    it('the job list sends the mixer to the form for the current figure', async () => {
      api.loadMixableJobs.mockResolvedValue([{ ...onRig('j-1', 'r1'), carried_leftover_gallons: 60 }]);
      render(<MemoryRouter><MixerTablet /></MemoryRouter>);
      expect(await screen.findByText(/60 gal carried on the rig \(the tank form shows the current figure\)/)).toBeVisible();
    });

    it('unticks a job that closed, even when the rest of the refresh fails', async () => {
      api.loadMixableJobs.mockResolvedValueOnce([job('j-1', 40), job('j-2', 40)]);
      api.loadMixableJobs.mockResolvedValueOnce([job('j-1', 40)]);
      api.loadMixableJobs.mockRejectedValue(new Error('network'));
      await pickAndMix(['j-1', 'j-2']);
      expect(await screen.findByRole('button', { name: 'Mix a load for 1 job' })).toBeVisible();
    });
  });

  describe('where the page is scrolled', () => {
    const tank = {
      load_id: '33333333-3333-4333-8333-333333333333', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-29T12:00:00Z',
      finished_gallons: 60, water_gallons: 20, carried_in_gallons: 0, leftover_gallons: null, leftover_disposition: null, current_revision_id: 'rev-1',
      requires_review: false, review_flags: [], jobs: [{ job_id: 'j-1', job_number: 'J-1', customer_name: 'Acme', field_names: ['North'] }],
      revisions: [], carried_in_mix: [],
    };
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    /** What was on screen each time the page went to its top. */
    let toTop: string[] = [];
    beforeEach(() => {
      toTop = [];
      Element.prototype.scrollIntoView = function scrolled(this: Element) { if (this.id === 'main-content') toTop.push(this.textContent ?? ''); };
      api.loadMixableJobs.mockResolvedValue([{ ...job('j-1', 40), rig_id: 'r1', rig_last_load: tank as unknown as MixableJob['rig_last_load'] }]);
      api.loadRecipe.mockResolvedValue([line('j-1')]);
      api.loadFieldLoad.mockImplementation(async (id: string) => {
        if (id === tank.load_id) return tank;
        throw Object.assign(new Error('FIELD_LOAD_NOT_FOUND'), { code: 'P0001' });
      });
      render(<MemoryRouter><main id="main-content"><MixerTablet /></main></MemoryRouter>);
    });
    afterEach(() => {
      if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('a form opens at the top once; a rig pick, a carry-in read, a refused Confirm, a refresh and the way back leave it alone', async () => {
      fireEvent.click(await screen.findByLabelText('Mix for J-1'));
      expect(toTop).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: /mix a load/i }));
      fireEvent.change(await screen.findByLabelText(/Gallons mixed now/), { target: { value: '60' } });
      expect(toTop).toEqual([expect.stringContaining('Gallons mixed now')]);

      fireEvent.click(screen.getByRole('button', { name: 'Rig 1 Rig' }));
      fireEvent.click(await screen.findByRole('option', { name: 'Rig 2' }));
      await waitFor(() => expect(api.loadRigCarryIn).toHaveBeenLastCalledWith('r2'));
      expect(await screen.findByText('No earlier load is recorded for this rig. Check the tank before filling.')).toBeVisible();
      fireEvent.change(screen.getByLabelText('Water gallons'), { target: { value: '20' } });
      fireEvent.change(screen.getByLabelText('Tank amount'), { target: { value: '40' } });
      // Refused, and the job list is read again after it.
      api.confirmLoad.mockRejectedValue(Object.assign(new Error('FIELD_LOAD_RIG_INVALID: select an active rig'), { code: 'P0001' }));
      const reads = api.loadMixableJobs.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Confirm load' }));
      expect(await screen.findByText('The rig you picked is no longer in use. Pick the rig this tank is on.')).toBeVisible();
      await waitFor(() => expect(api.loadMixableJobs.mock.calls.length).toBeGreaterThan(reads));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Back to jobs' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Back to jobs' }));
      expect(await screen.findByLabelText('Mix for J-1')).toBeVisible();
      expect(toTop).toHaveLength(1);
    });

    it('a saved tank opens at the top each time, and the way back leaves the page alone', async () => {
      for (const times of [1, 2]) {
        fireEvent.click(await screen.findByRole('button', { name: 'Latest load' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Back to jobs' }));
        expect(await screen.findByLabelText('Mix for J-1')).toBeVisible();
        expect(toTop).toEqual(Array(times).fill(expect.stringContaining('Back to jobs')));
      }
    });
  });

  const storageKey = 'crx-mixer-unsettled-load:u1';
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';

  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  afterEach(() => {
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else Reflect.deleteProperty(navigator, 'locks');
    vi.restoreAllMocks();
  });

  it('keeps a newer reference when an older lookup finishes late', async () => {
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    localStorage.setItem(storageKey, first);
    api.loadFieldLoad.mockImplementation(async () => {
      localStorage.setItem(storageKey, second);
      throw new Error('FIELD_LOAD_ALREADY_INVOICED');
    });
    await pickAndMix(['j-1']);
    await screen.findByRole('dialog');
    expect(localStorage.getItem(storageKey)).toBe(second);
  });

  it('refuses to open a tank without cross-tab coordination', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    await pickAndMix(['j-1']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/browser/i)));
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  async function openTank() {
    api.loadMixableJobs.mockResolvedValue([{ ...job('j-1', 40), rig_id: 'r1' }]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    await pickAndMix(['j-1']);
    fireEvent.change(await screen.findByLabelText(/Gallons mixed now/), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Water gallons'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Tank amount'), { target: { value: '40' } });
    return screen.getByRole('button', { name: 'Confirm load' });
  }

  it('shows the recorded load and keeps different entries when another tab saved first', async () => {
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    expect(id).toBeTruthy();
    localStorage.setItem(storageKey, second);
    api.loadFieldLoad.mockResolvedValue({
      load_id: id, jobs: [{ job_number: 'OTHER' }], finished_gallons: 32, revisions: [],
    });
    fireEvent.click(button);
    expect(await screen.findByRole('dialog')).toHaveTextContent('OTHER');
    expect(api.loadFieldLoad).toHaveBeenCalledWith(id);
    expect(api.confirmLoad).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(second);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
    // The draft names its own tank, and Confirm brings the saved load back.
    expect(screen.getByText(/^Tank [0-9A-F]{6} for J-1/)).toBeVisible();
    fireEvent.click(button);
    expect(await screen.findByRole('dialog')).toHaveTextContent('OTHER');
    expect(api.confirmLoad).not.toHaveBeenCalled();
  });

  it('keeps the same retry key on connection loss and clears only the matching ID on success', async () => {
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    api.confirmLoad.mockRejectedValueOnce(new Error('network')).mockResolvedValue({
      load_id: id, jobs: [], revisions: [], review_flags: [], carried_in_mix: [],
    });
    fireEvent.click(button);
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledOnce());
    expect(localStorage.getItem(storageKey)).toBe(id);
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
    fireEvent.click(button);
    await waitFor(() => expect(localStorage.getItem(storageKey)).toBeNull());
    expect(api.confirmLoad.mock.calls.map(([, key]) => key)).toEqual([`mixer-tank:${id}`, `mixer-tank:${id}`]);
  });

  /** A refusal as the database sends it: with its code. */
  const refused = (message: string) => Object.assign(new Error(message), { code: 'P0001' });
  it('a confirmation refused after a lost reply shows the tank that did save, never "nothing was saved"', async () => {
    toast.mockClear();
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    api.confirmLoad.mockReset();
    api.confirmLoad.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(refused('FIELD_LOAD_JOB_NOT_OPEN_BATCH: every job must be open'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been confirmed/)));
    api.loadFieldLoad.mockResolvedValue({ load_id: id, jobs: [{ job_number: 'J-1' }], finished_gallons: 60, revisions: [] });
    fireEvent.click(button);
    expect(await screen.findByRole('dialog')).toHaveTextContent('J-1');
    expect(toast).not.toHaveBeenCalledWith('error', expect.stringMatching(/Nothing was saved/));
  });

  it('a confirmation refused after a lost reply says it is not known when the tank cannot be read', async () => {
    toast.mockClear();
    const button = await openTank();
    api.confirmLoad.mockReset();
    api.confirmLoad.mockRejectedValueOnce({ message: 'Gateway Timeout' }).mockRejectedValueOnce(refused('FIELD_LOAD_RIG_INVALID: select an active rig'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been confirmed/)));
    api.loadFieldLoad.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Pick an active rig. It is not known whether an earlier try was saved. Check the saved loads before trying again.'));
  });

  it('a confirmation refused after a lost reply says it is not known, also when the tank is not there yet (Sol MED 4)', async () => {
    toast.mockClear();
    const button = await openTank();
    api.confirmLoad.mockReset();
    api.confirmLoad.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(refused('FIELD_LOAD_RIG_INVALID: select an active rig'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been confirmed/)));
    api.loadFieldLoad.mockRejectedValue(refused('FIELD_LOAD_NOT_FOUND'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Pick an active rig. It is not known whether an earlier try was saved. Check the saved loads before trying again.'));
  });

  it('a correction without an answer may have been saved; tapping again sends the same request with the same key', async () => {
    const load = {
      load_id: first, vehicle_id: 'r1', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-01T12:00:00Z', finished_gallons: 100, water_gallons: 80,
      carried_in_gallons: 0, leftover_gallons: 0, leftover_disposition: 'ran_dry', review_flags: [], carried_in_mix: [], current_revision_id: 'rev1',
      jobs: [{ job_id: 'j-1', job_number: 'J-1', customer_name: 'Acme', field_names: ['North'] }],
      revisions: [{ revision_id: 'rev1', kind: 'confirm', inputs: [{ input_id: 'in-1', product_id: 'p-1', product_name: 'Herbicide', amount: 40, unit: 'gal', stock_amount: 40, stock_unit: 'gal',
        warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, job_id: 'j-1', job_chemical_id: 'line-j-1', substitute_for: null }] }],
    };
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    api.loadFieldLoad.mockResolvedValue(load);
    api.correctLoad.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ ...load, current_revision_id: 'rev2' });
    render(<MemoryRouter initialEntries={[`/mixer?load=${first}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
    fireEvent.change(screen.getByLabelText('Reason for the correction'), { target: { value: 'scale ticket' } });
    const save = () => screen.getByRole('button', { name: 'Save correction' });
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/^The correction may not have been saved\. Tap Save correction again/)));
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', expect.stringMatching(/^Load corrected/)));
    expect(api.correctLoad).toHaveBeenCalledTimes(2);
    expect(api.correctLoad.mock.calls[1]).toEqual(api.correctLoad.mock.calls[0]);
  });

  it('stops confirmation if storage becomes unwritable while the form is open', async () => {
    const button = await openTank();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/storage/)));
    expect(api.confirmLoad).not.toHaveBeenCalled();
  });

  it('leaves another login alone and refuses to overwrite a change during plan loading', async () => {
    const other = 'crx-mixer-unsettled-load:u2';
    localStorage.setItem(other, first);
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockImplementation(async () => {
      localStorage.setItem(storageKey, second);
      return [line('j-1')];
    });
    await pickAndMix(['j-1']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/another tab/i)));
    expect(localStorage.getItem(storageKey)).toBe(second);
    expect(localStorage.getItem(other)).toBe(first);
  });

  it('preserves an unresolved reference on an unknown server refusal', async () => {
    localStorage.setItem(storageKey, first);
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadFieldLoad.mockRejectedValue(new Error('FIELD_LOAD_UNAVAILABLE'));
    await pickAndMix(['j-1']);
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(localStorage.getItem(storageKey)).toBe(first);
    expect(api.loadRecipe).not.toHaveBeenCalled();
  });

  it('refuses to confirm when the pending tank changed and no saved load exists (#4278)', async () => {
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    localStorage.setItem(storageKey, second);
    api.loadFieldLoad.mockRejectedValue(new Error('FIELD_LOAD_NOT_FOUND'));
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/pending tank changed/i)));
    expect(api.loadFieldLoad).toHaveBeenCalledWith(id);
    expect(api.confirmLoad).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(second);
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
  });

  it('recovers the saved receipt after a conflicting retry without replacing typed amounts', async () => {
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    api.confirmLoad.mockRejectedValue(Object.assign(new Error('IDEMPOTENCY_INTENT_MISMATCH'), { code: 'P0001' }));
    api.loadFieldLoad.mockResolvedValue({
      load_id: id, jobs: [{ job_number: 'ORIGINAL' }], finished_gallons: 32, revisions: [],
    });
    fireEvent.click(button);
    expect(await screen.findByRole('dialog')).toHaveTextContent('ORIGINAL');
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
  });

  it('refuses a competing confirmation under the same login without queuing a later save', async () => {
    const button = await openTank();
    const request = vi.fn((_name: string, _options: unknown, run: (lock: null) => Promise<void>) => run(null));
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/still running/i)));
    expect(request).toHaveBeenCalledWith(storageKey, { ifAvailable: true }, expect.any(Function));
    expect(api.confirmLoad).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
  });

  it.each(['damaged', 'unreadable'])('blocks a %s pending reference without replacing it', async (problem) => {
    localStorage.setItem(storageKey, problem === 'damaged' ? 'not-a-uuid' : first);
    const write = vi.spyOn(Storage.prototype, 'setItem');
    if (problem === 'unreadable') {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    }
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    await pickAndMix(['j-1']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/storage/)));
    expect(api.loadFieldLoad).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('shows the saved receipt after Back to jobs even if the other tab already cleared the ID', async () => {
    await openTank();
    const id = localStorage.getItem(storageKey);
    fireEvent.click(screen.getByRole('button', { name: 'Back to jobs' }));
    localStorage.removeItem(storageKey);
    api.loadFieldLoad.mockResolvedValue({
      load_id: id, jobs: [], revisions: [], review_flags: [], carried_in_mix: [],
    });
    fireEvent.click(screen.getByRole('button', { name: /mix a load/i }));
    expect(await screen.findByText(/Mark the tank/)).toBeVisible();
    expect(api.loadFieldLoad).toHaveBeenCalledWith(id);
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(api.confirmLoad).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to jobs' }));
    expect(screen.getByLabelText('Mix for J-1')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('Mix for J-1'));
    fireEvent.click(screen.getByRole('button', { name: /mix a load/i }));
    await screen.findByLabelText(/Gallons mixed now/);
    expect(localStorage.getItem(storageKey)).not.toBe(id);
  });

  it.each(['FIELD_LOAD_ALREADY_INVOICED', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE'])(
    'retires the matching reference on %s without opening a new form',
    async (message) => {
      localStorage.setItem(storageKey, first);
      api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
      api.loadFieldLoad.mockRejectedValue(new Error(message));
      await pickAndMix(['j-1']);
      expect(await screen.findByRole('dialog')).toHaveTextContent(/already saved but cannot be opened/);
      expect(localStorage.getItem(storageKey)).toBeNull();
      expect(api.loadRecipe).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'I checked this load' }));
      fireEvent.click(screen.getByLabelText('Mix for J-1'));
      fireEvent.click(screen.getByRole('button', { name: /mix a load/i }));
      await waitFor(() => expect(api.loadRecipe).toHaveBeenCalled());
    },
  );

  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_key: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
    } });
    localStorage.clear();
    sessionStorage.clear();
    toast.mockReset();
    Object.values(api).forEach((fn) => fn.mockReset());
  });

  it('uses the acres read when the tank starts, not the list from earlier (mr-a)', async () => {
    api.loadMixableJobs.mockResolvedValueOnce([job('j-1', 40)]).mockResolvedValue([job('j-1', 25)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    await pickAndMix(['j-1']);
    expect(await screen.findByText(/Plan: 1 gal\/ac × 25 ac = 25 gal/)).toBeTruthy();
  });

  it('stops when a ticked job has closed since the list loaded (mr-a)', async () => {
    api.loadMixableJobs.mockResolvedValueOnce([job('j-1', 40)]).mockResolvedValue([]);
    await pickAndMix(['j-1']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/no longer open to mix/)));
    expect(api.loadRecipe).not.toHaveBeenCalled();
  });

  it('names a closed job even when another job\'s read failed first (mr-g)', async () => {
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40), job('j-2', 40)]);
    api.loadRecipe.mockImplementation(async ([id]: string[]) => {
      if (id === 'j-1') throw new Error('timeout');
      throw new Error('JOB_NOT_MIXABLE: This job is not an open batch job.');
    });
    await pickAndMix(['j-1', 'j-2']);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.any(String)));
    // The closed answer wins, so the list is refreshed (a third read of the list after the mount and the start read).
    await waitFor(() => expect(api.loadMixableJobs.mock.calls.length).toBeGreaterThanOrEqual(3));
  });
});

describe('MixerTablet correction save', () => {
  const loadId = '33333333-3333-4333-8333-333333333333';
  const input = {
    input_id: 'in-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 1, rate_unit: 'gal/ac', amount: 10, unit: 'gal', source_label: null,
    customer_supplied: false, warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'j-1', originating_job_chemical_id: 'line-j-1',
  };
  const saved = (revision: string, inputs: object[]) => ({
    load_id: loadId, vehicle_id: 'r1', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-05T10:00:00Z', finished_gallons: 60,
    water_gallons: 20, carried_in_gallons: 0, leftover_gallons: null, leftover_disposition: null, current_revision_id: revision, requires_review: false,
    review_flags: [], carried_in_mix: [], jobs: [{ job_id: 'j-1', job_number: 'J-1', customer_name: 'Acme', field_names: ['North'] }],
    revisions: [{ revision_id: revision, revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs }],
  });
  /** The tank after a correction of r-1 by this login or another. */
  const correctedBy = (who: string, reason: string, inputs: object[]) => ({ ...saved('r-2', inputs),
    revisions: [...saved('r-1', [input]).revisions, { revision_id: 'r-2', revision_number: 2, corrects_revision_id: 'r-1', performed_by: who, kind: 'correct', reason, created_at: '', inputs }] });

  /** A refusal as the database sends it: with its code. */
  const refusal = (message: string) => Object.assign(new Error(message), { code: 'P0001' });
  const UNCERTAIN = /may not have been saved\. Tap Save correction again; it will not be counted twice/;

  it.each([
    ['refused', refusal('FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse'), /Pick an active warehouse/],
    ['lost', new TypeError('Failed to fetch'), UNCERTAIN],
    ['timed-out', { message: 'Gateway Timeout' }, UNCERTAIN],
  ])('keeps the added product and sends the same retry key after a %s save', async (_name, error, said) => {
    toast.mockClear();
    api.correctLoad.mockReset();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1'), { ...line('j-1'), id: 'line-2', product_id: 'p-2', product_name: 'Adjuvant' }]);
    api.loadFieldLoad.mockResolvedValue(saved('r-1', [input]));
    api.correctLoad.mockRejectedValueOnce(error);
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
    fireEvent.click(await screen.findByRole('button', { name: /Adjuvant .*· J-1/ }));
    fireEvent.change(screen.getAllByLabelText('Tank amount')[1], { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Reason for the correction'), { target: { value: 'Left one off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(said)));
    expect(screen.getAllByLabelText('Tank amount')[1]).toHaveValue('4');
    expect(screen.getByLabelText('Reason for the correction')).toHaveValue('Left one off');

    const after = saved('r-2', [input, { ...input, input_id: 'in-2', product_id: 'p-2', product_name: 'Adjuvant', amount: 4, originating_job_chemical_id: 'line-2' }]);
    api.correctLoad.mockResolvedValue(after);
    api.loadFieldLoad.mockResolvedValue(after);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save correction' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Load corrected. Stock was adjusted to match.'));
    expect(api.correctLoad).toHaveBeenCalledTimes(2);
    expect(api.correctLoad.mock.calls[1]).toEqual(api.correctLoad.mock.calls[0]);
    expect(api.correctLoad.mock.calls[0][3].map((i: { saved_input_id: unknown }) => i.saved_input_id)).toEqual(['in-1', null]);
    expect(await screen.findByText(/^4 gal · Main Warehouse/)).toBeVisible();
  });

  const adjuvant = { ...input, input_id: 'in-2', product_id: 'p-2', product_name: 'Adjuvant', amount: 4, originating_job_chemical_id: 'line-2' };
  /** Corrects 10 to `amount`; the reply is lost, or is the error given. */
  async function loseReply(amount: string, error: Error = new TypeError('Failed to fetch'), said = UNCERTAIN) {
    toast.mockClear();
    api.correctLoad.mockReset();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    api.loadFieldLoad.mockResolvedValue(saved('r-1', [input]));
    api.correctLoad.mockRejectedValueOnce(error);
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
    await submit(amount);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(said)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel correction' })).toBeEnabled());
  }
  async function submit(amount: string) {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save correction' })).toBeEnabled());
    fireEvent.change(screen.getAllByLabelText('Tank amount')[0], { target: { value: amount } });
    fireEvent.change(screen.getByLabelText('Reason for the correction'), { target: { value: `Really ${amount}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
  }

  // One rule for every correction that may or may not be on the tank (2026-12-25): the tank is read again and
  // shown with what was typed beside it. The tablet never says what became of an earlier try.
  const STALE = refusal('This load has changed since you opened it. Refresh and try again.');
  const nine = { ...input, input_id: 'in-9', amount: 9 };
  const twelve = correctedBy('u2', 'Other', [{ ...nine, amount: 12 }]);
  const press = async (name: string) => {
    await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name }));
  };
  /** What was typed, once the tablet has finished reading the tank. */
  const beside = async () => {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dismiss' })).toBeEnabled());
    return within(screen.getByRole('region', { name: 'What you typed' }));
  };
  const noForm = () => expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
  /** What an earlier try came to is never claimed, in a message or on the page. */
  function claimsNothing() {
    const said = [...toast.mock.calls.map(([, words]) => String(words)), document.body.textContent].join(' ');
    expect(said.replaceAll('The correction may not have been saved. Tap Save correction again; it will not be counted twice.', '')).not.toMatch(/(was|were) (not )?saved|not known|may still go through/i);
  }
  async function firstRefused(error: Error, now: object | Error) {
    toast.mockClear();
    api.correctLoad.mockReset();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    api.loadFieldLoad.mockReset().mockResolvedValueOnce(saved('r-1', [input]));
    if (now instanceof Error) api.loadFieldLoad.mockRejectedValue(now); else api.loadFieldLoad.mockResolvedValue(now);
    api.correctLoad.mockRejectedValueOnce(error);
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
    await submit('9');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledOnce());
  }

  it.each([
    ['this login, the same rows and reason', correctedBy('u1', 'Really 9', [nine])], ['this login, other rows', correctedBy('u1', 'Really 9', [{ ...nine, amount: 12 }])],
    ['someone else', twelve],
  ])('a first save refused as out of date shows the tank now with what was typed beside it, whoever came first: %s (Sol MED 4)', async (_who, now) => {
    await firstRefused(STALE, now);
    expect((await beside()).getByText('This tank may have changed. Check it against what you typed, and correct it again if something is missing.')).toBeVisible();
    expect((await beside()).getByText(/^Herbicide .*· 9 gal · /)).toBeVisible();
    expect((await beside()).getByText('Reason: Really 9')).toBeVisible();
    expect(screen.queryByText(/^10 gal · Main Warehouse/)).toBeNull();
    noForm();
    claimsNothing();
  });

  it.each([
    ['out of date', STALE], ['its key was used', refusal('IDEMPOTENCY_INTENT_MISMATCH')], ['the warehouse closed', refusal('FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse')],
  ])('a newer draft refused after a lost reply is kept beside the tank as it is now: %s', async (_why, error) => {
    await loseReply('9');
    api.correctLoad.mockRejectedValueOnce(error);
    api.loadFieldLoad.mockResolvedValue(correctedBy('u1', 'Really 9', [nine]));
    await submit('8');
    expect((await beside()).getByText(/^Herbicide .*· 8 gal · /)).toBeVisible();
    expect(await screen.findByText(/^9 gal · Main Warehouse/)).toBeVisible();
    noForm();
    claimsNothing();
  });

  it('keeps the draft when the tank cannot be read after a refused retry, and when it is read later (Sol MED 2)', async () => {
    await loseReply('9');
    api.correctLoad.mockRejectedValueOnce(refusal('FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse'));
    api.loadFieldLoad.mockRejectedValue(new TypeError('Failed to fetch'));
    await submit('8');
    expect((await beside()).getByText(/^Herbicide .*· 8 gal · /)).toBeVisible();
    expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Pick an active warehouse.* It could not be read again just now, so it is shown as it was\./));
    noForm();
    api.loadFieldLoad.mockResolvedValue(correctedBy('u1', 'Really 9', [nine]));
    await press('Correct load');
    expect(await screen.findByText(/^9 gal · Main Warehouse/)).toBeVisible();
    expect((await beside()).getByText(/^Herbicide .*· 8 gal · /)).toBeVisible();
    noForm();
    claimsNothing();
  });

  it('a tank known to be out of date is not corrected until a newer one is read, however often it is tried (Sol MED 1)', async () => {
    await firstRefused(STALE, new TypeError('Failed to fetch'));
    await press('Correct load');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Could not read this tank again/)));
    noForm();
    api.loadFieldLoad.mockResolvedValue(saved('r-1', [input]));
    await press('Correct load');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This tank has changed, but the change could not be read yet. Try again.'));
    noForm();
    api.loadFieldLoad.mockResolvedValue(twelve);
    await press('Correct load');
    expect(await screen.findByText(/^12 gal · Main Warehouse/)).toBeVisible();
    await press('Correct load');
    api.correctLoad.mockResolvedValue(saved('r-3', [nine]));
    expect((await beside()).getByText(/^Herbicide .*· 9 gal · /)).toBeVisible();
    await submit('9');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(api.correctLoad.mock.calls[1][1]).toBe('r-2');
    // A saved correction puts away what was typed.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'What you typed' })).toBeNull());
  });

  it('what was typed stays through Cancel, Back and opening the tank again, until it is dismissed', async () => {
    await firstRefused(STALE, twelve);
    await beside();
    await press('Correct load');
    await press('Cancel correction');
    expect((await beside()).getByText(/^Herbicide .*· 9 gal · /)).toBeVisible();
    await press('Back to jobs');
    api.loadJobLoads.mockResolvedValue([{ load_id: loadId, confirmed_at: '2026-12-05T10:00:00Z' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'All loads' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Tank 333333' }));
    fireEvent.click((await beside()).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: 'What you typed' })).toBeNull();
  });

  it('cancelling after a lost reply shows the tank just read with what was typed, and the next correction starts from it with a new key', async () => {
    await loseReply('9');
    api.loadFieldLoad.mockResolvedValue(saved('r-2', [{ ...input, amount: 9 }, adjuvant]));
    await press('Cancel correction');
    expect(await screen.findByText(/^9 gal · Main Warehouse/)).toBeVisible();
    expect((await beside()).getByText(/^Herbicide .*· 9 gal · /)).toBeVisible();
    claimsNothing();
    api.correctLoad.mockResolvedValue(saved('r-3', [{ ...input, amount: 8 }, adjuvant]));
    await press('Correct load');
    await submit('8');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(api.correctLoad.mock.calls[1][1]).toBe('r-2');
    expect(api.correctLoad.mock.calls[1][4]).not.toBe(api.correctLoad.mock.calls[0][4]);
  });

  it('cancelling after a lost reply shows the tank just read, even when only its leftover changed (Sol r2 MED 11)', async () => {
    await loseReply('9');
    expect(screen.getByText(/not recorded yet/)).toBeInTheDocument();
    api.loadFieldLoad.mockResolvedValue({ ...saved('r-1', [input]), leftover_disposition: 'to_tote', leftover_gallons: 5 });
    await press('Cancel correction');
    expect(await screen.findByText(/To tote, 5 gal|, 5 gal/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save leftover' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Correct load' })).toBeVisible();
  });

  it('a tank that reads the same after a lost reply is read again before a correction, which keeps the key, so a late save and a new one cannot both count', async () => {
    await loseReply('9');
    await press('Cancel correction');
    await beside();
    const reads = api.loadFieldLoad.mock.calls.length;
    await press('Correct load');
    await submit('8');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(api.loadFieldLoad.mock.calls.length).toBeGreaterThan(reads);
    expect(api.correctLoad.mock.calls[1][4]).toBe(api.correctLoad.mock.calls[0][4]);
  });

  it('an untouched form that is cancelled adds nothing to what was kept', async () => {
    await loseReply('9');
    await press('Cancel correction');
    await press('Correct load');
    await press('Cancel correction');
    expect((await beside()).getAllByText(/^Reason: /)).toHaveLength(1);
  });

  it('the words of a refusal without a database code are not one: the form stays, to try again (Sol MED 6)', async () => {
    await firstRefused(new Error('IDEMPOTENCY_INTENT_MISMATCH'), twelve);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(UNCERTAIN)));
    expect(screen.getByRole('button', { name: 'Save correction' })).toBeEnabled();
    expect(screen.getAllByLabelText('Tank amount')[0]).toHaveValue('9');
    expect(screen.queryByRole('region', { name: 'What you typed' })).toBeNull();
  });

  it('a tank read after the mixer has left it does not come back on screen (Sol MED 5)', async () => {
    toast.mockClear();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadFieldLoad.mockReset().mockResolvedValueOnce(saved('r-1', [{ ...input, input_id: undefined }]));
    let answer: (load: object) => void = () => {};
    api.loadFieldLoad.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    const correct = await screen.findByRole('button', { name: 'Correct load' });
    const back = screen.getByRole('button', { name: 'Back to jobs' });
    // Both taps land before the screen is drawn again.
    act(() => { correct.click(); back.click(); });
    expect(await screen.findByLabelText('Mix for J-1')).toBeVisible();
    await act(async () => { answer(twelve); });
    expect(screen.getByLabelText('Mix for J-1')).toBeVisible();
    expect(screen.queryByText(/Mark the tank/)).toBeNull();
  });

  const leftIn = (tank: object) => ({ ...tank, leftover_disposition: 'dumped', leftover_gallons: 5 });
  it.each([
    ['of an earlier revision is not used', twelve, saved('r-1', [input]), /^12 gal/, /not recorded yet/],
    ['of the same revision, asked for earlier, is not used', leftIn(twelve), twelve, /^12 gal/, /5 gal/],
    ['of a later revision, asked for earlier, is not used', saved('r-1', [input]), twelve, /^10 gal/, /not recorded yet/],
  ])('a late read %s over the tank on screen (Luna MED)', async (_name, newer, late, amount, leftover) => {
    api.loadMixableJobs.mockResolvedValue([{ ...job('j-1', 40), rig_last_load: { load_id: loadId } }]);
    api.loadFieldLoad.mockReset().mockResolvedValueOnce(saved('r-1', [{ ...input, input_id: undefined }]));
    const answers: ((load: object) => void)[] = [];
    api.loadFieldLoad.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    const correct = await screen.findByRole('button', { name: 'Correct load' });
    const back = screen.getByRole('button', { name: 'Back to jobs' });
    // Every tap lands before the screen is drawn again: the tank is read twice, and left.
    act(() => { correct.click(); correct.click(); back.click(); });
    await screen.findByLabelText('Mix for J-1');
    await act(async () => { answers[0](saved('r-1', [input])); });
    await press('Latest load');
    await act(async () => { answers[2](newer); });
    expect(await screen.findByText(/Mark the tank/)).toBeVisible();
    await act(async () => { answers[1](late); });
    expect(screen.getByText(amount)).toBeVisible();
    expect(screen.getByText(/^Leftover:/)).toHaveTextContent(leftover);
  });

  it('cancelling after a plain refusal closes at once, even offline: nothing was saved', async () => {
    await loseReply('9', refusal('FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse'), /Pick an active warehouse/);
    api.loadFieldLoad.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }));
    expect(await screen.findByRole('button', { name: 'Correct load' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'What you typed' })).toBeNull();
  });

  // Sol r4 MED 7: an answer kept from before the update has no row ids.
  async function openWithoutIds(then: object) {
    toast.mockClear();
    api.correctLoad.mockReset();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    api.loadFieldLoad.mockResolvedValueOnce(saved('r-1', [{ ...input, input_id: undefined }])).mockResolvedValue(then);
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
  }

  it('reads the tank again before a correction when a row has no id, and then names every row', async () => {
    api.loadFieldLoad.mockReset();
    await openWithoutIds(saved('r-1', [input]));
    api.correctLoad.mockResolvedValue(saved('r-2', [nine]));
    await submit('9');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledOnce());
    expect(api.correctLoad.mock.calls[0][3]).toEqual([expect.objectContaining({ amount: 9, saved_input_id: 'in-1' })]);
  });

  it('opens no correction when the rows still have no ids, and says to reload', async () => {
    api.loadFieldLoad.mockReset();
    await openWithoutIds(saved('r-1', [{ ...input, input_id: undefined }]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This tank cannot be corrected with this version of the app. Reload the app, then open the tank again.'));
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
  });

  it('shows the tank first when it turns out to have changed meanwhile', async () => {
    api.loadFieldLoad.mockReset();
    await openWithoutIds(saved('r-2', [nine]));
    expect(await screen.findByText(/^9 gal · Main Warehouse/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
    expect(toast).toHaveBeenCalledWith('info', 'This tank has changed since you opened it. Check it, then tap Correct load again.');
  });

  it('shows the tank first when only the gallons left turn out to have changed (Sol MED 11)', async () => {
    api.loadFieldLoad.mockReset();
    toast.mockClear();
    api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    const left = (gallons: number, tank: object) => ({ ...tank, leftover_disposition: 'dumped', leftover_gallons: gallons });
    api.loadFieldLoad.mockResolvedValueOnce(left(10, saved('r-1', [{ ...input, input_id: undefined }]))).mockResolvedValue(left(5, saved('r-1', [input])));
    render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct load' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', 'This tank has changed since you opened it. Check it, then tap Correct load again.'));
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
    expect(screen.getByText(/^Leftover:/)).toHaveTextContent(/5 gal/);
  });

  it('a repeated save never shows its old answer as the tank now when the tank cannot be read', async () => {
    await loseReply('9');
    api.correctLoad.mockResolvedValue(saved('r-2', [{ ...input, amount: 9 }]));
    api.loadFieldLoad.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Load corrected. Stock was adjusted to match.'));
    expect(await screen.findByLabelText('Mix for J-1')).toBeVisible();
    expect(screen.queryByText(/^9 gal/)).toBeNull();
  });

  it('cancelling a lost save while offline keeps what was typed, and reads the tank before the next correction', async () => {
    await loseReply('9');
    api.loadFieldLoad.mockRejectedValue(new TypeError('Failed to fetch'));
    await press('Cancel correction');
    expect((await beside()).getByText(/^Herbicide .*· 9 gal · /)).toBeVisible();
    await press('Correct load');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Could not read this tank again/)));
    noForm();
  });
});

describe('MixerTablet across tabs of one login', () => {
  const slotKey = 'crx-mixer-unsettled-load:u1';
  const server = new Map<string, object>();
  const session = new Map<string, Record<string, string>>();
  let current = '';

  /** jsdom has one sessionStorage, so swap its contents to give each simulated tab its own. */
  function switchTo(name: string) {
    session.set(current, { ...sessionStorage });
    sessionStorage.clear();
    Object.entries(session.get(name) ?? {}).forEach(([key, value]) => sessionStorage.setItem(key, value));
    current = name;
  }

  async function openTab(name: string) {
    switchTo(name);
    const page = render(<MemoryRouter><MixerTablet /></MemoryRouter>);
    const ui = within(page.container);
    await ui.findByLabelText('Mix for J-1');
    const go = <T,>(act: () => T) => { switchTo(name); return act(); };
    const start = () => go(() => {
      const box = ui.getByLabelText<HTMLInputElement>('Mix for J-1');
      if (!box.checked) fireEvent.click(box);
      fireEvent.click(ui.getByRole('button', { name: /mix a load/i }));
    });
    const press = (label: string) => go(() => fireEvent.click(ui.getByRole('button', { name: label })));
    const formOpen = () => ui.findByLabelText(/Gallons mixed now/);
    const confirm = async () => {
      fireEvent.change(await formOpen(), { target: { value: '60' } });
      fireEvent.change(ui.getByLabelText('Water gallons'), { target: { value: '20' } });
      fireEvent.change(ui.getByLabelText('Tank amount'), { target: { value: '40' } });
      const id = localStorage.getItem(slotKey)!;
      press('Confirm load');
      return id;
    };
    /** Start, confirm and return to the list, as an ordinary operator would. */
    const mixTank = async () => {
      start();
      const id = await confirm();
      await ui.findByText(/Mark the tank/);
      press('Back to jobs');
      return id;
    };
    const receipt = async (id: string) => {
      await ui.findByText(/Mark the tank/);
      expect(page.container).toHaveTextContent(code(id));
    };
    return { ...page, ui, go, start, press, formOpen, confirm, mixTank, receipt };
  }

  const code = (id: string) => `Tank ${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const lookups = () => api.loadFieldLoad.mock.calls.map(([id]) => id as string);

  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_key: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
    } });
    localStorage.clear();
    sessionStorage.clear();
    session.clear();
    server.clear();
    current = '';
    auth.profile = { id: 'u1' };
    toast.mockReset();
    Object.values(api).forEach((fn) => fn.mockReset());
    api.loadMixableJobs.mockResolvedValue([{ ...job('j-1', 40), rig_id: 'r1' }]);
    api.loadRecipe.mockResolvedValue([line('j-1')]);
    api.confirmLoad.mockImplementation(async ({ loadId }: { loadId: string }) => {
      server.set(loadId, { load_id: loadId, jobs: [], revisions: [], review_flags: [], carried_in_mix: [] });
      return server.get(loadId);
    });
    api.loadFieldLoad.mockImplementation(async (id: string) => {
      if (!server.has(id)) throw new Error('FIELD_LOAD_NOT_FOUND');
      return server.get(id);
    });
  });
  afterEach(() => { Reflect.deleteProperty(navigator, 'locks'); vi.restoreAllMocks(); });

  it('an ordinary tab goes from one tank to the next with no lookups or prompts', async () => {
    const a = await openTab('a');
    const ids = [await a.mixTank(), await a.mixTank(), await a.mixTank()];
    expect(new Set(ids).size).toBe(3);
    expect(api.loadFieldLoad).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([true, false])('an idle tab shows every tank saved elsewhere before a new one (works with a storage event delivered: %s)', async (events) => {
    const a = await openTab('a');
    a.start();
    await a.formOpen();
    const b = await openTab('b'); // remembers the first tank
    const w = await a.confirm();
    await a.receipt(w);
    a.press('Back to jobs');
    const x = await a.mixTank();
    if (events) {
      b.go(() => {
        window.dispatchEvent(new StorageEvent('storage', { key: slotKey, oldValue: w, newValue: null }));
        window.dispatchEvent(new StorageEvent('storage', { key: slotKey, oldValue: x, newValue: null }));
      });
    }
    b.start();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(code(w));
    expect(dialog).toHaveTextContent(code(x));
    expect(localStorage.getItem(slotKey)).toBeNull();
    // Escape and a backdrop tap only close it. The explicit button is what counts as checked.
    // The dialog is on the page before it listens for Escape. Focus moves into it only after that.
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    b.go(() => fireEvent.keyDown(document, { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    b.start();
    await screen.findByRole('dialog');
    b.go(() => fireEvent.click(b.container.querySelector('[role="dialog"] > [aria-hidden="true"]')!));
    expect(screen.queryByRole('dialog')).toBeNull();
    b.start();
    expect(await screen.findByRole('dialog')).toHaveTextContent(code(w));
    b.press('I checked these loads');
    b.start();
    await b.formOpen();
    expect([w, x]).not.toContain(localStorage.getItem(slotKey));
  });

  it('shows a tank saved after an earlier receipt was already on screen', async () => {
    const a = await openTab('a');
    const b = await openTab('b');
    const w = await a.mixTank();
    b.start();
    await b.receipt(w);
    const x = await a.mixTank();
    b.press('Back to jobs');
    b.start();
    await b.receipt(x);
    b.press('Back to jobs');
    b.start();
    await b.formOpen();
  });

  /** The page is gone (reload, discard) but the tab keeps its sessionStorage. */
  async function reload(tab: Awaited<ReturnType<typeof openTab>>, name: string) {
    tab.go(tab.unmount);
    return openTab(name);
  }

  it('still shows a tank another tab opened after a storage event for it was delivered (#4278)', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    a.start();
    await a.formOpen();
    const w = localStorage.getItem(slotKey)!;
    b.go(() => window.dispatchEvent(new StorageEvent('storage', { key: slotKey, oldValue: null, newValue: w })));
    await a.confirm();
    await a.receipt(w);
    b.start();
    await b.receipt(w);
    expect(lookups()).toEqual([w]);
  });

  it('stops without a form when an earlier tank cannot be found and another is pending (#4278)', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    a.start();
    await a.formOpen();
    const w = localStorage.getItem(slotKey)!;
    const other = '22222222-2222-4222-8222-222222222222';
    localStorage.setItem(slotKey, other);
    b.start();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining(`Cannot verify ${code(w)}`)));
    expect(b.ui.queryByLabelText(/Gallons mixed now/)).toBeNull();
    expect(localStorage.getItem(slotKey)).toBe(other);
  });

  it('takes up the same tank again when its shared ID was erased and it was never saved', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    const w = await a.mixTank();
    a.start();
    await a.formOpen();
    const lost = localStorage.getItem(slotKey)!;
    a.go(a.unmount);
    localStorage.removeItem(slotKey); // an older build's tab can do this
    // An idle tab must still show the earlier tank first.
    b.start();
    await b.receipt(w);
    b.press('Back to jobs');
    expect(localStorage.getItem(slotKey)).toBeNull();
    b.start();
    await b.formOpen();
    expect(localStorage.getItem(slotKey)).toBe(lost);
    b.go(b.unmount);
    localStorage.removeItem(slotKey);
    const fresh = await openTab('fresh');
    fresh.start();
    expect(await fresh.confirm()).toBe(lost);
    await fresh.receipt(lost);
    expect(api.confirmLoad).toHaveBeenLastCalledWith(expect.objectContaining({ loadId: lost }), `mixer-tank:${lost}`);
  });

  it('still stops when a missing tank is not the last one, and a new tab can carry on', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    a.start();
    await a.formOpen();
    const lost = localStorage.getItem(slotKey)!;
    a.go(a.unmount);
    localStorage.removeItem(slotKey);
    const later = '33333333-3333-4333-8333-333333333333';
    localStorage.setItem(`${slotKey}:log`, `${localStorage.getItem(`${slotKey}:log`)},${later}`);
    server.set(later, { load_id: later, jobs: [], revisions: [], review_flags: [], carried_in_mix: [] });
    b.start();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining(`Cannot verify ${code(lost)}`)));
    expect(b.ui.queryByLabelText(/Gallons mixed now/)).toBeNull();
    expect(localStorage.getItem(slotKey)).toBeNull();
    const fresh = await openTab('fresh');
    fresh.start();
    await fresh.receipt(later);
    fresh.press('Back to jobs');
    fresh.start();
    await fresh.formOpen();
  });

  it('a duplicated tab keeps the original tab\'s place and shows what it missed', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    const x = await a.mixTank();
    b.start();
    await b.receipt(x); // switches to b, so its sessionStorage is live
    session.set('copy', { ...sessionStorage }); // Duplicate tab copies sessionStorage
    b.press('Back to jobs');
    const copy = await openTab('copy');
    copy.start();
    await copy.receipt(x);
    copy.press('Back to jobs');
    copy.start();
    await copy.formOpen();
  });

  it('opens no form when the browser refuses the lock', async () => {
    const a = await openTab('a');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: () => Promise.reject(new DOMException('denied', 'SecurityError')),
    } });
    a.start();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/Cannot protect this tank/)));
    expect(a.ui.queryByLabelText(/Gallons mixed now/)).toBeNull();
    expect(localStorage.getItem(slotKey)).toBeNull();
  });

  it('shows a seen tank again, never a new form, while its failed cleanup leaves it pending', async () => {
    const a = await openTab('a');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    const x = await a.mixTank();
    expect(localStorage.getItem(slotKey)).toBe(x);
    a.start();
    await a.receipt(x);
    a.press('Back to jobs');
    remove.mockRestore();
    a.start();
    await a.receipt(x);
    a.press('Back to jobs');
    a.start();
    await a.formOpen();
    expect(localStorage.getItem(slotKey)).not.toBe(x);
  });

  it('names the tank and says it is recorded once, since a replay looks the same', async () => {
    const a = await openTab('a');
    const x = await a.mixTank();
    expect(toast).toHaveBeenCalledWith('success', `${code(x)} is recorded. Stock was taken once for this tank.`);
  });

  it('a tab opened in between shows only what was still pending or came later', async () => {
    const a = await openTab('a');
    const old = await a.mixTank();
    a.start();
    await a.formOpen();
    const c = await openTab('c');
    const w = await a.confirm();
    await a.receipt(w);
    c.start();
    await c.receipt(w);
    expect(lookups()).not.toContain(old);
  });

  it('keeps unseen tanks across a reload of the idle tab', async () => {
    const a = await openTab('a');
    const b = await openTab('b');
    const x = await a.mixTank();
    const again = await reload(b, 'b');
    again.start();
    await again.receipt(x);
  });

  it('shows a receipt again if the tab reloads before the operator leaves it', async () => {
    const a = await openTab('a');
    a.start();
    const x = await a.confirm();
    await a.receipt(x);
    const again = await reload(a, 'a');
    again.start();
    await again.receipt(x);
    again.press('Back to jobs');
    again.start();
    await again.formOpen();
  });

  it('a new tab shows the last receipt if its own tab closed before the operator left it', async () => {
    const a = await openTab('a');
    a.start();
    const x = await a.confirm();
    await a.receipt(x);
    a.go(a.unmount);
    const fresh = await openTab('fresh');
    fresh.start();
    await fresh.receipt(x);
    fresh.press('Back to jobs');
    fresh.start();
    await fresh.formOpen();
  });

  it('backing out reuses the same tank; a tank settled meanwhile is shown', async () => {
    const a = await openTab('a');
    a.start();
    await a.formOpen();
    const id = localStorage.getItem(slotKey)!;
    a.press('Back to jobs');
    a.start();
    await a.formOpen();
    expect(localStorage.getItem(slotKey)).toBe(id);
    a.press('Back to jobs');
    const b = await openTab('b');
    b.start();
    await b.confirm();
    await b.receipt(id);
    a.start();
    await a.receipt(id);
  });

  it('a reply that lands after the mixer was left is shown on return', async () => {
    const a = await openTab('a');
    let reply = () => {};
    const save = api.confirmLoad.getMockImplementation()!;
    api.confirmLoad.mockImplementation((request) => new Promise((resolve) => { reply = () => resolve(save(request)); }));
    a.start();
    const x = await a.confirm();
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalled());
    const again = await reload(a, 'a');
    reply();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', expect.any(String)));
    again.start();
    await again.receipt(x);
  });

  it('stops a tab that fell too far behind, and a new tab can carry on', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    for (let i = 0; i < 20; i += 1) await a.mixTank();
    b.start();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/lost track/)));
    expect(localStorage.getItem(slotKey)).toBeNull();
    const c = await openTab('c');
    c.start();
    await c.formOpen();
  }, 60_000);

  it('stops when shared storage was erased, even once another tab has started a new log', async () => {
    const b = await openTab('b');
    const a = await openTab('a');
    await a.mixTank();
    localStorage.clear();
    const c = await openTab('c');
    await c.mixTank();
    for (const tab of [a, b]) {
      toast.mockReset();
      tab.start();
      await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/lost track/)));
      expect(localStorage.getItem(slotKey)).toBeNull();
    }
  });

  it('opens no form when the tab cannot save its own place', async () => {
    const a = await openTab('a');
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === sessionStorage && key.startsWith(slotKey)) throw new Error('quota');
      write.call(this, key, value);
    });
    // Not a.start(): that swaps tabs, which would write sessionStorage itself.
    fireEvent.click(a.ui.getByLabelText('Mix for J-1'));
    fireEvent.click(a.ui.getByRole('button', { name: /mix a load/i }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/storage enabled/)));
    expect(a.ui.queryByLabelText(/Gallons mixed now/)).toBeNull();
  });

  it('keeps two logins apart', async () => {
    const a = await openTab('a');
    auth.profile = { id: 'u2' };
    const other = await openTab('other');
    other.start();
    await other.formOpen();
    const theirs = localStorage.getItem('crx-mixer-unsettled-load:u2');
    auth.profile = { id: 'u1' };
    a.start();
    await a.formOpen();
    expect(lookups()).toEqual([]);
    expect(localStorage.getItem(slotKey)).not.toBe(theirs);
  });
});
