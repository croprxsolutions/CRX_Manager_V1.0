/** Ground crews: late and lost replies never erase a draft or add the same member twice (#3859). */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import GroundCrewsManager from './GroundCrewsManager';
import type { GroundCrew } from '../../types';

type Reply = { data: unknown[] | null; error: { code?: string; message: string } | null };
type Row = { id: string; crew_id: string; name: string };

const h = vi.hoisted(() => ({
  toast: vi.fn(),
  signedInAs: vi.fn(),
  write: vi.fn(),
  load: vi.fn(),
  changed: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'staff-1', role: 'admin' }, isSignedInAs: h.signedInAs }),
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/db', async (original) => ({
  checkMutationResult: (await original<typeof import('../../lib/db')>()).checkMutationResult,
  supabase: {
    from: (table: string) => ({
      insert: (values: unknown) => ({ select: () => h.write(table, values) }),
      update: (values: unknown) => ({ eq: (_col: string, id: string) => ({ select: () => h.write(table, values, id) }) }),
      delete: () => ({ eq: (_col: string, id: string) => ({ select: () => h.write(table, null, id) }) }),
      select: () => ({ eq: (_col: string, crewId: string) => ({ order: () => h.load(crewId) }) }),
    }),
  },
}));

const crews = [
  { id: 'crew-a', name: 'Crew A', is_active: true },
  { id: 'crew-b', name: 'Crew B', is_active: true },
] as unknown as GroundCrew[];
const LOST: Reply = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };

/** Replies the test releases by hand, in the order the requests were sent. */
function holdReplies() {
  const release: Array<(reply: Reply) => Promise<void>> = [];
  h.write.mockImplementation(() => new Promise<Reply>((resolve) => {
    release.push((reply) => act(async () => resolve(reply)));
  }));
  return release;
}

/** A members table with the real rule: the id is the primary key, names may repeat. `lose` drops the reply after saving. */
function membersTable() {
  const rows: Row[] = [];
  const table = { rows, lose: false, down: false };
  h.write.mockImplementation(async (_table: string, row: Row): Promise<Reply> => {
    if (table.down) return LOST;
    const saved = { ...row, id: row.id ?? crypto.randomUUID() };
    if (rows.some((r) => r.id === saved.id)) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "ground_crew_members_pkey"' } };
    rows.push(saved);
    return table.lose ? LOST : { data: [saved], error: null };
  });
  h.load.mockImplementation(async (crewId: string): Promise<Reply> => table.down ? LOST : { data: rows.filter((r) => r.crew_id === crewId), error: null });
  return table;
}

const show = () => render(<GroundCrewsManager open onClose={vi.fn()} crews={crews} onChanged={h.changed} />);
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const enter = (box: HTMLElement) => act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
const openMembers = (index: number) => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /Members/ })[index]); });
const saveButtons = () => screen.getAllByRole('button', { name: 'Save' });

beforeEach(() => {
  h.toast.mockReset();
  h.changed.mockReset();
  h.write.mockReset();
  h.signedInAs.mockReset().mockReturnValue(true);
  h.load.mockReset().mockResolvedValue({ data: [], error: null });
});

describe('crew create', () => {
  it.each(['Crew D', 'Crew C'])('keeps the next name "%s" typed while the first saves', async (next) => {
    const release = holdReplies();
    show();
    const box = screen.getByLabelText('New crew name');
    type(box, 'Crew C');
    await enter(box);
    type(box, '');
    type(box, next);
    await release[0]({ data: [{ id: 'c' }], error: null });
    expect(box).toHaveValue(next);
  });

  it('clears the saved name, and keeps it when the save is refused', async () => {
    const release = holdReplies();
    show();
    const box = screen.getByLabelText('New crew name');
    type(box, 'Crew A');
    await enter(box);
    await release[0]({ data: null, error: { code: '23505', message: 'duplicate key' } });
    expect(box).toHaveValue('Crew A');
    type(box, 'Crew C');
    await enter(box);
    await release[1]({ data: [{ id: 'c' }], error: null });
    expect(box).toHaveValue('');
  });

  it('does not send a second create when Enter is pressed during the save', async () => {
    holdReplies();
    show();
    const box = screen.getByLabelText('New crew name');
    type(box, 'Crew C');
    await enter(box);
    await enter(box);
    expect(h.write).toHaveBeenCalledOnce();
  });
});

