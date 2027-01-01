import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const mockProfile = vi.fn();
const mockDeniedPages = vi.fn();

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: mockProfile(),
    deniedPages: mockDeniedPages(),
  }),
}));

vi.mock('../team/NotificationsPanel', () => ({
  default: () => (
    <div>
      <button type="button" aria-label="Notifications">Notifications</button>
    </div>
  ),
}));

import TopBar from './TopBar';

function CurrentPath() {
  const { pathname, search } = useLocation();
  return <output aria-label="Current path">{pathname + search}</output>;
}

function renderTopBar() {
  const onMenuClick = vi.fn();
  const onSearchClick = vi.fn();
  render(
    <MemoryRouter>
      <TopBar
        onMenuClick={onMenuClick}
        onSearchClick={onSearchClick}
        title="A long operations title that needs to fit on a phone"
        accent="Today"
      />
      <CurrentPath />
    </MemoryRouter>
  );
  return { onMenuClick, onSearchClick };
}

describe('TopBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProfile.mockReturnValue({ id: '1', role: 'admin', full_name: 'Admin User' });
    mockDeniedPages.mockReturnValue([]);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
  });

  it('uses a compact mobile bar while preserving the desktop dimensions', () => {
    renderTopBar();

    const bar = screen.getByRole('banner').firstElementChild;
    expect(bar).toHaveClass('h-14', 'px-2.5', 'md:h-16', 'md:px-4', 'lg:px-6');
    expect(screen.getByRole('heading')).toHaveClass('truncate', 'text-lg', 'md:text-xl');
  });

  it('keeps menu, search, and notifications reachable with 44px touch targets', () => {
    const { onMenuClick, onSearchClick } = renderTopBar();

    const menu = screen.getByRole('button', { name: 'Open navigation menu' });
    const search = screen.getByRole('button', { name: 'Search (Ctrl+K)' });
    const notifications = screen.getByRole('button', { name: 'Notifications' });

    expect(menu).toHaveClass('min-h-11', 'min-w-11');
    expect(search).toHaveClass('min-h-11', 'min-w-11');
    expect(notifications.parentElement?.parentElement).toHaveClass(
      '[&>div>button]:min-h-11',
      '[&>div>button]:min-w-11'
    );

    fireEvent.click(menu);
    fireEvent.click(search);
    expect(onMenuClick).toHaveBeenCalledOnce();
    expect(onSearchClick).toHaveBeenCalledOnce();
  });

  it('hides the non-essential create action below md while keeping it on desktop', () => {
    renderTopBar();

    expect(screen.getByRole('button', { name: /new/i }).parentElement).toHaveClass('hidden', 'md:block');
  });

  describe('New menu', () => {
    const newButton = () => screen.getByRole('button', { name: 'New' });
    const item = (name: string) => screen.getByRole('menuitem', { name });
    const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
    // Browsers report Enter and Space on a button as a click with detail 0, and a mouse click with detail 1.
    const openByKeyboard = () => {
      newButton().focus();
      fireEvent.click(newButton(), { detail: 0 });
    };
    const openByPointer = () => {
      newButton().focus();
      fireEvent.click(newButton(), { detail: 1 });
    };

    it('moves focus to the first action when opened by keyboard, and wraps with the arrows', () => {
      renderTopBar();
      openByKeyboard();
      expect(item('Quote/Booking')).toHaveFocus();

      press('ArrowDown');
      expect(item('Order')).toHaveFocus();
      press('ArrowUp');
      press('ArrowUp');
      expect(item('Quick Receive')).toHaveFocus();
      press('ArrowDown');
      expect(item('Quote/Booking')).toHaveFocus();
      press('End');
      expect(item('Quick Receive')).toHaveFocus();
      press('Home');
      expect(item('Quote/Booking')).toHaveFocus();
    });

    it.each([
      ['ArrowDown', 'Quote/Booking'],
      ['ArrowUp', 'Quick Receive'],
    ])('opens from New with %s on %s', (key, name) => {
      renderTopBar();
      newButton().focus();
      press('Home');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      press(key);
      expect(item(name)).toHaveFocus();
    });

    it.each([
      ['Escape', {}],
      ['Tab', { shiftKey: true }],
    ])('returns to New and closes on %s', (key, init) => {
      renderTopBar();
      openByKeyboard();
      press(key, init);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(newButton()).toHaveFocus();
    });

    it('leaves Tab to the browser, keeps actions out of the tab order, and closes once focus leaves', () => {
      renderTopBar();
      openByKeyboard();
      for (const action of screen.getAllByRole('menuitem')) expect(action).toHaveAttribute('tabindex', '-1');
      expect(press('Tab')).toBe(true);
      act(() => screen.getByRole('button', { name: 'Notifications' }).focus());
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('toggles by pointer without moving focus, and closes when focus is lost', () => {
      renderTopBar();
      openByPointer();
      expect(newButton()).toHaveAttribute('aria-expanded', 'true');
      expect(newButton()).toHaveFocus();
      fireEvent.click(newButton(), { detail: 1 });
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();

      openByPointer();
      // In a browser an outside press blurs New; jsdom does not move focus on a press, so blur it here.
      act(() => newButton().blur());
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('stays open while its own scrollbar or padding takes focus, and scrolls when the window is short', () => {
      renderTopBar();
      openByPointer();
      const menu = screen.getByRole('menu');
      act(() => menu.focus());
      expect(menu).toBeInTheDocument();
      expect(menu).toHaveClass('overflow-y-auto', 'max-h-[calc(100dvh-5.5rem)]');
      press('ArrowDown');
      expect(item('Quote/Booking')).toHaveFocus();
    });

    it.each([
      ['Quote/Booking', '/quotes/new'],
      ['Order', '/orders/new'],
      ['Delivery', '/deliveries/new'],
      ['Job', '/jobs/new'],
      ['Field App Invoice', '/invoices/field-app/new'],
      ['PO', '/purchase-orders/new'],
      ['Quick Receive', '/receiving?tab=quick'],
    ])('opens %s at %s and closes', (name, path) => {
      renderTopBar();
      openByKeyboard();
      fireEvent.click(item(name));
      expect(screen.getByLabelText('Current path')).toHaveTextContent(path);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('offers and reaches only the actions the person may open', () => {
      mockProfile.mockReturnValue({ id: '2', role: 'sales_rep', full_name: 'Sales Rep' });
      mockDeniedPages.mockReturnValue(['quotes', 'receiving']);
      renderTopBar();
      openByKeyboard();
      expect(screen.getAllByRole('menuitem').map((action) => action.textContent)).toEqual([
        'Order', 'Delivery', 'Job', 'Field App Invoice', 'PO',
      ]);
      expect(item('Order')).toHaveFocus();
      press('End');
      expect(item('PO')).toHaveFocus();
    });

    it.each(['driver', 'applicator', null])('shows no New button for role %s', (role) => {
      mockProfile.mockReturnValue(role && { id: '3', role, full_name: 'Crew' });
      renderTopBar();
      expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument();
    });

    it('shows no New button when every action is denied', () => {
      mockDeniedPages.mockReturnValue([
        'quotes', 'orders', 'deliveries', 'jobs', 'field-invoices', 'purchase-orders', 'receiving',
      ]);
      mockProfile.mockReturnValue({ id: '2', role: 'sales_rep', full_name: 'Sales Rep' });
      renderTopBar();
      expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument();
    });
  });
});
