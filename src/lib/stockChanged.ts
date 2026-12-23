import { useEffect } from 'react';

const STOCK_CHANGED = 'crx:stock-changed';

/**
 * Asks whichever Inventory page is open to read its lists again, also when the save was started on an earlier visit
 * to it; with none open, nothing happens. `certain`: stock or holds did change, so what is on screen is out of date.
 */
export const announceStockChanged = (certain: boolean) => {
  window.dispatchEvent(new CustomEvent(STOCK_CHANGED, { detail: certain }));
};

/** `reload` must be stable (useCallback). */
export function useStockChanged(reload: (certain: boolean) => void) {
  useEffect(() => {
    const listen = (event: Event) => reload((event as CustomEvent<boolean>).detail);
    window.addEventListener(STOCK_CHANGED, listen);
    return () => window.removeEventListener(STOCK_CHANGED, listen);
  }, [reload]);
}
