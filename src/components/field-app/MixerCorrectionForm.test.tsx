import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldLoad, LoadInputRequest, MixInput, RecipeLine } from './mixerTabletApi';
import type { TypedCorrection } from './mixerLoadDraft';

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
  revisions: [{ revision_id: 'r1', revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs: inputs.map((input, i) => ({ input_id: `in-${i + 1}`, ...input })) }],
}) as unknown as FieldLoad;

const onCorrect = vi.fn<(typed: TypedCorrection, inputs: LoadInputRequest[]) => void>();
const READING = 'Reading the plan, to add or change a product. Amounts can be corrected now.';
async function open(plan: RecipeLine[] | Error, load = tank([saved()]), waiting = false, list = products) {
  if (plan instanceof Error) api.loadRecipe.mockRejectedValue(plan);
  else api.loadRecipe.mockImplementation(async ([id]: string[]) => plan.filter((l) => l.job_id === id));
  render(<MixerCorrectionForm load={load} products={list} warehouses={warehouses} saving={false} onCancel={() => {}} onCorrect={onCorrect} />);
  if (!waiting) await waitFor(() => expect(screen.queryByText(READING)).toBeNull());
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
const productBox = (index: number) => rowAt(index).getByRole('combobox', { name: 'Product' });
const NOT_LISTED = /^A planned product that is not on this tank is not in the product lists: tap its button/;
const NOT_PLANNED = 'Add a product that was not planned';
const addUnplanned = () => { fireEvent.click(screen.getByRole('button', { name: NOT_PLANNED })); return rowAt(-1); };
const ON_PLAN = 'On the plan: tap one that was left off';
const lines = () => within(screen.getByRole('group', { name: ON_PLAN })).getAllByRole('button').map((b) => b.textContent);
const question = () => within(screen.getByRole('alertdialog'));
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
const sent = () => onCorrect.mock.lastCall?.[1];

describe('MixerCorrectionForm: a product left off the tank (#4649)', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });

  it('one tap adds a planned line as itself: its product is fixed, its amount blank, and it needs more than 0', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: 'Adjuvant · J-1 · Acme · Source: (customer)' }));
    expect(screen.queryByText(ON_PLAN)).toBeNull();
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
      { product_id: 'p-1', amount: 10, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-1', rate_per_acre: 0.25, rate_unit: 'gal/ac', saved_input_id: 'in-1' },
      { product_id: 'p-2', amount: 4, unit: 'gal', warehouse_id: 'w-main', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac', saved_input_id: null },
    ]);
  });

  it('a removed planned line is offered again', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    expect(lines()).toEqual(['Adjuvant · J-1 · Acme · Source: (customer)']);
  });

  it('a product nobody planned is CRX stock; the list leaves out a planned one that is not on the tank and says why', async () => {
    await open([line(), customerAdjuvant]);
    const row = addUnplanned();
    expect(offered(row)).toEqual(['Herbicide', 'Dye', 'Foam']);
    expect(screen.getByText(NOT_LISTED)).toBeVisible();
    pick(row, 'Dye');
    type(row, 'Tank amount', '2');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: enter the unit (for example gal or fl oz).');
    type(row, 'Unit', 'gal');
    save();
    expect(sent()?.[1]).toEqual({ product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null });
  });

  it('one tap puts back the saved row that was removed, as it was', async () => {
    await open([line()], tank([saved(), saved({ product_id: 'p-3', product_name: 'Dye', amount: 2, originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null })]));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Herbicide' }));
    expect(screen.queryByText(ON_PLAN)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Herbicide · J-1 · Acme' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dye · Not on the plan' }));
    save();
    expect(sent()).toEqual([
      expect.objectContaining({ product_id: 'p-1', amount: 10, job_chemical_id: 'line-1', saved_input_id: 'in-1' }), { product_id: 'p-3', amount: 2, unit: 'gal', warehouse_id: 'w-main', saved_input_id: 'in-2' },
    ]);
  });

  it('two substitutes taken off are told apart', async () => {
    await open([line(), customerAdjuvant], tank([dyeFor('line-1'), dyeFor('line-2')]));
    screen.getAllByRole('button', { name: 'Remove Dye' }).forEach(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[0]));
    fireEvent.click(screen.getByRole('button', { name: 'Dye · J-1 · Acme · Substitute for Adjuvant' }));
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-3', amount: 3, substitute_for: 'line-2' })]);
    expect(screen.getByRole('button', { name: 'Dye · J-1 · Acme · Substitute for Herbicide · Already on this tank' })).toBeEnabled();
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

  it('a second line of a product on the tank is offered, for the same job too, says it is there already, and keeps its own line', async () => {
    await open([line(), { ...customerAdjuvant, id: 'line-1b', product_id: 'p-1', product_name: 'Herbicide' }, line({ id: 'b1', job_id: 'job-2', source_label: 'Vendor B' })], tank([saved()], [job(1), job(2)]));
    expect(lines()).toEqual(['Herbicide · J-1 · Acme · Source: (customer) · Already on this tank', 'Herbicide · J-2 · Acme · Source: Vendor B · Already on this tank']);
    fireEvent.click(screen.getByRole('button', { name: /Vendor B/ }));
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    type(rowAt(-1), 'Tank amount', '3');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ job_id: 'job-2', job_chemical_id: 'b1', amount: 3, saved_input_id: null }));
    expect(sent()).toContainEqual(expect.objectContaining({ job_chemical_id: 'line-1', amount: 10, saved_input_id: 'in-1' }));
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
    expect(screen.getByText(/A product cannot be added or changed here, .* Amounts can still be corrected/)).toBeVisible();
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
    expect(await screen.findByText(/A product cannot be added or changed here/)).toBeVisible();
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
    expect(screen.getByText(/A product cannot be added or changed here/)).toBeVisible();
    expect(screen.queryByRole('button', { name: NOT_PLANNED })).toBeNull();
  });

  it('no row can change to a product with its own missed line, so the grower\'s own product is never logged as CRX stock by name', async () => {
    await open([line(), customerAdjuvant]);
    expect(offered(rowAt(0))).toEqual(['Herbicide', 'Dye', 'Foam']);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    expect(screen.queryByText(NOT_LISTED)).toBeNull();
    pick(rowAt(0), 'Dye');
    save();
    expect(onCorrect).not.toHaveBeenCalled();
    type(rowAt(-1), 'Tank amount', '4');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-2', job_chemical_id: 'line-2' }));
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-3', amount: 10, substitute_for: 'line-1', saved_input_id: null }));
  });

  it("picking a saved substitute's product again keeps it, though another job's unused line has that product (Sol r2 HIGH 1)", async () => {
    await open([line(), { ...customerAdjuvant, id: 'b3', job_id: 'job-2', product_id: 'p-3', product_name: 'Dye' }], tank([dyeFor('line-1', { amount: 5 })], [job(1), job(2)]));
    pick(rowAt(0), 'Dye');
    type(rowAt(0), 'Tank amount', '6');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-3', amount: 6, job_id: 'job-1', substitute_for: 'line-1' })]);
  });

  it('a product the list no longer has keeps its name, survives a tap in and out, and can be picked back', async () => {
    await open([line()], tank([saved({ product_id: 'p-old', product_name: 'Discontinued' })]));
    const box = rowAt(0).getByRole('combobox', { name: 'Product' });
    expect(box).toHaveValue('Discontinued (not in the product list)');
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(box).toHaveValue('Discontinued (not in the product list)');
    pick(rowAt(0), 'Dye');
    pick(rowAt(0), 'Discontinued (not in the product list)');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-old', amount: 10, job_chemical_id: 'line-1', saved_input_id: 'in-1' })]);
  });

  it('an old product and an active one of the same name read differently, and only the row that has the old one may pick it', async () => {
    await open([line()], tank([saved({ product_id: 'p-old', product_name: 'Herbicide' }), saved({ product_id: 'p-3', product_name: 'Dye', originating_job_id: null, originating_job_chemical_id: null })]));
    expect(offered(rowAt(0))).toEqual(['Herbicide (not in the product list)', 'Herbicide', 'Adjuvant', 'Dye', 'Foam']);
    expect(offered(rowAt(1))).toEqual(['Herbicide', 'Adjuvant', 'Dye', 'Foam']);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Herbicide' })[0]);
    expect(screen.getByRole('button', { name: 'Herbicide (not in the product list) · J-1 · Acme' })).toBeEnabled();
  });
});

