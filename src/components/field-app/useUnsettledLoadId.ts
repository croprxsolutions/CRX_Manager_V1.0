import { useLayoutEffect, useRef } from 'react';
import type { PendingTank } from '../../types';

const unavailable = 'Cannot protect this tank in this browser. Use a secure, updated browser with storage enabled. Check earlier loads with the office before mixing again.';
const invalid = 'Invalid tank reference. Ask the office to check saved loads before resetting browser storage.';
const changed = 'Another tab changed the pending tank. Go back to jobs and check the saved loads before mixing again.';
const lostTrack = 'This tab lost track of earlier tanks. Check the saved loads, then close this tab and open the mixer in a new one.';
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** A tab further behind than this must stop, so a dropped ID is never skipped silently. */
const LOG_LIMIT = 20;

function readId(storage: Storage, key: string) {
  const id = storage.getItem(key);
  if (id !== null && !validId.test(id)) throw new Error(invalid);
  return id;
}

/** Every tank ID this login opened in this browser, oldest first. Null when never started or erased. */
function readLog(key: string): string[] | null {
  const text = localStorage.getItem(key);
  if (text === null) return null;
  const ids = text.split(',');
  if (!ids.every((id) => validId.test(id))) throw new Error(invalid);
  return ids;
}

/**
 * Where a tab opened now starts. A tab opens a tank only after showing every earlier one, so only the last entry can
 * still be unseen: pending, or saved in a tab that closed before the operator left its receipt.
 */
function startingPoint(slotKey: string, logKey: string, shownKey: string): string {
  readId(localStorage, slotKey);
  let log = readLog(logKey);
  if (!log) {
    // A random first entry, never a tank, so an erased log cannot be mistaken for an empty one.
    log = [crypto.randomUUID()];
    localStorage.setItem(logKey, log.join());
  }
  const last = log[log.length - 1];
  return localStorage.getItem(shownKey) === last ? last : log[log.length - 2] ?? last;
}

/**
 * One pending tank per login, shared by tabs, plus a short shared log of the tank IDs opened. Each tab keeps its own
 * place in that log and must show every later tank before it opens a new one. It compares the log at each action, so
 * it never depends on having received a storage event. Log IDs are for receipt lookup only, except that the last one
 * becomes the pending tank again when the shared ID was erased and the server has no receipt for it.
 */
export function useUnsettledLoadId(profileId: string | undefined) {
  const active = useRef(false);
  const key = `crx-mixer-unsettled-load:${profileId}`;
  const logKey = `${key}:log`;
  const seenKey = `${key}:seen`;
  const shownKey = `${key}:shown`;
  const seen = useRef<string | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    if (profileId && !seen.current) {
      try {
        seen.current = sessionStorage.getItem(seenKey) ?? startingPoint(key, logKey, shownKey);
        sessionStorage.setItem(seenKey, seen.current);
      } catch {
        // Every action below verifies storage again before it can proceed.
      }
    }
    return () => { active.current = false; };
  }, [key, logKey, seenKey, shownKey, profileId]);

  function laterTanks() {
    if (!seen.current) throw new Error(unavailable);
    const log = readLog(logKey);
    const at = log ? log.indexOf(seen.current) : -1;
    if (!log || at < 0) throw new Error(lostTrack);
    return { log, later: log.slice(at + 1) };
  }

  /** The operator has left this tank's receipt. Only the next unseen tank counts, so none is skipped. */
  function acknowledge(id: string) {
    try {
      const { later } = laterTanks();
      if (!active.current || later[0] !== id) return;
      seen.current = id;
      sessionStorage.setItem(seenKey, id);
      if (later.length === 1) localStorage.setItem(shownKey, id);
    } catch {
      // The receipt is shown again, or the next action stops.
    }
  }

  async function withTank(run: (tank: PendingTank) => Promise<void>) {
    if (!profileId) throw new Error('Sign in again to check this tank.');
    if (!navigator.locks) throw new Error(unavailable);
    /** Storage errors become our own message; our own messages pass through. */
    const guarded = <T,>(work: () => T): T => {
      if (!active.current) throw new Error('The mixer was closed. Reopen it to check this tank.');
      try {
        return work();
      } catch (error) {
        const ours = error instanceof Error && [invalid, changed, lostTrack].includes(error.message);
        throw ours ? error : new Error(unavailable);
      }
    };
    const read = () => guarded(() => readId(localStorage, key));
    const addToLog = (id: string) => {
      const { log } = laterTanks();
      if (log.includes(id)) return;
      localStorage.setItem(logKey, [...log, id].slice(-LOG_LIMIT).join());
      if (!readLog(logKey)?.includes(id)) throw new Error(unavailable);
    };

    let entered = false;
    await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('A tank check or save is still running in this browser. Wait for it to finish. If it is stuck, close the mixer tabs and reopen the mixer to check the load.');
      entered = true;
      await run({
        read,
        unchecked: () => {
          const pending = read();
          return guarded(() => {
            if (pending) addToLog(pending);
            const { later } = laterTanks();
            // A tank already seen here can still be pending if its cleanup failed.
            return pending && !later.includes(pending) ? [...later, pending] : later;
          });
        },
        keep: (id, expected) => guarded(() => {
          if (readId(localStorage, key) !== expected) throw new Error(changed);
          localStorage.setItem(key, id);
          if (readId(localStorage, key) !== id) throw new Error(unavailable);
          addToLog(id);
          const place = seen.current ?? '';
          sessionStorage.setItem(seenKey, place);
          if (sessionStorage.getItem(seenKey) !== place) throw new Error(unavailable);
        }),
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
  }

  return { withTank, acknowledge };
}

export const tankConfirmKey = (loadId: string) => `mixer-tank:${loadId}`;
