import { describe, it, expect } from 'vitest';
import { financeRateLabel } from './financeChargeLabel';

describe('financeRateLabel', () => {
  it('shows the yearly rate only, never a monthly figure', () => {
    expect(financeRateLabel(8)).toBe('8% APR (per year)');
    expect(financeRateLabel(1.5)).toBe('1.5% APR (per year)');
    expect(financeRateLabel(8)).not.toMatch(/month/i);
  });
});
