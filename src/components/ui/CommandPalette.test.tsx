import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CommandPalette from './CommandPalette';
import Modal from './Modal';
import { recordPageVisit, getVisitCountKey } from '../../lib/recentPages';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../lib/db', () => ({
  supabase: {
    rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
  },
  assertRpcResult: vi.fn((data: unknown) => data),
}));

function renderPalette(open = true) {
  const onClose = vi.fn();
  const result = render(
    <MemoryRouter>
      <CommandPalette open={open} onClose={onClose} />
    </MemoryRouter>
  );
  return { ...result, onClose };
}

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('does not render when closed', () => {
    renderPalette(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders search input when open', () => {
    renderPalette(true);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/search pages/i)).toBeInTheDocument();
  });

  it('closes on Escape key', () => {
    const { onClose } = renderPalette(true);
    fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('closes when clicking backdrop', () => {
    const { onClose } = renderPalette(true);
    // The backdrop is the first child with aria-hidden
    const backdrop = document.querySelector('[aria-hidden="true"]');
    if (backdrop) fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalled();
  });

  it('shows "Start typing" message when empty', () => {
    renderPalette(true);
    expect(screen.getByText(/start typing/i)).toBeInTheDocument();
  });

  it('shows recent items when input is empty and recent pages exist', () => {
    recordPageVisit('/orders', 'Orders');
    recordPageVisit('/customers', 'Customers');
    renderPalette(true);
    expect(screen.getByText('Orders')).toBeInTheDocument();
    expect(screen.getByText('Customers')).toBeInTheDocument();
  });

  it('filters pages client-side on typing', async () => {
    renderPalette(true);
    const input = screen.getByPlaceholderText(/search pages/i);
    fireEvent.change(input, { target: { value: 'Invo' } });
    await waitFor(() => {
      expect(screen.getByText('Chemical Invoices')).toBeInTheDocument();
    });
  });

  it('still finds a renamed page by its former name', async () => {
    renderPalette(true);
    fireEvent.change(screen.getByPlaceholderText(/search pages/i), { target: { value: 'recall lookup' } });
    await waitFor(() => {
      expect(screen.getByText('Lot Trace & Recalls')).toBeInTheDocument();
    });
  });

  it('surfaces Sell & Deliver Now when searching sell', async () => {
    renderPalette(true);
    const input = screen.getByPlaceholderText(/search pages/i);
    fireEvent.change(input, { target: { value: 'sell' } });

    await waitFor(() => {
      expect(screen.getByText('Sell & Deliver Now')).toBeInTheDocument();
    });

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockNavigate).toHaveBeenCalledWith('/deliveries?quickDeliver=1');
  });

  it('navigates on Enter key', async () => {
    renderPalette(true);
    const input = screen.getByPlaceholderText(/search pages/i);
    fireEvent.change(input, { target: { value: 'Inventory' } });
    await waitFor(() => {
      expect(screen.getByText('Inventory')).toBeInTheDocument();
    });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockNavigate).toHaveBeenCalledWith('/inventory');
  });

  it('keyboard navigates with arrow keys', async () => {
    renderPalette(true);
    const input = screen.getByPlaceholderText(/search pages/i);
    fireEvent.change(input, { target: { value: 'Ord' } });
    await waitFor(() => {
      expect(screen.getByText('Orders')).toBeInTheDocument();
    });
    // Arrow down to second result
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    // Should navigate (we don't assert exact path since it depends on match order)
    expect(mockNavigate).toHaveBeenCalled();
  });
});