// Mason, 2026-12-25: "Already on this tank: 7 gal. Add more, or fix that row?" It warns, and never blocks.
describe('MixerCorrectionForm: a product the tank already has', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });
  const unplannedDye = (patch: Partial<MixInput> = {}) => saved({ product_id: 'p-3', product_name: 'Dye', amount: 7, originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null, ...patch });
  const customerDye = line({ id: 'dye-line', product_id: 'p-3', product_name: 'Dye', customer_supplied: true, source_label: '(customer)' });
  const ASK = 'Already on this tank: 7 gal. Add more, or fix that row?';

  const ways: [string, () => void][] = [
    ["the planned line's button, whatever job, supplier or warehouse the row has", () => fireEvent.click(screen.getByRole('button', { name: /^Dye · J-1 · Acme · Source: \(customer\)/ }))],
    ['a pick in "Add a product that was not planned"', () => pick(addUnplanned(), 'Dye')],
    ['another product picked on a saved row', () => pick(rowAt(0), 'Dye')],
    ['putting back a saved row that was removed', () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[1]);
      fireEvent.click(screen.getByRole('button', { name: /^Dye .*Already on this tank$/ }));
    }],
  ];
  it.each(ways)('asks first: %s', async (way, act) => {
    const putBack = way.startsWith('putting back');
    // A line for the product that no row names hides it from the unplanned list, so only the first way has one.
    await open(way.startsWith('the planned') ? [line(), customerDye] : [line()],
      tank([saved(), unplannedDye({ warehouse: 'Shed', warehouse_id: 'w-shed' }), ...(putBack ? [unplannedDye({ amount: 3 })] : [])]));
    act();
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('Dye is already on this tank');
    expect(question().getByText(ASK)).toBeVisible();
    expect(question().getByText('7 gal · Not on the plan · CRX stock · Shed')).toBeVisible();
    const before = screen.getAllByLabelText('Tank amount').length;
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Nothing was added or changed: the mixer is on the row that has it.
    await waitFor(() => expect(rowAt(1).getByLabelText('Tank amount')).toHaveFocus());
    expect(screen.getAllByLabelText('Tank amount').length).toBeLessThanOrEqual(before);
    if (putBack) return;
    save();
    expect(sent()?.map((i) => [i.product_id, i.amount, i.saved_input_id])).toEqual([['p-1', 10, 'in-1'], ['p-3', 7, 'in-2']]);
  });

  it('Add more puts on a second row that counts on top, and goes to its amount', async () => {
    await open([line()], tank([saved(), unplannedDye()]));
    pick(addUnplanned(), 'Dye');
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    await waitFor(() => expect(rowAt(-1).getByLabelText('Tank amount')).toHaveFocus());
    type(rowAt(-1), 'Tank amount', '3');
    type(rowAt(-1), 'Unit', 'gal');
    save();
    expect(sent()).toHaveLength(3);
    expect(sent()).toContainEqual({ product_id: 'p-3', amount: 7, unit: 'gal', warehouse_id: 'w-main', saved_input_id: 'in-2' });
    expect(sent()).toContainEqual({ product_id: 'p-3', amount: 3, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null });
  });

  it('names one amount for each row, and goes to the one that is tapped', async () => {
    await open([line()], tank([saved(), unplannedDye(), unplannedDye({ amount: 2, unit: 'qt', warehouse: 'Shed', warehouse_id: 'w-shed' })]));
    pick(addUnplanned(), 'Dye');
    expect(question().getByText('Already on this tank: 7 gal and 2 qt. Add more, or fix one of those rows?')).toBeVisible();
    fireEvent.click(question().getByRole('button', { name: 'Go to row 2: 2 qt · Not on the plan · CRX stock · Shed' }));
    await waitFor(() => expect(rowAt(2).getByLabelText('Tank amount')).toHaveFocus());
    // The empty row the pick was made on is gone.
    expect(screen.getAllByLabelText('Tank amount')).toHaveLength(3);
  });

  it('closing the question changes nothing, and the box does not show the product that was not put on', async () => {
    await open([line()], tank([saved(), unplannedDye()]));
    pick(addUnplanned(), 'Dye');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rowAt(-1).getByRole('combobox', { name: 'Product' })).toHaveValue('');
    pick(rowAt(0), 'Dye');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(rowAt(0).getByRole('combobox', { name: 'Product' })).toHaveValue('Herbicide');
  });

  it('a row set to 0 was never in the tank, and another product of the same name is another product', async () => {
    await open([line()], tank([saved(), unplannedDye(), unplannedDye({ product_id: 'p-old', product_name: 'Foam' })]));
    type(rowAt(1), 'Tank amount', '0');
    pick(addUnplanned(), 'Dye');
    pick(addUnplanned(), 'Foam');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('MixerCorrectionForm: a saved row keeps what it was saved with', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });

  it('names its saved row until it holds another product, and again once the product is back', async () => {
    await open([line(), customerAdjuvant]);
    pick(rowAt(0), 'Dye');
    save();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-3', substitute_for: 'line-1', saved_input_id: null });
    pick(rowAt(0), 'Herbicide');
    save();
    expect(sent()?.[0]).toMatchObject({ product_id: 'p-1', job_chemical_id: 'line-1', saved_input_id: 'in-1' });
  });

  it("another product on a row that names no planned line is CRX stock, and does not keep the old one's supplier", async () => {
    await open([line()], tank([saved({ originating_job_chemical_id: null, customer_supplied: true, source_label: '(customer)' })]));
    pick(rowAt(0), 'Dye');
    expect(rowAt(0).getByText(/CRX stock/)).toBeVisible();
    pick(rowAt(0), 'Herbicide');
    expect(rowAt(0).getByText(/Source: \(customer\)/)).toBeVisible();
  });

  it('in a warehouse that has closed: the row and its put-back button name it, and other rows can be fixed', async () => {
    const shut = (amount: number, id: string, name: string) => saved({ product_id: 'p-3', product_name: 'Dye', amount, warehouse: name, warehouse_id: id, originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null });
    await open([line()], tank([saved(), shut(2, 'w-old', 'Old Shed'), shut(2, 'w-older', 'Older Shed')]));
    expect(rowAt(1).getByRole('button', { name: /Warehouse/ })).toHaveTextContent('Old Shed (closed)');
    type(rowAt(0), 'Tank amount', '9');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-3', warehouse_id: 'w-old', saved_input_id: 'in-2' }));
    screen.getAllByRole('button', { name: 'Remove Dye' }).forEach(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Dye' })[0]));
    const back = within(screen.getByRole('group', { name: /^Removed just now/ })).getAllByRole('button').map((b) => b.textContent);
    expect(back).toEqual(['Dye · Not on the plan · 2 gal · Old Shed (closed)', 'Dye · Not on the plan · 2 gal · Older Shed (closed)']);
  });

  it('a row removed and put back repeats the same request, so a retry after a lost reply is the same save', async () => {
    await open([line(), customerAdjuvant], tank([saved(), dyeFor('line-2')]));
    save();
    const first = sent();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Herbicide' }));
    fireEvent.click(screen.getByRole('button', { name: 'Herbicide · J-1 · Acme' }));
    save();
    expect(onCorrect).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(sent())).toBe(JSON.stringify(first));
  });

  it('a planned line that a substitute stands for is not offered, and its product is not in the unplanned list', async () => {
    await open([line(), customerAdjuvant], tank([saved(), dyeFor('line-2')]));
    expect(screen.queryByText(ON_PLAN)).toBeNull();
    expect(offered(addUnplanned())).toEqual(['Herbicide', 'Dye', 'Foam']);
  });
});

