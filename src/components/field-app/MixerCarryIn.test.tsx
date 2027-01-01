import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc },
  assertRpcResult: <T,>(data: T | null) => { if (data == null) throw new Error('No data returned'); return data; },
}));

import MixerCarryIn from './MixerCarryIn';
import { estimateText } from './mixerLoadDraft';

type Reply = { data: unknown; error: unknown };
const answers = (data: unknown): Reply => ({ data, error: null });
const refuses = (message: string): Reply => ({ data: null, error: { code: 'P0001', message } });
const carried = (gallons: number, products: object[] = [], more: object = {}) => answers({ reason: 'CARRIED', gallons, leftover_is_current: true, products, ...more });
const nothing = (reason: string) => answers({ reason, gallons: 0, leftover_is_current: null, products: [] });
const of = (name: string, amount: number | null, unit: string | null = 'Gal', own = false) => ({ product_name: name, customer_supplied: own, amount, unit });

const outOfUse = vi.fn();
const panel = (props: Partial<ComponentProps<typeof MixerCarryIn>> = {}) => (
  <MixerCarryIn rigId="r1" turn={1} saving={false} recipeRead onRigOutOfUse={outOfUse} {...props} />);
const box = () => screen.getByRole('status');
const settle = () => act(async () => { await Promise.resolve(); });
async function show(reply: Reply) {
  rpc.mockResolvedValue(reply);
  const view = render(panel());
  await settle();
  return view;
}
/** Each read waits here until the test answers it, in any order. */
function held() {
  const reads: { rig: string; answer: (reply: Reply) => Promise<void> }[] = [];
  rpc.mockImplementation((_name: string, args: { p_vehicle_id: string }) => new Promise<Reply>((resolve) => {
    reads.push({ rig: args.p_vehicle_id, answer: async (reply) => { resolve(reply); await settle(); } });
  }));
  return reads;
}

const UNKNOWN = 'Carry-in could not be checked. Confirm counts the leftover recorded for this rig, which may differ from what is in the tank. Check the tank before filling.';

