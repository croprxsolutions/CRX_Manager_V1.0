import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import CustomerDocuments from './CustomerDocuments';
import { fileProblemsFor, listenForUploadNotices, recordFileCheck } from '../../lib/customerDocumentNotices';
import { Sentry } from '../../lib/sentry';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(), upload: vi.fn(), insert: vi.fn(), read: vi.fn(), log: vi.fn(),
  check: vi.fn(), session: vi.fn(), download: vi.fn(),
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'rep', role: 'sales_rep' } }) }));
vi.mock('../../lib/customerDocumentFiles', () => ({
  uploadCustomerDocumentFile: mocks.upload, checkCustomerDocumentFile: mocks.check,
  downloadCustomerDocumentFile: mocks.download, FILE_NOT_FOUND: 'The document file could not be found.',
}));
vi.mock('../../lib/activityLogger', () => ({ logActivity: mocks.log }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/db', async (original) => ({
  ...await original<typeof import('../../lib/db')>(),
  supabase: { auth: { getSession: mocks.session }, from: () => {
    const filters: Record<string, unknown> = {};
    const chain = {
      select: () => chain, order: () => chain, limit: () => chain,
      eq: (key: string, value: unknown) => { filters[key] = value; return chain; },
      is: () => chain,
      insert: (row: unknown) => ({ select: () => ({ single: () => mocks.insert(row) }) }),
      then: (resolve: (value: unknown) => void) => resolve(mocks.read(filters)),
    };
    return chain;
  } },
}));

const form = (open: boolean, customerId = 'farm', userId = 'rep') => (
  <CustomerDocuments key={`${customerId}:${userId}`} customerId={customerId} userId={userId} open={open} />
);
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Upload document' }));
const failure = { data: null, error: new Error('Lost reply') };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.upload.mockResolvedValue('farm/one.pdf');
  mocks.read.mockReturnValue({ data: [], error: null });
  mocks.check.mockResolvedValue('available');
  mocks.session.mockResolvedValue({ data: { session: { user: { id: 'rep' } } } });
  // Drop results an earlier test left waiting.
  listenForUploadNotices('rep', 'farm', () => {})();
  for (const id of fileProblemsFor('rep', 'farm').keys()) recordFileCheck('rep', 'farm', id, 'available');
});

async function prepare() {
  const view = render(form(true));
  await screen.findByText(/No documents have been uploaded/);
  fireEvent.change(screen.getByLabelText('File'), {
    target: { files: [new File(['abc'], 'test.pdf', { type: 'application/pdf' })] },
  });
  return view;
}

it('recognizes a committed upload after a lost reply and clears only the submitted draft', async () => {
  const view = await prepare();
  mocks.insert.mockImplementation(async (row) => {
    mocks.read.mockReturnValue({ data: [{ ...row, id: 'saved', deleted_at: null }], error: null });
    return failure;
  });
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Document uploaded'));
  view.rerender(form(false));
  view.rerender(form(true));
  expect(await screen.findByLabelText('Download test.pdf')).toBeVisible();
  expect(screen.queryByText(/Selected:/)).toBeNull();
  expect(mocks.log).toHaveBeenCalledTimes(1);
});

it('does not transfer bytes again on an unconfirmed insert, including after closing the fold', async () => {
  const view = await prepare();
  mocks.insert.mockResolvedValueOnce(failure).mockImplementation(async (row) => ({ data: { ...row, id: 'saved' }, error: null }));
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.any(String)));
  view.rerender(form(false));
  view.rerender(form(true));
  fireEvent.click(screen.getByRole('button', { name: 'Retry save for test.pdf' }));
  await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(2));
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.insert.mock.calls[1]).toEqual(mocks.insert.mock.calls[0]);
});

it('keeps edits made after a lost reply when the original row becomes visible on retry', async () => {
  await prepare();
  mocks.insert.mockResolvedValueOnce(failure);
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.any(String)));
  const notes = screen.getByLabelText(/Notes/);
  fireEvent.change(notes, { target: { value: 'Newer draft' } });
  mocks.read.mockReturnValue({ data: [{ ...mocks.insert.mock.calls[0][0], id: 'saved' }], error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Retry save for test.pdf' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Document uploaded'));
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(notes).toHaveValue('Newer draft');
});

