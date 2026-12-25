import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmLoadRequest, FieldLoad, MixInput, MixableJob, RecipeLine } from './mixerTabletApi';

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
const again = (input: Partial<MixInput>): MixInput => ({
  product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', amount: 10, unit: 'gal', source_label: null, customer_supplied: false,
  warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'job-1', originating_job_chemical_id: 'line-1', substitute_for: null, ...input,
});
/** A job whose last tank held these rows, on the plan as it still is. */
const repeat = (inputs: MixInput[]): MixableJob => ({ ...job(1), rig_last_load: {
  load_id: 'last', confirmed_at: '2026-12-02T10:00:00Z', current_revision_id: 'r1', revisions: [{ revision_id: 'r1', revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs }],
} as unknown as FieldLoad });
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

  it("one tap puts back the row it was, plan hint included, so the customer's product takes no CRX stock", () => {
    open([line(), jug]);
    expect(screen.queryByText('Planned for this tank, but not listed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Adjuvant · J-1 · Acme · Source: (customer)' }));
    expect(rowsOnForm()[1].getByText('Plan: 0.1 gal/ac × 40 ac = 4 gal')).toBeVisible();
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).toEqual({
      product_id: 'p-2', amount: 4, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac',
    });
  });

  it("when the last tank's substitute is taken off, its planned product has its button again", () => {
    const tank = repeat([again({}), again({ product_id: 'p-3', product_name: 'Dye', originating_job_chemical_id: 'line-2', substitute_for: 'line-2', rate_per_acre: 0.1 })]);
    const before = { saved_at: '2026-12-01T10:00:00Z' };
    open([line(before), { ...jug, ...before }], [tank]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Planned for this tank, but not listed' })).getByRole('button', { name: /^Adjuvant/ }));
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs).toContainEqual(expect.objectContaining({ product_id: 'p-2', job_chemical_id: 'line-2' }));
  });

  it("a job's rig that is no longer in use is picked again, never sent while its box shows nothing", () => {
    open([line()], [{ ...job(1), rig_id: 'r-old', rig_name: 'Old rig' }]);
    fill('4');
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick the rig this tank is on.');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('planned for two jobs, each has its own button', () => {
    open([line(), line({ id: 'a2', product_id: 'p-2', product_name: 'Adjuvant' }), { ...jug, id: 'b2', job_id: 'job-2' }], [job(1), job(2)]);
    screen.getAllByRole('button', { name: 'Remove Adjuvant' }).forEach(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Adjuvant' })[0]));
    fireEvent.click(screen.getByRole('button', { name: /Adjuvant · J-2/ }));
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).toMatchObject({ product_id: 'p-2', job_id: 'job-2', job_chemical_id: 'b2' });
    expect(screen.getByRole('button', { name: /Adjuvant · J-1/ })).toBeEnabled();
  });

  it('a line someone substituted for is not offered, and the product can be changed back on its row', () => {
    open([line(), jug]);
    pick(rowsOnForm()[1], 'Dye');
    expect(screen.queryByText('Planned for this tank, but not listed')).toBeNull();
    pick(rowsOnForm()[1], 'Adjuvant');
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).toMatchObject({ product_id: 'p-2', job_chemical_id: 'line-2' });
  });

  it('a planned product the catalog no longer sells shows its name and survives a tap in and out', () => {
    open([line({ product_id: 'p-old', product_name: 'Discontinued' })]);
    const box = rowsOnForm()[0].getByRole('combobox', { name: 'Product' });
    expect(box).toHaveValue('Discontinued (not in the product list)');
    fireEvent.focus(box);
    fireEvent.blur(box);
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs).toEqual([expect.objectContaining({ product_id: 'p-old', job_chemical_id: 'line-1' })]);
  });

  const old = { saved_at: '2026-12-01T10:00:00Z' };
  it("on a repeat tank, a row put back keeps the last tank's warehouse, not the plan's", () => {
    open([line(old), { ...jug, ...old, customer_supplied: false, source_label: null }],
      [repeat([again({}), again({ product_id: 'p-2', product_name: 'Adjuvant', rate_per_acre: 0.1, warehouse: 'Shed', warehouse_id: 'w-shed', originating_job_chemical_id: 'line-2' })])]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    expect(screen.queryByText('Planned for this tank, but not listed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant · J-1/ }));
    expect(rowsOnForm()[1].getByRole('button', { name: /Warehouse/ })).toHaveTextContent('Shed');
    fill('4');
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).toMatchObject({ product_id: 'p-2', job_chemical_id: 'line-2', warehouse_id: 'w-shed' });
    expect(onConfirm.mock.lastCall?.[0].inputs[1]).not.toHaveProperty('saved_input_id');
  });

  it("an old product from the last tank is not offered beside the active one of the same name on other rows", () => {
    open([line(old)], [repeat([again({}), again({ product_id: 'p-old', product_name: 'Dye', originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })])]);
    const offered = (row: ReturnType<typeof rowsOnForm>[number]) => {
      const box = row.getByRole('combobox', { name: 'Product' });
      fireEvent.focus(box);
      fireEvent.change(box, { target: { value: 'Dye' } });
      return row.queryAllByRole('option').map((o) => o.textContent);
    };
    expect(offered(rowsOnForm()[1])).toEqual(['Dye (not in the product list)', 'Dye']);
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    expect(offered(rowsOnForm()[2])).toEqual(['Dye']);
  });

  it('a product the last tank held on two rows that read the same is listed once; a different source stays', () => {
    const dye = again({ product_id: 'p-3', product_name: 'Dye', originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null });
    open([line(old)], [repeat([again({}), { ...dye, amount: 7 }, { ...dye, amount: 3 }, { ...dye, warehouse: 'Shed', warehouse_id: 'w-shed' }])]);
    expect(rowsOnForm().map((row) => row.getByRole<HTMLInputElement>('combobox', { name: 'Product' }).value)).toEqual(['Herbicide', 'Dye', 'Dye']);
  });
});
