import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmLoadRequest, MixableJob, RecipeLine } from './mixerTabletApi';

vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

import MixerLoadForm from './MixerLoadForm';
import { proposeRows } from './mixerLoadDraft';

const warehouses = [{ id: 'w-main', name: 'Main Warehouse' }, { id: 'w-shed', name: 'Shed' }];
const products = [{ id: 'p-1', name: 'Herbicide' }, { id: 'p-2', name: 'Adjuvant' }, { id: 'p-3', name: 'Dye' }];
const job = (n: number): MixableJob => ({
  job_id: `job-${n}`, job_number: `J-${n}`, customer_name: 'Acme', field_names: ['North'], rig_id: 'r1', rig_name: 'Rig 1', planned_acres: 40,
  acres_sprayed_to_date: 0, acres_left: 40, latest_mix: [], rig_last_load: null, carried_leftover_gallons: null,
});
const line = (patch: Partial<RecipeLine> = {}): RecipeLine => ({
  id: 'line-1', job_id: 'job-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', unit: 'gal',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null, ...patch,
});
const jug = line({ id: 'line-2', product_id: 'p-2', product_name: 'Adjuvant', rate_per_acre: 0.1, customer_supplied: true, source_label: '(customer)' });

const onConfirm = vi.fn<(request: ConfirmLoadRequest) => void>();
function open(recipe: RecipeLine[], jobs = [job(1)]) {
  render(<MixerLoadForm loadId="abcdef12-0000-0000-0000-000000000000" jobs={jobs} allJobs={jobs} initialRows={proposeRows(jobs, recipe, warehouses).rows}
    recipe={recipe} proposalNote={null} rigs={[{ id: 'r1', name: 'Rig 1' }]} mixerNames={['Sam']} products={products} warehouses={warehouses}
    saving={false} onCancel={() => {}} onConfirm={onConfirm} />);
  fireEvent.change(screen.getByLabelText(/Gallons mixed now/), { target: { value: '300' } });
  fireEvent.change(screen.getByLabelText('Water gallons'), { target: { value: '290' } });
}
const rowsOnForm = () => screen.getAllByLabelText('Tank amount').map((box) => within(box.closest('li')!));
function pick(row: ReturnType<typeof rowsOnForm>[number], name: string) {
  const box = row.getByRole('combobox', { name: 'Product' });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: name } });
  fireEvent.click(row.getByRole('option', { name }));
}
const fill = (value: string) => rowsOnForm().forEach((row) => fireEvent.change(row.getByLabelText('Tank amount'), { target: { value } }));
const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Confirm load' }));

describe('MixerLoadForm: a planned product removed and put back', () => {
  beforeEach(() => { onConfirm.mockReset(); });

  it("picked from the full list, it is its own job line again, so the customer's product takes no CRX stock", () => {
    open([line(), jug]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    pick(rowsOnForm()[1], 'Adjuvant');
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).toEqual({
      product_id: 'p-2', amount: 4, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac',
    });
  });

  it('is offered with one tap, plan hint included', () => {
    open([line(), jug]);
    expect(screen.queryByText('Left off this tank')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    fireEvent.click(screen.getByRole('button', { name: /Adjuvant · J-1 · Acme · Source: \(customer\)/ }));
    expect(rowsOnForm()[1].getByText('Plan: 0.1 gal/ac × 40 ac = 4 gal')).toBeVisible();
  });

  it('planned for two jobs, it must be tapped by job', () => {
    open([line(), { ...line({ id: 'a2', product_id: 'p-2', product_name: 'Adjuvant' }) }, { ...jug, id: 'b2', job_id: 'job-2' }], [job(1), job(2)]);
    screen.getAllByRole('button', { name: 'Remove Adjuvant' }).forEach(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Adjuvant' })[0]));
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    pick(rowsOnForm()[1], 'Adjuvant');
    fireEvent.change(rowsOnForm()[1].getByLabelText('Unit'), { target: { value: 'gal' } });
    fill('4');
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: it is a line of its own on this tank.');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("one job's row on the tank and the other's removed: picking the product never guesses the job (Sol r1 MED 2)", () => {
    open([line(), { ...line({ id: 'a2', product_id: 'p-2', product_name: 'Adjuvant' }) }, { ...jug, id: 'b2', job_id: 'job-2' }], [job(1), job(2)]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Adjuvant' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    pick(rowsOnForm()[2], 'Adjuvant');
    fireEvent.change(rowsOnForm()[2].getByLabelText('Unit'), { target: { value: 'gal' } });
    fill('4');
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: it is a line of its own on this tank.');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('a planned product the catalog no longer sells shows its name and survives a tap in and out', () => {
    open([line({ product_id: 'p-old', product_name: 'Discontinued' })]);
    const box = rowsOnForm()[0].getByRole('combobox', { name: 'Product' });
    expect(box).toHaveValue('Discontinued');
    fireEvent.focus(box);
    fireEvent.blur(box);
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs).toEqual([expect.objectContaining({ product_id: 'p-old', job_chemical_id: 'line-1' })]);
  });

  it('leaves a substitute and an unplanned product as they were', () => {
    open([line(), jug]);
    pick(rowsOnForm()[0], 'Dye');
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    pick(rowsOnForm()[2], 'Dye');
    fireEvent.change(rowsOnForm()[2].getByLabelText('Unit'), { target: { value: 'gal' } });
    fill('4');
    confirm();
    const { inputs } = onConfirm.mock.lastCall![0];
    expect(inputs[0]).toMatchObject({ product_id: 'p-3', substitute_for: 'line-1' });
    expect(inputs[2]).toEqual({ product_id: 'p-3', amount: 4, unit: 'gal', warehouse_id: 'w-main' });
  });
});
