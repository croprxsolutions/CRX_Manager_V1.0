import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CustomerContacts from './CustomerContacts';

const mocks = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  insertQueue: [] as Array<{ commit?: boolean; result?: unknown; wait?: Promise<unknown> }>,
  duplicateConstraint: 'customer_contacts_pkey',
  recoveryReadError: null as unknown,
  updateError: null as unknown,
  listReadCount: 0,
  hangListReads: false,
  hangRecheck: false,
  recoveryReads: [] as Array<Array<[string, unknown]>>,
  updateFilters: [] as Array<Array<[string, unknown]>>,
  insert: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  logActivity: vi.fn(),
}));

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: {
    from: (table: string) => makeContactsQuery(table),
    rpc: mocks.rpc,
  },
}));
vi.mock('../../lib/activityLogger', () => ({ logActivity: mocks.logActivity }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

type QueryResult = { data: unknown; error: unknown; status?: number };
type Filter = [string, unknown];

function contactRow(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    ...payload,
    is_active: true,
    notes: null,
    created_at: '2026-12-04T00:00:00Z',
    updated_at: '2026-12-04T00:00:00Z',
  };
}

function rowsMatching(filters: Filter[]): Array<Record<string, unknown>> {
  return mocks.rows.filter((row) => filters.every(([field, value]) => row[field] === value));
}

function makeContactsQuery(table: string) {
  let action: 'select' | 'insert' | 'update' = 'select';
  let payload: Record<string, unknown> = {};
  let maybeSingle = false;
  const filters: Filter[] = [];
  const query: Record<string, unknown> = {};
  const execute = async (): Promise<QueryResult> => {
    if (table !== 'customer_contacts') return { data: [], error: null };
    if (action === 'insert') {
      mocks.insert(payload);
      const scripted = mocks.insertQueue.shift();
      if (scripted?.wait) {
        const result = await scripted.wait as QueryResult;
        if (scripted.commit) mocks.rows.push(contactRow(payload));
        return result;
      }
      if (scripted?.commit) mocks.rows.push(contactRow(payload));
      if (scripted && 'result' in scripted) return scripted.result as QueryResult;
      if (mocks.rows.some((row) => row.id === payload.id)) {
        return {
          data: null,
          error: {
            code: '23505',
            message: `duplicate key value violates unique constraint "${mocks.duplicateConstraint}"`,
            details: null,
            hint: null,
          },
        };
      }
      const row = contactRow(payload);
      mocks.rows.push(row);
      return { data: [row], error: null };
    }
    if (action === 'update') {
      mocks.updateFilters.push([...filters]);
      if (mocks.updateError) {
        const error = mocks.updateError;
        mocks.updateError = null;
        return { data: null, error };
      }
      const matched = rowsMatching(filters);
      matched.forEach((row) => Object.assign(row, payload));
      return { data: matched, error: null };
    }
    const isRecoveryRead = filters.some(([field]) => field === 'id');
    if (isRecoveryRead) {
      mocks.recoveryReads.push([...filters]);
      if (mocks.hangRecheck) return new Promise<QueryResult>(() => {});
      if (mocks.recoveryReadError) {
        const error = mocks.recoveryReadError;
        mocks.recoveryReadError = null;
        return { data: null, error };
      }
    } else {
      mocks.listReadCount += 1;
      if (mocks.hangListReads) return new Promise<QueryResult>(() => {});
    }
    const matched = rowsMatching(filters);
    return { data: maybeSingle ? matched[0] ?? null : matched, error: null };
  };

  query.select = () => query;
  query.insert = (value: Record<string, unknown>) => { action = 'insert'; payload = value; return query; };
  query.update = (value: Record<string, unknown>) => { action = 'update'; payload = value; mocks.update(value); return query; };
  query.eq = (field: string, value: unknown) => { filters.push([field, value]); return query; };
  query.order = () => query;
  query.maybeSingle = () => { maybeSingle = true; return execute(); };
  query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => execute().then(resolve, reject);
  return query;
}

const CUSTOMER_ID = 'customer-1';
const CONTACT_NAME = 'Pat Contact';
const PROMOTION_SUCCESS = { data: { success: true, contact_id: 'contact-1' }, error: null };
const LOST_REPLY = {
  data: null,
  error: { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' },
  status: 0,
};

async function openAddContact(options: { name?: string; phone?: string; primary?: boolean } = {}) {
  render(<CustomerContacts customerId={CUSTOMER_ID} performedBy="user-1" />);
  await waitFor(() => expect(mocks.listReadCount).toBeGreaterThan(0));
  fireEvent.click(screen.getByRole('button', { name: 'Add Contact' }));
  const dialog = within(screen.getByRole('dialog', { name: /^Add\s*Contact$/ }));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: options.name ?? CONTACT_NAME } });
  if (options.phone) fireEvent.change(dialog.getByRole('textbox', { name: 'Phone' }), { target: { value: options.phone } });
  if (options.primary) fireEvent.click(dialog.getByRole('checkbox', { name: 'Primary contact' }));
}

function saveContact() {
  fireEvent.click(screen.getByRole('button', { name: 'Save Contact' }));
}

async function waitForSaveEnabled() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Contact' })).toBeEnabled());
}


