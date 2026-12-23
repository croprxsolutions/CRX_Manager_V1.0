import { useState, useEffect, useCallback, type MouseEvent } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import Sidebar from './Sidebar';
import MobileBottomNav from './MobileBottomNav';
import TopBar from './TopBar';
import WorkspaceTabs from './WorkspaceTabs';
import OfflineBanner from '../ui/OfflineBanner';
import CommandPalette from '../ui/CommandPalette';
import WhatsNewDialog from '../ui/WhatsNewDialog';
import { useAuth } from '../../contexts/AuthContext';
import { recordPageVisit } from '../../lib/recentPages';
import { usePageMeta } from '../../hooks/usePageMeta';
import { isModalOpen, isTypingTarget } from '../../hooks/useSaveShortcut';

// Moves focus without following the "#" link: a new address entry makes New Purchase Order, New Quote and the
// new field invoice start a fresh form, and drops what the last page handed over (a duplicated product) (#4419).
function skipToMainContent(event: MouseEvent) {
  const main = document.getElementById('main-content');
  // Ctrl, Shift, Cmd or Alt keep the browser's own link behavior, such as opening a new tab.
  if (!main || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  // Focusable only while the link has it there, so an ordinary click on blank page space never focuses the area.
  main.tabIndex = -1;
  main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
  main.focus({ preventScroll: true });
  main.scrollIntoView?.({ block: 'start' });
}

export default function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { title, accent } = usePageMeta();
  const { profile } = useAuth();
  const location = useLocation();
  // REPLACE = a <Navigate replace> redirect alias committed this pathname,
  // not a user click — lets the visit counter skip the duplicate.
  const navigationType = useNavigationType();
  const openMobileNav = useCallback(() => setMobileOpen(true), []);
  const closeMobileNav = useCallback(() => setMobileOpen(false), []);

  // Record page visits for command palette recent items (full title)
  useEffect(() => {
    if (title) {
      recordPageVisit(location.pathname, title + (accent ? ' ' + accent : ''), {
        isRedirect: navigationType === 'REPLACE',
      });
    }
    // navigationType is read at record time, not a reason to re-record
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, title, accent]);

  // Global Ctrl+K / Cmd+K shortcut, and "/" to open search when the person is not typing in a field.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target) && !isModalOpen()) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className="min-h-screen bg-cream flex">
      <a
        href="#main-content"
        onClick={skipToMainContent}
        className="sr-only focus:not-sr-only focus:absolute focus:z-[60] focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:bg-crx-green focus:text-white focus:rounded-lg focus:text-sm focus:font-medium"
      >
        Skip to main content
      </a>
      <Sidebar mobileOpen={mobileOpen} onClose={closeMobileNav} />
      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          onMenuClick={openMobileNav}
          onSearchClick={() => setPaletteOpen(true)}
          title={title}
          accent={accent}
        />
        <OfflineBanner />
        <WorkspaceTabs />
        <main id="main-content" className="flex-1 p-4 scroll-mt-14 md:scroll-mt-16 focus-visible:-outline-offset-2 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
      <MobileBottomNav onMoreClick={openMobileNav} moreOpen={mobileOpen} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <WhatsNewDialog userId={profile?.id ?? null} />
    </div>
  );
}
