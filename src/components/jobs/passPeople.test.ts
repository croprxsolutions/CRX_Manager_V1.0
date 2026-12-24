import { beforeEach, describe, expect, it, vi } from 'vitest';

let tables: Record<string, { data: unknown; error: unknown }>;
vi.mock('../../lib/db', () => ({
  supabaseUntyped: {
    from: (name: string) => {
      const read: Record<string, unknown> = { then: (done: (reply: unknown) => void) => Promise.resolve(tables[name]).then(done) };
      for (const step of ['select', 'eq', 'order']) read[step] = () => read;
      return read;
    },
  },
}));

import { loadPassPeople } from './passPeople';

describe('people a missed pass can name', () => {
  beforeEach(() => {
    tables = {
      profile_public_view: { error: null, data: [{ id: 'a1', full_name: 'Ann Gone', is_active: false }, { id: 'a2', full_name: 'Sam Lee', is_active: true },
        { id: 'a3', full_name: 'Sam Lee', is_active: true }, { id: 'a4', full_name: 'Sam Lee', is_active: true }, { id: 'a5', full_name: 'Zoe Zip', is_active: true }] },
      applicator_licenses: { error: null, data: [{ profile_id: 'a2', license_number: '777' }, { profile_id: 'a5', license_number: '888' }] },
      ground_crew_members: { error: null, data: [{ id: 'm1', name: 'Al', is_active: false, ground_crews: { name: 'North', is_active: true } },
        { id: 'm2', name: 'Bo', is_active: true, ground_crews: { name: 'Old crew', is_active: false } },
        { id: 'm3', name: 'Cy', is_active: true, ground_crews: { name: 'North', is_active: true } }, { id: 'm4', name: 'Cy', is_active: true, ground_crews: { name: 'North', is_active: true } }] },
    };
  });

  it('puts former staff last and marked, and tells one name apart', async () => {
    const { applicators, crew } = await loadPassPeople();
    expect(applicators.map((p) => [p.id, p.detail])).toEqual([['a2', 'license 777'], ['a3', '1 of 2'], ['a4', '2 of 2'], ['a5', null], ['a1', 'no longer active']]);
    expect(crew.map((p) => [p.id, p.detail])).toEqual([['m3', 'North · 1 of 2'], ['m4', 'North · 2 of 2'], ['m1', 'North · no longer active'], ['m2', 'Old crew · no longer active']]);
  });

  it('fails as a whole when one list does', async () => {
    tables.applicator_licenses = { data: null, error: new Error('offline') };
    await expect(loadPassPeople()).rejects.toThrow('offline');
  });
});
