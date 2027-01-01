import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VehicleDetail from './VehicleDetail';

const { toast, save, update, insert, carrier, register } = vi.hoisted(() => ({ register: vi.fn(), toast: vi.fn(), save: vi.fn(), update: vi.fn(), insert: vi.fn(), carrier: vi.fn() }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin' }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../lib/db', () => ({
  checkMutationResult: (result: { error: unknown }) => { if (result.error) throw result.error; },
  sanitizeError: () => 'Could not save',
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: () => register(),
        }),
      }),
      insert: (payload: unknown) => {
        insert(payload);
        return { select: () => ({ single: save }) };
      },
      update: (payload: unknown) => {
        update(payload);
        return { eq: () => ({ select: () => ({ single: save }) }) };
      },
    }),
  },
}));
const flag = vi.hoisted(() => ({ ready: true }));
vi.mock('../lib/vehicleCarrierDefaults', () => ({
  loadVehicleCarrierDefault: carrier,
  get VEHICLE_CARRIER_DEFAULT_DB_READY() { return flag.ready; },
}));

beforeEach(() => {
  vi.clearAllMocks();
  carrier.mockResolvedValue({ available: true, defaultGpa: 15 });
  register.mockResolvedValue({ data: { vehicle_name: 'Sprayer', vehicle_type: 'ground', status: 'active' } });
});

it('locks edits during an existing vehicle save and restores them after it settles', async () => {
  let finishSave!: (result: unknown) => void;
  save.mockReturnValue(new Promise((resolve) => { finishSave = resolve; }));
  const router = createMemoryRouter([{ path: '/vehicles/:id', element: <VehicleDetail /> }], {
    initialEntries: ['/vehicles/vehicle-1'],
  });
  render(<RouterProvider router={router} />);

  const notes = await screen.findByPlaceholderText(/maintenance schedule/i);
  fireEvent.change(notes, { target: { value: 'New inspection notes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  expect(notes).toBeDisabled();
  await act(async () => finishSave({ data: { id: 'vehicle-1' }, error: null }));
  expect(notes).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Notes' })).toBe(notes);
  expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('ground');
  expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveValue('gallons');
  expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('active');
});

describe('normal carrier rate', () => {
  const open = async () => {
    save.mockResolvedValue({ data: { id: 'vehicle-1' }, error: null });
    render(<RouterProvider router={createMemoryRouter([{ path: '/vehicles/:id', element: <VehicleDetail /> }], {
      initialEntries: ['/vehicles/vehicle-1'],
    })} />);
    return screen.findByLabelText('Normal carrier rate (gal/acre)');
  };
  const saveChanges = () => fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  it('shows the saved rate and saves a new one, or none', async () => {
    const rate = await open();
    expect(rate).toHaveValue(15);
    fireEvent.change(rate, { target: { value: '12.5' } });
    saveChanges();
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ default_carrier_gpa: 12.5 })));
    await waitFor(() => expect(rate).toBeEnabled());
    fireEvent.change(rate, { target: { value: '' } });
    saveChanges();
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ default_carrier_gpa: null })));
  });

  it.each(['0', '-3', '0.0001', '1000001'])('refuses %s before saving', async (value) => {
    const rate = await open();
    fireEvent.change(rate, { target: { value } });
    saveChanges();
    expect(toast).toHaveBeenCalledWith('error', 'Normal carrier rate must be blank, or a number from 0.001 to 1,000,000.');
    expect(update).not.toHaveBeenCalled();
  });

  it('leaves a rate the user did not touch out of the save, so a newer one from another tab survives', async () => {
    const rate = await open();
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    fireEvent.change(notes, { target: { value: 'Invented' } });
    saveChanges();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).not.toHaveProperty('default_carrier_gpa');

    // Changed, saved, then put back: each is a change from what was last saved.
    for (const value of ['20', '15']) {
      await waitFor(() => expect(rate).toBeEnabled());
      fireEvent.change(rate, { target: { value } });
      saveChanges();
      await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ default_carrier_gpa: Number(value) })));
    }
  });

  it('refuses a half-typed number instead of clearing the rate', async () => {
    const rate = await open();
    // Chromium shows "1e" but hands the page an empty value with badInput set.
    fireEvent.change(rate, { target: { value: '' } });
    Object.defineProperty(rate, 'validity', { value: { badInput: true } });
    saveChanges();
    expect(toast).toHaveBeenCalledWith('error', 'Normal carrier rate must be blank, or a number from 0.001 to 1,000,000.');
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['shown and left blank', true],
    ['hidden while the switch is off', false],
  ])('sends no rate for a new vehicle when the box is %s', async (_name, ready) => {
    flag.ready = ready;
    try {
      save.mockResolvedValue({ data: { id: 'vehicle-1' }, error: null });
      render(<RouterProvider router={createMemoryRouter([{ path: '/vehicles/:id', element: <VehicleDetail /> }], { initialEntries: ['/vehicles/new'] })} />);
      expect(screen.queryAllByLabelText('Normal carrier rate (gal/acre)')).toHaveLength(ready ? 1 : 0);
      fireEvent.change(screen.getByLabelText(/Vehicle Name/), { target: { value: 'Invented Rig' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create Vehicle' }));
      await waitFor(() => expect(insert).toHaveBeenCalled());
      expect(insert.mock.calls[0][0]).not.toHaveProperty('default_carrier_gpa');
    } finally {
      flag.ready = true;
    }
  });

  it.each([
    ['got no answer: the unanswered rate may be stored', { message: 'TypeError: Failed to fetch', code: '' }, true],
    ['was refused: nothing was stored', { message: 'denied', code: '42501' }, false],
  ])('puts the first rate back after a save that %s', async (_name, error, sendsRate) => {
    const rate = await open();
    save.mockResolvedValueOnce({ data: null, error });
    fireEvent.change(rate, { target: { value: '20' } });
    saveChanges();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Could not save'));
    await waitFor(() => expect(rate).toBeEnabled());

    fireEvent.change(rate, { target: { value: '15' } });
    saveChanges();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect('default_carrier_gpa' in update.mock.calls[1][0]).toBe(sendsRate);
    if (sendsRate) expect(update.mock.calls[1][0].default_carrier_gpa).toBe(15);
  });

  it('locks a rate it could not read and leaves it out of the save', async () => {
    carrier.mockResolvedValue({ available: false, defaultGpa: null });
    const rate = await open();
    expect(rate).toBeDisabled();
    expect(screen.getByText(/Could not load the current rate, so it is locked/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'Invented' } });
    saveChanges();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).not.toHaveProperty('default_carrier_gpa');
  });
});

