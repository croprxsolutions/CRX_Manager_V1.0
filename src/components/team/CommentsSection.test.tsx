/**
 * CommentsSection.test.tsx — Tests for the comments section component
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

// ── Chainable supabase query mock ──────────────────────────────────────────
let commentsData: unknown[] = [];
let profilesData: unknown[] = [];
let commentsError: Error | null = null;
const insertReply = vi.fn();
const toastMock = vi.fn();

function makeBuilder(resolveWith: () => { data: unknown[] | null; error: Error | null }) {
  const b: Record<string, unknown> = {};
  b.select = vi.fn(() => b);
  b.order = vi.fn(() => b);
  b.limit = vi.fn(() => b);
  b.eq = vi.fn(() => b);
  b.is = vi.fn(() => b);
  b.not = vi.fn(() => b);
  b.in = vi.fn(() => b);
  b.insert = vi.fn(() => ({ select: insertReply }));
  b.update = vi.fn(() => b);
  b.then = vi.fn((resolve: (v: unknown) => void) => {
    resolve(resolveWith());
  });
  return b;
}

vi.mock('../../lib/db', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      if (table === 'profiles' || table === 'profile_public_view') {
        return makeBuilder(() => ({ data: profilesData, error: null }));
      }
      // team_note_comments
      const builder = makeBuilder(() => {
        if ((builder.update as ReturnType<typeof vi.fn>).mock.calls.length > 0) return { data: [{ id: 'saved' }], error: null };
        // The thread read filters on deleted_at = null; the placeholder read asks for deleted rows by id.
        const wantsLive = (builder.is as ReturnType<typeof vi.fn>).mock.calls.length > 0;
        const ids = (builder.in as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string[] | undefined;
        const rows = (commentsData as Array<{ id: string; deleted_at: string | null }>).filter((c) => wantsLive === !c.deleted_at && (wantsLive || ids?.includes(c.id)));
        return { data: commentsError ? null : rows, error: commentsError };
      });
      return builder;
    }),
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    })),
    removeChannel: vi.fn(),
  },
  checkMutationResult: (result: { error: unknown; data: unknown }) => {
    if (result.error) throw result.error;
    if (!result.data || (Array.isArray(result.data) && result.data.length === 0)) throw new Error('no rows');
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: { id: 'user-1', full_name: 'Test User' },
  }),
}));

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock('../../hooks/useRealtimeSubscription', () => ({
  useRealtimeComments: vi.fn(),
}));

import CommentsSection from './CommentsSection';
import { supabase } from '../../lib/db';

// The update payload the Save button sent, read from the comment builders the mock handed out.
function sentUpdate() {
  const builders = (supabase.from as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as { update: ReturnType<typeof vi.fn> });
  return builders.find((b) => b.update.mock.calls.length > 0)?.update.mock.calls[0]?.[0];
}

describe('CommentsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commentsData = [];
    profilesData = [];
    commentsError = null;
  });

  it('a failed comment load offers a retry instead of saying there are no comments (#2715)', async () => {
    commentsError = new Error('Offline');
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    expect(await screen.findByText(/Comments could not load/)).toBeInTheDocument();
    expect(screen.queryByText(/no comments yet/i)).not.toBeInTheDocument();
    commentsError = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/no comments yet/i)).toBeInTheDocument();
  });

  it('a retry after a lost reply reuses the comment id and is treated as posted (#2715)', async () => {
    insertReply
      .mockRejectedValueOnce(new Error('Lost reply'))
      .mockResolvedValueOnce({ data: null, error: { code: '23505' } });
    const { supabase } = await import('../../lib/db');
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    const box = await screen.findByPlaceholderText(/write a comment/i);
    fireEvent.change(box, { target: { value: 'Driver delayed' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(box).toHaveValue(''));
    const inserts = vi.mocked(supabase.from).mock.results
      .flatMap((r) => (r.value as { insert: ReturnType<typeof vi.fn> }).insert.mock.calls)
      .map(([row]) => (row as { id: string }).id);
    expect(inserts).toHaveLength(2);
    expect(inserts[1]).toBe(inserts[0]);
  });

  it('a refused insert reply (error, no throw) also keeps the draft (#2715)', async () => {
    insertReply.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'denied' } });
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    const box = await screen.findByPlaceholderText(/write a comment/i);
    fireEvent.change(box, { target: { value: 'Keep me too' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    expect(box).toHaveValue('Keep me too');
  });

  it('a failed post keeps the draft and lets the employee send again (#2715)', async () => {
    insertReply.mockRejectedValueOnce(new Error('Offline'));
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    const box = await screen.findByPlaceholderText(/write a comment/i);
    fireEvent.change(box, { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    expect(box).toHaveValue('Keep me');
    expect(insertReply).toHaveBeenCalledOnce();
  });

  it('shows empty state when no comments', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByText(/no comments yet/i)).toBeInTheDocument();
    });
  });

  it('renders Comments heading', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByText('Comments')).toBeInTheDocument();
    });
  });

  it('renders the comment textarea', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/write a comment/i)).toBeInTheDocument();
    });
  });

  it('renders Send button', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /send/i })).toBeInTheDocument();
    });
  });

  it('Send button is disabled when textarea is empty', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      const sendBtn = screen.getByRole('button', { name: /send/i });
      expect(sendBtn).toBeDisabled();
    });
  });

  it('enables Send button when text is entered', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/write a comment/i)).toBeInTheDocument();
    });
    const textarea = screen.getByPlaceholderText(/write a comment/i);
    fireEvent.change(textarea, { target: { value: 'Hello world' } });
    const sendBtn = screen.getByRole('button', { name: /send/i });
    expect(sendBtn).not.toBeDisabled();
  });

  it('renders mention tip text', async () => {
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByText(/use @name to mention/i)).toBeInTheDocument();
    });
  });

  it('renders comments when data is returned', async () => {
    commentsData = [
      {
        id: 'c1',
        note_id: 'note-1',
        parent_id: null,
        created_by: 'user-2',
        content: 'Great progress today!',
        mentions: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      },
    ];
    // PR-07 follow-up: creator names now resolved via profile_public_view post-fetch.
    profilesData = [{ id: 'user-2', full_name: 'Jane Doe' }];

    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByText('Jane Doe')).toBeInTheDocument();
      expect(screen.getByText('Great progress today!')).toBeInTheDocument();
    });
  });

  it('names the comment boxes and buttons for screen readers (#2715)', async () => {
    const now = new Date().toISOString();
    commentsData = [{
      id: 'c1', note_id: 'note-1', parent_id: null, created_by: 'user-1', content: 'Mine',
      mentions: [], created_at: now, updated_at: now, deleted_at: null,
    }];
    profilesData = [{ id: 'user-1', full_name: 'Test User' }];
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    expect(await screen.findByRole('textbox', { name: 'New comment' })).toBeInTheDocument();
    const remove = await screen.findByRole('button', { name: 'Delete comment' });
    fireEvent.click(remove);
    expect(screen.getByRole('button', { name: 'Press again to delete this comment' })).toBeInTheDocument();
    fireEvent.blur(screen.getByRole('button', { name: 'Press again to delete this comment' }));

    fireEvent.click(screen.getByRole('button', { name: /reply/i }));
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toBeInTheDocument();
  });

  it('shows comment count in heading when comments exist', async () => {
    commentsData = [
      {
        id: 'c1',
        note_id: 'note-1',
        parent_id: null,
        created_by: 'user-2',
        content: 'A comment',
        mentions: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      },
    ];
    profilesData = [{ id: 'user-2', full_name: 'Someone' }];

    render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
    await waitFor(() => {
      expect(screen.getByText('Comments (1)')).toBeInTheDocument();
    });
  });

  describe('editing mentions (#2961)', () => {
    const own = { id: 'c1', note_id: 'note-1', parent_id: null, created_by: 'user-1', content: 'Hi', mentions: ['user-2'],
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null };

    async function startEdit(text: string) {
      render(<CommentsSection noteId="note-1" noteTitle="Test Note" />);
      fireEvent.click(await screen.findByTitle('Edit'));
      fireEvent.change(screen.getByPlaceholderText('Edit your comment...'), { target: { value: text } });
      fireEvent.click(screen.getByText('Save'));
    }

    async function editTo(text: string) {
      await startEdit(text);
      await waitFor(() => expect(sentUpdate()).toBeDefined());
    }

    it('saves the mentions found in the edited text', async () => {
      commentsData = [own];
      profilesData = [{ id: 'user-2', full_name: 'Jane Doe' }, { id: 'user-3', full_name: 'Bob Smith' }];
      await editTo('Hi @jane and @bob');
      expect(sentUpdate()).toEqual({ content: 'Hi @jane and @bob', mentions: ['user-2', 'user-3'] });
    });

    it('prefers an exact or starting name match over a name that only contains it', async () => {
      commentsData = [own];
      profilesData = [{ id: 'user-4', full_name: 'Alex Morgan' }, { id: 'user-5', full_name: 'Morgan Reed' },
        { id: 'user-6', full_name: 'Sam' }, { id: 'user-7', full_name: 'Samantha Lee' }];
      await editTo('Ping @morgan and @samantha and @sam');
      expect(sentUpdate()).toEqual({ content: 'Ping @morgan and @samantha and @sam', mentions: ['user-5', 'user-7', 'user-6'] });
    });

    it('refuses to save an @name while the team list has not loaded, keeping the draft', async () => {
      commentsData = [own];
      profilesData = [];
      toastMock.mockClear();
      await startEdit('Hi @jane again');
      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', expect.stringMatching(/team list is still loading/)));
      expect(sentUpdate()).toBeUndefined();
      expect(screen.getByPlaceholderText('Edit your comment...')).toHaveValue('Hi @jane again');
    });

    it('saves a text-only edit with no @name even before the team list loads', async () => {
      commentsData = [{ ...own, mentions: [] }];
      profilesData = [];
      await editTo('Plain words');
      expect(sentUpdate()).toEqual({ content: 'Plain words', mentions: [] });
    });
  });

  it('keeps a deleted comment as a placeholder while its replies show (#2960)', async () => {
    const base = { note_id: 'n1', mentions: [], updated_at: '2026-01-01T00:00:00Z', created_by: 'user-2' };
    commentsData = [
      { ...base, id: 'q', parent_id: null, content: 'SECRET question', created_at: '2026-01-01T00:00:00Z', deleted_at: '2026-01-02T00:00:00Z' },
      { ...base, id: 'a', parent_id: 'q', content: 'The answer', created_at: '2026-01-01T01:00:00Z', deleted_at: null },
      { ...base, id: 'gone', parent_id: null, content: 'Lonely deleted', created_at: '2026-01-01T02:00:00Z', deleted_at: '2026-01-02T00:00:00Z' },
    ];
    render(<CommentsSection noteId="n1" noteTitle="T" />);
    expect(await screen.findByText('The answer')).toBeInTheDocument();
    expect(screen.getByText('Comment deleted')).toBeInTheDocument();
    expect(screen.queryByText('SECRET question')).not.toBeInTheDocument();
    expect(screen.queryByText('Lonely deleted')).not.toBeInTheDocument();
    expect(screen.getByText('Comments (1)')).toBeInTheDocument();
  });
});

describe('CommentsSection reports its comment count to the board (#2715)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commentsData = [];
    profilesData = [];
    commentsError = null;
  });

  const comment = (id: string) => {
    const now = new Date().toISOString();
    return { id, note_id: 'note-1', parent_id: null, created_by: 'user-1', content: `Text ${id}`, mentions: [], created_at: now, updated_at: now, deleted_at: null };
  };

  it('reports the new count after a comment is posted', async () => {
    commentsData = [comment('c1')];
    const onCountChange = vi.fn();
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" onCountChange={onCountChange} />);
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith('note-1', 1));

    insertReply.mockResolvedValueOnce({ data: [{ id: 'c2' }], error: null });
    commentsData = [comment('c1'), comment('c2')];
    fireEvent.change(screen.getByPlaceholderText(/write a comment/i), { target: { value: 'Second' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith('note-1', 2));
  });

  it('reports the new count after a comment is deleted', async () => {
    commentsData = [comment('c1'), comment('c2')];
    const onCountChange = vi.fn();
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" onCountChange={onCountChange} />);
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith('note-1', 2));

    fireEvent.click((await screen.findAllByRole('button', { name: 'Delete comment' }))[0]);
    commentsData = [comment('c2')];
    fireEvent.click(screen.getByRole('button', { name: 'Press again to delete this comment' }));
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith('note-1', 1));
  });

  it('reports nothing when the comments could not be read', async () => {
    commentsError = new Error('Offline');
    const onCountChange = vi.fn();
    render(<CommentsSection noteId="note-1" noteTitle="Test Note" onCountChange={onCountChange} />);
    expect(await screen.findByText(/Comments could not load/)).toBeInTheDocument();
    expect(onCountChange).not.toHaveBeenCalled();
  });
});
