import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Menu, Plus, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { hasPageAccess } from '../../lib/pagePermissions';
import NotificationsPanel from '../team/NotificationsPanel';

interface TopBarProps {
  onMenuClick: () => void;
  onSearchClick: () => void;
  title: string;
  accent?: string;
}

const NEW_MENU_ITEMS = [
  { label: 'Quote/Booking', path: '/quotes/new', pageKey: 'quotes' },
  { label: 'Order', path: '/orders/new', pageKey: 'orders' },
  { label: 'Delivery', path: '/deliveries/new', pageKey: 'deliveries' },
  { label: 'Job', path: '/jobs/new', pageKey: 'jobs' },
  { label: 'Field App Invoice', path: '/invoices/field-app/new', pageKey: 'field-invoices' },
  { label: 'PO', path: '/purchase-orders/new', pageKey: 'purchase-orders' },
  { label: 'Quick Receive', path: '/receiving?tab=quick', pageKey: 'receiving' },
];

export default function TopBar({ onMenuClick, onSearchClick, title, accent }: TopBarProps) {
  const { profile, deniedPages } = useAuth();
  const navigate = useNavigate();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const role = profile?.role ?? null;
  const isOfficeRole = role === 'admin' || role === 'sales_rep';
  const allowedNewMenuItems = isOfficeRole
    ? NEW_MENU_ITEMS.filter((item) => hasPageAccess(role, deniedPages, item.pageKey))
    : [];

  const closeWhenFocusLeaves = (event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setNewMenuOpen(false);
    }
  };

  const newMenuButtons = () => Array.from(newMenuRef.current?.querySelectorAll('button') ?? []);

  const toggleNewMenu = (event: React.MouseEvent) => {
    // flushSync so the menu items exist to take focus. A click made by Enter or Space has detail 0.
    flushSync(() => setNewMenuOpen(!newMenuOpen));
    if (event.detail === 0) newMenuButtons()[0]?.focus();
  };

  const handleNewMenuKeys = (event: React.KeyboardEvent) => {
    const isArrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
    if (!newMenuOpen && !isArrow) return;

    const inMenu = newMenuRef.current?.contains(event.target as Node);
    // Shift+Tab steps back to New like Escape; a forward Tab leaves normally and the blur closes the menu.
    if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey && inMenu)) {
      event.preventDefault();
      newButtonRef.current?.focus();
      setNewMenuOpen(false);
      return;
    }
    if (!isArrow && event.key !== 'Home' && event.key !== 'End') return;

    event.preventDefault();
    flushSync(() => setNewMenuOpen(true));
    const buttons = newMenuButtons();
    const last = buttons.length - 1;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === 'End') next = last;
    else if (event.key === 'ArrowUp') next = at > 0 ? at - 1 : last;
    else if (event.key === 'ArrowDown') next = at < last ? at + 1 : 0;
    buttons[next]?.focus();
  };

  return (
    <header className="sticky top-0 z-30 bg-cream/80 backdrop-blur-md border-b border-gray-200/50">
      <div className="flex h-14 items-center justify-between px-2.5 md:h-16 md:px-4 lg:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 md:gap-3">
          <button
            onClick={onMenuClick}
            aria-label="Open navigation menu"
            className="md:hidden min-h-11 min-w-11 p-2 rounded-lg text-secondary hover:bg-white hover:shadow-sm transition-all"
          >
            <Menu className="w-5 h-5" />
          </button>
          <h1 className="min-w-0 truncate text-lg font-semibold font-heading text-nav-dark md:overflow-visible md:whitespace-normal md:text-xl">
            {title}
            {accent && <span className="split-heading-accent"> {accent}</span>}
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-1 md:gap-2">
          <button
            onClick={onSearchClick}
            aria-label="Search (Ctrl+K)"
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-gray-200/70 bg-white/60 px-2 py-2 text-secondary transition-all hover:bg-white hover:shadow-sm md:min-h-0 md:min-w-0 md:px-3"
          >
            <Search className="w-4 h-4" />
            <span className="hidden md:inline text-sm">Search…</span>
            <kbd className="hidden md:inline text-[11px] border border-gray-200 rounded px-1.5 py-0.5">⌘K</kbd>
          </button>
          {allowedNewMenuItems.length > 0 && (
            <div className="relative hidden md:block" onBlur={closeWhenFocusLeaves} onKeyDown={handleNewMenuKeys}>
              <button
                ref={newButtonRef}
                type="button"
                onClick={toggleNewMenu}
                aria-expanded={newMenuOpen}
                aria-haspopup="menu"
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-crx-green text-white text-sm font-medium hover:bg-crx-green/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2 transition-all"
              >
                <Plus className="w-4 h-4" />
                New
              </button>
              {newMenuOpen && (
                <div
                  ref={newMenuRef}
                  role="menu"
                  aria-label="Create new"
                  // Focusable so dragging the menu's scrollbar does not count as leaving it.
                  tabIndex={-1}
                  // 5.5rem is the header above the menu, the test-site strip and a small gap below.
                  className="absolute right-0 top-full mt-2 max-h-[calc(100dvh-5.5rem)] w-52 overflow-y-auto overscroll-contain rounded-lg border border-gray-200 bg-white py-1 shadow-lg"
                >
                  {allowedNewMenuItems.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={() => {
                        setNewMenuOpen(false);
                        navigate(item.path);
                      }}
                      className="block w-full px-3 py-2 text-left text-sm text-nav-dark hover:bg-gray-50 focus-visible:bg-crx-green-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-crx-green"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="[&>div>button]:min-h-11 [&>div>button]:min-w-11 md:[&>div>button]:min-h-0 md:[&>div>button]:min-w-0">
            <NotificationsPanel />
          </div>
        </div>
      </div>
    </header>
  );
}
