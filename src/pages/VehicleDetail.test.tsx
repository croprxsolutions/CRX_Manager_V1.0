import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VehicleDetail from './VehicleDetail';

const { toast, save, update, carrier } = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), update: vi.fn(), carrier: vi.fn() }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin' }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../lib/db', () => ({
  checkMutationResult: vi.fn(),
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: { vehicle_name: 'Sprayer', vehicle_type: 'ground', status: 'active' } }),
        }),
      }),
      update: (payload: unknown) => {
        update(payload);
        return { eq: () => ({ select: () => ({ single: save }) }) };
      },
    }),
  },
}));
vi.mock('../lib/vehicleCarrierDefaults', () => ({ loadVehicleCarrierDefault: carrier }));

beforeEach(() => {
  vi.clearAllMocks();
  carrier.mockResolvedValue({ available: true, defaultGpa: 15 });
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