function seedContact(overrides: Record<string, unknown> = {}) {
  mocks.rows.push(contactRow({
    id: 'contact-edit-1', customer_id: CUSTOMER_ID, name: CONTACT_NAME, role: null,
    phone_display: null, phone_e164: null, email: null, preferred_contact_method: null,
    is_primary: false, can_place_orders: false, is_decision_maker: false, is_billing_contact: false, ...overrides,
  }));
}

/** The database commits the promotion, then the reply is lost. */
function commitThenLoseReply(error: unknown = new Error('Response lost')) {
  mocks.rpc.mockImplementationOnce(async (_name: string, args: { p_contact_id: string }) => {
    mocks.rows.forEach((row) => { row.is_primary = row.id === args.p_contact_id; });
    throw error;
  });
}

describe('CustomerContacts promotion whose reply is lost', () => {
  beforeEach(() => {
    mocks.rows.length = 0;
    mocks.insertQueue.length = 0;
    mocks.duplicateConstraint = 'customer_contacts_pkey';
    mocks.recoveryReadError = null;
    mocks.updateError = null;
    mocks.listReadCount = 0;
    mocks.hangListReads = false;
    mocks.hangRecheck = false;
    mocks.recoveryReads.length = 0;
    mocks.updateFilters.length = 0;
    mocks.insert.mockReset();
    mocks.update.mockReset();
    mocks.rpc.mockReset().mockResolvedValue(PROMOTION_SUCCESS);
    mocks.toast.mockReset();
    mocks.logActivity.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('Add then promote: treats the save as done when the re-read shows the contact is primary', async () => {
    commitThenLoseReply();
    await openAddContact({ primary: true });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Contact added'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.toast).not.toHaveBeenCalledWith('error', expect.anything());
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.recoveryReads).toEqual([[['id', mocks.rows[0].id], ['customer_id', CUSTOMER_ID]]]);
    expect(mocks.logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'contact_added', entityId: mocks.rows[0].id }));
    await waitFor(() => expect(screen.getByText('Primary')).toBeInTheDocument());
  });

  it('Edit then promote: updated details land, then the confirmed promotion reports success with one update entry', async () => {
    seedContact();
    commitThenLoseReply(LOST_REPLY.error);
    render(<CustomerContacts customerId={CUSTOMER_ID} performedBy="user-1" />);
    await waitFor(() => expect(screen.getByText(CONTACT_NAME)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = within(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Role' }), { target: { value: 'Manager' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Primary contact' }));
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Contact updated'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.toast).not.toHaveBeenCalledWith('error', expect.anything());
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: 'Manager' }));
    expect(mocks.rows[0].role).toBe('Manager');
    expect(mocks.logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'contact_updated', entityId: 'contact-edit-1' }));
  });

  it('Edit then promote: a failed details update still fails and never reaches promotion or the re-read', async () => {
    seedContact();
    render(<CustomerContacts customerId={CUSTOMER_ID} performedBy="user-1" />);
    await waitFor(() => expect(screen.getByText(CONTACT_NAME)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = within(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Role' }), { target: { value: 'Manager' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Primary contact' }));
    mocks.updateError = { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' };
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'TypeError: Failed to fetch'));
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.recoveryReads).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ })).toBeInTheDocument();
  });

  it('keeps the failure wording when the re-read shows the contact is not primary', async () => {
    mocks.rpc.mockResolvedValueOnce(LOST_REPLY);
    await openAddContact({ primary: true });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'Contact saved, but making them primary failed: TypeError: Failed to fetch. Press Save to try again, or Cancel to keep them as a regular contact.'));
    expect(mocks.recoveryReads).toHaveLength(1);
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ })).toBeInTheDocument();
  });

  it('says it could not confirm (not that it failed) when the re-read also fails, and refreshes the list', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('Response lost'));
    mocks.recoveryReadError = { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' };
    await openAddContact({ primary: true });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('we could not confirm whether they were made primary: Response lost.')));
    expect(mocks.toast).not.toHaveBeenCalledWith('error', expect.stringContaining('making them primary failed'));
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ })).toBeInTheDocument();
    expect(mocks.listReadCount).toBeGreaterThan(1);
  });

  it('gives up on a re-read that never answers, releases the form, and ignores its late answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.hangRecheck = true;
    mocks.rpc.mockRejectedValueOnce(new Error('Response lost'));
    await openAddContact({ primary: true });
    saveContact();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('we could not confirm')));
    await waitForSaveEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
  });

  it('never second-guesses a real refusal, even if the contact is already primary', async () => {
    commitThenLoseReply({ code: '42501', message: 'permission denied for function set_primary_customer_contact', details: null, hint: null });
    await openAddContact({ primary: true });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Contact saved, but making them primary failed')));
    expect(mocks.recoveryReads).toHaveLength(0);
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
  });

  it('a second Save after a confirmed-late promotion cannot add a second activity entry', async () => {
    commitThenLoseReply();
    await openAddContact({ primary: true });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Contact added'));
    expect(mocks.logActivity.mock.calls.filter(([entry]) => entry.event === 'contact_added')).toHaveLength(1);
    expect(mocks.insert).toHaveBeenCalledTimes(1);
  });
});