describe('crew rename', () => {
  it('keeps text typed while the rename saves', async () => {
    const release = holdReplies();
    show();
    const box = screen.getByLabelText('Crew name for Crew A');
    type(box, 'North');
    fireEvent.click(saveButtons()[0]);
    type(box, 'North Team');
    await release[0]({ data: [{ id: 'crew-a' }], error: null });
    expect(box).toHaveValue('North Team');
  });

  it('shows the saved name once the list refreshes', async () => {
    const release = holdReplies();
    const view = show();
    const box = screen.getByLabelText('Crew name for Crew A');
    type(box, 'North');
    fireEvent.click(saveButtons()[0]);
    await release[0]({ data: [{ id: 'crew-a' }], error: null });
    const renamed = (name: string) => [{ ...crews[0], name }, crews[1]];
    view.rerender(<GroundCrewsManager open onClose={vi.fn()} crews={renamed('North')} onChanged={vi.fn()} />);
    expect(screen.getByLabelText('Crew name for North')).toHaveValue('North');
    // The draft is gone, so a later rename from another screen is not hidden by it.
    view.rerender(<GroundCrewsManager open onClose={vi.fn()} crews={renamed('South')} onChanged={vi.fn()} />);
    expect(screen.getByLabelText('Crew name for South')).toHaveValue('South');
  });

  it('keeps each crew busy until its own rename finishes', async () => {
    const release = holdReplies();
    show();
    type(screen.getByLabelText('Crew name for Crew A'), 'North');
    type(screen.getByLabelText('Crew name for Crew B'), 'South');
    fireEvent.click(saveButtons()[0]);
    fireEvent.click(saveButtons()[1]);
    expect(saveButtons()[0]).toBeDisabled();
    await release[0]({ data: [{ id: 'crew-a' }], error: null });
    expect(saveButtons()[1]).toBeDisabled();
  });
});

describe('member add with a lost reply', () => {
  it('shows the member it saved, clears the box and says the reply was lost', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    type(box, 'Al');
    await enter(box);
    expect(screen.getByText('Al')).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(h.toast).toHaveBeenCalledWith('error', expect.stringMatching(/could not confirm.*Al.*Crew A/i));
  });

  it('never adds the same member twice when the add is sent again', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    h.load.mockResolvedValueOnce(LOST); // the check after the lost reply fails too
    type(box, 'Al');
    await enter(box);
    expect(box).toHaveValue('Al');
    expect(screen.queryByText(/Could not load members/)).not.toBeInTheDocument();
    table.lose = false;
    await enter(box);
    expect(table.rows).toHaveLength(1);
    expect(screen.getByText('Al')).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(h.toast).toHaveBeenLastCalledWith('info', expect.stringMatching(/already added/));
    // A second person with the same name can still be added on purpose.
    type(box, 'Al');
    await enter(box);
    expect(table.rows).toHaveLength(2);
  });

  it('adds the member on the next try when the first never reached the server', async () => {
    const table = membersTable();
    show();
    await openMembers(0);
    table.down = true;
    const box = screen.getByLabelText('New member name');
    type(box, 'Al');
    await enter(box);
    expect(box).toHaveValue('Al');
    table.down = false;
    await enter(box);
    expect(table.rows).toHaveLength(1);
    expect(box).toHaveValue('');
    expect(h.toast).toHaveBeenCalledOnce();
  });

  it('does not call a saved member "not added" when the retry is refused', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    h.load.mockResolvedValueOnce(LOST);
    type(box, 'Al');
    await enter(box);
    h.write.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'permission denied' } });
    h.load.mockResolvedValueOnce(LOST);
    await enter(box);
    expect(h.toast).not.toHaveBeenCalledWith('error', expect.stringMatching(/was not added/));
    await enter(box); // still the first try's id
    expect(table.rows).toHaveLength(1);
  });

  it('says the list is out of date when the check after a lost reply fails, until a load succeeds', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    h.load.mockResolvedValueOnce(LOST);
    type(box, 'Al');
    await enter(box);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be refreshed.*Close and reopen Members before adding them again/);
    await enter(box); // the same name is still safe to send again
    expect(table.rows).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    h.load.mockResolvedValueOnce(LOST);
    type(box, 'Bea');
    await enter(box);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await openMembers(0);
    await openMembers(0); // close and reopen, as the message says
    expect(screen.getByText('Bea')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('protects each unconfirmed name separately', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    for (const name of ['Al', 'Bea', 'Al']) {
      h.load.mockResolvedValueOnce(LOST); // no list ever proves an add was saved
      type(box, name);
      await enter(box);
    }
    expect(table.rows.map((r) => r.name)).toEqual(['Al', 'Bea']);
  });

  it('adds a second person with the same name on the first try once the list shows the first', async () => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    type(box, 'Al');
    await enter(box);
    expect(box).toHaveValue('');
    table.lose = false;
    type(box, 'Al');
    await enter(box);
    expect(table.rows).toHaveLength(2);
    expect(h.toast).toHaveBeenCalledOnce(); // only the first "could not confirm"
  });

  it('counts a later list as proof too, and clears the name it proves saved', async () => {
    const table = membersTable();
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    type(box, 'Bea');
    await enter(box);
    table.lose = true;
    h.load.mockResolvedValueOnce(LOST);
    type(box, 'Al');
    await enter(box);
    expect(box).toHaveValue('Al');
    h.write.mockResolvedValueOnce({ data: [{ id: 'gone' }], error: null });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Bea' })); });
    expect(screen.getByText('Al')).toBeInTheDocument();
    expect(box).toHaveValue('');
    table.lose = false;
    type(box, 'Al');
    await enter(box);
    expect(table.rows.filter((r) => r.name === 'Al')).toHaveLength(2);
  });

  it.each([
    ['permission', { code: '42501', message: 'permission denied for table ground_crew_members' }, /refused: You do not have permission to perform this action\. Your earlier try may have been saved/],
    ['a deleted crew', { code: '23503', message: 'insert or update on table "ground_crew_members" violates foreign key constraint "ground_crew_members_crew_id_fkey"' }, /refused: This crew was deleted\. Your earlier try may have been saved/],
  ])('gives the reason when a retry is refused for %s', async (_label, error, message) => {
    const table = membersTable();
    table.lose = true;
    show();
    await openMembers(0);
    const box = screen.getByLabelText('New member name');
    h.load.mockResolvedValueOnce(LOST);
    type(box, 'Al');
    await enter(box);
    h.write.mockResolvedValueOnce({ data: null, error });
    h.load.mockResolvedValueOnce(LOST);
    await enter(box);
    expect(h.toast).toHaveBeenLastCalledWith('error', expect.stringMatching(message));
  });
});

