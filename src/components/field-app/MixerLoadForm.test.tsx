import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmLoadRequest, FieldLoad, MixInput, MixableJob, RecipeLine } from './mixerTabletApi';

vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

const loadRigCarryIn = vi.hoisted(() => vi.fn());
vi.mock('./mixerTabletApi', async (importOriginal) => ({ ...(await importOriginal<object>()), loadRigCarryIn }));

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
  const form = (rigs = [{ id: 'r1', name: 'Rig 1' }]) => (<MixerLoadForm loadId="abcdef12-0000-0000-0000-000000000000" jobs={jobs} jobsRead={1} initialRows={proposeRows(jobs, recipe, warehouses).rows}
    recipe={recipe} proposalNote={null} rigs={rigs} mixerNames={['Sam']} products={products} warehouses={warehouses}
    saving={false} onCancel={() => {}} onConfirm={onConfirm} />);
  const { rerender } = render(form());
  fireEvent.change(screen.getByLabelText(/Gallons mixed now/), { target: { value: '300' } });
  fireEvent.change(screen.getByLabelText('Water gallons'), { target: { value: '290' } });
  return { showRigs: (rigs: { id: string; name: string }[]) => rerender(form(rigs)) };
}
const rowsOnForm = () => screen.getAllByLabelText('Tank amount').map((box) => within(box.closest('li')!));
function pick(row: ReturnType<typeof rowsOnForm>[number], name: string) {
  const box = row.getByRole('combobox', { name: 'Product' });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: name } });
  fireEvent.click(row.getByRole('option', { name }));
}
const fill = (value: string) => rowsOnForm().forEach((row) => fireEvent.change(row.getByLabelText('Tank amount'), { target: { value } }));
const pickRig = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: /Rig$/ }));
  fireEvent.click(screen.getByRole('option', { name }));
};
const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Confirm load' }));

