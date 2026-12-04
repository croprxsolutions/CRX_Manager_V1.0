import { describe, expect, it } from 'vitest';
import { normalizeTeamNoteLinkId } from './normalizeTeamNoteLinkId';

const UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('normalizeTeamNoteLinkId', () => {
  it.each([
    UUID,
    '{550E8400E29B41D4A716446655440000}',
    '550e-8400-e29b-41d4-a716-4466-5544-0000',
  ])('normalizes PostgreSQL UUID spelling %s', value => {
    expect(normalizeTeamNoteLinkId(value)).toBe(UUID);
  });

  it.each(['', '   ', 'not-a-uuid', '550e8400-e29b-41d4-a716-44665544000z', '550e8400e-29b-41d4-a716-446655440000'])('rejects invalid UUID spelling %s', value => {
    expect(normalizeTeamNoteLinkId(value)).toBeNull();
  });
});
