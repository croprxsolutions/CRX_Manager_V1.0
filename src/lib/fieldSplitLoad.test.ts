// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import { localToday } from './dateUtils';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('./db', async () => {
  const actual = await vi.importActual<typeof import('./db')>('./db');
  return { ...actual, supabase: { from: mockFrom } };
});

import { loadFieldSplit } from './fieldSplitLoad';

const fieldId = 'field-1';
const today = '2026-12-02';
const versionsTable = 'field_billing_split_versions';
const notesTable = 'field_payer_notes';
const directoryTable = 'profile_public_directory';

function payer(id: string, farmName: string, productShare: number, applicationShare: number) {
  return {
    customer_id: id,
    customer: { farm_name: farmName },
    product_share_micro_pct: productShare,
    application_share_micro_pct: applicationShare,
  };
}

function version(
  versionNumber: number,
  effectiveFrom: string,
  createdBy: string | null = null,
  payers: ReturnType<typeof payer>[] = [],
) {
  return {
    id: `split-${versionNumber}`,
    field_id: fieldId,
    version_number: versionNumber,
    effective_from: effectiveFrom,
    history_known: true,
    created_at: '2026-11-25T18:00:00Z',
    created_by: createdBy,
    field_billing_split_payers: payers,
  };
}

function failedRead(error: { code: string; message: string } | null) {
  const reply = Promise.resolve({ data: null, error });
  return Object.assign(reply, {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
  });
}

let rows: Record<string, Record<string, unknown>[]>;
let failedReads: Map<string, ReturnType<typeof failedRead>>;

beforeEach(() => {
  rows = { [versionsTable]: [], [notesTable]: [], [directoryTable]: [] };
  failedReads = new Map();
  mockFrom.mockReset().mockImplementation((table: string) => {
    if (!(table in rows)) throw new Error(`Unexpected table: ${table}`);
    return failedReads.get(table) ?? buildInMemoryQuery(rows[table]);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('loadFieldSplit', () => {
  it.each([
    { read: 'version history', table: versionsTable },
    { read: 'payer notes', table: notesTable },
  ])('rejects the entire load after a $read read error', async ({ table }) => {
    rows[versionsTable] = [version(1, today, 'creator-1')];
    rows[notesTable] = [{ field_id: fieldId, customer_id: 'payer-1', notes: 'Call before billing' }];
    const error = { code: '42501', message: 'Read denied' };
    failedReads.set(table, failedRead(error));

    await expect(loadFieldSplit(fieldId, today)).rejects.toBe(error);
    expect(mockFrom.mock.calls).toEqual([[versionsTable], [notesTable]]);
  });

  it.each([
    { table: versionsTable, message: 'Split history read returned no list' },
    { table: notesTable, message: 'Payer notes read returned no list' },
  ])('rejects a missing list from $table even without a read error', async ({ table, message }) => {
    failedReads.set(table, failedRead(null));

    await expect(loadFieldSplit(fieldId, today)).rejects.toThrow(message);
  });

  it('maps known creator names and uses Unknown for missing names or directory entries', async () => {
    rows[versionsTable] = [
      version(4, today, 'known-creator'),
      version(3, today, 'missing-creator'),
      version(2, today, 'unnamed-creator'),
      version(1, today),
    ];
    rows[directoryTable] = [
      { id: 'known-creator', full_name: 'Office User' },
      { id: 'unnamed-creator', full_name: null },
    ];

    const { history } = await loadFieldSplit(fieldId, today);

    expect(history.map(({ created_by_name }) => created_by_name)).toEqual(['Office User', 'Unknown', 'Unknown', null]);
  });

  it('uses Unknown when the creator directory read fails', async () => {
    rows[versionsTable] = [version(1, today, 'known-creator')];
    failedReads.set(directoryTable, failedRead({ code: '42501', message: 'Directory read denied' }));

    const { inForce } = await loadFieldSplit(fieldId, today);

    expect(inForce?.created_by_name).toBe('Unknown');
  });

  it('sorts payers by descending product share, then by ascending customer name', async () => {
    rows[versionsTable] = [version(1, today, null, [
      payer('cedar', 'Cedar Farm', 30_000_000, 60_000_000),
      payer('ash', 'Ash Farm', 30_000_000, 20_000_000),
      payer('willow', 'Willow Farm', 40_000_000, 20_000_000),
    ])];

    const { inForce } = await loadFieldSplit(fieldId, today);

    expect(inForce?.payers).toEqual([
      { customer_id: 'willow', customer_name: 'Willow Farm', product_share_micro_pct: 40_000_000, application_share_micro_pct: 20_000_000 },
      { customer_id: 'ash', customer_name: 'Ash Farm', product_share_micro_pct: 30_000_000, application_share_micro_pct: 20_000_000 },
      { customer_id: 'cedar', customer_name: 'Cedar Farm', product_share_micro_pct: 30_000_000, application_share_micro_pct: 60_000_000 },
    ]);
  });

  it('picks the latest eligible start and breaks same-day ties by highest version for the Chicago day callers pass (localToday)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T05:59:59.999Z'));
    rows[versionsTable] = [
      version(5, '2026-12-03'),
      version(4, '2026-12-01'),
      // Give the lower tied version first to exercise the loader's tie-break.
      version(2, '2026-12-02'),
      version(3, '2026-12-02'),
    ];
    const chicagoDay = localToday();
    const utcDay = new Date().toISOString().slice(0, 10);
    expect(chicagoDay).toBe('2026-12-02');
    expect(utcDay).toBe('2026-12-03');

    const beforeMidnight = await loadFieldSplit(fieldId, chicagoDay);
    expect(beforeMidnight.inForce?.id).toBe('split-3');
    await expect(loadFieldSplit(fieldId, utcDay)).resolves.toMatchObject({ inForce: { id: 'split-5' } });

    vi.setSystemTime(new Date('2026-12-03T06:00:00.000Z'));
    await expect(loadFieldSplit(fieldId, localToday())).resolves.toMatchObject({ inForce: { id: 'split-5' } });
  });

  it('maps notes by customer ID within the requested field and turns null notes into empty strings', async () => {
    rows[notesTable] = [
      { field_id: fieldId, customer_id: 'payer-1', notes: 'Call before billing' },
      { field_id: fieldId, customer_id: 'payer-2', notes: null },
      { field_id: 'other-field', customer_id: 'payer-1', notes: 'Other field note' },
    ];

    const { notes } = await loadFieldSplit(fieldId, today);

    expect(notes).toEqual({ 'payer-1': 'Call before billing', 'payer-2': '' });
  });
});