describe('recordPageVisit', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('stores page visits in localStorage', () => {
    recordPageVisit('/orders', 'Orders');
    const stored = JSON.parse(localStorage.getItem('crx-recent-pages') || '[]');
    expect(stored).toHaveLength(1);
    expect(stored[0].path).toBe('/orders');
    expect(stored[0].title).toBe('Orders');
  });

  it('deduplicates paths', () => {
    recordPageVisit('/orders', 'Orders');
    recordPageVisit('/orders', 'Orders');
    const stored = JSON.parse(localStorage.getItem('crx-recent-pages') || '[]');
    expect(stored).toHaveLength(1);
  });

  it('caps at 20 items', () => {
    for (let i = 0; i < 25; i++) {
      recordPageVisit(`/page-${i}`, `Page ${i}`);
    }
    const stored = JSON.parse(localStorage.getItem('crx-recent-pages') || '[]');
    expect(stored).toHaveLength(20);
  });

  it('credits reused field-app editor routes to Field Invoices, not Chemical Invoices', () => {
    recordPageVisit('/invoices/field-app/new', 'Field Invoice');
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    // Must land on the same key the sidebar uses for its /field-invoices entry
    expect(counts[getVisitCountKey('/field-invoices')]).toBe(1);
    expect(counts[getVisitCountKey('/invoices')]).toBeUndefined();
  });

  it('keys nested nav paths the same way the sidebar looks them up', () => {
    recordPageVisit('/split-billing/new', 'Split Billing');
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    // The nested route must normalize to the workspace root's key
    expect(getVisitCountKey('/split-billing/new')).toBe(getVisitCountKey('/split-billing'));
    expect(counts[getVisitCountKey('/split-billing')]).toBe(1);
  });

  it('counts a redirect alias pair as one visit, not two', () => {
    // /field-invoices/unbilled immediately <Navigate replace>s to
    // /field-invoices?tab=…, committing two pathnames for one user click.
    // The REPLACE-committed second pathname must not count again.
    recordPageVisit('/field-invoices/unbilled', 'Unbilled Field Invoices');
    recordPageVisit('/field-invoices', 'Field Invoices', { isRedirect: true });
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    expect(counts[getVisitCountKey('/field-invoices')]).toBe(1);
  });

  it('counts quick same-key visits from real navigations to different pages', () => {
    // Two distinct pages sharing one canonical key, visited back-to-back by
    // user clicks (no redirect flag) — both are genuine visits.
    recordPageVisit('/invoices/field-app/new', 'Field Invoice');
    recordPageVisit('/field-invoices', 'Field Invoices');
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    expect(counts[getVisitCountKey('/field-invoices')]).toBe(2);
  });

  it('moves the count to the destination when a redirect changes page keys', () => {
    // Opening a field invoice from a generic invoice link hits /invoices/:id,
    // which REPLACE-navigates to /field-invoices/:id. One click must credit
    // only Field Invoices — not also Chemical Invoices.
    recordPageVisit('/invoices/abc-123', 'Invoice');
    recordPageVisit('/field-invoices/abc-123', 'Field Invoice', { isRedirect: true });
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    expect(counts[getVisitCountKey('/invoices/abc-123')]).toBeUndefined();
    expect(counts[getVisitCountKey('/field-invoices/abc-123')]).toBe(1);
  });

  it('does not double-count an effect re-fire on the same pathname', () => {
    recordPageVisit('/orders', 'Orders');
    recordPageVisit('/orders', 'Orders Updated Title');
    const counts = JSON.parse(localStorage.getItem('crx-page-visit-counts') || '{}');
    expect(counts[getVisitCountKey('/orders')]).toBe(1);
  });
});

// Sol r1: the palette's page lock is the counted class shared with dialogs (src/lib/scrollLock.ts). It used to
// write the same inline <html> overflow react-aria's dropdowns write and restore, so one released the other's.
describe('CommandPalette page scroll lock', () => {
  const html = document.documentElement;
  const pageLocked = () => html.classList.contains('crx-scroll-locked');
  const palette = (open: boolean) => <MemoryRouter><CommandPalette open={open} onClose={() => {}} /></MemoryRouter>;

  it("opened over an open dropdown, neither releases the other's lock", () => {
    // What react-aria writes while a dropdown is open, and puts back when it closes.
    html.style.overflow = 'hidden';
    const { rerender } = render(palette(true));
    // The dropdown closes first: the palette still holds the page.
    html.style.overflow = '';
    expect(pageLocked()).toBe(true);
    // The palette closes first: the dropdown's lock stays.
    html.style.overflow = 'hidden';
    rerender(palette(false));
    expect(pageLocked()).toBe(false);
    expect(html.style.overflow).toBe('hidden');
    html.style.overflow = '';
  });

  it('with a dialog open too, the page stays locked until both are closed, whichever closes first', () => {
    const both = (dialogOpen: boolean, paletteOpen: boolean) => (
      <MemoryRouter>
        <Modal open={dialogOpen} onClose={() => {}} title="Preview and send">Content</Modal>
        <CommandPalette open={paletteOpen} onClose={() => {}} />
      </MemoryRouter>
    );
    const { rerender } = render(both(true, true));
    rerender(both(true, false));
    expect(pageLocked()).toBe(true);
    rerender(both(true, true));
    rerender(both(false, true));
    expect(pageLocked()).toBe(true);
    rerender(both(false, false));
    expect(pageLocked()).toBe(false);
  });
});
