import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NewOrder from './NewOrder';

// Mason's QA (2026-12-16): typing 0.09 left $9, because "0.0" read as 0 and the box showed 0 as empty.
vi.mock('../lib/db', async (importOriginal) => {
  const empty = (): unknown => new Proxy(function () {}, {
    get: (_t, p) => (p === 'then' ? (r: (v: unknown) => unknown) => r({ data: [], error: null, count: 0 })
      : p === 'single' || p === 'maybeSingle' ? () => Promise.resolve({ data: null, error: null }) : () => empty()),
    apply: () => empty(),
  });
  const supabase = { from: () => empty(), rpc: () => empty() };
  return { ...(await importOriginal<Record<string, unknown>>()), supabase, supabaseUntyped: supabase, assertRpcResult: (d: unknown) => d };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'admin', full_name: 'Admin' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));

// One key at a time. The box must still show each step: before the fix, "0.0" read as 0 and the box went
// blank, so the next key started over (0.09 became 9 in a real browser). A step ending in "." is half a number,
// which jsdom stores as blank, so it is not checked.
const typeKeys = (box: HTMLInputElement, text: string) => {
  for (let i = 1; i <= text.length; i++) {
    const step = text.slice(0, i);
    fireEvent.change(box, { target: { value: step } });
    if (!step.endsWith('.')) expect(box.value).toBe(step);
  }
};

describe('NewOrder number boxes keep what is typed', () => {
  it.each([['Price per unit', '0.09'], ['Quantity', '0.05']])('%s: %s typed one key at a time stays %s', async (name, text) => {
    // T1.6: a line shows once it has a product (no product: the empty state), so the draft brings one in.
    localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: { items: [{
      _key: 'k1', product_id: 'p-1', product_name: 'ZZ Fake Product', quantity: 0, price_per_unit: 0, price_override: null,
      unit_cost: 0, unit_size: null, notes: null, profit: 0, net_margin: 0, total_price: 0,
    }] } }));
    render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    const box = (await screen.findAllByRole<HTMLInputElement>('spinbutton', { name }))[0];
    typeKeys(box, text);
    expect(box.value).toBe(text);
    fireEvent.blur(box);
    expect(box.value).toBe(text);
  });
});
