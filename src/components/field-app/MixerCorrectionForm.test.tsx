import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldLoad, LoadInputRequest, MixInput, RecipeLine } from './mixerTabletApi';

const api = vi.hoisted(() => ({ loadRecipe: vi.fn(), loadClosedRecipe: vi.fn() }));
vi.mock('./mixerTabletApi', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));
vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: {}, assertRpcResult: <T,>(data: T) => data }));

import MixerCorrectionForm from './MixerCorrectionForm';

const warehouses = [{ id: 'w-main', name: 'Main Warehouse' }, { id: 'w-shed', name: 'Shed' }];
const products = [{ id: 'p-1', name: 'Herbicide' }, { id: 'p-2', name: 'Adjuvant' }, { id: 'p-3', name: 'Dye' }, { id: 'p-4', name: 'Foam' }];
const saved = (patch: Partial<MixInput> = {}): MixInput => ({
  product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', amount: 10, unit: 'gal', source_label: null,
  customer_supplied: false, warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'job-1', originating_job_chemical_id: 'line-1', ...patch,
});
const line = (patch: Partial<RecipeLine> = {}): RecipeLine => ({
  id: 'line-1', job_id: 'job-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 0.25, rate_unit: 'gal/ac', unit: 'gal',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null, ...patch,
});
const customerAdjuvant = line({ id: 'line-2', product_id: 'p-2', product_name: 'Adjuvant', rate_per_acre: 0.1, customer_supplied: true, source_label: '(customer)' });
const dyeFor = (lineId: string, patch: Partial<MixInput> = {}) => saved({
  product_id: 'p-3', product_name: 'Dye', amount: 3, originating_job_chemical_id: lineId, substitute_for: lineId, ...patch,
});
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
  await waitFor(() => expect(screen.getAllByLabelText('Tank amount')[0]).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Reason for the correction'), { target: { value: 'Left one off' } });
}
const rowAt = (index: number) => within(screen.getAllByLabelText('Tank amount').at(index)!.closest('li')!);
const type = (row: ReturnType<typeof rowAt>, label: string, value: string) => fireEvent.change(row.getByLabelText(label), { target: { value } });
/** Opens a row's product list and answers with what it offers. */
function offered(row: ReturnType<typeof rowAt>) {
  const box = row.getByRole('combobox', { name: 'Product' });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: ' ' } });
  return row.queryAllByRole('option').map((o) => o.textContent);
}
function pick(row: ReturnType<typeof rowAt>, name: string) {
  const box = row.getByRole('combobox', { name: 'Product' });
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: name } });
  fireEvent.click(row.getByRole('option', { name }));
}
const NOT_PLANNED = 'Add a product that was not planned';
const addUnplanned = () => { fireEvent.click(screen.getByRole('button', { name: NOT_PLANNED })); return rowAt(-1); };
const lines = () => within(screen.getByRole('group', { name: 'Planned for this tank, but not listed' })).getAllByRole('button').map((b) => b.textContent);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
const sent = () => onCorrect.mock.lastCall?.[1];

