import { useCallback, useMemo, useRef } from 'react';
import { PERSIST_WINDOW_MS } from './useIdempotencyKey';

/** A recipe save whose reply never came: the content it was for, and its request key. */
export interface UnconfirmedRecipeSave { scope: string; key: string }

const PREFIX = 'crx:recipe-save:v1:';

function readStored(slot: string): UnconfirmedRecipeSave | undefined {
  try {
    const [scope, key, at] = (window.sessionStorage.getItem(slot) ?? '').split('|');
    if (scope && key && Date.now() - Number(at) < PERSIST_WINDOW_MS) return { scope, key };
    window.sessionStorage.removeItem(slot);
  } catch { /* storage is blocked: the page's own memory still holds it */ }
  return undefined;
}

/**
 * Which recipe names may already hold a save, by name. Kept in this tab as long as the request key is (#4665), so a
 * different version cannot take the same name after the job is left and reopened either (#4787).
 */
export function useUnconfirmedRecipeSaves(userId: string) {
  const held = useRef(new Map<string, UnconfirmedRecipeSave>());
  const slot = useCallback((name: string) => PREFIX + JSON.stringify([userId, name]), [userId]);
  const find = useCallback((name: string) => held.current.get(name) ?? readStored(slot(name)), [slot]);
  const remember = useCallback((name: string, save: UnconfirmedRecipeSave) => {
    held.current.set(name, save);
    try { window.sessionStorage.setItem(slot(name), `${save.scope}|${save.key}|${Date.now()}`); } catch { /* kept in memory */ }
  }, [slot]);
  const forget = useCallback((name: string) => {
    held.current.delete(name);
    try { window.sessionStorage.removeItem(slot(name)); } catch { /* nothing stored */ }
  }, [slot]);
  return useMemo(() => ({ find, remember, forget }), [find, remember, forget]);
}