it('keeps the draft without offering retry for a refused first save', async () => {
  await prepare();
  fireEvent.change(screen.getByLabelText(/Notes/), { target: { value: 'Keep me' } });
  mocks.insert.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/permission/i)));
  expect(screen.queryByText(/Save unconfirmed/)).toBeNull();
  expect(screen.getByLabelText(/Notes/)).toHaveValue('Keep me');
  expect(mocks.log).not.toHaveBeenCalled();
});

it('retires a refused retry but still guards against a copy of the uncertain first save', async () => {
  await prepare();
  mocks.insert.mockResolvedValueOnce(failure).mockResolvedValueOnce({ data: null, error: { code: '42501' } });
  submit();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save for test.pdf' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/permission.*first save/i)));
  expect(screen.queryByText(/Save unconfirmed/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry save for test.pdf' })).toBeNull();
  submit();
  expect(await screen.findByRole('button', { name: 'Upload another copy' })).toBeVisible();
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledTimes(2);
  expect(mocks.log).not.toHaveBeenCalled();
});

it('retains a lost save when only the receipt read is refused', async () => {
  await prepare();
  mocks.insert.mockResolvedValueOnce(failure);
  mocks.read.mockReturnValueOnce({ data: [], error: null }).mockReturnValueOnce({ data: null, error: { code: '42501' } });
  submit();
  expect(await screen.findByRole('button', { name: 'Retry save for test.pdf' })).toBeVisible();
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it('never reports success for a path conflict without a visible receipt', async () => {
  await prepare();
  mocks.insert.mockResolvedValue({ data: null, error: { code: '23505' } });
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/no longer visible/)));
  expect(screen.queryByText(/Save unconfirmed/)).toBeNull();
  expect(mocks.log).not.toHaveBeenCalled();
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it('can still confirm the first save after submitting a second document', async () => {
  await prepare();
  mocks.insert.mockResolvedValueOnce(failure).mockImplementation(async (row) => ({ data: { ...row, id: 'saved' }, error: null }));
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.any(String)));
  mocks.upload.mockResolvedValue('farm/two.pdf');
  fireEvent.change(screen.getByLabelText('File'), {
    target: { files: [new File(['def'], 'next.pdf', { type: 'application/pdf' })] },
  });
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Document uploaded'));
  fireEvent.change(screen.getByLabelText(/Notes/), { target: { value: 'Next draft' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save for test.pdf' }));
  await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(3));
  expect(mocks.insert.mock.calls[2]).toEqual(mocks.insert.mock.calls[0]);
  expect(mocks.upload).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText(/Notes/)).toHaveValue('Next draft');
});

it('never silently submits a frozen expiration date from the main upload button', async () => {
  await prepare();
  const expiration = screen.getByLabelText('Expiration date');
  fireEvent.change(expiration, { target: { value: '2027-01-01' } });
  mocks.insert.mockResolvedValueOnce(failure).mockImplementation(async (row) => ({ data: { ...row, id: 'saved' }, error: null }));
  submit();
  await screen.findByRole('button', { name: 'Retry save for test.pdf' });
  fireEvent.change(expiration, { target: { value: '2027-02-01' } });
  submit();
  const confirm = await screen.findByRole('button', { name: 'Upload another copy' });
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  mocks.upload.mockResolvedValue('farm/two.pdf');
  fireEvent.click(confirm);
  await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(2));
  expect(mocks.insert.mock.calls[1][0]).toMatchObject({ expiration_date: '2027-02-01', storage_path: 'farm/two.pdf' });
});

it('reuses the same path if the receipt read fails too', async () => {
  await prepare();
  mocks.insert.mockResolvedValueOnce(failure).mockImplementation(async (row) => ({ data: { ...row, id: 'saved' }, error: null }));
  mocks.read.mockReturnValueOnce({ data: [], error: null }).mockReturnValueOnce(failure);
  submit();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save for test.pdf' }));
  await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(2));
  expect(mocks.insert.mock.calls[1]).toEqual(mocks.insert.mock.calls[0]);
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it('does not start a transfer if the customer form unmounts during the duplicate check', async () => {
  const view = await prepare();
  let finish!: () => void;
  mocks.read.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ data: [], error: null }); }));
  submit();
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
  view.unmount();
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('warns about an unsaved first upload if the user leaves during transfer', async () => {
  const view = await prepare();
  let finish!: () => void;
  mocks.upload.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve('farm/one.pdf'); }));
  submit();
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
  view.unmount();
  finish();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('warning', expect.stringMatching(/upload stopped.*not saved/i)));
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(mocks.log).not.toHaveBeenCalled();
});

