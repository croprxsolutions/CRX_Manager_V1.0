import { useSyncExternalStore } from 'react';

/**
 * T2.1 (Sol round 4 MED 1): which statement download is running, single or batch. Module scope, not component
 * state: switching AR tabs remounts AR Aging while a download is still running, and the new screen must still see it.
 */
type Lock = { single: boolean; batch: boolean };
let lock: Lock = { single: false, batch: false };
const listeners = new Set<() => void>();

export const setStatementDownload = (kind: keyof Lock) => (on: boolean) => {
  lock = { ...lock, [kind]: on };
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export const useStatementDownloadLock = () => useSyncExternalStore(subscribe, () => lock);
