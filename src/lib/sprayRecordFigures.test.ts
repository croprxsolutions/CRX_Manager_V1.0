import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: mockFrom } }));

import { readSprayedFigures, sprayedQuantity } from './sprayRecordFigures';

const answer = (rows: unknown[]) => mockFrom.mockReturnValue({
  select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: rows, error: null }) }) }),
});
const SPRAYED = {
  id: 'ar-1', created_at: '2026-06-26T15:00:00Z', sprayed_revision: 1, planned_acres: '100', job_applied_record_id: null,
  application_record_fields: [{ field_id: 'f1', acres: '80.00' }],
};

beforeEach(() => vi.clearAllMocks());

describe('readSprayedFigures', () => {
  it('reads the sprayed acres and scales each line as billing does, numbers given as text included', async () => {
    answer([SPRAYED]);
    const figures = (await readSprayedFigures('job-1'))!;
    expect(figures.fieldAcres.get('f1')).toBe(80);
    // Scaled from the plan, so a job saved again after completion (new line ids) still prints 160, not 200.
    expect(sprayedQuantity(figures, 200)).toBe(160);
    expect(sprayedQuantity(figures, 1)).toBe(0.8);
    expect(sprayedQuantity(figures, null)).toBeNull();
    expect(sprayedQuantity(null, 200)).toBe(200);
  });

  it('rounds to 4 places like _job_sprayed_qty, and keeps the plan when nothing was cut', async () => {
    answer([{ ...SPRAYED, planned_acres: '3', application_record_fields: [{ field_id: 'f1', acres: '2' }] }]);
    expect(sprayedQuantity((await readSprayedFigures('job-1'))!, 1)).toBe(0.6667);
    answer([{ ...SPRAYED, planned_acres: '80' }]);
    expect(sprayedQuantity((await readSprayedFigures('job-1'))!, 200)).toBe(200);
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
