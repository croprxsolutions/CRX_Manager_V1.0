import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldLoad, MixInput, RecipeLine } from './mixerTabletApi';

const loadRecipe = vi.fn();
vi.mock('./mixerTabletApi', async (importOriginal) => ({ ...(await importOriginal<object>()), loadRecipe: (...args: unknown[]) => loadRecipe(...args) }));
vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

import MixerLoadView from './MixerLoadView';
import { LEFTOVER_LABELS } from './mixerLoadDraft';

const input: MixInput = {
  input_id: 'in-1',
  product_id: 'p-2', product_name: 'Swapped', rate_per_acre: 1, rate_unit: 'pt/ac', amount: 3, unit: 'pt', source_label: null,
  customer_supplied: false, warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'job-1', originating_job_chemical_id: 'line-1', substitute_for: 'line-1',
};
const load = {
  load_id: 'abcdef12-0000-0000-0000-000000000000', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-05T10:00:00Z',
  finished_gallons: 100, water_gallons: 90, carried_in_gallons: 0, leftover_gallons: null, leftover_disposition: 'none', current_revision_id: 'r1',
  requires_review: false, review_flags: [], carried_in_mix: [], vehicle_id: 'v1',
  jobs: [{ job_id: 'job-1', job_number: 'J-1', customer_name: 'Acme', field_names: ['North'] }],
  revisions: [{ revision_id: 'r1', revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs: [input] }],
} as FieldLoad;
const planLine: RecipeLine = {
  id: 'line-1', job_id: 'job-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 1, rate_unit: 'pt/ac', unit: 'pt',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null,
};

function open(shown = load) {
  render(<MixerLoadView load={shown} products={[]} warehouses={[{ id: 'w-main', name: 'Main Warehouse' }]} saving={false} leftoverMayBeOld={false} backLabel="Back to jobs" onBack={() => {}} onStartCorrection={(start) => start()} onCorrect={() => {}} onCancelCorrection={() => {}} onDismissTyped={() => {}} onLeftover={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /correct load/i }));
}

describe('MixerLoadView correction plan read', () => {
  beforeEach(() => { loadRecipe.mockReset(); });

  it('keeps the product of a substitute row as it is when the plan read fails, until a retry works; its amount can change (mr-c, Sol r4 MED 2)', async () => {
    loadRecipe.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue([planLine]);
    open();
    await screen.findByText(/plan could not be read/i);
    expect(screen.getByRole('combobox', { name: 'Product' })).toBeDisabled();
    expect(screen.getByLabelText('Tank amount')).toBeEnabled();
    expect(screen.getByRole('button', { name: /save correction/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Product' })).toBeEnabled());
    expect(screen.queryByText(/plan could not be read/i)).toBeNull();
  });

  it('lets a substitute on a closed job whose plan cannot be read change its amount, but not its product (Sol)', async () => {
    loadRecipe.mockRejectedValue(new Error('JOB_NOT_MIXABLE: this job is closed'));
    open();
    const save = screen.getByRole('button', { name: /save correction/i });
    await waitFor(() => expect(save).toBeEnabled());
    await screen.findByText(/plan could not be read/i);
    expect(screen.getByRole('combobox', { name: 'Product' })).toBeDisabled();
    fireEvent.change(screen.getByDisplayValue('3'), { target: { value: '4' } });
    expect(save).toBeEnabled();
  });

  it('keeps an unsaved leftover when a correction is opened and cancelled (Sol)', async () => {
    loadRecipe.mockResolvedValue([planLine]);
    open({ ...load, leftover_disposition: null });
    fireEvent.click(screen.getByRole('button', { name: /cancel correction/i }));
    fireEvent.click(screen.getByRole('button', { name: LEFTOVER_LABELS.carried }));
    fireEvent.change(screen.getByLabelText('Gallons left'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /correct load/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel correction/i }));
    expect(screen.getByRole('button', { name: LEFTOVER_LABELS.carried })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Gallons left')).toHaveValue('25');
  });

  it('ignores a plan read from an earlier opening of the correction (mr-b)', async () => {
    const resolvers: ((lines: RecipeLine[]) => void)[] = [];
    loadRecipe.mockImplementation(() => new Promise<RecipeLine[]>((resolve) => { resolvers.push(resolve); }));
    open();
    fireEvent.click(screen.getByRole('button', { name: /cancel correction/i }));
    fireEvent.click(screen.getByRole('button', { name: /correct load/i }));
    expect(resolvers).toHaveLength(2);
    await act(async () => { resolvers[0]([planLine]); });
    // Only the second opening's own read may unlock the rows.
    expect(screen.getByRole('combobox', { name: 'Product' })).toBeDisabled();
    await act(async () => { resolvers[1]([planLine]); });
    expect(screen.getByRole('combobox', { name: 'Product' })).toBeEnabled();
  });
});

it('the carried-in estimate of a saved tank: a trace is not 0, a missing amount says so, a product corrected to zero is gone', () => {
  const mix = (product_name: string, amount: number | null, customer_supplied = false) => ({ ...input, product_name, amount, unit: 'Gal', customer_supplied });
  open({ ...load, carried_in_gallons: 60, carried_in_mix: [mix('Atrazine', 1.5), mix('Dicamba', 0.004), mix('Glyphosate', 2, true), mix('Oil', null), mix('Dye', 0)] });
  expect(screen.getByText(/^Carried-in mix/)).toHaveTextContent(
    "Carried-in mix (estimate): Atrazine: 1.5 Gal, Dicamba: less than 0.01 Gal, Glyphosate (customer's own): 2 Gal, Oil: amount not known");
});
