import type { DeliveryIssueType } from '../types';
import { ISSUE_TYPE_LABELS } from './deliveryIssueTypes';

/**
 * What a driver typed on an open delivery (short amounts and the issue report), kept on the phone so a page
 * reload never turns a short delivery back into a full one. One entry per person and delivery.
 */
const PREFIX = 'crx_delivery_entry_';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 7 * DAY_MS;

export const ENTRY_KEPT_MESSAGE = 'The page reloaded. The amounts and issue you entered were kept. Check them before you complete.';
export const ENTRY_OTHER_TAB_MESSAGE = 'This delivery was changed in another tab. Check the amounts before you complete.';
export const ENTRY_NOT_KEPT_MESSAGE = 'This phone could not keep what you entered. Check the amounts and any issue again just before you complete.';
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

/** What would be kept for this entry, as text. Null when every line is full and no issue is reported. */
export function deliveryEntryText(lines: ReadonlyArray<EntryLine>, entry: DeliveryEntry): string | null {
  const short: Record<string, KeptLine> = {};
  for (const { id, quantity } of lines) {
    const delivered = entry.quantities[id] ?? quantity;
    if (delivered < quantity) short[id] = { planned: quantity, delivered };
  }
  if (Object.keys(short).length === 0 && entry.issueType === 'none' && !entry.issueNotes.trim()) return null;
  return JSON.stringify({ lines: short, issueType: entry.issueType, issueNotes: entry.issueNotes });
}

function readRow(userId: string | undefined, deliveryId: string): Record<string, unknown> | null {
  if (!userId) return null;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(entryKey(userId, deliveryId)) ?? 'null');
    return isRow(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** The kept entry in the form deliveryEntryText gives, to tell whether another tab changed it. */
export function keptDeliveryEntryText(userId: string | undefined, deliveryId: string): string | null {
  const row = readRow(userId, deliveryId);
  return row && JSON.stringify({ lines: row.lines, issueType: row.issueType, issueNotes: row.issueNotes });
}

/** Keeps the entry, or removes the kept one when there is nothing to keep. False: it could not be kept. */
export function keepDeliveryEntry(userId: string | undefined, deliveryId: string, lines: ReadonlyArray<EntryLine>, entry: DeliveryEntry): boolean {
  if (!userId) return true;
  const text = deliveryEntryText(lines, entry);
  if (text === null) {
    clearDeliveryEntry(userId, deliveryId);
    return true;
  }
  try {
    localStorage.setItem(entryKey(userId, deliveryId), JSON.stringify({ savedAt: Date.now(), ...JSON.parse(text) }));
    return true;
  } catch {
    return false; // storage full or unavailable
  }
}

function readStored(userId: string | undefined, deliveryId: string): Record<string, unknown> | null {
  const stored = readRow(userId, deliveryId);
  if (typeof stored?.savedAt !== 'number') return null;
  const age = Date.now() - stored.savedAt;
  // A day of slack for a phone clock set back: dropping a fresh entry would turn a short line full again.
  return age >= -DAY_MS && age <= KEEP_MS ? stored : null;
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
    if (!isRow(kept) || !isAmount(kept.delivered) || !isAmount(kept.planned)) continue;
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