describe('what a rig carries in', () => {
  beforeEach(() => { rpc.mockReset(); outOfUse.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('names every product with its estimate, whose it is, and what is not known', async () => {
    await show(carried(60, [of('Atrazine', 1.5), of('Dicamba', 0.004), of('Glyphosate', 2, 'Lb', true), of('Oil', null, null)]));
    expect(rpc).toHaveBeenCalledWith('get_rig_carry_in', { p_vehicle_id: 'r1' });
    expect(screen.getByText('Already in this rig: 60 gal carried in from its last load.')).toBeVisible();
    expect(screen.getByText('Estimated from recorded loads:')).toBeVisible();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Atrazine: 1.5 Gal', 'Dicamba: less than 0.01 Gal', "Glyphosate (customer's own): 2 Lb", 'Oil: amount not known']);
    expect(screen.getByText('Confirm counts it for you. Enter only what you add now; the recipe below is the full plan.')).toBeVisible();
    expect(box()).not.toHaveTextContent('current mix');
  });

  it('says when no product is listed, and when the leftover was not recorded for the current mix', async () => {
    await show(carried(60, [], { leftover_is_current: false }));
    expect(box()).toHaveTextContent('No product is listed for it, so check the tank.');
    expect(box()).toHaveTextContent("This leftover was not recorded for that load's current mix, so check the gallons.");
    expect(box()).not.toHaveTextContent('Estimated');
  });

  it.each([
    ['NO_EARLIER_LOAD', 'No earlier load is recorded for this rig. Check the tank before filling.'],
    ['NOTHING_CARRIED', "No carry-in is recorded from this rig's last load."],
    ['NOT_RECORDED', "The last load's leftover was never recorded. Check the tank before filling: Confirm will count 0 gallons carried in."],
    ['EARLIER_NOT_COUNTED', "An earlier load's leftover is still recorded, but Confirm will not count it. Check the tank and ask the office."],
    ['ALREADY_TAKEN', 'The last carry-in was already counted on another load. Check what is left in the tank before filling.'],
  ])('tells %s apart', async (reason, words) => {
    await show(nothing(reason));
    expect(box()).toHaveTextContent(words);
    expect(screen.getByRole('button', { name: 'Check the rig again' })).toBeEnabled();
  });

  it.each([
    ['the database does not have the read yet', { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_rig_carry_in(p_vehicle_id) in the schema cache' } }, UNKNOWN],
    ['no signal', { data: null, error: { message: 'TypeError: Failed to fetch' } }, UNKNOWN],
    ['no rows at all', answers(null), UNKNOWN],
    ['a reason this app does not know', answers({ reason: 'SOMETHING_NEW', gallons: 0, leftover_is_current: null, products: [] }), UNKNOWN],
    ['no product list', answers({ reason: 'CARRIED', gallons: 60, leftover_is_current: true, products: null }), UNKNOWN],
    ['a product with its amount missing', carried(60, [{ product_name: 'Atrazine', customer_supplied: false, unit: 'Gal' }]), UNKNOWN],
    ['gallons beside a reason for none', answers({ reason: 'NOTHING_CARRIED', gallons: 60, leftover_is_current: null, products: [] }), UNKNOWN],
    ['products beside a reason for none', answers({ reason: 'NOTHING_CARRIED', gallons: 0, leftover_is_current: null, products: [of('Atrazine', 1.5)] }), UNKNOWN],
    ['a reason for none with a current mix', answers({ reason: 'NOTHING_CARRIED', gallons: 0, leftover_is_current: true, products: [] }), UNKNOWN],
    ['a reason for none with a field missing', answers({ reason: 'NOTHING_CARRIED', gallons: 0, products: [] }), UNKNOWN],
    ['no word on the current mix', carried(60, [], { leftover_is_current: null }), UNKNOWN],
    ['an amount below zero', carried(60, [of('Atrazine', -1)]), UNKNOWN],
    ['an amount of 0', carried(60, [of('Atrazine', 0)]), UNKNOWN],
    ['an amount too large to be a number', carried(60, [of('Atrazine', Infinity)]), UNKNOWN],
    ['gallons too large to be a number', carried(Infinity), UNKNOWN],
    ['an amount with no unit', carried(60, [of('Atrazine', 1.5, null)]), UNKNOWN],
    ['an amount with a blank unit', carried(60, [of('Atrazine', 1.5, ' ')]), UNKNOWN],
    ['a blank product name', carried(60, [of(' ', 1.5)]), UNKNOWN],
    ['one bad product among good ones', carried(60, [of('Atrazine', 1.5), of('', null, null)]), UNKNOWN],
    ['a session that ran out', { data: null, error: { code: '42501', message: 'permission denied for function get_rig_carry_in' } }, 'You are signed out. Sign in again.'],
    ['a login too old to use', { data: null, error: { code: 'PGRST301', message: 'JWT expired' } }, 'You are signed out. Sign in again.'],
    ['another permission refusal', { data: null, error: { code: '42501', message: 'permission denied for table field_loads' } }, UNKNOWN],
    ['the Mixer page switched off', refuses('PAGE_ACCESS_DENIED: mixer'), 'The Mixer Tablet page is switched off for your login. Ask the office.'],
    ['a login that may not mix', refuses('INSUFFICIENT_ROLE'), 'Your login cannot mix loads. Ask the office.'],

  ] as [string, Reply, string][])('%s never reads as an empty tank, and it can be read again', async (_name, reply, words) => {
    await show(reply);
    expect(screen.getByText(words)).toBeVisible();
    rpc.mockResolvedValue(carried(60, [of('Atrazine', 1.5)]));
    fireEvent.click(screen.getByRole('button', { name: 'Check the rig again' }));
    expect(screen.queryByText(words)).toBeNull();
    await settle();
    expect(box()).toHaveTextContent('60 gal carried in');
  });

  it('a read that never answers ends in a message, and its late answer changes nothing', async () => {
    vi.useFakeTimers();
    const reads = held();
    render(panel());
    expect(box()).toHaveTextContent('Checking what this rig carries in…');
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(screen.getByText(UNKNOWN)).toBeVisible();
    await reads[0].answer(carried(60));
    expect(screen.getByText(UNKNOWN)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Check the rig again' }));
    await reads[1].answer(nothing('NOTHING_CARRIED'));
    expect(box()).toHaveTextContent('No carry-in is recorded');
  });

  it('one rig, then another, then the first again: only the last read shows, whatever order they answer in', async () => {
    const reads = held();
    const { rerender } = render(panel());
    rerender(panel({ rigId: 'r2' }));
    rerender(panel());
    expect(reads.map((read) => read.rig)).toEqual(['r1', 'r2', 'r1']);
    await reads[1].answer(carried(20));
    expect(box()).toHaveTextContent('Checking');
    await reads[2].answer(nothing('NOT_RECORDED'));
    await reads[0].answer(carried(60));
    expect(box()).toHaveTextContent('never recorded');
  });

  it('an answer already shown is read again when its rig is picked again', async () => {
    const reads = held();
    const { rerender } = render(panel());
    await reads[0].answer(carried(60));
    rerender(panel({ rigId: 'r2' }));
    rerender(panel());
    expect(box()).toHaveTextContent('Checking');
    await reads[2].answer(carried(20));
    expect(box()).toHaveTextContent('20 gal');
  });

  it('the button keeps the keyboard, and its words are not part of the message', async () => {
    await show(nothing('NOT_RECORDED'));
    const button = screen.getByRole('button', { name: 'Check the rig again' });
    expect(box()).not.toContainElement(button);
    button.focus();
    fireEvent.click(button);
    expect(box()).toHaveTextContent('Checking');
    expect(button).toHaveFocus();
    await settle();
    expect(button).toHaveFocus();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('a rig the database says is not in use is handed back to be cleared, not kept beside a message', async () => {
    await show(refuses('FIELD_LOAD_RIG_INVALID: select an active rig'));
    expect(outOfUse).toHaveBeenCalledOnce();
  });

  it('while a tank is being saved nothing is read, by the button or by a new job list; what is due is read after it', async () => {
    const { rerender } = await show({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    rerender(panel({ saving: true }));
    expect(screen.getByRole('button', { name: 'Check the rig again' })).toBeDisabled();
    rerender(panel({ saving: true, turn: 2 }));
    await settle();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(box()).toHaveTextContent('Checking');
    rpc.mockResolvedValue(carried(20));
    rerender(panel({ turn: 2 }));
    await settle();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(box()).toHaveTextContent('20 gal');
  });

  it('a read on its way when a save starts is dropped, because it could count the tank being saved, and read again after', async () => {
    const reads = held();
    const { rerender } = render(panel());
    rerender(panel({ saving: true }));
    await reads[0].answer(carried(60));
    expect(box()).toHaveTextContent('Checking');
    rerender(panel());
    await reads[1].answer(carried(20));
    expect(box()).toHaveTextContent('20 gal');
  });

  it('does not point to a recipe that could not be read', async () => {
    rpc.mockResolvedValue(carried(60));
    render(panel({ recipeRead: false }));
    await settle();
    expect(screen.getByText('Confirm counts it for you. Enter only what you add now.')).toBeVisible();
    expect(box()).not.toHaveTextContent('recipe');
  });

  it('a new read of the jobs clears the old answer, and an older read of the same rig never comes back, failed or not', async () => {
    const reads = held();
    const { rerender } = render(panel());
    await reads[0].answer(carried(60));
    expect(box()).toHaveTextContent('60 gal');
    rerender(panel({ turn: 2 }));
    expect(box()).toHaveTextContent('Checking');
    expect(box()).not.toHaveTextContent('60 gal');
    rerender(panel({ turn: 3 }));
    await reads[2].answer(nothing('NOT_RECORDED'));
    await reads[1].answer({ data: null, error: { message: 'late failure' } });
    expect(box()).toHaveTextContent('never recorded');
  });

  it('says nothing while no rig is picked', () => {
    render(panel({ rigId: '' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
});

it.each([[null, null, 'amount not known'], [0.0099, 'Gal', 'less than 0.01 Gal'], [0.01, 'Gal', '0.01 Gal'], [2.5, 'Gal', '2.5 Gal'], [1.23456, 'Lb', '1.235 Lb']])(
  'an estimate of %s %s reads as %s', (amount, unit, words) => { expect(estimateText(amount, unit)).toBe(words); });
