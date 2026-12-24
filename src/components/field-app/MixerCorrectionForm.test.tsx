import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldLoad, LoadInputRequest, MixInput, RecipeLine } from './mixerTabletApi';

const api = vi.hoisted(() => ({ loadRecipe: vi.fn(), loadClosedRecipe: vi.fn() }));
vi.mock('./mixerTabletApi', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));
vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

import MixerCorrectionForm from './MixerCorrectionForm';

const warehouses = [{ id: 'w-main', name: 'Main Warehouse' }, { id: 'w-shed', name: 'Shed' }, { id: 'w-east', name: 'East' }];
const products = [{ id: 'p-1', name: 'Herbicide' }, { id: 'p-2', name: 'Adjuvant' }, { id: 'p-3', name: 'Dye' }];
const saved = (patch: Partial<MixInput> = {}): MixInput => ({
  product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', amount: 10, unit: 'gal', source_label: null,
  customer_supplied: false, warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'job-1', originating_job_chemical_id: 'line-1', ...patch,
});
const line = (patch: Partial<RecipeLine> = {}): RecipeLine => ({
  id: 'line-1', job_id: 'job-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', unit: 'gal',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null, ...patch,
});
const customerAdjuvant = line({ id: 'line-2', product_id: 'p-2', product_name: 'Adjuvant', rate_per_acre: 0.1, customer_supplied: true, source_label: '(customer)' });
const job = (n: number) => ({ job_id: `job-${n}`, job_number: `J-${n}`, customer_name: 'Acme', field_names: ['North'] });
const tank = (inputs: MixInput[], jobs = [job(1)]) => ({
  load_id: 'abcdef12-0000-0000-0000-000000000000', current_revision_id: 'r1', jobs,
  revisions: [{ revision_id: 'r1', revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs }],
}) as unknown as FieldLoad;

