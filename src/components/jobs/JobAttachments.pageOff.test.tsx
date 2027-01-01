/** Job Schedule was switched off while the attachments were open (20270506160000): say so, and show nothing as done. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { list, mockToast, remove, row, rpc, upload } = vi.hoisted(() => ({
  list: vi.fn(), mockToast: vi.fn(), remove: vi.fn(), row: vi.fn(), rpc: vi.fn(), upload: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'applicator' }, role: 'applicator' }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/db')>()),
  supabase: {
    rpc,
    storage: { from: () => ({ upload, remove }) },
    from: (table: string) => (table === 'profile_public_view'
      ? { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }
      : {
        select: () => ({ eq: () => ({ order: list }) }),
        insert: () => ({ select: () => ({ single: row }) }),
        delete: () => ({ eq: () => ({ select: row }) }),
      }),
  },
}));

import JobAttachments from './JobAttachments';

const SAYS = 'You do not have access to this page. Ask an administrator if you need access';
const NOT_UPLOADED = `Upload failed for "new.pdf". ${SAYS}`;

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: false, error: null });
  row.mockResolvedValue({ data: null, error: { code: '42501', message: 'PAGE_ACCESS_DENIED: jobs' } });
  list.mockResolvedValue({ data: [{
    id: 'a1', job_id: 'job-x', storage_path: 'job-x/a.pdf', file_name: 'log.pdf',
    file_size: 10, content_type: 'application/pdf', uploaded_by: 'user-1', uploaded_at: '2026-11-01T00:00:00Z',
  }], error: null });
});

describe('JobAttachments with Job Schedule switched off', () => {
  it('a refused delete says why and keeps the attachment listed', async () => {
    // File storage quietly removes nothing; the refused row is what the person hears about.
    remove.mockResolvedValue({ data: [], error: null });
    render(<JobAttachments jobId="job-x" canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete log.pdf' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Delete/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', SAYS));
    expect(screen.getByText('log.pdf')).toBeInTheDocument();
  });

  it('a refused upload says why and saves no row', async () => {
    upload.mockResolvedValue({ data: null, error: { message: 'new row violates row-level security policy', statusCode: '403' } });
    render(<JobAttachments jobId="job-x" canEdit />);
    await screen.findByText('log.pdf');
    fireEvent.change(screen.getByLabelText('Attach log files'), { target: { files: [new File(['x'], 'new.pdf', { type: 'application/pdf' })] } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', NOT_UPLOADED));
    expect(row).not.toHaveBeenCalled();
  });

  // The page went off between a save's two requests. The first half stays done (see "Half-done changes" in the contract);
  // the screen must say why the second was refused and must not claim success.
  it('switched off between the file and the row of an upload: says why, claims nothing, and tries to take the file back', async () => {
    upload.mockResolvedValue({ data: { path: 'job-x/new.pdf' }, error: null });
    remove.mockResolvedValue({ data: [], error: null }); // The clean-up is refused too: the file stays in storage, on no list.
    render(<JobAttachments jobId="job-x" canEdit />);
    await screen.findByText('log.pdf');
    fireEvent.change(screen.getByLabelText('Attach log files'), { target: { files: [new File(['x'], 'new.pdf', { type: 'application/pdf' })] } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', NOT_UPLOADED));
    expect(remove).toHaveBeenCalledExactlyOnceWith([upload.mock.calls[0][0]]);
    expect(screen.queryByText('new.pdf')).not.toBeInTheDocument();
  });

  it('switched off between the file and the row of a delete: says why, and the row stays listed though its file is gone', async () => {
    remove.mockResolvedValue({ data: [{ name: 'job-x/a.pdf' }], error: null });
    render(<JobAttachments jobId="job-x" canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete log.pdf' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Delete/ }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', SAYS));
    expect(screen.getByText('log.pdf')).toBeInTheDocument();
  });

  it.each([
    ['fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['never gets an answer', () => new Promise(() => {})],
  ])('gives the Attach Files button back, and goes on to the next file, when asking for the reason %s', async (_how, ask) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      upload.mockResolvedValue({ data: null, error: { message: 'new row violates row-level security policy', statusCode: '403' } });
      rpc.mockImplementation(ask);
      render(<JobAttachments jobId="job-x" canEdit />);
      await screen.findByText('log.pdf');
      const button = screen.getByRole('button', { name: 'Attach Files' });
      const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });
      fireEvent.change(screen.getByLabelText('Attach log files'), { target: { files: [pdf('one.pdf'), pdf('two.pdf')] } });
      expect(button).toBeDisabled();

      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(mockToast.mock.calls).toEqual([['error', 'Upload failed for "one.pdf".'], ['error', 'Upload failed for "two.pdf".']]);
      expect(button).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});
