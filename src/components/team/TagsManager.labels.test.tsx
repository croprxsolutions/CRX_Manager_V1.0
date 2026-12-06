import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Team Board follow-up (#2715): every tag control has a name a screen reader can say.
const TAGS = [
  { id: 'tag-1', name: 'Urgent', color: '#ef4444', created_by: 'u' },
  { id: 'tag-2', name: 'Waiting', color: '#3b82f6', created_by: 'u' },
];

vi.mock('../../lib/db', () => ({
  sanitizeError: (e: unknown) => String(e),
  checkMutationResult: vi.fn(),
  supabase: {
    from: (table: string) => {
      const reply = table === 'note_tags' ? { data: TAGS, error: null }
        : { data: [{ tag_id: 'tag-1', note_tags: TAGS[0] }], error: null };
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'in']) chain[m] = () => chain;
      chain.then = (resolve: (r: unknown) => void) => Promise.resolve(reply).then(resolve);
      return chain;
    },
  },
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import TagsManager from './TagsManager';

describe('TagsManager screen-reader labels (#2715)', () => {
  it('names the remove button, the applied state, the new tag box and each colour', async () => {
    render(<TagsManager noteId="note-1" />);
    expect(await screen.findByRole('button', { name: 'Remove tag Urgent' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Add Tag/ }));
    expect(await screen.findByRole('button', { name: 'Urgent', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Waiting', pressed: false })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Create New Tag/ }));
    expect(screen.getByRole('textbox', { name: 'New tag name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tag color red' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tag color blue', pressed: true })).toBeInTheDocument();
  });
});
