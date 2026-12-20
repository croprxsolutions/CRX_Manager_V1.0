import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MixableJob, RecipeLine } from '../components/field-app/mixerTabletApi';

const api = vi.hoisted(() => ({
  loadMixableJobs: vi.fn(), loadRecipe: vi.fn(), loadFieldLoad: vi.fn(), confirmLoad: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../components/field-app/mixerTabletApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadMixableJobs: api.loadMixableJobs,
  loadRecipe: api.loadRecipe,
  loadFieldLoad: api.loadFieldLoad,
  confirmLoad: api.confirmLoad,
  loadRigs: async () => [{ id: 'r1', name: 'Rig 1' }],
  loadWarehouses: async () => [{ id: 'w-main', name: 'Main Warehouse' }],
  loadProducts: async () => [],
  loadMixerNames: async () => ['Sam'],
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1' } }) }));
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
  render(<MixerTablet />);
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
    await waitFor(() => expect(toast).toHaveBeenCalled());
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

  it('recovers the saved receipt after a conflicting retry without replacing typed amounts', async () => {
    const button = await openTank();
    const id = localStorage.getItem(storageKey);
    api.confirmLoad.mockRejectedValue(new Error('IDEMPOTENCY_INTENT_MISMATCH'));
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
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(api.confirmLoad).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to jobs' }));
    expect(screen.getByLabelText('Mix for J-1')).not.toBeChecked();
  });

  it.each(['FIELD_LOAD_ALREADY_INVOICED', 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE'])(
    'retires the matching reference on %s without opening a new form',
    async (message) => {
      localStorage.setItem(storageKey, first);
      api.loadMixableJobs.mockResolvedValue([job('j-1', 40)]);
      api.loadFieldLoad.mockRejectedValue(new Error(message));
      await pickAndMix(['j-1']);
      await waitFor(() => expect(toast).toHaveBeenCalledWith('info', expect.stringMatching(/already saved/)));
      expect(localStorage.getItem(storageKey)).toBeNull();
      expect(sessionStorage.getItem(storageKey)).toBeNull();
      expect(api.loadRecipe).not.toHaveBeenCalled();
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
