import { useCallback, useEffect, useRef } from 'react';

/**
 * After a dialog's action reloads the page, the button that opened it may be gone and keyboard focus with it. This puts
 * focus on the page heading once the reload ends, unless the user has already moved it somewhere else.
 */
export function useHeadingFocusAfterReload(loading: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  const wanted = useRef<false | 'asked' | 'reloading'>(false);
  // Runs after every render. Right after the dialog closes focus is still on its button, and is lost only when that goes.
  useEffect(() => {
    if (loading && wanted.current) wanted.current = 'reloading';
    // No heading means the reload failed; the request then waits for Try again.
    if (loading || !wanted.current || !heading.current) return;
    const lost = document.activeElement === document.body;
    // Once the reload has ended this decides for good, so a later click on empty space never moves focus.
    if (lost || wanted.current === 'reloading') wanted.current = false;
    if (lost) heading.current.focus();
  });
  const request = useCallback(() => { wanted.current = 'asked'; }, []);
  return [heading, request] as const;
}
