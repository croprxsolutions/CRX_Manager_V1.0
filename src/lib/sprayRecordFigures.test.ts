import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: mockFrom } }));

import { readSprayedFigures } from './sprayRecordFigures';

const answer = (rows: unknown[]) => mockFrom.mockReturnValue({
  select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: rows, error: null }) }) }),
});
const SPRAYED = {
  id: 'ar-1', created_at: '2026-06-26T15:00:00Z', sprayed_revision: 1, job_applied_record_id: null,
  product_data: [{ job_chemical_id: 'jc1', quantity: '160.0000' }],
  application_record_fields: [{ field_id: 'f1', acres: '80.00' }],
};

beforeEach(() => vi.clearAllMocks());

describe('readSprayedFigures', () => {
  it('reads the sprayed acres and quantities, numbers given as text included', async () => {
    answer([SPRAYED]);
    const figures = (await readSprayedFigures('job-1'))!;
    expect(figures.fieldAcres.get('f1')).toBe(80);
    expect(figures.lineQuantity.get('jc1')).toBe(160);
  });

  it('refuses a crew print of a finished job whose record it cannot see, never printing the plan', async () => {
    answer([]);
    await expect(readSprayedFigures('job-1', true)).rejects.toThrow(/not available to you/);
    await expect(readSprayedFigures('job-1', false)).resolves.toBeNull();
  });

  it('a crew print of a finished batch job (per-pass records only) prints as before, not refused', async () => {
    answer([{ ...SPRAYED, id: 'ar-pass', job_applied_record_id: 'jar-1' }]);
    await expect(readSprayedFigures('job-1', true)).resolves.toBeNull();
  });

  it('a crew print of a job finished before KI-185 (a record with no sprayed figures) prints the plan', async () => {
    answer([{ ...SPRAYED, sprayed_revision: null }]);
    await expect(readSprayedFigures('job-1', true)).resolves.toBeNull();
  });
});
