import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('20261027080400 any rep converts a booking', () => {
  it('keeps the registered smoke chain in step: non-owner Convert allowed, edits still refused', () => {
    const smoke = readFileSync('scripts/smoke/smoke-save-quote-customer-row-version.sql', 'utf8')
      .replace(/\r\n/g, '\n');
    // The conversion step proves the order and the booking's commission, then rolls itself back.
    expect(smoke).toContain("RAISE EXCEPTION 'SMOKE_CONVERT_ROLLBACK'");
    expect(smoke).toContain('authorized non-owner conversion did not keep the booking');
    expect(smoke).not.toContain('non-owner sales rep converted another rep');
    expect(smoke).not.toContain('quote-conversion ownership gate');
    // Editing, versioning and restoring by a non-owner stay refused (on a sent booking another rep
    // may change prices only, since 20261104130000).
    for (const token of [
      'non-owner sales rep quote save succeeded',
      "non-owner sales rep created another rep''s quote version",
      "non-owner sales rep restored another rep''s quote",
    ]) {
      expect(smoke).toContain(token);
    }
    expect(smoke).toContain('non-office conversion succeeded');
  });
});