describe('MixerCorrectionForm: what is shown is what is sent (Sol r4)', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });
  const CLOSED_JOB = new Error('JOB_NOT_MIXABLE: This job is not an open batch job.');
  const offPlan = { originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null };
  const place = (index: number) => rowAt(index).getByRole('button', { name: /Warehouse/ });
  const inShut = { warehouse: 'Old Shed', warehouse_id: 'w-old' };

  it("HIGH 1: a row's box still names its product after the planned row of that product is taken off", async () => {
    await open([line(), customerAdjuvant], tank([saved(), saved({ product_id: 'p-2', product_name: 'Adjuvant', amount: 4, originating_job_chemical_id: 'line-2', customer_supplied: true, source_label: '(customer)' })]));
    pick(addUnplanned(), 'Adjuvant');
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    type(rowAt(-1), 'Tank amount', '3');
    type(rowAt(-1), 'Unit', 'gal');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Adjuvant' })[0]);
    expect(productBox(-1)).toHaveValue('Adjuvant');
    save();
    expect(sent()).toContainEqual({ product_id: 'p-2', amount: 3, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null });
  });

  it('a product without a name to show is never sent', async () => {
    await open([line()], tank([saved({ product_id: 'p-old', product_name: '' })]));
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Row 1: pick a product.');
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it.each([['the plan cannot be read', new Error('timeout')], ["a closed job's plan cannot be read", CLOSED_JOB]])('MED 2: no row takes another product when %s, and a substitute can still change its amount', async (_name, error) => {
    api.loadClosedRecipe.mockRejectedValue(new Error('timeout'));
    await open(error, tank([saved({ ...offPlan, amount: 0 }), dyeFor('line-2')]));
    expect(productBox(0)).toBeDisabled();
    expect(productBox(1)).toBeDisabled();
    type(rowAt(1), 'Tank amount', '5');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-3', amount: 5, substitute_for: 'line-2', saved_input_id: 'in-2' }));
  });

  it("MED 2: a saved row nobody planned cannot be changed to a product the plan has a line for: that line's button knows whose it is", async () => {
    await open([line(), customerAdjuvant], tank([saved({ product_id: 'p-3', product_name: 'Dye', ...offPlan, amount: 0 })]));
    expect(offered(rowAt(0))).toEqual(['Dye', 'Foam']);
    expect(screen.getByText(NOT_LISTED)).toBeVisible();
  });

  it.each([['open', false], ['closed', true]])("MED 3: on a job that is %s, a substitute set back to the planned product gets that line, its source and its warehouse", async (_name, closed) => {
    const plan = [line(), { ...customerAdjuvant, warehouse: 'Shed' }];
    api.loadClosedRecipe.mockResolvedValue(plan);
    await open(closed ? CLOSED_JOB : plan, tank([saved(), dyeFor('line-2')]));
    // Adjuvant has no button of its own while the substitute stands for it, and is in that row's list.
    expect(screen.queryByText(ON_PLAN)).toBeNull();
    expect(offered(rowAt(1))).toEqual(['Adjuvant', 'Herbicide', 'Dye', 'Foam']);
    expect(offered(rowAt(0))).not.toContain('Adjuvant');
    pick(rowAt(1), 'Adjuvant');
    expect(rowAt(1).getByText(/Source: \(customer\)/)).toBeVisible();
    expect(place(1)).toHaveTextContent('Shed');
    save();
    expect(sent()).toContainEqual({ product_id: 'p-2', amount: 3, unit: 'gal', warehouse_id: 'w-shed', job_id: 'job-1', job_chemical_id: 'line-2', rate_per_acre: 0.1, rate_unit: 'gal/ac', saved_input_id: null });
    pick(rowAt(1), 'Dye');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-3', substitute_for: 'line-2', warehouse_id: 'w-main', saved_input_id: 'in-2' }));
  });

  it('a row whose line is gone since the office saved the job again never names the old line for another product', async () => {
    await open([line({ id: 'line-new' })]);
    pick(rowAt(0), 'Dye');
    expect(rowAt(0).getByText('Not on the plan · CRX stock')).toBeVisible();
    save();
    expect(sent()).toEqual([{ product_id: 'p-3', amount: 10, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null }]);
    pick(rowAt(0), 'Herbicide');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-1', job_chemical_id: 'line-1', saved_input_id: 'in-1' })]);
  });

  it('MED 4: a saved row that now holds another product went in, so it needs more than 0', async () => {
    await open([line()]);
    pick(rowAt(0), 'Dye');
    type(rowAt(0), 'Tank amount', '0');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: enter the amount put in the tank (more than 0).');
    pick(rowAt(0), 'Herbicide');
    save();
    expect(sent()).toEqual([expect.objectContaining({ product_id: 'p-1', amount: 0, saved_input_id: 'in-1' })]);
  });

  it('MED 5: a closed warehouse is only for the product that was saved in it', async () => {
    await open([line()], tank([saved(inShut)]));
    expect(place(0)).toHaveTextContent('Old Shed (closed)');
    pick(rowAt(0), 'Dye');
    expect(place(0)).toHaveTextContent('Pick a warehouse');
    fireEvent.click(place(0));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Main Warehouse', 'Shed']);
    fireEvent.click(screen.getByRole('option', { name: 'Shed' }));
    await waitFor(() => expect(place(0)).toHaveTextContent('Shed'));
    pick(rowAt(0), 'Herbicide');
    expect(place(0)).toHaveTextContent('Old Shed (closed)');
  });

  it('MED 5: it is not saved from a warehouse the box does not show', async () => {
    await open([line()], tank([saved(inShut)]));
    pick(rowAt(0), 'Dye');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Dye: pick the warehouse it came from.');
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it('MED 7: rows without their ids are never sent', async () => {
    await open([line()], tank([saved({ input_id: undefined })]));
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('This tank was opened before the app was updated. Cancel, reload the app, then open the tank again.');
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it('MED 10: "Go to that row" keeps what was typed, ready to put back', async () => {
    await open([line()], tank([saved(), saved({ product_id: 'p-3', product_name: 'Dye', amount: 7, ...offPlan })]));
    type(addUnplanned(), 'Tank amount', '3');
    type(rowAt(-1), 'Unit', 'qt');
    pick(rowAt(-1), 'Dye');
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    await waitFor(() => expect(rowAt(1).getByLabelText('Tank amount')).toHaveFocus());
    expect(screen.getAllByLabelText('Tank amount')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Dye · Not on the plan · 3 qt · Main Warehouse · Already on this tank' }));
    fireEvent.click(question().getByRole('button', { name: 'Add more' }));
    save();
    expect(sent()).toContainEqual({ product_id: 'p-3', amount: 3, unit: 'qt', warehouse_id: 'w-main', saved_input_id: null });
  });

  it('MED 10: a saved row whose box was cleared is not taken off by "Go to that row"', async () => {
    await open([line()], tank([saved(), saved({ product_id: 'p-3', product_name: 'Dye', amount: 7, ...offPlan })]));
    fireEvent.change(productBox(0), { target: { value: '' } });
    fireEvent.blur(productBox(0));
    pick(rowAt(0), 'Dye');
    fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
    expect(screen.getAllByLabelText('Tank amount')).toHaveLength(2);
  });
});

describe('MixerCorrectionForm: a row left for another, or taken off (Luna, 2026-12-25)', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });
  const offPlan = { originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null };
  const foam = saved({ product_id: 'p-4', product_name: 'Foam', amount: 7, ...offPlan });
  const goThere = () => fireEvent.click(question().getByRole('button', { name: 'Go to that row' }));
  const inTank = () => sent()?.map((row) => `${row.product_id} ${row.amount}`).sort();
  const putBack = () => within(screen.getByRole('group', { name: 'Removed just now: tap to put it back' })).getAllByRole('button');
  async function withDye(amount: string) {
    await open([line()], tank([saved(), foam]));
    const row = addUnplanned();
    pick(row, 'Dye');
    type(row, 'Tank amount', amount);
    type(row, 'Unit', 'qt');
  }

  it('an added row whose product was being changed comes off, says so first, and can be put back as it was', async () => {
    await withDye('5');
    pick(rowAt(-1), 'Foam');
    expect(question().getByText('If you go to that row instead: the Dye row you were changing comes off and is not saved. It waits under "Removed just now".')).toBeVisible();
    goThere();
    save();
    expect(inTank()).toEqual(['p-1 10', 'p-4 7']);
    expect(putBack().map((b) => b.textContent)).toEqual(['Dye · Not on the plan · 5 qt · Main Warehouse']);
    fireEvent.click(putBack()[0]);
    save();
    expect(inTank()).toEqual(['p-1 10', 'p-3 5', 'p-4 7']);
  });

  it('closing the question leaves the row as it was', async () => {
    await withDye('5');
    pick(rowAt(-1), 'Foam');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(productBox(-1)).toHaveValue('Dye');
    save();
    expect(inTank()).toEqual(['p-1 10', 'p-3 5', 'p-4 7']);
  });

  it('a saved row whose product was being changed stays, and the question says so', async () => {
    await open([line()], tank([saved(), foam]));
    type(rowAt(0), 'Tank amount', '9');
    pick(rowAt(0), 'Foam');
    expect(question().getByText('If you go to that row instead: the row you were changing stays Herbicide, 9 gal. Set it to 0 if it was never added.')).toBeVisible();
    goThere();
    expect(productBox(0)).toHaveValue('Herbicide');
    save();
    expect(inTank()).toEqual(['p-1 9', 'p-4 7']);
  });

  it.each([['another product', 'Dye'], ['no product', '']])('a saved row that had been given %s goes back to how it was saved, amount too', async (_name, other) => {
    await open([line()], tank([saved(), foam]));
    if (other) pick(rowAt(0), other); else { fireEvent.change(productBox(0), { target: { value: '' } }); fireEvent.blur(productBox(0)); }
    type(rowAt(0), 'Tank amount', '2');
    pick(rowAt(0), 'Foam');
    expect(question().getByText('If you go to that row instead: the row you were changing goes back to how it was saved: Herbicide, 10 gal.')).toBeVisible();
    goThere();
    expect(productBox(0)).toHaveValue('Herbicide');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-1', amount: 10, job_chemical_id: 'line-1', saved_input_id: 'in-1' }));
    expect(inTank()).toEqual(['p-1 10', 'p-4 7']);
  });

  it('an added row taken off with the bin can be put back, and is listed once with what it last said', async () => {
    await withDye('5');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    fireEvent.click(putBack()[0]);
    type(rowAt(-1), 'Tank amount', '6');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    expect(putBack().map((b) => b.textContent)).toEqual(['Dye · Not on the plan · 6 qt · Main Warehouse']);
  });

  it('a planned line taken off with an amount typed keeps the amount, on one button only', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    type(rowAt(-1), 'Tank amount', '4');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Adjuvant' }));
    expect(screen.queryByText(ON_PLAN)).toBeNull();
    expect(putBack().map((b) => b.textContent)).toEqual([expect.stringMatching(/^Adjuvant · J-1 · Acme · Source: \(customer\) · 4 gal/)]);
    fireEvent.click(putBack()[0]);
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-2', amount: 4, job_chemical_id: 'line-2', saved_input_id: null }));
  });

  it('when a substitute is taken off, its planned product can be added by its button', async () => {
    await open([line(), customerAdjuvant], tank([saved(), dyeFor('line-2')]));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dye' }));
    expect(lines()).toEqual(['Adjuvant · J-1 · Acme · Source: (customer)']);
    expect(putBack()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    type(rowAt(-1), 'Tank amount', '3');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-2', amount: 3, job_chemical_id: 'line-2', saved_input_id: null }));
    expect(inTank()).toEqual(['p-1 10', 'p-2 3']);
  });
});

describe('MixerCorrectionForm: every state of a row', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });
  const list = [...products, { id: 'p-5', name: 'Booster' }, { id: 'p-6', name: 'Spreader' }];
  /** Saves, checks that every row was sent as its boxes show it, and answers with the rows as sent. */
  function sentAsShown() {
    onCorrect.mockReset();
    save();
    const shown = screen.getAllByLabelText('Tank amount').map((box) => {
      const row = within(box.closest('li')!);
      const picker = row.queryByRole('combobox', { name: 'Product' });
      const name = picker ? (picker as HTMLInputElement).value : row.getByText('Product').nextElementSibling?.textContent;
      const place = warehouses.find((w) => row.getByRole('button', { name: /Warehouse/ }).textContent?.includes(w.name));
      return [list.find((p) => p.name === name)?.id, (box as HTMLInputElement).value, (row.getByLabelText('Unit') as HTMLInputElement).value, place?.id].join(' ');
    });
    expect(sent()?.map((row) => [row.product_id, String(row.amount), row.unit, row.warehouse_id].join(' ')).sort()).toEqual(shown.sort());
    return (product: string) => sent()?.find((row) => row.product_id === product);
  }

  it.each([['one job', [1], false], ['two jobs', [1, 2], false], ['a closed job', [1], true]])('%s: shown is sent, the line is the right one, and each step can be undone', async (_name, jobs, closed) => {
    const last = `job-${jobs.at(-1)}`;
    const plan = [line(), { ...customerAdjuvant, warehouse: 'Shed' }, line({ id: 'line-3', job_id: last, product_id: 'p-5', product_name: 'Booster', source_label: 'Vendor A' })];
    api.loadClosedRecipe.mockResolvedValue(plan);
    await open(closed ? new Error('JOB_NOT_MIXABLE: This job is not an open batch job.') : plan, tank([
      saved(), dyeFor('line-2'), saved({ product_id: 'p-4', product_name: 'Foam', amount: 7, originating_job_id: null, originating_job_chemical_id: null, rate_per_acre: null, rate_unit: null }),
    ], jobs.map(job)), false, list);
    const asSaved = [sentAsShown(), sent()][1];
    // The substitute: its planned product and back.
    pick(rowAt(1), 'Adjuvant');
    expect(sentAsShown()('p-2')).toMatchObject({ job_id: 'job-1', job_chemical_id: 'line-2', warehouse_id: 'w-shed', saved_input_id: null });
    pick(rowAt(1), 'Dye');
    sentAsShown();
    expect(sent()).toEqual(asSaved);
    // A saved row changed, and back.
    pick(rowAt(0), 'Spreader');
    expect(sentAsShown()('p-6')).toMatchObject({ job_id: 'job-1', substitute_for: 'line-1', saved_input_id: null });
    pick(rowAt(0), 'Herbicide');
    pick(rowAt(2), 'Spreader');
    expect(sentAsShown()('p-6')).toEqual({ product_id: 'p-6', amount: 7, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null });
    pick(rowAt(2), 'Foam');
    sentAsShown();
    expect(sent()).toEqual(asSaved);
    // Each saved row taken off and put back.
    for (const name of ['Herbicide', 'Dye', 'Foam']) {
      fireEvent.click(screen.getByRole('button', { name: `Remove ${name}` }));
      sentAsShown();
      expect(sent()).toHaveLength(2);
      fireEvent.click(within(screen.getByRole('group', { name: 'Removed just now: tap to put it back' })).getByRole('button'));
    }
    sentAsShown();
    expect(sent()).toEqual(asSaved);
    // One added from its planned line, one nobody planned; each taken off and put back.
    fireEvent.click(screen.getByRole('button', { name: /^Booster/ }));
    type(rowAt(-1), 'Tank amount', '4');
    const free = addUnplanned();
    pick(free, 'Spreader');
    type(free, 'Tank amount', '2');
    type(free, 'Unit', 'gal');
    const both = [sentAsShown(), sent()][1];
    expect(both).toContainEqual(expect.objectContaining({ product_id: 'p-5', job_id: last, job_chemical_id: 'line-3', saved_input_id: null }));
    expect(both).toContainEqual({ product_id: 'p-6', amount: 2, unit: 'gal', warehouse_id: 'w-main', saved_input_id: null });
    for (const name of ['Booster', 'Spreader']) {
      fireEvent.click(screen.getByRole('button', { name: `Remove ${name}` }));
      fireEvent.click(within(screen.getByRole('group', { name: 'Removed just now: tap to put it back' })).getByRole('button'));
    }
    sentAsShown();
    expect(sent()).toEqual(both);
  });
});

