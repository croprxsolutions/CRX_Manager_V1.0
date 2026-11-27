import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import StagingStockSplit from './StagingStockSplit';

vi.mock('../../lib/db', () => ({ assertRpcResult: vi.fn(), supabaseUntyped: { rpc: vi.fn() } }));

const fixture = 'Fake Gen Blazer Shared 1a2b3c4d 5 gal';
const button = (productName = fixture) => renderToStaticMarkup(
  <StagingStockSplit productId="test-product" profileId="test-admin" productName={productName} disabled={false} />,
);

afterEach(() => vi.unstubAllEnvs());

describe('staging stock split button', () => {
  it('shows the button only for a marked item on the actual staging project', () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://fsnjredpmakbmhwowjjt.supabase.co');
    expect(button()).toContain('Split stock');
    expect(button('Gen Blazer 5 gal')).toBe('');
  });

  it.each(['https://other-project.supabase.co', 'http://127.0.0.1:24000',
    'https://fsnjredpmakbmhwowjjt.supabase.co.invalid', ''])('hides the button on %s', (url) => {
    vi.stubEnv('VITE_SUPABASE_URL', url);
    expect(button()).toBe('');
  });
});
