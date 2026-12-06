import { useEffect, useState } from 'react';

/**
 * A confirm whose reply never came may still have saved. Its load id is kept on the tablet per login (so a page
 * reload keeps it) until a lookup settles it; the next tank reuses it, and the database keeps one load per id, so the
 * same tank's stock can never be taken twice (Luna r1/r2 HIGH, Sol r1 HIGH 3).
 */
export function useUnsettledLoadId(profileId: string | undefined): [string | null, (loadId: string | null) => void] {
  const storageKey = profileId ? `crx-mixer-unsettled-load:${profileId}` : null;
  const [loadId, setState] = useState<string | null>(null);
  useEffect(() => { setState(storageKey ? localStorage.getItem(storageKey) : null); }, [storageKey]);
  const set = (next: string | null) => {
    setState(next);
    if (!storageKey) return;
    if (next) localStorage.setItem(storageKey, next); else localStorage.removeItem(storageKey);
  };
  return [loadId, set];
}