describe('going to another vehicle', () => {
  const go = (initial: string) => {
    const router = createMemoryRouter([{ path: '/vehicles/:id', element: <VehicleDetail /> }], { initialEntries: [initial] });
    render(<RouterProvider router={router} />);
    return router;
  };

  it('starts a new vehicle blank, with an open rate box, even when the last rate could not be read', async () => {
    carrier.mockResolvedValue({ available: false, defaultGpa: null });
    save.mockResolvedValue({ data: { id: 'vehicle-2' }, error: null });
    const router = go('/vehicles/vehicle-1');
    expect(await screen.findByLabelText('Normal carrier rate (gal/acre)')).toBeDisabled();
    await act(async () => { await router.navigate('/vehicles/new'); });

    expect(screen.getByLabelText(/Vehicle Name/)).toHaveValue('');
    const rate = screen.getByLabelText('Normal carrier rate (gal/acre)');
    expect(rate).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Vehicle Name/), { target: { value: 'Invented Rig' } });
    fireEvent.change(rate, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Vehicle' }));
    await waitFor(() => expect(insert).toHaveBeenCalledWith(expect.objectContaining({ default_carrier_gpa: 15 })));
  });

  it('shows no form until its own vehicle loads, and ignores the last vehicle arriving late', async () => {
    const replies: Array<(reply: unknown) => void> = [];
    register.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    const router = go('/vehicles/vehicle-1');
    await act(async () => { await router.navigate('/vehicles/vehicle-2'); });
    const named = (vehicle_name: string) => ({ data: { vehicle_name, vehicle_type: 'ground', status: 'active' } });
    await act(async () => { replies[0](named('First Rig')); });
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    await act(async () => { replies[1](named('Second Rig')); });
    expect(screen.getByLabelText(/Vehicle Name/)).toHaveValue('Second Rig');
  });
});
