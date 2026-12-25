// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock('./db', async () => {
  const actual = await vi.importActual<typeof import('./db')>('./db');
  return { ...actual, supabase: { rpc: mockRpc } };
});

import { readJobEditVersion, withOwnDispatches } from './jobStaleEdit';

beforeEach(() => {
  mockRpc.mockReset();
});

describe('withOwnDispatches', () => {
  it('replaces only sent locations, sorts the dispatch strings, and preserves core and rev', () => {
    const originalDispatches = [
      'field-4|applicator-4||complete',
      'field-2|old-applicator|old-crew|pending',
      'field-20|applicator-20||pending',
      'field-1||old-crew|pending',
    ];
    const version = { core: 'core-hash', rev: 'revision-token', dispatches: [...originalDispatches] };

    const updated = withOwnDispatches(version, [
      { job_field_id: 'field-2', applicator_id: null, crew_id: 'new-crew' },
      { job_field_id: 'field-1', applicator_id: 'new-applicator', crew_id: null },
    ]);

    expect(updated).toEqual({
      core: 'core-hash',
      rev: 'revision-token',
      dispatches: [
        'field-1|new-applicator||dispatched',
        'field-20|applicator-20||pending',
        'field-2||new-crew|dispatched',
        'field-4|applicator-4||complete',
      ],
    });
    expect(version).toEqual({ core: 'core-hash', rev: 'revision-token', dispatches: originalDispatches });
  });
});

describe('readJobEditVersion', () => {
  it('returns the version for the requested job', async () => {
    const data = { core: 'core-hash', dispatches: ['field-1||crew-1|dispatched'], rev: 'revision-token' };
    mockRpc.mockResolvedValue({ data, error: null });

    await expect(readJobEditVersion('job-1')).resolves.toEqual(data);
    expect(mockRpc).toHaveBeenCalledWith('job_edit_version', { p_job_id: 'job-1' });
  });

  it.each([
    { core: 42, dispatches: [], rev: 'revision-token' },
    { core: 'core-hash', dispatches: 'field-1||crew-1|dispatched', rev: 'revision-token' },
    { core: 'core-hash', dispatches: [] },
  ])('rejects a malformed version %j', async (data) => {
    mockRpc.mockResolvedValue({ data, error: null });

    await expect(readJobEditVersion('job-1')).rejects.toThrow('job_edit_version returned no version');
  });

  it('propagates the RPC error', async () => {
    const error = { code: '42501', message: 'Permission denied' };
    mockRpc.mockResolvedValue({ data: null, error });

    await expect(readJobEditVersion('job-1')).rejects.toBe(error);
  });
});
