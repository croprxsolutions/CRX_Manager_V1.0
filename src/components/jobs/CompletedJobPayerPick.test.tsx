/** The farm picked on a completed job: what is asked of the database, and what the office is told when the answer is no, or never comes. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const { mockRpc, mockToast } = vi.hoisted(() => ({ mockRpc: vi.fn(), mockToast: vi.fn() }));
vi.mock('../../lib/db', async (orig) => ({ ...(await (orig() as Promise<Record<string, unknown>>)), supabase: { rpc: mockRpc, from: vi.fn() }, assertRpcResult: (data: unknown) => data }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));

import { CompletedJobPayerPick } from './CompletedJobPayerPick';

const SAVED = { data: { success: true }, error: null };
const LOST = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const REFUSED = { data: null, error: { message: 'JOB_PAYER_PICK_REFUSED: Nothing was saved. This field has a payer by now.', code: 'P0001' } };
const onSaved = vi.fn(); const onUnsaved = vi.fn();
let here = true;

const show = (savedId = '') => render(
  <CompletedJobPayerPick jobId="job" fieldId="north" fieldName="North 40" savedId={savedId} disabled={false} userId="user" ask={(action) => action()}
    options={() => [{ value: 'jones', label: 'Jones Farm' }, { value: 'smith', label: 'Smith Farm' }]}
    onUnsaved={onUnsaved} captureJob={() => () => here} onSaved={onSaved} />);
async function pick(name: string) {
  const box = screen.getByLabelText('Farm that pays for North 40');
  await act(async () => { fireEvent.focus(box); fireEvent.change(box, { target: { value: name } }); });
  await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByText(name)); });
}
const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save payer' })); });
const keys = () => mockRpc.mock.calls.map(([, args]) => (args as { p_idempotency_key: string }).p_idempotency_key);
const told = () => mockToast.mock.calls.map(([kind, text]) => `${kind}: ${text}`);
const NO_ANSWER = 'error: No answer came back, so the farm for North 40 may or may not be saved. Check what the job shows now.';

beforeEach(() => { vi.clearAllMocks(); here = true; onSaved.mockResolvedValue(true); mockRpc.mockResolvedValue(SAVED); });

describe('the farm picked on a completed job', () => {
  it('no answer: it does not say saved or refused, and reads the job again; a press after that is a new request', async () => {
    mockRpc.mockResolvedValueOnce(LOST);
    show();
    await pick('Jones Farm');
    await press();
    expect(told()).toEqual([NO_ANSWER]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    await press();
    expect(new Set(keys()).size).toBe(2);
  });

  it('no answer, and the job cannot be read either: the same farm again is the same request, and another farm in between makes it a new one', async () => {
    mockRpc.mockResolvedValue(LOST);
    onSaved.mockResolvedValue(false);
    show();
    await pick('Jones Farm');
    await press();
    await press();
    await pick('Smith Farm');
    await press();
    await pick('Jones Farm');
    await press();
    const [first, again, smith, jones] = keys();
    expect(again).toBe(first);
    expect(new Set([first, smith, jones]).size).toBe(3);
  });

  it('a refusal says why, reads nothing again, and the next press is a new request', async () => {
    mockRpc.mockResolvedValueOnce(REFUSED);
    show();
    await pick('Jones Farm');
    await press();
    expect(told()).toEqual(['error: Nothing was saved. This field has a payer by now.']);
    expect(onSaved).not.toHaveBeenCalled();
    await press();
    expect(new Set(keys()).size).toBe(2);
    expect(told()[1]).toBe('success: Saved who pays for North 40.');
  });

  it('says that a changed farm is not saved, to the office and to the page, until it is the saved one again', async () => {
    show('jones');
    expect(screen.queryByText(/Not saved yet/)).toBeNull();
    await pick('Smith Farm');
    expect(screen.getByText('Not saved yet. Press Save payer.')).toBeInTheDocument();
    expect(onUnsaved).toHaveBeenLastCalledWith('north', true);
    await pick('Jones Farm');
    expect(screen.queryByText(/Not saved yet/)).toBeNull();
    expect(onUnsaved).toHaveBeenLastCalledWith('north', false);
    expect(screen.getByRole('button', { name: 'Save payer' })).toBeDisabled();
  });

  it.each([['saved', SAVED], ['lost', LOST], ['refused', REFUSED]])('says and reads nothing when the page left the job meanwhile: %s', async (_name, reply) => {
    mockRpc.mockImplementation(async () => { here = false; return reply; });
    show();
    await pick('Jones Farm');
    await press();
    expect(mockToast).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