it('logs a confirmed retry once even if the customer page closes during the check', async () => {
  const view = await prepare();
  mocks.insert.mockResolvedValueOnce(failure);
  submit();
  const retry = await screen.findByRole('button', { name: 'Retry save for test.pdf' });
  const row = { ...mocks.insert.mock.calls[0][0], id: 'saved' };
  let finish!: () => void;
  mocks.read.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ data: [row], error: null }); }));
  fireEvent.click(retry);
  view.unmount();
  finish();
  await waitFor(() => expect(mocks.log).toHaveBeenCalledTimes(1));
  expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'saved', performedBy: 'rep' }));
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.any(String));
});

it('reports an interrupted retry if the user leaves during the receipt check', async () => {
  const view = await prepare();
  mocks.insert.mockResolvedValueOnce(failure);
  submit();
  const retry = await screen.findByRole('button', { name: 'Retry save for test.pdf' });
  let finish!: () => void;
  mocks.read.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ data: [], error: null }); }));
  fireEvent.click(retry);
  view.unmount();
  finish();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('warning', expect.stringMatching(/retry stopped/i)));
  expect(mocks.insert).toHaveBeenCalledTimes(1);
});

it('does not upload when checking for an existing file fails', async () => {
  await prepare();
  mocks.read.mockReturnValue(failure);
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.any(String)));
  expect(mocks.upload).not.toHaveBeenCalled();
});

const savesRow = () => mocks.insert.mockImplementation(async (row) => {
  const saved = { ...row, id: 'saved', deleted_at: null };
  mocks.read.mockReturnValue({ data: [saved], error: null });
  return { data: saved, error: null };
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
/** Starts an upload whose save is still on its way, and returns how to let it finish. */
async function startSlowSave() {
  const view = await prepare();
  let reply!: (value: unknown) => void;
  mocks.insert.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  submit();
  await waitFor(() => expect(mocks.insert).toHaveBeenCalledTimes(1));
  return { view, finish: (value: unknown = { data: { id: 'saved', document_type: 'other' }, error: null }) => act(async () => { reply(value); }) };
}

it('checks the stored file of the saved record before saying it uploaded', async () => {
  await prepare();
  savesRow();
  let answer!: (value: string) => void;
  mocks.check.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  submit();
  await waitFor(() => expect(mocks.check).toHaveBeenCalledWith('saved', 'rep'));
  expect(mocks.toast).not.toHaveBeenCalled();
  await act(async () => answer('available'));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Document uploaded'));
  expect(screen.queryByRole('button', { name: /Check file/ })).toBeNull();
});

it('keeps the record and the draft and explains the fix when the stored file is missing', async () => {
  await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce('missing');
  submit();
  expect(await screen.findByText(/its file is missing. Remove this record, then upload the file again/)).toBeVisible();
  expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/^The document was recorded, but its file is missing/));
  expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.any(String));
  expect(screen.getByText(/Selected: test.pdf/)).toBeVisible();
  expect(mocks.log).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check file for test.pdf' }));
  await waitFor(() => expect(screen.queryByText(/its file is missing/)).toBeNull());
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it('never calls a file missing when the check itself fails', async () => {
  await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce('unchecked');
  submit();
  expect(await screen.findByText(/its file could not be checked/)).toBeVisible();
  expect(mocks.toast).toHaveBeenCalledWith('warning', expect.stringMatching(/was saved, but its file could not be checked/));
  expect(screen.queryByText(/Selected:/)).toBeNull();
});

it('explains the fix when a later download finds no file', async () => {
  mocks.read.mockReturnValue({ data: [{ id: 'old', filename: 'old.pdf', document_type: 'map', deleted_at: null }], error: null });
  mocks.download.mockRejectedValueOnce(new Error('The document file could not be found.'));
  render(form(true));
  fireEvent.click(await screen.findByLabelText('Download old.pdf'));
  expect(await screen.findByText(/its file is missing. Remove this record/)).toBeVisible();
});

it('shows a late confirmation only to the same person back in the same customer, once', async () => {
  const { view, finish } = await startSlowSave();
  view.rerender(form(true, 'other-farm'));
  await finish();
  await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(1));
  await settle();
  view.rerender(form(true, 'farm', 'someone-else'));
  await settle();
  expect(mocks.toast).not.toHaveBeenCalled();
  view.rerender(form(true));
  await settle();
  expect(mocks.toast.mock.calls).toEqual([['success', 'Your earlier document upload was saved.']]);
  view.rerender(form(true, 'other-farm'));
  view.rerender(form(true));
  await settle();
  expect(mocks.toast).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(mocks.log).toHaveBeenCalledTimes(1);
});

