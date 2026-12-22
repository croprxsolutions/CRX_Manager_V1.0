import { PERSIST_WINDOW_MS } from '../hooks/useIdempotencyKey';

// Which quote an unconfirmed Repeat last quote copied, per rep and customer, for this tab (#4212).
// After a lost reply the copy is the customer's newest quote; a retry must copy the same source again
// so the server replays the first copy instead of copying the copy. Same 10-minute window as its key.
const PREFIX = 'crx:repeat-source:v1:';
const slot = (userId: string, customerId: string) => `${PREFIX}${userId}:${customerId}`;

function readMarker(userId: string, customerId: string): { sourceId: string; newestId: string } | null {
  try {
    const raw = window.sessionStorage.getItem(slot(userId, customerId));
    if (!raw) return null;
    const [sourceId, startedAt, newestId = ''] = raw.split('|');
    if (sourceId && Date.now() - Number(startedAt) < PERSIST_WINDOW_MS) return { sourceId, newestId };
    window.sessionStorage.removeItem(slot(userId, customerId));
  } catch { /* storage blocked: the newest quote is the source, as before */ }
  return null;
}

export function pendingRepeatSource(userId: string, customerId: string): string | null {
  return readMarker(userId, customerId)?.sourceId ?? null;
}

// The customer's newest quote when that Repeat started. A different newest quote now may be the lost copy
// or a quote the rep made since; the page cannot tell, so it asks the rep (Mason, 2026-12-21).
export function pendingRepeatNewest(userId: string, customerId: string): string | null {
  return readMarker(userId, customerId)?.newestId ?? null;
}

export function rememberRepeatSource(userId: string, customerId: string, sourceId: string, newestId = ''): void {
  if (pendingRepeatSource(userId, customerId)) return;
  try { window.sessionStorage.setItem(slot(userId, customerId), `${sourceId}|${Date.now()}|${newestId}`); } catch { /* as above */ }
}

export function clearRepeatSource(userId: string, customerId: string): void {
  try { window.sessionStorage.removeItem(slot(userId, customerId)); } catch { /* nothing stored */ }
}

// A refusal the database itself sent (a Postgres or PostgREST error code) saved nothing. A lost or
// cut-off reply carries no code, so the copy may have saved and the marker must stay.
export function isServerRefusal(error: { code?: unknown } | null | undefined): boolean {
  return typeof error?.code === 'string' && /^(?:[0-9A-Z]{5}|PGRST\d+)$/.test(error.code);
}

/**
 * Which quote a Repeat copies. An unconfirmed earlier Repeat is copied again so the server replays its copy
 * (#4212); its receipt code is shared with Quotes' Duplicate, so a copy confirmed there retires it. When the
 * newest quote has changed since, the page cannot tell the lost copy from the rep's own new quote: `ask`.
 * `fresh` means no earlier try is pending, so a plain refusal or a cancelled prompt saved nothing.
 */
export function pickRepeatSource(userId: string, customerId: string, newestId: string, copyNewest: boolean,
  hasKey: (sourceId: string) => boolean): { ask: true } | { ask: false; sourceId: string; fresh: boolean } {
  const marked = pendingRepeatSource(userId, customerId);
  const pending = !copyNewest && marked && hasKey(marked) ? marked : null;
  if (pending && pendingRepeatNewest(userId, customerId) !== newestId) return { ask: true };
  if (!pending) clearRepeatSource(userId, customerId);
  rememberRepeatSource(userId, customerId, pending ?? newestId, newestId);
  return { ask: false, sourceId: pending ?? newestId, fresh: !pending };
}
