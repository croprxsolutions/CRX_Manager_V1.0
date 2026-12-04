import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PayerProgramLinks from './PayerProgramLinks';

const { rpc, toast, captureException } = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: { rpc },
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

const link = {
  field_id: 'field',
  field_name: 'North Field',
  payer_id: 'payer',
  payer_name: 'Paying Farm',
  section_id: 'saved',
  can_edit: true,
  options: [
    { id: 'saved', label: 'Saved plan' },
    { id: 'other', label: 'Other plan' },
  ],
};

function loadedLink(row: Omit<typeof link, 'section_id'> & { section_id: string | null } = link) {
  return { data: [row], error: null };
}

async function tryOtherPlan(errorCode: string, refreshedLink?: typeof link) {
  rpc.mockResolvedValueOnce(loadedLink())
    .mockResolvedValueOnce({ data: null, error: { message: errorCode } });
  if (refreshedLink) rpc.mockResolvedValueOnce(loadedLink(refreshedLink));
  render(<PayerProgramLinks jobId="job" actorId="actor" />);
  const picker = await screen.findByRole('combobox', { name: 'Paying Farm · North Field' });
  fireEvent.change(picker, { target: { value: 'other' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save plan link' })));
  return picker;
}

describe('paying-farm plan picker', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it('restores the saved selection after a rejected choice disappears', async () => {
    await tryOtherPlan('PAYER_PROGRAM_PLAN_UNAVAILABLE', {
      ...link, options: link.options.slice(0, 1),
    });

    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue('saved'));
    expect(screen.queryByRole('option', { name: 'Other plan' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save plan link' })).toBeDisabled();
    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('refreshed choices'));
    expect(captureException).not.toHaveBeenCalled();
  });

  it('discards a draft choice no longer available after refresh', async () => {
    rpc.mockResolvedValueOnce(loadedLink())
      .mockResolvedValueOnce(loadedLink({ ...link, options: link.options.slice(0, 1) }))
      .mockResolvedValueOnce(loadedLink());
    render(<PayerProgramLinks jobId="job" actorId="actor" />);
    const picker = await screen.findByRole('combobox', { name: 'Paying Farm · North Field' });
    fireEvent.change(picker, { target: { value: 'other' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh plans' })));

    expect(screen.getByRole('combobox')).toHaveValue('saved');
    expect(screen.getByRole('button', { name: 'Save plan link' })).toBeDisabled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh plans' })));
    expect(screen.getByRole('combobox')).toHaveValue('saved');
    expect(screen.getByRole('button', { name: 'Save plan link' })).toBeDisabled();
  });

  it('hides the saved choices if access is revoked during a save', async () => {
    await tryOtherPlan('PAYER_PROGRAM_ACCESS_DENIED');

    expect(await screen.findByText('You no longer have access to paying farm plans for this job.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save plan link' })).not.toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('hides previously loaded choices if refresh is denied', async () => {
    rpc.mockResolvedValueOnce(loadedLink())
      .mockResolvedValueOnce({ data: null, error: { message: 'PAYER_PROGRAM_ACCESS_DENIED' } });
    render(<PayerProgramLinks jobId="job" actorId="actor" />);
    await screen.findByRole('combobox', { name: 'Paying Farm · North Field' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh plans' })));

    expect(screen.getByText('You no longer have access to paying farm plans for this job.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /refresh|try again/i })).not.toBeInTheDocument();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('keeps a busy choice ready for a retry', async () => {
    const picker = await tryOtherPlan('PAYER_PROGRAM_BUSY');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save plan link' })).toBeEnabled());
    expect(picker).toHaveValue('other');
    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('Try again'));
  });

  it('prevents refreshing or editing another row during a save', async () => {
    rpc.mockResolvedValueOnce({
      data: [link, { ...link, payer_id: 'another', payer_name: 'Another Farm' }], error: null,
    }).mockImplementationOnce(() => new Promise(() => {}));
    render(<PayerProgramLinks jobId="job" actorId="actor" />);
    const picker = await screen.findByRole('combobox', { name: 'Paying Farm · North Field' });
    fireEvent.change(picker, { target: { value: 'other' } });
    fireEvent.submit(picker.closest('form')!);

    expect(screen.getByRole('button', { name: 'Refresh plans' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Another Farm · North Field' })).toBeDisabled();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('can link and then remove a saved plan through the same picker', async () => {
    const unlinked = { ...link, section_id: null };
    const success = { data: { success: true }, error: null };
    rpc.mockResolvedValueOnce(loadedLink(unlinked)).mockResolvedValueOnce(success)
      .mockResolvedValueOnce(loadedLink()).mockResolvedValueOnce(success)
      .mockResolvedValueOnce(loadedLink(unlinked));
    render(<PayerProgramLinks jobId="job" actorId="actor" />);
    const picker = await screen.findByRole('combobox', { name: 'Paying Farm · North Field' });
    fireEvent.change(picker, { target: { value: 'saved' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save plan link' })));

    expect(rpc).toHaveBeenNthCalledWith(2, 'set_job_payer_program_link', expect.objectContaining({
      p_section_id: 'saved', p_expected_section_id: null, p_idempotency_key: expect.any(String),
    }));
    expect(toast).toHaveBeenCalledWith('success', 'Paying farm’s plan linked.');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save plan link' })));

    expect(rpc).toHaveBeenNthCalledWith(4, 'set_job_payer_program_link', expect.objectContaining({
      p_section_id: null, p_expected_section_id: 'saved', p_idempotency_key: expect.any(String),
    }));
    expect(toast).toHaveBeenCalledWith('success', 'Paying farm’s plan link removed.');
    expect(screen.getByRole('combobox')).toHaveValue('');
  });

  it('shows an inactive saved plan read-only to another rep', async () => {
    rpc.mockResolvedValueOnce(loadedLink({ ...link, can_edit: false, options: [] }));
    render(<PayerProgramLinks jobId="job" actorId="other-rep" />);

    expect(await screen.findByRole('combobox', { name: 'Paying Farm · North Field' })).toBeDisabled();
    expect(screen.getByText('This saved link is inactive.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save plan link' })).not.toBeInTheDocument();
  });
});
