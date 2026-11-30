import { describe, expect, it } from 'vitest';
import { formatDistance, groundDistanceFeet } from './mapMeasure';

describe('groundDistanceFeet', () => {
  it('measures one degree of latitude as about 364,000 ft', () => {
    expect(groundDistanceFeet([-89, 40], [-89, 41])).toBeCloseTo(364_812, -3);
  });

  it('is zero for the same point and symmetric', () => {
    expect(groundDistanceFeet([-89, 40], [-89, 40])).toBe(0);
    const a: [number, number] = [-89.1, 40.2];
    const b: [number, number] = [-89.105, 40.203];
    expect(groundDistanceFeet(a, b)).toBeCloseTo(groundDistanceFeet(b, a), 6);
  });

  it('formats feet, and adds miles over a mile', () => {
    expect(formatDistance(1234.4)).toBe('1,234 ft');
    expect(formatDistance(6600)).toBe('6,600 ft (1.25 mi)');
  });
});
