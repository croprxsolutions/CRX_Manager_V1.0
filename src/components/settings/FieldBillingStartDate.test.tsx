import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const read = vi.fn();
vi.mock('../../lib/db', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => read() }) }) },
  supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) }, assertRpcResult: (data: unknown) => data, sanitizeError: (e: { message: string }) => e.message,
}));
const toast = vi.fn();
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import FieldBillingStartDate from './FieldBillingStartDate';

// Microseconds: a JavaScript date would lose the last three.
const SHOWN = '2026-12-20T15:04:05.123456+00:00';
let saved = { setting_value: '2026-12-01', updated_at: SHOWN };
let actor = 0;
const onDirty = vi.fn();
const show = () => render(<FieldBillingStartDate actorId={`u${actor}`} onDirty={onDirty} />);
async function clearAndConfirm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Clear date' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save start date' }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Clear date' }));
}

beforeEach(() => {
  actor += 1;
  saved = { setting_value: '2026-12-01', updated_at: SHOWN };
  rpc.mockReset(); read.mockReset(); toast.mockReset();
  read.mockImplementation(async () => ({ data: [saved], error: null }));
});

describe('FieldBillingStartDate', () => {
  it('sends back exactly the time it was shown, after one confirmation', async () => {
    rpc.mockImplementation(async () => { saved = { setting_value: '', updated_at: '2026-12-21T00:00:00+00:00' }; return { data: { success: true, start_date: null }, error: null }; });
    show();
    expect(await screen.findByText('Saved: Dec 1, 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save start date' })).toBeDisabled();
    await clearAndConfirm();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Field billing start date cleared.'));
    expect(rpc).toHaveBeenCalledWith('set_field_billing_start_date', { p_start_date: null, p_shown_updated_at: SHOWN, p_idempotency_key: expect.any(String) });
    expect(await screen.findByText('None saved')).toBeInTheDocument();
  });

  it.each([
    ['FIELD_BILLING_START_DATE_CHANGED: The start date was changed since you opened this. Look at it again before you change it.', /changed since you opened this/],
    ['FIELD_BILLING_START_DATE_LOCKED: a field job has been billed, so the start date can no longer change.', 'A field job has been billed already, so the start date can no longer change.'],
  ])('says a refusal in plain words and shows what is saved now', async (message, words) => {
    rpc.mockImplementation(async () => { saved = { setting_value: '2026-12-10', updated_at: 'later' }; return { data: null, error: { code: 'P0001', message } }; });
    show();
    await clearAndConfirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByText('Saved: Dec 10, 2026')).toBeInTheDocument();
  });

  it('after a lost answer it reads the date again', async () => {
    rpc.mockImplementation(async () => { saved = { setting_value: '', updated_at: 'later' }; throw new TypeError('Failed to fetch'); });
    show();
    await clearAndConfirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(/No answer came back/);
    expect(screen.getByText('None saved')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save start date' })).toBeDisabled();
  });

  it('keeps saying the change may have gone through until the date could be read, and names no saved date meanwhile', async () => {
    rpc.mockImplementation(async () => {
      saved = { setting_value: '', updated_at: 'later' };
      read.mockImplementationOnce(async () => ({ data: null, error: new TypeError('Failed to fetch') })).mockImplementationOnce(async () => ({ data: null, error: new TypeError('Failed to fetch') }));
      throw new TypeError('Failed to fetch');
    });
    show();
    await clearAndConfirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer came back, so this may have gone through.');
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText(/Saved: /)).not.toBeInTheDocument();
    fireEvent.click(again);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(screen.getByRole('alert')).toHaveTextContent('No answer came back, so this may have gone through.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('None saved')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The saved date shown here was read again.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers no Save while the date is being read, or could not be, so nothing is confirmed on a version nobody saw', async () => {
    rpc.mockImplementation(async () => { read.mockImplementationOnce(async () => ({ data: null, error: new TypeError('Failed to fetch') })); throw new TypeError('Failed to fetch'); });
    show();
    await clearAndConfirm();
    const again = await screen.findByRole('button', { name: 'Try again' });
    const save = screen.getByRole('button', { name: 'Save start date' });
    expect(save).toBeDisabled();
    let land = () => {};
    read.mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve({ data: [{ setting_value: '2026-12-10', updated_at: 'another admin' }], error: null }); }));
    fireEvent.click(again);
    fireEvent.click(save);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    land();
    expect(await screen.findByText('Saved: Dec 10, 2026')).toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('keeps a refusal in sight when the date cannot be read after it', async () => {
    rpc.mockImplementation(async () => {
      read.mockImplementationOnce(async () => ({ data: null, error: new TypeError('Failed to fetch') }));
      return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_START_DATE_CHANGED: The start date was changed since you opened this. Look at it again before you change it.' } };
    });
    show();
    await clearAndConfirm();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The start date was changed since you opened this.');
  });

  it('shows nothing where the setting does not exist, and a way to retry a failed read', async () => {
    read.mockImplementationOnce(async () => ({ data: [], error: null }));
    const { container, unmount } = show();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();
    read.mockImplementationOnce(async () => ({ data: null, error: new TypeError('Failed to fetch') }));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not load. No answer came back.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Saved: Dec 1, 2026')).toBeInTheDocument();
  });
});
