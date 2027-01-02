/** Job Tags and Job Batches windows: a save that finishes late never erases newer typing (#4390). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { JobBatch, JobTag } from '../../types';
import JobTagsManager from './JobTagsManager';
import JobBatchesManager from './JobBatchesManager';

type Reply = { data: unknown[] | null; error: { code?: string; message: string } | null };
const h = vi.hoisted(() => ({ write: vi.fn(), reload: vi.fn() }));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'staff-1' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/db', async (original) => ({
  checkMutationResult: (await original<typeof import('../../lib/db')>()).checkMutationResult,
  supabase: {
    from: () => ({
      insert: () => ({ select: () => h.write() }),
      update: () => ({ eq: () => ({ select: () => h.write() }) }),
    }),
  },
}));

const SAVED: Reply = { data: [{ id: 'x' }], error: null };
let release: Array<(reply: Reply) => Promise<void>>;
const tag = { id: 'tag-a', name: 'Fungicide', color: '#3b82f6' } as unknown as JobTag;
const batch = { id: 'batch-a', name: 'Monday', description: 'North side' } as unknown as JobBatch;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  release = [];
  h.reload.mockReset().mockResolvedValue(undefined);
  h.write.mockReset().mockImplementation(() => new Promise<Reply>((resolve) => {
    release.push((reply) => act(async () => resolve(reply)));
  }));
});

describe.each([
  { kind: 'tag', add: 'Add Tag', newBox: 'New tag name', rowBox: 'Tag name for Fungicide', saved: 'Fungicide',
    show: () => render(<JobTagsManager open onClose={vi.fn()} tags={[tag]} onChanged={h.reload} />) },
  { kind: 'batch', add: 'Add Batch', newBox: 'New batch name', rowBox: 'Batch name for Monday', saved: 'Monday',
    show: () => render(<JobBatchesManager open onClose={vi.fn()} batches={[batch]} memberCounts={{}} onChanged={h.reload} />) },
])('$kind window', ({ add, newBox, rowBox, saved, show }) => {
  it('keeps the next name typed while the first saves', async () => {
    show();
    type(newBox, 'First');
    await press(add);
    type(newBox, 'Second');
    await release[0](SAVED);
    expect(screen.getByLabelText(newBox)).toHaveValue('Second');
  });

  it('clears the name once it is saved', async () => {
    show();
    type(newBox, 'First');
    await press(add);
    await release[0](SAVED);
    expect(screen.getByLabelText(newBox)).toHaveValue('');
  });

  it('keeps a rename typed while an earlier rename saves, and drops a saved one', async () => {
    show();
    type(rowBox, 'Renamed');
    await press('Save');
    type(rowBox, 'Renamed again');
    await release[0](SAVED);
    expect(screen.getByLabelText(rowBox)).toHaveValue('Renamed again');
    await press('Save');
    await release[1](SAVED);
    // The draft is gone, so the box shows the list's own value again.
    expect(screen.getByLabelText(rowBox)).toHaveValue(saved);
  });

  it('shows the saved name until the list is loaded again, so a later change never brings the old one back', async () => {
    let listIsBack: () => void = () => {};
    h.reload.mockImplementation(() => new Promise<void>((resolve) => { listIsBack = resolve; }));
    show();
    type(rowBox, 'Renamed');
    await press('Save');
    await release[0](SAVED);
    expect(screen.getByLabelText(rowBox)).toHaveValue('Renamed');
    await act(async () => listIsBack());
    expect(screen.getByLabelText(rowBox)).toHaveValue(saved);
  });
});

it('keeps a batch description typed while the batch saves', async () => {
  render(<JobBatchesManager open onClose={vi.fn()} batches={[batch]} memberCounts={{}} onChanged={h.reload} />);
  type('New batch name', 'First');
  await press('Add Batch');
  type('New batch description', 'For Tuesday');
  await release[0](SAVED);
  expect(screen.getByLabelText('New batch description')).toHaveValue('For Tuesday');
});
