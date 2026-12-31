import { useRef, useCallback } from 'react';
import { generateIdempotencyKey } from '../lib/idempotency';

/**
 * Provides a stable idempotency key for a single mutation intent.
 *
 * The key is generated lazily on the first call to `getKey()` and remains
 * stable across retries. This is critical for safe retry behavior: if a
 * network error occurs after the server committed, retrying with the same key
 * lets the server return the original result instead of duplicating the work.
 *
 * Call `getKey()` in your action handler. Call `resetKey()` after a confirmed
 * success, or after an authoritative reload of an EXISTING record has settled
 * what the outstanding attempt did.
 *
 * A payload conflict does NOT authorize retirement. The key is a receipt, not
 * just a retry token: `IDEMPOTENCY_PAYLOAD_CONFLICT` rejects the CHANGED payload
 * while the ORIGINAL one still redeems the server's cached result. On a create,
 * that cached result carries the id of a row that may already have committed,
 * and it is the only deterministic way to learn the create's outcome — so
 * retiring the key there can manufacture a duplicate record. Retain it instead;
 * the cost is one unearned conflict dialog, which a reload clears.
 *
 * Pass `intentScope` when one mounted action can target different records or
 * payloads. One key is retained per scope without embedding the payload in the
 * generated key. Switching scopes mints a fresh key, while returning to a scope
 * with an unresolved outcome reuses its original key. This preserves both
 * customer-assignment intent rotation and commission-payout A → B → A replay.
 *
 * @example
 * const { getKey, resetKey } = useIdempotencyKey('complete_delivery', profile.id);
 *
 * async function handleComplete() {
 *   const key = getKey();
 *   await supabase.rpc('complete_delivery', { p_idempotency_key: key, ... });
 *   resetKey(); // confirmed success only
 * }
 */
// `persist` keeps an unresolved key in this tab's sessionStorage for PERSIST_WINDOW_MS, so a lost reply
// can still be replayed after the page is left and reopened (#4225). After the window a click is a new
// intent and gets a fresh key (Mason, 2026-12-20: 10 minutes). Off by default; blocked storage keeps the key
// in memory with the same window.
const PERSIST_PREFIX = 'crx:idem:v1:';
export const PERSIST_WINDOW_MS = 10 * 60 * 1000;
export function readStored(slot: string): { available: boolean; key: string | null; mintedAt: number } {
  try {
    const raw = window.sessionStorage.getItem(PERSIST_PREFIX + slot);
    if (!raw) return { available: true, key: null, mintedAt: 0 };
    const [key, mintedAt] = raw.split('|');
    if (key && Date.now() - Number(mintedAt) < PERSIST_WINDOW_MS) return { available: true, key, mintedAt: Number(mintedAt) };
    window.sessionStorage.removeItem(PERSIST_PREFIX + slot);
    return { available: true, key: null, mintedAt: 0 };
  } catch {
    return { available: false, key: null, mintedAt: 0 };
  }
}
export function writeStored(slot: string, key: string, mintedAt: number): boolean {
  try { window.sessionStorage.setItem(PERSIST_PREFIX + slot, `${key}|${mintedAt}`); return true; } catch { return false; }
}
export function removeStored(slot: string): void {
  try { window.sessionStorage.removeItem(PERSIST_PREFIX + slot); } catch { /* nothing stored */ }
}

export function useIdempotencyKey(operation: string, userId: string, intentScope = '', persist = false) {
  const keysRef = useRef(new Map<string, string>());
  // When each persisted key was minted, so a key held only in memory (storage refused or unreadable) keeps its window.
  const mintedRef = useRef(new Map<string, number>());
  const keyForSlot = useCallback((scope: string): string => {
    if (persist) {
      // Storage is the source of truth while it works, so an expired key is never revived from memory.
      const stored = readStored(scope);
      if (stored.key) {
        keysRef.current.set(scope, stored.key);
        // Keep its mint time too, so a later unreadable store still keeps this key until its window ends.
        mintedRef.current.set(scope, stored.mintedAt);
        return stored.key;
      }
      // A key kept only in memory (storage refused or unreadable) is still the unresolved one until its window ends.
      const held = keysRef.current.get(scope);
      const heldAt = mintedRef.current.get(scope);
      const reuse = held && heldAt !== undefined && Date.now() - heldAt < PERSIST_WINDOW_MS;
      const key = reuse ? held : generateIdempotencyKey(operation, userId);
      const mintedAt = reuse ? heldAt : Date.now();
      keysRef.current.set(scope, key);
      mintedRef.current.set(scope, mintedAt);
      // A full or refused store must not mint a new key per retry: the in-memory key above is kept.
      writeStored(scope, key, mintedAt);
      return key;
    }
    let key = keysRef.current.get(scope);
    if (!key) {
      key = generateIdempotencyKey(operation, userId);
      keysRef.current.set(scope, key);
    }
    return key;
  }, [operation, persist, userId]);
  const dropSlot = useCallback((slot: string): void => {
    keysRef.current.delete(slot);
    mintedRef.current.delete(slot);
    if (persist) removeStored(slot);
  }, [persist]);
  const scopedKey = useCallback(
    (scopeValue: string) => JSON.stringify([operation, userId, scopeValue]),
    [operation, userId],
  );
  const scope = scopedKey(intentScope);

  const getKey = useCallback((): string => keyForSlot(scope), [keyForSlot, scope]);

  // Retire only the current intent. Other unresolved scopes keep their replay
  // keys in case the user returns to them before this component unmounts.
  const resetKey = useCallback((): void => {
    dropSlot(scope);
  }, [dropSlot, scope]);

  // Some intents (for example a free-text cancellation reason) are available
  // only at submit time. Keep the same per-scope map semantics without making
  // the caller wait for a render before it can safely obtain the exact key.
  const getKeyFor = useCallback((scopeValue: string): string => keyForSlot(scopedKey(scopeValue)), [keyForSlot, scopedKey]);

  const resetKeyFor = useCallback((scopeValue: string): void => {
    dropSlot(scopedKey(scopeValue));
  }, [dropSlot, scopedKey]);

  // True when a key was minted for this scope and never retired — i.e. an
  // attempt went out and its outcome was never confirmed.
  //
  // Read it, do NOT mint: a caller that wants to know whether an outstanding
  // attempt exists must not create one by asking. getKeyFor would mint on miss
  // and turn the question into a new intent. The use for this is a caller that
  // finds the record already in the post-condition it was trying to reach and
  // has to decide whether that is someone else's change (refuse) or its own
  // lost response (replay the retained key and redeem the receipt).
  const hasKeyFor = useCallback(
    (scopeValue: string): boolean => {
      const slot = scopedKey(scopeValue);
      if (persist) {
        const stored = readStored(slot);
        if (stored.key !== null) return true;
        // A key storage refused or could not read lives only in memory; it still counts until its 10 minutes end.
        const heldAt = mintedRef.current.get(slot);
        return keysRef.current.has(slot) && heldAt !== undefined && Date.now() - heldAt < PERSIST_WINDOW_MS;
      }
      return keysRef.current.has(slot);
    },
    [persist, scopedKey],
  );

  return { getKey, resetKey, getKeyFor, resetKeyFor, hasKeyFor };
}
