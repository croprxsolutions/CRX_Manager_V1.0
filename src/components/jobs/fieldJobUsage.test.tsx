import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../lib/db', () => ({ supabase: {}, supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) }, assertRpcResult: (data: unknown) => data }));

import FieldJobLabelRates from './FieldJobLabelRates';
import FieldJobTankLog from './FieldJobTankLog';
import FieldJobUsagePanel from './FieldJobUsagePanel';
import { CorrectionHistory, StartCorrection } from './FieldJobCorrection';
import {
  billableChanges, differenceText, labelIfWholeText, overOnlyIfWhole, quantity, readyReasonText, tankRateText, typedQuantityProblem, usageRights,
  type FieldJobUsage, type TankRate, type UsageCorrection, type UsageProduct,
} from './fieldJobUsageModel';
import type { Send } from './useFieldWork';

const product = (over: Partial<UsageProduct> = {}): UsageProduct => ({
  product_id: 'P1', product_name: 'Weedout', customer_supplied: false, unit: 'gal', planned: 10, actual: 12, difference_percent: 20, flagged: true,
  flag_reason: 'off_plan', decision: null, billable: null, has_price: true, zero_price_confirmed: false, state: 's1', ...over,
});
const usage = (over: Partial<FieldJobUsage> = {}): FieldJobUsage => ({
  job_id: 'J1', status: 'completed', invoiced: false, products: [product()], fields: [], tanks: [], flags: [], label_notes: [], label_over: [],
  label_unchecked: [], corrections: [], open_correction_id: null, ready_reasons: [], ...over,
});
const correction = (over: Partial<UsageCorrection> = {}): UsageCorrection => ({
  id: 'C1', reason: 'Wrong field', had_invoice: false, opened_by_name: 'Olive Office', opened_at: '2026-12-02T15:00:00Z', closed_at: '2026-12-02T16:00:00Z',
  billable_before: [], billable_after: [], usage_changed: false, ...over,
});
/** Mason's example: 400 gal with 8 gal ran dry on 40 acres at 6.5 gal/ac, label maximum 0.15. */
const tankRate = (over: Partial<TankRate> = {}): TankRate => ({
  load_id: 'bbbbbb22', record_id: 'R1', product_id: 'P1', product_name: 'Weedout', record_rate: 0.13, tank_rate: 0.13, whole_tank_rate: 0.2, rate_unit: 'gal',
  label_rate: 0.13, label_whole_tank_rate: 0.2, max_rate: 0.15, max_rate_unit: 'gal', over_only_if_whole: true, ...over,
});
/** Sends straight through, so a test sees exactly what the database would get. */
const scopes: unknown[][] = [];
const send: Send = async (_rpc, call, scope) => { scopes.push(scope); return (await call('key-1')).success === true; };
const panel = (value: FieldJobUsage, canDecide = true) => render(
  <FieldJobUsagePanel usage={value} names={(_, name) => name} closed canDecide={canDecide} busy={false} send={send} />,
);
async function pick(label: RegExp, option: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: { success: true }, error: null }); scopes.length = 0; });

