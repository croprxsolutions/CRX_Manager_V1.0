import { useEffect, useState } from 'react';

/**
 * One ID per tank (Mason, 2026-12-06, "mt-b yes"): made when the tank's form opens and kept on the tablet per login
 * until the database confirms that tank. Every retry, reload or back-out reuses it as both the load id and the retry
 * key, and the database keeps one load per id, so one tank's stock can never be taken twice, even after the retry
 * receipt has expired. If a reload reopens the form while the first save is still on its way and different amounts
 * are typed, the database refuses whichever arrives second (same id and key, other contents), so the one saved load
 * and its stock always agree; the screen then sends the mixer to open that load.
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

/** The confirm retry key for a tank: fixed by its load id, so a reload or a new screen sends the same key. */
export const tankConfirmKey = (loadId: string) => `mixer-tank:${loadId}`;
