import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Rebates from './Rebates';

type Reply = { data: unknown; error: { code?: string; message: string } | null };

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  logActivity: vi.fn(),
  insertCalls: [] as Array<Record<string, unknown>>,
  insertReplies: [] as Array<() => Promise<unknown>>,
  savedRow: null as Record<string, unknown> | null,
}));

function query(data: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'order', 'limit', 'delete', 'update']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.range = vi.fn((from: number, to: number) =>
    query(Array.isArray(data) ? data.slice(from, to + 1) : data));
  builder.then = (resolve: (value: unknown) => void) => Promise.resolve({ data, error: null }).then(resolve);
  return builder;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
  checkMutationResult: (result: { error: unknown }) => {
    if (result.error) throw result.error;
  },
  sanitizeError: (error: { message?: string }) => error.message ?? 'error',
  assertRpcResult: (value: unknown) => value,
  hasRpcCode: () => false,
  RpcErrorCodes: {},
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'fixture-user' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'idem-1', resetKey: vi.fn(), getKeyFor: (s: string) => `idem-${s}`, resetKeyFor: vi.fn() }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: mocks.logActivity }));
vi.mock('../lib/criticalAction', () => ({
  runCriticalAction: async (options: {
    action: () => Promise<unknown>;
    onSuccess?: (result: unknown) => void;
    setLoading?: (busy: boolean) => void;
    toast: (type: string, message: string) => void;
    successMessage?: string;
  }) => {
    options.setLoading?.(true);
    try {
      const result = await options.action();
      if (options.successMessage) options.toast('success', options.successMessage);
      options.onSuccess?.(result);
      return result;
    } catch (error) {
      options.toast('error', (error as { message?: string }).message ?? 'error');
      return undefined;
    } finally {
      options.setLoading?.(false);
    }
  },
}));

const ok = (): Promise<Reply> => Promise.resolve({ data: [{ id: 'row' }], error: null });

function fillProgram(dialog: HTMLElement, amount = '', name = 'Test Program') {
  fireEvent.change(within(dialog).getByLabelText(/program name/i), { target: { value: name } });
  fireEvent.change(within(dialog).getByLabelText(/manufacturer/i), { target: { value: 'Maker' } });
  fireEvent.change(within(dialog).getByLabelText(/start date/i), { target: { value: '2026-01-01' } });
  fireEvent.change(within(dialog).getByLabelText(/end date/i), { target: { value: '2026-12-31' } });
  fireEvent.change(within(dialog).getByLabelText(/rebate amount/i), { target: { value: amount } });
}

async function openAddProgram() {
  fireEvent.click(await screen.findByRole('button', { name: /add program/i }));
  return screen.getByRole('dialog', { name: /new rebate program/i });
}

