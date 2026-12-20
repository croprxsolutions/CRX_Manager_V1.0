import { useLayoutEffect, useRef } from 'react';
import type { PendingTank } from '../../types';

const unavailable = 'Cannot protect this tank in this browser. Use a secure, updated browser with storage enabled. Check earlier loads with the office before mixing again.';
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const changed = 'Another tab changed the pending tank. Go back to jobs and check the saved loads before mixing again.';

/** One reference per login, shared by tabs. Keep it on navigation away so reopening checks the receipt. */
export function useUnsettledLoadId(profileId: string | undefined) {
  const active = useRef(false);
  const key = `crx-mixer-unsettled-load:${profileId}`;
  // A tab can go back to Jobs before another tab finishes. Keep the ID it saw for
  // receipt lookup only. It can never authorize a write or replace the shared ID.
  const observed = useRef<string | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    const remember = (event?: StorageEvent) => {
      if (!profileId || (event && event.key !== key)) return;
      try {
        observed.current ??= sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? event?.oldValue ?? null;
        if (observed.current && validId.test(observed.current)) sessionStorage.setItem(key, observed.current);
      } catch {
        // Every action below verifies storage again before it can proceed.
      }
    };
    remember();
    window.addEventListener('storage', remember);
    return () => {
      active.current = false;
      window.removeEventListener('storage', remember);
    };
  }, [key, profileId]);

  return async (run: (tank: PendingTank) => Promise<void>) => {
    if (!profileId) throw new Error('Sign in again to check this tank.');
    if (!navigator.locks) throw new Error(unavailable);
    const read = (previous = false) => {
      if (!active.current) throw new Error('The mixer was closed. Reopen it to check this tank.');
      let id;
      try {
        id = previous ? sessionStorage.getItem(key) ?? observed.current : localStorage.getItem(key);
      } catch {
        throw new Error(unavailable);
      }
      if (id !== null && !validId.test(id)) {
        throw new Error('Invalid tank reference. Ask the office to check saved loads before resetting browser storage.');
      }
      return id;
    };

    let entered = false;
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('A tank check or save is still running in this browser. Wait for it to finish. If it is stuck, close the mixer tabs and reopen the mixer to check the load.');
      entered = true;
      await run({
        read,
        previous: () => read(true),
        keep(id, expected) {
          if (read() !== expected) throw new Error(changed);
          try {
            localStorage.setItem(key, id);
            sessionStorage.setItem(key, id);
            observed.current = id;
          } catch {
            throw new Error(unavailable);
          }
          if (read() !== id || read(true) !== id) throw new Error(unavailable);
        },
        clear(id) {
          // The load is already settled. A failed cleanup must never invite a second submission.
          try {
            if (read() === id) localStorage.removeItem(key);
            if (read(true) === id) {
              sessionStorage.removeItem(key);
              observed.current = null;
            }
          } catch {
            // Reopening checks the retained reference against the server.
          }
        },
      });
    }).catch((error: unknown) => {
      if (!active.current) return;
      if (!entered && error instanceof DOMException) throw new Error(unavailable);
      throw error;
    });
  };
}

export const tankConfirmKey = (loadId: string) => `mixer-tank:${loadId}`;
