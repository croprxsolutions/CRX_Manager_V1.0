import { useSyncExternalStore } from 'react';

/** A hook that is true while `query` matches; false with no matchMedia (tests = desktop). */
export function mediaQueryHook(query: string) {
  const subscribe = (onChange: () => void) => {
    if (typeof window.matchMedia !== 'function') return () => {};
    const list = window.matchMedia(query);
    // Safari before 14 has only the older addListener/removeListener.
    if (typeof list.addEventListener !== 'function') {
      list.addListener(onChange);
      return () => list.removeListener(onChange);
    }
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  };
  const matchesNow = () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  return function useMediaQuery(): boolean {
    return useSyncExternalStore(subscribe, matchesNow, () => false);
  };
}

/**
 * True below 1024 px (Tailwind's lg): the chemical sale history table and New Order's line table become cards there.
 * Its own module (re-exported by useIsPhone) so a test that mocks useIsPhone alone still gets the real width here.
 */
export const useIsBelowLg = mediaQueryHook('(max-width: 1023px)');
