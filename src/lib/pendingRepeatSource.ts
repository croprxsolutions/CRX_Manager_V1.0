import { PERSIST_WINDOW_MS } from '../hooks/useIdempotencyKey';

// Which quote an unconfirmed Repeat last quote copied, per rep and customer, for this tab (#4212).
// After a lost reply the copy is the customer's newest quote; a retry must copy the same source again
// so the server replays the first copy instead of copying the copy. Same 10-minute window as its key.
const PREFIX = 'crx:repeat-source:v1:';
const slot = (userId: string, customerId: string) => `${PREFIX}${userId}:${customerId}`;

export function pendingRepeatSource(userId: string, customerId: string): string | null {
  try {
    const raw = window.sessionStorage.getItem(slot(userId, customerId));
    if (!raw) return null;
    const [sourceId, startedAt] = raw.split('|');
    if (sourceId && Date.now() - Number(startedAt) < PERSIST_WINDOW_MS) return sourceId;
    window.sessionStorage.removeItem(slot(userId, customerId));
  } catch { /* storage blocked: the newest quote is the source, as before */ }
  return null;
}

export function rememberRepeatSource(userId: string, customerId: string, sourceId: string): void {
  if (pendingRepeatSource(userId, customerId)) return;
  try { window.sessionStorage.setItem(slot(userId, customerId), `${sourceId}|${Date.now()}`); } catch { /* as above */ }
}

export function clearRepeatSource(userId: string, customerId: string): void {
  try { window.sessionStorage.removeItem(slot(userId, customerId)); } catch { /* nothing stored */ }
}

// A refusal the database itself sent (a Postgres or PostgREST error code) saved nothing. A lost or
// cut-off reply carries no code, so the copy may have saved and the marker must stay.
export function isServerRefusal(error: { code?: unknown } | null | undefined): boolean {
  return typeof error?.code === 'string' && /^(?:[0-9A-Z]{5}|PGRST\d+)$/.test(error.code);
}
