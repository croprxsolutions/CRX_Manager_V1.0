import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = { data: unknown; error: { message: string } | null; count?: number };
const replies = vi.hoisted(() => ({ jobs: null as unknown, profile_public_view: null as unknown }));
const reads = vi.hoisted(() => [] as [string, string[]][]);
vi.mock('./db', () => ({
  supabase: {
    from: (table: 'jobs' | 'profile_public_view') => {
      const chain = {
        select: () => chain, order: () => chain,
        in: (_column: string, ids: string[]) => { reads.push([table, ids]); return chain; },
        range: async () => replies[table] as Reply,
      };
      return chain;
    },
  },
}));

import { readOtherRepJobs } from './jobOwners';
import { jobOwnerId, otherRepJobs } from './myRecords';

const ME = 'rep-b';
const staff = [
  { id: ME, full_name: 'Rep B', role: 'sales_rep', is_active: true },
  { id: 'rep-a', full_name: 'Rep A', role: 'sales_rep', is_active: true },
  { id: 'rep-c', full_name: 'Rep C', role: 'sales_rep', is_active: true },
  { id: 'gone', full_name: 'Old Rep', role: 'sales_rep', is_active: false },
  { id: 'office', full_name: 'Office', role: 'office', is_active: true },
  { id: 'admin', full_name: 'Admin', role: 'admin', is_active: true },
  { id: 'unnamed', full_name: ' ', role: 'sales_rep', is_active: true },
];
const made = (id: string, created_by: string | null) => ({ id, created_by, quote_id: null, quote: null });
const booked = (id: string, salesman_id: string | null, created_by: string) => ({ id, created_by, quote_id: 'q', quote: { salesman_id } });
const names = (...jobs: Parameters<typeof otherRepJobs>[0]) => otherRepJobs(jobs, staff, ME).names;

describe('whose job it is', () => {
  it("a booking's job belongs to the booking's rep, whoever scheduled it", () => {
    expect(names(booked('j', 'rep-a', ME))).toEqual(['Rep A']);
    expect(names(booked('j', ME, 'rep-a'))).toEqual([]);
  });

  it('any other job belongs to whoever created it', () => {
    expect(names(made('j', 'rep-a'))).toEqual(['Rep A']);
    expect(names(made('j', ME))).toEqual([]);
  });

  it.each([
    ['made by the office', made('j', 'office')],
    ['made by an admin', made('j', 'admin')],
    ['with no creator', made('j', null)],
    ['whose owner has left', made('j', 'gone')],
    ['whose owner was not read', made('j', 'nobody')],
    ['from a booking with no rep', booked('j', null, 'rep-a')],
    ["from a booking of someone in the office", booked('j', 'admin', 'rep-a')],
  ])('says nothing about a job %s', (_what, job) => {
    expect(otherRepJobs([job], staff, ME)).toEqual({ jobIds: [], names: [] });
  });

  it('never falls back to the creator when the booking could not be read', () => {
    expect(jobOwnerId({ id: 'j', created_by: 'rep-a', quote_id: 'q', quote: null })).toBeNull();
  });

  it('names each other rep once, and keeps the jobs that are theirs', () => {
    expect(otherRepJobs([made('1', 'rep-c'), made('2', ME), booked('3', 'rep-a', ME), made('4', 'rep-c')], staff, ME))
      .toEqual({ jobIds: ['1', '3', '4'], names: ['Rep A', 'Rep C'] });
  });

  it('still warns when the rep has no name', () => {
    expect(names(made('j', 'unnamed'))).toEqual(['another rep']);
  });
});

describe('reading whose jobs these are', () => {
  beforeEach(() => {
    reads.length = 0;
    replies.jobs = { data: [made('1', 'rep-a'), made('2', ME)], error: null, count: 2 };
    replies.profile_public_view = { data: staff.filter((p) => p.id === 'rep-a'), error: null, count: 1 };
  });

  it('reads the jobs, then only the other owners by id', async () => {
    await expect(readOtherRepJobs(['1', '2'], ME)).resolves.toEqual({ jobIds: ['1'], names: ['Rep A'] });
    expect(reads).toEqual([['jobs', ['1', '2']], ['profile_public_view', ['rep-a']]]);
  });

  it("asks for no names when every job is the rep's own", async () => {
    replies.jobs = { data: [made('2', ME)], error: null, count: 1 };
    await expect(readOtherRepJobs(['2'], ME)).resolves.toEqual({ jobIds: [], names: [] });
    expect(reads).toHaveLength(1);
  });

  it.each(['jobs', 'profile_public_view'] as const)('throws when %s cannot be read', async (table) => {
    replies[table] = { data: null, error: { message: 'timeout' } };
    await expect(readOtherRepJobs(['1', '2'], ME)).rejects.toMatchObject({ message: 'timeout' });
  });
});