it('confirms at once and refreshes the list when the person is already back', async () => {
  const { view, finish } = await startSlowSave();
  view.rerender(form(true, 'other-farm'));
  view.rerender(form(true));
  await settle();
  mocks.read.mockReturnValue({ data: [{ id: 'saved', filename: 'test.pdf', document_type: 'other', deleted_at: null }], error: null });
  await finish();
  expect(await screen.findByLabelText('Download test.pdf')).toBeVisible();
  expect(mocks.toast.mock.calls).toEqual([['success', 'Your earlier document upload was saved.']]);
});

it('names no file elsewhere when a late save fails, and tells the next user nothing', async () => {
  const first = await startSlowSave();
  first.view.rerender(form(true, 'other-farm'));
  await first.finish(failure);
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('warning', expect.stringMatching(/did not finish/)));
  expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain('test.pdf');
  first.view.rerender(form(true));
  await settle();
  expect(mocks.toast).toHaveBeenLastCalledWith('warning', expect.stringMatching(/Could not confirm that a document was saved/));
  first.view.unmount();

  mocks.toast.mockClear();
  mocks.insert.mockClear();
  mocks.session.mockResolvedValue({ data: { session: { user: { id: 'someone-else' } } } });
  const second = await startSlowSave();
  second.view.rerender(form(true, 'farm', 'someone-else'));
  await second.finish(failure);
  await settle();
  expect(mocks.toast).not.toHaveBeenCalled();
});

it('says so when the file changes during the duplicate check', async () => {
  await prepare();
  let finish!: () => void;
  mocks.read.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ data: [{ id: 'old' }], error: null }); }));
  submit();
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByLabelText('File'), {
    target: { files: [new File(['def'], 'next.pdf', { type: 'application/pdf' })] },
  });
  finish();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('info', expect.stringMatching(/changed during the check.*nothing was uploaded/)));
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(screen.getByText(/Selected: next.pdf/)).toBeVisible();
});

