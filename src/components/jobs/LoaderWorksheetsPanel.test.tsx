import { describe, expect, it, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Vehicle } from '../../types';

interface QueryResult {
  data: unknown;
  error: { code?: string } | null;
}

const { mockFrom, mockToast, queryResults, builders } = vi.hoisted(() => {
  const queryResults: Array<QueryResult | Promise<QueryResult>> = [];
  const builders: Array<Record<string, ReturnType<typeof vi.fn>>> = [];
  const mockFrom = vi.fn(() => {
    const result = queryResults.shift() ?? { data: [], error: null };
    const builder: Record<string, ReturnType<typeof vi.fn>> = {};
    const self = () => builder;
    for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'order']) {
      builder[method] = vi.fn(self);
    }
    Object.assign(builder, {
      then: vi.fn((resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject)),
    });
    builders.push(builder);
    return builder;
  });
  return { mockFrom, mockToast: vi.fn(), queryResults, builders };
});

vi.mock('../../lib/db', () => ({
  supabaseUntyped: { from: mockFrom },
  checkMutationResult: (result: QueryResult) => {
    if (result.error) throw result.error;
    if (result.data === null || (Array.isArray(result.data) && result.data.length === 0)) {
      throw new Error('no rows were affected');
    }
  },
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

import { LoaderWorksheetsPanel } from './LoaderWorksheetsPanel';

const createdAt = '2026-07-11T12:00:00.000Z';
const worksheets = [
  {
    id: 'worksheet-a', job_id: 'job-1', vehicle_id: 'vehicle-1', capacity_gal: 2000,
    carrier_rate_gpa: 15, load_balance_mode: 'full_loads_remainder', per_load_acres: null,
    loads_done: [], comment: null, is_selected: false, created_by: 'user-1', created_at: createdAt, updated_at: createdAt,
  },
  {
    id: 'worksheet-b', job_id: 'job-1', vehicle_id: null, capacity_gal: 1150,
    carrier_rate_gpa: 15, load_balance_mode: 'proportional', per_load_acres: null,
    loads_done: [], comment: null, is_selected: true, created_by: 'user-1', created_at: createdAt, updated_at: createdAt,
  },
];

const vehicles = [{
  id: 'vehicle-1', vehicle_name: 'Rogator', capacity_gallons: 2000, capacity_unit: 'gal', status: 'active', category: 'Sprayer',
}] as unknown as Vehicle[];

function renderPanel({
  canEdit = true,
  displayMode = 'individual',
}: {
  canEdit?: boolean;
  displayMode?: 'individual' | 'condensed';
} = {}) {
  return render(
    <LoaderWorksheetsPanel
      jobId="job-1"
      vehicles={vehicles}
      jobVehicleId="vehicle-1"
      totalAcres={344.67}
      products={[]}
      defaultCarrierRateGpa={15}
      legacyWorksheet={{ vehicleId: 'vehicle-1', capacityGal: 2000, carrierRateGpa: 15, comment: null }}
      legacyContent={<p>Legacy loader form</p>}
      canEdit={canEdit}
      displayMode={displayMode}
      onDisplayModeChange={vi.fn()}
    />,
  );
}

// The panel fills the load-acre boxes with the automatic split in an effect that
// runs after the loads first render. Under React 19 that effect can still be
// queued when "Selected worksheet loads" appears, and when it lands after the
// first keystroke it overwrites it with the automatic acres (CI, PR #923). Type
// only once the boxes hold those values — an empty number input reads as null.
async function loadAcresInputsReadyToEdit() {
  await screen.findByText('Selected worksheet loads');
  await waitFor(() => expect(screen.getAllByLabelText(/Load \d+ acres/)[0]).not.toHaveValue(null));
  return screen.getAllByLabelText(/Load \d+ acres/);
}

describe('LoaderWorksheetsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryResults.splice(0);
    builders.splice(0);
  });

  it('renders the saved worksheet list with vehicle lookup and selected status', async () => {
    queryResults.push({ data: worksheets, error: null });
    renderPanel();

    expect(await screen.findByText('Saved worksheets')).toBeInTheDocument();
    expect(screen.getByText('Rogator')).toBeInTheDocument();
    expect(screen.getByText('Selected')).toBeInTheDocument();
    expect(mockFrom).toHaveBeenCalledWith('job_loader_worksheets');
    expect(builders[0].eq).toHaveBeenCalledWith('job_id', 'job-1');
    expect(builders[0].order).toHaveBeenCalledWith('created_at', { ascending: false });
  });

  it('clears the other selection before setting the target selection', async () => {
    queryResults.push(
      { data: worksheets, error: null },
      { data: [{ id: 'worksheet-b' }], error: null },
      { data: [{ id: 'worksheet-a' }], error: null },
      { data: [{ ...worksheets[0], is_selected: true }, { ...worksheets[1], is_selected: false }], error: null },
    );
    renderPanel();
    await screen.findByText('Saved worksheets');

    fireEvent.click(screen.getAllByRole('button', { name: 'Select' })[0]);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Loader worksheet selected for printing'));
    expect(builders[1].update).toHaveBeenCalledWith({ is_selected: false });
    expect(builders[1].eq).toHaveBeenCalledWith('job_id', 'job-1');
    expect(builders[1].neq).toHaveBeenCalledWith('id', 'worksheet-a');
    expect(builders[2].update).toHaveBeenCalledWith({ is_selected: true });
    expect(builders[2].eq).toHaveBeenCalledWith('id', 'worksheet-a');
  });

  it('refreshes and tells the user when a concurrent selector causes 23505', async () => {
    queryResults.push(
      { data: worksheets, error: null },
      { data: [{ id: 'worksheet-b' }], error: null },
      { data: null, error: { code: '23505' } },
      { data: worksheets, error: null },
    );
    renderPanel();
    await screen.findByText('Saved worksheets');

    fireEvent.click(screen.getAllByRole('button', { name: 'Select' })[0]);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Selection changed elsewhere — refreshed'));
    expect(mockFrom).toHaveBeenCalledTimes(4);
  });

  it('refreshes after every failed selection step, not only a selection collision', async () => {
    queryResults.push(
      { data: worksheets, error: null },
      { data: [{ id: 'worksheet-b' }], error: null },
      { data: null, error: { code: '42501' } },
      { data: worksheets, error: null },
    );
    renderPanel();
    await screen.findByText('Saved worksheets');

    fireEvent.click(screen.getAllByRole('button', { name: 'Select' })[0]);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Could not select that loader worksheet. Refreshed to match the saved selection.'));
    expect(mockFrom).toHaveBeenCalledTimes(4);
  });

  it('does not persist manual load acres that do not total the job acres', async () => {
    queryResults.push({ data: [worksheets[1]], error: null });
    renderPanel();

    const acresInputs = await loadAcresInputsReadyToEdit();
    fireEvent.change(acresInputs[0], { target: { value: '100' } });
    fireEvent.change(acresInputs[1], { target: { value: '100' } });
    fireEvent.change(acresInputs[2], { target: { value: '100' } });
    fireEvent.change(acresInputs[3], { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save load acres' }));

    expect(await screen.findByText('Load acres must total 344.67 acres.')).toBeInTheDocument();
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  it('inserts a new worksheet after Save worksheet is clicked', async () => {
    queryResults.push(
      { data: [], error: null },
      { data: [{ id: 'worksheet-new' }], error: null },
      { data: [], error: null },
    );
    renderPanel();
    await screen.findByText('Legacy loader form');

    fireEvent.click(screen.getByRole('button', { name: 'Save as worksheet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save worksheet' }));

    await waitFor(() => expect(builders[1].insert).toHaveBeenCalledWith(expect.objectContaining({
      job_id: 'job-1',
      vehicle_id: 'vehicle-1',
      capacity_gal: 2000,
      carrier_rate_gpa: 15,
      per_load_acres: null,
      loads_done: [],
      is_selected: false,
    })));
  });

  it('updates valid manual load acres after Save load acres is clicked', async () => {
    const selectedWorksheet = { ...worksheets[0], is_selected: true };
    queryResults.push(
      { data: [selectedWorksheet], error: null },
      { data: [{ id: selectedWorksheet.id }], error: null },
      { data: [selectedWorksheet], error: null },
    );
    renderPanel();

    const acresInputs = await loadAcresInputsReadyToEdit();
    fireEvent.change(acresInputs[0], { target: { value: '130' } });
    fireEvent.change(acresInputs[1], { target: { value: '130' } });
    fireEvent.change(acresInputs[2], { target: { value: '84.67' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save load acres' }));

    await waitFor(() => expect(builders[1].update).toHaveBeenCalledWith({ per_load_acres: [130, 130, 84.67] }));
  });

  it('rejects manual load acres that would overfill a tank', async () => {
    const selectedWorksheet = { ...worksheets[0], is_selected: true };
    queryResults.push({ data: [selectedWorksheet], error: null });
    renderPanel();

    const acresInputs = await loadAcresInputsReadyToEdit();
    fireEvent.change(acresInputs[0], { target: { value: '140' } });
    fireEvent.change(acresInputs[1], { target: { value: '100' } });
    fireEvent.change(acresInputs[2], { target: { value: '104.67' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save load acres' }));

    expect(await screen.findByText('Load 1 needs 2,100 gal — tank holds 2,000 gal.')).toBeInTheDocument();
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  it('clears manual load acres after Reset to auto is clicked', async () => {
    const selectedWorksheet = { ...worksheets[0], is_selected: true, per_load_acres: [100, 100, 144.67] };
    queryResults.push(
      { data: [selectedWorksheet], error: null },
      { data: [{ id: selectedWorksheet.id }], error: null },
      { data: [selectedWorksheet], error: null },
    );
    renderPanel();
    await screen.findByText('Selected worksheet loads');

    fireEvent.click(screen.getByRole('button', { name: 'Reset to auto' }));

    await waitFor(() => expect(builders[1].update).toHaveBeenCalledWith({ per_load_acres: null }));
  });

  it('clears manual load acres when an edited layout changes', async () => {
    const selectedWorksheet = { ...worksheets[0], is_selected: true, per_load_acres: [130, 130, 84.67] };
    queryResults.push(
      { data: [selectedWorksheet], error: null },
      { data: [{ id: selectedWorksheet.id }], error: null },
      { data: [{ ...selectedWorksheet, capacity_gal: 1900, per_load_acres: null }], error: null },
    );
    renderPanel();
    await screen.findByText('Saved worksheets');

    fireEvent.click(screen.getByRole('button', { name: /Edit loader worksheet/ }));
    fireEvent.change(screen.getByLabelText('Tank capacity (gal)'), { target: { value: '1900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save worksheet' }));

    await waitFor(() => expect(builders[1].update).toHaveBeenCalledWith(expect.objectContaining({
      capacity_gal: 1900,
      per_load_acres: null,
    })));
    expect(mockToast).toHaveBeenCalledWith('success', 'Manual load acres reset — layout changed');
  });

  it('offers recovery when saved manual acres are invalid for the current layout', async () => {
    const invalidWorksheet = { ...worksheets[0], is_selected: true, per_load_acres: [100, 100, 144.67] };
    queryResults.push(
      { data: [invalidWorksheet], error: null },
      { data: [{ id: invalidWorksheet.id }], error: null },
      { data: [{ ...invalidWorksheet, per_load_acres: null }], error: null },
    );
    renderPanel();
    await screen.findByText('This worksheet has saved manual load acres that no longer fit this layout. Reset them to automatic loads, then review the revised plan.');

    fireEvent.click(screen.getByRole('button', { name: 'Reset to auto' }));

    await waitFor(() => expect(builders[1].update).toHaveBeenCalledWith({ per_load_acres: null }));
  });

  it('labels condensed load values as per-tank amounts', async () => {
    queryResults.push({ data: [{ ...worksheets[0], is_selected: true }], error: null });
    renderPanel({ displayMode: 'condensed' });

    expect(await screen.findByText('2 × Loads 1–2')).toBeInTheDocument();
    expect(screen.getByText('133.33 each')).toBeInTheDocument();
    // Finished gallons show; water waits for the product details (an unlinked line may be on the job).
    expect(screen.getAllByText('2000 GL each')).toHaveLength(1);
    expect(screen.getByText('Water to add shows once the product details load.')).toBeInTheDocument();
  });

  it('makes the legacy-print fallback explicit when no saved worksheet is selected', async () => {
    queryResults.push({ data: worksheets.map((worksheet) => ({ ...worksheet, is_selected: false })), error: null });
    renderPanel();

    expect(await screen.findByRole('status')).toHaveTextContent("No worksheet selected — printing uses the job's legacy loader values.");
  });

  it('does not expose worksheet mutations when editing permission is absent', async () => {
    queryResults.push({ data: worksheets, error: null });
    renderPanel({ canEdit: false });

    await screen.findByText('Saved worksheets');
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit loader worksheet/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete loader worksheet/ })).not.toBeInTheDocument();
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  describe('while a change is pending (#3922)', () => {
    const edited = { ...worksheets[0], is_selected: true, comment: 'First', per_load_acres: [130, 130, 84.67] };
    const other = { ...worksheets[1], is_selected: false };
    const ok: QueryResult = { data: [{ id: edited.id }], error: null };
    const held = () => Promise.withResolvers<QueryResult>();
    const lost = () => {
      const reply = Promise.reject<QueryResult>(new Error('Failed to fetch'));
      reply.catch(() => {});
      return reply;
    };
    const comment = () => screen.getByLabelText('Loader comment');
    const saveButton = () => screen.getByRole('button', { name: 'Save worksheet' });
    const openEditor = async () => {
      await screen.findByText('Saved worksheets');
      fireEvent.click(screen.getAllByRole('button', { name: /Edit loader worksheet/ })[0]);
      fireEvent.change(comment(), { target: { value: 'Second' } });
    };

    it('locks the editor, the load acres and the other worksheets until the saved rows show', async () => {
      const save = held();
      const read = held();
      queryResults.push({ data: [edited, other], error: null }, save.promise, read.promise);
      renderPanel();
      await openEditor();
      fireEvent.click(saveButton());

      const everything = () => [
        ...screen.getAllByLabelText(/Load \d+ acres/),
        ...screen.getAllByRole('button', { name: /^(Edit|Delete) loader worksheet|^Select$|Mark done|Save load acres|Reset to auto|Add new worksheet/ }),
      ];
      expect(comment()).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Close worksheet editor' })).toBeDisabled();
      everything().forEach((control) => expect(control).toBeDisabled());

      await act(async () => save.resolve(ok));
      expect(screen.queryByLabelText('Loader comment')).not.toBeInTheDocument();
      everything().forEach((control) => expect(control).toBeDisabled());

      await act(async () => read.resolve({ data: [{ ...edited, comment: 'Second' }, other], error: null }));
      expect(screen.getAllByLabelText(/Load \d+ acres/)[0]).toBeEnabled();
      fireEvent.click(screen.getAllByRole('button', { name: /Edit loader worksheet/ })[0]);
      expect(comment()).toHaveValue('Second');
    });

    it('locks the load acres while they save, then shows the saved acres', async () => {
      const save = held();
      queryResults.push({ data: [edited], error: null }, save.promise, { data: [{ ...edited, per_load_acres: [120, 130, 94.67] }], error: null });
      renderPanel();
      const boxes = await loadAcresInputsReadyToEdit();
      fireEvent.change(boxes[0], { target: { value: '120' } });
      fireEvent.change(boxes[2], { target: { value: '94.67' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save load acres' }));
      screen.getAllByLabelText(/Load \d+ acres/).forEach((box) => expect(box).toBeDisabled());

      await act(async () => save.resolve(ok));
      await waitFor(() => expect(screen.getByLabelText('Load 1 acres')).toBeEnabled());
      expect(screen.getByLabelText('Load 1 acres')).toHaveValue(120);
    });

    it('keeps unsaved load acres when another worksheet is saved', async () => {
      const read = held();
      queryResults.push({ data: [other, edited], error: null }, ok, read.promise);
      renderPanel();
      const boxes = await loadAcresInputsReadyToEdit();
      fireEvent.change(boxes[0], { target: { value: '120' } });
      await openEditor();
      fireEvent.click(saveButton());

      await waitFor(() => expect(mockFrom).toHaveBeenCalledTimes(3));
      await act(async () => read.resolve({ data: [other, { ...edited, per_load_acres: [130, 130, 84.67] }], error: null }));
      expect(screen.getByLabelText('Load 1 acres')).toBeEnabled();
      expect(screen.getByLabelText('Load 1 acres')).toHaveValue(120);
      expect(screen.getByText('Load acres not saved yet')).toBeInTheDocument();
    });

    it('leaves the load acres open while a load is marked done', async () => {
      const save = held();
      queryResults.push({ data: [edited], error: null }, save.promise);
      renderPanel();
      await loadAcresInputsReadyToEdit();
      fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0]);
      expect(screen.getByLabelText('Load 1 acres')).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Save load acres' })).toBeDisabled();
      await act(async () => save.resolve(ok));
      expect(screen.getByRole('button', { name: 'Save load acres' })).toBeEnabled();
    });

    it('keeps the text and unlocks after a lost reply, and reads what was really saved', async () => {
      queryResults.push({ data: [edited], error: null }, lost(), { data: [{ ...edited, comment: 'Second' }], error: null });
      renderPanel();
      await openEditor();
      fireEvent.click(saveButton());

      await waitFor(() => expect(saveButton()).toBeEnabled());
      expect(comment()).toBeEnabled();
      expect(comment()).toHaveValue('Second');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: /Edit loader worksheet/ }));
      expect(comment()).toHaveValue('Second');
    });

    it('keeps the plan, the editor text and unsaved acres through a lost connection, and says they may be old', async () => {
      queryResults.push({ data: [edited], error: null }, lost(), lost(), { data: [edited], error: null });
      renderPanel();
      const boxes = await loadAcresInputsReadyToEdit();
      fireEvent.change(boxes[0], { target: { value: '120' } });
      await openEditor();
      fireEvent.click(saveButton());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled());
      expect(screen.getByText(/worksheets shown may be out of date/)).toBeInTheDocument();
      expect(screen.queryByText('Saved worksheets could not be loaded.')).not.toBeInTheDocument();
      expect(mockToast).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('Load 1 acres')).toHaveValue(120);
      expect(comment()).toHaveValue('Second');

      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await waitFor(() => expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument());
      expect(screen.getByLabelText('Load 1 acres')).toHaveValue(120);
      expect(comment()).toHaveValue('Second');
    });

    it('keeps the plan on screen when a delete loses the connection, and says it may be old', async () => {
      queryResults.push({ data: [edited, other], error: null }, lost(), lost());
      renderPanel();
      await loadAcresInputsReadyToEdit();
      fireEvent.click(screen.getAllByRole('button', { name: /Delete loader worksheet/ })[1]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete worksheet' }));

      expect(await screen.findByText(/worksheets shown may be out of date/)).toBeInTheDocument();
      expect(screen.getByText('Selected worksheet loads')).toBeInTheDocument();
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it('leaves someone typing acres alone when marking a load done fails', async () => {
      const save = held();
      const read = held();
      queryResults.push({ data: [edited], error: null }, save.promise, read.promise);
      renderPanel();
      const [box] = await loadAcresInputsReadyToEdit();
      fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0]);
      box.focus();
      fireEvent.change(box, { target: { value: '120' } });
      await act(async () => save.resolve({ data: null, error: { code: '500' } }));
      expect(mockFrom).toHaveBeenCalledTimes(3);
      expect(box).toBeEnabled();

      await act(async () => read.resolve({ data: [{ ...edited }], error: null }));
      expect(screen.getAllByRole('button', { name: 'Mark done' })[0]).toBeEnabled();
      expect(box).toHaveFocus();
      expect(box).toHaveValue(120);
    });

    it('keeps the plan and typed acres on screen when saving acres loses the connection', async () => {
      queryResults.push({ data: [edited], error: null }, lost(), lost());
      renderPanel();
      const boxes = await loadAcresInputsReadyToEdit();
      fireEvent.change(boxes[0], { target: { value: '120' } });
      fireEvent.change(boxes[2], { target: { value: '94.67' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save load acres' }));

      await waitFor(() => expect(mockFrom).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(screen.getByLabelText('Load 1 acres')).toBeEnabled());
      expect(screen.getByLabelText('Load 1 acres')).toHaveValue(120);
      expect(mockToast).toHaveBeenCalledTimes(1);
      expect(mockToast).toHaveBeenCalledWith('error', 'Could not save per-load acres. You may not have permission.');
    });

    it('shows a load as done when only the reply was lost', async () => {
      queryResults.push({ data: [edited], error: null }, lost(), { data: [{ ...edited, loads_done: [0] }], error: null });
      renderPanel();
      await loadAcresInputsReadyToEdit();
      fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0]);
      await waitFor(() => expect(mockFrom).toHaveBeenCalledTimes(3));
      expect(await screen.findByRole('button', { name: 'Done' })).toBeEnabled();
    });

    it('closes the delete question and shows the real list after a lost reply', async () => {
      queryResults.push({ data: [edited, other], error: null }, lost(), { data: [edited], error: null });
      renderPanel();
      await screen.findByText('Saved worksheets');
      fireEvent.click(screen.getAllByRole('button', { name: /Delete loader worksheet/ })[1]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete worksheet' }));
      await waitFor(() => expect(screen.getAllByRole('button', { name: /Delete loader worksheet/ })).toHaveLength(1));
      expect(screen.queryByText('Delete loader worksheet?')).not.toBeInTheDocument();
    });

    it('says nothing about a read or a finished save after leaving, but reports a failed save', async () => {
      const read = held();
      queryResults.push(read.promise);
      const first = renderPanel();
      first.unmount();
      await act(async () => read.resolve({ data: null, error: { code: '500' } }));
      expect(mockToast).not.toHaveBeenCalled();

      for (const [reply, calls] of [[ok, 0], [{ data: null, error: { code: '500' } }, 1]] as const) {
        const save = held();
        queryResults.push({ data: [edited], error: null }, save.promise);
        const view = renderPanel();
        await openEditor();
        fireEvent.click(saveButton());
        view.unmount();
        mockFrom.mockClear();
        await act(async () => save.resolve(reply));
        expect(mockToast).toHaveBeenCalledTimes(calls);
        expect(mockFrom).not.toHaveBeenCalled();
      }
      expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('after you left its job'));
    });
  });
});
