import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const auth = vi.hoisted(() => ({ role: 'office', denied: [] as string[] }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: '1', role: auth.role }, deniedPages: auth.denied }),
}));

import RoleLanding from './RoleLanding';

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function landing(role: string, denied: string[] = []) {
  auth.role = role; auth.denied = denied;
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<RoleLanding />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByTestId('where').textContent;
}

describe('RoleLanding', () => {
  it('starts office (billing staff, M8) on Chemical Invoices', () => {
    expect(landing('office')).toBe('/invoices');
  });

  it('sends office to Team Board when Chemical Invoices is denied', () => {
    expect(landing('office', ['invoices'])).toBe('/team-board');
  });

  it('keeps admins on Today', () => {
    expect(landing('admin')).toBe('/office-cockpit');
  });

  it('keeps reps on Today', () => {
    expect(landing('sales_rep')).toBe('/office-cockpit');
  });
});