it('says so when the file changes while the duplicate question is open', async () => {
  await prepare();
  mocks.read.mockReturnValueOnce({ data: [{ id: 'old' }], error: null });
  submit();
  const confirm = await screen.findByRole('button', { name: 'Upload another copy' });
  fireEvent.change(screen.getByLabelText('File'), {
    target: { files: [new File(['def'], 'next.pdf', { type: 'application/pdf' })] },
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('info', expect.stringMatching(/nothing was uploaded/)));
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('reports why the duplicate check failed', async () => {
  await prepare();
  mocks.read.mockReturnValueOnce({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'Could not check for a previous upload. Try again.'));
  expect(Sentry.captureException).toHaveBeenCalledWith(
    expect.objectContaining({ cause: expect.objectContaining({ message: 'canceling statement due to statement timeout' }) }),
    expect.anything(),
  );
});

it('keeps a late missing-file warning when the page remounts the form while loading', async () => {
  const { view, finish } = await startSlowSave();
  view.rerender(form(true, 'other-farm'));
  mocks.check.mockResolvedValueOnce('missing');
  await finish();
  await settle();
  mocks.read.mockReturnValue({ data: [{ id: 'saved', filename: 'test.pdf', document_type: 'other', deleted_at: null }], error: null });
  view.rerender(form(true));
  view.rerender(<div />);
  view.rerender(form(true, 'farm', 'someone-else'));
  await screen.findByLabelText('Download test.pdf');
  expect(screen.queryByText(/its file is missing/)).toBeNull();
  view.rerender(form(true));
  expect(await screen.findByText(/its file is missing. Remove this record/)).toBeVisible();
});

it.each(['missing', 'unchecked'])('clears a %s warning once the file downloads', async (result) => {
  await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce(result);
  submit();
  await screen.findByRole('button', { name: 'Check file for test.pdf' });
  mocks.download.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByLabelText('Download test.pdf'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Check file for test.pdf' })).toBeNull());
  expect(screen.getByLabelText('Download test.pdf')).toBeVisible();
});

it.each([
  ['another customer', 'other-farm', 'rep'],
  ['another user', 'farm', 'someone-else'],
])('drops a file check that ends after the page moved to %s', async (_label, customerId, userId) => {
  const view = await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce('missing');
  submit();
  const button = await screen.findByRole('button', { name: 'Check file for test.pdf' });
  let answer!: (value: string) => void;
  mocks.check.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  fireEvent.click(button);
  view.rerender(form(true, customerId, userId));
  await settle();
  mocks.toast.mockClear();
  mocks.read.mockClear();
  await act(async () => answer('unchecked'));
  await settle();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(mocks.read).not.toHaveBeenCalled();
});

/** Saves test.pdf, whose first file check says it is missing, then starts a second check that has not answered. */
async function startSlowCheck() {
  const view = await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce('missing');
  submit();
  const button = await screen.findByRole('button', { name: 'Check file for test.pdf' });
  let answer!: (value: string) => void;
  mocks.check.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  fireEvent.click(button);
  return { view, answer: (value: string) => act(async () => answer(value)) };
}

it('keeps the answer of a file check that ends after the page closed for when the person returns', async () => {
  const { view, answer } = await startSlowCheck();
  view.rerender(form(true, 'other-farm'));
  await answer('available');
  view.rerender(form(true));
  expect(await screen.findByLabelText('Download test.pdf')).toBeVisible();
  expect(screen.queryByText(/its file is missing/)).toBeNull();
});

it('shows the answer of a file check that ends once the person is already back', async () => {
  const { view, answer } = await startSlowCheck();
  view.rerender(form(true, 'other-farm'));
  view.rerender(form(true));
  expect(await screen.findByText(/its file is missing/)).toBeVisible();
  await answer('available');
  expect(screen.queryByText(/its file is missing/)).toBeNull();
});

it.each(['unchecked', 'missing'])('does not let an older %s answer replace a newer download', async (result) => {
  const { answer } = await startSlowCheck();
  mocks.download.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByLabelText('Download test.pdf'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Check file for test.pdf' })).toBeNull());
  mocks.toast.mockClear();
  await answer(result);
  await settle();
  expect(screen.queryByRole('button', { name: 'Check file for test.pdf' })).toBeNull();
  expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringMatching(/warning|error/), expect.any(String));
});

it('does not let an older available answer clear a newer missing file', async () => {
  const { answer } = await startSlowCheck();
  mocks.download.mockRejectedValueOnce(new Error('The document file could not be found.'));
  fireEvent.click(screen.getByLabelText('Download test.pdf'));
  await settle();
  await answer('available');
  expect(screen.getByText(/its file is missing. Remove this record/)).toBeVisible();
  expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.any(String));
});

it.each(['missing', 'unchecked', 'available'])('names no file in a pop-up when the check says %s', async (result) => {
  await prepare();
  savesRow();
  mocks.check.mockResolvedValueOnce(result);
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(JSON.stringify(mocks.toast.mock.calls)).not.toContain('test.pdf');
});