describe('late replies', () => {
  it('names the member and crew when an add fails after switching crews, and keeps the new crew\'s draft', async () => {
    const release = holdReplies();
    show();
    await openMembers(0);
    type(screen.getByLabelText('New member name'), 'Al');
    await enter(screen.getByLabelText('New member name'));
    await openMembers(1);
    type(screen.getByLabelText('New member name'), 'Bea');
    await release[0]({ data: null, error: { code: '42501', message: 'permission denied for table ground_crew_members' } });
    expect(screen.getByLabelText('New member name')).toHaveValue('Bea');
    expect(h.toast).toHaveBeenCalledWith('error', expect.stringMatching(/Al was not added to Crew A/));
  });

  it.each([
    ['saved', { data: [{ id: 'x' }], error: null }],
    ['refused', { data: null, error: { code: '42501', message: 'permission denied' } }],
  ] as Array<[string, Reply]>)('shows the next staff member nothing about the previous one\'s %s work', async (_label, reply) => {
    const release = holdReplies();
    const view = show();
    await openMembers(0);
    type(screen.getByLabelText('New crew name'), 'Crew C');
    await enter(screen.getByLabelText('New crew name'));
    type(screen.getByLabelText('Crew name for Crew A'), 'North');
    fireEvent.click(saveButtons()[0]);
    type(screen.getByLabelText('New member name'), 'Al');
    await enter(screen.getByLabelText('New member name'));
    view.unmount(); // a sign-out takes the page away
    h.signedInAs.mockImplementation((id: string) => id === 'staff-2');
    for (const send of release) await send(reply);
    expect(release).toHaveLength(3);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.changed).not.toHaveBeenCalled(); // its reload could show the next person an error
  });

  it('starts no reload for the next staff member when the previous one\'s crew delete finishes', async () => {
    const release = holdReplies();
    const view = show();
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete crew' }));
    view.unmount();
    h.signedInAs.mockReturnValue(false);
    await release[0]({ data: [{ id: 'crew-a' }], error: null });
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.changed).not.toHaveBeenCalled();
  });

  it('still tells the same staff member how the save ended after they leave the page', async () => {
    const release = holdReplies();
    const view = show();
    type(screen.getByLabelText('New crew name'), 'Crew C');
    await enter(screen.getByLabelText('New crew name'));
    view.unmount();
    await release[0]({ data: [{ id: 'c' }], error: null });
    expect(h.toast).toHaveBeenCalledWith('success', 'Crew "Crew C" created');
  });
});
