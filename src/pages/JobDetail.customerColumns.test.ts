import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Taha's audit, 30 Nov (MED 1): crew open Job Detail, so its customer list must name its columns.
// A '*' read would hand applicators each customer's commission split and prepay balance.
describe('JobDetail customer list', () => {
  const source = readFileSync(resolve(__dirname, 'JobDetail.tsx'), 'utf8');

  it('never reads every customer column', () => {
    expect(source).not.toMatch(/from\('customers'\)\s*\.select\('\*'/);
  });

  it('reads no commission split or balance', () => {
    const columns = source.match(/const JOB_CUSTOMER_COLUMNS = '([^']+)'/)?.[1] ?? '';
    expect(columns.split(',').map((c) => c.trim()).sort()).toEqual(
      ['account_number', 'assigned_tier', 'default_application_service:application_services(is_active)', 'default_application_service_id', 'farm_name', 'id'],
    );
  });
});