describe('fieldJobUsageModel', () => {
  it('never shows a small amount as none, and says when one is unknown', () => {
    expect(quantity(0.00001, 'gal')).toBe('under 0.0001 gal');
    expect(quantity(0, 'gal')).toBe('0 gal');
    expect(quantity(null, 'gal')).toBe('Unknown');
    expect(quantity(1234.5678, null)).toBe('1,234.5678');
  });

  it('puts each kind of difference in words', () => {
    expect(differenceText(product())).toBe('+20%');
    expect(differenceText(product({ difference_percent: -7.5 }))).toBe('-7.5%');
    expect(differenceText(product({ planned: null, difference_percent: null }))).toBe('Plan amount unknown');
    expect(differenceText(product({ actual: null, difference_percent: null }))).toBe('Tank amount unknown');
    expect(differenceText(product({ planned: 0, difference_percent: null }))).toBe('Not on the plan');
    expect(differenceText(product({ planned: 0, actual: 0, difference_percent: null }))).toBe('None');
  });

  it('says in words, by name, what each billing question is', () => {
    const named = { product_id: 'P1', product_name: 'Weedout' };
    expect(readyReasonText({ code: 'PRICE_PICK_NEEDED', ...named, why: ['quote', 'two_job_prices'] }))
      .toBe('Weedout: its price has to be chosen, because the customer was quoted a different price; the job lists it at two prices.');
    expect(readyReasonText({ code: 'PRICE_PICK_NEEDED', ...named, why: ['something_new'] })).toBe('Weedout: its price has to be chosen, because it is not settled.');
    for (const code of ['UNIT_CHANGED', 'COST_MISSING', 'AMOUNT_NOT_SETTLED']) expect(readyReasonText({ code, ...named })).toMatch(/^Weedout: its /);
    expect(readyReasonText({ code: 'SERVICE_RATE_NEEDED', service_name: 'Ground spray' })).toBe('Ground spray: its rate per acre has to be set.');
    expect(readyReasonText({ code: 'FIELD_PAYER_MISSING', field_id: 'F1', field_name: 'North 40' })).toBe('North 40: nobody is set to pay for it. Set who pays on the field.');
  });

  it('says when a job has nothing to bill', () => {
    expect(readyReasonText({ code: 'NOTHING_TO_BILL' })).toBe('Nothing to bill: everything on this job is $0.');
  });

  it('says a question once when a product has it for the customer\'s supply and for ours', () => {
    const twice = { code: 'AMOUNT_NOT_SETTLED', product_id: 'P1', product_name: 'Weedout' };
    const field = (field_id: string) => ({ code: 'FIELD_PAYER_MISSING', field_id, field_name: 'North 40' });
    panel(usage({ ready_reasons: [twice, twice, field('F1'), field('F2')] }));
    expect(screen.getAllByText(/^Weedout: its amount is unknown/)).toHaveLength(1);
    expect(screen.getAllByText(/^North 40: nobody is set to pay/)).toHaveLength(2);
  });

  it('takes the amounts the database takes', () => {
    for (const good of ['0', '12', '12.5', '.25', '0.1234', ' 7 ']) expect(typedQuantityProblem(good)).toBeNull();
    for (const bad of ['', '-1', '1.23456', '1,000', '1e3', 'abc', '.', '5.']) expect(typedQuantityProblem(bad)).not.toBeNull();
  });

  it('says no charge for a product that bills at $0, whoever made it free', () => {
    panel(usage({ products: [product({ flagged: false, billable: 10, has_price: false, zero_price_confirmed: true })] }));
    expect(screen.getAllByText('No charge').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /free of charge/ })).toBeNull();
  });

  it('lists only the products a correction moved', () => {
    const line = (id: string, billable: number | null) => ({ product_id: id, product_name: id, unit: 'gal', billable });
    expect(billableChanges(correction({ billable_before: [line('A', 1), line('B', 2), line('D', null)], billable_after: [line('A', 1), line('B', 3), line('C', 4), line('D', 5)] })))
      .toEqual(['B 2 gal → 3 gal', 'D not decided → 5 gal', 'C none → 4 gal']);
    expect(billableChanges(correction({ billable_before: [line('A', 10.00001)], billable_after: [line('A', 10.00004)] })))
      .toEqual(['A 10 gal, changed by under 0.0001']);
    // Taken to an amount of 0: nothing bills, so its $0 is not named.
    expect(billableChanges(correction({ billable_before: [{ ...line('A', 10), zero_price_confirmed: true }], billable_after: [{ ...line('A', 0), zero_price_confirmed: false }] }))).toEqual(['A 10 gal → 0 gal']);
    const free = (value?: boolean) => [{ ...line('A', 10), zero_price_confirmed: value }];
    expect(billableChanges(correction({ billable_before: free(false), billable_after: free(true) }))).toEqual(['A 10 gal, now no charge']);
    expect(billableChanges(correction({ billable_before: free(true), billable_after: free(false) }))).toEqual(['A 10 gal, its $0 price no longer applies']);
    expect(billableChanges(correction({ billable_before: free(), billable_after: free(true) }))).toEqual([]);
    expect(billableChanges(correction({ billable_before: free(false), billable_after: [{ ...line('A', 12), zero_price_confirmed: true }] }))).toEqual(['A 10 gal → 12 gal, now no charge']);
    expect(billableChanges(correction({ billable_before: [], billable_after: free(true) }))).toEqual(['A none → 10 gal, now no charge']);
    expect(billableChanges(correction({ billable_before: free(true), billable_after: [{ ...line('A', null), zero_price_confirmed: false }] }))).toEqual(['A 10 gal → not decided']);
  });

  it('gives each person what the database allows', () => {
    const open = { corrections: [correction({ closed_at: null })], open_correction_id: 'C1' };
    expect(usageRights(usage(), 'completed', false)).toMatchObject({ editPasses: false, decide: true, note: false, startCorrection: true, finishCorrection: false });
    expect(usageRights(usage(open), 'completed', false)).toMatchObject({ editPasses: true, decide: true, note: true, startCorrection: false, finishCorrection: true });
    // After an invoice: admin only, and an amount changes only inside a correction.
    expect(usageRights(usage({ invoiced: true, status: 'invoiced' }), 'invoiced', false)).toMatchObject({ decide: false, startCorrection: false });
    expect(usageRights(usage({ invoiced: true, status: 'invoiced' }), 'invoiced', true)).toMatchObject({ decide: false, startCorrection: true });
    expect(usageRights(usage({ ...open, invoiced: true, status: 'invoiced' }), 'invoiced', true)).toMatchObject({ editPasses: true, decide: true });
    expect(usageRights(usage({ ...open, invoiced: true, status: 'invoiced' }), 'invoiced', false)).toMatchObject({ correcting: true, editPasses: false, finishCorrection: false });
    // Ended unsprayed from the field: there is no spray record to correct.
    expect(usageRights(usage({ ready_reasons: [{ code: 'ENDED_UNSPRAYED' }] }), 'completed', true).startCorrection).toBe(false);
    // The two reads disagree: offer nothing from the older one. An open job stays editable without usage.
    expect(usageRights(usage(), 'in_progress', true)).toMatchObject({ open: true, editPasses: true, decide: false, note: false, startCorrection: false });
    expect(usageRights(null, 'scheduled', false)).toMatchObject({ editPasses: true, decide: false });
  });
});

