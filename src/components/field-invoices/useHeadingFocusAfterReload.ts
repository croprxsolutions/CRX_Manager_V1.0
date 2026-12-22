import { useCallback, useEffect, useRef } from 'react';

/**
 * After a dialog's action reloads the page, the button that opened it may be gone and keyboard focus with it. This puts
 * focus on the page heading once the reload ends, unless the user has already moved it somewhere else.
 */
export function useHeadingFocusAfterReload(loading: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  const wanted = useRef(false);
  // Runs after every render: right after the dialog closes focus is still on its button, and is lost only when that goes.
  useEffect(() => {
    if (loading || !wanted.current || document.activeElement !== document.body) return;
    wanted.current = false;
    heading.current?.focus();
  });
  const request = useCallback(() => { wanted.current = true; }, []);
  return [heading, request] as const;
}
