import { useLayoutEffect, useRef } from 'react';
import type { PendingTank } from '../../types';

const unavailable = 'Cannot protect this tank in this browser. Use a secure, updated browser with storage enabled. Check earlier loads with the office before mixing again.';
const changed = 'Another tab changed the pending tank. Go back to jobs and check the saved loads before mixing again.';

/** One reference per login, shared by tabs. Keep it on navigation away so reopening checks the receipt. */
export function useUnsettledLoadId(profileId: string | undefined) {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  return async (run: (tank: PendingTank) => Promise<void>) => {
    if (!profileId || !navigator.locks) throw new Error(unavailable);
    const key = `crx-mixer-unsettled-load:${profileId}`;
    const read = () => {
      if (!active.current) throw new Error('The mixer was closed. Reopen it to check this tank.');
      let id;
      try {
        id = localStorage.getItem(key);
      } catch {
        throw new Error(unavailable);
      }
      if (id !== null && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
        throw new Error('Invalid tank reference. Ask the office to check saved loads before resetting browser storage.');
      }
      return id;
    };

    let entered = false;
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('Another tab is checking or saving a tank. Wait for it to finish. If it is stuck, close that tab and reopen the mixer to check the load.');
      entered = true;
      await run({
        read,
        keep(id, expected) {
          if (read() !== expected) throw new Error(changed);
          try {
            localStorage.setItem(key, id);
          } catch {
            throw new Error(unavailable);
          }
          if (read() !== id) throw new Error(unavailable);
        },
        clear(id) {
          // The load is already settled. A failed cleanup must never invite a second submission.
          try {
            if (read() === id) localStorage.removeItem(key);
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
