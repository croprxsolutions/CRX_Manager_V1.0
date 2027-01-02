import { afterEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({ fields: vi.fn(), owners: vi.fn() }));
vi.mock('./pagedRead', () => ({ fetchAllRowsForIds: read.fields, pageWithList: vi.fn() }));
vi.mock('./db', async (orig) => ({ ...(await (orig() as Promise<object>)), supabase: { rpc: read.owners } }));

import { readFieldPayers, readNoticeFarms } from './jobFieldPayers';
import { READ_LIMIT_MS } from './jobPostNotice';

const never = new Promise<never>(() => {});
const field = { data: [{ id: 'north', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [] }], error: null };
const owners = { data: { started: true, fields: [], sprayed: [] }, error: null };

afterEach(() => { vi.useRealTimers(); });

describe('who pays for a job\'s fields, when the server does not answer', () => {
  it.each([['Field Setup, on a planned job', never, owners, undefined], ['Field Setup, on a started job', never, owners, 'job-a'],
    ['the owners kept with a started job', field, never, 'job-a']])('%s: ends as not read, so the page can offer Try again', async (_what, fields, kept, job) => {
    vi.useFakeTimers();
    read.fields.mockReturnValue(fields);
    read.owners.mockReturnValue(kept);
    const answer = readFieldPayers(['north'], job);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS + 1);
    const { payers, error } = await answer;
    expect(payers.size).toBe(0);
    expect(error).toBeInstanceOf(Error);
  });

  it('the farms of a WPS notice: no answer in time is an error, never "nobody else"', async () => {
    vi.useFakeTimers();
    read.owners.mockReturnValue(never);
    const answer = expect(readNoticeFarms('job-a')).rejects.toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS + 1);
    await answer;
  });

  it('an answer in time is used', async () => {
    read.fields.mockResolvedValue(field);
    read.owners.mockResolvedValue(owners);
    const { payers, error } = await readFieldPayers(['north'], 'job-a');
    expect(error).toBeNull();
    expect(payers.get('north')?.ownerId).toBe('smith');
  });
});