describe('MixerLoadForm: a planned product removed and put back', () => {
  beforeEach(() => {
    onConfirm.mockReset();
    loadRigCarryIn.mockReset().mockResolvedValue({ reason: 'NO_EARLIER_LOAD', gallons: 0, leftover_is_current: null, products: [] });
  });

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

  it('a rig taken out of use while the form is open is cleared and picked again; what was typed stays', async () => {
    const { showRigs } = open([line()]);
    fill('4');
    expect(await screen.findByText(/^No earlier load is recorded/)).toBeVisible();
    showRigs([{ id: 'r2', name: 'Rig 2' }]);
    expect(screen.queryByText(/^No earlier load is recorded/)).toBeNull();
    expect(screen.getByLabelText('Tank amount')).toHaveValue('4');
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('300');
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick the rig this tank is on.');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('a rig that left the list and came back is not picked by itself', async () => {
    const { showRigs } = open([line()]);
    fill('4');
    showRigs([{ id: 'r2', name: 'Rig 2' }]);
    showRigs([{ id: 'r1', name: 'Rig 1' }, { id: 'r2', name: 'Rig 2' }]);
    expect(screen.getByText('The rig you picked is no longer in use. Pick the rig this tank is on.')).toBeVisible();
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick the rig this tank is on.');
    expect(onConfirm).not.toHaveBeenCalled();
    pickRig('Rig 1');
    expect(screen.queryByText(/^The rig you picked is no longer in use/)).toBeNull();
    confirm();
    expect(onConfirm.mock.lastCall?.[0].vehicleId).toBe('r1');
  });

  it('the picked rig can be read again without picking it', async () => {
    const answer = (gallons: number) => ({ reason: 'CARRIED', gallons, leftover_is_current: true, products: [] });
    loadRigCarryIn.mockResolvedValue(answer(60));
    open([line()]);
    expect(await screen.findByText(/60 gal carried in/)).toBeVisible();
    loadRigCarryIn.mockResolvedValue(answer(20));
    fireEvent.click(screen.getByRole('button', { name: 'Check the rig again' }));
    expect(await screen.findByText(/20 gal carried in/)).toBeVisible();
    expect(screen.queryByText(/60 gal carried in/)).toBeNull();
    expect(loadRigCarryIn).toHaveBeenCalledTimes(2);
  });

  it('a rig the database says is not in use is cleared, though the list still has it, and what was typed stays', async () => {
    loadRigCarryIn.mockRejectedValue({ code: 'P0001', message: 'FIELD_LOAD_RIG_INVALID: select an active rig' });
    open([line()]);
    fill('4');
    expect(await screen.findByText('The rig you picked is no longer in use. Pick the rig this tank is on.')).toBeVisible();
    confirm();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick the rig this tank is on.');
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Tank amount')).toHaveValue('4');
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('300');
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

// Mason, 2026-12-26: a new tank asks what a correction asks. It warns, and never blocks.
describe('MixerLoadForm: a product the new tank already has', () => {
  beforeEach(() => { onConfirm.mockReset(); });
  const dyeLine = line({ id: 'line-3', product_id: 'p-3', product_name: 'Dye' });
  const question = () => within(screen.getByRole('alertdialog'));
  const type = (at: number, label: string, value: string) => fireEvent.change(rowsOnForm().at(at)!.getByLabelText(label), { target: { value } });
  const names = () => rowsOnForm().map((row) => row.getByRole<HTMLInputElement>('combobox', { name: 'Product' }).value);
  const addProduct = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Add a product' }));
    pick(rowsOnForm().at(-1)!, name);
  };
  const sent = () => onConfirm.mock.lastCall?.[0].inputs.map((i) => [i.product_id, i.amount, i.job_chemical_id]);

  it('Add more puts on a second row that counts on top, and goes to its amount', async () => {
    open([line()]);
    type(0, 'Tank amount', '8');
    addProduct('Herbicide');
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('Herbicide is already on this tank');
    expect(question().getByText('Already on this tank: 8 gal. Add more, or fix that row?')).toBeVisible();
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(rowsOnForm()[1].getByLabelText('Tank amount')).toHaveFocus());
    type(1, 'Tank amount', '8');
    type(1, 'Unit', 'gal');
    confirm();
    expect(sent()).toHaveLength(2);
    expect(sent()).toEqual(expect.arrayContaining([['p-1', 8, 'line-1'], ['p-1', 8, undefined]]));
  });

  it('Go to that row takes the empty row off and leaves the one row at its amount', async () => {
    open([line()]);
    type(0, 'Tank amount', '8');
    addProduct('Herbicide');
    expect(question().getByText('If you go to that row instead: the row you were filling in comes off and is not saved.')).toBeVisible();
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    await waitFor(() => expect(rowsOnForm()[0].getByLabelText('Tank amount')).toHaveFocus());
    confirm();
    expect(sent()).toEqual([['p-1', 8, 'line-1']]);
  });

  it("changing a row's product to one that is on: the row stays as it was unless the mixer adds more", () => {
    open([line(), dyeLine]);
    type(0, 'Tank amount', '8');
    type(1, 'Tank amount', '2');
    pick(rowsOnForm()[1], 'Herbicide');
    expect(question().getByText('If you go to that row instead: the row you were changing stays Dye, 2 gal. Remove it if it was not added.')).toBeVisible();
    expect(question().getByText(/^To add: 2 gal · J-1 · Acme · Substitute for Dye/)).toBeVisible();
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    expect(names()).toEqual(['Herbicide', 'Dye']);
    pick(rowsOnForm()[1], 'Herbicide');
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    confirm();
    expect(onConfirm.mock.lastCall?.[0].inputs).toContainEqual(expect.objectContaining({ product_id: 'p-1', amount: 2, substitute_for: 'line-3' }));
  });

  it('a planned line put on from its button asks too, and the button says the tank has it', () => {
    const before = { saved_at: '2026-12-01T10:00:00Z' };
    // The last tank had the first line only, so the second one is offered.
    open([line(before), { ...line(before), id: 'line-1b', customer_supplied: true, source_label: '(customer)' }], [repeat([again({})])]);
    type(0, 'Tank amount', '8');
    fireEvent.click(screen.getByRole('button', { name: 'Herbicide · J-1 · Acme · Source: (customer) · Already on this tank' }));
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    type(1, 'Tank amount', '3');
    confirm();
    expect(sent()).toEqual(expect.arrayContaining([['p-1', 8, 'line-1'], ['p-1', 3, 'line-1b']]));
  });

  it('a removed row put back asks when its product was put on again meanwhile', () => {
    open([line(), dyeLine]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    addProduct('Dye');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dye · J-1 · Acme · Already on this tank' }));
    expect(question().getByText('Already on this tank: no amount entered yet. Add more, or fix that row?')).toBeVisible();
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    expect(names()).toEqual(['Herbicide', 'Dye']);
  });

  it('one product planned for two jobs on a shared tank does not ask; adding it a third time names both rows', () => {
    open([line(), line({ id: 'b1', job_id: 'job-2' })], [job(1), job(2)]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    type(0, 'Tank amount', '8');
    type(1, 'Tank amount', '5');
    confirm();
    expect(sent()).toHaveLength(2);
    addProduct('Herbicide');
    expect(question().getByText('Already on this tank: 8 gal and 5 gal. Add more, or fix one of those rows?')).toBeVisible();
  });

  it('a product that is not on the tank does not ask, also in place of another', () => {
    open([line()]);
    addProduct('Dye');
    pick(rowsOnForm()[1], 'Adjuvant');
    pick(rowsOnForm()[0], 'Dye');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(names()).toEqual(['Dye', 'Adjuvant']);
  });

  it('closing the question changes nothing, and the box does not show the product that was not put on', () => {
    open([line()]);
    addProduct('Herbicide');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(names()).toEqual(['Herbicide', '']);
  });
});
