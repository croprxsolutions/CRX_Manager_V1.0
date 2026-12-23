import { useEffect } from 'react';

const STOCK_CHANGED = 'crx:stock-changed';

/**
 * Says that stock or holds may have changed. Whichever Inventory page is open then reads its lists again, also when
 * the save was started on an earlier visit to it; with none open, nothing happens.
 */
export const announceStockChanged = () => { window.dispatchEvent(new Event(STOCK_CHANGED)); };

/** `reload` must be stable (useCallback). */
export function useStockChanged(reload: () => void) {
  useEffect(() => {
    window.addEventListener(STOCK_CHANGED, reload);
    return () => window.removeEventListener(STOCK_CHANGED, reload);
  }, [reload]);
}
