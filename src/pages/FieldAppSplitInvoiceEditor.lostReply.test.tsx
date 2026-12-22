import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ user: 'user-1', toast: vi.fn() }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = () => {
    const q: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: { setting_value: 'true' }, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit']) q[name] = () => q;
    return q;
  };
  return { ...actual, supabase: { from, rpc: vi.fn() }, supabaseUntyped: { from, rpc: vi.fn() } };
});
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: H.user, role: 'admin' } }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

it('another person signing in starts an empty split page, so one person’s unanswered save never reaches the next (#2912)', async () => {
  const page = () => <MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>;
  const { rerender } = render(page());
  const notes = () => screen.findByLabelText(/notes/i);
  fireEvent.change(await notes(), { target: { value: 'Typed by the first person' } });
  rerender(page());
  expect(await notes()).toHaveValue('Typed by the first person');
  H.user = 'user-2';
  rerender(page());
  expect(await notes()).toHaveValue('');
});
