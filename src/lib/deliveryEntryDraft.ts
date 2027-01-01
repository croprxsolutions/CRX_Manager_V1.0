import type { DeliveryIssueType } from '../types';
import { ISSUE_TYPE_LABELS } from './deliveryIssueTypes';

/**
 * What a driver typed on an open delivery (short amounts and the issue report), kept on the phone so a page
 * reload never turns a short delivery back into a full one. One entry per person and delivery.
 */
const PREFIX = 'crx_delivery_entry_';
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export const ENTRY_KEPT_MESSAGE = 'The page reloaded. The amounts and issue you entered were kept. Check them before you complete.';
export const ENTRY_PLAN_CHANGED_MESSAGE = 'The planned amounts changed since you entered yours. Enter the amounts you delivered again.';

interface EntryLine { id: string; quantity: number }
interface KeptLine { planned: number; delivered: number }
export interface DeliveryEntry { quantities: Record<string, number>; issueType: DeliveryIssueType; issueNotes: string }

export interface RestoredDeliveryEntry extends DeliveryEntry {
  /** What to tell the driver, or null when nothing had been kept. */
  notice: { type: 'info' | 'warning'; message: string } | null;
}

const entryKey = (userId: string, deliveryId: string) => `${PREFIX}${userId}_${deliveryId}`;
const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function clearDeliveryEntry(userId: string | undefined, deliveryId: string): void {
  if (!userId) return;
  try {
    localStorage.removeItem(entryKey(userId, deliveryId));
  } catch {
    // storage unavailable: nothing was kept either
  }
}

/** Keeps the entry, or removes it when every line is full and no issue is reported. */
export function keepDeliveryEntry(userId: string | undefined, deliveryId: string, lines: ReadonlyArray<EntryLine>, entry: DeliveryEntry): void {
  if (!userId) return;
  const short: Record<string, KeptLine> = {};
  for (const { id, quantity } of lines) {
    const delivered = entry.quantities[id] ?? quantity;
    if (delivered < quantity) short[id] = { planned: quantity, delivered };
  }
  if (Object.keys(short).length === 0 && entry.issueType === 'none' && !entry.issueNotes.trim()) {
    clearDeliveryEntry(userId, deliveryId);
    return;
  }
  try {
    localStorage.setItem(entryKey(userId, deliveryId), JSON.stringify({
      savedAt: Date.now(), lines: short, issueType: entry.issueType, issueNotes: entry.issueNotes,
    }));
  } catch {
    // storage full or unavailable: the page works as before, without the kept copy
  }
}

function readStored(userId: string | undefined, deliveryId: string): Record<string, unknown> | null {
  if (!userId) return null;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(entryKey(userId, deliveryId)) ?? 'null');
    if (!isRow(stored)) return null;
    return typeof stored.savedAt === 'number' && Date.now() - stored.savedAt <= KEEP_MS ? stored : null;
  } catch {
    return null;
  }
}

/**
 * The kept entry for the lines just loaded. A short amount counts only against the same planned quantity: after
 * an office edit the line goes back to full and the notice says to enter it again.
 */
export function restoreDeliveryEntry(userId: string | undefined, deliveryId: string, lines: ReadonlyArray<EntryLine>): RestoredDeliveryEntry {
  const quantities = Object.fromEntries(lines.map(({ id, quantity }) => [id, quantity]));
  const stored = readStored(userId, deliveryId);
  if (!stored) return { quantities, issueType: 'none', issueNotes: '', notice: null };

  const planned = new Map(lines.map(({ id, quantity }) => [id, quantity]));
  let planChanged = false;
  for (const [id, kept] of Object.entries(isRow(stored.lines) ? stored.lines : {})) {
    if (!isRow(kept) || !isAmount(kept.delivered)) continue;
    if (planned.get(id) === kept.planned && kept.delivered <= kept.planned) quantities[id] = kept.delivered;
    else planChanged = true;
  }
  const issueType = typeof stored.issueType === 'string' && stored.issueType in ISSUE_TYPE_LABELS
    ? stored.issueType as DeliveryIssueType : 'none';
  return {
    quantities,
    issueType,
    issueNotes: typeof stored.issueNotes === 'string' ? stored.issueNotes : '',
    notice: planChanged ? { type: 'warning', message: ENTRY_PLAN_CHANGED_MESSAGE } : { type: 'info', message: ENTRY_KEPT_MESSAGE },
  };
}