describe('MixerCorrectionForm: a product left off the tank (#4649)', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });

  it('one tap adds a planned line as itself: its product is fixed, its amount blank, and it needs more than 0', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: 'Adjuvant · J-1 · Acme · Source: (customer)' }));
    expect(screen.queryByText('Planned for this tank, but not listed')).toBeNull();
    const row = rowAt(-1);
    expect(row.queryByRole('combobox', { name: 'Product' })).toBeNull();
    expect(row.getByText('Adjuvant')).toBeVisible();
    expect(row.getByLabelText('Tank amount')).toHaveValue('');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Adjuvant: enter the amount put in the tank (more than 0).');
    type(row, 'Tank amount', '0');
    save();
    expect(onCorrect).not.toHaveBeenCalled();
    type(row, 'Tank amount', '4');
    save();
    expect(sent()).toEqual([
      { product_id: 'p-1', amount: 10, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-1', rate_per_acre: 0.25, rate_unit: 'gal/ac' },
      { product_id: 'p-2', amount: 4, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac' },
    ]);
  });

  it('a removed planned line is offered again', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    expect(lines()).toEqual(['Adjuvant · J-1 · Acme · Source: (customer)']);
  });

  it('a product nobody planned is CRX stock; the list leaves out what is planned or on the tank and says why', async () => {
    await open([line(), customerAdjuvant]);
    const row = addUnplanned();
    expect(offered(row)).toEqual(['Dye', 'Foam']);
    expect(row.getByText('Not in the list? A planned product has its own button below. Already on the tank: change its amount.')).toBeVisible();
    pick(row, 'Dye');
    type(row, 'Tank amount', '2');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: enter the unit (for example gal or fl oz).');
    type(row, 'Unit', 'gal');
    save();
    expect(sent()?.[1]).toEqual({ product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main' });
    // The product just added is taken too, but may be picked again on its own row.
    expect(offered(addUnplanned())).toEqual(['Foam']);
    expect(offered(rowAt(1))).toEqual(['Dye', 'Foam']);
  });

  it('a product taken off the saved tank cannot come back as an unplanned one; one tap puts back the row it was', async () => {
    await open([line()], tank([saved(), saved({ product_id: 'p-3', product_name: 'Dye', amount: 2, originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })]));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Herbicide' }));
    expect(offered(addUnplanned())).toEqual(['Adjuvant', 'Foam']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove this product' }));
    fireEvent.click(screen.getByRole('button', { name: 'Herbicide · J-1 · Acme' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dye · Not on the plan' }));
    save();
    expect(sent()).toEqual([
      expect.objectContaining({ product_id: 'p-1', amount: 10, job_chemical_id: 'line-1' }), { product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main' },
    ]);
  });

  it('two substitutes taken off are told apart', async () => {
    await open([line(), customerAdjuvant], tank([dyeFor('line-1'), dyeFor('line-2')]));
    screen.getAllByRole('button', { name: 'Remove Dye' }).forEach(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[0]));
    fireEvent.click(screen.getByRole('button', { name: 'Dye · J-1 · Acme · Substitute for Adjuvant' }));
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-3', amount: 3, substitute_for: 'line-2' })]);
    expect(screen.getByRole('button', { name: 'Dye · J-1 · Acme · Substitute for Herbicide' })).toBeEnabled();
  });

  it('lines that would read the same show their warehouse and rate, or are numbered', async () => {
    const dye = line({ id: 'd1', product_id: 'p-3', product_name: 'Dye' });
    const foam = line({ id: 'f1', product_id: 'p-4', product_name: 'Foam' });
    await open([line(), dye, { ...dye, id: 'd2', warehouse: 'Shed', rate_per_acre: 0.5 }, foam, { ...foam, id: 'f2' }]);
    expect(lines()).toEqual([
      'Dye · J-1 · Acme · Main Warehouse · 0.25 gal/ac', 'Dye · J-1 · Acme · Shed · 0.5 gal/ac',
      'Foam · J-1 · Acme · Main Warehouse · 0.25 gal/ac · 1 of 2', 'Foam · J-1 · Acme · Main Warehouse · 0.25 gal/ac · 2 of 2',
    ]);
  });

  it('a second line of a product that job has on the tank is not offered; the same product of another job is', async () => {
    await open([line(), { ...customerAdjuvant, id: 'line-1b', product_id: 'p-1', product_name: 'Herbicide' }, line({ id: 'b1', job_id: 'job-2', source_label: 'Vendor B' })], tank([saved()], [job(1), job(2)]));
    expect(lines()).toEqual(['Herbicide · J-2 · Acme · Source: Vendor B']);
    fireEvent.click(screen.getByRole('button', { name: /Vendor B/ }));
    type(rowAt(-1), 'Tank amount', '3');
    save();
    expect(sent()?.[1]).toMatchObject({ job_id: 'job-2', job_chemical_id: 'b1', amount: 3 });
  });

  it('a tank corrected to water only takes the products that went in; the zero row may stay at 0', async () => {
    await open([line(), customerAdjuvant], tank([saved({ amount: 0 })]));
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    type(rowAt(-1), 'Tank amount', '4');
    save();
    expect(sent()?.map((i) => [i.product_id, i.amount])).toEqual([['p-1', 0], ['p-2', 4]]);
  });

  it('a plan that cannot be read adds nothing; amounts still save, and Try again brings the buttons', async () => {
    await open(new Error('timeout'));
    expect(screen.queryByRole('button', { name: NOT_PLANNED })).toBeNull();
    expect(screen.getByText(/A product cannot be added here, .* Amounts can still be corrected/)).toBeVisible();
    type(rowAt(0), 'Tank amount', '9');
    save();
    expect(sent()?.[0]).toMatchObject({ amount: 9 });
    api.loadRecipe.mockResolvedValue([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: NOT_PLANNED })).toBeVisible();
    expect(lines()).toHaveLength(1);
    expect(rowAt(0).getByLabelText('Tank amount')).toHaveValue('9');
  });

  it('one job with a plan that cannot be read is enough: its product could look unplanned', async () => {
    api.loadRecipe.mockImplementation(async ([id]: string[]) => { if (id === 'job-2') throw new Error('timeout'); return [line(), customerAdjuvant]; });
    render(<MixerCorrectionForm load={tank([saved()], [job(1), job(2)])} products={products} warehouses={warehouses} saving={false} onCancel={() => {}} onCorrect={onCorrect} />);
    expect(await screen.findByText(/A product cannot be added here/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Adjuvant/ })).toBeNull();
  });

  const CLOSED = new Error('JOB_NOT_MIXABLE: This job is not an open batch job.');
  it("the office's correction of a closed job adds from the job's own lines", async () => {
    api.loadClosedRecipe.mockResolvedValue([line(), customerAdjuvant]);
    await open(CLOSED);
    expect(api.loadClosedRecipe).toHaveBeenCalledWith('job-1');
    expect(lines()).toEqual(['Adjuvant · J-1 · Acme · Source: (customer)']);
  });

  it('a closed plan this login may not read adds nothing', async () => {
    api.loadClosedRecipe.mockRejectedValue(new Error('No plan could be read for this closed job.'));
    await open(CLOSED);
    expect(screen.getByText(/A product cannot be added here/)).toBeVisible();
    expect(screen.queryByRole('button', { name: NOT_PLANNED })).toBeNull();
  });

  // Saved rows keep the older behavior: a pick never moves one to another planned line.
  it('a saved planned row changed to a product with its own missed line is a substitute for its own line', async () => {
    await open([line(), customerAdjuvant]);
    pick(rowAt(0), 'Adjuvant');
    save();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-2', amount: 10, substitute_for: 'line-1' });
    pick(rowAt(0), 'Herbicide');
    save();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-1', job_chemical_id: 'line-1' });
  });

  it("picking a saved substitute's product again keeps it, though another job's unused line has that product (Sol r2 HIGH 1)", async () => {
    await open([line(), { ...customerAdjuvant, id: 'b3', job_id: 'job-2', product_id: 'p-3', product_name: 'Dye' }], tank([dyeFor('line-1', { amount: 5 })], [job(1), job(2)]));
    pick(rowAt(0), 'Dye');
    type(rowAt(0), 'Tank amount', '6');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-3', amount: 6, job_id: 'job-1', substitute_for: 'line-1' })]);
  });

  it('a product the catalog no longer sells keeps its name, survives a tap in and out, and can be picked back', async () => {
    await open([line()], tank([saved({ product_id: 'p-old', product_name: 'Discontinued' })]));
    const box = rowAt(0).getByRole('combobox', { name: 'Product' });
    expect(box).toHaveValue('Discontinued');
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(box).toHaveValue('Discontinued');
    pick(rowAt(0), 'Dye');
    pick(rowAt(0), 'Discontinued');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-old', amount: 10, job_chemical_id: 'line-1' })]);
  });
});
