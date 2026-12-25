import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = (...parts: string[]) =>
  readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe('gauntlet sections 2-6 CodeRabbit closeout', () => {
  it('keeps the supplier pricing route aligned with admin-only cost access', () => {
    // The route and its role gate come from the page's entry in the shared page list,
    // src/appPages.tsx; App.tsx wraps every route in ProtectedRoute with those roles.
    const pages = source('src', 'appPages.tsx').split(/\r?\n/);
    const entry = pages.find((line) => line.includes("key: 'supplier-pricing'"));
    expect(entry).toContain("roles: ['admin'],");
    const route = pages.find((line) => line.includes("path: 'supplier-pricing'"));
    expect(route).toBe("    routes: [{ path: 'supplier-pricing', element: <SupplierPricing /> }],");
  });

  it('keeps payment-rejection E2E assertions on the thrown RPC error path', () => {
    for (const path of [
      ['tests', 'e2e', 'concurrent-operations.spec.ts'],
      ['tests', 'e2e', 'period-close-accounting.spec.ts'],
    ]) {
      const spec = source(...path);
      expect(spec).toContain("rejection = error instanceof Error ? error.message : String(error)");
      expect(spec).toContain("expect(rejection.toLowerCase()).toContain('eligible')");
    }
  });
});