describe('the rate if the whole tank went on', () => {
  const text = (over: Partial<TankRate> = {}, leftover = 0) => tankRateText(usage({ tanks: [{
    load_id: 'bbbbbb22', confirmed_at: '2026-12-01T14:00:00Z', vehicle_id: null, mixed_by_name: null, finished_gallons: 400, carried_in_gallons: 0,
    leftover_gallons: leftover, leftover_disposition: leftover ? 'to_tote' : 'ran_dry', contents: [], acres_by_job: [] }] }), tankRate(over), 1);

  it('says what the record says, the higher rate, and the label only when just that rate is over', () => {
    expect(text()).toBe('Weedout, pass 1: the spray record says 0.13 gal per acre. If the whole tank went on its acres it was 0.2. That would be over the label maximum of 0.15 gal per acre.');
    expect(text({ over_only_if_whole: false })).toBe('Weedout, pass 1: the spray record says 0.13 gal per acre. If the whole tank went on its acres it was 0.2.');
    expect(text({ over_only_if_whole: false, label_rate: null, label_whole_tank_rate: null, max_rate: null, max_rate_unit: null, rate_unit: 'gal/ac' }, 100))
      .toBe('Weedout, pass 1: the spray record says 0.13 gal/ac. If everything but the leftover went on its acres it was 0.2.');
  });

  it('gives the rate in the label unit when the record prints another one, and never two equal numbers', () => {
    expect(text({ record_rate: 16.64, tank_rate: 16.64, whole_tank_rate: 25.6, rate_unit: 'fl oz' }))
      .toBe('Weedout, pass 1: the spray record says 16.64 fl oz per acre. If the whole tank went on its acres it was 25.6. That would be 0.2 gal per acre, over the label maximum of 0.15 gal per acre.');
    expect(text({ whole_tank_rate: 0.15000004, label_whole_tank_rate: 0.15000004 })).toContain('That would be 0.15000004 gal per acre, over the label maximum of 0.15 gal per acre.');
  });

  it('separates the record from this tank when the pass used another tank too', () => {
    expect(text({ record_rate: 0.10833333 }))
      .toContain('the spray record says 0.1083 gal per acre over all its tanks, with 0.13 gal per acre from this one. If the whole tank went on its acres it was 0.2.');
  });

  it('does not quote the filed record while a correction is open, and says when a pass is not on screen yet', () => {
    const correcting = usage({ open_correction_id: 'C1' });
    expect(tankRateText(correcting, tankRate({ over_only_if_whole: false }), 1)).toBe('Weedout, pass 1: as entered now, the pass comes to 0.13 gal per acre. If the whole tank went on its acres it was 0.2.');
    expect(tankRateText(usage({ status: 'in_progress' }), tankRate(), 1)).toContain('pass 1: as entered now, the pass comes to 0.13');
    expect(tankRateText(usage(), tankRate(), 0)).toContain('Weedout, a pass not on this screen yet (press Refresh): the spray record says');
  });

  it('tells two very small rates apart', () => {
    const small = { record_rate: 0.000052, tank_rate: 0.000052, whole_tank_rate: 0.00008, label_rate: 0.000052, label_whole_tank_rate: 0.00008, max_rate: 0.00006 };
    expect(text(small)).toBe('Weedout, pass 1: the spray record says 0.000052 gal per acre. If the whole tank went on its acres it was 0.00008. That would be 0.00008 gal per acre, over the label maximum of 0.00006 gal per acre.');
    expect(labelIfWholeText(usage(), [tankRate(small)], () => 1)).toContain('pass 1 at 0.000052 gal per acre, or 0.00008 if');
  });

  it('lists a pass once for the label, at the higher of two tanks, and nothing from an older database', () => {
    const rows = [tankRate(), tankRate({ load_id: 'cccccc33', label_rate: 0.14, label_whole_tank_rate: 0.3 }), tankRate({ record_id: 'R2' }), tankRate({ record_id: 'R3', over_only_if_whole: false })];
    const value = usage({ tank_rates: rows });
    expect(overOnlyIfWhole(value).map((r) => [r.record_id, r.load_id])).toEqual([['R1', 'cccccc33'], ['R2', 'bbbbbb22']]);
    expect(labelIfWholeText(value, overOnlyIfWhole(value), (id) => Number(id.slice(1))))
      .toBe('Label maximum 0.15 gal per acre. From the tank not accounted for: pass 1 at 0.14 gal per acre, or 0.3 if the whole tank went on its acres; pass 2 at 0.13 gal per acre, or 0.2 if the whole tank went on its acres. Check the gallons per acre.');
    expect(overOnlyIfWhole(usage())).toEqual([]);
    const shared = usage({ flags: [{ code: 'SHARED_TANK_OPEN', load_id: 'bbbbbb22', product_id: null, percent: null }] });
    expect(labelIfWholeText(shared, [tankRate()], () => 1)).toMatch(/Another job on this tank is still open, so this can still change\. Check the gallons per acre\.$/);
    expect(labelIfWholeText(shared, [tankRate({ load_id: 'cccccc33' })], () => 1)).not.toContain('Another job');
    // The shared tank is the lower of the pass's two, so the list shows the other one: it is still said (Sol LOW 8).
    const lower = usage({ flags: shared.flags, tank_rates: [tankRate(), tankRate({ load_id: 'cccccc33', label_whole_tank_rate: 0.3 })] });
    expect(overOnlyIfWhole(lower).map((r) => r.load_id)).toEqual(['cccccc33']);
    expect(labelIfWholeText(lower, overOnlyIfWhole(lower), () => 1)).toContain('Another job on this tank is still open');
  });
});