const onCorrect = vi.fn<(reason: string, inputs: LoadInputRequest[]) => void>();
async function open(plan: RecipeLine[] | Error, load = tank([saved()])) {
  if (plan instanceof Error) api.loadRecipe.mockRejectedValue(plan);
  else api.loadRecipe.mockImplementation(async ([id]: string[]) => plan.filter((l) => l.job_id === id));
  render(<MixerCorrectionForm load={load} products={products} warehouses={warehouses} saving={false} onCancel={() => {}} onCorrect={onCorrect} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add a product' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Reason for the correction'), { target: { value: 'Left one off' } });
}
const lastRow = () => within(screen.getAllByLabelText('Tank amount').at(-1)!.closest('li')!);
const type = (row: ReturnType<typeof lastRow>, label: string, value: string) => fireEvent.change(row.getByLabelText(label), { target: { value } });
function pickProduct(row: ReturnType<typeof lastRow>, name: string) {
  const box = row.getByRole('combobox', { name: 'Product' });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: name } });
  fireEvent.click(row.getByRole('option', { name }));
}
const add = () => { fireEvent.click(screen.getByRole('button', { name: 'Add a product' })); return lastRow(); };
const place = (row: ReturnType<typeof lastRow>, name: string) => {
  fireEvent.click(row.getByRole('button', { name: /Warehouse/ }));
  fireEvent.click(screen.getByRole('option', { name }));
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
const sent = () => onCorrect.mock.lastCall?.[1];

/** Adds a product from the full list, 3 gal from the shed. */
function addFromList(name: string) {
  const row = add();
  pickProduct(row, name);
  type(row, 'Tank amount', '3');
  type(row, 'Unit', 'gal');
  place(row, 'Shed');
  return row;
}
const ON_TANK = /this product is already on the tank\. Change its amount instead\./;
const refused = (said: string | RegExp) => {
  onCorrect.mockClear();
  save();
  expect(screen.getByRole('alert')).toHaveTextContent(said);
  expect(onCorrect).not.toHaveBeenCalled();
};
/** Taps Save where the plan is read again first. */
const saveNew = async () => { onCorrect.mockClear(); save(); await waitFor(() => expect(onCorrect).toHaveBeenCalled()); };

describe('MixerCorrectionForm: a product left off the tank (#4649)', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });

  it('one tap adds a planned product under its own job line, amount blank, so the database keeps its Customer source', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: /Adjuvant · J-1 · Acme · Source: \(customer\)/ }));
    expect(screen.queryByText('Left off this tank')).toBeNull();
    const row = lastRow();
    expect(row.getByLabelText('Tank amount')).toHaveValue('');
    expect(row.getByLabelText('Tank amount')).toHaveAttribute('inputmode', 'decimal');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: enter the amount put in the tank (more than 0).');
    type(row, 'Tank amount', '0');
    save();
    expect(onCorrect).not.toHaveBeenCalled();
    type(row, 'Tank amount', '4');
    await saveNew();
    expect(sent()).toEqual([
      { product_id: 'p-1', amount: 10, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-1', rate_per_acre: 0.25, rate_unit: 'gal/ac' },
      { product_id: 'p-2', amount: 4, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac' },
    ]);
  });

  it('picking the planned product from the full list links its line too, and a second pick starts the row over', async () => {
    await open([line(), customerAdjuvant]);
    const row = add();
    pickProduct(row, 'Adjuvant');
    expect(row.getByText(/Source: \(customer\)/)).toBeVisible();
    pickProduct(row, 'Dye');
    // Not "a substitute for the adjuvant": the first pick was a slip.
    expect(row.getByText('Added product: not on the plan')).toBeVisible();
    type(row, 'Tank amount', '2');
    type(row, 'Unit', 'gal');
    await saveNew();
    expect(sent()?.[1]).toEqual({ product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main' });
  });

  it('asks for the unit, product and amount like a new tank', async () => {
    await open([line()]);
    const row = add();
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Row 2: pick a product.');
    pickProduct(row, 'Dye');
    type(row, 'Tank amount', '2');
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: enter the unit (for example gal or fl oz).');
    type(row, 'Unit', 'gal/ac');
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: enter the tank total unit, not a per-acre rate.');
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it('keeps an amount and unit typed before the product was picked', async () => {
    await open([line(), customerAdjuvant]);
    const row = add();
    type(row, 'Tank amount', '64');
    type(row, 'Unit', 'fl oz');
    pickProduct(row, 'Adjuvant');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ product_id: 'p-2', amount: 64, unit: 'fl oz', job_chemical_id: 'line-2' });
  });

  it('removes an added row, and a removed saved product can be put back as itself', async () => {
    await open([line()]);
    add();
    fireEvent.click(screen.getByRole('button', { name: 'Remove this product' }));
    expect(screen.getAllByLabelText('Tank amount')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Herbicide' }));
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Add at least one product.');
    fireEvent.click(screen.getByRole('button', { name: /Herbicide · J-1/ }));
    type(lastRow(), 'Tank amount', '9');
    await saveNew();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-1', amount: 9, job_chemical_id: 'line-1' })]);
  });

  it('a product planned for two jobs on the tank must be tapped by job', async () => {
    const two = [line({ id: 'a2', product_id: 'p-2', product_name: 'Adjuvant' }), line({ id: 'b2', job_id: 'job-2', product_id: 'p-2', product_name: 'Adjuvant', customer_supplied: true, source_label: '(customer)' })];
    await open(two, tank([saved()], [job(1), job(2)]));
    const row = add();
    pickProduct(row, 'Adjuvant');
    type(row, 'Tank amount', '3');
    type(row, 'Unit', 'gal');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: it is a line of its own on this tank. Remove this row and tap it under “Left off this tank”.');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    fireEvent.click(screen.getByRole('button', { name: /Adjuvant · J-2/ }));
    type(lastRow(), 'Tank amount', '3');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ product_id: 'p-2', job_id: 'job-2', job_chemical_id: 'b2' });
  });

  it('a tank corrected to water only takes the products that went in; the zero row may stay at 0', async () => {
    await open([line(), customerAdjuvant], tank([saved({ amount: 0 })]));
    fireEvent.click(screen.getByRole('button', { name: /Adjuvant · J-1/ }));
    type(lastRow(), 'Tank amount', '4');
    await saveNew();
    expect(sent()?.map((i) => [i.product_id, i.amount])).toEqual([['p-1', 0], ['p-2', 4]]);
  });

  it('waits for a readable plan before an unplanned product can be saved, keeping what was typed', async () => {
    await open(new Error('timeout'));
    const row = add();
    pickProduct(row, 'Dye');
    type(row, 'Tank amount', '2');
    type(row, 'Unit', 'gal');
    expect(screen.getByRole('button', { name: 'Save correction' })).toBeDisabled();
    api.loadRecipe.mockResolvedValue([line()]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save correction' })).toBeEnabled());
    await saveNew();
    expect(sent()?.[1]).toEqual({ product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main' });
  });

  it("the office's correction of a closed job reads the job's lines directly", async () => {
    api.loadClosedRecipe.mockResolvedValue([line(), customerAdjuvant]);
    await open(new Error('JOB_NOT_MIXABLE: This job is not an open batch job.'));
    expect(api.loadClosedRecipe).toHaveBeenCalledWith('job-1');
    expect(screen.getByRole('button', { name: /Adjuvant · J-1 · Acme · Source: \(customer\)/ })).toBeEnabled();
  });

  it('a saved row changed to a planned product becomes that line, not a CRX substitute, and can go back', async () => {
    await open([line(), customerAdjuvant]);
    const row = lastRow();
    pickProduct(row, 'Adjuvant');
    expect(row.getByText(/Source: \(customer\)/)).toBeVisible();
    await saveNew();
    expect(sent()).toEqual([{ product_id: 'p-2', amount: 10, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac' }]);
    // A product no job planned is a substitute for the row's own first line, not for the one just picked.
    pickProduct(row, 'Dye');
    await saveNew();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-3', substitute_for: 'line-1' });
    pickProduct(row, 'Herbicide');
    await saveNew();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-1', job_chemical_id: 'line-1' });
    expect(sent()?.[0]).not.toHaveProperty('substitute_for');
  });

  it('a saved row changed to a product two jobs planned must be tapped by job', async () => {
    const two = [line(), line({ id: 'a2', product_id: 'p-2', product_name: 'Adjuvant' }), { ...customerAdjuvant, id: 'b2', job_id: 'job-2' }];
    await open(two, tank([saved()], [job(1), job(2)]));
    pickProduct(lastRow(), 'Adjuvant');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: it is a line of its own on this tank. Remove this row and tap it under “Left off this tank”.');
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it('two planned lines of one product can both be added when the tank has neither', async () => {
    await open([line(), line({ id: 'line-1b', customer_supplied: true, source_label: '(customer)' })], tank([saved({ product_id: 'p-3', product_name: 'Dye', originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })]));
    fireEvent.click(screen.getByRole('button', { name: /Herbicide · J-1 · Acme$/ }));
    type(lastRow(), 'Tank amount', '3');
    fireEvent.click(screen.getByRole('button', { name: /Herbicide · J-1 · Acme · Source/ }));
    type(lastRow(), 'Tank amount', '4');
    await saveNew();
    expect(sent()?.slice(1).map((i) => [i.job_chemical_id, i.amount])).toEqual([['line-1', 3], ['line-1b', 4]]);
  });

  it('keeps the warehouse and unit chosen before the product was picked', async () => {
    await open([line(), customerAdjuvant]);
    const row = add();
    place(row, 'Shed');
    type(row, 'Unit', 'qt');
    pickProduct(row, 'Adjuvant');
    type(row, 'Tank amount', '4');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ job_chemical_id: 'line-2', warehouse_id: 'w-shed', unit: 'qt' });
  });

  it('a product the catalog no longer sells keeps its name, survives a tap in and out, and can be picked back', async () => {
    await open([line()], tank([saved({ product_id: 'p-old', product_name: 'Discontinued' })]));
    const row = lastRow();
    const box = row.getByRole('combobox', { name: 'Product' });
    expect(box).toHaveValue('Discontinued');
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(box).toHaveValue('Discontinued');
    pickProduct(row, 'Dye');
    pickProduct(row, 'Discontinued');
    await saveNew();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-old', amount: 10, job_chemical_id: 'line-1' })]);
  });

  it('an untouched warehouse still follows the planned line', async () => {
    await open([line(), { ...customerAdjuvant, warehouse: 'Shed' }]);
    const row = add();
    pickProduct(row, 'Adjuvant');
    type(row, 'Tank amount', '4');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ job_chemical_id: 'line-2', warehouse_id: 'w-shed' });
  });

  // The database gives an unnamed row the supplier, job and rate of an earlier row of that product (Sol r1 HIGH 1).
  it.each([
    ['ordinary stock', saved()],
    ["the customer's own", saved({ customer_supplied: true, source_label: '(customer)' })],
    ['a named supplier', saved({ source_label: 'Vendor A' })],
    ['a row off the plan', saved({ originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })],
  ])('never adds a second row of a product the tank has as %s, whatever the warehouse', async (_name, input) => {
    await open([], tank([input]));
    addFromList('Herbicide');
    refused(ON_TANK);
  });

  it('never adds an unplanned product twice, nor changes a row off the plan to a product another row has', async () => {
    await open([], tank([saved({ originating_job_id: null, originating_job_chemical_id: null }), saved({ product_id: 'p-2', product_name: 'Adjuvant', originating_job_chemical_id: 'line-2' })]));
    addFromList('Dye');
    addFromList('Dye');
    refused(ON_TANK);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    pickProduct(within(screen.getAllByLabelText('Tank amount')[0].closest('li')!), 'Adjuvant');
    refused(ON_TANK);
  });

  it('a planned row may become a substitute of a product already on the tank: it names its line, so nothing is guessed', async () => {
    await open([line(), customerAdjuvant], tank([saved(), saved({ product_id: 'p-2', product_name: 'Adjuvant', customer_supplied: true, source_label: '(customer)', originating_job_chemical_id: 'line-2' })]));
    pickProduct(lastRow(), 'Herbicide');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ product_id: 'p-1', substitute_for: 'line-2' });
    expect(sent()?.[1]).not.toHaveProperty('job_chemical_id');
  });

  it("a substitute put back to its line's own product is stopped when that job has the product on another row", async () => {
    await open([line(), line({ id: 'line-1b', customer_supplied: true, source_label: '(customer)' })],
      tank([saved(), saved({ product_id: 'p-3', product_name: 'Dye', originating_job_chemical_id: 'line-1b', substitute_for: 'line-1b' })]));
    pickProduct(lastRow(), 'Herbicide');
    refused(ON_TANK);
  });

  it('keeps the rows of a tank that already has a product twice, and corrects their amounts', async () => {
    await open([line()], tank([saved(), saved({ originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null, warehouse: 'Shed', warehouse_id: 'w-shed' })]));
    type(lastRow(), 'Tank amount', '7');
    await saveNew();
    expect(sent()).toEqual([
      expect.objectContaining({ product_id: 'p-1', amount: 10, job_chemical_id: 'line-1' }),
      { product_id: 'p-1', amount: 7, unit: 'gal', warehouse_id: 'w-shed' },
    ]);
  });

  it('a second planned line of a product that job already has on the tank is not offered; the same product of another job is', async () => {
    await open([line(), line({ id: 'line-1b', customer_supplied: true, source_label: '(customer)' }), line({ id: 'b1', job_id: 'job-2', source_label: 'Vendor B' })], tank([saved()], [job(1), job(2)]));
    const offered = within(screen.getByRole('group', { name: 'Left off this tank' })).getAllByRole('button');
    expect(offered.map((b) => b.textContent)).toEqual(['Herbicide · J-2 · Acme · Source: Vendor B']);
    fireEvent.click(offered[0]);
    type(lastRow(), 'Tank amount', '3');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ job_id: 'job-2', job_chemical_id: 'b1', amount: 3 });
  });

  it('picking the same product again on a saved row off the plan finds its one missed line (Sol r1 MED 3)', async () => {
    await open([customerAdjuvant], tank([saved({ product_id: 'p-2', product_name: 'Adjuvant', originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })]));
    pickProduct(lastRow(), 'Adjuvant');
    expect(lastRow().getByText(/Source: \(customer\)/)).toBeVisible();
    await saveNew();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-2', amount: 10, job_chemical_id: 'line-2' })]);
  });

  it("offers a line a substitute stands for once a row needs it tapped (Sol r1 MED 4)", async () => {
    const dyeA = line({ id: 'a3', product_id: 'p-3', product_name: 'Dye' });
    await open([dyeA, line({ id: 'b3', job_id: 'job-2', product_id: 'p-3', product_name: 'Dye' })],
      tank([saved({ product_id: 'p-2', product_name: 'Adjuvant', originating_job_chemical_id: 'a3', substitute_for: 'a3' })], [job(1), job(2)]));
    expect(screen.queryByRole('button', { name: /Dye · J-1/ })).toBeNull();
    addFromList('Dye');
    refused(/Dye: it is a line of its own on this tank/);
    fireEvent.click(screen.getByRole('button', { name: /Dye · J-1/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[0]);
    type(lastRow(), 'Tank amount', '2');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ product_id: 'p-3', job_chemical_id: 'a3' });
  });

  it('a typed amount does not lock a unit nobody touched, and a picked warehouse survives another pick (Sol r1 MED 5, 6)', async () => {
    await open([line(), { ...customerAdjuvant, warehouse: 'East' }, line({ id: 'line-3', product_id: 'p-3', product_name: 'Dye', rate_unit: 'fl oz/ac', unit: 'fl oz' })]);
    const row = add();
    pickProduct(row, 'Adjuvant');
    type(row, 'Tank amount', '4');
    pickProduct(row, 'Dye');
    expect(row.getByLabelText('Unit')).toHaveValue('fl oz');
    place(row, 'Shed');
    pickProduct(row, 'Adjuvant');
    pickProduct(row, 'Dye');
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ job_chemical_id: 'line-3', amount: 4, unit: 'fl oz', warehouse_id: 'w-shed' });
  });

  it('two lines that would read the same also show their warehouse and rate (Sol r1 LOW 12)', async () => {
    const dye = line({ id: 'd1', product_id: 'p-3', product_name: 'Dye' });
    await open([line(), customerAdjuvant, dye, { ...dye, id: 'd2', warehouse: 'Shed', rate_per_acre: 0.5 }]);
    expect(within(screen.getByRole('group', { name: 'Left off this tank' })).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Adjuvant · J-1 · Acme · Source: (customer)', 'Dye · J-1 · Acme · Main Warehouse · 0.25 gal/ac', 'Dye · J-1 · Acme · Shed · 0.5 gal/ac',
    ]);
  });

  it('a plan the office changed meanwhile is shown, and the save asked for again (Sol r1 MED 7)', async () => {
    await open([line()]);
    addFromList('Adjuvant');
    // The office saves the job: every line gets a new id, and the adjuvant is now planned as the customer's own.
    const now = [line({ id: 'line-9', saved_at: 'later' }), { ...customerAdjuvant, id: 'line-10', saved_at: 'later' }];
    api.loadRecipe.mockResolvedValue(now);
    save();
    expect(await screen.findByText(/The office changed the job plan while this was open, so nothing was saved yet/)).toBeVisible();
    expect(onCorrect).not.toHaveBeenCalled();
    expect(lastRow().getByText(/Source: \(customer\)/)).toBeVisible();
    await saveNew();
    expect(sent()?.[1]).toMatchObject({ product_id: 'p-2', amount: 3, job_chemical_id: 'line-10', warehouse_id: 'w-shed' });
    expect(sent()?.[0]).toMatchObject({ job_chemical_id: 'line-1' });
  });

  it('a plan that cannot be read again at save keeps the rows and sends nothing; an amount alone needs no plan', async () => {
    await open([line()]);
    type(lastRow(), 'Tank amount', '9');
    api.loadRecipe.mockRejectedValue(new Error('timeout'));
    await saveNew();
    expect(sent()?.[0]).toMatchObject({ amount: 9 });
    onCorrect.mockClear();
    addFromList('Dye');
    save();
    expect(await screen.findByText(/The job plan could not be read/)).toBeVisible();
    expect(onCorrect).not.toHaveBeenCalled();
    expect(lastRow().getByLabelText('Tank amount')).toHaveValue('3');
  });

  it('an amount can be corrected on a row whose warehouse has closed since; another product cannot use it', async () => {
    await open([line()], tank([saved({ warehouse: 'Old Barn', warehouse_id: 'w-old' })]));
    expect(lastRow().getByRole('button', { name: /Warehouse/ })).toHaveTextContent('Old Barn (closed)');
    type(lastRow(), 'Tank amount', '9');
    await saveNew();
    expect(sent()?.[0]).toMatchObject({ amount: 9, job_chemical_id: 'line-1' });
    // Left unnamed, the database keeps the saved row's own warehouse.
    expect(sent()?.[0]).not.toHaveProperty('warehouse_id');
    pickProduct(lastRow(), 'Dye');
    await saveNew();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-3', warehouse_id: 'w-old' });
  });
});