describe('MixerCorrectionForm: Sol round 5', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });
  const back = () => within(screen.getByRole('group', { name: 'Removed just now: tap to put it back' })).getAllByRole('button');

  it('a closed job with nothing on its plan still takes a product nobody planned (MED 6)', async () => {
    api.loadClosedRecipe.mockResolvedValue([]);
    await open(new Error('JOB_NOT_MIXABLE: This job is not an open batch job.'));
    pick(addUnplanned(), 'Dye');
    type(rowAt(-1), 'Tank amount', '2');
    type(rowAt(-1), 'Unit', 'qt');
    save();
    expect(sent()).toContainEqual(expect.objectContaining({ product_id: 'p-3', amount: 2, unit: 'qt', saved_input_id: null }));
  });

  it.each([['Tank amount', '5', 'No product picked · Not on the plan · 5 · Main Warehouse'], ['Unit', 'qt', 'No product picked · Not on the plan · qt · Main Warehouse']])(
    'a removed row with only its %s typed can be put back as it was (MED 8)', async (label, value, says) => {
      await open([line()]);
      type(addUnplanned(), label, value);
      fireEvent.click(rowAt(-1).getByRole('button', { name: 'Remove this product' }));
      expect(back().map((b) => b.textContent)).toEqual([says]);
      fireEvent.click(back()[0]);
      expect(rowAt(-1).getByLabelText(label)).toHaveValue(value);
      expect(screen.queryByRole('group', { name: /^Removed just now/ })).toBeNull();
    });

  it('a planned row whose unit was changed can be put back too, and an untouched empty row is just gone (MED 8)', async () => {
    await open([line(), customerAdjuvant]);
    fireEvent.click(screen.getByRole('button', { name: /^Adjuvant/ }));
    type(rowAt(-1), 'Unit', 'qt');
    fireEvent.click(rowAt(-1).getByRole('button', { name: 'Remove Adjuvant' }));
    fireEvent.click(back()[0]);
    expect(rowAt(-1).getByLabelText('Unit')).toHaveValue('qt');
    addUnplanned();
    fireEvent.click(rowAt(-1).getByRole('button', { name: 'Remove this product' }));
    expect(screen.queryByRole('group', { name: /^Removed just now/ })).toBeNull();
  });

  it('two rows that differ only in their planned rate show it, on the rows and in the question (LOW 10)', async () => {
    const [low, high] = [saved({ amount: 5, rate_per_acre: 0.25 }), saved({ amount: 5, rate_per_acre: 0.5, originating_job_chemical_id: 'line-1b' })];
    await open([line(), line({ id: 'line-1b', rate_per_acre: 0.5 }), line({ id: 'line-1c', rate_per_acre: 1 })], tank([low, high]));
    expect(rowAt(0).getByText(/· 0\.25 gal\/ac$/)).toBeVisible();
    expect(rowAt(1).getByText(/· 0\.5 gal\/ac$/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Herbicide .*Already on this tank$/ }));
    expect(question().getAllByRole('button', { name: /^Go to row/ }).map((b) => b.textContent)).toEqual([
      'Go to: 5 gal · J-1 · Acme · CRX stock · Main Warehouse · 0.25 gal/ac', 'Go to: 5 gal · J-1 · Acme · CRX stock · Main Warehouse · 0.5 gal/ac',
    ]);
  });

  it('a product on one row only does not show a rate', async () => {
    await open([line()]);
    expect(rowAt(0).queryByText(/gal\/ac/)).toBeNull();
  });

  it('says what was typed in words beside the request', async () => {
    await open([line()]);
    type(rowAt(0), 'Tank amount', '9');
    save();
    expect(onCorrect.mock.lastCall?.[0]).toEqual({ reason: 'Left one off', rows: ['Herbicide · 9 gal · J-1 · Acme · CRX stock · Main Warehouse'] });
  });

  it('two substitutes of one product name the planned product each stands for (LOW 9)', async () => {
    const swap = (at: string) => saved({ product_id: 'p-3', product_name: 'Dye', amount: 5, originating_job_chemical_id: at, substitute_for: at });
    await open([line(), { ...customerAdjuvant, rate_per_acre: 0.25 }], tank([swap('line-1'), swap('line-2')]));
    save();
    expect(onCorrect.mock.lastCall?.[0].rows).toEqual([
      'Dye · 5 gal · J-1 · Acme · Substitute for Herbicide · CRX stock · Main Warehouse · 0.25 gal/ac', 'Dye · 5 gal · J-1 · Acme · Substitute for Adjuvant · CRX stock · Main Warehouse · 0.25 gal/ac',
    ]);
  });

  it('the question shows the rate of the row on the tank and of the one being added, also when the supplier was renamed (LOW 8)', async () => {
    await open([line(), line({ id: 'line-1b', rate_per_acre: 0.5, source_label: 'Vendor A Inc' })], tank([saved({ amount: 5, source_label: 'Vendor A' })]));
    fireEvent.click(screen.getByRole('button', { name: /^Herbicide .*Already on this tank$/ }));
    expect(question().getByText('5 gal · J-1 · Acme · Source: Vendor A · Main Warehouse · 0.25 gal/ac')).toBeVisible();
    expect(question().getByText('To add: no amount entered yet · J-1 · Acme · Source: Vendor A Inc · Main Warehouse · 0.5 gal/ac. It counts on top of what is listed.')).toBeVisible();
  });

  it('Cancel hands over what was typed, and nothing when nothing was', async () => {
    api.loadRecipe.mockResolvedValue([line()]);
    const onCancel = vi.fn();
    render(<MixerCorrectionForm load={tank([saved()])} products={products} warehouses={warehouses} saving={false} onCancel={onCancel} onCorrect={onCorrect} />);
    await screen.findByRole('button', { name: NOT_PLANNED });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }));
    expect(onCancel).toHaveBeenLastCalledWith(null);
    type(rowAt(0), 'Tank amount', '9');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }));
    expect(onCancel).toHaveBeenLastCalledWith({ reason: '', rows: ['Herbicide · 9 gal · J-1 · Acme · CRX stock · Main Warehouse'] });
  });
});

describe('MixerCorrectionForm: reading the plan', () => {
  beforeEach(() => { onCorrect.mockReset(); api.loadRecipe.mockReset(); api.loadClosedRecipe.mockReset(); });

  it("amounts can be corrected while a closed job's own lines are still being read", async () => {
    api.loadClosedRecipe.mockReturnValue(new Promise(() => {}));
    await open(new Error('JOB_NOT_MIXABLE: This job is not an open batch job.'), tank([saved()]), true);
    await waitFor(() => expect(api.loadClosedRecipe).toHaveBeenCalled());
    expect(screen.getByText(READING)).toBeVisible();
    expect(screen.queryByRole('button', { name: NOT_PLANNED })).toBeNull();
    expect(productBox(0)).toBeDisabled();
    type(rowAt(0), 'Tank amount', '9');
    save();
    expect(sent()?.[0]).toMatchObject({ amount: 9, saved_input_id: 'in-1' });
  });

  it('Try again waits while a save or a cancel is running', async () => {
    api.loadRecipe.mockRejectedValue(new Error('timeout'));
    render(<MixerCorrectionForm load={tank([saved()])} products={products} warehouses={warehouses} saving onCancel={() => {}} onCorrect={onCorrect} />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeDisabled();
  });
});