describe('FieldJobUsagePanel', () => {
  it('sends the planned choice with the state on screen and no quantity', async () => {
    panel(usage());
    fireEvent.click(screen.getByRole('button', { name: 'Choose the amount to bill for Weedout' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Choose the amount to bill.')).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
    await pick(/Bill/, /Planned: 10 gal/);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('decide_field_job_product', {
      p_job_id: 'J1', p_product_id: 'P1', p_choice: 'planned', p_state: 's1', p_quantity: null, p_reason: null, p_idempotency_key: 'key-1',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a typed amount needs a good number and a reason', async () => {
    panel(usage());
    fireEvent.click(screen.getByRole('button', { name: 'Choose the amount to bill for Weedout' }));
    await pick(/Bill/, /Type an amount/);
    fireEvent.change(screen.getByRole('textbox', { name: /^Amount/ }), { target: { value: '11.23456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/at most 4 decimals/)).toBeInTheDocument();
    expect(screen.getByText('A typed amount needs a reason.')).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: /^Amount/ }), { target: { value: '11.25' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^Reason/ }), { target: { value: ' Spilled some ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rpc.mock.calls[0][1]).toMatchObject({ p_choice: 'typed', p_quantity: '11.25', p_reason: 'Spilled some' }));
  });

  it('withdraws the dialog when the amounts move under it', () => {
    const { rerender } = panel(usage());
    fireEvent.click(screen.getByRole('button', { name: 'Choose the amount to bill for Weedout' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    rerender(<FieldJobUsagePanel usage={usage({ products: [product({ state: 's2' })] })} names={(_, name) => name} closed canDecide busy={false} send={send} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('confirms a free product with a reason, and says why the job is not ready to bill', async () => {
    panel(usage({
      products: [product({ flagged: false, billable: 10, has_price: false })],
      ready_reasons: [{ code: 'ZERO_PRICE', product_id: 'P1', product_name: 'Weedout' }],
    }));
    expect(screen.getByText('Weedout: no price. Confirm that it is free of charge.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Weedout is free of charge' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Sample' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm no charge' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('confirm_field_job_zero_price', { p_job_id: 'J1', p_product_id: 'P1', p_state: 's1', p_reason: 'Sample', p_idempotency_key: 'key-1' }));
  });

  it("offers no choice to a reader, nor on the customer's own product", () => {
    const { unmount } = panel(usage(), false);
    expect(screen.queryByRole('button', { name: /Choose the amount/ })).not.toBeInTheDocument();
    expect(screen.getByText('Not decided')).toBeInTheDocument();
    unmount();
    panel(usage({ products: [product({ customer_supplied: true, flagged: false, billable: 0, has_price: false })] }));
    expect(screen.getByText("Not billed: customer's own product")).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Ready to bill')).toBeInTheDocument();
  });
});

describe('tanks, label rates and corrections', () => {
  const tank = (id: string) => ({
    load_id: id, confirmed_at: '2026-12-01T14:00:00Z', vehicle_id: 'v1', mixed_by_name: 'Pat', finished_gallons: 400, carried_in_gallons: 0, leftover_gallons: 25,
    leftover_disposition: 'to_tote' as const, contents: [{ product_id: 'P1', customer_supplied: false, used: 9 }, { product_id: 'P9', customer_supplied: false, used: 1 }],
    acres_by_job: [{ job_id: 'J1', job_number: 'JOB-1', acres: 40 }],
  });
  const reading = (value: FieldJobUsage) => ({ usage: value, otherProducts: new Map([['P9', { name: 'Spreader', unit: 'qt' }]]), lots: [] });
  const two = usage({ tanks: [tank('aaaaaa11'), tank('bbbbbb22')], flags: [{ code: 'TANK_UNACCOUNTED', load_id: 'bbbbbb22', product_id: null, percent: 12.5 }] });

  it('lists the tanks needing a look first, and the rest on request', () => {
    render(<MemoryRouter><FieldJobTankLog reading={reading(two)} rigName={() => 'Rig 3'} passNumber={() => 1} canCorrect /></MemoryRouter>);
    expect(screen.getByText('12.5% of this tank was neither sprayed nor recorded as left over.')).toBeInTheDocument();
    expect(screen.getByText('Used: Weedout 9 gal, Spreader 1 qt')).toBeInTheDocument();
    expect(screen.queryByText(/Tank AAAAAA/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Correct Tank BBBBBB' })).toHaveAttribute('href', '/mixer?load=bbbbbb22&job=J1');
    fireEvent.click(screen.getByRole('button', { name: 'Show all tanks' }));
    expect(screen.getByText(/Tank AAAAAA/)).toBeInTheDocument();
    // An older database sends no rates: the tank's own message stands alone.
    expect(screen.queryByText('Check the gallons per acre.')).not.toBeInTheDocument();
  });

  it('shows the rates on the tank they are for, in pass order, with one line on what to do', () => {
    const rates = [tankRate({ record_id: 'R2' }), tankRate()];
    render(<MemoryRouter><FieldJobTankLog reading={reading({ ...two, tank_rates: rates })} rigName={() => null} passNumber={(id) => Number(id.slice(1))} canCorrect={false} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Show all tanks' }));
    const card = screen.getByText(/Tank BBBBBB/).closest('li')!;
    expect(within(card).getAllByRole('listitem').map((li) => li.textContent?.slice(0, 15))).toEqual(['Weedout, pass 1', 'Weedout, pass 2']);
    expect(screen.getAllByText('Check the gallons per acre.')).toHaveLength(1);
    expect(screen.getByText('1 needs a look. This does not stop closing or billing.')).toBeInTheDocument();
  });

  it('lists a pass only the higher rate puts over the label, and asks for no note', () => {
    render(<FieldJobLabelRates usage={usage({ tank_rates: [tankRate()] })} passNumber={() => 1} canNote busy={false} send={send} />);
    expect(screen.getByText('Weedout: may be over the label maximum on 1 pass')).toBeInTheDocument();
    expect(screen.getByText('Label maximum 0.15 gal per acre. From the tank not accounted for: pass 1 at 0.13 gal per acre, or 0.2 if the whole tank went on its acres. Check the gallons per acre.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('hides Correct this tank from someone the database refuses', () => {
    render(<MemoryRouter><FieldJobTankLog reading={reading(two)} rigName={() => null} passNumber={() => 1} canCorrect={false} /></MemoryRouter>);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows a rate just over the label maximum as more than it (Codex)', () => {
    const over = { record_id: 'R1', product_id: 'P1', product_name: 'Weedout', rate: 2.00004, max_rate: 2, max_rate_unit: 'pt/ac', state: 'L1', covered: false };
    render(<FieldJobLabelRates usage={usage({ label_over: [over] })} passNumber={() => 3} canNote busy={false} send={send} />);
    expect(screen.getByText('Label maximum 2 pt/ac. Sprayed: pass 3 at 2.00004 pt/ac.')).toBeInTheDocument();
  });

  it('saves a label note against the rates on screen', async () => {
    const over = { record_id: 'R1', product_id: 'P1', product_name: 'Weedout', rate: 2.5, max_rate: 2, max_rate_unit: 'pt/ac', state: 'L1', covered: false };
    render(<FieldJobLabelRates usage={usage({ label_over: [over] })} passNumber={() => 3} canNote busy={false} send={send} />);
    expect(screen.getByText('Label maximum 2 pt/ac. Sprayed: pass 3 at 2.5 pt/ac.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add a label note for Weedout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save note' }));
    expect(await screen.findByText('Type the note first.')).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: /Note/ }), { target: { value: ' Agronomist agreed ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('save_field_job_label_note', { p_job_id: 'J1', p_product_id: 'P1', p_state: 'L1', p_note: 'Agronomist agreed', p_idempotency_key: 'key-1' }));
  });

  it('starts a correction with a reason, as a new request after an earlier one', async () => {
    render(<StartCorrection usage={usage({ corrections: [correction()] })} hasUnsavedEdits={false} busy={false} send={send} />);
    fireEvent.click(screen.getByRole('button', { name: 'Correct job' }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Wrong acres' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start correction' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('start_field_job_correction', { p_job_id: 'J1', p_reason: 'Wrong acres', p_idempotency_key: 'key-1' }));
    expect(scopes[0]).toEqual(['start_field_job_correction', 'J1', 1, 'Wrong acres']);
  });

  it('shows changed usage after an invoice and the records whose lots were cleared', () => {
    const line = (billable: number) => [{ product_id: 'P1', product_name: 'Weedout', unit: 'gal', billable }];
    const value = usage({ corrections: [correction({ had_invoice: true, usage_changed: true, billable_before: line(10), billable_after: line(8) })] });
    const { rerender } = render(<MemoryRouter><CorrectionHistory usage={value} lots={[{ id: 'A1', record_number: 'APP-7', missing: ['Weedout', 'Wetter'] }]} /></MemoryRouter>);
    expect(screen.getByText('Usage changed')).toBeInTheDocument();
    expect(screen.getByText(/Weedout 10 gal → 8 gal.*the invoice was not changed/)).toBeInTheDocument();
    expect(screen.getByText('APP-7: no lot for Weedout, Wetter')).toBeInTheDocument();
    // Undecided before and after, while the acres moved: say only what is known.
    const undecided = usage({ corrections: [correction({ usage_changed: true })] });
    rerender(<MemoryRouter><CorrectionHistory usage={undecided} lots={[]} /></MemoryRouter>);
    expect(screen.getByText(/The sprayed acres changed; the amounts to bill are the same or not decided yet/)).toBeInTheDocument();
    rerender(<MemoryRouter><CorrectionHistory usage={value} lots={null} /></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not check which spray records');
  });
});
