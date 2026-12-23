/**
 * ARaging.printLock.test.tsx — one statement download at a time (T2.1, Sol round 2 MED 5): while A's statement
 * request is pending, every row's Print Statement button is disabled and no other dialog opens locked by A.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const H = vi.hoisted(() => ({ toast: vi.fn(), statementCalls: 0, finish: [] as Array<() => void> }));

const reply = (rows: unknown[] = []) => {
  const chain: object = new Proxy({}, {
    get: (_target, prop) => (prop === 'then'
      ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve, reject)
      : () => chain),
  });
  return chain;
};
// A statement request that stays pending until the test (or afterEach) finishes it, failing so nothing downloads.
const pending = () => new Promise((resolve) => {
  H.finish.push(() => resolve({ data: null, error: { message: 'ZZ test request finished (fake)' } }));
});
const finishAll = async () => {
  for (const f of H.finish.splice(0)) f();
  await new Promise((r) => setTimeout(r, 0));
};

const row = (customer_id: string, farm_name: string) => ({
  customer_id, farm_name, current_amount: 10, days_30: 20, days_60: 30, days_90: 40, over_90: 50,
  total_outstanding: 150, prepay_balance_cents: 0, open_credit_cents: 0, unavailable_reason: null,
});

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return {
    ...actual,
    supabase: {
      from: () => reply(),
      rpc: (name: string) => {
        if (name === 'get_detailed_statement_data') {
          H.statementCalls += 1;
          return pending();
        }
        return reply(name === 'get_ar_aging' ? [row('c1', 'ZZ Farm A (fake)'), row('c2', 'ZZ Farm B (fake)')] : []);
      },
    },
  };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Admin' }, role: 'admin', deniedPages: [] }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import ARaging from './ARaging';

// The lock lives in module scope (it outlives a remount), so every test finishes its downloads.
afterEach(async () => {
  cleanup();
  await act(finishAll);
});

describe('AR Aging statement print lock', () => {
  it('while A downloads, no row can open another Statement dialog', async () => {
    H.statementCalls = 0;
    render(<MemoryRouter><ARaging /></MemoryRouter>);
    await screen.findAllByRole('button', { name: 'ZZ Farm B (fake)' });
    const prints = () => screen.getAllByTitle('Print Statement');
    expect(prints()).toHaveLength(2);
    for (const b of prints()) expect(b).toBeEnabled();

    fireEvent.click(prints()[0]);
    fireEvent.click(await screen.findByRole('button', { name: /download pdf/i }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Statement' })).toBeNull());
    expect(H.statementCalls).toBe(1);

    await waitFor(() => { for (const b of prints()) expect(b).toBeDisabled(); });
    fireEvent.click(prints()[1]);
    expect(screen.queryByRole('heading', { name: 'Statement' })).toBeNull();
  });

  it('while one statement downloads, Batch Print is disabled', async () => {
    H.statementCalls = 0;
    render(<MemoryRouter><ARaging /></MemoryRouter>);
    await screen.findAllByRole('button', { name: 'ZZ Farm B (fake)' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ZZ Farm A (fake)' }));
    const batch = () => screen.getByRole('button', { name: /Batch Print \(1\)/ });
    expect(batch()).toBeEnabled();
    fireEvent.click(screen.getAllByTitle('Print Statement')[1]);
    fireEvent.click(await screen.findByRole('button', { name: /download pdf/i }));
    await waitFor(() => expect(batch()).toBeDisabled());
    expect(H.statementCalls).toBe(1);
  });

  it('while a batch downloads, no row can open a single Statement dialog', async () => {
    H.statementCalls = 0;
    render(<MemoryRouter><ARaging /></MemoryRouter>);
    await screen.findAllByRole('button', { name: 'ZZ Farm B (fake)' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ZZ Farm A (fake)' }));
    fireEvent.click(screen.getByRole('button', { name: /Batch Print \(1\)/ }));
    fireEvent.click(await screen.findByRole('button', { name: /download pdf/i }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Statement' })).toBeNull());
    const prints = () => screen.getAllByTitle('Print Statement');
    await waitFor(() => { for (const b of prints()) expect(b).toBeDisabled(); });
    fireEvent.click(prints()[1]);
    expect(screen.queryByRole('heading', { name: 'Statement' })).toBeNull();
    expect(H.statementCalls).toBe(1);
  });

  it('a batch still running after a remount (AR tab switch) keeps Print Statement and Batch Print disabled', async () => {
    H.statementCalls = 0;
    const first = render(<MemoryRouter><ARaging /></MemoryRouter>);
    await screen.findAllByRole('button', { name: 'ZZ Farm B (fake)' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ZZ Farm A (fake)' }));
    fireEvent.click(screen.getByRole('button', { name: /Batch Print \(1\)/ }));
    fireEvent.click(await screen.findByRole('button', { name: /download pdf/i }));
    await waitFor(() => expect(H.statementCalls).toBe(1));
    first.unmount();

    render(<MemoryRouter><ARaging /></MemoryRouter>);
    await screen.findAllByRole('button', { name: 'ZZ Farm B (fake)' });
    const prints = () => screen.getAllByTitle('Print Statement');
    for (const b of prints()) expect(b).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ZZ Farm A (fake)' }));
    const batch = () => screen.getByRole('button', { name: /Batch Print \(1\)/ });
    expect(batch()).toBeDisabled();

    await act(finishAll);
    await waitFor(() => { for (const b of prints()) expect(b).toBeEnabled(); });
    expect(batch()).toBeEnabled();
    expect(H.statementCalls).toBe(1);
  });
});
