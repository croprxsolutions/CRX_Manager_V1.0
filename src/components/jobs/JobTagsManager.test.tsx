import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { JobTag } from '../../types';
import JobTagsManager from './JobTagsManager';

const { mockFrom, mockToast } = vi.hoisted(() => ({ mockFrom: vi.fn(), mockToast: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { from: mockFrom } };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const fungicide: JobTag = {
  id: 'fungicide', name: 'Fungicide', color: '#3b82f6',
  created_by: 'user-1', created_at: '2026-12-01', updated_at: '2026-12-01',
};
const herbicide: JobTag = { ...fungicide, id: 'herbicide', name: 'Herbicide' };

function renderManager() {
  const onChanged = vi.fn().mockResolvedValue(undefined);
  render(<JobTagsManager open onClose={vi.fn()} tags={[fungicide, herbicide]} onChanged={onChanged} />);
  return onChanged;
}

describe('JobTagsManager duplicate names', () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockToast.mockClear();
  });

  it('reports a duplicate when adding a tag with an existing name', async () => {
    const select = vi.fn().mockResolvedValue({ data: null, error: { code: '23505' } });
    const insert = vi.fn().mockReturnValue({ select });
    mockFrom.mockReturnValue({ insert });
    const onChanged = renderManager();
    fireEvent.change(screen.getByRole('textbox', { name: 'New tag name' }), { target: { value: ' Fungicide ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Tag' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', 'A tag with that name already exists'));
    expect(mockFrom).toHaveBeenCalledExactlyOnceWith('job_tags');
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Fungicide' }));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('says the page was switched off, and does not show a refused delete as done', async () => {
    const select = vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'PAGE_ACCESS_DENIED: jobs' } });
    mockFrom.mockReturnValue({ delete: () => ({ eq: () => ({ select }) }) });
    const onChanged = renderManager();
    const row = screen.getByRole('textbox', { name: 'Tag name for Herbicide' }).parentElement!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete tag' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', 'You do not have access to this page. Ask an administrator if you need access'));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('reports a duplicate when renaming a tag to another tag’s name', async () => {
    const select = vi.fn().mockResolvedValue({ data: null, error: { code: '23505' } });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    mockFrom.mockReturnValue({ update });
    const onChanged = renderManager();
    const herbicideName = screen.getByRole('textbox', { name: 'Tag name for Herbicide' });
    fireEvent.change(herbicideName, { target: { value: 'Fungicide' } });
    fireEvent.click(within(herbicideName.parentElement!).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', 'A tag with that name already exists'));
    expect(mockFrom).toHaveBeenCalledExactlyOnceWith('job_tags');
    expect(update).toHaveBeenCalledExactlyOnceWith({ name: 'Fungicide', color: herbicide.color });
    expect(eq).toHaveBeenCalledExactlyOnceWith('id', herbicide.id);
    expect(onChanged).not.toHaveBeenCalled();
  });
});