describe('Rebates program and claim forms', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertCalls = [];
    mocks.insertReplies = [];
    mocks.savedRow = null;
    mocks.rpc.mockImplementation(async () => ({ data: { old_status: 'approved', new_status: 'paid' }, error: null }));
    mocks.from.mockImplementation((table: string) => {
      if (table === 'rebate_claims') {
        return query([{ id: 'claim-1', claim_number: 'RC-1', quantity: 1, status: 'approved', claim_amount_cents: 500 }]);
      }
      if (table !== 'rebate_programs') return query([]);
      const builder = query([]);
      builder.insert = vi.fn((payload: Record<string, unknown>) => {
        mocks.insertCalls.push(payload);
        const reply = mocks.insertReplies.shift() ?? ok;
        return { select: () => reply() };
      });
      builder.maybeSingle = vi.fn(async () => ({ data: mocks.savedRow, error: null }));
      return builder;
    });
  });

  it('refuses a fraction of a cent instead of saving it rounded', async () => {
    render(<Rebates />);
    const dialog = await openAddProgram();
    fillProgram(dialog, '0.015');
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    expect(mocks.toast).toHaveBeenLastCalledWith('error', expect.stringContaining('no more than two decimal places'));
    expect(mocks.insertCalls).toHaveLength(0);

    fireEvent.change(within(dialog).getByLabelText(/rebate amount/i), { target: { value: '0.02' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
    expect(mocks.insertCalls[0]).toEqual(expect.objectContaining({ rebate_amount: 0.02 }));
  });

  it('refuses a half-typed amount instead of saving no amount; a blank box still saves none', async () => {
    render(<Rebates />);
    const dialog = await openAddProgram();
    fillProgram(dialog, '12-');
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    expect(mocks.toast).toHaveBeenLastCalledWith('error', expect.stringContaining('Rebate amount must be a dollar amount'));
    expect(mocks.insertCalls).toHaveLength(0);

    fireEvent.change(within(dialog).getByLabelText(/rebate amount/i), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
    expect(mocks.insertCalls[0]).toEqual(expect.objectContaining({ rebate_amount: 0 }));
  });

  it('retries a lost reply with the same id and reports the saved program, without a second one', async () => {
    mocks.insertReplies = [
      () => Promise.resolve({ data: null, error: { message: 'Failed to fetch' } }),
      () => Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }),
    ];
    render(<Rebates />);
    const dialog = await openAddProgram();
    fillProgram(dialog, '1.25');
    const create = within(dialog).getByRole('button', { name: /create program/i });
    fireEvent.click(create);
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'Failed to fetch'));

    const sent = mocks.insertCalls[0];
    mocks.savedRow = { ...sent, status: 'active' };
    fireEvent.click(create);
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(2));
    expect(mocks.insertCalls[1].id).toBe(sent.id);
    expect(typeof sent.id).toBe('string');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Rebate program created'));
    expect(screen.queryByRole('dialog', { name: /new rebate program/i })).toBeNull();
    expect(mocks.logActivity).toHaveBeenCalledTimes(1);
  });

  it('does not call a different stored row "saved"', async () => {
    mocks.insertReplies = [() => Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } })];
    render(<Rebates />);
    const dialog = await openAddProgram();
    fillProgram(dialog, '1.25');
    mocks.savedRow = { id: 'x', program_name: 'Someone else', rebate_amount: 9 };
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('already created')));
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(screen.getByRole('dialog', { name: /new rebate program/i })).toBeInTheDocument();
  });

  it('uses a fresh id for each new Add form', async () => {
    render(<Rebates />);
    let dialog = await openAddProgram();
    fillProgram(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /new rebate program/i })).toBeNull());
    dialog = await openAddProgram();
    fillProgram(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(2));
    expect(mocks.insertCalls[1].id).not.toBe(mocks.insertCalls[0].id);
  });

  it('keeps a newer form and its draft when a cancelled save replies late', async () => {
    let release: (reply: Reply) => void = () => {};
    mocks.insertReplies = [() => new Promise((resolve) => { release = resolve; })];
    render(<Rebates />);
    let dialog = await openAddProgram();
    fillProgram(dialog, '', 'First');
    fireEvent.click(within(dialog).getByRole('button', { name: /create program/i }));
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    dialog = await openAddProgram();
    fireEvent.change(within(dialog).getByLabelText(/program name/i), { target: { value: 'Second draft' } });
    release({ data: [{ id: 'row' }], error: null });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Rebate program created'));
    const open = screen.getByRole('dialog', { name: /new rebate program/i });
    expect(within(open).getByLabelText(/program name/i)).toHaveValue('Second draft');
  });

  it('writes one Activity entry when a claim status button is double-clicked', async () => {
    let release: () => void = () => {};
    mocks.rpc.mockImplementation((name: string) => name === 'transition_rebate_claim'
      ? new Promise((resolve) => { release = () => resolve({ data: { old_status: 'approved', new_status: 'paid' }, error: null }); })
      : Promise.resolve({ data: null, error: null }));
    render(<Rebates />);
    fireEvent.click(await screen.findByRole('button', { name: /^claims$/i }));
    const markPaid = await screen.findByRole('button', { name: /mark paid/i });
    fireEvent.click(markPaid);
    fireEvent.click(markPaid);
    release();
    await waitFor(() => expect(mocks.logActivity).toHaveBeenCalledTimes(1));
    const transitions = mocks.rpc.mock.calls.filter(([name]) => name === 'transition_rebate_claim');
    expect(transitions).toHaveLength(1);
  });
});
