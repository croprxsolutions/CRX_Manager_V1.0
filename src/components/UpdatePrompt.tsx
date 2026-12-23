/**
 * UpdatePrompt — Shows a dismissible banner when a new app version is ready.
 *
 * Previously the PWA used registerType: 'autoUpdate' which silently forced
 * a full page reload when the service worker updated — wiping any form data
 * the user had typed (especially on mobile after switching apps).
 *
 * Now we use registerType: 'prompt': the service worker waits patiently until
 * the user taps "Reload", so form data is never lost unexpectedly.
 *
 * It also shows when a part of the app fails to load because a deploy removed its file (see isMissingAppFile).
 */
import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { RefreshCw } from 'lucide-react';
import { isMissingAppFile } from '../lib/missingAppFile';

export default function UpdatePrompt() {
  const [visible, setVisible] = useState(false);
  const registration = useRef<ServiceWorkerRegistration | undefined>(undefined);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegistered(r: ServiceWorkerRegistration | undefined) {
      registration.current = r;
      // Periodically check for updates (every 60 minutes)
      if (r) {
        setInterval(() => r.update().catch(() => {}), 60 * 60 * 1000);
      }
    },
  });

  // "Later" lives in component state only: a reload brings the notice back, so a waiting worker is never forgotten.
  useEffect(() => {
    if (needRefresh) setVisible(true);
  }, [needRefresh]);

  // Vite sends this for every import() that fails, including ones a page catches itself, such as a PDF export.
  // Offline is not a new version, so it stays quiet then.
  useEffect(() => {
    const onLoadFailed = (event: VitePreloadErrorEvent) => {
      if (navigator.onLine && isMissingAppFile(event.payload)) setVisible(true);
    };
    window.addEventListener('vite:preloadError', onLoadFailed);
    return () => window.removeEventListener('vite:preloadError', onLoadFailed);
  }, []);

  if (!visible) return null;

  // updateServiceWorker reloads once the waiting worker takes over, and does nothing when none is waiting: a tab with
  // a missing file may never have had one, and another tab may have used it.
  const reload = () => (needRefresh && registration.current?.waiting ? updateServiceWorker(true) : window.location.reload());

  // Below md it sits above the bottom nav, and above a page's fixed action bar when there is one
  // (the bar publishes --page-bar-h, see publishPageBarHeight), so it never covers Post and the like.

  return (
    <div
      role="status"
      data-testid="update-prompt"
      className="fixed inset-x-3 bottom-[calc(3.5rem+max(1rem,var(--page-bar-h,0px))+env(safe-area-inset-bottom)+0.75rem)] z-40 flex items-center gap-3 rounded-xl bg-nav-dark px-3.5 py-3 text-white shadow-xl md:inset-x-auto md:bottom-4 md:left-1/2 md:w-full md:max-w-md md:-translate-x-1/2"
    >
      <RefreshCw className="h-[18px] w-[18px] shrink-0 text-[#7fd1a8]" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-sm">
        <strong className="block font-semibold">A new version of CRX is ready</strong>
        <span className="text-[13px] text-gray-300">Reload when you are not in the middle of something.</span>
      </span>
      <button
        type="button"
        onClick={() => setVisible(false)}
        className="min-h-11 shrink-0 rounded-lg px-3 text-[13px] font-medium text-white hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/60 md:min-h-9"
      >
        Later
      </button>
      <button
        type="button"
        onClick={reload}
        className="min-h-11 shrink-0 rounded-lg bg-crx-green px-3 text-[13px] font-semibold text-white transition-colors hover:bg-crx-green-hover focus:outline-none focus:ring-2 focus:ring-white/60 md:min-h-9"
      >
        Reload
      </button>
    </div>
  );
}
