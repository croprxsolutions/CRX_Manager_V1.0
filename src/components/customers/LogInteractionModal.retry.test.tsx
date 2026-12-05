import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent, act } from '@testing-library/react';

// Regression guards for the retry-safe call logging RPC (migration
// 20260717113000_log_customer_interaction_rpc.sql):
//  1. A failed save retried in the same modal session sends the SAME
//     idempotency key — the server dedups a response lost after commit.
//  2. A confirmed success resets the key — the next log is a new intent.
//  3. Reopening the modal after an abandoned failure resets the key (RLS
//     review M1: a stale key must not silently replay an old result for a
//     new call, possibly for a different customer).
//  4. Partial success (interaction committed, follow-up failed) warns and
//     still completes the log — the interaction-first UX.

const { toastSpy, rpcSpy, lookupSpy, logActivitySpy } = vi.hoisted(() => ({
  toastSpy: vi.fn(),
  rpcSpy: vi.fn(),
  lookupSpy: vi.fn(),
  logActivitySpy: vi.fn(),
}));
vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: toastSpy }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/db')>();
  const chain = (table: string) => {
    const self: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'neq', 'is', 'order', 'limit']) {
      self[method] = () => self;
    }
    self.then = (resolve: (v: unknown) => unknown) => lookupSpy(table).then(resolve);
    return self;
  };
  return {
    ...actual,
    supabase: { from: chain, rpc: rpcSpy },
  };
});
vi.mock('../../lib/activityLogger', () => ({ logActivity: logActivitySpy }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import LogInteractionModal from './LogInteractionModal';
import { Sentry } from '../../lib/sentry';

const SUCCESS = {
  data: { success: true, interaction_id: 'int-1', follow_up_requested: false, follow_up_note_id: null, follow_up_error: null },
  error: null,
};

const baseProps = {
  onClose: vi.fn(),
  customerId: 'customer-1',
  userId: 'user-1',
  customerName: 'Farm Beta',
  onLogged: vi.fn(),
};

// A lookup may load while the draft is being typed. Save waits for that
// lookup so it can include the selected or default contact.
async function modalReady() {
  await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log Call' })).toBeEnabled());
}

async function fillSummaryAndSave(text = 'Talked pricing') {
  const textarea = document.querySelector('textarea');
  expect(textarea).not.toBeNull();
  fireEvent.change(textarea as HTMLTextAreaElement, { target: { value: text } });
  await clickSave();
}

async function clickSave() {
  const button = () => screen.getByRole('button', { name: /Log Call/ }) as HTMLButtonElement;
  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.click(button());
}

function sentKey(callIndex: number): string {
  const args = rpcSpy.mock.calls[callIndex];
  expect(args[0]).toBe('log_customer_interaction');
  return (args[1] as { p_idempotency_key: string }).p_idempotency_key;
}

describe('LogInteractionModal retry-safe logging', () => {
  beforeEach(() => {
    rpcSpy.mockReset();
    logActivitySpy.mockReset().mockResolvedValue(true);
    lookupSpy.mockReset().mockResolvedValue({ data: [], error: null });
    toastSpy.mockClear();
    baseProps.onClose.mockClear();
    baseProps.onLogged.mockClear();
  });
  afterEach(cleanup);

  it('keeps a draft typed while contact and assignee details are loading', async () => {
    let finishLookups!: (value: { data: unknown[]; error: null }) => void;
    lookupSpy.mockReturnValue(new Promise((resolve) => { finishLookups = resolve; }));
    render(<LogInteractionModal open {...baseProps} />);
    const summary = document.querySelector('textarea')!;
    fireEvent.change(summary, { target: { value: 'Draft from the call' } });
    await act(async () => { finishLookups({ data: [], error: null }); });
    expect(summary.value).toBe('Draft from the call');
  });

  it.each([
    { failedTable: 'profile_public_view', availableOption: 'Primary Person (Primary)' },
    { failedTable: 'customer_contacts', availableOption: 'Available Assignee' },
  ])('can still use the healthy options when $failedTable fails', async ({ failedTable, availableOption }) => {
    lookupSpy.mockImplementation(async (table: string) => {
      if (table === failedTable) return { data: null, error: new Error('Lookup failed') };
      return {
        data: table === 'customer_contacts'
          ? [{ id: 'primary', name: 'Primary Person', is_primary: true }]
          : [{ id: 'rep-1', full_name: 'Available Assignee' }],
        error: null,
      };
    });
    render(<LogInteractionModal open {...baseProps} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create follow-up' }));
    expect(await screen.findByRole('option', { name: availableOption })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry options' })).toBeEnabled();
  });

  it('can log an ordinary call while only the optional assignee directory is pending', async () => {
    lookupSpy.mockImplementation((table: string) => table === 'profile_public_view'
      ? new Promise(() => {})
      : Promise.resolve({
        data: [{ id: 'primary', name: 'Primary Person', is_primary: true }],
        error: null,
      }));
    rpcSpy.mockResolvedValue(SUCCESS);
    render(<LogInteractionModal open {...baseProps} />);
    expect(await screen.findByRole('option', { name: 'Primary Person (Primary)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create follow-up' }));
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create follow-up' }));
    await fillSummaryAndSave();
    expect(rpcSpy.mock.calls[0][1]).toMatchObject({ p_contact_id: 'primary' });
  });

  it('can save without a contact when the rep explicitly skips a pending contact lookup', async () => {
    lookupSpy.mockImplementation((table: string) => table === 'customer_contacts'
      ? new Promise(() => {})
      : Promise.resolve({ data: [], error: null }));
    rpcSpy.mockResolvedValue(SUCCESS);
    render(<LogInteractionModal open {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: /Contact/ }), { target: { value: '' } });
    await fillSummaryAndSave();
    expect(rpcSpy.mock.calls[0][1].p_contact_id).toBeUndefined();
  });

  it('can save a deliberately unassigned follow-up while the assignee lookup is pending', async () => {
    lookupSpy.mockImplementation((table: string) => table === 'profile_public_view'
      ? new Promise(() => {})
      : Promise.resolve({ data: [], error: null }));
    rpcSpy.mockResolvedValue({
      ...SUCCESS,
      data: { ...SUCCESS.data, follow_up_requested: true, follow_up_note_id: 'task-1' },
    });
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create follow-up' }));
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Assignee' }), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Call back' } });
    await fillSummaryAndSave();
    expect(rpcSpy.mock.calls[0][1]).toMatchObject({ p_follow_up_title: 'Call back', p_follow_up_assigned_to: undefined });
  });

  it('retries only the failed lookup and preserves a healthy assignee selection', async () => {
    let contactsReads = 0;
    lookupSpy.mockImplementation(async (table: string) => {
      if (table === 'profile_public_view') {
        return { data: [{ id: 'rep-1', full_name: 'Available Assignee' }], error: null };
      }
      contactsReads += 1;
      if (contactsReads === 1) return { data: null, error: new Error('Contact lookup failed') };
      return { data: [{ id: 'primary', name: 'Primary Person', is_primary: true }], error: null };
    });
    render(<LogInteractionModal open {...baseProps} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create follow-up' }));
    await screen.findByRole('option', { name: 'Available Assignee' });
    const assignee = screen.getByRole('combobox', { name: 'Assignee' });
    fireEvent.change(assignee, { target: { value: 'rep-1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry options' }));
    expect(await screen.findByRole('option', { name: 'Primary Person (Primary)' })).toBeInTheDocument();
    expect(lookupSpy.mock.calls.filter(([table]) => table === 'profile_public_view')).toHaveLength(1);
    expect(assignee).toHaveValue('rep-1');
  });

  it('sends the RPC the full interaction shape with an idempotency key', async () => {
    rpcSpy.mockResolvedValue(SUCCESS);
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(1));
    const params = rpcSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(params.p_customer_id).toBe('customer-1');
    expect(params.p_interaction_type).toBe('call');
    expect(params.p_direction).toBe('outbound');
    expect(params.p_summary).toBe('Talked pricing');
    expect(typeof params.p_occurred_at).toBe('string');
    expect(params.p_follow_up_title).toBeUndefined();
    expect(params.p_idempotency_key).toBeTruthy();
    await waitFor(() => expect(baseProps.onLogged).toHaveBeenCalled());
    expect(toastSpy).toHaveBeenCalledWith('success', 'Interaction logged');
  });

  it('settles a confirmed interaction while the activity feed write is still pending', async () => {
    rpcSpy.mockResolvedValue(SUCCESS);
    logActivitySpy.mockImplementation(() => new Promise(() => {}));
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(baseProps.onClose).toHaveBeenCalled());
    expect(baseProps.onLogged).toHaveBeenCalled();
    expect(logActivitySpy).toHaveBeenCalled();
  });

  it('keeps lookup retry and repeat save disabled while saving', async () => {
    lookupSpy.mockImplementation(async (table: string) => table === 'customer_contacts'
      ? { data: null, error: new Error('Lookup failed') }
      : { data: [], error: null });
    rpcSpy.mockImplementation(() => new Promise(() => {}));
    render(<LogInteractionModal open {...baseProps} />);
    const retry = await screen.findByRole('button', { name: 'Retry options' });
    const saveButton = screen.getByRole('button', { name: 'Log Call' });
    await fillSummaryAndSave();
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    fireEvent.click(saveButton);
    expect(lookupSpy.mock.calls.filter(([table]) => table === 'customer_contacts')).toHaveLength(1);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab inside the modal while the save is pending and all controls are disabled', async () => {
    rpcSpy.mockImplementation(() => new Promise(() => {}));
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    expect(rpcSpy).toHaveBeenCalled();
    const panel = document.querySelector('[data-modal-panel]');
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(panel).toHaveFocus();
  });

  it('does not close a new customer draft when the previous save finishes', async () => {
    let finishSave!: (value: typeof SUCCESS) => void;
    rpcSpy.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    const view = render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    view.rerender(<LogInteractionModal open {...baseProps} customerId="customer-2" customerName="Farm Gamma" />);
    const newDraft = screen.getByRole('textbox', { name: 'Summary' });
    fireEvent.change(newDraft, { target: { value: 'New customer draft' } });
    await act(async () => finishSave(SUCCESS));

    expect(logActivitySpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith('success', 'Interaction logged for Farm Beta');
    expect(baseProps.onClose).not.toHaveBeenCalled();
    expect(baseProps.onLogged).not.toHaveBeenCalled();
    expect(newDraft).toHaveValue('New customer draft');
  });

  it('reports an earlier save failure after the customer changes without affecting the new draft', async () => {
    let failSave!: (error: Error) => void;
    rpcSpy.mockImplementationOnce(() => new Promise((_resolve, reject) => { failSave = reject; }));
    const view = render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    view.rerender(<LogInteractionModal open {...baseProps} customerId="customer-2" customerName="Farm Gamma" />);
    const newDraft = screen.getByRole('textbox', { name: 'Summary' });
    fireEvent.change(newDraft, { target: { value: 'New customer draft' } });
    await act(async () => failSave(new Error('network timeout')));

    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), { extra: { context: 'LogInteractionModal.save' } });
    expect(toastSpy).toHaveBeenCalledWith('warning', 'Could not confirm the interaction was saved for Farm Beta. Check their timeline before logging it again.');
    expect(baseProps.onClose).not.toHaveBeenCalled();
    expect(baseProps.onLogged).not.toHaveBeenCalled();
    expect(newDraft).toHaveValue('New customer draft');
  });

  it('keeps the sent contact stable when a lookup recovers before retrying a save', async () => {
    lookupSpy.mockImplementationOnce(async () => ({ data: null, error: new Error('Lookup failed') }));
    rpcSpy.mockResolvedValueOnce({ data: null, error: new Error('network timeout') }).mockResolvedValueOnce(SUCCESS);
    render(<LogInteractionModal open {...baseProps} />);
    const retryOptions = await screen.findByRole('button', { name: 'Retry options' });
    await fillSummaryAndSave();
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('error', expect.any(String)));
    lookupSpy.mockResolvedValueOnce({ data: [{ id: 'primary', name: 'Primary Person', is_primary: true }], error: null });
    fireEvent.click(retryOptions);
    await screen.findByRole('option', { name: 'Primary Person (Primary)' });
    await clickSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(2));
    expect(rpcSpy.mock.calls[1][1].p_contact_id).toBeUndefined();
    expect(sentKey(1)).toBe(sentKey(0));
  });

  it('a same-session retry after a failed save reuses the SAME idempotency key', async () => {
    rpcSpy.mockResolvedValueOnce({ data: null, error: new Error('network timeout') });
    rpcSpy.mockResolvedValueOnce(SUCCESS);
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('error', expect.any(String)));
    await clickSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).toBe(sentKey(0));
  });

  it('after a confirmed success the next save uses a NEW key', async () => {
    rpcSpy.mockResolvedValue(SUCCESS);
    const view = render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(1));
    view.rerender(<LogInteractionModal open={false} {...baseProps} />);
    view.rerender(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave('Second call');
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).not.toBe(sentKey(0));
  });

  it('reopening the modal after an ABANDONED failure resets the key (no stale replay)', async () => {
    rpcSpy.mockResolvedValue({ data: null, error: new Error('network timeout') });
    const view = render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(1));
    // Abandon: close without retrying, then open a fresh logging intent.
    view.rerender(<LogInteractionModal open={false} {...baseProps} />);
    view.rerender(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave('Different call');
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).not.toBe(sentKey(0));
  });

  it('keeps an edited draft available after verifying an earlier attempt saved', async () => {
    // Server raises INTERACTION_REPLAY_PAYLOAD_MISMATCH when the same key
    // arrives with different values (the first attempt committed; the rep
    // edited the form before retrying).
    rpcSpy.mockResolvedValue({ data: null, error: { message: 'INTERACTION_REPLAY_PAYLOAD_MISMATCH: this key already logged an interaction with different values' } });
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    await fillSummaryAndSave();
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('warning', expect.stringContaining('already saved')));
    expect(baseProps.onLogged).toHaveBeenCalled(); // timeline refresh shows what actually saved
    expect(baseProps.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Summary' })).toHaveValue('Talked pricing');
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeDisabled();
    expect(toastSpy).not.toHaveBeenCalledWith('error', expect.any(String));
  });

  it('partial success (follow-up failed server-side) warns and still completes the log', async () => {
    rpcSpy.mockResolvedValue({
      data: { success: true, interaction_id: 'int-1', follow_up_requested: true, follow_up_note_id: null, follow_up_error: 'note insert failed' },
      error: null,
    });
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    fireEvent.click(screen.getByRole('checkbox', { name: /Create follow-up/ }));
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Call back Tuesday' } });
    await fillSummaryAndSave();
    await waitFor(() => expect(rpcSpy).toHaveBeenCalledTimes(1));
    const params = rpcSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(params.p_follow_up_title).toBe('Call back Tuesday');
    expect(params.p_follow_up_content).toContain('Talked pricing');
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('warning', expect.stringContaining('follow-up')));
    expect(baseProps.onLogged).toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalledWith('success', 'Interaction logged');
    expect(baseProps.onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Title')).toHaveValue('Call back Tuesday');
    expect(screen.getByRole('button', { name: 'Log Call' })).toBeDisabled();
  });
});

// Audit 3 Dec on #2778 (Taha, 4 Dec): Office may log calls only, so its modal offers no other type.
describe('LogInteractionModal for Office (callOnly)', () => {
  beforeEach(() => {
    lookupSpy.mockResolvedValue({ data: [], error: null });
  });
  afterEach(() => cleanup());

  it('offers only Call', async () => {
    render(<LogInteractionModal open {...baseProps} callOnly />);
    await modalReady();
    const typeGroup = screen.getByText('Type').closest('fieldset') as HTMLElement;
    const labels = [...typeGroup.querySelectorAll('button')].map((b) => b.textContent?.trim().toLowerCase());
    expect(labels).toEqual(['call']);
  });

  it('offers every type to the other roles', async () => {
    render(<LogInteractionModal open {...baseProps} />);
    await modalReady();
    const typeGroup = screen.getByText('Type').closest('fieldset') as HTMLElement;
    expect(typeGroup.querySelectorAll('button')).toHaveLength(6);
  });
});
